// Fix A2 — the product matcher. A shop article that only shares a head word with the household's product (a hair oil
// and "Huile", vanilla sugar and "Sucre", a dessert and "Crème") is never written as that product's price; the wrong
// matches an earlier version wrote are removed before the next pass (synced as deletions); a pick of such an article
// never joins the wrong product. Run with:  node --test tests/
// Self-contained like tests/feeds.test.js: an in-memory phone storage and a fake network. Every article, brand and code
// below is invented (design D12); only the shop's category headings and ids are the shop's own (as in aziza.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
const FIX = path.join(__dirname, 'fixtures', 'feeds');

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

// ---------- network (fetch only: Aziza is read with fetch) ----------
const clock = { t: 0 };
const net = { calls: [], handler: null };
function reply(status, body) { return { status, body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json' } }; }
globalThis.fetch = function (url, init) {
  init = init || {};
  const call = { url: String(url), method: init.method || 'GET', t: clock.t };
  net.calls.push(call);
  const r = net.handler ? net.handler(call) : null;
  if (!r) return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, url: call.url, headers: { get: (k) => r.headers[k] || null }, text: () => Promise.resolve(r.body) });
};

['data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js',
  'app/feeds/aziza.js', 'app/feeds/mg.js', 'app/feeds/carrefour.js', 'app/feeds/openprices.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, pricefeed: PF, net: NET, feeds: FEEDS, match: M } = TS;

// ---------- this week's Aziza catalogue (invented articles) ----------
const WEEK = '2026-12-23', WEEK_END = '2026-12-29';
const NOW = new Date(2026, 11, 26, 10, 0, 0).getTime(); // Saturday 26 December 2026, 10:00
const HOUR = 3600000, DAY = 24 * HOUR;
const FOOD = ['515', 'ALIMENTAIRE'], HYGIENE = ['622,664', 'NON ALIMENTAIRE'];
let n = 0;
function article(name, marque, plus, price, shelf) {
  n++;
  return { id: n, name, sku: String(91000000 + n), marque, price, old_price: null, decrochage: null, plus, images: '', category_ids: shelf[0],
    category_name: shelf[1], oc_debut: WEEK + ' 00:00:00', oc_fin: WEEK_END + ' 00:00:00', promo: '', type: 'simple', khallili: 0 };
}
const SUNFLOWER = article('Huile de tournesol', 'SOLARA', '1L', 6.2, FOOD);
const VANILLA = article('Lot de 4 sucres vanillés', 'DOUCEA', '4X8G', 1.1, FOOD);
const WHITE = article('Sucre blanc', 'DOUCEA', '1KG', 1.4, FOOD);
const DESSERT = article('Crème dessert caramel', 'LACTEA', '4 X 100G', 2.9, FOOD);
const CREAM = article('Crème fraîche épaisse', 'LACTA', '20CL', 2.1, FOOD);
const HAIR = article('Huile cheveux nutrition intense', 'CAPILIA', '250 ML', 4.5, HYGIENE);
const HAIR_OLIVE = article("Huile d'olive pour cheveux", 'CAPILIA', '200 ML', 5.5, HYGIENE);
const WEEK_ITEMS = { food: [SUNFLOWER, VANILLA, WHITE, DESSERT, CREAM], hygiene: [HAIR, HAIR_OLIVE], nonfood: [] };
const G = {};
FEEDS.aziza.GROUPS.forEach((g) => { G[g.ids] = g.id; });
function aziza(call) {
  const u = call.url;
  let m;
  if (u.indexOf('https://btoc.azizacdn.com/backend/public/api/aziza/getProducts?category_ids=695&no_cache=') === 0) return reply(200, fs.readFileSync(path.join(FIX, 'aziza-catalogues.json'), 'utf8'));
  if ((m = /getProducts\?oc_debut=(\d{4}-\d{2}-\d{2})&oc_fin=(\d{4}-\d{2}-\d{2})&category_ids=([\d,]+)&offset=0$/.exec(u))) {
    const items = m[1] === WEEK && m[2] === WEEK_END ? WEEK_ITEMS[G[m[3]]] || [] : [];
    return reply(200, { items, paging: { current_page: 1, per_page: 17175, total: items.length, last_page: 1 } });
  }
  if ((m = /getProducts\/(\d+)$/.exec(u))) return reply(200, { status: 'success', items: { sku: m[1], ean: '' } });
  return null;
}

// ---------- helpers ----------
async function phone(handler) {
  await S.reset();
  A.bootstrap(null);
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  await S.flush();
  PF._reset();
  clock.t = NOW;
  NET._reset({ now: () => clock.t, sleep: (ms) => { clock.t += ms; return Promise.resolve(); } });
  net.calls = [];
  net.handler = handler || aziza;
  S.hooks.onLocalChange = null;
}
let seq = 0;
function product(name, extra, onList) {
  const p = S.put('products', Object.assign({ id: 'p_fix_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, createdAt: Date.now() }, extra || {}));
  if (onList !== false) S.put('listItems', { listId: 'list_home', productId: p.id, name, qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  return p;
}
function only(...feeds) { ['aziza', 'mg', 'carrefour', 'openprices'].forEach((f) => PF.setEnabled(f, feeds.indexOf(f) !== -1)); }
/** A.addChosen without the price check it starts (that one runs on the real clock): the test runs its own. */
function addChosen(choice) {
  const real = PF.checkProduct;
  PF.checkProduct = () => Promise.resolve(null);
  try { return A.addChosen('list_home', choice); } finally { PF.checkProduct = real; }
}
const titlesOf = (pid, feed) => S.all('prices').filter((r) => r.productId === pid && (!feed || r.feed === feed)).map((r) => r.title).sort();
/** A record as the connectors write it (pricefeed.js recordFor) — as an earlier matcher could have written it. */
function stored(id, productId, title, extra) {
  return S.put('prices', Object.assign({
    id, productId, sellerId: 'aziza', brand: 'CAPILIA', variant: title, price: 4.5, packQty: 250, packUnit: 'ml', loose: false, date: '2026-12-26',
    source: 'official', feed: 'aziza', retailer: 'aziza', title, url: '', checkedAt: new Date(NOW - HOUR).toISOString(), sku: id.toUpperCase(),
    promo: null, quality: null, ingredients: '', note: '', by: 'me', createdAt: NOW - HOUR
  }, extra || {}));
}

// ---------- the shop's shelf reaches the matcher ----------
test('Fix A2: an Aziza article says whether the shop sells it as food — from its category ids, else its heading', () => {
  const cat = { id: '7001', from: WEEK, to: WEEK_END };
  const food = (ids, name) => { const it = FEEDS.aziza.parseItem({ name: 'Article exemple', sku: '91999999', price: 1, category_ids: ids, category_name: name }, cat, NOW); return 'food' in it ? it.food : 'unknown'; };
  assert.equal(food('515', 'ALIMENTAIRE'), true);
  assert.equal(food('515,622', 'ALIMENTAIRE'), true, 'a food id wins');
  assert.equal(food('112,515', 'MAISON ET CUISINE'), true, 'a tin of tuna filed under the kitchen heading too');
  assert.equal(food('622,664', 'NON ALIMENTAIRE'), false);
  assert.equal(food('112,622', 'MAISON ET CUISINE'), false);
  assert.equal(food('434,622', 'ENFANTS'), false);
  assert.equal(food('', 'NON ALIMENTAIRE'), false, 'no ids: the heading');
  assert.equal(food(null, 'Alimentaire'), true);
  assert.equal(food('', 'MAISON ET CUISINE'), 'unknown', 'a heading with food and kitchenware says nothing');
  assert.equal(food(undefined, undefined), 'unknown');
  // what the matcher does with it: the words alone would take this hair oil for "Huile"
  const hair = FEEDS.aziza.parseItem(HAIR_OLIVE, cat, NOW);
  assert.equal(hair.food, false);
  assert.equal(M.score({ name: 'Huile' }, null, hair).score, 0);
  assert.ok(M.score({ name: 'Huile' }, null, Object.assign({}, hair, { food: undefined })).score >= M.AUTO, 'without the shelf it would be written');
});

test('Fix A2: a check writes only the articles that are the product — never the hair oil, the vanilla sugar or the dessert', async () => {
  await phone();
  only('aziza');
  const oil = product('Huile'), sugar = product('Sucre'), cream = product('Crème'), olive = product("Huile d'olive");
  for (const p of [oil, sugar, cream, olive]) await PF.checkProduct(p.id, { reason: 'added', now: NOW });
  assert.deepEqual(titlesOf(oil.id), ['Huile de tournesol']);
  assert.deepEqual(titlesOf(sugar.id), ['Sucre blanc']);
  assert.deepEqual(titlesOf(cream.id), ['Crème fraîche épaisse']);
  assert.deepEqual(titlesOf(olive.id), [], 'a hair oil "à l\'huile d\'olive" sold as non-food is not the household\'s olive oil');
  assert.equal(PF.stateFor(olive.id).aziza.result, 'not-found');
  assert.deepEqual([PF.stateFor(oil.id).aziza.result, PF.stateFor(oil.id).aziza.n], ['ok', 1]);
  assert.deepEqual([PF.stateFor(sugar.id).aziza.result, PF.stateFor(sugar.id).aziza.n], ['ok', 1]);
});

// ---------- earlier automatic matches checked again ----------
test('Fix A2: before a pass, records an earlier matcher wrote for another article are deleted (synced as deletions); the household\'s own, edited and picked ones stay', async () => {
  await phone();
  only();
  // limits set since: they never delete anything (only what the article is counts)
  const oil = product('Huile', { pref: { mode: 'strict', preferredBrand: 'OLEANA', excludedBrands: ['SOLARA'] } });
  const sugar = product('Sucre');
  stored('wrong1', oil.id, 'Huile cheveux nutrition intense', { barcode: '6190000000123' });
  stored('right1', oil.id, 'Huile de tournesol', { brand: 'SOLARA', packQty: 1, packUnit: 'l', barcode: '6190000000222' });
  stored('edited1', oil.id, 'Huile kératine soin', { editedAt: NOW - HOUR, editedBy: 'me' });
  stored('picked1', oil.id, 'Huile kératine éclat', { picked: true });
  stored('mgwrong', oil.id, 'Huile kératine marron', { feed: 'mg', retailer: 'mg', sellerId: 'mg', source: 'online', indicative: true });
  S.put('prices', { id: 'own1', productId: oil.id, sellerId: 'aziza', brand: 'CAPILIA', price: 4, packQty: 1, packUnit: 'pack', date: '2026-12-20', source: 'verified', createdAt: NOW - DAY });
  // Open Prices: found by the barcode of the wrong article (goes with it) and of the right one (stays)
  stored('opwrong', oil.id, 'Huile cheveux', { feed: 'openprices', source: 'community', barcode: '6190000000123', sku: '6190000000123' });
  stored('opright', oil.id, 'Huile tournesol', { feed: 'openprices', source: 'community', barcode: '6190000000222', sku: '6190000000222' });
  stored('wrong2', sugar.id, 'Lot de 4 sucres vanillés', { brand: 'DOUCEA', sku: 'S2' });
  stored('listpick', sugar.id, 'Lot de 4 sucres vanillés', { brand: 'DOUCEA', sku: 'S1' });
  S.put('listItems', { listId: 'list_home', productId: sugar.id, name: 'Sucre', qty: 1, unit: 'unit', done: false, pickedFrom: { feed: 'aziza', sku: 'S1' }, createdAt: NOW });
  stored('notitle', sugar.id, '', { sku: 'S3' }); // nothing to judge it by: kept
  S.setMeta('feedState', { [oil.id]: { aziza: { at: new Date(NOW - HOUR).toISOString(), result: 'ok', n: 2, v: '7001' }, mg: { at: new Date(NOW - HOUR).toISOString(), result: 'ok', n: 1 } },
    [sugar.id]: { aziza: { at: new Date(NOW - HOUR).toISOString(), result: 'ok', n: 2, v: '7001' } } });
  const sent = [];
  S.hooks.onLocalChange = (c, doc) => { if (c === 'prices') sent.push(doc.id + (doc.deleted ? ':deleted' : '')); };
  try {
    assert.equal(await PF.recheck({ now: NOW }), 4);
    ['wrong1', 'mgwrong', 'opwrong', 'wrong2'].forEach((id) => {
      assert.equal(S.get('prices', id), null, id);
      assert.equal(S.raw('prices', id).deleted, true, id + ' is a deletion the other phones receive');
    });
    assert.deepEqual(sent.sort(), ['mgwrong:deleted', 'opwrong:deleted', 'wrong1:deleted', 'wrong2:deleted']);
    ['right1', 'edited1', 'picked1', 'own1', 'opright', 'listpick', 'notitle'].forEach((id) => assert.ok(S.get('prices', id), id + ' stays'));
    // the products concerned are checked again in the pass
    assert.equal(PF.stateFor(oil.id).aziza, undefined); assert.equal(PF.stateFor(oil.id).mg, undefined); assert.equal(PF.stateFor(sugar.id).aziza, undefined);
    // once a day: a record written later the same day waits for the next day
    stored('wrong3', oil.id, 'Crème dessert caramel', { brand: 'LACTEA' });
    assert.equal(await PF.recheck({ now: NOW + 2 * HOUR }), 0);
    assert.ok(S.get('prices', 'wrong3'));
    assert.equal(await PF.recheck({ now: NOW + DAY }), 1);
    assert.equal(S.get('prices', 'wrong3'), null);
    // and again with each new matcher version, the same day
    stored('wrong4', oil.id, 'Huile cheveux nutrition intense', { sku: 'H4' });
    S.setMeta('feedRecheck', { v: String(M.VERSION - 1), day: '2026-12-27' });
    assert.equal(await PF.recheck({ now: NOW + DAY + HOUR }), 1);
    assert.equal(S.get('prices', 'wrong4'), null);
  } finally { S.hooks.onLocalChange = null; }
});

test('Fix A2: the pass removes the wrong record first, checks the product again and writes the right article in its place', async () => {
  await phone();
  only('aziza');
  const oil = product('Huile');
  // as milestone 2 wrote it: the hair oil as the household's oil, the product checked an hour ago in this catalogue
  stored(PF.recordId('aziza', oil.id, HAIR.sku, WEEK, 4.5), oil.id, HAIR.name, { sku: HAIR.sku, validFrom: WEEK, validTo: WEEK_END });
  S.setMeta('feedState', { [oil.id]: { aziza: { at: new Date(NOW - HOUR).toISOString(), result: 'ok', n: 1, v: '7001' } } });
  const r = await PF.pass('start', { now: NOW });
  assert.ok(r && r.records >= 1);
  assert.deepEqual(titlesOf(oil.id, 'aziza'), ['Huile de tournesol']);
  assert.equal(S.raw('prices', PF.recordId('aziza', oil.id, HAIR.sku, WEEK, 4.5)).deleted, true);
  // the next pass the same day removes nothing and writes nothing new
  const again = await PF.pass('start', { now: NOW + 6 * 60000 });
  assert.equal(again.records, 0);
  assert.deepEqual(titlesOf(oil.id, 'aziza'), ['Huile de tournesol']);
});

test('Fix A2: the re-check reads the shop\'s shelf from the cached catalogue — a hair oil whose words alone pass goes too', async () => {
  await phone();
  only('aziza');
  const oil = product('Huile', {}, false); // not on the list: no pass checks it
  await PF.pass('start', { now: NOW }); // reads this week's catalogue
  stored('hairolive', oil.id, HAIR_OLIVE.name, { sku: HAIR_OLIVE.sku, packQty: 200 });
  assert.ok(M.sure(oil, { title: HAIR_OLIVE.name, brand: 'CAPILIA' }), 'its words alone pass');
  assert.equal(await PF.recheck({ now: NOW + DAY }), 1);
  assert.equal(S.get('prices', 'hairolive'), null);
});

// ---------- a pick of such an article ----------
test('Fix A2: a pick joins the product of a stored price only when that match is sure, or the household edited or picked it — else the article is a product of its own', async () => {
  await phone();
  only(); // no check runs
  const oil = product('Huile');
  stored('wrong1', oil.id, 'Huile cheveux nutrition intense', { sku: '91000006', barcode: '6190000000123' });
  const pick = (choice) => addChosen(Object.assign({ kind: 'catalogue', productId: null, feed: 'aziza' }, choice));
  const hair = pick({ name: 'Huile cheveux nutrition intense', brand: 'CAPILIA', packQty: 250, packUnit: 'ml', sku: '91000006' });
  assert.notEqual(hair.product.id, oil.id, 'never merged into the household\'s cooking oil');
  assert.equal(hair.created, true);
  assert.equal(hair.product.name, 'Huile cheveux nutrition intense');
  assert.deepEqual(hair.item.pickedFrom, { feed: 'aziza', sku: '91000006' });
  // the same article from Open Food Facts (same barcode): not the cooking oil either
  const off = addChosen({ kind: 'off', productId: null, name: 'Huile cheveux nutrition intense', brand: 'CAPILIA', barcode: '6190000000123', feed: 'off', sku: '6190000000123' });
  assert.notEqual(off.product.id, oil.id);
  // a sure match: the household's product
  stored('right1', oil.id, 'Huile de tournesol', { brand: 'SOLARA', packQty: 1, packUnit: 'l', sku: '91000001' });
  assert.equal(pick({ name: 'Huile de tournesol', brand: 'SOLARA', packQty: 1, packUnit: 'l', sku: '91000001' }).product.id, oil.id);
  // a wrong match the household confirmed: edited, picked, or the article one of its items was picked from
  stored('edited1', oil.id, 'Huile kératine soin', { sku: '91000007', editedAt: NOW });
  assert.equal(pick({ name: 'Huile kératine soin', brand: 'CAPILIA', sku: '91000007' }).product.id, oil.id);
  stored('picked1', oil.id, 'Huile kératine éclat', { sku: '91000008', picked: true });
  assert.equal(pick({ name: 'Huile kératine éclat', brand: 'CAPILIA', sku: '91000008' }).product.id, oil.id);
  stored('fromlist', oil.id, 'Huile soin éclat', { sku: '91000009' });
  S.put('listItems', { listId: 'list_home', productId: oil.id, name: 'Huile', qty: 1, unit: 'unit', done: true, pickedFrom: { feed: 'aziza', sku: '91000009' }, createdAt: NOW });
  assert.equal(pick({ name: 'Huile soin éclat', brand: 'CAPILIA', sku: '91000009' }).product.id, oil.id);
});

test('Fix A2: the record written for a pick is marked as picked — the re-check never removes it', async () => {
  await phone();
  only('aziza');
  const res = addChosen({ kind: 'catalogue', productId: null, name: 'Huile cheveux nutrition intense', brand: 'CAPILIA', packQty: 250, packUnit: 'ml', feed: 'aziza', sku: HAIR.sku });
  await PF.checkProduct(res.product.id, { reason: 'picked', pick: { feed: 'aziza', sku: HAIR.sku }, now: NOW });
  const recs = S.all('prices').filter((r) => r.productId === res.product.id && r.sku === HAIR.sku);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].picked, true);
  // even once the item is gone and whatever the matcher says
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  assert.equal(await PF.recheck({ now: NOW + DAY }), 0);
  assert.ok(S.get('prices', recs[0].id));
});
