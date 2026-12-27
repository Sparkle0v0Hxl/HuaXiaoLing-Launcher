'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miniBrowser', {
  navigate: (url) => ipcRenderer.invoke('mini:navigate', url),
  goBack: () => ipcRenderer.invoke('mini:back'),
  goForward: () => ipcRenderer.invoke('mini:forward'),
  reload: () => ipcRenderer.invoke('mini:reload'),
  newTab: (url) => ipcRenderer.invoke('mini:tab-new', url),
  switchTab: (id) => ipcRenderer.invoke('mini:tab-switch', id),
  closeTab: (id) => ipcRenderer.invoke('mini:tab-close', id),
  toggleTabMute: (id) => ipcRenderer.invoke('mini:tab-mute', id),
  setAlwaysOnTop: (on) => ipcRenderer.invoke('mini:top', Boolean(on)),
  setOpacity: (pct) => ipcRenderer.invoke('mini:opacity', Number(pct)),
  setLocked: (on) => ipcRenderer.invoke('mini:lock', Boolean(on)),
  setFixed: (on) => ipcRenderer.invoke('mini:fixed', Boolean(on)),
  setImmersive: (on) => ipcRenderer.invoke('mini:immersive', Boolean(on)),
  setAutoHide: (on) => ipcRenderer.invoke('mini:autohide', Boolean(on)),
  setHotkeysOpen: (on) => ipcRenderer.invoke('mini:hotkeys-open', Boolean(on)),
  setHistoryOpen: (on) => ipcRenderer.invoke('mini:history-open', Boolean(on)),
  removeHistory: (url) => ipcRenderer.invoke('mini:history-remove', String(url || '')),
  clearHistory: () => ipcRenderer.invoke('mini:history-clear'),
  toggleBookmark: (item) => ipcRenderer.invoke('mini:bookmark-toggle', item),
  removeBookmark: (url) => ipcRenderer.invoke('mini:bookmark-remove', String(url || '')),
  setHotkeys: (map) => ipcRenderer.invoke('mini:hotkeys', map),
  resetHotkeys: () => ipcRenderer.invoke('mini:hotkeys-reset'),
  setZoom: (delta) => ipcRenderer.invoke('mini:zoom', Number(delta)),
  videoAction: (act) => ipcRenderer.invoke('mini:video', String(act || '')),
  close: () => ipcRenderer.invoke('mini:close'),
  minimize: () => ipcRenderer.invoke('mini:minimize'),
  getState: () => ipcRenderer.invoke('mini:state'),
  onState: (cb) => {
    const fn = (_ev, data) => cb(data);
    ipcRenderer.on('mini:state-changed', fn);
    return () => ipcRenderer.removeListener('mini:state-changed', fn);
  },
});
