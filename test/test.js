const assert = require('assert');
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
// app lock
const lk = require('../src/lock');
const L = lk.makeLock('1234');
assert.ok(lk.checkLock(L, '1234'));
assert.ok(!lk.checkLock(L, '12345'));
assert.ok(!lk.checkLock(null, '1234'));
assert.strictEqual(lk.retryDelay(4), 0);
assert.strictEqual(lk.retryDelay(5), 30_000);
assert.strictEqual(lk.retryDelay(20), 15 * 60_000);
console.log('all tests passed');
