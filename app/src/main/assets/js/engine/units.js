/* TuniSmart engine — units and unit-price normalisation. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);

  var ALIASES = {
    kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'كغ', 'كلغ', 'كيلو'],
    g: ['g', 'gr', 'grs', 'gram', 'grams', 'gramme', 'grammes', 'غ', 'غرام'],
    l: ['l', 'lt', 'ltr', 'litre', 'litres', 'liter', 'liters', 'لتر'],
    cl: ['cl'],
    ml: ['ml', 'millilitre', 'millilitres', 'milliliter', 'milliliters', 'مل'],
    unit: ['unit', 'units', 'u', 'pc', 'pcs', 'piece', 'pieces', 'pièce', 'pièces', 'piece(s)', 'حبة'],
    dozen: ['dozen', 'dozens', 'douzaine', 'douzaines', 'dz'],
    pack: ['pack', 'packs', 'paquet', 'paquets', 'pkt', 'box', 'boxes', 'boite', 'boîte', 'boites', 'boîtes', 'sachet', 'sachets',
      'bottle', 'bottles', 'bouteille', 'bouteilles', 'can', 'cans', 'canette', 'canettes', 'jar', 'jars', 'pot', 'pots', 'bag', 'bags',
      'carton', 'cartons', 'plateau', 'plateaux', 'tray', 'trays', 'roll', 'rolls', 'rouleau', 'rouleaux', 'bar', 'bars', 'tablette',
      'tablettes', 'jug', 'jugs', 'bidon', 'bidons', 'refill', 'refills', 'recharge', 'recharges', 'lot', 'lots', 'tub', 'tubs', 'bunch', 'botte', 'bottes'],
    wash: ['wash', 'washes', 'lavage', 'lavages', 'dose', 'doses'],
    use: ['use', 'uses', 'utilisation', 'utilisations', 'serving', 'servings', 'portion', 'portions']
  };
  var DEF = {
    kg: { base: 'kg', f: 1 }, g: { base: 'kg', f: 0.001 },
    l: { base: 'l', f: 1 }, cl: { base: 'l', f: 0.01 }, ml: { base: 'l', f: 0.001 },
    unit: { base: 'unit', f: 1 }, dozen: { base: 'unit', f: 12 },
    pack: { base: 'pack', f: 1 }, wash: { base: 'wash', f: 1 }, use: { base: 'use', f: 1 }
  };
  var LOOKUP = {};
  Object.keys(ALIASES).forEach(function (k) { ALIASES[k].forEach(function (a) { LOOKUP[a] = k; }); });

  function canon(u) {
    if (u === null || u === undefined || u === '') return 'unit';
    var k = String(u).toLowerCase().trim().replace(/\.$/, '');
    return LOOKUP[k] || (DEF[k] ? k : null);
  }

  /** Convert a quantity to its base unit: kg, l, unit, pack, wash or use. */
  function toBase(qty, unit) {
    var c = canon(unit) || 'unit';
    var d = DEF[c];
    return { qty: (U.num(qty, 0)) * d.f, base: d.base };
  }

  function isMeasure(base) { return base === 'kg' || base === 'l'; }
  function isCount(base) { return base === 'unit' || base === 'pack'; }

  function trim(n) { return String(U.round(n, 3)).replace(/\.0+$/, ''); }

  /** Human label for a list quantity in the unit the user used. */
  function fmtQty(qty, unit) {
    var c = canon(unit) || 'unit';
    var q = trim(qty);
    switch (c) {
      case 'unit': return q;
      case 'pack': return q + (Number(qty) === 1 ? ' pack' : ' packs');
      case 'l': return q + ' L';
      case 'dozen': return q + ' dz';
      default: return q + ' ' + c;
    }
  }

  /** Human label for a base quantity, choosing g/ml for small values. */
  function fmtBase(qty, base) {
    if (base === 'kg') return qty < 1 ? trim(qty * 1000) + ' g' : trim(qty) + ' kg';
    if (base === 'l') return qty < 1 ? trim(qty * 1000) + ' ml' : trim(qty) + ' L';
    if (base === 'unit') return trim(qty) + (Number(qty) === 1 ? ' unit' : ' units');
    if (base === 'pack') return trim(qty) + (Number(qty) === 1 ? ' pack' : ' packs');
    if (base === 'wash') return trim(qty) + ' washes';
    if (base === 'use') return trim(qty) + ' uses';
    return trim(qty);
  }

  /** Display labels for a normalised unit price. */
  function unitPriceLabels(up, base) {
    if (up === null || up === undefined || !isFinite(up)) return [];
    switch (base) {
      case 'kg': return [U.dt(up) + '/kg', U.dt(up / 10) + '/100 g'];
      case 'l': return [U.dt(up) + '/L', U.dt(up / 10) + '/100 ml'];
      case 'unit': return [U.dt(up) + '/unit'];
      case 'pack': return [U.dt(up) + '/pack'];
      case 'wash': return [U.dt(up) + '/wash'];
      case 'use': return [U.dt(up) + '/use'];
      default: return [U.dt(up)];
    }
  }

  var api = {
    ALIASES: ALIASES, DEF: DEF, canon: canon, toBase: toBase, isMeasure: isMeasure, isCount: isCount,
    fmtQty: fmtQty, fmtBase: fmtBase, unitPriceLabels: unitPriceLabels,
    /** All alias words, longest first (used by the list parser). */
    allAliases: function () { return Object.keys(LOOKUP).sort(function (a, b) { return b.length - a.length; }); }
  };
  TS.units = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
