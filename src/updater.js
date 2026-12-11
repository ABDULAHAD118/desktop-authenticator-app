// Updates from GitHub Releases. electron-updater reads latest.yml / latest-mac.yml,
// downloads the build, and the app restarts into it. Your accounts are untouched:
// they live in the user data folder, not in the app bundle.
const { app, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const RELEASES = 'https://github.com/ABDULAHAD118/desktop-authenticator-app/releases/latest';
const isMac = process.platform === 'darwin';

// Everything the settings page shows, sent on every change.
let st = { state: 'idle', version: null, percent: 0, error: null };
let win = null, checking = false, prompted = null;
const send = () => win?.webContents.send('update:status', { ...st, current: app.getVersion() });
function set(patch) { st = { ...st, ...patch }; send(); }

// ---------- macOS: install the downloaded .zip ourselves ----------
// Squirrel.Mac refuses to install a build that is not signed with an Apple Developer
// ID — and these builds are unsigned — so the download is unpacked and the .app is
// swapped after the process exits. That needs a writable folder, hence the checks.
const bundlePath = () => path.resolve(process.execPath, '../../..');

function canSelfInstall() {
  const bundle = bundlePath();
  if (process.platform !== 'darwin' || !bundle.endsWith('.app')) return false;
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) return false; // running from a DMG or Gatekeeper's copy
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); return true; } catch { return false; }
}

function installMac(zip) {
  const bundle = bundlePath();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-authenticator-update-'));
  execFileSync('ditto', ['-x', '-k', zip, tmp]);
  const fresh = path.join(tmp, path.basename(bundle));
  if (!fs.existsSync(fresh)) throw new Error('The downloaded update did not contain the app.');
  // The running app keeps its bundle open, so a detached shell does the swap once it is gone.
  const script = `while kill -0 "$1" 2>/dev/null; do sleep 0.3; done
sleep 1
rm -rf "$2" && ditto "$3" "$2" || exit 1
xattr -dr com.apple.quarantine "$2" 2>/dev/null
open "$2"
rm -rf "$4"`;
  spawn('/bin/sh', ['-c', script, 'sh', String(process.pid), bundle, fresh, tmp], { detached: true, stdio: 'ignore' }).unref();
}

async function ready(info) {
  if (prompted === info.version) return;
  prompted = info.version;
  if (isMac && !canSelfInstall()) {
    const r = await dialog.showMessageBox({
      type: 'info', buttons: ['Open download page', 'Later'], defaultId: 0, cancelId: 1,
      message: `Desktop Authenticator ${info.version} is ready`,
      detail: `It cannot replace itself from ${path.dirname(bundlePath())}. Download the installer and drag it into Applications instead. Your accounts are kept.`,
    });
    if (r.response === 0) shell.openExternal(RELEASES);
    return;
  }
  const r = await dialog.showMessageBox({
    type: 'info', buttons: ['Restart and update', 'Later'], defaultId: 0, cancelId: 1,
    message: `Desktop Authenticator ${info.version} is ready`,
    detail: 'Restart to finish updating. Your accounts and settings are kept.',
  });
  if (r.response !== 0) return;
  if (isMac) { try { installMac(info.downloadedFile); } catch (e) { set({ state: 'error', error: e.message }); dialog.showErrorBox('Could not install the update', e.message); return; } }
  set({ state: 'installing' });
  setTimeout(() => (isMac ? app.quit() : autoUpdater.quitAndInstall()), 200);
}

// ---------- lifecycle ----------
function start(browserWindow) {
  if (!app.isPackaged) return; // no update feed when running from source
  win = browserWindow;

  autoUpdater.autoDownload = true;          // download in the background, without asking
  autoUpdater.autoInstallOnAppQuit = !isMac; // Squirrel.Mac would reject an unsigned build
  autoUpdater.on('error', e => set({ state: 'error', error: e.message }));
  autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: null }));
  autoUpdater.on('update-not-available', () => set({ state: 'latest', version: app.getVersion(), percent: 0 }));
  autoUpdater.on('update-available', info => set({ state: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', p => set({ state: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', info => { set({ state: 'ready', version: info.version, percent: 100 }); ready(info); });

  check();
  setInterval(check, 6 * 60 * 60 * 1000);
}

// Returns the status the settings page should show; safe to call at any time.
async function check() {
  if (!app.isPackaged || checking) return { ...st, current: app.getVersion() };
  checking = true;
  try { await autoUpdater.checkForUpdates(); }
  catch (e) { set({ state: 'error', error: e.message }); }
  finally { checking = false; }
  return { ...st, current: app.getVersion() };
}

const status = () => ({ ...st, current: app.getVersion(), canSelfInstall: isMac ? canSelfInstall() : true });

module.exports = { start, check, status };
