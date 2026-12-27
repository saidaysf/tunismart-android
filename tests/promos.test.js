// Promotion intelligence (track C: js/engine/promos.js, js/ui/planx.js, the Lists chip) — run with:  node --test
// Synthetic data only: no network, no real shop prices.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const { engine: E, promos: PR } = TS;

const NOW = new Date(2026, 11, 26); // Saturday 26 Dec 2026
const close = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'r' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true },
  { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 },
  { id: 'mg', name: 'MG', type: 'supermarket', distanceKm: 2 },
  { id: 'monoprix', name: 'Monoprix', type: 'supermarket', distanceKm: 2 }
];
// The extra-stop rule set by the household (1 DT).
const TRANSPORT = { costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' };
function snap(products, prices, items, extra) {
  return Object.assign({
    household: { budget: { monthly: 750 }, adults: 2, transport: TRANSPORT, convenientSellerId: 'carrefour' }, sellers: SELLERS, products, prices,
    listItems: items.map((i) => Object.assign({ listId: 'L' }, i)), lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: []
  }, extra || {});
}
const evaluate = (s, opts) => PR.evaluate(s, 'L', Object.assign({ now: NOW }, opts || {}));
const OIL = { id: 'oil', name: 'Huile', category: 'pantry', packQty: 1, packUnit: 'l' };

test('fake discount: a "−20%" whose price per kg is still above another shop’s normal price is ignored, with the reason', () => {
  const products = [{ id: 'cof', name: 'Café', category: 'pantry', packQty: 0.25, packUnit: 'kg' }];
  const prices = [rec({ productId: 'cof', price: 8.0, packQty: 250, packUnit: 'g' }),
    rec({ productId: 'cof', sellerId: 'mg', price: 8.4, packQty: 250, packUnit: 'g', promo: { kind: 'discount', refPrice: 10.5, expires: '2026-12-30' } })];
  const s = snap(products, prices, [{ id: 'i1', productId: 'cof', name: 'Café', qty: 1, unit: 'unit' }]);
  const r = evaluate(s);
  assert.deepEqual(r.deals, []);
  assert.equal(r.ignored.length, 1);
  const d = r.ignored[0];
  assert.equal(d.verdict, 'fake'); assert.equal(d.sellerId, 'mg'); assert.ok(!d.counted);
  assert.match(d.reason, /^Still dearer per kg than Carrefour’s normal price \(33\.600 DT\/kg vs 32\.000 DT\/kg\) — not a real saving/);
  assert.equal(PR.tagFor(s.listItems[0], s, { now: NOW }), null, 'no chip on the list row');
  assert.deepEqual(r.byShop, []);
});

test('inflated reference: a "was" price above what the household usually pays is not a saving (fake), a real drop below it is only weak', () => {
  const products = [{ id: 'caf', name: 'Café Bondin', category: 'pantry' }];
  const hist = [rec({ productId: 'caf', brand: 'Bondin', price: 5.0, date: '2026-11-20' }), rec({ productId: 'caf', brand: 'Bondin', price: 5.0, date: '2026-12-01' })];
  const items = [{ id: 'i1', productId: 'caf', name: 'Café', qty: 1, unit: 'unit' }];
  let s = snap(products, hist.concat([rec({ productId: 'caf', brand: 'Bondin', price: 5.0, promo: { kind: 'discount', refPrice: 7.0, expires: '2026-12-31' } })]), items);
  let r = evaluate(s);
  assert.deepEqual(r.deals, []);
  assert.equal(r.ignored[0].verdict, 'fake');
  assert.ok(r.ignored[0].flags.indexOf('inflated-reference') !== -1);
  assert.match(r.ignored[0].reason, /looks inflated: you usually pay 5\.000 DT, the tag claims 7\.000 DT/);
  // 4.500 DT with the same inflated tag: 10 % below usual — counted, but not called genuine
  s = snap(products, hist.concat([rec({ productId: 'caf', brand: 'Bondin', price: 4.5, promo: { kind: 'discount', refPrice: 7.0, expires: '2026-12-31' } })]), items);
  r = evaluate(s);
  assert.equal(r.deals.length, 1);
  assert.equal(r.deals[0].verdict, 'weak'); assert.equal(r.deals[0].refKind, 'history');
  close(r.deals[0].saving, 0.5);
  assert.match(r.deals[0].reason, /inflated/);
});

test('multi-buys are judged on the need: "4 for 1.600" for one yoghurt is not counted, for four it is; a stock-up only with a known rate of use', () => {
  const yog = (extra) => [Object.assign({ id: 'yog', name: 'Yaourt', category: 'dairy' }, extra || {})];
  const prices = [rec({ productId: 'yog', price: 0.5 }),
    rec({ productId: 'yog', sellerId: 'aziza', price: 0.5, promo: { kind: 'multibuy', multiQty: 4, multiPrice: 1.6, expires: '2026-12-31' } })];
  const item = (qty) => [{ id: 'i1', productId: 'yog', name: 'Yaourt', qty, unit: 'unit' }];
  // one needed: four bought — unknown rate of use
  let r = evaluate(snap(yog(), prices, item(1)));
  assert.deepEqual(r.deals, []);
  assert.equal(r.ignored[0].verdict, 'unneeded');
  assert.match(r.ignored[0].reason, /^Requires buying 4 \(you need 1\) — not counted: how fast you use it is not known yet\.$/);
  // bulk buys off for the product
  r = evaluate(snap(yog({ pref: { allowBulk: false } }), prices, item(1)));
  assert.match(r.ignored[0].reason, /bulk buys are off for this product/);
  // plenty at home
  const inventory = [{ id: 'inv1', productId: 'yog', qty: 12, unit: 'unit', updatedAt: Date.now() }];
  r = evaluate(snap(yog({ consumptionPerWeek: 3.5 }), prices, item(1), { inventory }));
  assert.equal(r.ignored[0].verdict, 'unneeded');
  // four needed: the multi-buy fits the need — 4 × (0.500 − 0.400)
  r = evaluate(snap(yog(), prices, item(4)));
  assert.equal(r.deals.length, 1);
  const d = r.deals[0];
  assert.equal(d.verdict, 'genuine'); assert.equal(d.sellerId, 'aziza'); assert.ok(d.needOk);
  close(d.saving, 0.4); close(d.unitPrice, 0.4); close(d.altUnit, 0.5); assert.equal(d.altSellerId, 'carrefour');
  assert.match(d.text, /^4 for 1\.600 DT · 0\.400 DT each instead of 0\.500 DT each at Carrefour$/);
  // two needed, used one a day (7 a week), dairy keeps 10 days: the two extra are used in time — counted as a stock-up
  r = evaluate(snap(yog({ consumptionPerWeek: 7 }), prices, item(2)));
  assert.equal(r.deals.length, 1);
  assert.ok(r.deals[0].flags.indexOf('stock-up') !== -1); assert.deepEqual(r.deals[0].tags, ['buy 4']);
  close(r.deals[0].saving, 0.4);
  assert.match(r.deals[0].text, /Buy 4 \(you need 2\); you use about 7 units a week/);
  // used one a week: four would go off first
  r = evaluate(snap(yog({ consumptionPerWeek: 1 }), prices, item(2)));
  assert.match(r.ignored[0].reason, /would likely go off before you use it/);
});

test('card price: counted only once the household ticked "We qualify"; until then listed with what it would save', () => {
  const products = [{ id: 'caf', name: 'Café moulu', category: 'pantry' }];
  const card = (met) => rec({ id: 'cardrec', productId: 'caf', price: 4.32, promo: { kind: 'conditional', refPrice: 5.4, condition: 'with the Carrefour card', expires: '2026-12-29', met } });
  const items = [{ id: 'i1', productId: 'caf', name: 'Café', qty: 1, unit: 'unit' }];
  const other = rec({ productId: 'caf', sellerId: 'aziza', price: 5.2 });
  let r = evaluate(snap(products, [card(false), other], items));
  assert.deepEqual(r.deals, []);
  const c = r.ignored[0];
  assert.equal(c.verdict, 'conditional'); assert.equal(c.recId, 'cardrec'); assert.ok(!c.counted); assert.equal(c.met, false);
  assert.match(c.reason, /^Only with the Carrefour card: would save 0\.88 DT — tick “We qualify” on this price to count it\.$/);
  r = evaluate(snap(products, [card(true), other], items));
  assert.equal(r.deals.length, 1);
  const d = r.deals[0];
  assert.equal(d.kind, 'conditional'); assert.equal(d.met, true); assert.deepEqual(d.tags, ['card']);
  close(d.saving, 0.88); assert.equal(d.altSellerId, 'aziza');
  assert.equal(r.byShop[0].usual, true, 'at the usual shop: no extra trip');
  assert.match(r.byShop[0].verdict.text, /no extra trip/);
});

test('validity: an ended promotion is gone, one ending tomorrow is "expiring soon", one starting later is "not active yet" and never counted', () => {
  const items = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }];
  const reg = rec({ productId: 'oil', price: 6.0, packUnit: 'l' });
  const promo = (p) => rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', date: '2026-12-15', promo: Object.assign({ kind: 'discount', refPrice: 6.0 }, p) });
  // ended on 20 Dec
  let s = snap([OIL], [reg, promo({ expires: '2026-12-20' })], items);
  let r = evaluate(s);
  assert.deepEqual([r.deals, r.ignored, r.upcoming], [[], [], []]);
  assert.equal(PR.checkFor('oil', s, { now: NOW }).text, 'The last promotion recorded ended on 20 Dec.');
  // ends tomorrow
  r = evaluate(snap([OIL], [reg, promo({ expires: '2026-12-27' })], items));
  assert.equal(r.deals.length, 1);
  assert.equal(r.deals[0].expiresSoon, true); assert.equal(r.deals[0].daysLeft, 1); assert.equal(r.deals[0].validTo, '2026-12-27');
  assert.ok(r.deals[0].flags.indexOf('expires-soon') !== -1);
  close(r.deals[0].saving, 3);
  // starts on 2 Jan: announced, not counted, and not used as anyone's alternative
  s = snap([OIL], [reg, promo({ validFrom: '2027-01-02', expires: '2027-01-08' })], items);
  r = evaluate(s);
  assert.deepEqual(r.deals, []);
  assert.equal(r.upcoming.length, 1);
  const u = r.upcoming[0];
  assert.equal(u.verdict, 'upcoming'); assert.equal(u.upcomingFrom, '2027-01-02'); assert.ok(!u.counted);
  assert.equal(u.reason, 'From 2 Jan — not active yet, not counted.');
  assert.equal(PR.tagFor(s.listItems[0], s, { now: NOW }), null);
  // a Sunday-only offer seen on Saturday: from tomorrow
  r = evaluate(snap([OIL], [reg, promo({ days: [0], expires: '2027-01-31' })], items));
  assert.deepEqual(r.deals, []);
  assert.equal(r.upcoming[0].upcomingFrom, '2026-12-27');
  assert.deepEqual(r.upcoming[0].days, [0]);
});

test('upcoming promotions from a shop catalogue (D4: never stored as prices) are announced for the watched products only', () => {
  const items = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }];
  const s = snap([OIL, { id: 'sug', name: 'Sucre', category: 'pantry' }], [rec({ productId: 'oil', price: 6.0, packUnit: 'l' })], items);
  let asked = null;
  const feed = (ids) => {
    asked = ids;
    return [{ productId: 'oil', retailer: 'mg', feed: 'mg', sku: 'h1', title: 'Huile 1 L', price: 4.2, regularPrice: 6.0, packQty: 1, packUnit: 'l', validFrom: '2026-12-30', validTo: '2027-01-05' },
      { productId: 'sug', retailer: 'mg', feed: 'mg', sku: 's1', title: 'Sucre 1 kg', price: 1.0, regularPrice: 1.4, packQty: 1, packUnit: 'kg', validFrom: '2026-12-30' },
      { productId: 'oil', retailer: 'mg', feed: 'mg', sku: 'h2', title: 'Huile 1 L', price: 4.0, regularPrice: 6.0, packQty: 1, packUnit: 'l', validFrom: '2026-12-20' }]; // already started: a price record, not upcoming
  };
  const r = evaluate(s, { upcoming: feed });
  assert.deepEqual(asked, ['oil']);
  assert.equal(r.upcoming.length, 1);
  const u = r.upcoming[0];
  assert.deepEqual([u.productId, u.sellerId, u.recId, u.verdict, u.upcomingFrom, u.title], ['oil', 'mg', null, 'upcoming', '2026-12-30', 'Huile 1 L']);
  close(u.saving, 3.6);
  assert.deepEqual(r.deals, []);
});

test('an exact product is never replaced: another brand’s promotion is ruled out, and the saving is measured against the same brand only', () => {
  const products = [{ id: 'lait', name: 'Lait Délice', category: 'dairy', pref: { mode: 'strict', preferredBrand: 'Délice' } }];
  const prices = [rec({ productId: 'lait', brand: 'Délice', price: 1.35, packUnit: 'l' }),
    rec({ id: 'vita', productId: 'lait', sellerId: 'aziza', brand: 'Vitalait', price: 1.0, packUnit: 'l', promo: { kind: 'discount', refPrice: 1.4, expires: '2026-12-31' } }),
    rec({ productId: 'lait', sellerId: 'monoprix', brand: 'Vitalait', price: 0.9, packUnit: 'l' }),
    rec({ productId: 'lait', sellerId: 'mg', brand: 'Délice', price: 1.2, packUnit: 'l', promo: { kind: 'discount', refPrice: 1.35, expires: '2026-12-31' } })];
  const s = snap(products, prices, [{ id: 'i1', productId: 'lait', name: 'Lait', qty: 6, unit: 'l' }]);
  const r = evaluate(s);
  assert.deepEqual(r.deals.map((d) => d.sellerId), ['mg']);
  assert.equal(r.deals[0].altSellerId, 'carrefour', 'not Monoprix’s cheaper Vitalait');
  close(r.deals[0].saving, 0.9);
  assert.deepEqual(r.ignored, [], 'the Vitalait promotion is not even listed as a deal to judge');
  const ck = PR.checkFor('lait', s, { now: NOW });
  assert.deepEqual(ck.rejected.map((x) => x.recId), ['vita']);
  assert.deepEqual(ck.checks.map((c) => c.sellerId), ['mg']);
  assert.match(ck.text, /^Best: .* at MG saves 0\.90 DT\.$/);
});

test('ranking: a strong deal on a needed staple comes before a small one on an unrelated watched product', () => {
  const products = [OIL, { id: 'chips', name: 'Chips', category: 'snacks', essential: false, watchPromos: true }, { id: 'ric', name: 'Riz', category: 'pantry', packQty: 1, packUnit: 'kg' }];
  const prices = [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-31' } }),
    rec({ productId: 'chips', price: 2.0 }), rec({ productId: 'chips', sellerId: 'aziza', price: 1.4, promo: { kind: 'discount', refPrice: 2.0, expires: '2026-12-31' } }),
    rec({ productId: 'ric', price: 2.0, packUnit: 'kg' }), rec({ productId: 'ric', sellerId: 'mg', price: 1.75, packUnit: 'kg', promo: { kind: 'discount', refPrice: 2.0, expires: '2026-12-31' } })];
  const items = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }, { id: 'i2', productId: 'ric', name: 'Riz', qty: 2, unit: 'kg' }];
  const r = evaluate(snap(products, prices, items));
  assert.deepEqual(r.deals.map((d) => d.productId), ['oil', 'ric', 'chips']);
  assert.deepEqual(r.deals.map((d) => d.onList), [true, true, false]);
  close(r.deals[2].saving, 0.6); close(r.deals[1].saving, 0.5);
  assert.ok(r.deals[0].score > r.deals[1].score && r.deals[1].score > r.deals[2].score);
  assert.equal(r.watched, 3);
});

test('several deals at one shop can make the extra trip worthwhile (against the extra-stop rule)', () => {
  const products = [OIL, { id: 'caf', name: 'Café', category: 'pantry' }];
  const oil = [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 5.25, packUnit: 'l', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-31' } })];
  const caf = [rec({ productId: 'caf', price: 5.0 }), rec({ productId: 'caf', sellerId: 'aziza', price: 3.8, promo: { kind: 'discount', refPrice: 5.0, expires: '2026-12-31' } })];
  const items = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }, { id: 'i2', productId: 'caf', name: 'Café', qty: 1, unit: 'unit' }];
  // one deal at Aziza: 1.500 DT saved, the detour (+3 km, 1.250 DT with the stop) leaves 0.250 DT — below the 1 DT rule
  let s = snap(products, oil, items.slice(0, 1));
  let r = evaluate(s, { plan: E.planList(s, 'L', { now: NOW }) });
  assert.equal(r.byShop.length, 1);
  let b = r.byShop[0];
  assert.deepEqual([b.sellerId, b.deals, b.usual, b.verdict.worth], ['aziza', 1, false, false]);
  close(b.saving, 1.5); close(b.trip.cost, 1.25); close(b.trip.extraKm, 3);
  assert.equal(b.verdict.text, '1.500 DT saved − 1.250 DT travel = 0.250 DT net: below your 1.000 DT rule for an extra stop (+3 km).');
  // two deals there: 2.700 DT saved — worth the trip
  s = snap(products, oil.concat(caf), items);
  r = evaluate(s, { plan: E.planList(s, 'L', { now: NOW }) });
  b = r.byShop[0];
  assert.deepEqual([b.sellerId, b.deals, b.verdict.worth], ['aziza', 2, true]);
  close(b.saving, 2.7);
  assert.equal(b.verdict.text, '2.700 DT saved − 1.250 DT travel = 1.450 DT net: worth the trip (+3 km).');
  assert.ok(r.deals.every((d) => d.shopDeals === 2));
  // the Lists chips: as the shop advertises it, and where
  assert.deepEqual(PR.tagFor(s.listItems[0], s, { now: NOW }), { text: '−13% at Aziza', kind: 'deal', sellerId: 'aziza', saving: r.deals.find((d) => d.itemId === 'i1').saving });
  assert.equal(PR.tagFor(Object.assign({}, s.listItems[0], { done: true }), s, { now: NOW }), null, 'nothing on an item already in the trolley');
  // memoised per snapshot
  assert.equal(PR.evaluate(s, 'L', { now: NOW }).deals, r.deals);
});

test('the item sheet’s promotion check: validity, card, quantity and the real saving, in words', () => {
  const s = snap([OIL], [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-28' } })],
    [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }]);
  const ck = PR.checkFor('oil', s, { now: NOW });
  assert.equal(ck.itemId, 'i1'); assert.equal(ck.onList, true);
  assert.equal(ck.checks.length, 1);
  assert.deepEqual(ck.checks[0].lines.map((l) => [l.label, l.ok, l.text]), [
    ['Validity', true, 'Valid until 28 Dec (2 days left)'],
    ['Card', true, 'No card needed'],
    ['Quantity', true, 'Fits your need (2 L)'],
    ['Real saving', true, '3.00 DT (25%) against Carrefour at 6.000 DT/L']]);
  assert.equal(ck.text, 'Best: Huile 1 L at Aziza saves 3.00 DT.');
  // a product not on the list: judged on its usual quantity
  const off = PR.checkFor('oil', Object.assign({}, s, { listItems: [] }), { now: NOW });
  assert.equal(off.onList, false); assert.equal(off.checks[0].verdict, 'genuine');
});

// ---------- the screens: the deals card on the Plan, the chip on list rows ----------
let ui = null;
function screens() {
  if (ui) return ui;
  const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
  TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), persist: () => {}, writeBatch: () => Promise.resolve(), clearAll: () => Promise.resolve(), mode: () => 'memory' };
  require(path.join(base, 'data', 'store.js'));
  require(path.join(base, 'app', 'actions.js'));
  const el = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
    appendChild() {}, querySelectorAll() { return []; }, querySelector() { return null; }, textContent: '', innerHTML: '' });
  const els = {};
  globalThis.document = { addEventListener() {}, getElementById: (id) => els[id] || (els[id] = el()), querySelector: () => null, querySelectorAll: () => [], createElement: el, body: el(), documentElement: el() };
  TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({}), onStatus() {} };
  require(path.join(base, 'ui', 'core.js'));
  const UI = TS.ui, clicks = {}, onClick = UI.onClick;
  UI.onClick = (n, f) => { clicks[n] = f; onClick(n, f); };
  require(path.join(base, 'ui', 'views.js'));
  require(path.join(base, 'ui', 'sheets.js'));
  require(path.join(base, 'ui', 'planx.js'));
  UI.toast = () => {}; UI.hydrate = () => {}; UI.openSheet = () => {};
  ui = { els, clicks, cart: () => { TS.views.renderCart(); return els['view-cart'].innerHTML; }, lists: () => { TS.views.renderLists(); return els.items.innerHTML; } };
  return ui;
}
const actionsOf = (html) => Array.from(new Set((html.match(/data-action="([^"]+)"/g) || []).map((m) => m.slice(13, -1))));

test('Plan: "Deals for your list" on top, ranked, with what is not counted; every button has a handler; nothing when there is no promotion', () => {
  const { cart, lists, clicks } = screens();
  const S = TS.store, A = TS.actions, today = TS.util.isoDate(new Date()), soon = TS.util.isoDate(TS.util.addDays(new Date(), 5));
  S.put('sellers', { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1 });
  S.put('sellers', { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 });
  S.put('household', { id: 'main', convenientSellerId: 'carrefour', budget: { monthly: 750 }, transport: TRANSPORT });
  S.put('lists', { id: 'LD', name: 'Deals' }); A.setActiveList('LD');
  S.put('products', { id: 'dsel', name: 'Sel', category: 'pantry', aliases: [], pref: {} });
  S.put('prices', { id: 'dsel1', productId: 'dsel', sellerId: 'carrefour', price: 0.6, packQty: 1, packUnit: 'unit', date: today, source: 'verified' });
  S.put('listItems', { id: 'li-sel', listId: 'LD', productId: 'dsel', name: 'Sel', qty: 1, unit: 'unit' });
  let html = cart();
  assert.doesNotMatch(html, /Deals for your list/, 'no promotion: no card');
  assert.match(html, /Estimated total/); assert.match(html, /no live shop catalogue/);
  // a real deal at Aziza and a fake one at Carrefour
  S.put('products', { id: 'dhui', name: 'Huile', category: 'pantry', aliases: [], pref: {}, packQty: 1, packUnit: 'l' });
  S.put('prices', { id: 'dhui1', productId: 'dhui', sellerId: 'carrefour', price: 6.0, packQty: 1, packUnit: 'l', date: today, source: 'verified' });
  S.put('prices', { id: 'dhui2', productId: 'dhui', sellerId: 'aziza', price: 4.5, packQty: 1, packUnit: 'l', date: today, source: 'verified', promo: { kind: 'discount', refPrice: 6.0, expires: soon } });
  S.put('listItems', { id: 'li-hui', listId: 'LD', productId: 'dhui', name: 'Huile', qty: 2, unit: 'l' });
  S.put('products', { id: 'dcaf', name: 'Café', category: 'pantry', aliases: [], pref: {} });
  S.put('prices', { id: 'dcaf1', productId: 'dcaf', sellerId: 'aziza', price: 5.0, packQty: 1, packUnit: 'unit', date: today, source: 'verified' });
  S.put('prices', { id: 'dcaf2', productId: 'dcaf', sellerId: 'carrefour', price: 5.2, packQty: 1, packUnit: 'unit', date: today, source: 'verified', promo: { kind: 'discount', refPrice: 6.5, expires: soon } });
  S.put('listItems', { id: 'li-caf', listId: 'LD', productId: 'dcaf', name: 'Café', qty: 1, unit: 'unit' });
  html = cart();
  const at = html.indexOf('Deals for your list');
  assert.ok(at !== -1 && at < html.indexOf('Estimated total'), 'the card is above the summary');
  assert.match(html, /<span class="deal-rank">1<\/span><div class="deal-body"><button class="deal-title" data-action="open-item" data-id="li-hui"><b>Huile 1 L<\/b> <span class="small muted">· Aziza<\/span>/);
  assert.match(html, /<span class="chip green">save 3\.00 DT<\/span>/);
  assert.match(html, /<summary>1 not counted<\/summary>/);
  assert.match(html, /Still dearer per unit than Aziza’s normal price/);
  assert.match(html, /Aziza: 1 deal = 3\.000 DT<\/b>3\.000 DT saved − 1\.250 DT travel = 1\.750 DT net: worth the trip/);
  assert.doesNotMatch(html, /deal-branch/, 'no branch sheet loaded: no "Choose the branch" button');
  assert.match(html, /Estimated total/); assert.match(html, /no live shop catalogue/);
  actionsOf(html).forEach((a) => assert.ok(clicks[a], 'handler for ' + a));
  // with the branch sheet (track B): the button opens it for that shop
  let opened = null;
  TS.branchsheet = { open: (o) => { opened = o; } };
  html = cart();
  assert.match(html, /<button class="linkbtn" data-action="deal-branch" data-seller="aziza">Choose the branch<\/button>/);
  clicks['deal-branch']({ getAttribute: (k) => (k === 'data-seller' ? 'aziza' : null) });
  assert.deepEqual(opened, { sellerId: 'aziza', mode: 'pick' });
  delete TS.branchsheet;
  // the list row of the item with the deal gets the chip, the others none
  const rows = lists();
  assert.match(rows, /<span class="chip deal-tag green">−25% at Aziza<\/span>/);
  assert.equal((rows.match(/deal-tag/g) || []).length, 1);
  actionsOf(rows).forEach((a) => assert.ok(clicks[a], 'handler for ' + a));
});

// ---------- review (track C): regressions for the defects found ----------
test('review: a saving measured against an old or estimated price elsewhere is not confirmed (≈, never genuine); a tag’s “was” price is never the price elsewhere', () => {
  const items = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }];
  const deal = () => rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-31' } });
  // the only other price: seen at Carrefour 90 days ago
  let r = evaluate(snap([OIL], [rec({ productId: 'oil', price: 6.0, packUnit: 'l', date: '2026-09-27' }), deal()], items));
  assert.equal(r.deals.length, 1);
  let d = r.deals[0];
  assert.deepEqual([d.verdict, d.firm, d.refKind, d.altSellerId, d.altCurrent, !!d.counted], ['weak', false, 'alternative', 'carrefour', false, true]);
  assert.ok(d.flags.indexOf('old-reference') !== -1);
  close(d.saving, 3);
  assert.match(d.reason, /^Compared with an older price at Carrefour \(Old price · [^)]+\) — the saving is not confirmed\.$/);
  // an estimate
  r = evaluate(snap([OIL], [rec({ productId: 'oil', price: 6.0, packUnit: 'l', source: 'estimate' }), deal()], items));
  assert.deepEqual([r.deals[0].verdict, r.deals[0].firm], ['weak', false]);
  assert.equal(r.deals[0].reason, 'Compared with an estimated price at Carrefour (Estimate) — the saving is not confirmed.');
  // a current verified price there: confirmed, genuine (as before)
  r = evaluate(snap([OIL], [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), deal()], items));
  assert.deepEqual([r.deals[0].verdict, r.deals[0].firm], ['genuine', true]);
  // the promotion's own price is old: not firm either
  r = evaluate(snap([OIL], [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), Object.assign(deal(), { date: '2026-09-27' })], items));
  assert.deepEqual([r.deals[0].verdict, r.deals[0].firm], ['weak', false]);
  // all that is left of Carrefour's ended discount is its tag's "was 7.000": the shop's claim, not a price at Carrefour
  r = evaluate(snap([OIL], [rec({ productId: 'oil', price: 5.0, packUnit: 'l', date: '2026-12-01', promo: { kind: 'discount', refPrice: 7.0, expires: '2026-12-10' } }), deal()], items));
  assert.deepEqual(r.deals, []);
  assert.equal(r.ignored.length, 1);
  assert.deepEqual([r.ignored[0].sellerId, r.ignored[0].refKind, !!r.ignored[0].counted], ['aziza', 'claimed', false]);
  assert.doesNotMatch(r.ignored[0].text, /Carrefour/);
});

test('review: a promotion recorded ahead of its first day stays announced when the price module leaves it out of the offers (track A2b); a first day on the record counts too', () => {
  const P = TS.prices, latest = P.latestOffers, U = TS.util;
  const items = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }];
  const reg = rec({ productId: 'oil', price: 6.0, packUnit: 'l' });
  const ahead = (o, p) => rec(Object.assign({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', date: '2026-12-15' }, o,
    { promo: Object.assign({ kind: 'discount', refPrice: 6.0, expires: '2027-01-08' }, p) }));
  // as track A2b's P.latestOffers: a record whose promotion has not started is no offer at all
  P.latestOffers = function (records, now, category) {
    return latest.call(this, records.filter((x) => { const st = (x.promo && x.promo.validFrom) || x.validFrom; return !(st && U.isoDate(st) > U.isoDate(now)); }), now, category);
  };
  try {
    // entered twice (a correction): announced once, from the latest entry
    const older = ahead({ date: '2026-12-14', price: 4.8 }, { validFrom: '2027-01-02' }), newer = ahead({}, { validFrom: '2027-01-02' });
    let r = evaluate(snap([OIL], [reg, older, newer], items));
    assert.deepEqual(r.deals, []);
    assert.equal(r.upcoming.length, 1);
    const u = r.upcoming[0];
    assert.deepEqual([u.recId, u.sellerId, u.upcomingFrom, u.verdict, !!u.counted, u.firm], [newer.id, 'aziza', '2027-01-02', 'upcoming', false, false]);
    close(u.saving, 3);
    assert.equal(u.reason, 'From 2 Jan — not active yet, not counted.');
    // at a shop switched off: nothing
    r = evaluate(Object.assign(snap([OIL], [reg, newer], items), { sellers: SELLERS.map((x) => (x.id === 'aziza' ? Object.assign({}, x, { disabled: true }) : x)) }));
    assert.deepEqual(r.upcoming, []);
  } finally { P.latestOffers = latest; }
  // the first day on the price record (a weekly catalogue price), none on its promotion: not a deal yet, announced
  const rf = ahead({ validFrom: '2027-01-02' }, {});
  const r2 = evaluate(snap([OIL], [reg, rf], items));
  assert.deepEqual(r2.deals, []);
  assert.deepEqual(r2.upcoming.map((x) => [x.recId, x.upcomingFrom]), [[rf.id, '2027-01-02']]);
});

// A stand-in for track B's TS.trip: per-shop road km, the route home → shops → home as "2 × the farthest + the others".
const TRIP_KM = { carrefour: 1.5, aziza: 2.5, mg: 3, monoprix: 3 };
const tripRoute = (ids) => { const ds = ids.map((id) => TRIP_KM[id]).sort((a, b) => b - a); return ds.length ? 2 * ds[0] + ds.slice(1).reduce((a, b) => a + b, 0) : 0; };
function fakeTrip() {
  return {
    context: (tr, byId, uid) => ({ home: tr.home || null, mode: tr.mode || 'car', sellersById: byId, usualId: uid || null,
      usual: uid && byId[uid] && byId[uid].lat != null ? { lat: byId[uid].lat, lng: byId[uid].lng } : null }),
    extra: (stops, ctx) => {
      if (!ctx.home) return null;
      const ids = ctx.withUsual === false || !ctx.usualId ? stops.slice() : Array.from(new Set(stops.concat([ctx.usualId])));
      const km = tripRoute(ids), baseKm = ctx.usualId ? tripRoute([ctx.usualId]) : 0, walking = ctx.mode === 'walk', perKm = walking ? 0 : 0.2;
      return { mode: ctx.mode, walking, km, baseKm, extraKm: km - baseKm, minutes: km / 4.5 * 60, extraMinutes: (km - baseKm) / 4.5 * 60, perKm,
        cost: (km - baseKm) * perKm, tripCost: km * perKm, fuelCost: walking ? null : (km - baseKm) * perKm, assumedDistance: [] };
    },
    settings: (hh) => ({ minExtraStopSaving: ((hh && hh.transport) || {}).minExtraStopSaving, maxWalkKm: ((hh && hh.transport) || {}).maxWalkKm || 3 }),
    pointOf: (x) => (x && x.lat != null ? { lat: x.lat, lng: x.lng } : null)
  };
}

test('review: the extra trip to a deal shop is measured on the map only when the plan is (home set, the usual shop on the map); on foot a stop far out of the way is not worth it', () => {
  const HOME = { lat: 36.81, lng: 10.17 };
  const onMap = SELLERS.map((x) => (x.id === 'carrefour' ? Object.assign({}, x, { lat: 36.8, lng: 10.18 }) : x));
  const at = (sellers, tx) => Object.assign(snap([OIL], [], []), { sellers, household: { transport: Object.assign({}, TRANSPORT, tx || {}), convenientSellerId: 'carrefour' } });
  let got = null;
  TS.trip = Object.assign(fakeTrip(), { verdict: (saving, ext, rule, opts) => { got = opts; return { worth: false, net: saving, text: 'From the trip module.' }; } });
  try {
    // home and the usual shop on the map: the route there (+3.5 km at 0.200 DT/km)
    let t = PR.tripTo('aziza', at(onMap, { home: HOME }), 'carrefour');
    assert.equal(t.source, 'trip'); close(t.extraKm, 3.5); close(t.cost, 0.7);
    // the usual shop not on the map: the plan's radial model (+3 km, 1.250 DT with the stop) — not the whole trip as extra
    t = PR.tripTo('aziza', at(SELLERS, { home: HOME }), 'carrefour');
    assert.equal(t.source, 'plan'); close(t.extraKm, 3); close(t.cost, 1.25);
    // no home: the same
    assert.equal(PR.tripTo('aziza', at(onMap), 'carrefour').source, 'plan');
    // the trip module's verdict gets the accepted walk (its setting)
    const s = at(onMap, { home: HOME, mode: 'walk', maxWalkKm: 4 });
    assert.equal(PR.walkCapOf(s), 4);
    assert.equal(PR.verdictFor(2, { source: 'trip', walking: true, extraKm: 5 }, 1, 0, PR.walkCapOf(s)).text, 'From the trip module.');
    assert.deepEqual(got, { heavyKg: 0, maxWalkKm: 4 });
  } finally { delete TS.trip; }
  // without the trip module: on foot nothing is charged, but 5 km out of the way is not "worth it"
  let v = PR.verdictFor(2, { source: 'plan', walking: true, extraKm: 5, extraMinutes: 67 }, 1, 0, 3);
  assert.equal(v.worth, false);
  assert.equal(v.text, '+5 km on foot (about 67 min) to save 2.000 DT — more than 3 km out of your way on foot; it may be worth it by car.');
  v = PR.verdictFor(2, { source: 'plan', walking: true, extraKm: 2, extraMinutes: 27 }, 1, 0, 3);
  assert.deepEqual([v.worth, v.text], [true, '+2 km on foot (about 27 min) to save 2.000 DT.']);
  assert.equal(PR.walkCapOf({ household: { transport: { maxWalkKm: 5 } } }), 5);
  assert.equal(PR.walkCapOf({ household: {} }), 3);
  // through evaluate: a walking household, Aziza +3 km out of the way (radial) within 3 km, MG beyond a 2 km cap
  const products = [OIL];
  const prices = [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-31' } })];
  const walk = (cap) => Object.assign(snap(products, prices, [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }]),
    { household: { transport: Object.assign({}, TRANSPORT, { mode: 'walk', costPerKm: 0, perStopCost: 0 }, cap ? { maxWalkKm: cap } : {}), convenientSellerId: 'carrefour' } });
  let b = evaluate(walk()).byShop[0];
  assert.deepEqual([b.sellerId, b.trip.walking, b.trip.extraKm, b.verdict.worth], ['aziza', true, 3, true]);
  b = evaluate(walk(2)).byShop[0];
  assert.equal(b.verdict.worth, false);
  assert.match(b.verdict.text, /more than 2 km out of your way on foot/);
});

test('review: the purchase’s own choices are read with its product (track A1: E.overridesFor(item, product))', () => {
  const products = [{ id: 'lait', name: 'Lait', category: 'dairy' }];
  const prices = [rec({ productId: 'lait', brand: 'Délice', price: 1.35, packUnit: 'l' }),
    rec({ id: 'vita2', productId: 'lait', sellerId: 'aziza', brand: 'Vitalait', price: 1.0, packUnit: 'l', promo: { kind: 'discount', refPrice: 1.4, expires: '2026-12-31' } })];
  const items = [{ id: 'i1', productId: 'lait', name: 'Lait', qty: 6, unit: 'l' }];
  assert.deepEqual(evaluate(snap(products, prices, items)).deals.map((d) => d.recId), ['vita2'], 'no choice made: the other brand’s promotion is a deal');
  const had = Object.prototype.hasOwnProperty.call(E, 'overridesFor'), orig = E.overridesFor, calls = [];
  E.overridesFor = (item, product) => { calls.push([item && item.id, product && product.id]); return { exactBrand: 'Délice' }; };
  try {
    const s = snap(products, prices, items);
    assert.deepEqual(evaluate(s).deals, [], 'Délice picked for this purchase: the Vitalait promotion is ruled out');
    assert.deepEqual(calls[0], ['i1', 'lait']);
    assert.deepEqual(PR.checkFor('lait', s, { now: NOW }).rejected.map((x) => x.recId), ['vita2']);
  } finally { if (had) E.overridesFor = orig; else delete E.overridesFor; }
});

test('review: Plan — a saving not confirmed reads “save ≈”, an old catalogue price keeps its “Old price” chip; a failure leaves the card out, never the Plan', () => {
  const { cart } = screens();
  const U = TS.util, day = (n) => U.isoDate(U.addDays(new Date(), n));
  const s = {
    household: { budget: { monthly: 750 }, transport: TRANSPORT, convenientSellerId: 'carrefour' }, sellers: SELLERS,
    products: [OIL, { id: 'caf', name: 'Café', category: 'pantry' }, { id: 'sug', name: 'Sucre', category: 'pantry', packQty: 1, packUnit: 'kg' }],
    prices: [
      // the oil: Aziza's promotion against a Carrefour price seen 90 days ago
      rec({ productId: 'oil', price: 6.0, packUnit: 'l', date: day(-90) }),
      rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', date: day(0), promo: { kind: 'discount', refPrice: 6.0, expires: day(5) } }),
      // the coffee: MG's catalogue promotion read 70 days ago (still running): an old price
      rec({ productId: 'caf', price: 5.0, date: day(0) }),
      rec({ productId: 'caf', sellerId: 'mg', price: 3.5, date: day(-70), source: 'official', feed: 'mg', promo: { kind: 'discount', refPrice: 5.0, expires: day(10) } }),
      // the sugar: Aziza's catalogue promotion read today
      rec({ productId: 'sug', price: 1.4, packUnit: 'kg', date: day(0) }),
      rec({ productId: 'sug', sellerId: 'aziza', price: 1.0, packUnit: 'kg', date: day(0), source: 'official', feed: 'aziza', promo: { kind: 'discount', refPrice: 1.4, expires: day(6) } })],
    listItems: [{ id: 'v1', listId: 'LV', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }, { id: 'v2', listId: 'LV', productId: 'caf', name: 'Café', qty: 1, unit: 'unit' },
      { id: 'v3', listId: 'LV', productId: 'sug', name: 'Sucre', qty: 1, unit: 'kg' }],
    lists: [{ id: 'LV', name: 'Review' }], inventory: [], purchases: [], events: [], recipes: []
  };
  const html = TS.planx.dealsHtml({ listId: 'LV' }, s);
  const rowOf = (id) => (html.split('<div class="deal">').filter((x) => x.indexOf('data-id="' + id + '"') !== -1)[0] || '');
  assert.match(rowOf('v1'), /<span class="chip green">save ≈ 3\.00 DT<\/span>/);
  assert.match(rowOf('v1'), /Compared with an older price at Carrefour \(Old price · 3 mo ago\) — the saving is not confirmed\./);
  // (integration: the status chip texts are track A2b's — an undated official price over 3 days old reads "Old price · checked …",
  // a current catalogue promotion "Verified promotion · until …" in green; C's "<shop> catalogue" stand-in was for before A2b)
  assert.match(rowOf('v2'), /<span class="chip warn">Old price · checked 2 mo ago<\/span>/);
  assert.doesNotMatch(rowOf('v2'), /MG catalogue/);
  assert.match(rowOf('v2'), /save ≈ 1\.50 DT/);
  assert.match(rowOf('v3'), new RegExp('<span class="chip green">Verified promotion · until ' + TS.prices.dayText(day(6)) + '</span>'));
  assert.match(rowOf('v3'), /<span class="chip green">save 0\.40 DT<\/span>/);
  // a failure while drawing the card: the card is left out (the error in the console), the Plan still draws
  const S = TS.store, A = TS.actions;
  S.put('sellers', { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1 });
  S.put('household', { id: 'main', convenientSellerId: 'carrefour', budget: { monthly: 750 }, transport: TRANSPORT });
  S.put('lists', { id: 'LR', name: 'Review' }); A.setActiveList('LR');
  S.put('products', { id: 'rsel', name: 'Sel', category: 'pantry', aliases: [], pref: {} });
  S.put('prices', { id: 'rsel1', productId: 'rsel', sellerId: 'carrefour', price: 0.6, packQty: 1, packUnit: 'unit', date: day(0), source: 'verified' });
  S.put('listItems', { id: 'li-rsel', listId: 'LR', productId: 'rsel', name: 'Sel', qty: 1, unit: 'unit' });
  const ev = TS.promos.evaluate, err = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    TS.promos.evaluate = () => ({ deals: [null], ignored: [], upcoming: [], byShop: [], watched: 1, shops: 1 });
    assert.equal(TS.planx.dealsHtml({ listId: 'LV' }, s), '');
    const page = cart();
    assert.match(page, /Estimated total/);
    assert.doesNotMatch(page, /Deals for your list/);
    assert.ok(logged.some((l) => /planx/.test(l)), 'the error is logged');
  } finally { TS.promos.evaluate = ev; console.error = err; }
});

// ---------------------------------------------------------------- after the merge (track C's "Tests to add after the merge")
test('after the merge (A2a + A2b): a catalogue promotion that starts later is announced for a product with no price recorded at all', () => {
  const products = [{ id: 'cof', name: 'Café', category: 'pantry' }];
  const s = snap(products, [], [{ id: 'i1', productId: 'cof', name: 'Café', qty: 1, unit: 'unit' }]);
  const row = { productId: 'cof', retailer: 'aziza', feed: 'aziza', sku: 'C1', title: 'Café Test 250g', price: 7.9, regularPrice: 9.9, packQty: 1, packUnit: 'unit',
    validFrom: '2026-12-30', validTo: '2027-01-05', fetchedAt: NOW.getTime() };
  const r = evaluate(s, { upcoming: (ids) => (ids.indexOf('cof') !== -1 ? [Object.assign({}, row)] : []) });
  assert.deepEqual(r.deals, []);
  assert.equal(r.upcoming.length, 1);
  assert.deepEqual([r.upcoming[0].sellerId, r.upcoming[0].counted, r.upcoming[0].verdict], ['aziza', false, 'upcoming']);
  assert.equal(TS.prices.status({ source: r.upcoming[0].offer ? r.upcoming[0].offer.source : 'official', price: 7.9, date: '2026-12-26', validFrom: '2026-12-30', validTo: '2027-01-05' }, NOW, 'pantry').kind, 'upcoming');
  const ck = PR.checkFor('cof', s, { now: NOW, upcoming: (ids) => [Object.assign({}, row, { productId: ids[0] })] });
  assert.equal(ck.checks.filter((c) => c.verdict === 'upcoming').length, 1, 'the item sheet’s check has it too');
});

test('after the merge (A1): the variant and pack size picked for a purchase rule out the other articles and stay the comparison', () => {
  const products = [{ id: 'lait', name: 'Lait', category: 'dairy' }];
  const prices = [rec({ productId: 'lait', brand: 'Délice', variant: 'Light', price: 1.35, packUnit: 'l' }), rec({ productId: 'lait', brand: 'Délice', variant: 'Entier', price: 1.1, packUnit: 'l' }),
    rec({ id: 'az-light', productId: 'lait', sellerId: 'aziza', brand: 'Délice', variant: 'Light', price: 1.0, packUnit: 'l', promo: { kind: 'discount', refPrice: 1.4, expires: '2026-12-31' } }),
    rec({ id: 'mg-entier', productId: 'lait', sellerId: 'mg', brand: 'Délice', variant: 'Entier', price: 0.8, packUnit: 'l', promo: { kind: 'discount', refPrice: 1.2, expires: '2026-12-31' } }),
    rec({ id: 'mo-6l', productId: 'lait', sellerId: 'monoprix', brand: 'Délice', variant: 'Light', price: 5.4, packQty: 6, packUnit: 'l', promo: { kind: 'discount', refPrice: 7.8, expires: '2026-12-31' } })];
  const items = [{ id: 'i1', productId: 'lait', name: 'Lait', qty: 1, unit: 'l', brandOverride: 'Délice', variantOverride: 'Light', packOverride: { qty: 1, unit: 'l' } }];
  const s = snap(products, prices, items);
  const r = evaluate(s);
  assert.deepEqual(r.deals.map((d) => d.recId), ['az-light'], 'only the Light 1 L promotion is for this purchase');
  close(r.deals[0].saving, 0.35, 1e-6, 'compared with the Light at Carrefour (1.350 DT), not the cheaper Entier');
  const out = PR.checkFor('lait', s, { now: NOW }).rejected.map((x) => x.recId).sort();
  assert.deepEqual(out, ['mg-entier', 'mo-6l'], 'another variant and another size are ruled out');
});
