// Optimiser and preferences tests — run with:  node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const { prices: P, prefs, optimizer: OPT, engine: E } = TS;

const NOW = new Date(2026, 11, 26); // 26 Dec 2026
const close = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'q' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const offer = (o, category) => P.toOffer(rec(o), NOW, category);
const SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true },
  { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2, zone: 'A' },
  { id: 'mg', name: 'MG', type: 'supermarket', distanceKm: 2 },
  { id: 'monoprix', name: 'Monoprix', type: 'supermarket', distanceKm: 2 },
  { id: 'souk', name: 'Weekly souk', type: 'souk', distanceKm: 3 },
  { id: 'farsouk', name: 'Far souk', type: 'souk', distanceKm: 10 },
  { id: 'droguerie', name: 'Droguerie', type: 'droguerie', distanceKm: 1 }
];
const BYID = Object.fromEntries(SELLERS.map((s) => [s.id, s]));
const TRANSPORT = { costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 3 };
function snap(products, prices, items, extra) {
  return Object.assign({
    household: { budget: { monthly: 750 }, adults: 2, transport: TRANSPORT, convenientSellerId: 'carrefour' }, sellers: SELLERS, products, prices,
    listItems: items.map((i) => Object.assign({ listId: 'L' }, i)), lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: []
  }, extra || {});
}
const planOf = (products, prices, items, extra) => E.planList(snap(products, prices, items, extra), 'L', { now: NOW });
const linesOf = (plan) => plan.stops.flatMap((s) => s.lines.map((l) => Object.assign({ sellerId: s.sellerId }, l)));
const lineOf = (plan, id) => linesOf(plan).find((l) => l.itemId === id);

// ---------- B2: equivalent quantities only ----------
test('B2: a price per unit is never ranked against prices per kg, and gives no swap', () => {
  const products = [{ id: 'mae', name: 'Maestro Dark', category: 'pantry', brand: 'Maestro', packQty: 0.09, packUnit: 'kg', pref: { mode: 'preferred', preferredBrand: 'Maestro' } }];
  const prices = [rec({ productId: 'mae', brand: 'Maestro', price: 5.9, packQty: 90, packUnit: 'g' }), rec({ productId: 'mae', sellerId: 'aziza', brand: 'Maestro', price: 6.1, packQty: 90, packUnit: 'g' }),
    rec({ productId: 'mae', sellerId: 'mg', brand: 'Other', price: 4.5, packQty: 1, packUnit: 'unit', date: '2026-12-22' })];
  const items = [{ id: 'i1', productId: 'mae', name: 'Maestro', qty: 4, unit: 'unit' }];
  const plan = planOf(products, prices, items);
  assert.deepEqual(plan.tips.filter((t) => t.type === 'swap'), [], 'no "93% cheaper" swap from DT/unit against DT/kg');
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'carrefour'); close(l.cost, 23.6);
  const ins = E.productInsight(snap(products, prices, items), 'mae', items[0], NOW);
  assert.equal(ins.base, 'kg');
  assert.deepEqual(ins.accepted.map((r) => r.seller.id), ['carrefour', 'aziza'], 'the unit price is not ranked first');
  const other = ins.rejected.find((r) => r.offer.brand === 'Other');
  assert.deepEqual(other.reasons, [prefs.OTHER_UNIT]);
  assert.equal(ins.substitution, null);
});

test('B2: two v2 per-pack prices and one 1 L shelf price — the measured price is not the one left out', () => {
  const products = [{ id: 'hu', name: 'Huile', category: 'pantry' }];
  const prices = [rec({ productId: 'hu', sellerId: 'aziza', price: 5.0, packQty: 1, packUnit: 'pack', source: 'user', date: '2026-12-10' }),
    rec({ productId: 'hu', sellerId: 'mg', price: 5.5, packQty: 1, packUnit: 'pack', source: 'user', date: '2026-12-10' }),
    rec({ productId: 'hu', sellerId: 'carrefour', price: 6.0, packQty: 1, packUnit: 'l', date: '2026-12-24' })];
  // "2 L": compared per L — the v2 packs cannot price litres
  let items = [{ id: 'i1', productId: 'hu', name: 'Huile', qty: 2, unit: 'l' }];
  let plan = planOf(products, prices, items);
  assert.equal(lineOf(plan, 'i1').sellerId, 'carrefour'); close(lineOf(plan, 'i1').cost, 12);
  const ins = E.productInsight(snap(products, prices, items), 'hu', items[0], NOW);
  assert.equal(ins.base, 'l', 'ranked in the need unit, not the majority "pack"');
  assert.deepEqual(ins.accepted.map((r) => r.seller.id), ['carrefour']);
  assert.deepEqual(ins.rejected.map((r) => r.reasons[0]), [prefs.OTHER_UNIT, prefs.OTHER_UNIT]);
  // "2" bottles: converted through the 1 L price; the packs of unknown size are left out of the comparison
  items = [{ id: 'i1', productId: 'hu', name: 'Huile', qty: 2, unit: 'unit' }];
  plan = planOf(products, prices, items);
  assert.deepEqual(plan.rows.i1.need, { qty: 2, base: 'l', count: 2, assumed: true });
  assert.deepEqual(Object.keys(plan.rows.i1.bySeller), ['carrefour']);
  // With the product's usual pack size set (1 L), the v2 packs count as one usual pack (assumed) and compete
  const sized = [{ id: 'hu', name: 'Huile', category: 'pantry', packQty: 1, packUnit: 'l' }];
  plan = planOf(sized, prices, items);
  const az = plan.rows.i1.bySeller.aziza;
  assert.ok(az && az.comparable && az.sizeAssumed); close(az.cost, 10); close(az.bought, 2, 1e-9, 'bought stays in the offer’s own packs');
  assert.deepEqual(E.productInsight(snap(sized, prices, items), 'hu', items[0], NOW).accepted.map((r) => r.seller.id), ['aziza', 'mg', 'carrefour']);
});

// ---------- C2: like-for-like candidates and savings ----------
test('C2: a fresh verified 4.5 L price beats an old per-pack estimate at the same shop', () => {
  const products = [{ id: 'jav', name: 'Eau de Javel (3–4.5 L jug)', category: 'cleaning', packQty: 1, packUnit: 'pack' }];
  const prices = ['carrefour', 'aziza', 'mg', 'monoprix'].map((s, k) => rec({ productId: 'jav', sellerId: s, price: [4.59, 4.8, 5.2, 5.5][k], packQty: 1, packUnit: 'pack', date: '2026-12-01', source: 'estimate' }))
    .concat([rec({ productId: 'jav', sellerId: 'carrefour', price: 6.9, packQty: 4.5, packUnit: 'l', date: '2026-12-26' })]);
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'jav', name: 'Javel', qty: 2, unit: 'pack' }]);
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'carrefour'); close(l.cost, 13.8); assert.equal(l.status.kind, 'verified'); assert.equal(l.comparable, true);
  close(plan.total, 14.8);
});

test('C2: a pack of unknown size is not compared with a 4.5 L jug, and makes no saving', () => {
  const products = [{ id: 'jav', name: 'Eau de Javel', category: 'cleaning' }];
  const prices = [rec({ productId: 'jav', price: 6, packQty: 4.5, packUnit: 'l', date: '2026-12-20' }), rec({ productId: 'jav', sellerId: 'droguerie', price: 1.2, packQty: 1, packUnit: 'pack', date: '2026-12-22' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'jav', name: 'Javel', qty: 3, unit: 'pack' }]);
  assert.deepEqual(plan.stops.filter((s) => s.lines.length).map((s) => s.sellerId), ['carrefour']);
  close(lineOf(plan, 'i1').cost, 18); close(plan.savings.gross, 0); close(plan.savings.net, 0);
});

test('C2: per-pack prices on both sides are still compared per pack (no chip), but no saving is claimed on unknown sizes', () => {
  const products = [{ id: 'tor', name: 'Tortilla wraps', category: 'bakery' }];
  const prices = [rec({ productId: 'tor', price: 5.3, packQty: 1, packUnit: 'pack' }), rec({ productId: 'tor', sellerId: 'aziza', price: 4.0, packQty: 1, packUnit: 'pack' })];
  const items = [{ id: 'i1', productId: 'tor', name: 'Tortillas', qty: 4, unit: 'pack' }];
  const s = snap(products, prices, items);
  s.household.transport = Object.assign({}, TRANSPORT, { minExtraStopSaving: 0 });
  let plan = E.planList(s, 'L', { now: NOW });
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'aziza'); assert.equal(l.sizeUnknown, false); close(l.cost, 16);
  close(plan.savings.gross, 0); assert.equal(plan.savings.unsizedItems, 1); assert.equal(plan.savings.mixedItems, 0);
  // the household sets the usual pack (8 wraps): the per-pack prices are read as that pack to plan (4 packs at Aziza),
  // but an assumed pack size is not a measurement — still no saving claimed (R2-OPT-4)
  s.products = [Object.assign({}, products[0], { packQty: 8, packUnit: 'unit' })];
  s.listItems = [{ id: 'i1', listId: 'L', productId: 'tor', name: 'Tortillas', qty: 32, unit: 'unit' }];
  plan = E.planList(s, 'L', { now: NOW });
  assert.equal(lineOf(plan, 'i1').sizeAssumed, true); assert.equal(lineOf(plan, 'i1').sellerId, 'aziza'); close(lineOf(plan, 'i1').cost, 16);
  close(plan.savings.gross, 0); assert.equal(plan.savings.unsizedItems, 1); close(plan.savings.net, 0);
});

test('C2: prices on different bases are flagged "size unknown" and left out of the savings', () => {
  // usual pack 500 g, "2" packs = 1 kg; one shop priced "1 unit", the other "1 L": neither is measured in kg
  const products = [{ id: 'x', name: 'Mystery mix', category: 'pantry', packQty: 0.5, packUnit: 'kg' }];
  const prices = [rec({ productId: 'x', price: 3.0, packQty: 1, packUnit: 'unit' }), rec({ productId: 'x', sellerId: 'aziza', price: 0.5, packQty: 1, packUnit: 'l' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'x', name: 'Mix', qty: 2, unit: 'unit' }]);
  assert.equal(plan.rows.i1.mixed, true);
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'aziza', 'bought where the typed count costs least');
  assert.equal(l.sizeUnknown, true);
  assert.equal(plan.savings.mixedItems, 1);
  close(plan.savings.gross, 0, 1e-9, 'no saving from quantities that may differ several-fold');
});

// ---------- D4: loose versus bottled ----------
test('D4: "2 javel" gives the same plan whichever price was recorded last, and only the real per-litre saving', () => {
  const products = [{ id: 'jav', name: 'Eau de Javel', category: 'cleaning' }];
  const results = [0, 1].map((order) => {
    const jug = rec({ productId: 'jav', price: 4.59, packQty: 4.5, packUnit: 'l', date: order ? '2026-12-22' : '2026-12-20' });
    const vrac = rec({ productId: 'jav', sellerId: 'droguerie', price: 0.9, packQty: 1, packUnit: 'l', loose: true, date: order ? '2026-12-20' : '2026-12-22' });
    return planOf(products, [jug, vrac], [{ id: 'i1', productId: 'jav', name: 'Javel', qty: 2, unit: 'unit' }]);
  });
  results.forEach((plan) => {
    assert.deepEqual(plan.rows.i1.need, { qty: 9, base: 'l', count: 2, assumed: true }, 'never 2 × the loose litre');
    assert.equal(lineOf(plan, 'i1').sellerId, 'carrefour'); close(lineOf(plan, 'i1').cost, 9.18);
  });
  // with no extra-stop threshold the droguerie wins — by 9 L × 0.12 DT, not 7.38 DT
  const jug = rec({ productId: 'jav', price: 4.59, packQty: 4.5, packUnit: 'l', date: '2026-12-20' });
  const vrac = rec({ productId: 'jav', sellerId: 'droguerie', price: 0.9, packQty: 1, packUnit: 'l', loose: true, date: '2026-12-22' });
  const s = snap(products, [jug, vrac], [{ id: 'i1', productId: 'jav', name: 'Javel', qty: 2, unit: 'unit' }]);
  s.household.transport = Object.assign({}, TRANSPORT, { minExtraStopSaving: 0 });
  const plan = E.planList(s, 'L', { now: NOW });
  assert.equal(lineOf(plan, 'i1').sellerId, 'droguerie'); close(lineOf(plan, 'i1').cost, 8.1); close(plan.savings.gross, 1.08);
});

// ---------- B5: old prices ----------
test('B5: today’s verified price is used, last year’s price is not planned, savings rest on current prices', () => {
  const products = [{ id: 'cof', name: 'Coffee', category: 'pantry' }];
  const prices = [rec({ productId: 'cof', price: 10, packQty: 1, packUnit: 'kg', date: '2026-06-10' }), rec({ productId: 'cof', price: 11, packQty: 900, packUnit: 'g', date: '2026-12-24' }),
    rec({ productId: 'cof', sellerId: 'mg', price: 12.5, packQty: 1, packUnit: 'kg', date: '2026-12-23' }), rec({ productId: 'cof', sellerId: 'monoprix', price: 7.9, packQty: 1, packUnit: 'kg', date: '2025-11-10', source: 'receipt' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'cof', name: 'Coffee', qty: 3, unit: 'kg' }]);
  assert.ok(!plan.rows.i1.bySeller.monoprix, 'a 14-month-old price is not planned on');
  close(plan.rows.i1.bySeller.carrefour.cost, 44, 1e-9, 'Carrefour today: 4 × 900 g at 11.000');
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'mg'); assert.equal(l.status.current, true);
  close(plan.baseline.goods, 44); close(plan.savings.gross, 6.5); close(plan.savings.net, 6); assert.equal(plan.savings.oldPriceItems, 0);
  // at one shop, a current price beats a cheaper old one (still under 180 days)
  const old = offer({ productId: 'cof', price: 9, packQty: 1, packUnit: 'kg', date: '2026-09-01' }, 'pantry');
  const cur = offer({ productId: 'cof', price: 11, packQty: 900, packUnit: 'g', date: '2026-12-24' }, 'pantry');
  const c = OPT.candidatesFor({ qty: 3, unit: 'kg' }, { id: 'cof' }, [old, cur], BYID);
  close(c.bySeller.carrefour.cost, 44); assert.equal(c.bySeller.carrefour.current, true);
  // only a price older than 6 months: "price recorded but excluded"
  const only = planOf(products, [prices[3]], [{ id: 'i1', productId: 'cof', name: 'Coffee', qty: 3, unit: 'kg' }]);
  assert.deepEqual(only.excluded, ['i1']); assert.equal(only.excludedReasons.i1, 'only prices older than 6 months');
});

test('B5: a cheaper old price may route the plan, but its saving is not counted', () => {
  const products = [{ id: 'tom', name: 'Tomatoes', category: 'produce' }];
  const prices = [rec({ productId: 'tom', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'souk', price: 1.0, packUnit: 'kg', loose: true, date: '2026-11-20' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'tom', name: 'Tomatoes', qty: 10, unit: 'kg' }]);
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'souk'); assert.equal(l.status.kind, 'historical');
  close(plan.savings.gross, 0); assert.equal(plan.savings.oldPriceItems, 1);
  const souk = plan.stops.find((s) => s.sellerId === 'souk');
  assert.equal(souk.oldLines, 1, 'the stop says its value rests on an old price');
});

// ---------- C3: strict products and one-off brands ----------
test('C3: a brand typed for one purchase keeps the variant rule, is never swapped, and an unpriced one stays unpriced', () => {
  const products = [{ id: 'det', name: 'Lessive', category: 'cleaning', pref: { mode: 'strict', preferredBrand: 'Ariel', variant: 'sensitive' } }];
  const prices = [rec({ productId: 'det', brand: 'Ariel', variant: 'gel sensitive', price: 30, packQty: 3, packUnit: 'l' }), rec({ productId: 'det', brand: 'Ariel', variant: 'gel regular', price: 25, packQty: 3, packUnit: 'l' }),
    rec({ productId: 'det', brand: 'Cheapo', variant: 'gel', price: 15, packQty: 3, packUnit: 'l' })];
  const item = (ov) => [{ id: 'i1', productId: 'det', name: 'Lessive', qty: 3, unit: 'l', brandOverride: ov }];
  let plan = planOf(products, prices, item('Ariel'));
  assert.equal(lineOf(plan, 'i1').offer.variant, 'gel sensitive'); close(lineOf(plan, 'i1').cost, 30);
  assert.deepEqual(plan.tips.filter((t) => t.type === 'swap'), []);
  plan = planOf(products, prices, item('Persil'));
  assert.deepEqual(plan.unpriced, ['i1']); assert.deepEqual(plan.excluded, ['i1']); assert.equal(plan.excludedReasons.i1, 'no Persil price yet');
  // a preferred-brand product: the brand chosen for this purchase gets no swap advice
  const pp = [{ id: 'det', name: 'Lessive', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Ariel' } }];
  plan = planOf(pp, prices, item('Ariel'));
  assert.deepEqual(plan.tips.filter((t) => t.type === 'swap'), []);
  assert.equal(lineOf(plan, 'i1').offer.brand, 'Ariel');
  assert.equal(prefs.recommendSubstitution(pp[0], prices.map((r) => P.toOffer(r, NOW)), 3, { exactBrand: 'Ariel' }), null);
});

test('C3: "Exact product only" without a brand keeps the product’s brand — but that brand never vets an unrated offer', () => {
  const products = [{ id: 'det', name: 'Lessive', category: 'cleaning', brand: 'Ariel', pref: { mode: 'strict' } }];
  const prices = [rec({ productId: 'det', brand: 'Ariel', price: 25, packQty: 3, packUnit: 'l' }), rec({ productId: 'det', brand: 'Cheapo', price: 15, packQty: 3, packUnit: 'l' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'det', name: 'Lessive', qty: 3, unit: 'l' }]);
  assert.equal(lineOf(plan, 'i1').offer.brand, 'Ariel');
  const pref = prefs.prefOf(products[0]);
  assert.equal(pref.strictBrand, 'Ariel'); assert.equal(pref.preferredBrand, '', 'not saved as the preferred brand');
  const cat = { id: 'c', category: 'cat', subtype: 'dry', brand: 'Whiskas', pref: { mode: 'strict' } };
  assert.deepEqual(prefs.evaluateOffer(offer({ brand: 'Whiskas', price: 30, packQty: 2, packUnit: 'kg' }), cat).reasons, ['Quality unknown']);
});

// ---------- C4: variant and approved brands in every mode ----------
test('C4: the variant applies in every mode; unknown variants and unbranded records are not assumed to match', () => {
  const offers = [offer({ brand: 'Delice', variant: 'entier', price: 1.3, packUnit: 'l' }), offer({ brand: 'Delice', variant: '1/2 écrémé', price: 1.45, packUnit: 'l' }), offer({ brand: 'Delice', price: 1.2, packUnit: 'l' })];
  ['cheapest', 'preferred', 'strict'].forEach((mode) => {
    const r = prefs.rankOffers({ id: 'm', category: 'dairy', pref: { mode, preferredBrand: mode === 'cheapest' ? '' : 'Delice', variant: '1/2 ecreme' } }, offers);
    assert.equal(r.best.offer.variant, '1/2 écrémé', mode);
    assert.deepEqual(r.rejected.map((x) => x.reasons[0]).sort(), ['Different variant', 'Variant unknown'], mode);
  });
  const o2 = [offer({ brand: 'Delice', price: 1.3, packUnit: 'l' }), offer({ brand: '', price: 1.1, packUnit: 'l' }), offer({ brand: 'Randombrand', price: 1.0, packUnit: 'l' })];
  const r = prefs.rankOffers({ id: 'm', category: 'dairy', pref: { mode: 'cheapest', acceptedBrands: ['Delice', 'Vitalait'] } }, o2);
  assert.equal(r.best.offer.brand, 'Delice');
  assert.deepEqual(r.rejected.map((x) => x.reasons[0]).sort(), ['Brand unknown', 'Not an approved brand']);
  const loose = offer({ brand: '', price: 1.0, packUnit: 'kg', loose: true });
  assert.equal(prefs.evaluateOffer(loose, { id: 't', category: 'produce', pref: { acceptedBrands: ['Bio'] } }).ok, true, 'loose goods carry no brand');
});

// ---------- C1: coverage is weighed ----------
test('C1: an item priced only at a far shop does not add a losing trip; the card says where it is priced', () => {
  const products = [{ id: 'ric', name: 'Rice', category: 'pantry' }, { id: 'sug', name: 'Sugar', category: 'pantry' }, { id: 'par', name: 'Parsley', category: 'produce' }];
  const prices = [rec({ productId: 'ric', price: 3, packUnit: 'kg' }), rec({ productId: 'sug', price: 2, packUnit: 'kg' }), rec({ productId: 'par', sellerId: 'farsouk', price: 0.5, packUnit: 'unit' })];
  const items = [{ id: 'i1', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg' }, { id: 'i2', productId: 'sug', name: 'Sugar', qty: 1, unit: 'kg' }, { id: 'i3', productId: 'par', name: 'Parsley', qty: 1, unit: 'unit' }];
  const plan = planOf(products, prices, items);
  assert.deepEqual(plan.stops.filter((s) => s.lines.length).map((s) => s.sellerId), ['carrefour']);
  assert.deepEqual(plan.uncovered, ['i3']); close(plan.total, 6.525);
  assert.equal(plan.uncoveredInfo.i3.sellerId, 'farsouk'); close(plan.uncoveredInfo.i3.extraTravel, 5.25); assert.equal(plan.uncoveredInfo.i3.shops, 1);
  // the household's rule ties it to that shop: then it must be bought there
  products[2].pref = { preferredSeller: 'farsouk', sellerOnly: true };
  const tied = planOf(products, prices, items);
  assert.deepEqual(tied.uncovered, []); assert.ok(tied.stops.some((s) => s.sellerId === 'farsouk' && s.lines.length));
});

test('C1: items worth the detour are still covered (basket with no prices at the usual shop)', () => {
  const recs = [
    rec({ productId: 'tom', sellerId: 'souk', price: 1.2, packUnit: 'kg', loose: true }), rec({ productId: 'pot', sellerId: 'souk', price: 1.4, packUnit: 'kg', loose: true }),
    rec({ productId: 'jav', sellerId: 'droguerie', price: 3.0, packUnit: 'pack' }), rec({ productId: 'oil', sellerId: 'aziza', price: 17.5, packUnit: 'l' })
  ];
  const items = [{ id: 'i1', productId: 'tom', qty: 8, unit: 'kg' }, { id: 'i2', productId: 'pot', qty: 8, unit: 'kg' }, { id: 'i3', productId: 'jav', qty: 2, unit: 'pack' }, { id: 'i4', productId: 'oil', qty: 1, unit: 'l' }];
  const rows = items.map((it) => {
    const offers = P.latestOffers(recs.filter((r) => r.productId === it.productId), NOW, 'pantry');
    const c = OPT.candidatesFor(it, { id: it.productId }, offers, BYID, offers);
    return { id: it.id, name: it.productId, need: c.need, bySeller: c.bySeller };
  });
  const plan = OPT.optimiseBasket(rows, { sellersById: BYID, transport: TRANSPORT, convenientId: 'carrefour' });
  assert.deepEqual(plan.uncovered, []);
  assert.deepEqual(plan.stops.filter((s) => s.lines.length).map((s) => s.sellerId).sort(), ['aziza', 'droguerie', 'souk']);
});

// ---------- D3: unknown quality, vetted brands, excluded items ----------
test('D3: unrated cat food is "price recorded but excluded", a brand bought before is vetted, the product brand is not', () => {
  const products = [{ id: 'cat', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry', brand: 'Whiskas' }];
  const prices = [rec({ productId: 'cat', brand: 'Whiskas', price: 32, packQty: 2, packUnit: 'kg' }), rec({ productId: 'cat', sellerId: 'aziza', brand: 'Whiskas', price: 29, packQty: 2, packUnit: 'kg' })];
  const items = [{ id: 'i1', productId: 'cat', name: 'Whiskas', qty: 2, unit: 'kg' }];
  let plan = planOf(products, prices, items);
  assert.deepEqual(plan.unpriced, ['i1']); assert.deepEqual(plan.excluded, ['i1']); assert.equal(plan.excludedReasons.i1, 'quality not rated');
  assert.equal(prefs.exclusionReason(prefs.rankOffers(products[0], prices.map((r) => P.toOffer(r, NOW, 'cat')))), 'quality not rated');
  // bought on an earlier trip: vetted
  plan = planOf(products, prices, items, { purchases: [{ id: 'pu1', date: '2026-12-01', lines: [{ productId: 'cat', brand: 'Whiskas', cost: 30 }] }] });
  assert.deepEqual(plan.unpriced, []); assert.equal(lineOf(plan, 'i1').offer.brand, 'Whiskas');
  // an unpriced item with no price at all is not "excluded"
  plan = planOf(products, [], items);
  assert.deepEqual(plan.unpriced, ['i1']); assert.deepEqual(plan.excluded, []);
});

// ---------- C5: the substitution switch ----------
test('C5: substitutions off means no suggestion and no silent swap; on, the swap is planned and said', () => {
  const p0 = { id: 'p', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Ariel', acceptedBrands: ['Generic'], allowSubstitution: false } };
  const offers = [offer({ brand: 'Ariel', price: 24, packQty: 3, packUnit: 'l' }), offer({ brand: 'Generic', price: 15, packQty: 3, packUnit: 'l', sellerId: 'droguerie' })];
  assert.equal(prefs.recommendSubstitution(p0, offers, 3), null);
  const products = [{ id: 'det', name: 'Lessive', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Persil', acceptedBrands: ['Omo'], allowSubstitution: false } }];
  const prices = [rec({ productId: 'det', brand: 'Omo', price: 20, packQty: 3, packUnit: 'l' })];
  const items = [{ id: 'i1', productId: 'det', name: 'Lessive', qty: 3, unit: 'l' }];
  let plan = planOf(products, prices, items);
  assert.deepEqual(plan.unpriced, ['i1']); assert.equal(plan.excludedReasons.i1, 'no Persil price yet (substitutions off)');
  products[0].pref.allowSubstitution = true;
  plan = planOf(products, prices, items);
  assert.equal(lineOf(plan, 'i1').offer.brand, 'Omo');
  const tip = plan.tips.find((t) => t.type === 'brand');
  assert.equal(tip.title, 'No Persil price yet: Lessive'); assert.match(tip.text, /Planned with Omo at Carrefour/);
});

// ---------- C6: preferred and only-at shops ----------
test('C6: the preferred shop gets the item when it is on the trip and not meaningfully dearer; sheet and plan agree', () => {
  const mk = (ps, azOil) => [[{ id: 'oil', name: 'Olive oil', category: 'pantry', pref: ps ? { preferredSeller: ps } : {} }, { id: 'tom', name: 'Tomatoes', category: 'produce' }, { id: 'ric', name: 'Rice', category: 'pantry' }],
    [rec({ productId: 'oil', price: 18, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: azOil, packUnit: 'l' }),
      rec({ productId: 'tom', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'aziza', price: 1.0, packUnit: 'kg', loose: true }),
      rec({ productId: 'ric', price: 3, packUnit: 'kg' }), rec({ productId: 'ric', sellerId: 'aziza', price: 4, packUnit: 'kg' })]];
  const items = [{ id: 'i1', productId: 'oil', name: 'Olive oil', qty: 1, unit: 'l' }, { id: 'i2', productId: 'tom', name: 'Tomatoes', qty: 8, unit: 'kg' }, { id: 'i3', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg' }];
  let [products, prices] = mk('', 18);
  assert.equal(lineOf(planOf(products, prices, items), 'i1').sellerId, 'carrefour');
  [products, prices] = mk('aziza', 18);
  let plan = planOf(products, prices, items);
  assert.equal(lineOf(plan, 'i1').sellerId, 'aziza'); assert.ok(!plan.tips.some((t) => t.type === 'seller'));
  assert.equal(E.productInsight(snap(products, prices, items), 'oil', items[0], NOW).best.seller.id, 'aziza');
  // 2 DT dearer there (10%, ≥ 0.5 DT): bought at the cheaper shop, and the plan says so
  [products, prices] = mk('aziza', 20);
  plan = planOf(products, prices, items);
  assert.equal(lineOf(plan, 'i1').sellerId, 'carrefour');
  const tip = plan.tips.find((t) => t.type === 'seller');
  assert.equal(tip.title, 'Not at Aziza: Olive oil'); assert.match(tip.text, /about 2\.00 DT cheaper/);
});

test('C6: the tolerance is 10% and 0.5 DT for the needed quantity, in the sheet as in the plan', () => {
  const products = [{ id: 'har', name: 'Harissa', category: 'pantry', pref: { preferredSeller: 'aziza' } }, { id: 'tom', name: 'Tomatoes', category: 'produce' }, { id: 'ric', name: 'Rice', category: 'pantry' }];
  const prices = [rec({ productId: 'har', price: 1.75, packUnit: 'unit' }), rec({ productId: 'har', sellerId: 'aziza', price: 2.0, packUnit: 'unit' }),
    rec({ productId: 'tom', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'aziza', price: 1.0, packUnit: 'kg', loose: true }),
    rec({ productId: 'ric', price: 3, packUnit: 'kg' })];
  [[1, 'aziza'], [4, 'carrefour']].forEach(([qty, where]) => {
    const items = [{ id: 'i1', productId: 'har', name: 'Harissa', qty, unit: 'unit' }, { id: 'i2', productId: 'tom', name: 'Tomatoes', qty: 8, unit: 'kg' }, { id: 'i3', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg' }];
    const plan = planOf(products, prices, items);
    assert.deepEqual(plan.stops.filter((s) => s.lines.length).map((s) => s.sellerId).sort(), ['aziza', 'carrefour'], 'both shops on this trip');
    assert.equal(lineOf(plan, 'i1').sellerId, where, qty + ' unit(s): 12.5% cheaper elsewhere saves ' + (0.25 * qty).toFixed(2) + ' DT');
    assert.equal(E.productInsight(snap(products, prices, items), 'har', items[0], NOW).best.seller.id, where, 'the sheet agrees');
  });
});

test('C6: the "not at your shop" tip states a difference only like for like', () => {
  const products = [{ id: 'mle', name: 'Mlewi', category: 'bakery', pref: { preferredSeller: 'aziza' } }, { id: 'tom', name: 'Tomatoes', category: 'produce' }, { id: 'ric', name: 'Rice', category: 'pantry' }];
  const base = [rec({ productId: 'tom', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'aziza', price: 1.0, packUnit: 'kg', loose: true }), rec({ productId: 'ric', price: 3, packUnit: 'kg' })];
  const items = (unit) => [{ id: 'i1', productId: 'mle', name: 'Mlewi', qty: 2, unit }, { id: 'i2', productId: 'tom', name: 'Tomatoes', qty: 8, unit: 'kg' }, { id: 'i3', productId: 'ric', name: 'Rice', qty: 10, unit: 'kg' }];
  // per pack of unknown size at both shops: planned at the cheaper pack, no amount claimed
  let plan = planOf(products, base.concat([rec({ productId: 'mle', price: 4, packUnit: 'pack' }), rec({ productId: 'mle', sellerId: 'aziza', price: 4.8, packUnit: 'pack' })]), items('pack'));
  assert.equal(lineOf(plan, 'i1').sellerId, 'carrefour');
  assert.equal(plan.tips.find((t) => t.type === 'seller').text, 'Planned at Carrefour.');
  // the preferred shop's only price cannot be compared with the list's unit: not "no price recorded"
  products[0].packQty = null;
  plan = planOf(products, base.concat([rec({ productId: 'mle', price: 4, packQty: 1, packUnit: 'kg' }), rec({ productId: 'mle', sellerId: 'aziza', price: 4.8, packUnit: 'pack' })]), [{ id: 'i1', productId: 'mle', name: 'Mlewi', qty: 1, unit: 'kg' }].concat(items('kg').slice(1)));
  assert.equal(plan.tips.find((t) => t.type === 'seller').text, 'Planned at Carrefour — no usable price at Aziza yet.');
});

test('C6: "only at" a shop is enforced, and the first version’s exclusive-store items keep that rule', () => {
  const products = [{ id: 'mle', name: 'Mlewi', category: 'bakery', pref: { preferredSeller: 'aziza', sellerOnly: true } }];
  const prices = [rec({ productId: 'mle', price: 4, packUnit: 'pack' }), rec({ productId: 'mle', sellerId: 'aziza', price: 4.8, packUnit: 'pack' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'mle', name: 'Mlewi', qty: 2, unit: 'pack' }]);
  assert.equal(lineOf(plan, 'i1').sellerId, 'aziza');
  assert.deepEqual(prefs.rankOffers(products[0], prices.map((r) => P.toOffer(r, NOW))).rejected.map((r) => r.reasons[0]), ['Only bought at your chosen shop']);
  assert.equal(prefs.prefOf({ pref: { mode: 'strict', preferredSeller: 'aziza' } }).sellerOnly, true, 'v1 exclusive store, never re-saved');
  assert.equal(prefs.prefOf({ pref: { mode: 'strict', preferredSeller: 'aziza', allowBulk: true, sellerOnly: false } }).sellerOnly, false, 'saved by the form: its choice');
  assert.equal(prefs.prefOf({ pref: { mode: 'cheapest', preferredSeller: 'aziza', allowBulk: true } }).sellerOnly, false);
});

// ---------- C9: "the usual shop alone is best" needs comparison data ----------
test('C9: the plan says how many items were priced at another shop', () => {
  const products = [{ id: 'ric', name: 'Rice', category: 'pantry' }, { id: 'sug', name: 'Sugar', category: 'pantry' }];
  const items = [{ id: 'i1', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg' }, { id: 'i2', productId: 'sug', name: 'Sugar', qty: 1, unit: 'kg' }];
  let plan = planOf(products, [rec({ productId: 'ric', price: 3, packUnit: 'kg' }), rec({ productId: 'sug', price: 2, packUnit: 'kg' })], items);
  assert.equal(plan.comparedShops, 0);
  plan = planOf(products, [rec({ productId: 'ric', price: 3, packUnit: 'kg' }), rec({ productId: 'sug', price: 2, packUnit: 'kg' }), rec({ productId: 'sug', sellerId: 'mg', price: 2.1, packUnit: 'kg' })], items);
  assert.equal(plan.comparedShops, 1); assert.deepEqual(plan.stops.map((s) => s.sellerId), ['carrefour']);
});

// ---------- C10 / C8: transport method and preferred shopping area ----------
test('C10: each way of travelling has its own costs; walking costs nothing', () => {
  const m = Object.fromEntries(OPT.TRANSPORT_MODES.map((x) => [x.key, x]));
  assert.deepEqual(Object.keys(m), ['car', 'taxi', 'louage', 'walk'], 'delivery is not a way of travelling (online shops carry their fee)');
  assert.equal(m.walk.costPerKm, 0); assert.equal(m.walk.perStopCost, 0); assert.equal(m.car.costPerKm, 0.25);
  assert.ok(m.taxi.costPerKm > m.car.costPerKm && m.louage.costPerKm < m.car.costPerKm);
  close(OPT.transportCost(['aziza', 'mg'], BYID, { costPerKm: m.walk.costPerKm, perStopCost: m.walk.perStopCost }).cost, 0);
});

test('C8: with a preferred shopping area, the shop in it wins at equal prices, is visited first and assumed nearer', () => {
  const products = [{ id: 'x', name: 'Couscous', category: 'pantry' }];
  const prices = [rec({ productId: 'x', sellerId: 'mg', price: 10, packUnit: 'kg' }), rec({ productId: 'x', sellerId: 'aziza', price: 10, packUnit: 'kg' })];
  const items = [{ id: 'i1', productId: 'x', name: 'Couscous', qty: 1, unit: 'kg' }];
  const s = snap(products, prices, items);
  assert.equal(lineOf(E.planList(s, 'L', { now: NOW }), 'i1').sellerId, 'mg', 'without an area the first equal shop is kept');
  s.household.transport = Object.assign({}, TRANSPORT, { preferredZone: 'a' });
  assert.equal(lineOf(E.planList(s, 'L', { now: NOW }), 'i1').sellerId, 'aziza');
  assert.deepEqual(OPT.routeOrder(['carrefour', 'mg', 'aziza'], BYID, 'A'), ['aziza', 'carrefour', 'mg']);
  const unknown = { z: { id: 'z', zone: 'A', distanceKm: null }, w: { id: 'w', distanceKm: null } };
  close(OPT.transportCost(['z'], unknown, { costPerKm: 1, perStopCost: 0, defaultDistanceKm: 3, preferredZone: 'A' }).cost, 3);
  close(OPT.transportCost(['w'], unknown, { costPerKm: 1, perStopCost: 0, defaultDistanceKm: 3, preferredZone: 'A' }).cost, 6);
});

// ---------- limits keep their unit ----------
test('limits: a per-wash limit stays per wash when a price without washes changes the comparison unit', () => {
  const det = { id: 'det', name: 'Lessive', category: 'cleaning', pref: { maxUnitPrice: 0.8, packMin: 30, limitBase: 'wash' } };
  const recs = [rec({ productId: 'det', brand: 'Ariel', price: 25, packQty: 3, packUnit: 'l', packUses: 40, useKind: 'wash' }), rec({ productId: 'det', brand: 'X', price: 18, packQty: 3, packUnit: 'l' })];
  const r = prefs.rankOffers(det, recs.map((x) => P.toOffer(x, NOW, 'cleaning')));
  assert.deepEqual(r.accepted.map((x) => x.offer.brand), ['Ariel'], 'not read as 0.80 DT per litre');
  assert.deepEqual(r.rejected.map((x) => x.reasons), [['Washes per pack unknown']]);
  assert.equal(r.base, 'l'); assert.equal(r.limitBase, 'wash');
  const plan = planOf([det], recs, [{ id: 'd1', productId: 'det', name: 'Lessive', qty: 3, unit: 'l' }]);
  assert.equal(lineOf(plan, 'd1').offer.brand, 'Ariel');
  assert.equal(E.productInsight(snap([det], recs, []), 'det', null, NOW).limitBase, 'wash', 'the form shows the saved unit');
  // limits saved in L cannot be checked on prices per kg or per pack of unknown size
  const oil = { id: 'o', category: 'pantry', pref: { maxUnitPrice: 20, limitBase: 'l' } };
  assert.deepEqual(prefs.evaluateOffer(offer({ price: 10, packQty: 1, packUnit: 'kg' }), oil).reasons, ['Sold per kg, your limits are per L']);
  assert.deepEqual(prefs.evaluateOffer(offer({ price: 10, packQty: 1, packUnit: 'pack' }), oil).reasons, ['Pack size unknown']);
  assert.deepEqual(prefs.evaluateOffer(offer({ price: 10, packQty: 1, packUnit: 'kg' }), { id: 'o', category: 'pantry', pref: {} }).reasons, [], 'no limit, no check');
});

// ---------- C7: usual quantity ----------
test('C7: an item typed without a quantity gets the household’s usual quantity', () => {
  assert.deepEqual(prefs.defaultQty({ pref: { preferredQty: 8, preferredUnit: 'kg' } }), { qty: 8, unit: 'kg' });
  assert.equal(prefs.defaultQty({ pref: {} }), null);
  // store + actions with an in-memory database
  TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), persist: () => {}, writeBatch: () => Promise.resolve(), clearAll: () => Promise.resolve(), mode: () => 'memory' };
  const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
  require(path.join(base, 'data', 'store.js'));
  require(path.join(base, 'app', 'actions.js'));
  const S = TS.store, A = TS.actions;
  S.put('household', { id: 'main' });
  S.put('lists', { id: 'L1', name: 'One' }); S.put('lists', { id: 'L2', name: 'Two' });
  S.put('products', { id: 'pot', name: 'Potatoes', category: 'produce', aliases: [], pref: { preferredQty: 8, preferredUnit: 'kg' } });
  const a = A.addFromText('potatoes', 'L1')[0].item;
  assert.deepEqual([a.qty, a.unit], [8, 'kg']);
  const b = A.addFromText('3 potatoes', 'L2')[0].item;
  assert.equal(b.qty, 3, 'a typed quantity wins');
});

// ---------- review round 2 ----------
test('R2-OPT-1: small items priced only at the usual shop are weighed together, not left as estimates', () => {
  const products = [], prices = [], items = [];
  for (let i = 0; i < 10; i++) {
    products.push({ id: 'g' + i, name: 'Grocery ' + i, category: 'pantry' });
    prices.push(rec({ productId: 'g' + i, price: 2.5, packUnit: 'unit' }));
    items.push({ id: 'ig' + i, productId: 'g' + i, name: 'Grocery ' + i, qty: 1, unit: 'unit' });
  }
  products.push({ id: 'tom', name: 'Tomatoes', category: 'produce' }, { id: 'pot', name: 'Potatoes', category: 'produce' });
  prices.push(rec({ productId: 'tom', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'souk', price: 1.2, packUnit: 'kg', loose: true }),
    rec({ productId: 'pot', price: 2.0, packUnit: 'kg', loose: true }), rec({ productId: 'pot', sellerId: 'souk', price: 1.4, packUnit: 'kg', loose: true }));
  items.push({ id: 'it', productId: 'tom', name: 'Tomatoes', qty: 8, unit: 'kg' }, { id: 'ip', productId: 'pot', name: 'Potatoes', qty: 8, unit: 'kg' });
  const plan = planOf(products, prices, items);
  assert.deepEqual(plan.stops.filter((s) => s.lines.length).map((s) => s.sellerId), ['carrefour', 'souk']);
  assert.deepEqual(plan.uncovered, [], 'not 26 DT of packaged goods assumed bought at the souk');
  close(plan.total, 48.55); close(plan.estimatedGoods, 0);
  close(plan.savings.net, 7.85, 1e-6, 'the Carrefour trip those items need is in the travel');
  assert.equal(plan.savings.comparableItems, 2, 'only the produce is priced at both');
  // one small item alone is still not worth a stop (C1): left as an estimate
  const one = planOf(products.slice(0, 1).concat(products.slice(10)), prices.slice(0, 1).concat(prices.slice(10)), items.slice(0, 1).concat(items.slice(10)));
  assert.deepEqual(one.uncovered, ['ig0']); assert.deepEqual(one.stops.filter((s) => s.lines.length).map((s) => s.sellerId), ['souk']);
});

test('R2-OPT-2: a preferred-brand price the plan cannot use does not block the approved alternative; the sheet agrees', () => {
  const pick = (plan) => { const l = lineOf(plan, 'i1'); return l && l.offer.brand + '@' + l.sellerId; };
  const brandTip = (plan) => (plan.tips.find((t) => t.type === 'brand') || {}).title;
  // (a) the brand's only price is 9 months old
  let products = [{ id: 'mae', name: 'Maestro Dark', category: 'pantry', pref: { mode: 'preferred', preferredBrand: 'Maestro' } }];
  let prices = [rec({ productId: 'mae', brand: 'Maestro', price: 5.9, packQty: 250, packUnit: 'g', date: '2026-03-20', source: 'estimate' }),
    rec({ productId: 'mae', brand: 'Delice', price: 4.9, packQty: 250, packUnit: 'g', date: '2026-12-26' })];
  let items = [{ id: 'i1', productId: 'mae', name: 'Maestro Dark', qty: 1, unit: 'kg' }];
  let plan = planOf(products, prices, items);
  assert.equal(pick(plan), 'Delice@carrefour'); assert.deepEqual(plan.unpriced, []);
  assert.equal(brandTip(plan), 'No usable Maestro price (only prices older than 6 months): Maestro Dark');
  assert.match(plan.tips.find((t) => t.type === 'brand').text, /Details shows why the Maestro prices are left out/);
  assert.equal(E.productInsight(snap(products, prices, items), 'mae', items[0], NOW).best.offer.brand, 'Delice', 'the sheet’s best is the planned one');
  // substitutions off: nothing planned, and the reason says why the brand's price is unusable
  products = [{ id: 'mae', name: 'Maestro Dark', category: 'pantry', pref: { mode: 'preferred', preferredBrand: 'Maestro', allowSubstitution: false } }];
  plan = planOf(products, prices, items);
  assert.equal(plan.excludedReasons.i1, 'no usable Maestro price (only prices older than 6 months) (substitutions off)');
  // (b) the brand's only price is at a shop hidden from plans: no swap tip for an item the plan buys in the alternative
  const hidden = SELLERS.map((s) => (s.id === 'aziza' ? Object.assign({}, s, { disabled: true }) : s));
  products = [{ id: 'cof', name: 'Coffee', category: 'pantry', pref: { mode: 'preferred', preferredBrand: 'Bondin' } }];
  prices = [rec({ productId: 'cof', sellerId: 'aziza', brand: 'Bondin', price: 18, packUnit: 'kg' }), rec({ productId: 'cof', brand: 'Ben Yedder', price: 16, packUnit: 'kg' })];
  items = [{ id: 'i1', productId: 'cof', name: 'Coffee', qty: 1, unit: 'kg' }];
  plan = planOf(products, prices, items, { sellers: hidden });
  assert.equal(pick(plan), 'Ben Yedder@carrefour'); assert.deepEqual(plan.tips.filter((t) => t.type === 'swap'), []);
  assert.equal(brandTip(plan), 'No usable Bondin price (only at shops hidden from plans): Coffee');
  const ins = E.productInsight(snap(products, prices, items, { sellers: hidden }), 'cof', items[0], NOW);
  assert.equal(ins.best.offer.brand, 'Ben Yedder'); assert.equal(ins.substitution, null);
  // (c) the brand's only price is per pack and the list asks 3 kg
  products = [{ id: 'det', name: 'Lessive', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Persil' } }];
  prices = [rec({ productId: 'det', brand: 'Persil', price: 20, packUnit: 'pack' }), rec({ productId: 'det', brand: 'Omo', price: 21, packQty: 3, packUnit: 'kg' })];
  plan = planOf(products, prices, [{ id: 'i1', productId: 'det', name: 'Lessive', qty: 3, unit: 'kg' }]);
  assert.equal(pick(plan), 'Omo@carrefour'); assert.equal(brandTip(plan), 'No usable Persil price (different unit from the list): Lessive');
  // a usable price of the brand is still the only one planned
  prices = [rec({ productId: 'det', brand: 'Persil', price: 24, packQty: 3, packUnit: 'kg' }), rec({ productId: 'det', brand: 'Omo', price: 21, packQty: 3, packUnit: 'kg' })];
  plan = planOf(products, prices, [{ id: 'i1', productId: 'det', name: 'Lessive', qty: 3, unit: 'kg' }]);
  assert.equal(pick(plan), 'Persil@carrefour'); assert.equal(brandTip(plan), undefined);
});

test('R2-OPT-8/9: the brand tip says why a recorded brand is left out; a hidden preferred shop gets no "no price" tip', () => {
  const products = [{ id: 'det', name: 'Lessive', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Persil', variant: 'sensitive' } }];
  const prices = [rec({ productId: 'det', brand: 'Persil', variant: 'regular', price: 22, packQty: 3, packUnit: 'l' }), rec({ productId: 'det', brand: 'Omo', variant: 'sensitive', price: 20, packQty: 3, packUnit: 'l' })];
  const tip = planOf(products, prices, [{ id: 'i1', productId: 'det', name: 'Lessive', qty: 3, unit: 'l' }]).tips.find((t) => t.type === 'brand');
  assert.equal(tip.title, 'No usable Persil price (different variant): Lessive');
  assert.equal(tip.text, 'Planned with Omo at Carrefour. Details shows why the Persil prices are left out.');
  const hidden = SELLERS.map((s) => (s.id === 'aziza' ? Object.assign({}, s, { disabled: true }) : s));
  const plan = planOf([{ id: 'oil', name: 'Olive oil', category: 'pantry', pref: { preferredSeller: 'aziza' } }],
    [rec({ productId: 'oil', price: 18, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 17.5, packUnit: 'l' })],
    [{ id: 'i1', productId: 'oil', name: 'Olive oil', qty: 1, unit: 'l' }], { sellers: hidden });
  assert.equal(lineOf(plan, 'i1').sellerId, 'carrefour'); assert.equal(plan.rows.i1.preferSeller, null);
  assert.deepEqual(plan.tips.filter((t) => t.type === 'seller'), [], 'never "no usable price at Aziza yet" for a shop hidden from plans');
});

test('R2-OPT-4: a price per pack read as the usual pack is planned on, but not counted as a measured saving', () => {
  const products = [{ id: 'hu', name: 'Huile', category: 'pantry', packQty: 1, packUnit: 'l' }];
  const prices = [rec({ productId: 'hu', price: 6.0, packUnit: 'l' }), rec({ productId: 'hu', sellerId: 'aziza', price: 4.0, packUnit: 'pack', source: 'user', date: '2026-12-22' })];
  const plan = planOf(products, prices, [{ id: 'i1', productId: 'hu', name: 'Huile', qty: 6, unit: 'l' }]);
  const l = lineOf(plan, 'i1');
  assert.equal(l.sellerId, 'aziza'); assert.equal(l.sizeAssumed, true); close(l.cost, 24);
  close(plan.savings.gross, 0); close(plan.savings.net, 0); assert.equal(plan.savings.unsizedItems, 1); assert.equal(plan.savings.comparableItems, 0);
});

test('R2-OPT-7: no saving from travel alone; "priced at both" counts only items priced like for like at both', () => {
  const sellers = SELLERS.map((s) => (s.id === 'carrefour' ? Object.assign({}, s, { distanceKm: null }) : s.id === 'droguerie' ? Object.assign({}, s, { distanceKm: 0.5 }) : s));
  const a = planOf([{ id: 'jav', name: 'Javel', category: 'cleaning' }, { id: 'eps', name: 'Eponges', category: 'cleaning' }],
    [rec({ productId: 'jav', sellerId: 'droguerie', price: 3, packUnit: 'l' }), rec({ productId: 'eps', sellerId: 'droguerie', price: 2, packUnit: 'unit' })],
    [{ id: 'i1', productId: 'jav', name: 'Javel', qty: 2, unit: 'l' }, { id: 'i2', productId: 'eps', name: 'Eponges', qty: 3, unit: 'unit' }], { sellers });
  assert.ok(a.savings.extraTransport < 0, 'the plan travels less than the usual-shop trip');
  assert.equal(a.savings.comparableItems, 0); close(a.savings.net, 0, 1e-9, 'nothing compared, no saving claimed');
  const b = planOf([{ id: 'tom', name: 'Tomatoes', category: 'produce' }, { id: 'x', name: 'X', category: 'pantry' }, { id: 'y', name: 'Y', category: 'pantry' }],
    [rec({ productId: 'tom', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'souk', price: 1.0, packUnit: 'kg', loose: true }),
      rec({ productId: 'x', price: 3, packUnit: 'kg', source: 'estimate' }), rec({ productId: 'y', price: 4, packUnit: 'kg' }), rec({ productId: 'y', sellerId: 'souk', price: 4.2, packUnit: 'kg' })],
    [{ id: 'i1', productId: 'tom', name: 'Tomatoes', qty: 10, unit: 'kg' }, { id: 'i2', productId: 'x', name: 'X', qty: 1, unit: 'kg' }, { id: 'i3', productId: 'y', name: 'Y', qty: 1, unit: 'kg' }]);
  assert.equal(lineOf(b, 'i2').sellerId, 'carrefour'); assert.equal(lineOf(b, 'i3').sellerId, 'carrefour');
  assert.equal(b.savings.comparableItems, 2, 'tomatoes (bought at the souk) and Y (priced at both, bought at Carrefour) — not X');
  close(b.savings.gross, 8);
});

test('R2-OPT-5: priceOfProduct counts a brand already bought as vetted, as the plan and the sheet do', () => {
  const products = [{ id: 'cat', name: 'Whiskas croquettes', category: 'cat', subtype: 'dry' }];
  const prices = [rec({ productId: 'cat', brand: 'Whiskas', price: 18, packQty: 1, packUnit: 'kg' })];
  assert.equal(E.priceOfProduct(snap(products, prices, []), products[0], NOW), null, 'unrated and never bought: quality unknown');
  const s = snap(products, prices, [], { purchases: [{ id: 'pu1', date: '2026-12-01', lines: [{ productId: 'cat', brand: 'Whiskas', cost: 18 }] }] });
  const pr = E.priceOfProduct(s, products[0], NOW);
  assert.equal(pr.offer.brand, 'Whiskas'); close(pr.unitPrice, 18); assert.equal(pr.base, 'kg');
  // a new purchases array is read again (no stale cache)
  assert.equal(E.priceOfProduct(Object.assign({}, s, { purchases: [] }), products[0], NOW), null);
});

test('R2-OPT-3: the usual quantity in a base unit, for quantities kept in the stock’s base', () => {
  assert.deepEqual(prefs.usualBase({ pref: { preferredQty: 500, preferredUnit: 'g' } }, 'kg'), { qty: 0.5, base: 'kg' }, '500 g is 0.5 kg, not 500 kg');
  assert.deepEqual(prefs.usualBase({ pref: { preferredQty: 500, preferredUnit: 'g' } }), { qty: 0.5, base: 'kg' });
  assert.deepEqual(prefs.usualBase({ packQty: 4.5, packUnit: 'l', pref: { preferredQty: 2, preferredUnit: 'unit' } }, 'l'), { qty: 9, base: 'l' }, 'two 4.5 L jugs');
  assert.equal(prefs.usualBase({ pref: { preferredQty: 2, preferredUnit: 'unit' } }, 'l'), null, 'no pack size: not said in litres');
  assert.equal(prefs.usualBase({ pref: {} }, 'kg'), null);
});

test('decorate: the sheet costs a price per pack read as the usual pack, like the plan', () => {
  const products = [{ id: 'hu', name: 'Huile', category: 'pantry', packQty: 1, packUnit: 'l' }];
  const prices = [rec({ productId: 'hu', price: 6.0, packUnit: 'l' }), rec({ productId: 'hu', sellerId: 'aziza', price: 4.0, packUnit: 'pack', source: 'user', date: '2026-12-22' })];
  const items = [{ id: 'i1', productId: 'hu', name: 'Huile', qty: 6, unit: 'l' }];
  const ins = E.productInsight(snap(products, prices, items), 'hu', items[0], NOW);
  const az = ins.accepted.find((r) => r.seller.id === 'aziza');
  assert.ok(az.cost, 'the need cost is shown'); close(az.cost.cost, lineOf(planOf(products, prices, items), 'i1').cost); assert.equal(az.cost.sizeAssumed, true);
});

// ---------- the Preferences form and the Plan tab (real screen code on a minimal fake page) ----------
let ui = null;
function screens() {
  if (ui) return ui;
  const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
  if (!TS.store) {
    TS.db = { open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), persist: () => {}, writeBatch: () => Promise.resolve(), clearAll: () => Promise.resolve(), mode: () => 'memory' };
    require(path.join(base, 'data', 'store.js'));
    require(path.join(base, 'app', 'actions.js'));
  }
  const el = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
    appendChild() {}, querySelectorAll() { return []; }, querySelector() { return null; }, textContent: '', innerHTML: '' });
  const els = {};
  globalThis.document = { addEventListener() {}, getElementById: (id) => els[id] || (els[id] = el()), querySelector: () => null, querySelectorAll: () => [], createElement: el, body: el(), documentElement: el() };
  require(path.join(base, 'ui', 'core.js'));
  const UI = TS.ui, submit = {}, onSubmit = UI.onSubmit;
  UI.onSubmit = (n, f) => { submit[n] = f; onSubmit(n, f); };
  require(path.join(base, 'ui', 'views.js'));
  require(path.join(base, 'ui', 'sheets.js'));
  let sheet = null;
  UI.toast = () => {}; UI.hydrate = () => {}; UI.openSheet = (t, h, o) => { sheet = o; };
  ui = { submit, els, product: (pid, iid) => { TS.sheets.openProduct(pid, iid || null); return sheet.render(); }, cart: () => { TS.views.renderCart(); return els['view-cart'].innerHTML; } };
  return ui;
}
/** The form named `name` in html, with .elements as the browser submits them. */
function formOf(html, name) {
  const at = html.indexOf('data-form="' + name + '"'), src = html.slice(html.lastIndexOf('<form', at), html.indexOf('</form>', at));
  const dec = (s) => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const attr = (tag, k) => { const m = new RegExp('\\s' + k + '(?:="([^"]*)")?(?=[\\s>]|$)').exec(tag); return m ? (m[1] === undefined ? true : dec(m[1])) : undefined; };
  const elements = [];
  (src.match(/<input\b[^>]*>/g) || []).forEach((tag) => { const n = attr(tag, 'name'); if (n) elements.push({ name: n, type: attr(tag, 'type') || 'text', value: attr(tag, 'value') || '', checked: attr(tag, 'checked') === true }); });
  src.replace(/<select\b([^>]*)>([\s\S]*?)<\/select>/g, (m, a, inner) => {
    const opts = inner.match(/<option\b[^>]*>/g) || [], sel = opts.filter((o) => /\sselected\b/.test(o))[0] || opts[0];
    elements.push({ name: attr(a, 'name'), type: 'select-one', value: sel ? attr(sel, 'value') : '' });
    return m;
  });
  return { elements, getAttribute: (k) => (k === 'data-id' ? attr(src.slice(0, src.indexOf('>')), 'data-id') : null),
    set(n, v) { const e = elements.find((x) => x.name === n); if (e.type === 'checkbox') e.checked = !!v; else e.value = String(v); return this; }, get: (n) => elements.find((x) => x.name === n) };
}

test('R2-OPT-6: the Preferences form never saves a guessed limit unit; limits, usual quantity and older prefs round-trip', () => {
  const { submit, product } = screens();
  const S = TS.store, today = TS.util.isoDate(new Date());
  S.put('sellers', { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1 });
  S.put('lists', { id: 'L6', name: 'Six' });
  // a product with no price yet: the label's unit is a guess, so no unit is saved with the limits
  S.put('products', { id: 'det6', name: 'Lessive', category: 'cleaning', aliases: [], pref: {} });
  let html = product('det6'), f = formOf(html, 'pref');
  assert.equal(f.get('limitBase').value, '');
  submit.pref(f.set('maxUnitPrice', '0.8').set('packMin', '30'));
  assert.equal(S.get('products', 'det6').pref.limitBase, null); assert.equal(S.get('products', 'det6').pref.maxUnitPrice, 0.8);
  // the first price is per wash: the limits are read per wash and the price is planned (0.625 DT a wash, 40 washes)
  S.put('prices', { id: 'pr6', productId: 'det6', sellerId: 'carrefour', brand: 'Persil', price: 25, packQty: 3, packUnit: 'l', packUses: 40, useKind: 'wash', date: today, source: 'verified' });
  S.put('listItems', { id: 'li6', listId: 'L6', productId: 'det6', name: 'Lessive', qty: 1, unit: 'unit' });
  const plan = E.planList(S.snapshot(), 'L6', { now: new Date() });
  assert.deepEqual(plan.unpriced, []); assert.equal(lineOf(plan, 'li6').offer.brand, 'Persil');
  html = product('det6'); f = formOf(html, 'pref');
  assert.equal(f.get('limitBase').value, 'wash'); assert.match(html, /Max DT\/wash/);
  submit.pref(f);
  assert.equal(S.get('products', 'det6').pref.limitBase, 'wash', 'saved again: the unit shown is kept');
  // a loose product priced per kg: usual quantity and a per-kg limit
  S.put('products', { id: 'tom6', name: 'Tomatoes', category: 'produce', aliases: [], pref: {} });
  S.put('prices', { id: 'pr7', productId: 'tom6', sellerId: 'carrefour', price: 1.8, packQty: 1, packUnit: 'kg', loose: true, date: today, source: 'verified' });
  f = formOf(product('tom6'), 'pref');
  assert.equal(f.get('limitBase').value, 'kg'); assert.equal(f.get('preferredUnit').value, 'kg');
  submit.pref(f.set('preferredQty', '2').set('maxUnitPrice', '2.5'));
  let p = S.get('products', 'tom6').pref;
  assert.deepEqual([p.preferredQty, p.preferredUnit, p.limitBase, p.maxUnitPrice], [2, 'kg', 'kg', 2.5]);
  f = formOf(product('tom6'), 'pref');
  assert.deepEqual([f.get('preferredQty').value, f.get('preferredUnit').value, f.get('maxUnitPrice').value], ['2', 'kg', '2.5']);
  // the first version's exclusive-store item (strict + shop, never saved): "Only buy it at this shop" stays on through a save
  S.put('products', { id: 'v16', name: 'Ricotta', category: 'dairy', aliases: [], pref: { mode: 'strict', preferredSeller: 'carrefour' } });
  f = formOf(product('v16'), 'pref');
  assert.equal(f.get('sellerOnly').checked, true);
  submit.pref(f);
  assert.equal(prefs.prefOf(S.get('products', 'v16')).sellerOnly, true);
  // limits saved by an older version (no unit) keep the offers' unit when the form is saved
  S.put('products', { id: 'old6', name: 'Huile', category: 'pantry', aliases: [], pref: { mode: 'preferred', preferredBrand: 'Zitouna', allowBulk: true, maxUnitPrice: 20 } });
  S.put('prices', { id: 'pr8', productId: 'old6', sellerId: 'carrefour', brand: 'Zitouna', price: 18, packQty: 1, packUnit: 'l', date: today, source: 'verified' });
  f = formOf(product('old6'), 'pref');
  assert.equal(f.get('limitBase').value, 'l'); assert.equal(f.get('maxUnitPrice').value, '20');
  submit.pref(f);
  p = S.get('products', 'old6').pref;
  assert.deepEqual([p.limitBase, p.maxUnitPrice, p.mode, p.preferredBrand], ['l', 20, 'preferred', 'Zitouna']);
});

test('Plan tab: promotion chips on lines, the total and budget say what they cover, brand and seller tips have icons', () => {
  const { cart } = screens();
  const S = TS.store, A = TS.actions, today = TS.util.isoDate(new Date());
  S.put('sellers', { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1 });
  S.put('sellers', { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 });
  S.put('household', { id: 'main', convenientSellerId: 'carrefour', budget: { monthly: 750 } });
  S.put('lists', { id: 'LP', name: 'Plan' }); A.setActiveList('LP');
  const add = (id, name, unit, recs, pref) => {
    S.put('products', { id, name, category: 'pantry', aliases: [], pref: pref || {} });
    recs.forEach((r, k) => S.put('prices', Object.assign({ id: id + 'r' + k, productId: id, sellerId: 'carrefour', brand: '', packQty: 1, packUnit: 'unit', date: today, source: 'verified' }, r)));
    S.put('listItems', { id: 'li-' + id, listId: 'LP', productId: id, name, qty: 1, unit });
  };
  const lineText = (html, name) => { const i = html.indexOf('<span class="pname">' + name + '</span>'); return html.slice(i, html.indexOf('</div>', i)); };
  add('yao', 'Yaourt', 'unit', [{ price: 1.0, promo: { kind: 'multibuy', multiQty: 3, multiPrice: 2.5 } }]);
  add('hui', 'Huile', 'unit', [{ price: 6.0, date: '2026-11-20', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 15, expires: '2026-12-01' } }]);
  add('caf', 'Cafe', 'unit', [{ price: 25, promo: { kind: 'conditional', refPrice: 30, condition: 'with fidelity card' } }]);
  add('lai', 'Lait', 'unit', [{ price: 1.2, promo: { kind: 'conditional', refPrice: 1.45, condition: 'carte <b>fidélité</b>', met: true } }]);
  add('mys', 'Mystery', 'unit', []);
  let html = cart();
  assert.match(lineText(html, 'Yaourt'), />Requires buying 3</);
  assert.match(lineText(html, 'Huile'), />promo ended — regular price</);
  assert.match(lineText(html, 'Cafe'), />card price not counted</); assert.doesNotMatch(lineText(html, 'Cafe'), /promo ended/);
  assert.match(lineText(html, 'Lait'), />Only with: carte &lt;b&gt;fidélité&lt;\/b&gt;</, 'the condition is escaped');
  assert.match(html, /<div class="big">≈ /, 'old / worked-out prices: approximate');
  assert.match(html, /For 4 of 5 items — 1 with no price is not included\./);
  assert.match(html, /Budget left after this trip \(priced items only\)<\/span><b>≈ /);
  // every price current and every item priced: no '≈', nothing said about unpriced items
  S.all('listItems').filter((i) => i.listId === 'LP').forEach((i) => S.remove('listItems', i.id));
  add('riz', 'Riz', 'kg', [{ price: 3, packUnit: 'kg' }]);
  html = cart();
  assert.match(html, /<div class="big">\d/); assert.doesNotMatch(html, /not included|priced items only/);
  assert.match(html, /Budget left after this trip<\/span><b>\d/);
  // brand and seller tips
  add('les', 'Lessive', 'l', [{ brand: 'Omo', price: 20, packQty: 3, packUnit: 'l' }], { mode: 'preferred', preferredBrand: 'Persil' });
  add('oli', 'Olive oil', 'l', [{ price: 18, packUnit: 'l' }, { sellerId: 'aziza', price: 22, packUnit: 'l' }], { preferredSeller: 'aziza' });
  html = cart();
  const tipIcon = (title) => { const i = html.indexOf(title); return html.slice(html.lastIndexOf('<div class="tip">', i), i); };
  assert.ok(tipIcon('No Persil price yet').indexOf(TS.ui.icon('award')) !== -1, 'brand tip: award icon');
  assert.ok(tipIcon('Not at Aziza').indexOf(TS.ui.icon('store')) !== -1, 'seller tip: store icon');
});

test('product sheet: a multi-buy is judged on the need in washes, like the plan (Requires buying 2, you need 1)', () => {
  const s = {
    household: { budget: { monthly: 750 }, adults: 2, transport: { costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 3 } },
    sellers: [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }],
    products: [{ id: 'ariel', name: 'Lessive Ariel', category: 'cleaning' }],
    prices: [rec({ productId: 'ariel', brand: 'Ariel', price: 12, packQty: 1.5, packUnit: 'l', packUses: 40, useKind: 'wash', date: '2026-12-24',
      promo: { kind: 'multibuy', multiQty: 2, multiPrice: 20, expires: '2026-12-31' } })],
    listItems: [{ id: 'i1', listId: 'L', productId: 'ariel', name: 'Lessive Ariel', qty: 40, unit: 'wash' }],
    lists: [{ id: 'L', name: 'Home Staples List' }], inventory: [], purchases: [], events: [], recipes: []
  };
  const codes = (v) => ((v && v.flags) || []).map((f) => f.code);
  const ins = E.productInsight(s, 'ariel', s.listItems[0], NOW);
  const extra = ((ins.best.promoVerdict && ins.best.promoVerdict.flags) || []).filter((f) => f.code === 'requires-extra')[0];
  assert.ok(extra, 'the sheet flags the multi-buy: 40 washes are one 40-wash pack, not 27 packs of 1.5 L');
  assert.equal(extra.minPacks, 2);
  const line = E.planList(s, 'L', { now: NOW }).stops[0].lines[0];
  assert.ok(codes(line.promoVerdict).indexOf('requires-extra') !== -1, 'the plan line agrees with the sheet');
});
