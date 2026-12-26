/* TuniSmart engine — bulk purchasing intelligence. Recommends stock-ups only when they are used before
   they expire, fit the storage, the cash available, and the product's preferences. Never encourages waste. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);
  var CAT = TS.catalog || (typeof require === 'function' ? require('./catalog.js') : null);

  /** 'wash' / 'use' when both packs know how many they give (then they are compared per wash / use — a concentrated pack
      can be cheaper per litre and dearer per wash), otherwise null (compared per unit of their pack). */
  function perUseBase(a, b) { return a && b && a.uses && b.uses && a.uses.base === b.uses.base ? a.uses.base : null; }

  /**
   * ctx: { product, regular (offer), bulk (offer), perDay (base/day), stockBase, shelfLifeDays, cashAvailable,
   *        storageMaxBase, freezer (bool), expectedPriceChangePct,
   *        plannedCost (what the plan already spends on this line: only the extra outlay needs cash),
   *        extraTravel (DT of travel added when the bulk shop is not already a stop), minNetSaving (default 1 DT) }
   * The saving is "could save ≈ …": an estimate from recorded prices, net of the extra travel.
   */
  function bulkValue(ctx) {
    var reasons = [], product = ctx.product || {};
    var reg = ctx.regular, bulk = ctx.bulk;
    if (!reg || !bulk) return { recommend: false, reasons: ['Need a regular and a bulk price to compare.'] };
    if (product.pref && product.pref.allowBulk === false) return { recommend: false, reasons: ['Bulk buying is switched off for this product.'] };
    if (bulk.pack.base !== reg.pack.base) return { recommend: false, reasons: ['Pack sizes are not comparable.'] };
    var per = perUseBase(reg, bulk);
    var regPrice = per ? reg.perUse : reg.unitPrice;
    var unitSave = regPrice - (per ? bulk.perUse : bulk.unitPrice);
    var pct = regPrice > 0 ? unitSave / regPrice : 0;
    var saving = unitSave * (per ? bulk.uses.qty : bulk.pack.qty);
    if (!(unitSave > 0)) return { recommend: false, saving: 0, pct: pct, reasons: ['The bigger pack is not cheaper per ' + (per || 'unit') + '.'] };

    var shelf = U.num(ctx.shelfLifeDays, null);
    if (shelf === null) shelf = U.num(product.shelfLifeDays, null);
    if (shelf === null) shelf = CAT.category(product.category).shelfLifeDays;
    if (ctx.freezer && (product.category === 'meat' || product.category === 'poultry' || product.category === 'fish' || product.category === 'bakery')) shelf = Math.max(shelf, 90);

    var perDay = U.num(ctx.perDay, null);
    var stock = U.num(ctx.stockBase, 0);
    var daysToUse = perDay > 0 ? (bulk.pack.qty + stock) / perDay : null;
    if (daysToUse === null) reasons.push('Usage rate unknown — record a few purchases or set how much you use.');
    else if (daysToUse > shelf) return { recommend: false, saving: saving, pct: pct, daysToUse: daysToUse, reasons: ['Would last ' + Math.round(daysToUse) + ' days but keeps about ' + shelf + ' — risk of waste.'] };

    if (U.num(ctx.storageMaxBase) && bulk.pack.qty + stock > U.num(ctx.storageMaxBase)) return { recommend: false, saving: saving, pct: pct, reasons: ['Not enough storage space.'] };
    // Cash: the planned line is already in the plan's total, so only the extra outlay (bigger pack + extra travel) must be available.
    var travel = Math.max(0, U.num(ctx.extraTravel, 0));
    var outlay = bulk.effPackPrice + travel - Math.max(0, U.num(ctx.plannedCost, 0));
    if (U.num(ctx.cashAvailable) !== null && outlay > U.num(ctx.cashAvailable) + 1e-9) return { recommend: false, saving: saving, pct: pct, reasons: ['Costs more than the cash available right now.'] };
    if (U.num(ctx.expectedPriceChangePct) !== null && U.num(ctx.expectedPriceChangePct) < -pct) reasons.push('Prices are expected to fall — consider waiting.');

    var net = saving - travel;
    var enough = pct >= 0.08 && saving >= 1;
    var meaningful = enough && net >= Math.max(1, U.num(ctx.minNetSaving, 1));
    var recommend = meaningful && daysToUse !== null && reasons.length === 0;
    if (!meaningful) reasons.push(enough && travel > 0 ? 'The extra trip would eat most of the saving.' : 'Saving too small to tie up cash and space.');
    return {
      recommend: recommend, saving: saving, net: net, extraTravel: travel, pct: pct, daysToUse: daysToUse, weeksCover: daysToUse !== null ? daysToUse / 7 : null,
      reasons: reasons, text: recommend ? 'could save ≈ ' + U.dt(net, 2) + (travel > 0 ? ' after ' + U.dt(travel, 2) + ' extra travel' : '') + ' (' + Math.round(pct * 100) + '% per ' + (per || (bulk.pack.base === 'l' ? 'litre' : bulk.pack.base)) + '), lasts about ' + Math.round(daysToUse / 7) + ' weeks.' : null
    };
  }

  /** Among acceptable offers, find a bigger pack that beats the planned one per unit — per wash / use when both packs
      know it (size and price). Only current, observed prices: a stock-up is never advised on an old price, an estimate or
      a tag's claimed price. */
  function bulkOpportunity(plannedOffer, acceptableOffers) {
    if (!plannedOffer) return null;
    function size(o) { return perUseBase(plannedOffer, o) ? o.uses.qty / plannedOffer.uses.qty : o.pack.qty / plannedOffer.pack.qty; }
    function ratio(o) { return perUseBase(plannedOffer, o) ? o.perUse / plannedOffer.perUse : o.unitPrice / plannedOffer.unitPrice; }
    return (acceptableOffers || []).filter(function (o) {
      return o.id !== plannedOffer.id && o.status && o.status.current && o.pack.base === plannedOffer.pack.base && !o.loose &&
        size(o) >= 1.8 && ratio(o) < 0.95;
    }).sort(function (a, b) { return ratio(a) - ratio(b); })[0] || null;
  }

  var api = { bulkValue: bulkValue, bulkOpportunity: bulkOpportunity };
  TS.bulk = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
