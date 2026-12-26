// Money tests (budget, trips, savings) — run with:  node --test
// Engine functions are tested directly; trip recording goes through the real store and actions in memory (TS.db stubbed).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');

// In-memory database: the store keeps everything in memory, nothing is written.
TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), writeBatch: () => Promise.resolve(), persist: () => Promise.resolve(false),
  clearAll: () => Promise.resolve(), mode: () => 'memory', putBlob: () => Promise.resolve(), getBlob: () => Promise.resolve(null), deleteBlob: () => Promise.resolve() };
const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
['data/store.js', 'data/seed.js', 'app/actions.js'].forEach((f) => require(path.join(base, f)));
const { util: U, prices: P, budget: BUD, engine: E, store: S, actions: A } = TS;

const NOW = new Date(2026, 11, 26); // 26 Dec 2026
const close = (a, b, eps = 1e-6, msg) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'm' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);

// ---------------------------------------------------------------- lineSaving
test('lineSaving: a reference taken from a promotion tag\'s "was" price is never a measured saving (B1)', () => {
  // Carrefour's only record: an expired discount whose tag claimed "was 7.000".
  const records = [rec({ productId: 'oil', sellerId: 'carrefour', brand: 'Safia', price: 4.9, packUnit: 'l', date: '2026-12-15', promo: { kind: 'discount', refPrice: 7, expires: '2026-12-20' } })];
  const offers = P.latestOffers(records, NOW, 'pantry');
  const line = { productId: 'oil', sellerId: 'souk', brand: 'Safia', qtyBase: 3, base: 'l', cost: 15, priceConfirmed: true };
  const s = BUD.lineSaving(line, { now: NOW, records, baselineSellerId: 'carrefour', category: 'pantry' });
  assert.equal(offers[0].derived, 'regular-after-promo'); close(offers[0].unitPrice, 7);
  assert.equal(s.kind, 'estimated', 'the tag claims 7.000: an estimate, never measured'); close(s.amount, 6, 1e-9);
  // A real regular record (seen 6 days ago) is an observation: that one can measure a saving.
  const real = [rec({ productId: 'oil', sellerId: 'carrefour', brand: 'Safia', price: 5.1, packUnit: 'l', date: '2026-12-20' })];
  const m = BUD.lineSaving(line, { now: NOW, records: real, baselineSellerId: 'carrefour', category: 'pantry' });
  assert.equal(m.kind, 'measured'); close(m.amount, 0.3, 1e-9);
});

test('lineSaving: a reference offer flagged as derived stays an estimate even if labelled verified (B1)', () => {
  const recs = [rec({ productId: 'oil', sellerId: 'carrefour', price: 7, packUnit: 'l', date: '2026-12-24' })];
  const orig = P.latestOffers;
  const line = { productId: 'oil', sellerId: 'souk', qtyBase: 3, base: 'l', cost: 15, priceConfirmed: true };
  const as = (derived) => { P.latestOffers = (r, now, cat) => orig(r, now, cat).map((o) => Object.assign({}, o, { derived })); return BUD.lineSaving(line, { now: NOW, records: recs, baselineSellerId: 'carrefour' }); };
  try {
    assert.equal(as('regular-after-promo').kind, 'estimated');
    assert.equal(as('not-qualified').kind, 'estimated');
    assert.equal(as('previous-regular').kind, 'estimated', 'an older record stands in for the price now: not seen as it is');
    assert.equal(as(null).kind, 'measured', 'the latest record itself, seen 2 days ago');
  } finally { P.latestOffers = orig; }
});

test('lineSaving: only a genuine promotion is a "promotion" saving; the raw flag still finds the usual price', () => {
  const records = [rec({ productId: 'm', sellerId: 'carrefour', price: 2, packUnit: 'l', date: '2026-11-10' }), rec({ productId: 'm', sellerId: 'carrefour', price: 2.1, packUnit: 'l', date: '2026-12-01' }),
    rec({ id: 'promo', productId: 'm', sellerId: 'carrefour', price: 1.6, packUnit: 'l', date: '2026-12-24', promo: { kind: 'discount', refPrice: 2.4, expires: '2026-12-31' } })];
  const line = { productId: 'm', sellerId: 'carrefour', qtyBase: 2, base: 'l', cost: 3.2, priceConfirmed: true, priceRecordId: 'promo' };
  const genuine = BUD.lineSaving(Object.assign({}, line, { promo: true, onPromo: true }), { now: NOW, records, baselineSellerId: 'carrefour' });
  assert.equal(genuine.reason, 'promotion'); close(genuine.amount, (2.05 - 1.6) * 2, 1e-9);
  assert.equal(BUD.lineSaving(Object.assign({}, line, { promo: false, onPromo: true }), { now: NOW, records, baselineSellerId: 'carrefour' }), null, 'not judged genuine: no promotion saving at the usual shop');
});

// ---------------------------------------------------------------- monthSummary
test('monthSummary: measured and estimated stay apart per reason; plan prices not checked are reported (A2, A4)', () => {
  const purchases = [
    { id: 'a', date: '2026-12-05', sellerId: 'souk', tripId: 't1', total: 50, payments: { cash: 50 },
      lines: [{ category: 'produce', cost: 30, amountChecked: true, saving: { amount: 2, kind: 'measured', reason: 'cheaper-shop' } },
        { category: 'produce', cost: 20, amountChecked: false, priceConfirmed: false, saving: { amount: 1.5, kind: 'estimated', reason: 'cheaper-shop' } }] },
    { id: 'b', date: '2026-12-06', sellerId: 'carrefour', tripId: 't2', total: 12, payments: { cash: 12 }, lines: [{ category: 'pantry', cost: 7, priceConfirmed: false }, { category: 'pantry', cost: 5 }] }
  ];
  const s = BUD.monthSummary({ now: NOW, household: { budget: { monthly: 750 } }, purchases, events: [] });
  assert.deepEqual(s.savings.byReason['cheaper-shop'], { measured: 2, estimated: 1.5, total: 3.5 });
  close(s.savings.measured, 2); close(s.savings.estimated, 1.5);
  close(s.unconfirmedSpent, 27, 1e-9, 'checked amounts and old lines without a flag are not counted');
});

test('monthSummary: an avoided purchase counts once per stock, and not when the product was bought soon after (A10)', () => {
  const ev = (id, date, amount) => ({ id, type: 'avoided', productId: 'jav', amount, date });
  const buy = (id, date) => ({ id, date, sellerId: 'carrefour', total: 4.6, lines: [{ productId: 'jav', category: 'cleaning', cost: 4.6, qtyBase: 1, base: 'pack' }] });
  let s = BUD.monthSummary({ now: NOW, purchases: [], events: [ev('e1', '2026-12-02', 4.6), ev('e2', '2026-12-09', 4.6)] });
  close(s.savings.byReason.avoided.estimated, 4.6, 1e-9, 'two skips against the same stock: one avoided purchase');
  s = BUD.monthSummary({ now: NOW, purchases: [buy('b1', '2026-12-12')], events: [ev('e1', '2026-12-02', 4.6), ev('e2', '2026-12-09', 4.6), ev('e3', '2026-12-20', 4.6)] });
  close(s.savings.estimated, 4.6, 1e-9, 'skips followed by a purchase within 14 days only postponed it; a skip after the new purchase counts');
  assert.equal(BUD.creditedAvoided([ev('e3', '2026-12-20', 4.6)], [buy('b2', '2026-12-25')]).length, 0);
  assert.equal(BUD.creditedAvoided([{ type: 'avoided', amount: 5, date: '2026-12-10' }], []).length, 1, 'events without a product still count');
});

test('monthSummary: consumption = spent + opening stock + stock added without spending − stock now; never negative (A3)', () => {
  const inventory = [{ id: 'i1', productId: 'rice', qty: 10, unit: 'kg', purchasePrice: 3, location: 'pantry' }, { id: 'i2', productId: 'oil', qty: 4, unit: 'l', purchasePrice: 15, location: 'pantry' }];
  const stockNow = TS.inventory.stockValue(inventory, { now: NOW, events: [], purchases: [] }); // 90 with nothing learned yet
  const purchases = [{ id: 'p', date: '2026-12-05', tripId: 't', total: 60, lines: [{ category: 'pantry', cost: 60 }] }];
  const events = [{ type: 'stock-adjust', productId: 'oil', value: 20, date: '2026-12-03' }, { type: 'stock-adjust', productId: 'x', value: 50, date: '2026-11-03' }];
  let s = BUD.monthSummary({ now: NOW, household: {}, purchases, events, inventory, snapshots: { '2026-12': 100 } });
  close(s.stockValue, stockNow); close(s.consumedEstimate, 60 + 100 + 20 - stockNow, 1e-9); close(s.stockAdjust, 20);
  // Stock entered by hand with no snapshot to compare: not a negative "used" figure.
  s = BUD.monthSummary({ now: NOW, household: {}, purchases: [], events: [], inventory, snapshots: { '2026-12': 0 } });
  assert.equal(s.consumedEstimate, null); assert.equal(s.consumedUnclear, true);
  s = BUD.monthSummary({ now: NOW, household: {}, purchases: [], events: [{ type: 'stock-adjust', value: stockNow, date: '2026-12-02' }], inventory, snapshots: { '2026-12': 0 } });
  close(s.consumedEstimate, 0, 1e-9, 'the same stock recorded as added without spending: nothing used');
  // Spending only (the plan's budget left): the stock is not valued at all.
  s = BUD.monthSummary({ now: NOW, household: {}, purchases, events, inventory, snapshots: { '2026-12': 100 }, stock: false });
  assert.deepEqual([s.stockValue, s.consumedEstimate, s.consumedUnclear], [null, null, false]); close(s.spent, 60); close(s.remaining, 690);
});

test('monthSummary: the forecast uses usual months, never a stock-up spread over the month (A5)', () => {
  const trips = (month, n, total) => Array.from({ length: n }, (_, i) => ({ id: month + i, tripId: month + i, date: month + '-' + String(3 + i * 5).padStart(2, '0'), total: total / n, lines: [] }));
  const stockUp = [{ id: 'big', tripId: 'big', date: '2026-12-02', total: 300, lines: [] }];
  const now2 = new Date(2026, 11, 2);
  let s = BUD.monthSummary({ now: now2, purchases: stockUp });
  assert.equal(s.projected, null, 'no usual month yet and only 2 days recorded: no forecast');
  const hist = trips('2026-09', 4, 600).concat(trips('2026-10', 4, 620), trips('2026-11', 4, 600));
  s = BUD.monthSummary({ now: now2, purchases: hist.concat(stockUp) });
  const typical = U.median([600 / 30, 620 / 31, 600 / 30]);
  close(s.projected, 300 + 29 * typical, 1e-6); assert.equal(s.projectedBasis, 'history'); assert.ok(s.projected < 1000, 'not 300 / 2 × 31 = 4650');
  // No history, a week of use known from the stock: spending so far + the days left at that rate. The household's first
  // purchase was on 2 Dec, so 10 Dec is 9 days recorded (MONEY-8), not 10.
  s = BUD.monthSummary({ now: new Date(2026, 11, 10), purchases: stockUp, inventory: [], snapshots: { '2026-12': 0 }, events: [] });
  close(s.consumedEstimate, 300); close(s.projected, 300 + 21 * 300 / 9, 1e-6); assert.equal(s.projectedBasis, 'consumption');
});

test('monthSummary: each month has its own budget; the pace is computed by the engine', () => {
  const hh = { budget: { monthly: 650, baseline: 750, before: 750, byMonth: { '2026-12': 650 } } };
  let s = BUD.monthSummary({ now: NOW, household: hh, purchases: [{ id: 'a', date: '2026-12-05', total: 700, lines: [] }] });
  close(s.budget, 650); close(s.baseline, 750); assert.equal(s.pace.state, 'over');
  s = BUD.monthSummary({ now: NOW, month: '2026-11', household: hh, purchases: [] });
  close(s.budget, 750, 1e-9, 'November still had the 750 DT budget');
});

// ---------------------------------------------------------------- monthHistory, baseline
test('monthHistory: partly recorded months are never the lowest; budgets, baseline and use per month (A6, A8)', () => {
  const t = (id, date, total) => ({ id, tripId: id, date, total, lines: [] });
  const purchases = [t('o1', '2026-10-22', 180), t('n1', '2026-11-02', 200), t('n2', '2026-11-09', 220), t('n3', '2026-11-20', 220), t('d1', '2026-12-04', 100)];
  const hh = { budget: { monthly: 650, baseline: 750, before: 750, byMonth: { '2026-12': 650 } } };
  const h = BUD.monthHistory(purchases, NOW, { household: hh, snapshots: { '2026-11': 120, '2026-12': 150 }, events: [{ type: 'stock-adjust', value: 10, date: '2026-11-15' }] });
  const oct = h.months.find((m) => m.month === '2026-10'), nov = h.months.find((m) => m.month === '2026-11'), dec = h.months.find((m) => m.month === '2026-12');
  assert.equal(oct.partial, true, 'first month, started on the 22nd'); assert.equal(nov.partial, false);
  assert.equal(h.lowest.month, '2026-11', 'October (180 DT, partly recorded) is not the lowest');
  close(nov.budget, 750); close(dec.budget, 650); close(nov.vsBaseline, 640 - 750, 1e-9);
  close(nov.consumed, 640 + 120 + 10 - 150, 1e-9); assert.equal(oct.consumed, null, 'no opening stock known for October');
});

test('budgetWith: a new monthly budget is recorded for its month; the 750 DT baseline never changes', () => {
  let b = BUD.budgetWith({ monthly: 750 }, 650, NOW);
  assert.deepEqual(b, { monthly: 650, baseline: 750, before: 750, byMonth: { '2026-12': 650 } });
  b = BUD.budgetWith(b, 600, new Date(2027, 1, 3));
  assert.deepEqual(b.byMonth, { '2026-12': 650, '2027-02': 600 }); close(b.baseline, 750); close(b.before, 750);
  close(BUD.budgetFor(b, '2026-11'), 750); close(BUD.budgetFor(b, '2027-01'), 650); close(BUD.budgetFor(b, '2027-03'), 600);
  assert.deepEqual(BUD.budgetWith(b, 600, NOW), b, 'same amount: nothing recorded');
});

test('tripSummaries: savings by kind, extra travel once per trip, net and amounts not checked', () => {
  const trips = BUD.tripSummaries([
    { id: 'a', tripId: 't', date: '2026-12-05', sellerId: 'carrefour', total: 20, transport: { cost: 3.25, extra: 2.25 }, createdAt: 1, lines: [{ cost: 20, amountChecked: true, saving: { amount: 1, kind: 'measured', reason: 'cheaper-shop' } }] },
    { id: 'b', tripId: 't', date: '2026-12-05', sellerId: 'souk', total: 9.6, transport: { cost: 0, extra: 0 }, createdAt: 2, lines: [{ cost: 9.6, amountChecked: false, saving: { amount: 4.8, kind: 'estimated', reason: 'cheaper-shop' } }] }
  ]);
  assert.equal(trips.length, 1);
  const t = trips[0];
  close(t.savings.measured, 1); close(t.savings.estimated, 4.8); close(t.travelExtra, 2.25); close(t.net, 5.8 - 2.25, 1e-9); close(t.unconfirmed, 9.6); close(t.total, 29.6);
  assert.equal(t.netIsEstimate, true);
});

// ---------------------------------------------------------------- recording a trip (store + actions)
const TODAY = U.isoDate(new Date()), YESTERDAY = U.isoDate(U.addDays(new Date(), -1));
function household(extra) {
  S.reset();
  S.setMeta('profile', { memberId: 'me', name: 'Me' });
  S.put('household', Object.assign({ id: 'main', budget: { monthly: 750, baseline: 750 }, adults: 2, convenientSellerId: 'carrefour', pluxeeMonthly: 0, stockSnapshots: {},
    transport: { costPerKm: 0, perStopCost: 0, defaultDistanceKm: 1, maxStops: 4, minExtraStopSaving: 0 } }, extra || {}));
  S.put('sellers', { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1 });
  S.put('sellers', { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 });
  S.put('sellers', { id: 'souk', name: 'Souk', type: 'market', distanceKm: 4, pluxee: false });
  S.put('lists', { id: 'L', name: 'List' });
}
function item(id, productId, qty, unit) { return S.put('listItems', { id, listId: 'L', productId, name: (S.get('products', productId) || {}).name || productId, qty, unit }); }
function plan() { return E.planList(S.snapshot(), 'L', { includeDone: true }); }
function lineOf(p, itemId) { for (const st of p.stops) for (const l of st.lines) if (l.itemId === itemId) return { stop: st, line: l }; return null; }
function record(p, entries, extra) {
  const stops = {};
  entries.forEach((e) => { const x = lineOf(p, e.itemId); const sid = x ? x.stop.sellerId : e.sellerId; (stops[sid] = stops[sid] || { sellerId: sid, pluxee: 0, card: 0, lines: [] }).lines.push(Object.assign({ planLine: x ? x.line : null, need: x ? x.line.need : p.rows[e.itemId].need }, e)); });
  return A.finishTrip(p, Object.assign({ date: TODAY, stops: Object.values(stops) }, extra || {}));
}
function oilHousehold() {
  household();
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'a-oil', productId: 'oil', sellerId: 'aziza', price: 15, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  item('i-oil', 'oil', 2, 'l');
}
const receipts = () => S.all('prices').filter((r) => r.source === 'receipt');
const stockOf = (pid) => U.sum(S.all('inventory').filter((e) => e.productId === pid), (e) => TS.units.toBase(e.qty, e.unit).qty);

test('finishTrip: the quantity actually bought drives the line, the receipt price, the stock and the saving (A1)', () => {
  oilHousehold();
  let p = plan();
  assert.equal(lineOf(p, 'i-oil').stop.sellerId, 'aziza');
  let [pur] = record(p, [{ itemId: 'i-oil', cost: 15, qty: 1 }]);
  const l = pur.lines[0];
  close(l.qtyBase, 1); close(l.unitPrice, 15); assert.equal(l.priceConfirmed, true); assert.equal(l.amountChecked, true);
  assert.deepEqual([l.saving.kind, l.saving.reason], ['measured', 'cheaper-shop']); close(l.saving.amount, 3, 1e-9, 'one bottle: 18 − 15');
  assert.equal(receipts().length, 1); close(receipts()[0].price, 15); close(receipts()[0].packQty, 1);
  close(stockOf('oil'), 1);
});

test('finishTrip: an amount far from the plan with the quantity left as planned is not a confirmed price (A1 guard)', () => {
  oilHousehold();
  const [pur] = record(plan(), [{ itemId: 'i-oil', cost: 15 }]); // 2 bottles planned, 15 DT typed, quantity not touched
  const l = pur.lines[0];
  assert.equal(l.priceConfirmed, false, 'no confirmed price'); assert.equal(l.amountChecked, true, 'the amount itself was typed');
  assert.equal(receipts().length, 0, 'no receipt price nobody saw');
  assert.equal(l.saving.kind, 'estimated'); close(l.saving.amount, 3, 1e-9, 'the smaller reading (one bottle at 15), not 21');
  close(U.sum(S.all('inventory'), (e) => e.qty * e.purchasePrice), 15, 1e-9, 'stock value matches what was paid');
  // A small price change with the planned quantity is still a confirmed price.
  oilHousehold();
  const [p2] = record(plan(), [{ itemId: 'i-oil', cost: 31.5 }]);
  assert.equal(p2.lines[0].priceConfirmed, true); close(receipts()[0].price, 15.75);
});

test('finishTrip: amounts left as planned are plan prices, not checked — unless the receipt box is ticked (A4/F3)', () => {
  oilHousehold();
  let [pur] = record(plan(), [{ itemId: 'i-oil', cost: 30 }]);
  assert.equal(pur.lines[0].amountChecked, false); assert.equal(pur.lines[0].priceConfirmed, false); assert.equal(receipts().length, 0);
  const sum = E.budgetSummary(S.snapshot(), new Date());
  close(sum.unconfirmedSpent, 30); close(sum.spent, 30);
  assert.equal(TS.budget.tripSummaries(S.all('purchases'))[0].unconfirmed, 30);
  oilHousehold();
  [pur] = record(plan(), [{ itemId: 'i-oil', cost: 30 }], { receiptConfirmed: true });
  assert.equal(pur.lines[0].priceConfirmed, true); close(receipts()[0].price, 15);
  // Quantity changed, amount left: the plan's unit price for the quantity bought, still not checked.
  oilHousehold();
  [pur] = record(plan(), [{ itemId: 'i-oil', cost: 30, qty: 3 }]);
  close(pur.lines[0].cost, 45); assert.equal(pur.lines[0].amountChecked, false); close(stockOf('oil'), 3);
});

test('finishTrip: loose produce is recorded per kg from the weight actually bought (A1)', () => {
  household();
  S.put('products', { id: 'tom', name: 'Tomatoes', category: 'produce', trackStock: true });
  S.put('prices', { id: 's-tom', productId: 'tom', sellerId: 'souk', price: 1.2, packQty: 1, packUnit: 'kg', loose: true, date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'c-tom', productId: 'tom', sellerId: 'carrefour', price: 1.8, packQty: 1, packUnit: 'kg', loose: true, date: YESTERDAY, source: 'verified' });
  item('i-tom', 'tom', 2, 'kg');
  const p = plan();
  const d = BUD.tripDraft(p).stops[0].lines[0];
  assert.deepEqual([d.qty, d.unit, d.cost], [2, 'kg', 2.4]);
  const [pur] = record(p, [{ itemId: 'i-tom', cost: 3.12, qty: 2.6 }]);
  close(pur.lines[0].qtyBase, 2.6); assert.equal(pur.lines[0].priceConfirmed, true);
  const r = receipts()[0];
  assert.equal(r.loose, true); close(r.price, 1.2, 1e-9, 'per kg, not 3.12 / 2'); close(r.packQty, 1);
  close(stockOf('tom'), 2.6); close(pur.lines[0].saving.amount, 0.6 * 2.6, 1e-9);
});

test('finishTrip: a promotion the plan did not judge genuine is not a "Genuine promotions" saving (A11)', () => {
  household();
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'a1', productId: 'oil', sellerId: 'aziza', price: 15.5, packQty: 1, packUnit: 'l', date: U.isoDate(U.addDays(new Date(), -60)), source: 'verified' });
  S.put('prices', { id: 'a2', productId: 'oil', sellerId: 'aziza', price: 15.8, packQty: 1, packUnit: 'l', date: U.isoDate(U.addDays(new Date(), -30)), source: 'verified' });
  S.put('prices', { id: 'a3', productId: 'oil', sellerId: 'aziza', price: 16, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified', promo: { kind: 'discount', refPrice: 20, expires: U.isoDate(U.addDays(new Date(), 5)) } });
  item('i-oil', 'oil', 1, 'l');
  const p = plan();
  const x = lineOf(p, 'i-oil');
  assert.equal(x.stop.sellerId, 'aziza'); assert.notEqual(x.line.promoVerdict.verdict, 'genuine');
  const [pur] = record(p, [{ itemId: 'i-oil', cost: 16 }], { receiptConfirmed: true });
  const l = pur.lines[0];
  assert.equal(l.promo, false); assert.equal(l.onPromo, true); assert.equal(l.saving.reason, 'cheaper-shop');
  const sum = E.budgetSummary(S.snapshot(), new Date());
  assert.equal(sum.savings.byReason.promotion, undefined);
  // B3: the receipt keeps the promotion (and its end), so it is never taken as Aziza's regular price.
  const r = receipts()[0];
  close(r.price, 16); assert.equal(r.promo.kind, 'discount'); close(r.promo.refPrice, 20); assert.equal(r.promo.expires, U.isoDate(U.addDays(new Date(), 5)));
});

test('finishTrip: a genuine promotion at the usual shop is a "Genuine promotions" saving, estimated against the usual price', () => {
  household();
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('prices', { id: 'c1', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: U.isoDate(U.addDays(new Date(), -60)), source: 'verified' });
  S.put('prices', { id: 'c2', productId: 'oil', sellerId: 'carrefour', price: 18.4, packQty: 1, packUnit: 'l', date: U.isoDate(U.addDays(new Date(), -30)), source: 'verified' });
  S.put('prices', { id: 'c3', productId: 'oil', sellerId: 'carrefour', price: 14, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified', promo: { kind: 'discount', refPrice: 18.5, expires: U.isoDate(U.addDays(new Date(), 5)) } });
  item('i-oil', 'oil', 1, 'l');
  const p = plan();
  assert.equal(lineOf(p, 'i-oil').line.promoVerdict.verdict, 'genuine');
  const [pur] = record(p, [{ itemId: 'i-oil', cost: 14 }], { receiptConfirmed: true });
  const l = pur.lines[0];
  assert.equal(l.promo, true);
  assert.deepEqual([l.saving.reason, l.saving.kind], ['promotion', 'estimated'], 'the usual price is a median of past prices, not a price seen today');
  close(l.saving.amount, 18.2 - 14, 1e-9);
  close(E.budgetSummary(S.snapshot(), new Date()).savings.byReason.promotion.estimated, 4.2, 1e-9);
});

test('finishTrip: a multi-buy bought on its deal is stored with the regular shelf price and the deal (B3)', () => {
  household();
  S.put('products', { id: 'milk', name: 'Milk', category: 'dairy', trackStock: true });
  const ends = U.isoDate(U.addDays(new Date(), 5));
  S.put('prices', { id: 'c-milk', productId: 'milk', sellerId: 'carrefour', price: 1.5, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified', promo: { kind: 'multibuy', multiQty: 6, multiPrice: 7.2, expires: ends } });
  item('i-milk', 'milk', 6, 'l');
  const p = plan();
  close(lineOf(p, 'i-milk').line.cost, 7.2, 1e-9);
  record(p, [{ itemId: 'i-milk', cost: 7.2 }], { receiptConfirmed: true });
  const r = receipts()[0];
  close(r.price, 1.5, 1e-9, 'not a regular 1.200/L'); assert.equal(r.promo.kind, 'multibuy'); assert.equal(r.promo.expires, ends); close(r.promo.multiPrice, 7.2);
  // After the deal ends, one litre is priced at the regular shelf price again.
  const later = P.latestOffers(S.all('prices').filter((x) => x.productId === 'milk'), U.addDays(new Date(), 20), 'dairy');
  assert.ok(later.every((o) => o.unitPrice >= 1.5 - 1e-9));
  // An amount that does not match the deal: no price is recorded (we cannot tell which price changed).
  household();
  S.put('products', { id: 'milk', name: 'Milk', category: 'dairy', trackStock: true });
  S.put('prices', { id: 'c-milk', productId: 'milk', sellerId: 'carrefour', price: 1.5, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified', promo: { kind: 'multibuy', multiQty: 6, multiPrice: 7.2, expires: ends } });
  item('i-milk', 'milk', 6, 'l');
  record(plan(), [{ itemId: 'i-milk', cost: 8.4, qty: 6 }]);
  assert.equal(receipts().length, 0);
});

test('finishTrip: extra travel is the shops actually visited minus the usual shop alone (A9)', () => {
  household({ transport: { costPerKm: 0.25, perStopCost: 0.5, defaultDistanceKm: 3, maxStops: 4, minExtraStopSaving: 0 } });
  S.put('products', { id: 'tom', name: 'Tomatoes', category: 'produce', trackStock: true });
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('products', { id: 'bread', name: 'Bread', category: 'bakery', trackStock: false });
  S.put('prices', { id: 's-tom', productId: 'tom', sellerId: 'souk', price: 1.2, packQty: 1, packUnit: 'kg', loose: true, date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'c-tom', productId: 'tom', sellerId: 'carrefour', price: 1.8, packQty: 1, packUnit: 'kg', loose: true, date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  item('i-tom', 'tom', 8, 'kg'); item('i-oil', 'oil', 1, 'l'); item('i-bread', 'bread', 1, 'unit');
  const p = plan();
  assert.deepEqual(p.stops.filter((s) => s.lines.length).map((s) => s.sellerId).sort(), ['carrefour', 'souk']);
  // The souk was skipped: only Carrefour's line is recorded → no extra travel.
  let [pur] = record(p, [{ itemId: 'i-oil', cost: 18 }]);
  close(pur.transport.cost, 1); close(pur.transport.extra, 0);
  // Same trip, but the bread (no price) was bought at the souk via "Bought at": the souk's travel counts.
  household({ transport: { costPerKm: 0.25, perStopCost: 0.5, defaultDistanceKm: 3, maxStops: 4, minExtraStopSaving: 0 } });
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('products', { id: 'bread', name: 'Bread', category: 'bakery', trackStock: false });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  item('i-oil', 'oil', 1, 'l'); item('i-bread', 'bread', 1, 'unit');
  const created = record(plan(), [{ itemId: 'i-oil', cost: 18 }, { itemId: 'i-bread', cost: 0.25, sellerId: 'souk' }]);
  close(created[0].transport.cost, 3.25); close(created[0].transport.extra, 2.25); close(created[1].transport.extra, 0);
  close(E.budgetSummary(S.snapshot(), new Date()).savings.transportExtra, 2.25);
});

test('tripDraft: nothing ticked means everything; Pluxee is suggested per shop from what is left (F6)', () => {
  household({ pluxeeMonthly: 10 });
  S.patch('sellers', 'carrefour', { pluxee: true });
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('products', { id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'c-jav', productId: 'jav', sellerId: 'carrefour', price: 4.6, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
  item('i-oil', 'oil', 1, 'l'); item('i-jav', 'jav', 1, 'pack');
  let d = BUD.tripDraft(plan());
  assert.equal(d.anyDone, false); assert.equal(d.stops[0].lines.length, 2);
  close(d.stops[0].pluxee, 10, 1e-9, 'food only, capped by the 10 DT left');
  A.setDone('i-jav', true);
  d = BUD.tripDraft(plan());
  assert.deepEqual(d.stops[0].lines.map((l) => l.itemId), ['i-jav']); close(d.stops[0].pluxee, 0, 1e-9, 'cleaning is not Pluxee food');
});

test('finishTrip: takes the opening stock first, passes trip stock as such; deleting a trip keeps consumption (A3)', () => {
  oilHousehold();
  S.put('inventory', { id: 'old', productId: 'rice', name: 'Rice', qty: 5, unit: 'kg', purchasePrice: 3, location: 'pantry', purchaseDate: YESTERDAY });
  const key = U.monthKey(new Date());
  record(plan(), [{ itemId: 'i-oil', cost: 30 }], { receiptConfirmed: true });
  close(S.household().stockSnapshots[key], 15, 1e-9, 'snapshot taken before the trip added its oil');
  assert.equal(S.all('events').filter((e) => e.type === 'stock-adjust').length, 0, 'stock bought on a trip is not a stock adjustment');
  const before = E.budgetSummary(S.snapshot(), new Date());
  const tripId = TS.budget.tripSummaries(S.all('purchases'))[0].id;
  assert.equal(A.deleteTrip(tripId), 1);
  const adj = S.all('events').filter((e) => e.type === 'stock-adjust');
  assert.equal(adj.length, 1); close(adj[0].value, 30); assert.equal(adj[0].reason, 'trip-deleted');
  const after = E.budgetSummary(S.snapshot(), new Date());
  close(after.spent, 0); close(before.consumedEstimate, 0, 1e-9, '30 spent, all of it still at home');
  close(after.consumedEstimate, before.consumedEstimate, 1e-6, 'the oil is still at home: what was used does not change');
});

test('updateHousehold: changing the budget records it for the month and keeps the baseline (A6)', () => {
  household();
  A.updateHousehold({ budget: Object.assign({}, S.household().budget, { monthly: 650 }), adults: 2 });
  const b = S.household().budget;
  close(b.monthly, 650); close(b.baseline, 750); close(b.byMonth[U.monthKey(new Date())], 650); close(b.before, 750);
  A.updateHousehold({ area: 'Ez Zahra' });
  assert.deepEqual(S.household().budget, b, 'other settings leave the budget alone');
  assert.equal(TS.seed.household().budget.baseline, 750);
});

// ---------------------------------------------------------------- review fixes (MONEY-1 … MONEY-14)
const daysAgo = (n) => U.isoDate(U.addDays(new Date(), -n));

test('MONEY-1: packs of unknown size never give a measured saving; packs read as the usual pack only an estimate', () => {
  const ctx = { now: NOW, records: [rec({ productId: 'jav', sellerId: 'carrefour', price: 4.6, packUnit: 'pack', date: '2026-12-24' })], baselineSellerId: 'carrefour', category: 'cleaning' };
  const line = { productId: 'jav', sellerId: 'souk', qtyBase: 2, base: 'pack', cost: 4.8, priceConfirmed: true };
  assert.equal(BUD.lineSaving(line, ctx), null, "two shops' packs may not hold the same amount");
  const est = BUD.lineSaving(line, Object.assign({ sizeAssumed: true }, ctx));
  assert.equal(est.kind, 'estimated'); close(est.amount, 4.4, 1e-9);
  // Through a trip: unsized Javel bought at the souk, receipt box ticked.
  household();
  S.put('products', { id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true });
  S.put('prices', { id: 'c-jav', productId: 'jav', sellerId: 'carrefour', price: 4.6, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 's-jav', productId: 'jav', sellerId: 'souk', price: 2.4, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
  item('i-jav', 'jav', 2, 'unit');
  let p = plan();
  assert.equal(lineOf(p, 'i-jav').stop.sellerId, 'souk');
  let [pur] = record(p, [{ itemId: 'i-jav', cost: 4.8 }], { receiptConfirmed: true });
  assert.equal(pur.lines[0].saving, null, 'not "4.400 measured"');
  // Coffee priced per pack at both shops, which the plan reads as the product's usual 1 kg pack.
  household();
  S.put('products', { id: 'cof', name: 'Coffee', category: 'pantry', trackStock: true, packQty: 1, packUnit: 'kg' });
  S.put('prices', { id: 'c-cof', productId: 'cof', sellerId: 'carrefour', price: 30, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 's-cof', productId: 'cof', sellerId: 'souk', price: 24, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
  item('i-cof', 'cof', 1, 'kg');
  p = plan();
  assert.equal(lineOf(p, 'i-cof').line.sizeAssumed, true);
  [pur] = record(p, [{ itemId: 'i-cof', cost: 24 }], { receiptConfirmed: true });
  assert.equal(pur.lines[0].saving.kind, 'estimated'); close(pur.lines[0].saving.amount, 6, 1e-9);
});

test('MONEY-2: a loose item with only the amount typed is no confirmed price per kg (2% guard; never without a plan price)', () => {
  function tomatoes(priced) {
    household();
    S.put('products', { id: 'tom', name: 'Tomatoes', category: 'produce', trackStock: true });
    if (priced) {
      S.put('prices', { id: 's-tom', productId: 'tom', sellerId: 'souk', price: 1.2, packQty: 1, packUnit: 'kg', loose: true, date: YESTERDAY, source: 'verified' });
      S.put('prices', { id: 'c-tom', productId: 'tom', sellerId: 'carrefour', price: 1.8, packQty: 1, packUnit: 'kg', loose: true, date: YESTERDAY, source: 'verified' });
    }
    item('i-tom', 'tom', 2, 'kg');
    return plan();
  }
  // 1.7 kg bought for 2.040, the weight left at the planned 2 kg.
  let [pur] = record(tomatoes(true), [{ itemId: 'i-tom', cost: 2.04 }]);
  let l = pur.lines[0];
  assert.equal(l.priceConfirmed, false); assert.equal(receipts().length, 0, 'no receipt price of 1.020/kg');
  assert.equal(l.saving.kind, 'estimated'); close(l.saving.amount, 0.6 * 1.7, 1e-9, 'the smaller reading: 1.7 kg at the planned 1.200');
  [pur] = record(tomatoes(true), [{ itemId: 'i-tom', cost: 2.41 }]);
  assert.equal(pur.lines[0].priceConfirmed, true, 'within 2% of the plan'); close(receipts()[0].price, 1.205, 1e-9);
  // "Other items" (no price yet) bought loose: only a weight typed gives a price per kg.
  [pur] = record(tomatoes(false), [{ itemId: 'i-tom', cost: 2.04, sellerId: 'souk' }]);
  assert.equal(pur.lines[0].priceConfirmed, false); assert.equal(receipts().length, 0);
  [pur] = record(tomatoes(false), [{ itemId: 'i-tom', cost: 2.04, qty: 1.7, sellerId: 'souk' }]);
  assert.equal(pur.lines[0].priceConfirmed, true); assert.equal(receipts()[0].loose, true); close(receipts()[0].price, 1.2, 1e-9);
});

test('MONEY-3 / opening stock: Savings and the monthly snapshot value the stock like Home; an existing snapshot stays', () => {
  const key = U.monthKey(new Date());
  household({ pets: { cats: 2, dryGramsPerCatPerDay: 50 } });
  S.put('products', { id: 'dry', name: 'Cat dry food', category: 'cat', subtype: 'dry', trackStock: true });
  S.put('inventory', { id: 'i1', productId: 'dry', name: 'Cat dry food', qty: 4, unit: 'kg', purchasePrice: 10, location: 'pantry', purchaseDate: daysAgo(20) });
  const home = E.homeInsights(S.snapshot(), new Date()).stockValue;
  assert.ok(home < 40 - 0.5, 'the cats ate part of the 4 kg recorded');
  A.ensureStockSnapshot();
  close(S.household().stockSnapshots[key], home, 1e-3, 'opening stock valued like the closing stock');
  S.patch('household', 'main', { stockSnapshots: { [key]: 80 } });
  A.ensureStockSnapshot();
  close(S.household().stockSnapshots[key], 80, 1e-9, 'a value already taken this month is never re-valued');
  const sum = E.budgetSummary(S.snapshot(), new Date());
  close(sum.stockValue, home, 1e-9); close(sum.consumedEstimate, 80 - home, 1e-6);
  // The month history is built with the household: its own baseline.
  household({ budget: { monthly: 650, baseline: 800, before: 800 } });
  close(E.budgetSummary(S.snapshot(), new Date()).history.baseline, 800);
});

test('MONEY-5: a trip dated last month adds its stock to the later opening stock; deleting it changes neither month', () => {
  const now = new Date(), cur = U.monthKey(now);
  const prevEnd = U.addDays(new Date(now.getFullYear(), now.getMonth(), 1), -1), prev = U.monthKey(prevEnd);
  household({ stockSnapshots: { [prev]: 0, [cur]: 0 } });
  S.put('products', { id: 'bread', name: 'Bread', category: 'bakery', trackStock: false });
  ['05', '12', '19'].forEach((d, i) => S.put('purchases', { id: 'n' + i, tripId: 'tn' + i, type: 'purchase', date: prev + '-' + d, sellerId: 'carrefour', total: 100,
    payments: { cash: 100 }, lines: [{ productId: 'bread', category: 'bakery', cost: 100, qtyBase: 100, base: 'unit', amountChecked: true, priceConfirmed: true }] }));
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  item('i-oil', 'oil', 3, 'l');
  record(plan(), [{ itemId: 'i-oil', cost: 54 }], { receiptConfirmed: true, date: U.isoDate(prevEnd) }); // shopping on the last day, saved later
  assert.deepEqual(S.household().stockSnapshots, { [prev]: 0, [cur]: 54 }, 'the 3 L were at home when this month began');
  const used = () => { const s = E.budgetSummary(S.snapshot(), new Date()); return [s.history.months.find((m) => m.month === prev).consumed, s.consumedEstimate]; };
  let [last, now0] = used();
  close(last, 300, 1e-6, 'last month used the bread, not the oil'); close(now0, 0, 1e-6, 'the oil is still at home');
  assert.equal(A.deleteTrip(BUD.tripSummaries(S.all('purchases')).find((t) => t.date === U.isoDate(prevEnd)).id), 1);
  [last, now0] = used();
  close(last, 300, 1e-6); close(now0, 0, 1e-6);
  assert.equal(BUD.snapshotsWithTrip({ '2026-11': 10, '2026-12': 20 }, '2026-12-03', 5), null, 'a trip in the latest month changes no snapshot');
  assert.deepEqual(BUD.snapshotsWithTrip({ '2026-10': 1, '2026-11': 10, '2026-12': 20 }, '2026-10-31', 5), { '2026-10': 1, '2026-11': 15, '2026-12': 25 });
});

test('MONEY-6: buying the rest of an item cut for stock at home keeps its avoided purchase; buying more still cancels it (A10)', () => {
  household();
  S.put('products', { id: 'rice', name: 'Rice', category: 'pantry', trackStock: true });
  S.put('prices', { id: 'c-rice', productId: 'rice', sellerId: 'carrefour', price: 3, packQty: 1, packUnit: 'kg', date: YESTERDAY, source: 'verified' });
  item('i-rice', 'rice', 10, 'kg');
  A.reduceBecauseInStock('i-rice', 8, 'kg', 6); // 2 kg at home, 8 kg left to buy
  const p = plan();
  const [pur] = record(p, [{ itemId: 'i-rice', cost: lineOf(p, 'i-rice').line.cost }], { receiptConfirmed: true });
  assert.equal(pur.lines[0].reducedOn, TODAY);
  const avoided = () => (E.budgetSummary(S.snapshot(), new Date()).savings.byReason.avoided || { estimated: 0 }).estimated;
  close(avoided(), 6, 1e-9, 'the 8 kg bought are the rest, not the 2 kg at home');
  S.put('purchases', { id: 'more', tripId: 'more', type: 'purchase', date: TODAY, sellerId: 'carrefour', total: 6, lines: [{ productId: 'rice', category: 'pantry', cost: 6, qtyBase: 2, base: 'kg' }] });
  close(avoided(), 0, 1e-9, 'more rice bought within 2 weeks: the cut only postponed it');
});

test('MONEY-7: each month says how much of its spending is plan prices not checked against a receipt', () => {
  const t = (id, date, lines) => ({ id, tripId: id, date, total: U.sum(lines, (l) => l.cost), lines });
  const h = BUD.monthHistory([t('a', '2026-11-03', [{ cost: 40, amountChecked: false }, { cost: 10, amountChecked: true }]), t('b', '2026-11-10', [{ cost: 25, priceConfirmed: false }]),
    t('c', '2026-12-04', [{ cost: 30, amountChecked: true }])], NOW);
  close(h.months.find((m) => m.month === '2026-11').unconfirmed, 65, 1e-9); close(h.months.find((m) => m.month === '2026-12').unconfirmed, 0);
  assert.equal(h.first, '2026-11-03');
});

test('MONEY-8: in the first month of use the forecast waits for a week recorded, counted from the first purchase', () => {
  const at = (day) => BUD.monthSummary({ now: new Date(2026, 11, day, 12), purchases: [{ id: 'd1', tripId: 't1', date: '2026-12-20', total: 200, lines: [] }], inventory: [], snapshots: { '2026-12': 0 }, events: [] });
  let s = at(22);
  close(s.consumedEstimate, 200); assert.equal(s.projected, null, '3 days recorded, not 22');
  s = at(28);
  assert.equal(s.projectedBasis, 'consumption'); close(s.projected, 200 + 3 * 200 / 9, 1e-6, '9 days recorded (20 to 28 Dec)');
});

test('MONEY-9: fewer packs of a deal bought, amount left: costed by the deal rules, not its average', () => {
  household();
  S.put('products', { id: 'milk', name: 'Milk', category: 'dairy', trackStock: true });
  S.put('prices', { id: 'c-milk', productId: 'milk', sellerId: 'carrefour', price: 1.5, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified', promo: { kind: 'multibuy', multiQty: 6, multiPrice: 7.2, expires: U.isoDate(U.addDays(new Date(), 5)) } });
  item('i-milk', 'milk', 6, 'l');
  const [pur] = record(plan(), [{ itemId: 'i-milk', cost: 7.2, qty: 3 }]);
  close(pur.lines[0].cost, 4.5, 1e-9, '3 at the regular 1.500, not half of 7.200'); assert.equal(pur.lines[0].amountChecked, false);
  close(stockOf('milk'), 3); close(S.all('inventory')[0].purchasePrice, 1.5, 1e-9);
});

test('MONEY-10: the suggested Pluxee amount left as it was only covers the food recorded; an amount typed is kept', () => {
  function shop(withOil) {
    household({ pluxeeMonthly: 210 });
    S.patch('sellers', 'carrefour', { pluxee: true });
    S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
    S.put('products', { id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true });
    S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
    S.put('prices', { id: 'c-jav', productId: 'jav', sellerId: 'carrefour', price: 4.6, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
    if (withOil) item('i-oil', 'oil', 1, 'l');
    item('i-jav', 'jav', 1, 'pack');
    return plan();
  }
  let p = shop(true);
  const d = BUD.tripDraft(p).stops[0];
  close(d.pluxee, 18, 1e-9, 'the oil');
  let [pur] = A.finishTrip(p, { date: TODAY, stops: [{ sellerId: 'carrefour', pluxee: d.pluxee, pluxeeDraft: d.pluxee, card: 0, lines: [{ itemId: 'i-jav', planLine: lineOf(p, 'i-jav').line, cost: 4.6 }] }] });
  assert.deepEqual(pur.payments, { pluxee: 0, card: 0, cash: 4.6 }, 'the oil was unticked: Javel is not Pluxee food');
  p = shop(false);
  [pur] = A.finishTrip(p, { date: TODAY, stops: [{ sellerId: 'carrefour', pluxee: 4.6, pluxeeDraft: 0, card: 0, lines: [{ itemId: 'i-jav', planLine: lineOf(p, 'i-jav').line, cost: 4.6 }] }] });
  close(pur.payments.pluxee, 4.6, 1e-9, 'typed by the household');
});

test('MONEY-11: a plan reads the month figures once, without valuing the stock', () => {
  household({ pluxeeMonthly: 210 });
  for (let i = 0; i < 4; i++) {
    S.put('products', { id: 'p' + i, name: 'Product ' + i, category: 'pantry', trackStock: true });
    S.put('prices', { id: 'a' + i, productId: 'p' + i, sellerId: 'carrefour', price: 2, packQty: 1, packUnit: 'kg', date: daysAgo(2), source: 'verified' });
    S.put('prices', { id: 'b' + i, productId: 'p' + i, sellerId: 'carrefour', price: 8, packQty: 5, packUnit: 'kg', date: daysAgo(2), source: 'verified' });
    item('it' + i, 'p' + i, 2, 'kg');
  }
  const orig = BUD.monthSummary, calls = [];
  BUD.monthSummary = (ctx) => { calls.push(ctx.stock); return orig(ctx); };
  let p;
  try { p = plan(); } finally { BUD.monthSummary = orig; }
  assert.deepEqual(calls, [false]); close(p.budgetLeft, 750);
});

test('MONEY-13: the receipt box does not confirm an amount left as planned for another quantity', () => {
  oilHousehold();
  const [pur] = record(plan(), [{ itemId: 'i-oil', cost: 30, qty: 1 }], { receiptConfirmed: true });
  const l = pur.lines[0];
  close(l.cost, 15, 1e-9, "the plan's 15.000 a bottle for the one bought"); assert.equal(l.amountChecked, false); assert.equal(l.priceConfirmed, false);
  assert.equal(receipts().length, 0); close(stockOf('oil'), 1); close(S.all('inventory')[0].purchasePrice, 15, 1e-9);
});

test('MONEY-14: pieces on the list with no price yet are asked as units, still recorded as packs', () => {
  household();
  S.put('products', { id: 'bread', name: 'Bread', category: 'bakery', trackStock: false });
  item('i-bread', 'bread', 2, 'unit');
  const o = BUD.tripDraft(plan()).others[0];
  assert.deepEqual([o.itemId, o.qty, o.unit, o.base], ['i-bread', 2, 'unit', 'pack']);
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
  // Runs a page event; an error in a handler (logged by the app) fails the test.
  function fire(type, target) {
    const errors = [], log = console.error;
    console.error = (e) => errors.push(e);
    try { (on[type] || []).forEach((fn) => fn({ target, preventDefault() {} })); } finally { console.error = log; }
    assert.deepEqual(errors, [], type + ' handler failed');
  }
  const click = (action, attrs) => fire('click', { tagName: 'BUTTON', closest(sel) { return sel === '[data-action]' ? this : null; },
    getAttribute: (k) => (k === 'data-action' ? action : attrs && attrs[k] !== undefined ? String(attrs[k]) : null) });
  const dec = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  /** Submits the form data-form="name" found in html as the browser would, with some fields changed. */
  function submit(html, name, changes) {
    const at = html.indexOf('data-form="' + name + '"'), part = html.slice(at, html.indexOf('</form>', at));
    const attr = (tag, a) => { const m = new RegExp('\\s' + a + '="([^"]*)"').exec(tag); return m ? dec(m[1]) : null; };
    const elements = (part.match(/<input[^>]*>/g) || []).map((tag) => ({ name: attr(tag, 'name'), type: attr(tag, 'type') || 'text', value: attr(tag, 'value') || '', checked: /\schecked(?=[\s>])/.test(tag) }));
    (part.match(/<select[^>]*>[\s\S]*?<\/select>/g) || []).forEach((tag) => {
      const sel = /<option value="([^"]*)" selected/.exec(tag) || /<option value="([^"]*)"/.exec(tag);
      elements.push({ name: attr(tag, 'name'), type: 'select-one', value: sel ? dec(sel[1]) : '' });
    });
    Object.keys(changes || {}).forEach((k) => {
      const e = elements.find((x) => x.name === k);
      assert.ok(e, 'no field ' + k + ' in the ' + name + ' form');
      if (e.type === 'checkbox') e.checked = !!changes[k]; else e.value = String(changes[k]);
    });
    fire('submit', { elements, getAttribute: (k) => (k === 'data-form' ? name : null) });
  }
  const text = (h) => h.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' | ').replace(/(\s*\|\s*)+/g, ' | ');
  ui = { el, click, submit, text, toasts, V: TS.views };
  return ui;
}
function uiHousehold(extra) {
  household(Object.assign({ pluxeeMonthly: 210 }, extra || {}));
  S.patch('sellers', 'carrefour', { pluxee: true });
  S.setMeta('activeListId', 'L');
}

test('MONEY-4 / MONEY-7: Savings renders without padStart; months and averages with unchecked plan prices say "≈"', () => {
  const { el, V, text } = screens();
  uiHousehold();
  const prev = U.monthKey(U.addDays(new Date(new Date().getFullYear(), new Date().getMonth(), 1), -1));
  ['02', '09', '16', '23'].forEach((d, i) => S.put('purchases', { id: 'n' + i, tripId: 'tn' + i, type: 'purchase', date: prev + '-' + d, sellerId: 'carrefour', total: 140,
    payments: { cash: 140 }, lines: [{ productId: 'x', name: 'Groceries', category: 'pantry', cost: 140, qtyBase: 1, base: 'pack', amountChecked: false, priceConfirmed: false }] }));
  S.put('purchases', { id: 'd0', tripId: 'td0', type: 'purchase', date: TODAY, sellerId: 'carrefour', total: 50, payments: { cash: 50 },
    lines: [{ productId: 'y', name: 'Oil', category: 'pantry', cost: 50, qtyBase: 1, base: 'pack', amountChecked: true, priceConfirmed: true }] });
  const keep = String.prototype.padStart;
  delete String.prototype.padStart; // as on an old WebView
  try { V.renderSavings(); } finally { String.prototype.padStart = keep; }
  let html = el('view-savings').innerHTML;
  assert.match(html, /\d<small>\.000 DT<\/small>/, 'the hero amount with its 3 decimals');
  assert.match(html, /data-info="[^"]*spent ≈ 560 DT \(incl\. ≈ 560 DT not checked against a receipt\)/);
  assert.match(text(html), /Lowest full month: [^,|]+, ≈ /);
  assert.doesNotMatch(text(html), /Weekly average \| ≈ /, 'this month so far is all checked');
  S.put('purchases', { id: 'd1', tripId: 'td1', type: 'purchase', date: TODAY, sellerId: 'carrefour', total: 30, payments: { cash: 30 },
    lines: [{ productId: 'z', name: 'Rice', category: 'pantry', cost: 30, qtyBase: 1, base: 'pack', amountChecked: false, priceConfirmed: false }] });
  V.renderSavings();
  html = text(el('view-savings').innerHTML);
  assert.match(html, /Weekly average \| ≈ /); assert.match(html, /Daily average \| ≈ /);
});

test('Savings: a price change names its shop and brand', () => {
  const { el, V, text } = screens();
  uiHousehold();
  S.put('products', { id: 'oil', name: 'Olive oil', category: 'pantry' });
  [[86, 18], [55, 18], [6, 20]].forEach((x, i) => S.put('prices', { id: 'mv' + i, productId: 'oil', sellerId: 'souk', brand: 'Zitouna', price: x[1], packQty: 1, packUnit: 'l', date: daysAgo(x[0]), source: 'verified' }));
  V.renderSavings();
  assert.match(text(el('view-savings').innerHTML), /Olive oil \| Zitouna · Souk · 20\.000 DT\/L vs usual 18\.000 DT\/L/);
});

test('MONEY-12: "Already at home — skip" says whether it counts as an avoided purchase', () => {
  const { click, toasts } = screens();
  uiHousehold();
  S.put('products', { id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true });
  S.put('inventory', { id: 'inv1', productId: 'jav', name: 'Javel', qty: 5, unit: 'pack', purchasePrice: 4.6, location: 'pantry', purchaseDate: TODAY, countedAt: TODAY });
  const skip = (id, amount) => { item(id, 'jav', 1, 'pack'); click('tip-skip', { 'data-id': id, 'data-amount': amount }); return toasts[toasts.length - 1]; };
  assert.equal(skip('s1', 4.6), 'Removed Javel — an estimated avoided purchase (not counted if you buy it within 2 weeks)');
  assert.equal(skip('s2', 4.6), 'Removed Javel — already counted as avoided for this stock');
  assert.equal(skip('s3', 0), 'Removed Javel');
});

test('MONEY-14 / MONEY-10: the Finish-trip form asks pieces as units; unticking the food leaves nothing else on Pluxee', () => {
  const { el, click, submit, text, V } = screens();
  uiHousehold();
  S.put('products', { id: 'oil', name: 'Oil', category: 'pantry', trackStock: true });
  S.put('products', { id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true });
  S.put('products', { id: 'bread', name: 'Bread <b>', category: 'bakery', trackStock: false });
  S.put('prices', { id: 'c-oil', productId: 'oil', sellerId: 'carrefour', price: 18, packQty: 1, packUnit: 'l', date: YESTERDAY, source: 'verified' });
  S.put('prices', { id: 'c-jav', productId: 'jav', sellerId: 'carrefour', price: 4.6, packQty: 1, packUnit: 'pack', date: YESTERDAY, source: 'verified' });
  item('i-oil', 'oil', 1, 'l'); item('i-jav', 'jav', 1, 'pack'); item('i-bread', 'bread', 2, 'unit');
  V.renderCart(); // the Plan tab, whose plan the form records
  click('finish-trip');
  const html = el('sheetBody').innerHTML;
  const row = text(html).match(/Bread &lt;b&gt; \| [^|]*/);
  assert.ok(row && /units/.test(row[0]) && !/packs/.test(row[0]), 'the bread row: ' + (row && row[0]));
  submit(html, 'finish', { 'inc_i-oil': false, 'paid_i-bread': 0.5 });
  const p = S.all('purchases').find((x) => x.sellerId === 'carrefour');
  assert.deepEqual(p.payments, { pluxee: 0.5, card: 0, cash: 4.6 }, 'only the bread (food) on Pluxee, never the Javel');
});

test('Household settings: no unused "Area" field; saving keeps the area already stored', () => {
  const { el, click, submit } = screens();
  uiHousehold({ area: 'Ez Zahra' });
  click('open-settings');
  const html = el('sheetBody').innerHTML, at = html.indexOf('data-form="household"');
  assert.ok(at >= 0);
  assert.doesNotMatch(html.slice(at, html.indexOf('</form>', at)), /name="area"/);
  submit(html, 'household', { budget: 700 });
  assert.equal(S.household().area, 'Ez Zahra'); close(S.household().budget.monthly, 700);
});
