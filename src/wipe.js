// Removing the app's own folder. It holds open files while the app runs, so the last
// pass is handed to a detached shell that waits for this process to exit.
const fs = require('fs');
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

module.exports = { removalCommand, scheduleRemoval, removeNow };
