/* TuniSmart engine — multi-store basket optimisation with transport-adjusted savings.
   Goal: the cheapest realistic total plan (goods + travel), not the cheapest isolated product. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);

  var DEFAULT_TRANSPORT = { mode: 'car', costPerKm: 0.25, perStopCost: 0.5, defaultDistanceKm: 3, maxStops: 4, minExtraStopSaving: 3, preferredZone: '' };
  /** Usual costs of each way of travelling. Choosing one in Trip settings fills in these numbers; the plan uses the numbers.
      (Online shops carry their own delivery fee, so delivery is not a way of travelling.) */
  var TRANSPORT_MODES = [
    { key: 'car', label: 'Car', costPerKm: 0.25, perStopCost: 0.5, hint: 'fuel ≈ 0.20–0.30 DT per km by car' },
    { key: 'taxi', label: 'Taxi', costPerKm: 0.7, perStopCost: 0.5, hint: 'taxi meter ≈ 0.70 DT per km' },
    { key: 'louage', label: 'Louage / bus', costPerKm: 0.1, perStopCost: 0.5, hint: 'fare ≈ 0.10 DT per km' },
    { key: 'walk', label: 'On foot', costPerKm: 0, perStopCost: 0, hint: 'on foot: no travel cost' }
  ];
  /** Switching (to another brand, or away from the preferred shop) is worth it from this saving: 10% and 0.5 DT. */
  var SWAP = { pct: 0.10, dt: 0.5 };
  /** Prices older than this that are not current stay in the price history but are not planned on. */
  var OLD_DAYS = 180;

  function latestOffer(offers) {
    return (offers || []).slice().sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); })[0] || null;
  }

  /** The product's usual pack in base units (Product details), when it is a measured size. */
  function usualPack(product) {
    if (!product || !(U.num(product.packQty) > 0) || !product.packUnit) return null;
    var b = UNITS.toBase(product.packQty, product.packUnit);
    return b.base !== 'pack' && b.qty > 0 ? b : null;
  }

  /** Quantity the household needs, in a base unit comparable across shops.
      base: kg | l | unit | wash | use, or 'pack' when pack sizes are unknown (then shops are compared per pack). */
  function needOf(item, product, offers) {
    var q = U.num(item.qty, 1) || 1;
    var b = UNITS.toBase(q, item.unit);
    if (b.base !== 'unit' && b.base !== 'pack') return { qty: b.qty, base: b.base, count: null };
    var count = b.qty;
    offers = offers || [];
    var allUses = offers.length > 0 && offers.every(function (o) { return o.uses; });
    if (product && U.num(product.packQty) > 0 && product.packUnit) {
      var pb = UNITS.toBase(product.packQty, product.packUnit);
      if (b.base === 'unit' && pb.base === 'unit') return { qty: count, base: 'unit', count: count };
      if (allUses && U.num(product.packUses) > 0) return { qty: count * U.num(product.packUses), base: offers[0].uses.base, count: count };
      if (pb.base !== 'pack') return { qty: count * pb.qty, base: pb.base, count: count };
    }
    if (allUses) { var lu = latestOffer(offers); return { qty: count * lu.uses.qty, base: lu.uses.base, count: count, assumed: true }; }
    // A count converts through the latest price of a packed product of known size — never through a loose price's
    // 1 kg / 1 L — so the need does not depend on which shop's price was recorded last.
    var sized = latestOffer(offers.filter(function (o) { return !o.loose && o.pack.base !== 'pack'; }));
    if (sized) {
      if (b.base === 'unit' && sized.pack.base === 'unit') return { qty: count, base: 'unit', count: count };
      return { qty: count * sized.pack.qty, base: sized.pack.base, count: count, assumed: true };
    }
    return { qty: count, base: 'pack', count: count };
  }

  /** Unit price actually paid for a line (per wash/use when the need is counted that way): a multi-buy bought below
      its quantity costs the regular price, so the offer's promotional unit price would not match the line's cost. */
  function withUnitCost(c, need, offer) {
    var perUse = !!(offer.uses && need.base === offer.uses.base);
    var qty = perUse ? c.packs * offer.uses.qty : c.bought;
    c.unitCost = qty > 0 ? c.cost / qty : null;
    c.unitBase = perUse ? offer.uses.base : offer.pack.base;
    return c;
  }

  /** Real cost of covering a need with an offer, rounding up to whole packs and honouring multi-buy rules.
      usual (optional): the product's usual pack — a price per pack of unknown size then counts as one usual pack to know how
      many packs to buy (sizeAssumed; bought and unitBase stay in the offer's own packs).
      comparable: the cost is measured in the need's unit (false when packs could only be counted).
      Returns { cost, packs, bought (in the offer's pack units), comparable, sizeAssumed, unitCost, unitBase }, or null. */
  function costFor(need, offer, usual) {
    var pack = offer.pack, packs, comparable = true, assumed = false;
    if (pack.base === 'pack' && !offer.loose && usual && usual.base !== 'pack' && need.base === usual.base) { pack = usual; assumed = true; }
    if (need.base === 'pack') { packs = Math.max(1, Math.ceil(need.qty - 1e-9)); comparable = false; }
    else if (offer.uses && need.base === offer.uses.base) packs = Math.ceil(need.qty / offer.uses.qty - 1e-9);
    else if (need.base === pack.base) {
      if (offer.loose) return withUnitCost({ cost: need.qty * offer.unitPrice, packs: need.qty / pack.qty, bought: need.qty, comparable: true, sizeAssumed: false }, need, offer);
      packs = Math.ceil(need.qty / pack.qty - 1e-9);
    } else if (need.base === 'unit' && pack.base === 'pack') { packs = Math.ceil(need.qty - 1e-9); comparable = false; } // one pack per unit: assumed
    else if (need.count) { packs = Math.ceil(need.count - 1e-9); comparable = false; }
    else return null;
    packs = Math.max(1, packs);
    var cost;
    if (offer.promo && offer.minPacks > 1) {
      var regular = U.num(offer.regularPackPrice, null) || U.num(offer.rec && offer.rec.price, offer.effPackPrice);
      var groups = Math.floor(packs / offer.minPacks);
      cost = groups * offer.minPacks * offer.effPackPrice + (packs - groups * offer.minPacks) * regular;
    } else cost = packs * offer.effPackPrice;
    return withUnitCost({ cost: cost, packs: packs, bought: packs * offer.pack.qty, comparable: comparable, sizeAssumed: assumed }, need, offer);
  }

  /** How a cost was measured: 'm' in the need's unit, 'pack' per pack of unknown size, otherwise packs of the offer's own size. */
  function basisOf(c, offer) {
    if (c.comparable) return 'm';
    if (offer.pack.base === 'pack' && !offer.loose) return 'pack';
    return offer.pack.base + (offer.loose ? ':loose' : ':' + U.round(offer.pack.qty, 4));
  }
  /** A price the plan may rest on: current, or not older than OLD_DAYS. */
  function isPlannable(o) { return !!(o && o.status && (o.status.current || !(o.status.ageDays > OLD_DAYS))); }
  function betterCandidate(c, cur) {
    var a = !!c.offer.status.current, b = !!cur.current;
    if (a !== b) return a; // a current price beats an old or estimated one at the same shop
    if (c.cost < cur.cost - 1e-9) return true;
    return Math.abs(c.cost - cur.cost) <= 1e-9 && (c.offer.status.weight || 0) > (cur.offer.status.weight || 0);
  }

  /** Best acceptable offer per shop for one list item. `offers` must already respect the product preferences.
      Like for like: once a price is measured in the needed unit (or per pack when packs are asked for), prices on another
      basis are left out; prices older than OLD_DAYS that are not current are left out; at each shop a current price wins.
      Returns { need, bySeller, mixed (candidates on different bases remain), skipped { hidden, old, unit } }. */
  function candidatesFor(item, product, offers, sellersById, allOffers) {
    var need = needOf(item, product, allOffers || offers);
    var usual = usualPack(product);
    var all = [], skipped = { hidden: 0, old: 0, unit: 0 };
    (offers || []).forEach(function (o) {
      var s = sellersById[o.sellerId];
      if (!s || s.disabled) { skipped.hidden++; return; }
      if (!isPlannable(o)) { skipped.old++; return; }
      var c = costFor(need, o, usual);
      if (!c) { skipped.unit++; return; }
      c.offer = o; c.basis = basisOf(c, o);
      all.push(c);
    });
    var own = need.base === 'pack' ? 'pack' : 'm';
    if (all.some(function (c) { return c.basis === own; })) all = all.filter(function (c) { return c.basis === own; });
    var kinds = {}, bySeller = {};
    all.forEach(function (c) {
      kinds[c.basis] = 1;
      var sid = c.offer.sellerId, cur = bySeller[sid];
      if (!cur || betterCandidate(c, cur)) {
        bySeller[sid] = { offer: c.offer, cost: c.cost, packs: c.packs, bought: c.bought, comparable: c.comparable, basis: c.basis, current: !!c.offer.status.current,
          sizeAssumed: !!c.sizeAssumed, unitCost: c.unitCost, unitBase: c.unitBase };
      }
    });
    return { need: need, bySeller: bySeller, mixed: Object.keys(kinds).length > 1, skipped: skipped };
  }

  /** Travel cost of visiting a set of shops. Shops sharing a zone are one stop area; areas are chained
      (home → farthest area and back, plus one extra leg per additional area). A shop of the preferred shopping area
      whose distance is unknown is assumed at half the default distance. */
  function transportCost(ids, sellersById, transport) {
    var t = Object.assign({}, DEFAULT_TRANSPORT, transport || {});
    var perKm = U.num(t.costPerKm, 0), perStop = U.num(t.perStopCost, 0), defD = U.num(t.defaultDistanceKm, 3);
    var pz = U.key(t.preferredZone || '');
    var zones = {}, delivery = 0, assumed = [], assumedKm = {}, stops = 0;
    (ids || []).forEach(function (id) {
      var s = sellersById[id];
      if (!s) return;
      if (s.type === 'online') { delivery += U.num(s.deliveryFee, 0); return; }
      stops++;
      var d = U.num(s.distanceKm);
      if (d === null) { d = pz && s.zone && U.key(s.zone) === pz ? defD / 2 : defD; assumed.push(id); assumedKm[id] = d; }
      var z = s.zone ? 'z:' + U.key(s.zone) : 's:' + id;
      zones[z] = Math.max(zones[z] || 0, d);
    });
    var ds = U.values(zones).sort(function (a, b) { return b - a; });
    var km = ds.length ? 2 * ds[0] + U.sum(ds.slice(1)) : 0;
    return { cost: km * perKm + stops * perStop + delivery, km: km, stops: stops, delivery: delivery, assumedDistance: assumed, assumedKm: assumedKm };
  }

  /** Trips on the map (TS.trip, engine/trip.js): with the home set and the usual shop (when there is one) on the map, travel
      is the route through the shops' places — straight line × road factor — priced by the way of travelling (car fuel,
      taxi or louage fare, nothing on foot); shops not on the map keep their typed or assumed distance. Otherwise null and
      every caller keeps the radial model above, unchanged. */
  function geoContext(t, sellersById, convenientId) {
    var TRIP = TS.trip;
    if (!TRIP || typeof TRIP.context !== 'function' || typeof TRIP.travel !== 'function') return null;
    var ctx = TRIP.context(t, sellersById || {}, convenientId);
    if (!ctx || !ctx.home || (ctx.usualId && !ctx.usual)) return null;
    return ctx;
  }
  /** transportCost, or the trip on the map when the home and the usual shop's place are known (same shape, plus `trip`:
      the extra compared with home → usual shop → home). For callers outside the optimiser (recorded trips, bulk tips). */
  function travelCost(ids, sellersById, transport, convenientId) {
    var t = Object.assign({}, DEFAULT_TRANSPORT, transport || {});
    var ctx = geoContext(t, sellersById, convenientId && sellersById && sellersById[convenientId] ? convenientId : null);
    return ctx ? TS.trip.travel(ids || [], ctx) : transportCost(ids, sellersById, t);
  }

  /** Order stops: the preferred shopping area first, then the nearest area, shops of the same area together, online last. */
  function routeOrder(ids, sellersById, preferredZone) {
    var pz = U.key(preferredZone || '');
    function d(id) { var s = sellersById[id]; return s && U.num(s.distanceKm) !== null ? U.num(s.distanceKm) : 999; }
    var zoneMin = {};
    ids.forEach(function (id) { var s = sellersById[id] || {}; var z = s.zone ? U.key(s.zone) : '#' + id; zoneMin[z] = Math.min(zoneMin[z] === undefined ? 1e9 : zoneMin[z], d(id)); });
    return ids.slice().sort(function (a, b) {
      var sa = sellersById[a] || {}, sb = sellersById[b] || {};
      var oa = sa.type === 'online' ? 1 : 0, ob = sb.type === 'online' ? 1 : 0;
      if (oa !== ob) return oa - ob;
      var za = sa.zone ? U.key(sa.zone) : '#' + a, zb = sb.zone ? U.key(sb.zone) : '#' + b;
      if (za !== zb) {
        var pa = pz && za === pz ? 0 : 1, pb = pz && zb === pz ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return zoneMin[za] - zoneMin[zb] || za.localeCompare(zb);
      }
      return d(a) - d(b);
    });
  }

  /**
   * items: [{ id, name, need, bySeller, mixed, mustCover, preferSeller }]   (from candidatesFor; mustCover / preferSeller
   *        come from the product's rules: an exact brand or an only-at shop must be bought where it is priced, a preferred
   *        shop gets the item when it is on the trip and costs at most a little more)
   * opts:  { sellersById, transport, convenientId }
   */
  function optimiseBasket(items, opts) {
    opts = opts || {};
    var sellersById = opts.sellersById || {};
    var t = Object.assign({}, DEFAULT_TRANSPORT, opts.transport || {});
    var maxStops = Math.max(1, Math.round(U.num(t.maxStops, 4)));
    var convenientId = opts.convenientId && sellersById[opts.convenientId] ? opts.convenientId : null;
    // The extra-stop rule: the saved value, except that with the home set an old default never chosen reads as 1 DT (D6).
    var minExtra = TS.trip && TS.trip.threshold ? TS.trip.threshold(t) : Math.max(0, U.num(t.minExtraStopSaving, 3));
    var geo = geoContext(t, sellersById, convenientId);
    // On foot nothing is charged, so a walk longer than maxWalkKm on top of the usual trip is not planned (unless nothing else is).
    var walkCap = geo && geo.mode === 'walk' ? geo.maxWalkKm : null;
    var travelMemo = {};
    function travel(ids) {
      if (!geo) return transportCost(ids, sellersById, t);
      var k = ids.slice().sort().join('\u0001');
      return travelMemo[k] || (travelMemo[k] = TS.trip.travel(ids, geo));
    }
    var zone = U.key(t.preferredZone || '');
    function outsideZone(sid) { var s = sellersById[sid]; return !!(zone && s && s.type !== 'online' && U.key(s.zone || '') !== zone); }

    var priced = items.filter(function (i) { return Object.keys(i.bySeller).length > 0; });
    var unpriced = items.filter(function (i) { return Object.keys(i.bySeller).length === 0; });
    priced.forEach(function (i) { i.estimate = U.median(U.values(i.bySeller).map(function (c) { return c.cost; })) * 1.05; });

    // Coverage is weighed, not absolute: an item must be bought where it is known to be sold when it is worth more than
    // the detour to the nearest shop that has it plus the extra-stop threshold, or when the household's rules tie it to a
    // brand or a shop. Any other item left uncovered counts at its estimate (bought at one of the plan's shops).
    var homeTravel = convenientId ? travel([convenientId]).cost : 0;
    var detours = {};
    function detour(sid) {
      if (detours[sid] === undefined) detours[sid] = sid === convenientId ? 0 : travel(convenientId ? [convenientId, sid] : [sid]).cost - homeTravel;
      return detours[sid];
    }
    priced.forEach(function (i) {
      var near = Math.min.apply(null, Object.keys(i.bySeller).map(detour));
      i.must = !!i.mustCover || i.estimate >= near + minExtra - 1e-9;
    });
    // Coverage per shop too: items not worth the detour one by one (ten small items priced only at the usual shop) may be
    // together. Grouped by the nearest shop that has them, they must be covered when together they are worth more than the
    // detour to that shop plus the extra-stop threshold. (Fixed per item, like the rule above, so every trip is weighed
    // against the same must-cover items.)
    var groups = {};
    priced.forEach(function (i) {
      if (i.must) return;
      var top = null;
      Object.keys(i.bySeller).forEach(function (sid) {
        if (top === null || detour(sid) < detour(top) - 1e-9 || (Math.abs(detour(sid) - detour(top)) <= 1e-9 && i.bySeller[sid].cost < i.bySeller[top].cost)) top = sid;
      });
      (groups[top] || (groups[top] = [])).push(i);
    });
    Object.keys(groups).forEach(function (sid) {
      if (U.sum(groups[sid], function (i) { return i.estimate; }) >= detour(sid) + minExtra - 1e-9) groups[sid].forEach(function (i) { i.must = true; });
    });

    var pool = [];
    priced.forEach(function (i) { Object.keys(i.bySeller).forEach(function (s) { if (pool.indexOf(s) === -1) pool.push(s); }); });
    if (convenientId && pool.indexOf(convenientId) === -1) pool.push(convenientId);
    if (pool.length > 12) {
      var potential = {};
      pool.forEach(function (s) {
        potential[s] = U.sum(priced, function (i) { var c = i.bySeller[s]; return c ? Math.max(0, i.estimate - c.cost) + 0.01 : 0; });
      });
      pool = pool.sort(function (a, b) { return potential[b] - potential[a]; }).slice(0, 12);
      if (convenientId && pool.indexOf(convenientId) === -1) pool[pool.length - 1] = convenientId;
    }

    /** Switching away from a price is worth it when the other one saves at least SWAP (10% and 0.5 DT). */
    function worthSwitching(fromCost, toCost) { var d = fromCost - toCost; return d >= SWAP.dt - 1e-9 && d >= SWAP.pct * fromCost - 1e-9; }
    function evaluate(subset) {
      var goods = 0, est = 0, uncovered = [], must = 0, assign = {}, used = {};
      priced.forEach(function (i) {
        var best = null;
        subset.forEach(function (sid) {
          var c = i.bySeller[sid];
          if (!c) return;
          if (!best || c.cost < best.c.cost - 1e-9 || (Math.abs(c.cost - best.c.cost) <= 1e-9 && sid === convenientId)) best = { sid: sid, c: c };
        });
        // The item's preferred shop gets it when that shop is on this trip and the cheaper one would not save SWAP.
        var ps = i.preferSeller, pc = ps ? i.bySeller[ps] : null;
        if (best && pc && best.sid !== ps && subset.indexOf(ps) !== -1 && !worthSwitching(pc.cost, best.c.cost)) best = { sid: ps, c: pc };
        if (best) { goods += best.c.cost; assign[i.id] = best.sid; used[best.sid] = true; }
        else { est += i.estimate; uncovered.push(i.id); if (i.must) must++; }
      });
      // Travel is paid only for shops that get at least one line: nothing priced, no trip. Estimated items are bought
      // at those stops — or, when no shop of the subset gets a line (a baseline shop with no known prices), at the subset.
      var visited = subset.filter(function (sid) { return used[sid]; });
      if (!visited.length && uncovered.length) visited = subset;
      var tr = travel(visited);
      return { subset: subset, visited: visited, goods: goods, est: est, uncovered: uncovered, mustUncovered: must, assign: assign, transport: tr,
        total: goods + est + tr.cost, outside: subset.filter(outsideZone).length };
    }
    // Selection: first leave no must-cover item uncovered, then minimise total cost where every extra stop must "earn"
    // `minExtra` DT net of travel — and, with a preferred shopping area, each stop outside it must earn `minExtra` more.
    function objective(e) { return e.total + minExtra * Math.max(0, e.subset.length - 1) + minExtra * e.outside; }
    function better(a, b) {
      if (!b) return true;
      if (a.mustUncovered !== b.mustUncovered) return a.mustUncovered < b.mustUncovered;
      var oa = objective(a), ob = objective(b);
      if (oa < ob - 1e-6) return true;
      if (Math.abs(oa - ob) <= 1e-6) {
        if (a.subset.length !== b.subset.length) return a.subset.length < b.subset.length;
        if (a.total < b.total - 1e-6) return true;
        // On the map, equal plans: the shorter route (on foot every route costs 0 DT).
        return !!(geo && Math.abs(a.total - b.total) <= 1e-6 && a.transport.km < b.transport.km - 1e-6);
      }
      return false;
    }

    var best = null, anyBest = null;
    function tooFar(e) { return walkCap !== null && e.transport.trip && e.transport.trip.extraKm > walkCap + 1e-9; }
    if (pool.length) {
      for (var k = 1; k <= Math.min(maxStops, pool.length); k++) {
        U.combinations(pool, k).forEach(function (sub) {
          var e = evaluate(sub);
          if (walkCap !== null && better(e, anyBest)) anyBest = e;
          if (!tooFar(e) && better(e, best)) best = e;
        });
      }
      // The walking limit is a preference: it never leaves an item the household's rules tie to a shop (exact brand,
      // only-at shop, or worth the detour) unbought when a longer walk would cover it.
      if (!best || (anyBest && anyBest.mustUncovered < best.mustUncovered)) best = anyBest;
    }
    var baseline = convenientId ? evaluate([convenientId]) : null;
    // Stay with the convenient shop unless going elsewhere saves a meaningful amount — but only when it leaves no more
    // must-cover items unpriced than the best plan.
    if (baseline && best && best.subset.join() !== convenientId && baseline.total - best.total < minExtra &&
        baseline.mustUncovered <= best.mustUncovered) best = baseline;

    var stopsIds = best ? routeOrder(best.subset, sellersById, t.preferredZone) : [];
    var stops = stopsIds.map(function (sid) {
      var lines = priced.filter(function (i) { return best.assign[i.id] === sid; }).map(function (i) {
        var c = i.bySeller[sid], away = i.preferSeller && i.preferSeller !== sid ? i.preferSeller : null, pc = away ? i.bySeller[away] : null;
        // preferComparable: the preferred shop's cost is measured like this line's, so the difference can be stated.
        return { itemId: i.id, name: i.name, need: i.need, offer: c.offer, cost: c.cost, packs: c.packs, bought: c.bought, comparable: c.comparable, unitCost: c.unitCost, unitBase: c.unitBase,
          sizeAssumed: !!c.sizeAssumed, sizeUnknown: !!i.mixed, preferSeller: away, preferCost: pc ? pc.cost : null,
          preferComparable: !!(pc && pc.basis === c.basis && pc.comparable && c.comparable) };
      });
      // Net value of this stop: how much more the plan would cost (travel included) without it. oldLines: lines priced
      // from old or estimated prices, so that value is not presented as if it rested on current prices.
      var without = best.subset.length > 1 ? evaluate(best.subset.filter(function (x) { return x !== sid; })) : null;
      var gain = without ? without.total - best.total : null;
      // On the map: the distance, time and travel money this stop adds to the rest of the plan.
      var bt = best.transport.trip, wt = without && without.transport.trip;
      var detourOf = bt && wt ? { km: bt.km - wt.km, minutes: bt.minutes - wt.minutes, cost: best.transport.cost - without.transport.cost, walking: bt.walking, approx: true } : null;
      return { sellerId: sid, seller: sellersById[sid], lines: lines, subtotal: U.sum(lines, function (l) { return l.cost; }), netGain: gain,
        oldLines: lines.filter(function (l) { return l.offer.status && l.offer.status.current === false; }).length, detour: detourOf };
    }).filter(function (s) { return s.lines.length || s.sellerId === convenientId; });

    var savings = null;
    if (baseline && best) {
      var gross = 0, counted = 0, oldItems = 0, mixedItems = 0, unsizedItems = 0;
      // Measured like for like: same basis, both measured in the need's unit (a price per pack read as the usual pack is
      // an assumed size, not a measurement), both current.
      var likeForLike = function (x, y) {
        return (x.basis || 'm') === (y.basis || 'm') && x.comparable !== false && y.comparable !== false && !x.sizeAssumed && !y.sizeAssumed &&
          x.current !== false && y.current !== false;
      };
      priced.forEach(function (i) {
        var b = i.bySeller[convenientId], sid = best.assign[i.id];
        if (!b || !sid) return;
        var c = i.bySeller[sid];
        if (sid !== convenientId) {
          // A saving counts only like for like — both costs measured in the need's unit (packs of unknown or assumed size
          // are still compared per pack to plan, but not counted) — and on current prices at both shops.
          if ((b.basis || 'm') !== (c.basis || 'm')) { mixedItems++; return; }
          if (b.comparable === false || c.comparable === false || b.sizeAssumed || c.sizeAssumed) { unsizedItems++; return; }
          if (b.current === false || c.current === false) { oldItems++; return; }
          gross += b.cost - c.cost; counted++;
        } else if (Object.keys(i.bySeller).some(function (s) { return s !== convenientId && likeForLike(b, i.bySeller[s]); })) counted++;
        // (bought at the usual shop: compared only when another shop has a like-for-like price — it saves nothing)
      });
      var extraTransport = best.transport.cost - baseline.transport.cost;
      // No item compared like for like: no saving is claimed, whatever the travel difference.
      savings = { gross: gross, extraTransport: extraTransport, net: counted ? gross - extraTransport : 0, comparableItems: counted, pricedItems: priced.length,
        oldPriceItems: oldItems, mixedItems: mixedItems, unsizedItems: unsizedItems, kind: 'estimated' };
    }
    // For each item left uncovered: the shop that has its price and the extra travel a trip there would add to this plan.
    var uncoveredInfo = {};
    if (best) best.uncovered.forEach(function (id) {
      var i = priced.filter(function (x) { return x.id === id; })[0], top = null;
      if (!i) return;
      Object.keys(i.bySeller).forEach(function (sid) {
        var extra = Math.max(0, travel(best.visited.concat([sid])).cost - best.transport.cost);
        var v = i.bySeller[sid].cost + extra;
        if (!top || v < top.v - 1e-9) top = { sellerId: sid, extraTravel: extra, cost: i.bySeller[sid].cost, v: v };
      });
      if (top) uncoveredInfo[id] = { sellerId: top.sellerId, extraTravel: top.extraTravel, cost: top.cost, shops: Object.keys(i.bySeller).length };
    });
    return {
      stops: stops,
      unpriced: unpriced.map(function (i) { return i.id; }),
      uncovered: best ? best.uncovered : [],
      uncoveredInfo: uncoveredInfo,
      estimates: best ? best.uncovered.reduce(function (m, id) { var it = priced.filter(function (i) { return i.id === id; })[0]; m[id] = it ? it.estimate : null; return m; }, {}) : {},
      goods: best ? best.goods : 0, estimatedGoods: best ? best.est : 0,
      transport: best ? best.transport : travel([]),
      total: best ? best.total : 0,
      // On the map: the plan's extra distance, time and travel money compared with home → usual shop → home (TS.trip.extra's
      // shape); null without a home (the radial model). The baseline's trip is the usual trip itself (extra 0).
      trip: best && best.transport.trip ? best.transport.trip : null,
      baseline: baseline ? { sellerId: convenientId, goods: baseline.goods, estimatedGoods: baseline.est, transport: baseline.transport, total: baseline.total, uncovered: baseline.uncovered,
        trip: baseline.transport.trip || null } : null,
      savings: savings,
      // How many items have a price at a shop other than the usual one: without any, "the usual shop alone is best" is unknown.
      comparedShops: priced.filter(function (i) { return Object.keys(i.bySeller).some(function (sid) { return sid !== convenientId; }); }).length,
      settings: { maxStops: maxStops, minExtraStopSaving: minExtra, preferredZone: t.preferredZone || '', geo: !!geo, mode: geo ? geo.mode : (t.mode || null), maxWalkKm: walkCap }
    };
  }

  var api = {
    DEFAULT_TRANSPORT: DEFAULT_TRANSPORT, TRANSPORT_MODES: TRANSPORT_MODES, SWAP: SWAP, OLD_DAYS: OLD_DAYS,
    usualPack: usualPack, needOf: needOf, costFor: costFor, basisOf: basisOf, isPlannable: isPlannable, candidatesFor: candidatesFor,
    transportCost: transportCost, travelCost: travelCost, geoContext: geoContext, routeOrder: routeOrder, optimiseBasket: optimiseBasket
  };
  TS.optimizer = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
