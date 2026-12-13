// 多外观主题：设置页注入选择器，localStorage 持久保存
(function(){
  var KEY="appearance-theme";
  var THEMES=[
    ["glacier","默认浅蓝白","#e8f2f8","#1f6fae","#a8d2ec"],
    ["snow","雪山白","#eef2f6","#2e6ea6","#c9d8e6"],
    ["deepblue","深空蓝","#04122e","#0a7cff","#54c2ff"],
    ["deepblack","深空黑","#06080c","#93c7ee","#202a38"],
        ["warm","暖阳橙","#f7efe7","#b45a24","#f0c9a3"],
    ["sakura","樱花粉","#f8eef2","#b04a72","#f2c4d6"],
    ["forest","森林绿","#0a140f","#7fd6a8","#21392c"]
  ];
  var DARK={deepblue:1,deepblack:1,forest:1};
  function modeOf(v){return DARK[v]?"dark":"light";}
  function current(){var v="glacier";try{v=localStorage.getItem(KEY)||"glacier";}catch(e){}return THEMES.some(function(t){return t[0]===v;})?v:"glacier";}
  var asserting=false;
  function apply(v){
    v=THEMES.some(function(t){return t[0]===v;})?v:"glacier";
    var mode=modeOf(v);asserting=true;
    document.documentElement.setAttribute("data-appearance",v);
    document.documentElement.setAttribute("data-theme-mode",mode);
    document.documentElement.setAttribute("data-theme",mode);
    document.documentElement.style.colorScheme=mode;
    asserting=false;
    try{localStorage.setItem(KEY,v||"");}catch(e){}
    var meta=document.querySelector('meta[name="theme-color"]');
    var t=THEMES.filter(function(x){return x[0]===v;})[0];
    if(meta&&t)meta.setAttribute("content",t[2]);
    document.querySelectorAll(".theme-swatch").forEach(function(b){
      b.setAttribute("aria-pressed",String(b.dataset.theme===v));
    });
    try{document.dispatchEvent(new CustomEvent("appearance-theme-change",{detail:{theme:v,mode:mode}}));}catch(e){}
  }
  window.AppearanceTheme={apply:apply,list:THEMES,current:current,modeOf:modeOf,
    onChange:function(fn){document.addEventListener("appearance-theme-change",function(e){fn(e.detail);});}};
  window.addEventListener("storage",function(e){if(e.key===KEY)apply(e.newValue||"glacier");});
  /* React 外观模式(auto/light/dark)会写 data-theme;主题为唯一来源,外部改动一律回正 */
  new MutationObserver(function(){
    if(asserting)return;
    var v=current(),mode=modeOf(v),h=document.documentElement;
    if(h.getAttribute("data-theme")!==mode||h.getAttribute("data-theme-mode")!==mode||h.getAttribute("data-appearance")!==v)apply(v);
  }).observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","data-theme-mode","data-appearance"]});
  function picker(){
    var cur="glacier";try{cur=localStorage.getItem(KEY)||"glacier";}catch(e){}
    var wrap=document.createElement("div");wrap.className="theme-picker";wrap.id="themePicker";
    wrap.innerHTML="<h4>外观主题（全站统一）</h4><p>选一套配色，立即生效并记住。明暗由这里选的主题决定，全站所有页面跟随；上方「外观模式」不再独立控制明暗。</p>";
    var grid=document.createElement("div");grid.className="theme-grid";
    THEMES.forEach(function(t){
      var b=document.createElement("button");b.type="button";b.className="theme-swatch";b.dataset.theme=t[0];
      b.setAttribute("aria-pressed",String(t[0]===cur));
      b.innerHTML='<span class="dots"><i style="background:'+t[2]+'"></i><i style="background:'+t[3]+'"></i><i style="background:'+t[4]+'"></i></span><span>'+t[1]+"</span>";
      b.onclick=function(){apply(t[0]);};
      grid.appendChild(b);
    });
    wrap.appendChild(grid);return wrap;
  }

  function ensureOrb(){
    if(document.getElementById("deepOrb"))return;
    var h1=document.querySelector("h1");
    if(!h1||(h1.textContent||"").trim()!=="翻译")return;
    var header=h1.closest("header")||h1.parentElement;
    if(!header||!header.parentElement)return;
    var wrap=document.createElement("div");wrap.className="deep-orb-wrap";wrap.id="deepOrb";wrap.setAttribute("aria-hidden","true");
    wrap.innerHTML='<div class="deep-orb"><span>文A</span></div>';
    header.parentElement.insertBefore(wrap,header.nextSibling);
  }
  function inject(){
    ensureOrb();
    /* S03 bug9: 只认设置页里可见的、文本恰为「外观模式」的标签;
       功能指南里的「外观模式 / 语速 / 发音人」等文案不得误匹配,
       否则选择器会被注入折叠的 DETAILS(#featureGuideCard) 后消失。 */
    var els=document.querySelectorAll("p,div,span,h1,h2,h3");
    var anchor=null,card=null;
    for(var i=0;i<els.length;i++){
      var e=els[i];
      if((e.textContent||"").trim()!=="外观模式")continue;
      if(e.closest("#featureGuideCard,details,.fg-item"))continue;
      if(!e.offsetParent||e.getBoundingClientRect().width===0)continue;
      var c=e.closest(".card");
      if(!c||!c.offsetParent)continue;
      anchor=e;card=c;break;
    }
    if(!card)return;
    var existing=document.getElementById("themePicker");
    if(existing){
      if(card.contains(existing)&&existing.offsetParent)return;
      existing.remove(); /* 已被误注入隐藏处: 移除后在正确卡片重注入(自愈) */
    }
    if(!document.getElementById("appearanceModeNote")){
      var note=document.createElement("p");note.id="appearanceModeNote";note.textContent="明暗已由下方「外观主题」统一决定，此处跟随系统/浅色/深色不再独立生效。";note.style.cssText="font-size:12px;opacity:.72;margin:4px 0 0;line-height:1.6";anchor.parentElement&&anchor.parentElement.appendChild(note);
    }
    card.appendChild(picker());
  }
  var cur="glacier";try{if(!localStorage.getItem("appearance-default-v53")){localStorage.setItem(KEY,"glacier");localStorage.setItem("appearance-default-v53","1");}cur=localStorage.getItem(KEY)||"glacier";}catch(e){}
  apply(cur);
  new MutationObserver(function(){inject();}).observe(document.documentElement,{childList:true,subtree:true});
  if(document.readyState!=="loading")inject();
  else document.addEventListener("DOMContentLoaded",inject);
})();
