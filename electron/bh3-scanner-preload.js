'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const jsQR = require('./vendor/jsqr');

contextBridge.exposeInMainWorld('bh3Scanner', {
  list: () => ipcRenderer.invoke('bh3-scanner:list'),
  setActive: (accountId) => ipcRenderer.invoke('bh3-scanner:set-active', accountId),
  remove: (accountId) => ipcRenderer.invoke('bh3-scanner:remove', accountId),
  importMiyoushe: () => ipcRenderer.invoke('bh3-scanner:import-miyoushe'),
  officialQrStart: () => ipcRenderer.invoke('bh3-scanner:official-qr-start'),
  officialQrPoll: (ticket) => ipcRenderer.invoke('bh3-scanner:official-qr-poll', ticket),
  biliLogin: (payload) => ipcRenderer.invoke('bh3-scanner:bili-login', payload),
  biliAddToken: (payload) => ipcRenderer.invoke('bh3-scanner:bili-add-token', payload),
  customAdd: (payload) => ipcRenderer.invoke('bh3-scanner:custom-add', payload),
  androidRelease: () => ipcRenderer.invoke('bh3-scanner:android-release'),
  openExternal: (url) => ipcRenderer.invoke('bh3-scanner:open-external', url),
  qqLogin: (payload) => ipcRenderer.invoke('bh3-scanner:qq-login', payload),
  updateDispatch: (payload) => ipcRenderer.invoke('bh3-scanner:update-dispatch', payload),
  sources: () => ipcRenderer.invoke('bh3-scanner:sources'),
  capture: (sourceId) => ipcRenderer.invoke('bh3-scanner:capture', sourceId),
  scan: (payload) => ipcRenderer.invoke('bh3-scanner:scan', payload),
  decodeQrRgba: (rgba, width, height) => {
    try {
      const data = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba);
      const result = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
      return result && result.data ? String(result.data) : '';
    } catch {
      return '';
    }
  },
});
