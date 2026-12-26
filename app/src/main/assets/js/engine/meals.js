/* TuniSmart engine — recipe costs and economical, balanced weekly meal plans.
   Uses only recorded prices; ingredients without a price are reported as missing, never guessed. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);
  var CAT = TS.catalog || (typeof require === 'function' ? require('./catalog.js') : null);
  var INV = TS.inventory || (typeof require === 'function' ? require('./inventory.js') : null);

  function categoryOf(p) { return p.category || CAT.classify(p.name).category; }

  /** Find the household product matching an ingredient name ("Chicken" matches "Chicken breast").
      Exact names and aliases first. Otherwise only a food product whose name contains the ingredient, and of the same
      category when both are known: "Peppers" never matches "Black pepper", "Tuna" never matches cat food. */
  function findProduct(name, products) {
    var k = U.key(name);
    var list = (products || []).filter(function (p) { return p && !p.deleted; });
    var exact = list.filter(function (p) { return U.key(p.name) === k || (p.aliases || []).some(function (a) { return U.key(a) === k; }); })[0];
    if (exact) return exact;
    var words = ' ' + k + ' ';
    var want = CAT.classify(name).category;
    var partial = list.filter(function (p) {
      if (!CAT.isFood(categoryOf(p))) return false;
      if ((' ' + U.key(p.name) + ' ').indexOf(words) === -1) return false;
      var got = CAT.classify(p.name).category;
      return want === 'other' || got === 'other' || want === got;
    }).sort(function (a, b) { return a.name.length - b.name.length; });
    return partial[0] || null;
  }

  /** Usable stock of a product: the engine passes ctx.stockOf (estimated, expired lots left out). */
  function stockFor(product, base, ctx) {
    if (!product) return 0;
    if (ctx.stockOf) return U.num(ctx.stockOf(product, base), 0);
    return INV.stockOf(product.id, ctx.inventory, base, ctx.now).qty;
  }

  /**
   * ctx: { products, priceOf(product) -> { unitPrice, base, status, offer } | null, inventory, stockOf(product, base), people, month }
   */
  function recipeCost(recipe, ctx) {
    ctx = ctx || {};
    var scale = (U.num(ctx.people, 2) || 2) / (U.num(recipe.servings, 2) || 2);
    var lines = [], missing = [], total = 0, cash = 0, stockValueUsed = 0, seasonal = 0, produceCount = 0, expiringUsed = 0, weight = 0;
    var expiring = ctx.expiringProductIds || [];
    (recipe.ingredients || []).forEach(function (ing) {
      var name = ing[0] || ing.name, qty = (ing[1] !== undefined ? ing[1] : ing.qty) * scale, unit = ing[2] || ing.unit;
      var need = UNITS.toBase(qty, unit);
      var product = findProduct(name, ctx.products);
      var price = product && ctx.priceOf ? ctx.priceOf(product) : null;
      var line = { name: name, qtyBase: need.qty, base: need.base, product: product, unitPrice: null, cost: null, fromStock: 0, status: null, offer: null };
      if (CAT.seasonKey(name)) { produceCount++; if (CAT.inSeason(name, ctx.month || (new Date().getMonth() + 1))) seasonal++; }
      if (product && expiring.indexOf(product.id) !== -1) expiringUsed++;
      if (price && (price.base === need.base || (UNITS.isCount(price.base) && UNITS.isCount(need.base)))) {
        line.unitPrice = price.unitPrice; line.status = price.status; line.offer = price.offer || null;
        line.cost = price.unitPrice * need.qty;
        line.fromStock = Math.min(stockFor(product, need.base, ctx), need.qty);
        total += line.cost;
        cash += price.unitPrice * (need.qty - line.fromStock);
        stockValueUsed += price.unitPrice * line.fromStock;
        weight += (price.status && price.status.weight) || 0.5;
      } else missing.push(name);
      lines.push(line);
    });
    var portions = U.num(ctx.people, 2) || 2;
    var priced = lines.length - missing.length;
    return {
      recipe: recipe, lines: lines, missing: missing, total: total, perPortion: total / portions, cashNeeded: cash,
      stockValueUsed: stockValueUsed, complete: missing.length === 0,
      seasonalShare: produceCount ? seasonal / produceCount : null, expiringUsed: expiringUsed,
      confidence: priced ? weight / priced : 0
    };
  }

  var CAPS = { poultry: 3, eggs: 3, legumes: 3, fish: 2, meat: 1 };

  /** Ingredients to buy for some slots, net of usable stock. costOf(recipeId) -> recipeCost result. */
  function aggregateNeeds(slots, costOf, ctx) {
    var agg = {};
    (slots || []).forEach(function (slot) {
      var c = costOf(slot.recipeId);
      if (!c) return;
      c.lines.forEach(function (l) {
        var k = (l.product ? l.product.id : U.key(l.name)) + '|' + l.base;
        if (!agg[k]) agg[k] = { name: l.product ? l.product.name : l.name, product: l.product, base: l.base, qty: 0, unitPrice: l.unitPrice };
        agg[k].qty += l.qtyBase;
      });
    });
    return U.values(agg).map(function (a) {
      var stock = a.product ? stockFor(a.product, a.base, ctx) : 0;
      return Object.assign(a, { stock: stock, toBuy: Math.max(0, a.qty - stock) });
    }).filter(function (a) { return a.toBuy > 1e-9; });
  }

  /** What is still needed for a stored plan's slots, against the stock at home NOW (same ctx as weeklyPlan). */
  function needsFor(slots, recipes, ctx) {
    ctx = ctx || {};
    var byId = {}, memo = {};
    (recipes || []).forEach(function (r) { if (r && !r.deleted) byId[r.id] = r; });
    return aggregateNeeds(slots, function (id) { return byId[id] ? memo[id] || (memo[id] = recipeCost(byId[id], ctx)) : null; }, ctx);
  }

  /** Pack size of the offer used to price a line, when it is bought by whole packs in the line's own base. */
  function packOf(l) {
    var o = l.offer;
    return o && !o.loose && o.pack && o.pack.base === l.base && o.pack.qty > 0 ? o.pack.qty : null;
  }
  function isPerishable(product) { return !!(product && INV.isPerishable(null, product)); }

  /**
   * Greedy, deterministic weekly plan. ctx adds: days (7), mealsPerDay (1), previous (recipe ids of last plan),
   * excludedRecipeIds (recipes the household does not want). A recipe that uses what is left of packs bought for
   * the slots already chosen (the rest of a bunch of parsley, of a pumpkin…) scores better, so less is wasted.
   */
  function weeklyPlan(recipes, ctx) {
    ctx = ctx || {};
    var days = ctx.days || 7, perDay = ctx.mealsPerDay || 1, slots = days * perDay;
    var excluded = ctx.excludedRecipeIds || [];
    var costs = (recipes || []).filter(function (r) { return r && !r.deleted && excluded.indexOf(r.id) === -1; }).map(function (r) { return recipeCost(r, ctx); });
    if (!costs.length) return { slots: [], total: 0, needs: [], missingPrices: [] };
    var known = costs.filter(function (c) { return c.complete; }).map(function (c) { return c.perPortion; });
    var fallback = (U.median(known) || 0) * 1.15 || 6;
    var used = {}, proteins = {}, plan = [], prevProtein = null;
    var prev = ctx.previous || [];
    var capScale = slots / 7;
    var neededBy = {}, leftover = {}; // product|base -> needed by the chosen slots / left over from the whole packs bought
    function reuseShare(c) {
      var n = 0, covered = 0;
      c.lines.forEach(function (l) {
        if (!l.product || !isPerishable(l.product) || !(l.qtyBase > 0)) return;
        n++;
        var left = leftover[l.product.id + '|' + l.base] || 0;
        if (left > 0) covered += Math.min(1, left / l.qtyBase);
      });
      return n ? covered / n : 0;
    }
    for (var s = 0; s < slots; s++) {
      var bestRow = null;
      costs.forEach(function (c) {
        var r = c.recipe;
        var count = used[r.id] || 0;
        if (count >= Math.max(2, Math.ceil(slots / costs.length))) return;
        var base = c.complete ? c.perPortion : Math.max(c.perPortion, fallback);
        var score = base;
        score -= base * 0.3 * (c.total > 0 ? c.stockValueUsed / c.total : 0);
        score -= 0.5 * c.expiringUsed;
        if (c.seasonalShare !== null) score -= base * 0.1 * c.seasonalShare;
        score -= base * 0.15 * reuseShare(c);
        score += count * (base * 0.6 + 1);
        if (r.protein && r.protein === prevProtein) score += base * 0.4 + 0.5;
        var cap = CAPS[r.protein];
        if (cap && (proteins[r.protein] || 0) >= Math.ceil(cap * capScale)) score += 50;
        if (prev.indexOf(r.id) !== -1) score += base * 0.15;
        if (!bestRow || score < bestRow.score - 1e-9) bestRow = { score: score, cost: c };
      });
      if (!bestRow) break;
      var r = bestRow.cost.recipe;
      used[r.id] = (used[r.id] || 0) + 1;
      proteins[r.protein] = (proteins[r.protein] || 0) + 1;
      prevProtein = r.protein;
      var reuses = [];
      bestRow.cost.lines.forEach(function (l) {
        if (!l.product) return;
        var k = l.product.id + '|' + l.base;
        if ((leftover[k] || 0) > 1e-9 && isPerishable(l.product)) reuses.push(l.product.name);
        neededBy[k] = (neededBy[k] || 0) + l.qtyBase;
        var pack = packOf(l), stock = stockFor(l.product, l.base, ctx), toBuy = neededBy[k] - stock;
        leftover[k] = pack && toBuy > 1e-9 ? Math.ceil(toBuy / pack - 1e-9) * pack - toBuy : 0;
      });
      plan.push({ day: Math.floor(s / perDay), meal: s % perDay, recipeId: r.id, name: r.name, cost: bestRow.cost.total, perPortion: bestRow.cost.perPortion, complete: bestRow.cost.complete, missing: bestRow.cost.missing, reuses: reuses });
    }
    // Ingredients to buy for the whole plan, net of stock.
    var needs = aggregateNeeds(plan, function (id) { return costs.filter(function (x) { return x.recipe.id === id; })[0] || null; }, ctx);
    var missingPrices = [];
    plan.forEach(function (p) { p.missing.forEach(function (m) { if (missingPrices.indexOf(m) === -1) missingPrices.push(m); }); });
    var total = U.sum(plan, function (p) { return p.cost; });
    return { slots: plan, total: total, perPersonDay: total / (U.num(ctx.people, 2) || 2) / days, needs: needs, missingPrices: missingPrices, proteins: proteins };
  }

  /**
   * In-season produce ranked by the household's own CURRENT prices (never old or estimated ones).
   * opts: { month, priceOf(product) -> { unitPrice, base, status } | null, medianOf(product, base) -> 6-month median | null, freezer }
   * Returns [{ key, label, fruit, product, unitPrice, base, median, belowPct, preserve }]: priced first (cheapest per kg
   * first), then the rest of the calendar. preserve = { kind, text } when the price is at least 15% below the household's
   * usual one and it keeps well (freezing only with a freezer).
   */
  function seasonalOptions(products, opts) {
    opts = opts || {};
    var keys = CAT.SEASONS[opts.month] || [];
    var best = {};
    (products || []).forEach(function (p) {
      if (!p || p.deleted || (p.category && p.category !== 'produce')) return;
      var k = CAT.seasonKey(p.name);
      if (!k || keys.indexOf(k) === -1) return;
      var pr = opts.priceOf ? opts.priceOf(p) : null;
      if (!pr || !(pr.unitPrice > 0) || !(pr.status && pr.status.current)) return;
      if (!best[k] || (best[k].base !== 'kg' && pr.base === 'kg') || (best[k].base === pr.base && pr.unitPrice < best[k].unitPrice)) {
        best[k] = { product: p, unitPrice: pr.unitPrice, base: pr.base };
      }
    });
    var rows = keys.map(function (k, i) {
      var b = best[k];
      var row = { key: k, label: CAT.SEASON_LABELS[k] || k, fruit: CAT.isFruit(k), product: b ? b.product : null, unitPrice: b ? b.unitPrice : null, base: b ? b.base : null, median: null, belowPct: null, preserve: null, i: i };
      if (b && opts.medianOf) {
        var m = opts.medianOf(b.product, b.base);
        if (m > 0) {
          row.median = m;
          row.belowPct = (m - b.unitPrice) / m;
          var pv = CAT.PRESERVE[k];
          if (pv && row.belowPct >= 0.15 && (pv.kind !== 'freeze' || opts.freezer)) row.preserve = pv;
        }
      }
      return row;
    });
    return rows.sort(function (a, b) {
      var pa = a.unitPrice !== null ? (a.base === 'kg' ? 0 : 1) : 2, pb = b.unitPrice !== null ? (b.base === 'kg' ? 0 : 1) : 2;
      return pa - pb || (pa < 2 ? a.unitPrice - b.unitPrice : 0) || a.i - b.i;
    });
  }

  var api = { findProduct: findProduct, recipeCost: recipeCost, weeklyPlan: weeklyPlan, needsFor: needsFor, seasonalOptions: seasonalOptions };
  TS.meals = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
