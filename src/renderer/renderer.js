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
  try {
    accounts = await api.list();
    render();
    const s = await api.googleStatus();
    $('#syncBtn').className = `icon ${s.error ? 'err' : s.signedIn ? 'on' : ''}`;
    $('#syncBtn').title = s.error ? `Sync problem: ${s.error}` : s.signedIn ? `Syncing with ${s.email}` : 'Google Drive sync (off)';
  } catch (e) {
    // The lock can land between the check above and these calls; the lock screen
    // already cleared the list, so a refused read is expected, not an error.
    if (!/^Locked$/.test(errMsg(e))) throw e;
  }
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

const LOCK_AFTER = [[0, 'Immediately'], [10, 'After 10 seconds'], [20, 'After 20 seconds'], [60, 'After 1 minute'], [600, 'After 10 minutes']];
const afterSelect = sel => `<label>Require unlock after the app is hidden<select name="after">${LOCK_AFTER.map(([sec, text]) => `<option value="${sec}" ${sel === sec ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;

async function appLockFlow() {
  const s = await api.lockStatus();
  if (!s.available) {
    await ask('Privacy screen', '<p class="hint">Privacy screen uses your computer\'s own screen lock: <b>Touch ID or your Mac password</b> on Mac, <b>Windows Hello</b> (PIN, fingerprint or face) on Windows. It is not set up on this computer yet. On Windows, add a PIN in <b>Settings › Accounts › Sign-in options</b>, then reopen the app.</p>', null, 'Close');
    return;
  }
  const [v, fd] = await ask('Privacy screen', `
    <p class="hint">When on, access to this app is restricted by your screen lock: ${esc(s.method)}.</p>
    <label class="check"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''}> Privacy screen</label>
    ${afterSelect(s.after)}
    <p class="hint">The app also asks to unlock every time it opens, and when your computer sleeps or its screen locks.</p>`, 'Save', 'Close');
  if (v === 'ok') run(() => api.setLock({ enabled: fd.get('enabled') === 'on', after: Number(fd.get('after')) }), 'Saved').then(renderSettings);
}

// ---------- settings ----------
let updateState = { state: 'idle', current: null, version: null, percent: 0, error: null };

function updateText() {
  const u = updateState, cur = u.current ? `Version ${u.current}` : 'Version';
  switch (u.state) {
    case 'checking': return 'Checking for a new version…';
    case 'downloading': return `Downloading ${u.version || 'the update'}… ${u.percent || 0}%`;
    case 'ready': return `Version ${u.version} is ready — restart to install`;
    case 'installing': return 'Restarting to finish the update…';
    case 'latest': return `${cur} — up to date`;
    case 'available': return `Version ${u.version} is available`;
    case 'error': return u.error || 'Could not check for updates';
    default: return cur;
  }
}

async function renderSettings() {
  const [lock, google, info] = await Promise.all([api.lockStatus(), api.googleStatus(), api.appInfo().catch(() => ({}))]);
  updateState.current ??= info.version;
  $('#setLock').textContent = lock.enabled
    ? `On · ${LOCK_AFTER.find(([sec]) => sec === lock.after)?.[1].toLowerCase() ?? 'immediately'} · ${lock.method}`
    : lock.available ? 'Off · codes are always visible' : 'Off · screen lock is not set up';
  $('#setLockNow').hidden = !lock.enabled;
  $('#setSync').textContent = google.error || (google.signedIn ? `On · ${google.email}` : 'Off · accounts stay on this computer');
  $('#setSync').classList.toggle('err', !!google.error);
  $('#setUpdate').textContent = updateText();
  $('#setUninstall').hidden = !(info.platform === 'darwin' && info.installed); // only a real Mac app can move itself to the Trash
}

function showSettings() { $('#settings').hidden = false; $('#settingsBack').focus(); renderSettings(); }
function showList() { $('#settings').hidden = true; }

async function checkUpdates() {
  updateState = { ...updateState, state: 'checking' };
  $('#setUpdate').textContent = updateText();
  const u = await api.updateCheck().catch(e => ({ state: 'error', error: errMsg(e) }));
  updateState = { ...updateState, ...u };
  $('#setUpdate').textContent = updateText();
  if (u.state === 'latest') toast(`You are on the latest version (${u.current})`);
  if (u.state === 'error') toast(u.error || 'Could not check for updates');
  if (u.state === 'idle') toast('Update checks run in the installed app');
}

// Uninstall used to mean "drag the .app to the Trash", which leaves the data behind —
// the system runs no code then. This does both, from inside the app.
async function uninstallFlow() {
  const s = await api.googleStatus();
  const [v, fd] = await ask('Uninstall Desktop Authenticator', `
    <p class="hint">This deletes <b>every account in this app</b>, its settings and its stored files${s.signedIn ? ', and the encrypted backup in Google Drive' : ''}. Then it moves the app itself to the Trash.</p>
    <p class="hint">Dragging the app to the Trash cannot do this by itself. There is no undo, and these codes cannot be restored.</p>
    <label>Type DELETE to confirm<input name="confirm" autocomplete="off" spellcheck="false"></label>`,
    'Uninstall', 'Cancel');
  if (v !== 'ok') return;
  if (String(fd.get('confirm') || '').trim().toUpperCase() !== 'DELETE') { toast('Type DELETE to confirm'); return; }
  run(() => api.uninstallApp(), 'Uninstalling…');
}

const settingsActions = { export: exportFlow, sync: syncFlow, appLock: appLockFlow, lockNow: () => api.lockNow(), update: checkUpdates, wipe: wipeFlow, uninstall: uninstallFlow };

api.onUpdateStatus(u => {
  updateState = { ...updateState, ...u };
  if (!$('#settings').hidden) $('#setUpdate').textContent = updateText();
});
api.updateStatus().then(u => { updateState = { ...updateState, ...u }; }).catch(() => {});

// Deleting the app cannot delete its files on macOS (a .app in the Trash runs no
// code), so this is the explicit path; the Windows uninstaller does it automatically.
async function wipeFlow() {
  const s = await api.googleStatus();
  const driveNote = s.signedIn
    ? `<p class="hint">The encrypted backup in <b>${esc(s.email || 'your Google Drive')}</b> is deleted too, so it cannot bring the accounts back later.</p>`
    : '';
  const [v, fd] = await ask('Delete all data', `
    <p class="hint">This permanently deletes <b>every account in this app</b>, its settings and its stored files, then quits.</p>
    ${driveNote}
    <p class="hint">There is no undo, and these codes cannot be restored from anywhere. Make sure you can still sign in to those services another way.</p>
    <label>Type DELETE to confirm<input name="confirm" autocomplete="off" spellcheck="false"></label>`,
    'Delete and quit', 'Cancel');
  if (v !== 'ok') return;
  if (String(fd.get('confirm') || '').trim().toUpperCase() !== 'DELETE') { toast('Type DELETE to confirm'); return; }
  run(() => api.wipeData(), 'Deleting your data…');
}

// ---------- lock screen ----------
let isLocked = false, prompting = false, promptedOnce = false;
async function showLock() {
  if (isLocked) return;
  isLocked = true;
  promptedOnce = false;
  accounts = [];
  $('#list').innerHTML = ''; // drop codes from the page, not just hide them
  showList();
  closePopups();
  if ($('#dlg').open) $('#dlg').close(); // also stops the camera if scanning
  const s = await api.lockStatus();
  const method = s.method || 'your device';
  $('#lockMethod').textContent = method;
  $('#lockAuth').textContent = `Unlock with ${method}`;
  $('#lockMsg').textContent = '';
  $('#lock').hidden = false;
  if (document.hasFocus()) tryUnlock(true); else $('#lockAuth').focus();
}
function hideLock() { isLocked = false; $('#lock').hidden = true; refresh(); }
async function tryUnlock(auto = false) {
  if (!isLocked || prompting || (auto && promptedOnce)) return;
  promptedOnce = true;
  prompting = true;
  $('#lockMsg').textContent = '';
  try {
    if (await api.unlock()) hideLock();
    else $('#lockMsg').textContent = 'Not verified. Try again.';
  } catch (e) { $('#lockMsg').textContent = errMsg(e); }
  finally { prompting = false; }
}
$('#lockAuth').addEventListener('click', () => tryUnlock(false));
addEventListener('focus', () => { if (isLocked) tryUnlock(true); });
api.onLocked(showLock);


function wirePopup(btn, pop, actions) {
  btn.addEventListener('click', e => { e.stopPropagation(); const open = pop.hidden; closePopups(); pop.hidden = !open; });
  pop.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) { closePopups(); actions[b.dataset.act](); } });
}
const closePopups = () => document.querySelectorAll('.popup').forEach(p => (p.hidden = true));
document.addEventListener('click', closePopups);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || $('#dlg').open) return; // the dialog closes itself
  closePopups();
  showList();
});

$('#settingsBtn').addEventListener('click', showSettings);
$('#settingsBack').addEventListener('click', showList);
$('#settings').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b) settingsActions[b.dataset.act]();
});
wirePopup($('#fab'), $('#addMenu'), addActions);
$('#syncBtn').addEventListener('click', syncFlow);
$('#search').addEventListener('input', render);
api.onChanged(refresh);
setInterval(tick, 1000);
// First install: offer the privacy screen once, like the phone app's setup.
async function privacyIntro(s) {
  const [v, fd] = await ask('Turn on privacy screen?', `
    <p>Keep your codes private. When privacy screen is on, access to this app is restricted by your screen lock: ${esc(s.method)}.</p>
    ${afterSelect(s.after)}
    <p class="hint">You can change this later in Settings › Privacy screen.</p>`, 'Turn on', 'Not now');
  if (v === 'ok') await run(() => api.setLock({ enabled: true, after: Number(fd.get('after')) }), 'Privacy screen on');
  else await api.lockAsked();
}
api.lockStatus().then(s => (s.locked ? showLock() : (refresh(), s.ask && privacyIntro(s))));
