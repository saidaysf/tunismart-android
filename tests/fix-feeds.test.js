// Fixes of the online prices (review round, FX2): card prices (B1, B2), every source switched off (B4), sites that refuse
// automated checks (C1, C2), the Online prices switches (C3, F2, F6), the MG search cache (C4), store lists read but empty
// (F1), the catalogue suggestion row (F3) and the two price-check messages (F5). Run with:  node --test
// Self-contained, as tests/feeds.test.js: an in-memory phone storage, a fake network for fetch() and a fake phone app for
// native requests; answers come from tests/fixtures/feeds (synthetic, design D12). The UI parts run on a fake page.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
const FIX = path.join(__dirname, 'fixtures', 'feeds');
const fixture = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const copy = (o) => JSON.parse(JSON.stringify(o));
const tick = () => new Promise((r) => setImmediate(r));

// ---------- phone storage ----------
const mem = { docs: {} };
TS.db = {
  mode: () => 'indexeddb',
  open: () => Promise.resolve(),
  loadAll: () => Promise.resolve(Object.keys(mem.docs).map((k) => copy(mem.docs[k]))),
  writeBatch: (rows) => { rows.forEach((r) => { const k = r.c + ':' + r.id; if (r.doc === null) delete mem.docs[k]; else mem.docs[k] = { c: r.c, id: r.id, doc: copy(r.doc) }; }); return Promise.resolve(); },
  putBlob: () => Promise.resolve(), getBlob: () => Promise.resolve(null), deleteBlob: () => Promise.resolve(),
  clearAll: () => { mem.docs = {}; return Promise.resolve(); },
  persist: () => Promise.resolve(false)
};

// ---------- network: fetch() and a phone app that backs off as NativeFetcher does ----------
const clock = { t: 0 };
const net = { calls: [], handler: null };
function answer(call) { const r = net.handler ? net.handler(call) : null; return r || null; }
function reply(status, body, type, headers) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return { status, body: text, headers: Object.assign({ 'content-type': type || (text.charAt(0) === '<' ? 'text/html' : 'application/json') }, headers || {}) };
}
const challenge = () => reply(403, fixture('cloudflare-403.html'));
globalThis.fetch = function (url, init) {
  init = init || {};
  const call = { url: String(url), method: init.method || 'GET', body: init.body, via: 'fetch', t: clock.t };
  net.calls.push(call);
  const r = answer(call);
  if (!r) return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, url: call.url, headers: { get: (k) => r.headers[k] || null }, text: () => Promise.resolve(r.body) });
};
const NATIVE_HOSTS = { 'mg.tn': { group: 'mg', minIntervalMs: 3000 }, 'www.carrefour.tn': { group: 'carrefour', minIntervalMs: 2000 } };
// NativeFetcher (platform.md §1.5): a challenge page puts the group in back-off for 30 min, a 429/503 for its Retry-After;
// meanwhile it answers 'rate_limited' and netPolicy() says until when.
const native = { blockedUntil: {} };
const phoneApp = {
  fetchText(id, url, optionsJson) {
    const o = JSON.parse(optionsJson || '{}');
    const host = /^https:\/\/([^/?#]+)/.exec(url);
    const rule = host && NATIVE_HOSTS[host[1]];
    if (!rule) return 'blocked_host';
    if ((native.blockedUntil[rule.group] || 0) > clock.t) return 'rate_limited';
    const call = { url, method: o.method || 'GET', body: o.body, via: 'native', t: clock.t };
    net.calls.push(call);
    const r = answer(call);
    if (r && (r.status === 403 || r.status === 429 || r.status === 503)) {
      const ra = Number((r.headers || {})['retry-after']) || 0;
      native.blockedUntil[rule.group] = clock.t + (r.status === 403 ? 30 * 60000 : Math.max(30000, ra * 1000));
    }
    Promise.resolve().then(() => TS.bridge._done(id, r ? { status: r.status, url, redirects: 0, headers: r.headers, bytes: r.body.length, ms: 5, error: null } : { status: 0, url, error: 'offline' }, r ? r.body : null));
    return 'queued';
  },
  cancelFetch() {},
  netPolicy() { return JSON.stringify({ v: 1, maxBytes: 2097152, timeoutMs: 25000, hosts: NATIVE_HOSTS, post: ['mg-search'], blockedUntil: native.blockedUntil }); }
};
globalThis.TuniSmartNative = phoneApp;
require(path.join(JS, 'core/bridge.js'));
['data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js',
  'app/feeds/aziza.js', 'app/feeds/mg.js', 'app/feeds/carrefour.js', 'app/feeds/openprices.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, pricefeed: PF, net: NET, feeds: FEEDS, prices: P, util: U } = TS;

// ---------- the retailers' answers (fixtures, as tests/feeds.test.js) ----------
const WEEK = '2026-12-23', WEEK_END = '2026-12-29', NEXT = '2026-12-30', NEXT_END = '2027-01-05';
const G = {};
FEEDS.aziza.GROUPS.forEach((g) => { G[g.ids] = g.id; });
const weekFiles = { food: 'aziza-week-food.json', hygiene: 'aziza-week-hygiene.json', nonfood: 'aziza-week-nonfood.json' };
const empty = { items: [], paging: { current_page: 1, per_page: 17175, total: 0, last_page: 1 } };
function retailers(over) {
  over = over || {};
  return function (call) {
    const u = call.url;
    if (over[u]) return over[u](call);
    for (const k of Object.keys(over)) if (k.charAt(0) === '~' && u.indexOf(k.slice(1)) !== -1) return over[k](call);
    let m;
    if (u.indexOf('https://btoc.azizacdn.com/backend/public/api/aziza/getProducts?category_ids=695&no_cache=') === 0) return reply(200, fixture('aziza-catalogues.json'));
    if ((m = /getProducts\?oc_debut=(\d{4}-\d{2}-\d{2})&oc_fin=(\d{4}-\d{2}-\d{2})&category_ids=([\d,]+)&offset=0$/.exec(u))) {
      const g = G[m[3]];
      if (m[1] === WEEK && m[2] === WEEK_END) return reply(200, fixture(weekFiles[g]));
      if (m[1] === NEXT && m[2] === NEXT_END) return reply(200, g === 'food' ? fixture('aziza-week-next.json') : empty);
      return reply(200, empty);
    }
    if ((m = /getProducts\/(\d+)$/.exec(u))) return m[1] === '90000001' ? reply(200, fixture('aziza-detail.json')) : reply(200, { status: 'success', items: { sku: m[1], ean: '' } });
    if (u === 'https://btoc.azizacdn.com/backend/public/api/aziza/Magasins') return reply(200, fixture('aziza-stores.json'));
    if (u === 'https://mg.tn/recherche') {
      if (/^s=huile&/.test(call.body)) return reply(200, fixture('mg-search-huile.json'));
      return reply(200, { products: [], pagination: { total_items: '0' } });
    }
    if (u === 'https://mg.tn/themes/warehouse/assets/js/mgall.json') return reply(200, fixture('mg-stores.json'));
    if (u === FEEDS.carrefour.flyersUrl) return reply(200, fixture('carrefour-flyers.json'));
    if (u === FEEDS.carrefour.storesUrl) return reply(200, fixture('carrefour-stores.json'));
    if (u.indexOf('https://prices.openfoodfacts.org/api/v1/prices?product_code=6190000000017&') === 0) return reply(200, fixture('openprices-milk.json'));
    if (u.indexOf('https://prices.openfoodfacts.org/api/v1/prices?') === 0) return reply(200, { items: [], total: 0, page: 1, size: 20, pages: 0 });
    return null;
  };
}

// ---------- helpers ----------
const NOW = new Date(2026, 11, 26, 10, 0, 0).getTime(); // Saturday 26 December 2026, 10:00
const HOUR = 3600000, MIN = 60000;
async function phone(handler) {
  await S.reset();
  A.bootstrap(null);
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  await S.flush();
  PF._reset();
  clock.t = NOW;
  native.blockedUntil = {};
  NET._reset({ now: () => clock.t, sleep: (ms) => { clock.t += ms; return Promise.resolve(); } });
  net.calls = [];
  net.handler = handler || retailers();
}
let seq = 0;
function product(name, extra, onList) {
  const p = S.put('products', Object.assign({ id: 'p_fix_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, createdAt: Date.now() }, extra || {}));
  if (onList !== false) S.put('listItems', { listId: A.activeListId(), productId: p.id, name, qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  return p;
}
const feedRecords = (feed, pid) => S.all('prices').filter((r) => r.feed === feed && (!pid || r.productId === pid));
const callsTo = (host) => net.calls.filter((c) => c.url.indexOf('https://' + host + '/') === 0);
function only(...feeds) { ['aziza', 'mg', 'carrefour', 'openprices'].forEach((f) => PF.setEnabled(f, feeds.indexOf(f) !== -1)); }
/** "10:31" for a back-off end, as the app says it (rounded up to the minute). */
const hm = (ms) => { const d = new Date(Math.ceil(ms / MIN) * MIN); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

// ---------- the UI on a fake page (as tests/sources.test.js: views.js and sheets.js; and suggest.js, branchsheet.js) ----------
const H = { click: {}, submit: {}, change: {}, sheet: null, toasts: [], els: {}, refreshed: [] };
function elOf(id) {
  if (!H.els[id]) {
    H.els[id] = { id, value: '', innerHTML: '', textContent: '', hidden: true, style: {}, dataset: {}, attrs: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, removeAttribute(k) { delete this.attrs[k]; },
      setSelectionRange() {}, dispatchEvent() { return true; }, addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; }, focus() {} };
  }
  return H.els[id];
}
globalThis.document = { addEventListener() {}, getElementById: elOf, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: (t) => elOf('new-' + t) };
TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({ state: 'local' }), onStatus() {} };
TS.ui = {
  icon: (n) => '<svg data-icon="' + n + '"></svg>', esc: U.esc, $: elOf,
  onClick: (n, fn) => { H.click[n] = fn; }, onSubmit: (n, fn) => { H.submit[n] = fn; }, onChange: (n, fn) => { H.change[n] = fn; },
  openSheet: (title, html, opts) => { H.sheet = { title, html: typeof html === 'function' ? html() : opts && opts.render ? opts.render() : html, opts: opts || {} }; },
  closeSheet: () => { H.sheet = null; }, sheetOpen: () => false, sheetKey: () => (H.sheet && H.sheet.opts.key) || null, refreshSheet: (force) => { H.refreshed.push(!!force); }, hydrate: () => {},
  toast: (text, label, fn) => { H.toasts.push({ text, label, fn }); }, formData: (f) => Object.assign({}, f.data), confirm: () => true,
  native: { openExternal: () => {} }, initials: (x) => String(x || '?').slice(0, 1), pickFile: () => Promise.resolve(null), openViewer: () => {}
};
['ui/views.js', 'ui/sheets.js', 'ui/suggest.js', 'ui/branchsheet.js'].forEach((f) => require(path.join(JS, f)));
const SG = TS.suggest;
const el = (attrs, extra) => Object.assign({ getAttribute: (k) => (k in attrs ? attrs[k] : null) }, extra || {});
const lastToast = () => (H.toasts.length ? H.toasts[H.toasts.length - 1].text : '');
/** Fake parts of TS.pricefeed for one call (the real ones kept), restored afterwards. */
function withFeed(fake, fn) {
  const prev = TS.pricefeed;
  TS.pricefeed = Object.assign(Object.create(prev), fake);
  try { return fn(); } finally { TS.pricefeed = prev; }
}
/** The toast of the item sheet's "Check prices now" for a summary the price feed hands back. */
function sheetToast(pid, summary) {
  return withFeed({ checkProduct: (id, opts, done) => { done(summary); return Promise.resolve(summary); } }, () => {
    H.click['feed-check'](el({ 'data-pid': pid }));
    return lastToast();
  });
}

// ================================================================ B1: a card price before "We qualify"
test('B1: an Aziza card price the household has not confirmed is neither the best price nor a promotion; the messages say "with the Aziza card"', async () => {
  await phone();
  only('aziza');
  const water = product('Eau');
  const s = await PF.checkProduct(water.id, { reason: 'added', now: NOW });
  const rec = feedRecords('aziza', water.id)[0];
  assert.deepEqual([rec.title, rec.price, rec.promo.kind, rec.promo.loyalty, !!rec.promo.met], ['Eau minérale naturelle', 3.1, 'conditional', 'Aziza card', false]);
  assert.equal(s.shops, 1, 'Aziza has a price for it');
  assert.equal(s.promos, 0, 'a card price is not counted as a promotion before "We qualify"');
  assert.equal(s.best, null, 'nor as the best price');
  assert.deepEqual(s.card, { sellerId: 'aziza', price: 3.1, unitLabel: '0.344 DT/L', condition: 'the Aziza card' });
  // its status names the condition and is never "Verified promotion" (nor flagged as one)
  const st = P.status(rec, new Date(NOW), water.category);
  assert.deepEqual([st.kind, st.current, st.label, !!st.promoVerified], ['official', true, 'Official price · with the Aziza card', false]);
  // the catalogue search row (Add Items) says the same
  const row = PF.searchCatalogue('eau minerale', { now: NOW }).filter((r) => r.sku === '90000007')[0];
  assert.equal(row.statusLabel, 'Official price · with the Aziza card');
  // the two price-check messages
  const res = { product: water, item: { id: 'none' } };
  assert.equal(SG.checkedText(s, res), 'Eau: 1 shop · with the Aziza card: 3.100 DT (0.344 DT/L) at Aziza');
  assert.equal(sheetToast(water.id, s), 'Prices found online for Eau at 1 shop · with the Aziza card: 3.100 DT (0.344 DT/L) at Aziza · Carrefour, Monoprix: no price online');
  // the household ticks "We qualify" on that price: then it is a promotion, and it may be the best price
  S.patch('prices', rec.id, { promo: Object.assign({}, rec.promo, { met: true }) });
  const s2 = await PF.checkProduct(water.id, { reason: 'manual', now: NOW + HOUR });
  assert.deepEqual([s2.promos, s2.best.sellerId, s2.best.price, s2.best.statusLabel, s2.card], [1, 'aziza', 3.1, 'Verified promotion · until 29 Dec', null]);
  assert.equal(P.status(S.get('prices', rec.id), new Date(NOW), water.category).promoVerified, true);
});

// ================================================================ B2: the normal price worked out from a card price
test('B2: the normal price worked out from a card price and its percentage is an estimate (≈) — never "Official price", never a verified reference', async () => {
  await phone();
  only('aziza');
  const water = product('Eau'), oil = product('Huile');
  await PF.checkProduct(water.id, { reason: 'added', now: NOW });
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const card = feedRecords('aziza', water.id)[0], disc = feedRecords('aziza', oil.id)[0];
  assert.deepEqual([card.promo.refPrice, card.promo.refFrom], [3.804, 'pct'], 'Aziza gives 3.100 DT and 18.5 %: the 3.804 DT is worked out');
  assert.deepEqual([disc.promo.kind, disc.promo.refPrice, disc.regularPrice, disc.promo.refFrom], ['discount', 11, 11, 'pct']);
  const o = P.latestOffers([card], new Date(NOW), water.category)[0];
  assert.deepEqual([o.effPackPrice, o.derived, o.ifQualified.packPrice], [3.804, 'not-qualified', 3.1]);
  assert.deepEqual([o.status.kind, o.status.current, o.status.workedOut, o.status.label],
    ['estimate', false, true, '≈ Normal price · worked out from the −18.5% Aziza card price']);
  assert.ok(TS.optimizer.isPlannable(o), 'still the price the plan costs the item at (with "≈")');
  // what scenarios and the budget read: not a firm, verified reference
  assert.ok(!(o.status.current && TS.scenarios.VERIFIED[o.status.kind]));
  // the plan line itself rests on that estimate
  const list = A.activeListId();
  const plan = TS.engine.planList(S.snapshot(), list, { now: new Date(NOW) });
  let line = null;
  plan.stops.forEach((stp) => stp.lines.forEach((l) => { if (l.productId === water.id || (l.offer && l.offer.productId === water.id)) line = l; }));
  assert.ok(line, 'Eau is planned');
  assert.deepEqual([line.offer.effPackPrice, line.offer.status.kind, line.offer.status.current], [3.804, 'estimate', false]);
  // a normal price the household recorded itself (not read online) stays its own, as before
  const own = Object.assign({}, card, { id: 'own_card', source: 'verified', feed: null, retailer: null });
  const o2 = P.latestOffers([own], new Date(NOW), water.category)[0];
  assert.deepEqual([o2.effPackPrice, o2.status.kind, !!o2.status.workedOut], [3.804, 'verified', false]);
});

test('B2: the item sheet marks a normal price worked out from a percentage with "≈"', async () => {
  await phone();
  const oil = product('Huile');
  const today = U.isoDate(new Date()), d = (n) => U.isoDate(U.addDays(new Date(), n));
  S.put('prices', { id: 'b2_disc', productId: oil.id, sellerId: 'aziza', brand: 'SOLEO', variant: 'Huile de tournesol', price: 9.9, packQty: 1.8, packUnit: 'l', date: today,
    source: 'official', feed: 'aziza', retailer: 'aziza', sku: '90000004', title: 'Huile de tournesol', url: 'https://www.aziza.tn/details-article/90000004', checkedAt: new Date().toISOString(),
    validFrom: d(-2), validTo: d(3), promo: { kind: 'discount', refPrice: 11, refFrom: 'pct', validFrom: d(-2), expires: d(3), text: 'Aziza weekly catalogue · -10%' }, regularPrice: 11, createdAt: 1 });
  withFeed({ stateFor: () => ({ aziza: { at: new Date().toISOString(), result: 'ok', n: 1 } }), upcomingFor: () => [] }, () => {
    H.click['open-product'](el({ 'data-id': oil.id }));
  });
  assert.match(H.sheet.html, /≈ normal price 11\.000 DT/);
  assert.doesNotMatch(H.sheet.html, /[^≈] normal price 11\.000 DT/);
});

// ================================================================ B4: every source switched off
test('B4: with every online source off, no check runs and nothing says "Checking prices…" or implies a check ran', async () => {
  await phone();
  only();
  assert.equal(PF.anyOn(), false);
  const water = product('Eau');
  const s = await PF.checkProduct(water.id, { reason: 'added', now: NOW });
  assert.equal(s.off, true);
  assert.deepEqual([s.shops, s.promos, s.best, s.card, s.failed, s.refused], [0, 0, null, null, [], []]);
  assert.equal(net.calls.length, 0);
  const states = PF.stateFor(water.id);
  assert.ok(Object.keys(states).every((f) => states[f].result === 'off' || states[f].result === 'blocked'), 'each source only notes why it was not read');
  assert.equal(states.aziza.result, 'off');
  assert.equal(SG.checkedText(s, { product: water, item: { id: 'x' } }), '', 'no second message');
  assert.equal(sheetToast(water.id, s), 'Reading prices online is switched off on this phone (Settings › Online prices)', 'the item sheet asks nothing either');
  // typed in the add bar: no check is queued
  const real = PF.checkProduct;
  const started = [];
  PF.checkProduct = function () { const p = real.apply(this, arguments); started.push(p); return p; };
  try {
    A.addFromText('Sucre', A.activeListId());
    assert.equal(started.length, 0);
    // picked in the dropdown: "Added …", never "Checking prices for …", and nothing after it
    H.toasts = [];
    SG._state().seg = SG.segmentAt('farine', null);
    elOf('addInput').value = 'farine';
    const flour = product('Farine', {}, false);
    SG._pick({ kind: 'product', productId: flour.id, name: 'Farine', brand: '', variant: '', packQty: null, packUnit: '' });
    await Promise.all(started);
    await tick();
    assert.deepEqual(H.toasts.map((t) => t.text), ['Added Farine']);
  } finally { PF.checkProduct = real; }
  assert.equal(net.calls.length, 0);
  // one source on: a real check, said as such; Carrefour alone reads no price
  only('aziza');
  assert.equal(PF.anyOn(), true);
  only('carrefour');
  assert.equal(PF.anyOn(), false, 'Carrefour’s prices are never read: its switch alone checks nothing');
  // the one source on reads a shop the household removed: nothing is checked either, and the item sheet offers no check
  only('aziza');
  H.click['open-product'](el({ 'data-id': water.id }));
  assert.match(H.sheet.html, /data-action="feed-check"/, 'offered while Aziza is read');
  S.remove('sellers', 'aziza');
  assert.equal(PF.anyOn(), false);
  const s2 = await PF.checkProduct(water.id, { reason: 'manual', now: NOW + HOUR });
  assert.deepEqual([s2.off, net.calls.length], [true, 0]);
  H.click['open-product'](el({ 'data-id': water.id }));
  assert.doesNotMatch(H.sheet.html, /data-action="feed-check"/);
});

// ================================================================ C1: CORS hosts that serve a challenge page
test('C1: a challenge page from Aziza’s CDN (read with fetch) backs off for 30 min — the rest of the lookup and the next checks ask nothing', async () => {
  await phone(retailers({ '~/aziza/getProducts/9': challenge }));
  only('aziza');
  const milk = product('Lait'), oil = product('Huile'), water = product('Eau');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const details = () => callsTo('btoc.azizacdn.com').filter((c) => /getProducts\/\d+$/.test(c.url));
  assert.equal(details().length, 1);
  const until = NET.blockedUntil('aziza');
  assert.ok(until - clock.t > 29 * MIN && until - clock.t <= 30 * MIN, 'about 30 minutes, as the phone app does');
  assert.deepEqual(NET.backoff('aziza'), { until, why: 'blocked' });
  assert.equal(PF.stateFor(milk.id).aziza.result, 'ok', 'the catalogue price is still found');
  const before = callsTo('btoc.azizacdn.com').length;
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW + MIN });
  await PF.checkProduct(water.id, { reason: 'added', now: NOW + 2 * MIN });
  await PF.pass('resume', { now: NOW + 3 * MIN, force: true });
  assert.equal(callsTo('btoc.azizacdn.com').length, before, 'nothing more is sent while Aziza backs off');
  assert.equal(feedRecords('aziza', oil.id).length, 1, 'prices from the catalogue already read');
  // after the back-off the product details are asked again (a manual check also reads the list of catalogues again)
  clock.t = until + 1000;
  await PF.checkProduct(oil.id, { reason: 'manual', now: NOW + 40 * MIN });
  assert.deepEqual(callsTo('btoc.azizacdn.com').slice(before).map((c) => (/getProducts\/\d+$/.test(c.url) ? 'details' : 'catalogues')), ['catalogues', 'details']);
});

test('C1: Open Prices serving a challenge page is "blocked" — the site refused, with the next try — and its second barcode is not asked', async () => {
  await phone(retailers({ '~https://prices.openfoodfacts.org/': challenge }));
  only('aziza', 'openprices');
  const milk = product('Lait', { barcode: '6190000000024' });
  const s = await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(callsTo('prices.openfoodfacts.org').length, 1, 'the second barcode is not asked');
  const st = PF.stateFor(milk.id).openprices;
  const until = NET.blockedUntil('openprices');
  assert.ok(until - clock.t > 29 * MIN);
  assert.deepEqual([st.result, st.why, st.until], ['blocked', 'blocked', until]);
  assert.equal(st.note, 'Open Prices refused automated checks — next try after ' + hm(until));
  assert.deepEqual(s.failed, [], 'not "could not be checked": the site refused');
  assert.deepEqual(s.refused, [{ feed: 'openprices', retailer: '', name: 'Open Prices', why: 'blocked', until, next: hm(until) }]);
  assert.ok(s.blocked.every((x) => x), 'no empty shop name');
  assert.equal(sheetToast(milk.id, s), 'Prices found online for Lait at 1 shop · 1 promotion · best 1.450 DT (1.450 DT/L) at Aziza (Verified promotion · until 29 Dec) · Open Prices refused automated checks (next try after ' + hm(until) + ') · Carrefour, Monoprix: no price online');
  // within the 30 minutes: nothing sent, the same words
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 5 * MIN });
  assert.equal(callsTo('prices.openfoodfacts.org').length, 1);
  assert.equal(PF.stateFor(milk.id).openprices.result, 'blocked');
  // after them: asked again
  clock.t = until + 1000;
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 40 * MIN });
  assert.equal(callsTo('prices.openfoodfacts.org').length, 2);
});

test('C1: a request that fails on the way (a challenge page without CORS headers looks like that) ends the Open Prices lookup', async () => {
  await phone(retailers({ '~https://prices.openfoodfacts.org/': () => null }));
  only('aziza', 'openprices');
  const milk = product('Lait', { barcode: '6190000000024' });
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(callsTo('prices.openfoodfacts.org').length, 1, 'one barcode asked, not both');
  assert.equal(PF.stateFor(milk.id).openprices.result, 'error');
});

// ================================================================ C2: MG while the phone app backs off
test('C2: while the phone app backs off from MG after a challenge page, MG is said to refuse automated checks, with the next try — never "try again in a moment"', async () => {
  await phone(retailers({ 'https://mg.tn/recherche': challenge }));
  only('mg');
  const oil = product('Huile'), sugar = product('Sucre');
  const s1 = await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const until = native.blockedUntil.mg;
  assert.ok(until > clock.t);
  assert.deepEqual([PF.stateFor(oil.id).mg.result, PF.stateFor(oil.id).mg.until, s1.refused.length], ['blocked', until, 1]);
  const s2 = await PF.checkProduct(sugar.id, { reason: 'added', now: NOW + MIN });
  const s3 = await PF.checkProduct(sugar.id, { reason: 'manual', now: NOW + 2 * MIN });
  assert.equal(callsTo('mg.tn').length, 1, 'only the first request reached MG');
  [s2, s3].forEach((s) => {
    const st = PF.stateFor(sugar.id).mg;
    assert.deepEqual([st.result, st.why, st.until], ['blocked', 'blocked', until]);
    assert.equal(st.note, 'MG’s website refused automated checks — next try after ' + hm(until));
    assert.deepEqual(s.failed, [], 'not "could not be checked"');
    assert.deepEqual(s.refused, [{ feed: 'mg', retailer: 'mg', name: 'MG', why: 'blocked', until, next: hm(until) }]);
  });
  assert.equal(SG.checkedText(s3, { product: sugar, item: { id: 'x' } }),
    'No online price for Sucre yet — MG refused automated checks (next try after ' + hm(until) + '); Carrefour, Monoprix cannot be read automatically');
  assert.equal(sheetToast(sugar.id, s3), 'No price found online for Sucre · MG refused automated checks (next try after ' + hm(until) + ') · Carrefour, Monoprix: no price online');
  // the phone app's refusal is not MG's answer: nothing is kept for Sucre, MG is asked once the back-off is over
  assert.equal(((S.meta('feedCache.mg') || {}).byProduct || {})[sugar.id], undefined);
  clock.t = until + 1000;
  net.handler = retailers();
  await PF.checkProduct(sugar.id, { reason: 'manual', now: NOW + 40 * MIN });
  assert.equal(callsTo('mg.tn').length, 2);
  assert.equal(PF.stateFor(sugar.id).mg.result, 'not-found');
});

test('C2: a 429 with Retry-After from MG reads "asked us to slow down until …"', async () => {
  await phone(retailers({ 'https://mg.tn/recherche': () => reply(429, '', 'text/html', { 'retry-after': '600' }) }));
  only('mg');
  const oil = product('Huile'), sugar = product('Sucre');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const st1 = PF.stateFor(oil.id).mg;
  assert.deepEqual([st1.result, st1.why], ['blocked', 'slow']);
  assert.ok(st1.until >= clock.t + 9 * MIN);
  assert.equal(st1.note, 'MG’s website asked us to slow down until ' + hm(st1.until));
  assert.equal(((S.meta('feedCache.mg') || {}).byProduct || {})[oil.id], undefined, 'not kept for 24 h: asked again after the wait');
  const s2 = await PF.checkProduct(sugar.id, { reason: 'added', now: NOW + MIN });
  assert.equal(callsTo('mg.tn').length, 1);
  assert.deepEqual([s2.refused[0].why, s2.refused[0].next], ['slow', hm(st1.until)]);
  assert.equal(SG.checkedText(s2, { product: sugar, item: { id: 'x' } }), 'No online price for Sucre yet — MG asked us to slow down until ' + hm(st1.until) + '; Carrefour, Monoprix cannot be read automatically');
});

test('C2: the item sheet says MG refused and when it is asked again (a back-off still running)', async () => {
  await phone();
  only('aziza', 'mg');
  const sugar = product('Sucre');
  const until = Date.now() + 30 * MIN;
  S.setMeta('feedState', { [sugar.id]: { mg: { at: new Date().toISOString(), result: 'blocked', n: 0, until, why: 'blocked' }, aziza: { at: new Date().toISOString(), result: 'not-found', n: 0 } } });
  PF._reset();
  H.click['open-product'](el({ 'data-id': sugar.id }));
  assert.match(H.sheet.html, new RegExp('<p>MG: no price online — its website refuses automated reading · next try after ' + hm(until) + '</p>'));
  // once it is over, the plain words
  S.setMeta('feedState', { [sugar.id]: { mg: { at: new Date().toISOString(), result: 'blocked', n: 0, until: Date.now() - MIN, why: 'blocked' } } });
  PF._reset();
  H.click['open-product'](el({ 'data-id': sugar.id }));
  assert.match(H.sheet.html, /<p>MG: no price online — its website refuses automated reading<\/p>/);
});

// ================================================================ C3 / F2 / F6: the switches govern every contact
test('C3/F2: each Online prices switch governs every contact with that retailer — prices, flyer list and store list', async () => {
  await phone();
  only('aziza', 'mg', 'openprices');
  product('Lait');
  await PF.pass('start', { now: NOW });
  assert.equal(callsTo('www.carrefour.tn').length, 0, 'Carrefour off: its flyer list is not read');
  only();
  net.calls = [];
  await PF.pass('resume', { now: NOW + 25 * HOUR, force: true });
  assert.equal(net.calls.length, 0, 'everything off: nothing at all');
  for (const r of ['aziza', 'mg', 'carrefour']) assert.deepEqual(await PF.branchesFrom(r, { now: NOW + 25 * HOUR, force: true }), { error: 'off' }, r);
  assert.equal(net.calls.length, 0, 'no store list either');
  // Carrefour's terms: its prices stay "no price online" whatever its switch says (nothing is asked either way)
  only('aziza');
  const s = await PF.checkProduct(product('Huile').id, { reason: 'added', now: NOW + 25 * HOUR });
  assert.ok(s.blocked.indexOf('carrefour') !== -1);
  assert.equal(callsTo('www.carrefour.tn').length, 0);
  // switched on again: read again
  only('aziza', 'carrefour');
  const list = await PF.branchesFrom('carrefour', { now: NOW + 25 * HOUR });
  assert.ok(Array.isArray(list) && list.length > 0);
});

test('C3/F6: Settings › Online prices shows a switch for every retailer the app contacts, with what it reads; the switch toasts say so', async () => {
  await phone();
  only('aziza', 'mg', 'carrefour', 'openprices');
  H.click['open-settings'](el({}));
  const html = H.sheet.html, card = html.slice(html.indexOf('id="set-online"'), html.indexOf('<div class="section-title">Your data'));
  ['aziza', 'mg', 'carrefour', 'openprices'].forEach((f) => assert.match(card, new RegExp('data-feed="' + f + '" checked> Read</label>'), f));
  assert.ok(!/data-feed="monoprix"|data-feed=""/.test(card), 'no switch where nothing is asked');
  const src = (name) => card.slice(card.indexOf('<span class="pname">' + name + '</span>'), card.indexOf('</div>', card.indexOf('<span class="pname">' + name + '</span>')));
  assert.match(src('Aziza'), /<span class="pmeta">Read on this phone: its weekly catalogue with its pictures, the barcodes of matched products and its store list<\/span>/);
  assert.match(src('Carrefour'), /<span class="pmeta">Read on this phone: its flyer list \(once a day\) and its store list — never its prices<\/span>/);
  assert.match(src('MG'), /<span class="pmeta">Read on this phone: its website search \(when you add, pick or check an item\) with its pictures, and its store list<\/span>/);
  assert.match(src('Open Prices'), /<span class="pmeta">Read on this phone: community prices, by the barcodes of your products<\/span>/);
  H.change['feed-enable'](el({ 'data-feed': 'carrefour' }, { checked: false }));
  assert.equal(PF.enabled('carrefour'), false);
  assert.equal(lastToast(), 'Carrefour is no longer read online on this phone — nothing is asked of its website');
  H.change['feed-enable'](el({ 'data-feed': 'carrefour' }, { checked: true }));
  assert.equal(lastToast(), 'Carrefour is read online on this phone again');
  H.change['feed-enable'](el({ 'data-feed': 'openprices' }, { checked: false }));
  assert.equal(lastToast(), 'Open Prices (community prices) is no longer read online on this phone');
  H.change['feed-enable'](el({ 'data-feed': 'openprices' }, { checked: true }));
  assert.equal(lastToast(), 'Open Prices (community prices) is read online on this phone again');
});

// ================================================================ C4: the MG search cache
test('C4: the MG search cache drops the answers older than 24 h when it keeps a new one', async () => {
  await phone();
  only('mg');
  S.setMeta('feedCache.mg', { byProduct: {
    gone: { at: NOW - 25 * HOUR, q: 'x', items: [{ sku: '1', title: 'Article X', price: 1 }], result: 'ok' },
    kept: { at: NOW - HOUR, q: 'y', items: [], result: 'ok' } } });
  PF._reset();
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  assert.deepEqual(Object.keys(S.meta('feedCache.mg').byProduct).sort(), ['kept', oil.id].sort());
});

// ================================================================ F1: a store list read but empty
test('F1: branchesFrom says why a store list could not be read; a list read but empty is an empty list', async () => {
  const STORES = 'https://btoc.azizacdn.com/backend/public/api/aziza/Magasins';
  await phone(retailers({ [STORES]: () => reply(200, '[]') }));
  assert.deepEqual(await PF.branchesFrom('aziza', { now: NOW }), []);
  await phone(retailers({ [STORES]: challenge }));
  assert.deepEqual(await PF.branchesFrom('aziza', { now: NOW }), { error: 'blocked' });
  await phone(retailers({ [STORES]: () => null }));
  assert.deepEqual(await PF.branchesFrom('aziza', { now: NOW }), { error: 'error' });
  await phone(retailers({ [STORES]: () => reply(200, 'not json') }));
  assert.deepEqual(await PF.branchesFrom('aziza', { now: NOW }), { error: 'error' });
  // MG and Carrefour without the phone app (the browser preview): read only in the Android app
  await phone();
  globalThis.TuniSmartNative = undefined;
  try {
    assert.deepEqual(await PF.branchesFrom('mg', { now: NOW }), { error: 'native-only' });
    assert.deepEqual(await PF.branchesFrom('carrefour', { now: NOW }), { error: 'native-only' });
  } finally { globalThis.TuniSmartNative = phoneApp; }
  // a list read before is still given when a new read fails
  await phone();
  const first = await PF.branchesFrom('aziza', { now: NOW });
  net.handler = retailers({ [STORES]: () => null });
  assert.deepEqual(await PF.branchesFrom('aziza', { now: NOW + 8 * 24 * HOUR }), first);
});

test('F1: the branch picker tells "read, no usable branch" from "could not be read", without internal codes', () => {
  const prev = TS.branches;
  TS.branches = { chainName: (s) => ({ aziza: 'Aziza', mg: 'MG', carrefour: 'Carrefour' })[s] || '', RADIUS_M: 6000, RETAILER_SOURCES: ['aziza', 'mg', 'carrefour'] };
  try {
    const t = TS.branchsheet._statusText;
    assert.match(t([{ ok: false, source: 'aziza', error: 'empty' }]), /^Aziza store list: read today \d\d:\d\d, no usable branch in it$/);
    assert.equal(t([{ ok: false, source: 'mg', error: 'native-only' }]), 'MG store list: read only in the Android app');
    assert.equal(t([{ ok: false, source: 'aziza', error: 'off' }]), 'Aziza store list: not read — switched off in Settings › Online prices');
    assert.equal(t([{ ok: false, source: 'carrefour', error: 'blocked' }]), 'Carrefour store list: not read — the website refused automated reading');
    assert.equal(t([{ ok: false, source: 'aziza', error: 'error' }]), 'Aziza store list: could not be read now — try again later');
    assert.equal(t([{ ok: false, source: 'osm', error: 'Request failed: network' }]), 'OpenStreetMap: could not be read now — try again later');
    assert.equal(t([{ ok: false, source: 'aziza', error: 'not-available' }]), '', 'no price module: nothing to say');
  } finally { TS.branches = prev; }
});

// ================================================================ F3: the catalogue suggestion row
test('F3: a catalogue row gives its validity once, and its chips end with "…" when cut', () => {
  const row = (statusLabel, promoLabel, verdict) => SG._rowHtml({ kind: 'catalogue', name: 'Huile de tournesol', brand: 'SOLEO', sizeLabel: '1.8 L', unitPriceLabel: '5.500 DT/L',
    priceLabel: '9.900 DT', sellerName: 'Aziza', statusKind: 'official', statusLabel, promo: { verdict: verdict || 'verified', label: promoLabel } }, 0);
  // (V2) the date stays on the promotion chip (its last part); on the status chip it was cut off at 360 px ("… · unti…")
  assert.match(row('Verified promotion · until 29 Dec', 'Promo −10% · until 29 Dec'), /<span class="chip green">Verified promotion<\/span><span class="chip green">Promo −10% · until 29 Dec<\/span><\/span>/);
  assert.match(row('Verified promotion · today only', 'Fri only · Promo −10% · until 26 Dec'), /<span class="chip green">Fri only · Promo −10% · until 26 Dec<\/span>/, 'another wording: kept');
  assert.match(row('Official price · with the Aziza card', 'Aziza card price · until 29 Dec', 'conditional'), /<span class="chip green">Official price · with the Aziza card<\/span><span class="chip warn">Aziza card price · until 29 Dec<\/span>/);
  const css = fs.readFileSync(path.join(JS, '..', 'css', 'suggest.css'), 'utf8');
  assert.match(css, /\.ac-chips \.chip \{[^}]*display: inline-block;[^}]*text-overflow: ellipsis;/);
});

// ================================================================ F5: one measure for "best" in both messages
test('F5: both price-check messages give the best price the same way — the price, then its unit price', async () => {
  await phone();
  only('aziza');
  const oil = product('Huile');
  const s = await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  assert.deepEqual([s.best.price, s.best.unitLabel], [9.9, '5.500 DT/L']);
  assert.equal(SG.checkedText(s, { product: oil, item: { id: 'x' } }), 'Huile: 1 shop · 1 promotion · best 9.900 DT (5.500 DT/L) at Aziza (Verified promotion · until 29 Dec)');
  assert.equal(sheetToast(oil.id, s), 'Prices found online for Huile at 1 shop · 1 promotion · best 9.900 DT (5.500 DT/L) at Aziza (Verified promotion · until 29 Dec) · Carrefour, Monoprix: no price online');
  // a price per pack only: the price alone
  const pack = Object.assign({}, s, { best: { sellerId: 'aziza', price: 2.5, unitLabel: '2.500 DT/pack', statusLabel: '' } });
  assert.equal(SG.checkedText(pack, { product: oil, item: { id: 'x' } }), 'Huile: 1 shop · 1 promotion · best 2.500 DT at Aziza');
});
