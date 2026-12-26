// Home tests (stock at home, meals, cats) — run with:  node --test
// Engine functions are tested directly; stock actions go through the real store and actions in memory (TS.db stubbed).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');

// In-memory database: the store keeps everything in memory, nothing is written.
TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), writeBatch: () => Promise.resolve(), persist: () => Promise.resolve(false),
  clearAll: () => Promise.resolve(), mode: () => 'memory' };
const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
['data/store.js', 'app/actions.js'].forEach((f) => require(path.join(base, f)));
const { util: U, inventory: INV, engine: E, meals: MEALS, catalog: CAT, store: S, actions: A, budget: BUD } = TS;

const NOW = new Date(2026, 11, 26); // engine tests: 26 Dec 2026
const day = (n) => U.isoDate(U.addDays(new Date(), n)); // action tests run on the real clock
const close = (a, b, eps = 1e-6, msg) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'h' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const SELLERS = [{ id: 'carrefour', name: 'Carrefour', pluxee: true, distanceKm: 1, convenient: true }, { id: 'aziza', name: 'Aziza', distanceKm: 2 }];
function snap(extra) {
  return Object.assign({ household: { budget: { monthly: 750 }, adults: 2, pets: { cats: 2 }, storage: { freezer: true } }, sellers: SELLERS, products: [], prices: [],
    listItems: [], lists: [{ id: 'L' }], inventory: [], purchases: [], events: [], recipes: [] }, extra);
}
const weekly = (pid, days) => days.map((d, i) => ({ id: pid + 'pu' + i, date: d, lines: [{ productId: pid, qtyBase: 1, base: 'kg' }] }));

// store helpers
async function fresh(docs) {
  docs = docs || {};
  await S.reset();
  S.put('household', Object.assign({ id: 'main', budget: { monthly: 750 }, adults: 2, pets: { cats: 2 }, storage: { freezer: true } }, docs.household || {}));
  SELLERS.forEach((x) => S.put('sellers', Object.assign({}, x)));
  S.put('lists', { id: 'L', name: 'Home' });
  ['products', 'prices', 'listItems', 'inventory', 'purchases', 'events', 'recipes'].forEach((c) => (docs[c] || []).forEach((d) => S.put(c, Object.assign({}, d))));
}
const lots = (pid) => S.all('inventory').filter((e) => e.productId === pid);
const events = (type) => S.all('events').filter((e) => e.type === type);
const RICE = { id: 'ric', name: 'Rice', category: 'pantry', trackStock: true };
const CHICKEN = { id: 'chk', name: 'Chicken breast', category: 'poultry', trackStock: true };

// ---------------------------------------------------------------- D1 expired stock
test('D1: expired lots are never available stock; Home lists them apart and an expired perishable is worth 0', () => {
  const s = snap({ products: [{ id: 'chk', name: 'Chicken', category: 'poultry', trackStock: true }], prices: [rec({ productId: 'chk', price: 9.5, packUnit: 'kg', loose: true })],
    inventory: [{ id: 'e1', productId: 'chk', qty: 2, unit: 'kg', location: 'fridge', purchaseDate: '2026-12-12', expiry: '2026-12-15', purchasePrice: 9.5 }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'chk', name: 'Chicken', qty: 1, unit: 'kg' }],
    recipes: [{ id: 'r1', name: 'Chicken & rice', servings: 2, protein: 'poultry', ingredients: [['Chicken', 0.4, 'kg']] }] });
  assert.equal(INV.stockOf('chk', s.inventory, 'kg', NOW).qty, 0);
  assert.equal(INV.stockOf('chk', s.inventory, 'kg').qty, 2, 'the recorded quantity is kept');
  const dup = INV.duplicateCheck(s.products[0], s.inventory, { now: NOW });
  assert.equal(dup.level, 'none');
  close(dup.expiredQty, 2);
  assert.equal(E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'stock').length, 0, 'no "already at home" for expired chicken');
  const hi = E.homeInsights(s, NOW);
  assert.deepEqual(hi.expired.map((x) => x.entry.id), ['e1']);
  assert.equal(hi.expiring.length, 0, 'an expired lot is not "use soon"');
  assert.equal(hi.stockValue, 0);
  const need = E.mealPlan(s, { now: NOW }).needs.filter((n) => n.product && n.product.id === 'chk')[0];
  assert.ok(need, 'the meal plan buys chicken again');
  assert.equal(need.stock, 0);
});

// ---------------------------------------------------------------- D2 estimated remaining stock
test('D2: remaining stock is estimated from the rate of use; occasional taps do not make it last for months', () => {
  const dates = ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22'];
  const s = snap({ products: [RICE], prices: [rec({ productId: 'ric', price: 2.5, packQty: 1, packUnit: 'kg' })],
    inventory: dates.map((d, i) => ({ id: 'l' + i, productId: 'ric', qty: 1, unit: 'kg', location: 'pantry', purchaseDate: d, purchasePrice: 2.5 })),
    purchases: weekly('ric', dates) });
  const ctx = { now: NOW, purchases: s.purchases, events: [] };
  close(INV.consumptionRate(RICE, ctx).perDay, 3 / 21);
  const dup = INV.duplicateCheck(RICE, s.inventory, ctx);
  assert.equal(dup.level, 'low');
  assert.ok(dup.estimated);
  close(dup.stock.qty, 3 / 7, 1e-9, 'the 22 Dec bag minus 4 days of use');
  const hi = E.homeInsights(s, NOW);
  assert.equal(hi.entries.length, 1, 'one Home row per product and place');
  close(hi.entries[0].qtyBase, 3 / 7, 1e-9);
  assert.ok(hi.entries[0].estimated);
  assert.deepEqual(hi.low.map((l) => [l.product.id, l.restock && l.restock.qty, l.restock && l.restock.unit]), [['ric', 1, 'kg']]);
  // two small taps on '-' (0.5 kg out of 4 kg bought) do not replace the purchase history
  const taps = [{ id: 'ev1', type: 'consumed', productId: 'ric', qtyBase: 0.25, date: '2026-12-10' }, { id: 'ev2', type: 'consumed', productId: 'ric', qtyBase: 0.25, date: '2026-12-20' }];
  close(INV.consumptionRate(RICE, { now: NOW, purchases: s.purchases, events: taps }).perDay, 3 / 21);
  // confirmed use covering most of what was bought is the household's own rate
  const used = [{ id: 'ev3', type: 'consumed', productId: 'ric', qtyBase: 1.5, base: 'kg', date: '2026-12-15', since: '2026-12-01' },
    { id: 'ev4', type: 'consumed', productId: 'ric', qtyBase: 1, base: 'kg', date: '2026-12-24', since: '2026-12-15' }];
  const r = INV.consumptionRate(RICE, { now: NOW, purchases: s.purchases, events: used });
  assert.equal(r.source, 'learned');
  close(r.perDay, 2.5 / 25);
});

test('A3/D2: stock is valued by its estimated remaining quantity; expired perishables count 0, long-life goods keep their value', () => {
  const dates = ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22'];
  const inventory = dates.map((d, i) => ({ id: 'l' + i, productId: 'ric', qty: 1, unit: 'kg', location: 'pantry', purchaseDate: d, purchasePrice: 2.5 }));
  const ctx = { now: NOW, purchases: weekly('ric', dates), products: [RICE] };
  close(INV.stockValue(inventory, ctx), 2.5 * 3 / 7, 1e-9);
  close(INV.stockValue(inventory), 10, 1e-9, 'without a context the recorded quantities are used');
  const expired = [{ id: 'm', productId: 'chk', qty: 1, unit: 'kg', purchaseDate: '2026-12-10', expiry: '2026-12-13', purchasePrice: 14 },
    { id: 'p', productId: 'pas', qty: 1, unit: 'kg', purchaseDate: '2025-01-10', expiry: '2026-12-01', purchasePrice: 3 }];
  close(INV.stockValue(expired, { now: NOW, products: [CHICKEN, { id: 'pas', name: 'Pasta', category: 'pantry' }] }), 3, 1e-9);
});

// ---------------------------------------------------------------- A3 stock-adjust events (actions)
test('A3: stock that arrives without a trip is a stock-adjust event with its DT value; a trip\'s stock and use are not', async () => {
  await fresh({ products: [{ id: 'oil', name: 'Olive oil', category: 'pantry', trackStock: true }] });
  A.addStock('oil', { qty: 3, unit: 'l', purchasePrice: 18 }); // entered by hand ("Add to stock")
  let adj = events('stock-adjust');
  assert.equal(adj.length, 1);
  assert.deepEqual([adj[0].productId, adj[0].qtyBase, adj[0].base, adj[0].value, adj[0].date, adj[0].reason], ['oil', 3, 'l', 54, day(0), 'added']);
  A.addStock('oil', { qty: 1, unit: 'l', purchasePrice: 17, fromTrip: true, purchaseDate: day(0) }); // finishTrip passes fromTrip
  assert.equal(events('stock-adjust').length, 1, 'a trip\'s stock is paid for by the trip');
  assert.equal(lots('oil').length, 1, 'added the same day to the same place: one lot');
  const lot = lots('oil')[0];
  close(lot.purchasePrice, 71 / 4, 1e-9, 'the merged lot keeps the value of both parts');
  A.adjustStock(lot.id, 0.5, { group: true }); // '+'
  adj = events('stock-adjust');
  assert.equal(adj.length, 2);
  close(adj[1].value, 0.5 * 71 / 4, 1e-3);
  close(adj[1].qtyBase, 0.5);
  assert.equal(adj[1].reason, 'correction');
  A.adjustStock(lot.id, -1, { group: true }); // '-' is use, never an adjustment
  assert.equal(events('stock-adjust').length, 2);
  const used = events('consumed');
  assert.equal(used.length, 1);
  close(used[0].qtyBase, 1);
  close(INV.stockValue(S.all('inventory'), A.stockContext()), 3.5 * 71 / 4, 1e-3);
});

test('D1/A3: "thrown away" is waste (never use), "used up" is use, and Undo puts the lots and events back', async () => {
  await fresh({ products: [CHICKEN] });
  S.put('inventory', { id: 'x1', productId: 'chk', name: 'Chicken breast', qty: 1, unit: 'kg', location: 'fridge', purchaseDate: day(-6), expiry: day(-2), purchasePrice: 14 });
  const undo = A.stockRestorePoint('chk');
  A.wasteStock('x1');
  assert.equal(lots('chk').length, 0);
  const w = events('wasted');
  assert.equal(w.length, 1);
  close(w[0].qtyBase, 1);
  close(w[0].value, 14);
  assert.equal(events('consumed').length, 0, 'waste never counts as use');
  undo();
  assert.equal(lots('chk').length, 1);
  assert.equal(events('wasted').length, 0);
  A.usedUp('x1');
  const c = events('consumed');
  assert.equal(c.length, 1);
  close(c[0].qtyBase, 1);
  assert.equal(c[0].since, day(-6));
});

test('D2/H1: a tap on a Home row is use the household confirmed: it pays for the estimated use first, is never counted twice, and leaves the other estimates unchanged', async () => {
  await fresh({ products: [RICE], purchases: weekly('ric', [day(-17), day(-10), day(-3)]) }); // 1 kg a week
  S.put('inventory', { id: 'a', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg', location: 'pantry', purchaseDate: day(-3), purchasePrice: 2 });
  S.put('inventory', { id: 'b', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg', location: 'freezer', purchaseDate: day(-1), purchasePrice: 2 });
  const est = () => INV.estimatesByLot(S.all('inventory'), A.stockContext());
  close(est().a.qty, 4 / 7, 1e-9);
  close(est().b.qty, 1, 1e-9);
  A.adjustStock('a', -0.25, { group: true });
  const a = S.get('inventory', 'a');
  close(a.qty, 0.75, 1e-9, 'the tap comes out of the recorded quantity');
  close(a.usedSince, 0.25, 1e-9);
  assert.ok(!a.countedAt, 'the lot keeps its as-of day (nobody counted it)');
  close(est().a.qty, 4 / 7, 1e-9, 'within the use already estimated: the row does not drop twice');
  assert.ok(est().a.estimated, 'still said to be an estimate (M2)');
  close(est().b.qty, 1, 1e-9, 'the other lot did not move');
  const c = events('consumed');
  assert.equal(c.length, 1);
  close(c[0].qtyBase, 0.25, 1e-9, 'only what was tapped is confirmed use');
  close(c[0].value, 0.5, 1e-9, 'valued at the lot\'s purchase price');
  assert.equal(c[0].since, day(-3));
  assert.equal(events('stock-adjust').length, 0);
  A.adjustStock('a', -0.25, { group: true });
  close(est().a.qty, 0.5, 1e-9, 'taps beyond the estimated use take the row down');
  close(U.sum(events('consumed'), (e) => e.qtyBase), 0.5, 1e-9);
});

// ---------------------------------------------------------------- D6 lots
test('D6: perishable lots stay apart by best-before; long-life lots merge once their use is applied; lots can be moved and dated', async () => {
  await fresh({ products: [CHICKEN, RICE, { id: 'pas', name: 'Pasta', category: 'pantry', trackStock: true }], purchases: weekly('ric', [day(-17), day(-10), day(-3)]) });
  A.addStock('chk', { qty: 1, unit: 'kg', location: 'fridge', expiry: day(2), purchasePrice: 15, fromTrip: true, purchaseDate: day(0) });
  A.addStock('chk', { qty: 0.5, unit: 'kg', location: 'fridge', expiry: day(3), purchasePrice: 16, fromTrip: true, purchaseDate: day(0) });
  A.addStock('chk', { qty: 0.5, unit: 'kg', location: 'fridge', expiry: day(3), purchasePrice: 14, fromTrip: true, purchaseDate: day(0) });
  assert.equal(lots('chk').length, 2, 'same best-before merged, a different one kept apart');
  const two = lots('chk').filter((e) => e.expiry === day(3))[0];
  assert.equal(two.qty, 1);
  close(two.purchasePrice, 15, 1e-9);
  // rice (rate known): the older bag's estimated use is applied before the new one is added
  S.put('inventory', { id: 'old', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg', location: 'pantry', purchaseDate: day(-3), expiry: day(200), purchasePrice: 2, createdAt: Date.now() });
  A.addStock('ric', { qty: 1, unit: 'kg', location: 'pantry', expiry: day(220), purchasePrice: 2.5, fromTrip: true, purchaseDate: day(0) });
  const rice = lots('ric');
  assert.equal(rice.length, 1);
  close(rice[0].qty, U.round(1 + 4 / 7, 3), 1e-9, 'the new bag never revives what was already used');
  assert.equal(rice[0].expiry, day(200), 'the earliest best-before is kept');
  assert.equal(rice[0].countedAt, day(0));
  close(rice[0].purchasePrice, (2 * 4 / 7 + 2.5) / (1 + 4 / 7), 1e-9);
  // pasta (no rate yet): a bag counted on another day stays a lot of its own, so no use is lost later
  S.put('inventory', { id: 'p1', productId: 'pas', name: 'Pasta', qty: 1, unit: 'kg', location: 'pantry', purchaseDate: day(-5), purchasePrice: 2 });
  A.addStock('pas', { qty: 2, unit: 'kg', purchaseDate: day(-1) }); // "Add to stock" with "Bought on"
  assert.equal(lots('pas').length, 2);
  const added = lots('pas').filter((e) => e.id !== 'p1')[0];
  assert.deepEqual([added.purchaseDate, added.countedAt, added.location], [day(-1), day(0), 'pantry']);
  // move a chicken lot to the freezer: the frozen shelf life is proposed; place and date change, nothing is counted
  const fridge = lots('chk').filter((e) => e.expiry === day(2))[0];
  const frozen = INV.expiryFor(CHICKEN, 'freezer', new Date());
  assert.equal(frozen, day(120));
  assert.equal(INV.expiryFor({ category: 'frozen' }, 'fridge', new Date()), null, 'frozen food taken out: no date is invented');
  const nEvents = S.all('events').length;
  A.updateStockEntry(fridge.id, { location: 'freezer', expiry: frozen });
  assert.deepEqual([S.get('inventory', fridge.id).location, S.get('inventory', fridge.id).expiry], ['freezer', frozen]);
  assert.equal(S.all('events').length, nEvents, 'no use and no adjustment');
  // a counted quantity
  A.updateStockEntry(fridge.id, { qty: 0.6 });
  assert.equal(S.get('inventory', fridge.id).qty, 0.6);
  close(events('consumed').slice(-1)[0].qtyBase, 0.4);
});

test('D1/D6: "still good" (a new best-before) brings an expired perishable back; it is an adjustment only if it expired before this month', async () => {
  await fresh({ products: [CHICKEN] });
  S.put('inventory', { id: 'x2', productId: 'chk', name: 'Chicken breast', qty: 1, unit: 'kg', location: 'freezer', purchaseDate: day(-45), expiry: day(-40), purchasePrice: 14 });
  A.updateStockEntry('x2', { expiry: day(30) });
  assert.equal(S.get('inventory', 'x2').expiry, day(30));
  const adj = events('stock-adjust');
  assert.equal(adj.length, 1, 'the month\'s opening stock did not count it');
  close(adj[0].value, 14, 1e-9);
  const today = day(0), monthStart = today.slice(0, 8) + '01';
  if (monthStart < today) {
    S.put('inventory', { id: 'x3', productId: 'chk', name: 'Chicken breast', qty: 1, unit: 'kg', location: 'fridge', purchaseDate: monthStart, expiry: monthStart, purchasePrice: 10 });
    A.updateStockEntry('x3', { expiry: day(1) });
    assert.equal(events('stock-adjust').length, 1, 'expired this month: its value only comes back');
  }
});

// ---------------------------------------------------------------- D5 / D3 / D8 cats
test('D5/D3: cat rations count once per food type (product in use), others show the switch cost; excluded prices say why', () => {
  const s = snap({ household: { pets: { cats: 2, dryGramsPerCatPerDay: 60, litterKgPerWeek: 2 } },
    products: [{ id: 'wh', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry', brand: 'Whiskas', pref: { minQuality: 0 } }, { id: 'fr', name: 'Friskies croquettes', category: 'cat', subtype: 'dry', pref: { minQuality: 0 } },
      { id: 'fx', name: 'Felix pouches', category: 'cat', subtype: 'wet', pref: { minQuality: 0 } }, { id: 'sil', name: 'Silica litter', category: 'cat', subtype: 'litter', consumptionPerWeek: 1.5 },
      { id: 'dr', name: 'Dreamies', category: 'cat', subtype: 'treats', consumptionPerWeek: 0.03 }, { id: 'q', name: 'Royal Canin', category: 'cat', subtype: 'dry' }],
    prices: [rec({ productId: 'wh', price: 30, packQty: 2, packUnit: 'kg' }), rec({ productId: 'fr', price: 28, packQty: 2, packUnit: 'kg' }),
      rec({ productId: 'fx', price: 15, packQty: 12, packUnit: 'unit', packUses: 12, useKind: 'use' }), rec({ productId: 'sil', price: 25, packQty: 5, packUnit: 'l' }),
      rec({ productId: 'dr', price: 6, packQty: 60, packUnit: 'g' }), rec({ productId: 'q', price: 60, packQty: 2, packUnit: 'kg' }), rec({ productId: 'q', sellerId: 'aziza', price: 58, packQty: 2, packUnit: 'kg' })],
    purchases: [{ id: 'pu1', date: '2026-12-10', lines: [{ productId: 'wh', qtyBase: 2, base: 'kg' }] }] });
  const cc = E.catCosts(s, NOW);
  const row = (id) => cc.rows.filter((r) => r.product.id === id)[0];
  close(row('wh').monthly, 15 * 0.12 * 30.4, 1e-9);
  assert.ok(row('wh').inUse);
  assert.equal(row('fr').monthly, null, 'the ration is never counted twice');
  close(row('fr').ifSwitched, 14 * 0.12 * 30.4, 1e-9);
  close(row('wh').perCatDay, 15 * 0.06, 1e-9);
  close(row('sil').monthly, 5 * 1.5 / 7 * 30.4, 1e-9, 'litter priced per L with its own "uses per week"');
  close(row('fx').perServing, 1.25, 1e-9);
  assert.equal(row('fx').monthly, null, 'no pouch ration set: no monthly figure is invented');
  assert.equal(row('q').price, null);
  assert.deepEqual(row('q').excluded, ['quality not rated'], 'in the preferences\' own words');
  close(cc.essentialMonthly, 15 * 0.12 * 30.4 + 5 * 1.5 / 7 * 30.4, 1e-9);
  close(cc.treatsMonthly, 100 * 0.03 / 7 * 30.4, 1e-9);
  assert.deepEqual(cc.rows.map((r) => r.subtype), ['dry', 'dry', 'dry', 'wet', 'litter', 'treats']);
});

test('D8: cat food stock lasts according to the rations, for the product in use only', () => {
  const household = { pets: { cats: 2, dryGramsPerCatPerDay: 60 } };
  const products = [{ id: 'wh', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry', trackStock: true }, { id: 'fr', name: 'Friskies croquettes', category: 'cat', subtype: 'dry', trackStock: true }];
  const inventory = [{ id: 'c1', productId: 'wh', qty: 4, unit: 'kg', location: 'cat', purchaseDate: '2026-12-24' }];
  const purchases = [{ id: 'pu1', date: '2026-12-24', lines: [{ productId: 'wh', qtyBase: 4, base: 'kg' }] }];
  const ctx = { now: NOW, household, products, inventory, purchases, events: [] };
  assert.deepEqual(INV.consumptionRate(products[0], ctx), { perDay: 0.12, source: 'rations', base: 'kg', inUse: true });
  assert.ok(!(INV.consumptionRate(products[1], ctx).perDay > 0), 'one ration per food type, never once per brand');
  assert.equal(INV.consumptionRate(products[1], ctx).inUse, false);
  const dup = INV.duplicateCheck(products[0], inventory, ctx);
  assert.equal(dup.level, 'plenty');
  close(dup.stock.qty, 4 - 2 * 0.12, 1e-9);
  // the engine passes the household: adding Whiskas to the list says it is already well stocked
  const s = snap({ household: Object.assign({ budget: { monthly: 750 } }, household), products, inventory, purchases });
  assert.equal(E.checkAdd(s, products[0], 'L', NOW).stock.level, 'plenty');
});

// ---------------------------------------------------------------- D7 quantities
test('D7: running low suggests next week\'s use in whole packs; stock covering part of an item cuts it to the rest', () => {
  const s = snap({ products: [Object.assign({ consumptionPerWeek: 0.7 }, RICE)], prices: [rec({ productId: 'ric', price: 2.5, packQty: 1, packUnit: 'kg' })],
    inventory: [{ id: 'l1', productId: 'ric', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: '2026-12-26' }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg' }] });
  const tip = E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'stock')[0];
  assert.equal(tip.title, 'Partly at home: Rice');
  assert.deepEqual(tip.action, { kind: 'reduce', qty: 8, unit: 'kg' });
  close(tip.saving, 5, 1e-9, 'only the part at home is saved');
  assert.match(tip.text, /Buy 8 kg instead of 10 kg/);
  // an estimated stock is said to be one, and the rest is rounded up
  const est = snap(Object.assign({}, s, { inventory: [Object.assign({}, s.inventory[0], { purchaseDate: '2026-12-22' })] }));
  const t2 = E.planList(est, 'L', { now: NOW }).tips.filter((t) => t.type === 'stock')[0];
  assert.match(t2.text, /You have ≈ 1\.6 kg \(estimated\) — about 16 days of use\. Buy 8\.5 kg instead of 10 kg\./);
  close(t2.saving, 2.5, 1e-9, '9 packs instead of 10');
  const low = snap({ products: s.products, prices: s.prices, inventory: [Object.assign({}, s.inventory[0], { qty: 0.3 })] });
  const r = E.planList(low, 'L', { now: NOW }).tips.filter((t) => t.type === 'restock')[0];
  assert.deepEqual(r.action, { kind: 'add', qty: 1, unit: 'kg' });
  assert.match(r.text, /Buy about 1 kg/);
  assert.deepEqual(INV.suggestRestock(RICE, { qty: 0.3, base: 'kg' }, 0.1, { pack: { qty: 2, base: 'kg' }, preferredQty: 0 }), { qty: 2, base: 'kg' }, 'whole packs');
  assert.deepEqual(INV.suggestRestock(RICE, { qty: 0.3, base: 'kg' }, 0.1, { pack: { qty: 1, base: 'kg', loose: true }, preferredQty: 5 }), { qty: 5, base: 'kg' }, 'the usual quantity');
});

test('D7: "buy the rest" counts only the covered part as avoided, and the same cut is not offered again', async () => {
  await fresh({ products: [Object.assign({ consumptionPerWeek: 0.7 }, RICE)], prices: [rec({ productId: 'ric', price: 2.5, packQty: 1, packUnit: 'kg', date: day(-2) })],
    inventory: [{ id: 'l1', productId: 'ric', name: 'Rice', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: day(0) }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg', done: false }] });
  const tip = E.planList(S.snapshot(), 'L', { now: new Date() }).tips.filter((t) => t.type === 'stock')[0];
  assert.equal(tip.action.kind, 'reduce');
  A.reduceBecauseInStock('i1', tip.action.qty, tip.action.unit, tip.saving);
  assert.equal(S.get('listItems', 'i1').qty, 8);
  assert.equal(events('avoided').length, 1);
  close(events('avoided')[0].amount, 5, 1e-9);
  assert.equal(E.planList(S.snapshot(), 'L', { now: new Date() }).tips.filter((t) => t.type === 'stock').length, 0);
});

// ---------------------------------------------------------------- D9 ingredient matching
test('D9: recipe ingredients match food products only, exact names first, never by reverse containment', () => {
  const prods = [{ id: 'felix', name: 'Felix tuna pouches', category: 'cat', subtype: 'wet' }, { id: 'bp', name: 'Black pepper', category: 'pantry' },
    { id: 'sc', name: 'Chicken stock cubes', category: 'pantry' }, { id: 'paste', name: 'Double concentré de tomate 800 g', category: 'pantry' },
    { id: 'tom', name: 'Tomate', category: 'produce' }, { id: 'cb', name: 'Chicken breast', category: 'poultry' }];
  const name = (n) => (MEALS.findProduct(n, prods) || {}).name || null;
  assert.equal(name('Tuna'), null, 'cat food is never a recipe ingredient');
  assert.equal(name('Peppers'), null, 'fresh peppers are not black pepper');
  assert.equal(name('Chicken'), 'Chicken breast', 'not the stock cubes');
  assert.equal(name('Double concentré de tomate'), 'Double concentré de tomate 800 g');
  assert.equal(CAT.classify('Peppers').category, 'produce');
  assert.equal(CAT.classify('Chicken stock cubes').category, 'pantry');
});

// ---------------------------------------------------------------- D12 / D10 / D11 meals
const MEAL_PRODUCTS = [{ id: 'len', name: 'Lentils', category: 'pantry' }, { id: 'oni', name: 'Onions', category: 'produce' }];
const MEAL_PRICES = [rec({ productId: 'len', price: 3.2, packQty: 1, packUnit: 'kg' }), rec({ productId: 'oni', price: 1.4, packUnit: 'kg', loose: true })];
const SOUP = { id: 'r_soup', name: 'Lentil soup', servings: 2, protein: 'legumes', ingredients: [['Lentils', 0.25, 'kg'], ['Onions', 0.15, 'kg']] };

test('D12: meal needs are rebuilt against the stock now, so a trip\'s purchases are not added again', () => {
  const s = snap({ products: MEAL_PRODUCTS, prices: MEAL_PRICES, recipes: [SOUP] });
  const mp = E.mealPlan(s, { now: NOW });
  const before = E.mealNeeds(s, mp.slots, { now: NOW });
  assert.deepEqual(before.map((n) => [n.name, U.round(n.toBuy, 3)]), [['Lentils', 1.75], ['Onions', 1.05]]);
  s.inventory = [{ id: 'b1', productId: 'len', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: '2026-12-26' }];
  assert.deepEqual(E.mealNeeds(s, mp.slots, { now: NOW }).map((n) => n.name), ['Onions']);
  s.inventory = [{ id: 'b2', productId: 'len', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: '2026-11-01', expiry: '2026-12-20' }];
  assert.deepEqual(E.mealNeeds(s, mp.slots, { now: NOW }).map((n) => n.name), ['Lentils', 'Onions'], 'expired stock does not count');
});

test('D12: adding meal needs tops up a smaller quantity already on the list (same kind of unit) and skips bought items', async () => {
  await fresh({ products: MEAL_PRODUCTS, listItems: [{ id: 'o1', listId: 'L', productId: 'oni', name: 'Onions', qty: 500, unit: 'g', done: false },
    { id: 'l1', listId: 'L', productId: 'len', name: 'Lentils', qty: 2, unit: 'unit', done: false }] });
  const needs = [{ product: S.get('products', 'oni'), name: 'Onions', base: 'kg', toBuy: 1.05 }, { product: S.get('products', 'len'), name: 'Lentils', base: 'kg', toBuy: 1.75 }];
  assert.equal(A.addNeedsToList(needs, 'L'), 1);
  assert.equal(S.get('listItems', 'o1').qty, 1050);
  assert.equal(S.get('listItems', 'l1').qty, 2, 'pieces are never topped up with kilograms');
  assert.equal(A.addNeedsToList(needs, 'L'), 0, 'nothing twice');
});

test('D10: a recipe that uses the rest of a pack bought for another meal is preferred and says so', () => {
  const products = [{ id: 'pars', name: 'Parsley', category: 'produce' }, { id: 'pas', name: 'Pasta', category: 'pantry' }, { id: 'ric', name: 'Rice', category: 'pantry' }, { id: 'but', name: 'Butter', category: 'dairy' }];
  const prices = [rec({ productId: 'pars', price: 1, packQty: 0.1, packUnit: 'kg' }), rec({ productId: 'pas', price: 2, packQty: 1, packUnit: 'kg' }),
    rec({ productId: 'ric', price: 2, packQty: 1, packUnit: 'kg' }), rec({ productId: 'but', price: 1, packQty: 0.1, packUnit: 'kg' })];
  // same cost per portion; without the leftover the plain rice would come second (listed first)
  const recipes = [{ id: 'rA', name: 'Parsley pasta', servings: 2, ingredients: [['Pasta', 0.25, 'kg'], ['Parsley', 0.03, 'kg']] },
    { id: 'rC', name: 'Buttered rice', servings: 2, ingredients: [['Rice', 0.25, 'kg'], ['Butter', 0.03, 'kg']] },
    { id: 'rB', name: 'Parsley rice', servings: 2, ingredients: [['Rice', 0.25, 'kg'], ['Parsley', 0.03, 'kg']] }];
  const mp = E.mealPlan(snap({ products, prices, recipes }), { now: NOW });
  assert.equal(mp.slots[0].recipeId, 'rA');
  assert.equal(mp.slots[1].recipeId, 'rB');
  assert.deepEqual(mp.slots[1].reuses, ['Parsley']);
  assert.deepEqual(mp.slots[0].reuses, []);
});

test('D11: meals the household said are not for them are never planned', () => {
  const s = snap({ products: MEAL_PRODUCTS, prices: MEAL_PRICES, recipes: CAT.STARTER_RECIPES, household: { budget: { monthly: 750 }, adults: 2, food: { excludedRecipes: ['r_adas', 'r_omelette'] } } });
  const ids = E.mealPlan(s, { now: NOW }).slots.map((x) => x.recipeId);
  assert.equal(ids.length, 7);
  assert.ok(ids.indexOf('r_adas') === -1 && ids.indexOf('r_omelette') === -1, ids.join(','));
});

// ---------------------------------------------------------------- B11 seasonal produce
test('B11: in-season produce ranked by the household\'s current prices, with what is worth preserving', () => {
  const s = snap({ products: [{ id: 'cl', name: 'Clementines', category: 'produce' }, { id: 'or', name: 'Oranges', category: 'produce' }, { id: 'ci', name: 'Lemons', category: 'produce' }, { id: 'wm', name: 'Watermelon', category: 'produce' }],
    prices: [rec({ productId: 'cl', price: 2.2, packUnit: 'kg', loose: true, date: '2026-12-22' }), rec({ productId: 'or', price: 1.9, packUnit: 'kg', loose: true, date: '2026-12-22' }),
      rec({ productId: 'ci', price: 2.0, packUnit: 'kg', loose: true, date: '2026-12-22' }), rec({ productId: 'ci', price: 3.0, packUnit: 'kg', loose: true, date: '2026-10-22' }), rec({ productId: 'ci', price: 3.2, packUnit: 'kg', loose: true, date: '2026-09-22' }),
      rec({ productId: 'wm', price: 3.5, packUnit: 'kg', loose: true, date: '2026-12-22' }), rec({ productId: 'wm', price: 1.2, packUnit: 'kg', loose: true, date: '2026-08-01' }), rec({ productId: 'wm', price: 1.0, packUnit: 'kg', loose: true, date: '2026-07-20' })],
    listItems: [{ id: 'i1', listId: 'L', productId: 'wm', name: 'Watermelon', qty: 2, unit: 'kg' }] });
  const season = E.homeInsights(s, NOW).season;
  assert.deepEqual(season.slice(0, 3).map((x) => [x.label, x.unitPrice]), [['Oranges', 1.9], ['Lemons', 2], ['Clementines', 2.2]]);
  assert.equal(season[1].preserve.text, 'preserve lemons in salt');
  assert.equal(season[0].preserve, null);
  assert.equal(season[3].unitPrice, null, 'no price: listed after, never priced');
  const tip = E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'season')[0];
  assert.match(tip.text, /Your price 3\.500 DT\/kg is 192% above what you usually pay \(1\.200 DT\/kg\)/);
  assert.match(tip.text, /In season, with your current prices: Oranges 1\.900 DT\/kg/);
  // when the household's own price is not above its usual one, no "dearer now"
  const cheap = snap({ products: s.products, listItems: s.listItems, prices: [rec({ productId: 'wm', price: 1.0, packUnit: 'kg', loose: true, date: '2026-12-22' }),
    rec({ productId: 'wm', price: 1.2, packUnit: 'kg', loose: true, date: '2026-08-01' }), rec({ productId: 'wm', price: 1.4, packUnit: 'kg', loose: true, date: '2026-07-20' })] });
  assert.equal(E.planList(cheap, 'L', { now: NOW }).tips.filter((t) => t.type === 'season').length, 0);
});

test('B11: freezing is suggested only with a freezer; sauce and jam need none', () => {
  const products = [{ id: 't', name: 'Tomatoes', category: 'produce' }, { id: 'p', name: 'Peppers', category: 'produce' }];
  const opts = (freezer) => ({ month: 7, freezer, priceOf: () => ({ unitPrice: 0.8, base: 'kg', status: { current: true } }), medianOf: () => 1.0 });
  const pick = (rows, key) => rows.filter((x) => x.key === key)[0].preserve;
  const none = MEALS.seasonalOptions(products, opts(false));
  assert.equal(pick(none, 'tomate').kind, 'sauce');
  assert.equal(pick(none, 'poivron'), null);
  assert.equal(pick(MEALS.seasonalOptions(products, opts(true)), 'poivron').kind, 'freeze');
  const old = MEALS.seasonalOptions(products, { month: 7, freezer: true, priceOf: () => ({ unitPrice: 0.8, base: 'kg', status: { current: false } }), medianOf: () => 1.0 });
  assert.equal(old.filter((x) => x.unitPrice !== null).length, 0, 'an old price is never shown as the current one');
});

// ---------------------------------------------------------------- second review (H1-H6, M1-M5, L1)
/** Runs fn(setDay) with the clock moved by setDay(n) days; the real clock is put back afterwards. */
async function onDays(fn) {
  const Real = Date;
  let offset = 0;
  class Shifted extends Real {
    constructor(...a) { if (a.length === 0) super(Shifted.now()); else super(...a); }
    // the same time of day, `offset` calendar days away (daylight saving never moves it to another day)
    static now() { const t = new Real(); return new Real(t.getFullYear(), t.getMonth(), t.getDate() + offset, t.getHours(), t.getMinutes(), t.getSeconds(), t.getMilliseconds()).getTime(); }
  }
  global.Date = Shifted;
  try { await fn((n) => { offset = n; }); } finally { global.Date = Real; }
}

test('H1: a household that taps "-" at every use sees its real stock, and each use is recorded once', async () => {
  await onDays(async (setDay) => {
    setDay(-21);
    await fresh({ products: [RICE] });
    let real = 0, missed = 0, meals = 0;
    for (let d = 0; d <= 21; d++) {
      setDay(-21 + d);
      if (d % 7 === 0) { // the weekly trip: 1 kg
        S.put('purchases', { type: 'purchase', date: day(0), sellerId: 'carrefour', total: 2.5, lines: [{ productId: 'ric', qtyBase: 1, base: 'kg', cost: 2.5 }], createdAt: Date.now() });
        A.addStock('ric', { qty: 1, unit: 'kg', purchasePrice: 2.5, purchaseDate: day(0), expiry: day(365), fromTrip: true });
        real += 1;
      }
      if ([1, 3, 5, 6].indexOf(d % 7) === -1) continue;
      real -= 0.25; meals++; // a meal, and '-' on the Home row
      const row = E.homeInsights(S.snapshot(), new Date()).entries.filter((g) => g.product.id === 'ric')[0];
      if (row && row.qtyBase > 1e-9) A.adjustStock(row.entry.id, -Math.min(0.25, row.qtyBase), { group: true }); else missed++;
      close(INV.onHand(RICE, S.all('inventory'), A.stockContext()).qty, real, 0.06, 'day ' + d + ': Home shows what is really left');
    }
    assert.equal(missed, 0, 'there was always a row to tap');
    close(U.sum(events('consumed'), (e) => e.qtyBase), meals * 0.25, 1e-6, 'each use counted once');
  });
});

test('H2: stock is compared with the item in one unit; "Already at home" only when it covers it, never a whole line for part of it', () => {
  const R = Object.assign({ consumptionPerWeek: 0.7 }, RICE);
  const rice = (o) => snap(Object.assign({ products: [R], inventory: [{ id: 'l1', productId: 'ric', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: '2026-12-26' }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg' }] }, o));
  const stockTip = (s) => E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'stock')[0];
  let t = stockTip(rice());
  assert.deepEqual([t.title, t.action, t.saving], ['Partly at home: Rice', { kind: 'reduce', qty: 8, unit: 'kg' }, 0], 'no price yet: the cut, nothing counted');
  const bags = [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 2, unit: 'pack' }];
  assert.equal(stockTip(rice({ prices: [rec({ productId: 'ric', price: 12, packQty: 5, packUnit: 'kg' })], listItems: bags })), undefined, 'two 5 kg bags are still needed');
  t = stockTip(rice({ listItems: bags }));
  assert.deepEqual([t.title, t.action, t.saving], ['At home: Rice', undefined, 0], 'packs of unknown size against kilograms: said, never skipped');
  const tc = { id: 'tc', name: 'Tomato paste', category: 'pantry', trackStock: true, consumptionPerWeek: 0.25 };
  const cans = (n) => snap({ products: [tc], inventory: [{ id: 'c1', productId: 'tc', qty: n, unit: 'unit', location: 'pantry', purchaseDate: '2026-12-26' }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'tc', name: 'Tomato paste', qty: 3, unit: 'unit' }], prices: [rec({ productId: 'tc', price: 4.6, packQty: 0.8, packUnit: 'kg', date: '2026-12-24' })] });
  t = stockTip(cans(1));
  assert.deepEqual([t.title, t.action], ['Partly at home: Tomato paste', { kind: 'reduce', qty: 2, unit: 'unit' }]);
  close(t.saving, 4.6, 1e-9, 'one can at home, one can saved');
  t = stockTip(cans(3));
  assert.deepEqual([t.title, t.action], ['Already at home: Tomato paste', { kind: 'remove' }]);
  close(t.saving, 13.8, 1e-9);
});

test('H3: the usual quantity is read with its unit (250 g is 0.25 kg, packs are the latest pack)', () => {
  const s = (pref) => snap({ products: [{ id: 'cof', name: 'Coffee', category: 'drinks', trackStock: true, consumptionPerWeek: 0.25, pref }],
    prices: [rec({ productId: 'cof', price: 9, packQty: 250, packUnit: 'g' })], inventory: [{ id: 'c1', productId: 'cof', qty: 50, unit: 'g', location: 'pantry', purchaseDate: '2026-12-26' }] });
  const restock = (pref) => E.homeInsights(s(pref), NOW).low[0].restock;
  assert.deepEqual(restock({ preferredQty: 250, preferredUnit: 'g' }), { qty: 0.5, unit: 'kg', base: 'kg', label: '500 g' }, 'next week in whole packs, never 250 kg');
  assert.equal(restock({ preferredQty: 1, preferredUnit: 'kg' }).qty, 1);
  assert.equal(restock({ preferredQty: 3, preferredUnit: 'pack' }).qty, 0.75, 'three of the latest 250 g pack');
  assert.equal(restock({ preferredQty: 3, preferredUnit: 'unit' }).qty, 0.75);
  const t = E.planList(s({ preferredQty: 250, preferredUnit: 'g' }), 'L', { now: NOW }).tips.filter((x) => x.type === 'restock')[0];
  assert.deepEqual(t.action, { kind: 'add', qty: 0.5, unit: 'kg' });
});

test('H4: a new cat food in use keeps the old bag\'s estimate, whichever is saved first, and the ration is never drawn twice', async () => {
  for (const order of ['stock first', 'purchase first']) {
    await fresh({ household: { pets: { cats: 2, dryGramsPerCatPerDay: 60 } },
      products: [{ id: 'wh', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry', trackStock: true }, { id: 'fr', name: 'Friskies croquettes', category: 'cat', subtype: 'dry', trackStock: true }],
      purchases: [{ id: 'pu1', type: 'purchase', date: day(-20), sellerId: 'carrefour', total: 60, lines: [{ productId: 'wh', qtyBase: 4, base: 'kg', cost: 60 }] }] });
    A.addStock('wh', { qty: 4, unit: 'kg', purchasePrice: 15, purchaseDate: day(-20), expiry: day(160), fromTrip: true });
    const onHand = (pid) => INV.onHand(S.get('products', pid), S.all('inventory'), A.stockContext());
    close(onHand('wh').qty, 4 - 20 * 0.12, 1e-9);
    const buy = () => S.put('purchases', { id: 'pu2', type: 'purchase', date: day(0), sellerId: 'carrefour', total: 28, lines: [{ productId: 'fr', qtyBase: 2, base: 'kg', cost: 28 }] });
    if (order === 'purchase first') buy();
    A.addStock('fr', { qty: 2, unit: 'kg', purchasePrice: 14, purchaseDate: day(0), expiry: day(180), fromTrip: true });
    if (order === 'stock first') buy(); // finishTrip's order
    close(onHand('wh').qty, 1.6, 1e-9, order + ': the Whiskas bag keeps the use estimated so far');
    assert.ok(onHand('wh').estimated);
    assert.ok(!(onHand('wh').perDay > 0), 'no longer drawn: Friskies is in use');
    close(onHand('fr').perDay, 0.12, 1e-9);
    close(INV.stockValue(S.all('inventory'), A.stockContext()), 1.6 * 15 + 2 * 14, 1e-6);
  }
});

test('H5: a lot from the previous version (every trip merged, newest trip\'s date) is estimated from the day it was created', () => {
  const dates = [-37, -30, -23, -16, -9, -2].map((n) => U.isoDate(U.addDays(NOW, n)));
  const s = snap({ products: [RICE], prices: [rec({ productId: 'ric', price: 2.5, packQty: 1, packUnit: 'kg', date: '2026-12-24' })],
    purchases: dates.map((d, i) => ({ id: 'pu' + i, type: 'purchase', date: d, lines: [{ productId: 'ric', qtyBase: 1, base: 'kg', cost: 2.5 }] })),
    inventory: [{ id: 'old', productId: 'ric', name: 'Rice', qty: 6, unit: 'kg', location: 'pantry', purchaseDate: dates[5], purchasePrice: 2.5, createdAt: U.parseDate(dates[0]).getTime() }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg' }] });
  assert.equal(INV.asOf(s.inventory[0]), dates[0]);
  close(E.homeInsights(s, NOW).entries[0].qtyBase, 6 - 37 / 7, 1e-9);
  assert.equal(E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'stock').length, 0, 'never "Already at home" for rice eaten weeks ago');
  assert.equal(INV.asOf({ purchaseDate: '2026-12-20', createdAt: NOW.getTime() }), '2026-12-20', 'added today with an earlier "Bought on"');
});

test('H6: a new pack never takes an old pack\'s early best-before', async () => {
  await fresh({ products: [{ id: 'oil', name: 'Olive oil', category: 'pantry', trackStock: true, consumptionPerWeek: 0.25 }] });
  S.put('inventory', { id: 'old', productId: 'oil', name: 'Olive oil', qty: 0.5, unit: 'l', location: 'pantry', purchaseDate: day(-362), countedAt: day(0), expiry: day(3), purchasePrice: 18 });
  A.addStock('oil', { qty: 2, unit: 'l', purchasePrice: 19, purchaseDate: day(0), expiry: day(365), fromTrip: true });
  const rows = () => lots('oil').map((e) => [e.qty, e.expiry]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(rows(), [[0.5, day(3)], [2, day(365)]]);
  A.addStock('oil', { qty: 1, unit: 'l', purchasePrice: 19, purchaseDate: day(0), expiry: day(350), fromTrip: true });
  assert.deepEqual(rows(), [[0.5, day(3)], [3, day(350)]], 'close dates, both far away: one lot, the earlier date');
});

test('M1/M2: "+" within what was recorded only corrects the estimate; more than was ever recorded arrived without a purchase', async () => {
  const setUp = async () => {
    await fresh({ products: [RICE], household: { stockSnapshots: { [U.monthKey(new Date())]: 20 } } });
    S.put('purchases', { type: 'purchase', date: day(-21), sellerId: 'carrefour', total: 10, lines: [{ productId: 'ric', qtyBase: 2, base: 'kg', cost: 10 }] });
    S.put('purchases', { type: 'purchase', date: day(-7), sellerId: 'carrefour', total: 10, lines: [{ productId: 'ric', qtyBase: 2, base: 'kg', cost: 10 }] });
    S.put('inventory', { id: 'lot', productId: 'ric', name: 'Rice', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: day(-7), purchasePrice: 5 });
    close(INV.onHand(RICE, S.all('inventory'), A.stockContext()).qty, 1, 1e-9);
  };
  const used = () => E.budgetSummary(S.snapshot(), new Date()).consumedEstimate;
  await setUp();
  const u0 = used();
  A.adjustStock('lot', 0.5, { group: true }); // the estimate says 1 kg, there are 1.5 kg
  assert.equal(events('stock-adjust').length, 0, 'nothing arrived without a purchase');
  close(events('consumed')[0].qtyBase, 0.5, 1e-9, 'the use the count confirms');
  close(u0 - used(), 2.5, 1e-6, 'the month\'s use drops by what was found');
  assert.equal(S.get('inventory', 'lot').estimatedQty, true, '"+" on an estimate stays an estimate');
  await setUp();
  A.updateStockEntry('lot', { qty: 2.5 }); // counted: more than the bag ever held
  const adj = events('stock-adjust');
  assert.deepEqual(adj.map((e) => [e.qtyBase, e.value]), [[0.5, 2.5]]);
  assert.equal(events('consumed').length, 0);
});

test('M3: "buy the rest" stays an avoided purchase when the trip buys the rest', async () => {
  await fresh({ products: [Object.assign({ consumptionPerWeek: 0.7 }, RICE)], prices: [rec({ productId: 'ric', price: 2.5, packQty: 1, packUnit: 'kg', date: day(-2) })],
    inventory: [{ id: 'l1', productId: 'ric', name: 'Rice', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: day(0) }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg', done: false }] });
  const tip = E.planList(S.snapshot(), 'L', { now: new Date() }).tips.filter((t) => t.type === 'stock')[0];
  A.reduceBecauseInStock('i1', tip.action.qty, tip.action.unit, tip.saving);
  const credited = () => U.sum(BUD.creditedAvoided(S.all('events'), S.all('purchases')), (e) => e.amount);
  close(credited(), 5, 1e-9);
  const plan = E.planList(S.snapshot(), 'L', { now: new Date() });
  const stop = plan.stops.filter((st) => st.lines.length)[0];
  A.finishTrip(plan, { date: day(0), receiptConfirmed: true, stops: [{ sellerId: stop.sellerId, lines: stop.lines.map((l) => ({ itemId: l.itemId, planLine: l, cost: l.cost })) }] });
  close(credited(), 5, 1e-9, 'buying the 8 kg that day does not cancel it');
});

test('M4: the Cats card ranks prices as the plan does (a brand already bought is vetted)', () => {
  const s = snap({ household: { pets: { cats: 2, dryGramsPerCatPerDay: 60 } }, products: [{ id: 'wh', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry', brand: 'Whiskas', trackStock: true }],
    prices: [rec({ productId: 'wh', brand: 'Whiskas', price: 30, packQty: 2, packUnit: 'kg' })],
    purchases: [{ id: 'pu1', type: 'purchase', date: '2026-12-10', lines: [{ productId: 'wh', brand: 'Whiskas', qtyBase: 2, base: 'kg', cost: 30 }] }] });
  const row = E.catCosts(s, NOW).rows[0];
  assert.equal(row.excluded, null);
  close(row.monthly, 15 * 0.12 * 30.4, 1e-9);
  s.purchases = [];
  assert.deepEqual(E.catCosts(s, NOW).rows[0].excluded, ['quality not rated'], 'not bought yet: excluded, said why');
});

test('L1: an out-of-season price within half a percent of the usual one is not "0% above"', () => {
  const s = snap({ products: [{ id: 'tom', name: 'Tomatoes', category: 'produce' }],
    prices: [rec({ productId: 'tom', price: 2.0, packUnit: 'kg', date: '2026-10-01' }), rec({ productId: 'tom', price: 2.0, packUnit: 'kg', date: '2026-11-01' }), rec({ productId: 'tom', price: 2.01, packUnit: 'kg', date: '2026-12-24' })],
    listItems: [{ id: 'i1', listId: 'L', productId: 'tom', name: 'Tomatoes', qty: 1, unit: 'kg' }] });
  assert.equal(CAT.inSeason('Tomatoes', 12), false);
  assert.equal(E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'season').length, 0);
  s.prices[2].price = 2.2;
  assert.match(E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'season')[0].text, /is 10% above what you usually pay/);
});

test('Stock-up advice counts the stock Home estimates, not what was recorded weeks ago', () => {
  const s = snap({ products: [{ id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true, consumptionPerWeek: 0.5 }],
    prices: [rec({ productId: 'jav', price: 1.8, packQty: 1, packUnit: 'l', date: '2026-12-22' }), rec({ productId: 'jav', price: 6, packQty: 5, packUnit: 'l', date: '2026-12-22' })],
    inventory: [{ id: 'e1', productId: 'jav', qty: 4, unit: 'l', location: 'cleaning', purchaseDate: '2026-10-20' }], // used up since, by the rate
    listItems: [{ id: 'i1', listId: 'L', productId: 'jav', name: 'Javel', qty: 1, unit: 'l' }] });
  const bulk = E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'bulk')[0];
  assert.match(bulk.text, /lasts about 10 weeks\.$/, '5 L at 0.5 L a week, nothing left at home');
});

test('An item added without a quantity takes the product\'s usual quantity and unit', async () => {
  await fresh({ products: [Object.assign({ pref: { preferredQty: 2, preferredUnit: 'kg' } }, RICE), { id: 'oil', name: 'Olive oil', category: 'pantry', lastUnit: 'l' }] });
  const it = A.addProductToList('ric', 'L');
  assert.deepEqual([it.qty, it.unit], [2, 'kg']);
  const oil = A.addProductToList('oil', 'L');
  assert.deepEqual([oil.qty, oil.unit], [1, 'l'], 'no usual quantity: one, in its last unit');
  S.remove('listItems', it.id);
  const given = A.addProductToList('ric', 'L', 5, 'kg');
  assert.deepEqual([given.qty, given.unit], [5, 'kg']);
});

// ---------------------------------------------------------------- screens (real UI code on a minimal fake page, no browser)
let ui = null;
function screens() {
  if (ui) return ui;
  const els = {}, on = {}, toasts = [];
  const el = (id) => els[id] || (els[id] = { id, innerHTML: '', textContent: '', value: '', style: {}, scrollTop: 0, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; }, contains() { return false; }, focus() {} });
  let n = 0;
  globalThis.document = { getElementById: el, addEventListener: (t, fn) => { (on[t] = on[t] || []).push(fn); }, querySelectorAll: () => [], querySelector: () => null,
    body: { style: {} }, activeElement: null, createElement: () => el('new' + (++n)) };
  TS.images = TS.images || { cachedUrl: () => null, url: () => Promise.resolve(null), photoNotes: () => [], autoSuggest() {}, online: () => false };
  TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({}), onStatus() {} };
  ['ui/core.js', 'ui/views.js', 'ui/sheets.js'].forEach((f) => require(path.join(base, f)));
  TS.ui.toast = (t) => toasts.push(t);
  function fire(type, target) { // an error in a handler (logged by the app) fails the test
    const errors = [], log = console.error;
    console.error = (e) => errors.push(e);
    try { (on[type] || []).forEach((fn) => fn({ target, preventDefault() {} })); } finally { console.error = log; }
    assert.deepEqual(errors, [], type + ' handler failed');
  }
  const click = (action, attrs) => fire('click', { tagName: 'BUTTON', closest(sel) { return sel === '[data-action]' ? this : null; },
    getAttribute: (k) => (k === 'data-action' ? action : attrs && attrs[k] !== undefined ? String(attrs[k]) : null) });
  function submit(html, name, changes) { // the form data-form="name" in html, as the browser sends it, with some fields changed
    const at = html.indexOf('data-form="' + name + '"'), part = html.slice(at, html.indexOf('</form>', at));
    const attr = (tag, a) => { const m = new RegExp('\\s' + a + '="([^"]*)"').exec(tag); return m ? m[1] : null; };
    const elements = (part.match(/<input[^>]*>/g) || []).map((tag) => ({ name: attr(tag, 'name'), type: attr(tag, 'type') || 'text', value: attr(tag, 'value') || '', checked: /\schecked(?=[\s>])/.test(tag) }));
    Object.keys(changes || {}).forEach((k) => {
      const e = elements.find((x) => x.name === k);
      assert.ok(e, 'no field ' + k + ' in the ' + name + ' form');
      e.value = String(changes[k]);
    });
    fire('submit', { elements, getAttribute: (k) => (k === 'data-form' ? name : null) });
  }
  ui = { el, click, submit, toasts, V: TS.views };
  return ui;
}

test('M5: the Lists "At home" chip shows the stock as Home estimates it (cat rations included)', async () => {
  const { el, V } = screens();
  await fresh({ household: { pets: { cats: 2, dryGramsPerCatPerDay: 60 } }, products: [{ id: 'wh', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry', trackStock: true }],
    purchases: [{ id: 'pu1', type: 'purchase', date: day(-10), sellerId: 'carrefour', total: 60, lines: [{ productId: 'wh', qtyBase: 4, base: 'kg', cost: 60 }] }],
    inventory: [{ id: 'c1', productId: 'wh', name: 'Whiskas croquettes', qty: 4, unit: 'kg', location: 'cat', purchaseDate: day(-10), expiry: day(150), purchasePrice: 15 }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'wh', name: 'Whiskas croquettes', qty: 2, unit: 'kg', done: false, position: 0 }] });
  S.setMeta('activeListId', 'L');
  V.renderLists();
  assert.match(el('items').innerHTML, /At home: ≈ 2\.8 kg \(est\.\)/);
});

test('H1/M3 screens: a tap the estimate already counted says so; "buy the rest" says what is counted as avoided', async () => {
  const { click, toasts } = screens();
  await fresh({ products: [RICE], purchases: weekly('ric', [day(-17), day(-10), day(-3)]) });
  S.put('inventory', { id: 'a', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg', location: 'pantry', purchaseDate: day(-3), purchasePrice: 2 });
  click('stock-minus', { 'data-id': 'a', 'data-group': '1' });
  assert.equal(toasts[toasts.length - 1], 'Rice: ≈ 570 g (est.) left — this use was already in the estimate');
  await fresh({ products: [Object.assign({ consumptionPerWeek: 0.7 }, RICE)], inventory: [{ id: 'l1', productId: 'ric', name: 'Rice', qty: 2, unit: 'kg', location: 'pantry', purchaseDate: day(0) }],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg', done: false }, { id: 'i2', listId: 'L', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg', done: false }] });
  click('tip-reduce', { 'data-id': 'i1', 'data-qty': 8, 'data-unit': 'kg', 'data-amount': 5 });
  assert.equal(toasts[toasts.length - 1], 'Rice: 8 kg to buy — the part at home is an estimated avoided purchase (not counted if you buy more within 2 weeks)');
  click('tip-reduce', { 'data-id': 'i2', 'data-qty': 8, 'data-unit': 'kg', 'data-amount': 5 });
  assert.equal(toasts[toasts.length - 1], 'Rice: 8 kg to buy — the part at home was already counted as avoided');
  S.patch('listItems', 'i1', { qty: 10 });
  click('tip-reduce', { 'data-id': 'i1', 'data-qty': 8, 'data-unit': 'kg', 'data-amount': 0 });
  assert.equal(toasts[toasts.length - 1], 'Rice: 8 kg to buy', 'no price: nothing is said to be counted');
});

test('Settings > Cats: wet pouches per cat per day and litter in litres per week are saved with the rations', async () => {
  const { el, click, submit } = screens();
  await fresh({ household: { pets: { cats: 2, dryGramsPerCatPerDay: 60 } } });
  click('open-settings');
  const html = el('sheetBody').innerHTML;
  assert.match(html, /Wet pouches per cat per day/);
  assert.match(html, /Litter, litres per week/);
  submit(html, 'cats', { pouches: 1, litterLitres: 3 });
  const pets = S.household().pets;
  assert.deepEqual([pets.cats, pets.dryGramsPerCatPerDay, pets.wetPouchesPerCatPerDay, pets.litterLitresPerWeek], [2, 60, 1, 3]);
});
