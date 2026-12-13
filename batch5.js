/* batch5 拍照识物翻译:拍柜子/耳机等物体->中文名+目标语言(可切换,外国人看中文)
   主通道:视觉AI(自带Key优先,否则OVH Qwen3-VL免费免Key,备用Qwen2.5-VL/Pollinations,压缩1024px)
   v76:禁用本地模型兜底(易误判如柜子->蚊帐),只用视觉AI多通道重试(原图->裁中央->缩小图),认不出如实报错不乱答 */
(function(){'use strict';
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function gtx(t,from,to){return fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl='+(from||'auto')+'&tl='+to+'&dt=t&q='+encodeURIComponent(t)).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()}).then(function(d){return(d[0]||[]).map(function(x){return x[0]}).join('')})}
function compress(file,max,q){
 function draw(src,w,h){var scale=Math.min(1,max/Math.max(w,h));var c=document.createElement('canvas');c.width=Math.max(1,Math.round(w*scale));c.height=Math.max(1,Math.round(h*scale));c.getContext('2d').drawImage(src,0,0,c.width,c.height);return c.toDataURL('image/jpeg',q||0.75)}
 function viaImg(){return new Promise(function(res,rej){var url=URL.createObjectURL(file);var img=new Image();img.onload=function(){try{res(draw(img,img.naturalWidth,img.naturalHeight))}catch(e){rej(e)}URL.revokeObjectURL(url)};img.onerror=function(){URL.revokeObjectURL(url);rej(new Error('图片无法解码,请换一张照片'))};img.src=url})}
 if(typeof createImageBitmap==='function')return createImageBitmap(file).then(function(bmp){return draw(bmp,bmp.width,bmp.height)}).catch(viaImg);
 return viaImg();
}
function settings(){return window.__keyStore?window.__keyStore.getSettings():{}}
function visionOnce(url,model,key,dataUrl,timeout,src){
 var prompt='你是识物翻译:用户对着一个具体物体拍照,想知道它叫什么。先找画面中央、占面积最大、最靠前的主体物体(家具/电器/日用品/食物/动物等具体东西),只认这个主体。忽略地板、地面、墙面、天花板、桌面、背景、木纹纹理和阴影——哪怕木纹占很多面积也不要答地板或墙面;中央若是带柜门/抽屉/把手的家具就答柜子,带靠背座面的是椅子。先在desc里一句话说清中央主体是什么、有什么部件特征,再给名称。只回复JSON,不要解释:{"desc":"中央主体及特征","zh":"最具体常用中文名","en":"English name","alt":["其他可能中文名"]}。实在看不清主体就zh填"无法确定"。';
 var isGem=/generativelanguage\.googleapis\.com/.test(url);
 var mm=dataUrl.match(/^data:([^;]+);base64,(.*)$/);
 var body=isGem?{contents:[{role:'user',parts:[{text:prompt},{inline_data:{mime_type:mm?mm[1]:'image/jpeg',data:mm?mm[2]:''}}]}],generationConfig:{temperature:0.1,maxOutputTokens:300}}
  :{model:model,temperature:0.1,messages:[{role:'user',content:[{type:'text',text:prompt},{type:'image_url',image_url:{url:dataUrl}}]}],max_tokens:300};
 var ctl=('AbortController' in window)?new AbortController():null;
 var timer=ctl?setTimeout(function(){ctl.abort()},timeout):null;
 // Gemini AQ新Key:原生端点+x-goog-api-key(Bearer在OpenAI兼容端点被拒)
 var hdrs={'Content-Type':'application/json'};
 if(key){if(isGem)hdrs['x-goog-api-key']=String(key).trim();else hdrs['Authorization']='Bearer '+String(key).trim();}
 return fetch(url,{method:'POST',headers:hdrs,body:JSON.stringify(body),signal:ctl?ctl.signal:undefined})
  .then(function(r){if(timer)clearTimeout(timer);if(!r.ok){var he=new Error('HTTP '+r.status);he.status=r.status;he.retryAfter=(r.headers&&r.headers.get)?r.headers.get('retry-after'):null;he.rlLimit=(r.headers&&r.headers.get)?(r.headers.get('x-ratelimit-limit-year')||r.headers.get('ratelimit-limit')):null;he.rlRemaining=(r.headers&&r.headers.get)?(r.headers.get('x-ratelimit-remaining-year')||r.headers.get('ratelimit-remaining')):null;var bt=(r.text?r.text():Promise.resolve('')).catch(function(){return ''});return bt.then(function(t){he.body=String(t||'').slice(0,160);throw he})}return r.json()})
  .then(function(d){var txt='';
   if(d.candidates&&d.candidates[0]&&d.candidates[0].content&&d.candidates[0].content.parts)txt=d.candidates[0].content.parts.map(function(x){return x.text||''}).join('');
   else{var mc=((d.choices||[])[0]||{}).message&&d.choices[0].message.content;txt=Array.isArray(mc)?mc.map(function(x){return x&&x.text||''}).join(''):(mc||'');}
   var m=txt.match(/\{[\s\S]*\}/);if(!m)throw new Error('未返回结果');
   var j=JSON.parse(m[0]);if(!j.zh||j.zh==='无法确定')throw new Error('无法确定物体');
   return{zh:j.zh,en:j.en||'',alt:j.alt||[],src:src}});
}
/* S02:自带Key失败后禁止静默转免费第三方发图。默认停止并弹窗授权。
   授权隔离:每个识图任务独立上下文(ctx),识图任务串行排队,仅本次授权只绑定当前任务、
   只存内存不落sessionStorage,任务结束清除;本会话授权存sessionStorage(关浏览器失效),
   覆盖后续识图并显示撤销按钮;存储不可用时如实降级为仅本次,不谎称已保存。 */
var S02_KEY='s02.freeFallbackConsent.v1';
var s02Seq=0,s02Queue=Promise.resolve(),s02Active=null,s02Busy=0;
function s02SessionGrant(){try{var v=JSON.parse(sessionStorage.getItem(S02_KEY)||'null');return !!(v&&v.scope==='vision-free-fallback'&&v.mode==='session')}catch(e){return false}}
function s02RecordSession(){try{sessionStorage.setItem(S02_KEY,JSON.stringify({scope:'vision-free-fallback',mode:'session',grantedAt:new Date().toISOString(),channels:['OVH']}));return s02SessionGrant()}catch(e){return false}}
function s02ClearLegacyOnce(){try{var v=JSON.parse(sessionStorage.getItem(S02_KEY)||'null');if(v&&v.mode==='once')sessionStorage.removeItem(S02_KEY)}catch(e){}}
function s02Notice(msg){try{var n=document.createElement('div');n.id='s02notice';n.textContent=msg;n.style.cssText='position:fixed;left:14px;right:14px;bottom:76px;z-index:10021;background:var(--ui-text);color:var(--ui-bg);border-radius:12px;padding:12px 14px;line-height:1.5';document.body.appendChild(n);setTimeout(function(){if(n.parentNode)n.parentNode.removeChild(n)},6000)}catch(e){}}
function s02Revoke(){try{sessionStorage.removeItem(S02_KEY)}catch(e){} s02SyncRevokeBtn();s02Notice('已撤销免费第三方授权：后续识图自带 Key 失败时将重新询问，不再自动发送给免费第三方。你的自带 Key 通道不受影响。')}
function s02SyncRevokeBtn(){
 try{
  var old=document.querySelector('#s02revoke');
  if(!s02SessionGrant()){if(old&&old.parentNode)old.parentNode.removeChild(old);return}
  if(old)return;
  var b=document.createElement('button');b.id='s02revoke';b.textContent='撤销免费第三方授权（本会话）';
  b.style.cssText='position:fixed;left:14px;bottom:calc(18px + env(safe-area-inset-bottom));z-index:10019;padding:10px 14px;border:1px solid var(--ui-err);border-radius:999px;background:var(--ui-surface);color:var(--ui-err);font-weight:700';
  b.onclick=s02Revoke;document.body.appendChild(b);
 }catch(e){}
}
function s02NewCtx(){return{id:++s02Seq,once:false,denied:false,pending:null,ownFailed:false,ownError:''}}
function s02AskConsent(ctx,reason){if(ctx&&reason)ctx.ownError=reason;
 ctx=ctx||s02Active||s02NewCtx();
 if(ctx.denied)return Promise.resolve(false);
 if(ctx.once||s02SessionGrant())return Promise.resolve(true);
 if(ctx.pending)return ctx.pending;
 ctx.pending=new Promise(function(resolve){
  var done=false;function finish(v){if(done)return;done=true;ctx.pending=null;if(box.parentNode)box.parentNode.removeChild(box);resolve(v)}
  var box=document.createElement('div');
  box.setAttribute('role','alertdialog');box.setAttribute('aria-label','免费通道授权确认');
  box.style.cssText='position:fixed;inset:0;z-index:10020;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:20px';
  box.innerHTML='<div style="background:var(--ui-surface);color:var(--ui-text);border-radius:16px;padding:20px;max-width:420px;width:100%">'
   +'<h3 style="margin:0 0 10px">自带 Key 通道失败</h3>'
   +'<p style="margin:0 0 8px;line-height:1.6">你的自带 Key 视觉通道调用失败'+(ctx.ownError?'（'+esc(ctx.ownError)+'）':'')+'。是否改用免费第三方视觉通道（OVH）继续识别？<b>这会把本次照片发送给这些第三方服务。</b></p>'
   +'<p style="margin:0 0 16px;color:var(--ui-muted);line-height:1.6">「仅本次」只对当前这张照片有效；「本会话内允许」将覆盖本会话后续识图（关浏览器失效），生效后页面左下角有撤销按钮。不授权则立即停止。</p>'
   +'<div style="display:flex;flex-direction:column;gap:10px">'
   +'<button id="s02once" style="padding:12px;border:0;border-radius:999px;background:var(--ui-accent);color:var(--ui-on-accent);font-weight:700">仅本次允许发送（只限当前照片）</button>'
   +'<button id="s02session" style="padding:12px;border:1px solid var(--ui-accent);border-radius:999px;background:var(--ui-surface);color:var(--ui-accent);font-weight:700">本会话内允许后续识图（关浏览器失效，可撤销）</button>'
   +'<button id="s02no" style="padding:12px;border:1px solid var(--ui-border);border-radius:999px;background:var(--ui-surface);color:var(--ui-text)">不允许，停止识别</button>'
   +'</div></div>';
  document.body.appendChild(box);
  box.querySelector('#s02once').onclick=function(){ctx.once=true;finish(true)};
  box.querySelector('#s02session').onclick=function(){
   if(s02RecordSession()){s02SyncRevokeBtn();finish(true)}
   else{ctx.once=true;finish(true);s02Notice('本会话授权未能保存（浏览器存储不可用），已降级为仅本次允许；下次识图将重新询问。')}
  };
  box.querySelector('#s02no').onclick=function(){ctx.denied=true;finish(false)};
 });
 return ctx.pending;
}
function visionLLMRaw(dataUrl,limit,ctx){
 var s=settings();
 // 通道选择以provider为准:选了自带Key服务商(Gemini/OpenAI/DeepSeek/通义/自定义)就绝不静默改走免费第三方;
 // 配置不全(Key为空/加密未解锁/baseURL或model缺失)时明确报错停止,照片不外发。选免费通道才直走免费链。
 // 旧设置无provider字段但有Key时按自带Key处理(兼容)。
 var ownIntent=(s.provider&&s.provider!=='free')||(!s.provider&&!!s.apiKey);
 var own=!!(s.apiKey&&s.baseURL&&s.model);
 if(!ownIntent)return freeChain(dataUrl,limit,ctx);
 if(!own){var e0=new Error('自带Key通道未配置完成(baseURL/model/API Key有未填写项,或加密Key未解锁)。未发送给免费第三方，识别已停止。请在AI助手设置里补全/解锁,或切回免费通道。');e0.s02Stop=true;return Promise.reject(e0)}
 if(ctx&&ctx.ownFailed){ // 本任务自带Key已失败过:重试轮次不再重复调用(假Key单次约13秒,重复调用是弹窗迟到/总耗时过长主因)
  return s02AskConsent(ctx,ctx.ownError).then(function(granted){
   if(!granted){var e2=new Error('自带Key通道失败。未发送给免费第三方，识别已停止。');e2.s02Stop=true;throw e2}
   return freeChain(dataUrl,limit,ctx);
  });
 }
 var isGemOwn=(s.provider==='gemini'||/generativelanguage\.googleapis\.com/.test(s.baseURL||''));
 var ownModel=String(s.model||'gemini-3.5-flash-lite').trim();
 function ownUrlFor(m){return isGemOwn
   ?'https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(m)+':generateContent'
   :s.baseURL.replace(/\/$/,'')+'/chat/completions'}
 // 2026-12-13真机:新用户 gemini-2.5-flash/2.5-flash-lite 均404(no longer available,Google提示改用3.5-flash-lite)
 // 识图自带Key模型404时先自动降级3.5-flash-lite重试一次,仍失败才走S02授权弹窗;不静默转免费第三方
 var ownCall=visionOnce(ownUrlFor(ownModel),ownModel,s.apiKey,dataUrl,20000,'视觉AI(自带Key)')
  .catch(function(err){
   if(isGemOwn&&ownModel!=='gemini-3.5-flash-lite'&&(err.status===404||/not found|no longer available|not available|not supported/i.test(String(err.message||'')+' '+String(err.body||''))))
    return visionOnce(ownUrlFor('gemini-3.5-flash-lite'),'gemini-3.5-flash-lite',s.apiKey,dataUrl,20000,'视觉AI(自带Key)');
   throw err;
  });
 return ownCall
  .catch(function(err){
   if(ctx){ctx.ownFailed=true;ctx.ownError=String(err&&err.message||err)}
   return s02AskConsent(ctx,ctx&&ctx.ownError).then(function(granted){
    if(!granted){var e2=new Error('自带Key通道失败。未发送给免费第三方，识别已停止。');e2.s02Stop=true;throw e2}
    return freeChain(dataUrl,limit,ctx);
   });
  });
}
var OVH='https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions';
function freeChain(dataUrl,limit,ctx){
 // 免费通道(OVH匿名免Key):匿名额度按IP限流且很紧,每张照片最多试4个模型,绝不三轮重复轰炸烧额度。
 // Pollinations文本模型已标注vision:false(2026-12-13实测),不再用作识物通道。
 // 2026-12-13真机+沙箱实测:gemma-4/nemotron匿名档429或返回非JSON,已移除。
 // 2026-12-13原始响应头实测:ratelimit-limit=1,x-ratelimit-limit-year=1,remaining=0,retry-after约159万秒(至次年1月1日UTC);即网关实际按出口IP+模型每年1次(与文档2次/分钟不符)。运营商移动数据经CGNAT共享公网出口,同出口其他用户与本人此前请求共用这1次,无法区分是谁用掉;非手机热点。
 // 只留两个真VL模型:首个429只再试第二个模型一次就停,绝不轮询烧额度。
 var chain=[
  [OVH,'qwen3-vl-30b-a3b',20000,'视觉AI·Qwen3-VL'],
  [OVH,'Qwen2.5-VL-72B-Instruct',20000,'视觉AI·Qwen2.5-VL-72B']];
 if(limit)chain=chain.slice(0,limit);
 var i=0;
 function next(lastErr){if(ctx&&(ctx.freeCount||0)>=2){var e0=lastErr||new Error('免费请求已达每张2次上限');e0.freeErrors=ctx.freeErrors||[];return Promise.reject(e0)}if(i>=chain.length){var e=lastErr||new Error('视觉通道忙');e.freeErrors=ctx?ctx.freeErrors:[];return Promise.reject(e)}
  var c=chain[i++];if(ctx)ctx.freeCount=(ctx.freeCount||0)+1;
  return visionOnce(c[0],c[1],null,dataUrl,c[2],c[3]).catch(function(err){
   if(ctx){ctx.freeErrors=ctx.freeErrors||[];ctx.freeErrors.push(c[1]+':'+(err.status?'HTTP '+err.status+(err.retryAfter?'(Retry-After '+err.retryAfter+'秒)':'')+(err.rlLimit?'(限额'+err.rlLimit+'/年,剩余'+err.rlRemaining+')':'')+(err.body&&/rate limit/i.test(err.body)?' API rate limit exceeded':''):String(err&&err.message||err)))}
   return next(err)});
 }
 return next();
}
var BG_RE=/地板|地面|墙面|墙壁|天花板|桌面|背景|木纹|瓷砖|地毯|窗帘|窗户|房顶|路面|草地/;
function isBg(zh){return BG_RE.test(String(zh||''))}
function centerCrop(dataUrl,ratio){return new Promise(function(res){var img=new Image();img.onload=function(){var w=Math.round(img.width*ratio),h=Math.round(img.height*ratio),c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,Math.round((img.width-w)/2),Math.round((img.height-h)/2),w,h,0,0,w,h);res(c.toDataURL('image/jpeg',0.85))};img.onerror=function(){res(dataUrl)};img.src=dataUrl})}
function visionLLMChecked(dataUrl,retried,limit,ctx){
 return visionLLMRaw(dataUrl,limit,ctx).then(function(r){
  if(!isBg(r.zh))return r;
  // 答成地板/墙面等背景:先裁画面中央65%重认主体(拍柜子被木纹带偏时靠这个纠正)
  if(!retried)return centerCrop(dataUrl,0.65).then(function(crop){return visionLLMChecked(crop,true,limit,ctx)});
  var alt=(r.alt||[]).filter(function(a){return a&&!isBg(a)});
  if(alt.length)return{zh:alt[0],en:'',alt:alt.slice(1),src:r.src};
  throw new Error('没认出主体物体,请让物体占满画面中央再拍');
 });
}
function downscale(dataUrl,max){return new Promise(function(res){var img=new Image();img.onload=function(){var sc=Math.min(1,(max||512)/Math.max(img.width,img.height));var c=document.createElement('canvas');c.width=Math.round(img.width*sc);c.height=Math.round(img.height*sc);c.getContext('2d').drawImage(img,0,0,c.width,c.height);res(c.toDataURL('image/jpeg',0.82))};img.onerror=function(){res(dataUrl)};img.src=dataUrl})}
function visionRetryInner(dataUrl,ctx){
 // 单轮识别:原图试免费链(最多4请求);答背景才裁中央重认一次。
 // 全部HTTP 429=匿名额度限流:等25秒只重试最强模型一次,不再三轮12请求烧额度(真机仅本次失败根因)。
 function attempt(d){return visionLLMChecked(d,false,null,ctx)}
 function diag(e){
  var errs=(ctx&&ctx.freeErrors)||[];
  var rl=errs.filter(function(x){return x.indexOf('HTTP 429')>=0}).length;
  if(rl)return new Error('免费视觉通道额度已耗尽/限流(HTTP 429)。OVH网关原始响应头显示匿名限额为每个出口IP每个模型每年1次、剩余0次,等几分钟不会恢复(运营商移动数据共享公网出口,同出口额度可能已被用掉)。已停止继续请求。长期稳定请在AI助手设置里填自己的免费Gemini Key;换一个网络出口IP可能有未用额度但不保证。通道记录:'+errs.join('; '));
  return new Error('视觉AI没认出来,请让物体占满画面中央、光线充足再拍,或稍后再试。通道记录:'+(errs.join('; ')||String(e&&e.message||e)));
 }
 return attempt(dataUrl).catch(function(e){
  if(e&&e.s02Stop)throw e;
  throw diag(e); // 429后立即停止,不自动重试/轮询(重试只会继续烧匿名额度,真机等1分钟仍429)
 });
}
var s02ActivePromise=null;
function visionRetry(dataUrl,shareIfBusy){
 // OCR兜底与识物模式同图双触发是隐藏重复请求主因:兜底调用在已有任务运行时共享其结果,不再排队重跑整条链
 if(shareIfBusy&&s02Busy>0&&s02ActivePromise)return s02ActivePromise;
 // 串行队列:并发识图逐个执行,一次授权绝不放行另一张照片;排队时明确提示,避免误以为拒绝状态残留/无响应
 if(s02Busy>0)s02Notice('上一张照片还在识别中，本张已排队，轮到后如需授权会弹窗询问。');
 s02Busy++;
 var run=function(){
  var ctx=s02NewCtx();s02Active=ctx;s02ClearLegacyOnce();
  function cleanup(){ctx.once=false;ctx.denied=false;ctx.pending=null;if(s02Active===ctx)s02Active=null;s02ClearLegacyOnce()}
  return visionRetryInner(dataUrl,ctx).then(function(r){s02Busy--;cleanup();return r},function(e){s02Busy--;cleanup();throw e});
 };
 var p=s02Queue.then(run,run);s02Queue=p.then(function(){},function(){});s02ActivePromise=p;p.then(function(){if(s02ActivePromise===p)s02ActivePromise=null},function(){if(s02ActivePromise===p)s02ActivePromise=null});return p;
}
function visionFromDataUrl(dataUrl){return downscale(dataUrl,1024).then(function(small){return visionRetry(small,true)})}
s02ClearLegacyOnce();
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',s02SyncRevokeBtn);else s02SyncRevokeBtn();

/* 拍照文字翻译专项(2026-12-13):自带Key时一次视觉请求完成整图文字提取+逐段翻译,
   不再先跑本地Tesseract(慢/错字/漏行/图标误认汉字)再逐段调翻译接口。
   无自带Key不静默发免费第三方(S02),由调用方落本地OCR。 */
function ocrCleanSegments(segs,to){
 var out=[],seen={};
 (segs||[]).forEach(function(g){
  var src=String((g&&g.source)||'').replace(/\s+\n/g,'\n').trim();
  var tr=String((g&&g.translation)||'').trim();
  if(!src)return;
  var key=src.replace(/\s+/g,'').toLowerCase();
  if(seen[key])return; // 去重:完全重复段只留一份
  // 被已保留段完整包含的碎段丢弃(重复识别),但不删正常内容
  for(var i=0;i<out.length;i++){var k2=out[i].source.replace(/\s+/g,'').toLowerCase();if(k2.length>key.length&&k2.indexOf(key)>=0)return}
  seen[key]=1;
  // 译文与原文完全相同且目标非原文语言=复制冒充,清空并标注,不把原文当译文
  var srcIsZh=/[\u3400-\u9fff]/.test(src)&&!/^[A-Za-z]/.test(src);
  if(tr&&tr.replace(/\s+/g,'')===src.replace(/\s+/g,'')&&!(to==='zh'&&srcIsZh)&&!(to==='en'&&/^[A-Za-z]/.test(src)))tr='';
  out.push({source:src,translation:tr});
 });
 return out;
}
function ocrVision(dataUrl,to){
 var t0=Date.now();window.__ocrDiag={stage:'start',inputChars:dataUrl.length};
 var s=settings();
 var ownIntent=(s.provider&&s.provider!=='free')||(!s.provider&&!!s.apiKey);
 if(!ownIntent||!s.apiKey||!s.baseURL||!s.model)return Promise.resolve(null); // 无自带Key:不外发,本地OCR兜底
 var isGem=(s.provider==='gemini'||/generativelanguage\.googleapis\.com/.test(s.baseURL||''));
 var model=String(s.model||'gemini-3.5-flash-lite').trim();
 var langName={zh:'简体中文',en:'English',ja:'日本語',ko:'한국어',fr:'Français',de:'Deutsch',es:'Español',ru:'Русский'}[to]||to;
 var prompt='你是拍照文字翻译OCR。任务:完整提取图片中全部可见文字并逐段翻译成'+langName+'。'
  +'规则:1)按阅读顺序(从上到下、从左到右)提取标题、正文、图标旁文字、底部文字,一处不漏;'
  +'2)只提取图片中真实存在的文字,禁止凭空生成、补全或改写原文,看不清的字用[看不清]标注;'
  +'3)同一段文字只出现一次,不要重复;4)保留原文标点与段落,自然分段;'
  +'5)每段给出对应译文,不得漏译,译文不得复制原文冒充;目标中文时输出自然通顺简体中文;'
  +'6)图片中没有文字时segments为空数组。'
  +'只回复JSON,不要解释:{"detectedLang":"原文语言代码如en/zh/ja","segments":[{"source":"原文段","translation":"译文段"}]}';
 function call(m){
  var mm=dataUrl.match(/^data:([^;]+);base64,(.*)$/);
  var url=isGem?'https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(m)+':generateContent':s.baseURL.replace(/\/$/,'')+'/chat/completions';
  var body=isGem?{contents:[{role:'user',parts:[{text:prompt},{inline_data:{mime_type:mm?mm[1]:'image/jpeg',data:mm?mm[2]:''}}]}],generationConfig:{temperature:0,maxOutputTokens:8192,responseMimeType:'application/json'}}
   :{model:m,temperature:0,messages:[{role:'user',content:[{type:'text',text:prompt},{type:'image_url',image_url:{url:dataUrl}}]}],max_tokens:4096};
  var hdrs={'Content-Type':'application/json'};
  if(isGem)hdrs['x-goog-api-key']=String(s.apiKey).trim();else hdrs['Authorization']='Bearer '+String(s.apiKey).trim();
  var ctl=('AbortController' in window)?new AbortController():null;
  var timer=ctl?setTimeout(function(){ctl.abort()},60000):null;
  return fetch(url,{method:'POST',headers:hdrs,body:JSON.stringify(body),signal:ctl?ctl.signal:undefined})
   .then(function(r){if(timer)clearTimeout(timer);if(!r.ok){var e=new Error('HTTP '+r.status);e.status=r.status;return (r.text?r.text():Promise.resolve('')).catch(function(){return''}).then(function(t){e.body=String(t||'').slice(0,200);throw e})}return r.json()})
   .then(function(d){var txt='';
    if(d.candidates&&d.candidates[0]&&d.candidates[0].content&&d.candidates[0].content.parts)txt=d.candidates[0].content.parts.map(function(x){return x.text||''}).join('');
    else{var mc=((d.choices||[])[0]||{}).message&&d.choices[0].message.content;txt=Array.isArray(mc)?mc.map(function(x){return x&&x.text||''}).join(''):(mc||'');}
    var m2=txt.replace(/```json|```/g,'').match(/\{[\s\S]*\}/);if(!m2)throw new Error('视觉OCR未返回结果');
    var j=JSON.parse(m2[0]);
    var segs=ocrCleanSegments(j.segments,to);
    return{detectedLang:j.detectedLang||'en',segments:segs,
     fullSource:segs.map(function(x){return x.source}).join('\n\n'),
     fullTranslation:segs.map(function(x){return x.translation}).join('\n\n'),engine:'vision-ocr-once',model:m,diag:{totalMs:Date.now()-t0,rawChars:txt.length,segments:segs.length,model:m,requestedModel:model,fallback:m!==model}};
   });
 }
 // 文字图需更高分辨率:1600px/q0.85(识物1024足够,小字海报1024会糊)
 return downscale(dataUrl,1600).then(function(big){
  dataUrl=big;window.__ocrDiag={stage:'gemini',preprocessMs:Date.now()-t0,imgChars:big.length,model:model};var reqT0=Date.now();
  return call(model).catch(function(err){
   // 模型不可用/服务端错误/JSON截断解析失败:降级lite重试一次;鉴权类(400/401/403)不重试避免浪费
   var retryable=!err.status||err.status===404||err.status>=500||/not found|no longer available|未返回结果|JSON|Unexpected/i.test(String(err.message||'')+' '+String(err.body||''));
   if(isGem&&model!=='gemini-3.5-flash-lite'&&retryable)return call('gemini-3.5-flash-lite');
   throw err;
  });
 });
}

window.__batch5={visionLLM:visionRetry,ocrVision:ocrVision,_ocrClean:ocrCleanSegments,compress:compress,visionFromDataUrl:visionFromDataUrl,_s02:{askConsent:s02AskConsent,sessionGrant:s02SessionGrant,oneTime:function(){return !!(s02Active&&s02Active.once)},activeId:function(){return s02Active?s02Active.id:null},revoke:s02Revoke,syncRevokeBtn:s02SyncRevokeBtn}};
var LANGS=[['en','英文 English'],['zh-CN','中文'],['ja','日语 日本語'],['ko','韩语 한국어'],['fr','法语 Français'],['de','德语 Deutsch'],['es','西班牙语 Español'],['ru','俄语 Русский'],['ar','阿拉伯语'],['th','泰语'],['vi','越南语']];
var btn=document.createElement('button');btn.textContent='📸 拍照识物翻译';btn.style.cssText='position:fixed;right:14px;top:calc(64px + env(safe-area-inset-top));z-index:9996;display:none';
var panel=null,lastResult=null;
function speak(text,lang){if(window.TTSManager){window.TTSManager.initFromGesture&&window.TTSManager.initFromGesture();window.TTSManager.speak(text,lang)}else if(window.speechSynthesis){var u=new SpeechSynthesisUtterance(text);u.lang=lang;speechSynthesis.speak(u)}}
function open(){if(panel){panel.style.display='block';return}
 panel=document.createElement('div');panel.style.cssText='position:fixed;inset:0;z-index:10002;background:var(--ui-bg);color:var(--ui-text);overflow-y:auto;padding:20px 16px 90px';
 panel.innerHTML='<div style="display:flex;justify-content:space-between"><h2 style="margin:0">📸 拍照识物翻译</h2><button id="b5close" style="background:var(--ui-surface-2);color:var(--ui-text);border:0;border-radius:999px;padding:8px 16px">关闭</button></div>'
 +'<p style="color:var(--ui-muted)">拍柜子、耳机、椅子等物体,识别出中文名并翻译。给外国人看就把目标语言切成中文。</p>'
 +'<label style="display:block;background:var(--ui-accent);color:var(--ui-on-accent);text-align:center;border-radius:999px;padding:14px;font-weight:700">📷 拍照 / 选图片<input id="b5file" type="file" accept="image/*" capture="environment" style="display:none"></label>'
 +'<div style="margin:12px 0">翻译成:<select id="b5to" style="padding:10px;border-radius:10px;background:var(--ui-surface);color:var(--ui-text)">'+LANGS.map(function(l){return '<option value="'+l[0]+'">'+l[1]+'</option>'}).join('')+'</select></div>'
 +'<div id="b5prog" style="height:10px;background:var(--ui-surface-2);border-radius:99px;overflow:hidden"><div id="b5bar" style="height:100%;width:0;background:var(--ui-accent);transition:width .3s"></div></div>'
 +'<div id="b5status" style="margin:10px 0;color:var(--ui-accent)"></div><img id="b5img" style="max-width:100%;border-radius:14px"><div id="b5out"></div>';
 document.body.appendChild(panel);
 function $(id){return panel.querySelector('#'+id)}
 $('b5close').onclick=function(){panel.style.display='none'};
 try{var saved=localStorage.getItem('b5-target-lang');if(saved)$('b5to').value=saved}catch(e){}
 $('b5to').onchange=function(){try{localStorage.setItem('b5-target-lang',this.value)}catch(e){} if(lastResult)render(lastResult)};
 function prog(p,t){$('b5bar').style.width=p+'%';$('b5status').textContent=t}
 function render(r){
  var to=$('b5to').value;
  var p=(to==='zh-CN')?Promise.resolve(r.zh):(to==='en'&&r.en)?Promise.resolve(r.en):gtx(r.zh,'zh-CN',to).catch(function(){return r.en||r.zh});
  return p.then(function(target){
   $('b5out').innerHTML='<div style="text-align:center;padding:18px 0"><div style="font-size:40px;font-weight:800">'+esc(target)+'</div>'
   +'<div style="font-size:20px;margin-top:8px">中文:'+esc(r.zh)+(r.en?'　·　English: '+esc(r.en):'')+'</div>'
   +(r.alt&&r.alt.length?'<div style="color:var(--ui-muted);margin-top:6px">也可能是:'+esc(r.alt.join('、'))+'</div>':'')
   +'<div style="color:var(--ui-muted);font-size:12px;margin-top:6px">来源:'+esc(r.src)+(r.prob?' · 置信度 '+Math.round(r.prob*100)+'%':'')+'</div>'
   +'<button id="b5speak" style="margin-top:14px;background:var(--ui-accent);color:var(--ui-on-accent);border:0;border-radius:999px;padding:12px 28px;font-size:16px;font-weight:700">🔊 朗读</button></div>';
   $('b5speak').onclick=function(){speak(target,to)};
  });
 }
 $('b5file').onchange=function(){var f=this.files[0];if(!f)return;var t0=Date.now();lastResult=null;$('b5out').innerHTML='';
  prog(15,'压缩图片加速中…');
  compress(f,1024,0.82).then(function(dataUrl){$('b5img').src=dataUrl;prog(40,'视觉AI识别物体中…');
   return visionRetry(dataUrl);
  }).then(function(r){lastResult=r;prog(90,'翻译中…');return render(r).then(function(){prog(100,'完成,用时 '+((Date.now()-t0)/1000).toFixed(1)+' 秒')})})
  .catch(function(e){prog(100,'识别失败');$('b5out').innerHTML='没识别出来:'+esc(e.message)+'。请让物体占满画面、光线充足再拍;或稍后再试(免费视觉通道可能限流)。'});
 };
}
btn.onclick=open;
function mount(){document.body.appendChild(btn)}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})();
