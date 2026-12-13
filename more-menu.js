// Unified "更多" entry: collect ALL floating buttons (incl. inside fixed roots).
(function(){
  var LABELS=["天气","Pro 功能","学习","词典","通话翻译","Pro 视觉","AI 助手","启用朗读","方言翻译","AI智能中心","设置中心","记忆与质量","数据与术语","高级工具","快速拍照翻译","拍照识物翻译","创新实验室","创新二期","识别语言"];
  function isFloating(b){
    var el=b;
    while(el && el!==document.body){ var pos=getComputedStyle(el).position; if(pos==="fixed"||(pos==="absolute"&&el.dataset&&el.dataset.b10)) return true; el=el.parentElement; }
    return false;
  }
  function collect(){
    var btns=[];
    document.querySelectorAll("button").forEach(function(b){
      var t=(b.textContent||"").trim();
      if(b.id!=="moreBtn" && b.id!=="accountBtn" && !b.closest("#moreMenu") && isFloating(b) && LABELS.some(function(l){return t.indexOf(l)>=0;})) btns.push(b);
    });
    return btns;
  }
  function init(){
    if(document.getElementById("moreBtn"))return;
    var btn=document.createElement("button");btn.id="moreBtn";btn.textContent="☰ 更多";
    btn.style.cssText="position:absolute;right:14px;top:calc(64px + env(safe-area-inset-top));z-index:9998;background:var(--ui-surface-2);color:var(--ui-text);border:1px solid var(--ui-border);border-radius:999px;padding:8px 14px;font-weight:600;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.35)";
    var menu=document.createElement("div");menu.id="moreMenu";
    menu.style.cssText="position:absolute;right:14px;top:calc(108px + env(safe-area-inset-top));z-index:9999;background:var(--ui-surface);border:1px solid var(--ui-border);border-radius:16px;padding:8px;display:none;min-width:190px;max-height:calc(100dvh - 130px);overflow-y:auto;box-shadow:0 12px 32px rgba(0,0,0,.45)";
    document.body.appendChild(btn);document.body.appendChild(menu);
    function refresh(){
      var btns=collect();menu.innerHTML="";
      btns.forEach(function(b){
        b.style.setProperty("display","none","important");
        var item=document.createElement("button");
        item.textContent=(b.textContent||"").trim();
        item.style.cssText="display:block;width:100%;text-align:left;background:none;border:0;color:var(--ui-text);padding:12px 14px;font-size:15px;border-radius:10px";
        item.onclick=function(){menu.style.display="none";b.click();};
        menu.appendChild(item);
      });
      if(!btns.length)menu.innerHTML='<div style="color:var(--ui-muted);padding:12px">暂无更多功能</div>';
      // 文字大小调节
      var cur=(window.__fontScale?window.__fontScale.get():100);
      var sec=document.createElement("div");
      sec.style.cssText="border-top:1px solid var(--ui-border);margin-top:6px;padding:10px 14px 6px";
      sec.innerHTML='<div style="color:var(--ui-text);font-size:15px;font-weight:600;margin-bottom:8px">🔠 文字大小 <span id="fsVal" style="color:var(--ui-muted);font-weight:400">'+cur+'%</span></div>';
      var row=document.createElement("div");row.style.cssText="display:flex;gap:6px;margin-bottom:8px";
      [["小",90],["中",100],["大",115],["特大",130]].forEach(function(p){
        var b=document.createElement("button");b.textContent=p[0];b.dataset.fs=p[1];
        b.style.cssText="flex:1;padding:9px 0;border-radius:10px;border:1px solid var(--ui-border);background:"+(cur===p[1]?"var(--ui-accent)":"var(--ui-surface-2)")+";color:var(--ui-on-accent);font-size:14px";
        b.onclick=function(e){e.stopPropagation();if(window.__fontScale)window.__fontScale.set(p[1]);refresh();menu.style.display="block";};
        row.appendChild(b);
      });
      sec.appendChild(row);
      var slider=document.createElement("input");slider.type="range";slider.min=80;slider.max=140;slider.step=5;slider.value=cur;
      slider.style.cssText="width:100%;accent-color:var(--ui-accent)";
      slider.onclick=function(e){e.stopPropagation();};
      slider.oninput=function(e){e.stopPropagation();var v=window.__fontScale?window.__fontScale.set(+slider.value):+slider.value;var el=sec.querySelector("#fsVal");if(el)el.textContent=v+"%";};
      sec.appendChild(slider);
      menu.appendChild(sec);
    }
    btn.onclick=function(e){e.stopPropagation();refresh();menu.style.display=menu.style.display==="none"?"block":"none";};
    document.addEventListener("click",function(e){if(!menu.contains(e.target)&&e.target!==btn)menu.style.display="none";});
    setInterval(function(){if(menu.style.display==="none")refresh();},1500);refresh();
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",function(){setTimeout(init,500);});
  else setTimeout(init,500);
})();
