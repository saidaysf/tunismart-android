// Engine tests — run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const TS = require('./load-engine.js');
const { util: U, units, parse, catalog, prices: P, prefs, inventory: INV, optimizer: OPT, bulk: BULK, meals: MEALS, budget: BUD, engine: E } = TS;

const NOW = new Date(2026, 11, 26); // 26 Dec 2026
const close = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ` expected ${b}, got ${a}`);
let seq = 0;
const rec = (o) => Object.assign({ id: 'r' + (++seq), productId: 'p', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'unit', date: '2026-12-20', source: 'verified', createdAt: seq }, o);
const offer = (o, category) => P.toOffer(rec(o), NOW, category);

// ---------- parsing & units ----------
test('parse: quantities, units, decimal commas and edge cases', () => {
  const p = (s) => parse.parseLine(s);
  assert.deepEqual([p('2 kg tomatoes').name, p('2 kg tomatoes').qty, p('2 kg tomatoes').unit], ['Tomatoes', 2, 'kg']);
  assert.deepEqual([p('1,5 kg pommes de terre').qty, p('1,5 kg pommes de terre').name], [1.5, 'Pommes de terre']);
  assert.deepEqual([p('500g pasta').qty, p('500g pasta').unit, p('500g pasta').name], [500, 'g', 'Pasta']);
  assert.deepEqual([p('1 L olive oil').unit, p('1 L olive oil').name], ['l', 'Olive oil']);
  assert.deepEqual([p('12 eggs').qty, p('12 eggs').unit, p('12 eggs').name], [12, null, 'Eggs']);
  assert.deepEqual([p('2 lait').qty, p('2 lait').name], [2, 'Lait']);
  assert.deepEqual([p('7up').qty, p('7up').name], [1, '7up']);
  assert.deepEqual([p('Spice mix 2').qty, p('Spice mix 2').name], [1, 'Spice mix 2']);
  assert.deepEqual([p('milk x2').qty, p('milk x2').name], [2, 'Milk']);
  assert.deepEqual([p('tomates 2kg').qty, p('tomates 2kg').unit, p('tomates 2kg').name], [2, 'kg', 'Tomates']);
  assert.deepEqual([p('3 bottles of water').qty, p('3 bottles of water').unit, p('3 bottles of water').name], [3, 'pack', 'Water']);
  assert.equal(p("1 L d'huile d'olive").name, "Huile d'olive");
  const ar = p('٣ كغ طماطم');
  assert.deepEqual([ar.qty, ar.unit, ar.name], [3, 'kg', 'طماطم']);
  assert.deepEqual(parse.splitInput('tomatoes, onions,2 kg potatoes\n1,5 kg carrots; milk'), ['tomatoes', 'onions', '2 kg potatoes', '1,5 kg carrots', 'milk']);
});

test('units: conversion to base units and price labels', () => {
  assert.deepEqual(units.toBase(500, 'g'), { qty: 0.5, base: 'kg' });
  assert.deepEqual(units.toBase(2, 'dozen'), { qty: 24, base: 'unit' });
  assert.deepEqual(units.toBase(1.5, 'Litres'), { qty: 1.5, base: 'l' });
  assert.deepEqual(units.toBase(25, 'cl'), { qty: 0.25, base: 'l' });
  assert.deepEqual(units.unitPriceLabels(5.5625, 'kg'), ['5.563 DT/kg', '0.556 DT/100 g']);
  assert.deepEqual(units.unitPriceLabels(0.6, 'wash'), ['0.600 DT/wash']);
  assert.equal(units.fmtBase(0.25, 'kg'), '250 g');
});

test('catalog: classification uses the most specific keyword', () => {
  const c = (n) => catalog.classify(n).category;
  assert.equal(c('Double concentré de tomate 800 g'), 'pantry');
  assert.equal(c('Tomatoes'), 'produce');
  assert.equal(c('Eau de Javel'), 'cleaning');
  assert.equal(c('Crème fraîche'), 'dairy');
  assert.equal(c('Hot Chocolate'), 'drinks');
  assert.equal(c('Chicken breast'), 'poultry');
  assert.equal(c('White vinegar 1 L'), 'cleaning');
  assert.deepEqual(catalog.classify('Croquettes Whiskas'), { category: 'cat', subtype: 'dry' });
  assert.deepEqual(catalog.classify('Litière agglomérante'), { category: 'cat', subtype: 'litter' });
  assert.equal(catalog.inSeason('Clementines', 12), true);
  assert.equal(catalog.inSeason('Watermelon', 12), false);
  assert.equal(catalog.inSeason('Soy milk', 12), null);
  assert.equal(catalog.isEssential({ category: 'cat', subtype: 'treats' }), false);
  assert.equal(catalog.isEssential({ category: 'cat', subtype: 'litter' }), true);
});

// ---------- prices ----------
test('prices: unit prices, per-wash prices and promotion mechanics', () => {
  close(P.unitPrices(rec({ price: 4.45, packQty: 800, packUnit: 'g' }), NOW).unitPrice, 5.5625);
  const det = P.unitPrices(rec({ price: 24, packQty: 3, packUnit: 'l', packUses: 40 }), NOW);
  close(det.unitPrice, 8); close(det.perUse, 0.6);
  const multi = rec({ price: 3, packQty: 1, packUnit: 'l', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 6, expires: '2027-01-05' } });
  close(P.effectivePackPrice(multi), 2); assert.equal(P.promoMinPacks(multi), 3);
  close(P.effectivePackPrice(rec({ price: 6, promo: { kind: 'bxgy', buy: 2, get: 1 } })), 4);
  close(P.effectivePackPrice(rec({ price: 10, promo: { kind: 'second', pct: 50 } })), 7.5);
});

test('prices: status distinguishes verified, seen, receipt, historical and estimated prices', () => {
  assert.equal(P.status(rec({ date: '2026-12-20', source: 'verified' }), NOW, 'pantry').kind, 'verified');
  const seen = P.status(rec({ date: '2026-12-05', source: 'verified' }), NOW, 'pantry');
  assert.equal(seen.kind, 'user'); assert.match(seen.label, /^Seen/);
  assert.equal(P.status(rec({ date: '2026-12-10', source: 'receipt' }), NOW, 'pantry').kind, 'receipt');
  assert.equal(P.status(rec({ date: '2026-10-01', source: 'user' }), NOW, 'pantry').kind, 'historical');
  assert.equal(P.status(rec({ date: '2026-11-30', source: 'verified' }), NOW, 'produce').kind, 'historical', 'fresh produce goes stale after 21 days');
  assert.equal(P.status(rec({ source: 'estimate' }), NOW, 'pantry').kind, 'estimate');
  assert.equal(P.status(rec({ source: 'estimate' }), NOW, 'pantry').current, false);
});

test('prices: latest offer per shop/brand/pack, expired promotions fall back honestly', () => {
  let offers = P.latestOffers([rec({ brand: 'X', price: 5, date: '2026-12-01' }), rec({ brand: 'X', price: 4.8, date: '2026-12-20' })], NOW, 'pantry');
  assert.equal(offers.length, 1); close(offers[0].effPackPrice, 4.8);
  offers = P.latestOffers([rec({ brand: 'Y', price: 3, date: '2026-12-10', promo: { kind: 'discount', refPrice: 4, expires: '2026-12-20' } })], NOW, 'pantry');
  assert.equal(offers[0].derived, 'regular-after-promo'); close(offers[0].effPackPrice, 4); assert.equal(offers[0].promo, null);
  offers = P.latestOffers([rec({ brand: 'Z', price: 4.2, date: '2026-11-20' }), rec({ brand: 'Z', price: 3, date: '2026-12-10', promo: { kind: 'discount', expires: '2026-12-20' } })], NOW, 'pantry');
  assert.equal(offers[0].derived, 'previous-regular'); close(offers[0].effPackPrice, 4.2);
});

test('promotions: genuine, inflated reference, unverified, bigger pack, extra quantity', () => {
  const hist = [rec({ brand: 'B', price: 5.0, date: '2026-11-01' }), rec({ brand: 'B', price: 5.2, date: '2026-11-20', sellerId: 'mg' }), rec({ brand: 'B', price: 5.1, date: '2026-12-05' })];
  const promo = rec({ brand: 'B', price: 4.2, date: '2026-12-22', promo: { kind: 'discount', refPrice: 5.2 } });
  let v = P.evaluatePromotion(P.toOffer(promo, NOW), { now: NOW, records: hist.concat([promo]) });
  assert.equal(v.verdict, 'genuine'); close(v.realSavingPct, (5.1 - 4.2) / 5.1);
  assert.ok(!v.flags.some((f) => f.code === 'inflated-reference'));

  const fake = rec({ brand: 'B', price: 4.9, date: '2026-12-22', promo: { kind: 'discount', refPrice: 7.0 } });
  v = P.evaluatePromotion(P.toOffer(fake, NOW), { now: NOW, records: hist.concat([fake]) });
  assert.equal(v.verdict, 'weak'); assert.ok(v.flags.some((f) => f.code === 'inflated-reference')); close(v.claimedSavingPct, 0.3);

  const lone = rec({ brand: 'New', price: 3, promo: { kind: 'discount', refPrice: 4 } });
  v = P.evaluatePromotion(P.toOffer(lone, NOW), { now: NOW, records: [lone] });
  assert.equal(v.verdict, 'unverified'); assert.match(v.label, /not verified/);

  const small = offer({ brand: 'S', price: 2.0, packQty: 1, packUnit: 'l' });
  const big = rec({ brand: 'S', price: 6.6, packQty: 3, packUnit: 'l', promo: { kind: 'discount', refPrice: 7.5 } });
  v = P.evaluatePromotion(P.toOffer(big, NOW), { now: NOW, records: [big], otherOffers: [small] });
  assert.equal(v.verdict, 'not-a-deal'); assert.ok(v.flags.some((f) => f.code === 'larger-pack-worse'));

  const mb = rec({ brand: 'M', price: 3, packQty: 1, packUnit: 'l', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 6 } });
  v = P.evaluatePromotion(P.toOffer(mb, NOW), { now: NOW, records: [mb], needBase: 1, consumptionPerDay: 0.01, shelfLifeDays: 30 });
  const extra = v.flags.find((f) => f.code === 'requires-extra');
  assert.ok(extra); assert.equal(extra.wasteRisk, true);
});

// ---------- preferences ----------
test('preferences: cheapest acceptable, strict, preferred brand with substitution advice', () => {
  const offers = [
    offer({ brand: 'Ariel', price: 24, packQty: 3, packUnit: 'l', sellerId: 'carrefour' }),
    offer({ brand: 'Cheapo', price: 12, packQty: 3, packUnit: 'l', sellerId: 'mg' }),
    offer({ brand: 'Generic', price: 15, packQty: 3, packUnit: 'l', sellerId: 'droguerie' })
  ];
  let product = { id: 'p', category: 'cleaning', pref: { mode: 'cheapest', excludedBrands: ['Cheapo'] } };
  assert.equal(prefs.rankOffers(product, offers).best.offer.brand, 'Generic');

  product = { id: 'p', category: 'cleaning', pref: { mode: 'strict', preferredBrand: 'Ariel' } };
  const strict = prefs.rankOffers(product, offers);
  assert.equal(strict.best.offer.brand, 'Ariel'); assert.equal(strict.accepted.length, 1);
  assert.ok(strict.rejected.every((r) => r.reasons.includes('Not your exact product')));
  assert.equal(prefs.recommendSubstitution(product, offers, 3), null, 'strict never substitutes');

  product = { id: 'p', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Ariel' } };
  assert.deepEqual(prefs.plannableOffers(product, offers).map((o) => o.brand), ['Ariel']);
  let sub = prefs.recommendSubstitution(product, offers, 3);
  assert.equal(sub.to.brand, 'Cheapo'); close(sub.saving, 12); close(sub.pct, 0.5);

  product = { id: 'p', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Ariel', acceptedBrands: ['Generic'] } };
  sub = prefs.recommendSubstitution(product, offers, 3);
  assert.equal(sub.to.brand, 'Generic'); close(sub.saving, 9);

  product = { id: 'p', category: 'cleaning', pref: { mode: 'preferred', preferredBrand: 'Ariel', allowSubstitution: false } };
  assert.equal(prefs.recommendSubstitution(product, offers, 3), null);
});

test('preferences: quality floor for cat food and ingredient restrictions beat lower prices', () => {
  const cat = { id: 'c', category: 'cat', subtype: 'dry' };
  const offers = [
    offer({ brand: 'Premium', price: 30, packQty: 2, packUnit: 'kg', quality: 3 }),
    offer({ brand: 'Basic', price: 12, packQty: 2, packUnit: 'kg', quality: 1 }),
    offer({ brand: 'Unknown', price: 10, packQty: 2, packUnit: 'kg' })
  ];
  const r = prefs.rankOffers(cat, offers);
  assert.equal(r.best.offer.brand, 'Premium');
  assert.deepEqual(r.rejected.map((x) => x.reasons[0]).sort(), ['Below your quality level', 'Quality unknown']);

  const choc = { id: 'k', category: 'pantry', pref: { avoidIngredients: ['palm oil'] } };
  const r2 = prefs.rankOffers(choc, [offer({ brand: 'A', price: 2, ingredients: 'sugar, palm oil, cocoa' }), offer({ brand: 'B', price: 3, ingredients: 'cocoa, sugar' })]);
  assert.equal(r2.best.offer.brand, 'B'); assert.deepEqual(r2.rejected[0].reasons, ['Contains palm oil']);
});

test('preferences: pack-size and max-price limits are in washes when offers are compared per wash', () => {
  // 25 DT for 3 L / 40 washes = 0.625 DT per wash: within "max 0.80 DT per wash, packs of at least 30 washes"
  const det = { id: 'det', category: 'cleaning', pref: { maxUnitPrice: 0.8, packMin: 30 } };
  const offers = [offer({ productId: 'det', brand: 'Ariel', price: 25, packQty: 3, packUnit: 'l', packUses: 40, useKind: 'wash' }, 'cleaning')];
  const r = prefs.rankOffers(det, offers);
  assert.equal(r.base, 'wash');
  assert.deepEqual(r.rejected.map((x) => x.reasons), []);
  close(r.best.price, 0.625);
  assert.deepEqual(prefs.rankOffers({ id: 'det', category: 'cleaning', pref: { maxUnitPrice: 0.6, packMin: 50 } }, offers).rejected[0].reasons, ['Pack too small', 'Above your max price']);
  assert.deepEqual(prefs.rankOffers({ id: 'det', category: 'cleaning', pref: { packMax: 30 } }, offers).rejected[0].reasons, ['Pack too large']);
  assert.deepEqual(prefs.evaluateOffer(offer({ price: 20, packQty: 3, packUnit: 'l' }), det, null, 'wash').reasons, ['Washes per pack unknown'],
    'a per-wash limit cannot be checked on an offer without its washes');
  // A pack sold directly as "40 washes" (no washes-per-pack field) is measured by the pack itself.
  const counted = offer({ price: 20, packQty: 40, packUnit: 'wash' }, 'cleaning');
  assert.deepEqual(prefs.evaluateOffer(counted, { id: 'det', category: 'cleaning', pref: { maxUnitPrice: 0.7, packMin: 30 } }, null, 'wash').reasons, [],
    '20 DT for 40 washes = 0.50 DT per wash, 40 washes per pack');
  assert.deepEqual(prefs.evaluateOffer(counted, { id: 'det', category: 'cleaning', pref: { maxUnitPrice: 0.4, packMin: 50 } }, null, 'wash').reasons, ['Pack too small', 'Above your max price'],
    'and its limits are still enforced');
});

// ---------- optimiser ----------
const SELLERS = {
  carrefour: { id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, pluxee: true, convenient: true },
  aziza: { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2, zone: 'A', pluxee: true },
  souk: { id: 'souk', name: 'Weekly souk', type: 'souk', distanceKm: 3 },
  droguerie: { id: 'droguerie', name: 'Droguerie', type: 'droguerie', distanceKm: 1 }
};
const TRANSPORT = { costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 3 };
function basket() {
  const recs = [
    rec({ productId: 'tom', sellerId: 'carrefour', price: 1.8, packQty: 1, packUnit: 'kg', loose: true }),
    rec({ productId: 'tom', sellerId: 'souk', price: 1.2, packQty: 1, packUnit: 'kg', loose: true }),
    rec({ productId: 'pot', sellerId: 'carrefour', price: 2.0, packQty: 1, packUnit: 'kg', loose: true }),
    rec({ productId: 'pot', sellerId: 'souk', price: 1.4, packQty: 1, packUnit: 'kg', loose: true }),
    rec({ productId: 'jav', sellerId: 'carrefour', price: 4.59, packQty: 1, packUnit: 'pack' }),
    rec({ productId: 'jav', sellerId: 'droguerie', price: 3.0, packQty: 1, packUnit: 'pack' }),
    rec({ productId: 'oil', sellerId: 'carrefour', price: 18.0, packQty: 1, packUnit: 'l' }),
    rec({ productId: 'oil', sellerId: 'aziza', price: 17.5, packQty: 1, packUnit: 'l' })
  ];
  const items = [
    { id: 'i1', name: 'Tomatoes', productId: 'tom', qty: 8, unit: 'kg' },
    { id: 'i2', name: 'Potatoes', productId: 'pot', qty: 8, unit: 'kg' },
    { id: 'i3', name: 'Javel', productId: 'jav', qty: 2, unit: 'pack' },
    { id: 'i4', name: 'Olive oil', productId: 'oil', qty: 1, unit: 'l' }
  ];
  return items.map((it) => {
    const offers = P.latestOffers(recs.filter((r) => r.productId === it.productId), NOW, 'pantry');
    const c = OPT.candidatesFor(it, { id: it.productId }, offers, SELLERS, offers);
    return { id: it.id, name: it.name, need: c.need, bySeller: c.bySeller };
  });
}

test('optimiser: pack rounding, loose produce and multi-buy cost', () => {
  const paste = offer({ price: 4.45, packQty: 800, packUnit: 'g' });
  const c = OPT.costFor({ qty: 1.6, base: 'kg' }, paste);
  assert.equal(c.packs, 2); close(c.cost, 8.9);
  const kilo = OPT.costFor({ qty: 1.6, base: 'kg' }, offer({ price: 5.2, packQty: 1, packUnit: 'kg' }));
  assert.equal(kilo.packs, 2); close(kilo.cost, 10.4); close(kilo.bought, 2);
  close(OPT.costFor({ qty: 1.6, base: 'kg' }, offer({ price: 1.8, packQty: 1, packUnit: 'kg', loose: true })).cost, 2.88);
  const mb = offer({ price: 3, packQty: 1, packUnit: 'l', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 6 } });
  close(OPT.costFor({ qty: 2, base: 'l' }, mb).cost, 6, 1e-9, 'below the multi-buy quantity the regular price applies');
  close(OPT.costFor({ qty: 3, base: 'l' }, mb).cost, 6);
  // "2" packs of 800 g tomato paste becomes 1.6 kg when the product's pack size is known
  assert.deepEqual(OPT.needOf({ qty: 2, unit: 'unit' }, { packQty: 0.8, packUnit: 'kg' }, []), { qty: 1.6, base: 'kg', count: 2 });
  // "12 eggs" stays 12 eggs even if eggs are usually bought by the tray of 30
  assert.deepEqual(OPT.needOf({ qty: 12, unit: 'unit' }, { packQty: 30, packUnit: 'unit' }, []), { qty: 12, base: 'unit', count: 12 });
  assert.deepEqual(OPT.needOf({ qty: 1, unit: 'pack' }, { packQty: 30, packUnit: 'unit' }, []), { qty: 30, base: 'unit', count: 1 });
});

test('optimiser: transport-aware multi-store plan, insignificant stops are not recommended', () => {
  const plan = OPT.optimiseBasket(basket(), { sellersById: SELLERS, transport: TRANSPORT, convenientId: 'carrefour' });
  assert.deepEqual(plan.stops.map((s) => s.sellerId), ['carrefour', 'souk']);
  close(plan.goods, 47.98); close(plan.transport.cost, 2.75); close(plan.total, 50.73);
  close(plan.baseline.total, 58.58);
  close(plan.savings.gross, 9.6); close(plan.savings.extraTransport, 1.75); close(plan.savings.net, 7.85);
  assert.equal(plan.savings.kind, 'estimated');
  // the droguerie would save only 2.43 DT net (< 3 DT threshold), so it is not added
  const souk = plan.stops.find((s) => s.sellerId === 'souk');
  assert.ok(souk.netGain >= 3, 'every recommended extra stop is worth at least the threshold');

  const free = OPT.optimiseBasket(basket(), { sellersById: SELLERS, transport: Object.assign({}, TRANSPORT, { minExtraStopSaving: 0 }), convenientId: 'carrefour' });
  close(free.total, 48.05); assert.deepEqual(free.stops.map((s) => s.sellerId).sort(), ['aziza', 'droguerie', 'souk']);

  const one = OPT.optimiseBasket(basket(), { sellersById: SELLERS, transport: Object.assign({}, TRANSPORT, { maxStops: 1 }), convenientId: 'carrefour' });
  assert.deepEqual(one.stops.map((s) => s.sellerId), ['carrefour'], 'with one stop allowed, the shop that covers everything wins');
});

test('optimiser: unpriced items are reported, never invented', () => {
  const rows = basket().concat([{ id: 'i5', name: 'Mystery item', need: { qty: 1, base: 'pack' }, bySeller: {} }]);
  const plan = OPT.optimiseBasket(rows, { sellersById: SELLERS, transport: TRANSPORT, convenientId: 'carrefour' });
  assert.deepEqual(plan.unpriced, ['i5']);
  close(plan.total, 50.73, 1e-6, 'unpriced items add nothing to the totals');
});

test('optimiser: a list with no prices costs no travel; the baseline keeps the usual shop trip', () => {
  const plan = OPT.optimiseBasket([{ id: 'x1', name: 'Mystery item', need: { qty: 1, base: 'pack' }, bySeller: {} }], { sellersById: SELLERS, transport: TRANSPORT, convenientId: 'carrefour' });
  assert.deepEqual(plan.unpriced, ['x1']);
  close(plan.transport.cost, 0); close(plan.total, 0); assert.equal(plan.transport.stops, 0);
  assert.ok(plan.stops.every((s) => !s.lines.length), 'no stop to show');
  close(plan.baseline.transport.cost, 0); close(plan.savings.extraTransport, 0); close(plan.savings.net, 0);
  // usual shop with no known prices: the plan pays only for the shops it uses, the baseline still costs its trip (2 × 1 km × 0.25 + 0.5)
  const rows = basket().map((r) => Object.assign({}, r, { bySeller: Object.fromEntries(Object.entries(r.bySeller).filter(([sid]) => sid !== 'carrefour')) }));
  const p2 = OPT.optimiseBasket(rows, { sellersById: SELLERS, transport: TRANSPORT, convenientId: 'carrefour' });
  assert.ok(p2.stops.length && p2.stops.every((s) => s.lines.length), 'every planned stop gets lines');
  close(p2.baseline.transport.cost, 1); close(p2.savings.extraTransport, p2.transport.cost - 1);
});

test('optimiser: each line carries the unit price actually paid', () => {
  // "3 for 10 DT", regular 4 DT: one costs 4 DT, so 4 DT/unit — not the 3.333 deal price
  const mb = offer({ price: 4, packQty: 1, packUnit: 'unit', promo: { kind: 'multibuy', multiQty: 3, multiPrice: 10 } });
  let c = OPT.costFor({ qty: 1, base: 'unit' }, mb);
  close(c.cost, 4); close(c.unitCost, 4); assert.equal(c.unitBase, 'unit');
  c = OPT.costFor({ qty: 3, base: 'unit' }, mb);
  close(c.cost, 10); close(c.unitCost, 10 / 3);
  close(OPT.costFor({ qty: 1.6, base: 'kg' }, offer({ price: 1.8, packQty: 1, packUnit: 'kg', loose: true })).unitCost, 1.8);
  close(OPT.costFor({ qty: 1.6, base: 'kg' }, offer({ price: 4.45, packQty: 800, packUnit: 'g' })).unitCost, 5.5625);
  c = OPT.costFor({ qty: 40, base: 'wash' }, offer({ price: 25, packQty: 3, packUnit: 'l', packUses: 40 }));
  close(c.unitCost, 0.625); assert.equal(c.unitBase, 'wash');
  const plan = OPT.optimiseBasket(basket(), { sellersById: SELLERS, transport: TRANSPORT, convenientId: 'carrefour' });
  plan.stops.forEach((st) => st.lines.forEach((l) => close(l.unitCost * l.bought, l.cost, 1e-9, l.name)));
});

test('optimiser: transport cost groups shops of the same area', () => {
  const s = { a: { id: 'a', distanceKm: 4, zone: 'North' }, b: { id: 'b', distanceKm: 3, zone: 'North' }, c: { id: 'c', distanceKm: 1 }, o: { id: 'o', type: 'online', deliveryFee: 7 } };
  const t = OPT.transportCost(['a', 'b', 'c', 'o'], s, { costPerKm: 0.5, perStopCost: 0 });
  close(t.km, 9); close(t.cost, 4.5 + 7); assert.equal(t.stops, 3);
  assert.deepEqual(OPT.routeOrder(['o', 'a', 'c', 'b'], s), ['c', 'b', 'a', 'o']);
});

// ---------- inventory ----------
test('inventory: stock, learned consumption, coverage, duplicates, restock and expiry', () => {
  const inv = [
    { id: 'e1', productId: 'ric', qty: 500, unit: 'g', expiry: '2026-12-28' },
    { id: 'e2', productId: 'ric', qty: 0.25, unit: 'kg', expiry: '2027-01-10' },
    { id: 'e3', productId: 'pot', qty: 3, unit: 'kg' }
  ];
  close(INV.stockOf('ric', inv).qty, 0.75);
  const purchases = ['2026-11-01', '2026-11-15', '2026-12-01'].map((d, i) => ({ id: 'pp' + i, date: d, lines: [{ productId: 'pot', qtyBase: 2, base: 'kg' }] }));
  const rate = INV.consumptionRate({ id: 'pot' }, { now: NOW, purchases });
  assert.equal(rate.source, 'learned'); close(rate.perDay, 4 / 30);
  const dup = INV.duplicateCheck({ id: 'pot' }, inv, { now: NOW, purchases });
  assert.equal(dup.level, 'plenty'); close(dup.coverageDays, 22.5);
  close(INV.restockNeed({}, 1, 0.2, { horizonDays: 14, safetyDays: 3 }).need, 2.4);
  assert.deepEqual(INV.expiringSoon(inv, NOW, 4).map((x) => [x.entry.id, x.daysLeft]), [['e1', 2]]);
  assert.equal(INV.duplicateCheck({ id: 'none' }, inv, { now: NOW }).level, 'none');
});

// ---------- bulk ----------
test('bulk: recommends only useful, safe stock-ups', () => {
  const reg = offer({ price: 3, packQty: 1, packUnit: 'l' });
  const big = offer({ price: 11, packQty: 5, packUnit: 'l' });
  let v = BULK.bulkValue({ product: { category: 'cleaning' }, regular: reg, bulk: big, perDay: 0.1, stockBase: 0 });
  assert.equal(v.recommend, true); close(v.saving, 4); close(v.daysToUse, 50);
  v = BULK.bulkValue({ product: { category: 'dairy' }, regular: offer({ price: 3, packQty: 1, packUnit: 'kg' }), bulk: offer({ price: 11, packQty: 5, packUnit: 'kg' }), perDay: 0.1 });
  assert.equal(v.recommend, false); assert.match(v.reasons[0], /risk of waste/);
  v = BULK.bulkValue({ product: { category: 'cleaning' }, regular: reg, bulk: offer({ price: 16, packQty: 5, packUnit: 'l' }), perDay: 0.1 });
  assert.equal(v.recommend, false);
  v = BULK.bulkValue({ product: { category: 'cleaning', pref: { allowBulk: false } }, regular: reg, bulk: big, perDay: 0.1 });
  assert.equal(v.recommend, false);
  v = BULK.bulkValue({ product: { category: 'cleaning' }, regular: reg, bulk: big, perDay: 0.1, cashAvailable: 5 });
  assert.equal(v.recommend, false);
});

// ---------- meals ----------
test('meals: recipe cost per portion with missing prices reported', () => {
  const products = [
    { id: 'len', name: 'Lentils' }, { id: 'oni', name: 'Onions' }, { id: 'car', name: 'Carrots' },
    { id: 'pas', name: 'Double concentré de tomate' }, { id: 'cum', name: 'Cumin' }, { id: 'oil', name: 'Olive oil' }
  ];
  const priceTable = { len: [3.2, 'kg'], oni: [1.4, 'kg'], car: [1.5, 'kg'], pas: [5.5625, 'kg'], oil: [18, 'l'] };
  const priceOf = (p) => priceTable[p.id] ? { unitPrice: priceTable[p.id][0], base: priceTable[p.id][1], status: { weight: 1 } } : null;
  const adas = catalog.STARTER_RECIPES.find((r) => r.id === 'r_adas');
  const c = MEALS.recipeCost(adas, { products, priceOf, people: 2, inventory: [{ productId: 'len', qty: 0.1, unit: 'kg' }], month: 12 });
  close(c.total, 2.0725); close(c.perPortion, 1.03625); assert.deepEqual(c.missing, ['Cumin']);
  close(c.cashNeeded, 2.0725 - 0.32, 1e-9, '100 g of lentils already at home');

  const plan = MEALS.weeklyPlan(catalog.STARTER_RECIPES, { products, priceOf, people: 2, month: 12, days: 7 });
  assert.equal(plan.slots.length, 7);
  const counts = {};
  plan.slots.forEach((s) => { counts[s.recipeId] = (counts[s.recipeId] || 0) + 1; });
  assert.ok(Object.values(counts).every((n) => n <= 2), 'no recipe more than twice a week');
  for (let i = 1; i < plan.slots.length; i++) {
    const a = catalog.STARTER_RECIPES.find((r) => r.id === plan.slots[i - 1].recipeId), b = catalog.STARTER_RECIPES.find((r) => r.id === plan.slots[i].recipeId);
    assert.notEqual(a.protein, b.protein, 'protein rotates day to day');
  }
  assert.deepEqual(MEALS.weeklyPlan(catalog.STARTER_RECIPES, { products, priceOf, people: 2, month: 12 }).slots.map((s) => s.recipeId), plan.slots.map((s) => s.recipeId), 'deterministic');
});

// ---------- budget & savings ----------
test('budget: monthly totals, Pluxee/cash, measured vs estimated savings, no double counting', () => {
  const purchases = [
    { id: 'a', date: '2026-12-05', sellerId: 'souk', tripId: 't1', total: 50, payments: { cash: 20, pluxee: 30 }, transport: { extra: 1.5 },
      lines: [{ category: 'produce', cost: 30, saving: { amount: 2, kind: 'measured', reason: 'cheaper-shop' } }, { category: 'cleaning', cost: 20, saving: { amount: 1, kind: 'estimated', reason: 'promotion' } }] },
    { id: 'b', date: '2026-12-05', sellerId: 'carrefour', tripId: 't1', total: 10, payments: { cash: 10 }, transport: { extra: 1.5 }, lines: [{ category: 'pantry', cost: 10 }] },
    { id: 'c', date: '2026-11-20', sellerId: 'carrefour', total: 400, payments: { cash: 400 }, lines: [] }
  ];
  const events = [{ type: 'avoided', amount: 5, date: '2026-12-10' }];
  const s = BUD.monthSummary({ now: NOW, household: { budget: { monthly: 750 }, adults: 2, pluxeeMonthly: 210 }, purchases, events });
  close(s.spent, 60); close(s.remaining, 690);
  assert.deepEqual(s.byPayment, { cash: 30, pluxee: 30, card: 0 });
  close(s.savings.measured, 2); close(s.savings.estimated, 6); close(s.savings.transportExtra, 1.5, 1e-9, 'one trip, transport counted once'); close(s.savings.net, 6.5);
  // Updated for A5/A6: no fully recorded month and no stock snapshot yet → no forecast (never spent ÷ day × 31);
  // November (one trip, started on the 20th) is partly recorded, so it cannot be the "lowest" month.
  close(s.daily, 60 / 26); assert.equal(s.projected, null); assert.equal(s.trips, 1);
  close(s.pluxee.remaining, 180);
  const h = BUD.monthHistory(purchases, NOW);
  assert.equal(h.lowest, null); assert.equal(h.months.find((m) => m.month === '2026-11').partial, true);
});

test('budget: per adult per day is a daily figure, the month per adult stays separate', () => {
  // day 20, 600 DT spent, 2 adults: 30 DT a day, 15 DT per adult a day, 300 DT per adult this month
  const day20 = new Date(2026, 11, 20);
  let s = BUD.monthSummary({ now: day20, household: { adults: 2 }, purchases: [{ id: 'a', date: '2026-12-05', total: 600, lines: [{ category: 'pantry', cost: 600 }] }] });
  close(s.daily, 30); close(s.perPersonDaily, 15); close(s.perPerson, 300);
  s = BUD.monthSummary({ now: day20, household: { adults: 2 }, purchases: [{ id: 'a', date: '2026-12-05', total: 600, lines: [{ category: 'pantry', cost: 560 }, { category: 'cat', cost: 40 }] }] });
  close(s.perPerson, 280, 1e-9, 'cats are not counted per adult'); close(s.perPersonDaily, 14);
});

test('budget: line saving is measured only with a confirmed price and an observed reference', () => {
  const records = [rec({ productId: 'tom', sellerId: 'carrefour', price: 5, packQty: 1, packUnit: 'kg', source: 'verified', date: '2026-12-20' })];
  const line = { productId: 'tom', sellerId: 'souk', qtyBase: 2, base: 'kg', cost: 6, priceConfirmed: true };
  let s = BUD.lineSaving(line, { now: NOW, records, baselineSellerId: 'carrefour' });
  close(s.amount, 4); assert.equal(s.kind, 'measured'); assert.equal(s.reason, 'cheaper-shop');
  s = BUD.lineSaving(Object.assign({}, line, { priceConfirmed: false }), { now: NOW, records, baselineSellerId: 'carrefour' });
  assert.equal(s.kind, 'estimated');
  assert.equal(BUD.lineSaving(Object.assign({}, line, { cost: 12 }), { now: NOW, records, baselineSellerId: 'carrefour' }), null, 'no saving when it cost more');
  assert.equal(BUD.lineSaving(line, { now: NOW, records: [], baselineSellerId: 'carrefour' }), null, 'no reference price, no claimed saving');
});

// ---------- engine facade ----------
function snapshot() {
  const products = [
    { id: 'tom', name: 'Tomatoes', category: 'produce' }, { id: 'pot', name: 'Potatoes', category: 'produce' },
    { id: 'jav', name: 'Eau de Javel', category: 'cleaning', consumptionPerWeek: 0.5 }, { id: 'oil', name: 'Olive oil', category: 'pantry' },
    { id: 'wm', name: 'Watermelon', category: 'produce' }
  ];
  const prices = [
    rec({ productId: 'tom', sellerId: 'carrefour', price: 1.8, packUnit: 'kg', loose: true }), rec({ productId: 'tom', sellerId: 'souk', price: 1.2, packUnit: 'kg', loose: true }),
    rec({ productId: 'pot', sellerId: 'carrefour', price: 2.0, packUnit: 'kg', loose: true }), rec({ productId: 'pot', sellerId: 'souk', price: 1.4, packUnit: 'kg', loose: true }),
    rec({ productId: 'jav', sellerId: 'carrefour', price: 4.59, packUnit: 'pack' }), rec({ productId: 'jav', sellerId: 'droguerie', price: 3.0, packUnit: 'pack' }),
    rec({ productId: 'oil', sellerId: 'carrefour', price: 18.0, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', price: 17.5, packUnit: 'l' })
  ];
  const listItems = [
    { id: 'i1', listId: 'L', productId: 'tom', name: 'Tomatoes', qty: 8, unit: 'kg' }, { id: 'i2', listId: 'L', productId: 'pot', name: 'Potatoes', qty: 8, unit: 'kg' },
    { id: 'i3', listId: 'L', productId: 'jav', name: 'Eau de Javel', qty: 2, unit: 'pack' }, { id: 'i4', listId: 'L', productId: 'oil', name: 'Olive oil', qty: 1, unit: 'l' },
    { id: 'i5', listId: 'L', productId: 'wm', name: 'Watermelon', qty: 1, unit: 'unit' }, { id: 'i6', listId: 'L', productId: 'oil', name: 'Olive oil', qty: 1, unit: 'l', done: true }
  ];
  return {
    household: { budget: { monthly: 750 }, adults: 2, pluxeeMonthly: 210, transport: TRANSPORT },
    sellers: Object.values(SELLERS), products, prices, listItems, lists: [{ id: 'L', name: 'Home Staples List' }],
    inventory: [{ id: 'e1', productId: 'jav', qty: 5, unit: 'pack', location: 'cleaning' }], purchases: [], events: [], recipes: []
  };
}

test('engine: plan for a list — stops, unpriced items, tips, Pluxee split, confidence', () => {
  const s = snapshot();
  const plan = E.planList(s, 'L', { now: NOW });
  assert.deepEqual(plan.stops.map((x) => x.sellerId), ['carrefour', 'souk']);
  assert.deepEqual(plan.unpriced, ['i5']);
  assert.equal(plan.doneItems.length, 1);
  const types = plan.tips.map((t) => t.type);
  assert.ok(types.includes('stock'), 'javel already at home (70 days)');
  assert.ok(types.includes('season'), 'watermelon out of season in December');
  close(plan.pluxee.eligible, 18, 1e-9, 'only food at Pluxee shops'); close(plan.pluxee.suggested, 18);
  assert.equal(plan.confidence.kinds.verified, 4);
  assert.equal(E.matchProduct(s, 'tomatoes').id, 'tom');
  assert.equal(E.checkAdd(s, s.products[2], 'L', NOW).stock.level, 'plenty');
});

test('engine: product insight ranks offers and explains rejections', () => {
  const s = snapshot();
  s.products[3].pref = { mode: 'cheapest', excludedSellers: ['aziza'] };
  const ins = E.productInsight(s, 'oil', s.listItems[3], NOW);
  assert.equal(ins.best.seller.id, 'carrefour');
  assert.deepEqual(ins.rejected.map((r) => r.reasons[0]), ['Shop excluded']);
  assert.equal(ins.records.length, 2);
});

test('engine: per-wash limits keep a detergent priced in the plan', () => {
  const s = snapshot();
  s.products.push({ id: 'det', name: 'Lessive', category: 'cleaning', pref: { maxUnitPrice: 0.8, packMin: 30 } });
  s.prices = s.prices.concat([rec({ productId: 'det', sellerId: 'carrefour', brand: 'Ariel', price: 25, packQty: 3, packUnit: 'l', packUses: 40, useKind: 'wash' })]);
  s.listItems = s.listItems.concat([{ id: 'd1', listId: 'L', productId: 'det', name: 'Lessive', qty: 1, unit: 'pack' }]);
  const plan = E.planList(s, 'L', { now: NOW });
  assert.ok(!plan.unpriced.includes('d1'), 'the detergent has a usable price');
  const line = plan.stops.flatMap((st) => st.lines).find((l) => l.itemId === 'd1');
  close(line.cost, 25); close(line.unitCost, 0.625); assert.equal(line.unitBase, 'wash');
});

test('engine: a swap tip offers the switch only when there is a brand to switch to', () => {
  const s = snapshot();
  s.products[3].pref = { mode: 'preferred', preferredBrand: 'Olivia' };
  s.prices = s.prices.filter((r) => r.productId !== 'oil').concat([
    rec({ productId: 'oil', sellerId: 'carrefour', brand: 'Olivia', price: 24, packUnit: 'l' }), rec({ productId: 'oil', sellerId: 'aziza', brand: '', price: 17.5, packUnit: 'l' })
  ]);
  let tip = E.planList(s, 'L', { now: NOW }).tips.find((t) => t.type === 'swap');
  assert.ok(tip, 'the cheaper unbranded oil is still suggested'); assert.equal(tip.action, null);
  s.prices = s.prices.map((r) => (r.productId === 'oil' && !r.brand ? Object.assign({}, r, { brand: 'Zitouna' }) : r));
  tip = E.planList(s, 'L', { now: NOW }).tips.find((t) => t.type === 'swap');
  assert.deepEqual(tip.action, { kind: 'swap', brand: 'Zitouna' });
});
