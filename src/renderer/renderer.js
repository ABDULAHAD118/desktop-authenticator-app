const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const label = a => (a.issuer ? `${a.issuer}: ${a.name}` : a.name);
const errMsg = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
let accounts = [];

function toast(msg) {
  if (!msg) return;
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t.timer); t.timer = setTimeout(() => t.classList.remove('show'), 2000 + msg.length * 40);
}

async function run(fn, ok) {
  try { const r = await fn(); toast(typeof ok === 'function' ? ok(r) : ok); return r; }
  catch (e) { toast(errMsg(e)); }
}

// Resolves to [buttonValue, FormData].
function ask(title, html, ok = 'OK', cancel = 'Cancel') {
  const d = $('#dlg'), f = $('#dlgForm');
  f.innerHTML = `<h2>${esc(title)}</h2>${html}<div class="actions"><button value="cancel" formnovalidate>${esc(cancel)}</button>${ok ? `<button value="ok" class="primary">${esc(ok)}</button>` : ''}</div>`;
  d.returnValue = '';
  d.showModal();
  f.querySelector('input, textarea, select')?.focus();
  return new Promise(res => d.addEventListener('close', () => res([d.returnValue, new FormData(f)]), { once: true }));
}

// ---------- list ----------
async function refresh() {
  if (isLocked) return;
  accounts = await api.list();
  render();
  const s = await api.googleStatus();
  $('#syncBtn').className = `icon ${s.error ? 'err' : s.signedIn ? 'on' : ''}`;
  $('#syncBtn').title = s.error ? `Sync problem: ${s.error}` : s.signedIn ? `Syncing with ${s.email}` : 'Google Drive sync (off)';
}

function render() {
  const q = $('#search').value.trim().toLowerCase();
  const shown = accounts.filter(a => label(a).toLowerCase().includes(q));
  $('#empty').hidden = accounts.length > 0;
  $('#list').innerHTML = shown.map(a => `
    <div class="card" data-id="${a.id}">
      <button class="info" title="Click to copy">
        <span class="label">${esc(label(a))}</span>
        <span class="code">––– –––</span>
      </button>
      ${a.type === 'totp'
        ? '<svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15"/></svg>'
        : '<button class="icon next" title="Next code" aria-label="Next code"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg></button>'}
      <button class="icon edit" title="Edit" aria-label="Edit ${esc(label(a))}"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg></button>
    </div>`).join('');
  tick();
}

async function tick() {
  if (isLocked) return;
  for (const c of await api.codes().catch(() => [])) {
    const el = document.querySelector(`.card[data-id="${c.id}"]`);
    if (!el) continue;
    const h = c.code.length / 2;
    el.querySelector('.code').textContent = `${c.code.slice(0, h)} ${c.code.slice(h)}`;
    const ring = el.querySelector('.ring circle');
    if (ring) {
      ring.style.strokeDashoffset = (94.25 * (1 - c.remaining / c.period)).toFixed(2);
      el.classList.toggle('expiring', c.remaining <= 5);
    }
  }
}

$('#list').addEventListener('click', e => {
  const card = e.target.closest('.card');
  if (!card) return;
  const a = accounts.find(x => x.id === card.dataset.id);
  if (e.target.closest('.next')) return run(() => api.nextHotp(a.id));
  if (e.target.closest('.edit')) return editAccount(a);
  if (e.target.closest('.info')) run(() => api.copy(a.id), 'Code copied');
});

async function editAccount(a) {
  const [v, fd] = await ask('Edit account', `
    <label>Issuer<input name="issuer" value="${esc(a.issuer)}"></label>
    <label>Account name<input name="name" required value="${esc(a.name)}"></label>
    <button value="delete" class="danger" formnovalidate>Remove account</button>`, 'Save');
  if (v === 'ok') return run(() => api.update(a.id, Object.fromEntries(fd)), 'Saved');
  if (v !== 'delete') return;
  const [c] = await ask(`Remove ${label(a)}?`,
    '<p>Removing this account will not turn off 2-step verification on the website. Make sure you have another way to sign in first. If sync is on, it is removed from your other computers too.</p>', 'Remove');
  if (c === 'ok') run(() => api.remove(a.id), 'Account removed');
}

// ---------- add ----------
const added = n => (n ? `Added ${n} account${n > 1 ? 's' : ''}` : '');
const addActions = {
  async camera() {
    if (!(await api.cameraAccess())) return toast('Allow Camera for Desktop Authenticator in System Settings › Privacy & Security › Camera');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } }); }
    catch { return toast('No camera found, or it is in use by another app'); }
    const done = ask('Scan with camera', `
      <p class="hint">Hold your phone's QR code up to the camera. If the phone shows several codes, show them one after another.</p>
      <video id="cam" autoplay playsinline muted></video>
      <p id="camStatus" role="status">Looking for a QR code…</p>`, null, 'Done');
    const video = $('#cam'), status = $('#camStatus');
    video.srcObject = stream;
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const seen = new Set();
    let open = true, total = 0;
    (async function loop() {
      while (open) {
        if (video.videoWidth) {
          canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          const data = await api.decodeFrame(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
          if (open && data && !seen.has(data)) {
            seen.add(data); // the same code stays in view for many frames
            try { total += await api.addUri(data); status.textContent = `${added(total)}. Show the next code, or click Done.`; }
            catch (e) { status.textContent = errMsg(e); }
          }
        }
        await new Promise(r => setTimeout(r, 200));
      }
    })();
    await done;
    open = false;
    stream.getTracks().forEach(t => t.stop());
    toast(added(total));
  },
  scanScreen: () => run(api.scanScreen, added),
  scanImage: () => run(api.scanImage, added),
  async manual() {
    const [v, fd] = await ask('Enter account details', `
      <label>Account name<input name="name" required placeholder="e.g. you@example.com"></label>
      <label>Your key<input name="secret" required autocomplete="off" spellcheck="false"></label>
      <label>Type of key<select name="type"><option value="totp">Time based</option><option value="hotp">Counter based</option></select></label>`, 'Add');
    if (v === 'ok') run(() => api.addManual(Object.fromEntries(fd)), added);
  },
  async paste() {
    const [v, fd] = await ask('Paste a setup link',
      '<label>Link starting with otpauth:// or otpauth-migration://<textarea name="uri" required rows="4" spellcheck="false"></textarea></label>', 'Add');
    if (v === 'ok') run(() => api.addUri(fd.get('uri')), added);
  },
};

// ---------- menu ----------
async function exportFlow() {
  if (!accounts.length) return toast('No accounts to transfer');
  const [v, fd] = await ask('Select accounts to transfer',
    accounts.map(a => `<label class="check"><input type="checkbox" name="id" value="${a.id}" checked> ${esc(label(a))}</label>`).join(''), 'Next');
  if (v !== 'ok') return;
  const ids = fd.getAll('id');
  if (!ids.length) return toast('No accounts selected');
  const qrs = await run(() => api.exportQr(ids));
  if (!qrs) return;
  await ask('Scan with your phone', `
    <p>On your phone open the authenticator app, choose Transfer accounts › Import accounts, and scan ${qrs.length > 1 ? 'each code in order' : 'this code'}.</p>
    <p class="warn">Anyone who sees ${qrs.length > 1 ? 'these codes' : 'this code'} can copy your accounts.</p>
    ${qrs.map((src, i) => `<figure><img src="${src}" alt="Transfer QR code ${i + 1}">${qrs.length > 1 ? `<figcaption>${i + 1} of ${qrs.length}</figcaption>` : ''}</figure>`).join('')}`, null, 'Done');
}

async function syncFlow() {
  const s = await api.googleStatus();
  if (s.signedIn) {
    const [v] = await ask('Google Drive sync', `
      <p>Signed in as <b>${esc(s.email)}</b></p>
      <p>Last synced: ${s.lastSync ? new Date(s.lastSync).toLocaleString() : 'not yet'}</p>
      ${s.error ? `<p class="warn">${esc(s.error)}</p>` : ''}
      <button value="signout" class="danger" formnovalidate>Sign out</button>`, 'Sync now', 'Close');
    if (v === 'ok') run(api.googleSync, 'Synced');
    if (v === 'signout') run(api.googleSignOut, 'Signed out. Your accounts stay on this computer.');
    return;
  }
  const [v, fd] = await ask('Turn on Google Drive sync', `
    <p class="hint">Back up your accounts to your Google Drive and keep them in sync on all your computers. They are locked with a passphrase first, so Google can't read them.</p>
    <label>Sync passphrase<input name="passphrase" type="password" minlength="8" required placeholder="At least 8 characters"></label>
    <p class="hint">Use the same passphrase on every computer. If you forget it, the Drive copy can't be recovered.</p>`, 'Sign in with Google');
  if (v === 'ok') {
    toast('Finish signing in in your browser…');
    run(() => api.googleSignIn(Object.fromEntries(fd)), 'Signed in and synced');
  }
}

async function appLockFlow() {
  const s = await api.lockStatus();
  const touchBox = on => (s.touchIdAvailable ? `<label class="check"><input type="checkbox" name="touchId" ${on ? 'checked' : ''}> Also unlock with Touch ID</label>` : '');
  if (!s.hasPassword) {
    const [v, fd] = await ask('Turn on app lock', `
      <p class="hint">The app locks after 5 minutes without use, when your computer sleeps or locks, and when it opens. Unlock with this password${s.touchIdAvailable ? ' or Touch ID' : ''}.</p>
      <label>App password<input name="password" type="password" minlength="4" required autocomplete="new-password"></label>
      <label>Type it again<input name="confirm" type="password" minlength="4" required autocomplete="new-password"></label>
      ${touchBox(true)}
      <p class="hint">If you forget it, you can't open the app. Your Google Drive backup can still restore your accounts on a fresh install.</p>`, 'Turn on');
    if (v !== 'ok') return;
    if (fd.get('password') !== fd.get('confirm')) return toast('The passwords do not match');
    return run(() => api.setLock({ password: fd.get('password'), touchId: fd.get('touchId') === 'on' }), 'App lock on').then(updateMenu);
  }
  const [v, fd] = await ask('App lock', `
    <p class="hint">On. The app locks after 5 minutes without use, when your computer sleeps or locks, and when it opens.</p>
    ${touchBox(s.touchId)}
    <button value="off" class="danger" formnovalidate>Turn off app lock</button>`, 'Save', 'Close');
  if (v === 'ok') return run(() => api.setLockTouchId(fd.get('touchId') === 'on'), 'Saved').then(updateMenu);
  if (v !== 'off') return;
  const [c, pf] = await ask('Turn off app lock?', '<label>App password<input name="password" type="password" required autocomplete="current-password"></label>', 'Turn off');
  if (c === 'ok') run(() => api.lockOff(pf.get('password')), 'App lock off').then(updateMenu);
}

async function updateMenu() {
  const s = await api.lockStatus();
  $('#lockNowItem').hidden = !s.enabled;
  $('#appLockItem').textContent = `${s.hasPassword ? '✓ ' : ''}App lock…`;
}

const menuActions = { export: exportFlow, sync: syncFlow, appLock: appLockFlow, lockNow: () => api.lockNow() };

// ---------- lock screen ----------
let isLocked = false;
async function showLock() {
  isLocked = true;
  accounts = [];
  $('#list').innerHTML = ''; // drop codes from the page, not just hide them
  closePopups();
  if ($('#dlg').open) $('#dlg').close(); // also stops the camera if scanning
  const s = await api.lockStatus();
  $('#lockTouch').hidden = !s.touchId;
  $('#lockPw').hidden = $('#lockForm .primary').hidden = !s.hasPassword;
  $('#lockMsg').textContent = '';
  $('#lockPw').value = '';
  $('#lock').hidden = false;
  if (s.hasPassword) $('#lockPw').focus();
  if (s.touchId) tryTouchId();
}
function hideLock() { isLocked = false; $('#lock').hidden = true; refresh(); updateMenu(); }
async function tryTouchId() {
  try { await api.unlockTouchId(); hideLock(); } catch (e) { $('#lockMsg').textContent = /cancel/i.test(errMsg(e)) ? '' : errMsg(e); }
}
$('#lockForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api.unlock($('#lockPw').value); hideLock(); }
  catch (err) { $('#lockMsg').textContent = errMsg(err); $('#lockPw').select(); }
});
$('#lockTouch').addEventListener('click', tryTouchId);
api.onLocked(showLock);

// Real input keeps the app unlocked; reported at most every 15 s.
let lastPing = 0;
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
  addEventListener(ev, () => { if (!isLocked && Date.now() - lastPing > 15_000) { lastPing = Date.now(); api.activity().catch(() => {}); } }, { passive: true });
}

function wirePopup(btn, pop, actions) {
  btn.addEventListener('click', e => { e.stopPropagation(); const open = pop.hidden; closePopups(); pop.hidden = !open; });
  pop.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) { closePopups(); actions[b.dataset.act](); } });
}
const closePopups = () => document.querySelectorAll('.popup').forEach(p => (p.hidden = true));
document.addEventListener('click', closePopups);
document.addEventListener('keydown', e => e.key === 'Escape' && closePopups());

wirePopup($('#fab'), $('#addMenu'), addActions);
wirePopup($('#menuBtn'), $('#menu'), menuActions);
$('#syncBtn').addEventListener('click', syncFlow);
$('#search').addEventListener('input', render);
api.onChanged(refresh);
setInterval(tick, 1000);
api.lockStatus().then(s => (s.locked ? showLock() : (refresh(), updateMenu())));
