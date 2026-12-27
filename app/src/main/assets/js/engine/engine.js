/* TuniSmart engine — facade. Pure functions over a plain data snapshot; the UI only renders their results.
   snapshot = { household, products[], sellers[], prices[], lists[], listItems[], inventory[], purchases[], events[], recipes[], images[], snapshots{} } */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  function need(name, path) { return TS[name] || (typeof require === 'function' ? require(path) : null); }
  var U = need('util', '../core/util.js');
  var UNITS = need('units', './units.js');
  var CAT = need('catalog', './catalog.js');
  var P = need('prices', './prices.js');
  var PREF = need('prefs', './preferences.js');
  var INV = need('inventory', './inventory.js');
  var OPT = need('optimizer', './optimizer.js');
  var BULK = need('bulk', './bulk.js');
  var MEALS = need('meals', './meals.js');
  var BUD = need('budget', './budget.js');

  var FRUITS = { orange: 1, clementine: 1, mandarine: 1, citron: 1, datte: 1, pomme: 1, maltaise: 1, fraise: 1, raisin: 1, figue: 1, pasteque: 1, melon: 1,
    peche: 1, abricot: 1, grenade: 1, kaki: 1, poire: 1, banane: 1, cerise: 1, nefle: 1, prune: 1, coing: 1 };
  function alive(arr) { return (arr || []).filter(function (d) { return d && !d.deleted; }); }
  function byId(arr) { var m = {}; alive(arr).forEach(function (d) { m[d.id] = d; }); return m; }

  var idxCache = { src: null, idx: null };
  function pricesByProduct(s) {
    if (idxCache.src === s.prices && idxCache.idx) return idxCache.idx;
    var idx = {};
    alive(s.prices).forEach(function (r) { (idx[r.productId] = idx[r.productId] || []).push(r); });
    idxCache = { src: s.prices, idx: idx };
    return idx;
  }

  function convenientId(s) {
    var hh = s.household || {};
    if (hh.convenientSellerId) return hh.convenientSellerId;
    var c = alive(s.sellers).filter(function (x) { return x.convenient; })[0];
    return c ? c.id : null;
  }

  function offersFor(s, product, now) {
    if (!product || !product.id) return [];
    return P.latestOffers(pricesByProduct(s)[product.id] || [], now, product.category);
  }

  /** One-off choices of a list item, as prefOf overrides; the product keeps its mode, quality and other rules.
      - brandOverride (typed or picked for this purchase): that brand only (exactBrand).
      - variantOverride (a variant picked in the Add Items suggestions): that variant (offers without one are not used).
      - packOverride {qty, unit} (a pack size picked): sizes within 10 % of it (packMin/packMax, limitBase = its unit) —
        unless the product's own max price is kept in another unit (or in an unsaid one): it would then be read per the
        picked unit, so the size is left to the plan. product (optional) is the item's product. */
  function overridesFor(item, product) {
    if (!item) return null;
    var out = null;
    function set(k, v) { (out = out || {})[k] = v; }
    if (item.brandOverride) set('exactBrand', item.brandOverride);
    if (item.variantOverride) set('variant', item.variantOverride);
    var po = item.packOverride;
    if (po && U.num(po.qty, 0) > 0 && UNITS.canon(po.unit)) {
      var b = UNITS.toBase(po.qty, po.unit), pref = (product && product.pref) || {};
      var clash = U.num(pref.maxUnitPrice, 0) > 0 && pref.limitBase !== b.base;
      if (b.qty > 0 && b.base !== 'pack' && !clash) { set('packMin', U.round(b.qty * 0.9, 4)); set('packMax', U.round(b.qty * 1.1, 4)); set('limitBase', b.base); }
    }
    return out;
  }

  /** Find an existing product for a typed name (exact name or alias match). */
  function matchProduct(s, name) {
    var k = U.key(name);
    return alive(s.products).filter(function (p) {
      return U.key(p.name) === k || (p.aliases || []).some(function (a) { return U.key(a) === k; });
    })[0] || null;
  }

  /** Brands bought per product (PREF.boughtBrandIndex), kept for the snapshot's purchases like pricesByProduct. */
  var boughtCache = { src: null, n: -1, idx: null };
  function boughtByProduct(s) {
    var src = s.purchases || null, n = src ? src.length : 0;
    if (boughtCache.idx && boughtCache.src === src && boughtCache.n === n) return boughtCache.idx;
    boughtCache = { src: src, n: n, idx: PREF.boughtBrandIndex(alive(src)) };
    return boughtCache.idx;
  }
  /** Cheapest acceptable known price of a product (any shop), used for meals and estimates. Brands already bought for the
      product count as vetted, as in the plan and the item sheet. */
  function priceOfProduct(s, product, now) {
    var r = PREF.rankOffers(product, offersFor(s, product, now), null, { bought: (product && boughtByProduct(s)[product.id]) || [] });
    var b = r.best;
    if (!b) return null;
    return { unitPrice: b.offer.unitPrice, base: b.offer.pack.base, status: b.offer.status, sellerId: b.offer.sellerId, offer: b.offer };
  }

  // household + products + inventory: cat rations give a rate of use (to the cat food in use only) and stock is estimated.
  function ctxFor(s, now) { return { now: now, purchases: alive(s.purchases), events: alive(s.events), household: s.household || {}, products: alive(s.products), inventory: alive(s.inventory) }; }

  /** What happens if this product is added: already on the list? already at home? */
  function checkAdd(s, product, listId, now) {
    if (!product || !product.id) return { onList: null, stock: null };
    var onList = alive(s.listItems).filter(function (i) { return i.listId === listId && i.productId === product.id && !i.done; })[0] || null;
    var dup = INV.duplicateCheck(product, alive(s.inventory), ctxFor(s, now));
    return { onList: onList, stock: dup };
  }

  /** The intelligent purchasing plan for a shopping list. */
  function planList(s, listId, opts) {
    opts = opts || {};
    var now = opts.now || new Date();
    var month = now.getMonth() + 1;
    var hh = s.household || {};
    var sellersById = byId(s.sellers);
    var products = byId(s.products);
    var inventory = alive(s.inventory);
    var all = alive(s.listItems).filter(function (i) { return i.listId === listId; });
    // While shopping (includeDone), items already in the trolley stay in the plan so stops don't reshuffle.
    var items = all.filter(function (i) { return !i.purchased && (opts.includeDone || !i.done); });
    var ctx = ctxFor(s, now);

    var bought = PREF.boughtBrandIndex(alive(s.purchases));
    /** Why an item with recorded prices got no usable shop price after the preferences (old, hidden shop, unit). */
    function skipReason(k) { return PREF.skipText(k); }
    var rows = items.map(function (it) {
      var product = products[it.productId] || { id: null, name: it.name, category: CAT.classify(it.name).category };
      var offersAll = offersFor(s, product, now);
      var ov = overridesFor(it, product);
      // Offers are ranked in the unit of this item's need and as the plan can buy them (shops hidden from plans, old prices);
      // brands already bought for the product count as vetted.
      var prefOpts = { need: OPT.needOf(it, product, offersAll), bought: bought[product.id] || [], sellersById: sellersById };
      var po = PREF.planOffers(product, offersAll, ov, prefOpts);
      var pref = po.rank.pref;
      var cand = OPT.candidatesFor(it, product, po.offers, sellersById, offersAll);
      return { id: it.id, name: it.name, need: cand.need, bySeller: cand.bySeller, mixed: cand.mixed, item: it, product: product, offersAll: offersAll, overrides: ov,
        prefOpts: prefOpts, acceptedOffers: po.rank.accepted.map(function (x) { return x.offer; }), missingBrand: po.missingBrand, brandGap: po.brandGap, brandPriced: po.brandPriced,
        // An exact brand / exact product / only-at shop must be bought where it is priced; a preferred shop gets the item when on the trip
        // (not a shop hidden from plans: the plan never goes there).
        mustCover: !!(pref.sellerOnly || pref.exactBrand || (pref.mode === 'strict' && (pref.strictBrand || pref.variant))),
        preferSeller: pref.preferredSeller && !pref.sellerOnly && sellersById[pref.preferredSeller] && !sellersById[pref.preferredSeller].disabled ? pref.preferredSeller : null,
        exclusion: offersAll.length && !Object.keys(cand.bySeller).length ? (po.reason || skipReason(cand.skipped)) : null };
    });
    var cid = convenientId(s);
    var plan = OPT.optimiseBasket(rows, { sellersById: sellersById, transport: hh.transport, convenientId: cid });
    var rowById = {};
    rows.forEach(function (r) { rowById[r.id] = r; });
    // Unpriced items whose prices exist but were all left out (rules, old prices, units): shown as "price recorded but excluded".
    plan.excluded = plan.unpriced.filter(function (id) { return !!rowById[id].exclusion; });
    plan.excludedReasons = {};
    plan.excluded.forEach(function (id) { plan.excludedReasons[id] = rowById[id].exclusion; });

    // Enrich lines: price status, promotion verdict, Pluxee eligibility.
    var kinds = {}, weightSum = 0, lineCount = 0, pluxeeEligible = 0;
    plan.stops.forEach(function (stop) {
      stop.lines.forEach(function (l) {
        var r = rowById[l.itemId];
        l.product = r.product;
        l.status = l.offer.status;
        kinds[l.status.kind] = (kinds[l.status.kind] || 0) + 1;
        weightSum += l.status.weight; lineCount++;
        if (l.offer.promo) {
          // Smaller packs are compared only among offers the household would buy (its brand, quality and shop rules).
          if (!r.acceptedOffers) r.acceptedOffers = PREF.rankOffers(r.product, r.offersAll, r.overrides).accepted.map(function (x) { return x.offer; });
          l.promoVerdict = P.evaluatePromotion(l.offer, {
            now: now, records: pricesByProduct(s)[r.product.id] || [], need: r.need, otherOffers: r.acceptedOffers, category: r.product.category,
            consumptionPerDay: INV.consumptionRate(r.product, ctx).perDay, shelfLifeDays: r.product.shelfLifeDays || CAT.category(r.product.category).shelfLifeDays
          });
        }
        l.pluxee = !!(stop.seller && stop.seller.pluxee && CAT.isFood(r.product.category));
        if (l.pluxee) pluxeeEligible += l.cost;
      });
      stop.pluxeeEligible = U.sum(stop.lines.filter(function (l) { return l.pluxee; }), function (l) { return l.cost; });
    });

    // Tips — each actionable, ranked by money at stake.
    var tips = [];
    rows.forEach(function (r) {
      var line = null;
      plan.stops.forEach(function (st) { st.lines.forEach(function (l) { if (l.itemId === r.id) line = l; }); });
      // Both brands are costed for this item's need, like for like (never a price per pack against a price per kg).
      var sub = PREF.recommendSubstitution(r.product, r.offersAll, r.need, r.overrides, r.prefOpts);
      if (sub) {
        // The swap button sets a brand override, so an unbranded alternative gets advice only (no action).
        tips.push({ type: 'swap', itemId: r.id, saving: sub.saving, action: sub.to.brand ? { kind: 'swap', brand: sub.to.brand } : null,
          title: 'Approved alternative for ' + r.name,
          text: (sub.to.brand || 'Another brand') + ' at ' + sellerName(sellersById, sub.to.sellerId) + ' is ' + Math.round(sub.pct * 100) + '% cheaper than ' + (sub.from.brand || 'your brand') + ' — about ' + U.dt(sub.saving, 2) + ' less.' });
      }
      // Preferred brand without a usable price: the plan uses an approved alternative and says why ("No Persil price yet",
      // "No usable Persil price (different variant)" — then adding a price would not help, its prices are in Details).
      if (line && r.missingBrand) {
        var gap = r.brandGap || 'no ' + r.missingBrand + ' price yet';
        tips.push({ type: 'brand', itemId: r.id, saving: 0, title: gap.charAt(0).toUpperCase() + gap.slice(1) + ': ' + r.name,
          text: 'Planned with ' + (line.offer.brand || 'another brand') + ' at ' + sellerName(sellersById, line.offer.sellerId) + '.' +
            (r.brandPriced ? ' Details shows why the ' + r.missingBrand + ' prices are left out.' : ' Add a ' + r.missingBrand + ' price to compare.') });
      }
      // Preferred shop not used: either it is not on this trip, or it would cost at least 10% and 0.5 DT more.
      if (line && line.preferSeller) {
        var prefShop = sellerName(sellersById, line.preferSeller);
        var onTrip = plan.stops.some(function (st) { return st.sellerId === line.preferSeller && st.lines.length; });
        tips.push({ type: 'seller', itemId: r.id, saving: 0, title: 'Not at ' + prefShop + ': ' + r.name,
          text: 'Planned at ' + sellerName(sellersById, line.offer.sellerId) + (line.preferCost !== null && line.preferComparable && line.preferCost > line.cost ? ', about ' + U.dt(line.preferCost - line.cost, 2) + ' cheaper' : '') +
            (line.preferCost === null ? ' — no usable price at ' + prefShop + ' yet.' : onTrip ? '.' : ' — ' + prefShop + ' is not on this trip.') });
      }
      if (line && line.promoVerdict && (line.promoVerdict.verdict === 'not-a-deal' || line.promoVerdict.verdict === 'risky')) {
        tips.push({ type: 'promo', itemId: r.id, saving: 0, title: line.promoVerdict.label + ': ' + r.name, text: line.promoVerdict.flags.map(function (f) { return f.text; }).join(' ') });
      }
      // Card / minimum-spend prices: the plan uses them only once the household ticked "We qualify" on that price.
      if (r.product.id) {
        var accepted = r.acceptedOffers || (r.acceptedOffers = PREF.rankOffers(r.product, r.offersAll, r.overrides).accepted.map(function (x) { return x.offer; }));
        var recs0 = pricesByProduct(s)[r.product.id] || [];
        // Card deals and bigger packs are looked for only among offers the plan can buy: its own set (the preferred brand
        // while it is priced, the brand chosen for this purchase…), recent enough, at shops not hidden from plans.
        var planSet = PREF.planOffers(r.product, r.offersAll, r.overrides, r.prefOpts).offers;
        var buyable = accepted.filter(function (o) { var sh = sellersById[o.sellerId]; return planSet.indexOf(o) !== -1 && sh && !sh.disabled && OPT.isPlannable(o); });
        // A genuine card deal the household has not confirmed: say what it would cost, the plan keeps the regular price.
        var unmet = buyable.filter(function (o) { return o.ifQualified; }).map(function (o) {
          var rq = recs0.filter(function (x) { return x.id === o.ifQualified.recId; })[0];
          var oq = rq ? P.toOffer(Object.assign({}, rq, { promo: Object.assign({}, rq.promo, { met: true }) }), now, r.product.category) : null;
          var cq = oq ? OPT.costFor(r.need, oq) : null;
          if (!cq || (line && !(cq.cost < line.cost - 0.005))) return null;
          return { offer: o, cost: cq.cost, v: P.evaluatePromotion(oq, { now: now, records: recs0, need: r.need, otherOffers: accepted, category: r.product.category }) };
        }).filter(function (x) { return x && x.v.verdict === 'genuine'; }).sort(function (a, b) { return a.cost - b.cost; })[0];
        if (unmet) {
          var iq = unmet.offer.ifQualified;
          // "What you usually pay" is that brand's own history: named when the plan buys another brand.
          var dealBrand = unmet.offer.brand && line && U.key(unmet.offer.brand) !== U.key(line.offer.brand) ? ' for ' + unmet.offer.brand : '';
          tips.push({ type: 'promo', code: 'qualify', itemId: r.id, saving: 0, action: { kind: 'edit-price', recId: iq.recId, productId: r.product.id }, title: 'Only if you qualify: ' + r.name,
            text: U.dt(iq.packPrice) + ' at ' + sellerName(sellersById, unmet.offer.sellerId) + ' with ' + (iq.condition || 'a card or minimum spend') + ' — ' + Math.round(unmet.v.realSavingPct * 100) +
              '% below what you usually pay' + dealBrand + '. The plan counts the regular ' + U.dt(unmet.offer.effPackPrice) + ' until you tick “We qualify” on this price.' });
        }
        var lp = line && line.offer.promo && line.offer.promo.kind === 'conditional' ? line.offer.promo : null;
        if (lp) {
          var condText = P.conditionText(lp.condition) || 'a card or minimum spend';
          var lineStop = plan.stops.filter(function (st) { return st.lines.indexOf(line) !== -1; })[0];
          var minSpend = Math.max.apply(null, (String(lp.condition || '').match(/\d+(?:[.,]\d+)?\s*(?:dt|tnd|dinars?)\b/gi) || []).map(function (m) { return U.num(m.replace(/[^\d.,]/g, ''), 0); }).concat([0]));
          if (line.offer.conditionAssumed) {
            tips.push({ type: 'promo', code: 'assumed', itemId: r.id, saving: 0, action: { kind: 'edit-price', recId: line.offer.id, productId: r.product.id }, title: 'Card price assumed: ' + r.name,
              text: 'Only with: ' + condText + '. No regular price is recorded at ' + sellerName(sellersById, line.offer.sellerId) + ', so the plan counts this price as if you qualify — add the regular price if you do not.' });
          } else if (minSpend > 0 && lineStop && lineStop.subtotal < minSpend - 1e-9) {
            tips.push({ type: 'promo', code: 'min-spend', itemId: r.id, saving: 0, action: { kind: 'edit-price', recId: line.offer.id, productId: r.product.id }, title: 'Below the minimum spend: ' + r.name,
              text: 'The deal price at ' + sellerName(sellersById, line.offer.sellerId) + ' is only with ' + condText + '; this stop comes to ' + U.dt(lineStop.subtotal) + '. Spend more there or expect the regular price' + (U.num(lp.refPrice) > 0 ? ' (' + U.dt(U.num(lp.refPrice)) + ')' : '') + '.' });
          }
        }
      }
      if (line && r.product.id) {
        var opp = BULK.bulkOpportunity(line.offer, buyable);
        // Plenty at home already gets "Already at home": no stock-up advice next to it.
        if (opp && INV.duplicateCheck(r.product, inventory, ctx).level === 'plenty') opp = null;
        if (opp) {
          var rate = INV.consumptionRate(r.product, ctx);
          // The bigger pack's shop may not be a stop yet: its extra travel comes off the saving, and an extra stop must
          // earn the household's "min DT per extra shop", as in the plan itself.
          var visited = plan.stops.filter(function (st) { return st.lines.length; }).map(function (st) { return st.sellerId; });
          // (integration, track B) The plan's travel model: the route on the map when the home and the usual shop are on it.
          var tc = OPT.travelCost ? function (x) { return OPT.travelCost(x, sellersById, hh.transport, cid).cost; } : function (x) { return OPT.transportCost(x, sellersById, hh.transport).cost; };
          var travel = visited.indexOf(opp.sellerId) !== -1 ? 0 : Math.max(0, tc(visited.concat([opp.sellerId])) - tc(visited));
          // The month's figures are the same for every row: computed once per plan.
          var month1 = ctx.month1 || (ctx.month1 = BUD.monthSummary({ now: now, household: hh, purchases: alive(s.purchases), events: alive(s.events), inventory: inventory, stock: false }));
          var regTrend = P.priceTrend(recs0, now, { key: line.offer.key });
          var bv = BULK.bulkValue({ product: r.product, regular: line.offer, bulk: opp, perDay: rate.perDay, stockBase: INV.onHand(r.product, inventory, ctx, opp.pack.base).qty, freezer: !!(hh.storage && hh.storage.freezer),
            shelfLifeDays: opp.rec && opp.rec.bestBefore ? U.daysBetween(now, opp.rec.bestBefore) : null,
            cashAvailable: Math.max(0, month1.remaining - plan.total), plannedCost: line.cost, extraTravel: travel,
            minNetSaving: travel > 0 ? plan.settings.minExtraStopSaving : 1, expectedPriceChangePct: regTrend ? regTrend.pct : null });
          // Another brand or variant than the planned line is named, so the switch is visible.
          var swapTo = [];
          if (U.key(opp.brand) !== U.key(line.offer.brand)) swapTo.push(opp.brand || '(brand not recorded)');
          if (opp.variant && U.key(opp.variant) !== U.key(line.offer.variant)) swapTo.push(opp.variant);
          if (bv.recommend) tips.push({ type: 'bulk', itemId: r.id, saving: bv.net, title: 'Stock up on ' + r.name, text: UNITS.fmtBase(opp.pack.qty, opp.pack.base) + (swapTo.length ? ' ' + swapTo.join(' ') : '') +
            ' at ' + sellerName(sellersById, opp.sellerId) + ' (' + opp.status.label + '): ' + bv.text });
        }
      }
      // Buy now or wait: a genuine deal ending within two days, or today's price clearly above the usual one with some stock at home.
      if (line && r.product.id) {
        var atHome = INV.duplicateCheck(r.product, inventory, ctx);
        var paidUnit = line.unitBase === line.offer.pack.base && line.unitCost !== null && line.unitCost !== undefined ? line.unitCost : line.offer.unitPrice;
        if (atHome.level === 'some' && ctx.tripEvery === undefined) {
          // Usual days between shopping trips: median gap between the trip dates of the last 4 months (a week until 4 trips are recorded).
          var tripDays = {}, gaps = [];
          alive(s.purchases).forEach(function (p) { var age = p.date && p.type !== 'avoided' ? U.daysBetween(p.date, now) : -1; if (age >= 0 && age <= 120) tripDays[U.isoDate(p.date)] = 1; });
          Object.keys(tripDays).sort().forEach(function (d, i, a) { if (i) gaps.push(U.daysBetween(a[i - 1], d)); });
          ctx.tripEvery = gaps.length >= 3 ? U.median(gaps) : 7;
        }
        var timing = P.purchaseTiming({ now: now, offer: line.offer, verdict: line.promoVerdict, records: recs0, stockLevel: atHome.level, coverageDays: atHome.coverageDays, tripEvery: ctx.tripEvery, paidUnit: paidUnit });
        // Out-of-season produce already gets the season tip (with its price against the usual one).
        if (timing && timing.advice === 'wait' && r.product.category === 'produce' && CAT.inSeason(r.name, month) === false) timing = null;
        var shopName = sellerName(sellersById, line.offer.sellerId);
        if (timing && timing.advice === 'buy-now') {
          tips.push({ type: 'timing', itemId: r.id, saving: Math.max(0, (timing.usualUnit - timing.unitPrice) * line.bought),
            title: 'Genuine deal ends ' + (timing.daysLeft === 0 ? 'today' : P.dayLabel(timing.endDate)) + ': ' + r.name,
            text: Math.round(timing.pct * 100) + '% below what you usually pay, at ' + shopName + ' — buy it on this trip rather than later.' });
        } else if (timing && timing.advice === 'wait') {
          tips.push({ type: 'timing', itemId: r.id, saving: Math.max(0, (timing.unitPrice - timing.usualUnit) * line.bought),
            title: 'Price above usual: ' + r.name,
            text: UNITS.unitPriceLabels(timing.unitPrice, timing.base)[0] + ' at ' + shopName + ', usually ' + UNITS.unitPriceLabels(timing.usualUnit, timing.base)[0] + ' there (+' + Math.round(timing.pct * 100) + '%). ' +
              'You have ' + (atHome.estimated ? '≈ ' : '') + UNITS.fmtBase(atHome.stock.qty, atHome.stock.base) + ' at home' + (atHome.estimated ? ' (estimated)' : '') +
              ', about ' + Math.round(atHome.coverageDays) + ' days of use — wait for a later trip if you can.' });
        }
      }
      if (r.product.id && !r.item.fromStock) { // fromStock: the household already cut this item for what is at home
        // Usable stock only (expired lots never count), estimated from the rate of use since it was last counted.
        var dup = INV.duplicateCheck(r.product, inventory, ctx);
        if (dup.level === 'plenty') {
          var measure = dup.stock.base === 'kg' || dup.stock.base === 'l';
          var have = dup.estimated ? '≈ ' + UNITS.fmtBase(U.round(dup.stock.qty, measure ? 2 : 1), dup.stock.base) + ' (estimated)' : UNITS.fmtBase(dup.stock.qty, dup.stock.base);
          var useDays = dup.coverageDays ? ' — about ' + Math.round(dup.coverageDays) + ' days of use.' : '.';
          var itemBase = UNITS.toBase(1, r.item.unit), n = r.need;
          // The need against the stock in one unit: the same base (3 cans of 800 g = 2.4 kg against kilograms at home), or
          // pieces / packs on the list against the same pieces / packs at home. Otherwise they cannot be compared.
          var cmp = n && n.base === dup.stock.base ? { need: n.qty, stock: dup.stock.qty }
            : n && n.count && dup.stock.base === itemBase.base && (itemBase.base === 'unit' || itemBase.base === 'pack') ? { need: n.count, stock: dup.stock.qty, counts: true } : null;
          if (cmp && cmp.stock >= cmp.need - 1e-9) {
            tips.push({ type: 'stock', itemId: r.id, saving: line ? line.cost : 0, action: { kind: 'remove' }, title: 'Already at home: ' + r.name, text: 'You have ' + have + useDays });
          } else if (cmp) {
            // Stock covers part of the quantity: buy the rest, in the item's own unit (whole pieces or packs, 0.25 kg / L when
            // weighed). Only the part at home counts as avoided — and only with a priced line; never the whole line.
            var restQty, restNeed;
            if (n.count) {
              var per = n.qty / n.count;
              var restCount = Math.ceil((cmp.counts ? cmp.need - cmp.stock : (cmp.need - cmp.stock) / per) - 1e-6);
              restQty = U.round(restCount / itemBase.qty, 3); restNeed = { qty: restCount * per, base: n.base, count: restCount };
            } else {
              var step = measure ? 0.25 : 1;
              var rest = Math.ceil((cmp.need - cmp.stock) / step - 1e-6) * step;
              restQty = U.round(rest / itemBase.qty, 3); restNeed = { qty: rest, base: n.base, count: null };
            }
            var restCost = line ? OPT.costFor(restNeed, line.offer) : null;
            var cut = line && restCost ? line.cost - restCost.cost : 0;
            // Unpriced: the cut is offered with no saving. Priced: only when buying the rest costs less.
            if (restQty > 0 && restQty < (U.num(r.item.qty, 1) || 1) - 1e-9 && (!line || cut > 0.05)) {
              tips.push({ type: 'stock', itemId: r.id, saving: cut > 0.05 ? cut : 0, action: { kind: 'reduce', qty: restQty, unit: r.item.unit }, title: 'Partly at home: ' + r.name,
                text: 'You have ' + have + useDays + ' Buy ' + UNITS.fmtQty(restQty, r.item.unit) + ' instead of ' + UNITS.fmtQty(r.item.qty, r.item.unit) + '.' });
            }
          } else {
            // Not comparable (kilograms at home, packs of unknown size on the list…): said, never skipped or counted.
            tips.push({ type: 'stock', itemId: r.id, saving: 0, title: 'At home: ' + r.name, text: 'You have ' + have + useDays + ' Check how much is still needed.' });
          }
        }
      }
      if (r.product.category === 'produce' && CAT.inSeason(r.name, month) === false) {
        // The household's own prices come first: no "dearer now" when its current price is not above what it usually pays,
        // and in-season alternatives that have a current price are named with it.
        var isFruit = CAT.isFruit(CAT.seasonKey(r.name)); // the same fruit list as the Home season chips
        var own = line && line.offer.status && line.offer.status.current && !line.offer.derived ? line.offer : null;
        var usual = own && r.product.id ? medianUnitPrice(s, r.product, own.pack.base, now) : null;
        // Within half a percent of the usual price (said as 0%) is not "above" it.
        if (!(own && usual && Math.round((own.unitPrice / usual - 1) * 100) <= 0)) {
          ctx.season = ctx.season || seasonal(s, now);
          var seas = ctx.season.filter(function (x) { return x.fruit === isFruit; });
          var pricedAlts = seas.filter(function (x) { return x.unitPrice !== null; }).slice(0, 3).map(function (x) { return x.label + ' ' + UNITS.unitPriceLabels(x.unitPrice, x.base)[0]; });
          var alts = pricedAlts.length ? pricedAlts.join(', ') : seas.slice(0, 4).map(function (x) { return x.label; }).join(', ');
          var why = own && usual ? 'Your price ' + UNITS.unitPriceLabels(own.unitPrice, own.pack.base)[0] + ' is ' + Math.round((own.unitPrice / usual - 1) * 100) + '% above what you usually pay (' + UNITS.unitPriceLabels(usual, own.pack.base)[0] + ') — buy only what you need.'
            : 'Usually dearer and less tasty now — buy only what you need.';
          tips.push({ type: 'season', itemId: r.id, saving: 0, title: 'Out of season: ' + r.name, text: why + (alts ? (pricedAlts.length ? ' In season, with your current prices: ' : ' In season instead: ') + alts + '.' : '') });
        }
      }
    });
    // Items with no recorded price at all: the shop usually cheapest for their category, learned from the household's
    // own comparable prices — a place to look, never a price.
    var noPrice = rows.filter(function (r) { return !r.offersAll.length; });
    if (noPrice.length) {
      var noPriceByCat = U.groupBy(noPrice, function (r) { return r.product.category || 'other'; });
      // Only the categories of these items are ranked (each product's offers go through its own preferences).
      var catProducts = alive(s.products).filter(function (p) { return noPriceByCat[p.category || 'other']; });
      var shopStats = P.sellerCategoryStats(catProducts, pricesByProduct(s), { now: now, accept: function (p, offers) { return PREF.rankOffers(p, offers).accepted.map(function (x) { return x.offer; }); } });
      Object.keys(noPriceByCat).forEach(function (cat) {
        var top = P.usuallyCheapest(shopStats, cat), shop = top ? sellersById[top.sellerId] : null;
        if (!shop || shop.disabled) return;
        // Never point an item to a shop its own rules exclude ("never buy it at", "only buy it at" another shop).
        var its = noPriceByCat[cat].filter(function (r) { var pr = PREF.prefOf(r.product); return pr.excludedSellers.indexOf(shop.id) === -1 && !(pr.sellerOnly && pr.preferredSeller !== shop.id); });
        if (!its.length) return;
        var names = its.map(function (r) { return r.name; });
        tips.push({ type: 'where', itemId: its[0].id, saving: 0, action: { kind: 'price' }, title: 'Usually cheapest for ' + CAT.category(cat).label + ': ' + shop.name,
          text: 'Cheapest for ' + top.wins + ' of the ' + top.products + ' products you priced there and at other shops. No price yet for ' + names.slice(0, 3).join(', ') +
            (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '') + ' — check it there.' });
      });
    }
    var onList = {};
    items.forEach(function (i) { if (i.productId) onList[i.productId] = true; });
    INV.lowStock(alive(s.products), inventory, ctx).forEach(function (low) {
      if (onList[low.product.id]) return;
      var rq = restockFor(s, low);
      tips.push({ type: 'restock', productId: low.product.id, saving: 0, action: { kind: 'add', qty: rq ? rq.qty : null, unit: rq ? rq.unit : null }, title: 'Running low: ' + low.product.name,
        text: (low.coverageDays !== null ? 'About ' + Math.max(0, Math.round(low.coverageDays)) + ' days left' + (low.estimated ? ' (estimated)' : '') + '.' : 'At or below your reorder level.') +
          (rq ? ' Buy about ' + rq.label + ' for the next week.' : '') });
    });
    var order = { stock: 0, swap: 1, brand: 1, seller: 1, bulk: 2, promo: 3, timing: 3, restock: 4, season: 5, where: 6 };
    tips.sort(function (a, b) { return (b.saving || 0) - (a.saving || 0) || order[a.type] - order[b.type]; });

    // Only the budget and Pluxee left are needed: no stock valuation, and the bulk tips' figures when already computed.
    var month0 = ctx.month1 || BUD.monthSummary({ now: now, household: hh, purchases: alive(s.purchases), events: alive(s.events), inventory: inventory, stock: false });
    var pluxeeUse = Math.min(pluxeeEligible, month0.pluxee.remaining);
    return Object.assign(plan, {
      listId: listId, items: items, doneItems: all.filter(function (i) { return i.done; }), rows: rowById, tips: tips,
      pluxee: { eligible: pluxeeEligible, remaining: month0.pluxee.remaining, suggested: pluxeeUse },
      cashEstimate: Math.max(0, plan.total - plan.transport.cost - pluxeeUse),
      confidence: { score: lineCount ? weightSum / lineCount : 0, kinds: kinds, priced: lineCount, total: items.length },
      budgetLeft: month0.remaining
    });
  }

  function sellerName(sellersById, id) { var s = sellersById[id]; return s ? s.name : 'another shop'; }

  /** Everything the item sheet needs about one product. */
  function productInsight(s, productId, item, now) {
    now = now || new Date();
    var product = byId(s.products)[productId];
    if (!product) return null;
    var sellersById = byId(s.sellers);
    var offers = offersFor(s, product, now);
    var ov = overridesFor(item, product);
    var need = item ? OPT.needOf(item, product, offers) : null;
    // Same ranking as the plan: in the unit of the item's need, brands already bought for the product count as vetted, and
    // a price the plan cannot use (older than 6 months, at a shop hidden from plans) is not the best while another is.
    var prefOpts = { need: need, bought: PREF.boughtBrandIndex(alive(s.purchases))[productId] || [], sellersById: sellersById };
    var ranked = PREF.rankOffers(product, offers, ov, prefOpts);
    var records = (pricesByProduct(s)[productId] || []).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    var ctx = ctxFor(s, now);
    var stock = INV.stockOf(productId, alive(s.inventory));
    var rate = INV.consumptionRate(product, ctx);
    return {
      product: product, pref: ranked.pref, base: ranked.base, limitBase: ranked.limitBase, need: need,
      accepted: ranked.accepted.map(function (r) { return decorate(r, sellersById, need, s, product, offers, now); }),
      // Excluded by the rules, then acceptable offers in another unit (never ranked against the others: "set its pack size").
      rejected: ranked.rejected.concat(ranked.other).map(function (r) { return decorate(r, sellersById, need, s, product, offers, now); }),
      otherUnit: ranked.other.length,
      best: ranked.best ? decorate(ranked.best, sellersById, need, s, product, offers, now) : null,
      substitution: PREF.recommendSubstitution(product, offers, need, ov, prefOpts),
      stock: stock, rate: rate, coverageDays: INV.coverageDays(stock.qty, rate.perDay),
      records: records.map(function (r) { return { rec: r, status: P.status(r, now, product.category), unit: P.unitPrices(r, now), seller: sellersById[r.sellerId] }; }),
      trend: P.priceTrend(records, now)
    };
  }
  function decorate(row, sellersById, need, s, product, offers, now) {
    // A price per pack read as the product's usual pack is costed as the plan costs it.
    var c = need ? OPT.costFor(need, row.offer, OPT.usualPack(product)) : null;
    // The whole need (as the plan passes it), so washes / uses / counts become packs in the offer's own terms.
    var verdict = row.offer.promo ? P.evaluatePromotion(row.offer, { now: now, records: pricesByProduct(s)[product.id] || [], need: need, otherOffers: offers, category: product.category }) : null;
    return { offer: row.offer, role: row.role, reasons: row.reasons, price: row.price, seller: sellersById[row.offer.sellerId], cost: c, promoVerdict: verdict };
  }

  // ---- home helpers (stock, restock quantities, seasonal produce)
  /** How much to add for a low product: next week's use + a margin, rounded to the latest pack size / preferred quantity. */
  function restockFor(s, low) {
    var p = low.product;
    var recs = (pricesByProduct(s)[p.id] || []).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0); });
    var pack = recs[0] ? Object.assign({ loose: !!recs[0].loose }, P.packOf(recs[0])) : null;
    // The usual quantity (Preferences) with its unit, in the stock's unit: 250 g is 0.25 kg, 2 packs (or pieces) are two of
    // the latest pack. Left out when it cannot be measured that way (never 250 g read as 250 kg).
    var usual = PREF.defaultQty(p), stockBase = (low.stock && low.stock.base) || (pack && pack.base) || null, preferred = null;
    if (usual) {
      var ub = UNITS.toBase(usual.qty, usual.unit);
      if ((ub.base === 'pack' || ub.base === 'unit') && pack && pack.base !== ub.base && pack.base !== 'pack' && !pack.loose) ub = { qty: ub.qty * pack.qty, base: pack.base };
      if (ub.base === stockBase && ub.qty > 0) preferred = ub.qty;
    }
    var q = INV.suggestRestock(p, low.stock, low.perDay, { pack: pack, preferredQty: preferred, horizonDays: 7 });
    if (!q) return null;
    return { qty: q.qty, unit: q.base, base: q.base, label: UNITS.fmtBase(q.qty, q.base) };
  }
  /** The household's own 6-month median regular unit price (null with fewer than 2 observations). */
  function medianUnitPrice(s, product, base, now) {
    var h = P.history(pricesByProduct(s)[product.id] || [], { now: now, days: 180, base: base });
    return h.length >= 2 ? U.median(h.map(function (x) { return x.unitPrice; })) : null;
  }
  /** In-season produce with the household's current prices, cheapest first (and what is worth freezing or preserving). */
  function seasonal(s, now) {
    var hh = s.household || {};
    return MEALS.seasonalOptions(alive(s.products), {
      month: now.getMonth() + 1, freezer: !(hh.storage && hh.storage.freezer === false),
      priceOf: function (p) { var pr = priceOfProduct(s, p, now); return pr && pr.offer && pr.offer.derived ? null : pr; },
      medianOf: function (p, base) { return medianUnitPrice(s, p, base, now); }
    });
  }

  /** Home screen: one stock row per product and place (estimated remaining, earliest best-before), what to use soon and
      what has expired, low stock with how much to buy, stock value, seasonal produce with the household's prices. */
  function homeInsights(s, now) {
    now = now || new Date();
    var products = byId(s.products);
    var inventory = alive(s.inventory);
    var ctx = ctxFor(s, now);
    var entries = [], seen = {};
    inventory.forEach(function (e) {
      var p = products[e.productId] || { id: e.productId, name: e.name || 'Item', category: 'other' };
      var base = UNITS.toBase(1, e.unit).base;
      if (seen[p.id + '|' + base]) return;
      seen[p.id + '|' + base] = true;
      var oh = INV.onHand(p, inventory, ctx, base);
      var cov = INV.coverageDays(oh.qty, oh.perDay), byLoc = {};
      oh.lots.forEach(function (l) {
        var loc = l.entry.location || CAT.category(p.category).storage;
        var g = byLoc[loc];
        if (!g) { g = byLoc[loc] = { product: p, location: loc, base: base, lots: [], qtyBase: 0, expiredBase: 0, estimated: false, coverageDays: cov, daysToExpiry: null, entry: null, lastEntry: null }; entries.push(g); }
        g.lots.push(l);
        if (l.expired) { g.expiredBase += l.qty; return; }
        g.qtyBase += l.qty;
        if (l.estimated) g.estimated = true;
        if (l.qty > 1e-9 && l.daysLeft !== null && (g.daysToExpiry === null || l.daysLeft < g.daysToExpiry)) g.daysToExpiry = l.daysLeft;
      });
    });
    entries = entries.filter(function (g) { return g.qtyBase > 1e-9 || g.expiredBase > 1e-9; });
    entries.forEach(function (g) {
      // '-' takes from the lot to use first (earliest best-before), '+' adds to the newest usable lot.
      var usable = g.lots.filter(function (l) { return !l.expired && l.qty > 1e-9; });
      var first = usable.slice().sort(function (a, b) { return (a.daysLeft === null ? 1e9 : a.daysLeft) - (b.daysLeft === null ? 1e9 : b.daysLeft); })[0];
      var newest = (usable.length ? usable : g.lots).slice().sort(function (a, b) { return String(INV.asOf(b.entry) || '').localeCompare(String(INV.asOf(a.entry) || '')); })[0];
      g.entry = (first || g.lots[0]).entry;
      g.lastEntry = newest.entry;
    });
    var soon = INV.expiringSoon(inventory, now, 4, ctx).map(function (x) { return Object.assign(x, { product: products[x.entry.productId] }); });
    return {
      entries: entries,
      byLocation: U.groupBy(entries, function (x) { return x.location; }),
      expiring: soon.filter(function (x) { return !x.expired; }),
      expired: soon.filter(function (x) { return x.expired; }),
      low: INV.lowStock(alive(s.products), inventory, ctx).map(function (low) { return Object.assign(low, { restock: restockFor(s, low) }); }),
      stockValue: INV.stockValue(inventory, ctx),
      season: seasonal(s, now)
    };
  }

  /** Meal-planning context: usable stock only (expired lots never count; the rest is estimated from the rate of use),
      products expiring soon (not already expired), recipes the household said are not for them. */
  function mealCtx(s, now, opts) {
    var hh = s.household || {};
    var inventory = alive(s.inventory), ctx = ctxFor(s, now), memo = {};
    return {
      products: alive(s.products), inventory: inventory, now: now, people: U.num(hh.adults, 2) || 2, month: now.getMonth() + 1,
      mealsPerDay: U.num(hh.mealsPerDay, 1) || 1, days: 7, previous: (opts && opts.previous) || [],
      excludedRecipeIds: (hh.food && hh.food.excludedRecipes) || [],
      expiringProductIds: INV.expiringSoon(inventory, now, 4, ctx).filter(function (x) { return !x.expired; }).map(function (x) { return x.entry.productId; }),
      stockOf: function (p, base) { var k = p.id + '|' + base; if (memo[k] === undefined) memo[k] = INV.onHand(p, inventory, ctx, base).qty; return memo[k]; },
      priceOf: function (p) { return priceOfProduct(s, p, now); }
    };
  }
  function mealPlan(s, opts) {
    opts = opts || {};
    return MEALS.weeklyPlan(alive(s.recipes), mealCtx(s, opts.now || new Date(), opts));
  }
  /** What a stored plan's slots still need, against the stock at home now: after the trip, nothing is added twice. */
  function mealNeeds(s, slots, opts) {
    opts = opts || {};
    return MEALS.needsFor(slots, alive(s.recipes), mealCtx(s, opts.now || new Date(), opts));
  }

  /** Monthly cat costs from recorded prices. A household ration (Settings > Cats) is applied ONCE per food type, to the
      product in use (latest purchase, else latest stock, else the cheapest acceptable); the others show what switching
      would cost. A product's own "uses per week" counts for that product (treats, litter in litres, pouches).
      Products whose prices were all excluded by the household's rules say why (never "no price"). */
  function catCosts(s, now) {
    now = now || new Date();
    var hh = s.household || {};
    var pets = hh.pets || {};
    var cats = U.num(pets.cats, 2) || 0;
    var ctx = ctxFor(s, now);
    var ORDER = { dry: 0, wet: 1, litter: 2, treats: 3, hygiene: 4 };
    function dailyCost(pr, perDay, base) {
      if (!pr || !(perDay > 0) || !base) return null;
      if (pr.base === base) return pr.unitPrice * perDay;
      var o = pr.offer; // pouches: price per serving when the pack's servings are recorded
      if (o && o.uses && o.uses.base === 'use' && (base === 'unit' || base === 'use')) return o.perUse * perDay;
      return null;
    }
    var rows = alive(s.products).filter(function (p) { return p.category === 'cat'; }).map(function (p) {
      var pr = priceOfProduct(s, p, now), excluded = null;
      if (!pr) {
        // Ranked as priceOfProduct ranks it (brands already bought count as vetted); said in the preferences' own words.
        var rk = PREF.rankOffers(p, offersFor(s, p, now), null, { bought: boughtByProduct(s)[p.id] || [] });
        if (PREF.exclusionReason(rk)) {
          excluded = [];
          rk.rejected.forEach(function (x) { x.reasons.forEach(function (why) { var t = PREF.reasonText(why); if (t && excluded.indexOf(t) === -1) excluded.push(t); }); });
        }
      }
      var own = U.num(p.consumptionPerDay) > 0 ? U.num(p.consumptionPerDay) : U.num(p.consumptionPerWeek) > 0 ? U.num(p.consumptionPerWeek) / 7 : null;
      return { product: p, subtype: p.subtype || '', price: pr, essential: CAT.isEssential(p), excluded: excluded, ownRate: own,
        perServing: pr && pr.offer && pr.offer.uses && pr.offer.uses.base === 'use' ? pr.offer.perUse : null,
        perDay: null, rationBase: null, daily: null, monthly: null, ifSwitched: null, perCatDay: null, inUse: false };
    });
    var cats0 = cats > 0 ? cats : 0;
    var rations = {
      dry: U.num(pets.dryGramsPerCatPerDay) > 0 && cats0 ? [{ perDay: cats0 * U.num(pets.dryGramsPerCatPerDay) / 1000, base: 'kg' }] : [],
      wet: [].concat(U.num(pets.wetGramsPerCatPerDay) > 0 && cats0 ? [{ perDay: cats0 * U.num(pets.wetGramsPerCatPerDay) / 1000, base: 'kg' }] : [],
        U.num(pets.wetPouchesPerCatPerDay) > 0 && cats0 ? [{ perDay: cats0 * U.num(pets.wetPouchesPerCatPerDay), base: 'unit' }] : []),
      litter: [].concat(U.num(pets.litterKgPerWeek) > 0 ? [{ perDay: U.num(pets.litterKgPerWeek) / 7, base: 'kg' }] : [],
        U.num(pets.litterLitresPerWeek) > 0 ? [{ perDay: U.num(pets.litterLitresPerWeek) / 7, base: 'l' }] : [])
    };
    rows.forEach(function (r) {
      if (!r.ownRate) return;
      var b = INV.stockOf(r.product.id, ctx.inventory).base || (r.price && r.price.base) || null;
      r.perDay = r.ownRate; r.rationBase = b; r.daily = dailyCost(r.price, r.ownRate, b); r.inUse = true;
      r.monthly = r.daily !== null ? r.daily * 30.4 : null;
    });
    Object.keys(rations).forEach(function (st) {
      var opts = rations[st];
      var group = rows.filter(function (r) { return r.subtype === st && !r.ownRate; });
      if (!opts.length || !group.length) return;
      group.forEach(function (r) {
        for (var i = 0; i < opts.length; i++) {
          var d = dailyCost(r.price, opts[i].perDay, opts[i].base);
          if (d !== null) { r.perDay = opts[i].perDay; r.rationBase = opts[i].base; r.daily = d; return; }
        }
        r.perDay = opts[0].perDay; r.rationBase = opts[0].base;
      });
      var inUse = INV.catProductInUse(st, ctx);
      var chosen = inUse ? group.filter(function (r) { return r.product.id === inUse.id; })[0] || null : null;
      var ownInUse = inUse && rows.some(function (r) { return r.product.id === inUse.id && r.ownRate; });
      if (!chosen && !ownInUse && !rows.some(function (r) { return r.subtype === st && r.ownRate; })) {
        chosen = group.filter(function (r) { return r.daily !== null; }).sort(function (a, b) { return a.daily - b.daily; })[0] || null;
      }
      group.forEach(function (r) {
        var m = r.daily !== null ? r.daily * 30.4 : null;
        if (r === chosen) { r.inUse = true; r.monthly = m; } else r.ifSwitched = m;
      });
    });
    rows.forEach(function (r) { if (r.daily !== null && cats0 && r.essential && r.subtype !== 'litter' && r.subtype !== 'hygiene') r.perCatDay = r.daily / cats0; });
    rows.sort(function (a, b) {
      var oa = ORDER[a.subtype] !== undefined ? ORDER[a.subtype] : 5, ob = ORDER[b.subtype] !== undefined ? ORDER[b.subtype] : 5;
      return oa - ob || (b.inUse ? 1 : 0) - (a.inUse ? 1 : 0) || String(a.product.name).localeCompare(String(b.product.name));
    });
    return {
      rows: rows, cats: cats,
      essentialMonthly: U.sum(rows.filter(function (r) { return r.essential && r.monthly; }), function (r) { return r.monthly; }),
      treatsMonthly: U.sum(rows.filter(function (r) { return !r.essential && r.monthly; }), function (r) { return r.monthly; }),
      missingRations: !U.num(pets.dryGramsPerCatPerDay)
    };
  }

  function budgetSummary(s, now) {
    now = now || new Date();
    // Products too, so stock is valued like on Home (each product's rate of use, the cats' rations).
    var sum = BUD.monthSummary({ now: now, household: s.household, purchases: alive(s.purchases), events: alive(s.events), inventory: alive(s.inventory), products: alive(s.products), snapshots: s.snapshots });
    sum.history = BUD.monthHistory(alive(s.purchases), now, { household: s.household, events: alive(s.events), snapshots: s.snapshots });
    sum.movers = BUD.priceMovers(alive(s.products), pricesByProduct(s), now, 5);
    return sum;
  }

  var api = {
    alive: alive, byId: byId, pricesByProduct: pricesByProduct, convenientId: convenientId, offersFor: offersFor, matchProduct: matchProduct, overridesFor: overridesFor,
    priceOfProduct: priceOfProduct, checkAdd: checkAdd, planList: planList, productInsight: productInsight, homeInsights: homeInsights,
    mealPlan: mealPlan, mealNeeds: mealNeeds, catCosts: catCosts, budgetSummary: budgetSummary
  };
  TS.engine = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
