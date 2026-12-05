// Cola do Android. Vai no fim de build/android-inject.js, injetado com
// WebViewCompat.addDocumentStartJavaScript. Aqui não existe mundo isolado: tudo roda no mundo
// da página, e o canal com o app é o objeto __pihNative de addWebMessageListener.
//
// Dois modos, decididos pelo app antes deste script (window.__pihPage):
//   content  (padrão) contas do jogo e iframes de sites com content_scripts
//   extpage  popup/background de uma extensão: só cria chrome.* e não roda content scripts
(function () {
  'use strict';
  const port = window.__pihNative;
  if (!port) return;

  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  port.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.kind === 'reply') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
    } else if (m.kind === 'event') {
      for (const fn of listeners) { try { fn(m.event); } catch (e) { console.error('[pih]', e); } }
    }
  };
  const transport = {
    call(method, args) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        port.postMessage(JSON.stringify({ id, method, args }));
      });
    },
    onEvent(fn) { listeners.add(fn); },
  };

  const page = window.__pihPage;
  if (page && page.role && page.role !== 'content') {
    const ext = (globalThis.__pihBundle || []).find((e) => e.extId === page.extId);
    const api = globalThis.__pihCreateExtApi({
      extId: page.extId, manifest: ext ? ext.manifest : {}, role: page.role, transport,
      baseUrl: `https://appassets.androidplatform.net/assets/ext/${page.extId}/`, platformOs: 'android',
    });
    Object.defineProperty(window, 'chrome', { value: api, configurable: true, writable: true });
    Object.defineProperty(window, 'browser', { value: api, configurable: true, writable: true });
    // Destino de mensagens só depois do load: aí background.js/popup.js já têm os ouvintes.
    const register = () => transport.call('ctx.register', { extId: page.extId, role: page.role, url: location.href });
    if (document.readyState === 'complete') register(); else window.addEventListener('load', register, { once: true });
    return;
  }

  globalThis.__pihRunner.start({
    transport,
    // Iframes de sites com content_scripts dentro de páginas de extensão (o guia de hunts do
    // popup) também recebem os scripts: o app marca isso com __pihInjectSubframes.
    isTop: window === window.top || !!window.__pihInjectSubframes,
    url: location.href,
    platformOs: 'android',
    baseUrlFor: (extId) => `https://appassets.androidplatform.net/assets/ext/${extId}/`,
    execMain(_ext, _file, fn) { if (typeof fn === 'function') fn.call(window); },
    insertCSS(text) {
      const st = document.createElement('style');
      st.textContent = text;
      (document.head || document.documentElement).appendChild(st);
    },
  });
})();
