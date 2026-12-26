/* TuniSmart engine — household inventory, consumption and restocking.
   Inventory entry (a "lot"): { id, productId, qty, unit, location, purchaseDate, expiry, purchasePrice (DT per base unit),
                      countedAt (day the quantity was last set), estimatedQty (that quantity came from an estimate),
                      usedSince (use confirmed with '-' since the as-of day, in the lot's unit: already out of qty),
                      reorderAt (base qty), consumptionPerDay (base/day, optional override) }
   Events: { type:'consumed', productId, qtyBase, base, value, date, since } (use the household confirmed) and
           { type:'wasted', ... } (thrown away: never counted as use).
   Remaining stock is ESTIMATED: from each lot's as-of day (last count, else purchase) the product's consumption rate is
   drawn from the lots present, earliest expiry first, never below 0. Use confirmed since then pays for that draw first,
   so a use is never counted twice (stock = count - the larger of confirmed and expected use). Callers label it as an
   estimate (flag `estimated`). Expired lots never count as available stock. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);
  var CAT = TS.catalog || (typeof require === 'function' ? require('./catalog.js') : null);

  var EPS = 1e-9;
  var PERISHABLE_DAYS = 30; // keeps about a month or less: fresh food
  var RATION_SUBTYPES = { dry: 1, wet: 1, litter: 1 };

  function alive(arr) { return (arr || []).filter(function (e) { return e && !e.deleted; }); }

  function entriesFor(productId, inventory) {
    return (inventory || []).filter(function (e) { return e && !e.deleted && e.productId === productId; });
  }

  function productMap(products) {
    if (!products) return {};
    if (!Array.isArray(products)) return products;
    var m = {};
    products.forEach(function (p) { if (p && !p.deleted) m[p.id] = p; });
    return m;
  }

  /** Day the lot's quantity is known for: last count, else purchase — or creation when that is earlier (null if unknown).
      The previous app version merged every trip into one lot and kept only the newest trip's date: such a lot holds
      stock since it was created, so its use is drawn from that day. */
  function asOf(e) {
    if (!e) return null;
    if (e.countedAt) return String(e.countedAt).slice(0, 10);
    var bought = e.purchaseDate ? String(e.purchaseDate).slice(0, 10) : null;
    var made = e.createdAt ? U.isoDate(new Date(e.createdAt)) : null;
    if (bought && made) return made < bought ? made : bought;
    return bought || made;
  }
  /** Use confirmed with '-' since the lot's as-of day, in base units (already taken out of its quantity). */
  function usedBase(e) {
    var u = U.num(e && e.usedSince, 0);
    return u > 0 ? UNITS.toBase(u, e.unit).qty : 0;
  }

  function isExpired(e, now) { return !!(e && e.expiry && U.daysBetween(now || new Date(), e.expiry) < 0); }

  function shelfLife(product) {
    var d = product ? U.num(product.shelfLifeDays, null) : null;
    return d > 0 ? d : CAT.category(product && product.category).shelfLifeDays;
  }
  /** Fresh food that keeps about a month or less. Without a known product, judged from the lot's own dates. */
  function isPerishable(e, product) {
    var d = product && product.category ? shelfLife(product) : null;
    if (d === null && e && e.expiry && e.purchaseDate) d = U.daysBetween(e.purchaseDate, e.expiry);
    return d !== null && d <= PERISHABLE_DAYS;
  }

  /** Best-before of a lot kept in `location` from `fromDate`: the frozen shelf life in the freezer, else the product's.
      null when no sensible date can be proposed (long-life goods, frozen food taken out of the freezer). */
  function expiryFor(product, location, fromDate) {
    var days;
    if (location === 'freezer') days = CAT.category('frozen').shelfLifeDays;
    else if (product && product.category === 'frozen') return null;
    else days = shelfLife(product);
    if (!(days > 0) || days >= 400) return null;
    return U.isoDate(U.addDays(fromDate || new Date(), days));
  }

  /** Total RECORDED stock of a product in base units (entries in another base are ignored).
      With `now`, expired lots are left out (they are not available). */
  function stockOf(productId, inventory, base, now) {
    var total = 0, b = base || null;
    entriesFor(productId, inventory).forEach(function (e) {
      if (now && isExpired(e, now)) return;
      var x = UNITS.toBase(e.qty, e.unit);
      if (!b) b = x.base;
      if (x.base === b) total += x.qty;
    });
    return { qty: total, base: b };
  }

  // ---------------------------------------------------------------- consumption rate
  function laterThan(a, b) { return String(a.date) > String(b.date) || (String(a.date) === String(b.date) && (a.createdAt || 0) > (b.createdAt || 0)); }

  /** The cat product the household is using for a food type: latest purchase, else latest stock, else the only one. */
  function catProductInUse(subtype, ctx) {
    ctx = ctx || {};
    var prods = alive(ctx.products).filter(function (p) { return p.category === 'cat' && (p.subtype || '') === (subtype || ''); });
    if (!prods.length) return null;
    var ids = {};
    prods.forEach(function (p) { ids[p.id] = p; });
    var best = null;
    alive(ctx.purchases).forEach(function (pu) {
      if (pu.type === 'avoided') return;
      (pu.lines || []).forEach(function (l) {
        if (!ids[l.productId] || !(U.num(l.qtyBase, 0) > 0)) return;
        var c = { id: l.productId, date: pu.date || '', createdAt: pu.createdAt || 0 };
        if (!best || laterThan(c, best)) best = c;
      });
    });
    if (best) return ids[best.id];
    alive(ctx.inventory).forEach(function (e) {
      if (!ids[e.productId] || !(U.num(e.qty, 0) > 0)) return;
      var c = { id: e.productId, date: asOf(e) || '', createdAt: e.createdAt || 0 };
      if (!best || laterThan(c, best)) best = c;
    });
    if (best) return ids[best.id];
    return prods.length === 1 ? prods[0] : null;
  }

  /** Daily use of a cat food / litter from the household's rations (Settings > Cats), for the product in use only. */
  function rationRate(product, ctx) {
    var pets = ctx.household && ctx.household.pets;
    if (!pets || !product || product.category !== 'cat' || !RATION_SUBTYPES[product.subtype]) return null;
    var cats = U.num(pets.cats, 0) || 0;
    var options = [];
    if (product.subtype === 'dry' && cats > 0 && U.num(pets.dryGramsPerCatPerDay) > 0) options.push({ perDay: cats * U.num(pets.dryGramsPerCatPerDay) / 1000, base: 'kg' });
    if (product.subtype === 'wet' && cats > 0) {
      if (U.num(pets.wetGramsPerCatPerDay) > 0) options.push({ perDay: cats * U.num(pets.wetGramsPerCatPerDay) / 1000, base: 'kg' });
      if (U.num(pets.wetPouchesPerCatPerDay) > 0) options.push({ perDay: cats * U.num(pets.wetPouchesPerCatPerDay), base: 'unit' });
    }
    if (product.subtype === 'litter') {
      if (U.num(pets.litterKgPerWeek) > 0) options.push({ perDay: U.num(pets.litterKgPerWeek) / 7, base: 'kg' });
      if (U.num(pets.litterLitresPerWeek) > 0) options.push({ perDay: U.num(pets.litterLitresPerWeek) / 7, base: 'l' });
    }
    if (!options.length) return null;
    var stockBase = null;
    entriesFor(product.id, ctx.inventory).some(function (e) { stockBase = UNITS.toBase(e.qty, e.unit).base; return true; });
    var pick = options.filter(function (o) { return o.base === stockBase; })[0] || options[0];
    if (ctx.products) {
      var inUse = catProductInUse(product.subtype, ctx);
      if (!inUse) return null;
      // One ration per food type, never once per brand: another product of that type is the one being used, so this
      // one's stock is not drawn (it keeps the estimate it had when the other became the one in use: A.addStock).
      if (inUse.id !== product.id) return { perDay: 0, source: 'rations', base: pick.base, inUse: false };
    }
    return { perDay: pick.perDay, source: 'rations', base: pick.base, inUse: true };
  }

  /** Daily consumption in base units: product setting > cat rations > use the household confirmed (when it accounts for
      most of what was bought) > purchase history. Returns { perDay, source, base } (base null = the stock's base). */
  function consumptionRate(product, ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    if (!product) return { perDay: null, source: 'unknown', base: null };
    if (U.num(product.consumptionPerDay) > 0) return { perDay: U.num(product.consumptionPerDay), source: 'set', base: null };
    if (U.num(product.consumptionPerWeek) > 0) return { perDay: U.num(product.consumptionPerWeek) / 7, source: 'set', base: null };
    var ration = rationRate(product, ctx);
    if (ration) return ration;

    var lines = [];
    alive(ctx.purchases).forEach(function (p) {
      if (p.type === 'avoided') return;
      (p.lines || []).forEach(function (l) { if (l.productId === product.id && U.num(l.qtyBase, 0) > 0) lines.push({ date: p.date, qty: U.num(l.qtyBase), base: l.base || null }); });
    });
    lines.sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    var lineBase = lines.length ? lines[lines.length - 1].base : null;
    if (lineBase) lines = lines.filter(function (l) { return !l.base || l.base === lineBase; });

    var events = alive(ctx.events).filter(function (e) {
      return e.type === 'consumed' && e.productId === product.id && U.daysBetween(e.date, now) <= 120 && (!lineBase || !e.base || e.base === lineBase);
    });
    var used = U.sum(events, function (e) { return U.num(e.qtyBase, 0); });
    if (events.length && used > EPS) {
      var bought = U.sum(lines.filter(function (l) { return U.daysBetween(l.date, now) <= 120; }), function (l) { return l.qty; });
      var first = events.map(function (e) { return String(e.since || e.date); }).sort()[0];
      var span = U.daysBetween(first, now);
      var measured = events.length >= 2 || (events[0].since && U.daysBetween(events[0].since, events[0].date) >= 7);
      // Occasional taps on '-' would otherwise make a product look like it lasts for months.
      if (measured && (!(bought > EPS) || used >= 0.5 * bought)) {
        return { perDay: used / Math.max(7, span), source: 'learned', base: events[0].base || lineBase || null };
      }
    }
    if (lines.length >= 2) {
      var spanDays = U.daysBetween(lines[0].date, lines[lines.length - 1].date);
      if (spanDays >= 14) {
        // everything bought before the last purchase has been consumed over the span
        return { perDay: U.sum(lines.slice(0, -1), function (l) { return l.qty; }) / spanDays, source: 'learned', base: lineBase };
      }
    }
    return { perDay: null, source: 'unknown', base: null };
  }

  function coverageDays(stockBase, perDay) {
    if (!(perDay > 0)) return null;
    return stockBase / perDay;
  }

  /** How much to buy to cover `horizonDays` plus a safety margin and the reorder level. */
  function restockNeed(product, stockBase, perDay, opts) {
    opts = opts || {};
    var horizon = opts.horizonDays || 14, safety = opts.safetyDays === undefined ? 3 : opts.safetyDays;
    var reorderAt = U.num(opts.reorderAt, 0);
    if (!(perDay > 0)) {
      return { need: reorderAt > 0 && stockBase <= reorderAt ? Math.max(0, reorderAt * 2 - stockBase) : null, reason: perDay === null ? 'unknown-consumption' : 'no-use' };
    }
    var target = perDay * (horizon + safety) + reorderAt;
    return { need: Math.max(0, target - stockBase), reason: 'coverage' };
  }

  // ---------------------------------------------------------------- estimated remaining stock
  /**
   * Estimated remaining quantity of each lot of a product (in one base). ctx: { now, purchases, events, household,
   * products, inventory, rate }. Returns { base, lots:[{ entry, recorded, qty, expired, daysLeft, estimated, prunable }],
   * qty (usable = not expired), recorded (usable, as recorded), expiredQty, estimated, rate, perDay }.
   * A lot is `prunable` when the estimate says it was used up before any lot still holding stock arrived: removing it
   * changes no other estimate.
   */
  function estimateLots(product, inventory, ctx, base) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var pid = product && product.id;
    var lots = [], b = base || null;
    entriesFor(pid, inventory).forEach(function (e, i) {
      var x = UNITS.toBase(e.qty, e.unit);
      if (!b) b = x.base;
      if (x.base !== b) return;
      var a = asOf(e);
      var start = a ? -Math.max(0, U.daysBetween(a, now)) : 0;
      var end = e.expiry ? U.daysBetween(now, e.expiry) + 1 : Infinity; // first day it is no longer usable (0 = today)
      lots.push({ entry: e, i: i, recorded: Math.max(0, x.qty), qty: Math.max(0, x.qty), start: start, end: end, goneAt: null,
        expired: end <= 0, daysLeft: e.expiry ? end - 1 : null, used: usedBase(e), released: false });
    });
    var rate = ctx.rate || consumptionRate(product, ctx);
    if (!b) b = rate.base || null;
    var perDay = rate.perDay > 0 && (!rate.base || !b || rate.base === b) ? rate.perDay : null;
    if (perDay && lots.length) {
      var points = [0], credit = 0;
      lots.forEach(function (l) { if (l.start < 0) points.push(l.start); if (l.end < 0) points.push(l.end); });
      points.sort(function (x, y) { return x - y; });
      for (var k = 0; k < points.length - 1; k++) {
        var t0 = points[k], t1 = points[k + 1];
        if (!(t1 > t0)) continue;
        var draw = perDay * (t1 - t0);
        // Use confirmed with '-' since a lot's as-of day is already out of its quantity: from that day it pays for the
        // expected use first, and only expected use beyond it is drawn from the lots.
        lots.forEach(function (l) { if (!l.released && l.start <= t0) { credit += l.used; l.released = true; } });
        var paid = Math.min(credit, draw);
        credit -= paid; draw -= paid;
        var active = lots.filter(function (l) { return l.start <= t0 && l.end > t0 && l.qty > EPS; })
          .sort(function (x, y) { return (x.end === y.end ? 0 : x.end < y.end ? -1 : 1) || (x.start - y.start) || (x.i - y.i); });
        for (var j = 0; j < active.length && draw > EPS; j++) {
          var take = Math.min(active[j].qty, draw);
          active[j].qty -= take; draw -= take;
          if (active[j].qty <= EPS) { active[j].qty = 0; active[j].goneAt = t1; }
        }
      }
    }
    var holdingStart = Infinity;
    lots.forEach(function (l) {
      l.estimated = l.qty < l.recorded - EPS || !!l.entry.estimatedQty;
      if (l.qty > EPS && l.start < holdingStart) holdingStart = l.start;
    });
    lots.forEach(function (l) { l.prunable = l.qty <= EPS && l.goneAt !== null && l.goneAt <= holdingStart; });
    var usable = lots.filter(function (l) { return !l.expired; });
    return {
      product: product, base: b, lots: lots, perDay: perDay, rate: rate,
      qty: U.sum(usable, function (l) { return l.qty; }), recorded: U.sum(usable, function (l) { return l.recorded; }),
      expiredQty: U.sum(lots.filter(function (l) { return l.expired; }), function (l) { return l.qty; }),
      estimated: usable.some(function (l) { return l.estimated; })
    };
  }
  /** Usable (not expired) estimated stock of a product: { qty, base, recorded, estimated, ... }. */
  function onHand(product, inventory, ctx, base) { return estimateLots(product, inventory, ctx, base); }

  /** Estimates of every lot, by lot id. */
  function estimatesByLot(inventory, ctx) {
    ctx = ctx || {};
    var pm = productMap(ctx.products);
    var seen = {}, out = {};
    alive(inventory).forEach(function (e) {
      var base = UNITS.toBase(1, e.unit).base, k = e.productId + '|' + base;
      if (seen[k]) return;
      seen[k] = true;
      var product = pm[e.productId] || { id: e.productId, name: e.name };
      var est = estimateLots(product, inventory, ctx, base);
      est.lots.forEach(function (l) { out[l.entry.id] = { qty: l.qty, recorded: l.recorded, base: base, expired: l.expired, daysLeft: l.daysLeft, estimated: l.estimated, perishable: isPerishable(l.entry, pm[e.productId]) }; });
    });
    return out;
  }

  /** Duplicate-purchase check when an item is added or planned: usable estimated stock against the rate of use. */
  function duplicateCheck(product, inventory, ctx) {
    ctx = ctx || {};
    var est = estimateLots(product, inventory, ctx);
    var s = { qty: est.qty, base: est.base, recorded: est.recorded, estimated: est.estimated };
    var expiredQty = est.expiredQty > EPS ? est.expiredQty : 0;
    if (!(s.qty > EPS)) return { level: 'none', stock: s, estimated: est.estimated, expiredQty: expiredQty, rate: est.rate };
    var cov = coverageDays(s.qty, est.perDay);
    var level = cov === null ? 'some' : cov >= (ctx.plentyDays || 14) ? 'plenty' : cov >= 4 ? 'some' : 'low';
    return { level: level, stock: s, coverageDays: cov, rate: est.rate, estimated: est.estimated, expiredQty: expiredQty };
  }

  /** Lots that expire within `days` (or have expired: `expired`, daysLeft < 0). With ctx, quantities are the estimated
      remaining ones and lots estimated as used up are left out. */
  function expiringSoon(inventory, now, days, ctx) {
    now = now || new Date();
    var limit = days === undefined ? 4 : days;
    var est = ctx ? estimatesByLot(inventory, Object.assign({}, ctx, { now: now })) : null;
    return alive(inventory).filter(function (e) {
      return e.expiry && U.num(e.qty, 0) > 0 && U.daysBetween(now, e.expiry) <= limit;
    }).map(function (e) {
      var d = U.daysBetween(now, e.expiry), x = est && est[e.id], b = UNITS.toBase(e.qty, e.unit);
      return { entry: e, daysLeft: d, expired: d < 0, qtyBase: x ? x.qty : b.qty, base: b.base, estimated: x ? x.estimated : false, perishable: x ? x.perishable : null };
    }).filter(function (x) { return x.qtyBase > EPS; })
      .sort(function (a, b) { return a.daysLeft - b.daysLeft; });
  }

  /** Products at or below their reorder level / with less than `days` of estimated coverage. */
  function lowStock(products, inventory, ctx) {
    ctx = ctx || {};
    var out = [];
    (products || []).forEach(function (p) {
      if (!p || p.deleted || !p.trackStock) return;
      var est = estimateLots(p, inventory, ctx);
      var cov = coverageDays(est.qty, est.perDay);
      var reorder = U.num(p.reorderAt, 0);
      if ((reorder > 0 && est.qty <= reorder) || (cov !== null && cov < (ctx.days || 5))) {
        out.push({ product: p, stock: { qty: est.qty, base: est.base, estimated: est.estimated }, coverageDays: cov, rate: est.rate, perDay: est.perDay, estimated: est.estimated });
      }
    });
    return out;
  }

  /** Ideal quantity to buy for a low product: the next `horizonDays` of use plus a safety margin and the reorder level,
      rounded up to whole packs of the latest pack size (0.25 kg / L when sold loose) and to the preferred quantity.
      opts: { pack: { qty, base, loose }, preferredQty (in the stock's base unit: 0.25 for 250 g), horizonDays }.
      Returns { qty, base } or null when unknown. */
  function suggestRestock(product, stock, perDay, opts) {
    opts = opts || {};
    var pack = opts.pack && opts.pack.qty > 0 ? opts.pack : null;
    var base = (stock && stock.base) || (pack && pack.base) || null;
    if (!base) return null;
    var r = restockNeed(product, stock ? stock.qty : 0, perDay, { reorderAt: U.num(product && product.reorderAt, 0), horizonDays: opts.horizonDays || 7, safetyDays: 3 });
    if (!(r.need > EPS)) return null;
    var q;
    if (pack && pack.base === base && !pack.loose) q = Math.ceil(r.need / pack.qty - 1e-6) * pack.qty;
    else if (base === 'kg' || base === 'l') q = Math.ceil(r.need / 0.25 - 1e-6) * 0.25;
    else q = Math.ceil(r.need - 1e-6);
    var pref = U.num(opts.preferredQty, 0);
    if (pref > q) q = pref;
    return { qty: U.round(q, 3), base: base };
  }

  /** Value of the stock at purchase prices, by ESTIMATED remaining quantity; expired perishables count 0.
      ctx (optional): { now, products, purchases, events, household } — without it, recorded quantities are used. */
  function stockValue(inventory, ctx) {
    ctx = ctx || {};
    var c = Object.assign({}, ctx, { now: ctx.now || new Date() });
    var est = estimatesByLot(inventory, c);
    return U.sum(alive(inventory), function (e) {
      var x = est[e.id];
      if (!x) return 0;
      if (x.expired && x.perishable) return 0;
      return U.num(e.purchasePrice, 0) * x.qty;
    });
  }

  var api = {
    entriesFor: entriesFor, asOf: asOf, usedBase: usedBase, isExpired: isExpired, isPerishable: isPerishable, expiryFor: expiryFor, stockOf: stockOf,
    catProductInUse: catProductInUse, consumptionRate: consumptionRate, coverageDays: coverageDays, restockNeed: restockNeed,
    estimateLots: estimateLots, onHand: onHand, estimatesByLot: estimatesByLot, duplicateCheck: duplicateCheck,
    expiringSoon: expiringSoon, lowStock: lowStock, suggestRestock: suggestRestock, stockValue: stockValue
  };
  TS.inventory = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
