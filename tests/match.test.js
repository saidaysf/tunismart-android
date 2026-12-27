// Shop articles ↔ household products (TS.match): pack sizes in French, Arabic and English shop texts, and how sure a
// match is. Strict on what the article is: "Lait" is not "Chocolat au lait" nor "Pot à lait". Run with:  node --test tests/
// Article names below are invented examples written like Tunisian shop listings (design D12).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const M = TS.match;

const score = (p, title, extra, ov) => M.score(typeof p === 'string' ? { name: p } : p, ov || null, Object.assign({ title }, extra || {}));
const size = (s) => { const r = M.parseSize(s); return r ? [r.packQty, r.packUnit, r.count] : null; };

test('parseSize: shop pack texts', () => {
  const cases = [
    ['6 X 100G', [600, 'g', 6]], ['16,5 G', [16.5, 'g', null]], ['2,4 L', [2.4, 'l', null]], ['1 KG', [1, 'kg', null]],
    ['190 GR', [190, 'g', null]], ['20CL', [20, 'cl', null]], ['200ML', [200, 'ml', null]], ['0,5L', [0.5, 'l', null]],
    ['6 X 1,5L', [9, 'l', 6]], ['12 X 11 G', [132, 'g', 12]], ['5X7G', [35, 'g', 5]], ['1L x 6', [6, 'l', 6]],
    ['30 PCS', [30, 'unit', 30]], ['9PCS', [9, 'unit', 9]], ['10CAP', [10, 'unit', 10]], ['21 TR', [21, 'unit', 21]],
    ['10 TRANCHES', [10, 'unit', 10]], ['2 X 2 SACHET', [4, 'unit', 4]], ['lot de 6', [6, 'unit', 6]], ['x30', [30, 'unit', 30]],
    ['24 portions', [24, 'use', 24]], ['16 PORTIONS', [16, 'use', 16]],
    ['1/2 kg', [0.5, 'kg', null]], ['150 G + 240 G', [390, 'g', null]], ['82GR+ sauce gratuit', [82, 'g', null]],
    ["Huile de maïs 3,8L mg j'aime", [3.8, 'l', null]],
    ['1 كغ', [1, 'kg', null]], ['١ لتر', [1, 'l', null]], ['500 غ', [500, 'g', null]]
  ];
  cases.forEach(([s, want]) => assert.deepEqual(size(s), want, s));
  // sizes that are not a quantity: dimensions, clothes sizes, "free" extras, nothing
  ['23X23', '20 X 20', '8M', 'XL', 'MEDIUM', '10 + 2 GRT X 2', '', null].forEach((s) => assert.equal(M.parseSize(s), null, String(s)));
  // a bare fraction is a format ("1/2" baguette), not a quantity
  assert.deepEqual(M.parseSize('1/2'), { packQty: null, packUnit: null, count: null, each: null, format: '1/2' });
  // multipacks keep the size of each piece; washes are kept beside the volume
  assert.deepEqual(M.parseSize('6 X 100G').each, { qty: 100, unit: 'g' });
  assert.deepEqual(M.parseSize('40 lavages 2,6L'), { packQty: 2.6, packUnit: 'l', count: null, each: null, uses: { qty: 40, kind: 'wash' } });
  assert.deepEqual(M.sizeBase(M.parseSize('6 X 1,5L')), { qty: 9, base: 'l' });
  assert.equal(M.sizeBase(null), null);
});

test('normalise: accents, Arabic letter forms and digits', () => {
  assert.equal(M.normalise('Lait Demi-Écrémé'), 'lait demi ecreme');
  assert.equal(M.normalise('١٢ حَلِيب'), '12 حليب', 'Arabic-Indic digits and short vowels');
  assert.equal(M.normalise('أإآا'), 'اااا');
  assert.equal(M.normalise('مـــاء'), 'ماء', 'tatweel');
  assert.equal(M.normalise('سلطة'), 'سلطه');
  assert.equal(M.normalise('ﬁlet'), 'filet');
  // the same concept in French, English, Arabic and Tunisian spelling
  ['lait', 'milk', 'حليب', 'halib'].forEach((w) => assert.equal(M.concept(M.tokens(w)[0]), 'milk', w));
});

test('The article must be the product: traps are never sure matches', () => {
  const traps = [
    ['Lait', 'Chocolat au lait'], ['Lait', 'Pot à lait'], ['Lait', 'Lait de coco'], ['Lait', 'Lait concentré sucré'],
    ['Huile', "Thon à l'huile d'olive"], ['Huile', "Thon entier à l'huile végétale"], ["Huile d'olive", 'Huile de tournesol'],
    ['Eau', 'Eau de javel'], ['Eau', 'Eau de toilette'], ['Sucre', 'Sucre glace'], ['Café', 'Cafetière italienne'],
    ['Savon', 'Porte savon'], ['Chocolat', 'Biscuits au chocolat'], ['Tomate', 'Double concentré de tomate'],
    ['Pâtes', 'Pâte feuilletée'], ['Lait', 'Serviettes de table']
  ];
  traps.forEach(([p, t]) => {
    const r = score(p, t);
    assert.ok(r.score < M.POSSIBLE, p + ' vs ' + t + ': ' + r.score + ' ' + r.reasons.join(','));
  });
  assert.ok(score('Lait', 'Chocolat au lait').reasons.indexOf('other-category') !== -1);
  assert.ok(score('Lait', 'Pot à lait').reasons.indexOf('head:pot') !== -1);
  assert.equal(M.headOf('Pot à lait'), 'pot');
  assert.equal(M.headOf('Lot de 6 yaourts'), 'yaourt');
  assert.equal(M.headOf('Boîte de thon'), 'thon');
  assert.equal(M.headOf('Double concentré de tomate'), 'concentre');
  assert.equal(M.coreTitle("Jus d'orange"), 'jus');
  assert.equal(M.coreTitle('Chocolat au lait'), 'chocolat');
});

test('Sure matches: the same thing, whatever its variant words, language or packaging', () => {
  const sure = [
    ['Lait', 'Lait demi écrémé UHT', { brand: 'FERMETTE', sizeText: '1L' }], ['Lait', 'Lait entier'], ['Milk', 'Lait entier'],
    ['حليب', 'Lait entier'], ['Huile', 'Huile de tournesol'], ["Huile d'olive", "Huile d'olive extra vierge"],
    ['Eau', 'Eau minérale naturelle', { sizeText: '6 X 1,5L' }], ['Jus', "Jus d'orange"], ['Spaghetti', 'Pâtes spaghetti'],
    ['Oeufs', 'Plateau de 30 oeufs'], ['Concentré de tomate', 'Double concentré de tomate'], ['Lessive', 'Lessive liquide', { sizeText: '40 lavages' }],
    ['Chocolat', 'Chocolat au lait'], ['Café', 'Café moulu'], ['Yaourt', 'Yaourt brassé fraise', { sizeText: '4 X 110G' }],
    ['Thon', "Thon entier à l'huile végétale"], ['Sucre', 'Sucre en morceaux']
  ];
  sure.forEach(([p, t, x]) => {
    const r = score(p, t, x);
    assert.ok(r.score >= M.AUTO, p + ' vs ' + t + ': ' + r.score + ' ' + r.reasons.join(','));
    assert.equal(r.headOk, true, p + ' vs ' + t);
  });
  // a complement that is not the product's makes it only possible
  const drink = score('Yaourt', 'Yaourt à boire fraise');
  assert.ok(drink.score >= M.POSSIBLE && drink.score < M.AUTO, String(drink.score));
  // the product's usual size counts a little
  const same = score({ name: 'Lait', packQty: 1, packUnit: 'l' }, 'Lait demi écrémé UHT', { sizeText: '1L' });
  assert.ok(same.reasons.indexOf('same-size') !== -1 && same.score > score('Lait', 'Lait demi écrémé UHT', { sizeText: '1L' }).score);
});

test('Brands: excluded never, the brand chosen for the item or "exact product only" decides', () => {
  const vit = { brand: 'Vitalait' };
  assert.equal(score({ name: 'Lait', pref: { excludedBrands: ['Vitalait'] } }, 'Lait demi écrémé', vit).score, 0);
  assert.ok(score({ name: 'Lait', pref: { excludedBrands: ['Vitalait'] } }, 'Lait demi écrémé', vit).reasons.indexOf('brand-excluded') !== -1);
  assert.equal(score({ name: 'Lait', pref: { excludedBrands: 'Vitalait' } }, 'Lait demi écrémé Vitalait').score, 0, 'a brand named in the title');
  const strict = { name: 'Lait', brand: 'Délice', pref: { mode: 'strict' } };
  const other = score(strict, 'Lait demi écrémé', vit);
  assert.ok(other.score <= 0.5 && !other.brandMatched);
  const own = score(strict, 'Lait demi écrémé Délice');
  assert.ok(own.score >= M.AUTO && own.brandMatched, String(own.score));
  // a list item's brand (E.overridesFor(item) → { exactBrand })
  assert.ok(score('Lait', 'Lait demi écrémé', vit, { exactBrand: 'Délice' }).score <= 0.5);
  const unknown = score('Lait', 'Lait demi écrémé', {}, { exactBrand: 'Délice' });
  assert.ok(unknown.score <= 0.6 && unknown.reasons.indexOf('brand-unknown') !== -1);
  // without a brand rule, any brand may be the product
  assert.ok(score('Lait', 'Lait demi écrémé', vit).score >= M.AUTO);
});

test('Variant and pack limits: another variant or a pack outside the limits is never a sure match', () => {
  const v = score({ name: 'Lait', pref: { variant: 'demi écrémé' } }, 'Lait entier');
  assert.ok(v.score <= 0.6 && v.reasons.indexOf('variant') !== -1);
  assert.ok(score({ name: 'Lait', pref: { variant: 'demi écrémé' } }, 'Lait demi écrémé UHT').score >= M.AUTO);
  const pct = score('Chocolat noir 72%', 'Chocolat noir 85%');
  assert.equal(pct.variantConflict, true); assert.ok(pct.score <= 0.6);
  assert.equal(score('Chocolat noir 72%', 'Chocolat noir').variantConflict, false, 'not mentioning the variant is no conflict');
  const big = score({ name: 'Eau', pref: { packMax: 2 } }, 'Eau minérale naturelle', { sizeText: '6 X 1,5L' });
  assert.deepEqual([big.sizeOk, big.score <= 0.6, big.reasons.indexOf('pack-too-large') !== -1], [false, true, true]);
  const small = score({ name: 'Eau', pref: { packMin: 6 } }, 'Eau minérale naturelle', { sizeText: '1,5L' });
  assert.deepEqual([small.sizeOk, small.reasons.indexOf('pack-too-small') !== -1], [false, true]);
});

test('Barcodes decide — within the brand and size rules', () => {
  const code = '6190000000017';
  assert.equal(score({ name: 'Lait', barcode: code }, 'Article sans nom', { barcode: code }).score, 1);
  assert.equal(M.score({ name: 'Lait' }, null, { title: 'Article sans nom', barcode: code }, { barcodes: [code] }).score, 1, 'an EAN found during the check');
  assert.ok(score('Lait', 'Article sans nom', { barcode: code }).score < M.POSSIBLE, 'an unknown barcode proves nothing');
  assert.equal(score({ name: 'Lait', barcode: code, brand: 'Délice', pref: { mode: 'strict' } }, 'Lait', { brand: 'Vitalait', barcode: code }).score, 0.5);
  assert.equal(score({ name: 'Eau', barcode: code, pref: { packMax: 2 } }, 'Eau', { barcode: code, sizeText: '6 X 1,5L' }).score, 0.6);
});

test('candidates: possible matches only, best first; searchTerms: French words for French shop sites', () => {
  const items = [{ title: 'Chocolat au lait' }, { title: 'Lait demi écrémé UHT', sizeText: '1L' }, { title: 'Lait entier' }, { title: 'Yaourt nature' }, { title: 'Pot à lait' }];
  const c = M.candidates({ name: 'Lait' }, null, items);
  assert.deepEqual(c.map((x) => x.item.title), ['Lait entier', 'Lait demi écrémé UHT']);
  assert.ok(c[0].match.score >= c[1].match.score);
  assert.deepEqual(M.candidates({ name: 'Lait' }, null, items, { min: 0.86 }).map((x) => x.item.title), ['Lait entier']);
  assert.deepEqual(M.candidates({ name: 'Lait' }, null, []), []);
  assert.equal(M.searchTerms('Milk'), 'lait');
  assert.equal(M.searchTerms('حليب'), 'lait');
  assert.equal(M.searchTerms("Huile d'olive"), 'huile olive');
  assert.equal(M.searchTerms('Eggs'), 'oeufs');
});

test('Mirrors of the photo matcher (images.js) give the same answers', () => {
  require(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js', 'app', 'images.js'));
  const IMG = TS.images;
  [['harissa Sicam', 'Sicam', false], ['Eau de Javel', 'Javel', false], ['yaourt bio', 'Bio', false], ['LU petit beurre', 'LU', true],
    ['LU petit beurre', 'LU', false], ['Lait demi écrémé Délice', 'Délice', true], ['Délice', 'Délice', true], ['Thon (El Manar) 160 g', 'El Manar', true]]
    .forEach(([t, b, k]) => assert.equal(M.brandIn(t, b, k), IMG.brandIn(t, b, k), t + ' / ' + b));
  ['Chocolat noir 72% (100 g)', 'Lait 1/2 écrémé 1 L', 'Biscuits 6 X 30G', 'Café n°5', 'Eau'].forEach((s) => assert.deepEqual(M.variantMarks(s), IMG.variantMarks(s), s));
  assert.deepEqual(M.parseQty('Lait 1,5 L'), { qty: 1.5, base: 'l' });
  assert.equal(M.parseQty('sans taille'), null);
});

// ---------- review (independent check of the track) ----------
test('Review: a product named like a shop article matches it — the product\'s flavour words are set aside too', () => {
  [["Jus d'orange", "Jus d'orange"], ["Jus d'orange", "Jus d'orange 100% pur jus", { sizeText: '1L' }], ['Jus de pomme', 'Jus de pomme'],
    ['Café au lait', 'Café au lait'], ['Yaourt à la fraise', 'Yaourt à la fraise'], ["Thon à l'huile", "Thon à l'huile d'olive"]].forEach(([p, t, x]) => {
    const r = score(p, t, x);
    assert.ok(r.score >= M.AUTO, p + ' vs ' + t + ': ' + r.score + ' ' + r.reasons.join(','));
  });
  // still not the fruit, nor the milk, either way round
  [['Orange', "Jus d'orange"], ["Jus d'orange", 'Orange'], ['Lait', 'Café au lait'], ['Lait', 'Chocolat au lait'], ['Chocolat au lait', 'Lait demi écrémé'],
    ["Jus d'orange", 'Jus de pomme']].forEach(([p, t]) => assert.ok(score(p, t).score < M.POSSIBLE, p + ' vs ' + t + ': ' + score(p, t).score));
});

test('Review: candidates() scores only the articles that share a word with the product — the same answers, far less work', () => {
  const unrelated = [];
  for (let i = 0; i < 300; i++) unrelated.push({ title: ['Savon liquide', 'Biscuits fourrés', 'Café moulu', 'Serviettes de table', 'Eau minérale'][i % 5] + ' ' + i, brand: 'EXEMPLE' });
  const items = unrelated.concat([{ title: 'Lait demi écrémé UHT', sizeText: '1L' }, { title: 'Chocolat au lait' }, { title: 'Article sans nom', barcode: '6190000000017' }]);
  const C = TS.catalog, real = C.classify;
  let calls = 0;
  C.classify = function () { calls++; return real.apply(this, arguments); };
  try {
    const got = M.candidates({ name: 'Lait', barcode: '6190000000017' }, null, items);
    assert.deepEqual(got.map((c) => c.item.title), ['Article sans nom', 'Lait demi écrémé UHT']);
    assert.ok(calls < 30, 'only the articles that may be the product are scored (' + calls + ' category look-ups)');
  } finally { C.classify = real; }
  // the same answers as scoring every article, at the two thresholds the feeds use
  const titles = ['Lait demi écrémé UHT', 'Lait entier', 'Chocolat au lait', 'Pot à lait', "Jus d'orange", "Huile d'olive extra vierge", 'Thon à l\'huile',
    'Yaourt nature', 'Yaourt à boire fraise', 'Délice', 'Fromage Délice', 'Fromage gruyère', 'Pâtes spaghetti', 'حليب', 'Milk', 'Eau minérale', 'Lait de coco'];
  const pool = titles.map((t, i) => ({ title: t, brand: i % 3 ? '' : 'Délice', sizeText: ['1L', '', '6 X 100G'][i % 3] }));
  const products = [{ name: 'Lait' }, { name: 'Lait', aliases: ['Milk', 'حليب'], packQty: 1, packUnit: 'l' }, { name: "Jus d'orange", brand: 'Délice' },
    { name: 'Huile', aliases: ['زيت'] }, { name: 'Délice lait', brand: 'Délice' }, { name: 'Yaourt', brand: 'Délice', pref: { mode: 'strict' } }, { name: 'Fromage', brand: 'Délice' }];
  products.forEach((p) => [M.POSSIBLE, M.AUTO].forEach((min) => {
    const want = pool.map((it) => it.title + ':' + M.score(p, null, it).score).filter((x) => Number(x.split(':').pop()) >= min).sort();
    assert.deepEqual(M.candidates(p, null, pool, { min }).map((c) => c.item.title + ':' + c.match.score).sort(), want, p.name + ' at ' + min);
  }));
  // under 0.3 nothing is left out
  assert.equal(M.candidates({ name: 'Lait' }, null, unrelated.slice(0, 5), { min: 0 }).length, 5);
});

// ---------- fix A2: articles that share a head word with a staple but are something else ----------
test('Fix A2: hair oils, vanilla sugar, desserts, chicory, spreads, viennoiseries, spice mixes and tins are never sure matches', () => {
  const traps = [
    ['Huile', 'Huile cheveux brillance intense', { brand: 'CAPILIA', sizeText: '250 ML' }],
    ['Huile', 'Huile kératine soin réparateur', { brand: 'CAPILIA' }],
    ['Huile', 'Huile soin éclat', { brand: 'CAPILIA' }], // a word the matcher does not know after "Huile"
    ['Sucre', 'Lot de 4 sucres vanillés', { brand: 'DOUCEA', sizeText: '4X8G' }], // plural and accent: still "sucre vanillé"
    ['Sucre', 'Sucre vanilliné en sachets', { brand: 'DOUCEA' }],
    ['Café', 'Café chicorée soluble', { brand: 'KAHWIA' }],
    ['Pâtes', 'Pâte spéculoos crunchy', { brand: 'BISKA' }],
    ['Crème', 'Crème dessert caramel', { brand: 'LACTEA' }],
    ['Crème', 'Crèmes desserts chocolat', { brand: 'LACTEA', sizeText: '4 X 100G' }],
    ['Crème', 'Crème chantilly sucrée', { brand: 'LACTEA' }],
    ['Pain', 'Pains au chocolat', { brand: 'BOULA', sizeText: '6PCS' }],
    ['Chocolat', 'Chocolat instantané en poudre', { brand: 'CACAOLA' }],
    ['Chocolat', 'Biscuit chocolat', { brand: 'CROKO' }], // a biscuit: "chocolat" is its flavour, not its kind
    ['Poulet', 'Epices poulet rôti', { brand: 'BHARIA', sizeText: '90G' }],
    ['Sardine', 'Sardines à la tomate', { brand: 'MARINO', sizeText: '125G' }], // a tin, not the fishmonger's sardines
    ['Sardine', 'Sardines huile végétale', { brand: 'MARINO' }],
    ['Poulet', 'Poulet rôti', { brand: 'VOLIA' }],
    ['Lait', "Lait d'amande", { brand: 'LACTA' }],
    ['Eau', 'Eau gazéifiée', { brand: 'SOURCIA' }]
  ];
  traps.forEach(([p, t, e]) => { const m = score(p, t, e); assert.ok(m.score < M.AUTO, p + ' vs ' + t + ': ' + m.score + ' ' + m.reasons.join(',')); });
  // an unknown kind or a prepared fresh product stays a possible match (shown, never written alone)
  [['Huile', 'Huile soin éclat'], ['Sardine', 'Sardines à la tomate'], ['Eau', 'Eau gazéifiée']].forEach(([p, t]) => assert.ok(score(p, t).score >= M.POSSIBLE, p + ' vs ' + t));
  assert.ok(score('Huile', 'Huile soin éclat').reasons.indexOf('kind-unknown:soin') !== -1);
  assert.ok(score('Sucre', 'Lot de 4 sucres vanillés').reasons.indexOf('other-thing:sucre vanille') !== -1);
});

test('Fix A2: the obvious articles stay sure matches — the type after the head is one the matcher knows', () => {
  const sure = [
    ['Huile', 'Huile de tournesol', { brand: 'SOLARA', sizeText: '1L', food: true }], ['Huile', 'Huile végétale', { brand: 'SOLARA' }],
    ['Huile', "Huile d'olive extra vierge", { brand: 'OLEANA' }], ['Sucre', 'Sucre blanc', { brand: 'DOUCEA', sizeText: '1KG' }],
    ['Sucre', 'Sucre en morceaux', { brand: 'DOUCEA' }], ['Lait', 'Lait demi-écrémé', { brand: 'LACTA', sizeText: '1L' }],
    ['Lait', 'Lait entier UHT', { brand: 'LACTA' }], ['Café', 'Café moulu', { brand: 'KAHWIA', sizeText: '250G' }],
    ['Café', 'Café bocal', { brand: 'KAHWIA' }], ['Café', 'Café soluble', { brand: 'KAHWIA' }], ['Pâtes', 'Pâtes farfalline', { brand: 'PASTARA' }],
    ['Pâtes', 'Pâte penne complète', { brand: 'PASTARA' }], ['Pâtes', 'Pâtes alimentaires', { brand: 'PASTARA' }],
    ['Crème', 'Crème fraîche épaisse', { brand: 'LACTA' }], ['Pain', 'Pain complet', { brand: 'BOULA' }],
    ['Poulet', 'Poulet entier', { brand: 'VOLIA', sizeText: '1KG' }], ['Sardine', 'Sardines fraîches', {}],
    ['Thon', "Thon entier à l'huile végétale", { brand: 'MARINO' }], ['Eau', 'Eau minérale naturelle', { brand: 'SOURCIA' }],
    ['Spaghetti', 'Pâtes spaghetti', { brand: 'PASTARA' }], ['Gruyère', 'Fromage gruyère râpé', { brand: 'LAITIA' }],
    // heads that name one thing keep their product lines; a phrase counts only where it starts at the head
    ['Fromage', 'Fromage triangle', { brand: 'LAITIA' }], ['Lessive', 'Lessive color', { brand: 'LAVINO', food: false }],
    ['Yaourt', 'Yaourt crème caramel', { brand: 'LAITIA' }], ['Gaufrette', 'Gaufrette crème caramel', { brand: 'CROKO' }],
    ['Savon', "Savon au lait d'amande", { brand: 'EXEMPLE' }], ['Croquettes', 'Croquettes pour chat au poulet', { brand: 'MINOU', food: true }],
    // a product named after the article is that article
    ['Crème dessert', 'Crème dessert caramel', { brand: 'LACTEA' }], ['Huile cheveux brillance', 'Huile cheveux brillance', { brand: 'CAPILIA', food: false }],
    ['Lait corporel', 'Lait corporel hydratant', { brand: 'CAPILIA', food: false }]
  ];
  sure.forEach(([p, t, e]) => { const m = score(p, t, e); assert.ok(m.score >= M.AUTO, p + ' vs ' + t + ': ' + m.score + ' ' + m.reasons.join(',')); });
});

test('Fix A2: the shop\'s own shelf (item.food) — a non-food article is never a food staple, a food article never a household staple', () => {
  // the same article: sure by its words, never when the shop sells it as non-food
  assert.ok(score("Huile d'olive", "Huile d'olive pour cheveux", { brand: 'CAPILIA' }).score >= M.AUTO, 'the words alone cannot tell');
  const veto = score("Huile d'olive", "Huile d'olive pour cheveux", { brand: 'CAPILIA', food: false });
  assert.equal(veto.score, 0); assert.ok(veto.reasons.indexOf('shop-category') !== -1); assert.equal(veto.categoryOk, false);
  assert.equal(score('Sunflower oil', 'Huile de tournesol', { brand: 'SOLARA', food: false }).score, 0, 'in English too');
  assert.equal(score('Huile', 'Huile cheveux brillance intense', { brand: 'CAPILIA', food: false }).score, 0);
  assert.equal(score('Savon', 'Savon', { brand: 'EXEMPLE', food: true }).score, 0, 'the reverse: food is never the household soap');
  assert.ok(score('Savon', 'Savon', { brand: 'EXEMPLE', food: false }).score >= M.AUTO);
  // unknown shelf: the words decide
  assert.ok(score('Huile', 'Huile de tournesol', { brand: 'SOLARA' }).score >= M.AUTO);
});

test('Fix A2: the usual pack size never makes a capped match sure; sure() sets the household\'s limits aside, not what the article is', () => {
  const soin = M.score({ name: 'Huile', packQty: 250, packUnit: 'ml' }, null, { title: 'Huile soin éclat', brand: 'CAPILIA', sizeText: '250 ML' });
  assert.equal(soin.score, 0.75); assert.ok(soin.reasons.indexOf('same-size') !== -1);
  assert.equal(M.score({ name: 'Pain', packQty: 500, packUnit: 'g' }, null, { title: 'Pain de mie', brand: 'BOULA', sizeText: '500G' }).score, 0.75, 'before: 0.80');
  assert.equal(M.score({ name: 'Huile', packQty: 1, packUnit: 'l' }, null, { title: 'Huile de tournesol', brand: 'SOLARA', sizeText: '1L' }).score, 0.93);
  // limits say what to buy: an article outside them is still the product
  const strict = { name: 'Huile', brand: 'SOLARA', pref: { mode: 'strict', excludedBrands: ['OLIVIA'], packMax: 2 } };
  const other = { title: 'Huile de tournesol', brand: 'OLIVIA', sizeText: '5L' };
  assert.ok(M.score(strict, null, other).score < M.AUTO);
  assert.equal(M.sure(strict, other), true);
  assert.equal(M.sure(strict, { title: 'Huile cheveux brillance intense', brand: 'CAPILIA' }), false);
  assert.equal(M.sure({ name: 'Huile', pref: { preferredBrand: 'SOLARA' } }, { title: 'Huile', brand: 'SOLARA' }), true, 'the brand it prefers still counts');
  assert.equal(typeof M.VERSION, 'number');
});
