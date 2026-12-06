const browser = globalThis.browser || globalThis.chrome;

// Leitura heurística e somente leitura do painel "Em campo" do PokeIdle.
const pageBridge = document.createElement("script");
pageBridge.src = browser.runtime.getURL("page-bridge.js");
pageBridge.async = false;
(document.head || document.documentElement).appendChild(pageBridge);
pageBridge.remove();
let contextKeyPromise;
function getContextKey(){
 if(!contextKeyPromise)contextKeyPromise=browser.runtime.sendMessage({type:"GET_CONTEXT_KEY"}).then(result=>result?.key||"context:firefox-default");
 return contextKeyPromise;
}
async function getContextSettings(defaults){
 const key=await getContextKey();
 const stored=await browser.storage.local.get(key);
 const settings={...defaults,...(stored[key]||{})};
 if(Array.isArray(settings.items)){
  settings.items=settings.items.map(item=>item?.id==="hyperPotion"?{...item,id:"ultraPotion"}:item);
 }
 return settings;
}
async function setContextSettings(values){
 const key=await getContextKey();
 const stored=await browser.storage.local.get(key);
 await browser.storage.local.set({[key]:{...(stored[key]||{}),...values}});
}

function visible(el){const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>0&&r.height>0&&s.display!=="none"&&s.visibility!=="hidden"}
function findFieldPanel(){
 const candidates=[...document.querySelectorAll("body *")].filter(el=>el.children.length===0&&el.textContent.trim().toLowerCase()==="em campo"&&visible(el));
 for(const node of candidates){let p=node;for(let i=0;i<6&&p;i++,p=p.parentElement){const t=(p.innerText||"").trim();if(t.length>20&&t.length<2500)return t}}
 return "";
}
function findPokemonSheet(){
 const candidates=[...document.querySelectorAll("body *")].filter(el=>{
  if(!visible(el)||el.children.length===0)return false;
  const text=(el.innerText||"").trim();
  return text.length>120&&text.length<12000&&/stats-base da espécie/i.test(text)&&/(pot[êe]ncia|poder)/i.test(text);
 }).sort((a,b)=>(a.innerText||"").length-(b.innerText||"").length);
 return candidates[0]?(candidates[0].innerText||"").trim():"";
}
function parse(raw){
 const lines=raw.split(/\n+/).map(x=>x.trim()).filter(Boolean);
 let name="",level=null;
 for(const line of lines){
  const m=line.match(/^([A-Za-zÀ-ÿ0-9' .-]+?)\s+(?:Nv\.?|Nível)\s*(\d+)/i);
  if(m){name=m[1].trim();level=Number(m[2]);break}
 }
 return {name,level,raw,readAt:Date.now(),source:"visible-field-panel"};
}
function guideSheet(raw,sheet,parsed){
 if(/(?:^|\n)(?:Nv|Lv)\.?\s*[\d.,]+/i.test(sheet)&&/stats-base da espécie/i.test(sheet))return sheet;
 const combined=`${raw}\n${sheet}`;
 const types=["NORMAL","FIRE","WATER","GRASS","ELECTRIC","ICE","FIGHTING","POISON","GROUND","FLYING","PSYCHIC","BUG","ROCK","GHOST","DRAGON","DARK","STEEL","FAIRY"].filter(type=>new RegExp(`\\b${type}\\b`,"i").test(combined));
 const power=combined.match(/\bP([1-5])\b/i)?.[1]||"1";
 const quality=combined.match(/\bQ\s*([\d.,]+)/i)?.[1]||"1";
 return [parsed.name,`Nv ${parsed.level}`,...types,"Potência",`P${power}`,"Qualidade",quality,"Stats-base da espécie"].join("\n");
}
let lastSavedSignature="";
async function read(){
 const raw=findFieldPanel();
 const sheet=findPokemonSheet();
 if(!raw&&!sheet)return {ok:false,raw:"",sheet:""};
 if(!raw)return {ok:true,raw:"",sheet};
 const result=parse(raw);
 const value={ok:true,...result,sheet:guideSheet(raw,sheet,result)};
 // Só grava quando o Pokémon/ficha mudou de fato (readAt muda sempre e não conta).
 const signature=JSON.stringify([value.name,value.level,value.raw,value.sheet]);
 if(signature!==lastSavedSignature){
  lastSavedSignature=signature;
  await setContextSettings({activePokemon:value});
 }
 return value;
}
browser.runtime.onMessage.addListener(msg=>{if(msg?.type==="READ_ACTIVE_POKEMON")return read()});
async function boot(){
 await read();
}
boot();
// O jogo mexe no DOM várias vezes por segundo: a leitura (que varre a página) roda no máximo
// uma vez por segundo, depois da última mudança do lote.
let readTimer=null;
const observer=new MutationObserver(()=>{
 if(readTimer)return;
 readTimer=setTimeout(()=>{readTimer=null;read()},1000);
});
observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true});

const marketItems={
 pokeball:{categories:["Poke Balls","Pokebolas"],names:["Poke Ball","Great Ball","Super Ball","Ultra Ball","Master Ball"]},
 potion:{categories:["Potions","Poções"],names:["Small Potion","Great Potion","Ultra Potion","Hyper Potion","Ultimate Potion","Golden Potion"]},
 revive:{categories:["Revives","Revivals"],names:["Revive","Max Revive","Full Restore"]}
};
const itemNames={
 pokeball:"Poke Ball",greatball:"Great Ball",superball:"Super Ball",ultraball:"Ultra Ball",masterball:"Master Ball",
 potion:"Small Potion",superPotion:"Great Potion",ultraPotion:"Ultra Potion",hyperPotion:"Hyper Potion",
 ultimatePotion:"Ultimate Potion",goldenPotion:"Golden Potion",revive:"Revive",maxRevive:"Max Revive",fullRestore:"Full Restore"
};
const directPurchaseItems={
 pokeball:{kind:"ball",id:1,unitPrice:5,inventoryKey:"balls"},
 greatball:{kind:"ball",id:2,unitPrice:20,inventoryKey:"balls"},
 superball:{kind:"ball",id:3,unitPrice:50,inventoryKey:"balls"},
 ultraball:{kind:"ball",id:4,unitPrice:130,inventoryKey:"balls"},
 potion:{kind:"item",id:200,unitPrice:50},
 superPotion:{kind:"item",id:201,unitPrice:150},
 ultraPotion:{kind:"item",id:202,unitPrice:400},
 hyperPotion:{kind:"item",id:203,unitPrice:1000},
 ultimatePotion:{kind:"item",id:204,unitPrice:5000},
 revive:{kind:"item",id:205,unitPrice:600},
 maxRevive:{kind:"item",id:206,unitPrice:5000}
};
function findCatalogEntry(catalog,name){
 const expected=normalizeItemName(name);
 return [...(catalog?.balls||[]),...(catalog?.items||[])]
  .find(entry=>normalizeItemName(entry.nome||entry.name||entry.title)===expected);
}
function directConfig(item,catalog){
 const name=itemNames[item.id];
 const entry=findCatalogEntry(catalog,name);
 if(entry){
  const isBall=(catalog?.balls||[]).includes(entry);
  const config={
   kind:isBall?"ball":"item",
   id:Number(entry.id??entry.itemId??entry.item_id),
   unitPrice:Number(isBall?entry.priceGold:entry.npcPrice||entry.priceGold||entry.preco||entry.price)||0,
   inventoryKey:isBall?"balls":"items",
   name
  };
  if(config.id>0&&config.unitPrice>0)return config;
 }
 const known=directPurchaseItems[item.id];
 return known?{...known,inventoryKey:known.inventoryKey||"items",name}:null;
}
function inventoryQuantity(value){
 if(value===undefined||value===null)return undefined;
 if(typeof value==="number")return Number.isFinite(value)?value:undefined;
 if(typeof value==="string"){
  const parsed=parseAmount(value);
  return parsed||value.trim()==="0"?parsed:undefined;
 }
 if(typeof value!=="object")return undefined;
 const quantity=value.qty??value.quantity??value.quantidade??value.qtd??value.amount??value.count??value.estoque;
 return inventoryQuantity(quantity);
}
function inventoryAmount(player,config,fallback=null){
 const inventory=player?.[config?.inventoryKey];
 if(!inventory)return fallback;
 let value=inventory[config.id]??inventory[String(config.id)];
 if(value===undefined&&Array.isArray(inventory)){
  const expected=normalizeItemName(config.name);
  const found=inventory.find(entry=>{
   const entryId=entry?.id??entry?.itemId??entry?.item_id??entry?.codigo;
   const entryName=entry?.nome??entry?.name??entry?.title;
   return String(entryId)===String(config.id)||normalizeItemName(entryName)===expected;
  });
  value=found;
 }
 if(value===undefined&&inventory&&typeof inventory==="object"&&!Array.isArray(inventory)){
  const expected=normalizeItemName(config.name);
  const found=Object.entries(inventory).find(([key,entry])=>{
   const entryId=entry?.id??entry?.itemId??entry?.item_id??entry?.codigo;
   const entryName=entry?.nome??entry?.name??entry?.title;
   return String(key)===String(config.id)||String(entryId)===String(config.id)||normalizeItemName(entryName)===expected;
  });
  value=found?.[1];
 }
 const quantity=inventoryQuantity(value);
 return quantity===undefined?fallback:quantity;
}
let purchaseRunning=false;
const purchaseLocks=new Map();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function normalizeText(value){return String(value||"").replace(/\s+/g," ").trim()}
function normalizeItemName(value){return normalizeText(value).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()}
function visibleButton(text){
 return [...document.querySelectorAll("button")].find(button=>visible(button)&&normalizeText(button.innerText)===text);
}
function parseAmount(value){
 const text=normalizeText(value).replace(/[^\d,.-]/g,"");
 if(!text)return 0;
 return Number(text.includes(",")?text.replace(/\./g,"").replace(",","."):text.replace(/\./g,""))||0;
}
function showPurchaseFeedback(itemName,quantity,total){
 const toast=document.createElement("div");
 toast.textContent=`Compra realizada: ${itemName} ×${quantity} · ${total.toLocaleString("pt-BR")} Gold`;
 Object.assign(toast.style,{
  position:"fixed",right:"18px",bottom:"18px",zIndex:"2147483647",maxWidth:"min(360px,calc(100vw - 36px))",
  padding:"11px 14px",borderRadius:"8px",background:"#1d302c",border:"1px solid #5b9b7a",
  color:"#e8fff1",font:"600 13px system-ui",boxShadow:"0 6px 24px #0008"
 });
 document.documentElement.appendChild(toast);
 setTimeout(()=>toast.remove(),5000);
}
function showPurchaseError(message){
 const toast=document.createElement("div");
 toast.textContent=`Compra não realizada: ${message}`;
 Object.assign(toast.style,{
  position:"fixed",right:"18px",bottom:"18px",zIndex:"2147483647",maxWidth:"min(360px,calc(100vw - 36px))",
  padding:"11px 14px",borderRadius:"8px",background:"#3a2424",border:"1px solid #a56565",
  color:"#ffeaea",font:"600 13px system-ui",boxShadow:"0 6px 24px #0008"
 });
 document.documentElement.appendChild(toast);
 setTimeout(()=>toast.remove(),5000);
}
async function buyDirectly(item,quantity,current){
 const config=item.directConfig;
 if(!config)return {ok:false,unsupported:true};
 const requestId=`${Date.now()}-${Math.random().toString(36).slice(2)}`;
 const result=await new Promise(resolve=>{
  const timeout=setTimeout(()=>{
   window.removeEventListener("message",onMessage);
   resolve({ok:false,error:"Tempo esgotado ao enviar a compra."});
  },3000);
  function onMessage(event){
   if(event.source!==window||event.origin!==location.origin)return;
   const data=event.data;
   if(data?.source!=="pokeidle-assistant-page"||data.type!=="PURCHASE_RESULT"||data.requestId!==requestId)return;
   clearTimeout(timeout);
   window.removeEventListener("message",onMessage);
   resolve(data);
  }
  window.addEventListener("message",onMessage);
  window.postMessage({
   source:"pokeidle-assistant-content",type:"BUY_ITEM",requestId,
   kind:config.kind,id:config.id,qty:quantity
  },location.origin);
 });
 if(!result.ok)return result;
 const expected=current+quantity;
 const deadline=Date.now()+3000;
 while(Date.now()<deadline){
  const snapshot=await getPlayerState();
  const player=snapshot?.player;
  const updated=inventoryAmount(player,config,null);
  if(updated!==null&&updated>=expected)return result;
  await wait(250);
 }
 if(inventoryAmount(await getPlayerState(),config,null)===null)return result;
 return {ok:false,error:"O servidor não confirmou a atualização do estoque."};
}
function getPlayerState(){
 const requestId=`state-${Date.now()}-${Math.random().toString(36).slice(2)}`;
 return new Promise(resolve=>{
  const timeout=setTimeout(()=>{
   window.removeEventListener("message",onMessage);
   resolve(null);
  },1500);
  function onMessage(event){
   if(event.source!==window||event.origin!==location.origin)return;
   const data=event.data;
   if(data?.source!=="pokeidle-assistant-page"||data.type!=="PLAYER_STATE"||data.requestId!==requestId)return;
   clearTimeout(timeout);
   window.removeEventListener("message",onMessage);
   resolve(data.ok?{player:data.player,catalog:data.catalog}:null);
  }
  window.addEventListener("message",onMessage);
  window.postMessage({source:"pokeidle-assistant-content",type:"GET_PLAYER_STATE",requestId},location.origin);
 });
}
async function syncItemInventory(){
 const snapshot=await getPlayerState();
 const player=snapshot?.player;
 if(!player)return {ok:false,items:[]};
 const settings=await getContextSettings({items:[]});
 const items=Array.isArray(settings.items)?settings.items:[];
 let changed=false;
 const synced=items.map(item=>{
  const config=directConfig(item,snapshot.catalog);
  if(!config)return item;
  const inventory=player[config.inventoryKey];
  if(!inventory)return item;
  const current=inventoryAmount(player,config,Number(item.current||0));
  if(Number(item.current||0)===current)return item;
  changed=true;
  return {...item,current};
 });
 if(changed)await setContextSettings({items:synced});
 return {ok:true,items:synced};
}
browser.runtime.onMessage.addListener(msg=>{
 if(msg?.type==="GET_CONTEXT_KEY")return getContextKey().then(key=>({key}));
 if(msg?.type==="SYNC_ITEM_INVENTORY")return syncItemInventory();
});
function marketCard(root,name){
 const label=[...root.querySelectorAll("*")].find(el=>el.children.length===0&&normalizeText(el.textContent)===name);
 if(!label)return null;
 for(let parent=label;parent&&parent!==root;parent=parent.parentElement){
  const input=parent.querySelector('input[type="number"]');
  const buy=[...parent.querySelectorAll("button")].find(button=>/^(Buy|Comprar)\b/i.test(normalizeText(button.innerText)));
  if(input&&buy)return {parent,input,buy};
 }
 return null;
}
async function openMarket(){
 let root=document.querySelector('[data-modal="market"]');
 if(root&&visible(root))return root;
 const button=visibleButton("Market");
 if(!button)throw Error("Não encontrei o botão Market.");
 button.click();
 await wait(350);
 root=document.querySelector('[data-modal="market"]');
 if(!root||!visible(root))throw Error("A tela Market não abriu.");
 return root;
}
async function selectMarketCategory(root,categories){
 const button=[...root.querySelectorAll("button")].find(candidate=>categories.some(category=>normalizeText(candidate.innerText).startsWith(category)));
 if(!button)throw Error(`Categoria não encontrada: ${categories.join(" / ")}.`);
 button.click();
 await wait(250);
}
function currentGold(root){
 const coinImage=root.querySelector('img[alt="ouro"]');
 return coinImage?parseAmount(coinImage.parentElement?.innerText):0;
}
async function buyConfiguredItems(){
 if(purchaseRunning)return;
 purchaseRunning=true;
 try{
  const settings=await getContextSettings({items:[],reserveGold:0,spendLimit:0});
  const selected=(Array.isArray(settings.items)?settings.items:[])
   .filter(item=>Number(item.target)>0&&Number(item.min)>=0&&Number(item.target)>=Number(item.min)&&itemNames[item.id]);
  if(!selected.length)return;
  let root=null;
  const snapshot=await getPlayerState();
  const player=snapshot?.player;
  let spent=0;
  for(const item of selected){
   const name=itemNames[item.id];
   const group=name.includes("Potion")?"potion":name.includes("Revive")||name==="Full Restore"?"revive":"pokeball";
   const config=marketItems[group];
   const direct=directConfig(item,snapshot?.catalog);
   let current=Number(item.current||0);
   let unitPrice=direct?.unitPrice||0;
   if(direct&&!player){
    console.warn("[PokeIdle Assistant] estado do jogador indisponível; compra direta adiada.");
    continue;
   }
   if(!direct){
    if(!root)root=await openMarket();
    await selectMarketCategory(root,config.categories);
    const card=marketCard(root,name);
    if(!card)continue;
    const text=normalizeText(card.parent.innerText);
    const match=text.match(/(?:you have|você tem)\s*[×x]\s*([\d.,]+)/i);
    current=match?parseAmount(match[1]):0;
    const priceText=[...card.parent.querySelectorAll("img[alt='ouro']")][0]?.parentElement?.innerText;
    unitPrice=parseAmount(priceText);
   }else if(direct){
    current=inventoryAmount(player,direct,current);
   }
   const quantity=Math.max(0,Math.floor(item.target-current));
   if(current>item.min||quantity===0)continue;
   if(purchaseLocks.has(item.id))continue;
   if(!unitPrice)continue;
   const availableGold=root?currentGold(root):Number(player?.gold??player?.ouro??Infinity);
   const remainingBudget=settings.spendLimit>0?settings.spendLimit-spent:Infinity;
   const affordable=Math.floor(Math.min(quantity,(availableGold-Number(settings.reserveGold||0)-spent)/unitPrice,remainingBudget/unitPrice));
   if(affordable<=0)continue;
   if(direct){
    const lock=setTimeout(()=>purchaseLocks.delete(item.id),12000);
    purchaseLocks.set(item.id,lock);
    const result=await buyDirectly({...item,directConfig:direct},affordable,current);
    if(!result.ok){
     clearTimeout(lock);
     purchaseLocks.delete(item.id);
     if(!result.unsupported)console.warn("[PokeIdle Assistant] compra direta falhou:",result.error);
     if(!result.unsupported)showPurchaseError(result.error||"o servidor recusou a solicitação.");
     continue;
    }
    showPurchaseFeedback(name,affordable,affordable*unitPrice);
   }else{
    const card=marketCard(root,name);
    card.input.value=String(affordable);
    card.input.dispatchEvent(new Event("input",{bubbles:true}));
    card.input.dispatchEvent(new Event("change",{bubbles:true}));
    card.buy.click();
   }
   spent+=affordable*unitPrice;
   await wait(500);
  }
 }catch(error){
  console.warn("[PokeIdle Assistant] compra automática interrompida:",error);
 }finally{
  purchaseRunning=false;
 }
}
setInterval(buyConfiguredItems,5000);
setInterval(syncItemInventory,5000);
syncItemInventory().then(buyConfiguredItems);
buyConfiguredItems();
