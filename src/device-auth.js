// Device authentication for the app lock: Touch ID on macOS, Windows Hello on Windows.
// The operating system verifies the person; the app stores no password of its own.
const { systemPreferences } = require('electron');

let available = false;

const method = () =>
  process.platform === 'darwin' ? 'Touch ID' : process.platform === 'win32' ? 'Windows Hello' : null;

async function checkAvailability() {
  try {
    if (process.platform === 'darwin') {
      available = !!(systemPreferences.canPromptTouchID && systemPreferences.canPromptTouchID());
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
    try {
      await systemPreferences.promptTouchID(reason);
      return true;
    } catch (e) {
      // Electron passes along only the localized LAError description, so the text
      // follows the system language. Ask the hardware instead: if the policy can
      // still be evaluated, the prompt was cancelled; if not, Touch ID is locked
      // out or was removed and the person needs to deal with that first.
      if (systemPreferences.canPromptTouchID()) return false;
      throw new Error('Touch ID is not available right now. Unlock your Mac with your password, then try again. If it keeps failing, add a fingerprint in System Settings › Touch ID & Password.');
    }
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
