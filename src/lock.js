// App-lock password hashing: scrypt with a random salt, compared in constant time.
const crypto = require('crypto');

const derive = (pw, salt) => crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

function makeLock(pw) {
  const salt = crypto.randomBytes(16).toString('base64');
  return { salt, hash: derive(pw, salt).toString('base64') };
}

const checkLock = (lock, pw) => !!lock && crypto.timingSafeEqual(derive(pw, lock.salt), Buffer.from(lock.hash, 'base64'));

// Wait before the next try after 5 wrong passwords: 30 s, doubling, at most 15 min.
const retryDelay = failures => (failures < 5 ? 0 : Math.min(30_000 * 2 ** (failures - 5), 15 * 60_000));

module.exports = { makeLock, checkLock, retryDelay };
