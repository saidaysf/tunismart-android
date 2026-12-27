// Fixes after the milestone-2 review (FX3): the Plan's ways to buy the list, promotions and branches — run with:  node --test
// Synthetic data only: invented products and prices, no network. Each test names the review finding it reproduces.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const { engine: E, scenarios: SC } = TS;
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

const NOW = new Date(2026, 11, 26);
const close = (a, b, eps = 1e-6, msg) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'f' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const byKey = (list) => Object.fromEntries(list.map((x) => [x.key, x]));
const visited = (plan) => plan.stops.filter((st) => st.lines.length).map((st) => st.sellerId).sort();

/** The reviewers' case (scratch-REV/A/scn-plan.js): three items cheaper at a souk, two real discounts at Aziza; the plan goes to both. */
function souk(source, transport, noSouk) {
  const sellers = [
    { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true },
    { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 1.5 },
    { id: 'attar', name: 'Attar', type: 'souk', distanceKm: 1.5 }];
  const products = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: 'Prod ' + id, category: 'pantry' }));
  const r = (o) => rec(Object.assign({ source: source || 'verified' }, o));
  const prices = [
    r({ productId: 'a', price: 10 }), r({ productId: 'a', sellerId: 'attar', price: 6 }), r({ productId: 'a', sellerId: 'aziza', price: 10 }),
    r({ productId: 'b', price: 10 }), r({ productId: 'b', sellerId: 'attar', price: 7 }),
    r({ productId: 'c', price: 10 }), r({ productId: 'c', sellerId: 'attar', price: 7 }),
    r({ productId: 'd', price: 8 }), r({ productId: 'd', sellerId: 'aziza', price: 5, promo: { kind: 'discount', refPrice: 8, expires: '2026-12-31' } }),
    r({ productId: 'e', price: 6 }), r({ productId: 'e', sellerId: 'aziza', price: 4, promo: { kind: 'discount', refPrice: 6, expires: '2026-12-31' } })]
    .filter((x) => !noSouk || x.sellerId !== 'attar');
  const items = products.map((p) => ({ id: 'i' + p.id, listId: 'L', productId: p.id, name: p.name, qty: 1, unit: 'unit' }));
  const s = { household: { budget: { monthly: 750 }, adults: 2, convenientSellerId: 'carrefour',
    transport: Object.assign({ mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' }, transport || {}) },
  sellers, products, prices, listItems: items, lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: [] };
  const plan = E.planList(s, 'L', { now: NOW });
  return { s, plan, list: SC.compare(s, 'L', plan, { now: NOW }) };
}

// ---------------------------------------------------------------- A1: the plan above is one of the ways
test('A1: the plan’s own shops are a way (“the plan above”), it is the one advised, and its numbers are the Plan’s', () => {
  const { s, plan, list } = souk();
  assert.deepEqual(visited(plan), ['attar', 'aziza'], 'the plan buys at the souk and at Aziza, not at the usual shop');
  // the four ways of spec §7 are still there, with the plan above as way 2 (app-map §4.6)
  assert.deepEqual(list.map((x) => x.key), ['usual', 'plan', 'usual+1', 'deals', 'alt']);
  const k = byKey(list), mine = k.plan;
  assert.deepEqual(list.filter((x) => x.plan).map((x) => x.key), ['plan']);
  assert.equal(mine.title, 'Attar + Aziza');
  assert.equal(mine.sub, '2 deals and 3 other items');
  // the same goods, travel and net as the Plan (plan.goods, plan.savings)
  close(mine.total, plan.goods + plan.estimatedGoods); close(mine.saving, plan.savings.gross);
  close(mine.extra.cost, plan.savings.extraTransport); close(mine.net, plan.savings.net);
  close(mine.net, 13.875);
  // advised: it nets the most, and more than the rule for each extra stop
  assert.equal(list.recommended, 'plan');
  assert.deepEqual(list.filter((x) => x.best).map((x) => x.key), ['plan']);
  assert.equal(list.reason.split(' ≈')[0], 'Go with 2: Attar + Aziza (the plan above) is 15.000 DT cheaper; the extra travel costs 1.125 DT — 13.875 DT net.');
  assert.doesNotMatch(list.reason, /The plan above goes to/);
  // the ways that net less are not advised: usual + one shop nets 9, usual + the deals 4
  close(k['usual+1'].net, 9); close(k.deals.net, 4);
  // the deals card above agrees: Aziza's deals are worth the trip, and the Plan goes there
  const az = TS.promos.evaluate(s, 'L', { now: NOW, plan }).byShop.find((b) => b.sellerId === 'aziza');
  assert.equal(az.verdict.worth, true);
});

test('A1: when the plan’s shops are those of another way, that way is marked as the plan above (no way twice)', () => {
  // the reviewers' case without the souk: the plan = Carrefour + Aziza = "usual + the best other" = "usual + the deals"
  const { plan, list } = souk(null, {}, true);
  assert.deepEqual(visited(plan), ['aziza', 'carrefour']);
  assert.deepEqual(list.map((x) => [x.key, !!x.plan, x.title]), [['usual', false, 'Everything at Carrefour'], ['usual+1', true, 'Carrefour + Aziza'], ['alt', false, 'Everything at Aziza']]);
  assert.equal(new Set(list.map((x) => x.sellerIds.slice().sort().join('|'))).size, list.length, 'no set of shops twice');
  assert.equal(list.recommended, 'usual+1');
  assert.match(list.reason, /^Go with 2: Carrefour \+ Aziza \(the plan above\) is 5\.000 DT cheaper; the extra travel costs 1\.000 DT — 4\.000 DT net\./);
  assert.doesNotMatch(list.reason, /The plan above goes to/);
  // the usual shop alone is the plan: the first way is marked
  const one = souk(null, { minExtraStopSaving: 50 });
  assert.deepEqual(visited(one.plan), ['carrefour']);
  assert.equal(one.list[0].plan, true); assert.equal(one.list.recommended, 'usual');
});

test('A1: a way the Plan cannot take (more stops than the trip settings allow) is shown, never advised — and said', () => {
  // three shops with a real deal each; the household allows 2 stops: the plan keeps the best one, "every useful deal" needs 3
  const sellers = [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true },
    { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 1 }, { id: 'mg', name: 'MG', type: 'supermarket', distanceKm: 1 },
    { id: 'monoprix', name: 'Monoprix', type: 'supermarket', distanceKm: 1 }];
  const products = ['x', 'y', 'z'].map((id) => ({ id, name: 'Item ' + id, category: 'pantry' }));
  const deal = (pid, sid, p, ref) => rec({ productId: pid, sellerId: sid, price: p, promo: { kind: 'discount', refPrice: ref, expires: '2026-12-31' } });
  const prices = [rec({ productId: 'x', price: 20 }), deal('x', 'aziza', 12, 20), rec({ productId: 'y', price: 20 }), deal('y', 'mg', 13, 20),
    rec({ productId: 'z', price: 20 }), deal('z', 'monoprix', 14, 20)];
  const s = { household: { budget: { monthly: 750 }, convenientSellerId: 'carrefour',
    transport: { mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 2, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' } },
  sellers, products, prices, listItems: products.map((p) => ({ id: 'i' + p.id, listId: 'L', productId: p.id, name: p.name, qty: 1, unit: 'unit' })),
  lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: [] };
  const plan = E.planList(s, 'L', { now: NOW });
  assert.equal(visited(plan).length, 2, 'the plan keeps to 2 stops');
  const list = SC.compare(s, 'L', plan, { now: NOW });
  const k = byKey(list);
  assert.equal(k.deals.stops, 3); assert.ok(k.deals.net > list.filter((x) => x.best)[0].net + 2, 'it nets more than the advice');
  assert.equal(list.filter((x) => x.best)[0].plan, true, 'the plan above is advised');
  assert.deepEqual(list.filter((x) => x.plan).map((x) => x.sellerIds.slice().sort()), [visited(plan)]);
  assert.match(list.reason, /^Go with 2: Carrefour \+ Aziza \(the plan above\) is 8\.000 DT cheaper; the extra travel costs 0\.750 DT — 7\.250 DT net\. Aziza \+ MG \+ Monoprix would net 19\.500 DT with 3 stops — more than the 2 your trip settings allow\.$/);
});

test('A1: on foot, a plan further out of the way than the household walks is named as the plan above with why it is not advised', () => {
  // (no home set: the optimiser's own walking limit is the map's; the ways weigh every walk against it)
  const { plan, list } = souk(null, { mode: 'walk', costPerKm: 0, perStopCost: 0, maxWalkKm: 1 });
  const mine = list.filter((x) => x.plan)[0];
  assert.ok(mine && !mine.best && mine.extra.km > 1, 'the plan above walks more than 1 km out of the way');
  assert.deepEqual(mine.sellerIds.slice().sort(), visited(plan));
  assert.match(list.reason, new RegExp(mine.title.replace(/[+]/g, '\\+') + ' \\(the plan above\\) would save \\d+\\.\\d{3} DT for \\+[\\d.]+ km on foot \\(about \\d+ min\\) — more than 1 km out of your way\\.'));
});

// ---------------------------------------------------------------- A3, A4, A6: the advice sentence and the travel text
test('A3: by car the advice says “X cheaper; the extra fuel costs Y — Z net”, never “Y of it on fuel”', () => {
  const M_PER_DEG = 6371008.8 * Math.PI / 180;
  const p = (n, e) => ({ lat: 35 + n / M_PER_DEG, lng: 9 + e / (M_PER_DEG * Math.cos(35 * Math.PI / 180)) });
  const { s } = souk();
  s.sellers = s.sellers.map((x, i) => Object.assign({}, x, { branch: Object.assign({ id: 'b' + i, name: x.name + ' Test' }, p(900 + 500 * i, 300 * i)) }));
  s.household.transport = Object.assign({}, s.household.transport, { fuelL100: 7, fuelPrice: 2.525, home: { lat: 35, lng: 9 } });
  const plan = E.planList(s, 'L', { now: NOW });
  assert.ok(plan.trip, 'measured on the map');
  const list = SC.compare(s, 'L', plan, { now: NOW });
  const best = list.filter((x) => x.best)[0];
  assert.equal(best.extra.word, 'fuel');
  assert.match(list.reason, /^Go with \d: .+ is \d+\.\d{3} DT cheaper; the extra fuel costs \d+\.\d{3} DT — \d+\.\d{3} DT net\./);
  assert.doesNotMatch(list.reason, /of it on/);
  // A6: by car the extra minutes are said too (TS.trip's own minutes)
  assert.match(best.extra.text, /^\+[\d.]+ km \(about \d+ min\) · fuel \d+\.\d{3} DT$/);
  assert.ok(best.extraMinutes > 0);
});

test('A6: by car without the map, the extra time is said too (km at the trip settings’ car speed), as on foot', () => {
  const { list } = souk();
  const k = byKey(list);
  // +2.5 km (two shops at 1.5 km against one at 1 km) at 30 km/h
  assert.equal(k.plan.extra.text, '+2.5 km (about 5 min) · travel 1.125 DT');
  assert.equal(k.plan.extraMinutes, 5);
  assert.equal(k.usual.extraMinutes, 0);
});

test('A4: a saving that rests on estimates carries “≈” in the advice and says how much of it is verified — none here', () => {
  // every price an estimate (a fresh install's imported list): the Plan claims no saving
  const { plan, list } = souk('estimate');
  assert.equal(plan.savings.net, 0, 'No saving claimed');
  const best = list.filter((x) => x.best)[0];
  assert.equal(best.approx, true); assert.equal(best.verifiedItems, 0);
  assert.match(list.reason, /^Go with \d: .+ is ≈ \d+\.\d{3} DT cheaper \(none of it on verified prices\); the extra travel costs \d+\.\d{3} DT — ≈ \d+\.\d{3} DT net\./);
  // the same prices verified: no "≈", no claim to qualify
  const firm = souk();
  assert.match(firm.list.reason, /^Go with 2: Attar \+ Aziza \(the plan above\) is 15\.000 DT cheaper; /);
});

// ---------------------------------------------------------------- the block on the Plan (A4 rows, A5, A7, A8)
let ui = null;
function screens() {
  if (ui) return ui;
  TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), persist: () => {}, writeBatch: () => Promise.resolve(), clearAll: () => Promise.resolve(), mode: () => 'memory' };
  require(path.join(JS, 'data', 'store.js'));
  require(path.join(JS, 'app', 'actions.js'));
  const el = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
    appendChild() {}, querySelectorAll() { return []; }, querySelector() { return null; }, textContent: '', innerHTML: '' });
  const els = {};
  globalThis.document = globalThis.document || { addEventListener() {}, getElementById: (id) => els[id] || (els[id] = el()), querySelector: () => null, querySelectorAll: () => [], createElement: el, body: el(), documentElement: el() };
  TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({}), onStatus() {} };
  require(path.join(JS, 'ui', 'core.js'));
  require(path.join(JS, 'ui', 'views.js'));
  require(path.join(JS, 'ui', 'sheets.js'));
  require(path.join(JS, 'ui', 'planx.js'));
  TS.ui.toast = () => {}; TS.ui.hydrate = () => {}; TS.ui.openSheet = () => {};
  ui = { els };
  return ui;
}
const flat = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('A5 + A4: each way shows its goods as “Goods” (the Plan’s goods figure for the plan above), travel against the usual trip, and the verified part of an estimated saving', () => {
  screens();
  const { s, plan } = souk('estimate');
  const html = TS.planx.scenariosHtml(plan, s);
  assert.doesNotMatch(html, /Total <strong>/, 'no "Total" that is goods only next to the Plan’s "Estimated total" (goods + travel)');
  assert.match(html, /Goods <strong>≈ 29\.000 DT<\/strong>/, 'the plan above: the Plan’s own goods');
  assert.match(html, /travel and net: compared with your usual trip/);
  // the plan above is said on its way; an estimated saving says how much of it is verified, none too
  const rows = html.split(/<div class="scn(?: best)?">/).slice(1);
  const row2 = rows.filter((x) => x.indexOf('<b>2 · ') !== -1)[0];
  assert.match(row2, /<div class="small muted">the plan above · 5 items cheaper<\/div>/, 'with estimated prices no deal is counted');
  assert.match(row2, /saves ≈ 15\.000 DT \(none on verified prices\)/);
  assert.match(flat(html), /Go with 2\. Attar \+ Aziza \(the plan above\) is ≈ 15\.000 DT cheaper \(none of it on verified prices\)/);
});

function dealSnap(prices, items) {
  return { household: { budget: { monthly: 750 }, convenientSellerId: 'carrefour', transport: { mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' } },
    sellers: [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }, { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 },
      { id: 'mg', name: 'MG', type: 'supermarket', distanceKm: 2 }],
    products: [{ id: 'oil', name: 'Test oil', category: 'pantry' }, { id: 'tea', name: 'Test tea', category: 'drinks' }, { id: 'cou', name: 'Test couscous', category: 'pantry' }],
    prices, listItems: items.map((i) => Object.assign({ listId: 'LX', unit: 'unit' }, i)), lists: [{ id: 'LX', name: 'Deals' }], inventory: [], purchases: [], events: [], recipes: [] };
}

test('A7: the deals card says how its deals are really ranked (a smaller saving may come first)', () => {
  screens();
  const U = TS.util, day = (n) => U.isoDate(U.addDays(new Date(), n));
  // a genuine −50 % saving 1.00 DT, and a 4 % discount saving 2.00 DT (weak: “a small saving”) — the reviewers’ example
  const prices = [rec({ productId: 'oil', price: 2.0, date: day(0) }), rec({ productId: 'oil', sellerId: 'aziza', price: 1.0, date: day(0), promo: { kind: 'discount', refPrice: 2.0, expires: day(5) } }),
    rec({ productId: 'tea', price: 50.0, date: day(0) }), rec({ productId: 'tea', sellerId: 'mg', price: 48.0, date: day(0), promo: { kind: 'discount', refPrice: 50.0, expires: day(5) } })];
  const s = dealSnap(prices, [{ id: 'x1', productId: 'oil', name: 'Test oil', qty: 1 }, { id: 'x2', productId: 'tea', name: 'Test tea', qty: 1 }]);
  const ev = TS.promos.evaluate(s, 'LX', {});
  assert.deepEqual(ev.deals.map((d) => [d.productId, d.verdict]), [['oil', 'genuine'], ['tea', 'weak']], 'the 1.00 DT deal is ranked above the 2.00 DT one');
  assert.ok(ev.deals[0].saving < ev.deals[1].saving);
  const html = TS.planx.dealsHtml({ listId: 'LX' }, s);
  assert.doesNotMatch(html, /Ranked by money saved on what you need/);
  assert.match(html, /<p class="small muted deal-intro">2 items checked against the prices of 3 shops\. Ranked by money saved, weighed by the discount, essentials, your list, other deals at the same shop, expiry and how sure the saving is\.<\/p>/);
});

test('A8: a deal that has not started gives its start date once in its row', () => {
  screens();
  const U = TS.util, day = (n) => U.isoDate(U.addDays(new Date(), n));
  const from = day(3);
  const prices = [rec({ productId: 'cou', price: 3.0, date: day(0) }),
    rec({ productId: 'cou', sellerId: 'mg', price: 2.4, date: day(0), promo: { kind: 'discount', refPrice: 3.0, validFrom: from, expires: day(9) } })];
  const s = dealSnap(prices, [{ id: 'x3', productId: 'cou', name: 'Test couscous', qty: 1 }]);
  const html = TS.planx.dealsHtml({ listId: 'LX' }, s);
  const row = html.split('<div class="deal dim">').filter((x) => /Test couscous/.test(x))[0] || '';
  assert.ok(row, 'the coming promotion is listed');
  const label = TS.prices.dayLabel(from); // ("30 Dec", also inside "30 Dec 2027")
  const said = flat(row).split(label).length - 1;
  assert.equal(said, 1, 'start date said once: ' + flat(row));
  assert.match(row, /<span class="chip ?">Not active yet · from [^<]+<\/span>/, 'the price status says when it starts');
  assert.match(flat(row), /not active yet, not counted/);
});

// ---------------------------------------------------------------- F4: "Verified promotion" next to "no promotion saves money"
test('F4: a published promotion that saves nothing counted is explained in the Promotion check (real, but no saving, because …)', () => {
  const U = TS.util, today = U.isoDate(NOW), end = U.isoDate(U.addDays(NOW, 3));
  // the shop's catalogue gives a reduced price with no normal price, and no other price is recorded
  const r = rec({ productId: 'milk', sellerId: 'aziza', price: 1.45, packUnit: 'l', source: 'official', feed: 'aziza', retailer: 'aziza', checkedAt: NOW.toISOString(), date: today,
    validFrom: today, validTo: end, promo: { kind: 'discount', validFrom: today, expires: end, text: 'weekly catalogue' } });
  const s = { household: { budget: { monthly: 750 }, convenientSellerId: 'carrefour' }, sellers: [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket' }, { id: 'aziza', name: 'Aziza', type: 'supermarket' }],
    products: [{ id: 'milk', name: 'Lait', category: 'dairy' }], prices: [r], listItems: [{ id: 'm1', listId: 'LM', productId: 'milk', name: 'Lait', qty: 3, unit: 'l' }],
    lists: [{ id: 'LM', name: 'L' }], inventory: [], purchases: [], events: [], recipes: [] };
  assert.match(TS.prices.status(r, NOW, 'dairy').label, /^Verified promotion · /, 'the price reads as a verified promotion (design §2.2)');
  const c = TS.promos.checkFor('milk', s, { now: NOW });
  assert.equal(c.checks.length, 1); assert.equal(c.checks[0].counted, false);
  assert.equal(c.text, 'No promotion here saves money on what you need. Aziza’s promotion is real (published by the shop), but no saving on what you need can be counted: no normal price known — the saving can’t be checked.');
  // a published promotion dearer than another shop's normal price: real, and saves nothing
  const dear = Object.assign({}, s, { prices: [r, rec({ productId: 'milk', price: 1.3, packUnit: 'l', date: today })] });
  const d = TS.promos.checkFor('milk', dear, { now: NOW });
  assert.match(d.text, /^No promotion here saves money on what you need\. Aziza’s promotion is real \(published by the shop\), but it saves nothing on what you need: still dearer per L than Carrefour’s normal price \(1\.450 DT\/L vs 1\.300 DT\/L\) — not a real saving\.$/);
});

// ---------------------------------------------------------------- A1: the rest of the plan's rule, and the deals card
function mini(sellers, products, prices, items, transport) {
  return { household: { budget: { monthly: 750 }, convenientSellerId: 'carrefour',
    transport: Object.assign({ mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' }, transport || {}) },
  sellers, products, prices, listItems: items.map((i) => Object.assign({ listId: 'L', unit: 'unit', qty: 1 }, i)), lists: [{ id: 'L', name: 'List' }],
  inventory: [], purchases: [], events: [], recipes: [] };
}
test('A1: a way with items not priced at its shops is not advised even when it would net more than the plan above — and said', () => {
  // A (30 DT) is priced at the usual shop only: the plan keeps the usual shop for it; Géant alone counts it at Carrefour's price
  const sellers = [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }, { id: 'geant', name: 'Géant', type: 'supermarket', distanceKm: 2 }];
  const products = ['a', 'b', 'c'].map((id) => ({ id, name: 'Thing ' + id, category: 'pantry' }));
  const prices = [rec({ productId: 'a', price: 30 }), rec({ productId: 'b', price: 10 }), rec({ productId: 'b', sellerId: 'geant', price: 5 }),
    rec({ productId: 'c', price: 10 }), rec({ productId: 'c', sellerId: 'geant', price: 5 })];
  const s = mini(sellers, products, prices, products.map((p) => ({ id: 'i' + p.id, productId: p.id, name: p.name })));
  const plan = E.planList(s, 'L', { now: NOW });
  assert.deepEqual(visited(plan), ['carrefour', 'geant']);
  const list = SC.compare(s, 'L', plan, { now: NOW }), k = byKey(list);
  assert.deepEqual(list.map((x) => [x.key, !!x.plan]), [['usual', false], ['usual+1', true], ['alt', false]]);
  assert.ok(k.alt.net > k['usual+1'].net, 'Géant alone nets more, on paper');
  assert.equal(list.recommended, 'usual+1');
  assert.equal(list.reason, 'Go with 2: Carrefour + Géant (the plan above) is 10.000 DT cheaper; the extra travel costs 1.250 DT — 8.750 DT net. ' +
    'Everything at Géant could net ≈ 9.500 DT, but 1 item of this list has no price there. ≈ marks totals with estimated or older prices.');
});

test('A1: with a preferred shopping area, a stop outside it must earn the rule once more — as the plan’s own choice does', () => {
  const sellers = [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, zone: 'Centre', convenient: true },
    { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 1, zone: 'Nord' }];
  // (the meat is priced at the usual shop only: the usual shop stays in every plan)
  const products = [{ id: 'oil', name: 'Test oil', category: 'pantry' }, { id: 'meat', name: 'Test meat', category: 'meat' }];
  const prices = [rec({ productId: 'oil', price: 10 }), rec({ productId: 'oil', sellerId: 'aziza', price: 7.75 }), rec({ productId: 'meat', price: 30 })];
  const items = [{ id: 'io', productId: 'oil', name: 'Test oil' }, { id: 'im', productId: 'meat', name: 'Test meat' }];
  // 2.250 DT cheaper, +0.750 DT of travel: 1.500 DT net — enough for the 1 DT rule, not for the rule twice (a stop outside the area)
  const free = mini(sellers, products, prices, items);
  const fp = E.planList(free, 'L', { now: NOW });
  assert.deepEqual(visited(fp), ['aziza', 'carrefour'], 'without a preferred area the plan adds Aziza');
  assert.equal(SC.compare(free, 'L', fp, { now: NOW }).recommended, 'usual+1');
  const zoned = mini(sellers, products, prices, items, { preferredZone: 'Centre' });
  const zp = E.planList(zoned, 'L', { now: NOW });
  assert.deepEqual(visited(zp), ['carrefour'], 'the plan stays in the preferred area');
  const list = SC.compare(zoned, 'L', zp, { now: NOW });
  assert.equal(list.recommended, 'usual', 'the ways card agrees');
  assert.equal(list[0].plan, true);
  assert.match(list.reason, /^Stay at Carrefour: no other way saves at least 1\.000 DT per extra stop after travel\. .+ nets only 1\.500 DT more .*— below your 1\.000 DT rule \(counted again for each stop outside your preferred shopping area\)\./);
});

test('A1: the deals card says what the plan above does at a shop whose deals alone read otherwise', () => {
  screens();
  // a deal worth 1.000 DT against another shop, not the trip on its own — but the plan buys both items there
  const sellers = [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }, { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 },
    { id: 'geant', name: 'Géant', type: 'supermarket', distanceKm: 8 }];
  const products = [{ id: 'oil', name: 'Test oil', category: 'pantry' }, { id: 'ric', name: 'Test rice', category: 'pantry' }];
  const U = TS.util, today = U.isoDate(new Date()), soon = U.isoDate(U.addDays(new Date(), 5));
  const prices = [rec({ productId: 'oil', price: 6, date: today }), rec({ productId: 'oil', sellerId: 'aziza', price: 4.5, date: today, promo: { kind: 'discount', refPrice: 6, expires: soon } }),
    rec({ productId: 'oil', sellerId: 'geant', price: 5, date: today }), rec({ productId: 'ric', price: 2, date: today }), rec({ productId: 'ric', sellerId: 'aziza', price: 1.8, date: today, source: 'user' })];
  const s = mini(sellers, products, prices, [{ id: 'io', productId: 'oil', name: 'Test oil', qty: 2 }, { id: 'ir', productId: 'ric', name: 'Test rice', qty: 2 }]);
  const plan = E.planList(s, 'L', {});
  assert.ok(plan.stops.some((st) => st.sellerId === 'aziza' && st.lines.length === 2), 'the plan buys both at Aziza');
  const boxes = (html) => html.split('<div class="deal-shop ').slice(1).map((x) => flat('<div ' + x.slice(0, x.indexOf('</div>'))).trim());
  const az = boxes(TS.planx.dealsHtml(plan, s)).filter((x) => /^Aziza:/.test(x))[0] || '';
  // (V2) the deals card is drawn above the Plan's summary and stops: "the plan below"
  assert.match(az, /not worth the trip \(\+3 km\)\. The plan below stops there anyway, for 2 items\.$/, az);
  // the other way round: deals worth the trip at shops the plan cannot add (2 stops allowed, as in the test above)
  const three = ['aziza', 'mg', 'monoprix'], ids = ['x', 'y', 'z'];
  const many = mini([{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }].concat(three.map((id, i) => ({ id, name: ['Aziza', 'MG', 'Monoprix'][i], type: 'supermarket', distanceKm: 1 }))),
    ids.map((id) => ({ id, name: 'Item ' + id, category: 'pantry' })),
    [].concat.apply([], ids.map((id, i) => [rec({ productId: id, price: 20, date: today }), rec({ productId: id, sellerId: three[i], price: 12 + i, date: today, promo: { kind: 'discount', refPrice: 20, expires: soon } })])),
    ids.map((id) => ({ id: 'i' + id, productId: id, name: 'Item ' + id })), { maxStops: 2 });
  const mp = E.planList(many, 'L', {});
  assert.deepEqual(visited(mp), ['aziza', 'carrefour']);
  const bx = boxes(TS.planx.dealsHtml(mp, many)), boxOf = (n) => bx.filter((x) => x.indexOf(n + ':') === 0)[0] || '';
  ['MG', 'Monoprix'].forEach((n) => assert.match(boxOf(n), /worth the trip[^.]*\. The plan below does not stop there: it buys that item at Carrefour\.$/, boxOf(n)));
  assert.match(boxOf('Aziza'), /worth the trip/); assert.doesNotMatch(boxOf('Aziza'), /The plan (above|below)/, 'agreeing: nothing added');
});
