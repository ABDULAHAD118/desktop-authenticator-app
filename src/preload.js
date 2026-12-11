const { contextBridge, ipcRenderer } = require('electron');

const call = ch => (...args) => ipcRenderer.invoke(ch, ...args);
contextBridge.exposeInMainWorld('api', {
  list: call('list'), codes: call('codes'), copy: call('copy'),
  addManual: call('addManual'), addUri: call('addUri'), scanScreen: call('scanScreen'), scanImage: call('scanImage'),
  cameraAccess: call('cameraAccess'), decodeFrame: call('decodeFrame'),
  update: call('update'), remove: call('remove'), nextHotp: call('nextHotp'), exportQr: call('exportQr'),
  lockStatus: call('lock:status'), unlock: call('lock:unlock'),
  activity: call('lock:activity'), lockNow: call('lock:now'), setLock: call('lock:set'),
  googleStatus: call('google:status'), googleSignIn: call('google:signIn'),
  googleSignOut: call('google:signOut'), googleSync: call('google:sync'),
  wipeData: call('data:wipe'),
  onChanged: fn => ipcRenderer.on('changed', () => fn()),
  onLocked: fn => ipcRenderer.on('locked', () => fn()),
});
