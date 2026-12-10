// Google sign-in (OAuth desktop flow: loopback redirect + PKCE) and Drive appDataFolder storage.
const http = require('http');
const crypto = require('crypto');
const { shell } = require('electron');

const FILE_NAME = 'authenticator-vault.json';
const b64u = b => b.toString('base64url');

async function req(url, opts) {
  const r = await fetch(url, opts);
  const text = await r.text();
  if (!r.ok) {
    let m = text;
    try { const j = JSON.parse(text); m = j.error_description || j.error?.message || j.error || text; } catch {}
    if (m === 'invalid_grant' || /expired or revoked/i.test(m)) m = 'sign-in expired. Sign out and sign in again.';
    throw new Error(`Google: ${m}`);
  }
  return text;
}

async function signIn(clientId, clientSecret) {
  const verifier = b64u(crypto.randomBytes(32));
  const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const state = b64u(crypto.randomBytes(16));
  let redirect, timer;

  const code = await new Promise((resolve, reject) => {
    const srv = http.createServer((rq, rs) => {
      const u = new URL(rq.url, 'http://127.0.0.1');
      if (u.pathname !== '/') { rs.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      rs.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(`<h3 style="font-family:sans-serif">${ok ? 'Signed in. You can close this tab and return to Desktop Authenticator.' : 'Sign-in failed. Close this tab and try again.'}</h3>`);
      srv.close(); clearTimeout(timer);
      ok ? resolve(ok) : reject(new Error(`Google sign-in failed: ${u.searchParams.get('error') || 'invalid response'}`));
    });
    timer = setTimeout(() => { srv.close(); reject(new Error('Google sign-in timed out')); }, 5 * 60 * 1000);
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${srv.address().port}`;
      const q = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect, response_type: 'code', state,
        scope: 'openid email https://www.googleapis.com/auth/drive.appdata',
        code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
      });
      shell.openExternal(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
    });
  });

  const t = JSON.parse(await req('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }),
  }));
  if (!t.refresh_token) throw new Error('Google did not return a refresh token. Try again.');
  // id_token comes straight from Google's token endpoint over TLS, so reading its payload is safe.
  const email = JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url')).email;
  return { refreshToken: t.refresh_token, email };
}

async function accessToken(g) {
  const t = JSON.parse(await req('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: g.clientId, client_secret: g.clientSecret, refresh_token: g.refreshToken, grant_type: 'refresh_token' }),
  }));
  return t.access_token;
}

async function download(token) {
  const auth = { Authorization: `Bearer ${token}` };
  const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${FILE_NAME}' and trashed=false`, fields: 'files(id)' });
  const { files } = JSON.parse(await req(`https://www.googleapis.com/drive/v3/files?${q}`, { headers: auth }));
  if (!files.length) return null;
  return { id: files[0].id, body: await req(`https://www.googleapis.com/drive/v3/files/${files[0].id}?alt=media`, { headers: auth }) };
}

async function upload(token, body, id) {
  const auth = { Authorization: `Bearer ${token}` };
  if (id) {
    await req(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body });
    return;
  }
  const b = `b${crypto.randomBytes(8).toString('hex')}`;
  const meta = JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'] });
  await req('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': `multipart/related; boundary=${b}` },
    body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`,
  });
}

module.exports = { signIn, accessToken, download, upload };
