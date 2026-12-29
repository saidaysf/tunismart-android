// Ben Yaghlane connector (js/app/feeds/benyaghlane.js): the promotions of its online shop, read from the TikTak API its
// own pages use; and the Promotions list (js/app/promolist.js) with products running low at home (28/12). Run with:  node --test tests/
// Self-contained: an in-memory phone storage and a fake network for fetch(); every answer comes from the synthetic
// fixtures tests/fixtures/feeds/benyaghlane-*.json (invented articles). Nothing leaves the process.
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

const clock = { t: 0 };
const net = { calls: [], handler: null };
function reply(status, body, type) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return { status, body: text, headers: { 'content-type': type || (text.charAt(0) === '<' ? 'text/html' : 'application/json') } };
}
globalThis.fetch = function (url, init) {
  init = init || {};
  const call = { url: String(url), method: init.method || 'GET', credentials: init.credentials, headers: init.headers || {}, t: clock.t };
  net.calls.push(call);
  const r = net.handler ? net.handler(call) : null;
  if (!r) return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, url: call.url, headers: { get: (k) => r.headers[k] || null }, text: () => Promise.resolve(r.body) });
};
delete globalThis.TuniSmartNative; // a page with CORS: no phone app needed

['core/bridge.js', 'data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js',
  'app/feeds/aziza.js', 'app/feeds/benyaghlane.js', 'app/promolist.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, pricefeed: PF, net: NET, feeds: FEEDS } = TS;
const BY = FEEDS.benyaghlane;

const API = 'https://api.tiktak.space/api/v1/';
function shop(over) {
  over = over || {};
  return function (call) {
    const u = call.url;
    for (const k of Object.keys(over)) if (u.indexOf(k) !== -1) return over[k](call);
    if (u.indexOf(API + 'categories-read/?') === 0) return reply(200, fixture('benyaghlane-categories.json'));
    if (u.indexOf(API + 'products-read/?') === 0) {
      if (/has_category=900001&/.test(u) && /&page=1&/.test(u)) return reply(200, fixture('benyaghlane-promos-p1.json'));
      if (/has_category=900001&/.test(u) && /&page=2&/.test(u)) return reply(200, fixture('benyaghlane-promos-p2.json'));
      return reply(200, fixture('benyaghlane-empty.json'));
    }
    return null;
  };
}
const NOW = new Date(2026, 11, 28, 10, 0, 0).getTime();
const HOUR = 3600000;
async function phone(handler) {
  await S.reset();
  A.bootstrap(null);
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  await S.flush();
  PF._reset();
  clock.t = NOW;
  NET._reset({ now: () => clock.t, sleep: (ms) => { clock.t += ms; return Promise.resolve(); } });
  net.calls = [];
  net.handler = handler || shop();
  PF.setEnabled('aziza', false); // the other feed of this file says nothing here
  TS.promolist._reset();
}
let seq = 0;
function product(name, extra) {
  const p = S.put('products', Object.assign({ id: 'p_by_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, createdAt: Date.now() }, extra || {}));
  S.put('listItems', { listId: 'list_home', productId: p.id, name, qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  return p;
}
const records = (pid) => S.all('prices').filter((r) => r.feed === 'benyaghlane' && (!pid || r.productId === pid));
const calls = () => net.calls.filter((c) => c.url.indexOf(API) === 0);

test('BY1: the promotions category is found by its name in the shop\'s category list; shelves by id', () => {
  const c = BY.parseCategories(JSON.parse(fixture('benyaghlane-categories.json')));
  assert.equal(c.promo, '900001');
  assert.equal(c.names['900010'], 'Café');
  assert.equal(BY.parseCategories({ results: [{ id: 1, name: 'Nos promos', active: false }] }).promo, null, 'a category switched off is not used');
  assert.equal(BY.parseCategories({ nope: 1 }), null);
  assert.match(BY.promosUrl('900001', 2), /^https:\/\/api\.tiktak\.space\/api\/v1\/products-read\/\?company=5LpPD0L&active=true&no_parent=true&show-children=false&has_category=900001&size=50&page=2&ordering=name$/);
});

test('BY2: only real promotions one can buy online: amount or percentage, in stock, on the website, a known kind of discount', () => {
  const p1 = BY.parseItems(JSON.parse(fixture('benyaghlane-promos-p1.json')), NOW, {});
  const p2 = BY.parseItems(JSON.parse(fixture('benyaghlane-promos-p2.json')), NOW, { 900010: 'Café' });
  assert.equal(p1.pages, 2);
  assert.deepEqual(p1.items.map((i) => i.title), ['LAIT DEMI ECREME TESTLAIT 1L', 'HUILE CHEVEUX ARGAN EXEMPLE 100ML', 'HUILE DE TOURNESOL EXEMPLE 1L'],
    'no discount (cheese) and out of stock online (butter) are left out');
  assert.deepEqual(p2.items.map((i) => i.title), ['CAFE MOULU EXEMPLE 250G'], 'an unknown kind of discount and an article switched off are left out');
  const milk = p1.items[0], oil = p1.items[2], coffee = p2.items[0];
  assert.deepEqual([milk.price, milk.regularPrice, milk.promo.refPrice, milk.promo.kind, milk.promo.refFrom], [1.4, 1.6, 1.6, 'discount', 'site']);
  assert.equal(oil.price, 5.85, '6.500 less 10 %');
  assert.deepEqual([milk.source, milk.indicative, milk.retailer, milk.feed, milk.sku, milk.barcode], ['online', true, 'benyaghlane', 'benyaghlane', '900101', '6199990001234']);
  assert.equal(milk.validFrom, undefined); assert.equal(milk.validTo, undefined, 'the site gives no dates: none is invented');
  assert.deepEqual([milk.packQty, milk.packUnit], [1, 'l']);
  assert.equal(milk.url, 'https://shop.benyaghlane.tn/');
  assert.equal(coffee.category, 'Café');
  assert.equal(coffee.image, 'https://cloudtiktak.com/media/static/media/test_thumb.webp');
  assert.match(milk.promo.text, /^Ben Yaghlane online shop · −0\.200 DT \(−13%\)$/);
  assert.equal(BY.promoPrice(5, 5, 'fixed_amount'), null, 'a discount of the whole price is not a price');
  assert.equal(BY.promoPrice(5, 100, 'percentage'), null);
  assert.equal(BY.parseItem({ id: 1, name: 'X', price: 2, discount: 0.5, discount_type: 'fixed_amount', photo_thumb: 'https://evil.example/x.webp' }, NOW, {}).image, '');
});

test('BY3: read at most twice a day, 2 s apart, every page; the category list once a week', async () => {
  await phone();
  const milk = product('Lait demi-écrémé');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.deepEqual(calls().map((c) => c.url.replace(API, '').replace(/\?.*?(has_category=\d+).*?(page=\d+).*/, '?$1&$2').replace(/\?company.*/, '')),
    ['categories-read/', 'products-read/?has_category=900001&page=1', 'products-read/?has_category=900001&page=2']);
  const ts = calls().map((c) => c.t);
  assert.ok(ts.slice(1).every((t, i) => t - ts[i] >= 2000), 'paced: ' + ts.map((t) => t - NOW));
  assert.ok(calls().every((c) => c.method === 'GET' && c.credentials !== 'include'), 'GET, no cookies');
  // six hours later, an item added: nothing asked (a "Check now" may read again, as for Aziza, 5 minutes after a read)
  clock.t = NOW + 6 * HOUR;
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW + 6 * HOUR });
  assert.equal(calls().length, 3);
  // thirteen hours later: the articles again, not the category list
  clock.t = NOW + 13 * HOUR;
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW + 13 * HOUR });
  assert.equal(calls().length, 5);
  assert.ok(calls().slice(3).every((c) => /products-read/.test(c.url)));
  // a "Check now" two minutes after that read: nothing asked; ten minutes after: read again
  clock.t = NOW + 13 * HOUR + 2 * 60000;
  await PF.checkProduct(milk.id, { reason: 'manual', now: clock.t });
  assert.equal(calls().length, 5);
  clock.t = NOW + 13 * HOUR + 10 * 60000;
  await PF.checkProduct(milk.id, { reason: 'manual', now: clock.t });
  assert.equal(calls().length, 7);
});

test('BY4: a matched promotion becomes a website price of Ben Yaghlane: indicative, the normal price the shop\'s claim', async () => {
  await phone();
  const milk = product('Lait demi-écrémé'), oil = product('Huile de tournesol'), coffee = product('Café moulu');
  for (const p of [milk, oil, coffee]) await PF.checkProduct(p.id, { reason: 'added', now: NOW });
  const r = records(milk.id);
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].sellerId, r[0].source, r[0].indicative, r[0].price, r[0].regularPrice, r[0].promo.kind, r[0].promo.refPrice, r[0].promo.refFrom],
    ['benyaghlane', 'online', true, 1.4, 1.6, 'discount', 1.6, 'site']);
  assert.equal(r[0].validFrom, undefined);
  assert.equal(r[0].checkedAt, new Date(NOW).toISOString());
  assert.equal(r[0].url, 'https://shop.benyaghlane.tn/');
  assert.deepEqual(records(oil.id).map((x) => x.title), ['HUILE DE TOURNESOL EXEMPLE 1L'], 'never the hair oil');
  assert.equal(records(coffee.id).length, 1);
  assert.equal(PF.stateFor(milk.id).benyaghlane.result, 'ok');
  const st = TS.prices.status(r[0], new Date(NOW), milk.category);
  assert.equal(st.kind, 'online', 'a website price, never "official" nor a verified promotion');
});

test('BY5: a refusal or an error says so; what was read before stays, with its own check time', async () => {
  await phone(shop({ 'products-read': () => reply(500, '{}') }));
  const milk = product('Lait demi-écrémé');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  assert.equal(PF.stateFor(milk.id).benyaghlane.result, 'error');
  assert.equal(records(milk.id).length, 0);
  // read once, then the site refuses: the articles read stay (checked at their own time)
  await phone();
  const m2 = product('Lait demi-écrémé');
  await PF.checkProduct(m2.id, { reason: 'added', now: NOW });
  net.handler = shop({ 'products-read': () => reply(403, '<html><title>Just a moment...</title><div id="cf-challenge"></div></html>', 'text/html') });
  clock.t = NOW + 13 * HOUR;
  await PF.checkProduct(m2.id, { reason: 'manual', now: NOW + 13 * HOUR });
  assert.equal(PF.stateFor(m2.id).benyaghlane.result, 'ok', 'matched against the articles read before');
  assert.ok(records(m2.id).length === 1 && records(m2.id)[0].checkedAt === new Date(NOW).toISOString(), 'never shown as checked again');
});

test('BY6: the deals engine counts a saving only against another price the household has', async () => {
  await phone();
  const milk = product('Lait demi-écrémé', { packQty: 1, packUnit: 'l' });
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const listId = 'list_home';
  let ev = TS.promos.evaluate(S.snapshot(), listId, { now: new Date(NOW) });
  assert.equal(ev.deals.filter((d) => d.sellerId === 'benyaghlane').length, 0, 'only the shop\'s own "was" price: not counted');
  // the household's own price elsewhere: 1.550 DT at Carrefour → a real saving of 0.150 DT
  A.addPrice(milk.id, { sellerId: 'carrefour', price: 1.55, packQty: 1, packUnit: 'l', source: 'verified', date: TS.util.isoDate(new Date(NOW)) });
  ev = TS.promos.evaluate(S.snapshot(), listId, { now: new Date(NOW) });
  const d = ev.deals.filter((x) => x.sellerId === 'benyaghlane')[0];
  assert.ok(d, JSON.stringify(ev.ignored.map((x) => [x.sellerId, x.verdict, x.reason])));
  assert.equal(TS.util.round(d.saving, 3), 0.15);
  assert.equal(d.refKind, 'alternative');
});

// ---------- the Promotions list and the stock at home (28/12) ----------
/** A product the household tracks at home, with 1 left and a reorder level of 2: running low. */
function lowProduct(name) {
  const p = S.put('products', { id: 'p_by_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, trackStock: true, reorderAt: 2, createdAt: Date.now() });
  A.addStock(p.id, { qty: 1, unit: 'unit' });
  return p;
}
const daysAgo = (n) => TS.util.isoDate(new Date(NOW - n * 86400000));

test('PL1: promotions() gives every promotion read and not over; a price that is no promotion is not one', async () => {
  await phone();
  const milk = product('Lait demi-écrémé');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const rows = PF.promotions({ now: NOW });
  assert.deepEqual(rows.map((r) => r.title).sort(), ['CAFE MOULU EXEMPLE 250G', 'HUILE CHEVEUX ARGAN EXEMPLE 100ML', 'HUILE DE TOURNESOL EXEMPLE 1L', 'LAIT DEMI ECREME TESTLAIT 1L']);
  assert.ok(rows.every((r) => r.validity === 'current' && r.statusKind === 'online' && /indicative/i.test(r.statusLabel)), JSON.stringify(rows.map((r) => r.statusLabel)));
  PF.setEnabled('benyaghlane', false);
  assert.equal(PF.promotions({ now: NOW }).length, 0, 'a feed switched off: none of its promotions');
});

test('PL2: each promotion is said for what it means: on the list, running low at home, bought before — then the rest', async () => {
  await phone();
  const milk = product('Lait demi-écrémé');
  const coffee = lowProduct('Café moulu');
  const oil = S.put('products', { id: 'p_by_oil', name: 'Huile de tournesol', category: 'pantry', aliases: [], pref: {}, createdAt: Date.now() });
  S.put('purchases', { id: 'pu_by_1', date: daysAgo(30), sellerId: 'aziza', lines: [{ productId: oil.id, qtyBase: 1, base: 'l', paid: 6.5 }] });
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const d = TS.promolist.build({ now: NOW });
  assert.deepEqual(d.counts, { list: 1, low: 1, bought: 1, all: 4, upcoming: 0 });
  assert.deepEqual(d.rows.map((r) => [r.item.title, r.why, r.product]), [
    ['LAIT DEMI ECREME TESTLAIT 1L', 'list', 'Lait demi-écrémé'],
    ['CAFE MOULU EXEMPLE 250G', 'low', 'Café moulu'],
    ['HUILE DE TOURNESOL EXEMPLE 1L', 'bought', 'Huile de tournesol'],
    ['HUILE CHEVEUX ARGAN EXEMPLE 100ML', null, '']
  ]);
  assert.ok(d.rows[0].itemId, 'the list row knows its item');
  assert.equal(d.rows[1].productId, coffee.id);
  assert.deepEqual(d.shops, [{ id: 'benyaghlane', n: 4 }]);
  // remembered until something changes
  assert.equal(TS.promolist.build({ now: NOW }), d);
  S.put('listItems', { listId: 'list_home', productId: coffee.id, name: coffee.name, qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  const d2 = TS.promolist.build({ now: NOW });
  assert.notEqual(d2, d);
  assert.deepEqual([d2.counts.list, d2.counts.low], [2, 0], 'on the list now: said as on the list');
  assert.deepEqual(TS.promolist.forProduct(coffee.id, { now: NOW }).map((r) => r.item.title), ['CAFE MOULU EXEMPLE 250G']);
});

test('PL3: products running low at home are checked by the quiet pass and judged on the Plan, marked "low at home"', async () => {
  await phone();
  const coffee = lowProduct('Café moulu');
  coffee.packQty = 250; coffee.packUnit = 'g'; S.put('products', coffee);
  // not on any list: the quiet pass still looks after it
  await PF.pass('start', { now: NOW });
  assert.equal(records(coffee.id).length, 1, 'its Ben Yaghlane promotion is written');
  // with the household's own price elsewhere, the promotion is a deal for its stock
  A.addPrice(coffee.id, { sellerId: 'carrefour', price: 9.9, packQty: 250, packUnit: 'g', source: 'verified', date: TS.util.isoDate(new Date(NOW)) });
  const ev = TS.promos.evaluate(S.snapshot(), 'list_home', { now: new Date(NOW) });
  const d = ev.deals.filter((x) => x.productId === coffee.id)[0];
  assert.ok(d, JSON.stringify(ev.ignored.map((x) => [x.productId, x.verdict, x.reason])));
  assert.deepEqual([d.onList, d.lowAtHome, d.sellerId], [false, true, 'benyaghlane']);
  assert.equal(TS.util.round(d.saving, 3), 1.1);
});

test('PL4: after a price check, only promotions for the list or the stock not said before are announced', async () => {
  await phone();
  const milk = product('Lait demi-écrémé');
  lowProduct('Café moulu');
  await PF.checkProduct(milk.id, { reason: 'added', now: NOW });
  const d = TS.promolist.build({ now: NOW });
  const a = TS.promolist.announcement(d, null);
  assert.equal(a.text, 'New promotions: 1 for your list · 1 for things running low at home');
  assert.equal(a.keys.length, 2);
  assert.equal(TS.promolist.announcement(d, { keys: a.keys }), null, 'said once');
  const b = TS.promolist.announcement(d, { keys: a.keys.slice(0, 1) });
  assert.equal(b.n, 1);
  assert.match(b.text, /^New promotion: 1 for things running low at home$/);
  // matching is remembered: ticking an item does not match the promotions again
  const t0 = process.hrtime.bigint();
  S.put('listItems', { listId: 'list_home', name: 'Pain', qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  const d2 = TS.promolist.build({ now: NOW });
  assert.notEqual(d2, d);
  assert.deepEqual(d2.counts, d.counts);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 50, 'rebuilt from the remembered matches');
});
