(function(){
 function enviarReady(){window.parent.postMessage({source:"pokeidle-assistant-guide",type:"GUIDE_READY"},"*")}
 function aplicar(data){
  const ficha=document.querySelector("#ph-ficha");
  const nivel=document.querySelector("#ph-nivel");
  if(!ficha||!nivel){setTimeout(()=>aplicar(data),200);return}
  const fallback=`${data.name}\nNv ${data.level}\nPotência\nP1\nQualidade\n1\nStats-base da espécie`;
  const hasHeader=data.sheet&&/(?:^|\n)(?:Nv|Lv)\.?\s*[\d.,]+/i.test(data.sheet);
  ficha.value=hasHeader?data.sheet:fallback;
  ficha.dispatchEvent(new Event("input",{bubbles:true}));
  nivel.value=String(data.level||"");
  nivel.dispatchEvent(new Event("input",{bubbles:true}));
 }
 window.addEventListener("message",event=>{
  if(event.data?.source!=="pokeidle-assistant"||event.data.type!=="SYNC_GUIDE_HUNT")return;
  aplicar(event.data);
 });
 let ultimaAssinatura="";
 function enviarRanking(){
  const tabela=document.querySelector("#ph-saida .ph-tabela");
  if(!tabela)return;
  const rows=[...tabela.querySelectorAll("tbody tr")].map(row=>[...row.cells].map(cell=>(cell.innerText||"").replace(/\s+/g," ").trim()));
  if(!rows.length)return;
  const top=(document.querySelector("#ph-saida .ph-melhor")?.innerText||"").replace(/\s+/g," ").trim();
  const assinatura=JSON.stringify([top,rows]);
  if(assinatura===ultimaAssinatura)return;
  ultimaAssinatura=assinatura;
  window.parent.postMessage({source:"pokeidle-assistant-guide",type:"GUIDE_RANKING",top,rows},"*");
 }
 new MutationObserver(enviarRanking).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",enviarReady,{once:true});
 else enviarReady();
})();
