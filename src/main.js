const { app, BrowserWindow, ipcMain, safeStorage, clipboard, desktopCapturer, dialog, nativeImage, systemPreferences, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jsQR = require('jsqr');
const QRCode = require('qrcode');
const otp = require('./otp');
const drive = require('./drive');
const updater = require('./updater');
const { makeLock, checkLock, retryDelay } = require('./lock');

// Secrets never leave this process except encrypted (OS keychain locally, passphrase for Drive).
let vault = { accounts: [], google: null, touchId: false, lock: null }; // lock: { salt, hash } of the app password
let win, syncTimer, syncing = null, syncError = null;

// ---------- App lock ----------
const LOCK_AFTER_MS = 5 * 60 * 1000;
let locked = false, lastActivity = Date.now(), failedUnlocks = 0, retryAt = 0;
const lockOn = () => !!(vault.lock || vault.touchId);
const touchIdReady = () => process.platform === 'darwin' && !!systemPreferences.canPromptTouchID?.();
const passwordOk = pw => checkLock(vault.lock, pw);
function lockNow() {
  if (!lockOn() || locked) return;
  locked = true;
  win?.webContents.send('locked');
}
function unlocked() { locked = false; failedUnlocks = 0; lastActivity = Date.now(); }
const vaultPath = () => path.join(app.getPath('userData'), 'vault.bin');

function loadVault() {
  let buf;
  try { buf = fs.readFileSync(vaultPath()); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  vault = { ...vault, ...JSON.parse(safeStorage.decryptString(buf)) };
}

function saveVault() {
  const tmp = vaultPath() + '.tmp';
  fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(vault)), { mode: 0o600 });
  fs.renameSync(tmp, vaultPath()); // atomic: a crash mid-write never loses the vault
}

const live = () => vault.accounts.filter(a => !a.deleted);
const find = id => { const a = live().find(x => x.id === id); if (!a) throw new Error('Account not found'); return a; };
function changed(sync = true) { saveVault(); win?.webContents.send('changed'); if (sync) scheduleSync(); }

function addAccounts(list) {
  let n = 0;
  for (const a of list) {
    if (live().some(b => b.secret === a.secret && b.issuer === a.issuer && b.name === a.name)) continue;
    vault.accounts.push({ ...a, id: crypto.randomUUID(), updatedAt: Date.now() }); n++;
  }
  if (!n) throw new Error(list.length ? 'These accounts are already added' : 'No accounts found');
  changed();
  return n;
}

function readQr(img) {
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const px = Buffer.from(img.toBitmap()); // BGRA -> RGBA
  for (let i = 0; i < px.length; i += 4) { const t = px[i]; px[i] = px[i + 2]; px[i + 2] = t; }
  return jsQR(new Uint8ClampedArray(px.buffer, px.byteOffset, px.length), width, height)?.data ?? null;
}

// ---------- Google Drive sync ----------
function sync() {
  if (!vault.google) return Promise.resolve();
  return syncing ??= (async () => {
    const g = vault.google;
    const token = await drive.accessToken(g);
    const remote = await drive.download(token);
    if (remote) vault.accounts = otp.merge(vault.accounts, otp.decryptVault(remote.body, g.passphrase));
    await drive.upload(token, otp.encryptVault(vault.accounts, g.passphrase), remote?.id);
    g.lastSync = Date.now(); syncError = null;
    changed(false);
  })().finally(() => { syncing = null; });
}

function scheduleSync(delay = 2000) {
  if (!vault.google) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync().catch(e => { syncError = e.message; win?.webContents.send('changed'); }), delay);
}

// ---------- IPC ----------
// While locked, only the unlock channels answer, so no code or account name leaves this process.
const OPEN_WHEN_LOCKED = new Set(['lock:status', 'lock:unlock', 'lock:touchId']);
const handle = (ch, fn) => ipcMain.handle(ch, (_e, ...args) => {
  if (locked && !OPEN_WHEN_LOCKED.has(ch)) throw new Error('Locked');
  return fn(...args);
});

handle('lock:status', () => ({ locked, enabled: lockOn(), hasPassword: !!vault.lock, touchId: vault.touchId && touchIdReady(), touchIdAvailable: touchIdReady() }));
handle('lock:unlock', pw => {
  if (!locked) return;
  if (Date.now() < retryAt) throw new Error(`Too many tries. Wait ${Math.ceil((retryAt - Date.now()) / 1000)} seconds.`);
  if (!passwordOk(pw)) {
    retryAt = Date.now() + retryDelay(++failedUnlocks);
    throw new Error('Wrong password');
  }
  unlocked();
});
handle('lock:touchId', async () => {
  if (!locked) return;
  if (!(vault.touchId && touchIdReady())) throw new Error('Touch ID is not available');
  await systemPreferences.promptTouchID('unlock your verification codes');
  unlocked();
});
handle('lock:activity', () => { lastActivity = Date.now(); }); // sent on real input only; the 1s code refresh must not keep the app unlocked
handle('lock:now', () => lockNow());
handle('lock:set', ({ password, touchId }) => {
  if (String(password || '').length < 4) throw new Error('Use a password of at least 4 characters');
  vault.lock = makeLock(password);
  vault.touchId = !!touchId && touchIdReady();
  changed(false);
});
handle('lock:setTouchId', on => { if (!vault.lock) throw new Error('Set an app password first'); vault.touchId = !!on && touchIdReady(); changed(false); });
handle('lock:off', password => {
  if (vault.lock && !passwordOk(password)) throw new Error('Wrong password');
  vault.lock = null; vault.touchId = false;
  changed(false);
});

handle('list', () => live().map(({ id, issuer, name, type }) => ({ id, issuer, name, type })));
handle('codes', () => {
  const now = Date.now() / 1000;
  return live().map(a => ({ id: a.id, code: otp.codeFor(a, now), period: a.period, remaining: a.type === 'totp' ? a.period - (Math.floor(now) % a.period) : null }));
});
handle('copy', id => {
  const code = otp.codeFor(find(id));
  clipboard.writeText(code);
  setTimeout(() => { if (clipboard.readText() === code) clipboard.clear(); }, 60_000);
});
handle('addManual', f => addAccounts([otp.makeAccount({ type: f.type, secret: f.secret, name: f.name, issuer: f.issuer })]));
handle('addUri', text => addAccounts(otp.parseUri(text)));
handle('scanScreen', async () => {
  win.hide();
  await new Promise(r => setTimeout(r, 400));
  let sources;
  try { sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 3840, height: 3840 } }); }
  finally { win.show(); }
  for (const s of sources) { const data = readQr(s.thumbnail); if (data) return addAccounts(otp.parseUri(data)); }
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted')
    throw new Error('Allow Screen Recording for Desktop Authenticator in System Settings › Privacy & Security, then reopen the app.');
  throw new Error('No QR code found on screen. Make sure the whole code is visible.');
});
handle('scanImage', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (r.canceled) return 0;
  const found = [];
  for (const p of r.filePaths) { const data = readQr(nativeImage.createFromPath(p)); if (data) found.push(...otp.parseUri(data)); }
  if (!found.length) throw new Error('No QR code found in the selected image');
  return addAccounts(found);
});
handle('cameraAccess', async () =>
  process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('camera') === 'granted' || systemPreferences.askForMediaAccess('camera'));
handle('decodeFrame', (rgba, w, h) => jsQR(new Uint8ClampedArray(rgba), w, h)?.data ?? null);
handle('update', (id, { issuer, name }) => {
  const a = find(id);
  if (!String(name || '').trim()) throw new Error('Account name is required');
  Object.assign(a, { issuer: String(issuer || '').trim(), name: String(name).trim(), updatedAt: Date.now() });
  changed();
});
handle('remove', id => {
  const a = find(id);
  for (const k of Object.keys(a)) if (k !== 'id') delete a[k];
  Object.assign(a, { deleted: true, updatedAt: Date.now() });
  changed();
});
handle('nextHotp', id => { const a = find(id); a.counter++; a.updatedAt = Date.now(); changed(); });
handle('exportQr', ids => Promise.all(otp.exportUris(ids.map(find)).map(u => QRCode.toDataURL(u, { width: 320, margin: 2 }))));

handle('google:status', () => ({ signedIn: !!vault.google, email: vault.google?.email, lastSync: vault.google?.lastSync, error: syncError, syncing: !!syncing }));
handle('google:signIn', async ({ passphrase }) => {
  if (String(passphrase || '').length < 8) throw new Error('Use a sync passphrase of at least 8 characters');
  // Set once by the developer. Google treats desktop-app client secrets as not secret, so shipping it is expected.
  const { clientId, clientSecret } = require('./google-oauth.json');
  if (!clientId || clientId.startsWith('PASTE')) throw new Error('Google sign-in is not set up in this build yet (src/google-oauth.json)');
  const t = await drive.signIn(clientId, clientSecret);
  vault.google = { clientId, clientSecret, refreshToken: t.refreshToken, email: t.email, passphrase };
  try { await sync(); } catch (e) { vault.google = null; saveVault(); throw e; }
});
handle('google:signOut', () => { vault.google = null; syncError = null; clearTimeout(syncTimer); changed(false); });
handle('google:sync', () => sync().catch(e => { syncError = e.message; throw e; }));

// ---------- App ----------
if (!app.requestSingleInstanceLock()) app.quit(); // two instances writing the vault would lose edits
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });

app.whenReady().then(async () => {
  if (!safeStorage.isEncryptionAvailable()) { dialog.showErrorBox('Desktop Authenticator', 'Secure storage is not available on this system.'); return app.quit(); }
  try { loadVault(); } catch (e) { dialog.showErrorBox('Desktop Authenticator', `Could not unlock your accounts: ${e.message}`); return app.quit(); }
  locked = lockOn(); // always start locked when the app lock is on
  setInterval(() => { if (Date.now() - lastActivity > LOCK_AFTER_MS) lockNow(); }, 10_000);
  for (const ev of ['lock-screen', 'suspend']) powerMonitor.on(ev, lockNow);
  win = new BrowserWindow({
    width: 420, height: 680, minWidth: 360, minHeight: 420, title: 'Desktop Authenticator',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  scheduleSync(0);
  setInterval(() => scheduleSync(0), 5 * 60 * 1000);
  updater.start(win);
});
app.on('window-all-closed', () => app.quit());
