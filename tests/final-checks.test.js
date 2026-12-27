// Last fixes after the verification of the review fixes — run with:  node --test
// 1) A normal price a connector worked out from a published percentage (refFrom 'pct') is the shop's own claim: a deal
//    measured only against it is shown, never counted (promos.js), and says where the figure comes from.
// 2) The ways card says both parts when verified prices save more than the whole way (planx.js).
// Synthetic data only: invented products and prices.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const PR = TS.promos;

const NOW = new Date(2026, 11, 26); // Saturday 26 Dec 2026
let seq = 0;
const rec = (o) => Object.assign({ id: 'q' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-26', source: 'verified', createdAt: seq }, o);
const SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true },
  { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 }
];
function snap(products, prices, items) {
  return {
    household: { budget: { monthly: 750 }, adults: 2, transport: { costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' }, convenientSellerId: 'carrefour' },
    sellers: SELLERS, products, prices, listItems: items.map((i) => Object.assign({ listId: 'L' }, i)), lists: [{ id: 'L', name: 'List' }],
    inventory: [], purchases: [], events: [], recipes: []
  };
}
const all = (r) => r.deals.concat(r.ignored || []);

test('a deal measured only against a normal price worked out from the shop’s percentage is shown, never counted', () => {
  const products = [{ id: 'jam', name: 'Test jam', category: 'pantry' }];
  const items = [{ id: 'i1', productId: 'jam', name: 'Test jam', qty: 1, unit: 'unit' }];
  const promo = { kind: 'discount', refPrice: 5.0, refFrom: 'pct', validFrom: '2026-12-23', expires: '2026-12-29', text: 'Aziza weekly catalogue · -30%' };
  const s = snap(products, [rec({ productId: 'jam', sellerId: 'aziza', price: 3.5, source: 'official', feed: 'aziza', promo })], items);
  const r = PR.evaluate(s, 'L', { now: NOW });
  const d = all(r).filter((x) => x.productId === 'jam' || x.sellerId === 'aziza')[0];
  assert.ok(d, 'the deal is listed');
  assert.equal(d.refKind, 'claimed', 'the worked-out price is the shop’s claim, not a shelf price');
  assert.ok(!d.counted, 'not counted');
  assert.notEqual(d.verdict, 'genuine');
  assert.match(d.reason, /the saving is only what the shop’s −30% claims, so it is not counted/);
  assert.match(d.text, /instead of 5\.000 DT \(worked out from the shop’s −30%\)/);
  assert.doesNotMatch(d.text, /normally/);
});

test('control: the same deal with a normal price the shop really published still counts against it (shelf)', () => {
  const products = [{ id: 'jam', name: 'Test jam', category: 'pantry' }];
  const items = [{ id: 'i1', productId: 'jam', name: 'Test jam', qty: 1, unit: 'unit' }];
  const promo = { kind: 'discount', refPrice: 5.0, validFrom: '2026-12-23', expires: '2026-12-29' };
  const s = snap(products, [rec({ productId: 'jam', sellerId: 'aziza', price: 3.5, source: 'official', feed: 'aziza', promo })], items);
  const r = PR.evaluate(s, 'L', { now: NOW });
  const d = r.deals[0];
  assert.ok(d && d.counted, 'counted');
  assert.equal(d.refKind, 'shelf');
  assert.match(d.text, /instead of 5\.000 DT normally/);
});

test('the ways card says both parts when verified prices save more than the whole way', () => {
  const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
  const el = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
    appendChild() {}, querySelectorAll() { return []; }, querySelector() { return null; }, textContent: '', innerHTML: '' });
  const els = {};
  globalThis.document = globalThis.document || { addEventListener() {}, getElementById: (id) => els[id] || (els[id] = el()), querySelector: () => null, querySelectorAll: () => [], createElement: el, body: el(), documentElement: el() };
  TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({}), onStatus() {} };
  require(path.join(JS, 'app', 'actions.js'));
  require(path.join(JS, 'ui', 'core.js'));
  require(path.join(JS, 'ui', 'views.js'));
  require(path.join(JS, 'ui', 'sheets.js'));
  require(path.join(JS, 'ui', 'planx.js'));
  TS.ui.toast = () => {}; TS.ui.hydrate = () => {}; TS.ui.openSheet = () => {};
  const extra = { text: '+2 km (about 4 min) · fuel 0.500 DT', walking: false, mode: 'car' };
  const list = [
    { key: 'usual', title: 'Everything at Carrefour', total: 40, saving: 0, net: 0, stops: 1, approx: true, verifiedItems: 0, verifiedSaving: 0, extra: { text: '', mode: 'car' } },
    { key: 'usual+1', title: 'Carrefour + Aziza', total: 38.75, saving: 1.25, net: 0.75, stops: 2, approx: true, verifiedItems: 2, verifiedSaving: 3, best: true, extra }
  ];
  list.reason = 'Go with 2: Carrefour + Aziza.';
  const real = TS.scenarios.compare;
  TS.scenarios.compare = () => list;
  try {
    const html = TS.planx.scenariosHtml({ listId: 'L' }, {});
    assert.match(html, /saves ≈ 1\.250 DT \(verified prices save 3\.000 DT; the others cost 1\.750 DT more\)/);
    assert.doesNotMatch(html, /3\.000 DT on verified prices/, 'never a verified part larger than the whole saving');
    list[1].verifiedSaving = 1; // the usual case keeps its wording
    assert.match(TS.planx.scenariosHtml({ listId: 'L' }, {}), /saves ≈ 1\.250 DT \(1\.000 DT on verified prices\)/);
  } finally { TS.scenarios.compare = real; }
});
