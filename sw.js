// Auto-update SW v86 (S03 bug3): fetch 只拦截同源 GET;跨域(CDN/翻译接口)一律放行,
// 绝不把离线壳 index.html 回退给 script/css 请求(旧版未限同源,CDN script 网络失败时
// 返回 HTML 200,浏览器当 JS 执行 -> SyntaxError: Unexpected token '<',且掩盖真实失败)。
// 同源 code 网络优先+MIME 校验:返回 HTML/非 2xx 时用缓存精确副本,没有就 502 纯文本
// (触发 onerror 而非 SyntaxError),且不缓存 HTML 毒化脚本 URL。navigate 才回退离线壳。
// install 预缓存离线壳(allSettled,单文件失败不拖垮安装),activate 只清旧版缓存。
const CACHE="ai-translation-shell-v86";
const VERSION="86";
const SHELL=["./","./index.html","./manifest.webmanifest","./icons/favicon-32.png","./icons/apple-touch-icon.png",
"./assets/index-ByxmakCm.js","./assets/index-Co7-TMXQ.css","./pro-ui.css","./themes.css",
"./key-store.js","./ocr-cdn.js","./opencc-t2cn.js","./batch1.js","./batch2.js","./batch3.js","./batch4.js",
"./batch5.js","./batch6.js","./batch7.js","./batch8.js","./batch9.js","./batch10.js","./batch11.js",
"./batch12.js","./batch13.js","./batch14.js","./batch15.js","./batch16.js","./static-api.js","./pro.js",
"./pro-vision.js","./pro-ai.js","./pro-learn.js","./account.js","./account-merge.js","./themes.js",
"./p0-ai.js","./review-opt.js","./font-size.js","./p0-upgrade.js","./more-menu.js","./call.js","./dialect.js"]
 .map(p=>p+"?v="+VERSION);
function isHtml(r){return (r.headers.get("content-type")||"").toLowerCase().includes("text/html")}
function plain(status,msg){return new Response(msg,{status,headers:{"Content-Type":"text/plain; charset=utf-8"}})}
async function putOk(req,r){try{const c=await caches.open(CACHE);await c.put(req,r.clone())}catch(e){}}
async function matchShell(){return (await caches.match("./index.html?v="+VERSION))||(await caches.match("./",{ignoreSearch:true}))||(await caches.match("./index.html",{ignoreSearch:true}))}
self.addEventListener("install",e=>{e.waitUntil((async()=>{
  const c=await caches.open(CACHE);
  await Promise.allSettled(SHELL.map(async p=>{
    const r=await fetch(p,{cache:"no-cache"});
    const code=/\.(?:js|css)(\?|$)/.test(p);
    if(r.ok&&!(code&&isHtml(r)))await c.put(p,r);
  }));
  await self.skipWaiting();
})())});
self.addEventListener("message",e=>{if(e.data&&e.data.type==="SKIP_WAITING")self.skipWaiting()});
self.addEventListener("activate",e=>{e.waitUntil((async()=>{
  const ks=await caches.keys();
  await Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)));
  await self.clients.claim();
  const cs=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const c of cs)c.postMessage({type:"SW_UPDATED",version:VERSION});
})())});
self.addEventListener("fetch",e=>{
  const req=e.request;
  if(req.method!=="GET")return;
  const url=new URL(req.url);
  if(url.origin!==self.location.origin)return; // 跨域放行:CDN 失败如实 onerror,多源逻辑才能换源
  if(url.pathname.includes("/api/"))return;
  if(req.mode==="navigate"){
    e.respondWith((async()=>{
      try{
        const r=await fetch(req,{cache:"no-cache"});
        if(r.ok&&isHtml(r)){await putOk("./index.html?v="+VERSION,r);return r}
        return (await matchShell())||r;
      }catch(err){return (await matchShell())||plain(503,"offline: shell not cached yet")}
    })());
    return;
  }
  const code=/\.(?:js|css)$/.test(url.pathname);
  if(code){
    e.respondWith((async()=>{
      try{
        const r=await fetch(req,{cache:"no-cache"});
        if(r.ok&&!isHtml(r)){await putOk(req,r);return r}
        // SPA 回退/错误页把 HTML 当脚本返回:不执行、不缓存,优先缓存副本
        return (await caches.match(req))||(await caches.match(req,{ignoreSearch:true}))||plain(502,"bad upstream for "+url.pathname);
      }catch(err){
        return (await caches.match(req))||(await caches.match(req,{ignoreSearch:true}))||plain(504,"offline: "+url.pathname+" not cached");
      }
    })());
    return;
  }
  e.respondWith((async()=>{
    const hit=await caches.match(req);
    if(hit)return hit;
    try{
      const r=await fetch(req);
      if(r.ok&&!isHtml(r))await putOk(req,r);
      return r.ok&&isHtml(r)?plain(502,"bad upstream for "+url.pathname):r;
    }catch(err){return plain(504,"offline: "+url.pathname+" not cached")}
  })());
});
