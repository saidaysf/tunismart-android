// Synthetic receipts as ML Kit would read them (see build.js), each with what TS.receipt.parseReceipt must find.
// Shops, addresses, phone numbers, tax ids and cashiers are invented; brands are invented except the two of the contract's
// own examples (Délice, Vitalait). Amounts are in DT with millimes, as Tunisian tills print them.
'use strict';
const { ean13 } = require('./build.js');

const E = ['619000000101', '619000000202', '619000000303', '619000000404', '619000000505'].map(ean13);
const at = (x, text) => ({ cells: [{ text, x }] });

const RECEIPTS = {
  // a plain ticket: header noise, a quantity line under its article, a discount line, tax letters, cash and change
  'monoprix-basic': {
    spec: {
      rows: ['MONOPRIX', 'MAGASIN EXEMPLE 04', "RUE DE L'EXEMPLE 12", 'TEL : 00 000 000', 'MF : 0000000/X/A/M/000',
        ['TICKET N\u00b0 0042', 'CAISSE 03'], ['27/12/2026', '18:42'], '',
        ['LAIT DEMI ECREME DELICE 1L', '1,350 A'], ['YAOURT VIT NAT', '1,300 A'], at(0.1, '2 x 0,650'),
        ['PAIN DE MIE 500G', '2,450 B'], ['EAU MINERALE 1,5L', '0,750 A'], ['REMISE', '-0,100'],
        ['HUILE VEGETALE SOLARA 1L', '4,990 A'], ['SUCRE BLANC 1KG', '1,400 A'], '',
        ['TOTAL', '12,140'], ['ESPECES', '20,000'], ['RENDU', '7,860'], '', "NOMBRE D'ARTICLES : 7", 'MERCI DE VOTRE VISITE']
    },
    expect: {
      chain: 'monoprix', shop: 'Monoprix', date: '2026-12-27', total: 12.14, itemsSum: 12.14, totalMatches: true, warnings: [],
      items: [
        ['Lait Demi Ecreme Delice 1L', 1.35, { qty: 1, unit: 'unit', unitPrice: 1.35 }],
        ['Yaourt Vit Nat', 1.3, { qty: 2, unit: 'unit', unitPrice: 0.65 }],
        ['Pain de Mie 500g', 2.45],
        ['Eau Minerale 1,5L', 0.65, { discount: 0.1, unitPrice: 0.75 }],
        ['Huile Vegetale Solara 1L', 4.99],
        ['Sucre Blanc 1kg', 1.4]
      ]
    }
  },
  // names and prices in two blocks (columns), EAN codes at the start, a subtotal, the stamp duty, the VAT table, a card
  'carrefour-market-columns': {
    spec: {
      skew: 3, blocks: 'columns',
      rows: ['CARREFOUR MARKET', 'CENTRE EXEMPLE', 'TEL 00 000 111', 'MF 0000000/Y/B/M/000', ['27-12-2026', '10:05'], '',
        [E[0] + ' LAIT ENTIER LACTA 1L', '1,420 T1'], [E[1] + ' BEURRE DOUX 200G', '3,650 T1'], [E[2] + ' CAFE MOULU KAHWIA 250G', '6,900 T2'],
        [E[3] + ' PATES SPAGHETTI PASTARA 500G', '1,150 T1'], [E[4] + " JUS D'ORANGE 1L", '2,890 T2'], '',
        ['S/TOTAL', '16,010'], ['TIMBRE FISCAL', '0,100'], ['TOTAL TTC', '16,110'], ['CARTE BANCAIRE', '16,110'], '',
        ['T1 7%', '5,420', '0,355'], ['T2 19%', '9,790', '1,563'], 'MERCI DE VOTRE VISITE']
    },
    expect: {
      chain: 'carrefour', shop: 'Carrefour Market', date: '2026-12-27', total: 16.11, itemsSum: 16.01, totalMatches: false, totalExplained: true, subtotal: 16.01,
      fees: 0.1, warnings: [/^The receipt adds 0\.100 DT of stamp duty or rounding to the lines\.$/],
      items: [
        ['Lait Entier Lacta 1L', 1.42, { code: E[0] }], ['Beurre Doux 200g', 3.65, { code: E[1] }], ['Cafe Moulu Kahwia 250g', 6.9, { code: E[2] }],
        ['Pates Spaghetti Pastara 500g', 1.15, { code: E[3] }], ["Jus d'Orange 1L", 2.89, { code: E[4] }]
      ]
    }
  },
  // the chain in Arabic, a quantity line under its article, a promotion line, "NET A PAYER", a two-digit year
  'aziza-arabic': {
    spec: {
      rows: ['\u0639\u0632\u064a\u0632\u0629', 'AZIZA', 'EPICERIE EXEMPLE 09', 'TEL 00 000 222', ['27/12/26', '09:15'], '',
        ['TOMATE CONCENTRE DBL 400G', '2,300 A'], ['HARISSA EXEMPLE 135G', '2,940 A'], at(0.1, '3 x 0,980'),
        ['THON ENTIER HUILE 160G', '3,200 A'], ['REMISE PROMO', '-0,320'], ['SEMOULE FINE 1KG', '1,050 B'], ['OEUFS X6', '1,800 B'], '',
        ['NET A PAYER', '10,970'], ['ESPECES', '11,000'], ['RENDU', '0,030'], 'MERCI ET A BIENTOT']
    },
    expect: {
      chain: 'aziza', shop: '\u0639\u0632\u064a\u0632\u0629', date: '2026-12-27', total: 10.97, itemsSum: 10.97, totalMatches: true, warnings: [],
      items: [
        ['Tomate Concentre Dbl 400g', 2.3], ['Harissa Exemple 135g', 2.94, { qty: 3, unitPrice: 0.98 }],
        ['Thon Entier Huile 160g', 2.88, { discount: 0.32, unitPrice: 3.2 }], ['Semoule Fine 1kg', 1.05], ['Oeufs X6', 1.8]
      ]
    }
  },
  // weighed articles (the weight under the name, on the same row, under the amount), a quantity before the name,
  // meal vouchers, dd.mm.yyyy
  'mg-weighed': {
    spec: {
      rows: ['M.G', 'MAGASIN GENERAL', 'SUCCURSALE EXEMPLE 21', ['27.12.2026', '12:30'], '',
        'TOMATE', ['1,245 kg x 1,800 DT/kg', '2,241'], ['BANANE 0.512 KG X 4.990', '2,555'], ['2 LAIT DEMI ECREME 1L', '2,700'],
        ['POMME DE TERRE', '1,575'], at(0.1, '0,750 kg x 2,100 DT/kg'), ['FROMAGE TRIANGLE LAITIA', '3,450'], '',
        ['TOTAL', '12,521'], ['TICKET RESTAURANT', '10,000'], ['PLUXEE', '2,521']]
    },
    expect: {
      chain: 'mg', shop: 'M.G', date: '2026-12-27', total: 12.521, itemsSum: 12.521, totalMatches: true, warnings: [],
      items: [
        ['Tomate', 2.241, { qty: 1.245, unit: 'kg', unitPrice: 1.8 }], ['Banane', 2.555, { qty: 0.512, unit: 'kg', unitPrice: 4.99 }],
        ['Lait Demi Ecreme 1L', 2.7, { qty: 2, unit: 'unit', unitPrice: 1.35 }], ['Pomme de Terre', 1.575, { qty: 0.75, unit: 'kg', unitPrice: 2.1 }],
        ['Fromage Triangle Laitia', 3.45]
      ]
    }
  },
  // quantity lines above their article, a promotion, a cancelled article, a card, yyyy-mm-dd, the photo turned the other way
  'geant-qty-before': {
    spec: {
      skew: -5,
      rows: ['GEANT', 'HYPERMARCHE EXEMPLE', ['2026-12-27', '16:20'], '',
        at(0.1, '2 X 1.350'), ['LAIT DEMI ECREME LACTA 1L', '2.700'], at(0.1, '3 X 0.450'), ['YAOURT FRAISE LAITIA', '1.350'],
        ['PROMO YAOURT', '-0.150'], ['SODA COLA EXEMPLE 1L', '1.800'], 'ANNULATION', ['SODA COLA EXEMPLE 1L', '-1.800'],
        ['BISCUITS CHOCOLAT CROKO', '0.950'], ['SUCRE EN MORCEAUX 1KG', '1.950'], '', ['TOTAL', '6.800'], ['CB', '6.800']]
    },
    expect: {
      chain: 'geant', shop: 'Geant', date: '2026-12-27', total: 6.8, itemsSum: 6.8, totalMatches: true, warnings: [],
      items: [
        ['Lait Demi Ecreme Lacta 1L', 2.7, { qty: 2, unitPrice: 1.35 }], ['Yaourt Fraise Laitia', 1.2, { qty: 3, unitPrice: 0.45, discount: 0.15 }],
        ['Biscuits Chocolat Croko', 0.95], ['Sucre en Morceaux 1kg', 1.95]
      ]
    }
  },
  // columns: designation, quantity, unit price, amount; "2X1.350 = 2.700" under a name; "MONTANT"; Sodexo and change
  'benyaghlane-columnar': {
    spec: {
      rows: ['BEN YAGHLANE', 'SUPERETTE EXEMPLE', '27/12/2026', '', ['DESIGNATION', 'QTE', 'P.U', 'MONTANT'],
        ['LAIT ENTIER LACTA 1L', '2', '1,420', '2,840'], ['PAIN COMPLET BOULA', '1', '0,900', '0,900'], ['OLIVES VERTES 500G', '1', '3,750', '3,750'],
        ['LENTILLES 1KG', '2', '2,600', '5,200'], 'CAFE SOLUBLE KAHWIA', at(0.1, '2X1.350 = 2.700'), '',
        ['MONTANT', '15,390'], ['SODEXO', '20,000'], ['A RENDRE', '4,610']]
    },
    expect: {
      chain: 'benyaghlane', shop: 'Ben Yaghlane', date: '2026-12-27', total: 15.39, itemsSum: 15.39, totalMatches: true, warnings: [],
      items: [
        ['Lait Entier Lacta 1L', 2.84, { qty: 2, unitPrice: 1.42 }], ['Pain Complet Boula', 0.9, { qty: 1, unitPrice: 0.9 }],
        ['Olives Vertes 500g', 3.75, { qty: 1 }], ['Lentilles 1kg', 5.2, { qty: 2, unitPrice: 2.6 }], ['Cafe Soluble Kahwia', 2.7, { qty: 2, unitPrice: 1.35 }]
      ]
    }
  },
  // OCR noise: letters for digits, spaces inside amounts, a misspelt chain, a return; turned by 6°
  'carrefour-express-noisy': {
    spec: {
      skew: 6, noise: { jitter: 2, seed: 3 },
      rows: ['CARREF0UR EXPRESS', 'POINT EXEMPLE 33', ['27/12/2026', '20:15'], '',
        ['EAU MINERALE SOURCIA 6X1,5L', '3,9OO'], ['LESSIVE LIQUIDE LAVINO 2L', '12, 500'], ['MOUCHOIRS X10', 'l,200'],
        ['DENTIFRICE BLANC 75ML', '2 950'], ['RETOUR ARTICLE', '-1,500'], '', ['TOTAL', '19,05O'], ['ESPECES', '20,000'], ['RENDU', '0,950']]
    },
    expect: {
      chain: 'carrefour', shop: 'Carref0ur Express', date: '2026-12-27', total: 19.05, itemsSum: 20.55, totalMatches: false, totalExplained: true, returns: 1.5,
      warnings: [/return of 1\.500 DT/, /digits were unclear/],
      items: [
        ['Eau Minerale Sourcia 6x1,5L', 3.9, { confidence: 'medium' }], ['Lessive Liquide Lavino 2L', 12.5],
        ['Mouchoirs X10', 1.2, { confidence: 'medium' }], ['Dentifrice Blanc 75ml', 2.95]
      ]
    }
  },
  // no box at all: the names block and the prices block are put side by side again
  'monoprix-no-geometry': {
    spec: {
      blocks: 'columns', drop: 'all',
      rows: ['MONOPRIX', 'TEL 00 000 333', '', ['LAIT DELICE 1L', '1,350'], ['YAOURT VITALAIT NATURE', '0,450'], ['BEURRE 100G', '1,950'],
        ['TOTAL', '3,750'], '', '27/12/2026']
    },
    expect: {
      chain: 'monoprix', shop: 'Monoprix', date: '2026-12-27', total: 3.75, itemsSum: 3.75, totalMatches: true,
      warnings: [/without positions/],
      items: [['Lait Delice 1L', 1.35, { confidence: 'medium' }], ['Yaourt Vitalait Nature', 0.45], ['Beurre 100g', 1.95]]
    }
  },
  // some lines without boxes, a misspelt chain, a loyalty discount on the whole receipt after the subtotal, a cheque
  'aziza-mixed': {
    spec: {
      drop: { lines: [4, 5, 13] },
      rows: ['AZlZA', 'BOUTIQUE EXEMPLE', '', ['CONFITURE FRAISE DOUCEA 370G', '2,650'], ['BISCUITS FOURRES CROKO', '1,100'],
        ['SAVON LIQUIDE EXEMPLE 500ML', '3,200'], ['ESSUIE TOUT X2', '2,400'], '', ['S/TOTAL', '9,350'], ['REMISE FIDELITE', '-0,500'],
        ['TOTAL', '8,850'], ['CHEQUE', '8,850'], ['27/12/2026', '17:00']]
    },
    expect: {
      chain: 'aziza', shop: 'Azlza', date: '2026-12-27', total: 8.85, itemsSum: 9.35, totalMatches: false, totalExplained: true, subtotal: 9.35, receiptDiscount: 0.5,
      warnings: [/discount of 0\.500 DT on the whole receipt/],
      items: [['Confiture Fraise Doucea 370g', 2.65], ['Biscuits Fourres Croko', 1.1], ['Savon Liquide Exemple 500ml', 3.2], ['Essuie Tout X2', 2.4]]
    }
  },
  // one ML Kit line per printed row (the price far right of the name), article codes, "2 * 1.350" under its article
  'mg-merged': {
    spec: {
      merge: true,
      rows: ['MAGASIN GENERAL', ['27/12/2026', '11:11'], '', ['001234 RIZ LONG 1KG', '2,150'], ["001250 HUILE D'OLIVE OLEANA 1L", '14,900'],
        ['002310 THE VERT EXEMPLE', '2,700'], at(0.1, '2 * 1.350'), '', ['TOTAL', '19,750'], ['ESPECES', '20,000'], ['RENDU', '0,250']]
    },
    expect: {
      chain: 'mg', shop: 'Magasin General', date: '2026-12-27', total: 19.75, itemsSum: 19.75, totalMatches: true, warnings: [],
      items: [
        ['Riz Long 1kg', 2.15, { code: '001234' }], ["Huile d'Olive Oleana 1L", 14.9, { code: '001250' }],
        ['The Vert Exemple', 2.7, { code: '002310', qty: 2, unitPrice: 1.35 }]
      ]
    }
  },
  // cancelled articles (after "ANNULATION", and the same article again with a minus), split payment, article count
  'benyaghlane-voids': {
    spec: {
      rows: ['BENYAGHLENE', '27/12/2026 19:05', '', ['YAOURT NATURE VITALAIT', '0,450'], ['YAOURT NATURE VITALAIT', '0,450'],
        ['CHIPS EXEMPLE 100G', '1,200'], 'ANNULATION', ['CHIPS EXEMPLE 100G', '-1,200'], ['GATEAU EXEMPLE', '0,800'],
        ['GATEAU EXEMPLE', '-0,800'], ['FARINE 1KG', '0,950'], '', ['TOTAL', '1,850'], ['CARTE', '1,000'], ['ESPECES', '0,850'],
        "NOMBRE D'ARTICLES 3"]
    },
    expect: {
      chain: 'benyaghlane', shop: 'Benyaghlene', date: '2026-12-27', total: 1.85, itemsSum: 1.85, totalMatches: true, warnings: [],
      items: [['Yaourt Nature Vitalait', 0.45], ['Yaourt Nature Vitalait', 0.45], ['Farine 1kg', 0.95]]
    }
  },
  // a shop that is not a chain; amounts followed by "DT"; "A PAYER"
  'epicerie-unknown': {
    spec: {
      rows: ['EPICERIE EXEMPLE', '27/12/2026', '', ['PAIN', '0,250 DT'], ['LAIT 1L', '1,350 DT'], ['OEUFS', '1,500 DT'], '', ['A PAYER', '3,100 DT']]
    },
    expect: {
      chain: null, shop: 'Epicerie Exemple', date: '2026-12-27', total: 3.1, itemsSum: 3.1, totalMatches: true, warnings: [],
      items: [['Pain', 0.25], ['Lait 1L', 1.35], ['Oeufs', 1.5]]
    }
  },
  // the lines do not make the total (a line was not read): said, and nothing is "high"
  'carrefour-mismatch': {
    spec: { rows: ['CARREFOUR', '27/12/2026', '', ['YAOURT A BOIRE FRAISE', '1,200'], ['COMPOTE POMME X4', '2,300'], '', ['TOTAL', '4,700']] },
    expect: {
      chain: 'carrefour', shop: 'Carrefour', date: '2026-12-27', total: 4.7, itemsSum: 3.5, totalMatches: false,
      warnings: [/^The lines add up to 3\.500 DT, the receipt total is 4\.700 DT\.$/],
      items: [['Yaourt a Boire Fraise', 1.2, { confidence: 'medium' }], ['Compote Pomme X4', 2.3, { confidence: 'medium' }]]
    }
  }
};

// a long receipt: 45 articles, quantity lines and discounts, columns, a slight turn, digit noise and jitter
(function () {
  const names = ['LAIT DEMI ECREME LACTA 1L', 'YAOURT NATURE LAITIA', 'PAIN COMPLET BOULA', 'BEURRE DOUX 200G', 'FROMAGE TRIANGLE LAITIA',
    'HUILE VEGETALE SOLARA 1L', 'SUCRE BLANC DOUCEA 1KG', 'FARINE FINE 1KG', 'SEMOULE MOYENNE 1KG', 'PATES PENNE PASTARA 500G',
    'RIZ LONG 1KG', 'THON ENTIER MARINO 160G', 'SARDINES TOMATE MARINO', 'HARISSA EXEMPLE 135G', 'TOMATE CONCENTRE 400G',
    'CAFE MOULU KAHWIA 250G', 'THE VERT EXEMPLE 100G', 'EAU MINERALE SOURCIA 1,5L', 'JUS ORANGE EXEMPLE 1L', 'BISCUITS CROKO',
    'CHOCOLAT NOIR CACAOLA', 'CONFITURE ABRICOT DOUCEA', 'MIEL EXEMPLE 500G', 'LENTILLES 1KG', 'POIS CHICHES 1KG',
    'LESSIVE LAVINO 3KG', 'JAVEL EXEMPLE 1L', 'SAVON EXEMPLE', 'SHAMPOOING CAPILIA', 'DENTIFRICE BLANC 75ML'];
  const rows = ['GEANT', 'HYPERMARCHE EXEMPLE', ['27/12/2026', '09:00'], ''];
  let sum = 0;
  const items = [];
  for (let i = 0; i < 45; i++) {
    const name = names[i % names.length] + (i >= names.length ? ' B' + i : '');
    const unit = 0.35 + ((i * 37) % 90) / 10;
    const q = i % 7 === 3 ? 2 + (i % 3) : 1;
    const amount = Math.round(unit * q * 1000) / 1000;
    rows.push([name, amount.toFixed(3).replace('.', ',')]);
    if (q > 1) rows.push(at(0.1, q + ' x ' + unit.toFixed(3).replace('.', ',')));
    let paid = amount, disc = 0;
    if (i % 9 === 5) { disc = 0.1; paid = Math.round((amount - disc) * 1000) / 1000; rows.push(['REMISE', '-0,100']); }
    sum = Math.round((sum + paid) * 1000) / 1000;
    items.push([name, paid, q > 1 ? { qty: q, unitPrice: Math.round(unit * 1000) / 1000, discount: disc } : { discount: disc }]);
  }
  const fmt = (n) => n.toFixed(3).replace('.', ',');
  rows.push('', ['SOUS-TOTAL', fmt(sum)], ['DROIT DE TIMBRE', '0,100'], ['TOTAL', fmt(Math.round((sum + 0.1) * 1000) / 1000)],
    ['CHEQUE', fmt(Math.round((sum + 0.1) * 1000) / 1000)], "NOMBRE D'ARTICLES : 45");
  RECEIPTS['geant-long'] = {
    spec: { skew: 2, blocks: 'columns', noise: { digits: 0.15, jitter: 2, seed: 5 }, rows },
    expect: { chain: 'geant', shop: 'Geant', date: '2026-12-27', total: Math.round((sum + 0.1) * 1000) / 1000, itemsSum: sum, totalMatches: false, totalExplained: true,
      fees: 0.1, items, loose: true }
  };
})();

module.exports = { RECEIPTS };
