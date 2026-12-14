const { app, BrowserWindow, ipcMain, safeStorage, clipboard, desktopCapturer, dialog, nativeImage, systemPreferences, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const jsQR = require('jsqr');
const QRCode = require('qrcode');
const otp = require('./otp');
const drive = require('./drive');
const updater = require('./updater');
const deviceAuth = require('./device-auth');
const { removeNow, scheduleRemoval, moveToTrash } = require('./wipe');
const { normalizeAfter, shouldLock, DEFAULT_AFTER } = require('./lock-timer');

// Secrets never leave this process except encrypted (OS keychain locally, passphrase for Drive).
// privacyAsked: whether the first-run "Turn on privacy screen?" question was answered.
let vault = { accounts: [], google: null, lockEnabled: true, lockAfter: DEFAULT_AFTER, privacyAsked: true };
let win, syncTimer, syncing = null, syncError = null;

// ---------- App lock ----------
// The OS verifies the person (Touch ID / Windows Hello); the app keeps no password.
let locked = false, hiddenSince = null, authAvailable = false, scanningScreen = false, prompting = false;
const lockOn = () => vault.lockEnabled !== false && authAvailable;
const lockAfter = () => normalizeAfter(vault.lockAfter);

async function authPrompt(reason) {
  prompting = true;
  try { return await deviceAuth.prompt(reason, win); }
  finally { prompting = false; }
}

function lockNow() {
  if (!lockOn() || locked) return;
  locked = true;
  win?.webContents.send('locked');
}
function unlocked() { locked = false; }
function markHidden() {
  if (scanningScreen || !lockOn() || locked) return;
  hiddenSince = Date.now();
  if (lockAfter() === 0) lockNow(); // "Immediately": codes leave the screen with the window
}
function markVisible() { hiddenSince = null; }
const vaultPath = () => path.join(app.getPath('userData'), 'vault.bin');

function loadVault() {
  let buf;
  try { buf = fs.readFileSync(vaultPath()); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    Object.assign(vault, { lockEnabled: false, privacyAsked: false }); // first install: ask, don't switch it on silently
    return;
  }
  vault = { ...vault, ...JSON.parse(safeStorage.decryptString(buf)) };
  // Upgrade from the abandoned app-password lock: drop its hash, keep the new device-auth settings.
  const legacy = 'lock' in vault || 'touchId' in vault;
  delete vault.lock; delete vault.touchId;
  vault.lockEnabled = vault.lockEnabled !== false;
  vault.lockAfter = normalizeAfter(vault.lockAfter);
  if (legacy) saveVault();
}

function saveVault() {
  const tmp = vaultPath() + '.tmp';
  fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(vault)), { mode: 0o600 });
  fs.renameSync(tmp, vaultPath()); // atomic: a crash mid-write never loses the vault
}

// Sync problems are otherwise only a toast that goes away, which makes them impossible
// to report. No secrets go in here — just what happened, and when.
function logSync(line) {
  try {
    const f = path.join(app.getPath('userData'), 'sync.log');
    try { if (fs.statSync(f).size > 64 * 1024) fs.writeFileSync(f, ''); } catch {}
    fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
  } catch {}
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
// Chrome will not let a page close a tab it did not open, so bring the app forward
// when the browser hands the sign-in back.
function backToApp() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
  win.focus();
}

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
const OPEN_WHEN_LOCKED = new Set(['lock:status', 'lock:unlock', 'app:info', 'update:status']);
const handle = (ch, fn) => ipcMain.handle(ch, (_e, ...args) => {
  if (locked && !OPEN_WHEN_LOCKED.has(ch)) throw new Error('Locked');
  return fn(...args);
});

handle('lock:status', () => ({ locked, enabled: lockOn(), available: authAvailable, after: lockAfter(), method: authAvailable ? deviceAuth.method() : null, ask: !vault.privacyAsked && authAvailable }));
handle('lock:asked', () => { vault.privacyAsked = true; changed(false); });
handle('lock:unlock', async () => {
  if (!locked) return true;
  if (!lockOn()) { unlocked(); return true; }
  const ok = await authPrompt('unlock your verification codes');
  if (ok) unlocked();
  return ok;
});
handle('lock:now', () => lockNow());
handle('lock:set', async ({ enabled, after }) => {
  if (enabled && !authAvailable) throw new Error(`Privacy screen needs ${deviceAuth.method() || 'device authentication'} and it is not set up on this computer`);
  if (enabled && !lockOn()) { // turning it on: verify now so a misconfigured device can't lock the user out
    const ok = await authPrompt('turn on privacy screen');
    if (!ok) throw new Error('Privacy screen was not turned on');
  }
  vault.lockEnabled = !!enabled;
  vault.lockAfter = normalizeAfter(after);
  vault.privacyAsked = true;
  hiddenSince = null;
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
  scanningScreen = true; // hiding the window for the capture must not trigger the lock
  win.hide();
  await new Promise(r => setTimeout(r, 400));
  let sources;
  try { sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 3840, height: 3840 } }); }
  finally { win.show(); win.focus(); setTimeout(() => { scanningScreen = false; }, 0); }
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
  let t;
  try {
    t = await drive.signIn(clientId, clientSecret);
  } catch (e) {
    // Someone is on our callback page in the browser; except for an abandoned tab
    // (the timeout), it is helpful to put the app back in front.
    if (!/timed out/.test(e.message)) backToApp();
    logSync(`sign-in failed: ${e.message}`);
    throw e;
  }
  backToApp();
  vault.google = { clientId, clientSecret, refreshToken: t.refreshToken, email: t.email, passphrase };
  logSync(`signed in as ${t.email}`);
  try { await sync(); }
  catch (e) {
    // Signing in must not leave the app half-connected, but the restored accounts stay.
    logSync(`first sync failed: ${e.message}`);
    vault.google = null; syncError = e.message; saveVault(); changed(false); throw e;
  }
  logSync(`signed in as ${t.email}: ${live().length} accounts synced`);
});
handle('google:signOut', () => { logSync('signed out'); vault.google = null; syncError = null; clearTimeout(syncTimer); changed(false); });
handle('google:sync', () => sync().catch(e => { logSync(`sync failed: ${e.message}`); syncError = e.message; throw e; }));

// ---------- Settings page ----------
handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, installed: app.isPackaged }));
handle('update:status', () => updater.status());
handle('update:check', () => updater.check());

// ---------- Deleting the app's data ----------
// Dragging a .app to the Trash cannot delete anything by itself on macOS, so the app
// offers this explicitly; the Windows uninstaller also removes userData.
async function forgetDrive() {
  if (!vault.google) return;
  let token, remote;
  try { token = await drive.accessToken(vault.google); remote = await drive.download(token); }
  catch (e) { throw new Error(`Could not reach Google Drive to delete the backup: ${e.message}. Sign out of Google Drive sync and try again.`); }
  if (remote) {
    try { await drive.remove(token, remote.id); }
    catch (e) { throw new Error(`Could not delete the Google Drive backup: ${e.message}. Sign out of Google Drive sync and try again.`); }
  }
  vault.google = null;
}

function forgetLocal() {
  clearTimeout(syncTimer);
  const dir = app.getPath('userData');
  locked = true; // no code is readable while the files go away
  vault = { accounts: [], google: null, lockEnabled: false, lockAfter: DEFAULT_AFTER };
  removeNow(dir);
  scheduleRemoval(dir); // also clears anything Electron rewrites while it shuts down
  win?.webContents.send('locked');
}

handle('data:wipe', async () => {
  await forgetDrive(); // the encrypted copy in Drive is the one part a local wipe cannot reach
  forgetLocal();
  setTimeout(() => app.quit(), 150); // let the reply reach the renderer first
  return true;
});

// Uninstall: remove the data and put the app itself in the Trash. A .app runs no code
// once it is there, so this has to happen from inside the app (or from Settings).
handle('data:uninstall', async () => {
  await forgetDrive();
  const bundle = path.resolve(process.execPath, '../../..');
  forgetLocal();
  if (app.isPackaged && process.platform === 'darwin' && bundle.endsWith('.app')) moveToTrash(bundle);
  setTimeout(() => app.quit(), 150);
  return true;
});

// If the bundle is dragged to the Trash while the app is still running, nothing can run
// afterwards — so the app offers to take its data with it right now.
function watchForTrash() {
  if (!app.isPackaged || process.platform !== 'darwin') return;
  const bundle = path.resolve(process.execPath, '../../..');
  if (!bundle.endsWith('.app')) return;
  const trashed = path.join(os.homedir(), '.Trash', path.basename(bundle));
  let asked = false;
  setInterval(async () => {
    if (asked || fs.existsSync(bundle) || !fs.existsSync(trashed)) return;
    asked = true;
    const r = await dialog.showMessageBox({
      type: 'question', buttons: ['Delete my data', 'Keep my data'], defaultId: 0, cancelId: 1,
      message: 'Desktop Authenticator was moved to the Trash',
      detail: 'Delete the accounts and settings stored on this Mac too? Once the app is gone, nothing can remove them for you.',
    });
    if (r.response === 0) forgetLocal();
    app.quit();
  }, 3000);
}

// ---------- App ----------
if (!app.requestSingleInstanceLock()) app.quit(); // two instances writing the vault would lose edits
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });

app.whenReady().then(async () => {
  if (!safeStorage.isEncryptionAvailable()) { dialog.showErrorBox('Desktop Authenticator', 'Secure storage is not available on this system.'); return app.quit(); }
  try { loadVault(); } catch (e) { dialog.showErrorBox('Desktop Authenticator', `Could not unlock your accounts: ${e.message}`); return app.quit(); }
  authAvailable = await deviceAuth.checkAvailability();
  locked = lockOn(); // always start locked when the app lock is on
  setInterval(() => {
    if (!lockOn() || locked || scanningScreen || prompting) return;
    if (shouldLock({ now: Date.now(), hiddenSince, after: lockAfter() })) lockNow();
  }, 1000);
  for (const ev of ['lock-screen', 'suspend']) powerMonitor.on(ev, lockNow);
  win = new BrowserWindow({
    width: 420, height: 680, minWidth: 360, minHeight: 420, title: 'Desktop Authenticator',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('hide', markHidden);
  win.on('minimize', markHidden);
  win.on('show', markVisible);
  win.on('restore', markVisible);
  win.on('focus', markVisible);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  scheduleSync(0);
  setInterval(() => scheduleSync(0), 5 * 60 * 1000);
  updater.start(win);
  watchForTrash();
});
app.on('window-all-closed', () => app.quit());
