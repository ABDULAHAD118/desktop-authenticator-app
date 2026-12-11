// Removing the app's own folder and, on macOS, the app bundle itself. Both have open
// files while the app runs, so the last pass is handed to a detached shell that waits
// for this process to exit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// The command that finishes the job after the app quits, per platform.
function removalCommand(dir, platform = process.platform) {
  return platform === 'win32'
    ? ['cmd.exe', ['/d', '/s', '/c', `ping 127.0.0.1 -n 4 >nul & rmdir /s /q "${dir}"`], true]
    : ['/bin/sh', ['-c', 'sleep 1; rm -rf -- "$1"', 'sh', dir], false];
}

function scheduleRemoval(dir, platform = process.platform) {
  const [cmd, args, windowsHide] = removalCommand(dir, platform);
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide }).unref(); return true; }
  catch { return false; }
}

// What can be deleted right away (the vault among it) goes now.
function removeNow(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); return true; }
  catch { return false; }
}

// Uninstall command: once the app has quit, put the .app in the Trash like Finder would.
// A .app moved to the Trash runs no code, so this is the only way deleting the app can
// also delete its data — the app has to do it for itself before it disappears.
function trashCommand(bundle, home = os.homedir(), pid = process.pid) {
  const script = `while kill -0 "$1" 2>/dev/null; do sleep 0.3; done
sleep 1
rm -rf -- "$3"
mv -- "$2" "$3" 2>/dev/null || rm -rf -- "$2"`;
  return ['/bin/sh', ['-c', script, 'sh', String(pid), bundle, path.posix.join(home, '.Trash', path.basename(bundle))]];
}

function moveToTrash(bundle, home = os.homedir()) {
  if (process.platform !== 'darwin') return false;
  const [cmd, args] = trashCommand(bundle, home);
  try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); return true; }
  catch { return false; }
}

module.exports = { removalCommand, scheduleRemoval, removeNow, trashCommand, moveToTrash };
