/* TuniSmart engine — price records, unit prices, price status and promotion intelligence.
   A price record:
   { id, productId, sellerId, brand, variant, price (pack price, DT), packQty, packUnit, loose (priced per kg/L),
     packUses + useKind ('wash'|'use') for detergents etc., date 'YYYY-MM-DD',
     source: 'verified' | 'receipt' | 'user' | 'estimate',
     promo: null | { kind: 'discount'|'multibuy'|'bxgy'|'second'|'conditional', refPrice, multiQty, multiPrice, buy, get, pct, condition, expires,
                     met (conditional only: the household has the card / reaches the minimum) },
     quality (1 basic, 2 standard, 3 premium), ingredients, note, by, createdAt, editedAt, editedBy }
   An offer whose price does not come straight from its latest record carries `derived`:
     'regular-after-promo' (the promotion ended: the shelf price, or the tag's regular price), 'previous-regular' (an older regular
     record of the same pack) or 'not-qualified' (a card / minimum-spend price the household has not confirmed: costed at the regular price). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);

  var FRESH = { produce: 1, meat: 1, poultry: 1, fish: 1 };
  var WEIGHT = { verified: 1, receipt: 0.95, user: 0.8, historical: 0.45, estimate: 0.35 };
  /** A promotion recorded without an end date is not assumed to last for ever: it counts this many days after the date seen. */
  var PROMO_DAYS = 14, PROMO_DAYS_FRESH = 7;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function staleDays(category) { return FRESH[category] ? 21 : 60; }
  function promoDays(category) { return FRESH[category] ? PROMO_DAYS_FRESH : PROMO_DAYS; }
  /** '28 Dec' — short day label for tip texts. */
  function dayLabel(d) { var x = U.parseDate(d); return x.getDate() + ' ' + MONTHS[x.getMonth()]; }
  /** A promotion condition as typed ("with fidelity card, from 60 DT") without its leading "with", so texts can say "only with …". */
  function conditionText(c) { return String(c || '').replace(/^\s*(only\s+)?(with|avec)\s+/i, '').trim(); }

  function promoActive(rec, now, category) {
    if (!rec || !rec.promo || !rec.promo.kind) return false;
    now = now || new Date();
    if (rec.promo.expires) return U.daysBetween(now, rec.promo.expires) >= 0;
    return U.daysBetween(rec.date || rec.createdAt || now, now) <= promoDays(category);
  }

  /** Last day a promotion counts: its end date, or (assumed: true) the default window after the date seen. */
  function promoEnd(rec, category) {
    if (!rec || !rec.promo || !rec.promo.kind) return null;
    if (rec.promo.expires) return { date: U.isoDate(rec.promo.expires), assumed: false };
    return { date: U.isoDate(U.addDays(rec.date || rec.createdAt || new Date(), promoDays(category))), assumed: true };
  }

  /** Packs that must be bought to get the promotional price. */
  function promoMinPacks(rec) {
    var p = rec && rec.promo;
    if (!p) return 1;
    if (p.kind === 'multibuy') return Math.max(1, U.num(p.multiQty, 1));
    if (p.kind === 'bxgy') return Math.max(1, U.num(p.buy, 1) + U.num(p.get, 0));
    if (p.kind === 'second') return 2;
    return 1;
  }

  /** Effective price of one pack when the promotion conditions are met. */
  function effectivePackPrice(rec) {
    var price = U.num(rec.price, 0);
    var p = rec.promo;
    if (!p || !p.kind) return price;
    if (p.kind === 'multibuy' && U.num(p.multiQty) > 0 && U.num(p.multiPrice) > 0) return U.num(p.multiPrice) / U.num(p.multiQty);
    if (p.kind === 'bxgy' && U.num(p.buy) > 0) return price * U.num(p.buy) / (U.num(p.buy) + U.num(p.get, 0));
    if (p.kind === 'second') return price * (2 - U.num(p.pct, 50) / 100) / 2;
    return price; // discount / conditional: the recorded price is the promotional shelf price
  }

  /** Regular (non-promotional) pack price if known. */
  function regularPackPrice(rec) {
    var p = rec.promo;
    if (!p || !p.kind) return U.num(rec.price, 0);
    if (p.kind === 'discount' || p.kind === 'conditional') return U.num(p.refPrice, null);
    return U.num(rec.price, 0); // multibuy/bxgy/second: shelf price is the regular one
  }

  function packOf(rec) {
    var b = UNITS.toBase(U.num(rec.packQty, 1) || 1, rec.packUnit || 'unit');
    return b.qty > 0 ? b : { qty: 1, base: b.base };
  }

  /** Normalised prices of a record. */
  function unitPrices(rec, now, category) {
    var pack = packOf(rec);
    var active = promoActive(rec, now, category);
    var eff = active ? effectivePackPrice(rec) : (rec.promo && rec.promo.kind ? (regularPackPrice(rec) || U.num(rec.price, 0)) : U.num(rec.price, 0));
    var reg = rec.promo && rec.promo.kind ? regularPackPrice(rec) : U.num(rec.price, 0);
    var uses = U.num(rec.packUses, 0) > 0 ? { qty: U.num(rec.packUses), base: rec.useKind === 'use' ? 'use' : 'wash' } : null;
    return {
      pack: pack, uses: uses,
      effPackPrice: eff, regularPackPrice: reg,
      unitPrice: eff / pack.qty, regularUnitPrice: reg !== null && reg !== undefined ? reg / pack.qty : null,
      perUse: uses ? eff / uses.qty : null
    };
  }

  /** Classify how trustworthy/current a price is. */
  function status(rec, now, category) {
    var age = U.daysBetween(rec.date || rec.createdAt || now, now || new Date());
    if (age < 0) age = 0;
    var kind;
    if (rec.source === 'estimate') kind = 'estimate';
    else if (age > staleDays(category)) kind = 'historical';
    else if (rec.source === 'verified') kind = age <= 14 ? 'verified' : 'user';
    else if (rec.source === 'receipt') kind = 'receipt';
    else kind = 'user';
    var labels = { verified: 'Verified', receipt: 'Receipt', user: rec.source === 'verified' ? 'Seen' : 'Entered', historical: 'Old price', estimate: 'Estimate' };
    return {
      kind: kind, ageDays: age, weight: WEIGHT[kind],
      current: kind === 'verified' || kind === 'receipt' || kind === 'user',
      label: labels[kind] + (kind === 'estimate' ? '' : ' · ' + U.ageLabel(age))
    };
  }
  /** A regular price known only from a reduced-price tag ("was 7.000"): a claim by the shop, never an observation. */
  function claimStatus(rec, now) {
    var age = U.daysBetween(rec.date || rec.createdAt || now, now || new Date());
    return { kind: 'estimate', ageDays: age < 0 ? 0 : age, weight: WEIGHT.estimate, current: false, claim: true, label: 'Tag price, not seen' };
  }

  function offerKey(rec) {
    var pack = packOf(rec);
    return [rec.sellerId || '?', U.key(rec.brand), U.key(rec.variant), pack.base, U.round(pack.qty, 4), U.num(rec.packUses, 0)].join('|');
  }

  function sortByDateDesc(a, b) {
    var d = String(b.date || '').localeCompare(String(a.date || ''));
    return d !== 0 ? d : (Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  function toOffer(rec, now, category, derived) {
    var up = unitPrices(rec, now, category);
    var active = promoActive(rec, now, category);
    return {
      id: rec.id, rec: rec, key: offerKey(rec), productId: rec.productId, sellerId: rec.sellerId,
      brand: rec.brand || '', variant: rec.variant || '', quality: U.num(rec.quality, null), ingredients: rec.ingredients || '',
      loose: !!rec.loose, pack: up.pack, uses: up.uses,
      effPackPrice: up.effPackPrice, regularPackPrice: up.regularPackPrice,
      unitPrice: up.unitPrice, regularUnitPrice: up.regularUnitPrice, perUse: up.perUse,
      promo: active ? rec.promo : null, minPacks: active ? promoMinPacks(rec) : 1,
      status: status(rec, now, category), derived: derived || null, date: rec.date
    };
  }

  /** Regular shelf price a record really shows, or null when it only carries a tag's "was" claim (reduced price)
      or a price that needs a card / minimum spend. Multi-buy, buy X get Y and 2nd-at-−% keep the regular price on the shelf. */
  function observedRegular(r) {
    if (!r.promo || !r.promo.kind) return U.num(r.price, 0);
    return r.promo.kind === 'discount' || r.promo.kind === 'conditional' ? null : U.num(r.price, 0);
  }
  function asRegular(r, price) { var c = U.clone(r); c.price = price; c.promo = null; return c; }

  /** Offer to plan with when the latest record of a pack is a promotion that does not apply now (it ended, or it needs
      a condition the household has not confirmed). Never shows a tag's claimed "was" price as an observed price. */
  function regularFallback(latest, older, records, now, category, why) {
    var p = latest.promo;
    var derived = why === 'not-qualified' ? 'not-qualified' : 'regular-after-promo';
    var shelf = observedRegular(latest);
    if (shelf) return toOffer(asRegular(latest, shelf), now, category, derived);
    var ref = U.num(p.refPrice, 0);
    // A card / minimum-spend label shows the price everyone else pays: a real shelf price.
    if (p.kind === 'conditional' && ref > 0) return toOffer(asRegular(latest, ref), now, category, derived);
    var prev = older.filter(function (r) { return observedRegular(r); })[0];
    if (prev) return toOffer(prev.promo && prev.promo.kind ? asRegular(prev, observedRegular(prev)) : prev, now, category, why === 'not-qualified' ? derived : 'previous-regular');
    if (p.kind === 'discount' && ref > 0) {
      // Only the tag's "was" price is known: usable as an estimate, never when it looks inflated against the household's history.
      var h = history(records, { now: now, brand: latest.brand || '', base: packOf(latest).base, excludeId: latest.id });
      var usual = h.length >= 2 ? U.median(h.map(function (x) { return x.unitPrice; })) : null;
      if (usual && ref / packOf(latest).qty > usual * 1.08) return null;
      var o = toOffer(asRegular(latest, ref), now, category, derived);
      o.status = claimStatus(latest, now);
      return o;
    }
    return null;
  }

  /** Latest offer per (seller, brand, variant, pack size). A promotion that ended falls back to the observed shelf price,
      an older regular record or (as an estimate) the tag's regular price; a card / minimum-spend price counts only once
      the household ticked "We qualify" (promo.met) — until then the regular price is used and the deal is kept in
      offer.ifQualified for advice. */
  function latestOffers(records, now, category) {
    now = now || new Date();
    var valid = (records || []).filter(function (r) { return r && !r.deleted && U.num(r.price, 0) > 0; });
    var groups = U.groupBy(valid, offerKey);
    var out = [];
    Object.keys(groups).forEach(function (k) {
      var recs = groups[k].sort(sortByDateDesc);
      var latest = recs[0], p = latest.promo, o;
      if (p && p.kind && !promoActive(latest, now, category)) {
        o = regularFallback(latest, recs.slice(1), valid, now, category, 'ended');
        if (o) out.push(o);
        return;
      }
      if (p && p.kind === 'conditional' && !p.met) {
        o = regularFallback(latest, recs.slice(1), valid, now, category, 'not-qualified');
        if (o) {
          var eff = effectivePackPrice(latest);
          o.ifQualified = { recId: latest.id, packPrice: eff, unitPrice: eff / packOf(latest).qty, condition: conditionText(p.condition), expires: p.expires || null };
        } else {
          // Older record with no regular price at all: kept at the card price, flagged so the plan says it assumes the condition.
          o = toOffer(latest, now, category);
          o.conditionAssumed = true;
        }
        out.push(o);
        return;
      }
      out.push(toOffer(latest, now, category));
    });
    return out.sort(function (a, b) { return a.unitPrice - b.unitPrice; });
  }

  /** Base used to compare a set of offers fairly (per wash when every offer knows its washes). */
  function comparableBase(offers) {
    if (!offers.length) return null;
    if (offers.every(function (o) { return o.uses; })) return offers[0].uses.base;
    var counts = {};
    offers.forEach(function (o) { counts[o.pack.base] = (counts[o.pack.base] || 0) + 1; });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
  }
  function comparablePrice(offer, base) {
    if (offer.uses && base === offer.uses.base) return offer.perUse;
    if (offer.pack.base === base) return offer.unitPrice;
    return null;
  }

  /** Regular (non-promo) unit-price history for a product, optionally for one brand. Each point keeps its offer key
      (shop, brand, variant, pack) so trends can stay within one product at one shop. */
  function history(records, opts) {
    opts = opts || {};
    var now = opts.now || new Date();
    var days = opts.days || 180;
    var brandKey = opts.brand !== undefined ? U.key(opts.brand) : null;
    var base = opts.base || null;
    return (records || []).filter(function (r) {
      if (!r || r.deleted || !(U.num(r.price, 0) > 0)) return false;
      if (opts.excludeId && r.id === opts.excludeId) return false;
      if (r.source === 'estimate') return false;
      if (brandKey !== null && U.key(r.brand) !== brandKey) return false;
      var age = U.daysBetween(r.date, now);
      return age >= 0 && age <= days;
    }).map(function (r) {
      var up = unitPrices(r, now), reg = up.regularPackPrice;
      if (r.promo && r.promo.kind && opts.regularOnly !== false) {
        if (r.promo.kind === 'discount' || r.promo.kind === 'conditional') return null; // tag "was" prices are claims, not observations
      }
      var pack = up.pack;
      if (base && pack.base !== base) return null;
      return { date: r.date, sellerId: r.sellerId, brand: r.brand || '', variant: r.variant || '', key: offerKey(r), recId: r.id,
        unitPrice: (reg || U.num(r.price)) / pack.qty, base: pack.base };
    }).filter(Boolean).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
  }

  /** Is a promotion genuinely worthwhile? Compares the effective price with the household's own history.
      ctx: { now, records, otherOffers, category, consumptionPerDay, shelfLifeDays,
             need (the list need { qty, base, count }: packs it takes are counted per wash / use, per kg / L / unit, or as
             its count) — or needBase (a quantity in the offer's pack unit) }. */
  function evaluatePromotion(offer, ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var rec = offer.rec || offer;
    var o = offer.rec ? offer : toOffer(rec, now, ctx.category);
    var p = rec.promo || {};
    var flags = [];
    // Same brand only: comparing a branded promo with a cheaper generic would not say whether the promo is real.
    var hist = history(ctx.records || [], { now: now, brand: rec.brand || '', base: o.pack.base, excludeId: rec.id });
    var baseline = hist.length >= 2 ? U.median(hist.map(function (h) { return h.unitPrice; })) : null;
    var eff = o.unitPrice;
    var realPct = baseline ? (baseline - eff) / baseline : null;
    var refUnit = U.num(p.refPrice) > 0 ? U.num(p.refPrice) / o.pack.qty : null;
    var claimedPct = U.num(p.refPrice) > 0 ? (U.num(p.refPrice) - o.effPackPrice) / U.num(p.refPrice) : null;

    if (refUnit && baseline && refUnit > baseline * 1.08) {
      flags.push({ code: 'inflated-reference', text: 'The "was" price looks inflated: you usually pay ' + U.dt(baseline * o.pack.qty) + ', the tag claims ' + U.dt(U.num(p.refPrice)) + '.' });
    }
    if (p.kind === 'conditional') flags.push({ code: 'conditional', met: !!p.met, condition: conditionText(p.condition), text: 'Only with: ' + (conditionText(p.condition) || 'a condition (card, minimum spend…)') + '.' });
    var minPacks = promoMinPacks(rec);
    if (minPacks > 1) {
      // Packs the need takes, in the offer's own terms (40 washes are one 40-wash pack, not 27 packs of 1.5 L).
      var nd = ctx.need && U.num(ctx.need.qty, 0) > 0 ? ctx.need : null, needPacks = 1;
      if (nd && o.uses && nd.base === o.uses.base) needPacks = Math.ceil(nd.qty / o.uses.qty - 1e-9);
      else if (nd && nd.base === o.pack.base) needPacks = Math.ceil(nd.qty / o.pack.qty - 1e-9);
      else if (nd) needPacks = Math.ceil(U.num(nd.count, 1) - 1e-9);
      else if (ctx.needBase) needPacks = Math.ceil(ctx.needBase / o.pack.qty - 1e-9);
      needPacks = Math.max(1, needPacks);
      if (needPacks < minPacks) {
        var extraBase = (minPacks - needPacks) * o.pack.qty;
        var daysToUse = ctx.consumptionPerDay > 0 ? (minPacks * o.pack.qty) / ctx.consumptionPerDay : null;
        var wasteRisk = daysToUse !== null && ctx.shelfLifeDays ? daysToUse > ctx.shelfLifeDays : null;
        flags.push({ code: 'requires-extra', wasteRisk: wasteRisk, minPacks: minPacks, text: 'Requires buying ' + minPacks + ' (you need ' + needPacks + '). Extra: ' + UNITS.fmtBase(extraBase, o.pack.base) +
          (wasteRisk === true ? ' — likely to expire before you use it.' : wasteRisk === false ? ' — you would use it before it expires.' : '.') });
      }
    }
    // A bigger promotional pack is no deal when a smaller pack of the same product (brand and variant), currently priced,
    // costs less per unit — per wash / use when both packs know it. Other brands say nothing about this promotion.
    function perUseCmp(x) { return !!(o.uses && x.uses && x.uses.base === o.uses.base); }
    function cmpPrice(x) { return perUseCmp(x) ? x.perUse : x.unitPrice; }
    var smaller = (ctx.otherOffers || []).filter(function (x) {
      if (!x || x.id === o.id || x.promo || !x.status || !x.status.current) return false;
      if (U.key(x.brand) !== U.key(o.brand) || U.key(x.variant) !== U.key(o.variant)) return false;
      if (perUseCmp(x)) return x.uses.qty < o.uses.qty && x.perUse < o.perUse - 1e-9;
      return x.pack.base === o.pack.base && x.pack.qty < o.pack.qty && x.unitPrice < eff - 1e-9;
    }).sort(function (a, b) { return cmpPrice(a) - cmpPrice(b); })[0];
    if (smaller) flags.push({ code: 'larger-pack-worse', text: 'A smaller pack is cheaper per ' + (perUseCmp(smaller) ? smaller.uses.base : 'unit') + ' (' +
      UNITS.unitPriceLabels(cmpPrice(smaller), perUseCmp(smaller) ? smaller.uses.base : smaller.pack.base)[0] + ').' });
    if (!baseline) flags.push({ code: 'insufficient-history', text: 'Not enough price history to verify the saving yet.' });

    var verdict;
    if (smaller && (realPct === null || realPct < 0.05)) verdict = 'not-a-deal';
    else if (realPct === null) verdict = 'unverified';
    else if (realPct >= 0.05) verdict = flags.some(function (f) { return f.code === 'requires-extra' && f.wasteRisk; }) ? 'risky' : 'genuine';
    else if (realPct > 0) verdict = 'weak';
    else verdict = 'not-a-deal';
    var labels = {
      genuine: 'Genuine deal' + (realPct ? ' · ' + Math.round(realPct * 100) + '% below usual' : ''),
      weak: 'Small saving · ' + Math.round(realPct * 100) + '% below usual',
      'not-a-deal': 'Not a real deal',
      risky: 'Deal, but waste risk',
      unverified: claimedPct ? 'Claims ' + Math.round(claimedPct * 100) + '% off · not verified' : 'Promotion · not verified'
    };
    return { verdict: verdict, label: labels[verdict], realSavingPct: realPct, claimedSavingPct: claimedPct, baselineUnit: baseline, effectiveUnit: eff, flags: flags, minPacks: minPacks, historyCount: hist.length };
  }

  /** Regular-price change within one offer (same shop, brand, variant and pack — never one brand or shop against another):
      the latest price against the median of its earlier ones, last 120 days, at least 3 points. With several such offers the
      one with the most points is reported (ties: the most recent). opts.key limits it to one offer (P.offerKey). */
  function priceTrend(records, now, opts) {
    opts = opts || {};
    var groups = U.groupBy(history(records, { now: now, days: 120 }), function (x) { return x.key; });
    var best = null;
    Object.keys(groups).forEach(function (k) {
      if (opts.key && k !== opts.key) return;
      var g = groups[k];
      if (g.length < 3) return;
      var last = g[g.length - 1];
      var prev = U.median(g.slice(0, -1).map(function (x) { return x.unitPrice; }));
      if (!prev) return;
      var t = { pct: (last.unitPrice - prev) / prev, last: last.unitPrice, previous: prev, base: last.base, points: g.length,
        sellerId: last.sellerId, brand: last.brand, variant: last.variant, key: k, date: last.date };
      if (!best || t.points > best.points || (t.points === best.points && String(t.date) > String(best.date))) best = t;
    });
    return best;
  }

  /** Buy now or wait? Advice only when the household's own records support it — never a guess.
      ctx: { now, offer (the planned offer), verdict (its evaluatePromotion), records (the product's price records),
             stockLevel (INV.duplicateCheck level: 'none' | 'low' | 'some' | 'plenty'), coverageDays (days the stock at home lasts),
             tripEvery (usual days between shopping trips, default 7),
             paidUnit (price per pack unit actually paid on the line, e.g. a multi-buy bought below its quantity; default offer.unitPrice) }
      → { advice: 'buy-now', endDate, daysLeft, pct } | { advice: 'wait', pct, usualUnit, unitPrice, base, points } | null */
  function purchaseTiming(ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var o = ctx.offer, v = ctx.verdict;
    if (!o || !o.status || !o.status.current) return null;
    var paid = U.num(ctx.paidUnit, null) !== null ? U.num(ctx.paidUnit) : o.unitPrice;
    // A genuine deal (checked against the household's history) that ends within two days: buy it on this trip — unless
    // there is plenty at home (14 days or more): the "Already at home" tip says to skip it, buying now would be a stock-up.
    if (ctx.stockLevel !== 'plenty' && o.promo && o.promo.expires && v && v.verdict === 'genuine' && v.baselineUnit && paid <= v.baselineUnit * 0.95) {
      var left = U.daysBetween(now, o.promo.expires);
      if (left >= 0 && left <= 2) return { advice: 'buy-now', endDate: U.isoDate(o.promo.expires), daysLeft: left, pct: (v.baselineUnit - paid) / v.baselineUnit, usualUnit: v.baselineUnit, unitPrice: paid };
    }
    // Stock at home that lasts at least until the next usual trip, and today's price clearly above what the household
    // usually pays for this same offer (shop, brand, variant, pack): wait if possible. Stock for 14 days or more already
    // gets the "Already at home" tip; with less than a trip's worth, or an unknown rate of use, it is bought now.
    if (ctx.stockLevel !== 'some') return null;
    var cover = U.num(ctx.coverageDays, null);
    if (cover === null || cover < Math.max(7, U.num(ctx.tripEvery, 7))) return null;
    var h = history(ctx.records || [], { now: now, base: o.pack.base, excludeId: o.id }).filter(function (x) { return x.key === o.key; });
    if (h.length < 3) return null;
    var usual = U.median(h.map(function (x) { return x.unitPrice; }));
    if (!(usual > 0) || paid < usual * 1.10) return null;
    return { advice: 'wait', pct: paid / usual - 1, usualUnit: usual, unitPrice: paid, base: o.pack.base, points: h.length };
  }

  /** Which shops are usually cheapest per category, learned from the household's own current regular prices: for every
      product priced at two or more shops (comparable units, last `days` days), each shop's price is divided by the cheapest.
      opts: { now, days (90), minProducts (3), accept(product, offers) → the offers the household would buy (preferences) }
      → { category: [{ sellerId, products, wins, medianRatio }] } best first; shops compared on fewer than minProducts are left out. */
  function sellerCategoryStats(products, recordsByProduct, opts) {
    opts = opts || {};
    var now = opts.now || new Date(), days = opts.days || 90, minProducts = opts.minProducts || 3;
    var acc = {};
    (products || []).forEach(function (p) {
      if (!p || p.deleted || !p.id) return;
      var offers = latestOffers((recordsByProduct || {})[p.id] || [], now, p.category).filter(function (o) {
        return o.status.current && !o.promo && o.status.ageDays <= days;
      });
      if (opts.accept) offers = opts.accept(p, offers) || [];
      var base = comparableBase(offers), best = {};
      offers.forEach(function (o) {
        var v = comparablePrice(o, base);
        if (v > 0 && (best[o.sellerId] === undefined || v < best[o.sellerId])) best[o.sellerId] = v;
      });
      var ids = Object.keys(best);
      if (ids.length < 2) return;
      var min = Math.min.apply(null, ids.map(function (id) { return best[id]; }));
      var cat = p.category || 'other';
      var byShop = acc[cat] = acc[cat] || {};
      ids.forEach(function (id) {
        var x = byShop[id] = byShop[id] || { sellerId: id, ratios: [], wins: 0 };
        x.ratios.push(best[id] / min);
        if (best[id] <= min * (1 + 1e-9)) x.wins++;
      });
    });
    var out = {};
    Object.keys(acc).forEach(function (c) {
      var rows = U.values(acc[c]).filter(function (x) { return x.ratios.length >= minProducts; }).map(function (x) {
        return { sellerId: x.sellerId, products: x.ratios.length, wins: x.wins, medianRatio: U.median(x.ratios) };
      }).sort(function (a, b) { return a.medianRatio - b.medianRatio || b.wins - a.wins || b.products - a.products; });
      if (rows.length) out[c] = rows;
    });
    return out;
  }
  /** The shop usually cheapest for a category: first in the ranking and cheapest for at least half of its products. */
  function usuallyCheapest(stats, category) {
    var top = stats && stats[category] && stats[category][0];
    return top && top.wins * 2 >= top.products ? top : null;
  }

  var api = {
    staleDays: staleDays, promoDays: promoDays, dayLabel: dayLabel, conditionText: conditionText, promoActive: promoActive, promoEnd: promoEnd, promoMinPacks: promoMinPacks,
    effectivePackPrice: effectivePackPrice, regularPackPrice: regularPackPrice, packOf: packOf, unitPrices: unitPrices,
    status: status, claimStatus: claimStatus, offerKey: offerKey, toOffer: toOffer, latestOffers: latestOffers, comparableBase: comparableBase,
    comparablePrice: comparablePrice, history: history, evaluatePromotion: evaluatePromotion, priceTrend: priceTrend,
    purchaseTiming: purchaseTiming, sellerCategoryStats: sellerCategoryStats, usuallyCheapest: usuallyCheapest
  };
  TS.prices = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
