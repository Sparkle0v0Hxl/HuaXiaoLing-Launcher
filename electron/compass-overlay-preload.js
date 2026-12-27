'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('compassApi', {
  getState: () => ipcRenderer.invoke('compass:state'),
  resize: (delta) => ipcRenderer.invoke('compass:size', Number(delta)),
  setFontSize: (delta) => ipcRenderer.invoke('compass:fontsize', Number(delta)),
  setEightWay: (on) => ipcRenderer.invoke('compass:eightway', Boolean(on)),
  setShowRing: (on) => ipcRenderer.invoke('compass:ring', Boolean(on)),
  setOpacity: (pct) => ipcRenderer.invoke('compass:opacity', Number(pct)),
  setLocked: (on) => ipcRenderer.invoke('compass:lock', Boolean(on)),
  close: () => ipcRenderer.invoke('compass:close'),
  onState: (cb) => {
    const fn = (_ev, data) => cb(data);
    ipcRenderer.on('compass:state-changed', fn);
    return () => ipcRenderer.removeListener('compass:state-changed', fn);
  },
});
