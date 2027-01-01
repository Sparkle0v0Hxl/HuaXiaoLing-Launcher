'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('startNavDrawer', {
  onState: (cb) => subscribe('start-nav-drawer:state', cb),
  onOpen: (cb) => subscribe('start-nav-drawer:open', cb),
  onCloseAnim: (cb) => subscribe('start-nav-drawer:close-anim', cb),
  onReset: (cb) => subscribe('start-nav-drawer:reset', cb),
  sendAction: (payload) => ipcRenderer.send('start-nav-drawer:action', payload),
  notifyReady: () => ipcRenderer.send('start-nav-drawer:ready'),
});
