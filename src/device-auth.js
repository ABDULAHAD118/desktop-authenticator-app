// Device authentication for the privacy screen: Touch ID or the login password on macOS, Windows Hello on Windows.
// The operating system verifies the person; the app stores no password of its own.

const path = require('path');
const { execFile } = require('child_process');

let available = false, macKind = null; // macKind: 'biometrics' (Touch ID + password) or 'password'

// The Mac helper uses LocalAuthentication's device-owner policy, so a Mac without Touch ID
// (or with Touch ID locked out) can still unlock with its login password.
const macHelper = () => {
  const { app } = require('electron');
  return app.isPackaged ? path.join(process.resourcesPath, 'mac-auth') : path.join(__dirname, '..', 'build', 'native', 'mac-auth');
};
const runHelper = args => new Promise(resolve =>
  execFile(macHelper(), args, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(stdout).trim(), msg: String(stderr).trim() })));

const method = () =>
  process.platform === 'darwin' ? (macKind === 'biometrics' ? 'Touch ID or your Mac password' : 'your Mac password')
    : process.platform === 'win32' ? 'Windows Hello' : null;

async function checkAvailability() {
  try {
    if (process.platform === 'darwin') {
      const r = await runHelper(['--check']);
      macKind = r.code === 0 ? r.out : null;
      available = !!macKind;
    } else if (process.platform === 'win32' && ['x64', 'arm64'].includes(process.arch)) {
      const hello = require('electron-windows-hello');
      available = (await hello.checkAvailability()) === hello.Availability.Available;
    } else {
      available = false;
    }
  } catch (e) {
    available = false;
    console.error('App lock: device authentication is unavailable:', e.message);
  }
  return available;
}

// Resolves true when the user verified, false when they cancelled. Other failures throw.
async function prompt(reason, win) {
  if (process.platform === 'darwin') {
    const r = await runHelper([reason]);
    if (r.code === 0) return true;
    if (r.code === 1) { console.warn('Unlock prompt', r.msg); return false; } // -2 user, -4 system, -9 app cancelled
    throw new Error(r.code === 2 ? 'Your Mac has no login password or Touch ID set up.' : `macOS could not verify you${r.msg ? `: ${r.msg}` : ''}. Try again.`);
  }
  if (process.platform === 'win32') {
    const hello = require('electron-windows-hello');
    // Windows only lets the foreground app own the Hello dialog.
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    const windowHandle = win?.getNativeWindowHandle?.();
    if (!windowHandle) throw new Error('Windows Hello needs the app window. Close and reopen the app, then try again.');
    const result = await hello.requestVerification({ windowHandle, message: reason });
    if (result === hello.VerificationResult.Verified) return true;
    if (result === hello.VerificationResult.Canceled) return false;
    throw new Error({
      [hello.VerificationResult.DeviceNotPresent]: 'Windows Hello is not set up on this PC.',
      [hello.VerificationResult.NotConfiguredForUser]: 'Add a PIN or fingerprint in Settings › Accounts › Sign-in options, then try again.',
      [hello.VerificationResult.DisabledByPolicy]: 'Windows Hello is turned off by your organization.',
      [hello.VerificationResult.DeviceBusy]: 'Windows Hello is busy. Try again.',
      [hello.VerificationResult.RetriesExhausted]: 'Too many attempts. Sign in to Windows with your PIN, then try again.',
    }[result] || `Windows Hello could not verify you (${result}).`);
  }
  throw new Error('Device authentication is not available on this computer.');
}

module.exports = { checkAvailability, method, prompt };
