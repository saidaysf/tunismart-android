/* TuniSmart engine — trips: straight-line distances between map points, the extra cost of a detour compared with the
   usual trip (car fuel, taxi or louage fare; nothing on foot, where distance and time are shown instead) and the verdict
   "worth the trip or not". Pure: no DOM, no store. Distances are straight lines × a road factor, so always approximate. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);

  var EARTH_KM = 6371.0088;
  /** New trip settings (household.transport); old documents get them at read time. carKmh is only used for an "about n min". */
  var DEFAULTS = { walkKmh: 4.5, roadFactorCar: 1.3, roadFactorWalk: 1.25, maxWalkKm: 3, carKmh: 30, minExtraStopSaving: 1 };
  /** The extra-stop rule offered in Trip settings (DT net per extra shop). */
  var THRESHOLDS = [0.5, 1, 3];
  /** D6: the old default. A saved 3 DT that the household never chose (no thresholdSetAt) reads as 1 DT once the home is set. */
  var LEGACY_THRESHOLD = 3;
  /** A walking stop with at least this many kg (or litres) to carry gets a "heavy items" note. */
  var HEAVY_KG = 5;
  /** Used when a way of travelling has no cost per km saved (same values as optimizer.js TRANSPORT_MODES). */
  var MODE_COST = { car: 0.25, taxi: 0.7, louage: 0.1, walk: 0 };
  var MODE_LABEL = { walk: 'On foot', car: 'By car', taxi: 'Taxi', louage: 'Louage / bus' };
  /** Official pump prices set by the State (open-data audit, 26/12/2026: the Ministry's table, last change on 24/11/2022,
      unchanged on GlobalPetrolPrices on 21/12/2026). Only used to prefill the editable fuel price, with its date. */
  var FUEL = {
    date: '2022-11-24', checked: '2026-12-26',
    source: 'Ministry of Industry, Mines and Energy (prices set by the State)',
    url: 'https://www.energiemines.gov.tn/fr/themes/energie/hydrocarbures/prix-et-marges-des-produits-petroliers/',
    types: [
      { key: 'petrol', label: 'Unleaded petrol', short: 'Petrol', price: 2.525 },
      { key: 'diesel', label: 'Diesel (sans soufre)', short: 'Diesel', price: 2.205 },
      { key: 'diesel-ordinaire', label: 'Diesel (ordinaire)', short: 'Diesel ord.', price: 1.985 }
    ]
  };

  function num(v) { var n = U.num(v, null); return n === null ? null : n; }
  function bounded(v, lo, hi, dflt) { var n = num(v); return n !== null && n >= lo && n <= hi ? n : dflt; }
  function positive(v) { var n = num(v); return n !== null && n > 0 ? n : null; }

  /** {lat, lng} from a point, a branch, a geo or an OSM-like {lat, lon}; null when it is not a usable place. */
  function pointFrom(p) {
    if (!p || typeof p !== 'object') return null;
    var lat = num(p.lat), lng = num(p.lng !== undefined && p.lng !== null ? p.lng : p.lon);
    if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    if (lat === 0 && lng === 0) return null; // an empty form, not a place
    return { lat: lat, lng: lng };
  }

  /** Great-circle distance in km (haversine); null when a point is missing. */
  function distanceKm(a, b) {
    var p = pointFrom(a), q = pointFrom(b);
    if (!p || !q) return null;
    var r = Math.PI / 180, dLat = (q.lat - p.lat) * r, dLng = (q.lng - p.lng) * r;
    var x = Math.sin(dLat / 2), y = Math.sin(dLng / 2);
    var h = x * x + Math.cos(p.lat * r) * Math.cos(q.lat * r) * y * y;
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** The branch a chain shop uses: the household's own pick (seller.branch), else the nearest one chosen automatically
      (seller.autoBranch: a field of its own, so that an automatic choice synced from one phone never replaces a branch picked
      on the other — B3), else none. A branch marked auto in seller.branch (written before autoBranch existed) is used only
      while autoBranch is not set (null included). */
  function branchOf(seller) {
    if (!seller) return null;
    var b = seller.branch;
    if (b && !b.auto) return b;
    if (seller.autoBranch !== undefined) return seller.autoBranch || null;
    return b || null;
  }
  /** Where a shop is: its branch (chains, branchOf), else its own place (single shops). Online shops are never a stop. */
  function pointOf(seller) {
    if (!seller || seller.type === 'online') return null;
    var b = branchOf(seller), g = seller.geo, p;
    if (b && (p = pointFrom(b))) return { lat: p.lat, lng: p.lng, label: b.name || seller.name || '', source: b.source || 'user', auto: !!b.auto, id: b.id || null, kind: 'branch' };
    if (g && (p = pointFrom(g))) return { lat: p.lat, lng: p.lng, label: seller.name || g.address || '', source: g.source || 'user', auto: false, id: null, kind: 'geo' };
    return null;
  }

  function homeOf(transport) {
    var h = transport && transport.home, p = pointFrom(h);
    return p ? { lat: p.lat, lng: p.lng, label: h.label || 'Home', source: h.source || 'map', setAt: h.setAt || null } : null;
  }

  /** The extra-stop rule the plan uses. Without a home this is exactly the old reading (a missing value is 3 DT); with the
      home set, a 3 DT the household never chose (no thresholdSetAt: the old default) reads as 1 DT (decision D6). */
  function threshold(transport) {
    var t = transport || {};
    var v = Math.max(0, U.num(t.minExtraStopSaving, LEGACY_THRESHOLD));
    if (homeOf(t) && !t.thresholdSetAt && Math.abs(v - LEGACY_THRESHOLD) < 1e-9) return DEFAULTS.minExtraStopSaving;
    return v;
  }

  /** household.transport with every default merged at read time (nothing is written). */
  function settings(household) {
    var raw = (household && household.transport) || {};
    var O = TS.optimizer;
    var base = O && O.DEFAULT_TRANSPORT ? O.DEFAULT_TRANSPORT : { mode: 'car', costPerKm: 0.25, perStopCost: 0.5, defaultDistanceKm: 3, maxStops: 4, minExtraStopSaving: 3, preferredZone: '' };
    var t = Object.assign({}, base, raw);
    if (!MODE_LABEL[t.mode]) t.mode = 'car';
    t.home = homeOf(raw);
    t.fuelL100 = positive(raw.fuelL100);
    t.fuelPrice = positive(raw.fuelPrice);
    t.fuelPriceSource = raw.fuelPriceSource || null;
    t.walkKmh = bounded(raw.walkKmh, 2, 8, DEFAULTS.walkKmh);
    t.roadFactorCar = bounded(raw.roadFactorCar, 1, 3, DEFAULTS.roadFactorCar);
    t.roadFactorWalk = bounded(raw.roadFactorWalk, 1, 3, DEFAULTS.roadFactorWalk);
    t.maxWalkKm = bounded(raw.maxWalkKm, 0.2, 30, DEFAULTS.maxWalkKm);
    t.thresholdSetAt = raw.thresholdSetAt || null;
    t.minExtraStopSaving = threshold(t);
    return t;
  }

  /** The cost of one km by this way of travelling: by car fuel use × fuel price when both are known (else the cost per km
      saved with the settings), taxi and louage their cost per km, nothing on foot. */
  function perKmOf(t) {
    var mode = MODE_LABEL[t.mode] ? t.mode : 'car';
    if (mode === 'walk') return { perKm: 0, fuelKnown: false };
    if (mode === 'car' && positive(t.fuelL100) && positive(t.fuelPrice)) return { perKm: positive(t.fuelL100) / 100 * positive(t.fuelPrice), fuelKnown: true };
    var c = U.num(t.costPerKm, null);
    return { perKm: Math.max(0, c === null ? MODE_COST[mode] : c), fuelKnown: false };
  }

  /** Everything TS.trip.extra needs, from the transport settings, the shops and the usual shop's id. */
  function context(transport, sellersById, convenientId) {
    var t = settings({ transport: transport || {} });
    var byId = sellersById || {};
    var uid = convenientId && byId[convenientId] ? convenientId : null;
    return {
      home: t.home, mode: t.mode, fuelL100: t.fuelL100, fuelPrice: t.fuelPrice, costPerKm: U.num(t.costPerKm, null),
      walkKmh: t.walkKmh, roadFactorCar: t.roadFactorCar, roadFactorWalk: t.roadFactorWalk, carKmh: DEFAULTS.carKmh, maxWalkKm: t.maxWalkKm,
      defaultDistanceKm: U.num(t.defaultDistanceKm, 3), preferredZone: t.preferredZone || '', minExtraStopSaving: t.minExtraStopSaving,
      sellersById: byId, usualId: uid, usual: uid ? pointOf(byId[uid]) : null
    };
  }

  // ---------- routes ----------
  function permutations(n, fn) {
    var a = [], used = [];
    (function rec() {
      if (a.length === n) { fn(a); return; }
      for (var i = 0; i < n; i++) {
        if (used[i]) continue;
        used[i] = true; a.push(i); rec(); a.pop(); used[i] = false;
      }
    })();
  }
  /** Shortest closed tour home → points → home in road km: every order for up to 5 points, nearest neighbour beyond. */
  function tour(home, pts, rf) {
    var n = pts.length;
    if (!n) return { km: 0, order: [] };
    var all = [home].concat(pts), d = [];
    for (var i = 0; i <= n; i++) { d[i] = []; for (var j = 0; j <= n; j++) d[i][j] = i === j ? 0 : distanceKm(all[i], all[j]) * rf; }
    var best = null;
    if (n <= 5) {
      permutations(n, function (p) {
        var km = d[0][p[0] + 1];
        for (var k = 1; k < n; k++) km += d[p[k - 1] + 1][p[k] + 1];
        km += d[p[n - 1] + 1][0];
        if (!best || km < best.km - 1e-9) best = { km: km, order: p.slice() };
      });
      return best;
    }
    var left = [], order = [], at = 0, total = 0;
    for (var q = 0; q < n; q++) left.push(q);
    while (left.length) {
      var bi = 0;
      for (var m = 1; m < left.length; m++) if (d[at][left[m] + 1] < d[at][left[bi] + 1] - 1e-12) bi = m;
      total += d[at][left[bi] + 1]; at = left[bi] + 1; order.push(left[bi]); left.splice(bi, 1);
    }
    return { km: total + d[at][0], order: order };
  }

  function resolveStop(x, byId) {
    if (x === null || x === undefined) return null;
    if (typeof x === 'string') { var s = byId[x]; return { id: x, seller: s || null, point: s ? pointOf(s) : null, online: !!(s && s.type === 'online') }; }
    var p = pointFrom(x);
    if (p && x.type === undefined && x.branch === undefined && x.autoBranch === undefined && x.geo === undefined) return { id: x.sellerId || x.id || null, seller: x.sellerId ? byId[x.sellerId] || null : null, point: p, online: false };
    return { id: x.id || null, seller: x, point: pointOf(x), online: x.type === 'online' };
  }

  /** The route through `stops` (and the usual shop when withUsual) compared with home → usual shop → home. Shops not on the
      map keep their typed distance (or the default, listed in assumedDistance) as in the old model. */
  function compute(stops, ctx, withUsual) {
    var home = pointFrom(ctx.home);
    if (!home) return null;
    var byId = ctx.sellersById || {};
    var mode = MODE_LABEL[ctx.mode] ? ctx.mode : 'car', walking = mode === 'walk';
    var rf = walking ? bounded(ctx.roadFactorWalk, 1, 3, DEFAULTS.roadFactorWalk) : bounded(ctx.roadFactorCar, 1, 3, DEFAULTS.roadFactorCar);
    var defD = U.num(ctx.defaultDistanceKm, 3), pz = U.key(ctx.preferredZone || '');
    var list = [], seen = {}, delivery = 0;
    (stops || []).forEach(function (x) {
      var st = resolveStop(x, byId);
      if (!st) return;
      if (st.id && seen[st.id]) return;
      if (st.id) seen[st.id] = true;
      if (st.online) { delivery += U.num(st.seller && st.seller.deliveryFee, 0); return; }
      list.push(st);
    });
    var usual = null;
    var us = ctx.usualId ? byId[ctx.usualId] || null : null;
    // An online usual shop delivers: there is no usual trip to compare with (and it is not a stop on the way).
    if ((ctx.usualId || ctx.usual) && !(us && us.type === 'online')) {
      usual = { id: ctx.usualId || (ctx.usual && ctx.usual.id) || null, seller: us, point: pointFrom(ctx.usual) || (us ? pointOf(us) : null) };
      if (withUsual && !(usual.id && seen[usual.id])) {
        var dup = !usual.id && usual.point && list.some(function (st) { return st.point && distanceKm(st.point, usual.point) < 0.001; });
        if (!dup) list.push({ id: usual.id, seller: us, point: usual.point, online: false });
      }
    }
    var located = list.filter(function (st) { return st.point; }), unlocated = list.filter(function (st) { return !st.point; });
    var r = tour(home, located.map(function (st) { return st.point; }), rf);
    // Shops that are not on the map: their typed distance one way, shops of one area counted once, as transportCost does.
    var zones = {}, assumed = [], assumedKm = {};
    unlocated.forEach(function (st) {
      var s = st.seller || {}, dd = U.num(s.distanceKm);
      if (dd === null) { dd = pz && s.zone && U.key(s.zone) === pz ? defD / 2 : defD; if (st.id) { assumed.push(st.id); assumedKm[st.id] = dd; } }
      var z = s.zone ? 'z:' + U.key(s.zone) : 's:' + (st.id || unlocated.indexOf(st));
      zones[z] = Math.max(zones[z] || 0, dd);
    });
    var ds = U.values(zones).sort(function (a, b) { return b - a; });
    var radial = !ds.length ? 0 : located.length ? U.sum(ds) : 2 * ds[0] + U.sum(ds.slice(1));
    var km = r.km + radial;
    var baseKm = 0;
    if (usual) {
      if (usual.point) baseKm = 2 * distanceKm(home, usual.point) * rf;
      else { var ud = U.num(usual.seller && usual.seller.distanceKm); baseKm = 2 * (ud === null ? defD : ud); }
    }
    var pk = perKmOf(ctx), speed = walking ? bounded(ctx.walkKmh, 2, 8, DEFAULTS.walkKmh) : (positive(ctx.carKmh) || DEFAULTS.carKmh);
    var extraKm = km - baseKm;
    var missing = unlocated.map(function (st) { return st.id; }).filter(Boolean);
    if (usual && !usual.point && usual.id && missing.indexOf(usual.id) === -1) missing.push(usual.id);
    return {
      mode: mode, label: MODE_LABEL[mode], walking: walking, approx: true, roadFactor: rf,
      baseKm: baseKm, km: km, extraKm: extraKm,
      minutes: km / speed * 60, baseMinutes: baseKm / speed * 60, extraMinutes: extraKm / speed * 60,
      perKm: pk.perKm, fuelKnown: pk.fuelKnown,
      fuelL: pk.fuelKnown ? extraKm * positive(ctx.fuelL100) / 100 : null,
      fuelCost: mode === 'car' ? extraKm * pk.perKm : null,
      fare: mode === 'taxi' || mode === 'louage' ? extraKm * pk.perKm : null,
      cost: extraKm * pk.perKm + delivery, tripCost: km * pk.perKm + delivery, baseCost: baseKm * pk.perKm, delivery: delivery,
      stops: list.length, order: r.order.map(function (i) { return located[i].id; }).concat(unlocated.map(function (st) { return st.id; })),
      missing: missing, assumedDistance: assumed, assumedKm: assumedKm
    };
  }

  /** Extra travel of visiting `stops` (seller ids, sellers or {lat, lng} points) compared with the usual trip.
      ctx: from TS.trip.context(...) or {home, usual (point), mode, fuelL100, fuelPrice, walkKmh, roadFactorCar, roadFactorWalk,
      costPerKm, sellersById, usualId}. The usual shop is on the route unless ctx.withUsual === false (a plan that skips it).
      Returns {mode, baseKm, km, extraKm, minutes, extraMinutes, fuelL, fuelCost, cost, walking, approx:true, missing, …}
      (extraKm < 0 when the route is shorter than the usual trip), or null when the home is not set. */
  function extra(stops, ctx) {
    ctx = ctx || {};
    return compute(stops, ctx, ctx.withUsual !== false);
  }

  /** Travel of the shops actually visited, in the shape of optimizer.transportCost (cost = the whole trip, delivery
      included) plus `trip` (the extra compared with the usual trip). For the optimiser; null without a home. */
  function travel(ids, ctx) {
    var x = compute(ids, ctx || {}, false);
    if (!x) return null;
    return { cost: x.tripCost, km: x.km, stops: x.stops, delivery: x.delivery, assumedDistance: x.assumedDistance, assumedKm: x.assumedKm, geo: true, trip: x };
  }

  /** Kilos (or litres) to carry for some plan lines: what is bought when it is sold by weight or volume. */
  function heavyKg(lines) {
    return U.sum(lines || [], function (l) {
      var pack = l && l.offer && l.offer.pack;
      if (pack && (pack.base === 'kg' || pack.base === 'l') && U.num(l.bought) > 0) return U.num(l.bought);
      return l && l.need && (l.need.base === 'kg' || l.need.base === 'l') ? U.num(l.need.qty, 0) : 0;
    });
  }

  function km1(x) { return U.round(Math.abs(x), 1).toFixed(1); }
  /** Is an extra trip worth it? saving in DT, extra from TS.trip.extra (or null), ruleDT = the extra-stop rule (default 1 DT).
      By car (taxi, louage) the money cost of the detour is taken off; on foot nothing is charged: the extra distance and
      time are said instead, and a walking stop is worth it when it saves the rule and stays within maxWalkKm (opts).
      opts: {heavyKg, maxWalkKm}. Returns {worth (true / false, null when the trip is unknown), net, cost, text, kind}. */
  function verdict(saving, ext, ruleDT, opts) {
    opts = opts || {};
    var s = U.num(saving, 0), rule = U.num(ruleDT, null);
    if (rule === null || rule < 0) rule = DEFAULTS.minExtraStopSaving;
    if (!ext) {
      return { worth: null, net: s, cost: null, kind: 'unknown',
        text: 'Saves ' + U.dt(s) + ' — set your home and this shop’s place on the map to know whether the trip is worth it.' };
    }
    var heavy = U.num(opts.heavyKg !== undefined ? opts.heavyKg : ext.heavyKg, 0);
    var heavyNote = heavy >= HEAVY_KG ? ' · heavy items: about ' + Math.round(heavy) + ' kg to carry' : '';
    var onWay = !(ext.extraKm > 0.05);
    if (ext.walking) {
      var cap = U.num(opts.maxWalkKm, DEFAULTS.maxWalkKm);
      var walkText = onWay ? 'On your way on foot: saves ' + U.dt(s) + ' with no extra distance' : '+' + km1(ext.extraKm) + ' km on foot (about ' + Math.max(1, Math.round(ext.extraMinutes)) + ' min) to save ' + U.dt(s);
      if (s < rule - 1e-9) return { worth: false, net: s, cost: 0, kind: 'walk', text: walkText + heavyNote + ' — less than your ' + U.dt(rule) + ' rule for an extra stop.' };
      if (!onWay && ext.extraKm > cap + 1e-9) return { worth: false, net: s, cost: 0, kind: 'walk', text: walkText + heavyNote + ' — far on foot; it may be worth it by car.' };
      return { worth: true, net: s, cost: 0, kind: 'walk', text: walkText + heavyNote };
    }
    var what = ext.mode === 'car' ? 'fuel' : 'fare';
    var cost = Math.max(0, U.num(ext.mode === 'car' ? ext.fuelCost : ext.fare, U.num(ext.cost, 0)));
    var net = s - cost;
    if (onWay || cost < 0.0005) {
      if (s < rule - 1e-9) return { worth: false, net: net, cost: cost, kind: ext.mode, text: 'Saves ' + U.dt(s) + ' with no extra distance, less than your ' + U.dt(rule) + ' rule for an extra stop.' };
      return { worth: true, net: net, cost: cost, kind: ext.mode, text: 'Saves ' + U.dt(s) + ' with no extra distance on your usual trip: worth it.' };
    }
    if (s <= cost + 1e-9) return { worth: false, net: net, cost: cost, kind: ext.mode, text: 'Saves ' + U.dt(s) + ' but the extra ' + what + ' costs ' + U.dt(cost) + ': not worth the trip.' };
    var sum = U.dt(s) + ' saved − ' + U.dt(cost) + ' ' + what + ' = ' + U.dt(net) + ' net';
    if (net < rule - 1e-9) return { worth: false, net: net, cost: cost, kind: ext.mode, text: sum + ': less than your ' + U.dt(rule) + ' rule, not worth the trip.' };
    return { worth: true, net: net, cost: cost, kind: ext.mode, text: sum + ': worth the trip.' };
  }

  /** The official fuel type whose price this is (to keep the source with a prefilled price), or null. */
  function officialFuel(price) {
    var p = num(price);
    if (p === null) return null;
    for (var i = 0; i < FUEL.types.length; i++) if (Math.abs(FUEL.types[i].price - p) < 0.0005) return FUEL.types[i];
    return null;
  }

  var api = {
    DEFAULTS: DEFAULTS, THRESHOLDS: THRESHOLDS, LEGACY_THRESHOLD: LEGACY_THRESHOLD, HEAVY_KG: HEAVY_KG, MODE_LABEL: MODE_LABEL, FUEL: FUEL,
    pointFrom: pointFrom, distanceKm: distanceKm, branchOf: branchOf, pointOf: pointOf, homeOf: homeOf, threshold: threshold, settings: settings, perKmOf: perKmOf,
    context: context, extra: extra, travel: travel, tour: tour, heavyKg: heavyKg, verdict: verdict, officialFuel: officialFuel
  };
  TS.trip = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
