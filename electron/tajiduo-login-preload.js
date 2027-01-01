'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tajiduoLogin', {
  sendSms: (input) => ipcRenderer.invoke('tajiduo-login:send-sms', input),
  submitSms: (input) => ipcRenderer.invoke('tajiduo-login:submit-sms', input),
  submitToken: (input) => ipcRenderer.invoke('tajiduo-login:submit-token', input),
  cancel: () => ipcRenderer.invoke('tajiduo-login:cancel'),
});
