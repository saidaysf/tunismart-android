// Whole-basket scenarios (track C: js/engine/scenarios.js and its block on the Plan) — run with:  node --test
// Synthetic data only: no network, no real shop prices.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const { engine: E, scenarios: SC } = TS;

const NOW = new Date(2026, 11, 26);
const close = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 's' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true },
  { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 },
  { id: 'mg', name: 'MG', type: 'supermarket', distanceKm: 2 },
  { id: 'geant', name: 'Géant', type: 'supermarket', distanceKm: 8 }
];
const transport = (rule) => ({ costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: rule, thresholdSetAt: '2026-12-01' });
function snap(products, prices, items, rule) {
  return { household: { budget: { monthly: 750 }, adults: 2, transport: transport(rule), convenientSellerId: 'carrefour' }, sellers: SELLERS, products, prices,
    listItems: items.map((i) => Object.assign({ listId: 'L' }, i)), lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: [] };
}
const PRODUCTS = [
  { id: 'oil', name: 'Huile', category: 'pantry', packQty: 1, packUnit: 'l' }, { id: 'caf', name: 'Café', category: 'pantry' },
  { id: 'ric', name: 'Riz', category: 'pantry', packQty: 1, packUnit: 'kg' }, { id: 'sug', name: 'Sucre', category: 'pantry', packQty: 1, packUnit: 'kg' },
  { id: 'lait', name: 'Lait', category: 'dairy', packQty: 1, packUnit: 'l' }, { id: 'sel', name: 'Sel', category: 'pantry' }, { id: 'mys', name: 'Mystery', category: 'pantry' }];
const PRICES = [
  rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, packUnit: 'l', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-31' } }),
  rec({ productId: 'oil', sellerId: 'geant', price: 5.0, packUnit: 'l' }),
  rec({ productId: 'caf', price: 5.0 }), rec({ productId: 'caf', sellerId: 'mg', price: 3.8, promo: { kind: 'discount', refPrice: 5.0, expires: '2026-12-31' } }),
  rec({ productId: 'ric', price: 2.0, packUnit: 'kg' }), rec({ productId: 'ric', sellerId: 'aziza', price: 1.8, packUnit: 'kg', source: 'user' }), rec({ productId: 'ric', sellerId: 'geant', price: 1.6, packUnit: 'kg' }),
  rec({ productId: 'sug', price: 1.5, packUnit: 'kg' }), rec({ productId: 'sug', sellerId: 'geant', price: 1.2, packUnit: 'kg' }),
  rec({ productId: 'lait', price: 1.35, packUnit: 'l' }), rec({ productId: 'lait', sellerId: 'geant', price: 1.2, packUnit: 'l' }),
  rec({ productId: 'sel', price: 0.6 })];
const ITEMS = [{ id: 'i1', productId: 'oil', name: 'Huile', qty: 2, unit: 'l' }, { id: 'i2', productId: 'caf', name: 'Café', qty: 1, unit: 'unit' },
  { id: 'i3', productId: 'ric', name: 'Riz', qty: 2, unit: 'kg' }, { id: 'i4', productId: 'sug', name: 'Sucre', qty: 1, unit: 'kg' },
  { id: 'i5', productId: 'lait', name: 'Lait', qty: 6, unit: 'l' }, { id: 'i6', productId: 'sel', name: 'Sel', qty: 1, unit: 'unit' },
  { id: 'i7', productId: 'mys', name: 'Mystery', qty: 1, unit: 'unit' }];
function compare(rule) {
  const s = snap(PRODUCTS, PRICES, ITEMS, rule);
  const plan = E.planList(s, 'L', { now: NOW });
  return { s, plan, list: SC.compare(s, 'L', plan, { now: NOW }) };
}
const byKey = (list) => Object.fromEntries(list.map((x) => [x.key, x]));

test('the four ways: usual shop, usual + the best other, usual + every deal, everything at the best other shop — same items, travel, net', () => {
  const { list } = compare(1);
  assert.deepEqual(list.map((x) => x.key), ['usual', 'usual+1', 'deals', 'alt']);
  const k = byKey(list);
  assert.deepEqual(list.map((x) => x.title), ['Everything at Carrefour', 'Carrefour + Aziza', 'Carrefour + Aziza + MG', 'Everything at Géant']);
  // 1: 12 + 5 + 4 + 1.5 + 8.1 + 0.6
  close(k.usual.total, 31.2); assert.equal(k.usual.net, 0); assert.equal(k.usual.stops, 1); assert.equal(k.usual.approx, false);
  // 2: oil and rice at Aziza; +3 km and one more stop = 1.250 DT
  close(k['usual+1'].total, 27.8); close(k['usual+1'].saving, 3.4); close(k['usual+1'].extra.cost, 1.25); close(k['usual+1'].extraKm, 3); close(k['usual+1'].net, 2.15);
  assert.equal(k['usual+1'].stops, 2); assert.equal(k['usual+1'].sub, '1 deal and 1 other item at Aziza');
  assert.equal(k['usual+1'].extra.text, '+3 km (about 6 min) · travel 1.250 DT');
  // verified saving: the oil only (the rice price at Aziza was entered, not verified)
  close(k['usual+1'].verifiedSaving, 3); assert.equal(k['usual+1'].verifiedItems, 1);
  // 3: both deal shops (oil at Aziza, coffee at MG) and the rice
  close(k.deals.total, 26.6); close(k.deals.saving, 4.6); close(k.deals.extra.cost, 2.25); close(k.deals.extraKm, 5); close(k.deals.net, 2.35);
  assert.equal(k.deals.stops, 3); assert.equal(k.deals.sub, 'every useful deal (2 deals and 1 other item)');
  // 4: Géant prices 4 of the 6 priced items; coffee and salt counted at Carrefour's price
  close(k.alt.total, 27.2); close(k.alt.saving, 4); close(k.alt.extra.cost, 3.5); close(k.alt.extraKm, 14); close(k.alt.net, 0.5);
  assert.equal(k.alt.unknown, 2); assert.equal(k.alt.approx, true); assert.equal(k.alt.stops, 1);
  assert.equal(k.alt.sub, '2 items not priced at Géant: counted at Carrefour’s price (≈)');
  // the item without any price is in none of them, and said
  assert.equal(list.unpriced, 1); assert.equal(list.usualId, 'carrefour'); assert.equal(list.rule, 1);
  assert.match(list.reason, /1 item without any price is not counted\.$/);
});

test('recommendation: the best net unless an extra stop adds less than the rule — then say so', () => {
  // rule 1 DT: Aziza adds 2.150 DT net for one stop (go); MG on top adds only 0.200 DT for another one
  let { list, plan } = compare(1);
  assert.equal(list.recommended, 'usual+1');
  assert.deepEqual(list.filter((x) => x.best).map((x) => x.key), ['usual+1']);
  assert.equal(list.reason.split(' ≈')[0], 'Go with 2: Carrefour + Aziza (the plan above) is 3.400 DT cheaper; the extra travel costs 1.250 DT — 2.150 DT net. Carrefour + Aziza + MG nets only 0.200 DT more for one more stop — below your 1.000 DT rule.');
  assert.deepEqual(plan.stops.filter((st) => st.lines.length).map((st) => st.sellerId).sort(), ['aziza', 'carrefour'], 'the plan above agrees');
  assert.doesNotMatch(list.reason, /The plan above/);
  // rule 3 DT: no extra stop earns it — stay; the best richer way is named with its net
  ({ list } = compare(3));
  assert.equal(list.recommended, 'usual');
  assert.match(list.reason, /^Stay at Carrefour: no other way saves at least 3\.000 DT per extra stop after travel\. Carrefour \+ Aziza \+ MG nets only 2\.350 DT more for 2 more stops — below your 3\.000 DT rule\./);
});

test('leaving the usual shop must earn the rule too; a single other shop is advised only when it prices the whole list', () => {
  // Géant nearer (3 km) and pricing everything: everything there nets 3.100 DT (4.100 saved, +4 km and no extra stop: 1.000 DT)
  const near = SELLERS.map((x) => (x.id === 'geant' ? Object.assign({}, x, { distanceKm: 3 }) : x));
  const full = PRICES.concat([rec({ productId: 'caf', sellerId: 'geant', price: 4.9 }), rec({ productId: 'sel', sellerId: 'geant', price: 0.6 })]);
  let s = Object.assign(snap(PRODUCTS, full, ITEMS, 1), { sellers: near });
  let list = SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW });
  let k = byKey(list);
  assert.equal(k.alt.unknown, 0); close(k.alt.net, 3.1); close(k.alt.extra.cost, 1);
  assert.equal(list.recommended, 'alt');
  assert.match(list.reason, /^Go with 4: Everything at Géant \(the plan above\) is 4\.100 DT cheaper; the extra travel costs 1\.000 DT — 3\.100 DT net\./);
  // the same shop without prices for the coffee and the salt: shown (≈), not advised — and said
  s = Object.assign(snap(PRODUCTS, PRICES, ITEMS, 1), { sellers: near });
  list = SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW });
  k = byKey(list);
  assert.equal(k.alt.unknown, 2); assert.equal(k.alt.unknownAtUsual, 2); assert.equal(k.alt.approx, true); close(k.alt.net, 3);
  // (A1) the plan above — MG + Géant, the salt left where it is priced — nets more (3.200 DT) and is the advice; Géant alone nets
  // less, is not advised, and needs no word (FX3: was 'usual+1', netting 2.250 DT, with Géant named)
  assert.equal(list.recommended, 'plan'); assert.equal(k.alt.best, false); close(k.plan.net, 3.2);
  assert.match(list.reason, /^Go with 2: MG \+ Géant \(the plan above\) is ≈ 5\.200 DT cheaper \(5\.200 DT of it on verified prices\); the extra travel costs 2\.000 DT — ≈ 3\.200 DT net\./);
  // one other shop, 0.500 DT net without the usual shop: below the 1 DT rule — stay
  const two = SELLERS.filter((x) => x.id === 'carrefour' || x.id === 'geant').map((x) => (x.id === 'geant' ? Object.assign({}, x, { distanceKm: 2 }) : x));
  const oil = [rec({ productId: 'oil', price: 6.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'geant', price: 5.5, packUnit: 'l' })];
  s = Object.assign(snap([PRODUCTS[0]], oil, ITEMS.slice(0, 1), 1), { sellers: two });
  list = SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW });
  assert.deepEqual(list.map((x) => x.key), ['usual', 'alt']);
  close(list[1].net, 0.5);
  assert.equal(list.recommended, 'usual');
  assert.equal(list.reason, 'Stay at Carrefour: no other way saves at least 1.000 DT per extra stop after travel. Everything at Géant nets only 0.500 DT more without your usual shop — below your 1.000 DT rule.');
});

test('nothing to compare: no other shop priced, or no usual shop — no scenarios', () => {
  const only = PRICES.filter((r) => r.sellerId === 'carrefour');
  const s = snap(PRODUCTS, only, ITEMS, 1);
  assert.deepEqual(Array.from(SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW })), []);
  const s2 = snap(PRODUCTS, PRICES, ITEMS, 1);
  s2.household = Object.assign({}, s2.household, { convenientSellerId: null });
  s2.sellers = SELLERS.map((x) => Object.assign({}, x, { convenient: false }));
  const r = SC.compare(s2, 'L', E.planList(s2, 'L', { now: NOW }), { now: NOW });
  assert.equal(r.length, 0); assert.equal(r.recommended, null);
});

test('memoised per snapshot: the same snapshot gives the same result without recomputing', () => {
  const s = snap(PRODUCTS, PRICES, ITEMS, 1);
  const plan = E.planList(s, 'L', { now: NOW });
  const a = SC.compare(s, 'L', plan, { now: NOW });
  assert.equal(SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW }), a);
  const s2 = Object.assign({}, s, { prices: PRICES.slice(0, -1) });
  assert.notEqual(SC.compare(s2, 'L', E.planList(s2, 'L', { now: NOW }), { now: NOW }), a);
  // cheap: a 40-item list over 4 shops
  const products = [], prices = [], items = [];
  for (let n = 0; n < 40; n++) {
    products.push({ id: 'x' + n, name: 'Item ' + n, category: 'pantry' });
    SELLERS.forEach((sh, j) => { if ((n + j) % 3) prices.push(rec({ productId: 'x' + n, sellerId: sh.id, price: 1 + ((n * 7 + j * 3) % 10) / 10 })); });
    items.push({ id: 'y' + n, productId: 'x' + n, name: 'Item ' + n, qty: 1, unit: 'unit' });
  }
  const big = snap(products, prices, items, 1), bp = E.planList(big, 'L', { now: NOW });
  const t0 = Date.now();
  const r = SC.compare(big, 'L', bp, { now: NOW });
  assert.ok(r.length >= 2);
  assert.ok(Date.now() - t0 < 1000, 'well under a second');
});

// ---------- the block on the Plan ----------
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
  ui = { clicks, cart: () => { TS.views.renderCart(); return els['view-cart'].innerHTML; } };
  return ui;
}

test('Plan: the ways to buy the list, compact in the summary card, the advised one marked; nothing with one shop', () => {
  const { cart, clicks } = screens();
  const S = TS.store, A = TS.actions, today = TS.util.isoDate(new Date()), soon = TS.util.isoDate(TS.util.addDays(new Date(), 5));
  S.put('household', { id: 'main', convenientSellerId: 'carrefour', budget: { monthly: 750 }, transport: transport(1) });
  SELLERS.forEach((x) => S.put('sellers', Object.assign({}, x)));
  S.put('lists', { id: 'LS', name: 'Scenarios' }); A.setActiveList('LS');
  PRODUCTS.forEach((p) => S.put('products', Object.assign({ aliases: [], pref: {} }, p)));
  ITEMS.forEach((i) => S.put('listItems', Object.assign({ listId: 'LS' }, i, { id: 'S' + i.id })));
  // one shop priced: no comparison
  PRICES.filter((r) => r.sellerId === 'carrefour').forEach((r) => S.put('prices', Object.assign({}, r, { date: today, promo: r.promo ? Object.assign({}, r.promo, { expires: soon }) : null })));
  let html = cart();
  assert.doesNotMatch(html, /ways to buy this list/);
  PRICES.filter((r) => r.sellerId !== 'carrefour').forEach((r) => S.put('prices', Object.assign({}, r, { date: today, promo: r.promo ? Object.assign({}, r.promo, { expires: soon }) : null })));
  html = cart();
  const at = html.indexOf('<summary>4 ways to buy this list</summary>');
  assert.ok(at > html.indexOf('Estimated total') && at < html.indexOf('Payment &amp; budget'), 'inside the summary card, before Payment & budget');
  assert.match(html, /<div class="scn best"><div class="row between"><b>2 · Carrefour \+ Aziza<\/b><span class="chip green">best<\/span><\/div>/);
  assert.match(html, /Goods <strong>≈ 27\.200 DT<\/strong>/, 'the total with unknown prices is approximate');
  assert.match(html, /<p class="small scn-why"><b>Go with 2\.<\/b> Carrefour \+ Aziza \(the plan above\) is 3\.400 DT cheaper/);
  assert.match(html, /Estimated total/); assert.match(html, /no live shop catalogue/);
  (html.match(/data-action="([^"]+)"/g) || []).forEach((m) => assert.ok(clicks[m.slice(13, -1)], 'handler for ' + m));
});

// ---------- review (track C): regressions for the defects found ----------
const FULL = PRICES.concat([rec({ productId: 'caf', sellerId: 'geant', price: 4.9 }), rec({ productId: 'sel', sellerId: 'geant', price: 0.6 })]);
const ways = (s) => SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW });

test('review: on foot, a way further out of the way than the household walks (3 km by default) is shown, never advised — and said', () => {
  const walk = (extra) => { const s = snap(PRODUCTS, FULL, ITEMS, 1); Object.assign(s.household.transport, { mode: 'walk', costPerKm: 0, perStopCost: 0 }, extra || {}); return s; };
  let list = ways(walk());
  let k = byKey(list);
  // (A1) with the plan above as way 2: MG + Géant, +16 km on foot (the plan without the map has no walking limit)
  assert.deepEqual(list.map((x) => [x.key, x.extra.walking, x.extraKm]), [['usual', true, 0], ['plan', true, 16], ['usual+1', true, 3], ['deals', true, 5], ['alt', true, 14]]);
  close(k['usual+1'].net, 3.4); close(k.deals.net, 4.6); close(k.alt.net, 4.1); assert.equal(k.alt.unknown, 0);
  // not +14 km (Géant) nor +5 km (three shops) on foot
  assert.equal(list.recommended, 'usual+1');
  assert.equal(list.reason, 'Go with 3: Carrefour + Aziza saves 3.400 DT for +3 km on foot (about 40 min). Carrefour + Aziza + MG would save 4.600 DT for +5 km on foot (about 67 min) — more than 3 km out of your way. ' +
    'MG + Géant (the plan above) would save 5.200 DT for +16 km on foot (about 213 min) — more than 3 km out of your way. 1 item without any price is not counted.');
  // 2 km accepted: every other way is too far — stay, and say why
  list = ways(walk({ maxWalkKm: 2 }));
  assert.equal(list.recommended, 'usual');
  assert.match(list.reason, /^Stay at Carrefour: the ways that save more are too far out of your way on foot\. Carrefour \+ Aziza would save 3\.400 DT for \+3 km on foot \(about 40 min\) — more than 2 km out of your way\./);
  // a household that walks far (track B's setting): the richest way is advised again — the plan above, MG + Géant, which nets
  // 1.100 DT more than Géant alone for its extra stop (FX3: was 'alt', netting less than the plan)
  list = ways(walk({ maxWalkKm: 20 }));
  assert.equal(list.recommended, 'plan');
  // by car the distance is a cost, not a limit (unchanged)
  assert.equal(ways(snap(PRODUCTS, FULL, ITEMS, 1)).recommended, 'usual+1');
});

// A stand-in for track B's TS.trip: per-shop road km, the route home → shops → home as "2 × the farthest + the others".
const TRIP_KM = { carrefour: 1.5, aziza: 2.5, mg: 3, geant: 6 };
const tripRoute = (ids) => { const ds = ids.map((id) => TRIP_KM[id]).sort((a, b) => b - a); return ds.length ? 2 * ds[0] + ds.slice(1).reduce((a, b) => a + b, 0) : 0; };
function fakeTrip(fail) {
  return {
    context: (tr, byId, uid) => ({ home: tr.home || null, mode: tr.mode || 'car', sellersById: byId, usualId: uid || null,
      usual: uid && byId[uid] && byId[uid].lat != null ? { lat: byId[uid].lat, lng: byId[uid].lng } : null }),
    extra: (stops, ctx) => {
      if (!ctx.home || (fail && stops.some((x) => fail.indexOf(x) !== -1))) return null;
      const ids = ctx.withUsual === false || !ctx.usualId ? stops.slice() : Array.from(new Set(stops.concat([ctx.usualId])));
      const km = tripRoute(ids), baseKm = ctx.usualId ? tripRoute([ctx.usualId]) : 0, walking = ctx.mode === 'walk', perKm = walking ? 0 : 0.2;
      return { mode: ctx.mode, walking, km, baseKm, extraKm: km - baseKm, minutes: km / 4.5 * 60, extraMinutes: (km - baseKm) / 4.5 * 60, perKm,
        cost: (km - baseKm) * perKm, tripCost: km * perKm, fuelCost: walking ? null : (km - baseKm) * perKm, assumedDistance: [] };
    },
    settings: (hh) => ({ minExtraStopSaving: ((hh && hh.transport) || {}).minExtraStopSaving, maxWalkKm: ((hh && hh.transport) || {}).maxWalkKm || 3 }),
    pointOf: (x) => (x && x.lat != null ? { lat: x.lat, lng: x.lng } : null)
  };
}

test('review: travel is measured with one model for all four ways — on the map (TS.trip) when the plan is, else the radial one; never a mix', () => {
  const HOME = { lat: 36.81, lng: 10.17 };
  const onMap = SELLERS.map((x) => (x.id === 'carrefour' ? Object.assign({}, x, { lat: 36.8, lng: 10.18 }) : x));
  const at = (sellers) => { const s = snap(PRODUCTS, PRICES, ITEMS, 1); s.household.transport.home = HOME; s.sellers = sellers; return s; };
  try {
    TS.trip = fakeTrip();
    // home and the usual shop on the map: every way on the map, even "everything at Géant" (a pool without the usual shop)
    let list = ways(at(onMap));
    assert.equal(list.useTrip, true);
    list.forEach((x) => { assert.equal(x.extra.source, 'trip', x.key); close(x.extra.cost, (tripRoute(x.sellerIds) - tripRoute(['carrefour'])) * 0.2, 1e-6, x.key); });
    const k = byKey(list);
    assert.equal(k['usual+1'].extra.text, '+3.5 km (about 47 min) · fuel 0.700 DT');
    assert.equal(k.alt.extra.text, '+9 km (about 120 min) · fuel 1.800 DT');
    close(k.alt.net, 2.2);
    assert.match(list.reason, /^Go with 2: Carrefour \+ Aziza \(the plan above\) is 3\.400 DT cheaper; the extra fuel costs 0\.700 DT — 2\.700 DT net\./);
    // the usual shop not on the map (the plan stays radial): every way radial — the numbers without the map
    list = ways(at(SELLERS));
    assert.equal(list.useTrip, false);
    assert.ok(list.every((x) => x.extra.source === 'plan'));
    close(byKey(list)['usual+1'].extra.cost, 1.25); close(byKey(list).alt.extra.cost, 3.5);
    // the map cannot measure one of the ways: none is measured on it
    TS.trip = fakeTrip(['geant']);
    list = ways(at(onMap));
    assert.ok(list.every((x) => x.extra.source === 'plan'));
    close(byKey(list)['usual+1'].extra.cost, 1.25); close(byKey(list).alt.extra.cost, 3.5);
  } finally { delete TS.trip; }
});

test('review: Plan — the saving and net of a way carry “≈” when its total (or the usual one) does; a failure while drawing leaves the block out, never the Plan', () => {
  const { cart } = screens();
  const S = TS.store, A = TS.actions, today = TS.util.isoDate(new Date()), soon = TS.util.isoDate(TS.util.addDays(new Date(), 5));
  S.put('household', { id: 'main', convenientSellerId: 'carrefour', budget: { monthly: 750 }, transport: transport(1) });
  SELLERS.forEach((x) => S.put('sellers', Object.assign({}, x)));
  S.put('lists', { id: 'LS', name: 'Scenarios' }); A.setActiveList('LS');
  PRODUCTS.forEach((p) => S.put('products', Object.assign({ aliases: [], pref: {} }, p)));
  ITEMS.forEach((i) => S.put('listItems', Object.assign({ listId: 'LS' }, i, { id: 'S' + i.id })));
  PRICES.forEach((r) => S.put('prices', Object.assign({}, r, { date: today, promo: r.promo ? Object.assign({}, r.promo, { expires: soon }) : null })));
  let html = cart();
  const rows = html.split(/<div class="scn(?: best)?">/).slice(1);
  const rowOf = (n) => rows.filter((x) => x.indexOf('<b>' + n + ' · ') !== -1)[0] || '';
  assert.match(rowOf(2), /Goods <strong>27\.800 DT<\/strong> · saves 3\.400 DT \(3\.000 DT on verified prices\) · \+3 km \(about 6 min\) · travel 1\.250 DT · <strong>net \+2\.150 DT<\/strong>/);
  assert.match(rowOf(4), /Goods <strong>≈ 27\.200 DT<\/strong> · saves ≈ 4\.000 DT \([^)]*\) · \+14 km \(about 28 min\) · travel 3\.500 DT · <strong>net ≈ \+0\.500 DT<\/strong>/);
  // a broken result: the block is left out (the error in the console), the rest of the Plan draws
  const compare = TS.scenarios.compare, err = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    TS.scenarios.compare = () => { const l = [{ key: 'usual', title: 'A', total: 1, stops: 1 }, { key: 'alt', title: 'B', total: 1, saving: 1, stops: 1 }]; l.reason = ''; return l; };
    html = cart();
    assert.match(html, /Estimated total/);
    assert.doesNotMatch(html, /ways to buy this list/);
    assert.ok(logged.some((l) => /planx/.test(l)), 'the error is logged');
  } finally { TS.scenarios.compare = compare; console.error = err; }
});

// ---------------------------------------------------------------- after the merge (track C's "Tests to add after the merge")
const REAL_TRIP = require(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js', 'engine', 'trip.js'));
function withRealTrip(fn) {
  const had = Object.prototype.hasOwnProperty.call(TS, 'trip'), prev = TS.trip;
  TS.trip = REAL_TRIP;
  try { return fn(); } finally { if (had) TS.trip = prev; else delete TS.trip; }
}

test('after the merge (A2b): an official catalogue price counts as verified in a way’s verified saving, as a price seen in the shop does', () => {
  const official = PRICES.map((r) => (r.productId === 'oil' && r.sellerId === 'aziza'
    ? Object.assign({}, r, { source: 'official', feed: 'aziza', retailer: 'aziza', sku: 'T1', checkedAt: NOW.toISOString(), validFrom: '2026-12-20', validTo: '2026-12-31' }) : r));
  withRealTrip(() => {
    const s = snap(PRODUCTS, official, ITEMS, 1);
    assert.equal(TS.prices.status(official.find((r) => r.sellerId === 'aziza' && r.productId === 'oil'), NOW, 'pantry').kind, 'official');
    const k = byKey(SC.compare(s, 'L', E.planList(s, 'L', { now: NOW }), { now: NOW }));
    close(k['usual+1'].verifiedSaving, 3); assert.equal(k['usual+1'].verifiedItems, 1, 'the oil at Aziza, from its catalogue');
  });
});

test('after the merge (A2b): a promotion that starts later (the couscous of ui-C) is counted neither by the plan nor by any way to buy — only announced', () => {
  const products = PRODUCTS.concat([{ id: 'cous', name: 'Couscous', category: 'pantry' }]);
  const prices = PRICES.concat([rec({ productId: 'cous', price: 3.0 }), rec({ id: 'cous-mg', productId: 'cous', sellerId: 'mg', price: 2.4, promo: { kind: 'discount', refPrice: 3.0, validFrom: '2026-12-29', expires: '2027-01-04' } })]);
  const items = ITEMS.concat([{ id: 'i8', productId: 'cous', name: 'Couscous', qty: 1, unit: 'unit' }]);
  withRealTrip(() => {
    const s = snap(products, prices, items, 1);
    const plan = E.planList(s, 'L', { now: NOW });
    const line = [].concat.apply([], plan.stops.map((st) => st.lines)).find((l) => l.itemId === 'i8');
    assert.deepEqual([line.offer.sellerId, line.cost], ['carrefour', 3]);
    const list = SC.compare(s, 'L', plan, { now: NOW });
    // every way saves exactly what it saves without the couscous: its promotion at MG adds nothing before it starts
    const s0 = snap(PRODUCTS, PRICES, ITEMS, 1), base = byKey(SC.compare(s0, 'L', E.planList(s0, 'L', { now: NOW }), { now: NOW }));
    assert.deepEqual(list.map((x) => x.key), Object.keys(base));
    list.forEach((x) => close(x.saving, base[x.key].saving, 1e-9, x.key));
    const ev = TS.promos.evaluate(s, 'L', { now: NOW, plan });
    assert.ok(!ev.deals.some((d) => d.productId === 'cous'), 'not a deal before it starts');
    assert.ok(ev.upcoming.some((d) => d.productId === 'cous' && d.sellerId === 'mg' && !d.counted), 'announced as coming');
  });
});

test('after the merge (B): with the home and the branches on the map, every way to buy and every deal shop is measured by TS.trip', () => {
  const M_PER_DEG = 6371008.8 * Math.PI / 180;
  const p = (n, e) => ({ lat: 35 + n / M_PER_DEG, lng: 9 + e / (M_PER_DEG * Math.cos(35 * Math.PI / 180)) });
  const placed = SELLERS.map((x, i) => Object.assign({}, x, { branch: Object.assign({ id: 'b' + i, name: x.name + ' Test' }, p(1000 * (i + 1), 500 * i)) }));
  withRealTrip(() => {
    const s = snap(PRODUCTS, PRICES, ITEMS, 1);
    s.sellers = placed;
    s.household.transport = Object.assign({}, s.household.transport, { mode: 'car', fuelL100: 7, fuelPrice: 2.525, home: { lat: 35, lng: 9 } });
    const plan = E.planList(s, 'L', { now: NOW });
    assert.ok(plan.trip, 'the plan is measured on the map');
    const list = SC.compare(s, 'L', plan, { now: NOW });
    assert.equal(list.useTrip, true);
    list.forEach((x) => assert.equal(x.extra.source, 'trip', x.key));
    const byId = {}; placed.forEach((x) => { byId[x.id] = x; });
    const ctx = Object.assign(REAL_TRIP.context(s.household.transport, byId, 'carrefour'), { withUsual: false });
    const k = byKey(list), x1 = REAL_TRIP.extra(k['usual+1'].sellerIds, ctx);
    close(k['usual+1'].extraKm, x1.extraKm, 0.05, 'the way’s extra distance is TS.trip’s');
    const ev = TS.promos.evaluate(s, 'L', { now: NOW, plan });
    const shops = ev.byShop.filter((b) => !b.usual);
    assert.ok(shops.length > 0);
    shops.forEach((b) => { assert.ok(b.trip && isFinite(b.trip.extraKm), b.sellerId); assert.equal(b.verdict.kind, 'car'); assert.match(b.verdict.text, /fuel|no extra distance/); });
  });
});
