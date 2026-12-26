// Data tests — backup and restore, storage errors, picture matching, photo sending, household membership and the
// shared list message. Run with:  node --test tests/
// Self-contained: an in-memory phone storage, a fake network (nothing leaves this process, no server) and, for the
// screen tests at the end (shared message, photos, backup button, sharing sheet), a minimal fake page.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

// App timers (batched writes, sync retries, upload pauses) must not keep this test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const copy = (o) => JSON.parse(JSON.stringify(o));

// ---------- phone storage (stands in for IndexedDB) ----------
const mem = { docs: {}, blobs: {}, failWrites: 0, failLoad: null, mode: 'indexeddb' };
TS.db = {
  mode: () => mem.mode,
  open: () => Promise.resolve(),
  loadAll: () => (mem.failLoad ? Promise.reject(mem.failLoad) : Promise.resolve(Object.keys(mem.docs).map((k) => copy(mem.docs[k])))),
  writeBatch: (rows) => {
    if (!rows.length) return Promise.resolve();
    if (mem.failWrites > 0) { mem.failWrites--; const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; return Promise.reject(e); }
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
// No realtime connection here: a socket that never opens.
globalThis.WebSocket = function FakeSocket() { this.readyState = 0; };
globalThis.WebSocket.prototype.send = function () {};
globalThis.WebSocket.prototype.close = function () { this.readyState = 3; };

['data/store.js', 'data/seed.js', 'app/actions.js', 'app/images.js', 'sync/sync.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, images: IMG, sync: SY, engine: E, util: U } = TS;

// ---------- helpers ----------
/** A phone after a (re)install: empty storage, then the starter data of the first start. */
async function newPhone() {
  await S.reset();
  A.bootstrap(null);
  await S.flush();
}
const jpeg = (text) => new Blob([Buffer.from(text)], { type: 'image/jpeg' });
/** An own photo of a product, as the camera button leaves it: the picture on this phone, its record synced. */
async function ownPhoto(id, productId, bytes) {
  await TS.db.putBlob(id, jpeg(bytes || 'jpeg:' + id));
  S.put('images', { id, productId, source: 'photo', match: 'confirmed', cached: true, createdAt: Date.now() });
  S.patch('products', productId, { imageId: id });
}
async function bytesOf(id) { const b = await TS.db.getBlob(id); return b ? Buffer.from(await b.arrayBuffer()).toString() : null; }
function docs() { const d = S.dump(false), out = {}; Object.keys(d).forEach((c) => d[c].forEach((x) => { out[c + ':' + x.id] = copy(x); })); return out; }
function summary() {
  const hh = S.household();
  return {
    budget: hh.budget && hh.budget.monthly, pluxee: hh.pluxeeMonthly, aziza: S.get('sellers', 'aziza').distanceKm,
    maestro: (S.get('products', 'p_maestro_dark').pref || {}).mode, clementines: !!S.get('listItems', 'li_clementines'),
    list: S.get('lists', 'list_home').name, harissa: S.all('listItems').some((i) => /harissa/i.test(i.name)),
    photo: S.get('products', 'p_mlewi_byg').imageId || null
  };
}
// One edited phone and its backup file, shared by the restore tests (edits must come 1.5 s after the starter data).
let edited = null;
function editedBackup() {
  if (!edited) edited = (async () => {
    await newPhone();
    await sleep(1600); // past the starter-data window: from now on these are the household's own changes
    A.updateHousehold({ budget: { monthly: 600 }, pluxeeMonthly: 150 });
    A.updateSeller('aziza', { distanceKm: 1.2 });
    A.setPref('p_maestro_dark', { mode: 'strict' });
    S.remove('listItems', 'li_clementines');
    A.renameList('list_home', 'Courses');
    A.addFromText('harissa Sicam', 'list_home');
    await ownPhoto('img_own1', 'p_mlewi_byg');
    A.setProfile({ name: 'Amira' });
    S.setMeta('theme', 'dark');
    await TS.db.putBlob('banner', jpeg('banner'));
    S.setMeta('bannerImage', 12345);
    await S.flush();
    const want = summary(), all = docs();
    const backup = copy(await A.exportBackup()); // as written to the file and read back
    return { want, all, backup };
  })();
  return edited;
}
const T0 = '2026-12-20T10:00:00.000000+00:00';
/** This phone signed in as u1 and syncing with household `hid` (as left by sign-in; set directly). */
function shareWith(hid) {
  S.setMeta('syncConfig', { url: 'https://test.supabase.co', anonKey: 'sb_publishable_test' });
  S.setMeta('session', { access_token: 'tok', refresh_token: 'ref', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'a@test.local' } });
  S.setMeta('syncState', { householdId: hid, cursor: T0 });
}
/** A record as received from the household (it carries the server version). */
function fromServer(c, id, rev) { S.put(c, Object.assign({}, S.raw(c, id), { _rev: rev || T0 }), { remote: true }); }
function stopSharing() { net.handler = null; SY.forget(); }

// ---------- F1 backup and restore ----------
test('F1: "Replace" brings this phone back exactly to the backup (records, deletions, settings, own photos)', async () => {
  const { want, all, backup } = await editedBackup();
  assert.equal(backup.app, 'TuniSmart');
  await newPhone(); // reinstalled: the starter list again
  assert.notDeepEqual(summary(), want);
  const res = await A.importBackup(copy(backup), { replace: true });
  const total = Object.keys(backup.data).reduce((n, c) => n + backup.data[c].length, 0);
  assert.deepEqual([res.mode, res.count, res.kept, res.photos, res.photosMissing], ['replace', total, 0, 1, 0]);
  assert.deepEqual(summary(), want);
  assert.deepEqual(docs(), all, 'every record, deletion and change time as in the backup');
  assert.equal(S.meta('seededAt'), backup.meta.seededAt);
  assert.equal(S.profile().name, 'Amira');
  assert.equal(S.meta('theme'), 'dark');
  assert.equal(await bytesOf('img_own1'), 'jpeg:img_own1');
  assert.equal((await TS.db.getBlob('img_own1')).type, 'image/jpeg');
  assert.equal(await bytesOf('banner'), 'banner');
  assert.equal(S.meta('bannerImage'), 12345);
  assert.equal(mem.docs['lists:list_home'].doc.name, 'Courses', 'saved to the phone storage, not only in memory');
});

test('F1: "Merge" takes the backup over untouched starter data and keeps changes made later on this phone', async () => {
  const { want, backup } = await editedBackup();
  await newPhone();
  let res = await A.importBackup(copy(backup), {});
  assert.equal(res.mode, 'merge');
  assert.ok(res.count > 0);
  assert.deepEqual([res.kept, res.photos], [0, 1]);
  assert.deepEqual(summary(), want);
  assert.equal(S.meta('seededAt'), backup.meta.seededAt, 'the older starter-data time: restored records are not taken for starter data later');
  res = await A.importBackup(copy(backup), {});
  assert.deepEqual([res.count, res.kept, res.photos], [0, 0, 0], 'nothing new the second time');
  A.renameList('list_home', 'Courses du mois'); // newer than the backup
  const weekend = A.createList('Weekend');      // only on this phone
  res = await A.importBackup(copy(backup), {});
  assert.deepEqual([res.count, res.kept], [0, 1]);
  assert.equal(S.get('lists', 'list_home').name, 'Courses du mois');
  assert.ok(S.get('lists', weekend.id));
});

test('F1: "Merge" never takes an older backup record over the household\'s copy, even one that looks like starter data', async () => {
  const { backup } = await editedBackup();
  await newPhone();
  fromServer('lists', 'list_home'); // received from the household right after the first start
  const before = S.get('lists', 'list_home').name;
  const res = await A.importBackup(copy(backup), {});
  assert.equal(S.get('lists', 'list_home').name, before);
  assert.ok(res.kept >= 1);
});

test('F1: a backup never contains the sharing sign-in, keys, queue or upload tries', async () => {
  await newPhone();
  S.setMeta('syncConfig', { url: 'https://abcd1234.supabase.co', anonKey: 'sb_publishable_SECRETKEY' });
  S.setMeta('session', { access_token: 'ACCESS-TOKEN', refresh_token: 'REFRESH-TOKEN', user: { id: 'u1' } });
  S.setMeta('syncState', { cursor: 'CURSOR-1' });
  S.setMeta('outbox', { 'lists:list_home': { c: 'lists', id: 'list_home', patch: { name: 'OUTBOX-NAME' } } });
  S.setMeta('photoUploads', { img_zz9: { tries: 3 } });
  try {
    const text = JSON.stringify(await A.exportBackup());
    ['SECRETKEY', 'ACCESS-TOKEN', 'REFRESH-TOKEN', 'abcd1234', 'CURSOR-1', 'OUTBOX-NAME', 'img_zz9'].forEach((s) => assert.equal(text.indexOf(s), -1, s + ' must not be in the backup'));
    assert.deepEqual(Object.keys(JSON.parse(text).meta).sort(), ['activeListId', 'profile', 'seededAt']);
  } finally { stopSharing(); }
});

// ---------- F4 / E7 own photos ----------
test('F4/E7: own photos travel in the backup, newest first within the size limit; restored without them, no broken picture is left', async () => {
  await newPhone();
  await ownPhoto('img_old', 'p_maestro_dark', 'o'.repeat(600));
  await sleep(5);
  await ownPhoto('img_new', 'p_mlewi_byg', 'n'.repeat(600));
  await TS.db.putBlob('img_unused', jpeg('unused')); // an own photo no product shows any more
  S.put('images', { id: 'img_unused', productId: 'p_mlewi_byg', source: 'photo', cached: true, createdAt: Date.now() + 10 });
  await TS.db.putBlob('img_off', jpeg('off'));       // an Open Food Facts picture: its address is enough
  S.put('images', { id: 'img_off', productId: null, source: 'openfoodfacts', url: 'https://images.openfoodfacts.org/x.jpg', cached: true, createdAt: Date.now() + 20 });
  const small = await A.exportBackup({ maxPhotoBytes: 1000 });
  assert.deepEqual(Object.keys(small.photos), ['img_new']);
  assert.deepEqual([small.photosIncluded, small.photosSkipped], [1, 1]);
  assert.match(small.photos.img_new, /^data:image\/jpeg;base64,/);
  const full = copy(await A.exportBackup());
  assert.deepEqual(Object.keys(full.photos).sort(), ['img_new', 'img_old']);
  const none = copy(await A.exportBackup({ photos: false }));
  assert.deepEqual(none.photos, {});
  await newPhone();
  let res = await A.importBackup(none, { replace: true });
  assert.equal(res.photosMissing, 2);
  assert.equal(S.get('products', 'p_maestro_dark').imageId, null, 'back to "no photo" (camera, Find, automatic search)');
  assert.equal(S.get('products', 'p_mlewi_byg').imageId, null);
  await newPhone();
  res = await A.importBackup(full, { replace: true });
  assert.deepEqual([res.photos, res.photosMissing], [2, 0]);
  assert.equal(await bytesOf('img_old'), 'o'.repeat(600));
  assert.equal(S.get('products', 'p_maestro_dark').imageId, 'img_old');
});

// ---------- F8 storage errors ----------
test('F8: a failed save is kept and retried (a newer copy wins) and reported until it works', async () => {
  await newPhone();
  const infos = [], warn = console.warn;
  const off = S.on((i) => infos.push(i));
  console.warn = () => {}; // the store logs the failed save
  try {
    S.put('lists', { id: 'list_x', name: 'Weekend' });
    mem.failWrites = 1;
    const p = S.flush();
    S.put('lists', { id: 'list_x', name: 'Weekend 2' }); // changed again while the failing write was on its way
    await p;
    assert.equal(mem.docs['lists:list_x'], undefined);
    assert.deepEqual([S.storageProblem().kind, S.storageProblem().reload], ['save', false]);
    await S.flush(); // the "Retry" pill, or the next timed try
    assert.equal(mem.docs['lists:list_x'].doc.name, 'Weekend 2');
    assert.equal(S.storageProblem(), null);
    await sleep(0);
    assert.equal(infos.filter((i) => i.saveError).length, 1, 'one warning per problem');
  } finally { off(); mem.failWrites = 0; console.warn = warn; }
});

test('F8: storage that cannot be read, or a temporary store, is reported (Retry reloads)', async () => {
  mem.failLoad = new Error('read failed');
  try {
    await assert.rejects(S.init(), /read failed/);
    assert.deepEqual([S.storageProblem().kind, S.storageProblem().reload], ['load', true]);
  } finally { mem.failLoad = null; }
  await S.init();
  assert.equal(S.storageProblem(), null);
  try {
    mem.mode = 'localstorage';
    assert.equal(S.storageProblem().kind, 'fallback');
    mem.mode = 'memory';
    assert.equal(S.storageProblem().kind, 'memory');
  } finally { mem.mode = 'indexeddb'; }
  assert.equal(S.storageProblem(), null);
});

// ---------- E1 / E5 / E4 pictures ----------
test('E1: a brand is read from a typed name only as a whole word that is not the product itself', async () => {
  assert.equal(IMG.brandIn('harissa Sicam', 'Sicam'), true);
  assert.equal(IMG.brandIn('Eau de Javel', 'Javel'), false, '"javel" says what the product is');
  assert.equal(IMG.brandIn('yaourt bio', 'Bio'), false, 'never a brand on its own');
  assert.equal(IMG.brandIn('Sicam', 'Sicam'), false, 'only the brand: which of its products?');
  assert.equal(IMG.brandIn('harissa Sicamo', 'Sicam'), false, 'part of a word');
  assert.equal(IMG.brandIn('biscuits LU', 'LU', true), true, 'short names only when the household recorded them');
  assert.equal(IMG.brandIn('biscuits LU', 'LU', false), false);
  assert.equal(IMG.knownBrandIn('thon Sidi Daoud', ['Sidi', 'Sidi Daoud', '']), 'Sidi Daoud');
  await newPhone();
  S.put('prices', { productId: 'p_mlewi_byg', sellerId: 'carrefour', brand: 'Sidi Daoud', price: 3, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'user' });
  const thon = A.ensureProduct('thon Sidi Daoud');
  assert.deepEqual([thon.created, thon.product.brand], [true, 'Sidi Daoud']);
  const jam = A.ensureProduct('confiture de figues');
  assert.deepEqual([jam.created, jam.product.brand], [true, '']);
  const s1 = IMG.score({ product_name: 'Harissa', brands: ['Sicam'], quantity: '135 g' }, { name: 'harissa Sicam' });
  assert.ok(s1.brandMatched && s1.score >= 0.85, JSON.stringify(s1));
  const s2 = IMG.score({ product_name: 'Javel', brands: ['Javel'] }, { name: 'Eau de Javel' });
  assert.ok(!s2.brandMatched && s2.score < 0.85, JSON.stringify(s2));
  const s3 = IMG.score({ product_name: 'Harissa', brands: ['Dari'] }, { name: 'Harissa', brand: 'Sicam' });
  assert.ok(!s3.brandMatched && s3.score < 0.5, JSON.stringify(s3));
});

test('E5: another variant (85 % for 72 %) is never a likely match; a candidate silent about it is not penalised', () => {
  const p = { name: 'Chocolat noir Maestro 72%', brand: 'Maestro' };
  const other = IMG.score({ product_name: 'Chocolat noir 85%', brands: ['Maestro'] }, p);
  assert.ok(other.variantConflict && other.score < 0.8, JSON.stringify(other));
  assert.match(other.label, /another variant/);
  const silent = IMG.score({ product_name: 'Chocolat noir', brands: ['Maestro'] }, p);
  assert.ok(!silent.variantConflict && silent.score >= 0.85, JSON.stringify(silent));
  assert.equal(IMG.score({ product_name: 'Chocolat noir 72 %', brands: ['Maestro'] }, p).variantConflict, false);
  const milk = { name: 'Lait', brand: 'Delice', pref: { variant: '1/2 écrémé' } };
  assert.equal(IMG.score({ product_name: 'Lait 1/4 écrémé', brands: ['Delice'] }, milk).variantConflict, true, 'the preferred variant counts');
  assert.equal(IMG.score({ product_name: 'Lait entier', brands: ['Delice'] }, milk).variantConflict, false);
  assert.deepEqual(Object.keys(IMG.variantMarks('Lait 1/2 écrémé 1 L (6 x 1 L)').frac), ['1/2']);
  assert.equal(IMG.variantMarks('Lait demi-écrémé 1 L'), null, 'a pack size is not a variant');
  assert.ok(IMG.queryFor({ name: 'Yaourt', brand: 'Delice', pref: { variant: 'fraise' } }).split(' ').indexOf(U.key('fraise')) !== -1);
});

test('E1: the automatic picture search runs once per name/brand/variant, attaches only a strong brand match, and waits after a failure', async () => {
  await newPhone();
  const saved = { online: IMG.online, search: IMG.search, attachRemote: IMG.attachRemote };
  const searched = [], attached = [];
  let answer = [];
  IMG.online = () => true;
  IMG.search = (p) => { searched.push(p.name); return typeof answer === 'function' ? answer(p) : Promise.resolve(answer); };
  IMG.attachRemote = (pid, cand, confirmed) => { attached.push([pid, confirmed]); S.patch('products', pid, { imageId: 'img_auto_' + pid }); return Promise.resolve({ id: 'img_auto_' + pid }); };
  try {
    answer = [{ name: 'Harissa', brands: ['Sicam'], match: { score: 0.9, brandMatched: true } }];
    const added = A.addFromText('harissa Sicam', 'list_home')[0].product; // adding from text starts the search
    await sleep(20);
    assert.deepEqual(searched, [added.name]);
    assert.deepEqual(attached, [[added.id, false]], 'attached as a suggestion, never as confirmed');
    const p1 = S.get('products', added.id);
    assert.equal(p1.autoImageSig, IMG.signature(p1));
    await IMG.autoSuggest(p1);
    assert.equal(searched.length, 1, 'same name and brand: not searched again');
    const p2 = A.ensureProduct('confiture de figues').product;
    answer = [{ name: 'Confiture de figues', brands: ['Dari'], match: { score: 0.95, brandMatched: false } }];
    await IMG.autoSuggest(p2);
    assert.equal(attached.length, 1, 'a strong hit of another brand is not attached');
    assert.equal(S.get('products', p2.id).autoImageSig, IMG.signature(S.get('products', p2.id)), 'the completed search is recorded');
    A.updateProduct(p2.id, { brand: 'Diari' });
    assert.equal(IMG.needsSearch(S.get('products', p2.id)), true, 'a brand set later is worth a new search');
    answer = [];
    await IMG.autoSuggest(S.get('products', p2.id));
    assert.equal(searched.length, 3);
    const p3 = A.ensureProduct('sirop de grenadine').product;
    answer = () => Promise.reject(new Error('offline'));
    await IMG.autoSuggest(p3);
    await IMG.autoSuggest(S.get('products', p3.id));
    assert.equal(searched.length, 4, 'after a failure: not again at once');
    assert.equal(S.get('products', p3.id).autoImageSig, undefined);
    assert.equal(IMG.needsSearch(S.get('products', p3.id)), true, 'still to be searched later');
    await IMG.autoSuggest(A.ensureProduct('tomates cerises').product);
    assert.equal(searched.length, 4, 'fresh produce is never searched');
  } finally { Object.assign(IMG, saved); }
});

test('E4: the product sheet says when the picture shows another brand than the one to buy', () => {
  assert.deepEqual(IMG.photoNotes({ source: 'openfoodfacts', offBrands: ['Dari'] }, 'Sicam'), ['the photo shows Dari — buy Sicam']);
  assert.deepEqual(IMG.photoNotes({ source: 'photo', brand: 'Sicam' }, 'sicam'), []);
  assert.deepEqual(IMG.photoNotes({ source: 'photo' }, 'Sicam'), [], 'brand unknown: no warning rather than a wrong one');
  assert.deepEqual(IMG.photoNotes({ source: 'photo', brand: 'Sicam' }, ''), []);
});

// ---------- E3 photo sending, E6 membership, E8 names (live sharing against a fake server) ----------
test('E3: own photos are sent on their own, retried after a pause (tries kept on this phone only) and counted until sent', async () => {
  await newPhone();
  await ownPhoto('img_up', 'p_mlewi_byg', 'photo-bytes');
  S.put('images', { id: 'img_partner', productId: 'p_maestro_dark', source: 'photo', match: 'confirmed', cached: true, createdAt: Date.now() }, { remote: true }); // the partner's, picture not here
  shareWith('h1');
  let uploads = 0, fail = true;
  net.handler = (c) => {
    if (c.url.indexOf('/storage/v1/object/product-images/') !== -1) { uploads++; return fail ? null : reply(200, { Key: 'product-images/x' }); }
    if (c.url.indexOf('/rpc/push_records') !== -1 || c.url.indexOf('/rest/v1/records?') !== -1) return reply(200, []);
    return null;
  };
  try {
    await SY.uploadPhotos();
    assert.equal(uploads, 1, 'only the photo whose picture is on this phone');
    const tries = S.meta('photoUploads');
    assert.equal(tries.img_up.tries, 1);
    assert.ok(tries.img_up.next > Date.now() + 20000, 'a pause before the next try');
    assert.ok(tries.img_partner.noBlob);
    assert.equal(SY.status().photos, 1);
    assert.deepEqual(Object.keys(S.get('images', 'img_up')).filter((k) => /tr(y|ies)|error|next/i.test(k)), [], 'nothing about tries on the synced record');
    assert.deepEqual(IMG.photoNotes(S.get('images', 'img_up'), ''), ['not on both phones yet — it is sent when the phone that took it is online']);
    await SY.uploadPhotos();
    assert.equal(uploads, 1, 'not again during the pause');
    S.setMeta('photoUploads', { img_partner: { noBlob: true } }); // the pause is over
    fail = false;
    await SY.uploadPhotos();
    assert.equal(uploads, 2);
    assert.equal(S.get('images', 'img_up').remotePath, 'h1/img_up.jpg');
    assert.equal(SY.status().photos, 0);
    assert.deepEqual(IMG.photoNotes(S.get('images', 'img_up'), ''), []);
  } finally { stopSharing(); }
});

test('E6: "Leave this household" removes only this account and keeps the data on the phone as its own', async () => {
  await newPhone();
  fromServer('lists', 'list_home');
  fromServer('products', 'p_mlewi_byg');
  shareWith('h1');
  net.calls = [];
  net.handler = (c) => (c.url.indexOf('/rest/v1/household_members?') !== -1 ? (c.method === 'DELETE' ? reply(204) : reply(200, [])) : null);
  try {
    assert.equal(await SY.leaveHousehold(), true);
    const del = net.calls.filter((c) => c.method === 'DELETE');
    assert.equal(del.length, 1);
    assert.match(del[0].url, /\/rest\/v1\/household_members\?household_id=eq\.h1&user_id=eq\.u1$/);
    assert.equal(SY.householdId(), null);
    assert.equal(SY.status().state, 'no-household');
    assert.ok(S.get('lists', 'list_home'), 'the data stays');
    assert.equal(S.dump(false).lists.concat(S.dump(false).products).some((d) => d._rev), false, 'no version of the old household is kept');
    assert.deepEqual(S.meta('outbox'), {});
    assert.ok(SY.configured() && SY.session(), 'still signed in: join or create next');
  } finally { stopSharing(); }
});

test('E6: when the server keeps the membership, leaving says so and changes nothing', async () => {
  await newPhone();
  shareWith('h1');
  net.handler = (c) => (c.url.indexOf('/rest/v1/household_members?') !== -1 ? (c.method === 'DELETE' ? reply(204) : reply(200, [{ user_id: 'u1' }])) : null);
  try {
    await assert.rejects(SY.leaveHousehold(), /did not let this account leave/);
    assert.equal(SY.householdId(), 'h1');
  } finally { stopSharing(); }
});

test('E6: a phone removed from its household stops pushing to it and keeps its changes', async () => {
  await newPhone();
  shareWith('h1');
  let pushes = 0;
  net.handler = (c) => {
    if (c.url.indexOf('/rest/v1/records?') !== -1) return reply(200, []);
    if (c.url.indexOf('/rpc/push_records') !== -1) { pushes++; return reply(400, { code: 'P0001', message: 'Not a member of this household' }); }
    return null;
  };
  try {
    A.renameList('list_home', 'Courses');
    await SY.pullNow();
    assert.equal(pushes, 1);
    assert.equal(SY.householdId(), null);
    assert.equal(SY.status().state, 'no-household');
    assert.deepEqual(S.meta('outbox'), {});
    assert.equal(S.get('lists', 'list_home').name, 'Courses');
  } finally { stopSharing(); }
});

test('E6: signing in to an account of another household forgets the old one; with several, the current one stays', async () => {
  await newPhone();
  fromServer('lists', 'list_home', 'r-old');
  shareWith('h1');
  let memberships = [{ household_id: 'h2', display_name: 'Member', user_id: 'u1' }];
  net.handler = (c) => {
    if (c.url.indexOf('/rest/v1/household_members?select=household_id') !== -1) return reply(200, memberships);
    if (c.url.indexOf('/rest/v1/records?') !== -1 || c.url.indexOf('/rpc/push_records') !== -1) return reply(200, []);
    return null;
  };
  try {
    assert.deepEqual(await SY.afterSignIn(), { household: 'h2' });
    assert.equal(SY.householdId(), 'h2');
    assert.equal(S.raw('lists', 'list_home')._rev, undefined, 'the old household\'s version would hide the new one\'s rows');
    memberships = [{ household_id: 'h3', user_id: 'u1' }, { household_id: 'h2', user_id: 'u1' }];
    assert.deepEqual(await SY.afterSignIn(), { household: 'h2' });
  } finally { stopSharing(); }
});

test('E8: a name set in the app wins over the one stored when joining; "Me" is never sent as a name', async () => {
  await newPhone();
  A.updateHousehold({ members: { u1: { name: 'Karim' }, u2: { name: 'Amira' }, u3: { name: 'Me' } } });
  shareWith('h1');
  const bodies = [];
  net.handler = (c) => {
    if (c.url.indexOf('/rest/v1/household_members?select=user_id,display_name,role') !== -1) {
      return reply(200, [{ user_id: 'u1', display_name: 'Member', role: 'owner' }, { user_id: 'u2', display_name: 'Member', role: 'member' }, { user_id: 'u3', display_name: 'Sami', role: 'member' }]);
    }
    if (c.url.indexOf('/rpc/create_household') !== -1) { bodies.push(JSON.parse(c.body)); return reply(200, '"h9"'); }
    if (c.url.indexOf('/rest/v1/records?') !== -1 || c.url.indexOf('/rpc/push_records') !== -1) return reply(200, []);
    return null;
  };
  try {
    assert.deepEqual((await SY.members()).map((r) => r.display_name), ['Karim', 'Amira', 'Sami']);
    S.setMeta('syncState', {});
    await SY.createHousehold('Our home', 'Me');
    await SY.createHousehold('Our home', 'Karim');
    assert.deepEqual(bodies.map((b) => b.p_display_name), ['', 'Karim']);
  } finally { stopSharing(); }
});

// ---------- D1 another household, D2 saving, D4 leaving, D6–D7 pictures, D8 photo count, D9 backup settings ----------
const REV_H1 = '2026-12-25T09:00:00.000000+00:00'; // a version from household h1, newer than the next household's rows

test('D1: after "Disconnect", an account of another household starts clean; back in the same household the versions stay', async () => {
  await newPhone();
  shareWith('h1');
  fromServer('lists', 'list_home', REV_H1);
  net.handler = (c) => {
    if (c.url.indexOf('/rest/v1/household_members?select=household_id') !== -1) return reply(200, [{ household_id: 'h2', user_id: 'u1' }]);
    if (c.url.indexOf('/rest/v1/records?') !== -1 || c.url.indexOf('/rpc/push_records') !== -1) return reply(200, []);
    return null;
  };
  try {
    SY.forget(); // "Disconnect": keys, sign-in and household forgotten, the data stays as it is
    assert.equal(S.raw('lists', 'list_home')._rev, REV_H1);
    shareWith(null); // set up again, signed in to an account of household h2
    assert.deepEqual(await SY.afterSignIn(), { household: 'h2' });
    assert.equal(S.raw('lists', 'list_home')._rev, undefined, 'h1\'s version would hide h2\'s rows and give pushes a base from h1');
    fromServer('lists', 'list_home', REV_H1); // now h2's version
    SY.forget();
    shareWith(null);
    assert.deepEqual(await SY.afterSignIn(), { household: 'h2' });
    assert.equal(S.raw('lists', 'list_home')._rev, REV_H1, 'the same household: only its newer rows are applied');
  } finally { stopSharing(); }
});

test('D1: an account with no household that then joins another one gets that household\'s data and never pushes with an old base', async () => {
  await newPhone();
  shareWith('h1');
  fromServer('lists', 'list_home', REV_H1);
  fromServer('household', 'main', REV_H1);
  A.updateHousehold({ pluxeeMonthly: 999 }); // queued for h1 with h1's base
  S.setMeta('session', { access_token: 'tok9', refresh_token: 'ref9', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u9', email: 'b@test.local' } });
  const bases = [];
  net.handler = (c) => {
    if (c.url.indexOf('/rest/v1/household_members?select=household_id') !== -1) return reply(200, []);
    if (c.url.indexOf('/rpc/accept_invite') !== -1) return reply(200, '"h3"');
    if (c.url.indexOf('/rest/v1/records?') !== -1) {
      return reply(200, [{ household_id: 'h3', collection: 'lists', id: 'list_home', data: { id: 'list_home', name: 'Courses de h3', position: 0 }, deleted: false, updated_at: '2026-12-21T08:00:00.000000+00:00' }]);
    }
    if (c.url.indexOf('/rpc/push_records') !== -1) { JSON.parse(c.body).p_records.forEach((r) => bases.push(r.base)); return reply(200, []); }
    return null;
  };
  try {
    assert.deepEqual(await SY.afterSignIn(), { household: null });
    assert.equal(await SY.joinHousehold('ABCD-EFGH', 'Sami'), 'h3');
    assert.equal(S.get('lists', 'list_home').name, 'Courses de h3', 'not hidden by h1\'s newer version');
    assert.ok(bases.length > 0, 'this phone\'s own data was merged into h3');
    assert.equal(bases.indexOf(REV_H1), -1, 'a base from h1 could replace h3\'s record whole');
  } finally { stopSharing(); }
});

test('D2: one save at a time — a failed save never puts an older copy over a newer one, nor erased data back after a reset', async () => {
  await newPhone();
  const write = TS.db.writeBatch, warn = console.warn;
  let chain = Promise.resolve();
  // Like IndexedDB: a write takes a moment, and writes run one after the other.
  TS.db.writeBatch = (rows) => { const run = () => new Promise((r) => realSetTimeout(r, 20)).then(() => write(rows)); const p = chain.then(run, run); chain = p.catch(() => {}); return p; };
  console.warn = () => {}; // the store logs the failed saves
  try {
    S.put('lists', { id: 'list_x', name: 'v1' });
    mem.failWrites = 1;
    const p1 = S.flush();                          // v1 on its way: it fails
    S.put('lists', { id: 'list_x', name: 'v2' });  // changed again meanwhile
    await Promise.all([p1, S.flush()]);
    await S.flush();                               // the retry
    assert.equal(mem.docs['lists:list_x'].doc.name, 'v2');
    assert.equal(S.storageProblem(), null);
    S.put('lists', { id: 'list_old', name: 'old phone' });
    mem.failWrites = 1;
    const p2 = S.flush();                          // fails while…
    await S.reset();                               // …"Restore → Replace" erases this phone's data
    S.put('lists', { id: 'list_b', name: 'from the backup' }, { keepStamp: true });
    await p2;
    await S.flush();
    assert.deepEqual(Object.keys(mem.docs).filter((k) => k.indexOf('lists:') === 0), ['lists:list_b'], 'the erased list is not saved back');
    assert.equal(S.storageProblem(), null);
    S.put('lists', { id: 'list_y', name: 'y' });
    const p3 = S.flush();
    S.put('lists', { id: 'list_z', name: 'z' });
    await S.flush();                               // asked while y is on its way
    assert.ok(mem.docs['lists:list_y'] && mem.docs['lists:list_z'], 'everything queued before the call is saved when it resolves');
    await p3;
  } finally { TS.db.writeBatch = write; mem.failWrites = 0; console.warn = warn; }
});

test('D4: leaving sends a "left" mark with the last changes; the leaver keeps only its own entry', async () => {
  await newPhone();
  A.setProfile({ memberId: 'u1', name: 'Karim' });
  A.updateHousehold({ members: { u1: { name: 'Karim' }, u2: { name: 'Amira' } } });
  fromServer('household', 'main');
  shareWith('h1');
  const pushed = [];
  net.handler = (c) => {
    if (c.url.indexOf('/rpc/push_records') !== -1) { JSON.parse(c.body).p_records.forEach((r) => pushed.push(r)); return reply(200, []); }
    if (c.url.indexOf('/rest/v1/household_members?') !== -1) return c.method === 'DELETE' ? reply(204) : reply(200, []);
    return null;
  };
  try {
    assert.equal(await SY.leaveHousehold(), true);
    const hh = pushed.filter((r) => r.collection === 'household' && r.id === 'main').pop();
    assert.ok(hh && hh.patch.members.u1.left === true, 'the other phone learns it: ' + JSON.stringify(hh && hh.patch));
    assert.deepEqual(S.household().members, { u1: { name: 'Karim' } }, 'the old household\'s members are not this phone\'s partner any more');
  } finally { stopSharing(); }
});

test('D6: an automatic picture is not a household edit — "Merge" still takes a backed-up change made before it', async () => {
  await newPhone();
  S.setMeta('seededAt', Date.now() - 60000); // past the starter-data window
  const p = A.ensureProduct('harissa Sicam').product;
  const before = S.get('products', p.id).updatedAt;
  const edited = Object.assign(copy(S.raw('products', p.id)), { reorderAt: 3, updatedAt: before + 1 }); // the household's change, in a backup
  await sleep(5);
  const saved = { online: IMG.online, search: IMG.search };
  IMG.online = () => true;
  IMG.search = () => Promise.resolve([{ code: '1', name: 'Harissa', brands: ['Sicam'], image: 'https://images.openfoodfacts.org/h.jpg', match: { score: 0.9, brandMatched: true, label: 'Likely match' } }]);
  net.handler = (c) => (c.url.indexOf('openfoodfacts.org') !== -1 ? reply(200, 'jpeg') : null);
  try {
    await IMG.autoSuggest(S.get('products', p.id));
    const now = S.get('products', p.id);
    assert.ok(now.imageId && now.autoImageSig, 'attached as a suggestion and the search recorded');
    assert.equal(now.updatedAt, before, 'the product keeps its change time');
  } finally { Object.assign(IMG, saved); net.handler = null; }
  const res = await A.importBackup({ app: 'TuniSmart', version: 4, data: { products: [edited] }, meta: {} }, {});
  assert.deepEqual([res.count, res.kept], [1, 0]);
  assert.equal(S.get('products', p.id).reorderAt, 3);
});

test('D7: a word that describes the product or says what it is is never read as its brand; real brands still are', () => {
  [['Lait demi-écrémé', 'Demi-écrémé'], ['Lait demi-écrémé', 'Écrémé'], ['Thon à l\'huile', 'Huile'], ['Thon à l\'huile', 'Huile d\'olive'], ['Eau de Javel', 'Eau'],
    ['Riz basmati', 'Basmati'], ['Chocolat noir', 'Noir'], ['Huile d\'olive extra vierge', 'Vierge'], ['Lait UHT', 'UHT']].forEach(([name, brand]) => {
    assert.equal(IMG.brandIn(name, brand, true), false, brand + ' in ' + name);
    const s = IMG.score({ product_name: name, brands: [brand] }, { name });
    assert.ok(!s.brandMatched && s.score < 0.85, brand + ': ' + JSON.stringify(s));
  });
  [['lait Délice', 'Délice'], ['Lait Vitalait demi-écrémé', 'Vitalait'], ['café Bondin', 'Bondin'], ['Ajax vitres', 'Ajax'], ['chocolat Côte d\'Or', 'Côte d\'Or'], ['harissa Sicam', 'Sicam']]
    .forEach(([name, brand]) => assert.equal(IMG.brandIn(name, brand, false), true, brand + ' in ' + name));
  assert.equal(IMG.knownBrandIn('Lait demi-écrémé', ['Lait', 'Demi', 'Eau']), '');
  assert.equal(IMG.knownBrandIn('Thon à l\'huile Sidi Daoud', ['Huile', 'Sidi Daoud']), 'Sidi Daoud');
});

test('D8: only this account\'s photos count as still to send, not a partner\'s photo record that arrived before its picture', async () => {
  await newPhone();
  A.setProfile({ memberId: 'u1' }); // signed in
  shareWith('h1');
  net.handler = (c) => (c.url.indexOf('/rest/v1/records?') !== -1 || c.url.indexOf('/rpc/push_records') !== -1 ? reply(200, []) : null);
  try {
    S.put('images', { id: 'img_amira', productId: 'p_mlewi_byg', source: 'photo', match: 'confirmed', confirmedBy: 'u2', cached: true, createdAt: Date.now(), _rev: T0 }, { remote: true });
    await TS.db.putBlob('img_before', jpeg('before'));
    S.put('images', { id: 'img_before', productId: 'p_maestro_dark', source: 'photo', match: 'confirmed', confirmedBy: 'me', cached: true, createdAt: Date.now() }); // taken before signing in
    await TS.db.putBlob('img_after', jpeg('after'));
    S.put('images', { id: 'img_after', productId: 'p_mlewi_byg', source: 'photo', match: 'confirmed', confirmedBy: 'u1', cached: true, createdAt: Date.now() });
    const started = SY.start(); // counted before any upload try has looked for the pictures
    assert.equal(SY.status().photos, 2);
    await started;
  } finally { stopSharing(); }
});

test('D9: a backup keeps the tips hidden today and this week\'s meal plan; a week already over is not brought back', async () => {
  await newPhone();
  const today = U.isoDate(new Date());
  S.setMeta('hiddenTips', { ['promo/qualify:p_x:' + today]: 1 });
  S.setMeta('mealPlan', { start: today, previous: [], slots: [{ day: 0, recipeId: 'r1', name: 'Couscous' }], total: 12, missingPrices: 0 });
  const backup = copy(await A.exportBackup({ photos: false }));
  await newPhone();
  await A.importBackup(copy(backup), { replace: true });
  assert.deepEqual(S.meta('hiddenTips'), backup.meta.hiddenTips);
  assert.deepEqual(S.meta('mealPlan'), backup.meta.mealPlan);
  backup.meta.mealPlan.start = U.isoDate(U.addDays(new Date(), -9));
  await newPhone();
  await A.importBackup(copy(backup), { replace: true });
  assert.equal(S.meta('mealPlan', null), null);
});

// ---------- the screen code on a fake page (these tests come last: the first one loads it, once) ----------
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
    page = { byId, el, click: {}, submit: {}, native: {}, select: null };
    page.doc = { addEventListener() {}, getElementById: (id) => byId[id] || (byId[id] = el(id)), querySelector: () => el('q'),
      querySelectorAll: (sel) => (page.select ? page.select(sel) : []), createElement: (t) => el('new-' + t), documentElement: el('html'), body: el('body'),
      readyState: 'complete', visibilityState: 'visible' };
    globalThis.document = page.doc;
    globalThis.TuniSmartNative = { share: (title, text) => page.native.share(title, text) }; // the phone bridge as seen when the code loads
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
  page.select = null;
  return page;
}
function offPage() { delete globalThis.document; delete globalThis.TuniSmartNative; if (page) page.native = {}; }
const tapOn = (id) => ({ getAttribute: (k) => (k === 'data-id' ? id : null) });

// ---------- F2 the list sent as a message ----------
test('F2: the shared list says how sure each price is, which items have no price, and that the total is an estimate', async () => {
  await newPhone();
  const tomatoes = S.all('products').find((p) => /^tomato/i.test(p.name));
  S.put('prices', { productId: tomatoes.id, sellerId: 'carrefour', brand: '', price: 0.5, packQty: 1, packUnit: 'kg', loose: true, date: U.isoDate(new Date()), source: 'verified' });
  A.addFromText('harissa Sicam', 'list_home'); // no price anywhere yet
  const pg = ui(), shared = [];
  pg.native.share = (title, text) => shared.push(text);
  try { pg.click['share-plan'](); } finally { offPage(); }
  assert.equal(shared.length, 1);
  const text = shared[0], rows = text.split('\n');
  const plan = E.planList(S.snapshot(), A.activeListId(), { includeDone: true });
  let current = 0, unsure = 0;
  plan.stops.forEach((st) => st.lines.forEach((l) => {
    const row = rows.find((r) => r.slice(2).indexOf(l.name + ' — ') === 0);
    assert.ok(row, 'a line for ' + l.name);
    if (l.status.current && !l.offer.derived) { current++; assert.ok(!/ · (estimate|old price|tag price|price not confirmed)/i.test(row), row); }
    else { unsure++; assert.ok(row.indexOf(' · ' + String(l.status.label).toLowerCase()) !== -1, row); }
  }));
  assert.ok(current >= 1 && unsure >= 1, current + ' current, ' + unsure + ' estimated or old');
  assert.match(text, /\nNo price yet \(not in the total\):\n• Harissa Sicam/);
  assert.match(text, /\nEstimated total ≈ [\d.]+ DT for \d+ of \d+ items/);
  assert.match(text, /\n1 item has no price and is not included\./);
  assert.ok(text.indexOf('\n' + (unsure + plan.uncovered.length) + ' of the prices are estimates or old — check them in the shop.') !== -1, text);
});

test('D5: a card price not confirmed is sent at the regular price, said so — not as an ended promotion, not counted as unsure', async () => {
  await newPhone();
  const p = A.ensureProduct('Café moulu').product;
  A.addProductToList(p.id, A.activeListId(), 1, 'unit');
  S.put('prices', { productId: p.id, sellerId: 'carrefour', brand: 'Bondin', price: 6.2, packQty: 250, packUnit: 'g', date: U.isoDate(new Date()), source: 'verified',
    promo: { kind: 'conditional', refPrice: 7.4, condition: 'with fidelity card', expires: U.isoDate(U.addDays(new Date(), 7)) } });
  const pg = ui(), shared = [];
  pg.native.share = (title, text) => shared.push(text);
  try { pg.click['share-plan'](); } finally { offPage(); }
  const plan = E.planList(S.snapshot(), A.activeListId(), { includeDone: true });
  let line = null, unsure = 0;
  plan.stops.forEach((st) => st.lines.forEach((l) => {
    if (l.product && l.product.id === p.id) line = l;
    if ((l.offer.derived && l.offer.derived !== 'not-qualified') || !l.status.current) unsure++;
  }));
  assert.equal(line.offer.derived, 'not-qualified');
  const row = shared[0].split('\n').find((r) => r.slice(2).indexOf('Café moulu — ') === 0);
  assert.match(row, / · card price not counted \(≈ 7\.400 DT\)$/);
  assert.equal(row.indexOf('ended promotion'), -1);
  assert.ok(shared[0].indexOf('\n' + (unsure + plan.uncovered.length) + ' of the prices') !== -1, 'the card line is not counted as an estimate');
});

test('D3: "Save a backup" in the app says so when the phone could not write the file, and never uses the browser download', async () => {
  await newPhone();
  const pg = ui(), ce = pg.doc.createElement;
  let links = 0, written = null;
  pg.doc.createElement = (t) => { if (t === 'a') links++; return ce(t); };
  try {
    globalThis.TuniSmartNative = { saveFile: () => { throw new Error('Java exception was raised during method invocation'); } };
    await pg.click['export-backup']();
    assert.match(pg.byId.toastText.textContent, /^Could not write the backup file/);
    globalThis.TuniSmartNative = { saveFile: () => false };
    await pg.click['export-backup']();
    assert.match(pg.byId.toastText.textContent, /^Could not write the backup file/);
    globalThis.TuniSmartNative = { saveFile: (name, json) => { written = [name, JSON.parse(json).app]; return true; } };
    await pg.click['export-backup']();
    assert.match(pg.byId.toastText.textContent, /^Backup ready/);
    assert.match(written[0], /^tunismart-backup-\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(written[1], 'TuniSmart');
    assert.equal(links, 0);
  } finally { pg.doc.createElement = ce; offPage(); }
});

test('D4: the phone that stays stops showing a member the server no longer lists, and shows them again when they are back', async () => {
  await newPhone();
  A.setProfile({ memberId: 'u1', name: 'Amira' });
  A.updateHousehold({ members: { u1: { name: 'Amira' }, u2: { name: 'Karim' } } });
  shareWith('h1');
  let listed = [{ user_id: 'u1', display_name: 'Amira', role: 'owner' }];
  net.handler = (c) => {
    if (c.url.indexOf('/rest/v1/household_members?select=user_id,display_name,role') !== -1) return reply(200, listed);
    if (c.url.indexOf('/rest/v1/records?') !== -1 || c.url.indexOf('/rpc/push_records') !== -1) return reply(200, []);
    return null;
  };
  ui();
  try {
    assert.deepEqual(TS.views.members().others.map((m) => m.name), ['Karim']);
    TS.sheets.loadMembers(); // the Sharing sheet is opened
    await sleep(10);
    assert.deepEqual(TS.views.members().others, [], 'no longer "Shared with Karim"');
    assert.equal(S.household().members.u2.left, true);
    listed = listed.concat([{ user_id: 'u2', display_name: 'Karim', role: 'member' }]);
    TS.sheets.loadMembers();
    await sleep(10);
    assert.deepEqual(TS.views.members().others.map((m) => m.name), ['Karim']);
  } finally { stopSharing(); offPage(); }
});

test('Own photo on no phone: the camera instead of an empty picture, and a tap says why and opens Camera / Find', async () => {
  await newPhone();
  S.put('images', { id: 'img_gone', productId: 'p_mlewi_byg', source: 'photo', match: 'confirmed', confirmedBy: S.memberId(), cached: true, createdAt: Date.now() });
  S.patch('products', 'p_mlewi_byg', { imageId: 'img_gone' }); // its picture is in no photo store (e.g. restored without photos)
  const pg = ui(), opened = [], openProduct = TS.sheets.openProduct;
  const shown = { getAttribute: (k) => (k === 'data-id' ? 'p_mlewi_byg' : null), outerHTML: '' };
  pg.select = (sel) => (sel === '.thumb-btn' ? [shown] : []);
  TS.sheets.openProduct = (id) => opened.push(id);
  try {
    TS.views.renderLists();
    assert.ok(pg.byId.items.innerHTML.indexOf('data-img="img_gone"') !== -1, 'not looked for yet');
    await sleep(5);
    assert.match(shown.outerHTML, /^<button class="thumb-btn" data-action="view-photo" data-id="p_mlewi_byg" aria-label="No photo of Mlewi \(5 pcs\) on this phone"[^>]*><svg /);
    TS.views.renderLists();
    assert.equal(pg.byId.items.innerHTML.indexOf('data-img="img_gone"'), -1, 'known now: the camera at once');
    assert.ok(pg.byId.items.innerHTML.indexOf('aria-label="No photo of Mlewi (5 pcs) on this phone"') !== -1);
    pg.click['view-photo'](tapOn('p_mlewi_byg'));
    await sleep(5);
    assert.equal(pg.byId.toastText.textContent, 'Photo not on this phone — take it again or use Find');
    assert.deepEqual(opened, ['p_mlewi_byg'], 'its sheet has Camera, Upload and Find');
    assert.deepEqual(IMG.photoNotes(S.get('images', 'img_gone'), ''), ['not on this phone — take it again or use Find']);
    // A photo in the household's storage is not missing: it is downloaded when the phone can.
    shareWith('h1');
    S.put('images', { id: 'img_far', productId: 'p_maestro_dark', source: 'photo', match: 'confirmed', confirmedBy: 'u2', cached: true, remotePath: 'h1/img_far.jpg', createdAt: Date.now() }, { remote: true });
    S.patch('products', 'p_maestro_dark', { imageId: 'img_far' }, { remote: true });
    pg.click['view-photo'](tapOn('p_maestro_dark'));
    await sleep(20);
    assert.match(pg.byId.toastText.textContent, /^Photo (could not be downloaded — try again later|not downloaded yet — it shows when you are online)$/);
    assert.deepEqual(opened, ['p_mlewi_byg']);
    // The other phone's photo reaches the household's storage while this phone looks for it: it does not become the camera.
    S.put('images', { id: 'img_late', productId: 'p_mlewi_byg', source: 'photo', match: 'confirmed', confirmedBy: 'u2', cached: true, createdAt: Date.now() }, { remote: true });
    S.patch('products', 'p_mlewi_byg', { imageId: 'img_late' }, { remote: true });
    shown.outerHTML = '';
    TS.views.renderLists();
    S.patch('images', 'img_late', { remotePath: 'h1/img_late.jpg' }, { remote: true });
    await sleep(5);
    assert.equal(shown.outerHTML, '');
    assert.ok(pg.byId.items.innerHTML.indexOf('data-img="img_late"') !== -1);
    await IMG.restorePhotos({ img_gone: 'data:image/jpeg;base64,' + Buffer.from('jpeg').toString('base64') });
    assert.equal(IMG.notHere('img_gone'), false, 'back from a backup: shown again');
  } finally { TS.sheets.openProduct = openProduct; stopSharing(); offPage(); }
});

test('Photo taken: the message says it is being sent when sharing is set up, and that it stays on this phone when it is not', async () => {
  await newPhone();
  const pg = ui(), saved = { pickFile: TS.ui.pickFile, attachFile: IMG.attachFile };
  TS.ui.pickFile = () => Promise.resolve({ name: 'photo.jpg' });
  IMG.attachFile = () => Promise.resolve({ id: 'img_new' });
  const take = async () => { await pg.click['photo-camera'](tapOn('p_mlewi_byg')); return pg.byId.toastText.textContent; };
  try {
    assert.equal(await take(), 'Photo saved — it stays on this phone');
    S.setMeta('syncConfig', { url: 'https://test.supabase.co', anonKey: 'sb_publishable_test' });
    assert.equal(await take(), 'Photo saved — it stays on this phone until sharing is connected');
    shareWith('h1');
    assert.equal(await take(), 'Photo saved — sending it to the other phone');
  } finally { TS.ui.pickFile = saved.pickFile; IMG.attachFile = saved.attachFile; stopSharing(); offPage(); }
});

test('Sharing sheet: a profile still called "Me" or "Member" shows an empty name field with its hint', async () => {
  await newPhone();
  const pg = ui();
  try {
    ['Me', 'member', 'Amira'].forEach((name) => {
      A.setProfile({ name });
      TS.sheets.openShare();
      const field = /<input class="input" name="name" value="([^"]*)" placeholder="Your name">/.exec(pg.byId.sheetBody.innerHTML);
      assert.ok(field, 'the name field');
      assert.equal(field[1], name === 'Amira' ? 'Amira' : '', name);
      TS.ui.closeSheet(true);
    });
  } finally { offPage(); }
});

test('A brand set in the item\'s Details, or found from its barcode, starts a picture search for it', async () => {
  await newPhone();
  const p = A.ensureProduct('harissa').product, q = A.ensureProduct('confiture de figues').product;
  const pg = ui(), calls = [], saved = { autoSuggest: IMG.autoSuggest, lookupBarcode: IMG.lookupBarcode, attachRemote: IMG.attachRemote, formData: TS.ui.formData };
  IMG.autoSuggest = (x) => { calls.push([x.id, x.brand]); return Promise.resolve(null); };
  try {
    TS.ui.formData = () => ({ name: 'harissa', category: p.category, brand: 'Sicam', packQty: '', packUnit: 'g', consumptionPerWeek: '', reorderAt: '', shelfLifeDays: '', aliases: '', trackStock: false });
    pg.submit['product-edit'](tapOn(p.id));
    assert.deepEqual(calls, [[p.id, 'Sicam']]);
    IMG.lookupBarcode = () => Promise.resolve({ code: '6191234567890', name: 'Confiture de figues', brands: ['Dari'], image: 'https://images.openfoodfacts.org/f.jpg', match: { score: 1, label: 'Barcode match', barcode: true } });
    IMG.attachRemote = () => Promise.resolve({ id: 'img_bar' });
    TS.ui.formData = () => ({ code: '6191234567890' });
    await pg.submit['photo-barcode'](tapOn(q.id));
    assert.deepEqual(calls[1], [q.id, 'Dari']);
  } finally { Object.assign(IMG, { autoSuggest: saved.autoSuggest, lookupBarcode: saved.lookupBarcode, attachRemote: saved.attachRemote }); TS.ui.formData = saved.formData; offPage(); }
});
