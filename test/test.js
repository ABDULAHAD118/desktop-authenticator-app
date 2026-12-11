const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const o = require('../src/otp');
const k = o.b32encode(Buffer.from('12345678901234567890'));
assert.deepStrictEqual([0, 1, 2].map(c => o.hotp(k, c)), ['755224', '287082', '359152']); // RFC 4226
assert.strictEqual(o.totp(k, 8, 'SHA1', 30, 59), '94287082');                           // RFC 6238
assert.strictEqual(o.totp(o.b32encode(Buffer.from('12345678901234567890123456789012')), 8, 'SHA256', 30, 59), '46119246');
const a = o.parseUri('otpauth://totp/ACME%20Co:john@example.com?secret=JBSWY3DPEHPK3PXP&issuer=ACME%20Co&digits=8')[0];
assert.deepStrictEqual([a.issuer, a.name, a.digits], ['ACME Co', 'john@example.com', 8]);
const back = o.exportUris([a, { ...a, type: 'hotp', counter: 7, digits: 6, alg: 'SHA256' }]).flatMap(o.parseUri);
assert.deepStrictEqual(back[0], a); assert.strictEqual(back[1].counter, 7); assert.strictEqual(back[1].alg, 'SHA256');
assert.throws(() => o.makeAccount({ name: 'x', secret: 'ABC1' }));
const enc = o.encryptVault([a], 'passphrase1');
assert.deepStrictEqual(o.decryptVault(enc, 'passphrase1'), [a]);
assert.throws(() => o.decryptVault(enc, 'wrong-pass'), /Wrong sync passphrase/);
const m = o.merge([{ id: 'b', ...a, updatedAt: 1 }, { id: 'c', name: 'n', updatedAt: 5 }], [{ id: 'a', ...a, updatedAt: 2 }, { id: 'c', deleted: true, updatedAt: 9 }]);
assert.deepStrictEqual(m.filter(x => !x.deleted).map(x => x.id), ['a']); // dedupe keeps smaller id, tombstone wins
// auto-lock timing
const t = require('../src/lock-timer');
assert.deepStrictEqual(t.LOCK_AFTER, [0, 10, 30, 60, 600]);
assert.strictEqual(t.normalizeAfter(30), 30);
assert.strictEqual(t.normalizeAfter('10'), 10);
assert.strictEqual(t.normalizeAfter(999), t.DEFAULT_AFTER);
assert.strictEqual(t.normalizeAfter(undefined), t.DEFAULT_AFTER);
const at = 1_000_000;
assert.ok(!t.shouldLock({ now: at + 5_000, lastActivity: at, hiddenSince: null, after: 0 })); // "Immediately" never locks an app in use
assert.ok(!t.shouldLock({ now: at + 9_999, lastActivity: at, hiddenSince: null, after: 10 }));
assert.ok(t.shouldLock({ now: at + 10_000, lastActivity: at, hiddenSince: null, after: 10 }));
assert.ok(t.shouldLock({ now: at, lastActivity: at, hiddenSince: at, after: 0 })); // hidden + Immediately
assert.ok(!t.shouldLock({ now: at + 9_999, lastActivity: at, hiddenSince: at, after: 10 }));
assert.ok(t.shouldLock({ now: at + 10_000, lastActivity: at, hiddenSince: at, after: 10 }));
// Google sign-in callback page served by the loopback server
const d = require('../src/drive');
assert.match(d.callbackPage(true), /Google sign-in complete/);
assert.match(d.callbackPage(true), /prefers-color-scheme: dark/);
const errPage = d.callbackPage(false, '<img src=x onerror=alert(1)>');
assert.match(errPage, /Google sign-in failed/);
assert.ok(!errPage.includes('<img'), 'the callback page must escape the reason');
// The callback must hand the authorization code to the token request, not a boolean.
const cbOk = d.readCallback(new URLSearchParams({ state: 's1', code: '4/abc' }), 's1');
assert.deepStrictEqual(cbOk, { ok: true, code: '4/abc', detail: cbOk.detail });
const cbBadState = d.readCallback(new URLSearchParams({ state: 'other', code: '4/abc' }), 's1');
assert.strictEqual(cbBadState.ok, false);
assert.strictEqual(cbBadState.code, null);
const cbDenied = d.readCallback(new URLSearchParams({ state: 's1', error: 'access_denied' }), 's1');
assert.strictEqual(cbDenied.detail, 'The request was cancelled in the browser.');
// Deleting the app's data
const w = require('../src/wipe');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wipe-test-'));
fs.writeFileSync(path.join(tmpDir, 'vault.bin'), 'secret');
assert.ok(w.removeNow(tmpDir), 'the folder should be removable');
assert.ok(!fs.existsSync(tmpDir));
const [macCmd, macArgs, macHide] = w.removalCommand('/Users/x/Library/Application Support/Desktop Authenticator', 'darwin');
assert.strictEqual(macCmd, '/bin/sh');
assert.ok(macArgs.includes('/Users/x/Library/Application Support/Desktop Authenticator'), 'the path must be passed as an argument, never spliced into a shell string');
assert.strictEqual(macHide, false);
const [winCmd, winArgs, winHide] = w.removalCommand('C:\\Users\\x\\AppData\\Roaming\\Desktop Authenticator', 'win32');
assert.strictEqual(winCmd, 'cmd.exe');
assert.match(winArgs[3], /rmdir \/s \/q "C:\\Users\\x\\AppData\\Roaming\\Desktop Authenticator"/);
assert.strictEqual(winHide, true);
// Uninstall moves the .app to the Trash once the process is gone
const [trashCmd, trashArgs] = w.trashCommand('/Applications/Desktop Authenticator.app', '/Users/x');
assert.strictEqual(trashCmd, '/bin/sh');
assert.strictEqual(trashArgs[1].includes('"$2" "$3"'), true);
assert.deepStrictEqual(trashArgs.slice(-2), ['/Applications/Desktop Authenticator.app', '/Users/x/.Trash/Desktop Authenticator.app']);
// Settings page: the gear replaces the popup menu and lists every option
const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
assert.match(html, /id="settingsBtn"/);
for (const act of ['appLock', 'lockNow', 'sync', 'export', 'update', 'wipe']) assert.match(html, new RegExp(`data-act="${act}"`));
assert.ok(!/id="menu"/.test(html), 'the popup menu is gone');
console.log('all tests passed');
