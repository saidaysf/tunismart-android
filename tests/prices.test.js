// Prices, promotions, bulk and purchase timing tests — run with:  node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const { util: U, catalog: CAT, prices: P, bulk: BULK, budget: BUD, engine: E } = TS;

const NOW = new Date(2026, 11, 26); // 26 Dec 2026
const close = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'r' + (++seq), productId: 'oil', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'l', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const offer = (o, category) => P.toOffer(rec(o), NOW, category || 'pantry');

const SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, pluxee: true, convenient: true },
  { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2, zone: 'A', pluxee: true },
  { id: 'souk', name: 'Weekly souk', type: 'souk', distanceKm: 3 },
  { id: 'gros', name: 'Grossiste', type: 'wholesale', distanceKm: 15 }
];
const HH = { budget: { monthly: 750 }, adults: 2, transport: { costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 3 } };
const snap = (o) => Object.assign({ household: HH, sellers: SELLERS, products: [], prices: [], listItems: [], lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: [] }, o);
const item = (id, productId, name, qty, unit) => ({ id, listId: 'L', productId, name, qty, unit });
const shopsOf = (plan) => plan.stops.filter((st) => st.lines.length).map((st) => st.sellerId);

// ---------- B1: the regular price after a promotion is an observation, never the tag's claim ----------
test('B1: an ended reduced-price promotion falls back to an observed regular price, never to the tag claim', () => {
  const recs = [rec({ price: 5.0, date: '2026-10-15' }), rec({ price: 5.1, date: '2026-11-15' }),
    rec({ price: 4.9, date: '2026-12-18', promo: { kind: 'discount', refPrice: 7.0, expires: '2026-12-20' } })];
  const offs = P.latestOffers(recs, NOW, 'pantry');
  assert.equal(offs.length, 1);
  close(offs[0].effPackPrice, 5.1, 1e-9, 'the previous regular record');
  assert.equal(offs[0].derived, 'previous-regular');
  assert.equal(offs[0].id, recs[1].id);
  assert.equal(offs[0].status.label, 'Seen · 6 wk ago', 'its own date, not the promotion date');

  // Only the tag's "was" price is known: an estimate, not current, labelled as a claim.
  const only = P.latestOffers([rec({ price: 4.9, date: '2026-12-10', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-20' } })], NOW, 'pantry')[0];
  close(only.effPackPrice, 6.0);
  assert.equal(only.derived, 'regular-after-promo');
  assert.deepEqual([only.status.kind, only.status.current, only.status.claim, only.status.label], ['estimate', false, true, 'Tag price, not seen']);

  // A "was" price inflated against the household's own history (same brand, other shop) is not used at all.
  const infl = P.latestOffers([rec({ sellerId: 'aziza', price: 5.0, date: '2026-11-01' }), rec({ sellerId: 'aziza', price: 5.2, date: '2026-12-01' }),
    rec({ price: 4.9, date: '2026-12-10', promo: { kind: 'discount', refPrice: 7.0, expires: '2026-12-20' } })], NOW, 'pantry');
  assert.deepEqual(infl.map((o) => o.sellerId), ['aziza']);

  // Multi-buy: the shelf price is the regular price, a real observation.
  const mb = P.latestOffers([rec({ price: 2.0, date: '2026-12-15', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 5, expires: '2026-12-20' } })], NOW, 'pantry')[0];
  close(mb.effPackPrice, 2.0); assert.equal(mb.derived, 'regular-after-promo'); assert.equal(mb.promo, null); assert.equal(mb.status.current, true);

  // History and trends never use a tag's "was" price.
  assert.equal(P.history(recs, { now: NOW }).length, 2);
});

test('B1: a saving against a promotion-derived reference is not "measured" (budget contract)', () => {
  const recs = [rec({ brand: 'Safia', price: 5.0, date: '2026-10-15' }), rec({ brand: 'Safia', price: 5.1, date: '2026-11-15' }),
    rec({ brand: 'Safia', price: 4.9, date: '2026-12-18', promo: { kind: 'discount', refPrice: 7.0, expires: '2026-12-20' } })];
  const line = { productId: 'oil', sellerId: 'souk', qtyBase: 3, base: 'l', cost: 15, priceConfirmed: true, brand: 'Safia' };
  const s = BUD.lineSaving(line, { now: NOW, records: recs, baselineSellerId: 'carrefour', category: 'pantry' });
  assert.ok(s, 'a saving against the observed 5.100');
  assert.notEqual(s.kind, 'measured');
  close(s.amount, 0.3, 1e-9, 'counted against 5.100, never against the 7.000 tag');
});

// ---------- B4: promotions without an end date do not last for ever ----------
test('B4: a promotion with no end date counts 14 days after the date seen (7 for fresh food)', () => {
  const r0 = rec({ price: 4.2, date: '2026-12-10', promo: { kind: 'discount', refPrice: 5.3 } });
  assert.equal(P.promoActive(r0, new Date(2026, 11, 24), 'pantry'), true);
  assert.equal(P.promoActive(r0, new Date(2026, 11, 25), 'pantry'), false);
  assert.equal(P.promoActive(r0, new Date(2026, 11, 17), 'produce'), true);
  assert.equal(P.promoActive(r0, new Date(2026, 11, 18), 'produce'), false);
  assert.equal(P.promoActive(r0, new Date(2026, 11, 24)), true, 'no category: 14 days');
  assert.deepEqual(P.promoEnd(r0, 'pantry'), { date: '2026-12-24', assumed: true });
  assert.deepEqual(P.promoEnd(r0, 'fish'), { date: '2026-12-17', assumed: true });
  const r1 = rec({ price: 4.2, date: '2026-10-01', promo: { kind: 'discount', refPrice: 5.3, expires: '2026-12-31' } });
  assert.equal(P.promoActive(r1, NOW, 'pantry'), true, 'a known end date wins');
  assert.deepEqual(P.promoEnd(r1, 'pantry'), { date: '2026-12-31', assumed: false });
  assert.equal(P.promoDays('meat'), 7); assert.equal(P.promoDays('cleaning'), 14);
  assert.equal(P.dayLabel('2026-12-28'), '28 Dec');
});

test('B4: the plan stops using a promotion seen weeks ago with no end date', () => {
  const s = snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry' }],
    prices: [rec({ sellerId: 'aziza', price: 4.2, date: '2026-11-10', promo: { kind: 'discount', refPrice: 5.3 } }), rec({ sellerId: 'carrefour', price: 5.2, date: '2026-12-22' })],
    listItems: [item('i1', 'oil', 'Oil', 10, 'l')] });
  let plan = E.planList(s, 'L', { now: NOW });
  assert.deepEqual(shopsOf(plan), ['carrefour']);
  close(plan.stops[0].subtotal, 52);
  // Seen five days ago: it still counts. (A new array: the engine indexes prices per snapshot array, as the store rebuilds them.)
  s.prices = [rec({ sellerId: 'aziza', price: 4.2, date: '2026-12-21', promo: { kind: 'discount', refPrice: 5.3 } }), s.prices[1]];
  plan = E.planList(s, 'L', { now: NOW });
  assert.deepEqual(shopsOf(plan), ['aziza']);
  const line = plan.stops.find((st) => st.sellerId === 'aziza').lines[0];
  close(line.cost, 42); assert.ok(line.promoVerdict, 'the promotion is evaluated');
});

// ---------- B6: bulk advice ----------
test('B6: a bigger pack is suggested only on current prices, net of extra travel, against the extra cash only', () => {
  const regular = offer({ price: 18 });
  const bigOld = offer({ sellerId: 'gros', price: 70, packQty: 5, date: '2026-07-10' });
  const bigEst = offer({ sellerId: 'gros', price: 70, packQty: 5, source: 'estimate' });
  const big = offer({ sellerId: 'gros', price: 70, packQty: 5 });
  assert.equal(BULK.bulkOpportunity(regular, [bigOld, bigEst]), null, 'never on an old price or an estimate');
  assert.equal(BULK.bulkOpportunity(regular, [bigOld, bigEst, big]).id, big.id);

  const product = { id: 'oil', name: 'Olive oil', category: 'pantry' };
  const ctx = (o) => Object.assign({ product, regular, bulk: big, perDay: 0.1, stockBase: 0, cashAvailable: 500, plannedCost: 18 }, o);
  let v = BULK.bulkValue(ctx({}));
  assert.equal(v.recommend, true); close(v.saving, 20); close(v.net, 20);
  assert.equal(v.text, 'could save ≈ 20.00 DT (22% per litre), lasts about 7 weeks.');

  v = BULK.bulkValue(ctx({ extraTravel: 7.75, minNetSaving: 3 }));
  assert.equal(v.recommend, true); close(v.net, 12.25); close(v.extraTravel, 7.75);
  assert.match(v.text, /^could save ≈ 12\.25 DT after 7\.75 DT extra travel \(22% per litre\)/);

  v = BULK.bulkValue(ctx({ extraTravel: 18, minNetSaving: 3 }));
  assert.equal(v.recommend, false); assert.deepEqual(v.reasons, ['The extra trip would eat most of the saving.']);

  // Cash: the planned 18 DT is already in the plan's total — only 70 − 18 = 52 DT more is needed.
  assert.equal(BULK.bulkValue(ctx({ cashAvailable: 55 })).recommend, true);
  v = BULK.bulkValue(ctx({ cashAvailable: 50 }));
  assert.equal(v.recommend, false); assert.deepEqual(v.reasons, ['Costs more than the cash available right now.']);
  assert.equal(BULK.bulkValue(ctx({ cashAvailable: 55, extraTravel: 7.75 })).recommend, false, 'the extra trip needs cash too');

  v = BULK.bulkValue(ctx({ expectedPriceChangePct: -0.3 }));
  assert.equal(v.recommend, false); assert.ok(v.reasons.includes('Prices are expected to fall — consider waiting.'));
});

test('B6: the plan gives no stock-up tip on an old estimate, and counts the extra trip on a current price', () => {
  const s = snap({ products: [{ id: 'oil', name: 'Olive oil', category: 'pantry', consumptionPerWeek: 0.5 }],
    prices: [rec({ price: 18, date: '2026-12-22' }), rec({ sellerId: 'gros', price: 70, packQty: 5, date: '2026-07-10', source: 'estimate' })],
    listItems: [item('i1', 'oil', 'Olive oil', 1, 'l')] });
  let plan = E.planList(s, 'L', { now: NOW });
  assert.deepEqual(shopsOf(plan), ['carrefour']);
  assert.ok(!plan.tips.some((t) => t.type === 'bulk'), 'no stock-up on a July estimate');

  s.prices = [s.prices[0], rec({ sellerId: 'gros', price: 70, packQty: 5, date: '2026-12-22' })];
  plan = E.planList(s, 'L', { now: NOW });
  const tip = plan.tips.find((t) => t.type === 'bulk');
  assert.ok(tip, 'a current wholesale price');
  close(tip.saving, 20 - 7.75, 1e-6, 'net of the 7.75 DT extra travel to the wholesaler');
  assert.match(tip.text, /^5 L at Grossiste \(Verified · 4 d ago\): could save ≈ 12\.25 DT after 7\.75 DT extra travel/);
});

// ---------- B8: card / minimum-spend prices and fair pack comparisons ----------
test('B8: a card / minimum-spend price is costed at the regular price until "We qualify" is ticked', () => {
  const cond = { kind: 'conditional', refPrice: 5.0, condition: 'with Aziza fidelity card, from 60 DT spend', expires: '2026-12-31' };
  const r = rec({ sellerId: 'aziza', price: 3.9, date: '2026-12-22', promo: cond });
  let o = P.latestOffers([r], NOW, 'pantry')[0];
  close(o.effPackPrice, 5.0); assert.equal(o.derived, 'not-qualified'); assert.equal(o.promo, null);
  assert.equal(o.status.current, true, 'the regular price on the label is a real shelf price');
  assert.deepEqual(o.ifQualified, { recId: r.id, packPrice: 3.9, unitPrice: 3.9, condition: 'Aziza fidelity card, from 60 DT spend', expires: '2026-12-31' });

  o = P.latestOffers([Object.assign({}, r, { promo: Object.assign({}, cond, { met: true }) })], NOW, 'pantry')[0];
  close(o.effPackPrice, 3.9); assert.equal(o.derived, null); assert.equal(o.promo.kind, 'conditional');

  // No regular price at all: the card price is kept, flagged as assumed.
  o = P.latestOffers([Object.assign({}, r, { promo: Object.assign({}, cond, { refPrice: null }) })], NOW, 'pantry')[0];
  close(o.effPackPrice, 3.9); assert.equal(o.conditionAssumed, true);
  // ... unless an older regular record of the same pack exists.
  o = P.latestOffers([rec({ sellerId: 'aziza', price: 5.3, date: '2026-12-01' }), Object.assign({}, r, { promo: Object.assign({}, cond, { refPrice: null }) })], NOW, 'pantry')[0];
  close(o.effPackPrice, 5.3); assert.equal(o.derived, 'not-qualified'); assert.ok(o.ifQualified);

  const v = P.evaluatePromotion(P.toOffer(r, NOW, 'pantry'), { now: NOW, records: [r] });
  assert.deepEqual(v.flags.find((f) => f.code === 'conditional'), { code: 'conditional', met: false, condition: 'Aziza fidelity card, from 60 DT spend', text: 'Only with: Aziza fidelity card, from 60 DT spend.' });
  assert.equal(P.conditionText('Only with the card'), 'the card'); assert.equal(P.conditionText('avec carte Aziza'), 'carte Aziza'); assert.equal(P.conditionText(null), '');
});

test('B8: the plan keeps the regular price for an unconfirmed card deal and says what it would cost', () => {
  const build = (met) => snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry' }],
    prices: [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.1, date: '2026-12-21' }),
      rec({ id: 'card', sellerId: 'aziza', price: 3.9, date: '2026-12-22', promo: { kind: 'conditional', refPrice: 5.0, met, condition: 'with Aziza fidelity card, from 60 DT spend', expires: '2026-12-31' } })],
    listItems: [item('i1', 'oil', 'Oil', 10, 'l')] });
  let plan = E.planList(build(false), 'L', { now: NOW });
  assert.deepEqual(shopsOf(plan), ['carrefour'], 'regular prices: Carrefour 5.100 beats Aziza 5.000 + travel');
  let tip = plan.tips.find((t) => t.title === 'Only if you qualify: Oil');
  assert.ok(tip);
  assert.deepEqual(tip.action, { kind: 'edit-price', recId: 'card', productId: 'oil' });
  assert.equal(tip.saving, 0, 'advice, not a counted saving');
  assert.equal(tip.text, '3.900 DT at Aziza with Aziza fidelity card, from 60 DT spend — 24% below what you usually pay. The plan counts the regular 5.000 DT until you tick “We qualify” on this price.');

  plan = E.planList(build(true), 'L', { now: NOW });
  assert.deepEqual(shopsOf(plan), ['aziza']);
  close(plan.stops.find((st) => st.sellerId === 'aziza').subtotal, 39);
  assert.ok(!plan.tips.some((t) => t.title === 'Only if you qualify: Oil'));
  tip = plan.tips.find((t) => t.title === 'Below the minimum spend: Oil');
  assert.ok(tip, '39 DT is below the 60 DT the deal needs');
  assert.deepEqual(tip.action, { kind: 'edit-price', recId: 'card', productId: 'oil' });
  assert.match(tip.text, /this stop comes to 39\.000 DT\. Spend more there or expect the regular price \(5\.000 DT\)\.$/);
});

test('B8: "a smaller pack is cheaper" compares the same brand and variant only, per wash when both packs know it', () => {
  const big = offer({ productId: 'det', brand: 'Ariel', price: 30, packQty: 3, packUses: 90, useKind: 'wash', promo: { kind: 'discount', refPrice: 36, expires: '2026-12-31' } }, 'cleaning');
  const generic = offer({ productId: 'det', sellerId: 'souk', brand: 'NoName', price: 6, packQty: 1, packUses: 30, useKind: 'wash' }, 'cleaning');
  let v = P.evaluatePromotion(big, { now: NOW, records: [big.rec, generic.rec], otherOffers: [generic], category: 'cleaning' });
  assert.ok(!v.flags.some((f) => f.code === 'larger-pack-worse'), 'another brand says nothing about this promotion');
  assert.equal(v.label, 'Claims 17% off · not verified');

  // Cheaper per litre (9 < 10) but dearer per wash (0.450 > 0.333): no flag when both packs know their washes.
  const smallConc = offer({ productId: 'det', brand: 'Ariel', price: 9, packQty: 1, packUses: 20, useKind: 'wash' }, 'cleaning');
  v = P.evaluatePromotion(big, { now: NOW, records: [big.rec, smallConc.rec], otherOffers: [smallConc], category: 'cleaning' });
  assert.ok(!v.flags.some((f) => f.code === 'larger-pack-worse'));

  const small = offer({ productId: 'det', brand: 'Ariel', price: 9, packQty: 1, packUses: 30, useKind: 'wash' }, 'cleaning');
  v = P.evaluatePromotion(big, { now: NOW, records: [big.rec, small.rec], otherOffers: [smallConc, small], category: 'cleaning' });
  const flag = v.flags.find((f) => f.code === 'larger-pack-worse');
  assert.ok(flag); assert.match(flag.text, /^A smaller pack is cheaper per wash \(/);
  assert.equal(v.verdict, 'not-a-deal');

  const otherVariant = offer({ productId: 'det', brand: 'Ariel', variant: 'Sensitive', price: 9, packQty: 1, packUses: 30, useKind: 'wash' }, 'cleaning');
  const oldSmall = offer({ productId: 'det', brand: 'Ariel', price: 9, packQty: 1, packUses: 30, useKind: 'wash', date: '2026-06-01' }, 'cleaning');
  v = P.evaluatePromotion(big, { now: NOW, records: [big.rec], otherOffers: [otherVariant, oldSmall], category: 'cleaning' });
  assert.ok(!v.flags.some((f) => f.code === 'larger-pack-worse'), 'another variant or an old price is no comparison');

  const multi = P.evaluatePromotion(offer({ price: 2, promo: { kind: 'multibuy', multiQty: 3, multiPrice: 5, expires: '2026-12-31' } }), { now: NOW, records: [], needBase: 1 });
  assert.equal(multi.flags.find((f) => f.code === 'requires-extra').minPacks, 3);
});

// ---------- B9: trends within one offer ----------
test('B9: a price trend compares one shop, brand, variant and pack with itself', () => {
  const z = (o) => rec(Object.assign({ sellerId: 'monoprix', brand: 'Zitouna Extra', price: 18 }, o));
  const recs = [z({ date: '2026-10-10' }), z({ date: '2026-11-10' }), z({ date: '2026-12-10' }), rec({ sellerId: 'souk', brand: 'Vrac', price: 12, date: '2026-12-20' })];
  let t = P.priceTrend(recs, NOW);
  close(t.pct, 0, 1e-9, 'cheaper oil at another shop is not a price fall');
  assert.deepEqual([t.sellerId, t.brand, t.points, t.key], ['monoprix', 'Zitouna Extra', 3, P.offerKey(recs[0])]);
  assert.deepEqual(BUD.priceMovers([{ id: 'oil', name: 'Olive oil' }], { oil: recs }, NOW, 5), []);

  recs.push(z({ price: 19.8, date: '2026-12-24' }));
  t = P.priceTrend(recs, NOW);
  close(t.pct, 0.1); close(t.last, 19.8); close(t.previous, 18); assert.equal(t.points, 4);
  assert.equal(P.priceTrend(recs, NOW, { key: P.offerKey(recs[3]) }), null, 'one point at the souk: no trend');
  // With two offers, the one with more points is reported.
  const souk = [12, 12.5, 13, 13.5, 14].map((price, i) => rec({ sellerId: 'souk', brand: 'Vrac', price, date: '2026-12-0' + (i + 1) }));
  t = P.priceTrend(recs.concat(souk), NOW);
  assert.equal(t.sellerId, 'souk'); assert.equal(t.points, 6);
});

// ---------- B7: buy now or wait ----------
test('B7: buy now when a genuine deal ends within two days; wait only with stock to wait and a price above that offer\'s usual', () => {
  const hist = [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.1, date: '2026-12-10' })];
  const deal = rec({ price: 4.2, date: '2026-12-24', promo: { kind: 'discount', refPrice: 5.2, expires: '2026-12-27' } });
  const od = P.toOffer(deal, NOW, 'pantry');
  const vd = P.evaluatePromotion(od, { now: NOW, records: hist.concat([deal]) });
  assert.equal(vd.verdict, 'genuine');
  const t = P.purchaseTiming({ now: NOW, offer: od, verdict: vd, records: hist.concat([deal]), stockLevel: 'none' });
  assert.deepEqual([t.advice, t.endDate, t.daysLeft], ['buy-now', '2026-12-27', 1]);
  close(t.pct, (5.1 - 4.2) / 5.1);
  const later = rec(Object.assign({}, deal, { id: 'later', promo: Object.assign({}, deal.promo, { expires: '2027-01-05' }) }));
  assert.equal(P.purchaseTiming({ now: NOW, offer: P.toOffer(later, NOW), verdict: vd, records: hist }), null, 'ends in 10 days');
  const noEnd = rec(Object.assign({}, deal, { id: 'noend', promo: Object.assign({}, deal.promo, { expires: null }) }));
  assert.equal(P.purchaseTiming({ now: NOW, offer: P.toOffer(noEnd, NOW), verdict: vd, records: hist }), null, 'an assumed end is not a deadline');

  const high = rec({ price: 5.9, date: '2026-12-24' });
  const oh = P.toOffer(high, NOW, 'pantry');
  const recs = hist.concat([high]);
  const at = (o) => P.purchaseTiming(Object.assign({ now: NOW, offer: oh, records: recs, stockLevel: 'some', coverageDays: 10 }, o));
  const w = at({});
  assert.equal(w.advice, 'wait'); close(w.usualUnit, 5.1); close(w.pct, 5.9 / 5.1 - 1); assert.equal(w.points, 3);
  assert.equal(at({ coverageDays: 5 }), null, 'runs out before the next trip');
  assert.equal(at({ coverageDays: 10, tripEvery: 12 }), null, 'trips are 12 days apart');
  assert.equal(at({ coverageDays: null }), null, 'unknown rate of use');
  assert.equal(at({ stockLevel: 'plenty', coverageDays: 30 }), null, '"Already at home" covers it');
  assert.equal(at({ stockLevel: 'low', coverageDays: 3 }), null);
  assert.equal(at({ paidUnit: 5.5 }), null, 'less than 10% above usual');
  const otherShops = [rec({ sellerId: 'aziza', price: 4.0, date: '2026-10-20' }), rec({ sellerId: 'aziza', price: 4.1, date: '2026-11-20' }), rec({ sellerId: 'aziza', price: 4.0, date: '2026-12-10' })];
  assert.equal(at({ records: otherShops.concat([high]) }), null, 'another shop\'s prices are not this offer\'s usual');
  assert.equal(at({ offer: P.toOffer(rec({ price: 5.9, source: 'estimate' }), NOW) }), null, 'never on an estimate');
});

test('B7: the plan says when to wait, from the stock at home and the usual price at that shop', () => {
  const s = snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry', consumptionPerWeek: 0.7 }],
    prices: [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.1, date: '2026-12-10' }), rec({ price: 5.9, date: '2026-12-24' })],
    inventory: [{ id: 'e1', productId: 'oil', name: 'Oil', qty: 1, unit: 'l', location: 'pantry', updatedAt: NOW.getTime() }],
    listItems: [item('i1', 'oil', 'Oil', 1, 'l')] });
  const plan = E.planList(s, 'L', { now: NOW });
  const tip = plan.tips.find((t) => t.type === 'timing');
  assert.ok(tip, 'about 10 days of oil at home and the price 16% above usual');
  assert.equal(tip.title, 'Price above usual: Oil');
  assert.match(tip.text, /^5\.900 DT\/L at Carrefour, usually 5\.100 DT\/L there \(\+16%\)\. You have .*1 L at home.*, about 10 days of use — wait for a later trip if you can\.$/);
  close(tip.saving, 0.8, 1e-6, 'money at stake: 0.800 DT above usual');

  // Trips every 2 weeks: 10 days of stock is not enough to wait.
  s.purchases = ['2026-10-31', '2026-11-14', '2026-11-28', '2026-12-12'].map((date, i) => ({ id: 'pu' + i, date, sellerId: 'carrefour', lines: [], total: 10 }));
  assert.ok(!E.planList(s, 'L', { now: NOW }).tips.some((t) => t.type === 'timing'));
});

test('B7: the plan says to buy a genuine deal that ends tomorrow', () => {
  const s = snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry' }],
    prices: [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.1, date: '2026-12-10' }),
      rec({ price: 4.2, date: '2026-12-24', promo: { kind: 'discount', refPrice: 5.2, expires: '2026-12-27' } })],
    listItems: [item('i1', 'oil', 'Oil', 2, 'l')] });
  const tip = E.planList(s, 'L', { now: NOW }).tips.find((t) => t.type === 'timing');
  assert.ok(tip);
  assert.equal(tip.title, 'Genuine deal ends 27 Dec: Oil');
  assert.equal(tip.text, '18% below what you usually pay, at Carrefour — buy it on this trip rather than later.');
  close(tip.saving, 1.8);
});

// ---------- B10: which shop is usually cheapest per category ----------
const PRODUCE = [['tom', 'Tomatoes', 1.2, 1.8], ['pot', 'Potatoes', 1.4, 2.0], ['oni', 'Onions', 1.0, 1.5], ['car', 'Carrots', 2.0, 1.6]];
function produceData() {
  const products = PRODUCE.map(([id, name]) => ({ id, name, category: 'produce' }));
  const prices = [];
  PRODUCE.forEach(([id, , souk, carrefour]) => {
    prices.push(rec({ productId: id, sellerId: 'souk', price: souk, packUnit: 'kg', loose: true, date: '2026-12-20' }));
    prices.push(rec({ productId: id, sellerId: 'carrefour', price: carrefour, packUnit: 'kg', loose: true, date: '2026-12-22' }));
  });
  return { products, prices };
}
const byProduct = (prices) => U.groupBy(prices, (r) => r.productId);

test('B10: the shop usually cheapest per category is learned from comparable current prices', () => {
  const { products, prices } = produceData();
  const stats = P.sellerCategoryStats(products, byProduct(prices), { now: NOW });
  assert.deepEqual(stats.produce.map((x) => [x.sellerId, x.products, x.wins]), [['souk', 4, 3], ['carrefour', 4, 1]]);
  close(stats.produce[0].medianRatio, 1); close(stats.produce[1].medianRatio, (1.5 / 1.0 + 2.0 / 1.4) / 2);
  assert.equal(P.usuallyCheapest(stats, 'produce').sellerId, 'souk');
  assert.equal(P.usuallyCheapest(stats, 'cleaning'), null);

  // Fewer than 3 products compared: no claim.
  assert.deepEqual(P.sellerCategoryStats(products.slice(0, 2), byProduct(prices), { now: NOW }), {});
  // Old prices, estimates and promotions say nothing about the usual price.
  const weak = prices.map((r) => (r.sellerId !== 'souk' ? r : r.productId === 'tom' ? Object.assign({}, r, { date: '2026-08-01' })
    : r.productId === 'pot' ? Object.assign({}, r, { source: 'estimate' }) : r.productId === 'oni' ? Object.assign({}, r, { promo: { kind: 'discount', refPrice: 1.5, expires: '2026-12-31' } }) : r));
  assert.equal(P.usuallyCheapest(P.sellerCategoryStats(products, byProduct(weak), { now: NOW }), 'produce'), null);
  // Only the offers the household would buy (opts.accept) are compared.
  const noSouk = P.sellerCategoryStats(products, byProduct(prices), { now: NOW, accept: (p, offers) => offers.filter((o) => o.sellerId !== 'souk') });
  assert.deepEqual(noSouk, {});
});

test('B10: an item with no price yet points to the shop usually cheapest for its category — never a price', () => {
  const { products, prices } = produceData();
  const s = snap({ products: products.concat([{ id: 'ora', name: 'Oranges', category: 'produce' }]), prices, listItems: [item('i1', 'ora', 'Oranges', 2, 'kg')] });
  const plan = E.planList(s, 'L', { now: NOW });
  assert.deepEqual(plan.unpriced, ['i1']);
  const tip = plan.tips.find((t) => t.type === 'where');
  assert.ok(tip);
  assert.equal(tip.title, 'Usually cheapest for ' + CAT.category('produce').label + ': Weekly souk');
  assert.equal(tip.text, 'Cheapest for 3 of the 4 products you priced there and at other shops. No price yet for Oranges — check it there.');
  assert.deepEqual([tip.itemId, tip.saving, tip.action.kind], ['i1', 0, 'price']);
  assert.equal(plan.total, 0, 'nothing priced, nothing invented');
  // Never pointed to a shop the item's own rules exclude.
  s.products = products.concat([{ id: 'ora', name: 'Oranges', category: 'produce', pref: { excludedSellers: ['souk'] } }]);
  assert.ok(!E.planList(s, 'L', { now: NOW }).tips.some((t) => t.type === 'where'));
});

// ---------- review round 2 (verified findings PR-1 … PR-11) ----------
test('PR-1: a bigger pack is compared per wash when both packs know their washes', () => {
  const det = (o) => offer(Object.assign({ productId: 'det', brand: 'Ariel', date: '2026-12-21' }, o), 'cleaning');
  const small = det({ price: 12, packQty: 1.5, packUses: 40, useKind: 'wash', date: '2026-12-22' });
  const dearerPerWash = det({ price: 21, packQty: 3, packUses: 60, useKind: 'wash' }); // 7.000 DT/L against 8.000, but 0.350 DT/wash against 0.300
  const conc = det({ price: 26, packQty: 3, packUses: 120, useKind: 'wash' }); // 8.667 DT/L, but 0.217 DT/wash
  assert.equal(BULK.bulkOpportunity(small, [small, dearerPerWash]), null);
  assert.equal(BULK.bulkOpportunity(small, [dearerPerWash, conc]).id, conc.id);
  const product = { id: 'det', name: 'Lessive', category: 'cleaning' };
  let v = BULK.bulkValue({ product, regular: small, bulk: dearerPerWash, perDay: 0.1, cashAvailable: 500, plannedCost: 12 });
  assert.equal(v.recommend, false); assert.deepEqual(v.reasons, ['The bigger pack is not cheaper per wash.']);
  v = BULK.bulkValue({ product, regular: small, bulk: conc, perDay: 0.1, cashAvailable: 500, plannedCost: 12 });
  assert.equal(v.recommend, true); close(v.saving, (0.3 - 26 / 120) * 120); close(v.pct, (0.3 - 26 / 120) / 0.3);
  assert.match(v.text, /^could save ≈ 10\.00 DT \(28% per wash\)/);
  // Washes known for one pack only: compared per litre, as before.
  const noWashes = det({ price: 21, packQty: 3 });
  assert.equal(BULK.bulkOpportunity(small, [noWashes]).id, noWashes.id);
  assert.match(BULK.bulkValue({ product, regular: small, bulk: noWashes, perDay: 0.1 }).text, /\(13% per litre\)/);

  const s = snap({ products: [{ id: 'det', name: 'Lessive Ariel', category: 'cleaning', consumptionPerWeek: 0.5 }], prices: [small.rec, dearerPerWash.rec],
    listItems: [item('i1', 'det', 'Lessive Ariel', 1, 'unit')] });
  assert.ok(!E.planList(s, 'L', { now: NOW }).tips.some((t) => t.type === 'bulk'), 'no "could save" on a pack dearer per wash');
  s.prices = [small.rec, conc.rec];
  const tip = E.planList(s, 'L', { now: NOW }).tips.find((t) => t.type === 'bulk');
  assert.ok(tip);
  assert.equal(tip.text, '3 L at Carrefour (Verified · 5 d ago): could save ≈ 10.00 DT (28% per wash), lasts about 6 weeks.');
});

test('PR-2/PR-3: card-deal and stock-up tips only use offers the plan can buy, and name another brand', () => {
  const hidden = (id) => SELLERS.map((x) => (x.id === id ? Object.assign({}, x, { disabled: true }) : x));
  const card = (o) => rec(Object.assign({ id: 'card', sellerId: 'aziza', price: 3.9, date: '2026-12-22', promo: { kind: 'conditional', refPrice: 5.0, met: false, condition: 'with Aziza card', expires: '2026-12-31' } }, o));
  const qualify = (st) => E.planList(st, 'L', { now: NOW }).tips.find((t) => t.title === 'Only if you qualify: Oil');
  // A shop hidden from plans: ticking "We qualify" would change nothing, so no tip.
  let s = snap({ sellers: hidden('aziza'), products: [{ id: 'oil', name: 'Oil', category: 'pantry' }],
    prices: [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.1, date: '2026-12-21' }), card()],
    listItems: [item('i1', 'oil', 'Oil', 10, 'l')] });
  assert.equal(qualify(s), undefined);
  s.sellers = SELLERS;
  assert.ok(qualify(s), 'shown again with the shop');
  // Preferred brand Zitouna, which has a price: the plan never buys the Safia card deal.
  const safia = [rec({ sellerId: 'aziza', brand: 'Safia', price: 5.0, date: '2026-10-20' }), rec({ sellerId: 'aziza', brand: 'Safia', price: 5.2, date: '2026-11-20' }), card({ brand: 'Safia' })];
  s = snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry', pref: { mode: 'preferred', preferredBrand: 'Zitouna' } }],
    prices: [rec({ brand: 'Zitouna', price: 4.8, date: '2026-12-22' })].concat(safia), listItems: [item('i1', 'oil', 'Oil', 10, 'l')] });
  assert.equal(qualify(s), undefined);
  // Any brand will do: the plan buys Zitouna, the deal is for Safia — "what you usually pay" is Safia's history, so it is named.
  s.products = [{ id: 'oil', name: 'Oil', category: 'pantry' }];
  assert.equal(qualify(s).text, '3.900 DT at Aziza with Aziza card — 24% below what you usually pay for Safia. The plan counts the regular 5.000 DT until you tick “We qualify” on this price.');

  const bulk = (st) => E.planList(st, 'L', { now: NOW }).tips.find((t) => t.type === 'bulk');
  const oil = (pref) => ({ id: 'oil', name: 'Olive oil', category: 'pantry', consumptionPerWeek: 0.5, pref });
  const prices = [rec({ brand: 'Zitouna', price: 18, date: '2026-12-22' }), rec({ brand: 'Vrac', price: 70, packQty: 5, date: '2026-12-22' })];
  s = snap({ products: [oil({ mode: 'preferred', preferredBrand: 'Zitouna' })], prices, listItems: [item('i1', 'oil', 'Olive oil', 1, 'l')] });
  assert.equal(bulk(s), undefined, 'the plan buys Zitouna only: no 5 L of another brand');
  s.products = [oil()];
  assert.equal(bulk(s).text, '5 L Vrac at Carrefour (Verified · 4 d ago): could save ≈ 20.00 DT (22% per litre), lasts about 10 weeks.', 'another brand is named');
  s = snap({ sellers: hidden('gros'), products: [oil()], prices: [rec({ price: 18, date: '2026-12-22' }), rec({ sellerId: 'gros', price: 70, packQty: 5, date: '2026-12-22' })],
    listItems: [item('i1', 'oil', 'Olive oil', 1, 'l')] });
  assert.equal(bulk(s), undefined, 'never at a shop hidden from plans');
});

test('PR-6: no "buy it on this trip" and no stock-up next to "Already at home"', () => {
  const hist = [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.1, date: '2026-12-10' })];
  const deal = rec({ price: 4.2, date: '2026-12-24', promo: { kind: 'discount', refPrice: 5.2, expires: '2026-12-27' } });
  const od = P.toOffer(deal, NOW, 'pantry'), vd = P.evaluatePromotion(od, { now: NOW, records: hist.concat([deal]) });
  const at = (stockLevel) => P.purchaseTiming({ now: NOW, offer: od, verdict: vd, records: hist.concat([deal]), stockLevel, coverageDays: 30 });
  assert.equal(at('plenty'), null, 'the stock tip says to skip it');
  assert.equal(at('some').advice, 'buy-now'); assert.equal(at('low').advice, 'buy-now'); assert.equal(at('none').advice, 'buy-now');

  const inv = (productId, qty) => [{ id: 'e1', productId, name: 'x', qty, unit: 'l', location: 'pantry', updatedAt: NOW.getTime() }];
  const oil = snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry', consumptionPerWeek: 0.7 }], prices: hist.concat([deal]), inventory: inv('oil', 6), listItems: [item('i1', 'oil', 'Oil', 2, 'l')] });
  assert.deepEqual(E.planList(oil, 'L', { now: NOW }).tips.map((t) => t.title), ['Already at home: Oil']);
  oil.inventory = [];
  assert.ok(E.planList(oil, 'L', { now: NOW }).tips.some((t) => t.title === 'Genuine deal ends 27 Dec: Oil'), 'nothing at home: buy it now');

  const jav = snap({ products: [{ id: 'jav', name: 'Javel', category: 'cleaning', consumptionPerWeek: 0.5 }],
    prices: [rec({ productId: 'jav', price: 1.8, date: '2026-12-22' }), rec({ productId: 'jav', price: 6, packQty: 5, date: '2026-12-22' })], inventory: inv('jav', 4), listItems: [item('i1', 'jav', 'Javel', 1, 'l')] });
  assert.deepEqual(E.planList(jav, 'L', { now: NOW }).tips.map((t) => t.title), ['Already at home: Javel']);
  jav.inventory = [];
  assert.ok(E.planList(jav, 'L', { now: NOW }).tips.some((t) => t.type === 'bulk'), 'nothing at home: the 5 L is still advised');
});

test('PR-7: a multi-buy needed in washes still says "Requires buying N"', () => {
  const det = (o) => rec(Object.assign({ productId: 'det', brand: 'Ariel', price: 13, packQty: 1.5, packUses: 40, useKind: 'wash' }, o));
  const recs = [det({ date: '2026-10-20' }), det({ price: 13.5, date: '2026-11-20' }), det({ date: '2026-12-22', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 30, expires: '2026-12-31' } })];
  const o = P.toOffer(recs[2], NOW, 'cleaning');
  const extra = (need) => P.evaluatePromotion(o, { now: NOW, records: recs, need, category: 'cleaning' }).flags.find((f) => f.code === 'requires-extra');
  assert.equal(extra({ qty: 40, base: 'wash', count: 1 }).text, 'Requires buying 3 (you need 1). Extra: 3 L.', '40 washes are one 40-wash pack');
  assert.equal(extra({ qty: 80, base: 'wash', count: 2 }).minPacks, 3);
  assert.equal(extra({ qty: 120, base: 'wash', count: 3 }), undefined, 'three packs needed: nothing extra');
  assert.equal(extra({ qty: 3, base: 'l', count: null }).text, 'Requires buying 3 (you need 2). Extra: 1.5 L.');
  assert.equal(extra({ qty: 2, base: 'pack', count: 2 }).text, 'Requires buying 3 (you need 2). Extra: 1.5 L.', 'a count of packs');
  assert.equal(P.evaluatePromotion(o, { now: NOW, records: recs, needBase: 1.5 }).flags.find((f) => f.code === 'requires-extra').text, 'Requires buying 3 (you need 1). Extra: 3 L.', 'needBase still works');

  const plan = E.planList(snap({ products: [{ id: 'det', name: 'Lessive Ariel', category: 'cleaning' }], prices: recs, listItems: [item('i1', 'det', 'Lessive Ariel', 1, 'unit')] }), 'L', { now: NOW });
  const l = plan.stops.find((st) => st.lines.length).lines[0];
  assert.equal(l.need.base, 'wash');
  assert.equal(l.promoVerdict.flags.find((f) => f.code === 'requires-extra').minPacks, 3, 'the plan line keeps the flag');
});

test('PR-10/PR-11: promotion tips of one item carry their own code; the month summary is computed once per plan', () => {
  const s = snap({ products: [{ id: 'oil', name: 'Oil', category: 'pantry' }],
    prices: [rec({ price: 5.0, date: '2026-10-20' }), rec({ price: 5.2, date: '2026-11-20' }), rec({ price: 5.5, date: '2026-12-22', promo: { kind: 'discount', refPrice: 6.0, expires: '2026-12-31' } }),
      rec({ id: 'card', sellerId: 'aziza', price: 3.9, date: '2026-12-22', promo: { kind: 'conditional', refPrice: 5.8, met: false, condition: 'with Aziza card', expires: '2026-12-31' } })],
    listItems: [item('i1', 'oil', 'Oil', 10, 'l')] });
  const promos = E.planList(s, 'L', { now: NOW }).tips.filter((t) => t.type === 'promo');
  assert.deepEqual(promos.map((t) => [t.title, t.code]).sort(), [['Not a real deal: Oil', undefined], ['Only if you qualify: Oil', 'qualify']]);

  const products = [], prices = [], listItems = [];
  for (let i = 0; i < 6; i++) {
    products.push({ id: 'p' + i, name: 'P' + i, category: 'pantry', consumptionPerWeek: 0.5 });
    prices.push(rec({ productId: 'p' + i, price: 18, date: '2026-12-22' }), rec({ productId: 'p' + i, price: 70, packQty: 5, date: '2026-12-22' }));
    listItems.push(item('i' + i, 'p' + i, 'P' + i, 1, 'l'));
  }
  const orig = BUD.monthSummary;
  let calls = 0, plan;
  BUD.monthSummary = function (c) { calls++; return orig(c); };
  try { plan = E.planList(snap({ products, prices, listItems }), 'L', { now: NOW }); } finally { BUD.monthSummary = orig; }
  assert.equal(plan.tips.filter((t) => t.type === 'bulk').length, 6);
  assert.ok(calls <= 2, 'monthSummary calls: ' + calls);
});

// ---------- UI harness: store + actions + views + sheets on an in-memory database ----------
let ui = null;
function loadUi() {
  if (ui) return ui;
  const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
  const done = () => Promise.resolve();
  TS.db = { mode: () => 'indexeddb', open: done, loadAll: () => Promise.resolve([]), writeBatch: done, putBlob: done, getBlob: () => Promise.resolve(null), deleteBlob: done, clearAll: done, persist: () => Promise.resolve(false) };
  require(path.join(base, 'data/store.js'));
  require(path.join(base, 'app/actions.js'));
  const h = { click: {}, submit: {}, change: {}, sheet: null, toasts: [], els: {} };
  globalThis.document = { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  TS.ui = {
    icon: (n) => '<svg data-icon="' + n + '"></svg>', esc: U.esc, $: (id) => h.els[id] || (h.els[id] = { id, innerHTML: '', textContent: '', hidden: false }),
    onClick: (n, fn) => { h.click[n] = fn; }, onSubmit: (n, fn) => { h.submit[n] = fn; }, onChange: (n, fn) => { h.change[n] = fn; },
    openSheet: (title, html, opts) => { h.sheet = { title, html: opts && opts.render ? opts.render() : html, opts: opts || {} }; },
    closeSheet: () => { h.sheet = null; }, sheetOpen: () => false, sheetKey: () => null, refreshSheet: () => {}, hydrate: () => {},
    toast: (text, label, fn) => { h.toasts.push({ text, label, fn }); }, formData: (f) => Object.assign({}, f.data), confirm: () => true,
    native: {}, initials: (x) => String(x || '?').slice(0, 1), pickFile: () => Promise.resolve(null), openViewer: () => {}
  };
  require(path.join(base, 'ui/views.js'));
  require(path.join(base, 'ui/sheets.js'));
  const S = TS.store;
  const day = (n) => U.isoDate(U.addDays(new Date(), n));
  S.put('household', { id: 'main', budget: { monthly: 750 }, adults: 2, transport: HH.transport });
  SELLERS.forEach((x) => S.put('sellers', Object.assign({}, x)));
  S.put('products', { id: 'oil', name: 'Olive oil', category: 'pantry' });
  S.put('products', { id: 'cro', name: 'Croquettes', category: 'cat', subtype: 'dry' });
  [[5.0, -60], [5.2, -40], [5.1, -5]].forEach(([price, d], i) => S.put('prices', { id: 'h' + i, productId: 'oil', sellerId: 'carrefour', brand: 'Safia', variant: '', price, packQty: 1, packUnit: 'l', date: day(d), source: 'verified', by: 'me', createdAt: 1 + i }));
  S.put('prices', { id: 'card', productId: 'oil', sellerId: 'aziza', brand: 'Safia', variant: 'Extra vierge', price: 3.9, packQty: 1, packUnit: 'l', loose: false, date: day(-3), source: 'receipt',
    promo: { kind: 'conditional', refPrice: 5, condition: 'with Aziza card', expires: day(5), met: false }, quality: 2, ingredients: '', note: 'top shelf', by: 'partner', createdAt: 10 });
  S.put('prices', { id: 'c1', productId: 'cro', sellerId: 'carrefour', brand: 'Whiskas', price: 21, packQty: 2, packUnit: 'kg', date: day(-40), source: 'verified', quality: 2, createdAt: 20 });
  S.put('prices', { id: 'c2', productId: 'cro', sellerId: 'aziza', brand: 'Friskies', price: 25, packQty: 2, packUnit: 'kg', date: day(-20), source: 'verified', quality: 3, createdAt: 21 });
  S.put('prices', { id: 'c3', productId: 'cro', sellerId: 'carrefour', brand: 'Whiskas', price: 22, packQty: 2, packUnit: 'kg', date: day(-2), source: 'verified', quality: null, createdAt: 22 });
  S.put('lists', { id: 'L', name: 'Home', position: 0 });
  S.put('listItems', { id: 'i1', listId: 'L', productId: 'oil', name: 'Olive oil', qty: 10, unit: 'l', position: 0 });
  S.setMeta('activeListId', 'L');
  ui = Object.assign(h, { S, A: TS.actions, day });
  return ui;
}
const el = (attrs) => ({ getAttribute: (k) => (k in attrs ? attrs[k] : null) });
/** The price form as the user would submit it untouched: inputs, checkboxes and selected options. */
function formOf(html) {
  const unesc = (x) => x.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const form = /<form data-form="price-add"[\s\S]*?<\/form>/.exec(html)[0];
  const data = {}, attrs = {};
  form.replace(/<input class="input" name="([^"]+)" value="([^"]*)"/g, (m, n, v) => { data[n] = unesc(v).trim(); });
  form.replace(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g, (m, n, v) => { data[n] = unesc(v).trim(); });
  form.replace(/<input type="checkbox" name="([^"]+)"( checked)?>/g, (m, n, c) => { data[n] = !!c; });
  form.replace(/<select class="input" name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g, (m, n, opts) => {
    const sel = /<option value="([^"]*)" selected>/.exec(opts) || /<option value="([^"]*)"/.exec(opts);
    data[n] = sel ? unesc(sel[1]) : '';
  });
  /<form ([^>]*)>/.exec(form)[1].replace(/([a-z-]+)="([^"]*)"/g, (m, k, v) => { attrs[k] = unesc(v); });
  return { html: form, data, attrs, getAttribute: (k) => (k in attrs ? attrs[k] : null) };
}

test('F5: a recorded price can be corrected in place from Price history, and the change undone', () => {
  const { click, submit, S, toasts } = loadUi();
  assert.equal(typeof click['price-edit'], 'function'); assert.equal(typeof click['price-delete'], 'function');
  click['open-product'](el({ 'data-id': 'oil' }));
  assert.match(ui.sheet.html, /data-action="price-edit" data-id="card" aria-label="Edit this price"/);
  assert.match(ui.sheet.html, /data-action="price-delete" data-id="card"/);

  click['price-edit'](el({ 'data-id': 'card' }));
  assert.equal(ui.sheet.title, 'Edit price · Olive oil');
  assert.equal(ui.sheet.opts.key, 'price:oil:card');
  const f = formOf(ui.sheet.html);
  assert.equal(f.attrs['data-rec'], 'card');
  assert.deepEqual([f.data.sellerId, f.data.price, f.data.brand, f.data.variant, f.data.packQty, f.data.packUnit, f.data.loose, f.data.source, f.data.date],
    ['aziza', '3.9', 'Safia', 'Extra vierge', '1', 'l', false, 'receipt', ui.day(-3)]);
  assert.deepEqual([f.data.promoKind, f.data.refPrice, f.data.condition, f.data.expires, f.data.promoMet, f.data.quality, f.data.note],
    ['conditional', '5', 'with Aziza card', ui.day(5), false, '2', 'top shelf']);
  assert.match(f.html, /<div class="promo-box" data-kinds="conditional">/, 'the condition box is open');
  assert.match(f.html, /<div class="promo-box grid2" data-kinds="multibuy" hidden>/);
  assert.match(f.html, />Save changes<\/button>/);

  const count = S.all('prices').length;
  f.data.price = '4.1'; f.data.promoMet = true;
  submit['price-add'](f);
  const r = S.get('prices', 'card');
  assert.equal(S.all('prices').length, count, 'the same record, not a new one');
  assert.deepEqual([r.price, r.sellerId, r.source, r.date, r.by, r.createdAt, r.quality, r.note, r.promo.kind, r.promo.refPrice, r.promo.met, r.promo.expires],
    [4.1, 'aziza', 'receipt', ui.day(-3), 'partner', 10, 2, 'top shelf', 'conditional', 5, true, ui.day(5)]);
  assert.ok(r.editedAt > 0); assert.equal(r.editedBy, 'me');
  const t = toasts[toasts.length - 1];
  assert.match(t.text, /^Price updated/); assert.equal(t.label, 'Undo');

  click['open-product'](el({ 'data-id': 'oil' }));
  assert.match(ui.sheet.html, /<span class="chip green">we qualify<\/span>/);
  assert.match(ui.sheet.html, /<span class="chip">edited<\/span>/);
  assert.match(ui.sheet.html, new RegExp('<span class="chip">ends ' + P.dayLabel(ui.day(5)) + '</span>'));

  t.fn();
  const back = S.get('prices', 'card');
  assert.deepEqual([back.price, back.promo.met, back.editedAt], [3.9, false, undefined]);

  click['price-edit'](el({ 'data-id': 'gone' }));
  assert.equal(toasts[toasts.length - 1].text, 'This price no longer exists');
});

test('F5/B8: a new card price needs the regular price or "We qualify"; offer rows say the card price is not counted', () => {
  const { click, submit, S, toasts } = loadUi();
  click['add-price'](el({ 'data-pid': 'oil' }));
  assert.equal(ui.sheet.title, 'Price · Olive oil');
  const f = formOf(ui.sheet.html);
  assert.equal(f.attrs['data-rec'], undefined);
  assert.match(ui.sheet.html, /Blank = treated as ended 14 days after the date seen\./);
  const count = S.all('prices').length;
  Object.assign(f.data, { price: '3.8', promoKind: 'conditional', condition: 'with Aziza card', refPrice: '', promoMet: false });
  submit['price-add'](f);
  assert.equal(toasts[toasts.length - 1].text, 'Enter the regular price on the tag, or tick “We qualify”');
  assert.equal(S.all('prices').length, count);
  f.data.refPrice = '5';
  submit['price-add'](f);
  assert.equal(S.all('prices').length, count + 1);
  assert.match(toasts[toasts.length - 1].text, / · plan uses the regular price$/);
  const added = S.all('prices').filter((r) => r.productId === 'oil').sort((a, b) => b.createdAt - a.createdAt)[0];
  assert.deepEqual([added.price, added.promo.kind, added.promo.met, added.promo.refPrice], [3.8, 'conditional', false, 5]);
  S.remove('prices', added.id);

  click['open-product'](el({ 'data-id': 'oil' }));
  assert.match(ui.sheet.html, /<span class="chip warn">card price not counted<\/span>/);
  assert.match(ui.sheet.html, /With Aziza card: 3\.900 DT — not counted until you tick “We qualify” on that price\./);
});

test('B8/F5: the plan tip for an unconfirmed card deal opens that price for review', () => {
  const { click, S } = loadUi();
  TS.views.renderCart();
  const html = ui.els['view-cart'].innerHTML;
  assert.match(html, /<b>Only if you qualify: Olive oil<\/b>/);
  assert.match(html, /data-action="price-edit" data-id="card">Review price<\/button>/);
  click['price-edit'](el({ 'data-id': 'card' }));
  assert.equal(ui.sheet.title, 'Edit price · Olive oil');
  assert.ok(S.get('prices', 'card'));
});

test('D3: essential cat food asks for its quality up front, starting from the last rating of the same brand', () => {
  const { click } = loadUi();
  click['add-price'](el({ 'data-pid': 'cro' }));
  const html = ui.sheet.html, f = formOf(html);
  const q = html.indexOf('name="quality"'), details = html.indexOf('<details class="more"><summary>Ingredients, note</summary>');
  assert.ok(q > 0 && details > 0 && q < details, 'Quality is outside the collapsed section');
  assert.equal(f.data.brand, 'Whiskas', 'the latest record');
  assert.equal(f.data.quality, '2', 'from the last rated Whiskas record, not the Friskies one');
  assert.match(html, /Cat food is planned only at Standard or better — rate it so it is not left out\./);

  click['add-price'](el({ 'data-pid': 'oil' }));
  const h2 = ui.sheet.html;
  assert.ok(h2.indexOf('<details class="more"><summary>Quality, ingredients, note</summary>') < h2.indexOf('name="quality"'), 'other products keep it in the details');
});

test('PR-4: a cat-food quality pre-filled for one brand is never saved for another brand typed instead', () => {
  const { click, submit, change, S } = loadUi();
  const open = () => { click['add-price'](el({ 'data-pid': 'cro' })); return formOf(ui.sheet.html); };
  const f = open();
  assert.deepEqual([f.data.brand, f.data.quality, f.data.brand0, f.data.quality0], ['Whiskas', '2', 'Whiskas', '2']);
  assert.match(f.html, /name="brand" value="Whiskas" list="dl-brands" data-change="price-brand">/);
  const save = (o) => {
    const g = open();
    Object.assign(g.data, { price: '15', sellerId: 'aziza' }, o);
    submit['price-add'](g);
    const r = S.all('prices').filter((x) => x.productId === 'cro').sort((a, b) => b.createdAt - a.createdAt)[0];
    S.remove('prices', r.id);
    return r;
  };
  assert.equal(save({ brand: 'Felix' }).quality, null, 'a brand never rated stays not rated');
  assert.equal(save({ brand: 'friskies' }).quality, 3, 'that brand\'s own last rating');
  assert.equal(save({ brand: 'Felix', quality: '3' }).quality, 3, 'a quality picked by hand is kept');
  assert.equal(save({}).quality, 2, 'the same brand keeps its rating');
  // In the form, the pre-filled quality follows the brand typed, until a quality is picked by hand.
  assert.equal(typeof change['price-brand'], 'function');
  const form = { getAttribute: (k) => (k === 'data-id' ? 'cro' : null), elements: { quality: { value: '2' }, brand0: { value: 'Whiskas' }, quality0: { value: '2' } } };
  change['price-brand']({ value: 'Friskies', form });
  assert.deepEqual([form.elements.quality.value, form.elements.brand0.value, form.elements.quality0.value], ['3', 'Friskies', '3']);
  change['price-brand']({ value: 'Felix', form });
  assert.deepEqual([form.elements.quality.value, form.elements.brand0.value], ['', 'Felix']);
  form.elements.quality.value = '1';
  change['price-brand']({ value: 'Whiskas', form });
  assert.equal(form.elements.quality.value, '1', 'picked by hand');
  // Correcting a recorded price keeps that record's own quality: no pre-fill to follow.
  click['price-edit'](el({ 'data-id': 'c1' }));
  assert.ok(!/name="brand0"|data-change="price-brand"/.test(ui.sheet.html));
});

test('PR-5/PR-8: the verdict when a price is saved weighs packs in every unit and judges a promotion as on the day it was seen', () => {
  const { click, submit, S, A, toasts, day } = loadUi();
  S.put('products', { id: 'det', name: 'Lessive', category: 'cleaning' });
  const R = (o) => S.put('prices', Object.assign({ productId: 'det', source: 'verified', date: day(-2), createdAt: Date.now() }, o));
  R({ sellerId: 'aziza', brand: 'Omo', price: 15, packQty: 2, packUnit: 'l' });
  R({ sellerId: 'carrefour', brand: 'Persil', price: 25, packQty: 3, packUnit: 'l' });
  R({ sellerId: 'souk', brand: 'Dixan', price: 11, packQty: 1.5, packUnit: 'l' });
  R({ sellerId: 'carrefour', brand: 'Ariel', price: 10, packQty: 2, packUnit: 'kg' });
  // Most packs are in litres, so the ranking leaves the 2 kg Ariel in "another unit" — it is still the same product, cheaper per kg.
  const res = A.addPrice('det', { sellerId: 'carrefour', brand: 'Ariel', price: 30, packQty: 5, packUnit: 'kg', date: day(0), promo: { kind: 'discount', refPrice: 36, expires: day(5) } });
  assert.equal(res.verdict.label, 'Not a real deal');
  assert.equal(res.verdict.flags.find((x) => x.code === 'larger-pack-worse').text, 'A smaller pack is cheaper per unit (5.000 DT/kg).');
  assert.equal(A.updatePrice(res.record.id, Object.assign({}, res.record, { price: 29 })).verdict.label, 'Not a real deal');

  // A reduced price from a receipt three weeks old, without an end date: judged as on that day, not on the regular price since.
  S.put('products', { id: 'saf', name: 'Huile Safia', category: 'pantry' });
  [[5.0, -80], [5.2, -50]].forEach(([price, d], i) => S.put('prices', { id: 'sh' + i, productId: 'saf', sellerId: 'carrefour', brand: 'Safia', price, packQty: 1, packUnit: 'l', date: day(d), source: 'verified', createdAt: i + 1 }));
  const promo = { kind: 'discount', refPrice: 6 };
  const recent = A.addPrice('saf', { sellerId: 'carrefour', brand: 'Safia', price: 4.5, packQty: 1, packUnit: 'l', source: 'receipt', date: day(-3), promo });
  const old = A.addPrice('saf', { sellerId: 'carrefour', brand: 'Safia', price: 4.5, packQty: 1, packUnit: 'l', source: 'receipt', date: day(-20), promo });
  assert.deepEqual([recent.verdict.label, old.verdict.label], ['Genuine deal · 12% below usual', 'Genuine deal · 12% below usual']);
  S.remove('prices', recent.record.id); S.remove('prices', old.record.id);
  // The toast also says the plan now counts the regular price for it.
  click['add-price'](el({ 'data-pid': 'saf' }));
  const f = formOf(ui.sheet.html);
  Object.assign(f.data, { price: '4.5', date: day(-20), promoKind: 'discount', refPrice: '6', expires: '' });
  submit['price-add'](f);
  assert.equal(toasts[toasts.length - 1].text, 'Genuine deal · 12% below usual · plan uses the regular price');
  S.all('prices').filter((r) => r.productId === 'saf' && r.promo).forEach((r) => S.remove('prices', r.id));
});

test('PR-9: the price-trend notice names the shop and brand, and says nothing about a stable price', () => {
  const { click, S, day } = loadUi();
  S.put('products', { id: 'zit', name: 'Huile Zitouna', category: 'pantry' });
  [-70, -40, -10].forEach((d, i) => S.put('prices', { id: 'z' + i, productId: 'zit', sellerId: 'carrefour', brand: 'Zitouna', price: 18, packQty: 1, packUnit: 'l', date: day(d), source: 'verified', createdAt: i + 1 }));
  S.put('prices', { id: 'zv', productId: 'zit', sellerId: 'souk', brand: 'Vrac', price: 12, packQty: 1, packUnit: 'l', date: day(-2), source: 'verified', createdAt: 9 });
  const notice = () => { click['open-product'](el({ 'data-id': 'zit' })); const m = /<div class="notice">Regular price[^<]*<\/div>/.exec(ui.sheet.html); return m && m[0]; };
  assert.equal(notice(), null, 'no "down 0%"');
  S.put('prices', { id: 'z3', productId: 'zit', sellerId: 'carrefour', brand: 'Zitouna', price: 19.5, packQty: 1, packUnit: 'l', date: day(-1), source: 'verified', createdAt: 10 });
  assert.equal(notice(), '<div class="notice">Regular price up 8% at Carrefour (Zitouna), 4 prices (now 19.500 DT/L).</div>');
});

test('PR-10: hiding one promotion tip of an item keeps its other promotion tips', () => {
  const { click, S, day } = loadUi();
  S.put('products', { id: 'veg', name: 'Vegetable oil', category: 'pantry' });
  [[5.0, -60], [5.2, -30]].forEach(([price, d], i) => S.put('prices', { id: 'vg' + i, productId: 'veg', sellerId: 'carrefour', brand: 'Lesieur', price, packQty: 1, packUnit: 'l', date: day(d), source: 'verified', createdAt: i + 1 }));
  S.put('prices', { id: 'vg2', productId: 'veg', sellerId: 'carrefour', brand: 'Lesieur', price: 5.5, packQty: 1, packUnit: 'l', date: day(-2), source: 'verified', promo: { kind: 'discount', refPrice: 6, expires: day(5) }, createdAt: 3 });
  S.put('prices', { id: 'vg3', productId: 'veg', sellerId: 'aziza', brand: 'Lesieur', price: 3.9, packQty: 1, packUnit: 'l', date: day(-2), source: 'verified', promo: { kind: 'conditional', refPrice: 5.8, condition: 'with Aziza card', expires: day(5), met: false }, createdAt: 4 });
  S.put('listItems', { id: 'iv', listId: 'L', productId: 'veg', name: 'Vegetable oil', qty: 10, unit: 'l', position: 1 });
  const keyOf = (html, title) => { const m = new RegExp('<b>' + title + '</b>[\\s\\S]*?data-action="tip-hide" data-key="([^"]+)"').exec(html); return m && m[1]; };
  TS.views.renderCart();
  let html = ui.els['view-cart'].innerHTML;
  const k1 = keyOf(html, 'Not a real deal: Vegetable oil'), k2 = keyOf(html, 'Only if you qualify: Vegetable oil');
  assert.ok(k1 && k2 && k1 !== k2, k1 + ' / ' + k2);
  click['tip-hide'](el({ 'data-key': k1 }));
  TS.views.renderCart();
  html = ui.els['view-cart'].innerHTML;
  assert.ok(!html.includes('<b>Not a real deal: Vegetable oil</b>'));
  assert.ok(html.includes('<b>Only if you qualify: Vegetable oil</b>'), 'the other promotion tip is still shown');
  S.remove('listItems', 'iv');
});

test('Request 2: a price that gives a product its brand starts a photo search on this phone', () => {
  const { S, A } = loadUi();
  const calls = [], had = TS.images;
  TS.images = { autoSuggest: (p) => { calls.push([p.id, p.brand]); return Promise.resolve(null); } };
  try {
    S.put('products', { id: 'har', name: 'Harissa', category: 'pantry', brand: '' });
    A.addPrice('har', { sellerId: 'carrefour', brand: ' Sicam ', price: 2.1, packQty: 380, packUnit: 'g' });
    assert.deepEqual(calls, [['har', 'Sicam']]);
    assert.equal(S.get('products', 'har').brand, 'Sicam');
    A.addPrice('har', { sellerId: 'aziza', brand: 'Dari', price: 2.0, packQty: 380, packUnit: 'g' });
    assert.equal(calls.length, 1, 'the product keeps its brand: no new search');
    S.put('products', { id: 'tom', name: 'Tomato paste', category: 'pantry', brand: '' });
    const r = A.addPrice('tom', { sellerId: 'carrefour', brand: '', price: 2.1, packQty: 400, packUnit: 'g' });
    assert.equal(calls.length, 1, 'no brand, no search');
    A.updatePrice(r.record.id, Object.assign({}, r.record, { brand: 'Sicam' }));
    assert.deepEqual(calls[1], ['tom', 'Sicam'], 'a corrected price that gives the brand');
    assert.equal(S.get('products', 'tom').brand, 'Sicam');
  } finally { TS.images = had; }
});
