/* TuniSmart — first-run data and imports from earlier versions.
   The December list of TuniSmart v1 is used as the starting list. Its prices have no known source,
   so they are imported as ESTIMATES (never as verified prices) and flagged for checking. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, CAT = TS.catalog, UNITS = TS.units;

  // v1 store ids -> sellers
  var V1_SELLER = { carrefour: 'carrefour', aziza_reg: 'aziza', aziza_wknd: 'aziza', mg: 'mg', monoprix: 'monoprix', benyaghlane: 'benyaghlane' };
  function specialtySeller(label) {
    var k = U.key(label);
    if (/attar|spice/.test(k)) return 'attar';
    if (/cremerie|creamery|dairy/.test(k)) return 'cremerie';
    if (/chicken|poultry|volaille/.test(k)) return 'poultry';
    if (/butcher|boucher/.test(k)) return 'butcher';
    return 'souk';
  }

  // Curated definitions of the v1 items: clean names, real pack sizes, list quantity factor.
  var LOOSE = { unit: 'kg', f: 1, pack: [1, 'kg'], loose: true, category: 'produce' };
  var CURATED = {
    mlewi_byg: { name: 'Mlewi (5 pcs)', category: 'bakery', brand: 'Ben Yaghlane', unit: 'pack', f: 1, pack: [1, 'pack'], pref: { mode: 'strict', preferredBrand: 'Ben Yaghlane' } },
    tortillas_wheat: { name: 'Whole wheat tortilla wraps (6)', category: 'bakery', unit: 'pack', f: 1, pack: [1, 'pack'] },
    barquettes_tarte: { name: 'Fonds de tarte (12–20)', category: 'bakery', unit: 'pack', f: 1, pack: [1, 'pack'] },
    tomate_conc_800g: { name: 'Double concentré de tomate 800 g', category: 'pantry', unit: 'unit', f: 1, pack: [0.8, 'kg'] },
    spices_attar: { name: 'Spice mix (vrac)', category: 'pantry', unit: 'kg', f: 0.25, pack: [0.25, 'kg'] },
    fresh_ricotta: { name: 'Fresh ricotta', category: 'dairy', unit: 'kg', f: 0.5, pack: [0.5, 'kg'] },
    oats_vrac: { name: 'Oats (vrac)', category: 'pantry', unit: 'kg', f: 0.5, pack: [0.5, 'kg'] },
    nuts_seeds_vrac: { name: 'Nuts & seeds mix', category: 'pantry', unit: 'kg', f: 0.3, pack: [0.3, 'kg'] },
    maestro_dark: { name: 'Maestro Dark 72% (90 g)', category: 'pantry', brand: 'Maestro', unit: 'unit', f: 1, pack: [0.09, 'kg'], pref: { mode: 'preferred', preferredBrand: 'Maestro' } },
    clementines: Object.assign({ name: 'Clementines' }, LOOSE), pumpkin: Object.assign({ name: 'Pumpkin' }, LOOSE),
    tomatoes: Object.assign({ name: 'Tomatoes' }, LOOSE), peppers: Object.assign({ name: 'Peppers' }, LOOSE),
    potatoes: Object.assign({ name: 'Potatoes' }, LOOSE), onions: Object.assign({ name: 'Onions' }, LOOSE),
    white_vinegar: { name: 'White vinegar 1 L', category: 'cleaning', unit: 'unit', f: 1, pack: [1, 'l'] },
    ajax_refill: { name: 'Ajax multi-surface refill 500 ml', category: 'cleaning', brand: 'Ajax', unit: 'unit', f: 1, pack: [0.5, 'l'] },
    eau_de_javel: { name: 'Eau de Javel (3–4.5 L jug)', category: 'cleaning', unit: 'pack', f: 1, pack: [1, 'pack'] },
    serpilliere: { name: 'Microfibre mop cloth', category: 'cleaning', unit: 'unit', f: 1, pack: [1, 'unit'] },
    eggs_plateau: { name: 'Eggs (tray of 30)', category: 'poultry', subtype: 'eggs', unit: 'pack', f: 1, pack: [30, 'unit'] }
  };

  // TuniSmart v1 default list (December 2026): id -> [qty, prices by v1 store, specialtyLabel]
  var V1_DEFAULT = [
    ['mlewi_byg', 2, { benyaghlane: 4.80 }], ['tortillas_wheat', 2, { carrefour: 10.60, mg: 12.90, monoprix: 13.20, benyaghlane: 12.50 }],
    ['barquettes_tarte', 2, { carrefour: 2.60, aziza_reg: 2.90, mg: 3.80, monoprix: 3.95, benyaghlane: 3.00 }],
    ['tomate_conc_800g', 2, { carrefour: 4.45, aziza_reg: 4.59, mg: 4.95, monoprix: 5.10, benyaghlane: 4.50 }],
    ['spices_attar', 1, { carrefour: 14.90, aziza_reg: 13.50, mg: 15.40, monoprix: 16.00, benyaghlane: 10.00, specialty: 8.00 }, 'Attar Spice Shop'],
    ['fresh_ricotta', 2, { carrefour: 7.90, mg: 8.50, monoprix: 8.75, benyaghlane: 5.95, specialty: 5.00 }, 'Local Crèmerie'],
    ['oats_vrac', 2, { carrefour: 8.35, aziza_reg: 6.50, mg: 8.50, monoprix: 8.90, benyaghlane: 4.95, specialty: 4.00 }, 'Attar Spice Shop'],
    ['nuts_seeds_vrac', 1, { carrefour: 19.50, aziza_reg: 16.50, mg: 19.90, monoprix: 20.85, benyaghlane: 12.60, specialty: 10.80 }, 'Attar Spice Shop'],
    ['maestro_dark', 4, { carrefour: 5.90, aziza_reg: 6.10, mg: 6.50, monoprix: 6.59, benyaghlane: 6.20 }],
    ['clementines', 8, { carrefour: 2.20, aziza_reg: 2.35, mg: 2.30, monoprix: 2.50 }],
    ['pumpkin', 6, { carrefour: 1.90, aziza_reg: 1.80, mg: 2.10, monoprix: 2.30 }],
    ['tomatoes', 8, { carrefour: 1.80, aziza_reg: 1.95, mg: 1.80, monoprix: 1.90 }],
    ['peppers', 4, { carrefour: 2.50, aziza_reg: 2.65, mg: 2.50, monoprix: 2.60 }],
    ['potatoes', 8, { carrefour: 2.00, aziza_reg: 2.10, mg: 2.00, monoprix: 2.15 }],
    ['onions', 6, { carrefour: 1.40, aziza_reg: 1.50, mg: 1.40, monoprix: 1.50 }],
    ['white_vinegar', 2, { carrefour: 1.25, aziza_reg: 1.15, mg: 1.35, monoprix: 1.40 }],
    ['ajax_refill', 2, { carrefour: 3.99, aziza_reg: 4.10, mg: 4.35, monoprix: 4.50 }],
    ['eau_de_javel', 2, { carrefour: 4.59, aziza_reg: 4.80, mg: 5.20, monoprix: 5.50 }],
    ['serpilliere', 2, { carrefour: 5.90, aziza_reg: 5.20, aziza_wknd: 4.90, mg: 6.50, monoprix: 7.29 }],
    ['eggs_plateau', 1, { carrefour: 10.45, aziza_reg: 10.20, mg: 10.45, monoprix: 10.90, specialty: 9.00 }, 'Chicken Shop']
  ].map(function (r) { return { id: r[0], qty: r[1], prices: r[2], specialtyLabel: r[3] || '' }; });

  var IMPORT_DATE = '2026-12-01';

  /** Convert v1-shaped items ({ id, name, qty, unit, prices{store:price}, exclusiveStore, specialtyLabel }) into docs. */
  function fromV1Items(items, listId, now) {
    var out = { products: [], listItems: [], prices: [] };
    var t = Date.now();
    (items || []).forEach(function (it, idx) {
      var cur = CURATED[it.id];
      var pid = 'p_' + (cur ? it.id : U.uid('v1'));
      var name = cur ? cur.name : String(it.name || 'Item');
      var guess = CAT.classify(name);
      var unitCanon = UNITS.canon(it.unit);
      var listUnit = cur ? cur.unit : (unitCanon && unitCanon !== 'pack' ? unitCanon : (unitCanon === 'pack' ? 'pack' : 'unit'));
      var pack = cur ? cur.pack : (unitCanon === 'kg' || unitCanon === 'l' ? [1, unitCanon] : [1, 'pack']);
      var loose = cur ? !!cur.loose : (unitCanon === 'kg');
      var product = {
        id: pid, name: name, category: cur ? cur.category : guess.category, subtype: (cur && cur.subtype) || guess.subtype || '',
        brand: (cur && cur.brand) || '', packQty: pack[0], packUnit: pack[1], aliases: it.name && it.name !== name ? [it.name] : [],
        pref: cur && cur.pref ? U.clone(cur.pref) : (it.exclusiveStore ? { mode: 'strict', preferredSeller: V1_SELLER[it.exclusiveStore] || '' } : {}),
        trackStock: true, createdAt: t
      };
      out.products.push(product);
      out.listItems.push({ id: 'li_' + pid.slice(2), listId: listId, productId: pid, name: name, qty: U.round(U.num(it.qty, 1) * (cur ? cur.f : 1), 3), unit: listUnit, done: false, position: idx, createdAt: t + idx });
      Object.keys(it.prices || {}).forEach(function (store) {
        var price = U.num(it.prices[store]);
        if (!(price > 0)) return;
        var sellerId = store === 'specialty' ? specialtySeller(it.specialtyLabel) : V1_SELLER[store];
        if (!sellerId) return;
        out.prices.push({
          id: 'pr_' + pid.slice(2) + '_' + store, productId: pid, sellerId: sellerId, brand: product.brand, variant: store === 'aziza_wknd' ? 'Weekend catalogue' : '',
          price: price, packQty: pack[0], packUnit: pack[1], loose: loose, date: IMPORT_DATE, source: 'estimate',
          note: 'From the TuniSmart v1 list — source unknown, please verify', createdAt: t
        });
      });
    });
    return out;
  }

  function household() {
    return {
      id: 'main', name: 'Our home', budget: { monthly: 750, baseline: 750 }, adults: 2,
      pets: { cats: 2, dryGramsPerCatPerDay: null, wetGramsPerCatPerDay: null, litterKgPerWeek: null },
      pluxeeMonthly: 210, area: '', convenientSellerId: 'carrefour',
      // Extra-stop rule 1 DT net (decision D6, was 3 DT): nearby shops with real savings are worth suggesting.
      transport: { mode: 'car', costPerKm: 0.25, perStopCost: 0.5, defaultDistanceKm: 3, maxStops: 4, minExtraStopSaving: 1 },
      storage: { freezer: true }, mealsPerDay: 1, members: {}, stockSnapshots: {}, partnerLabel: 'Hubby'
    };
  }

  /** Complete first-run dataset. `legacyItems` (from the installed v1 app) replace the default list when present. */
  function firstRun(legacy) {
    var listId = 'list_home';
    var items = legacy && Array.isArray(legacy.items) && legacy.items.length ? legacy.items : V1_DEFAULT;
    var conv = fromV1Items(items, listId);
    var hh = household();
    if (legacy && U.num(legacy.pluxeeCap) !== null) hh.pluxeeMonthly = U.num(legacy.pluxeeCap);
    return {
      household: [hh],
      sellers: CAT.DEFAULT_SELLERS.map(function (s) { return Object.assign({ distanceKm: null, zone: '' }, s); }),
      lists: [{ id: listId, name: 'Home Staples List', createdAt: Date.now(), position: 0 }],
      products: conv.products, listItems: conv.listItems, prices: conv.prices,
      recipes: CAT.STARTER_RECIPES.map(function (r) { return U.clone(r); })
    };
  }

  /** Items from the v2 single-file app (backup JSON or TUNISMART1 share code): [{ name, qty, unit, done, prices:[{seller, price, date}] }]. */
  function fromV2Items(items) {
    return (items || []).map(function (it) {
      return {
        name: String(it.name || '').trim(), qty: U.num(it.qty, 1) || 1, unit: UNITS.canon(it.unit) || 'unit', done: !!it.done,
        prices: (it.prices || []).filter(function (p) { return U.num(p.price) > 0 && p.seller; }).map(function (p) {
          return { seller: String(p.seller), price: U.num(p.price), date: /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : IMPORT_DATE };
        })
      };
    }).filter(function (x) { return x.name; });
  }

  /** Decode a v2 share code ("TUNISMART1:base64json"). Returns null if invalid. */
  function decodeShareCode(text) {
    var txt = String(text || '').trim();
    var at = txt.indexOf('TUNISMART1:');
    if (at < 0) return null;
    try {
      var enc = txt.slice(at + 11).trim().split(/[\s&]/)[0];
      var bin = root.atob(enc);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var data = JSON.parse(new TextDecoder().decode(bytes));
      return data && data.app === 'TuniSmartShare' && Array.isArray(data.items) ? data : null;
    } catch (e) { return null; }
  }

  TS.seed = { firstRun: firstRun, fromV1Items: fromV1Items, fromV2Items: fromV2Items, decodeShareCode: decodeShareCode, household: household, V1_DEFAULT: V1_DEFAULT };
})(typeof globalThis !== 'undefined' ? globalThis : this);
