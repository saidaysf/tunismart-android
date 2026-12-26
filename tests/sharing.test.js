// Sharing tests — a picture of the partner ("Hubby") set from this phone. Run with:  node --test tests/
// The picture is kept on this phone only (its photo store and settings), never synced, and saved in backups. It stands
// for the partner before anyone joined, and for the only other member while their own photo is not on this phone.
// Self-contained: an in-memory phone storage, a fake network (nothing leaves this process, no server) and a minimal
// fake page with the real screen code (ui/core.js, views.js, sheets.js) and its tap handlers.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

// App timers (batched writes, sync retries, toasts) must not keep this test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const copy = (o) => JSON.parse(JSON.stringify(o));

// ---------- phone storage (stands in for IndexedDB) ----------
const mem = { docs: {}, blobs: {}, mode: 'indexeddb' };
TS.db = {
  mode: () => mem.mode,
  open: () => Promise.resolve(),
  loadAll: () => Promise.resolve(Object.keys(mem.docs).map((k) => copy(mem.docs[k]))),
  writeBatch: (rows) => {
    rows.forEach((r) => { const k = r.c + ':' + r.id; if (r.doc === null) delete mem.docs[k]; else mem.docs[k] = { k, c: r.c, id: r.id, doc: copy(r.doc) }; });
    return Promise.resolve();
  },
  putBlob: (id, b) => { mem.blobs[id] = b; return Promise.resolve(); },
  getBlob: (id) => Promise.resolve(mem.blobs[id] || null),
  deleteBlob: (id) => { delete mem.blobs[id]; return Promise.resolve(); },
  clearAll: () => { mem.docs = {}; mem.blobs = {}; return Promise.resolve(); },
  persist: () => Promise.resolve(false)
};

// ---------- network: every request is recorded; one the test does not answer fails like a phone without signal ----------
const net = { calls: [], handler: null };
globalThis.fetch = function (url, init) {
  init = init || {};
  const call = { url: String(url), method: init.method || 'GET', body: init.body, headers: init.headers || {} };
  net.calls.push(call);
  const r = net.handler ? net.handler(call) : null;
  return r ? Promise.resolve(r) : Promise.reject(new TypeError('Failed to fetch'));
};
function reply(status, body) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)), blob: () => Promise.resolve(new Blob([text])) };
}
globalThis.WebSocket = function FakeSocket() { this.readyState = 0; }; // no realtime connection here
globalThis.WebSocket.prototype.send = function () {};
globalThis.WebSocket.prototype.close = function () { this.readyState = 3; };

['data/store.js', 'data/seed.js', 'app/actions.js', 'app/images.js', 'sync/sync.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, images: IMG, sync: SY } = TS;

// ---------- helpers ----------
async function newPhone() { await S.reset(); A.bootstrap(null); await S.flush(); }
const jpeg = (text) => new Blob([Buffer.from(text)], { type: 'image/jpeg' });
async function bytesOf(id) { const b = await TS.db.getBlob(id); return b ? Buffer.from(await b.arrayBuffer()).toString() : null; }
const T0 = '2026-12-20T10:00:00.000000+00:00';
/** This phone signed in as u1 and syncing with household `hid` (as left by sign-in; set directly). */
function shareWith(hid) {
  S.setMeta('syncConfig', { url: 'https://test.supabase.co', anonKey: 'sb_publishable_test' });
  S.setMeta('session', { access_token: 'tok', refresh_token: 'ref', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'a@test.local' } });
  S.setMeta('syncState', { householdId: hid, cursor: T0 });
}
function fromServer(c, id, rev) { S.put(c, Object.assign({}, S.raw(c, id), { _rev: rev || T0 }), { remote: true }); }
function stopSharing() { net.handler = null; SY.forget(); }
/** The partner's own photo, as it arrives from their phone: its record, the picture (unless `missing`), their member entry. */
async function partnerOwnPhoto(uid, name, imageId, missing) {
  if (!missing) await TS.db.putBlob(imageId, jpeg('own:' + imageId));
  S.put('images', { id: imageId, productId: null, source: 'photo', kind: 'avatar', match: 'confirmed', confirmedBy: uid, cached: true, createdAt: Date.now() }, { remote: true });
  const mm = Object.assign({}, S.household().members || {});
  mm[uid] = Object.assign({}, mm[uid], { name, photoImageId: imageId });
  S.patch('household', 'main', { members: mm }, { remote: true });
}

// ---------- the screen code on a fake page (loaded once, by the first test that needs it) ----------
let page = null;
/** ui/core.js, views.js and sheets.js on a minimal fake page (elements kept by id), with their tap and form handlers.
    The last message shown is page.byId.toastText.textContent. Each test ends with offPage(). */
function ui() {
  if (!page) {
    const byId = {};
    const el = (id) => ({ id, style: {}, dataset: {}, attrs: {}, children: [], textContent: '', innerHTML: '', value: '',
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, removeEventListener() {},
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, removeAttribute(k) { delete this.attrs[k]; },
      appendChild() {}, removeChild() {}, remove() {}, querySelectorAll() { return []; }, querySelector() { return null; }, contains() { return false; },
      click() { this.clicked = true; }, focus() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; } });
    page = { byId, el, click: {}, submit: {} };
    page.doc = { addEventListener() {}, getElementById: (id) => byId[id] || (byId[id] = el(id)), querySelector: () => el('q'),
      querySelectorAll: () => [], createElement: (t) => el('new-' + t), documentElement: el('html'), body: el('body'),
      readyState: 'complete', visibilityState: 'visible' };
    globalThis.document = page.doc;
    require(path.join(JS, 'ui', 'core.js'));
    const { onClick, onSubmit } = TS.ui;
    TS.ui.onClick = (name, fn) => { page.click[name] = fn; return onClick(name, fn); };
    TS.ui.onSubmit = (name, fn) => { page.submit[name] = fn; return onSubmit(name, fn); };
    try {
      require(path.join(JS, 'ui', 'views.js'));
      require(path.join(JS, 'ui', 'sheets.js'));
    } finally { TS.ui.onClick = onClick; TS.ui.onSubmit = onSubmit; }
  }
  globalThis.document = page.doc;
  return page;
}
function offPage() { delete globalThis.document; }

/** "Add a photo of …" in the Sharing sheet: a picture chosen in the gallery (`bytes`, as downscaled). Resolves its id
    and what the flow asked for (file input, then the downscale size and quality). */
async function choosePartnerPhoto(bytes) {
  const pg = ui(), saved = { pickFile: TS.ui.pickFile, downscale: IMG.downscale }, asked = [];
  TS.ui.pickFile = (input) => { asked.push(input); return Promise.resolve({ name: 'hubby.jpg' }); };
  IMG.downscale = (file, max, quality) => { asked.push([file.name, max, quality]); return Promise.resolve(jpeg(bytes)); };
  try { await pg.click['partner-photo'](); } finally { TS.ui.pickFile = saved.pickFile; IMG.downscale = saved.downscale; }
  return { id: S.meta('partnerPhoto', null), asked };
}
/** The "Share(d) with" row of the list, drawn again once the pictures it looked for are on this phone (as on the phone). */
async function strip() {
  const pg = ui();
  TS.views.renderShare();
  await sleep(5);
  return { label: pg.byId.shareLabel.textContent, people: pg.byId.sharePeople.innerHTML };
}
/** The Sharing sheet's content, once the pictures it looked for are on this phone. */
async function sharingSheet() {
  const pg = ui();
  TS.sheets.openShare();
  await sleep(5);
  const html = pg.byId.sheetBody.innerHTML;
  TS.ui.closeSheet(true);
  return html;
}
const plus = () => '<button class="add-person" data-action="open-share" aria-label="Invite ' + TS.ui.esc(S.household().partnerLabel || 'your partner') + '">' + TS.ui.icon('plus') + '</button>';
const partnerFace = (name, inner) => '<button class="avatar partner" data-action="open-share" aria-label="' + TS.ui.esc(name) + '">' + inner + '</button>';
const img = (id) => '<img data-img="' + id + '" alt="">';
/** Every button and form in `html` has a handler (no decorative controls). */
function allWired(html) {
  const reg = TS.ui.handlerNames(), out = [];
  html.replace(/data-action="([^"]+)"/g, (m, n) => { if (reg.click.indexOf(n) === -1) out.push('click:' + n); return m; });
  html.replace(/data-form="([^"]+)"/g, (m, n) => { if (reg.submit.indexOf(n) === -1) out.push('submit:' + n); return m; });
  return out;
}

// ---------- choosing the picture ----------
test('Partner photo: chosen like your own (gallery, downscaled to 400 px), kept in this phone\'s photo store and settings only', async () => {
  await newPhone();
  const pg = ui(), images = S.all('images').length;
  try {
    const first = await choosePartnerPhoto('face-1');
    assert.match(first.id, /^partner_\w+$/);
    assert.deepEqual(first.asked, ['fileUpload', ['hubby.jpg', 400, 0.85]]);
    assert.equal(await bytesOf(first.id), 'face-1');
    assert.equal(pg.byId.toastText.textContent, 'Photo of Hubby saved on this phone');
    await S.flush();
    assert.equal(mem.docs['meta:partnerPhoto'].doc.value, first.id, 'saved on the phone, not only in memory');
    assert.equal(S.all('images').length, images, 'no photo record: nothing for the household to sync');
    assert.equal(JSON.stringify(S.dump(false)).indexOf(first.id), -1, 'in no synced record');
    const second = await choosePartnerPhoto('face-2');
    assert.notEqual(second.id, first.id);
    await sleep(0);
    assert.equal(await bytesOf(second.id), 'face-2');
    assert.equal(await bytesOf(first.id), null, 'the picture it replaced is deleted');
    // Picker closed without a picture: nothing changes.
    const pick = TS.ui.pickFile;
    TS.ui.pickFile = () => Promise.resolve(null);
    try { await pg.click['partner-photo'](); } finally { TS.ui.pickFile = pick; }
    assert.equal(S.meta('partnerPhoto'), second.id);
  } finally { offPage(); }
});

// ---------- the "Share(d) with" row ----------
test('Share row: before anyone joined, the partner\'s picture stands for them (green ring, their name); without one, as before', async () => {
  await newPhone();
  ui();
  try {
    let row = await strip();
    assert.equal(row.label, 'Share with Hubby');
    assert.equal(row.people, '<button class="avatar" data-action="open-share" aria-label="Me">M</button>' + plus(), 'no picture: this phone\'s own face, as before');
    const { id } = await choosePartnerPhoto('face');
    TS.views.renderShare(); // drawn before the picture is read: the initials, never an empty circle
    assert.equal(page.byId.sharePeople.innerHTML, partnerFace('Hubby', 'H') + plus());
    row = await strip();
    assert.equal(row.people, partnerFace('Hubby', img(id)) + plus(), 'the partner\'s face with the picture, then the green +');
    assert.equal(row.people.indexOf('aria-label="Me"'), -1);
    assert.equal(row.label, 'Share with Hubby', 'not shared yet: the label still invites');
    A.updateHousehold({ partnerLabel: 'Karim' }); // renamed in Settings
    row = await strip();
    assert.equal(row.people, partnerFace('Karim', img(id)) + plus());
    assert.equal(row.label, 'Share with Karim');
  } finally { offPage(); }
});

test('Share row, one other member: their own photo wins, this phone\'s picture is the fallback, initials otherwise', async () => {
  await newPhone();
  ui();
  try {
    A.updateHousehold({ members: { u2: { name: 'Karim' } } });
    let row = await strip();
    assert.equal(row.people, partnerFace('Karim', 'K') + plus(), 'no picture: initials, as before');
    const { id } = await choosePartnerPhoto('face');
    row = await strip();
    assert.equal(row.people, partnerFace('Karim', img(id)) + plus(), 'no own photo: this phone\'s picture');
    A.updateHousehold({ members: { u2: { name: 'Member' } } }); // joined without setting a name
    assert.equal((await strip()).people, partnerFace('Hubby', img(id)) + plus(), 'the name from Settings, as on the list');
    // Their own photo came with sync: shown once it is on this phone, this phone's picture until then.
    await partnerOwnPhoto('u2', 'Karim', 'img_karim');
    TS.views.renderShare();
    assert.equal(page.byId.sharePeople.innerHTML, partnerFace('Karim', img(id)) + plus(), 'while their photo is read');
    row = await strip();
    assert.equal(row.people, partnerFace('Karim', img('img_karim')) + plus(), 'their own photo wins');
    // An own photo that cannot be shown on this phone (not downloaded): this phone's picture stays.
    await partnerOwnPhoto('u2', 'Karim', 'img_far', true);
    row = await strip();
    assert.equal(row.people, partnerFace('Karim', img(id)) + plus());
  } finally { offPage(); }
});

test('Two or more other members: this phone\'s picture is not used, and the Sharing sheet has no row for it', async () => {
  await newPhone();
  ui();
  try {
    const { id } = await choosePartnerPhoto('face');
    A.updateHousehold({ members: { u2: { name: 'Karim' }, u3: { name: 'Sami' } } });
    const row = await strip();
    assert.equal(row.people, partnerFace('Karim', 'K') + partnerFace('Sami', 'S') + plus());
    const html = await sharingSheet();
    assert.equal(html.indexOf('partner-photo'), -1);
    assert.equal(html.indexOf(id), -1);
    A.updateHousehold({ members: { u2: { name: 'Karim' }, u3: { name: 'Sami', left: true } } }); // one partner again
    assert.equal((await strip()).people, partnerFace('Karim', img(id)) + plus());
    assert.equal(S.meta('partnerPhoto'), id, 'kept meanwhile');
  } finally { offPage(); }
});

// ---------- the Sharing sheet ----------
test('Sharing sheet: one row for the partner — escaped name, picker, Remove only with a picture; their own photo replaces both', async () => {
  await newPhone();
  ui();
  try {
    const name = 'Bob <i>&"', e = TS.ui.esc(name);
    A.updateHousehold({ partnerLabel: name });
    let html = await sharingSheet();
    assert.ok(html.indexOf('<button class="avatar partner" data-action="partner-photo" aria-label="Add a photo of ' + e + '">' + TS.ui.esc(TS.ui.initials(name)) + '</button>') !== -1, html.slice(0, 1200));
    assert.ok(html.indexOf('<b>' + e + '</b><div class="small muted">Only on this phone — ' + e + '’s own photo replaces it once they add one.</div>') !== -1);
    assert.equal(html.indexOf(name), -1, 'the name is always escaped');
    assert.equal(html.indexOf('partner-photo-remove'), -1, 'nothing to remove yet');
    assert.ok(html.indexOf('data-action="profile-photo"') < html.indexOf('data-action="partner-photo"'), 'under your own photo and name');
    assert.equal(html.split('data-action="partner-photo"').length, 2, 'one row');
    const { id } = await choosePartnerPhoto('face');
    assert.equal(page.byId.toastText.textContent, 'Photo of ' + name + ' saved on this phone');
    html = await sharingSheet();
    assert.ok(html.indexOf('<button class="avatar partner" data-action="partner-photo" aria-label="Change ' + e + '’s photo">' + img(id) + '</button>') !== -1);
    assert.ok(html.indexOf('<button class="btn quiet small" data-action="partner-photo-remove">Remove</button>') !== -1);
    assert.deepEqual(allWired(html), [], 'every button and form has a handler');
    assert.deepEqual(allWired((await strip()).people), []);
    // The partner joined and added their own photo: shown with nothing to change here.
    await partnerOwnPhoto('u2', 'Karim', 'img_karim');
    html = await sharingSheet();
    assert.ok(html.indexOf('<span class="avatar partner">' + img('img_karim') + '</span><div style="flex:1;min-width:0"><b>Karim</b><div class="small muted">Karim’s own photo</div></div>') !== -1, html.slice(0, 1200));
    assert.equal(html.indexOf('data-action="partner-photo'), -1, 'no picker, no Remove');
    assert.equal(S.meta('partnerPhoto'), id, 'this phone\'s picture is kept (the fallback while theirs is not on this phone)');
  } finally { offPage(); }
});

test('Remove: the picture and its setting go, the row and the sheet are as before, and Undo brings the same picture back', async () => {
  await newPhone();
  const pg = ui(), shown = TS.ui.toast, toasts = [];
  TS.ui.toast = function (text, label, fn) { toasts.push({ text, label, fn }); return shown.apply(this, arguments); };
  try {
    const { id } = await choosePartnerPhoto('face');
    await pg.click['partner-photo-remove']();
    await sleep(0);
    assert.equal(S.meta('partnerPhoto', null), null);
    assert.equal(await bytesOf(id), null);
    const t = toasts[toasts.length - 1];
    assert.deepEqual([t.text, t.label], ['Photo of Hubby removed', 'Undo']);
    assert.equal((await strip()).people, '<button class="avatar" data-action="open-share" aria-label="Me">M</button>' + plus());
    let html = await sharingSheet();
    assert.ok(html.indexOf('aria-label="Add a photo of Hubby">H</button>') !== -1);
    assert.equal(html.indexOf('partner-photo-remove'), -1);
    t.fn(); // Undo
    await sleep(5);
    assert.equal(S.meta('partnerPhoto'), id);
    assert.equal(await bytesOf(id), 'face');
    assert.equal((await strip()).people, partnerFace('Hubby', img(id)) + plus());
    // Undo after another picture was chosen meanwhile leaves the new one.
    await pg.click['partner-photo-remove']();
    const undo = toasts[toasts.length - 1].fn;
    const next = await choosePartnerPhoto('newer');
    undo();
    await sleep(5);
    assert.equal(S.meta('partnerPhoto'), next.id);
    assert.equal(await bytesOf(id), null);
  } finally { TS.ui.toast = shown; offPage(); }
});

// ---------- backups ----------
test('Backup: the picture is saved with this phone\'s settings; Replace brings it back, Merge only from the same person and keeps this phone\'s own', async () => {
  await newPhone();
  A.setProfile({ name: 'Amira' });
  ui();
  let id, mine;
  try { id = (await choosePartnerPhoto('face-b')).id; } finally { offPage(); }
  const backup = copy(await A.exportBackup()); // as written to the file and read back
  assert.equal(backup.meta.partnerPhoto, id);
  assert.match(backup.photos[id], /^data:image\/jpeg;base64,/);
  assert.equal(Buffer.from(backup.photos[id].split(',')[1], 'base64').toString(), 'face-b');
  assert.equal(backup.photosIncluded, 1);
  // Replace (a reinstall, a new phone)
  await newPhone();
  let res = await A.importBackup(copy(backup), { replace: true });
  assert.equal(S.meta('partnerPhoto'), id);
  assert.equal(await bytesOf(id), 'face-b');
  assert.equal(res.photos, 1);
  // Merge into a phone without one, set up by the same person (the same name, written differently): taken
  await newPhone();
  A.setProfile({ name: '  amira ' });
  res = await A.importBackup(copy(backup), {});
  assert.equal(S.meta('partnerPhoto'), id);
  assert.equal(await bytesOf(id), 'face-b');
  assert.equal(res.photos, 1);
  // Merge into the partner's phone: the backup's picture "of the partner" shows this phone's own user, so it is not taken
  await newPhone();
  A.setProfile({ name: 'Karim' });
  res = await A.importBackup(copy(backup), {});
  assert.equal(S.meta('partnerPhoto', null), null);
  assert.equal(await bytesOf(id), null);
  assert.equal(res.photos, 0);
  assert.equal(S.profile().name, 'Karim', 'a merge keeps this phone\'s own profile');
  // ...nor when it cannot be told who made the backup (no name on this phone, or none in the backup)
  await newPhone();
  res = await A.importBackup(copy(backup), {});
  assert.equal(S.meta('partnerPhoto', null), null);
  assert.equal(await bytesOf(id), null);
  const by = (profile) => { const b = copy(backup); if (profile) b.meta.profile = profile; else delete b.meta.profile; return b; };
  for (const unknown of [null, { memberId: 'me', name: 'Me' }]) {
    await newPhone();
    A.setProfile({ name: 'Amira' });
    await A.importBackup(by(unknown), {});
    assert.equal(S.meta('partnerPhoto', null), null, JSON.stringify(unknown));
  }
  // Signed in: the account decides, not the name
  await newPhone();
  A.setProfile({ memberId: 'u1', name: 'Amira B.' });
  await A.importBackup(by({ memberId: 'u1', name: 'Amira' }), {});
  assert.equal(S.meta('partnerPhoto'), id, 'the same account');
  await newPhone();
  A.setProfile({ memberId: 'u2', name: 'Amira' });
  await A.importBackup(by({ memberId: 'u1', name: 'Amira' }), {});
  assert.equal(S.meta('partnerPhoto', null), null, 'another account with the same name');
  // Merge into a phone with its own: kept, the backup's is not stored
  await newPhone();
  A.setProfile({ name: 'Amira' });
  ui();
  try { mine = (await choosePartnerPhoto('mine')).id; } finally { offPage(); }
  res = await A.importBackup(copy(backup), {});
  assert.equal(S.meta('partnerPhoto'), mine);
  assert.equal(await bytesOf(mine), 'mine');
  assert.equal(await bytesOf(id), null);
  assert.equal(res.photos, 0);
  // Replace on that phone: exactly the backup
  await A.importBackup(copy(backup), { replace: true });
  assert.equal(S.meta('partnerPhoto'), id);
  assert.equal(await bytesOf(mine), null);
  // A backup made without its photos: no picture setting without its picture
  const bare = copy(await A.exportBackup({ photos: false }));
  assert.equal(bare.meta.partnerPhoto, id);
  await newPhone();
  await A.importBackup(copy(bare), { replace: true });
  assert.equal(S.meta('partnerPhoto', null), null);
  // A file naming another picture (the banner, a product photo) as the partner's is not taken for it: Remove would
  // delete that picture.
  const naming = (other) => { const odd = copy(backup); odd.meta.partnerPhoto = other; odd.photos = { [other]: backup.photos[id] }; return odd; };
  await newPhone();
  await A.importBackup(naming('banner'), { replace: true });
  assert.equal(S.meta('partnerPhoto', null), null);
  await A.importBackup(naming('img_own1'), {});
  assert.equal(S.meta('partnerPhoto', null), null);
});

// ---------- previous version, live sharing, erase, storage problems ----------
test('Previous version (no picture setting): the row, the sheet\'s other parts, the backup and the data are as before', async () => {
  await newPhone();
  ui();
  try {
    const before = JSON.stringify(S.dump(true));
    assert.equal((await strip()).people, '<button class="avatar" data-action="open-share" aria-label="Me">M</button>' + plus());
    const html = await sharingSheet();
    assert.ok(html.indexOf('aria-label="Add a photo of Hubby">H</button>') !== -1, 'the one new row, ready for a picture');
    assert.equal(JSON.stringify(S.dump(true)), before, 'drawing the row and the sheet writes nothing');
    A.updateHousehold({ members: { u2: { name: 'Karim' } } });
    assert.equal((await strip()).people, partnerFace('Karim', 'K') + plus());
    await partnerOwnPhoto('u2', 'Karim', 'img_karim');
    assert.equal((await strip()).people, partnerFace('Karim', img('img_karim')) + plus());
  } finally { offPage(); }
  const backup = copy(await A.exportBackup());
  assert.deepEqual(Object.keys(backup.meta).sort(), ['activeListId', 'profile', 'seededAt']);
  await newPhone();
  const res = await A.importBackup(backup, { replace: true });
  assert.equal(res.photos, 1, 'the partner\'s own photo, as before');
  assert.equal(S.meta('partnerPhoto', null), null);
});

test('Live sharing: the picture is never sent; creating, joining, leaving, signing in and out keep it; "Erase everything" clears it', async () => {
  await newPhone();
  ui();
  let id;
  try { id = (await choosePartnerPhoto('face')).id; } finally { offPage(); }
  A.setProfile({ memberId: 'u1', name: 'Amira' });
  A.updateHousehold({ members: { u1: { name: 'Amira' } } });
  shareWith(null);
  const pushed = [];
  let memberships = [];
  net.calls = [];
  net.handler = (c) => {
    if (c.url.indexOf('/rpc/create_household') !== -1) return reply(200, '"h1"');
    if (c.url.indexOf('/rpc/accept_invite') !== -1) return reply(200, '"h3"');
    if (c.url.indexOf('/rest/v1/household_members?select=household_id') !== -1) return reply(200, memberships);
    if (c.url.indexOf('/rpc/push_records') !== -1) { pushed.push(c.body); return reply(200, []); }
    if (c.url.indexOf('/rest/v1/records?') !== -1) return reply(200, []);
    if (c.url.indexOf('/rest/v1/household_members?') !== -1) return c.method === 'DELETE' ? reply(204) : reply(200, []);
    if (c.url.indexOf('/storage/v1/object/') !== -1) return reply(200, { Key: 'x' });
    return null;
  };
  try {
    await SY.createHousehold('Our home', 'Amira');
    await SY.uploadPhotos();
    await S.flush();
    assert.equal(net.calls.filter((c) => c.url.indexOf(id) !== -1 || String(c.body || '').indexOf(id) !== -1).length, 0, 'never sent');
    assert.equal(JSON.stringify(S.meta('outbox', {})).indexOf(id), -1);
    assert.equal(pushed.join('').indexOf('partnerPhoto'), -1);
    // The partner joins (their member entry arrives with sync), without a photo of their own yet.
    fromServer('household', 'main');
    S.patch('household', 'main', { members: { u1: { name: 'Amira' }, u2: { name: 'Karim' } } }, { remote: true });
    ui();
    try {
      const row = await strip();
      assert.equal(row.label, 'Shared with Karim');
      assert.equal(row.people, partnerFace('Karim', img(id)) + plus());
      // This phone leaves: the partner to come again, with the same picture.
      assert.equal(await SY.leaveHousehold(), true);
      assert.equal((await strip()).people, partnerFace('Hubby', img(id)) + plus());
      // Signed in to an account of another household, then joined a third one with an invite code.
      memberships = [{ household_id: 'h2', display_name: 'Amira', user_id: 'u1' }];
      assert.deepEqual(await SY.afterSignIn(), { household: 'h2' });
      assert.equal(await SY.joinHousehold('ABCD-EFGH', 'Amira'), 'h3');
      assert.equal((await strip()).people, partnerFace('Hubby', img(id)) + plus());
    } finally { offPage(); }
    assert.equal(S.meta('partnerPhoto'), id);
    assert.equal(await bytesOf(id), 'face');
    assert.equal(net.calls.filter((c) => c.url.indexOf(id) !== -1 || String(c.body || '').indexOf(id) !== -1).length, 0, 'still never sent');
    SY.signOut();
    SY.forget();
    assert.equal(S.meta('partnerPhoto'), id, 'signing out and disconnecting keep it');
  } finally { stopSharing(); }
  await A.resetAll();
  assert.equal(S.meta('partnerPhoto', null), null);
  assert.equal(await bytesOf(id), null);
});

test('Storage problem: the row and the sheet still draw, and a failed save or a picture that cannot be read breaks nothing', async () => {
  await newPhone();
  const pg = ui(), db = Object.assign({}, TS.db);
  try {
    const { id } = await choosePartnerPhoto('face');
    mem.mode = 'memory';
    assert.equal(S.storageProblem().kind, 'memory');
    S.setMeta('partnerPhoto', 'partner_unread'); // its picture cannot be read
    TS.db.getBlob = () => { throw new Error('storage unreadable'); };
    assert.doesNotThrow(() => { TS.views.renderShare(); });
    const row = await strip();
    assert.equal(row.people, partnerFace('Hubby', 'H') + plus(), 'the initials');
    assert.ok((await sharingSheet()).indexOf('aria-label="Change Hubby’s photo">H</button>') !== -1);
    await pg.click['partner-photo-remove'](); // no copy to keep for Undo: removed without one
    assert.equal(S.meta('partnerPhoto', null), null);
    assert.equal(pg.byId.toastText.textContent, 'Photo of Hubby removed');
    // Saving the picture fails: reported (the tap handler shows the error), the setting is unchanged.
    S.setMeta('partnerPhoto', id);
    TS.db.putBlob = () => Promise.reject(new Error('The quota has been exceeded.'));
    const pick = TS.ui.pickFile, down = IMG.downscale;
    TS.ui.pickFile = () => Promise.resolve({ name: 'x.jpg' });
    IMG.downscale = () => Promise.resolve(jpeg('x'));
    try { await assert.rejects(pg.click['partner-photo'](), /quota/); } finally { TS.ui.pickFile = pick; IMG.downscale = down; }
    assert.equal(S.meta('partnerPhoto'), id);
  } finally { Object.assign(TS.db, db); mem.mode = 'indexeddb'; offPage(); }
});

// ---------- review regressions ----------
test('Sharing sheet: the partner\'s own photo not on this phone yet — this phone\'s picture shows, is not called theirs, and can be changed or removed', async () => {
  await newPhone();
  ui();
  try {
    const { id } = await choosePartnerPhoto('face');
    A.updateHousehold({ members: { u2: { name: 'Karim' } } });
    await partnerOwnPhoto('u2', 'Karim', 'img_far', true); // their photo record came with sync, its picture did not (not sent yet)
    let html = await sharingSheet();
    assert.ok(html.indexOf('<button class="avatar partner" data-action="partner-photo" aria-label="Change Karim’s photo">' + img(id) + '</button>') !== -1, html.slice(0, 1200));
    assert.ok(html.indexOf('<div class="small muted">Only on this phone — Karim’s own photo replaces it once they add one.</div>') !== -1);
    assert.ok(html.indexOf('data-action="partner-photo-remove"') !== -1, 'this phone\'s picture can be removed');
    assert.equal(html.indexOf('<span class="avatar partner">'), -1, 'not shown as their own photo');
    assert.equal((await strip()).people, partnerFace('Karim', img(id)) + plus(), 'as in the share row');
    S.setMeta('partnerPhoto', null); // no picture here either: initials, and one can be added meanwhile
    html = await sharingSheet();
    assert.ok(html.indexOf('aria-label="Add a photo of Karim">K</button>') !== -1);
    assert.equal(html.indexOf('own photo</div>'), -1);
    // Their picture arrives: their own photo, with nothing to change here.
    await TS.db.putBlob('img_far', jpeg('own:img_far'));
    html = await sharingSheet();
    assert.ok(html.indexOf('<span class="avatar partner">' + img('img_far') + '</span><div style="flex:1;min-width:0"><b>Karim</b><div class="small muted">Karim’s own photo</div></div>') !== -1, html.slice(0, 1200));
    assert.equal(html.indexOf('data-action="partner-photo'), -1);
  } finally { offPage(); }
});

test('Backup: a damaged picture of the partner in the file brings no setting back (the share row stays as before)', async () => {
  await newPhone();
  ui();
  let id;
  try { id = (await choosePartnerPhoto('face')).id; } finally { offPage(); }
  const bad = copy(await A.exportBackup());
  bad.photos[id] = 'data:image/jpeg;charset=utf-8,not-base64'; // not a picture restorePhotos can store
  for (const replace of [true, false]) {
    await newPhone();
    await A.importBackup(copy(bad), { replace });
    assert.equal(S.meta('partnerPhoto', null), null, replace ? 'Replace' : 'Merge');
    assert.equal(await bytesOf(id), null);
  }
  ui();
  try { assert.equal((await strip()).people, '<button class="avatar" data-action="open-share" aria-label="Me">M</button>' + plus()); } finally { offPage(); }
});
