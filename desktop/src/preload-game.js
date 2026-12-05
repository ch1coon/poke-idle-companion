// Cola do Electron para as abas das contas. Vai concatenado depois de ext-shim.js,
// ext-runner.js e isolated-bundle.js em build/desktop-preload.js (sandbox + contextIsolation:
// este código roda num mundo isolado, como o content script de uma extensão).
(function () {
  'use strict';
  const { ipcRenderer, webFrame } = require('electron');

  const isTop = window === window.top;
  const info = ipcRenderer.sendSync('pih:frame-init', { url: location.href, isTop });
  if (!info || !info.enabled) return;

  const listeners = new Set();
  ipcRenderer.on('pih:event', (_e, ev) => { for (const fn of listeners) fn(ev); });
  const transport = {
    call: (method, args) => ipcRenderer.invoke('pih:call', method, args),
    onEvent: (fn) => listeners.add(fn),
  };

  globalThis.__pihRunner.start({
    transport,
    isTop,
    url: location.href,
    platformOs: info.platformOs,
    baseUrlFor: (extId) => `pihext://${extId}/`,
    execMain(ext, file) {
      const code = info.mainCode[`${ext.extId}|${file}`];
      if (!code) return;
      // Fora da CSP da página e antes de qualquer <script> dela (testado no pokeidle.io).
      webFrame.executeJavaScript(`${code}\n//# sourceURL=pihext://${ext.extId}/${file}`)
        .catch((e) => console.error('[pih]', ext.extId, file, e));
    },
    insertCSS(text) { webFrame.insertCSS(text); },
  });
})();
