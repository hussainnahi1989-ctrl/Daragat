/* Daragat service worker — يعمل من النسخة المحفوظة على الجهاز، ولا ينزّل إلا عند وجود تحديث فعلي.
   عند كل تشغيل يُرسل طلب صغير جداً (HEAD بدون محتوى) لمعرفة هل تغيّر index.html على الموقع؛
   إذا تغيّر تُنزَّل النسخة الجديدة في الخلفية وتظهر رسالة «تحديث جاهز». لا يُمس التفعيل (Firebase) إطلاقاً. */
const CACHE = "daragat-v1.13.0";
const META = "daragat-meta";
const CORE = ["./", "./index.html", "./admin.html", "./manifest.json", "./icon-192.png", "./icon-512.png"];
const STATIC_EXT = /\.(js|css|woff2?|ttf|otf|png|jpg|jpeg|svg|ico|webp|json)(\?|$)/i;
const STATIC_HOSTS = /(^|\.)(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com|www\.gstatic\.com|unpkg\.com)$/i;

function verOf(res){
  if(!res) return "";
  return res.headers.get("etag") || res.headers.get("last-modified") || res.headers.get("content-length") || "";
}
/* 1.99.256: رقم الإصدار داخل index.html هو الحكم: خوادم النشر قد ترسل بصمة مختلفة للنسخة نفسها، أو نسخة أقدم لدقائق */
async function appVer(res){ if(!res) return ""; try{ const m = /const APP_VERSION = "([\d.]+)"/.exec(await res.clone().text()); return m ? m[1] : ""; }catch(e){ return ""; } }
function cmpVer(a, b){ a = String(a).split(".").map(Number); b = String(b).split(".").map(Number); for(let i = 0; i < Math.max(a.length, b.length); i++){ const d = (a[i] || 0) - (b[i] || 0); if(d) return d; } return 0; }
async function getMeta(key){ const c = await caches.open(META); const r = await c.match("/__meta/" + key); return r ? r.text() : ""; }
async function setMeta(key, val){ const c = await caches.open(META); await c.put("/__meta/" + key, new Response(String(val || ""))); }

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // نقل النسخ المحفوظة سابقاً (حتى لا يحتاج الجهاز لتنزيل كامل بعد هذا التحديث إن لم يتغير شيء)
    const old = (await caches.keys()).filter(k => k.startsWith("daragat-v") && k !== CACHE);
    for(const k of old){
      const oc = await caches.open(k);
      for(const req of await oc.keys()){ if(!(await c.match(req))){ const r = await oc.match(req); if(r) await c.put(req, r); } }
    }
    await Promise.all(CORE.map(async u => {
      if(await c.match(u)) return;                                            // 2.1.36: موجود على الجهاز: لا يُنزَّل مرتين (فحص التحديث يتكفل بالجديد)
      try{ const r = await fetch(new Request(u, {cache: "reload"})); if(r && r.ok){ if(u === "./" || u === "./index.html"){ const nv = await appVer(r), cv = await appVer(await c.match(u)); if(cv && (!nv || cmpVer(nv, cv) < 0)) return; } await c.put(u, r.clone()); if(u === "./index.html") await setMeta("index", verOf(r)); } }catch(err){}
    }));
  })());
  self.skipWaiting();
});
self.addEventListener("activate", e => {
  e.waitUntil(Promise.all([
    self.clients.claim(),
    caches.open(CACHE).then(c => c.match("./index.html")).then(ok => ok ?
      caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("daragat-v") && k !== CACHE).map(k => caches.delete(k)))) : null)
  ]));
});

/* 2.1.36: قراءة النسخة الجديدة على دفعات وإخبار البرنامج بما نُزِّل (لعرض النسبة) */
async function tell(m){ try{ (await self.clients.matchAll({type: "window", includeUncontrolled: true})).forEach(cl => cl.postMessage(m)); }catch(e){} }
async function readAll(res){
  const h = {"content-type": res.headers.get("content-type") || "text/html; charset=utf-8"};
  for(const k of ["etag", "last-modified"]){ const v = res.headers.get(k); if(v) h[k] = v; }
  if(!res.body || !res.body.getReader) return {res, ver: await appVer(res)};
  const t = res.headers.get("content-encoding") ? 0 : +res.headers.get("content-length") || 0, rd = res.body.getReader(), parts = [];
  let g = 0, last = 0;
  for(;;){ const x = await rd.read(); if(x.done) break; parts.push(x.value); g += x.value.length; if(Date.now() - last > 300){ last = Date.now(); tell({type: "nb-upd-p", g, t}); } }
  await tell({type: "nb-upd-p", g, t, end: 1});
  const b = new Blob(parts, {type: h["content-type"]}), m = /const APP_VERSION = "([\d.]+)"/.exec(await b.text());
  return {res: new Response(b, {status: 200, headers: h}), ver: m ? m[1] : ""};
}

let checking = null;
async function checkForUpdate(){
  if(checking) return checking;
  checking = (async () => {
    try{
      const head = await fetch(new Request("./index.html", {method: "HEAD", cache: "no-store"}));
      if(!head || !head.ok) return false;
      const now = verOf(head), saved = await getMeta("index");
      if(now && saved && now === saved) return false;          // لا يوجد تحديث: لا تنزيل
      const net = await fetch(new Request("./index.html", {cache: "no-store"}));
      if(!net || !net.ok) return false;
      const {res: full, ver: nv} = await readAll(net);
      const c = await caches.open(CACHE);
      const cv = await appVer(await c.match("./index.html"));
      if(cv && (!nv || cmpVer(nv, cv) < 0)) return false;       // نسخة أقدم أو صفحة غير البرنامج: لا تُحفظ
      await c.put("./index.html", full.clone());
      await c.put("./", full.clone());
      await setMeta("index", verOf(full) || now);
      // باقي ملفات الموقع الصغيرة
      await Promise.all(["./manifest.json", "./icon-192.png", "./icon-512.png"].map(async u => {
        try{ const r = await fetch(new Request(u, {cache: "no-store"})); if(r && r.ok) await c.put(u, r); }catch(err){}
      }));
      if(saved && !(cv && nv && cmpVer(nv, cv) === 0)){ // كان عند الجهاز نسخة سابقة → أخبر الصفحة أن التحديث جاهز
        const list = await self.clients.matchAll({type: "window"});
        list.forEach(cl => cl.postMessage({type: "nb-update-ready"}));
      }
      return true;
    }catch(err){ return false; }
    finally{ setTimeout(() => { checking = null; }, 5000); }
  })();
  return checking;
}

self.addEventListener("message", e => { if(e.data && e.data.type === "nb-check-update") e.waitUntil(checkForUpdate()); });

self.addEventListener("fetch", e => {
  const req = e.request;
  if(req.method !== "GET") return;
  if(req.url.indexOf("/lanpair/") !== -1) return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if(sameOrigin && /version\.json$/.test(url.pathname)) return;              // فحص تحديث التطبيق: من الشبكة دائماً
  if(sameOrigin && /admin\.html$/.test(url.pathname)) return;                // لوحة التفعيل: من الشبكة دائماً
  if(!sameOrigin && !(STATIC_HOSTS.test(url.hostname) && (STATIC_EXT.test(url.pathname) || /fonts\.googleapis\.com$/i.test(url.hostname)))) return; // Firebase/التفعيل وغيرها: مباشرة للشبكة
  const isPage = sameOrigin && /\/(index\.html)?$/.test(url.pathname);
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(isPage ? "./index.html" : req) || (isPage ? await c.match("./") : null);
    if(hit){
      if(isPage) e.waitUntil(checkForUpdate());                              // فحص صغير في الخلفية فقط
      return hit;
    }
    try{
      const res = await fetch(sameOrigin ? new Request(req.url, {cache: "no-cache"}) : req);
      if(res && (res.ok || res.type === "opaque")){
        await c.put(isPage ? "./index.html" : req, res.clone());
        if(isPage) await setMeta("index", verOf(res));
      }
      return res;
    }catch(err){
      const any = await caches.match(req) || (isPage ? await caches.match("./index.html") : null);
      return any || Response.error();
    }
  })());
});
