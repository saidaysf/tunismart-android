// Independent check of the screens, wording and docs after the milestone-2 fixes (verifier V2) — run with:  node --test
// Synthetic data only: invented products, shops' names as the app knows them, invented prices; no network.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const TS = require('./load-engine.js');
const { engine: E } = TS;
const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'app', 'src', 'main', 'assets', 'js');

// ---------------------------------------------------------------- the screens in Node (as tests/fix-plan.test.js)
TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), persist: () => {}, writeBatch: () => Promise.resolve(), clearAll: () => Promise.resolve(), mode: () => 'memory' };
require(path.join(JS, 'data', 'store.js'));
require(path.join(JS, 'app', 'actions.js'));
const mkEl = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
  appendChild() {}, querySelectorAll() { return []; }, querySelector() { return null; }, textContent: '', innerHTML: '', value: '' });
const els = {};
globalThis.document = globalThis.document || { addEventListener() {}, getElementById: (id) => els[id] || (els[id] = mkEl()), querySelector: () => null, querySelectorAll: () => [], createElement: mkEl, body: mkEl(), documentElement: mkEl() };
TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({}), onStatus() {} };
require(path.join(JS, 'ui', 'core.js'));
require(path.join(JS, 'ui', 'views.js'));
require(path.join(JS, 'ui', 'sheets.js'));
require(path.join(JS, 'ui', 'planx.js'));
require(path.join(JS, 'ui', 'suggest.js'));
TS.ui.toast = () => {}; TS.ui.hydrate = () => {}; TS.ui.openSheet = () => {};

const flat = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
let seq = 0;
const rec = (o) => Object.assign({ id: 'v' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
function mini(sellers, products, prices, items, transport) {
  return { household: { budget: { monthly: 750 }, convenientSellerId: 'carrefour',
    transport: Object.assign({ mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' }, transport || {}) },
  sellers, products, prices, listItems: items.map((i) => Object.assign({ listId: 'L', unit: 'unit', qty: 1 }, i)), lists: [{ id: 'L', name: 'List' }],
  inventory: [], purchases: [], events: [], recipes: [] };
}
const boxes = (html) => html.split('<div class="deal-shop ').slice(1).map((x) => flat('<div ' + x.slice(0, x.indexOf('</div>'))).trim());

// ---------------------------------------------------------------- the deals card is the first card of the Plan
test('V2: the Plan draws "Deals for your list" first, then the summary with the ways, then the stops', () => {
  const src = fs.readFileSync(path.join(JS, 'ui', 'views.js'), 'utf8');
  const body = src.slice(src.indexOf('function renderCart()'));
  const at = (s) => { const i = body.indexOf(s); assert.ok(i > 0, s); return i; };
  const deals = at('TS.planx.dealsHtml(plan, snap)'), total = at('Estimated total'), ways = at('TS.planx.scenariosHtml(plan, snap)'), stops = at('// --- stops');
  assert.ok(deals < total && total < ways && ways < stops, 'deals card, summary, ways, stops');
});

test('V2: the deals card names the plan as "the plan below" — it is drawn above it (never "the plan above")', () => {
  // a deal worth 1.500 DT against Géant, not the trip on its own — but the plan buys both items at Aziza
  const sellers = [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }, { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 },
    { id: 'geant', name: 'Géant', type: 'supermarket', distanceKm: 8 }];
  const products = [{ id: 'oil', name: 'Test oil', category: 'pantry' }, { id: 'ric', name: 'Test rice', category: 'pantry' }];
  const U = TS.util, today = U.isoDate(new Date()), soon = U.isoDate(U.addDays(new Date(), 5));
  const prices = [rec({ productId: 'oil', price: 6, date: today }), rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, date: today, promo: { kind: 'discount', refPrice: 6, expires: soon } }),
    rec({ productId: 'oil', sellerId: 'geant', price: 5, date: today }), rec({ productId: 'ric', price: 2, date: today }), rec({ productId: 'ric', sellerId: 'aziza', price: 1.8, date: today, source: 'user' })];
  const s = mini(sellers, products, prices, [{ id: 'io', productId: 'oil', name: 'Test oil', qty: 2 }, { id: 'ir', productId: 'ric', name: 'Test rice', qty: 2 }]);
  const plan = E.planList(s, 'L', {});
  assert.ok(plan.stops.some((st) => st.sellerId === 'aziza' && st.lines.length === 2), 'the plan buys both at Aziza');
  const html = TS.planx.dealsHtml(plan, s);
  const az = boxes(html).filter((x) => /^Aziza:/.test(x))[0] || '';
  assert.match(az, /not worth the trip \(\+3 km\)\. The plan below stops there anyway, for 2 items\.$/, az);
  assert.doesNotMatch(html, /plan above/i);
  // the other way round: deals worth the trip at shops the plan cannot add (2 stops allowed)
  const three = ['aziza', 'mg', 'monoprix'], ids = ['x', 'y', 'z'];
  const many = mini([{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }].concat(three.map((id, i) => ({ id, name: ['Aziza', 'MG', 'Monoprix'][i], type: 'supermarket', distanceKm: 1 }))),
    ids.map((id) => ({ id, name: 'Item ' + id, category: 'pantry' })),
    [].concat.apply([], ids.map((id, i) => [rec({ productId: id, price: 20, date: today }), rec({ productId: id, sellerId: three[i], price: 12 + i, date: today, promo: { kind: 'discount', refPrice: 20, expires: soon } })])),
    ids.map((id) => ({ id: 'i' + id, productId: id, name: 'Item ' + id })), { maxStops: 2 });
  const mp = E.planList(many, 'L', {});
  const mh = TS.planx.dealsHtml(mp, many), bx = boxes(mh), boxOf = (n) => bx.filter((x) => x.indexOf(n + ':') === 0)[0] || '';
  ['MG', 'Monoprix'].forEach((n) => assert.match(boxOf(n), /worth the trip[^.]*\. The plan below does not stop there: it buys that item at Carrefour\.$/, boxOf(n)));
  assert.doesNotMatch(mh, /plan above/i);
  // the ways card sits in the summary, below the Plan's own figures: there "the plan above" is right, and kept
  const ways = TS.planx.scenariosHtml(plan, s);
  assert.doesNotMatch(ways, /plan below/i);
});

// ---------------------------------------------------------------- F3: the catalogue suggestion row
const row = (statusLabel, promoLabel, verdict) => TS.suggest._rowHtml({ kind: 'catalogue', name: 'Huile de tournesol', brand: 'MARQUE', sizeLabel: '1.8 L', unitPriceLabel: '5.500 DT/L',
  priceLabel: '9.900 DT', sellerName: 'Aziza', statusKind: 'official', statusLabel, promo: { verdict: verdict || 'verified', label: promoLabel } }, 0);
const chipsOf = (h) => (h.match(/<span class="chip[^"]*">[^<]*<\/span>/g) || []).map((c) => c.replace(/<[^>]+>/g, ''));

test('V2 (F3): the validity is said once, on the promotion chip that fits at 360 px — not cut off the end of the status chip', () => {
  // At 360 px "Verified promotion · until 29 Dec" was cut before its date ("… · unti…"), and the status too at 320 px; the
  // promotion chip puts its date last, so the status stays whole and the date is cut last, if at all.
  assert.deepEqual(chipsOf(row('Verified promotion · until 29 Dec', 'Promo −10% · until 29 Dec')), ['Verified promotion', 'Promo −10% · until 29 Dec']);
  // conditions first, then the date, as the catalogue's label puts them
  assert.deepEqual(chipsOf(row('Verified promotion · until 26 Dec', 'Fri only · Promo −10% · until 26 Dec')), ['Verified promotion', 'Fri only · Promo −10% · until 26 Dec']);
  // nothing shared: both kept as they are
  assert.deepEqual(chipsOf(row('Verified promotion · today only', 'Fri only · Promo −10% · until 26 Dec')), ['Verified promotion · today only', 'Fri only · Promo −10% · until 26 Dec']);
  assert.deepEqual(chipsOf(row('Official price · with the Aziza card', 'Aziza card price · until 29 Dec', 'conditional')), ['Official price · with the Aziza card', 'Aziza card price · until 29 Dec']);
  assert.deepEqual(chipsOf(row('Verified promotion · until 29 Dec', 'Promo −10%')), ['Verified promotion · until 29 Dec', 'Promo −10%'], 'a promotion without a date: the status keeps it');
  // a status that is only the shared tail is never emptied
  assert.deepEqual(chipsOf(row('until 29 Dec', 'Promo −10% · until 29 Dec')), ['until 29 Dec', 'Promo −10% · until 29 Dec']);
  // every chip of the row says the date at most once
  const h = flat(row('Verified promotion · until 29 Dec', 'Promo −10% · until 29 Dec'));
  assert.equal(h.split('29 Dec').length - 1, 1, h);
});

// ---------------------------------------------------------------- README.txt says what the app does now
test('V2: README.txt matches the app after the fixes (deals order, ways, switches, card prices, refusals)', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.txt'), 'utf8').replace(/\s+/g, ' ');
  // A7: the deals card no longer says it is ranked by the money saved alone
  assert.doesNotMatch(readme, /ranked by the money they save,/);
  assert.match(readme, /weighed by the discount, essentials, your list, other deals at the same shop, expiry and how sure the saving is/);
  // A1 / A5: the plan's own shops are a way; each way gives its goods, without travel
  assert.match(readme, /"the plan above"/);
  assert.match(readme, /"Goods"/);
  assert.match(readme, /"The plan below stops there anyway/);
  // C3 / F2: one switch per website, Carrefour included, and it governs every request (no "store list still read")
  assert.doesNotMatch(readme, /store list is still read/);
  assert.match(readme, /Aziza, MG, Carrefour and Open Prices can each be turned off/);
  assert.match(readme, /prices, flyer list, store list/);
  // B1 / B2: a card price before "We qualify", and a normal price worked out from a percentage
  assert.match(readme, /"Official price · with the Aziza card"/);
  assert.match(readme, /"We qualify"/);
  assert.match(readme, /"≈ normal price/i);
  // C1 / C2: a website that refuses automated checks is left alone, and the app says when it asks again
  assert.match(readme, /30 minutes/);
  assert.match(readme, /next try after/);
  // B4: with every source off nothing is checked
  assert.match(readme, /every source (is )?switched off/i);
});
