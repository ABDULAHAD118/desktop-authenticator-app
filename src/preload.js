const { contextBridge, ipcRenderer } = require('electron');

const call = ch => (...args) => ipcRenderer.invoke(ch, ...args);
contextBridge.exposeInMainWorld('api', {
  list: call('list'), codes: call('codes'), copy: call('copy'),
  addManual: call('addManual'), addUri: call('addUri'), scanScreen: call('scanScreen'), scanImage: call('scanImage'),
  cameraAccess: call('cameraAccess'), decodeFrame: call('decodeFrame'),
  update: call('update'), remove: call('remove'), nextHotp: call('nextHotp'), exportQr: call('exportQr'),
  settings: call('settings'), setTouchId: call('setTouchId'),
  googleStatus: call('google:status'), googleSignIn: call('google:signIn'),
  googleSignOut: call('google:signOut'), googleSync: call('google:sync'),
  onChanged: fn => ipcRenderer.on('changed', () => fn()),
});
