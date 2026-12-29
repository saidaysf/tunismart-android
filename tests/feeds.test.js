// Online price feeds — the Aziza, MG, Carrefour and Open Prices connectors and TS.pricefeed (records, caches, states,
// pacing, honesty rules). Run with:  node --test tests/
// Self-contained: an in-memory phone storage, a fake network for fetch() and a fake phone app for native requests
// (platform.md §1.3–1.7); every answer comes from tests/fixtures/feeds (synthetic, design D12). Nothing leaves the process.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
const FIX = path.join(__dirname, 'fixtures', 'feeds');
const fixture = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');

// App timers (batched writes) must not keep this test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const copy = (o) => JSON.parse(JSON.stringify(o));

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

// ---------- network ----------
// One clock for net.js: waiting advances it, so the pace between requests can be read from the call times.
const clock = { t: 0, sleeps: [] };
const net = { calls: [], handler: null };
function answer(call) { const r = net.handler ? net.handler(call) : null; return r || null; }
function reply(status, body, type) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const headers = { 'content-type': type || (text.charAt(0) === '<' ? 'text/html' : 'application/json') };
  return { status, body: text, headers };
}
globalThis.fetch = function (url, init) {
  init = init || {};
  const call = { url: String(url), method: init.method || 'GET', body: init.body, headers: init.headers || {}, credentials: init.credentials, via: 'fetch', t: clock.t };
  net.calls.push(call);
  const r = answer(call);
  if (!r) return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, url: call.url, headers: { get: (k) => r.headers[k] || null }, text: () => Promise.resolve(r.body) });
};
const NATIVE_HOSTS = { 'mg.tn': { group: 'mg', minIntervalMs: 3000 }, 'www.carrefour.tn': { group: 'carrefour', minIntervalMs: 2000 }, 'view.publitas.com': { group: 'publitas', minIntervalMs: 2000 } };
const phoneApp = {
  fetchText(id, url, optionsJson) {
    const o = JSON.parse(optionsJson || '{}');
    const call = { url, method: o.method || 'GET', body: o.body, source: o.source, options: o, via: 'native', t: clock.t };
    net.calls.push(call);
    const host = /^https:\/\/([^/?#]+)/.exec(url);
    if (!host || !NATIVE_HOSTS[host[1]]) return 'blocked_host';
    if (o.method === 'POST' && !(o.source === 'mg-search' && url === 'https://mg.tn/recherche')) return 'post_rule';
    const r = answer(call);
    Promise.resolve().then(() => TS.bridge._done(id, r ? { status: r.status, url, redirects: 0, headers: r.headers, bytes: r.body.length, ms: 5, error: null } : { status: 0, url, error: 'offline' }, r ? r.body : null));
    return 'queued';
  },
  cancelFetch() {},
  netPolicy() { return JSON.stringify({ v: 1, maxBytes: 2097152, timeoutMs: 25000, hosts: NATIVE_HOSTS, post: ['mg-search'], blockedUntil: {} }); }
};
globalThis.TuniSmartNative = phoneApp;

// TS.bridge: the real one once track P has written it, else the code of platform.md §1.7.
require(path.join(JS, 'core/bridge.js'));
if (!TS.bridge || !TS.bridge.call) {
  const pending = {}; let seq = 0;
  const native = () => globalThis.TuniSmartNative || null;
  TS.bridge = {
    call(start, timeoutMs, cancel) {
      const N = native();
      if (!N) return Promise.resolve({ meta: { status: 0, error: 'unavailable' }, body: null });
      const id = 'b' + (++seq) + '_' + Date.now().toString(36);
      return new Promise((resolve) => {
        const entry = pending[id] = { resolve, timer: null };
        entry.timer = setTimeout(() => { if (pending[id] !== entry) return; delete pending[id]; if (cancel) { try { cancel(N, id); } catch (e) { /* ignore */ } } resolve({ meta: { status: 0, error: 'timeout' }, body: null }); }, timeoutMs);
        let r;
        try { r = start(N, id); } catch (e) { r = 'bridge_error'; }
        if (r !== 'queued') { clearTimeout(entry.timer); delete pending[id]; resolve({ meta: { status: 0, error: String(r || 'refused') }, body: null }); }
      });
    },
    _done(id, meta, body) { const e = pending[id]; if (!e) return false; delete pending[id]; clearTimeout(e.timer); e.resolve({ meta: meta || {}, body: body === undefined ? null : body }); return true; },
    has(name) { const N = native(); return !!(N && N[name]); }
  };
}

['data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js',
  'app/feeds/aziza.js', 'app/feeds/mg.js', 'app/feeds/carrefour.js', 'app/feeds/openprices.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, pricefeed: PF, net: NET, feeds: FEEDS } = TS;

// ---------- the retailers' answers (fixtures) ----------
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
      if (/^s=thon&/.test(call.body)) return reply(200, fixture('mg-search-thon.json'));
      return reply(200, { products: [], pagination: { total_items: '0' } });
    }
    if (u === 'https://mg.tn/themes/warehouse/assets/js/mgall.json') return reply(200, fixture('mg-stores.json'));
    if (u === FEEDS.carrefour.flyersUrl) return reply(200, fixture('carrefour-flyers.json'));
    if (u === FEEDS.carrefour.storesUrl) return reply(200, fixture('carrefour-stores.json'));
    if (u.indexOf('https://www.carrefour.tn/') === 0) return reply(403, fixture('carrefour-waf-403.html'));
    if (u === 'https://prices.openfoodfacts.org/api/v1/prices?product_code=6190000000017&currency=TND&order_by=-date&size=20') return reply(200, fixture('openprices-milk.json'));
    if (u.indexOf('https://prices.openfoodfacts.org/api/v1/prices?') === 0) return reply(200, { items: [], total: 0, page: 1, size: 20, pages: 0 });
    return null;
  };
}

// ---------- helpers ----------
const NOW = new Date(2026, 11, 26, 10, 0, 0).getTime();      // Saturday 26 December 2026, 10:00
const THURSDAY = new Date(2026, 11, 24, 10, 0, 0).getTime();
const HOUR = 3600000;
/** A phone after a (re)install: starter data without its starter list, nothing cached, the retailers answering. */
async function phone(handler) {
  await S.reset();
  A.bootstrap(null);
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  await S.flush();
  PF._reset();
  clock.t = NOW; clock.sleeps = [];
  NET._reset({ now: () => clock.t, sleep: (ms) => { clock.t += ms; clock.sleeps.push(ms); return Promise.resolve(); } });
  net.calls = [];
  net.handler = handler || retailers();
}
let seq = 0;
function product(name, extra, onList) {
  const p = S.put('products', Object.assign({ id: 'p_test_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, createdAt: Date.now() }, extra || {}));
  if (onList !== false) S.put('listItems', { listId: 'list_home', productId: p.id, name, qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  return p;
}
const feedRecords = (feed, pid) => S.all('prices').filter((r) => r.feed === feed && (!pid || r.productId === pid));
const callsTo = (host) => net.calls.filter((c) => c.url.indexOf('https://' + host + '/') === 0);
function only(...feeds) { ['aziza', 'mg', 'carrefour', 'openprices'].forEach((f) => PF.setEnabled(f, feeds.indexOf(f) !== -1)); }

// ---------- Aziza ----------
test('Aziza: the weekly catalogue price is written for the product it is, with its dates, source and page', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  const s = await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const recs = feedRecords('aziza', milk.id);
  assert.equal(recs.length, 1, 'only the milk — not "Chocolat au lait" nor "Pot à lait"');
  const r = recs[0];
  assert.equal(r.title, 'Lait demi écrémé UHT');
  assert.equal(r.brand, 'FERMETTE');
  assert.equal(r.sellerId, 'aziza'); assert.equal(r.retailer, 'aziza'); assert.equal(r.feed, 'aziza');
  assert.equal(r.source, 'official'); assert.equal(r.indicative, undefined);
  assert.equal(r.price, 1.45); assert.equal(r.packQty, 1); assert.equal(r.packUnit, 'l');
  assert.equal(r.validFrom, WEEK); assert.equal(r.validTo, WEEK_END);
  assert.equal(r.url, 'https://www.aziza.tn/details-article/90000001', 'the shop page, never the API');
  assert.equal(r.sku, '90000001'); assert.equal(r.barcode, '6190000000017', 'EAN from the product detail');
  assert.equal(r.date, '2026-12-26'); assert.equal(r.checkedAt, new Date(NOW).toISOString());
  // a catalogue price is an offer: no normal price is invented when the catalogue gives no discount
  assert.equal(r.promo.kind, 'discount'); assert.equal(r.promo.refPrice, undefined); assert.equal(r.regularPrice, undefined);
  assert.equal(r.promo.validFrom, WEEK); assert.equal(r.promo.expires, WEEK_END);
  assert.equal(r.id, PF.recordId('aziza', milk.id, '90000001', WEEK, 1.45));
  assert.match(r.id, /^pf_aziza_[A-Za-z0-9_-]+_90000001_2026-12-23_1450$/);
  assert.equal(s.productId, milk.id); assert.equal(s.shops, 1); assert.equal(s.promos, 1);
  assert.equal(s.best.sellerId, 'aziza'); assert.equal(s.best.price, 1.45); assert.ok(s.best.unitLabel && s.best.statusLabel);
  assert.deepEqual(PF.stateFor(milk.id).aziza.result, 'ok');
  // the EAN is kept for good: a second check reads no product detail again
  const before = net.calls.length;
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 2 * HOUR });
  assert.equal(net.calls.slice(before).filter((c) => /getProducts\/\d+$/.test(c.url)).length, 0);
});

test('Aziza: strict on what the article is — "Huile" is not "Thon à l\'huile", the normal price comes from the discount', async () => {
  await phone();
  only('aziza');
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const recs = feedRecords('aziza', oil.id);
  assert.deepEqual(recs.map((r) => r.title), ['Huile de tournesol']);
  assert.equal(recs[0].regularPrice, 11); // 9.900 at -10 %
  assert.deepEqual([recs[0].promo.kind, recs[0].promo.refPrice], ['discount', 11]);
  assert.equal(recs[0].packQty, 1.8); assert.equal(recs[0].packUnit, 'l');
});

test('Aziza: a card price is conditional on the Aziza card; odd discounts give no normal price', async () => {
  await phone();
  only('aziza');
  const water = product('Eau');
  await PF.checkProduct(water.id, { reason: 'added', now: NOW });
  const r = feedRecords('aziza', water.id)[0];
  assert.equal(r.title, 'Eau minérale naturelle');
  assert.deepEqual([r.promo.kind, r.promo.condition, r.promo.loyalty], ['conditional', 'Aziza card', 'Aziza card']);
  assert.equal(r.promo.refPrice, 3.804); // 3.100 at -18.5 %
  assert.equal(r.packQty, 9); assert.equal(r.packUnit, 'l'); // 6 x 1.5 L
  const cat = { id: '1', from: WEEK, to: WEEK_END };
  const base = { sku: '91000001', price: 4.5, oc_debut: WEEK + ' 00:00:00', oc_fin: WEEK_END + ' 00:00:00', type: 'simple' };
  const odd = FEEDS.aziza.parseItem(Object.assign({}, base, { name: 'Déodorant roll-on', decrochage: '0.5' }), cat, NOW);
  assert.equal(odd.regularPrice, null); assert.equal(odd.promo.refPrice, undefined);
  const single50 = FEEDS.aziza.parseItem(Object.assign({}, base, { name: 'Glace vanille', price: 11.5, decrochage: '50' }), cat, NOW);
  assert.equal(single50.regularPrice, null, '50 % on a single article is probably 1+1: unknown');
  const lot50 = FEEDS.aziza.parseItem(Object.assign({}, base, { name: 'Lot de 2 dentifrices', price: 7, decrochage: '50' }), cat, NOW);
  assert.equal(lot50.regularPrice, 14);
  const none = FEEDS.aziza.parseItem(Object.assign({}, base, { name: 'Café moulu', decrochage: null }), cat, NOW);
  assert.equal(none.regularPrice, null); assert.equal(none.promo.kind, 'discount'); assert.equal(none.promo.refPrice, undefined);
  assert.equal(FEEDS.aziza.parseItem(Object.assign({}, base, { name: 'Promo de la semaine' }), cat, NOW), null);
  assert.equal(FEEDS.aziza.parseItem(Object.assign({}, base, { name: 'X', price: 0 }), cat, NOW), null);
});

test('Aziza: a one-day offer is valid only on its day — written on that day, never the days after', async () => {
  await phone();
  only('aziza');
  const biscuits = product('Biscuits fourrés');
  const spread = product('Pâte à tartiner');
  await PF.checkProduct(biscuits.id, { reason: 'added', now: NOW });   // Saturday offer, today is Saturday
  await PF.checkProduct(spread.id, { reason: 'added', now: NOW });     // Friday-only offer, Friday was yesterday
  const b = feedRecords('aziza', biscuits.id);
  assert.equal(b.length, 1);
  assert.equal(b[0].validFrom, '2026-12-26'); assert.equal(b[0].validTo, '2026-12-26');
  assert.deepEqual(b[0].promo.days, [6]);
  assert.equal(b[0].promo.validFrom, '2026-12-26'); assert.equal(b[0].promo.expires, '2026-12-26');
  assert.match(b[0].promo.text, /Saturday only/);
  assert.equal(feedRecords('aziza', spread.id).length, 0, 'the Friday price is not shown as valid on Saturday');
  assert.equal(PF.stateFor(spread.id).aziza.result, 'not-found');
  const item = FEEDS.aziza.parseItem({ sku: '90000005', name: 'Pâte à tartiner', price: 9.5, oc_debut: WEEK + ' 00:00:00', oc_fin: WEEK_END + ' 00:00:00', super_vendredi: 1, promo: '' }, { id: '1', from: WEEK, to: WEEK_END }, NOW);
  assert.deepEqual([item.validFrom, item.validTo, item.promo.days], ['2026-12-25', '2026-12-25', [5]], 'the weekday flag alone is enough (the detail call drops `promo`)');
});

test('Aziza: before its day an offer is upcoming — cached and shown as "Not active yet", never written', async () => {
  await phone();
  only('aziza');
  const biscuits = product('Biscuits fourrés');
  await PF.checkProduct(biscuits.id, { reason: 'added', now: THURSDAY });
  assert.equal(feedRecords('aziza', biscuits.id).length, 0);
  assert.match(PF.stateFor(biscuits.id).aziza.note, /starts soon/);
  const up = PF.upcomingFor([biscuits.id], { now: THURSDAY });
  assert.equal(up.length, 1);
  assert.equal(up[0].validFrom, '2026-12-26'); assert.equal(up[0].statusKind, 'upcoming'); assert.match(up[0].statusLabel, /Not active yet/);
  assert.equal(up[0].productId, biscuits.id);
});

test('Aziza: next week\'s catalogue stays in the cache as upcoming (D4)', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.deepEqual(feedRecords('aziza', milk.id).map((r) => r.price), [1.45], 'next week\'s 1.390 is not a record yet');
  const up = PF.upcomingFor([milk.id], { now: NOW });
  assert.equal(up.length, 1);
  assert.deepEqual([up[0].price, up[0].validFrom, up[0].statusKind], [1.39, NEXT, 'upcoming']);
  // the next catalogue's articles were read once, with the current ones (7 requests for the whole refresh)
  assert.equal(callsTo('btoc.azizacdn.com').filter((c) => /oc_debut=2026-12-30/.test(c.url)).length, 3);
});

test('Aziza: an expired week is never shown as current', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  // the cache still holds last week's catalogue, and the list has nothing for today
  S.setMeta('feedCache.aziza', {
    listAt: NOW - 10 * 60000, catalogues: [{ id: '7000', from: '2026-12-16', to: '2026-12-22', name: 'Promo de la semaine' }],
    current: { id: '7000', from: '2026-12-16', to: '2026-12-22', fetchedAt: NOW - 3 * 24 * HOUR, groups: { food: 1, hygiene: 0, nonfood: 0 },
      items: [FEEDS.aziza.parseItem({ sku: '80000001', name: 'Lait demi écrémé UHT', marque: 'FERMETTE', price: 1.3, plus: '1L', oc_debut: '2026-12-16 00:00:00', oc_fin: '2026-12-22 00:00:00' }, { id: '7000', from: '2026-12-16', to: '2026-12-22' }, NOW - 3 * 24 * HOUR)] }
  });
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(feedRecords('aziza').length, 0);
  assert.equal(PF.stateFor(milk.id).aziza.result, 'not-found');
  assert.equal(PF.searchCatalogue('lait', { now: NOW }).filter((r) => r.feed === 'aziza').length, 0, 'last week\'s articles are not offered either');
});

test('Aziza: an empty catalogue is a normal "no Aziza price this week"', async () => {
  const over = {};
  over['~&category_ids=5'] = () => reply(200, empty);
  await phone(retailers(Object.assign(over, { '~oc_debut=': () => reply(200, empty) })));
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(feedRecords('aziza').length, 0);
  const st = PF.stateFor(milk.id).aziza;
  assert.equal(st.result, 'not-found'); assert.match(st.note, /empty/);
  const weeks = () => callsTo('btoc.azizacdn.com').filter((c) => /oc_debut=/.test(c.url)).length;
  const n = weeks();
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + HOUR });
  assert.equal(weeks(), n, 'an empty catalogue is not asked again at every check');
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 7 * HOUR });
  assert.equal(weeks(), n + 6, 'asked again after 6 hours (this week and next)');
});

test('Aziza: a failed read of the articles waits an hour, and no old price is shown meanwhile', async () => {
  await phone(retailers({ '~oc_debut=2026-12-23': () => null }));
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(PF.stateFor(milk.id).aziza.result, 'error');
  const weeks = () => callsTo('btoc.azizacdn.com').filter((c) => /oc_debut=2026-12-23/.test(c.url)).length;
  const n = weeks();
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 20 * 60000 });
  assert.equal(weeks(), n);
  net.handler = retailers();
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 2 * HOUR });
  assert.equal(weeks(), n + 3);
  assert.equal(PF.stateFor(milk.id).aziza.result, 'ok');
  assert.equal(feedRecords('aziza', milk.id).length, 1);
});

test('Aziza: a malformed answer is an error, not a price', async () => {
  await phone(retailers({ '~getProducts?category_ids=695': () => reply(200, '{"items": [') }));
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(feedRecords('aziza').length, 0);
  assert.equal(PF.stateFor(milk.id).aziza.result, 'error');
  assert.equal(S.meta('feedCache.aziza').listError, 'bad_json');
});

test('Aziza stores: test records and points outside Tunisia are dropped; the list is kept a week', async () => {
  await phone();
  const list = await PF.branchesFrom('aziza', { now: NOW });
  assert.deepEqual(list.map((b) => b.name), ['Aziza Centre - Rue Exemple', 'Aziza Testour - Route Exemple'], 'a real "Testour" store stays');
  assert.deepEqual([list[0].id, list[0].lat, list[0].lng, list[0].source, list[0].retailer, list[0].ref], ['aziza_1001', 36.8001, 10.1801, 'aziza', 'aziza', '1']);
  assert.equal(callsTo('btoc.azizacdn.com').length, 1);
  assert.ok(!/token=/.test(callsTo('btoc.azizacdn.com')[0].url), 'no token needed (second audit)');
  await PF.branchesFrom('aziza', { now: NOW + 3 * 24 * HOUR });
  assert.equal(callsTo('btoc.azizacdn.com').length, 1, 'from the cache');
  // TS.branches keeps its own copy (branchCache.aziza): rewriting it never makes this list look fresh
  S.setMeta('branchCache.aziza', { fetchedAt: NOW + 7 * 24 * HOUR, list: list });
  await PF.branchesFrom('aziza', { now: NOW + 8 * 24 * HOUR });
  assert.equal(callsTo('btoc.azizacdn.com').length, 2, 'read again after a week');
  await PF.branchesFrom('aziza', { now: NOW + 8 * 24 * HOUR + 30 * 60000, force: true });
  assert.equal(callsTo('btoc.azizacdn.com').length, 2, 'forced, but read 30 minutes ago');
  await PF.branchesFrom('aziza', { now: NOW + 8 * 24 * HOUR + 2 * HOUR, force: true });
  assert.equal(callsTo('btoc.azizacdn.com').length, 3);
  assert.deepEqual(await PF.branchesFrom('monoprix', { now: NOW }), [], 'no list for a retailer without one');
});

// ---------- MG ----------
test('MG: indicative website prices are written as "online", never official or promotional', async () => {
  await phone();
  only('mg');
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const recs = feedRecords('mg', oil.id);
  assert.deepEqual(recs.map((r) => r.title).sort(), ["Huile d'olive extra vierge 1L KOLLYOUM", "Huile de maïs 3,8L mg j'aime"]);
  const corn = recs.filter((r) => r.sku === '101')[0];
  assert.deepEqual([corn.source, corn.indicative, corn.promo, corn.sellerId, corn.price], ['online', true, null, 'mg', 19.99]);
  assert.equal(corn.brand, "MG J'aime"); assert.equal(corn.variant, 'Huile de maïs');
  assert.deepEqual([corn.packQty, corn.packUnit], [3.8, 'l']);
  assert.equal(corn.url, 'https://mg.tn/12-huiles/101-huile-de-mais-38l-mg-j-aime.html');
  assert.equal(corn.validFrom, undefined); assert.equal(corn.regularPrice, undefined);
  // the site's own search call, through the phone app, with the named POST rule
  const c = callsTo('mg.tn');
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].via, c[0].method, c[0].source, c[0].body], ['native', 'POST', 'mg-search', 's=huile&resultsPerPage=10&ajax=true']);
  // within 24 h the same product is not searched again (a "Check now" waits 10 minutes)
  await PF.checkProduct(oil.id, { reason: 'picked', now: NOW + HOUR });
  await PF.checkProduct(oil.id, { reason: 'manual', now: NOW + 5 * 60000 });
  assert.equal(callsTo('mg.tn').length, 1);
  await PF.checkProduct(oil.id, { reason: 'manual', now: NOW + 20 * 60000 });
  assert.equal(callsTo('mg.tn').length, 2);
});

test('MG: an article listed twice at different prices is never attached alone; a pick attaches it', async () => {
  await phone();
  only('mg');
  const tuna = product('Thon');
  await PF.checkProduct(tuna.id, { reason: 'added', now: NOW });
  assert.equal(feedRecords('mg', tuna.id).length, 0);
  assert.equal(PF.stateFor(tuna.id).mg.result, 'ambiguous');
  await PF.checkProduct(tuna.id, { reason: 'picked', pick: { feed: 'mg', sku: '103' }, now: NOW + 60000 });
  assert.deepEqual(feedRecords('mg', tuna.id).map((r) => [r.sku, r.price]), [['103', 4.5]]);
});

test('MG: a Cloudflare page is "blocked" and the browser preview says "native-only"', async () => {
  await phone(retailers({ 'https://mg.tn/recherche': () => reply(403, fixture('cloudflare-403.html')) }));
  only('mg');
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  assert.equal(PF.stateFor(oil.id).mg.result, 'blocked');
  assert.equal(feedRecords('mg').length, 0);
  // without the phone app (browser preview): nothing is sent
  globalThis.TuniSmartNative = undefined;
  try {
    const p2 = product('Huile de maïs');
    const before = net.calls.length;
    const s = await PF.checkProduct(p2.id, { reason: 'added', now: NOW });
    assert.equal(net.calls.length, before);
    assert.equal(PF.stateFor(p2.id).mg.result, 'native-only');
    assert.deepEqual(s.failed, [{ feed: 'mg', result: 'native-only' }]);
  } finally { globalThis.TuniSmartNative = phoneApp; }
});

test('MG: malformed JSON is an error', async () => {
  await phone(retailers({ 'https://mg.tn/recherche': () => reply(200, 'not json at all') }));
  only('mg');
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  assert.equal(PF.stateFor(oil.id).mg.result, 'error');
});

test('MG stores: degrees-minutes-seconds positions with irregular spaces; the list dates from 2023', async () => {
  await phone();
  assert.deepEqual(FEEDS.mg.parseDms('36°48\'10.00"N  10°10\'20.00"E'), { lat: 36.802778, lng: 10.172222 });
  assert.deepEqual(FEEDS.mg.parseDms('35°49\'30.5"N  9° 4\'48.72"E '), { lat: 35.825139, lng: 9.0802 });
  assert.deepEqual(FEEDS.mg.parseDms('34°25\'1.14"  N 10°1\'2.0"E'), { lat: 34.416983, lng: 10.017222 });
  assert.equal(FEEDS.mg.parseDms(''), null);
  const list = await PF.branchesFrom('mg', { now: NOW });
  assert.deepEqual(list.map((b) => b.name), ['MG City Exemple Nord', 'MG Proxi Exemple Centre', 'MG Maxi Exemple Sud']);
  assert.deepEqual([list[0].id, list[0].format, list[0].hours, list[0].source], ['mg_1', 'MG CITY', null, 'mg']);
  assert.equal(callsTo('mg.tn')[0].via, 'native');
  assert.equal(PF.branchInfo('mg').asOf, '2023');
});

// ---------- Carrefour ----------
test('Carrefour: product prices are refused by its firewall — state "blocked", nothing asked; current flyers listed', async () => {
  await phone();
  only('carrefour', 'aziza');
  const milk = product('Lait');
  const s = await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(PF.stateFor(milk.id).carrefour.result, 'blocked');
  assert.ok(s.blocked.indexOf('carrefour') !== -1 && s.blocked.indexOf('monoprix') !== -1);
  assert.equal(feedRecords('carrefour').length, 0);
  assert.equal(callsTo('www.carrefour.tn').length, 0, 'a product check sends nothing to Carrefour');
  // the quiet pass reads the flyer list (the site's own query), never a product search
  await PF.pass('start', { now: NOW });
  assert.equal(callsTo('www.carrefour.tn').length, 1);
  assert.equal(feedRecords('carrefour').length, 0);
  const fl = PF.flyers({ now: NOW });
  const carrefour = fl.filter((f) => f.retailer === 'carrefour');
  assert.deepEqual(carrefour.map((f) => [f.title, f.validFrom, f.validTo]), [['Catalogue Exemple - Fin d\'année', '2026-12-16', '2026-12-31'], ['Catalogue Exemple Express', '2026-12-20', '2027-01-02']]);
  assert.ok(carrefour.every((f) => /^https:\/\/view\.publitas\.com\//.test(f.url)));
  assert.ok(fl.some((f) => f.retailer === 'aziza' && f.validFrom === WEEK && f.url === 'https://www.aziza.tn/catalogues-pdf'));
  // byte for byte the request the site's own page sends (audit queries-v2, served 200)
  assert.equal(callsTo('www.carrefour.tn')[0].url, 'https://www.carrefour.tn/graphql?query=query+CatalogList%28%24enseigne%3AString%29%7BcatalogList%28enseigne%3A%24enseigne%29%7Bcat_image+catalog_url+catalogue_id+from_date_cat+image_alt+image_url+is_new+online_start_date+online_to_date+store_type+title+to_date_cat+__typename%7D%7D&operationName=CatalogList&variables=%7B%22enseigne%22%3Anull%7D');
  assert.equal(callsTo('www.carrefour.tn')[0].via, 'native');
});

test('Carrefour: a firewall page on the flyer list is recognised and not retried around', async () => {
  await phone(retailers({ ['~https://www.carrefour.tn/graphql']: () => reply(403, fixture('carrefour-waf-403.html')) }));
  only('carrefour');
  const r = await NET.request(FEEDS.carrefour.flyersUrl, { accept: 'json' });
  assert.equal(r.status, 403); assert.equal(NET.blockedBy(r), 'waf');
  product('Lait');
  await PF.pass('start', { now: NOW });
  await PF.pass('resume', { now: NOW + 7 * HOUR });
  assert.equal(callsTo('www.carrefour.tn').length, 2, 'the test request plus one refresh: a refusal waits a day');
  assert.equal(S.meta('feedCache.carrefour').flyersError, 'blocked');
  assert.equal(PF.flyers({ now: NOW }).filter((f) => f.retailer === 'carrefour').length, 0);
  await PF.pass('resume', { now: NOW + 25 * HOUR });
  assert.equal(callsTo('www.carrefour.tn').length, 3, 'asked again the next day, the same way');
  // the household removed Carrefour from its shops: its flyers are not read any more
  S.remove('sellers', 'carrefour');
  await PF.pass('resume', { now: NOW + 50 * HOUR });
  assert.equal(callsTo('www.carrefour.tn').length, 3);
});

test('Carrefour stores: coordinates, indicative hours, no point outside Tunisia', async () => {
  await phone();
  const list = await PF.branchesFrom('carrefour', { now: NOW });
  assert.deepEqual(list.map((b) => b.name), ['Carrefour Market Exemple', 'Carrefour Express Exemple']);
  assert.deepEqual([list[0].id, list[0].lat, list[0].lng, list[0].hours, list[0].address], ['carrefour_501', 36.8103, 10.1902, '08:00–21:00 · Ouvert 7j/7', 'Rue Exemple 12, 1000 Ville A']);
  assert.equal(callsTo('www.carrefour.tn')[0].url, 'https://www.carrefour.tn/graphql?query=query%7BourStoresList%7Btype+starting_hour+closing_hour+format+working_hours+available_for_delivery+governorate+longtitude+available_for_VPC+store_id+ourstores_id+lattitude+vll_code+city+address+post_code+store_name+__typename%7D%7D&variables=%7B%7D');
});

// ---------- Open Prices ----------
test('Open Prices: community prices by barcode, with their own date, shop and proof; unlikely ones left out', async () => {
  await phone();
  only('openprices');
  const milk = product('Lait', { barcode: '6190000000017', packQty: 1, packUnit: 'l' });
  S.put('prices', { productId: milk.id, sellerId: 'carrefour', brand: 'FERMETTE', variant: '', price: 1.5, packQty: 1, packUnit: 'l', date: '2026-12-20', source: 'verified', promo: null, createdAt: NOW });
  const s = await PF.checkProduct(milk.id, { reason: 'manual', now: NOW });
  const recs = feedRecords('openprices', milk.id);
  assert.equal(recs.length, 1, 'Géant (no such shop here), 540 TND (a typing error) and EUR prices are left out');
  const r = recs[0];
  assert.deepEqual([r.source, r.sellerId, r.price, r.date, r.sku], ['community', 'aziza', 1.5, '2025-08-22', '5001']);
  assert.deepEqual([r.packQty, r.packUnit], [1000, 'ml']);
  assert.match(r.note, /Open Prices \(ODbL\)/); assert.match(r.note, /Aziza Exemple/); assert.match(r.note, /price tag/);
  assert.equal(r.url, 'https://prices.openfoodfacts.org/products/6190000000017');
  const st = PF.stateFor(milk.id).openprices;
  assert.equal(st.result, 'ok'); assert.match(st.note, /Géant Exemple/); assert.match(st.note, /1 unlikely price/);
  assert.equal(s.shops, 0, 'an old community price is not a shop\'s current price');
  const c = callsTo('prices.openfoodfacts.org');
  assert.equal(c.length, 1);
  assert.equal(c[0].url, 'https://prices.openfoodfacts.org/api/v1/prices?product_code=6190000000017&currency=TND&order_by=-date&size=20');
  assert.equal(c[0].credentials, 'omit');
  // a re-check refreshes the record's check time, never its date (the price was seen in 2025)
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 30 * HOUR });
  const again = S.get('prices', r.id);
  assert.equal(again.date, '2025-08-22'); assert.equal(again.checkedAt, new Date(NOW + 30 * HOUR).toISOString());
});

test('Open Prices: the EAN of a matched Aziza article is used when the product has none', async () => {
  await phone();
  only('aziza', 'openprices');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(callsTo('prices.openfoodfacts.org').length, 1);
  assert.equal(feedRecords('openprices', milk.id).length, 1);
});

// ---------- pricefeed rules ----------
test('Pacing: one pace per retailer on both paths (Aziza 1 s, MG 3 s, Open Prices 2 s)', async () => {
  await phone();
  const milk = product('Lait', { barcode: '6190000000017' });
  const oil = product('Huile');
  const tuna = product('Thon');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  await PF.checkProduct(tuna.id, { reason: 'added', now: NOW });
  function gaps(host) { const t = callsTo(host).map((c) => c.t); return t.slice(1).map((x, i) => x - t[i]); }
  assert.ok(callsTo('btoc.azizacdn.com').length >= 7);
  assert.ok(gaps('btoc.azizacdn.com').every((g) => g >= 1000), 'Aziza ' + gaps('btoc.azizacdn.com'));
  assert.equal(callsTo('mg.tn').length, 3);
  assert.ok(gaps('mg.tn').every((g) => g >= 3000), 'MG ' + gaps('mg.tn'));
  assert.ok(gaps('prices.openfoodfacts.org').every((g) => g >= 2000));
});

test('Background pass: list items and watched products, catalogue feeds only, at most 20 requests, every 12 h', async () => {
  await phone();
  const milk = product('Lait');
  const oil = product('Huile');
  const water = product('Eau', { watchPromos: true }, false);
  const off = product('Biscuits fourrés', {}, false); // neither on a list nor watched
  const r1 = await PF.pass('start', { now: NOW });
  assert.ok(r1.requests <= 20, String(r1.requests));
  assert.equal(feedRecords('aziza', milk.id).length, 1);
  assert.equal(feedRecords('aziza', oil.id).length, 1);
  assert.equal(feedRecords('aziza', water.id).length, 1, 'watched for promotions');
  assert.equal(feedRecords('aziza', off.id).length, 0);
  assert.equal(callsTo('mg.tn').length + callsTo('prices.openfoodfacts.org').length, 0, 'searches only on user actions');
  assert.ok(callsTo('www.carrefour.tn').length <= 1, 'the flyer list at most');
  const n = net.calls.length;
  const r2 = await PF.pass('resume', { now: NOW + HOUR });
  assert.equal(net.calls.length, n, 'nothing is stale after an hour');
  assert.equal(r2.requests, 0);
  const r3 = await PF.pass('resume', { now: NOW + 13 * HOUR });
  assert.equal(r3.requests, 1, 'the catalogue list only: the articles are read once per catalogue');
  // the request cap holds whatever the list
  await phone();
  ['Lait', 'Huile', 'Eau', 'Café', 'Biscuits fourrés', 'Glace', 'Dentifrice', 'Déodorant'].forEach((x) => product(x));
  const r4 = await PF.pass('start', { now: NOW, budget: 9 });
  assert.equal(r4.requests, 9);
  assert.equal(PF.PASS_MAX_REQUESTS, 20);
});

test('Stable ids: a re-check refreshes only checkedAt/date (keepStamp); a new price is a new record; two phones agree', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const r1 = copy(feedRecords('aziza', milk.id)[0]);
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 20 * 60000 });
  assert.equal(S.get('prices', r1.id).checkedAt, r1.checkedAt, 'not rewritten within the hour');
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 2 * HOUR });
  const r2 = S.get('prices', r1.id);
  assert.equal(r2.updatedAt, r1.updatedAt, 'keepStamp: the change time stays');
  assert.equal(r2.checkedAt, new Date(NOW + 2 * HOUR).toISOString());
  assert.equal(r2.price, 1.45);
  assert.equal(feedRecords('aziza', milk.id).length, 1);
  // the price changes in the catalogue: a new record, the old one stays as history
  const changed = JSON.parse(fixture('aziza-week-food.json'));
  changed.items[0].price = 1.4;
  await phone(retailers({ ['~category_ids=515']: (call) => (/oc_debut=2026-12-23/.test(call.url) ? reply(200, changed) : reply(200, empty)) }));
  only('aziza');
  S.put('products', Object.assign({}, milk, { updatedAt: undefined }));
  S.put('prices', r1);
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 3 * HOUR });
  assert.deepEqual(feedRecords('aziza', milk.id).map((r) => r.price).sort(), [1.4, 1.45]);
  // a second phone of the household (same product id) finds the same price: the same record id
  await phone();
  only('aziza');
  S.put('products', Object.assign({}, milk, { updatedAt: undefined }));
  S.put('listItems', { listId: 'list_home', productId: milk.id, name: 'Lait', qty: 1, unit: 'unit', done: false });
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW + 5 * HOUR });
  assert.deepEqual(feedRecords('aziza', milk.id).map((r) => r.id), [r1.id]);
});

test('A record the household deleted is never put back; a removed shop is not checked', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const id = feedRecords('aziza', milk.id)[0].id;
  S.remove('prices', id);
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 2 * HOUR });
  assert.equal(S.get('prices', id), null);
  assert.equal(S.raw('prices', id).deleted, true);
  S.remove('sellers', 'aziza');
  const n = net.calls.length;
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 4 * HOUR });
  assert.equal(net.calls.length, n);
  assert.deepEqual([PF.stateFor(milk.id).aziza.result, PF.stateFor(milk.id).aziza.note], ['off', 'Shop removed from your shops']);
  assert.equal(S.raw('sellers', 'aziza').deleted, true, 'not created again');
});

test('A missing chain seller is created with its fixed id, as starter data', async () => {
  await S.reset();
  PF._reset(); NET._reset({ now: () => clock.t, sleep: (ms) => { clock.t += ms; return Promise.resolve(); } });
  net.calls = []; net.handler = retailers();
  S.put('household', { id: 'main', name: 'Home' });
  S.setMeta('seededAt', NOW - 1000);
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const az = S.get('sellers', 'aziza');
  assert.deepEqual([az.id, az.name, az.type, az.updatedAt], ['aziza', 'Aziza', 'supermarket', NOW - 1000]);
  assert.equal(feedRecords('aziza', milk.id).length, 1);
});

test('One check, one batch: the records and states arrive in a single store change (one render)', async () => {
  await phone();
  const milk = product('Lait', { barcode: '6190000000017' });
  await S.flush();
  let emits = 0;
  const off = S.on(() => { emits++; });
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  await Promise.resolve(); await Promise.resolve();
  off();
  assert.equal(emits, 1);
  assert.ok(feedRecords('aziza', milk.id).length === 1 && feedRecords('openprices', milk.id).length === 1);
});

test('Offline: nothing is sent, every source says so', async () => {
  await phone();
  const milk = product('Lait', { barcode: '6190000000017' });
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true, writable: true });
  try {
    const s = await PF.checkProduct(milk.id, { reason: 'manual', now: NOW });
    assert.equal(net.calls.length, 0);
    const st = PF.stateFor(milk.id);
    assert.deepEqual([st.aziza.result, st.mg.result, st.openprices.result, st.carrefour.result], ['offline', 'offline', 'offline', 'blocked']);
    assert.equal(s.failed.length, 3);
    const r = await NET.request('https://btoc.azizacdn.com/backend/public/api/aziza/Magasins');
    assert.deepEqual([r.ok, r.error], [false, 'offline']);
    assert.equal(net.calls.length, 0);
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc); else delete globalThis.navigator;
  }
});

test('Quiet by design: kick() does nothing in Node; a feed turned off is not asked', async () => {
  await phone();
  assert.equal(NET.online(), false);
  assert.equal(PF.kick('start'), false);
  assert.equal(PF.kick('online'), false);
  assert.equal(net.calls.length, 0);
  ['aziza', 'mg', 'carrefour', 'openprices'].forEach((f) => assert.equal(PF.enabled(f), true, f + ' on by default'));
  PF.setEnabled('mg', false);
  assert.deepEqual(S.meta('feedsOff'), { mg: true });
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  assert.equal(callsTo('mg.tn').length, 0);
  assert.equal(PF.stateFor(oil.id).mg.result, 'off');
  PF.setEnabled('mg', true);
  assert.deepEqual(S.meta('feedsOff'), {});
});

test('Autocomplete source: searchCatalogue reads the caches only, with each row\'s status', async () => {
  await phone();
  only('aziza', 'mg');
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const n = net.calls.length;
  const rows = PF.searchCatalogue('lai', { now: NOW });
  assert.equal(net.calls.length, n, 'never a request per keystroke');
  const titles = rows.map((r) => r.title);
  assert.ok(titles.indexOf('Lait demi écrémé UHT') !== -1);
  rows.forEach((r) => { assert.equal(typeof r.statusKind, 'string'); assert.equal(typeof r.statusLabel, 'string'); });
  const next = rows.filter((r) => r.validFrom === NEXT)[0];
  assert.deepEqual([next.statusKind, next.upcoming], ['upcoming', true]);
  const mgRows = PF.searchCatalogue('huile mais', { now: NOW });
  assert.deepEqual(mgRows.map((r) => [r.feed, r.sku]), [['mg', '101']]);
  assert.equal(mgRows[0].indicative, true);
  assert.deepEqual(PF.searchCatalogue('', { now: NOW }), []);
});

test('Sources: one honest entry per retailer', () => {
  const list = TS.sources.list();
  const by = {};
  list.forEach((r) => { by[r.id] = r; });
  assert.deepEqual(list.map((r) => r.id), ['aziza', 'carrefour', 'mg', 'monoprix', 'benyaghlane', 'geant', 'openprices']);
  assert.deepEqual(TS.sources.retailers().map((r) => r.id), ['aziza', 'carrefour', 'mg', 'monoprix', 'benyaghlane', 'geant']);
  assert.deepEqual([by.openprices.community, by.openprices.prices, by.openprices.feed, by.openprices.branches], [true, 'community', 'openprices', 'none'], 'the community source comes last, switchable like a feed');
  assert.ok(!TS.sources.retailers().some((r) => r.community));
  assert.deepEqual([by.aziza.prices, by.aziza.promos, by.aziza.branches, by.aziza.feed], ['auto', 'auto', 'retailer', 'aziza']);
  assert.deepEqual([by.carrefour.prices, by.carrefour.promos, by.carrefour.branches], ['none', 'flyer', 'retailer']);
  assert.match(by.carrefour.note, /terms forbid systematic extraction/);
  assert.deepEqual([by.mg.prices, by.mg.promos], ['indicative', 'flyer']);
  assert.deepEqual([by.monoprix.prices, by.monoprix.feed, by.monoprix.branches], ['none', null, 'osm']);
  assert.equal(by.monoprix.note, 'Monoprix’s website blocks automated reading — add a price you saw');
  // Ben Yaghlane (28/12): the promotions of its online shop only — website prices, indicative, no dates
  assert.deepEqual([by.benyaghlane.prices, by.benyaghlane.promos, by.benyaghlane.feed, by.benyaghlane.branches], ['indicative', 'online', 'benyaghlane', 'osm']);
  assert.equal(by.geant.prices, 'none');
  assert.match(by.geant.note, /terms/); assert.match(by.benyaghlane.note, /online shop.*no dates.*indicative/);
  list.push({ id: 'x' }); list[0].prices = 'changed';
  assert.equal(TS.sources.list().length, 7); assert.equal(TS.sources.get('aziza').prices, 'auto', 'copies');
  assert.equal(TS.sources.retailerOf('aziza'), 'aziza'); assert.equal(TS.sources.retailerOf('openprices'), '');
  assert.equal(TS.sources.community().id, 'openprices');
  TS.sources.list().forEach((r) => assert.ok(r.note && r.name, r.id));
  // the chain ids are the starter sellers' ids
  ['aziza', 'carrefour', 'mg', 'monoprix', 'benyaghlane'].forEach((id) => assert.ok(TS.catalog.DEFAULT_SELLERS.some((s) => s.id === id)));
});

// ---------- review (independent check of the track) ----------
const FOOD = FEEDS.aziza.GROUPS.filter((g) => g.id === 'food')[0].ids;
const FOOD_WEEK = '~oc_debut=' + WEEK + '&oc_fin=' + WEEK_END + '&category_ids=' + FOOD + '&offset=0';
/** A synthetic food week of Aziza articles (invented names and prices). */
function azizaWeek(items) {
  return reply(200, { items: items.map((x) => Object.assign({ oc_debut: WEEK + ' 00:00:00', oc_fin: WEEK_END + ' 00:00:00', type: 'simple', promo: '', marque: 'EXEMPLE' }, x)),
    paging: { current_page: 1, per_page: 17175, total: items.length, last_page: 1 } });
}
/** The statuses of track A2b's prices.js for website prices (design §2.2 row 6: kind 'online', not current). */
function withA2bStatuses(fn) {
  const P = TS.prices, real = P.status;
  P.status = function (rec) {
    if (rec.source === 'online' || rec.indicative) return { kind: 'online', current: false, weight: 0.5, label: 'Website price · indicative · checked today 10:00' };
    return real.apply(this, arguments);
  };
  return Promise.resolve().then(fn).finally(() => { P.status = real; });
}

test('Review: website prices count in the summary with A2b\'s statuses ("online", not current) — and the best says "indicative"', async () => {
  await phone();
  only('mg');
  const oil = product('Huile');
  await withA2bStatuses(async () => {
    const s = await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
    assert.equal(feedRecords('mg', oil.id).length, 2);
    assert.equal(s.shops, 1, 'not "no price found": MG shows one on its website today');
    assert.equal(s.promos, 0);
    assert.deepEqual([s.best.sellerId, s.best.price], ['mg', 19.99], 'the lower price per litre');
    assert.match(s.best.statusLabel, /indicative/);
  });
});

test('Review: the best price is a current shop price before a website one, and never a price per pack against one per litre', async () => {
  await phone();
  only('aziza', 'mg');
  const oil = product('Huile');
  await withA2bStatuses(async () => {
    const s = await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
    assert.equal(s.shops, 2);
    assert.deepEqual([s.best.sellerId, s.best.price], ['aziza', 9.9], 'the catalogue price, though MG\'s indicative one is lower per litre');
  });
  await phone(retailers({ [FOOD_WEEK]: () => azizaWeek([
    { sku: '93000001', name: 'Huile de tournesol', price: 9.9, plus: '1,8L' },
    { sku: '93000002', name: 'Huile de friture', price: 3, plus: null }]) }));
  only('aziza');
  const oil2 = product('Huile');
  const s2 = await PF.checkProduct(oil2.id, { reason: 'added', now: NOW });
  assert.equal(feedRecords('aziza', oil2.id).length, 2);
  assert.deepEqual([s2.best.price, s2.best.unitLabel], [9.9, '5.500 DT/L'], 'a pack of unknown size is not "cheaper" than 5.500 DT/L');
});

test('Review: the article the household picked is written for its product, even when the words do not match', async () => {
  await phone();
  only('aziza');
  const moka = product('Moka');
  await PF.checkProduct(moka.id, { reason: 'added', now: NOW });
  assert.equal(feedRecords('aziza', moka.id).length, 0, 'other words: never attached alone');
  const s = await PF.checkProduct(moka.id, { reason: 'picked', pick: { feed: 'aziza', sku: '90000012' }, now: NOW + 60000 });
  assert.deepEqual(feedRecords('aziza', moka.id).map((r) => [r.sku, r.price]), [['90000012', 8.75]]);
  assert.equal(s.shops, 1);
  // a picked offer that has not started is still not a price of today (D4)
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'picked', pick: { feed: 'aziza', sku: '90000020' }, now: NOW });
  assert.deepEqual(feedRecords('aziza', milk.id).map((r) => r.sku), ['90000001']);
  // a pick at another shop attaches nothing here
  const tea = product('Infusion');
  await PF.checkProduct(tea.id, { reason: 'picked', pick: { feed: 'mg', sku: '90000012' }, now: NOW });
  assert.equal(feedRecords('aziza', tea.id).length, 0);
});

test('Review: the picked article is never the one cut by the five-records limit', async () => {
  const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((x, i) => ({ sku: '9400000' + (i + 1), name: 'Lait demi écrémé UHT ' + x, price: 1.41 + i / 100, plus: '1L' }));
  await phone(retailers({ [FOOD_WEEK]: () => azizaWeek(many) }));
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'picked', pick: { feed: 'aziza', sku: '94000007' }, now: NOW });
  const skus = feedRecords('aziza', milk.id).map((r) => r.sku);
  assert.equal(skus.length, 5);
  assert.ok(skus.indexOf('94000007') !== -1, skus.join(','));
});

test('Review: upcomingFor is remembered between renders, and computed again when a product, a feed cache or a switch changes', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const C = TS.catalog, real = C.classify;
  let calls = 0;
  C.classify = function () { calls++; return real.apply(this, arguments); };
  try {
    const a = PF.upcomingFor([milk.id], { now: NOW });
    assert.deepEqual(a.map((r) => [r.sku, r.price]), [['90000020', 1.39]]);
    const n = calls;
    const b = PF.upcomingFor([milk.id], { now: NOW + 60000 });
    assert.equal(calls, n, 'the next render does no matching');
    assert.deepEqual(b, a);
    b[0].price = 0;
    assert.equal(PF.upcomingFor([milk.id], { now: NOW })[0].price, 1.39, 'each caller gets its own rows');
    S.patch('products', milk.id, { aliases: ['Milk'] });
    assert.equal(PF.upcomingFor([milk.id], { now: NOW }).length, 1);
    assert.ok(calls > n, 'a changed product is matched again');
    PF.setEnabled('aziza', false);
    assert.deepEqual(PF.upcomingFor([milk.id], { now: NOW }), [], 'a feed turned off');
    PF.setEnabled('aziza', true);
    assert.equal(PF.upcomingFor([milk.id], { now: NOW }).length, 1);
    assert.deepEqual(PF.upcomingFor([], { now: NOW }), []);
  } finally { C.classify = real; }
});

test('Review: on the first day of the next Aziza week its cached articles are current — before the list is read again, or offline', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const WED = new Date(2026, 11, 30, 9, 0, 0).getTime();
  const rows = PF.searchCatalogue('lait', { now: WED }).filter((r) => r.feed === 'aziza');
  assert.deepEqual(rows.map((r) => [r.sku, r.price, r.statusKind === 'upcoming']), [['90000020', 1.39, false]]);
  assert.deepEqual(PF.flyers({ now: WED }).filter((f) => f.retailer === 'aziza').map((f) => [f.validFrom, f.validTo]), [[NEXT, NEXT_END]]);
  assert.deepEqual(PF.upcomingFor([milk.id], { now: WED }), [], 'no longer "coming soon"');
  const before = callsTo('btoc.azizacdn.com').length;
  await PF.checkProduct(milk.id, { reason: 'manual', now: WED });
  assert.ok(callsTo('btoc.azizacdn.com').slice(before).some((c) => /category_ids=695&no_cache=/.test(c.url)), 'the list is read again all the same');
  assert.deepEqual(feedRecords('aziza', milk.id).filter((r) => r.validFrom === NEXT).map((r) => [r.sku, r.price]), [['90000020', 1.39]]);
});

test('Review: Open Prices shop names — MG and Aziza written in Arabic are found; a starter shop named after its trade is never "the same name"', async () => {
  await phone();
  const sellerOf = (shop, brand) => FEEDS.openprices.sellerFor({ shop, shopBrand: brand || '' }, S.all('sellers'));
  assert.equal(sellerOf('المغازة العامة'), 'mg', 'most Tunisian prices there are at this MG (audit)');
  assert.equal(sellerOf('مغازة العامة سوسة'), 'mg');
  assert.equal(sellerOf('Magazin Général - MG Maxi'), 'mg');
  assert.equal(sellerOf('عزيزة'), 'aziza');
  assert.equal(sellerOf('Aziza Exemple', 'Aziza'), 'aziza');
  assert.equal(sellerOf('Droguerie Exemple'), '', 'not the household\'s own droguerie');
  assert.equal(sellerOf('Crèmerie du Centre'), '');
  assert.equal(sellerOf('Butcher'), '');
  S.put('sellers', { id: 'u_epicerie', name: 'Epicerie Exemple', type: 'local' });
  assert.equal(sellerOf('Épicerie Exemple'), 'u_epicerie', 'a shop the household added, by its name');
});

test('Review: in Node nothing runs, even when a test fakes `document` (app-map 4.0 point 8)', async () => {
  await phone();
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const was = globalThis.document;
  globalThis.document = { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  try {
    assert.equal(NET.online(), false);
    assert.equal(PF.kick('start'), false, 'no pass scheduled, no timer left running');
  } finally { if (had) globalThis.document = was; else delete globalThis.document; }
  assert.equal(net.calls.length, 0);
});

test('Review: a website price from the 24-hour search cache keeps the time MG was really read — never "checked now"', async () => {
  await phone();
  only('mg');
  const oil = product('Huile');
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const corn = () => feedRecords('mg', oil.id).filter((r) => r.sku === '101')[0];
  assert.equal(corn().checkedAt, new Date(NOW).toISOString());
  await PF.checkProduct(oil.id, { reason: 'picked', now: NOW + 5 * HOUR });
  assert.equal(callsTo('mg.tn').length, 1, 'from the cache');
  assert.deepEqual([corn().checkedAt, corn().date], [new Date(NOW).toISOString(), '2026-12-26']);
  await PF.checkProduct(oil.id, { reason: 'manual', now: NOW + 6 * HOUR });
  assert.equal(callsTo('mg.tn').length, 2, 'read again on "Check now"');
  assert.equal(corn().checkedAt, new Date(NOW + 6 * HOUR).toISOString());
  // a catalogue price (with its dates) is still re-dated by each check, as before
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 2 * HOUR });
  assert.equal(feedRecords('aziza', milk.id)[0].checkedAt, new Date(NOW + 2 * HOUR).toISOString());
});

test('Review: a long pasted text costs the autocomplete no more than its first words (the first word missing ends an article)', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const U = TS.util, real = U.stem;
  let calls = 0;
  U.stem = function () { calls++; return real.apply(this, arguments); };
  try {
    const long = Array.from({ length: 200 }, (_, i) => 'mot' + i).join(' ');
    assert.deepEqual(PF.searchCatalogue(long, { now: NOW }), []);
    assert.ok(calls < 2000, calls + ' word comparisons for one keystroke');
  } finally { U.stem = real; }
  assert.deepEqual(PF.searchCatalogue('lait demi', { now: NOW }).map((r) => r.sku), ['90000001', '90000020'], 'the same rows and order as before');
});

test('Review: a shop the household removed is not named in the summary as "cannot be read"', async () => {
  await phone();
  only('aziza', 'carrefour');
  const milk = product('Lait');
  const s1 = await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.deepEqual(s1.blocked.slice().sort(), ['carrefour', 'monoprix']);
  S.remove('sellers', 'monoprix');
  S.remove('sellers', 'carrefour');
  const s2 = await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + HOUR });
  assert.deepEqual(s2.blocked, [], 'neither Monoprix nor Carrefour: they are not the household\'s shops any more');
});

test('Review: each store list read is copied, with its read time and its own date, where TS.branches (track B) looks for it', async () => {
  await phone();
  const list = await PF.branchesFrom('mg', { now: NOW });
  assert.ok(list.length > 0);
  const c = S.meta('branchCache.mg');
  assert.deepEqual([c.fetchedAt, c.asOf, c.by, c.list.length], [NOW, '2023', undefined, list.length], 'B keeps a copy it did not write as it is: "list dated 2023", checked when really read');
  assert.deepEqual(PF.branchInfo('mg'), { fetchedAt: NOW, asOf: '2023' });
  // from the cache (MG: 30 days): the copy is not re-dated
  await PF.branchesFrom('mg', { now: NOW + 10 * 24 * HOUR });
  assert.equal(callsTo('mg.tn').length, 1);
  assert.equal(S.meta('branchCache.mg').fetchedAt, NOW);
  await PF.branchesFrom('aziza', { now: NOW });
  assert.deepEqual([S.meta('branchCache.aziza').fetchedAt, S.meta('branchCache.aziza').asOf], [NOW, undefined]);
});

// ---------- after the merge: the rules track A2b and the Add Items toast (A1) rely on ----------
test('after the merge: checkProduct calls done exactly once — with the summary (a failing shop listed in it), or with null when the check itself fails', async () => {
  await phone();
  only('aziza');
  const milk = product('Lait');
  const got = [];
  const s = await PF.checkProduct(milk.id, { reason: 'added', now: NOW }, (x) => got.push(x));
  await new Promise((r) => setImmediate(r));
  assert.equal(got.length, 1);
  assert.equal(got[0], s);
  assert.ok(got[0] && got[0].productId === milk.id);
  // a connector that throws: that shop is listed as failed, done hears once
  const bad = [], warn = console.warn;
  PF.register({ id: 'broken', retailer: 'aziza', transport: 'cors', background: false, lookup: () => { throw new Error('broken connector'); } });
  console.warn = () => {};
  try {
    PF.setEnabled('broken', true);
    await PF.checkProduct(milk.id, { reason: 'manual', now: NOW + 2 * HOUR }, (x) => bad.push(x));
    await new Promise((r) => setImmediate(r));
    assert.equal(bad.length, 1, 'once');
    assert.deepEqual(bad[0].failed, [{ feed: 'broken', result: 'error' }]);
    // the check itself fails (here the store throws while it runs): done hears once, with null, and the queue goes on
    const get = S.get, none = [];
    S.get = function (c, id) { if (c === 'products' && id === milk.id) throw new Error('storage'); return get.apply(S, arguments); };
    try { assert.equal(await PF.checkProduct(milk.id, { reason: 'added', now: NOW + 3 * HOUR }, (x) => none.push(x)), null); } finally { S.get = get; }
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(none, [null]);
  } finally { console.warn = warn; PF.setEnabled('broken', false); }
  const next = [];
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW + 4 * HOUR }, (x) => next.push(x));
  await new Promise((r) => setImmediate(r));
  assert.equal(next.length, 1, 'the queue still runs');
  assert.ok(next[0] && next[0].productId === milk.id);
});
