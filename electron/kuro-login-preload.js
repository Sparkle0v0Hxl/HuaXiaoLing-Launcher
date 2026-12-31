'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kuroLogin', {
  sendSms: (input) => ipcRenderer.invoke('kuro-login:send-sms', input),
  submitSms: (input) => ipcRenderer.invoke('kuro-login:submit-sms', input),
  submitToken: (input) => ipcRenderer.invoke('kuro-login:submit-token', input),
  cancel: () => ipcRenderer.invoke('kuro-login:cancel'),
});
