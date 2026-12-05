// Cola do Electron para páginas de extensão (popup e background). Vai concatenado depois de
// ext-shim.js em build/desktop-extpage-preload.js. Roda com contextIsolation:false, então
// chrome/browser ficam visíveis para o popup.js/background.js como numa extensão de verdade.
(function () {
  'use strict';
  const { ipcRenderer } = require('electron');
  const info = ipcRenderer.sendSync('pih:extpage-init', { url: location.href });
  if (!info) return;

  const listeners = new Set();
  ipcRenderer.on('pih:event', (_e, ev) => { for (const fn of listeners) fn(ev); });
  const transport = {
    call: (method, args) => ipcRenderer.invoke('pih:call', method, args),
    onEvent: (fn) => listeners.add(fn),
  };
  const api = globalThis.__pihCreateExtApi({
    extId: info.extId, manifest: info.manifest, role: info.role, transport,
    baseUrl: `pihext://${info.extId}/`, platformOs: info.platformOs,
  });
  for (const name of ['chrome', 'browser']) {
    Object.defineProperty(window, name, { value: api, configurable: true, writable: true });
  }
})();
