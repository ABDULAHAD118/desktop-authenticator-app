// OTP core (RFC 4226 HOTP / RFC 6238 TOTP), otpauth links, the phone app's
// otpauth-migration transfer format (protobuf, as found in the APK), and the sync vault.
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALG_NUM = { SHA1: 1, SHA256: 2, SHA512: 3 };
const NUM_ALG = { 0: 'SHA1', 1: 'SHA1', 2: 'SHA256', 3: 'SHA512' }; // 4 = MD5, unsupported

function b32decode(s) {
  s = String(s).replace(/[\s=-]/g, '').toUpperCase();
  if (!s) throw new Error('Key is empty');
  let bits = 0, val = 0; const out = [];
  for (const c of s) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('Invalid key: use only letters A–Z and digits 2–7');
    val = ((val << 5) | i) & 0xffff; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function b32encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = ((val << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

function hotp(secret, counter, digits = 6, alg = 'SHA1') {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac(alg.toLowerCase(), b32decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

const totp = (secret, digits = 6, alg = 'SHA1', period = 30, now = Date.now() / 1000) =>
  hotp(secret, Math.floor(now / period), digits, alg);

const codeFor = (a, now) => a.type === 'hotp'
  ? hotp(a.secret, a.counter, a.digits, a.alg)
  : totp(a.secret, a.digits, a.alg, a.period, now);

// Validates and normalizes an account; throws a user-readable error.
function makeAccount({ type = 'totp', secret, name, issuer = '', alg = 'SHA1', digits = 6, period = 30, counter = 0 }) {
  name = String(name || '').trim(); issuer = String(issuer || '').trim();
  if (!name) throw new Error('Account name is required');
  if (!['totp', 'hotp'].includes(type)) throw new Error('Unsupported code type');
  alg = String(alg).toUpperCase();
  if (!ALG_NUM[alg]) throw new Error(`Unsupported algorithm: ${alg}`);
  digits = Number(digits); period = Number(period); counter = Number(counter);
  if (![6, 8].includes(digits)) throw new Error('Codes must be 6 or 8 digits');
  if (!(period > 0) || !(counter >= 0)) throw new Error('Invalid period or counter');
  const key = b32decode(secret);
  if (key.length < 10) throw new Error('Key value is too short');
  return { type, secret: b32encode(key), name, issuer, alg, digits, period, counter };
}

function parseOtpauth(uri) {
  const u = new URL(uri);
  if (u.protocol !== 'otpauth:' || !['totp', 'hotp'].includes(u.host)) throw new Error('Not a valid setup link');
  const q = u.searchParams;
  const label = decodeURIComponent(u.pathname.slice(1));
  const [left, right] = label.includes(':') ? label.split(/:(.*)/s) : ['', label];
  return [makeAccount({
    type: u.host, secret: q.get('secret'), name: right || left, issuer: q.get('issuer') || left,
    alg: q.get('algorithm') || 'SHA1', digits: q.get('digits') || 6,
    period: q.get('period') || 30, counter: q.get('counter') || 0,
  })];
}

// ---- minimal protobuf ----
function readVarint(b, i) {
  let n = 0, mul = 1;
  for (;;) { const c = b[i++]; if (c === undefined) throw new Error('Corrupt transfer code'); n += (c & 0x7f) * mul; mul *= 128; if (c < 128) return [n, i]; }
}
function readFields(b) {
  const out = []; let i = 0;
  while (i < b.length) {
    let key, v; [key, i] = readVarint(b, i);
    const f = Math.floor(key / 8), wt = key & 7;
    if (wt === 0) [v, i] = readVarint(b, i);
    else if (wt === 2) { let len; [len, i] = readVarint(b, i); v = b.subarray(i, i + len); i += len; }
    else if (wt === 1) { v = b.subarray(i, i + 8); i += 8; }
    else if (wt === 5) { v = b.subarray(i, i + 4); i += 4; }
    else throw new Error('Corrupt transfer code');
    out.push([f, v]);
  }
  return out;
}
const varint = n => { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
const field = (f, v) => typeof v === 'number'
  ? Buffer.concat([varint(f * 8), varint(v)])
  : Buffer.concat([varint(f * 8 + 2), varint(v.length), v]);

function parseMigration(uri) {
  const data = (new URL(uri).searchParams.get('data') || '').replace(/ /g, '+');
  const out = [];
  for (const [f, otp] of readFields(Buffer.from(data, 'base64'))) {
    if (f !== 1) continue;
    const p = Object.fromEntries(readFields(otp));
    const alg = NUM_ALG[p[4] || 0];
    if (!alg || !p[1]) continue;
    let name = (p[2] || Buffer.alloc(0)).toString(), issuer = (p[3] || Buffer.alloc(0)).toString();
    if (!issuer && name.includes(':')) [issuer, name] = name.split(/:(.*)/s);
    out.push(makeAccount({
      type: p[6] === 1 ? 'hotp' : 'totp', secret: b32encode(p[1]), name: name || issuer || 'Account',
      issuer, alg, digits: p[5] === 2 ? 8 : 6, counter: p[7] || 0,
    }));
  }
  return out;
}

// The phone app accepts at most ~10 accounts per transfer QR code.
function exportUris(accounts, perCode = 10) {
  const batches = [];
  for (let i = 0; i < accounts.length; i += perCode) batches.push(accounts.slice(i, i + perCode));
  const batchId = crypto.randomInt(1, 2 ** 31);
  return batches.map((batch, idx) => {
    const otps = batch.map(a => field(1, Buffer.concat([
      field(1, b32decode(a.secret)), field(2, Buffer.from(a.name)), field(3, Buffer.from(a.issuer)),
      field(4, ALG_NUM[a.alg]), field(5, a.digits === 8 ? 2 : 1), field(6, a.type === 'hotp' ? 1 : 2),
      field(7, a.counter || 0),
    ])));
    const payload = Buffer.concat([...otps, field(2, 1), field(3, batches.length), field(4, idx), field(5, batchId)]);
    return `otpauth-migration://offline?data=${encodeURIComponent(payload.toString('base64'))}`;
  });
}

function parseUri(text) {
  text = String(text || '').trim();
  if (text.startsWith('otpauth-migration://')) return parseMigration(text);
  if (text.startsWith('otpauth://')) return parseOtpauth(text);
  throw new Error('This QR code or link is not a 2-step verification setup code');
}

// ---- sync vault: AES-256-GCM with a scrypt key from the user's passphrase ----
const kdf = (pass, salt) => crypto.scryptSync(pass, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

function encryptVault(accounts, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', kdf(pass, salt), iv);
  const data = Buffer.concat([c.update(JSON.stringify(accounts)), c.final()]);
  return JSON.stringify({ v: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}

function decryptVault(text, pass) {
  const v = JSON.parse(text);
  const d = crypto.createDecipheriv('aes-256-gcm', kdf(pass, Buffer.from(v.salt, 'base64')), Buffer.from(v.iv, 'base64'));
  d.setAuthTag(Buffer.from(v.tag, 'base64'));
  try { return JSON.parse(Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]).toString()); }
  catch { throw new Error('Wrong sync passphrase for the accounts already in this Google Drive'); }
}

// Newest edit per id wins; deletions are tombstones. The same account added on two
// computers keeps the smaller id on both sides, so they converge.
function merge(local, remote) {
  const m = new Map();
  for (const x of [...local, ...remote]) { const y = m.get(x.id); if (!y || x.updatedAt > y.updatedAt) m.set(x.id, x); }
  const seen = new Map();
  for (const a of [...m.values()].filter(a => !a.deleted).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const k = `${a.secret}|${a.issuer}|${a.name}`;
    if (seen.has(k)) m.set(a.id, { id: a.id, deleted: true, updatedAt: a.updatedAt });
    else seen.set(k, a.id);
  }
  return [...m.values()];
}

module.exports = { b32decode, b32encode, hotp, totp, codeFor, makeAccount, parseOtpauth, parseMigration, exportUris, parseUri, encryptVault, decryptVault, merge };
