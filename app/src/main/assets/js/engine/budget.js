/* TuniSmart engine — budget, spending, shopping trips and savings.
   Purchase: { id, date, sellerId, tripId, lines:[line], total, payments:{ cash, pluxee, card }, transport:{ cost, extra } }
   Line: { productId, name, category, qtyBase, base, packs, cost, unitPrice, brand,
           promo (a promotion the plan judged genuine), onPromo (bought under any running promotion), bulk, substituted,
           priceConfirmed (price paid per unit confirmed), amountChecked (amount from the receipt, not the plan's price),
           stocked (added to stock), priceRecordId, sellerId, reducedOn (the item had been cut for stock at home that day),
           saving:{ amount, kind:'measured'|'estimated', reason } }
   Each purchase line carries at most ONE saving with ONE reason, so a saving is never counted twice.
   Stock adjustments (events { type:'stock-adjust', value: signed DT, date }) are stock that arrived or left without a purchase. */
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

  var REASONS = {
    'cheaper-shop': 'Cheaper shops', substitution: 'Brand swaps', promotion: 'Genuine promotions', bulk: 'Bulk buying',
    avoided: 'Avoided duplicate purchases', meals: 'Meal planning', waste: 'Less food waste', route: 'Better routes'
  };
  var FRESH = { produce: 1, meat: 1, poultry: 1, fish: 1 };
  var DEFAULT_BASELINE = 750; // the household's starting monthly budget, kept as the baseline when the budget changes
  var GUARD = 0.2;            // a unit price more than 20% away from the plan's, quantity left as planned: not a confirmed price
  var LOOSE_GUARD = 0.02;     // the same for a loose item (weighed): its weight nearly always differs from the planned one
  var AVOID_DAYS = 14;       // a skip followed within 14 days by a purchase of the same product only postponed it
  var MIN_TRIPS = 3;          // a month with fewer recorded trips is taken as partly recorded

  function r3(n) { return U.round(n, 3); }
  function isNum(v) { return v !== null && v !== undefined && v !== '' && isFinite(Number(v)); }
  function inMonth(date, key) { return U.monthKey(date) === key; }
  function nextMonth(key) { var p = String(key).split('-'); return U.monthKey(new Date(Number(p[0]), Number(p[1]), 1)); }
  /** Amount the household did not check against a receipt (the plan's price). Older lines only carry priceConfirmed. */
  function isUnchecked(l) { return !!l && (l.amountChecked === false || (l.amountChecked === undefined && l.priceConfirmed === false)); }

  /** Saving of one purchase line against the convenient (baseline) shop. Returns null if nothing can be shown honestly.
      ctx.sizeAssumed: the plan read a price "per pack" of unknown size as the product's usual pack. */
  function lineSaving(line, ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var baselineId = ctx.baselineSellerId;
    if (!baselineId || !(U.num(line.qtyBase, 0) > 0) || !(U.num(line.cost, 0) > 0)) return null;
    // Packs of unknown size (a price "per pack"): two shops' packs may not hold the same amount, so, like the plan, no
    // saving is claimed — unless the plan read both as the product's usual pack, and then only as an estimate.
    var unsized = line.base === 'pack';
    if (unsized && !ctx.sizeAssumed) return null;
    var paidUnit = line.cost / line.qtyBase;
    var offers = P.latestOffers((ctx.records || []).filter(function (r) { return r.sellerId === baselineId; }), now, ctx.category)
      .filter(function (o) { return o.pack.base === line.base && o.id !== line.priceRecordId; });
    var sameBrand = offers.filter(function (o) { return U.key(o.brand) === U.key(line.brand); });
    var pool = sameBrand.length ? sameBrand : offers;
    // Reference = regular (non-promotional) price at the baseline shop.
    var ref = pool.filter(function (o) { return !o.promo; }).sort(function (a, b) { return a.unitPrice - b.unitPrice; })[0];
    var refUnit = ref ? ref.unitPrice : null;
    if (!ref && (line.onPromo || line.promo) && line.sellerId === baselineId) {
      var h = P.history(ctx.records || [], { now: now, brand: line.brand || '', base: line.base });
      refUnit = h.length >= 2 ? U.median(h.map(function (x) { return x.unitPrice; })) : null;
    }
    if (refUnit === null) return null;
    var amount = (refUnit - paidUnit) * line.qtyBase;
    if (!(amount > 0.0005)) return null;
    var reason = line.promo ? 'promotion' : line.bulk ? 'bulk' : line.substituted ? 'substitution' : line.sellerId !== baselineId ? 'cheaper-shop' : null;
    if (!reason) return null;
    // Measured needs a confirmed price paid and a current reference seen in the shop, on a receipt or — design D9 — published by
    // the shop itself as its current official price (not an indicative one). A reference that does not come straight from its
    // latest record (offer.derived: a promotion that ended, a tag's "was" price, an older record, a card price not confirmed)
    // was not seen as it is now: the saving stays an estimate.
    var refKind = ref && ref.status ? ref.status.kind : null;
    var refOfficial = refKind === 'official' && !(ref.rec && ref.rec.indicative);
    var refMeasured = !!(ref && !ref.derived && ref.status && ref.status.current !== false && (refKind === 'verified' || refKind === 'receipt' || refOfficial));
    return { amount: U.round(amount, 3), kind: line.priceConfirmed && refMeasured && !unsized ? 'measured' : 'estimated', reason: reason, refUnitPrice: refUnit, refSellerId: baselineId };
  }

  // ---------------------------------------------------------------- shopping trips
  /** What the Finish-trip form asks for on a plan line: the planned quantity (kg / L for loose items, else packs) and
      amount. qty × per = quantity in base units. */
  function draftLine(l) {
    var o = l.offer, loose = !!o.loose;
    var qty = U.round(loose ? U.num(l.bought, 0) : U.num(l.packs, 1), 3);
    var cost = r3(U.num(l.cost, 0));
    return { itemId: l.itemId, name: l.name, qty: qty, per: loose ? 1 : o.pack.qty, base: o.pack.base, unit: loose ? o.pack.base : 'pack',
      loose: loose, counted: !loose, cost: cost, unitCost: qty > 0 ? cost / qty : null, planLine: l };
  }

  /** Same for an item without a planned price ("Other items"): its list quantity, counted in packs or units when it is
      counted (pieces on the list are shown as units even when, with no sized price, they are recorded as packs). The
      amount starts empty. */
  function draftOther(item, need) {
    var q = U.num(item && item.qty, 1) || 1;
    var n = need || { qty: q, base: 'pack', count: q };
    var pieces = !!item && UNITS.toBase(1, item.unit).base === 'unit';
    var d;
    if (n.base === 'wash' || n.base === 'use') d = { qty: U.num(n.count, q) || q, per: 1, base: 'pack', unit: 'pack', counted: true };
    else if (U.num(n.count, 0) > 0) d = { qty: U.num(n.count), per: U.num(n.qty, 0) / U.num(n.count) || 1, base: n.base, unit: n.base === 'unit' || (n.base === 'pack' && pieces) ? 'unit' : 'pack', counted: true };
    else d = { qty: U.num(n.qty, q), per: 1, base: n.base || 'pack', unit: n.base || 'pack', counted: false };
    d.qty = U.round(d.qty, 3);
    d.itemId = item ? item.id : null; d.name = item ? item.name : ''; d.loose = false; d.cost = null; d.unitCost = null;
    return d;
  }

  /** The Finish-trip form: the lines to record (the ticked ones, or all of them when nothing was ticked) with their planned
      quantity and amount, and how much of each shop's food could go on Pluxee from what is left this month. */
  function tripDraft(plan) {
    plan = plan || {};
    var rows = plan.rows || {};
    var anyDone = (plan.items || []).some(function (i) { return i.done; });
    function picked(id) { var r = rows[id]; return !anyDone || !!(r && r.item && r.item.done); }
    var pluxLeft = Math.max(0, U.num(plan.pluxee && plan.pluxee.remaining, 0));
    var stops = [];
    (plan.stops || []).forEach(function (st) {
      var lines = (st.lines || []).filter(function (l) { return picked(l.itemId); });
      if (!lines.length) return;
      var eligible = U.sum(lines.filter(function (l) { return l.pluxee; }), function (l) { return l.cost; });
      var plux = st.seller && st.seller.pluxee ? Math.min(pluxLeft, eligible) : 0;
      pluxLeft -= plux;
      stops.push({ sellerId: st.sellerId, seller: st.seller || null, pluxee: r3(plux), lines: lines.map(draftLine) });
    });
    var others = (plan.unpriced || []).concat(plan.uncovered || []).filter(function (id) { return rows[id] && rows[id].item && picked(id); })
      .map(function (id) { var d = draftOther(rows[id].item, rows[id].need); d.itemId = id; d.need = rows[id].need; return d; });
    return { anyDone: anyDone, stops: stops, others: others };
  }

  function regularPackPrice(offer) { return U.num(offer.regularPackPrice, null) || U.num(offer.rec && offer.rec.price, offer.effPackPrice); }
  /** Cost of `packs` packs of an offer under its promotion rules (as the optimiser prices them). */
  function dealCost(offer, packs) {
    var regular = regularPackPrice(offer);
    var min = Math.max(1, U.num(offer.minPacks, 1));
    var groups = Math.floor(packs / min + 1e-9);
    return groups * min * U.num(offer.effPackPrice, 0) + (packs - groups * min) * regular;
  }
  /** Packs an amount buys under the offer's promotion rules: the most whole packs it covers, the rest at the regular price. */
  function dealPacks(offer, amount) {
    var eff = U.num(offer.effPackPrice, 0), regular = regularPackPrice(offer), n = 0;
    var top = eff > 0 ? Math.min(9999, Math.floor(amount / eff + 1e-9)) : 0;
    for (var k = 1; k <= top; k++) if (dealCost(offer, k) <= amount + 0.0005) n = k;
    return n + (regular > 0 ? Math.max(0, amount - dealCost(offer, n)) / regular : 0);
  }

  /** Receipt price for a confirmed line, shaped like a shelf price so plans keep comparing it with the same offers (loose per
      kg / L, packs per pack, washes and quality kept). A promotion that was running stays on the record, so the price ends
      with the offer and is never taken as a regular price. */
  function receiptRecord(line, d, offer, qty, date, product) {
    var loose = offer ? !!offer.loose : !d.counted && (d.base === 'kg' || d.base === 'l') && !!FRESH[product.category];
    var rec = {
      productId: line.productId, sellerId: line.sellerId, brand: line.brand || '', variant: offer ? offer.variant || '' : '', loose: loose,
      packUses: offer && offer.uses ? offer.uses.qty : null, useKind: offer && offer.uses ? offer.uses.base : null,
      quality: offer ? offer.quality : null, ingredients: offer ? offer.ingredients || '' : '', promo: null,
      date: date, source: 'receipt', note: 'From a shopping trip'
    };
    if (loose) { rec.packQty = 1; rec.packUnit = d.base; }
    else if (offer) { rec.packQty = offer.pack.qty; rec.packUnit = offer.pack.base; }
    else if (d.counted) { rec.packQty = d.per; rec.packUnit = d.base; }
    else { rec.packQty = line.qtyBase || 1; rec.packUnit = d.base; }
    var packs = loose ? line.qtyBase : (offer || d.counted) ? qty : 1;
    if (!(packs > 0)) return null;
    var promo = offer && offer.promo && offer.promo.kind ? offer.promo : null;
    if (promo && promo.kind !== 'discount' && promo.kind !== 'conditional') {
      // Multi-buy, buy X get Y, second at −%: the record keeps the regular shelf price and the deal. If the amount paid does
      // not match the deal we cannot tell which price changed, so no price is recorded.
      var expected = dealCost(offer, packs);
      if (!(expected > 0) || Math.abs(expected - line.cost) > Math.max(0.01, expected * 0.02)) return null;
      rec.price = r3(U.num(offer.rec && offer.rec.price, offer.regularPackPrice));
    } else rec.price = r3(line.cost / packs);
    if (promo) rec.promo = U.clone(promo);
    return rec.price > 0 ? rec : null;
  }

  /** One bought line from what was entered: the purchase line, its receipt price (only when confirmed) and its stock entry.
      - The amount is checked when it was typed, or when "all amounts match my receipt" is ticked and the quantity was left
        as planned. Otherwise it is the plan's price (scaled to the quantity bought when that was changed, a deal by its own
        rules), not checked — the receipt box does not confirm an amount shown for another quantity.
      - The price per unit is confirmed when the amount is checked and the quantity too: typed, or left as planned with a
        unit price within 20% of the plan's (2% for a loose item, whose weight rarely matches the plan; never for a loose
        item without a plan price). Otherwise (e.g. one bottle of two bought, amount typed) it stays unconfirmed: no receipt
        price, and the saving is the smaller of the two readings, as an estimate. */
  function purchaseLine(li, item, product, sellerId, receiptConfirmed, ctx, date, now) {
    var pl = li.planLine || null;
    var offer = pl ? pl.offer : null;
    var d = pl ? draftLine(pl) : draftOther(item, li.need);
    var qtyIn = U.num(li.qty, null);
    var qty = qtyIn !== null && qtyIn > 0 ? qtyIn : d.qty;
    var qtyEdited = Math.abs(qty - d.qty) > 1e-9;
    var typed = U.num(li.cost, null);
    var amountEdited = li.edited === true || d.cost === null || (typed !== null && Math.abs(typed - d.cost) > 0.0005);
    if (typed === null) typed = d.cost !== null ? d.cost : 0;
    // A deal (6 for 7.200, buy X get Y, 2nd at −%) costs what its own rules say for another number of packs, not its average.
    var deal = !!(offer && !d.loose && offer.promo && U.num(offer.minPacks, 1) > 1);
    var checked = amountEdited || (!!receiptConfirmed && !qtyEdited);
    var cost = r3(!checked && qtyEdited && d.unitCost !== null ? (deal ? dealCost(offer, qty) : d.unitCost * qty) : typed);
    var loose = d.loose || (!pl && !d.counted && (d.base === 'kg' || d.base === 'l') && !!FRESH[product.category]);
    var far = qty > 0 && (d.unitCost > 0 ? Math.abs(cost / qty - d.unitCost) / d.unitCost > (loose ? LOOSE_GUARD : GUARD) : loose && !qtyEdited);
    var confirmed = checked && cost > 0 && ((amountEdited && qtyEdited) || !far);
    var qtyBase = U.round(qty * d.per, 6);
    var verdict = pl && pl.promoVerdict ? pl.promoVerdict.verdict : null;
    var pref = PREF.prefOf(product);
    var line = {
      productId: product.id || null, name: item.name, category: product.category, qtyBase: qtyBase, base: d.base,
      packs: d.counted ? qty : null, cost: cost, unitPrice: qtyBase > 0 ? cost / qtyBase : null, brand: offer ? offer.brand : '',
      // Only a promotion the plan judged genuine (a real cut below the usual price, no waste risk) counts as a promotion
      // saving; any other running promotion keeps the raw flag (onPromo) and falls back to its other reason, if any.
      promo: !!(offer && offer.promo && verdict === 'genuine'), onPromo: !!(offer && offer.promo),
      bulk: !!li.bulk, substituted: !!(offer && pref.preferredBrand && U.key(offer.brand) !== U.key(pref.preferredBrand)),
      priceConfirmed: confirmed, amountChecked: checked, priceRecordId: offer ? offer.id : null, sellerId: sellerId
    };
    // The rest of an item cut for what was at home ("Partly at home — buy the rest"): buying it does not undo that cut.
    if (item.fromStock && item.fromStock.date) line.reducedOn = U.isoDate(item.fromStock.date);
    if (cost > 0 && ctx.convenientId) {
      var sctx = { now: now, records: (ctx.prices && ctx.prices[product.id]) || [], baselineSellerId: ctx.convenientId, category: product.category, sizeAssumed: !!(pl && pl.sizeAssumed) };
      var saving = lineSaving(line, sctx);
      if (saving && far && !confirmed && d.unitCost > 0) {
        // The quantity may not be the planned one: also read it as "the planned price, another quantity" and keep the smaller.
        var alt = lineSaving(Object.assign({}, line, { qtyBase: (deal ? dealPacks(offer, cost) : cost / d.unitCost) * d.per }), sctx);
        saving = alt && alt.amount < saving.amount ? alt : alt ? saving : null;
      }
      line.saving = saving;
    }
    var receipt = confirmed && product.id ? receiptRecord(line, d, offer, qty, date, product) : null;
    var stock = null;
    if (product.id && product.trackStock !== false && qtyBase > 0) {
      var shelf = product.shelfLifeDays || CAT.category(product.category).shelfLifeDays;
      stock = { productId: product.id, fields: { qty: qtyBase, unit: d.base, name: item.name, purchasePrice: cost / qtyBase, purchaseDate: date,
        expiry: shelf && shelf < 400 ? U.isoDate(U.addDays(date, shelf)) : null, fromTrip: true } };
      line.stocked = true;
    }
    return { line: line, receipt: receipt, stock: stock };
  }

  /** Travel for the shops actually visited, and how much more that is than going to the usual shop alone. */
  function tripTravel(sellerIds, sellersById, transport, convenientId) {
    sellersById = sellersById || {};
    var ids = (sellerIds || []).filter(function (id, i, a) { return id && a.indexOf(id) === i; });
    if (!ids.length || !OPT) return { cost: 0, extra: 0 };
    // (integration, track B) The plan's model: the route on the map when the home and the usual shop's place are known.
    var travel = OPT.travelCost ? function (x) { return OPT.travelCost(x, sellersById, transport, convenientId); } : function (x) { return OPT.transportCost(x, sellersById, transport); };
    var cost = travel(ids).cost;
    var base = convenientId && sellersById[convenientId] ? travel([convenientId]).cost : null;
    return { cost: cost, extra: base === null ? 0 : Math.max(0, cost - base) };
  }

  /** A finished trip, ready to store: one purchase per shop (with its payment split), the receipt prices, the stock entries
      (and their value, stockValue) and the list items bought.
      input = { date, receiptConfirmed, stops:[{ sellerId, pluxee, pluxeeDraft (the amount the form suggested), card,
                lines:[{ itemId, planLine | need, cost, qty }] }] }
      ctx   = { now, items (list items by id), products (by id), prices (records by product id), sellersById, transport, convenientId } */
  function buildTrip(input, ctx) {
    input = input || {}; ctx = ctx || {};
    var now = ctx.now || new Date();
    var date = input.date || U.isoDate(now);
    var items = ctx.items || {}, products = ctx.products || {};
    var out = { purchases: [], receipts: [], stock: [], stockValue: 0, items: [], travel: { cost: 0, extra: 0 } };
    var visited = [];
    (input.stops || []).forEach(function (st) {
      var lines = [];
      (st.lines || []).forEach(function (li) {
        var it = items[li.itemId];
        if (!it) return;
        var product = products[it.productId] || { id: it.productId || null, name: it.name, category: CAT.classify(it.name).category };
        var b = purchaseLine(li, it, product, st.sellerId, input.receiptConfirmed, ctx, date, now);
        lines.push(b.line);
        if (b.receipt) out.receipts.push(b.receipt);
        if (b.stock) out.stock.push(b.stock);
        out.items.push(it.id);
      });
      if (!lines.length) return;
      if (visited.indexOf(st.sellerId) === -1) visited.push(st.sellerId);
      var total = U.sum(lines, function (l) { return l.cost; });
      var plux = Math.max(0, U.num(st.pluxee, 0));
      // The suggested Pluxee amount left as it was: only the food actually recorded can be on it (a food line unticked
      // must not move its share onto cleaning products). An amount the household typed is kept.
      if (isNum(st.pluxeeDraft) && Math.abs(plux - Number(st.pluxeeDraft)) < 0.0005) plux = Math.min(plux, U.sum(lines.filter(function (l) { return CAT.isFood(l.category); }), function (l) { return l.cost; }));
      var pluxee = Math.min(total, plux);
      var card = Math.min(total - pluxee, Math.max(0, U.num(st.card, 0)));
      out.purchases.push({ sellerId: st.sellerId, lines: lines, total: r3(total), payments: { pluxee: r3(pluxee), card: r3(card), cash: r3(total - pluxee - card) } });
    });
    out.stockValue = r3(U.sum(out.stock, function (x) { return x.fields.qty * x.fields.purchasePrice; }));
    out.travel = tripTravel(visited, ctx.sellersById, ctx.transport, ctx.convenientId);
    out.purchases.forEach(function (p, i) { p.transport = i === 0 ? { cost: r3(out.travel.cost), extra: r3(out.travel.extra) } : { cost: 0, extra: 0 }; });
    return out;
  }

  /** Trips (purchases grouped by trip), newest first: total, savings kept apart by kind, extra travel, net and the part
      of the total that comes from plan prices not checked against a receipt. */
  function tripSummaries(purchases) {
    var by = {};
    (purchases || []).forEach(function (p) {
      if (!p || p.deleted || p.type === 'avoided') return;
      var k = p.tripId || p.id;
      var t = by[k] || (by[k] = { id: k, date: p.date, sellerIds: [], total: 0, lines: 0, savings: { measured: 0, estimated: 0 }, travelCost: 0, travelExtra: 0, unconfirmed: 0, purchases: [] });
      t.purchases.push(p);
      t.sellerIds.push(p.sellerId);
      t.total += U.num(p.total, 0);
      t.lines += (p.lines || []).length;
      t.travelCost = Math.max(t.travelCost, U.num(p.transport && p.transport.cost, 0));
      t.travelExtra = Math.max(t.travelExtra, U.num(p.transport && p.transport.extra, 0));
      (p.lines || []).forEach(function (l) {
        if (l.saving && l.saving.amount > 0) t.savings[l.saving.kind === 'measured' ? 'measured' : 'estimated'] += U.num(l.saving.amount, 0);
        if (isUnchecked(l)) t.unconfirmed += U.num(l.cost, 0);
      });
      if (String(p.date) > String(t.date)) t.date = p.date;
    });
    return U.values(by).map(function (t) {
      t.saving = t.savings.measured + t.savings.estimated;
      t.net = t.saving - t.travelExtra;
      t.netIsEstimate = t.savings.estimated > 0.0005 || t.travelExtra > 0.0005;
      return t;
    }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || (b.purchases[0].createdAt || 0) - (a.purchases[0].createdAt || 0); });
  }

  /** Stock a deleted trip leaves at home. It stays, so it is recorded as stock that arrived without spending (dated like the
      trip): the month's consumption does not change when the trip's spending goes. */
  function deletedTripStock(purchases, productsById) {
    var out = [];
    (purchases || []).forEach(function (p) {
      if (!p || p.deleted) return;
      (p.lines || []).forEach(function (l) {
        var prod = productsById && productsById[l.productId];
        var stocked = l.stocked !== undefined ? !!l.stocked : !!(l.productId && U.num(l.qtyBase, 0) > 0 && (!prod || prod.trackStock !== false));
        if (!stocked || !(U.num(l.cost, 0) > 0)) return;
        out.push({ type: 'stock-adjust', productId: l.productId, qtyBase: U.num(l.qtyBase, 0), base: l.base, value: r3(U.num(l.cost, 0)),
          date: U.isoDate(p.date), reason: 'trip-deleted', tripId: p.tripId || p.id });
      });
    });
    return out;
  }

  /** "Already at home — skip" / "buy the rest" events that count as an avoided purchase: not when the product was bought
      within 14 days after (the skip only postponed it) — buying the rest of an item cut that day for what is at home
      (line.reducedOn) does not count as that — and at most one per product until it is bought again. Events are kept. */
  function creditedAvoided(events, purchases) {
    var bought = {};
    (purchases || []).forEach(function (p) {
      if (!p || p.deleted || p.type === 'avoided') return;
      (p.lines || []).forEach(function (l) { if (l.productId) (bought[l.productId] = bought[l.productId] || []).push({ date: U.isoDate(p.date), rest: l.reducedOn || null }); });
    });
    var byProduct = {}, out = [];
    (events || []).forEach(function (e) {
      if (!e || e.deleted || e.type !== 'avoided' || !(U.num(e.amount, 0) > 0)) return;
      if (!e.productId) { out.push(e); return; }
      (byProduct[e.productId] = byProduct[e.productId] || []).push(e);
    });
    Object.keys(byProduct).forEach(function (pid) {
      var buys = bought[pid] || [], last = null;
      byProduct[pid].sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || (a.updatedAt || 0) - (b.updatedAt || 0); }).forEach(function (e) {
        var d = U.isoDate(e.date), until = U.isoDate(U.addDays(d, AVOID_DAYS));
        if (buys.some(function (x) { return x.date >= d && x.date <= until && x.rest !== d; })) return;
        // Bought again since the last credit (the rest of that day's cut came after it, even on the same day).
        if (last !== null && !buys.some(function (x) { return x.date <= d && (x.date > last || x.rest === last); })) return;
        out.push(e); last = d;
      });
    });
    return out;
  }

  /** Opening stock of the months after a back-dated trip (shopping on the 30th, saved on the 1st): those snapshots were
      taken before the trip's stock was recorded, yet it was at home when each of them began, so its value is added.
      Returns the new snapshots, or null when none changes. */
  function snapshotsWithTrip(snaps, date, value) {
    var key = U.monthKey(date), out = null;
    if (!(U.num(value, 0) > 0.0005)) return null;
    Object.keys(snaps || {}).forEach(function (k) {
      if (k > key && isNum(snaps[k])) { out = out || Object.assign({}, snaps); out[k] = r3(Number(snaps[k]) + U.num(value)); }
    });
    return out;
  }

  // ---------------------------------------------------------------- budget and baseline
  function baselineOf(b) { return b && U.num(b.baseline, 0) > 0 ? U.num(b.baseline) : DEFAULT_BASELINE; }
  /** The budget that applied in a month: the last change made in or before that month (budget.byMonth). */
  function budgetFor(b, key) {
    b = b || {};
    var by = b.byMonth || {};
    var keys = Object.keys(by).filter(function (k) { return U.num(by[k], 0) > 0; }).sort();
    var upTo = keys.filter(function (k) { return k <= key; });
    if (upTo.length) return U.num(by[upTo[upTo.length - 1]]);
    if (keys.length && U.num(b.before, 0) > 0) return U.num(b.before);
    return U.num(b.monthly, DEFAULT_BASELINE);
  }
  /** The household budget after setting a new monthly amount: recorded for this month, the baseline never changes. */
  function budgetWith(b, monthly, now) {
    b = b || {};
    var out = Object.assign({}, b);
    if (!(U.num(out.baseline, 0) > 0)) out.baseline = DEFAULT_BASELINE;
    if (!(U.num(monthly, 0) > 0)) return out;
    var old = U.num(b.monthly, null);
    out.monthly = U.num(monthly);
    if (old === null || Math.abs(old - out.monthly) > 1e-9) {
      var by = Object.assign({}, b.byMonth || {});
      if (!Object.keys(by).length && old !== null && !(U.num(b.before, 0) > 0)) out.before = old;
      by[U.monthKey(now || new Date())] = out.monthly;
      out.byMonth = by;
    }
    return out;
  }

  function stockAdjust(events, key) {
    return U.sum((events || []).filter(function (e) { return e && !e.deleted && e.type === 'stock-adjust' && inMonth(e.date, key); }), function (e) { return U.num(e.value, 0); });
  }
  /** What was used in a month: spending + opening stock + stock added without spending − closing stock. null when that is
      below zero (stock went up without a recorded purchase: not enough stock updates to say). */
  function consumption(spent, open, adjust, close) {
    if (!isNum(open) || !isNum(close)) return null;
    var c = spent + Number(open) + adjust - Number(close);
    return c >= -0.005 ? Math.max(0, c) : null;
  }
  /** Usual daily spending: median of up to the last 3 complete, fully recorded months. */
  function typicalDaily(months) {
    var full = (months || []).filter(function (m) { return m.complete && !m.partial; }).slice(0, 3);
    return full.length ? U.median(full.map(function (m) { return m.spent / U.daysInMonth(m.month + '-01'); })) : null;
  }

  /** Monthly spending, budget, Pluxee/cash split, stock-adjusted consumption and savings.
      ctx = { now, month ('YYYY-MM', default: now's), household, purchases[], events[], inventory[], products[] (array),
              snapshots (opening stock value by month, default household.stockSnapshots),
              stock: false = skip the stock valuation (stockValue and consumedEstimate null) when only spending is needed } */
  function monthSummary(ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var key = ctx.month || U.monthKey(now);
    var hh = ctx.household || {};
    var budget = budgetFor(hh.budget, key);
    var all = (ctx.purchases || []).filter(function (p) { return p && !p.deleted && p.type !== 'avoided'; });
    var purchases = all.filter(function (p) { return inMonth(p.date, key); });
    var spent = U.sum(purchases, function (p) { return U.num(p.total, 0); });
    var byCategory = {}, byPayment = { cash: 0, pluxee: 0, card: 0 }, bySeller = {};
    var measured = 0, estimated = 0, byReason = {}, trips = {}, unconfirmed = 0;
    function addSaving(reason, kind, amount) {
      var r = byReason[reason] || (byReason[reason] = { measured: 0, estimated: 0, total: 0 });
      r[kind] += amount; r.total += amount;
      if (kind === 'measured') measured += amount; else estimated += amount;
    }
    purchases.forEach(function (p) {
      (p.lines || []).forEach(function (l) {
        var c = l.category || 'other';
        byCategory[c] = (byCategory[c] || 0) + U.num(l.cost, 0);
        if (l.saving && l.saving.amount > 0) addSaving(l.saving.reason || 'other', l.saving.kind === 'measured' ? 'measured' : 'estimated', U.num(l.saving.amount, 0));
        if (isUnchecked(l)) unconfirmed += U.num(l.cost, 0);
      });
      var pay = p.payments || {};
      byPayment.cash += U.num(pay.cash, 0); byPayment.pluxee += U.num(pay.pluxee, 0); byPayment.card += U.num(pay.card, 0);
      bySeller[p.sellerId] = (bySeller[p.sellerId] || 0) + U.num(p.total, 0);
      var tripKey = p.tripId || p.id;
      trips[tripKey] = Math.max(trips[tripKey] || 0, U.num(p.transport && p.transport.extra, 0)); // a trip's extra travel counts once
    });
    creditedAvoided(ctx.events, all).forEach(function (e) { if (inMonth(e.date, key)) addSaving('avoided', 'estimated', U.num(e.amount, 0)); });
    var transportExtra = U.sum(U.values(trips));
    var isCurrent = key === U.monthKey(now);
    var dim = U.daysInMonth(key + '-01');
    var day = isCurrent ? now.getDate() : dim;
    var daily = day ? spent / day : 0;
    var adults = U.num(hh.adults, 2) || 2;
    var tripCount = Object.keys(trips).length;
    // Valued like Home values it (A.stockContext): estimated remaining quantities, expired perishables at 0.
    var withStock = ctx.stock !== false;
    var stockNow = withStock ? INV.stockValue(ctx.inventory, { now: now, events: ctx.events, purchases: ctx.purchases, products: ctx.products, household: hh, inventory: ctx.inventory }) : null;
    var snaps = ctx.snapshots || hh.stockSnapshots || {};
    var adjust = stockAdjust(ctx.events, key);
    var consumed = isCurrent && withStock ? consumption(spent, snaps[key], adjust, stockNow) : null;
    var consumedUnclear = isCurrent && withStock && consumed === null && isNum(snaps[key]);
    // Forecast: spending so far + the days left at the usual daily spending (or, with no full month yet, at the rate
    // things were used this month once a week is recorded). Never spending-so-far × days, which a stock-up would inflate.
    var hist = monthHistory(all, now, ctx);
    var typical = typicalDaily(hist.months.filter(function (m) { return m.month < key; }));
    // Days recorded this month: from the 1st, or from the household's first purchase in its first month of use.
    var firstKey = hist.first ? U.monthKey(hist.first) : null;
    var recorded = !firstKey || firstKey > key ? 0 : firstKey < key ? day : day - U.parseDate(hist.first).getDate() + 1;
    var projected = spent, projectedBasis = 'final';
    if (isCurrent) {
      var left = Math.max(0, dim - day);
      if (typical !== null) { projected = spent + left * typical; projectedBasis = 'history'; }
      else if (consumed !== null && recorded >= 7) { projected = spent + left * consumed / recorded; projectedBasis = 'consumption'; }
      else { projected = null; projectedBasis = null; }
    }
    var spentPct = budget > 0 ? spent / budget : 0, dayPct = isCurrent ? day / dim : 1;
    var pluxeeMonthly = U.num(hh.pluxeeMonthly, 0);
    var catSpent = byCategory.cat || 0;
    var perPerson = (spent - catSpent) / adults; // month so far, per adult, cats' costs excluded
    return {
      month: key, budget: budget, baseline: baselineOf(hh.budget), spent: spent, remaining: budget - spent, unconfirmedSpent: unconfirmed,
      pace: { spentPct: spentPct, dayPct: dayPct, state: spentPct > 1 ? 'over' : spentPct > dayPct + 0.1 ? 'warn' : 'ok' },
      daily: daily, weekly: daily * 7, projected: projected, projectedIsEstimate: isCurrent && projected !== null, projectedBasis: projectedBasis, typicalDaily: typical,
      perPerson: perPerson, perPersonDaily: day ? perPerson / day : 0, catSpent: catSpent, byCategory: byCategory, byPayment: byPayment, bySeller: bySeller,
      trips: tripCount, avgBasket: tripCount ? spent / tripCount : null,
      pluxee: { monthly: pluxeeMonthly, used: byPayment.pluxee, remaining: Math.max(0, pluxeeMonthly - byPayment.pluxee) },
      stockValue: stockNow, consumedEstimate: consumed, consumedUnclear: consumedUnclear, stockAdjust: adjust,
      savings: { measured: measured, estimated: estimated, transportExtra: transportExtra, net: measured + estimated - transportExtra, byReason: byReason }
    };
  }

  /** Spending per month, newest first, with each month's own budget, its difference from the baseline, the part from plan
      prices not checked against a receipt (unconfirmed) and (when the opening stock of the month and of the next one are
      known) what was used. Partly recorded months — the first month of use when it started after the 7th, or fewer than
      3 trips — are flagged and never the "lowest" month. first = the household's first purchase day.
      ctx (optional) = { household, events, snapshots } */
  function monthHistory(purchases, now, ctx) {
    ctx = ctx || {};
    now = now || new Date();
    var hh = ctx.household || {};
    var snaps = ctx.snapshots || hh.stockSnapshots || {};
    var by = {}, trips = {}, unchecked = {}, first = null;
    (purchases || []).forEach(function (p) {
      if (!p || p.deleted || p.type === 'avoided') return;
      var k = U.monthKey(p.date), d = U.isoDate(p.date);
      by[k] = (by[k] || 0) + U.num(p.total, 0);
      unchecked[k] = (unchecked[k] || 0) + U.sum((p.lines || []).filter(isUnchecked), function (l) { return U.num(l.cost, 0); });
      (trips[k] = trips[k] || {})[p.tripId || p.id] = true;
      if (first === null || d < first) first = d;
    });
    var cur = U.monthKey(now);
    var baseline = baselineOf(hh.budget);
    var firstKey = first ? U.monthKey(first) : null, firstDay = first ? U.parseDate(first).getDate() : null;
    var months = Object.keys(by).sort().reverse().map(function (k) {
      var n = Object.keys(trips[k]).length, complete = k < cur;
      return {
        month: k, spent: by[k], unconfirmed: unchecked[k] || 0, complete: complete, trips: n, partial: (k === firstKey && firstDay > 7) || n < MIN_TRIPS,
        budget: budgetFor(hh.budget, k), vsBaseline: by[k] - baseline,
        consumed: complete ? consumption(by[k], snaps[k], stockAdjust(ctx.events, k), snaps[nextMonth(k)]) : null
      };
    });
    var full = months.filter(function (m) { return m.complete && !m.partial; });
    var lowest = full.length ? full.reduce(function (a, b) { return b.spent < a.spent ? b : a; }) : null;
    return { months: months, lowest: lowest, baseline: baseline, first: first };
  }

  /** Biggest regular-price changes (needs at least 3 observations). */
  function priceMovers(products, recordsByProduct, now, limit) {
    var rows = [];
    (products || []).forEach(function (p) {
      if (!p || p.deleted) return;
      var t = P.priceTrend(recordsByProduct[p.id] || [], now);
      if (t && Math.abs(t.pct) >= 0.03) rows.push({ product: p, trend: t });
    });
    return rows.sort(function (a, b) { return Math.abs(b.trend.pct) - Math.abs(a.trend.pct); }).slice(0, limit || 5);
  }

  var api = {
    REASONS: REASONS, DEFAULT_BASELINE: DEFAULT_BASELINE, lineSaving: lineSaving, monthSummary: monthSummary, monthHistory: monthHistory, priceMovers: priceMovers,
    draftLine: draftLine, draftOther: draftOther, tripDraft: tripDraft, buildTrip: buildTrip, tripTravel: tripTravel, tripSummaries: tripSummaries,
    deletedTripStock: deletedTripStock, creditedAvoided: creditedAvoided, isUnchecked: isUnchecked, snapshotsWithTrip: snapshotsWithTrip,
    baselineOf: baselineOf, budgetFor: budgetFor, budgetWith: budgetWith
  };
  TS.budget = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
