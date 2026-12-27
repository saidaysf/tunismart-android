// Add Items suggestions — the local search (TS.search) and its synonym table (TS.synonyms). Run with:  node --test
// Pure engine code on small synthetic households (invented prices; nothing leaves this process).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const TS = require('./load-engine.js');
const SR = TS.search;

const NOW = new Date(2026, 11, 27, 10, 0, 0);
const DAY = 86400000;
const iso = (daysAgo) => TS.util.isoDate(new Date(NOW.getTime() - daysAgo * DAY));
const sellers = TS.catalog.DEFAULT_SELLERS.map((s) => Object.assign({}, s));
let n = 0;
function product(name, extra) { return Object.assign({ id: 'p_' + (++n), name, category: 'pantry', brand: '', aliases: [], pref: {}, createdAt: 1 }, extra || {}); }
function price(p, sellerId, brand, value, packQty, packUnit, extra) {
  return Object.assign({ id: 'r_' + (++n), productId: p.id, sellerId, brand: brand || '', variant: '', price: value, packQty, packUnit, source: 'verified', date: iso(1), createdAt: 1 }, extra || {});
}
function snap(parts) {
  return Object.assign({ products: [], prices: [], sellers, images: [], listItems: [], purchases: [], lists: [] }, parts);
}
function search(s, q, limit) { return SR.query(SR.build(s, { now: NOW }), q, { limit: limit || 8 }); }
const first = (rows) => rows[0] || {};

// A household with a few staples (names as households type them, in several languages).
const lait = product('Lait', { category: 'dairy' });
const huile = product('Huile végétale');
const tomates = product('Tomates', { category: 'produce' });
const pommes = product('Pommes', { category: 'produce' });
const pdt = product('Pommes de terre', { category: 'produce' });
const oeufs = product('Œufs', { category: 'dairy' });
const pates = product('Pâtes');
const riz = product('أرز');
const javel = product('Eau de Javel', { category: 'cleaning' });
const eau = product('Eau minérale 1,5 L', { category: 'drinks' });
const coco = product('Lait de coco');
const laitue = product('Laitue', { category: 'produce' });
const base = snap({
  products: [lait, huile, tomates, pommes, pdt, oeufs, pates, riz, javel, eau, coco, laitue],
  prices: [
    price(lait, 'carrefour', 'Délice', 1.45, 1, 'l'),
    price(lait, 'carrefour', 'Vitalait', 1.3, 1, 'l'),
    price(lait, 'aziza', 'Délice', 2.6, 2, 'l'),
    price(huile, 'mg', 'Safia', 12.5, 5, 'l'),
    price(huile, 'mg', 'Safia', 2.9, 1, 'l'),
    price(tomates, 'carrefour', '', 1.8, 1, 'kg', { loose: true })
  ]
});

test('Search: French, English, Arabic and Tunisian (derja) words find the household\'s product, the product row first', () => {
  ['lait', 'Lait', 'milk', 'حليب', 'الحليب', 'حَلِيب', '7lib', 'hlib'].forEach((q) => {
    const r = first(search(base, q));
    assert.deepEqual([r.productId, r.kind, r.tier], [lait.id, 'product', 5], q);
  });
  ['huile', 'oil', 'zit', 'زيت'].forEach((q) => assert.equal(first(search(base, q)).productId, huile.id, q));
  ['riz', 'rice', 'ارز', 'الأرز', 'رز'].forEach((q) => assert.equal(first(search(base, q)).productId, riz.id, q));
  ['bleach', 'javel', 'jafel', 'جافال'].forEach((q) => assert.equal(first(search(base, q)).productId, javel.id, q));
});

test('Search: accents, œ, capitals and plurals do not matter', () => {
  ['oeufs', 'œuf', 'OEUF', 'Œufs', 'eggs', 'بيض', '3dham'].forEach((q) => assert.equal(first(search(base, q)).productId, oeufs.id, q));
  ['pates', 'pâtes', 'PATES', 'pâte', 'pasta', 'makrouna'].forEach((q) => assert.equal(first(search(base, q)).productId, pates.id, q));
  ['tomate', 'tomates', 'TOMATES', 'tomato', 'tomatoes', 'tmatem', 'طماطم'].forEach((q) => assert.equal(first(search(base, q)).productId, tomates.id, q));
});

test('Search: synonym phrases are read whole ("pomme de terre" is not an apple, "eau de javel" is not water)', () => {
  ['pomme de terre', 'pommes de terre', 'potato', 'batata'].forEach((q) => assert.equal(first(search(base, q)).productId, pdt.id, q));
  const pomme = search(base, 'pomme').map((r) => r.productId);
  assert.equal(pomme[0], pommes.id, 'the apples (exact) before the potatoes (prefix)');
  assert.ok(pomme.indexOf(pdt.id) > 0);
  assert.equal(first(search(base, 'apple')).productId, pommes.id);
  assert.ok(search(base, 'apple').every((r) => r.productId !== pdt.id), 'an apple is not a potato');
  assert.ok(search(base, 'water').every((r) => r.productId !== javel.id), 'water is not bleach');
  assert.equal(first(search(base, 'water')).productId, eau.id);
});

test('Search: exact first, then prefix, then contains, then one typo (5 letters or more)', () => {
  const rows = search(base, 'lait');
  assert.equal(rows[0].productId, lait.id);
  assert.ok(rows.findIndex((r) => r.productId === coco.id) > rows.findIndex((r) => r.productId === lait.id));
  assert.ok(rows.some((r) => r.productId === laitue.id), 'Laitue starts with "lait"');
  assert.equal(first(search(base, 'lai')).tier, 4, 'prefix');
  assert.equal(first(search(base, 'tomatte')).productId, tomates.id, 'one letter too many');
  assert.equal(first(search(base, 'tomatte')).tier, 1);
  assert.equal(first(search(base, 'pomes')).productId, pommes.id, 'one letter missing');
  assert.deepEqual(search(base, 'lsit'), [], 'no typo allowed under 5 letters ("lsit" is not "lait")');
  const pumpkin = product('Citrouille', { category: 'produce' }), withPumpkin = snap({ products: [pumpkin] });
  assert.deepEqual(search(withPumpkin, 'citron'), [], 'a lemon is not the start of a pumpkin');
  assert.equal(first(search(withPumpkin, 'citrouile')).productId, pumpkin.id, 'one letter missing');
  assert.deepEqual(search(withPumpkin, 'javel citron'), [], 'no alternative on a typo');
  assert.equal(first(search(base, 'minerale')).productId, eau.id, 'a word inside the name');
  assert.equal(first(search(base, 'inerale')).tier, 2, 'contains');
});

test('Search: brands and each pack size are separate rows; the shop is never part of a row', () => {
  const rows = search(base, 'lait delice');
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.kind, r.brand, r.sizeLabel]).sort(), [['variant', 'Délice', '1 L'], ['variant', 'Délice', '2 L']]);
  assert.deepEqual(search(base, 'delice lait').slice(0, 2).map((r) => r.brand), ['Délice', 'Délice']);
  const all = search(base, 'lait', 10).filter((r) => r.productId === lait.id);
  assert.deepEqual(all.map((r) => r.kind), ['product', 'variant', 'variant', 'variant']);
  assert.equal(all.filter((r) => r.brand === 'Délice').length, 2, 'Délice 1 L and Délice 2 L');
  assert.equal(first(search(base, 'vitalait')).brand, 'Vitalait');
  const v = all.filter((r) => r.brand === 'Délice' && r.sizeLabel === '1 L')[0];
  assert.deepEqual([v.price, v.priceLabel, v.unitPriceLabel, v.sellerId, v.sellerName, v.statusKind, v.packQty, v.packUnit],
    [1.45, '1.450 DT', '1.450 DT/L', 'carrefour', 'Carrefour', 'verified', 1, 'l']);
  // The product row shows the best accepted price over its variants.
  assert.deepEqual([all[0].price, all[0].sellerId, all[0].statusLabel], [1.3, 'carrefour', 'Verified · yesterday']);
  // Loose goods: a price per kg, no pack row of their own.
  const t = search(base, 'tomates');
  assert.deepEqual(t.map((r) => [r.kind, r.priceLabel]), [['product', '1.800 DT/kg']]);
});

test('Search: a size typed ("lait 2l", "huile 5 l") puts that pack size first, and keeps the other sizes', () => {
  const two = search(base, 'lait 2l');
  assert.deepEqual([two[0].brand, two[0].sizeLabel], ['Délice', '2 L']);
  assert.ok(two.some((r) => r.sizeLabel === '1 L'));
  const five = search(base, 'huile 5 l');
  assert.deepEqual([five[0].brand, five[0].sizeLabel], ['Safia', '5 L']);
  assert.deepEqual([first(search(base, 'huile 1 l')).sizeLabel], ['1 L']);
  assert.equal(SR.parseQuery('2 kg tom').key, 'tom', 'the quantity typed is not searched');
  assert.equal(first(search(base, '2 kg tomates')).productId, tomates.id);
});

test('Search: the history reorders rows of the same rank — what was bought and listed lately comes first', () => {
  const a = product('Savon Alep', { category: 'personal' }), m = product('Savon Marseille', { category: 'personal' });
  const s0 = snap({ products: [a, m] });
  assert.deepEqual(search(s0, 'savon').map((r) => r.name), ['Savon Alep', 'Savon Marseille']);
  const s1 = snap({
    products: [a, m],
    purchases: [{ id: 'pu1', date: iso(3), lines: [{ productId: m.id, qty: 1 }], createdAt: 1 }],
    listItems: [{ id: 'li1', listId: 'l1', productId: m.id, name: m.name, qty: 1, unit: 'unit', createdAt: NOW.getTime() - DAY }]
  });
  assert.deepEqual(search(s1, 'savon').map((r) => r.name), ['Savon Marseille', 'Savon Alep']);
  // A brand bought before without any price recorded: its own row, said honestly ("Bought …"), no price.
  const s2 = snap({ products: [lait], purchases: [{ id: 'pu2', date: iso(10), lines: [{ productId: lait.id, brand: 'Jaouda', qty: 2 }], createdAt: 1 }] });
  const h = search(s2, 'lait jaouda')[0];
  assert.deepEqual([h.kind, h.brand, h.price, h.statusLabel], ['history', 'Jaouda', null, 'Bought 10 d ago']);
});

test('Search: a price is never shown better than it is — trusted statuses first, otherwise the row says what it is', () => {
  const sel = product('Sel');
  const s = snap({
    products: [sel],
    prices: [price(sel, 'carrefour', '', 0.5, 1, 'kg', { source: 'estimate' }), price(sel, 'aziza', '', 0.7, 1, 'kg', { source: 'receipt' })]
  });
  const r = first(search(s, 'sel'));
  assert.deepEqual([r.price, r.sellerId, r.statusKind], [0.7, 'aziza', 'receipt'], 'the receipt, not the cheaper estimate');
  const only = snap({ products: [sel], prices: [price(sel, 'carrefour', '', 0.5, 1, 'kg', { source: 'estimate' })] });
  const e = first(search(only, 'sel'));
  assert.deepEqual([e.price, e.statusKind, e.statusLabel], [0.5, 'estimate', 'Estimate']);
  const old = snap({ products: [sel], prices: [price(sel, 'carrefour', '', 0.5, 1, 'kg', { date: iso(400) })] });
  assert.equal(first(search(old, 'sel')).statusKind, 'historical');
  const none = first(search(snap({ products: [sel] }), 'sel'));
  assert.deepEqual([none.price, none.statusLabel], [null, 'No price yet']);
  // An active promotion carries its verdict label.
  const promo = snap({ products: [sel], prices: [price(sel, 'carrefour', '', 0.4, 1, 'kg', { promo: { kind: 'discount', refPrice: 0.6, expires: iso(-5) } })] });
  const pr = first(search(promo, 'sel'));
  assert.ok(pr.promo && pr.promo.label, 'promotion label');
});

test('Search: the Open Food Facts name and brands of the product\'s photo, its other names and preferred brands are searched', () => {
  const p = product('Lait UHT', { imageId: 'img1', aliases: ['lben'], pref: { preferredBrand: 'Candia' } });
  const s = snap({ products: [p], images: [{ id: 'img1', productId: p.id, offName: 'Lait demi-écrémé stérilisé', offBrands: ['xx:jaouda'], match: 'suggested' }] });
  ['ecreme', 'jaouda', 'lben', 'candia'].forEach((q) => assert.equal(first(search(s, q)).productId, p.id, q));
  assert.equal(first(search(s, 'lait')).imageSuggested, true);
});

test('Search: nothing for empty or too short text; words that are not all found give the closest rows', () => {
  ['', ' ', 'l', '2 kg', '3'].forEach((q) => assert.deepEqual(search(base, q), [], JSON.stringify(q)));
  assert.deepEqual(SR.query(null, 'lait'), []);
  const r = search(base, 'lait chocolat');
  assert.ok(r.length && r.every((x) => x.partial && x.tier === 0), 'alternatives, marked partial');
  assert.deepEqual(search(base, 'xyzzyq'), []);
});

test('Search: the index is kept while the snapshot is the same, and rebuilt for a change or a new day', () => {
  const i1 = SR.build(base, { now: NOW });
  assert.equal(SR.build(base, { now: new Date(NOW.getTime() + 3600000) }), i1, 'same day, same arrays');
  const changed = Object.assign({}, base, { listItems: [{ id: 'x', productId: lait.id, createdAt: NOW.getTime() }] });
  const i2 = SR.build(changed, { now: NOW });
  assert.notEqual(i2, i1);
  assert.notEqual(SR.build(changed, { now: new Date(NOW.getTime() + 2 * DAY) }), i2, 'a new day: price ages change');
});

test('Search helpers: sizes, names for picked products, French words for Open Food Facts', () => {
  assert.deepEqual(['1 L', '500g', '1,5 kg', '6 x 1,5 L', '25cl', 'حليب 1لتر'].map((t) => { const z = SR.parseSize(t); return [z.packQty, z.packUnit]; }),
    [[1, 'l'], [500, 'g'], [1.5, 'kg'], [9, 'l'], [25, 'cl'], [1, 'l']]);
  assert.equal(SR.parseSize('Lait'), null);
  assert.equal(SR.parseSize('7up'), null);
  assert.equal(SR.cleanName('LAIT DEMI ECREME DELICE 1L', 'Délice'), 'Lait demi ecreme');
  assert.equal(SR.cleanName('Huile de tournesol Safia 1 L', 'Safia'), 'Huile de tournesol');
  assert.equal(SR.cleanName('Délice', 'Délice'), 'Délice', 'a name that is only the brand stays');
  assert.deepEqual(['7lib', 'milk', 'حليب', 'zit', 'zit zitoun', 'lait', 'pomme de terre', 'javel', 'javelle', 'chocapic'].map(SR.toFrench),
    ['lait', 'lait', 'lait', 'huile', 'huile olive', 'lait', 'pomme terre', 'javel', 'eau javel', 'chocapic']);
  assert.equal(SR.isPartialWord(SR.build(base, { now: NOW }), 'lai'), true);
  assert.equal(SR.isPartialWord(SR.build(base, { now: NOW }), 'lait'), false);
  assert.equal(SR.isPartialWord(SR.build(base, { now: NOW }), 'chocapic'), false);
});

test('Synonyms: data only, 120+ groups in French first, the examples of the brief, no brand names', () => {
  const g = TS.synonyms.groups;
  assert.ok(g.length >= 120 && g.length <= 260, g.length + ' groups');
  g.forEach((grp) => {
    assert.ok(Array.isArray(grp) && grp.length >= 2, JSON.stringify(grp));
    assert.equal(new Set(grp).size, grp.length, 'no duplicate in ' + grp[0]);
    assert.ok(grp.some((t) => /[\u0600-\u06ff]/.test(t)), 'an Arabic name for ' + grp[0]);
  });
  const has = (...words) => g.some((grp) => words.every((w) => grp.indexOf(w) !== -1));
  [['lait', 'milk', '7lib', 'hlib', 'حليب'], ['huile', 'oil', 'zit'], ['sucre', 'sugar', 'sokkor'], ['farine', 'flour', 'faryna'], ['oeufs', 'eggs'],
    ['tomate', 'tomato', 'tmatem'], ['pomme de terre', 'potato', 'batata'], ['poulet', 'chicken', 'djej'], ['eau', 'water'], ['cafe', 'coffee', 'kahwa', '9ahwa'],
    ['pates', 'pasta', 'makrouna'], ['couscous', 'kosksi'], ['harissa'], ['thon', 'tuna'], ['javel', 'bleach'], ['lessive', 'detergent']]
    .forEach((w) => assert.ok(has.apply(null, w), w.join('/')));
  const brands = ['delice', 'vitalait', 'safia', 'sicam', 'ajax', 'candia', 'jaouda', 'sidi daoud', 'president', 'nestle', 'danone', 'omo', 'ariel', 'dixan'];
  g.forEach((grp) => grp.forEach((t) => assert.ok(brands.indexOf(TS.util.norm(t)) === -1, 'brand in synonyms: ' + t)));
});

test('Search: under 5 ms a query for 500 products with 4 prices each', () => {
  const words = [];
  TS.synonyms.groups.forEach((grp) => grp.forEach((t) => words.push(t)));
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const products = [], prices = [];
  for (let i = 0; i < 500; i++) {
    const p = product(words[Math.floor(rnd() * words.length)] + (rnd() < 0.5 ? ' ' + words[Math.floor(rnd() * words.length)] : '') + ' ' + i);
    products.push(p);
    for (let k = 0; k < 4; k++) prices.push(price(p, ['carrefour', 'aziza', 'mg', 'monoprix'][k], ['Alpha', 'Bravo', 'Carthage', 'Delta'][Math.floor(rnd() * 4)],
      1 + Math.round(rnd() * 9000) / 1000, [1, 0.5, 2, 5][Math.floor(rnd() * 4)], rnd() < 0.5 ? 'l' : 'kg'));
  }
  const s = snap({ products, prices });
  const idx = SR.build(s, { now: NOW });
  assert.ok(idx.size >= 500);
  const qs = ['la', 'lai', 'lait', 'lait 1l', 'huile 5 l', 'tomatte', 'pomme de terre', 'zit', 'حليب', 'carthage lait', 'xyzzyq', 'savon liquide', 'eau min'];
  qs.forEach((q) => SR.query(idx, q)); // warm up
  let total = 0, count = 0;
  for (let r = 0; r < 10; r++) qs.forEach((q) => { const t = process.hrtime.bigint(); SR.query(idx, q); total += Number(process.hrtime.bigint() - t) / 1e6; count++; });
  assert.ok(total / count < 5, 'average ' + (total / count).toFixed(2) + ' ms');
});

// ---------- review fixes (independent review of track A1) ----------
test('Search: the product row says the size its price is for, and not a price at a shop hidden from plans', () => {
  const milk = product('Lait UHT', { category: 'dairy', packQty: 1, packUnit: 'l' });
  const s = snap({ products: [milk], prices: [price(milk, 'carrefour', 'Délice', 7.2, 6, 'l'), price(milk, 'aziza', 'Vitalait', 1.45, 1, 'l')] });
  const row = search(s, 'lait uht').filter((r) => r.kind === 'product')[0];
  assert.deepEqual([row.price, row.sizeLabel, row.unitPriceLabel], [7.2, '6 L', '1.200 DT/L'], 'the 6 L pack, not "1 L" at 7.200 DT');
  const none = search(snap({ products: [milk] }), 'lait uht')[0];
  assert.deepEqual([none.sizeLabel, none.statusLabel], ['1 L', 'No price yet'], 'no price: the product\'s own size');
  // Carrefour hidden from plans: its cheaper price is not the product's price while another shop has one.
  const hidden = sellers.map((x) => (x.id === 'carrefour' ? Object.assign({}, x, { disabled: true }) : x));
  const h = search(snap({ products: [milk], sellers: hidden, prices: s.prices }), 'lait uht').filter((r) => r.kind === 'product')[0];
  assert.deepEqual([h.price, h.sellerId, h.sizeLabel], [1.45, 'aziza', '1 L']);
});

test('Search: a card price says its condition and a multi-buy its quantity — never a deal chip without them', () => {
  const sel = product('Sel fin'), yop = product('Yaourt nature', { category: 'dairy' });
  const s = snap({
    products: [sel, yop],
    prices: [
      price(sel, 'carrefour', '', 0.4, 1, 'kg', { promo: { kind: 'conditional', condition: 'with Carte fidélité', expires: iso(-4) } }),
      price(yop, 'carrefour', 'Délice', 0.6, 1, 'unit', { promo: { kind: 'multibuy', multiQty: 4, multiPrice: 1.8, expires: iso(-4) } })
    ]
  });
  const card = search(s, 'sel fin')[0];
  assert.deepEqual([card.price, card.promo.verdict], [0.4, 'conditional']);
  assert.match(card.promo.label, /^Only with Carte fidélité · /);
  const multi = search(s, 'yaourt nature')[0];
  assert.equal(multi.price, 0.6, 'one pack\'s shelf price');
  assert.match(multi.promo.label, /^Buy 4 · /);
});
