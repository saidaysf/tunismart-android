// Branch and place tests (TS.branches, TS.geo, and the branch picker / trip settings screens) — run with:  node --test
// Synthetic data only: a made-up home at 35.0 N, 9.0 E and made-up shops around it (no real place, no real store list).
// No network: TS.net is a fake, and any real fetch fails the test.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
let realFetches = 0;
globalThis.fetch = function () { realFetches++; return Promise.reject(new TypeError('no network in tests')); };

TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), writeBatch: () => Promise.resolve(), persist: () => Promise.resolve(false),
  clearAll: () => Promise.resolve(), mode: () => 'memory' };
['data/store.js', 'app/actions.js', 'app/branches.js', 'app/geo.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, branches: BR, trip: T, util: U } = TS;

const close = (a, b, eps, msg) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= (eps === undefined ? 1e-6 : eps), (msg || '') + ` expected ${b}, got ${a}`);
const M_PER_DEG = 6371008.8 * Math.PI / 180;
const at = (northM, eastM) => ({ lat: 35.0 + northM / M_PER_DEG, lon: 9.0 + (eastM || 0) / (M_PER_DEG * Math.cos(35 * Math.PI / 180)) });
const pt = (northM, eastM) => { const p = at(northM, eastM); return { lat: p.lat, lng: p.lon }; };
const HOME = { lat: 35.0, lng: 9.0 };
const node = (id, tags, p) => Object.assign({ type: 'node', id, tags }, p);
/** An Overpass answer around the synthetic home: one Aziza drawn twice (node + building) and once more 20 m away, … */
const OVERPASS = { elements: [
  node(101, { shop: 'supermarket', name: 'Aziza', brand: 'Aziza', opening_hours: 'Mo-Su 08:00-21:00' }, at(400)),
  { type: 'way', id: 202, center: at(430, 10), tags: { shop: 'supermarket', name: 'Aziza' } },
  node(113, { shop: 'supermarket', name: 'Aziza' }, at(410, 20)),
  node(103, { shop: 'supermarket', name: 'Aziza' }, at(1500)),
  node(104, { shop: 'supermarket', name: 'Carrefour Market', brand: 'Carrefour', 'addr:street': 'Rue Test', 'addr:housenumber': '12' }, at(-800)),
  node(105, { shop: 'butcher', name: 'Boucherie Test' }, at(0, 600)),
  node(106, { shop: 'greengrocer' }, at(0, 700)),
  node(107, { shop: 'supermarket', name: 'مونوبري' }, at(900, 900)),
  node(108, { amenity: 'marketplace', name: 'Souk Test' }, at(-300, -300)),
  node(109, { shop: 'supermarket', name: 'Magasin Général' }, at(2000)),
  node(110, { shop: 'supermarket', name: 'BenYaghlene' }, at(2500)),
  node(111, { shop: 'supermarket', name: 'Gèant' }, at(3000)),
  node(112, { shop: 'butcher', butcher: 'poultry', name: 'Volaille Test' }, at(0, -500)),
  node(114, { shop: 'supermarket', name: 'Carrefour Express' }, at(-800, 30)) // the same brand 30 m away: one shop
] };

const net = { calls: [], online: true, reply: () => ({ ok: true, status: 200, data: OVERPASS }) };
const fakeNet = { online: () => net.online, json: (url, opts) => { net.calls.push({ url, opts }); return Promise.resolve(net.reply(url, opts)); } };

async function fresh(transport) {
  await S.reset();
  BR._reset();
  net.calls = []; net.online = true; net.reply = () => ({ ok: true, status: 200, data: OVERPASS });
  TS.net = fakeNet;
  delete TS.pricefeed;
  S.put('household', { id: 'main', transport: Object.assign({ mode: 'car', fuelL100: 7 }, transport || {}), convenientSellerId: 'carrefour' });
  [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', convenient: true }, { id: 'aziza', name: 'Aziza', type: 'supermarket' },
    { id: 'mg', name: 'MG', type: 'supermarket' }, { id: 'monoprix', name: 'Monoprix', type: 'supermarket' }, { id: 'benyaghlane', name: 'Ben Yaghlane', type: 'supermarket' },
    { id: 'butcher', name: 'Butcher', type: 'butcher' }, { id: 'web', name: 'Web shop', type: 'online' }].forEach((s) => S.put('sellers', s));
}
const seller = (id) => S.get('sellers', id);
async function withShops() { await fresh(); BR.setHome(HOME); await BR.refresh('osm'); }

// ---------------------------------------------------------------- pure helpers
test('Overpass answer → branches: chains from brand/name (Arabic and misspellings too), shop types, hours, nameless shops left out', () => {
  const list = BR.parseOverpass(OVERPASS);
  const by = (name) => list.filter((b) => b.name === name);
  assert.equal(list.length, 10, list.map((b) => b.name).join(', '));
  assert.equal(by('Aziza').length, 2, 'node + building + a node 20 m away are one shop; the one 1.5 km away is another');
  const az = by('Aziza').find((b) => b.ref === 'node/101');
  assert.equal(az.retailer, 'aziza'); assert.equal(az.hours, 'Mo-Su 08:00-21:00'); assert.equal(az.source, 'osm'); assert.equal(az.id, 'osm_n101');
  assert.equal(by('Carrefour Market')[0].retailer, 'carrefour'); assert.equal(by('Carrefour Market')[0].address, '12 Rue Test');
  assert.equal(by('Carrefour Express').length, 0, 'the same brand 30 m away is the same shop');
  assert.equal(by('مونوبري')[0].retailer, 'monoprix');
  assert.equal(by('Magasin Général')[0].retailer, 'mg');
  assert.equal(by('BenYaghlene')[0].retailer, 'benyaghlane');
  assert.equal(by('Gèant')[0].retailer, 'geant');
  assert.deepEqual([by('Boucherie Test')[0].type, by('Volaille Test')[0].type, by('Souk Test')[0].type, by('Boucherie Test')[0].retailer], ['butcher', 'poultry', 'souk', null]);
  assert.equal(list.filter((b) => b.shop === 'greengrocer').length, 0, 'a shop with no name is not listed');
  assert.deepEqual(BR.parseOverpass(null), []); assert.deepEqual(BR.parseOverpass({ elements: [{ type: 'node', id: 1 }] }), []);
});

test('the Overpass query: shops and markets within 6 km of the rounded home, tags and centres only', () => {
  const q = BR.overpassQuery(35.00004, 9.00004);
  assert.match(q, /around:6000,35\.0000,9\.0000/);
  assert.match(q, /\[out:json\]/);
  // Review: two answers, grocery shops first (up to 300) then the other shops and markets (up to 200), so that a dense
  // area's bakeries never push the supermarkets out of the answer.
  const parts = q.split('out tags center qt ');
  assert.equal(parts.length, 3); assert.match(q, /;out tags center qt 300;\(.*\);out tags center qt 200;$/);
  ['supermarket', 'convenience', 'department_store'].forEach((s) => assert.ok(parts[0].indexOf(s) !== -1 && parts[1].indexOf(s) === -1, s + ' asked for first'));
  ['greengrocer', 'butcher', 'bakery', 'spices'].forEach((s) => assert.ok(parts[1].indexOf(s) !== -1 && parts[0].indexOf(s) === -1, s + ' asked for second'));
  assert.ok(parts[1].indexOf('"amenity"="marketplace"') !== -1, 'markets with the other shops');
  ['supermarket', 'convenience', 'greengrocer', 'butcher', 'bakery'].forEach((s) => assert.ok(q.indexOf(s) !== -1, s));
  assert.match(q, /"amenity"="marketplace"/);
  assert.equal(BR.areaKey({ lat: 35.004, lng: 9.0049 }), '35.00,9.00', 'cache areas: about 1 km');
});

test('chainOf and coord: brand tag first, names in French or Arabic; coordinates as numbers, comma decimals or degrees', () => {
  assert.equal(BR.chainOf({ brand: 'Carrefour', name: 'Supermarché du coin' }), 'carrefour');
  assert.equal(BR.chainOf('MG Maxi'), 'mg'); assert.equal(BR.chainOf('Mgarine'), null);
  assert.equal(BR.chainOf('Ben Yaghlane'), 'benyaghlane'); assert.equal(BR.chainOf('عزيزة'), 'aziza');
  assert.equal(BR.chainOf('Boulangerie Test'), null);
  assert.equal(BR.coord('35,5'), 35.5); assert.equal(BR.coord(9.25), 9.25);
  close(BR.coord('35°30\'00"N'), 35.5); close(BR.coord('9°15′E'), 9.25); close(BR.coord('10°30\'S'), -10.5);
  assert.equal(BR.coord('abc'), null); assert.equal(BR.coord(''), null); assert.equal(BR.coord(null), null);
  const n = BR.normBranch({ name: 'Aziza X', latitude: '35,001', longitude: '9.002', ref: 'M 7' }, 'aziza');
  assert.deepEqual([n.retailer, n.lat, n.lng, n.source, n.id], ['aziza', 35.001, 9.002, 'aziza', 'aziza_M-7']);
  assert.equal(BR.normBranch({ name: 'Nowhere' }, 'aziza'), null, 'no place: not a branch');
});

test('dedupe: one record per shop within 80 m of the same brand; the retailer list wins over OSM and keeps OSM details', () => {
  const osm = BR.parseOverpass(OVERPASS).filter((b) => b.retailer === 'aziza');
  const p = pt(402, 1);
  const retailer = BR.normBranch({ id: 'az-1', name: 'Aziza Test Centre', lat: p.lat, lng: p.lng, address: 'Avenue Test', ref: 'M001' }, 'aziza');
  const out = BR.dedupe([retailer].concat(osm));
  assert.equal(out.length, 2);
  const m = out.find((b) => b.id === 'az-1');
  assert.deepEqual([m.name, m.source, m.address, m.hours, m.osmRef], ['Aziza Test Centre', 'aziza', 'Avenue Test', 'Mo-Su 08:00-21:00', 'node/101']);
  const other = BR.normBranch({ name: 'Monoprix', lat: p.lat, lng: p.lng + 0.00005 }, 'osm');
  assert.equal(BR.dedupe([retailer, other]).length, 2, 'two brands next to each other are two shops');
  const far = BR.normBranch({ name: 'Aziza', lat: pt(500).lat, lng: pt(500).lng }, 'osm');
  assert.equal(BR.dedupe([retailer, far]).length, 2, '98 m apart: two branches');
});

// ---------------------------------------------------------------- sources
test('refresh("osm"): one request per tap around the rounded home, cached a week; nothing without home, offline or too soon', async () => {
  await fresh();
  assert.deepEqual(await BR.refresh('osm'), { ok: false, source: 'osm', error: 'no-home' });
  BR.setHome({ lat: 35.00004, lng: 9.00004, source: 'map' });
  const r = await BR.refresh('osm');
  assert.equal(r.ok, true); assert.equal(r.n, 10); assert.equal(net.calls.length, 1);
  const call = net.calls[0];
  assert.equal(call.url, BR.OVERPASS_URL); assert.equal(call.opts.method, 'POST');
  assert.match(decodeURIComponent(call.opts.body), /^data=.*around:6000,35\.0000,9\.0000/);
  assert.equal(S.meta('branchCache.osm').entries['35.00,9.00'].list.length, 10, 'cached by area, locally (meta: not synced)');
  assert.equal((await BR.refresh('osm')).cached, true);
  assert.equal((await BR.refresh('osm', { force: true })).cached, true, '"Find shops" again within 10 minutes: the copy is fresh');
  assert.equal(net.calls.length, 1, 'still one request');
  BR.setHome({ lat: 35.05, lng: 9.0, source: 'map' });
  assert.equal((await BR.refresh('osm')).error, 'too-soon', 'never two Overpass requests within 15 s');
  BR._reset(); net.online = false;
  assert.equal((await BR.refresh('osm')).error, 'offline');
  net.online = true; net.reply = () => ({ ok: false, status: 429, error: 'HTTP 429' });
  assert.deepEqual(await BR.refresh('osm'), { ok: false, source: 'osm', error: 'HTTP 429', status: 429 });
  assert.equal(S.meta('branchCache.osm').entries['35.05,9.00'], undefined, 'a failed answer caches nothing');
  delete TS.net; BR._reset();
  assert.equal((await BR.refresh('osm')).error, 'offline', 'in Node without TS.net: never any network');
  assert.equal(realFetches, 0);
});

test('retailer lists come from TS.pricefeed.branchesFrom when present (guarded), merged with OSM; the retailer record wins', async () => {
  await withShops();
  assert.equal((await BR.refresh('aziza')).error, 'not-available', 'no price connectors: nothing to read');
  const p = pt(402, 1);
  let asked = [];
  TS.pricefeed = { branchesFrom: (src) => { asked.push(src); return Promise.resolve(src === 'aziza' ? [{ id: 'az-1', name: 'Aziza Test Centre', latitude: String(p.lat), longitude: String(p.lng), address: 'Avenue Test', ref: 'M001' }] : []); } };
  const all = await BR.refresh();
  assert.deepEqual(asked.sort(), ['aziza', 'carrefour', 'mg']);
  assert.equal(all.results.find((r) => r.source === 'mg').error, 'empty', 'an empty list keeps what was there');
  const rows = BR.list({ retailer: 'aziza' });
  assert.deepEqual(rows.map((r) => r.name), ['Aziza Test Centre', 'Aziza']);
  assert.equal(rows[0].source, 'aziza'); assert.equal(rows[0].hours, 'Mo-Su 08:00-21:00', 'hours from OSM');
  close(rows[0].distanceKm, T.distanceKm(HOME, p), 1e-4, 'coordinates kept to 6 decimals (10 cm)');
  assert.equal(T.branchOf(seller('aziza')).id, 'az-1', 'the nearest branch, now from the retailer list, is used automatically');
  asked = [];
  await BR.refresh('aziza');
  assert.deepEqual(asked, [], 'cached for a week');
});

// ---------------------------------------------------------------- writes
test('setHome: rounded to about 10 m, other trip settings kept; then the nearest branch of each chain is used (auto, keepStamp)', async () => {
  await fresh();
  const before = seller('aziza').updatedAt;
  const h = BR.setHome({ lat: 35.000049, lng: 9.000051, label: 'Home', source: 'map' });
  assert.deepEqual([h.lat, h.lng, h.source, h.label], [35, 9.0001, 'map', 'Home']);
  const tr = S.household().transport;
  assert.equal(tr.fuelL100, 7, 'other settings kept'); assert.equal(tr.home.lat, 35); assert.ok(tr.home.setAt);
  BR.setHome(HOME);
  await BR.refresh('osm');
  const az = seller('aziza');
  assert.equal(az.autoBranch.auto, true); assert.equal(az.autoBranch.id, 'osm_n101'); assert.equal(az.updatedAt, before, 'automatic: keeps its change time');
  assert.equal(az.branch, undefined, 'B3: an automatic choice is never written where the household’s pick is');
  assert.equal(T.branchOf(seller('carrefour')).name, 'Carrefour Market');
  assert.equal(T.branchOf(seller('monoprix')).name, 'مونوبري');
  assert.equal(T.branchOf(seller('mg')).name, 'Magasin Général');
  assert.equal(T.branchOf(seller('benyaghlane')).name, 'BenYaghlene');
  assert.equal(seller('butcher').branch, undefined, 'single shops are not given a branch');
  assert.equal(seller('web').branch, undefined);
  assert.equal(seller('geant'), null, 'no shop is created by the automatic choice');
  assert.equal(BR.autoNearest(), 0, 'nothing changes the second time');
  assert.equal(BR.setHome({ lat: 'x' }), null);
});

test('use: a chain’s branch for distances (with the road km), a single shop’s place, a chain the household lacks is added', async () => {
  await withShops();
  const far = BR.list({ retailer: 'aziza' }).find((r) => r.ref === 'node/103');
  const s = BR.use('aziza', far);
  assert.deepEqual([s.branch.id, s.branch.auto, s.branch.source], ['osm_n103', false, 'osm']);
  close(s.distanceKm, U.round(T.distanceKm(HOME, far) * 1.3, 1), 1e-9, 'straight line × 1.3, for the old distance field');
  assert.equal(BR.autoNearest(), 0, 'a branch the household chose is never replaced automatically');
  assert.equal(BR.list({ retailer: 'aziza' }).find((r) => r.ref === 'node/103').chosen, true);
  const bo = BR.list({ sellerId: 'butcher', type: 'butcher' }).find((r) => r.name === 'Boucherie Test');
  const b = BR.use('butcher', bo);
  assert.deepEqual([b.geo.source, b.geo.ref, b.branch], ['osm', 'node/105', undefined]);
  assert.equal(T.pointOf(seller('butcher')).kind, 'geo');
  const ge = BR.list({ retailer: 'geant' })[0];
  assert.equal(ge.newSeller, true);
  const g = BR.use(null, ge);
  assert.deepEqual([g.id, g.name, g.type, g.branch.name], ['geant', 'Géant', 'supermarket', 'Gèant']);
  assert.equal(BR.use('aziza', { name: 'no place' }), null);
});

test('toggleFav: ★ a branch of a chain, again to remove; favourites stay listed when the cache is gone', async () => {
  await withShops();
  const rows = BR.list({ retailer: 'aziza' });
  assert.equal(BR.toggleFav('aziza', rows[1]), true);
  assert.equal(seller('aziza').favBranches.length, 1);
  assert.deepEqual(BR.list({ retailer: 'aziza' }).map((r) => r.favourite), [false, true]);
  S.setMeta('branchCache.osm', { entries: {} });
  const kept = BR.list({ retailer: 'aziza' });
  assert.ok(kept.some((r) => r.id === rows[1].id && r.favourite), 'a favourite is kept on the shop itself');
  assert.equal(BR.toggleFav('aziza', rows[1]), false);
  assert.deepEqual(seller('aziza').favBranches, []);
  for (let i = 0; i < 25; i++) BR.toggleFav('aziza', { name: 'Aziza ' + i, lat: 35 + i * 0.01, lng: 9, source: 'user' });
  assert.equal(seller('aziza').favBranches.length, BR.MAX_FAVS);
});

test('addLocalShop: a shop missing from the lists placed on the map; an existing name gets the place; a chain name pins its branch', async () => {
  await withShops();
  const p = pt(200, 200);
  const s = BR.addLocalShop({ name: 'Corner Shop', type: 'local', lat: p.lat, lng: p.lng });
  assert.equal(s.name, 'Corner Shop'); assert.equal(s.geo.source, 'user'); close(s.geo.lat, p.lat, 1e-6);
  assert.ok(BR.list({}).some((r) => r.local && r.sellerId === s.id), 'listed as the household’s shop');
  const again = BR.addLocalShop({ name: 'corner shop', lat: p.lat + 0.001, lng: p.lng });
  assert.equal(again.id, s.id, 'same name: the same shop, moved');
  const pin = BR.addLocalShop({ name: 'Aziza', lat: p.lat, lng: p.lng });
  assert.equal(pin.id, 'aziza'); assert.equal(pin.branch.source, 'user'); assert.equal(pin.branch.auto, false);
  assert.equal(BR.addLocalShop({ name: 'Web', type: 'online', lat: p.lat, lng: p.lng + 0.01 }).type, 'local', 'a place is never an online shop');
  assert.equal(BR.addLocalShop({ name: '', lat: 35, lng: 9 }), null);
  assert.equal(BR.addLocalShop({ name: 'Nowhere' }), null);
});

test('a shop of the household named after a chain (its own id): the picker opened for it lists that chain and writes on it', async () => {
  await withShops();
  S.put('sellers', { id: 'cm1', name: 'Carrefour Market', type: 'supermarket' });
  const rows = BR.list({ sellerId: 'cm1' });
  assert.ok(rows.length && rows.every((r) => r.retailer === 'carrefour' && r.sellerId === 'cm1'));
  BR.use('cm1', rows[0]);
  assert.equal(seller('cm1').branch.name, 'Carrefour Market');
  assert.equal(BR.list({ sellerId: 'cm1' })[0].chosen, true);
  assert.equal(BR.toggleFav('cm1', rows[0]), true);
  assert.equal(BR.list({ sellerId: 'cm1' })[0].favourite, true);
  assert.equal((seller('carrefour').favBranches || []).length, 0, 'the default Carrefour shop is not touched');
});

test('clearHome: distances go back to the typed km; automatic branches and the shops cached around the home are dropped', async () => {
  await withShops();
  const far = BR.list({ retailer: 'aziza' }).find((r) => r.ref === 'node/103');
  BR.use('aziza', far);
  BR.clearHome();
  assert.equal(S.household().transport.home, null);
  assert.equal(T.branchOf(seller('carrefour')), null, 'automatic branch dropped'); assert.equal(seller('carrefour').autoBranch, null);
  assert.equal(seller('aziza').branch.id, 'osm_n103', 'the household’s own choice is kept');
  assert.deepEqual(S.meta('branchCache.osm').entries, {});
  assert.equal(BR.autoNearest(), 0);
});

test('autoNearest: only within 15 km of home', async () => {
  await fresh();
  BR.setHome(HOME);
  const p = pt(20000);
  S.setMeta('branchCache.osm', { entries: { '35.00,9.00': { fetchedAt: Date.now(), list: [BR.normBranch({ name: 'Carrefour', lat: p.lat, lng: p.lng }, 'osm')] } } });
  assert.equal(BR.autoNearest(), 0);
  assert.equal(seller('carrefour').branch, undefined);
});

test('describe: the shop’s branch or place in words, with km from home', async () => {
  await withShops();
  assert.equal(BR.describe(seller('aziza')).text, 'Aziza (nearest) · 0.4 km from home');
  assert.equal(BR.describe(seller('butcher')).text, 'not placed on the map');
  assert.equal(BR.describe({ id: 'zz', name: 'Monoprix', type: 'supermarket' }).text, 'branch not chosen');
  assert.equal(BR.describe(seller('web')).text, '');
  BR.use('butcher', BR.list({ sellerId: 'butcher', type: 'butcher' }).find((r) => r.name === 'Boucherie Test'));
  assert.equal(BR.describe(seller('butcher')).text, 'placed on the map · 0.6 km from home');
});

// ---------------------------------------------------------------- location (TS.geo)
function withGeolocation(impl) { Object.defineProperty(globalThis, 'navigator', { value: impl ? { geolocation: { getCurrentPosition: impl } } : {}, configurable: true, writable: true }); }
test('TS.geo.current: only when asked; position or denied / off / timeout / unavailable, never a rejection', async () => {
  const G = TS.geo;
  let opts = null;
  withGeolocation((ok, err, o) => { opts = o; ok({ coords: { latitude: 35.01, longitude: 9.01, accuracy: 1500 }, timestamp: 1 }); });
  const fix = await G.current();
  assert.deepEqual(fix, { lat: 35.01, lng: 9.01, accuracyM: 1500, at: 1 });
  assert.deepEqual(opts, { enableHighAccuracy: false, timeout: 20000, maximumAge: 600000 });
  assert.equal(G.approximate(fix), true); assert.equal(G.accuracyText(fix), 'approximate (± 2 km)');
  assert.equal(G.accuracyText({ accuracyM: 30 }), '');
  for (const [code, error] of [[1, 'denied'], [2, 'off'], [3, 'timeout'], [9, 'unavailable']]) {
    withGeolocation((ok, err) => err({ code }));
    assert.deepEqual(await G.current(), { error });
  }
  withGeolocation(() => { throw new Error('blocked'); });
  assert.deepEqual(await G.current(), { error: 'unavailable' });
  withGeolocation(null);
  assert.deepEqual(await G.current(), { error: 'unavailable' });
  assert.match(G.message('denied'), /not allowed/); assert.match(G.message('whatever'), /not available/);
});

test('TS.geo.current: a WebView that never answers resolves "timeout" after the 60 s guard; two taps share one request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = 0;
  withGeolocation(() => { asked++; });
  const a = TS.geo.current(), b = TS.geo.current();
  assert.equal(a, b); assert.equal(asked, 1);
  t.mock.timers.tick(TS.geo.GUARD_MS);
  assert.deepEqual(await a, { error: 'timeout' });
  t.mock.timers.reset();
});

// ---------------------------------------------------------------- screens (real UI code on a minimal fake page, no browser)
let ui = null;
function screens() {
  if (ui) return ui;
  const els = {}, on = {}, toasts = [];
  const el = (id) => els[id] || (els[id] = { id, innerHTML: '', textContent: '', value: '', style: {}, scrollTop: 0, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; }, contains() { return false; }, focus() {} });
  let n = 0;
  globalThis.document = { getElementById: el, addEventListener: (ty, fn) => { (on[ty] = on[ty] || []).push(fn); }, querySelectorAll: () => [], querySelector: () => null,
    body: { style: {} }, activeElement: null, createElement: () => el('new' + (++n)) };
  TS.images = TS.images || { cachedUrl: () => null, url: () => Promise.resolve(null), photoNotes: () => [], autoSuggest() {}, online: () => false };
  TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({}), onStatus() {} };
  ['ui/core.js', 'ui/views.js', 'ui/sheets.js', 'ui/map.js', 'ui/branchsheet.js'].forEach((f) => require(path.join(JS, f)));
  TS.ui.toast = (x) => toasts.push(x);
  TS.ui.confirm = () => true;
  function fire(type, target) { // an error in a handler (logged by the app) fails the test
    const errors = [], log = console.error;
    console.error = (e) => errors.push(e);
    try { (on[type] || []).forEach((fn) => fn({ target, preventDefault() {} })); } finally { console.error = log; }
    assert.deepEqual(errors, [], type + ' handler failed');
  }
  const click = (action, attrs) => fire('click', { tagName: 'BUTTON', textContent: 'x', closest(sel) { return sel === '[data-action]' ? this : null; },
    getAttribute: (k) => (k === 'data-action' ? action : attrs && attrs[k] !== undefined ? String(attrs[k]) : null) });
  function submit(html, name, changes, withSelects) { // the form data-form="name" in html, as the browser sends it, with some fields changed
    const start = html.indexOf('data-form="' + name + '"');
    assert.ok(start !== -1, 'no ' + name + ' form');
    const part = html.slice(start, html.indexOf('</form>', start));
    const attr = (tag, a) => { const m = new RegExp('\\s' + a + '="([^"]*)"').exec(tag); return m ? m[1] : null; };
    const elements = (part.match(/<input[^>]*>/g) || []).map((tag) => ({ name: attr(tag, 'name'), type: attr(tag, 'type') || 'text', value: attr(tag, 'value') || '', checked: /\schecked(?=[\s>])/.test(tag) }));
    // withSelects (review): the <select> fields too, as the browser sends them: the selected option, else the first one.
    if (withSelects) (part.match(/<select[^>]*>[\s\S]*?<\/select>/g) || []).forEach((tag) => {
      const opts = tag.match(/<option[^>]*>/g) || [], sel = opts.find((o) => /\sselected(?=[\s>])/.test(o)) || opts[0];
      elements.push({ name: attr(tag, 'name'), type: 'select-one', value: sel ? attr(sel, 'value') || '' : '' });
    });
    Object.keys(changes || {}).forEach((k) => {
      const e = elements.find((x) => x.name === k);
      assert.ok(e, 'no field ' + k + ' in the ' + name + ' form');
      e.value = String(changes[k]);
    });
    fire('submit', { elements, getAttribute: (k) => (k === 'data-form' ? name : null) });
  }
  ui = { el, click, submit, toasts };
  return ui;
}
/** Every data-action / data-change / data-form in some HTML has a handler (no decorative buttons). */
function unwired(html) {
  const reg = TS.ui.handlerNames(), out = [];
  [['data-action', 'click'], ['data-change', 'change'], ['data-form', 'submit']].forEach(([a, k]) => {
    (html.match(new RegExp(a + '="([^"]+)"', 'g')) || []).forEach((m) => { const name = m.slice(a.length + 2, -1); if (reg[k].indexOf(name) === -1) out.push(k + ':' + name); });
  });
  return out;
}

test('screens: every branch-*, trip-x-* and geo-* handler is registered; old names keep theirs', () => {
  screens();
  const reg = TS.ui.handlerNames();
  ['branch-open', 'branch-home', 'branch-use', 'branch-fav', 'branch-maps', 'branch-focus', 'branch-refresh', 'branch-pin-cancel', 'branch-home-save', 'branch-home-clear',
    'geo-locate', 'trip-x-mode', 'trip-x-fuel', 'trip-x-thr', 'open-trip-settings', 'seller-edit'].forEach((nm) => assert.ok(reg.click.indexOf(nm) !== -1, 'click ' + nm));
  ['trip-x-calc', 'trip-x-usual', 'transport-mode'].forEach((nm) => assert.ok(reg.change.indexOf(nm) !== -1, 'change ' + nm));
  ['branch-shop', 'transport', 'seller'].forEach((nm) => assert.ok(reg.submit.indexOf(nm) !== -1, 'submit ' + nm));
});

test('Trip settings: On foot / By car first, the official fuel price (dated) offered, the extra-stop rule written only when chosen', async () => {
  const { el, click, submit, toasts } = screens();
  await fresh({ fuelL100: null, minExtraStopSaving: 3 });
  click('open-trip-settings');
  const html = el('sheetBody').innerHTML;
  assert.deepEqual(unwired(html), []);
  const modes = html.match(/data-action="trip-x-mode" data-mode="(\w+)"/g).map((m) => m.replace(/.*data-mode="(\w+)"/, '$1'));
  assert.deepEqual(modes, ['walk', 'car', 'taxi', 'louage']);
  assert.match(html, /name="fuelPrice" value="2\.525"/, 'the official unleaded price is offered');
  assert.match(html, /Official price since 24 Nov 2022 \(unleaded petrol; checked 26 Dec 2026\) — edit it if you pay another price\./);
  assert.match(html, /Only the detour compared with your usual trip is counted/);
  assert.match(html, /data-action="trip-x-thr" data-v="0\.5">0\.50 DT</); assert.match(html, /data-v="1">1 DT</); assert.match(html, /data-v="3">3 DT</);
  assert.match(html, /Trips start from: <b>not set<\/b>/);
  submit(html, 'transport', { fuelL100: '6.5' });
  let tr = S.household().transport;
  assert.deepEqual([tr.mode, tr.fuelL100, tr.fuelPrice, tr.fuelPriceSource.kind, tr.fuelPriceSource.date], ['car', 6.5, 2.525, 'official', '2022-11-24']);
  close(tr.costPerKm, 0.1641, 1e-9, 'cost per km from the fuel fields');
  assert.equal(tr.minExtraStopSaving, 3); assert.equal(tr.thresholdSetAt, undefined, 'not tapped: the saved rule is left as it is');
  assert.equal(toasts[toasts.length - 1], 'Trip settings saved — the plan is updated');
  click('open-trip-settings');
  submit(el('sheetBody').innerHTML, 'transport', { fuelPrice: '2.7', minExtraStopSaving: '0.5', thrChosen: '1', mode: 'walk', walkKmh: '5' });
  tr = S.household().transport;
  // Review: the household's own price has no source (design 2.4: fuelPriceSource only for an official price).
  assert.deepEqual([tr.mode, tr.fuelPrice, tr.fuelPriceSource, tr.minExtraStopSaving, tr.walkKmh], ['walk', 2.7, null, 0.5, 5]);
  assert.ok(tr.thresholdSetAt, 'a tapped rule is the household’s choice');
  click('open-trip-settings');
  assert.match(el('sheetBody').innerHTML, /data-form="transport" data-mode="walk"/);
  assert.match(el('sheetBody').innerHTML, /Your price\./);
  TS.ui.closeSheet(true);
});

test('Set home from Trip settings: the home pin is saved and the trip form comes back with what was typed', async () => {
  const { el, click } = screens();
  await fresh();
  click('open-trip-settings');
  TS.branchsheet.stash({ getAttribute: (k) => (k === 'data-form' ? 'transport' : null), elements: [{ name: 'fuelL100', type: 'text', value: '7.5' }, { name: 'mode', type: 'hidden', value: 'car' }] });
  click('branch-home');
  assert.equal(TS.ui.sheetKey(), 'branches'); assert.equal(TS.branchsheet.state().mode, 'home');
  assert.match(el('sheetBody').innerHTML, /data-map="branches-home"/);
  assert.deepEqual(unwired(el('sheetBody').innerHTML), []);
  click('branch-home-save');
  assert.equal(S.household().transport.home, undefined, 'nothing saved before a pin is placed');
  TS.map.spec('branches-home').onTap({ lat: 35.00012, lng: 9.00034 });
  click('branch-home-save');
  const home = S.household().transport.home;
  assert.deepEqual([home.lat, home.lng, home.source], [35.0001, 9.0003, 'map']);
  assert.equal(TS.ui.sheetKey(), 'trip-settings', 'back to Trip settings');
  const html = el('sheetBody').innerHTML;
  assert.match(html, /Trips start from <b>your home<\/b> \(set on the map\)/);
  assert.match(html, /name="fuelL100" value="7\.5"/, 'the value typed before is still there');
  TS.ui.closeSheet(true);
});

test('Branch picker: chain branches by distance with hours, ★, "Use", tap the map to add a missing shop; no network', async () => {
  const { el, click, submit, toasts } = screens();
  await withShops();
  net.calls = []; net.online = false;
  click('branch-open', { 'data-seller-id': 'aziza' });
  await new Promise((r) => realSetTimeout(r, 5));
  const st = TS.branchsheet.state();
  assert.equal(TS.ui.sheetKey(), 'branches'); assert.equal(st.retailer, 'aziza');
  let html = el('sheetBody').innerHTML;
  assert.deepEqual(unwired(html), []);
  assert.match(html, /Mo-Su 08:00-21:00/); assert.match(html, /hours not known/); assert.match(html, /nearest · used/);
  assert.match(html, /data-map="branches"/);
  assert.match(st.status, /^OpenStreetMap: 10 shops within 6 km, checked today \d\d:\d\d$/, 'offline, the copy of this week is used');
  const far = st.rows.find((r) => r.ref === 'node/103');
  click('branch-fav', { 'data-bid': far.id });
  assert.equal(seller('aziza').favBranches[0].id, far.id);
  click('branch-use', { 'data-bid': far.id });
  assert.equal(seller('aziza').branch.id, far.id); assert.equal(seller('aziza').branch.auto, false);
  assert.match(toasts[toasts.length - 1], /^Aziza: this branch is now used for distances \(about \d\.\d km by road\)$/);
  assert.equal(TS.ui.sheetOpen(), false, 'picked: the sheet closes');
  // All shops: tap the map, name the shop, add it.
  click('branch-open', {});
  const all = TS.branchsheet.state();
  assert.equal(all.retailer, null);
  const p = pt(-150, 250);
  TS.map.spec('branches').onTap({ lat: p.lat, lng: p.lng });
  html = el('branchAdd').innerHTML;
  assert.deepEqual(unwired(html), []);
  submit(html, 'branch-shop', { name: 'Test Bakery' });
  const added = S.all('sellers').find((s) => s.name === 'Test Bakery');
  assert.ok(added && added.geo && added.geo.source === 'user');
  assert.match(el('branchList').innerHTML, /Test Bakery/);
  const osmShop = TS.branchsheet.state().rows.find((r) => r.name === 'Volaille Test');
  click('branch-use', { 'data-bid': osmShop.id });
  assert.equal(S.all('sellers').find((s) => s.name === 'Volaille Test').type, 'poultry', 'an OSM shop added with its type');
  TS.ui.closeSheet(true);
  assert.equal(net.calls.length, 0); assert.equal(realFetches, 0);
});

test('Shop sheet: "Branch / location" shows the chosen branch and opens the picker; Settings › Shops lines show it too', async () => {
  const { el, click } = screens();
  await withShops();
  click('seller-edit', { 'data-id': 'aziza' });
  let html = el('sheetBody').innerHTML;
  assert.match(html, /Branch \/ location/); assert.match(html, /Aziza \(nearest\) · 0\.4 km from home/);
  assert.match(html, /data-action="branch-open" data-seller-id="aziza">Choose branch/);
  assert.deepEqual(unwired(html), []);
  TS.ui.closeSheet(true);
  click('seller-edit', { 'data-id': 'butcher' });
  assert.match(el('sheetBody').innerHTML, /Not placed on the map/); assert.match(el('sheetBody').innerHTML, />Place on map</);
  TS.ui.closeSheet(true);
  click('seller-edit', {});
  assert.match(el('sheetBody').innerHTML, /Save the shop first, then choose its branch or put it on the map\./);
  TS.ui.closeSheet(true);
  click('open-settings', {});
  html = el('sheetBody').innerHTML;
  assert.match(html, /Supermarket · Aziza \(nearest\) · 0\.4 km from home/);
  assert.match(html, /Butcher · distance not set/);
  TS.ui.closeSheet(true);
});

test('Use my location: the phone is asked only on the tap; a refusal says what to do instead', async () => {
  const { click, toasts } = screens();
  await fresh();
  let asked = 0;
  withGeolocation((ok) => { asked++; ok({ coords: { latitude: 35.002, longitude: 9.003, accuracy: 25 }, timestamp: 5 }); });
  click('branch-home');
  assert.equal(asked, 0, 'opening the map does not ask for the location');
  click('geo-locate');
  await new Promise((r) => realSetTimeout(r, 5));
  assert.equal(asked, 1);
  assert.deepEqual([TS.branchsheet.state().homeDraft.lat, TS.branchsheet.state().homeDraft.source], [35.002, 'gps']);
  click('branch-home-save');
  assert.equal(S.household().transport.home.source, 'gps');
  click('branch-home');
  withGeolocation((ok, err) => err({ code: 1 }));
  click('geo-locate');
  await new Promise((r) => realSetTimeout(r, 5));
  assert.equal(toasts[toasts.length - 1], TS.geo.message('denied'));
  click('branch-home-clear');
  assert.equal(S.household().transport.home, null);
  TS.ui.closeSheet(true);
});

// ---------------------------------------------------------------- review (independent check of track B): one test per fix
test('Review: a chain’s name alone counts only on a grocery shop (not a bakery, butcher or spice shop); MG’s full name is known', () => {
  assert.equal(BR.chainOf({ shop: 'spices', name: 'Ben Yaghlane' }), null, 'a spice shop called Ben Yaghlane is not the supermarket chain');
  assert.equal(BR.chainOf({ shop: 'bakery', name: 'Pâtisserie Aziza' }), null);
  assert.equal(BR.chainOf({ shop: 'butcher', name: 'Boucherie Aziza' }), null);
  assert.equal(BR.chainOf({ shop: 'poultry', name: 'دجاج عزيزة' }), null);
  assert.equal(BR.chainOf({ amenity: 'marketplace', name: 'Souk Carrefour' }), null);
  assert.equal(BR.chainOf({ shop: 'bakery', name: 'Aziza', brand: 'Aziza' }), 'aziza', 'a brand tag still counts on any shop');
  assert.equal(BR.chainOf({ shop: 'convenience', name: 'Aziza' }), 'aziza');
  assert.equal(BR.chainOf({ shop: 'department_store', name: 'Magasin Générale' }), 'mg');
  assert.equal(BR.chainOf({ shop: 'supermarket', name: 'Magazin General Ariana' }), 'mg');
  assert.equal(BR.chainOf('Magasin Général'), 'mg', 'a name typed by the household');
  const list = BR.parseOverpass({ elements: [node(901, { shop: 'spices', name: 'Ben Yaghlane' }, at(100)), node(902, { shop: 'bakery', name: 'Pâtisserie Aziza' }, at(200))] });
  assert.deepEqual(list.map((b) => [b.retailer, b.type]), [[null, 'bulk'], [null, 'local']], 'listed as single shops of their own type');
});

test('Review: the nearest branch is chosen automatically only for the shop standing for the whole chain, never for one the household named', async () => {
  await fresh();
  S.put('sellers', { id: 'cm2', name: 'Carrefour La Marsa', type: 'supermarket', distanceKm: 9 });
  S.put('sellers', { id: 'mag', name: 'Magasin Général', type: 'supermarket' });
  BR.setHome(HOME);
  await BR.refresh('osm');
  assert.equal(seller('cm2').branch, undefined, 'its place is the household’s choice: the typed 9 km stays');
  assert.equal(T.branchOf(seller('carrefour')).name, 'Carrefour Market', 'the chain’s own shop gets the nearest branch');
  assert.equal(T.branchOf(seller('mag')).name, 'Magasin Général', 'MG’s full name stands for the whole chain');
  assert.deepEqual([BR.genericChainSeller(seller('cm2'), 'carrefour'), BR.genericChainSeller({ id: 's1', name: 'carrefour' }, 'carrefour')], [false, true]);
  const b = BR.list({ retailer: 'carrefour' })[0];
  S.patch('sellers', 'cm2', { branch: { id: b.id, name: b.name, lat: b.lat, lng: b.lng, source: 'osm', auto: true } }, { keepStamp: true });
  assert.equal(BR.autoNearest(), 1, 'an automatic branch written before is dropped');
  assert.equal(T.branchOf(seller('cm2')), null); assert.equal(T.pointOf(seller('cm2')), null, 'no longer used for distances');
  BR.use('cm2', b);
  assert.equal(BR.autoNearest(), 0); assert.equal(seller('cm2').branch.auto, false, 'a branch the household picks is kept');
});

test('Review: a retailer list cached by TS.pricefeed is never re-dated here (its own date and asOf stay); the status says how old it is', async () => {
  const { click } = screens();
  await withShops();
  const p = pt(402, 1), q = pt(-600, 5);
  const LIST = [{ id: 'mg-1', retailer: 'mg', name: 'MG Test', address: '', lat: p.lat, lng: p.lng, hours: null, source: 'mg', ref: 'mg-1' }];
  let reads = 0;
  TS.pricefeed = { branchesFrom: (src) => { // like the price connectors: their own copy under the same key, kept 30 days
    if (src !== 'mg') return Promise.resolve([]);
    const c = S.meta('branchCache.mg', null);
    if (c && Date.now() - c.fetchedAt < 30 * 86400000) return Promise.resolve(c.list.slice());
    reads++; S.setMeta('branchCache.mg', { fetchedAt: Date.now(), list: LIST, asOf: '2023' }); return Promise.resolve(LIST.slice());
  } };
  let r = await BR.refresh('mg');
  assert.deepEqual([reads, r.ok, r.changed, r.asOf], [1, true, true, '2023']);
  const c = S.meta('branchCache.mg');
  assert.deepEqual([c.asOf, c.by], ['2023', undefined], 'their copy, with the list’s own date');
  const READ_AT = Date.now() - 8 * 86400000; // read 8 days ago: older than a week here, still fresh for the connectors
  S.setMeta('branchCache.mg', Object.assign({}, c, { fetchedAt: READ_AT }));
  r = await BR.refresh('mg');
  assert.equal(reads, 1, 'their copy answered');
  assert.deepEqual([r.ok, r.changed, r.cached, r.fetchedAt, r.asOf], [true, false, true, READ_AT, '2023']);
  assert.equal(S.meta('branchCache.mg').fetchedAt, READ_AT, 'not re-dated: it would look fresh forever and never be read again');
  assert.equal(S.meta('branchCache.mg').asOf, '2023');
  assert.equal(BR.checkedAt().mg, READ_AT);
  assert.equal(T.branchOf(seller('mg')).id, 'mg-1', 'the list is used (nearest MG branch)');
  click('branch-open', { 'data-seller-id': 'mg' });
  await new Promise((res) => realSetTimeout(res, 5));
  assert.match(TS.branchsheet.state().status, /^MG store list: 1 branch \(list dated 2023\), checked \d+ \w+ · OpenStreetMap: 10 shops within 6 km/);
  TS.ui.closeSheet(true);
  // Price connectors that keep no copy: the list is kept here (marked as this module's), and "Find shops" replaces it.
  let n = 0;
  TS.pricefeed = { branchesFrom: (src) => Promise.resolve(src === 'carrefour' ? [{ id: 'cf-' + (++n), name: 'Carrefour Test', lat: q.lat, lng: q.lng }] : []) };
  await BR.refresh('carrefour');
  assert.deepEqual([S.meta('branchCache.carrefour').by, S.meta('branchCache.carrefour').list[0].id], ['branches', 'cf-1']);
  r = await BR.refresh('carrefour', { force: true });
  assert.equal(r.changed, true); assert.equal(S.meta('branchCache.carrefour').list[0].id, 'cf-2', 'its own copy is replaced');
});

test('Review: Trip settings keep an online or missing usual shop (Save never makes the first shop the usual one); an online shop has no branch', async () => {
  const { el, click, submit, toasts } = screens();
  await fresh();
  S.patch('household', 'main', { convenientSellerId: 'web' });
  click('open-trip-settings');
  let html = el('sheetBody').innerHTML;
  assert.match(html, /<option value="web" selected>Web shop<\/option>/, 'the online usual shop is listed, chosen');
  assert.doesNotMatch(html, /None chosen/);
  submit(html, 'transport', {}, true);
  assert.equal(S.household().convenientSellerId, 'web', 'Save leaves the usual shop as it is');
  click('branch-open', { 'data-seller-id': 'web' });
  assert.equal(toasts[toasts.length - 1], 'Web shop delivers: it has no branch to choose');
  assert.notEqual(TS.ui.sheetKey(), 'branches');
  S.patch('household', 'main', { convenientSellerId: 'gone' });
  click('open-trip-settings');
  html = el('sheetBody').innerHTML;
  assert.match(html, /<option value="" selected>None chosen<\/option>/, 'a usual shop that is gone: none shown chosen');
  submit(html, 'transport', {}, true);
  assert.equal(S.household().convenientSellerId, 'gone', 'not replaced by the first shop of the list');
  S.patch('household', 'main', { convenientSellerId: 'carrefour' });
  click('open-trip-settings');
  submit(el('sheetBody').innerHTML, 'transport', { convenientSellerId: 'aziza' }, true);
  assert.equal(S.household().convenientSellerId, 'aziza', 'choosing another usual shop still works');
  TS.ui.closeSheet(true);
});

test('Review: map tiles go without a Referer inside the app (OSMF: native apps must not send one); the web preview keeps it', () => {
  screens();
  const web = TS.map.tileOptions();
  assert.equal(web.referrerPolicy, undefined);
  assert.deepEqual([web.maxZoom, web.detectRetina, web.keepBuffer, web.updateWhenIdle, web.attribution], [19, false, 1, true, TS.map.ATTRIBUTION]);
  globalThis.TuniSmartNative = {};
  try { assert.equal(TS.map.tileOptions().referrerPolicy, 'no-referrer'); } finally { delete globalThis.TuniSmartNative; }
});

// ---------------------------------------------------------------- fixes after the milestone-2 review (FX3)
test('B3: an automatic nearest branch never replaces a branch the household picked, even one picked on the other phone', async () => {
  // What this phone would send (the store's change hook feeds the sync queue: a patch of the changed fields).
  const sent = [], hook = S.hooks.onLocalChange;
  S.hooks.onLocalChange = (c, doc, patch) => { if (c === 'sellers') sent.push({ id: doc.id, patch: JSON.parse(JSON.stringify(patch)) }); };
  try {
    await fresh();
    // Phone B picked a Carrefour branch by hand; this phone (A) has not received it yet and chooses the nearest one itself.
    const picked = Object.assign({ id: 'user_b', name: 'Carrefour picked on the other phone', source: 'user', auto: false, setAt: '2026-12-26T10:00:00Z' }, pt(-3000));
    BR.setHome(HOME);
    await BR.refresh('osm');
    const auto = sent.filter((x) => x.id === 'carrefour');
    assert.ok(auto.length > 0, 'the automatic choice is synced');
    auto.forEach((x) => assert.ok(!('branch' in x.patch), 'never in the field of the household’s pick: ' + JSON.stringify(x.patch)));
    // The server merges a patch made on an older copy field by field (push_records: data || patch): B's pick stays.
    let server = { id: 'carrefour', name: 'Carrefour', type: 'supermarket', branch: picked };
    auto.forEach((x) => { server = Object.assign({}, server, x.patch); });
    assert.deepEqual(server.branch, picked);
    // Back on this phone, B's pick (applied from sync) is the branch used, not the automatic one, and stays so.
    S.put('sellers', Object.assign({}, seller('carrefour'), { branch: picked }), { remote: true });
    assert.deepEqual([T.branchOf(seller('carrefour')).id, T.pointOf(seller('carrefour')).auto], ['user_b', false]);
    assert.equal(BR.describe(seller('carrefour')).text, 'Carrefour picked on the other phone · 3.0 km from home', 'not “(nearest)”');
    const row = BR.list({ retailer: 'carrefour' }).find((r) => r.chosen);
    assert.deepEqual([row.id, row.auto], ['user_b', false], 'the picker shows it as the household’s choice');
    sent.length = 0;
    assert.equal(BR.autoNearest(), 0);
    // Forget my home: the automatic choices go, the pick stays — and nothing is sent in its field.
    BR.clearHome();
    sent.forEach((x) => assert.ok(!('branch' in x.patch), JSON.stringify(x)));
    assert.equal(seller('carrefour').branch.id, 'user_b');
    assert.equal(T.branchOf(seller('aziza')), null, 'Aziza’s automatic branch is dropped');
  } finally { S.hooks.onLocalChange = hook; }
});
