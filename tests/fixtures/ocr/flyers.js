// Synthetic shop flyer and catalogue pages as ML Kit would read them (see build.js), each with what
// TS.receipt.parseFlyer must find. Chain names are real; every product, brand, price and date is invented, and no
// page here copies a real flyer. Text heights are in pixels: names ~26, big prices ~90, old prices and badges ~30;
// { space } rows stand for the products' pictures.
'use strict';
const { ean13 } = require('./build.js');

const at = (text, x, size, extra) => Object.assign({ text, x, size: size || 26 }, extra || {});
const row = (...cells) => ({ cells });
// a price as flyers print it: the amount and a small "DT" after it
const price = (text, x, size) => [at(text, x, size || 90), { text: 'DT', size: 30, gap: 0.1 }];
// big dinars, small millimes raised beside them, "DT" after
const split = (dinars, millimes, x, size) => [at(dinars, x, size || 90), { text: millimes, size: Math.round((size || 90) * 0.45), dy: 0, gap: 0.05 },
  { text: 'DT', size: 30, gap: 0.1 }];
const TODAY = '2026-12-28';

const FLYERS = {
  // two columns, three rows: names of two or three lines, old prices, badges, marketing words, a split price
  'grid-six': {
    spec: { w: 1000, rows: [
      row(at('CARREFOUR MARKET', 0.05, 56)), row(at('Du 24/12 au 05/01', 0.05, 30)), { space: 80 },
      row(at('NOUVEAU', 0.05, 22), at('PROMO', 0.55, 22)),
      row(at('HUILE DE TOURNESOL', 0.05), at('CAFE MOULU', 0.55)),
      row(at('SOLARA 1L', 0.05), at('KAHWA DOR 250G', 0.55)),
      row(at('-25%', 0.05, 34), at('6,600', 0.3, 30), at('PRIX CHOC', 0.55, 26)),
      row(...price('4,950', 0.2), ...split('7', '900', 0.62)),
      { space: 140 },
      row(at('YAOURT AROMATISE', 0.05), at('EAU MINERALE', 0.55)),
      row(at('FRAISE LAITO', 0.05), at('SOURCE CLAIRE', 0.55)),
      row(at('4 x 110G', 0.05), at('6 x 1,5L', 0.55)),
      row(at('4,200', 0.78, 30)),
      row(...price('1,200', 0.2), at('3,600', 0.6, 90), at('-14%', 0.88, 34, { dy: 0 })),
      { space: 140 },
      row(at('LESSIVE POUDRE', 0.05), at('PATES SPAGHETTI', 0.55)),
      row(at('LAVIX', 0.05), at('DORATA 500G', 0.55)),
      row(at('3KG', 0.05), at('SUPER PRIX', 0.55, 22)),
      row(at('au lieu de 22,500 DT', 0.05, 22)),
      row(...price('18,900', 0.2), ...price('0,890', 0.62)),
      { space: 40 },
      row(at('Dans la limite des stocks disponibles', 0.05, 18), at('3', 0.95, 18))
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'Carrefour Market', chain: 'carrefour' }, validFrom: '2026-12-24', validTo: '2027-01-05', warnings: [],
      items: [
        { name: 'Huile de Tournesol Solara 1L', price: 4.95, oldPrice: 6.6, pct: 25, size: '1L', loose: false, condition: '', confidence: 'high' },
        { name: 'Cafe Moulu Kahwa Dor 250g', price: 7.9, oldPrice: null, pct: null, size: '250G', loose: false, condition: '', confidence: 'medium' },
        { name: 'Yaourt Aromatise Fraise Laito 4 X 110g', price: 1.2, oldPrice: null, pct: null, size: '4 x 110G', confidence: 'high' },
        { name: 'Eau Minerale Source Claire 6 X 1,5L', price: 3.6, oldPrice: 4.2, pct: 14, size: '6 x 1,5L', confidence: 'high' },
        { name: 'Lessive Poudre Lavix 3kg', price: 18.9, oldPrice: 22.5, pct: 16, size: '3KG', confidence: 'high' },
        { name: 'Pates Spaghetti Dorata 500g', price: 0.89, oldPrice: null, pct: null, size: '500G', confidence: 'high' }
      ]
    }
  },
  // big dinars and small raised millimes, as separate lines: "3" + "490", "12" + ",900", "4" + "990DT"
  'split-prices': {
    spec: { w: 1000, rows: [
      row(at('MONOPRIX', 0.05, 50)), { space: 60 },
      row(at('THON ENTIER MARINO', 0.05), at('FROMAGE FONDU', 0.55)),
      row(at('160G', 0.05), at('CREMIA 16 portions', 0.55)),
      row(at('3', 0.2, 100), { text: '490', size: 44, dy: 0, gap: 0.05 }, at('12', 0.6, 100), { text: ',900', size: 44, dy: 0, gap: 0.05 }),
      { space: 140 },
      row(at('CHOCOLAT NOIR', 0.05)),
      row(at('CACAO PLUS 100G', 0.05)),
      row(at('4', 0.2, 100), { text: '990DT', size: 40, dy: 0, gap: 0.05 })
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'Monoprix', chain: 'monoprix' }, validFrom: null, validTo: null, warnings: [],
      items: [
        { name: 'Thon Entier Marino 160g', price: 3.49, size: '160G', confidence: 'medium' },
        { name: 'Fromage Fondu Cremia 16 Portions', price: 12.9, size: '', confidence: 'medium' },
        { name: 'Chocolat Noir Cacao Plus 100g', price: 4.99, size: '100G', confidence: 'medium' }
      ]
    }
  },
  // fruit and vegetables sold by the kilo: "le kg" under the price, "DT/kg" beside it; a bunch sold by the piece
  'produce-kg': {
    spec: { w: 1000, rows: [
      row(at('AZIZA', 0.05, 50)), row(at('Offre valable du 26/12 au 31/12', 0.05, 24)), { space: 60 },
      row(at('TOMATES', 0.05), at('BANANES IMPORTEES', 0.55)),
      row(...price('1,290', 0.2, 80), at('4,500', 0.6, 80), { text: 'DT/kg', size: 30, gap: 0.1 }),
      row(at('le kg', 0.22, 24)),
      { space: 140 },
      row(at('POMMES GOLDEN', 0.05), at('PERSIL', 0.55)),
      row(...split('3', '990', 0.2, 80), ...price('0,500', 0.6, 80)),
      row(at('le kg', 0.22, 24), at('la botte', 0.62, 24))
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'Aziza', chain: 'aziza' }, validFrom: '2026-12-26', validTo: '2026-12-31', warnings: [],
      items: [
        { name: 'Tomates', price: 1.29, loose: true, confidence: 'medium' },
        { name: 'Bananes Importees', price: 4.5, loose: true, confidence: 'high' },
        { name: 'Pommes Golden', price: 3.99, loose: true, confidence: 'medium' },
        { name: 'Persil', price: 0.5, loose: false, confidence: 'medium' }
      ]
    }
  },
  // a card price, multi-buys, a lot: the conditions stay out of the names; "2ème à -50%" is not a badge
  'conditions': {
    spec: { w: 1000, rows: [
      row(at('MONOPRIX', 0.05, 50)), { space: 60 },
      row(at('GEL DOUCHE FRAICHEUR', 0.05), at('DETERGENT SOLS', 0.55)),
      row(at('NOVALIA 250ml', 0.05), at('BRILLO 1L', 0.55)),
      row(at('1 acheté = 1 offert', 0.55, 24)),
      row(...price('5,400', 0.2), ...price('6,750', 0.6)),
      row(at('AVEC LA CARTE FIDÉLITÉ', 0.05, 22)),
      { space: 140 },
      row(at('BISCUITS SABLES', 0.05), at('SAVON DOUX', 0.55)),
      row(at('MIELLA', 0.05), at('LOT DE 2', 0.55)),
      row(at('2ème à -50%', 0.05, 30)),
      row(...price('2,300', 0.2), ...price('3,200', 0.6))
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'Monoprix', chain: 'monoprix' }, validFrom: null, validTo: null, warnings: [],
      items: [
        { name: 'Gel Douche Fraicheur Novalia 250ml', price: 5.4, pct: null, size: '250ml', condition: 'AVEC LA CARTE FIDÉLITÉ', confidence: 'medium' },
        { name: 'Detergent Sols Brillo 1L', price: 6.75, pct: null, condition: '1 acheté = 1 offert', confidence: 'medium' },
        { name: 'Biscuits Sables Miella', price: 2.3, pct: null, oldPrice: null, condition: '2ème à -50%', confidence: 'medium' },
        { name: 'Savon Doux', price: 3.2, pct: null, condition: 'LOT DE 2', confidence: 'medium' }
      ]
    }
  },
  // sizes, dates, quantities, a phone number, a barcode, a page number, a lone badge: none of them is a price
  'not-prices': {
    spec: { w: 1000, rows: [
      row(at('GÉANT', 0.05, 50)), row(at("valable jusqu'au 05/01/2027", 0.05, 24)), row(at('Tel 00 000 000', 0.05, 20)), { space: 60 },
      row(at('JUS ORANGE PULPA', 0.05), at('RIZ LONG GRAIN', 0.55)),
      row(at('6 x 1,5 L', 0.05), at('1 KG', 0.55)),
      row(at('x2', 0.05, 30), at('-20%', 0.8, 34)),
      row(...price('8,990', 0.2), ...price('2,350', 0.6)),
      row(at('12,5', 0.05, 22), at('24.12', 0.4, 22), at('1,5 L', 0.55, 22)),
      { space: 60 },
      row(at(ean13('619000000909'), 0.05, 20), at('Page 2', 0.85, 20)),
      row(at('lot de 3', 0.05, 20), at('2', 0.5, 20), at('05/01/2027', 0.7, 20))
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'Géant', chain: 'geant' }, validFrom: null, validTo: '2027-01-05', warnings: [],
      items: [
        { name: 'Jus Orange Pulpa 6 X 1,5 L', price: 8.99, oldPrice: null, pct: null, size: '6 x 1,5 L', condition: '', confidence: 'high' },
        { name: 'Riz Long Grain 1 Kg', price: 2.35, oldPrice: null, pct: 20, size: '1 KG', condition: '', confidence: 'high' }
      ]
    }
  },
  // letters read for digits in the prices: repaired, but low confidence and a warning
  'ocr-noisy': {
    spec: { w: 1000, rows: [
      row(at('MG', 0.05, 50)), { space: 60 },
      row(at('SUCRE BLANC', 0.05), at('FARINE FINE', 0.55)),
      row(at('DOUCEA 1KG', 0.05), at('MOULINA 1KG', 0.55)),
      row(at('2,99O', 0.2, 90), at('l,350', 0.6, 90)),
      { space: 140 },
      row(at('SEMOULE MOYENNE', 0.05)),
      row(...price('1,850', 0.2))
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'MG', chain: 'mg' }, warnings: [/digits were unclear/],
      items: [
        { name: 'Sucre Blanc Doucea 1kg', price: 2.99, confidence: 'low' },
        { name: 'Farine Fine Moulina 1kg', price: 1.35, confidence: 'low' },
        { name: 'Semoule Moyenne', price: 1.85, confidence: 'high' }
      ]
    }
  },
  // pictures without names: two prices that cannot be matched to a product are left out and counted
  'nameless': {
    spec: { w: 1000, rows: [
      row(at('BEN YAGHLANE', 0.05, 50)), { space: 60 },
      row(at('CONFITURE ABRICOT', 0.05)),
      row(at('FRUITELLA 370G', 0.05)),
      row(...price('3,750', 0.2), ...price('9,990', 0.6)),
      { space: 140 },
      row(...price('5,250', 0.2))
    ] },
    today: TODAY,
    expect: {
      shop: { text: 'Ben Yaghlane', chain: 'benyaghlane' }, warnings: ['2 prices without a name were left out.'],
      items: [{ name: 'Confiture Abricot Fruitella 370g', price: 3.75, confidence: 'high' }]
    }
  },
  // the old price and the badge disagree (1,350 instead of 2,490 is -46%, not -30%): both kept, low confidence
  'disagree': {
    spec: { w: 1000, rows: [
      row(at('LAIT DEMI ECREME', 0.05)), row(at('VITALO 1L', 0.05)),
      row(at('-30%', 0.05, 34), at('2,490', 0.3, 30)),
      row(...split('1', '350', 0.2))
    ] },
    today: TODAY,
    expect: {
      shop: null, warnings: [/^Check "Lait Demi Ecreme Vitalo 1L": -30% and the old price 2\.490 DT do not agree\.$/],
      items: [{ name: 'Lait Demi Ecreme Vitalo 1L', price: 1.35, oldPrice: 2.49, pct: 30, confidence: 'low' }]
    }
  }
};

module.exports = { FLYERS, TODAY };
