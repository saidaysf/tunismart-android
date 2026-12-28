// Synthetic shelf price tags as ML Kit would read them (see build.js), each with what TS.receipt.parseTag must find.
// Products and brands are invented except the contract's own example brand (Délice). Rows flow left to right; sizes are
// the text heights in pixels, so the price is the biggest text as on a real label.
'use strict';
const { ean13 } = require('./build.js');

const EAN_A = ean13('619000000707'), EAN_B = ean13('619000000808');
const BAD_EAN = EAN_B.slice(0, 12) + String((Number(EAN_B[12]) + 1) % 10);
const line = (text, size, x) => ({ cells: [Object.assign({ text, size }, x === undefined ? {} : { x })], flow: true });
const price = (text, size, cur, extra) => ({ cells: [Object.assign({ text, size, x: 0.22 }, extra || {})].concat(cur ? [{ text: cur, size: Math.round(size / 3), gap: 0.12 }] : []), flow: true });

const TAGS = {
  'tag-basic': {
    spec: { w: 800, rows: [line('LAIT DEMI ECREME UHT 1L', 44), line('DELICE', 28), price('1,350', 130, 'DT'), line('Prix au litre : 1,350 DT', 22), line(EAN_A, 22)] },
    expect: { name: 'Lait Demi Ecreme Uht 1L', brand: 'Delice', price: 1.35, oldPrice: null, packQty: 1, packUnit: 'l', unitPrice: 1.35, unitBase: 'l',
      loose: false, promoPct: null, barcode: EAN_A, confidence: 'high', warnings: [] }
  },
  // big dinars, small millimes printed high beside them, "DT" on its own
  'tag-split-millimes': {
    spec: { w: 800, rows: [line('HUILE VEGETALE SOLARA', 40), line('1L', 30),
      { cells: [{ text: '4', size: 160, x: 0.25 }, { text: '990', size: 64, dy: 0, gap: 0.05 }, { text: 'DT', size: 40, gap: 0.1 }], flow: true },
      line('Prix au litre 4,990 DT', 22)] },
    expect: { name: 'Huile Vegetale Solara', price: 4.99, packQty: 1, packUnit: 'l', unitPrice: 4.99, unitBase: 'l', loose: false, confidence: 'high', warnings: [] }
  },
  'tag-promo-labelled': {
    spec: { w: 800, rows: [line('PROMO -20%', 36), line('BISCUITS CHOCOLAT CROKO', 38), line('6 X 30G', 26), line('au lieu de 2,490 DT', 26), price('1,990', 120, 'DT')] },
    expect: { name: 'Biscuits Chocolat Croko', price: 1.99, oldPrice: 2.49, promoPct: 20, packQty: 180, packUnit: 'g', unitPrice: 11.056, unitBase: 'kg',
      loose: false, confidence: 'high', warnings: [] }
  },
  // a promotion tag: the second, higher amount without a label is the old price
  'tag-promo-unlabelled': {
    spec: { w: 800, rows: [{ cells: [{ text: 'PROMO', size: 40 }, { text: '-25%', size: 40, gap: 1 }], flow: true }, line('LESSIVE POUDRE LAVINO 3KG', 34),
      line('17,920', 60, 0.6), price('13,440', 120, 'DT')] },
    expect: { name: 'Lessive Poudre Lavino 3kg', price: 13.44, oldPrice: 17.92, promoPct: 25, packQty: 3, packUnit: 'kg', unitPrice: 4.48, unitBase: 'kg',
      loose: false, confidence: 'high', warnings: [] }
  },
  // sold by weight: the price is per kg
  'tag-loose-kg': {
    spec: { w: 800, rows: [line('TOMATE', 48), line('Categorie I Calibre 57-67', 20), price('1,800', 130, 'DT/kg')] },
    expect: { name: 'Tomate', price: 1.8, oldPrice: null, packQty: null, packUnit: null, unitPrice: 1.8, unitBase: 'kg', loose: true, confidence: 'high', warnings: [] }
  },
  'tag-arabic-currency': {
    spec: { w: 800, rows: [line('SUCRE BLANC DOUCEA 1KG', 40), price('1,250', 120, '\u062f.\u062a')] },
    expect: { name: 'Sucre Blanc Doucea 1kg', price: 1.25, packQty: 1, packUnit: 'kg', unitPrice: 1.25, unitBase: 'kg', loose: false, confidence: 'high', warnings: [] }
  },
  // turned by 5°, a letter read for a digit in the price, a price per kg, an EAN
  'tag-skewed-noisy': {
    spec: { w: 800, skew: 5, rows: [line('CAFE MOULU KAHWIA 250G', 40), price('6,9OO', 130, 'DT'), line('Prix au kg : 27,600 DT', 22), line(EAN_B, 22)] },
    expect: { name: 'Cafe Moulu Kahwia 250g', price: 6.9, packQty: 250, packUnit: 'g', unitPrice: 27.6, unitBase: 'kg', barcode: EAN_B, confidence: 'medium',
      warnings: [/digits were unclear/] }
  },
  // "Ancien prix": the old price is labelled; the name runs on two lines
  'tag-ancien-prix': {
    spec: { w: 800, rows: [line('THON ENTIER MARINO', 40), line('HUILE VEGETALE 160G', 30), line('Ancien prix : 4,200 DT', 24), price('3,600', 120, 'DT')] },
    expect: { name: 'Thon Entier Marino Huile Vegetale 160g', price: 3.6, oldPrice: 4.2, promoPct: 14, packQty: 160, packUnit: 'g', unitPrice: 22.5, unitBase: 'kg',
      confidence: 'high', warnings: [] }
  },
  // no box at all: the amount with "DT" is the price, the P.U. line the unit price
  'tag-no-geometry': {
    spec: { w: 800, drop: 'all', rows: [line('YAOURT NATURE LAITIA 4X110G', 36), price('1,800', 110, 'DT'), line('P.U. 0,450 DT', 22)] },
    expect: { name: 'Yaourt Nature Laitia 4x110g', price: 1.8, packQty: 440, packUnit: 'g', unitPrice: 0.45, unitBase: 'unit', confidence: 'medium',
      warnings: [/without positions/] }
  },
  // a barcode whose check digit is wrong is not read
  'tag-bad-ean': {
    spec: { w: 800, rows: [line('RIZ LONG GRAIN 1KG', 40), price('2,150', 120, 'DT'), line(BAD_EAN, 22)] },
    expect: { name: 'Riz Long Grain 1kg', price: 2.15, barcode: '', packQty: 1, packUnit: 'kg', unitPrice: 2.15, unitBase: 'kg', confidence: 'high', warnings: [] }
  },
  // a price per 100 g is given per kg
  'tag-per-100g': {
    spec: { w: 800, rows: [line('AMANDES DECORTIQUEES 200G', 36), price('4,990', 120, 'DT'), line('Prix au 100 g : 2,495 DT', 22)] },
    expect: { name: 'Amandes Decortiquees 200g', price: 4.99, packQty: 200, packUnit: 'g', unitPrice: 24.95, unitBase: 'kg', confidence: 'high', warnings: [] }
  },
  // two prices of the same size and no label: the first is taken, and the tag says to check
  'tag-two-alike': {
    spec: { w: 900, rows: [line('EAU MINERALE SOURCIA', 36), { cells: [{ text: '0,650', size: 100, x: 0.08 }, { text: '3,600', size: 100, x: 0.55 }], flow: true },
      { cells: [{ text: '1,5L', size: 30, x: 0.1 }, { text: '6 X 1,5L', size: 30, x: 0.56 }], flow: true }] },
    expect: { name: 'Eau Minerale Sourcia', price: 0.65, confidence: 'medium', warnings: [/look alike/] }
  }
};

module.exports = { TAGS, EAN_A, EAN_B, BAD_EAN };
