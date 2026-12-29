// Shop flyer and catalogue pages (TS.receipt.parseFlyer): the text ML Kit read on a picture of the page, turned into
// candidate promotions for the household to review. Run with:  node --test tests/
// Fixtures are synthetic (tests/fixtures/ocr/flyers.js): invented products, brands, prices and dates.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const TS = require('./load-engine.js');
const { build } = require('./fixtures/ocr/build.js');
const { FLYERS, TODAY } = require('./fixtures/ocr/flyers.js');
const { RECEIPTS } = require('./fixtures/ocr/receipts.js');
const { TAGS } = require('./fixtures/ocr/tags.js');
const R = TS.receipt;

const OUT_KEYS = ['items', 'shop', 'validFrom', 'validTo', 'warnings'];
const ITEM_KEYS = ['box', 'condition', 'confidence', 'loose', 'name', 'oldPrice', 'pct', 'price', 'size'];
const sentence = (w) => /^[A-Z0-9"].*[.]$/.test(w) && w.length < 140;
const at = (text, x, size, extra) => Object.assign({ text, x, size: size || 26 }, extra || {});
const row = (...cells) => ({ cells });
const flyer = (rows, opts) => R.parseFlyer(build({ w: 1000, rows }), Object.assign({ today: TODAY }, opts || {}));
const brief = (r) => r.items.map((i) => [i.name, i.price]);
function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); Object.keys(o).forEach((k) => deepFreeze(o[k])); } return o; }
function shapeOk(r, ocr, at) {
  assert.deepEqual(Object.keys(r).sort(), OUT_KEYS, at);
  r.items.forEach((it) => {
    assert.deepEqual(Object.keys(it).sort(), ITEM_KEYS, at + ' item keys');
    assert.ok(typeof it.name === 'string' && it.name.length >= 3 && it.price > 0, at + ' ' + it.name);
    assert.ok(it.oldPrice === null || it.oldPrice > it.price, at + ' old price higher');
    assert.ok(it.pct === null || (Number.isInteger(it.pct) && it.pct > 0 && it.pct < 100), at + ' pct');
    assert.ok(typeof it.size === 'string' && typeof it.condition === 'string' && typeof it.loose === 'boolean');
    assert.ok(['high', 'medium', 'low'].indexOf(it.confidence) !== -1);
    const b = it.box;
    assert.ok(b.length === 4 && b.every(Number.isInteger) && b[0] <= b[2] && b[1] <= b[3], at + ' box ' + b);
    if (ocr) assert.ok(b[0] >= 0 && b[1] >= 0 && b[2] <= ocr.w && b[3] <= ocr.h, at + ' box inside the picture');
  });
  r.warnings.forEach((w) => assert.ok(sentence(w), at + ' a short English sentence: ' + w));
}
// a page with a header line and one product, for the dates
const dated = (text, today) => flyer([row(at('AZIZA', 0.05, 50)), row(at(text, 0.05, 28)), { space: 60 }, row(at('CAFE MOULU KAHWA', 0.05)),
  row(at('2,990', 0.2, 90))], today ? { today } : null);

// ---------- the fixtures ----------
test('parseFlyer: ' + Object.keys(FLYERS).length + ' synthetic flyer pages', () => {
  assert.ok(Object.keys(FLYERS).length >= 8);
  Object.keys(FLYERS).forEach((name) => {
    const f = FLYERS[name], e = f.expect, ocr = build(f.spec), r = R.parseFlyer(ocr, { today: f.today });
    shapeOk(r, ocr, name);
    ['shop', 'validFrom', 'validTo'].forEach((k) => { if (k in e) assert.deepEqual(r[k], e[k], name + ' ' + k); });
    assert.deepEqual(brief(r), e.items.map((i) => [i.name, i.price]), name + ': names and prices, in reading order');
    e.items.forEach((x, n) => Object.keys(x).forEach((k) => assert.deepEqual(r.items[n][k], x[k], name + ' ' + x.name + ' ' + k)));
    if (e.warnings) {
      if (!e.warnings.length) assert.deepEqual(r.warnings, [], name + ': no warning');
      e.warnings.forEach((w) => assert.ok(r.warnings.some((x) => (typeof w === 'string' ? x === w : w.test(x))), name + ': ' + w + ' in ' + JSON.stringify(r.warnings)));
    }
  });
});

test('parseFlyer: a two-column grid is read top to bottom, then left to right; each box holds the price and its name', () => {
  const ocr = build(FLYERS['grid-six'].spec), r = R.parseFlyer(ocr, { today: TODAY });
  const line = (text) => ocr.lines.find((l) => l.text === text).b;
  const inside = (b, box) => b[0] >= box[0] && b[1] >= box[1] && b[2] <= box[2] && b[3] <= box[3];
  [['HUILE DE TOURNESOL', '4,950'], ['CAFE MOULU', '7'], ['FRAISE LAITO', '1,200'], ['SOURCE CLAIRE', '3,600'], ['LAVIX', '18,900'], ['DORATA 500G', '0,890']]
    .forEach(([name, price], i) => {
      assert.ok(inside(line(name), r.items[i].box), name + ' in ' + r.items[i].box);
      assert.ok(inside(line(price), r.items[i].box), price + ' in ' + r.items[i].box);
    });
  // the left column's boxes stay left of the right column's
  [0, 2, 4].forEach((i) => assert.ok(r.items[i].box[2] < r.items[i + 1].box[0], 'columns ' + i));
  // marketing words, the header, the dates and the footer never enter a name
  r.items.forEach((it) => assert.ok(!/nouveau|promo|prix|choc|super|lieu|limite|stock|carrefour|\bdu\b|%|\bdt\b/i.test(it.name), it.name));
});

test('parseFlyer: big dinars and small raised millimes are one price; "990DT" alone beside nothing stays as printed', () => {
  const r = flyer([row(at('HARISSA FORTE PIKA', 0.05)), row(at('3', 0.2, 100), { text: '490', size: 44, dy: 0, gap: 0.05 })]);
  assert.deepEqual(brief(r), [['Harissa Forte Pika', 3.49]]);
  assert.equal(r.items[0].confidence, 'medium', 'a split price is medium');
  // millimes bottom-aligned and as big as the integer: two numbers, not a price (no "DT" beside "3")
  const flat = flyer([row(at('HARISSA FORTE PIKA', 0.05)), row(at('3', 0.2, 100), { text: '490', size: 100, gap: 0.6 })]);
  assert.deepEqual(brief(flat), []);
  // a lone integer is a price only with "DT" beside it
  const lone = flyer([row(at('MICRO ONDES VENTO 20L', 0.05)), row(at('249', 0.2, 100), { text: 'DT', size: 34, gap: 0.1 })]);
  assert.deepEqual(brief(lone), [['Micro Ondes Vento 20L', 249]]);
  assert.deepEqual(brief(flyer([row(at('MICRO ONDES VENTO 20L', 0.05)), row(at('249', 0.2, 100))])), []);
  // "12,5" needs "DT" too
  assert.deepEqual(brief(flyer([row(at('PLATEAU FROMAGES', 0.05)), row(at('12,5', 0.2, 90), { text: 'DT', size: 30, gap: 0.1 })])), [['Plateau Fromages', 12.5]]);
});

// ---------- dates ----------
test('parseFlyer: the validity dates, with the year that makes them contain or follow today', () => {
  const v = (text, today) => { const r = dated(text, today); return [r.validFrom, r.validTo]; };
  assert.deepEqual(v('Du 24/12 au 05/01'), ['2026-12-24', '2027-01-05'], 'year rollover');
  assert.deepEqual(v('Du 24/12 au 05/01', '2027-01-03'), ['2026-12-24', '2027-01-05'], 'read in January');
  assert.deepEqual(v('du 24.12.2026 au 05.01.2027'), ['2026-12-24', '2027-01-05']);
  assert.deepEqual(v('Du 24 décembre au 5 janvier'), ['2026-12-24', '2027-01-05']);
  assert.deepEqual(v('24/12 - 05/01'), ['2026-12-24', '2027-01-05']);
  assert.deepEqual(v("valable jusqu'au 05/01/2027"), [null, '2027-01-05']);
  assert.deepEqual(v("Offre valable jusqu'au 05/01"), [null, '2027-01-05']);
  assert.deepEqual(v('à partir du 26/12'), ['2026-12-26', null]);
  // too old or too far ahead: not taken
  assert.deepEqual(v('Du 01/11 au 15/11'), [null, null]);
  assert.deepEqual(v('du 01/11/2026 au 15/11/2026'), [null, null]);
  assert.deepEqual(v('Du 01/04 au 15/04'), [null, null]);
  assert.deepEqual(v('Du 31/02 au 05/03'), [null, null], 'no 31 February');
  // ended a few days ago: taken, with a warning
  const old = dated('Du 10/12 au 20/12');
  assert.deepEqual([old.validFrom, old.validTo], ['2026-12-10', '2026-12-20']);
  assert.ok(old.warnings.indexOf('These offers ended on 2026-12-20.') !== -1, JSON.stringify(old.warnings));
  // the date line is neither a price nor a name; amounts with dots are not a range without "du"
  ['Du 24/12 au 05/01', 'du 24.12 au 05.01', '24.12 - 05.01'].forEach((t) => assert.deepEqual(brief(dated(t)), [['Cafe Moulu Kahwa', 2.99]], t));
  assert.deepEqual(v('24.12 - 05.01'), [null, null]);
});

// ---------- what is not a name or not a price ----------
test('parseFlyer: marketing and price words stay out of names; a line of them alone is no name', () => {
  const r = flyer([row(at('SUPER PRIX', 0.05, 30)), row(at('EXCLUSIVITÉ BISCUITS', 0.05)), row(at('CROKI NOUVEAU', 0.05)), row(at('PROMOTION', 0.05, 30)),
    row(at('2,990', 0.2, 90)), row(at('soit 9,966 DT le kg', 0.2, 20))]);
  assert.deepEqual(brief(r), [['Biscuits Croki', 2.99]]);
  assert.equal(r.items[0].oldPrice, null, 'a unit price ("soit … le kg") is not an old price');
  // only marketing words above a price: no name, the price is left out
  const none = flyer([row(at('PRIX CHOC', 0.05)), row(at('OFFRE SPÉCIALE', 0.05)), row(at('2,990', 0.2, 90))]);
  assert.deepEqual([none.items, none.warnings], [[], ['One price without a name was left out.']]);
  // a smaller amount beside the price, per kg: a unit price, not an old price
  const unit = flyer([row(at('CAFE MOULU KAHWA 250G', 0.05)), row(at('2,990', 0.2, 90), { text: '11,960 DT/kg', size: 24, gap: 0.3 })]);
  assert.deepEqual([brief(unit), unit.items[0].oldPrice, unit.items[0].loose], [[['Cafe Moulu Kahwa 250g', 2.99]], null, false]);
});

test('parseFlyer: "au lieu de", "prix normal", "ancien prix" label the old price; an old price that is not higher is left out', () => {
  ['au lieu de', 'prix normal', 'ancien prix', 'avant'].forEach((label) => {
    const r = flyer([row(at('CAFE MOULU KAHWA', 0.05)), row(at(label + ' 3,500 DT', 0.05, 22)), row(at('2,990', 0.2, 90))]);
    assert.deepEqual([brief(r), r.items[0].oldPrice, r.items[0].pct], [[['Cafe Moulu Kahwa', 2.99]], 3.5, 15], label);
  });
  const apart = flyer([row(at('CAFE MOULU KAHWA', 0.05)), row(at('au lieu de', 0.05, 22), at('3,500', 0.25, 22)), row(at('2,990', 0.2, 90))]);
  assert.deepEqual([brief(apart), apart.items[0].oldPrice], [[['Cafe Moulu Kahwa', 2.99]], 3.5]);
  const low = flyer([row(at('CAFE MOULU KAHWA', 0.05)), row(at('au lieu de 1,500 DT', 0.05, 22)), row(at('2,990', 0.2, 90))]);
  assert.deepEqual([brief(low), low.items[0].oldPrice], [[['Cafe Moulu Kahwa', 2.99]], null]);
  assert.ok(low.warnings.indexOf('An old price that is not higher than its price was left out.') !== -1, JSON.stringify(low.warnings));
});

test('parseFlyer: each name line belongs to one price only, the nearest below it in its column; three lines at most', () => {
  const r = flyer([row(at('LIGNE UNE', 0.05), at('AUTRE PRODUIT', 0.55)), row(at('LIGNE DEUX', 0.05)), row(at('LIGNE TROIS', 0.05)), row(at('LIGNE QUATRE', 0.05)),
    row(at('1,500', 0.2, 90), at('2,500', 0.6, 90)), { space: 140 }, row(at('SECOND RANG', 0.05)), row(at('3,500', 0.2, 90))]);
  assert.deepEqual(brief(r), [['Ligne Deux Ligne Trois Ligne Quatre', 1.5], ['Autre Produit', 2.5], ['Second Rang', 3.5]]);
});

test('parseFlyer: other layouts: names under the prices, a list with names left of the prices, three columns, a banner', () => {
  const under = flyer([row(at('2,990', 0.2, 90), at('3,100', 0.6, 90)), row(at('CAFE MOULU', 0.05), at('THE VERT', 0.55)), row(at('KAHWA 250G', 0.05), at('MENTHA 100G', 0.55)),
    { space: 140 }, row(at('1,990', 0.2, 90), at('4,100', 0.6, 90)), row(at('SUCRE BLANC', 0.05), at('FARINE FINE', 0.55))]);
  assert.deepEqual(brief(under), [['Cafe Moulu Kahwa 250g', 2.99], ['The Vert Mentha 100g', 3.1], ['Sucre Blanc', 1.99], ['Farine Fine', 4.1]]);
  const list = flyer([row(at('HUILE OLIVE VIERGE 1L', 0.05), at('18,900', 0.7, 60)), row(at('SUCRE BLANC 1KG', 0.05), at('1,400', 0.7, 60)),
    row(at('THE VERT', 0.05), at('au lieu de 3,500', 0.45, 22), at('2,900', 0.7, 60))]);
  assert.deepEqual(list.items.map((i) => [i.name, i.price, i.oldPrice]), [['Huile Olive Vierge 1L', 18.9, null], ['Sucre Blanc 1kg', 1.4, null], ['The Vert', 2.9, 3.5]]);
  const three = flyer([row(at('CAFE MOULU', 0.03), at('THE VERT', 0.36), at('SUCRE BLANC', 0.69)), row(at('2,990', 0.1, 70), at('3,100', 0.42, 70), at('1,400', 0.75, 70))]);
  assert.deepEqual(brief(three), [['Cafe Moulu', 2.99], ['The Vert', 3.1], ['Sucre Blanc', 1.4]]);
  // a banner across the page, just above the names, is not glued to the left column's name
  const banner = flyer([row(at('LES BONNES AFFAIRES DE LA SEMAINE', 0.05, 34)), row(at('CAFE MOULU', 0.05), at('THE VERT', 0.55)),
    row(at('KAHWA 250G', 0.05), at('MENTHA 100G', 0.55)), row(at('2,990', 0.2, 90), at('3,100', 0.6, 90))]);
  assert.deepEqual(brief(banner), [['Cafe Moulu Kahwa 250g', 2.99], ['The Vert Mentha 100g', 3.1]]);
});

test('parseFlyer: a price as big as the item\'s, right beside it and without a name, makes the item low with a warning', () => {
  const r = flyer([row(at('CAFE MOULU KAHWA', 0.05)), row(at('3,500', 0.05, 90), at('2,990', 0.32, 90))]);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].confidence, 'low');
  assert.deepEqual(r.warnings, ['One price without a name was left out.', 'Check "Cafe Moulu Kahwa": another price is printed beside it.']);
});

// ---------- missing positions, missing words, broken input ----------
test('parseFlyer: without any box there are no items, and a warning; the shop and the dates are still read', () => {
  const ocr = build(Object.assign({}, FLYERS['grid-six'].spec, { drop: 'all' })), r = R.parseFlyer(ocr, { today: TODAY });
  assert.deepEqual(r, { items: [], validFrom: '2026-12-24', validTo: '2027-01-05', shop: { text: 'Carrefour Market', chain: 'carrefour' },
    warnings: ['The text came without positions: the prices cannot be paired with their names.'] });
  // some lines without a box: those are left out, with a warning
  const some = R.parseFlyer(build(Object.assign({}, FLYERS['grid-six'].spec, { drop: { lines: [3] } })), { today: TODAY });
  assert.ok(some.warnings.indexOf('Some lines came without positions and were left out.') !== -1);
  assert.equal(some.items.length, 6);
  assert.ok(some.items.every((i) => !/nouveau/i.test(i.name)));
});

test('parseFlyer: lines without words (the shop browser drops them) give the same items; skewed pictures too', () => {
  Object.keys(FLYERS).forEach((name) => {
    const f = FLYERS[name], ocr = build(f.spec);
    const bare = Object.assign({}, ocr, { lines: ocr.lines.map((l) => { const o = Object.assign({}, l); delete o.words; return o; }) });
    assert.deepEqual(R.parseFlyer(bare, { today: f.today }), R.parseFlyer(ocr, { today: f.today }), name);
  });
  [-4, 3].forEach((skew) => {
    const ocr = build(Object.assign({}, FLYERS['grid-six'].spec, { skew })), r = R.parseFlyer(ocr, { today: TODAY });
    shapeOk(r, ocr, 'skew ' + skew);
    assert.deepEqual(brief(r), FLYERS['grid-six'].expect.items.map((i) => [i.name, i.price]), 'skew ' + skew);
  });
});

test('parseFlyer: broken input never throws; JSON text is read like the object', () => {
  const empty = { items: [], validFrom: null, validTo: null, shop: null, warnings: ['No text was found on the picture.'] };
  [null, undefined, '', {}, [], 42, true, { lines: 'x' }, { lines: [null, 3, {}, { text: '' }] }].forEach((x) => assert.deepEqual(R.parseFlyer(x), empty, String(JSON.stringify(x))));
  [{ lines: [{ text: 7 }] }, '{not json', '[1,2', { lines: [{ text: 'A', b: 'x', p: [1, 2], words: 'w' }] },
    { lines: [{ text: 'A', b: [5, 5, 1, 1], p: [NaN, 0, 0, 0, 0, 0, 0, 0], words: [null, { text: 'A', b: [0, 0, Infinity, 1] }] }] },
    { w: 'x', h: null, lines: [{ text: '2,990', b: [0, 0, 100, 50] }, { text: 'CAFE', b: [0, -60, 80, -30] }] }]
    .forEach((x) => { let r; assert.doesNotThrow(() => { r = R.parseFlyer(x, { today: 'garbage' }); }, JSON.stringify(x)); shapeOk(r, null, JSON.stringify(x)); });
  // lines as strings: no positions
  const s = R.parseFlyer({ lines: ['MONOPRIX', 'CAFE MOULU', '2,990 DT'] });
  assert.deepEqual([s.items, s.shop, s.warnings], [[], { text: 'Monoprix', chain: 'monoprix' }, ['The text came without positions: the prices cannot be paired with their names.']]);
  // the body as JSON text, as the bridge returns it
  const ocr = build(FLYERS['grid-six'].spec);
  assert.deepEqual(R.parseFlyer(JSON.stringify(ocr), { today: TODAY }), R.parseFlyer(ocr, { today: TODAY }));
  assert.deepEqual(R.parseFlyer(ocr, null).items.length, 6, 'no options');
});

test('parseFlyer: the input is never changed, and the same input gives the same result', () => {
  const ocr = deepFreeze(build(FLYERS['grid-six'].spec)), copy = JSON.stringify(ocr);
  assert.deepEqual(R.parseFlyer(ocr, { today: TODAY }), R.parseFlyer(ocr, { today: TODAY }));
  assert.equal(JSON.stringify(ocr), copy);
});

// ---------- performance, and the other readers unchanged ----------
test('performance: a 1500-line flyer is read in well under 100 ms', () => {
  const rows = [];
  for (let i = 0; i < 250; i++) {
    const p = (n) => (1 + ((i * 7 + n) % 40) / 10).toFixed(3).replace('.', ',');
    rows.push(row(at('PRODUIT EXEMPLE ' + i, 0.05), at('ARTICLE EXEMPLE ' + i, 0.55)), row(at('MARQUE ' + i + ' 500G', 0.05), at('MARQUE ' + i + ' 1L', 0.55)),
      row(at(p(1), 0.2, 60), at(p(2), 0.6, 60)), { space: 30 });
  }
  const ocr = build({ w: 1000, skew: 2, noise: { jitter: 2, seed: 5 }, rows });
  assert.equal(ocr.lines.length, 1500);
  let best = Infinity, r;
  for (let k = 0; k < 4; k++) {
    const t0 = process.hrtime.bigint();
    r = R.parseFlyer(ocr, { today: TODAY });
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  assert.equal(r.items.length, 500);
  assert.deepEqual(r.items.slice(0, 2).map((i) => i.name), ['Produit Exemple 0 Marque 0 500g', 'Article Exemple 0 Marque 0 1L']);
  assert.deepEqual(r.items.slice(-1).map((i) => i.name), ['Article Exemple 249 Marque 249 1L']);
  assert.ok(best < 100, 'parseFlyer took ' + best.toFixed(1) + ' ms');
});

test('parseReceipt and parseTag read as before; parseFlyer sits beside them', () => {
  assert.equal(typeof R.parseFlyer, 'function');
  ['rows', 'layout', 'parseAmount', 'parseReceipt', 'parseTag', 'matchItems', 'matchToPlan', 'chainOf', 'eanOk', 'titleCase'].forEach((k) => assert.equal(typeof R[k], 'function', k));
  const rc = R.parseReceipt(build(RECEIPTS['monoprix-basic'].spec));
  assert.deepEqual([rc.total, rc.totalMatches, rc.items.length], [RECEIPTS['monoprix-basic'].expect.total, true, 6]);
  const tg = R.parseTag(build(TAGS['tag-basic'].spec));
  assert.deepEqual([tg.price, tg.name], [TAGS['tag-basic'].expect.price, TAGS['tag-basic'].expect.name]);
});
