/* TuniSmart engine — four ways to buy one list (upgrade, track C). Pure: no network, no DOM.
   Built from the plan's own rows (each item's best acceptable price per shop, its rules) with O.optimiseBasket on restricted
   shop pools — no other search:
     1 'usual'    everything at the usual shop;
     2 'usual+1'  the usual shop and the one other shop that nets the most;
     3 'deals'    the usual shop and the shops with a useful deal on the list (TS.promos), as many as the optimiser keeps;
     4 'alt'      everything at the best single other shop that prices at least half of the list.
   The same items are counted in every scenario: an item a scenario's shops do not price is counted at the usual shop's price
   (or the plan's estimate when the usual shop has none) and the total is marked approximate (≈); items without any price
   are left out of all four and named. Verified saving: items moved off the usual shop priced like for like, current and
   verified / receipt / official at both shops (as the optimiser's comparable savings). Travel against the usual trip, one
   model for all four, the plan's: the route on the map (track B: TS.trip from home and the branches) when the plan uses it
   (home set, the usual shop on the map), else the radial model (O.transportCost).
   Recommendation: the best net, except that each extra stop — and leaving the usual shop — must add at least the extra-stop
   rule, and on foot a way more than the accepted walk out of the way (3 km by default) is not advised; when a richer
   scenario nets more but is not advised, the reason says why.

   compare(snapshot, listId, plan, { now }) → [scenario] with .recommended (key), .reason, .rule, .usualId, .unpriced
     scenario = { key, title, sub, sellerIds, total, saving, verifiedSaving, verifiedItems, extra:{ cost, km, minutes, mode,
                  walking, approx, assumed, source, text }, net, stops, extraKm, extraMinutes, unknown, unknownAtUsual,
                  approx, moved, best }
   An empty array when there is nothing to compare (no usual shop, no price at another shop). Memoised per snapshot. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  function need(name, path) { return TS[name] || (typeof require === 'function' ? require(path) : null); }
  var U = need('util', '../core/util.js');
  var O = need('optimizer', './optimizer.js');
  /** Loaded after this file in Node tests run alone; looked up when used. */
  function PROMOS() { return TS.promos || (typeof require === 'function' ? require('./promos.js') : null); }

  var VERIFIED = { verified: 1, receipt: 1, official: 1 };
  var MAX_OTHERS = 8;       // other shops tried for scenarios 2 and 4, ranked by what they could save
  var MAX_DEAL_SHOPS = 3;   // deal shops added to the usual one in scenario 3
  var MIN_COVER = 0.5;      // "everything at X": X prices at least half of the priced items
  var ORDER = { usual: 0, 'usual+1': 1, deals: 2, alt: 3 };
  var EPS = 1e-9;

  function alive(a) { return (a || []).filter(function (d) { return d && !d.deleted; }); }
  function byId(a) { var m = {}; alive(a).forEach(function (d) { m[d.id] = d; }); return m; }
  function dt(n) { return U.dt(n); }
  function trim(n, d) { return String(U.round(n, d === undefined ? 1 : d)).replace(/\.0+$/, ''); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function nameOf(sellers, id) { var s = sellers[id]; return s ? s.name : 'another shop'; }

  function rowsOf(plan) { var r = plan.rows || {}; return Object.keys(r).map(function (k) { return r[k]; }); }
  function pricedRow(r) { return r && r.bySeller && Object.keys(r.bySeller).length > 0; }
  /** The plan's rows with only the pool's prices (copies: the optimiser writes estimate / must on its items). */
  function restricted(rows, pool) {
    return rows.map(function (r) {
      var b = {};
      pool.forEach(function (sid) { if (r.bySeller[sid]) b[sid] = r.bySeller[sid]; });
      return { id: r.id, name: r.name, need: r.need, bySeller: b, mixed: r.mixed, mustCover: r.mustCover,
        preferSeller: r.preferSeller && pool.indexOf(r.preferSeller) !== -1 ? r.preferSeller : null };
    });
  }
  /** One optimiser run on a pool: every stop may be kept (no stop limit, no threshold — the rule is applied afterwards). */
  function run(rows, pool, conv, sellers, t) {
    var tt = Object.assign({}, t, { maxStops: pool.length, minExtraStopSaving: 0 });
    var res = O.optimiseBasket(restricted(rows, pool), { sellersById: sellers, transport: tt, convenientId: conv });
    var lines = {}, visited = [];
    res.stops.forEach(function (st) {
      if (st.lines.length) visited.push(st.sellerId);
      st.lines.forEach(function (l) { lines[l.itemId] = st.sellerId; });
    });
    if (!visited.length) visited = [conv];
    return { pool: pool, res: res, lines: lines, visited: visited };
  }

  /** A price the totals can rest on without an "≈": current, its size measured, not a tag's claim or an assumed card. */
  function firm(c) {
    var o = c.offer || {}, st = o.status || {};
    return !!(c.current && !c.sizeAssumed && !st.claim && !o.conditionAssumed && (!o.derived || o.derived === 'not-qualified'));
  }
  function verified(c) { var st = (c.offer && c.offer.status) || {}; return firm(c) && !!VERIFIED[st.kind]; }

  /** The travel of each way, all with one model — the plan's: the route on the map (TS.trip, track B) when the plan measures
      trips there (home set, the usual shop on the map), else the radial model (O.transportCost: distances per shop, zones,
      cost per stop). Never one way on the map and another radial (the optimiser's own runs may use either: a pool without
      the usual shop is radial there), so the extras compare. idsList: the shops each way visits. */
  function travelsOf(idsList, s, t, sellers, usual, PR) {
    var geo = PR && PR.tripContext ? PR.tripContext(s, usual, sellers) : null, T = TS.trip;
    if (geo) {
      try {
        var out = idsList.map(function (ids) {
          var x = T.extra(ids, Object.assign({}, geo, { withUsual: false }));
          if (!x || !isFinite(U.num(x.km, NaN))) return null;
          var cost = isFinite(U.num(x.tripCost, NaN)) ? U.num(x.tripCost) : U.num(x.km) * U.num(x.perKm, 0);
          return { source: 'trip', km: U.num(x.km), cost: x.walking ? 0 : cost, minutes: isFinite(U.num(x.minutes, NaN)) ? U.num(x.minutes) : null,
            walking: !!x.walking, mode: x.mode || t.mode || 'car', assumed: !!(x.assumedDistance && x.assumedDistance.length) };
        });
        if (out.every(Boolean)) return out;
      } catch (e) { /* the radial model below */ }
    }
    var walking = t.mode === 'walk', kmh = U.num(t.walkKmh, 4.5) || 4.5;
    return idsList.map(function (ids) {
      var x = O.transportCost(ids, sellers, t);
      return { source: 'plan', km: x.km, cost: x.cost, minutes: walking ? x.km / kmh * 60 : null, walking: walking, mode: t.mode || 'car',
        assumed: x.assumedDistance.length > 0 };
    });
  }
  function extraOf(a, base) {
    var km = a.km - base.km, minutes = a.minutes !== null && base.minutes !== null ? a.minutes - base.minutes : null;
    var cost = a.walking ? 0 : a.cost - base.cost;
    if (Math.abs(km) < 0.05) km = 0;
    if (Math.abs(cost) < 0.0005) cost = 0;
    var word = a.source === 'trip' && a.mode === 'car' ? 'fuel' : 'travel';
    var text;
    if (a.walking) text = km > 0 ? '+' + trim(km) + ' km on foot' + (minutes > 0 ? ' (about ' + Math.round(minutes) + ' min)' : '') : km < 0 ? trim(-km) + ' km less on foot' : 'no extra walking';
    else if (km === 0 && cost === 0) text = 'no extra travel';
    else text = (km > 0 ? '+' + trim(km) + ' km · ' : km < 0 ? trim(-km) + ' km less · ' : '') + word + ' ' + (cost < 0 ? '−' + dt(-cost) : dt(cost));
    return { cost: cost, km: km, minutes: minutes === null ? null : Math.round(minutes), mode: a.mode, walking: a.walking, approx: true,
      assumed: !!(a.assumed || base.assumed), source: a.source, word: word, text: text + (a.assumed ? ' (distance assumed)' : '') };
  }

  function measure(r, rows, ref, usual) {
    var goods = 0, unknown = 0, atUsual = 0, approx = false, vs = 0, vn = 0, moved = 0;
    rows.forEach(function (row) {
      var sid = r.lines[row.id];
      if (!sid) { goods += ref[row.id]; unknown++; if (row.bySeller[usual]) atUsual++; return; }
      var c = row.bySeller[sid];
      goods += c.cost;
      if (!firm(c) || row.mixed) approx = true;
      if (sid === usual) return;
      moved++;
      var b = row.bySeller[usual];
      // Verified like for like (the optimiser's comparable savings, on verified, receipt or official prices at both shops).
      if (b && verified(b) && verified(c) && (b.basis || 'm') === (c.basis || 'm') && b.comparable !== false && c.comparable !== false) { vs += b.cost - c.cost; vn++; }
    });
    return { goods: goods, unknown: unknown, atUsual: atUsual, approx: approx || unknown > 0, verifiedSaving: vs, verifiedItems: vn, moved: moved };
  }

  var memo = { key: null, val: null };
  function same(a, b) { if (!a || !b || a.length !== b.length) return false; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }

  function empty(reason) { var a = []; a.recommended = null; a.reason = reason || ''; a.rule = null; a.usualId = null; a.unpriced = 0; return a; }

  function compare(s, listId, plan, opts) {
    opts = opts || {};
    if (!s || !plan || !plan.rows) return empty();
    var now = opts.now || new Date();
    var PR = PROMOS();
    var rule = PR && PR.ruleOf ? PR.ruleOf(s, plan) : Math.max(0, U.num(plan.settings && plan.settings.minExtraStopSaving, 1));
    var key = [listId, U.isoDate(now), rule, (plan.items || []).length, U.round(U.num(plan.total, 0), 3), s.household];
    ['products', 'sellers', 'prices', 'listItems', 'inventory', 'purchases', 'events'].forEach(function (c) { key.push(s[c]); key.push(s[c] ? s[c].length : 0); });
    if (same(key, memo.key)) return memo.val;
    var val = build(s, listId, plan, now, rule, PR);
    memo = { key: key, val: val };
    return val;
  }

  function build(s, listId, plan, now, rule, PR) {
    var usual = plan.baseline ? plan.baseline.sellerId : null, sellers = byId(s.sellers);
    if (!usual || !sellers[usual]) return empty('No usual shop set.');
    var all = rowsOf(plan), rows = all.filter(pricedRow), unpriced = all.length - rows.length;
    if (!rows.length) return empty();
    var hh = s.household || {}, t = Object.assign({}, O.DEFAULT_TRANSPORT, hh.transport || {});
    if (plan.settings && plan.settings.preferredZone !== undefined) t.preferredZone = plan.settings.preferredZone;

    // The price an item is counted at where a scenario's shops do not sell it: the usual shop's, else the plan's estimate.
    var ref = {};
    rows.forEach(function (r) {
      var b = r.bySeller[usual];
      ref[r.id] = b ? b.cost : isFinite(U.num(r.estimate, NaN)) ? U.num(r.estimate) : U.median(U.values(r.bySeller).map(function (c) { return c.cost; })) * 1.05;
    });
    // Other shops in the plan's candidates, ranked by what they could save against those prices.
    var potential = {}, cover = {};
    rows.forEach(function (r) {
      Object.keys(r.bySeller).forEach(function (sid) {
        if (sid === usual || !sellers[sid] || sellers[sid].disabled) return;
        potential[sid] = (potential[sid] || 0) + Math.max(0, ref[r.id] - r.bySeller[sid].cost);
        cover[sid] = (cover[sid] || 0) + 1;
      });
    });
    var others = Object.keys(potential).sort(function (a, b) { return potential[b] - potential[a] || cover[b] - cover[a] || (a < b ? -1 : 1); }).slice(0, MAX_OTHERS);
    if (!others.length) return empty('No price at another shop to compare with.');

    var runs = [], r1 = run(rows, [usual], usual, sellers, t);
    runs.push(r1);
    var s2 = others.map(function (x) { return run(rows, [usual, x], usual, sellers, t); }).filter(function (r) { return r.visited.length > 1; });
    var s4 = others.filter(function (x) { return cover[x] >= Math.max(1, Math.ceil(rows.length * MIN_COVER - EPS)); })
      .map(function (x) { return run(rows, [x], x, sellers, t); });
    // Shops with a useful deal on this list's items (counted by TS.promos), the richest first.
    var dealShops = [], dealItems = {};
    if (PR && PR.evaluate) {
      var ev = PR.evaluate(s, listId, { now: now, plan: plan });
      var dsave = {};
      ev.deals.forEach(function (d) {
        // (active deals on a current price: spec §7 "shops with active verified promotions on list items")
        if (!d.onList || !(d.status && d.status.current) || d.sellerId === usual || !sellers[d.sellerId] || sellers[d.sellerId].disabled) return;
        dsave[d.sellerId] = (dsave[d.sellerId] || 0) + (d.saving || 0);
        (dealItems[d.sellerId] = dealItems[d.sellerId] || {})[d.itemId] = true;
      });
      dealShops = Object.keys(dsave).sort(function (a, b) { return dsave[b] - dsave[a]; }).slice(0, MAX_DEAL_SHOPS);
    }
    var r3 = dealShops.length ? run(rows, [usual].concat(dealShops), usual, sellers, t) : null;
    runs = runs.concat(s2, s4, r3 ? [r3] : []);

    // Travel: one model for every way, the plan's (the map when the plan measures trips there, else the radial model).
    var travels = travelsOf(runs.map(function (r) { return r.visited; }), s, t, sellers, usual, PR);
    runs.forEach(function (r, i) { r.travel = travels[i]; });
    var useTrip = travels[0].source === 'trip';
    var base1 = r1.travel, m1 = measure(r1, rows, ref, usual);

    function scenario(key, r) {
      var m = key === 'usual' ? m1 : measure(r, rows, ref, usual);
      var ex = extraOf(key === 'usual' ? base1 : r.travel, base1);
      if (key === 'usual') ex.text = 'your usual trip';
      var saving = m1.goods - m.goods;
      return { key: key, title: '', sub: '', sellerIds: r.visited.slice(), total: m.goods, saving: Math.abs(saving) < 0.0005 ? 0 : saving,
        verifiedSaving: m.verifiedSaving, verifiedItems: m.verifiedItems, extra: ex, net: key === 'usual' ? 0 : saving - ex.cost,
        stops: r.visited.length, extraKm: ex.km, extraMinutes: ex.minutes, unknown: m.unknown, unknownAtUsual: m.atUsual, approx: m.approx,
        moved: m.moved, best: false, lines: r.lines };
    }
    function bestOf(list) {
      return list.sort(function (a, b) { return b.net - a.net || a.unknown - b.unknown || b.verifiedSaving - a.verifiedSaving; })[0] || null;
    }
    var out = [scenario('usual', r1)];
    var two = bestOf(s2.map(function (r) { return scenario('usual+1', r); }));
    var three = r3 && r3.visited.length > 1 ? scenario('deals', r3) : null;
    var four = bestOf(s4.map(function (r) { return scenario('alt', r); }));
    // The same shops twice are one scenario (kept in this order).
    var seen = {};
    seen[out[0].sellerIds.slice().sort().join('|')] = true;
    [two, three, four].forEach(function (sc) {
      if (!sc) return;
      var k = sc.sellerIds.slice().sort().join('|');
      if (seen[k]) return;
      seen[k] = true;
      out.push(sc);
    });

    // Titles.
    var U0 = nameOf(sellers, usual);
    out.forEach(function (sc) {
      var extraShops = sc.sellerIds.filter(function (x) { return x !== usual; });
      if (sc.key === 'usual') {
        sc.title = 'Everything at ' + U0;
        sc.sub = 'your usual shop' + (sc.unknown ? ' · ' + plural(sc.unknown, 'item') + ' not priced there: counted at an estimate (≈)' : '');
      } else if (sc.key === 'alt') {
        var X = nameOf(sellers, sc.sellerIds[0]);
        sc.title = 'Everything at ' + X;
        sc.sub = sc.unknown ? plural(sc.unknown, 'item') + ' not priced at ' + X + ': counted at ' + U0 + '’s price' + (sc.unknownAtUsual < sc.unknown ? ' or an estimate' : '') + ' (≈)'
          : 'one shop instead of ' + U0;
      } else {
        // (the shops visited, the usual one first — the optimiser may leave it out when the others sell everything for less)
        sc.title = sc.sellerIds.slice().sort(function (a, b) { return (a === usual ? 0 : 1) - (b === usual ? 0 : 1); }).map(function (x) { return nameOf(sellers, x); }).join(' + ');
        // Deals of this list bought in this scenario (the item's line is at the deal's shop).
        var lines = sc.lines, n = 0;
        Object.keys(lines).forEach(function (id) { if (lines[id] !== usual && dealItems[lines[id]] && dealItems[lines[id]][id]) n++; });
        var others = sc.moved - n, at = extraShops.length === 1 ? ' at ' + nameOf(sellers, extraShops[0]) : '';
        sc.sub = sc.key === 'deals' ? 'every useful deal' + (n ? ' (' + plural(n, 'deal') + (others > 0 ? ' and ' + plural(others, 'other item') : '') + ')' : '')
          : n ? plural(n, 'deal') + (others > 0 ? ' and ' + plural(others, 'other item') : '') + at : plural(sc.moved, 'item') + ' cheaper' + at;
      }
    });
    if (out.length < 2) return empty('No other way to buy this list saves anything.');

    // Recommendation: from the usual shop, a scenario wins only when it nets at least the rule more per extra stop
    // (and the rule for leaving the usual shop altogether).
    // A scenario that leaves items without a price at its shops ("everything at X" counts them at the usual price) is shown,
    // never advised: what those items cost there is not known.
    var gaps = function (sc) { return sc.unknownAtUsual > 0; };
    // On foot nothing is charged, so the effort is weighed instead (spec §6): a way that adds more than the walk the
    // household accepts out of its way (track B's setting, 3 km by default) is shown, never advised.
    var cap = PR && PR.walkCapOf ? PR.walkCapOf(s) : 3;
    var far = function (sc) { return !!(sc.extra && sc.extra.walking && sc.extra.km > cap + EPS); };
    var best = out[0];
    var wins = function (sc, than) {
      var needed = rule * Math.max(0, sc.stops - than.stops) + (than.key === 'usual' && sc.key === 'alt' ? rule : 0);
      return sc.net > than.net + EPS && sc.net - than.net >= needed - EPS;
    };
    out.slice().sort(function (a, b) { return a.stops - b.stops || ORDER[a.key] - ORDER[b.key]; }).forEach(function (sc) {
      if (sc !== best && !gaps(sc) && !far(sc) && wins(sc, best)) best = sc;
    });
    best.best = true;
    // A scenario that nets more than the advice, but by less than the rule asks: named, with why it is not the advice.
    var close = out.filter(function (sc) { return sc !== best && !gaps(sc) && !far(sc) && sc.net > best.net + 0.005; }).sort(function (a, b) { return b.net - a.net; })[0] || null;
    var unsure = out.filter(function (sc) { return gaps(sc) && wins(sc, best); })[0] || null; // would be advised with its prices known
    var distant = out.filter(function (sc) { return far(sc) && !gaps(sc) && wins(sc, best); })[0] || null; // would be advised if it were nearer
    var idx = out.indexOf(best) + 1, reason;
    if (best.key === 'usual') {
      reason = 'Stay at ' + U0 + ': ' + (close ? 'no other way saves at least ' + dt(rule) + ' per extra stop after travel.'
        : distant ? 'the ways that save more are too far out of your way on foot.' : 'no other way saves money after the extra travel.');
    } else if (best.extra.walking) {
      reason = 'Go with ' + idx + ': ' + best.title + ' saves ' + dt(best.saving) + ' for ' + best.extra.text + '.';
    } else {
      reason = 'Go with ' + idx + ': ' + best.title + ' saves ' + dt(best.saving) + (best.extra.cost > 0 ? ', ' + dt(best.extra.cost) + ' of it on ' + best.extra.word : '') +
        ' — ' + dt(best.net) + ' net.';
    }
    if (unsure) {
      reason += ' ' + unsure.title + ' could net ' + dt(unsure.net) + ', but ' + plural(unsure.unknown, 'item') + ' of this list ' + (unsure.unknown === 1 ? 'has' : 'have') + ' no price there.';
    }
    if (distant) {
      reason += ' ' + distant.title + ' would save ' + dt(distant.saving) + ' for ' + distant.extra.text + ' — more than ' + trim(cap) + ' km out of your way.';
    }
    if (close) {
      var more = close.stops - best.stops;
      reason += ' ' + close.title + ' nets only ' + dt(close.net - best.net) + ' more' +
        (more > 0 ? ' for ' + (more === 1 ? 'one more stop' : more + ' more stops') : close.key === 'alt' ? ' without your usual shop' : '') + ' — below your ' + dt(rule) + ' rule.';
    }
    // The plan above may differ (it buys an item where a price is known rather than count it at an estimate): said.
    var planIds = (plan.stops || []).filter(function (st) { return st.lines && st.lines.length; }).map(function (st) { return st.sellerId; });
    if (planIds.length && planIds.slice().sort().join('|') !== best.sellerIds.slice().sort().join('|')) {
      // Items the plan buys where this way has no price for them (it counts them at an estimate).
      var also = [];
      plan.stops.forEach(function (st) {
        if (best.sellerIds.indexOf(st.sellerId) !== -1) return;
        st.lines.forEach(function (l) {
          var row = plan.rows[l.itemId];
          if (row && !best.sellerIds.some(function (x) { return row.bySeller[x]; })) also.push(l.name + ' at ' + nameOf(sellers, st.sellerId));
        });
      });
      var bestNames = best.sellerIds.map(function (x) { return nameOf(sellers, x); }).join(' or ');
      reason += ' The plan above goes to ' + planIds.map(function (x) { return nameOf(sellers, x); }).join(' + ') +
        (also.length ? ': it buys ' + also.slice(0, 2).join(', ') + (also.length > 2 ? ' and ' + (also.length - 2) + ' more' : '') + ', which ' + bestNames + ' has no price for' : '') + '.';
    }
    if (out.some(function (sc) { return sc.approx; })) reason += ' ≈ marks totals with estimated or older prices.';
    if (unpriced) reason += ' ' + plural(unpriced, 'item') + ' without any price ' + (unpriced === 1 ? 'is' : 'are') + ' not counted.';
    out.forEach(function (sc) { delete sc.lines; });
    out.recommended = best.key;
    out.reason = reason;
    out.rule = rule;
    out.usualId = usual;
    out.unpriced = unpriced;
    out.useTrip = useTrip;
    return out;
  }

  var api = { VERIFIED: VERIFIED, compare: compare, _reset: function () { memo = { key: null, val: null }; } };
  TS.scenarios = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
