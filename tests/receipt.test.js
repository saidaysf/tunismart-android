// Receipt and shelf-tag photos (TS.receipt): the text ML Kit read, put back into printed rows, then read as a receipt or
// a price tag, and matched to the household's products or the trip's lines. Run with:  node --test tests/
// Fixtures are synthetic (tests/fixtures/ocr, design D12): invented shops, addresses, phones, tax ids and brands.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const TS = require('./load-engine.js');
const { build, ean13 } = require('./fixtures/ocr/build.js');
const { RECEIPTS } = require('./fixtures/ocr/receipts.js');
const { TAGS, EAN_A } = require('./fixtures/ocr/tags.js');
const R = TS.receipt;
const M = TS.match;

const receipt = (lines, opts) => R.parseReceipt(Array.isArray(lines) ? lines.join('\n') : lines, opts);
const names = (r) => r.items.map((i) => i.name);
const amounts = (r) => r.items.map((i) => i.amount);
const sentence = (w) => /^[A-Z"].*[.]$/.test(w) && w.length < 140;
function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); Object.keys(o).forEach((k) => deepFreeze(o[k])); } return o; }

// ---------- amounts ----------
test('parseAmount: the formats printed on Tunisian receipts and tags, in DT', () => {
  const cases = [['1,350', 1.35], ['1.350', 1.35], ['1 350', 1.35], ['12,5', 12.5], ['0,190', 0.19], ['-0,500', -0.5], ['1.350 DT', 1.35],
    ['1,350TND', 1.35], ['1.350 D', 1.35], ['DT 2,700', 2.7], ['2,750 \u062f.\u062a', 2.75], ['1,350-', -1.35], ['(0,500)', -0.5], ['12', 12],
    ['1.350,000', 1350], ['1 350,000', 1350], ['12,50', 12.5], ['  4,990  ', 4.99], ['\u0661\u066b\u0663\u0665\u0660', 1.35], [7.5, 7.5]];
  cases.forEach(([s, want]) => assert.equal(R.parseAmount(s), want, JSON.stringify(s)));
});

test('parseAmount: OCR confusions repaired in the number only; sizes and other text are not amounts', () => {
  [['1,35O', 1.35], ['l.250', 1.25], ['I,250', 1.25], ['S,500', 5.5], ['1,2B0', 1.28], ['O,190', 0.19], ['o,190', 0.19], ['1, 350', 1.35],
    ['1 ,350', 1.35], ['1 . 350', 1.35], ['1,35O DT', 1.35], ['|,350', 1.35]].forEach(([s, want]) => assert.equal(R.parseAmount(s), want, s));
  ['1,5l', '1,5 L', '500G', 'abc', '', '   ', null, undefined, '12/12/2026', '1.350.000', '1,3500', 'SOB', 'TOTAL', '1,350 B', '2 x 1,350', NaN, Infinity]
    .forEach((s) => assert.equal(R.parseAmount(s), null, String(s)));
});

// ---------- rows ----------
const ROWS = ['MONOPRIX', ['LAIT DEMI ECREME 1L', '1,350 A'], ['YAOURT NATURE', '0,450 A'], ['PAIN', '0,250'], ['TOTAL', '2,050']];
const WANT_ROWS = ['MONOPRIX', 'LAIT DEMI ECREME 1L 1,350 A', 'YAOURT NATURE 0,450 A', 'PAIN 0,250', 'TOTAL 2,050'];

test('rows: a name and its price read in two blocks (two columns) are one row again, cells left to right', () => {
  const ocr = build({ blocks: 'columns', rows: ROWS });
  assert.deepEqual(ocr.lines.map((l) => l.text).slice(0, 3), ['MONOPRIX', 'LAIT DEMI ECREME 1L', 'YAOURT NATURE'], 'ML Kit order: the names block first');
  const rows = R.rows(ocr);
  assert.deepEqual(rows.map((r) => r.text), WANT_ROWS);
  rows.forEach((r) => {
    assert.ok(r.cells.every((c, i) => i === 0 || c.l >= r.cells[i - 1].l), 'cells left to right');
    assert.ok(r.t <= r.b && r.cells.every((c) => ['text', 'l', 'r', 't', 'b'].every((k) => k in c)));
  });
  // the order ML Kit gives does not matter: reversed blocks, the same rows
  const rev = Object.assign({}, ocr, { lines: ocr.lines.slice().reverse() });
  assert.deepEqual(R.rows(rev).map((r) => r.text), WANT_ROWS);
});

test('rows: a photo turned by up to 6° either way is straightened by the median slope of the lines', () => {
  [-6, -3.5, 2, 6].forEach((skew) => {
    const ocr = build({ skew, blocks: 'columns', rows: ROWS });
    const L = R.layout(ocr);
    assert.deepEqual(L.rows.map((r) => r.text), WANT_ROWS, 'skew ' + skew);
    assert.ok(Math.abs(L.angle - skew) <= 0.5, 'angle ' + L.angle + ' for ' + skew);
    assert.equal(L.geometry, 'boxes');
  });
  // a few lines at another angle (a sticker, a stamp) do not change the median
  const ocr = build({ skew: 4, blocks: 'columns', rows: ROWS });
  const odd = { text: 'PROMO', k: 9, b: [100, 300, 260, 360], p: [100, 360, 240, 300, 260, 320, 120, 380], words: [] };
  const L = R.layout(Object.assign({}, ocr, { lines: ocr.lines.concat([odd]) }));
  assert.ok(Math.abs(L.angle - 4) <= 0.5, String(L.angle));
});

test('rows: copes with b or p missing — corner points only, boxes only, words only, or nothing at all', () => {
  ['p', 'b', 'words'].forEach((drop) => {
    const L = R.layout(build({ skew: 5, blocks: 'columns', drop, rows: ROWS }));
    assert.deepEqual(L.rows.map((r) => r.text), WANT_ROWS, 'without ' + drop);
  });
  // only the words have boxes
  const ocr = build({ skew: 3, blocks: 'columns', rows: ROWS });
  const wordsOnly = Object.assign({}, ocr, { lines: ocr.lines.map((l) => Object.assign({}, l, { b: null, p: null })) });
  assert.deepEqual(R.rows(wordsOnly).map((r) => r.text), WANT_ROWS);
  // no box anywhere: ML Kit's order, the prices block put back beside the names block of the same length
  const none = R.layout(build({ blocks: 'columns', drop: 'all', rows: ['MONOPRIX', ''].concat(ROWS.slice(1)) }));
  assert.equal(none.geometry, 'text');
  assert.deepEqual(none.rows.map((r) => r.text), WANT_ROWS);
  assert.ok(none.rows.every((r) => r.t === null && r.cells.every((c) => c.l === null)));
  // blocks of different lengths cannot be paired safely: each line stays its own row
  const uneven = R.rows(build({ blocks: 'columns', drop: 'all', rows: ROWS }));
  assert.deepEqual(uneven.map((r) => r.text), ['MONOPRIX', 'LAIT DEMI ECREME 1L', 'YAOURT NATURE', 'PAIN', 'TOTAL', '1,350 A', '0,450 A', '0,250', '2,050']);
  // some lines without a box: each right after the line ML Kit gave before it
  const some = R.layout(build({ blocks: 'rows', drop: { lines: [2, 5] }, rows: ROWS }));
  assert.equal(some.geometry, 'partial');
  assert.deepEqual(some.rows.map((r) => r.text), ['MONOPRIX', 'LAIT DEMI ECREME 1L', '1,350 A', 'YAOURT NATURE 0,450 A', 'PAIN', '0,250', 'TOTAL 2,050']);
});

test('rows: a line ML Kit read across a wide gap becomes two cells; close rows stay apart; text input works', () => {
  const merged = R.rows(build({ merge: true, rows: [['LAIT DEMI ECREME 1L', '1,350 A'], ['PAIN', '0,250']] }));
  assert.deepEqual(merged.map((r) => r.cells.map((c) => c.text)), [['LAIT DEMI ECREME 1L', '1,350 A'], ['PAIN', '0,250']]);
  // tight rows (pitch 1.15) are not merged
  const tight = R.rows(build({ pitch: 1.15, skew: 2, rows: ROWS }));
  assert.deepEqual(tight.map((r) => r.text), WANT_ROWS);
  // plain text, or an array of strings: one row per line, in order
  assert.deepEqual(R.rows('LAIT 1,350\n\n TOTAL  1,350 ').map((r) => r.text), ['LAIT 1,350', 'TOTAL 1,350']);
  assert.deepEqual(R.rows(['A', { text: 'B' }]).map((r) => r.text), ['A', 'B']);
});

test('rows: hostile or broken input never throws, and the size limits are kept', () => {
  [null, undefined, {}, [], '', 42, { lines: 'x' }, { lines: [null, 3, {}, { text: '' }, { text: 7 }] }, { lines: [{ text: 'A', b: 'x', p: [1, 2], words: 'w' }] },
    { lines: [{ text: 'A', b: [5, 5, 1, 1], p: [NaN, 0, 0, 0, 0, 0, 0, 0], words: [null, { text: 'A', b: [0, 0, Infinity, 1] }] }] }]
    .forEach((x) => { assert.doesNotThrow(() => { R.rows(x); R.parseReceipt(x); R.parseTag(x); }, JSON.stringify(x)); });
  assert.deepEqual(R.rows({ lines: [{ text: 7 }] }).map((r) => r.text), ['7']);
  const many = { w: 100, h: 100, lines: [] };
  for (let i = 0; i < 1700; i++) many.lines.push({ text: 'L' + i + ' ' + 'x'.repeat(400), k: 0, b: [0, i * 10, 50, i * 10 + 8], p: null, words: [] });
  const rows = R.rows(many);
  assert.equal(rows.length, 1500);
  assert.ok(rows.every((r) => r.text.length <= 300));
});

// ---------- receipts: the fixtures ----------
test('parseReceipt: ' + Object.keys(RECEIPTS).length + ' synthetic receipts across the chains and formats', () => {
  assert.ok(Object.keys(RECEIPTS).length >= 12);
  const chains = {};
  Object.keys(RECEIPTS).forEach((name) => {
    const f = RECEIPTS[name], e = f.expect, r = R.parseReceipt(build(f.spec));
    const at = name + ': ';
    assert.equal(r.shop && r.shop.chain, e.chain, at + 'chain'); chains[e.chain] = 1;
    assert.equal(r.shop && r.shop.text, e.shop, at + 'shop');
    assert.equal(r.date, e.date, at + 'date');
    assert.equal(r.total, e.total, at + 'total');
    assert.equal(r.itemsSum, e.itemsSum, at + 'itemsSum');
    assert.equal(r.totalMatches, e.totalMatches, at + 'totalMatches');
    assert.equal(r.totalExplained, 'totalExplained' in e ? e.totalExplained : e.totalMatches, at + 'totalExplained');
    ['subtotal', 'fees', 'receiptDiscount', 'returns'].forEach((k) => { if (k in e) assert.equal(r[k], e[k], at + k); });
    assert.equal(r.items.length, e.items.length, at + 'items ' + JSON.stringify(names(r)));
    e.items.forEach(([n, a, x], i) => {
      const it = r.items[i];
      assert.equal(e.loose ? it.name.toLowerCase() : it.name, e.loose ? R.titleCase(n).toLowerCase() : n, at + 'name ' + i);
      assert.equal(it.amount, a, at + it.name);
      Object.keys(x || {}).forEach((k) => assert.equal(it[k], x[k], at + it.name + ' ' + k));
      assert.ok(typeof it.raw === 'string' && it.raw && Number.isInteger(it.row) && it.row >= 0, at + 'raw/row');
      assert.ok(['high', 'medium', 'low'].indexOf(it.confidence) !== -1 && it.discount >= 0 && typeof it.code === 'string');
      assert.ok(['kg', 'l', 'unit', null].indexOf(it.unit) !== -1);
    });
    if (e.warnings) {
      if (!e.warnings.length) assert.deepEqual(r.warnings, [], at + 'no warning');
      e.warnings.forEach((re) => assert.ok(r.warnings.some((w) => re.test(w)), at + re + ' in ' + JSON.stringify(r.warnings)));
    }
    r.warnings.forEach((w) => assert.ok(sentence(w), at + 'a short English sentence: ' + w));
    // what is printed outside the articles never becomes one
    r.items.forEach((it) => assert.ok(!/total|timbre|tva|especes|rendu|carte|cheque|merci|pluxee|sodexo|ticket/i.test(it.name), at + it.name));
  });
  assert.deepEqual(Object.keys(chains).sort(), ['aziza', 'benyaghlane', 'carrefour', 'geant', 'mg', 'monoprix', 'null'].sort());
});

test('parseReceipt: the row index points at the article in rows(); confidence follows what was checked', () => {
  const ocr = build(RECEIPTS['mg-weighed'].spec), rows = R.rows(ocr), r = R.parseReceipt(ocr);
  assert.equal(rows[r.items[0].row].text, 'TOMATE');
  assert.equal(rows[r.items[1].row].text, 'BANANE 0.512 KG X 4.990 2,555');
  assert.ok(r.items.every((i) => i.confidence === 'high'), 'every amount checked against the total');
  const noisy = R.parseReceipt(build(RECEIPTS['carrefour-express-noisy'].spec));
  assert.deepEqual(noisy.items.map((i) => i.confidence), ['medium', 'high', 'medium', 'high'], 'repaired digits are medium');
  const off = R.parseReceipt(build(RECEIPTS['carrefour-mismatch'].spec));
  assert.ok(off.items.every((i) => i.confidence !== 'high'), 'no total check, no high');
});

// ---------- receipts: what each row is ----------
test('parseReceipt: stamps, VAT, subtotals, totals, payments, change, header and footer lines are never articles', () => {
  const r = receipt(['MONOPRIX', 'TEL : 00 000 000', 'FAX 00 000 001', 'MF : 0000000/A/M/000', 'M.F 0000000A', 'RC B000002000', 'CODE TVA 0000000X',
    'MATRICULE FISCAL 0000000/B', 'CAISSE 2 CAISSIER 14', 'TICKET N\u00b0 123', 'BIENVENUE', 'LAIT 1,350', 'PAIN 0,250', 'SOUS-TOTAL 1,600',
    'DROIT DE TIMBRE 0,100', 'TVA 7% 0,105', 'HT 1,495', 'TOTAL HT 1,495', 'TOTAL TVA 0,105', 'TOTAL TTC 1,700', 'NET A PAYER 1,700',
    'ESPECES 2,000', 'CARTE 0,000', 'CB 0,000', 'TPE 0,000', 'TICKET RESTAURANT 0,000', 'PLUXEE 0,000', 'SODEXO 0,000', 'CHEQUE 0,000',
    'RENDU 0,300', 'MONNAIE 0,300', 'A RENDRE 0,300', "NOMBRE D'ARTICLES 2", 'MERCI DE VOTRE VISITE', 'WWW.EXEMPLE.TN']);
  assert.deepEqual(names(r), ['Lait', 'Pain']);
  assert.deepEqual([r.subtotal, r.fees, r.total, r.itemsSum, r.totalMatches, r.totalExplained], [1.6, 0.1, 1.7, 1.6, false, true]);
  assert.deepEqual(r.shop, { text: 'Monoprix', chain: 'monoprix' });
  // each such row, with an amount, right under an article: neither an article nor a discount on it
  ['TIMBRE 0,100', 'DROIT DE TIMBRE 0,100', 'ARRONDI 0,005', 'TVA 0,105', 'TVA 7% 0,105', 'T1 7% 1,262 0,088', 'HT 1,245', 'TOTAL HT 1,245', 'S/TOTAL 1,350',
    'SOUS-TOTAL 1,350', 'SOUS TOTAL 1,350', 'TOTAL 1,350', 'TOTAL TTC 1,350', 'NET A PAYER 1,350', 'A PAYER 1,350', 'MONTANT 1,350', 'ESPECES 5,000',
    'CARTE 1,350', 'CB 1,350', 'TPE 1,350', 'TICKET RESTAURANT 5,000', 'PLUXEE 5,000', 'SODEXO 5,000', 'CHEQUE 1,350', 'RENDU 3,650', 'MONNAIE 3,650',
    'A RENDRE 3,650', 'TEL 1,350', 'FAX 1,350', 'MF 1,350', 'M.F 1,350', 'RC 1,350', 'CODE TVA 1,350', 'MATRICULE 1,350', 'CAISSE 1,350', 'CAISSIER 1,350',
    'TICKET N\u00b0 1,350', 'MERCI 1,350', 'BIENVENUE 1,350', 'WWW.EXEMPLE.TN 1,350', "NOMBRE D'ARTICLES 1,000", 'TOTAL REMISES 0,300',
    'VOUS AVEZ ECONOMISE 0,500', 'FIDELITE 1,350', 'POINTS 12,000'].forEach((row) => {
    const x = receipt(['LAIT 1,350', row]);
    assert.deepEqual(x.items.map((i) => [i.name, i.amount, i.discount]), [['Lait', 1.35, 0]], row);
  });
});

test('parseReceipt: the total is NET A PAYER, else TOTAL TTC, else TOTAL, else MONTANT; else the subtotal, else the payments', () => {
  const tot = (rows) => receipt(['LAIT 1,350'].concat(rows)).total;
  assert.equal(tot(['MONTANT 5,000', 'TOTAL 4,000', 'TOTAL TTC 3,000', 'NET A PAYER 1,350']), 1.35);
  assert.equal(tot(['NET A PAYER 1,350', 'TOTAL TTC 3,000', 'TOTAL 4,000', 'MONTANT 5,000']), 1.35, 'the order does not matter');
  assert.equal(tot(['MONTANT 5,000', 'TOTAL 4,000', 'TOTAL TTC 3,000']), 3);
  assert.equal(tot(['MONTANT 5,000', 'TOTAL 4,000']), 4);
  assert.equal(tot(['MONTANT 5,000']), 5);
  assert.equal(tot(['TOTAL 2,000', 'A PAYER 1,350']), 1.35);
  const sub = receipt(['LAIT 1,350', 'S/TOTAL 1,350']);
  assert.deepEqual([sub.total, sub.subtotal, sub.totalMatches], [1.35, 1.35, true]);
  assert.ok(sub.warnings.indexOf('No total was found: the subtotal is used.') !== -1);
  const paid = receipt(['LAIT 1,350', 'ESPECES 5,000', 'RENDU 3,650']);
  assert.deepEqual([paid.total, paid.totalMatches], [1.35, true]);
  assert.ok(paid.warnings.indexOf('No total was found: the payments are used.') !== -1);
  const none = receipt(['LAIT 1,350']);
  assert.deepEqual([none.total, none.totalMatches, none.items[0].confidence], [null, false, 'medium']);
  assert.ok(none.warnings.indexOf('No total was found on the receipt.') !== -1);
  // the stamp duty explains a total above the lines
  const stamp = receipt(['LAIT 1,350', 'S/TOTAL 1,350', 'TIMBRE 0,100', 'TOTAL 1,450']);
  assert.deepEqual([stamp.total, stamp.itemsSum, stamp.fees, stamp.totalMatches, stamp.totalExplained], [1.45, 1.35, 0.1, false, true]);
  assert.ok(stamp.items.every((i) => i.confidence === 'high'));
  assert.deepEqual(stamp.warnings.slice(0, 1), ['The receipt adds 0.100 DT of stamp duty or rounding to the lines.']);
  assert.deepEqual([sub.totalExplained, paid.totalExplained, none.totalExplained], [true, true, false]);
});

test('parseReceipt: quantity and weight lines, on the article\'s row, under it or above it', () => {
  const r = receipt(['LAIT DEMI ECREME 1L 2,700', '2 x 1,350', 'YAOURT NATURE', '3X0.450 = 1.350', 'BISCUIT 2 * 1.200 2,400',
    'TOMATE 1,245 kg x 1,800 DT/kg 2,241', '3 YAOURT FRAISE 1,350', 'FROMAGE', '500 G x 7,000', '3,500', 'TOTAL 13,541']);
  assert.deepEqual(r.items.map((i) => [i.name, i.qty, i.unit, i.unitPrice, i.amount]), [
    ['Lait Demi Ecreme 1L', 2, 'unit', 1.35, 2.7], ['Yaourt Nature', 3, 'unit', 0.45, 1.35], ['Biscuit', 2, 'unit', 1.2, 2.4],
    ['Tomate', 1.245, 'kg', 1.8, 2.241], ['Yaourt Fraise', 3, 'unit', 0.45, 1.35], ['Fromage', 0.5, 'kg', 7, 3.5]]);
  assert.equal(r.totalMatches, true);
  assert.equal(r.items[0].raw, 'LAIT DEMI ECREME 1L 2,700 | 2 x 1,350');
  assert.deepEqual(r.items.map((i) => i.row), [0, 2, 4, 5, 6, 7]);
  // the name, the quantity under it, the amount under that
  const three = receipt(['LAIT', '2 x 1,350', '2,700', 'TOTAL 2,700']);
  assert.deepEqual(three.items.map((i) => [i.name, i.qty, i.unitPrice, i.amount, i.confidence]), [['Lait', 2, 1.35, 2.7, 'high']]);
  assert.equal(three.shop, null, 'the first article\'s name is not the shop');
  // the quantity above each article (the receipt says so by its arithmetic)
  const before = receipt(['2 x 1,350', 'LAIT 2,700', '3 x 0,450', 'YAOURT 1,350', 'TOTAL 4,050']);
  assert.deepEqual(before.items.map((i) => [i.name, i.qty, i.unitPrice, i.amount, i.row]), [['Lait', 2, 1.35, 2.7, 1], ['Yaourt', 3, 0.45, 1.35, 3]]);
  // weighed articles, the price per kg printed after the weight
  const kg = receipt(['BANANE', '0,512 KG X 4,990 DT/KG', '2,555', 'POMME 0,750 kg x 3,200 2,400', 'TOTAL 4,955']);
  assert.deepEqual(kg.items.map((i) => [i.name, i.qty, i.unit, i.unitPrice, i.amount]), [['Banane', 0.512, 'kg', 4.99, 2.555], ['Pomme', 0.75, 'kg', 3.2, 2.4]]);
  assert.equal(kg.shop, null);
  // "PACK 6X0,33 3,990": a size in the name, not a quantity
  const pack = receipt(['SODA PACK 6X0,33 3,990', 'TOTAL 3,990']);
  assert.deepEqual(pack.items.map((i) => [i.name, i.qty, i.amount]), [['Soda Pack 6x0,33', 1, 3.99]]);
});

test('parseReceipt: a discount row lowers the article above it; after the subtotal it is on the whole receipt', () => {
  const r = receipt(['HUILE 4,990', 'REMISE -0,500', 'LAIT 1,350', '-0,100', 'PROMO BISCUIT 1,200', 'TOTAL 6,940']);
  assert.deepEqual(r.items.map((i) => [i.name, i.amount, i.discount, i.unitPrice]), [['Huile', 4.49, 0.5, 4.99], ['Lait', 1.25, 0.1, 1.35], ['Promo Biscuit', 1.2, 0, 1.2]]);
  assert.equal(r.totalMatches, true);
  assert.equal(r.items[0].raw, 'HUILE 4,990 | REMISE -0,500');
  // printed without a minus, or naming the article
  assert.deepEqual(amounts(receipt(['LAIT 1,350', 'REMISE 0,200', 'TOTAL 1,150'])), [1.15]);
  assert.deepEqual(amounts(receipt(['LAIT 1,350', 'REMISE LAIT 0,200', 'TOTAL 1,150'])), [1.15]);
  assert.deepEqual(amounts(receipt(['LAIT 1,350', 'PROMO -20% -0,270', 'TOTAL 1,080'])), [1.08]);
  // after the subtotal, before any article, or more than the article above: on the whole receipt
  const g = receipt(['HUILE 4,990', 'LAIT 1,350', 'S/TOTAL 6,340', 'REMISE FIDELITE -0,340', 'TOTAL 6,000']);
  assert.deepEqual([amounts(g), g.receiptDiscount, g.subtotal, g.totalMatches, g.totalExplained], [[4.99, 1.35], 0.34, 6.34, false, true]);
  assert.ok(g.warnings.indexOf('A discount of 0.340 DT on the whole receipt is not shared among the lines.') !== -1);
  assert.equal(receipt(['REMISE 0,200', 'LAIT 1,350', 'TOTAL 1,150']).receiptDiscount, 0.2);
  const big = receipt(['LAIT 1,350', 'REMISE 2,000']);
  assert.deepEqual([amounts(big), big.receiptDiscount], [[1.35], 2]);
});

test('parseReceipt: cancelled lines leave the list; a return is kept apart and reported', () => {
  const r = receipt(['LAIT 1,350', 'PAIN 0,250', 'ANNULATION', 'LAIT 1,350', 'HUILE 4,990', 'ANNULATION HUILE -4,990', 'SUCRE 1,400', 'SUCRE -1,400',
    'EAU 0,650', '-0,650', 'TOTAL 0,250']);
  assert.deepEqual(names(r), ['Pain']);
  assert.deepEqual([r.itemsSum, r.totalMatches, r.returns], [0.25, true, 0]);
  ['ANNUL', 'CORRECTION', 'STORNO', 'VOID'].forEach((w) => assert.deepEqual(names(receipt(['LAIT 1,350', 'PAIN 0,250', w + ' LAIT -1,350', 'TOTAL 0,250'])), ['Pain'], w));
  // a minus row that is not the article above is not a cancellation of it
  assert.deepEqual(names(receipt(['LAIT 1,350', 'PAIN 0,250', 'SUCRE -1,400'])), ['Lait', 'Pain']);
  const ret = receipt(['LAIT 1,350', 'PAIN 0,250', 'RETOUR CONSIGNE 0,500', 'TOTAL 1,100']);
  assert.deepEqual([names(ret), ret.returns, ret.totalMatches, ret.totalExplained], [['Lait', 'Pain'], 0.5, false, true]);
  assert.ok(ret.warnings.indexOf('A return of 0.500 DT is not counted as an article.') !== -1);
});

test('parseReceipt: codes and EANs at the start of the row, or on a row of their own above or under the article', () => {
  const E1 = ean13('619000000101'), E2 = ean13('619000000202');
  assert.deepEqual(receipt([E1 + ' LAIT 1,350', '*0012345 PAIN 0,250', 'TOTAL 1,600']).items.map((i) => [i.name, i.code]), [['Lait', E1], ['Pain', '0012345']]);
  const above = receipt([E1, 'LAIT 1,350', E2, 'PAIN 0,250', 'TOTAL 1,600']), under = receipt(['LAIT 1,350', E1, 'PAIN 0,250', E2, 'TOTAL 1,600']);
  [above, under].forEach((x, n) => assert.deepEqual(x.items.map((i) => [i.name, i.code, i.amount]), [['Lait', E1, 1.35], ['Pain', E2, 0.25]], n ? 'under' : 'above'));
  assert.equal(receipt(['LAIT 1,350']).items[0].code, '');
});

test('parseReceipt: tax letters, marks and the currency after an amount; an amount printed with a space', () => {
  const r = receipt(['LAIT 1,350 A', 'PAIN 0,250 B', 'EAU 0,650 T1', 'SUCRE 1,400 *', 'HUILE 4,990 (A)', 'BEURRE 3,650 TVA19', 'SEL 0,300 7%', 'TOTAL 12,590']);
  assert.deepEqual(r.items.map((i) => [i.name, i.amount]), [['Lait', 1.35], ['Pain', 0.25], ['Eau', 0.65], ['Sucre', 1.4], ['Huile', 4.99], ['Beurre', 3.65], ['Sel', 0.3]]);
  assert.equal(r.totalMatches, true);
  const c = receipt(['LAIT 1,350 DT', 'PAIN 0.250DT', 'EAU 0,650 TND', 'SUCRE 1 400', 'TOTAL 3,650']);
  assert.deepEqual([amounts(c), c.totalMatches], [[1.35, 0.25, 0.65, 1.4], true]);
});

test('parseReceipt: the date, in the usual formats or with letters for digits; impossible dates and opts.today', () => {
  ['27/12/2026', '27/12/26', '27-12-2026', '27.12.2026', '2026-12-27', 'LE 27/12/2026 A 18:42', 'DATE: 27/12/2026 18:42', '27/l2/2O26'].forEach((d) => {
    const r = receipt(['MONOPRIX', d, 'LAIT 1,350', 'TOTAL 1,350']);
    assert.equal(r.date, '2026-12-27', d);
    assert.deepEqual(names(r), ['Lait'], d + ': the date row is not an article');
  });
  ['31/02/2026', '13/13/2026', '00/12/2026', '27/12/1999', '1.350.000', ''].forEach((d) => assert.equal(receipt(['MONOPRIX', d, 'LAIT 1,350']).date, null, d));
  const today = { today: '2026-12-27' };
  assert.equal(receipt(['27/12/2026', 'LAIT 1,350'], today).date, '2026-12-27');
  assert.equal(receipt(['28/12/2026', 'LAIT 1,350'], today).date, '2026-12-28', 'a day ahead (a clock or a time zone)');
  assert.equal(receipt(['29/12/2026', 'LAIT 1,350'], today).date, null, 'after today');
  assert.equal(receipt(['27/12/2020', 'LAIT 1,350'], today).date, null, 'more than five years old');
  assert.equal(receipt(['VALABLE JUSQU AU 29/12/2026', '27/12/2026', 'LAIT 1,350'], today).date, '2026-12-27', 'the first date that can be the receipt\'s');
});

test('parseReceipt and chainOf: the chain from the header, in French or Arabic, misspelt by OCR; other shops keep their name', () => {
  const cases = {
    MONOPRIX: 'monoprix', 'MONOPRlX': 'monoprix', 'M0NOPRIX': 'monoprix', '\u0645\u0648\u0646\u0648\u0628\u0631\u064a': 'monoprix',
    'CARREFOUR MARKET': 'carrefour', 'CARREFOUR EXPRESS': 'carrefour', 'CARREF0UR': 'carrefour', CAREFOUR: 'carrefour', '\u0643\u0627\u0631\u0641\u0648\u0631': 'carrefour',
    AZIZA: 'aziza', 'AZlZA': 'aziza', '\u0639\u0632\u064a\u0632\u0629': 'aziza',
    'M.G': 'mg', MG: 'mg', 'MAGASIN GENERAL': 'mg', '\u0627\u0644\u0645\u063a\u0627\u0632\u0629 \u0627\u0644\u0639\u0627\u0645\u0629': 'mg',
    'G\u00c9ANT': 'geant', GEANT: 'geant', G3ANT: 'geant', '\u062c\u064a\u0627\u0646': 'geant',
    'BEN YAGHLANE': 'benyaghlane', BENYAGHLENE: 'benyaghlane', '\u0628\u0646 \u064a\u063a\u0644\u0627\u0646': 'benyaghlane',
    'MAGASIN EXEMPLE': null, 'EPICERIE EXEMPLE': null, MGT: null, IMAGE: null, GEANTE: null, '': null
  };
  Object.keys(cases).forEach((s) => assert.equal(R.chainOf(s), cases[s], s));
  assert.equal(R.chainOf(null), null);
  assert.deepEqual(receipt(['CARREFOUR EXPRESS', 'LAIT 1,350']).shop, { text: 'Carrefour Express', chain: 'carrefour' });
  assert.deepEqual(receipt(['M.G', 'LAIT 1,350']).shop, { text: 'M.G', chain: 'mg' });
  assert.deepEqual(receipt(['BIENVENUE CHEZ CARREFOUR', 'LAIT 1,350']).shop, { text: 'Carrefour', chain: 'carrefour' }, 'a greeting: the chain\'s name');
  assert.deepEqual(receipt(['WWW.MONOPRIX.TN', 'LAIT 1,350']).shop, { text: 'Monoprix', chain: 'monoprix' });
  assert.deepEqual(receipt(['EPICERIE EXEMPLE', 'LAIT 1,350', 'TOTAL 1,350']).shop, { text: 'Epicerie Exemple', chain: null });
  assert.deepEqual(receipt(['LAIT 1,350', 'TOTAL 1,350', 'MERCI DE VOTRE VISITE A MONOPRIX']).shop, { text: 'Monoprix', chain: 'monoprix' });
  assert.equal(receipt(['LAIT 1,350', 'TOTAL 1,350']).shop, null);
});

test('parseReceipt: the warnings say what to check, in short English sentences', () => {
  const mism = receipt(['LAIT 2,800', '2 x 1,350', 'TOTAL 2,800']);
  assert.equal(mism.items[0].confidence, 'low');
  assert.ok(mism.warnings.indexOf('Check "Lait": 2 x 1.350 DT is not 2.800 DT.') !== -1, JSON.stringify(mism.warnings));
  const orphan = receipt(['LAIT 1,350', '0,250', 'TOTAL 1,600']);
  assert.ok(orphan.warnings.indexOf('One amount without a name was left out.') !== -1);
  assert.ok(orphan.warnings.indexOf('The lines add up to 1.350 DT, the receipt total is 1.600 DT.') !== -1);
  const lost = receipt(['LAIT 2,700', '2 x 1,350', '3 x 0,450', 'TOTAL 2,700']);
  assert.ok(lost.warnings.indexOf('One quantity line could not be matched to an article.') !== -1, JSON.stringify(lost.warnings));
  const none = receipt(['TOTAL 1,350']);
  assert.deepEqual([none.items, none.total, none.totalMatches], [[], 1.35, false]);
  assert.equal(none.warnings[0], 'No article lines were found. Try again with the whole receipt flat and well lit.');
  assert.ok(receipt(['LAIT 1,350']).warnings.indexOf('The text came without positions: check that each price is on the right line.') !== -1);
  assert.deepEqual(R.parseReceipt(''), { shop: null, date: null, items: [], total: null, itemsSum: 0, totalMatches: false,
    warnings: ['No article lines were found. Try again with the whole receipt flat and well lit.'], subtotal: null, fees: 0, receiptDiscount: 0, returns: 0, totalExplained: false });
  [mism, orphan, lost, none].forEach((x) => x.warnings.forEach((w) => assert.ok(sentence(w), w)));
});

test('parseReceipt, parseTag, rows: the same input gives the same result, and the input is never changed', () => {
  const ocr = build(RECEIPTS['carrefour-market-columns'].spec), copy = JSON.stringify(ocr);
  deepFreeze(ocr); // strict mode: any write to the input would throw
  assert.deepEqual(R.parseReceipt(ocr), R.parseReceipt(ocr));
  assert.deepEqual(R.rows(ocr), R.rows(ocr));
  assert.equal(JSON.stringify(ocr), copy);
  const tag = deepFreeze(build(TAGS['tag-skewed-noisy'].spec));
  assert.deepEqual(R.parseTag(tag), R.parseTag(tag));
  assert.equal(R.titleCase('LAIT DEMI ECREME 1L'), 'Lait Demi Ecreme 1L');
  assert.equal(R.titleCase("HUILE D'OLIVE"), "Huile d'Olive");
  assert.equal(R.titleCase('PAIN DE MIE 500G'), 'Pain de Mie 500g');
  assert.equal(R.titleCase(null), '');
});

// ---------- shelf tags ----------
const tline = (text, size, x) => ({ cells: [Object.assign({ text, size }, x === undefined ? {} : { x })], flow: true });
const tprice = (text, size, cur) => ({ cells: [{ text, size, x: 0.22 }].concat(cur ? [{ text: cur, size: Math.round(size / 3), gap: 0.12 }] : []), flow: true });
const tag = (rows, opts) => R.parseTag(build({ w: 800, rows }), opts);
const TAG_KEYS = ['barcode', 'brand', 'confidence', 'loose', 'name', 'oldPrice', 'packQty', 'packUnit', 'price', 'promoPct', 'unitBase', 'unitPrice', 'warnings'];

test('parseTag: ' + Object.keys(TAGS).length + ' synthetic shelf tags', () => {
  assert.ok(Object.keys(TAGS).length >= 8);
  Object.keys(TAGS).forEach((name) => {
    const f = TAGS[name], e = f.expect, t = R.parseTag(build(f.spec));
    assert.deepEqual(Object.keys(t).sort(), TAG_KEYS, name);
    Object.keys(e).forEach((k) => { if (k !== 'warnings') assert.deepEqual(t[k], e[k], name + ' ' + k); });
    if (e.warnings) {
      if (!e.warnings.length) assert.deepEqual(t.warnings, [], name + ': no warning');
      e.warnings.forEach((re) => assert.ok(t.warnings.some((w) => re.test(w)), name + ': ' + re + ' in ' + JSON.stringify(t.warnings)));
    }
    t.warnings.forEach((w) => assert.ok(sentence(w), name + ': ' + w));
  });
});

test('parseTag: no price; an old price that is not higher; "1," and "350" read as one price; "le kg" under the price', () => {
  const none = tag([tline('LAIT DEMI ECREME 1L', 44), tline('DELICE', 28)]);
  assert.deepEqual([none.price, none.confidence, none.name, none.brand, none.warnings], [null, 'low', 'Lait Demi Ecreme 1L', 'Delice', ['No price was found on the tag.']]);
  const old = tag([tline('BISCUITS CHOCOLAT CROKO', 38), tline('au lieu de 1,000 DT', 26), tprice('1,990', 120, 'DT')]);
  assert.deepEqual([old.price, old.oldPrice, old.promoPct], [1.99, null, null]);
  assert.deepEqual(old.warnings, ['The old price is not higher than the price: it was left out.']);
  const split = tag([tline('SUCRE BLANC 1KG', 40), { cells: [{ text: '1,', size: 150, x: 0.25 }, { text: '350', size: 60, dy: 0, gap: 0.05 }, { text: 'DT', size: 40, gap: 0.1 }], flow: true }]);
  assert.deepEqual([split.price, split.unitPrice, split.unitBase, split.confidence], [1.35, 1.35, 'kg', 'high']);
  const kg = tag([tline('POMME GOLDEN', 48), tprice('3,200', 130, 'DT'), tline('le kg', 30)]);
  assert.deepEqual([kg.price, kg.loose, kg.unitPrice, kg.unitBase, kg.packQty], [3.2, true, 3.2, 'kg', null]);
  const pct = tag([tline('PROMO -30%', 36), tline('JUS ORANGE EXEMPLE 1L', 38), tprice('2,100', 120, 'DT')]);
  assert.deepEqual([pct.name, pct.price, pct.oldPrice, pct.promoPct], ['Jus Orange Exemple 1L', 2.1, null, 30]);
});

test('parseTag and eanOk: EAN-13 and EAN-8 with a valid check digit only, in one run or in groups', () => {
  assert.equal(R.eanOk(EAN_A), true);
  assert.equal(R.eanOk('96385074'), true);
  ['96385075', EAN_A.slice(0, 12) + String((Number(EAN_A[12]) + 1) % 10), EAN_A.slice(0, 12), EAN_A + '1', 'abc', '', null, undefined, Number(EAN_A)]
    .forEach((c) => assert.equal(R.eanOk(c), false, String(c)));
  const spaced = EAN_A[0] + ' ' + EAN_A.slice(1, 7) + ' ' + EAN_A.slice(7);
  const rows = (code) => [tline('CHEWING GUM MENTHE', 38), tprice('0,500', 120, 'DT'), tline(code, 22)];
  assert.equal(tag(rows(spaced)).barcode, EAN_A);
  assert.equal(tag(rows('96385074')).barcode, '96385074');
  assert.equal(tag(rows('96385075')).barcode, '');
  assert.equal(tag(rows(spaced)).name, 'Chewing Gum Menthe', 'the barcode is not the name');
});

test('parseTag: opts.brands names the brand; plain text is read, with a warning', () => {
  const rows = [tline('LAIT DEMI ECREME DELICE 1L', 44), tprice('1,350', 130, 'DT')];
  assert.equal(tag(rows, { brands: ['Vitalait', 'D\u00e9lice'] }).brand, 'D\u00e9lice');
  assert.equal(tag(rows, { brands: ['Vitalait'] }).brand, '');
  const t = R.parseTag('LAIT DEMI ECREME 1L\n1,350 DT');
  assert.deepEqual([t.name, t.price, t.packQty, t.packUnit, t.unitPrice, t.unitBase, t.confidence], ['Lait Demi Ecreme 1L', 1.35, 1, 'l', 1.35, 'l', 'medium']);
  assert.deepEqual(t.warnings, ['The text came without positions: check the price.']);
  const loose = R.parseTag(['TOMATE', '1,800 DT/kg']);
  assert.deepEqual([loose.name, loose.price, loose.loose, loose.unitPrice, loose.unitBase], ['Tomate', 1.8, true, 1.8, 'kg']);
  assert.deepEqual(R.parseTag(''), { name: '', brand: '', price: null, oldPrice: null, packQty: null, packUnit: null, unitPrice: null, unitBase: null,
    loose: false, promoPct: null, barcode: '', confidence: 'low', warnings: ['No price was found on the tag.', "The product's name could not be read."] });
});

// ---------- matching ----------
const PRODUCTS = [
  { id: 'milk', name: 'Lait demi-\u00e9cr\u00e9m\u00e9', brand: 'D\u00e9lice', packQty: 1, packUnit: 'l' },
  { id: 'milk-whole', name: 'Lait entier' },
  { id: 'yog', name: 'Yaourt nature', brand: 'Vitalait' },
  { id: 'yog-f', name: 'Yaourt fraise' },
  { id: 'choc', name: 'Chocolat noir' },
  { id: 'soap', name: 'Savon' },
  { id: 'water15', name: 'Eau min\u00e9rale', packQty: 1.5, packUnit: 'l' },
  { id: 'water05', name: 'Eau min\u00e9rale', packQty: 0.5, packUnit: 'l' },
  { id: 'oil', name: 'Huile v\u00e9g\u00e9tale' },
  { id: 'sugar', name: 'Sucre' },
  { id: 'bread', name: 'Pain de mie' }
];

test('matchItems: receipt abbreviations, accents, plurals and brands, on TS.match\'s scale', () => {
  const want = { 'LT 1/2 ECR DELICE 1L': 'milk', 'YAOURT VIT NAT': 'yog', 'lait demi \u00e9cr\u00e9m\u00e9': 'milk', 'YAOURTS NATURE': 'yog', 'HLE VEG 1L': 'oil',
    'SUCRE BLANC 1KG': 'sugar', 'YAOU FRAISE': 'yog-f', 'EAU MIN 1,5L': 'water15', 'PAIN DE MIE 500G': 'bread' };
  const ks = Object.keys(want), res = R.matchItems(ks.map((name) => ({ name })), PRODUCTS);
  res.forEach((m, i) => {
    assert.equal(m.index, i);
    assert.equal(m.productId, want[ks[i]], ks[i]);
    assert.ok(m.sure && m.score >= M.AUTO && m.score <= 1, ks[i] + ' ' + m.score);
    assert.ok(m.alternatives.length <= 5 && m.alternatives.indexOf(m.productId) === -1, ks[i]);
    assert.ok(Array.isArray(m.why) && m.why.every((w) => typeof w === 'string'));
  });
  ['lt=lait', 'ecr=ecreme', 'brand', 'same size'].forEach((w) => assert.ok(res[0].why.indexOf(w) !== -1, w + ' in ' + res[0].why));
  ['vit=vitalait', 'nat=nature', 'brand'].forEach((w) => assert.ok(res[1].why.indexOf(w) !== -1, w + ' in ' + res[1].why));
  // a brand the household did not write down is set aside: "LAIT DELICE 1L" is "Lait"
  assert.deepEqual(R.matchItems(['LAIT DELICE 1L', 'DELICE LAIT 1L'], [{ id: 'l', name: 'Lait' }]).map((m) => [m.productId, m.sure]), [['l', true], ['l', true]]);
  // the names a parsed receipt gives can be passed as they are
  const r = R.parseReceipt(build(RECEIPTS['monoprix-basic'].spec));
  assert.deepEqual(R.matchItems(r.items, PRODUCTS).map((m) => m.productId), ['milk', 'yog', 'bread', 'water15', 'oil', 'sugar']);
  // full words: exactly TS.match's score
  assert.equal(R.matchItems(['YAOURT NATURE'], [{ id: 'y', name: 'Yaourt nature' }])[0].score, M.score({ name: 'Yaourt nature' }, null, { title: 'YAOURT NATURE' }).score);
});

test('matchItems: the traps stay apart ("CHOC AU LAIT" is not milk, "SAVON AU LAIT" is soap); nothing found gives null', () => {
  const res = R.matchItems(['CHOC AU LAIT', 'POT A LAIT', 'LAIT CORPOREL', 'SAVON AU LAIT', 'ART 12345', ''], PRODUCTS);
  assert.deepEqual(res.map((m) => m.productId), [null, null, null, 'soap', null, null]);
  res.slice(0, 3).forEach((m) => assert.ok(!m.sure && m.score < M.POSSIBLE));
  assert.deepEqual(res[4], { index: 4, productId: null, score: 0, sure: false, alternatives: [], why: [] });
});

test('matchItems: sizes break ties; two products alike are never sure; at most five alternatives', () => {
  const [a, b] = R.matchItems(['EAU MINERALE 1,5L', 'EAU MINERALE 0,5L'], PRODUCTS);
  assert.deepEqual([a.productId, a.sure, a.alternatives, b.productId, b.sure, b.alternatives], ['water15', true, ['water05'], 'water05', true, ['water15']]);
  assert.ok(a.why.indexOf('same size') !== -1);
  const alike = R.matchItems(['LAIT DEMI ECREME 1L'], [{ id: 'a', name: 'Lait demi-\u00e9cr\u00e9m\u00e9', brand: 'D\u00e9lice' }, { id: 'b', name: 'Lait demi-\u00e9cr\u00e9m\u00e9', brand: 'Vitalait' }])[0];
  assert.deepEqual([alike.productId, alike.sure, alike.alternatives], ['a', false, ['b']]);
  const flavours = ['fraise', 'banane', 'vanille', 'peche', 'abricot', 'cerise', 'coco', 'citron', 'myrtille'].map((f, i) => ({ id: 'y' + i, name: 'Yaourt ' + f }));
  const y = R.matchItems(['YAOURT'], flavours)[0];
  assert.deepEqual([y.productId, y.sure, y.alternatives.length], ['y0', false, 5]);
});

test('matchItems: synonyms in other languages; strings, { name } or { raw }; empty or broken input', () => {
  assert.deepEqual(R.matchItems(['LAIT 1L', '\u062d\u0644\u064a\u0628', { raw: 'LAIT' }], [{ id: 'm', name: 'Milk' }]).map((x) => x.productId), ['m', 'm', 'm']);
  assert.deepEqual(R.matchItems([], PRODUCTS), []);
  assert.deepEqual(R.matchItems(null, null), []);
  assert.deepEqual(R.matchItems(['LAIT'], []), [{ index: 0, productId: null, score: 0, sure: false, alternatives: [], why: [] }]);
  assert.deepEqual(R.matchItems([null, 7, {}], [null, {}, { id: 'x' }].concat(PRODUCTS)).map((x) => x.productId), [null, null, null]);
  const frozen = deepFreeze(JSON.parse(JSON.stringify(PRODUCTS)));
  assert.deepEqual(R.matchItems(['LT 1/2 ECR DELICE 1L', 'EAU MIN 1,5L'], frozen), R.matchItems(['LT 1/2 ECR DELICE 1L', 'EAU MIN 1,5L'], frozen));
});

test('matchToPlan: one receipt line per trip line, the closer amount first, the quantity in the line\'s unit', () => {
  const r = receipt(['LAIT DEMI ECREME 1L 2,700', '2 x 1,350', 'TOMATE 1,245 kg x 1,800 DT/kg 2,241', 'PAIN 0,250', 'HUILE VEGETALE 1L 4,990',
    'HUILE VEGETALE 2L 9,500', 'SAC PLASTIQUE 0,100', 'TOMATE CERISE 0,300 kg x 8,000 2,400', 'TOTAL 22,181']);
  assert.equal(r.totalMatches, true);
  const lines = [{ key: 'a', name: 'Lait demi-\u00e9cr\u00e9m\u00e9', qty: 2, unit: 'L', expected: 2.7 }, { key: 'b', name: 'Tomates', qty: 1, unit: 'kg', expected: 1.8 },
    { key: 'g', name: 'Tomate cerise', qty: 250, unit: 'g', expected: 2 }, { key: 'c', name: 'Pain', expected: 0.25 },
    { key: 'h', name: 'Huile v\u00e9g\u00e9tale', expected: 9.8 }, { key: 'x', name: '' }, { name: 'Sucre' }, null];
  const plan = R.matchToPlan(r.items, lines), pick = (k) => { const x = plan.byKey[k]; return [x.index, x.amount, x.qty, x.unit, x.sure]; };
  assert.deepEqual(Object.keys(plan.byKey).sort(), ['a', 'b', 'c', 'g', 'h']);
  assert.deepEqual(pick('a'), [0, 2.7, 2, 'L', true], '2 bottles of 1 L for a line in L');
  assert.deepEqual(pick('b'), [1, 2.241, 1.245, 'kg', true]);
  assert.deepEqual(pick('g'), [6, 2.4, 300, 'g', true], '0.300 kg for a line in g');
  assert.deepEqual(pick('c'), [2, 0.25, 1, 'unit', true]);
  assert.deepEqual(pick('h'), [4, 9.5, 1, 'unit', true], 'the amount closer to the expected one');
  Object.keys(plan.byKey).forEach((k) => assert.ok(plan.byKey[k].score >= M.POSSIBLE && plan.byKey[k].score <= 1));
  assert.deepEqual(plan.unmatched, [3, 5]);
  // bottles for a line in ml, eggs for a line in dozens
  assert.deepEqual(R.matchToPlan([{ name: 'EAU MINERALE 1,5L', amount: 3.6, qty: 6, unit: 'unit' }], [{ key: 'w', name: 'Eau min\u00e9rale', qty: 9000, unit: 'ml', expected: 3.6 }]).byKey.w.qty, 9000);
  assert.deepEqual(R.matchToPlan([{ name: 'OEUFS', amount: 6, qty: 12, unit: 'unit' }], [{ key: 'e', name: 'Oeufs', qty: 1, unit: 'dozen', expected: 6 }]).byKey.e.qty, 1);
});

test('matchToPlan: a sure name with an amount far from the expected one is not sure; empty input', () => {
  const lines = [{ key: 'm', name: 'Lait demi-\u00e9cr\u00e9m\u00e9', brand: 'D\u00e9lice', expected: 1.35 }];
  const items = [{ name: 'LAIT DEMI ECREME DELICE 1L', qty: 1, unit: 'unit', amount: 49.9 }, { name: 'LAIT DEMI ECREME DELICE 1L', qty: 1, unit: 'unit', amount: 1.35 }];
  const both = R.matchToPlan(items, lines);
  assert.deepEqual([both.byKey.m.index, both.byKey.m.sure, both.unmatched], [1, true, [0]]);
  const alone = R.matchToPlan(items.slice(0, 1), lines);
  assert.deepEqual([alone.byKey.m.index, alone.byKey.m.sure, alone.unmatched], [0, false, []]);
  assert.equal(R.matchToPlan([{ name: 'PAIN', amount: 0.25, qty: 1, unit: 'unit' }], [{ key: 1, name: 'Pain' }]).byKey['1'].sure, true, 'no expected amount: the name decides');
  assert.deepEqual(R.matchToPlan([], lines), { byKey: {}, unmatched: [] });
  assert.deepEqual(R.matchToPlan([{ name: 'PAIN', amount: 0.25 }], []), { byKey: {}, unmatched: [0] });
  assert.deepEqual(R.matchToPlan(null, null), { byKey: {}, unmatched: [] });
  assert.deepEqual(R.matchToPlan([null, 7, { name: 'PAIN', amount: 0.25 }], [{ key: 'p', name: 'Pain', expected: 0.25 }, null, { key: 'q' }]),
    { byKey: { p: { index: 2, amount: 0.25, qty: null, unit: null, sure: true, score: R.matchItems(['PAIN'], [{ id: 'p', name: 'Pain' }])[0].score } }, unmatched: [0, 1] });
});

// ---------- performance and the fixture files ----------
test('performance: a 1500-line recognition result is read in well under 100 ms', () => {
  const rows = ['GEANT', ['27/12/2026', '09:00'], ''];
  let sum = 0;
  for (let i = 0; i < 746; i++) {
    const m = 1000 + (i % 50) * 100;
    sum += m;
    rows.push(['ARTICLE EXEMPLE ' + i + ' 500G', (m / 1000).toFixed(3).replace('.', ',') + ' A']);
  }
  rows.push(['TOTAL', (sum / 1000).toFixed(3).replace('.', ',')]);
  const ocr = build({ skew: 3, blocks: 'columns', noise: { digits: 0.1, jitter: 2, seed: 9 }, rows });
  assert.ok(ocr.lines.length >= 1490 && ocr.lines.length <= 1500, String(ocr.lines.length));
  let best = Infinity, r;
  for (let k = 0; k < 4; k++) {
    const t0 = process.hrtime.bigint();
    r = R.parseReceipt(ocr);
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  assert.equal(r.items.length, 746);
  assert.equal(r.totalMatches, true);
  assert.ok(best < 100, 'parseReceipt took ' + best.toFixed(1) + ' ms');
  const t = build({ w: 800, rows: Array.from({ length: 60 }, (_, i) => tline('LIGNE ' + i + ' 1,' + String(100 + i), 20 + (i % 5) * 10)) });
  let bt = Infinity;
  for (let k = 0; k < 4; k++) { const t0 = process.hrtime.bigint(); R.parseTag(t); bt = Math.min(bt, Number(process.hrtime.bigint() - t0) / 1e6); }
  assert.ok(bt < 100, 'parseTag took ' + bt.toFixed(1) + ' ms');
});

test('fixtures: the builder gives the recognition body\'s shape; the two sample files are its output', () => {
  const ocr = build(RECEIPTS['carrefour-express-noisy'].spec);
  assert.ok(Number.isInteger(ocr.w) && Number.isInteger(ocr.h) && ocr.lines.length > 10);
  ocr.lines.forEach((l) => {
    assert.ok(typeof l.text === 'string' && Number.isInteger(l.k));
    assert.ok(l.b.length === 4 && l.b.every(Number.isInteger) && l.b[0] <= l.b[2] && l.b[1] <= l.b[3]);
    assert.ok(l.p.length === 8 && l.p.every(Number.isInteger));
    assert.ok(l.words.length >= 1 && l.words.every((w) => typeof w.text === 'string' && w.b.length === 4));
  });
  assert.ok(R.eanOk(ean13('619000000101')));
  const dir = path.join(__dirname, 'fixtures', 'ocr');
  const rs = JSON.parse(fs.readFileSync(path.join(dir, 'receipt-sample.json'), 'utf8'));
  assert.deepEqual(rs, build(RECEIPTS['monoprix-basic'].spec));
  assert.equal(R.parseReceipt(rs).total, RECEIPTS['monoprix-basic'].expect.total);
  const ts = JSON.parse(fs.readFileSync(path.join(dir, 'tag-sample.json'), 'utf8'));
  assert.deepEqual(ts, build(TAGS['tag-basic'].spec));
  assert.equal(R.parseTag(ts).price, TAGS['tag-basic'].expect.price);
});

// ---------- review fixes (28/12): S1, S2, S3 ----------
test('S1: each article says whether its quantity was printed (qtyKnown); an unprinted one is only a placeholder of 1 piece', () => {
  const r = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 2,700', 'YAOURT NATURE 2 x 0,450 0,900', 'TOMATE 1,245 kg x 1,800 DT/kg 2,241', 'TOTAL 5,841']);
  assert.deepEqual(r.items.map((i) => [i.qtyKnown, i.qty, i.unit]), [[false, 1, 'unit'], [true, 2, 'unit'], [true, 1.245, 'kg']]);
});

test('S2: a first word the catalogue files on no shelf makes the match only possible, never sure', () => {
  const products = [{ id: 't', name: 'Tomates' }, { id: 'l', name: 'Lait demi-\u00e9cr\u00e9m\u00e9' }];
  const m = R.matchItems(['SAUCE TOMATES 400G', 'ZINA LAIT DEMI ECREME 1L', 'DELICE LAIT DEMI ECREME 1L', 'TOMATES 1KG'], products);
  assert.deepEqual(m.map((x) => [x.productId, x.sure]), [['t', false], ['l', false], ['l', true], ['t', true]]);
  assert.ok(m[0].why.indexOf('first word unknown') >= 0 && m[0].score < M.AUTO && m[0].score >= M.POSSIBLE);
  // in the trip: the same name stays on the line, flagged as not sure
  const plan = R.matchToPlan([{ name: 'SAUCE TOMATES 400G', amount: 1.2 }], [{ key: 't', name: 'Tomates', expected: 1.8 }]);
  assert.equal(plan.byKey.t.sure, false);
});

test('S3: "6 X 1,5L" and "1,5L X 6" keep the multiplication sign, so the whole pack is read', () => {
  const r = receipt(['MONOPRIX', 'EAU MINERALE 6 X 1,5L 3,990', 'COCA COLA 1.5L X 6 14,400', 'LOT 2 X 500G PATES 2,500', 'CHIPS * 1,200', 'TOTAL 22,090']);
  assert.deepEqual(names(r), ['Eau Minerale 6 X 1,5L', 'Coca Cola 1.5L X 6', 'Lot 2 X 500g Pates', 'Chips']);
  assert.deepEqual(r.items.slice(0, 3).map((i) => M.sizeBase(M.parseSize(i.name))), [{ qty: 9, base: 'l' }, { qty: 9, base: 'l' }, { qty: 1, base: 'kg' }]);
});

test('S4: a positive "PROMO ..." line is a discount only when all its words name the article above', () => {
  const a = receipt(['MONOPRIX', 'BISCUIT NATURE 1,500', 'PROMO BISCUIT CHOCOLAT 1,200', 'TOTAL 2,700']);
  assert.deepEqual([names(a), amounts(a), a.items.map((i) => i.discount), a.totalMatches], [['Biscuit Nature', 'Promo Biscuit Chocolat'], [1.5, 1.2], [0, 0], true]);
  const b = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 1,350', 'REMISE LAIT 0,200', 'TOTAL 1,150']);
  assert.deepEqual([names(b), amounts(b), b.items[0].discount, b.totalMatches], [['Lait Demi Ecreme 1L'], [1.15], 0.2, true]);
});

test('S5: a quantity line goes to the article nearby whose amount it makes; a quantity that does not make the amount is not "known"', () => {
  const a = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 2,700', 'PAIN 0,250', '2 x 1,350', 'TOTAL 2,950']);
  assert.deepEqual(a.items.map((i) => [i.name, i.qty, i.qtyKnown, i.amount]), [['Lait Demi Ecreme 1L', 2, true, 2.7], ['Pain', 1, false, 0.25]]);
  assert.ok(a.items.every((i) => i.confidence !== 'low'));
  // nothing makes it: the quantity stays on the article above, flagged, and does not count as known
  const b = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 2,700', 'PAIN 0,250', '3 x 1,350', 'TOTAL 2,950']);
  assert.deepEqual(b.items.map((i) => [i.name, i.qtyKnown, i.confidence]), [['Lait Demi Ecreme 1L', false, 'high'], ['Pain', false, 'low']]);
  assert.ok(b.warnings.some((w) => /is not/.test(w)));
});

test('S8: an article named like a total or a payment ("TOTAL CLEAN", "CARTE SIM") is an article when its amount is not what the lines make', () => {
  const r = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 1,350', 'TOTAL CLEAN LESSIVE 4,500', 'CARTE SIM 10,000', 'PAIN 0,250', 'TOTAL 16,100', 'CARTE BANCAIRE 16,100']);
  assert.deepEqual(names(r), ['Lait Demi Ecreme 1L', 'Total Clean Lessive', 'Carte Sim', 'Pain']);
  assert.deepEqual([r.total, r.totalMatches], [16.1, true]);
  // real totals and payments are not touched, whatever their words
  const t = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 1,350', 'PAIN 0,250', 'TOTAL TTC 1,600', 'ESPECES 2,000', 'RENDU 0,400']);
  assert.deepEqual([names(t), t.total, t.totalMatches], [['Lait Demi Ecreme 1L', 'Pain'], 1.6, true]);
  const u = receipt(['MONOPRIX', 'LAIT DEMI ECREME 1L 1,350', 'PAIN 0,250', 'TOTAL A PAYER 1,600', 'CARTE BANCAIRE VISA 1,600']);
  assert.deepEqual([names(u), u.total], [['Lait Demi Ecreme 1L', 'Pain'], 1.6]);
});

test('S9: a chain name on an address or phone row is not the receipt\'s shop', () => {
  const a = receipt(['EPICERIE DU COIN', 'RUE DE CARREFOUR ZONE 2', 'LAIT DEMI ECREME 1L 1,350', 'TOTAL 1,350']);
  assert.equal(a.shop.chain, null);
  assert.equal(a.shop.text, 'Epicerie du Coin');
  const b = receipt(['BIENVENUE CHEZ MONOPRIX', 'RUE DE LA GARE', 'LAIT DEMI ECREME 1L 1,350', 'TOTAL 1,350']);
  assert.equal(b.shop.chain, 'monoprix');
});
