const browser = globalThis.browser || globalThis.chrome;

browser.runtime.onInstalled.addListener(()=>{});

browser.runtime.onMessage.addListener(async (message,sender)=>{
 if(message?.type!=="GET_CONTEXT_KEY")return undefined;
 const tabId=message.tabId;
 let cookieStoreId=sender?.tab?.cookieStoreId;
 if(typeof tabId==="number"){
  try{cookieStoreId=(await browser.tabs.get(tabId)).cookieStoreId}catch(error){console.warn("[PokeIdle Assistant] não foi possível identificar o container:",error)}
 }
 return {key:`context:${cookieStoreId||"firefox-default"}`};
});