// Google sign-in (OAuth desktop flow: loopback redirect + PKCE) and Drive appDataFolder storage.
const http = require('http');
const crypto = require('crypto');
const { shell } = require('electron');

const FILE_NAME = 'authenticator-vault.json';
const b64u = b => b.toString('base64url');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// The browser tab Google redirects to. Kept self-contained so it works with no
// network and no scripts; the app brings itself forward when the code arrives.
function callbackPage(ok, detail) {
  const mark = ok
    ? '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>'
    : '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4.5"/><path d="M12 16h.01"/></svg>';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${ok ? 'Signed in' : 'Sign-in failed'} · Desktop Authenticator</title>
<style>
  :root {
    --bg: #f6f7f9; --card: #fff; --text: #1c1f24; --muted: #5f6672; --line: #e3e6ea;
    --accent: #2563eb; --ok: #0f9d58; --ok-tint: #0f9d581f; --err: #c62828; --err-tint: #c628281a;
    color-scheme: light dark;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #15171a; --card: #1f2226; --text: #e8eaed; --muted: #a2a8b0; --line: #30343a; --accent: #7aa7ff; --ok: #3ddc84; --ok-tint: #3ddc8424; --err: #ff7a7a; --err-tint: #ff7a7a1f; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: var(--bg); color: var(--text);
    font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main {
    width: min(420px, 100%); padding: 40px 30px 30px; text-align: center;
    background: var(--card); border: 1px solid var(--line); border-radius: 16px;
    box-shadow: 0 14px 44px #00000012;
  }
  .mark {
    width: 64px; height: 64px; margin: 0 auto 20px; display: grid; place-items: center;
    border-radius: 50%; background: ${ok ? 'var(--ok-tint)' : 'var(--err-tint)'};
    color: ${ok ? 'var(--ok)' : 'var(--err)'};
  }
  h1 { margin: 0 0 8px; font-size: 1.3rem; font-weight: 650; letter-spacing: -.015em; }
  p { margin: 0; color: var(--muted); }
  p + p { margin-top: 10px; }
  footer {
    display: flex; align-items: center; justify-content: center; gap: 8px;
    margin-top: 28px; padding-top: 20px; border-top: 1px solid var(--line);
    color: var(--muted); font-size: 13px;
  }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: ${ok ? 'var(--ok)' : 'var(--err)'}; }
</style>
</head>
<body>
<main>
  <div class="mark">${mark}</div>
  <h1>${ok ? 'Google sign-in complete' : 'Google sign-in failed'}</h1>
  ${ok
    ? '<p>Desktop Authenticator is syncing your accounts. You can close this tab and go back to the app.</p>'
    : `<p>${esc(detail)}</p><p>Close this tab and try again from Desktop Authenticator.</p>`}
  <footer><span class="dot"></span>Desktop Authenticator</footer>
</main>
</body>
</html>`;
}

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

// Everything the loopback server reads out of Google's redirect, kept pure so the
// authorization code (not just "it worked") is what reaches the token request.
function readCallback(params, state) {
  const code = params.get('code');
  const denied = params.get('error');
  const ok = params.get('state') === state && !!code;
  return {
    ok,
    code: ok ? code : null,
    detail: denied === 'access_denied' ? 'The request was cancelled in the browser.' : params.get('error_description') || denied || 'The response did not match the request this app made.',
  };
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
      const cb = readCallback(u.searchParams, state);
      rs.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      }).end(callbackPage(cb.ok, cb.detail));
      srv.close(); clearTimeout(timer);
      cb.ok ? resolve(cb.code) : reject(new Error(`Google sign-in failed: ${u.searchParams.get('error') || 'invalid response'}`));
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

// Used when the person deletes the app's data: the copy in Drive is the one part
// a local wipe cannot reach.
async function remove(token, id) {
  await req(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
}

module.exports = { signIn, accessToken, download, upload, remove, callbackPage, readCallback };
