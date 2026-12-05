'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('companion', {
  onState: (fn) => ipcRenderer.on('shell:state', (_e, s) => fn(s)),
  action: (name, payload) => ipcRenderer.send('shell:action', name, payload),
});
