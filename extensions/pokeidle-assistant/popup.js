const browser = globalThis.browser || globalThis.chrome;

const itemIconRoot="https://pokeidle.io/assets/site/assets/";
const catalog=[
 ["pokeball","Poke Ball",`${itemIconRoot}ui/ball-poke.png`,0,0,0],
 ["greatball","Great Ball",`${itemIconRoot}ui/ball-great.png`,0,0,0],
 ["superball","Super Ball","https://pokeidle.io/img/ball-super.png",0,0,0],
 ["ultraball","Ultra Ball",`${itemIconRoot}ui/ball-ultra.png`,0,0,0],
 ["potion","Small Potion",`${itemIconRoot}markitems/small_potion.png`,0,0,0],
 ["superPotion","Great Potion",`${itemIconRoot}markitems/great_potion.png`,0,0,0],
 ["ultraPotion","Ultra Potion",`${itemIconRoot}markitems/ultra_potion.png`,0,0,0],
 ["hyperPotion","Hyper Potion",`${itemIconRoot}markitems/hyper_potion.png`,0,0,0],
 ["ultimatePotion","Ultimate Potion",`${itemIconRoot}markitems/ultimate_potion.png`,0,0,0],
 ["goldenPotion","Golden Potion","https://pokeidle.io/img/itens/golden-potion.png",0,0,0],
 ["revive","Revive",`${itemIconRoot}markitems/revive.png`,0,0,0],
 ["maxRevive","Max Revive",`${itemIconRoot}markitems/max_revive.png`,0,0,0]
];
const ITEMS_SCHEMA_VERSION=2;
const defaults={huntEnabled:false,huntGoal:"balanced",activePokemon:null,rmtEnabled:false,discount:50,reserveGold:0,spendLimit:0,itemsDefaultsVersion:ITEMS_SCHEMA_VERSION,items:catalog.map(([id,name,icon,current,min,target])=>({id,name,icon,current,min,target,selected:false,custom:false}))};
const $=id=>document.getElementById(id);let state,saveTimer;
let storageKey="context:firefox-default";
async function getContextKey(tab){
 if(!tab?.id)return storageKey;
 try{
  const result=await browser.tabs.sendMessage(tab.id,{type:"GET_CONTEXT_KEY"});
  return result?.key||storageKey;
 }catch(error){console.warn("[PokeIdle Assistant] não foi possível identificar o container:",error);return storageKey}
}
async function getContextSettings(defaults){
 const stored=await browser.storage.local.get(storageKey);
 return {...defaults,...(stored[storageKey]||{})};
}
async function setContextSettings(values){
 const stored=await browser.storage.local.get(storageKey);
 await browser.storage.local.set({[storageKey]:{...(stored[storageKey]||{}),...values}});
}
function msg(id,s){$(id).textContent=s;setTimeout(()=>$(id).textContent="",2600)}
function safe(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function syncGuideFrame(){
 const frame=$("huntGuideFrame");
 const current=state?.activePokemon;
 if(!frame?.contentWindow||!current?.name)return;
 frame.contentWindow.postMessage({
  source:"pokeidle-assistant",
  type:"SYNC_GUIDE_HUNT",
  name:current.name,
  level:Number(current.level)||null,
  sheet:current.sheet||""
 },"https://pokeidleguide.io");
 $("huntStatus").textContent=current.sheet?"Ficha enviada":"Nome e nível enviados";
}
function renderOfficialRanking(data){
 const root=$("huntNativeRanking");
 const rows=Array.isArray(data?.rows)?data.rows:[];
 if(!rows.length){root.innerHTML='<p class="hunt-note">O guia ainda não terminou o cálculo. Abra a ficha completa e atualize novamente.</p>';return}
 const cells=row=>row.map(cell=>`<td>${safe(cell)}</td>`).join("");
 root.innerHTML=`${data.top?`<div class="hunt-note"><strong>Melhor hunt:</strong> ${safe(data.top)}</div>`:""}<table><thead><tr><th>#</th><th>Hunt</th><th>Principal</th><th>Abates/h</th><th>Mata em</th><th>Risco</th><th>Outro</th></tr></thead><tbody>${rows.map((row,index)=>`<tr class="${index===0?"hunt-top":""}">${cells(row)}</tr>`).join("")}</tbody></table>`;
 $("huntStatus").textContent=`${rows.length} resultados oficiais`;
}
async function refreshHuntRanking(){
 $("huntStatus").textContent="Lendo ficha";
 try{
  const [tab]=await browser.tabs.query({active:true,currentWindow:true});
  if(tab?.id&&tab.url?.startsWith("https://pokeidle.io/")){
   const result=await browser.tabs.sendMessage(tab.id,{type:"READ_ACTIVE_POKEMON"});
   if(result?.name){state.activePokemon=result;await setContextSettings({activePokemon:result})}
  }
  if(!state.activePokemon?.name)throw Error("Não consegui detectar o Pokémon atual.");
  $("huntNativeRanking").innerHTML='<p class="hunt-note">Calculando com o motor oficial…</p>';
  syncGuideFrame();
 }catch(error){
  $("huntStatus").textContent="Indisponível";
  $("huntNotice").textContent=error.message;
 }
 window.addEventListener("message",event=>{
  if(event.source!==$("huntGuideFrame")?.contentWindow||event.data?.source!=="pokeidle-assistant-guide"||event.data.type!=="GUIDE_RANKING")return;
  renderOfficialRanking(event.data);
 });
}
function renderItems(){
 const root=$("itemCards");root.innerHTML="";
 state.items.forEach(item=>{
  const configured=Number(item.target)>0;
  const el=document.createElement("div");el.className="item"+(configured?" selected":"");el.innerHTML=
  `<span class="item-check">${configured?"●":""}</span><div class="item-top"><span class="item-icon">${String(item.icon).startsWith("http")?`<img src="${safe(item.icon)}" alt="">`:safe(item.icon)}</span><span class="item-name">${safe(item.name)}</span></div><div class="item-qty">Na mochila: ${Number(item.current||0).toLocaleString("pt-BR")}</div><div class="item-config"><label>Comprar ao chegar em<input type="number" min="0" data-id="${safe(item.id)}" data-prop="min" value="${item.min}"></label><label>Quantidade desejada<input type="number" min="0" data-id="${safe(item.id)}" data-prop="target" value="${item.target}"></label></div>`;
  root.appendChild(el);
 });
 updateCount();
}
function updateCount(){const n=state.items.filter(x=>Number(x.target)>0).length;$("selectedCount").textContent=`${n} configurado${n===1?"":"s"}`}
function scheduleSave(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>save(false),400)}
async function save(shouldRender=true){
 document.querySelectorAll("[data-id]").forEach(el=>{
  const it=state.items.find(x=>x.id===el.dataset.id);
  if(!it)return;
  it[el.dataset.prop]=Math.max(0,Number(el.value)||0);
 });
 state.rmtEnabled=$("rmtEnabled").checked;state.discount=Math.min(100,Math.max(1,Number($("discount").value)||50));
 state.reserveGold=Number($("reserveGold").value)||0;state.spendLimit=Number($("spendLimit").value)||0;
 state.rmtReserve=Number($("rmtReserve").value)||0;state.rmtLimit=Number($("rmtLimit").value)||0;
 state.activePokemon=state.activePokemon||null;
 await setContextSettings(state);msg("saveStatus","Configurações salvas.");if(shouldRender)renderItems();
}
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>{document.querySelectorAll(".tab,.page").forEach(x=>x.classList.remove("active"));b.classList.add("active");$(b.dataset.tab).classList.add("active")}));
$("saveAll").addEventListener("click",save);
$("refreshHunt").addEventListener("click",refreshHuntRanking);
$("huntGuideFrame").addEventListener("load",syncGuideFrame);
$("itemCards").addEventListener("input",scheduleSave);
["reserveGold","spendLimit","rmtEnabled","discount","rmtReserve","rmtLimit"].forEach(id=>$(id).addEventListener("input",scheduleSave));
$("rmtEnabled").addEventListener("change",scheduleSave);
$("addCustom").addEventListener("click",()=>{const name=$("customName").value.trim();if(!name)return;state.items.push({id:"custom_"+Date.now(),name,icon:"🎒",current:0,min:0,target:0,selected:false,custom:true});$("customName").value="";renderItems();scheduleSave()});
async function init(){
 const [tab]=await browser.tabs.query({active:true,currentWindow:true});
 storageKey=await getContextKey(tab);
 const d=await getContextSettings(defaults);state={...defaults,...d};
 const defaultItems=new Map(defaults.items.map(item=>[item.id,item]));
 const migrateItems=d.itemsDefaultsVersion!==ITEMS_SCHEMA_VERSION;
 const storedItems=Array.isArray(d.items)?d.items:[];
 const storedById=new Map(storedItems.map(item=>[item?.id,item]));
 const officialItems=defaults.items.map(base=>{
  const legacyItem=base.id==="ultraPotion"?storedById.get("hyperPotion"):null;
  const item=storedById.get(base.id)||legacyItem||{};
  return {
   ...base,
   ...item,
   name:base.name,
   icon:base.icon,
   min:migrateItems?0:Number(item.min)||0,
   target:migrateItems?0:Number(item.target)||0,
   current:migrateItems?0:Number(item.current)||0,
   selected:Boolean(item.selected),
   custom:false
  };
 });
 const customItems=storedItems.filter(item=>item&&item.id!=="hyperPotion"&&(!defaultItems.has(item.id)||item.custom||String(item.id).startsWith("custom_")));
 state.items=[...officialItems,...customItems];
 state.itemsDefaultsVersion=ITEMS_SCHEMA_VERSION;
 const storedIds=storedItems.map(item=>item?.id).join("|");
 const currentIds=state.items.map(item=>item.id).join("|");
 if(migrateItems||storedIds!==currentIds)await setContextSettings({items:state.items,itemsDefaultsVersion:ITEMS_SCHEMA_VERSION});
 $("rmtEnabled").checked=!!state.rmtEnabled;$("discount").value=state.discount||50;
 $("reserveGold").value=state.reserveGold||0;$("spendLimit").value=state.spendLimit||0;
 $("rmtReserve").value=state.rmtReserve||0;$("rmtLimit").value=state.rmtLimit||0;
 const connected=tab?.url?.startsWith("https://pokeidle.io/");
 if(connected){
  try{
   const synced=await browser.tabs.sendMessage(tab.id,{type:"SYNC_ITEM_INVENTORY"});
   if(Array.isArray(synced?.items)&&synced.items.length){
    const syncedById=new Map(synced.items.map(item=>[item?.id,item]));
    const syncedOfficial=defaults.items.map(base=>({...base,...(syncedById.get(base.id)||{}),name:base.name,icon:base.icon,custom:false}));
    const syncedCustom=synced.items.filter(item=>item&&(!defaultItems.has(item.id)||item.custom||String(item.id).startsWith("custom_")));
    state.items=[...syncedOfficial,...syncedCustom];
   }
  }catch(error){console.warn("[PokeIdle Assistant] não foi possível sincronizar o inventário:",error)}
 }
 renderItems();
 $("connection").textContent=connected?"PokeIdle aberto":"Abra o PokeIdle";$("connection").className="pill "+(connected?"":"muted");
 refreshHuntRanking();
}
init();