// Checks GitHub Releases for a newer version (electron-updater reads latest*.yml from the release).
const { app, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');

const RELEASES = 'https://github.com/ABDULAHAD118/desktop-authenticator-app/releases/latest';
// shortcut: macOS only installs updates into Developer ID-signed apps, so Mac users get a
// "Download" prompt instead of a silent install; upgrade by signing + notarizing the Mac build.
const canInstall = process.platform !== 'darwin';

function start(win) {
  if (!app.isPackaged) return; // no update feed when running from source
  let offered = null;
  autoUpdater.autoDownload = canInstall;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', e => console.error('Update check failed:', e.message));

  autoUpdater.on('update-available', async info => {
    if (canInstall || offered === info.version) return;
    offered = info.version;
    const r = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1,
      message: `Desktop Authenticator ${info.version} is available`,
      detail: `You have version ${app.getVersion()}. Download the new version and drag it into Applications. Your accounts are kept.`,
    });
    if (r.response === 0) shell.openExternal(RELEASES);
  });

  autoUpdater.on('update-downloaded', async info => {
    const r = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Desktop Authenticator ${info.version} is ready`,
      detail: 'Restart to finish updating, or it will update the next time you quit.',
    });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });

  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 6 * 60 * 60 * 1000);
}

module.exports = { start };
