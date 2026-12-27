/* TuniSmart engine — four ways to buy one list (upgrade, track C). Pure: no network, no DOM.
   Built from the plan's own rows (each item's best acceptable price per shop, its rules) with O.optimiseBasket on restricted
   shop pools — no other search:
     1 'usual'    everything at the usual shop;
     2 'usual+1'  the usual shop and the one other shop that nets the most;
     3 'deals'    the usual shop and the shops with a useful deal on the list (TS.promos), as many as the optimiser keeps;
     4 'alt'      everything at the best single other shop that prices at least half of the list;
   and the plan above (app-map §4.6, scenario 2 "the current best plan"): its own shops, each item where the plan buys it —
   'plan' (way 2) when no way above has the same shops, else that way is marked .plan.
   The same items are counted in every scenario: an item a scenario's shops do not price is counted at the usual shop's price
   (or the plan's estimate when the usual shop has none) and the total is marked approximate (≈); items without any price
   are left out of all four and named. Verified saving: items moved off the usual shop priced like for like, current and
   verified / receipt / official at both shops (as the optimiser's comparable savings). Travel against the usual trip, one
   model for all four, the plan's: the route on the map (track B: TS.trip from home and the branches) when the plan uses it
   (home set, the usual shop on the map), else the radial model (O.transportCost).
   Recommendation: the best net, the plan above included, by the plan's own rule — each extra stop, leaving the usual shop
   and each stop outside the preferred shopping area must add at least the extra-stop rule; a way with more stops than the
   trip settings allow, or (but the plan above) items without a price at its shops, or on foot more than the accepted walk
   out of the way (3 km by default) is not advised; when a way that nets more — the plan above above all — is not advised,
   the reason says why. A saving that rests on estimated or older prices carries "≈" and says how much of it is verified.

   compare(snapshot, listId, plan, { now }) → [scenario] with .recommended (key), .reason, .rule, .usualId, .unpriced
     scenario = { key, title, sub, sellerIds, total (goods only), saving, verifiedSaving, verifiedItems, extra:{ cost, km,
                  minutes, mode, walking, approx, assumed, source, text }, net, stops, extraKm, extraMinutes, unknown,
                  unknownAtUsual, approx, moved, plan, best }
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
  var ORDER = { usual: 0, plan: 1, 'usual+1': 2, deals: 3, alt: 4 };
  var CAR_KMH = 30;         // "about n min" by car, taxi or louage without the map (TS.trip's carKmh)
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
    // (minutes on foot at the walking speed; by car, taxi or louage at TS.trip's car speed, as on the map)
    var walking = t.mode === 'walk', carKmh = U.num(T && T.DEFAULTS && T.DEFAULTS.carKmh, CAR_KMH) || CAR_KMH;
    var kmh = walking ? U.num(t.walkKmh, 4.5) || 4.5 : carKmh;
    return idsList.map(function (ids) {
      var x = O.transportCost(ids, sellers, t);
      return { source: 'plan', km: x.km, cost: x.cost, minutes: x.km / kmh * 60, walking: walking, mode: t.mode || 'car',
        assumed: x.assumedDistance.length > 0 };
    });
  }
  function extraOf(a, base) {
    var km = a.km - base.km, minutes = a.minutes !== null && base.minutes !== null ? a.minutes - base.minutes : null;
    var cost = a.walking ? 0 : a.cost - base.cost;
    if (Math.abs(km) < 0.05) km = 0;
    if (Math.abs(cost) < 0.0005) cost = 0;
    var word = a.source === 'trip' && a.mode === 'car' ? 'fuel' : 'travel';
    // The extra time, on foot and by car alike (spec §7: additional distance and time).
    var time = km > 0 && minutes !== null && Math.round(minutes) >= 1 ? ' (about ' + Math.round(minutes) + ' min)' : '';
    var text;
    if (a.walking) text = km > 0 ? '+' + trim(km) + ' km on foot' + time : km < 0 ? trim(-km) + ' km less on foot' : 'no extra walking';
    else if (km === 0 && cost === 0) text = 'no extra travel';
    else text = (km > 0 ? '+' + trim(km) + ' km' + time + ' · ' : km < 0 ? trim(-km) + ' km less · ' : '') + word + ' ' + (cost < 0 ? '−' + dt(-cost) : dt(cost));
    return { cost: cost, km: km, minutes: minutes === null ? null : Math.round(minutes), mode: a.mode, walking: a.walking, approx: true,
      assumed: !!(a.assumed || base.assumed), source: a.source, word: word, text: text + (a.assumed ? ' (distance assumed)' : '') };
  }

  function measure(r, rows, ref, usual) {
    var goods = 0, unknown = 0, atUsual = 0, approx = false, vs = 0, vn = 0, moved = 0;
    rows.forEach(function (row) {
      var sid = r.lines[row.id], c = sid ? row.bySeller[sid] : null;
      if (!c) { goods += ref[row.id]; unknown++; if (row.bySeller[usual]) atUsual++; return; }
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
    // The plan above (app-map §4.6, scenario 2 "the current best plan"): its own shops and the shop it buys each item at,
    // measured as every other way is.
    var planLines = {}, planIds = [];
    (plan.stops || []).forEach(function (st) {
      if (!st.lines || !st.lines.length) return;
      planIds.push(st.sellerId);
      st.lines.forEach(function (l) { planLines[l.itemId] = st.sellerId; });
    });
    var rp = planIds.length ? { pool: planIds, res: null, lines: planLines, visited: planIds } : null;
    runs = runs.concat(s2, s4, r3 ? [r3] : [], rp ? [rp] : []);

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
        moved: m.moved, plan: key === 'plan', best: false, lines: r.lines };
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
    seen[out[0].sellerIds.slice().sort().join('|')] = out[0];
    [two, three, four].forEach(function (sc) {
      if (!sc) return;
      var k = sc.sellerIds.slice().sort().join('|');
      if (seen[k]) return;
      seen[k] = sc;
      out.push(sc);
    });
    // The plan above: the way with its shops is marked (the same choice of shop per item), else it is added as way 2.
    if (rp) {
      var pk = planIds.slice().sort().join('|');
      if (seen[pk]) seen[pk].plan = true;
      else out.splice(1, 0, scenario('plan', rp));
    }

    // Titles.
    var U0 = nameOf(sellers, usual);
    out.forEach(function (sc) {
      var extraShops = sc.sellerIds.filter(function (x) { return x !== usual; });
      if (sc.key === 'usual') {
        sc.title = 'Everything at ' + U0;
        sc.sub = 'your usual shop' + (sc.unknown ? ' · ' + plural(sc.unknown, 'item') + ' not priced there: counted at an estimate (≈)' : '');
      } else if (sc.key === 'alt' || (sc.key === 'plan' && sc.sellerIds.length === 1)) {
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
        // (the plan above without the usual shop may leave an item it prices unbought there: counted at its price, ≈)
        if (sc.unknown) sc.sub += ' · ' + plural(sc.unknown, 'item') + ' not priced there: counted at ' + U0 + '’s price' + (sc.unknownAtUsual < sc.unknown ? ' or an estimate' : '') + ' (≈)';
      }
    });
    if (out.length < 2) return empty('No other way to buy this list saves anything.');

    // Recommendation, by the plan's own rule (optimizer.js): from the usual shop, a way wins only when it nets at least the
    // rule more per extra stop, the rule for leaving the usual shop altogether and the rule again for each stop outside the
    // preferred shopping area — so the plan above, the best by that rule, is the advice unless a case below rules it out.
    // A way that leaves items without a price at its shops ("everything at X" counts them at the usual price) is shown,
    // never advised: what those items cost there is not known. (Not the plan above: it has planned them, and says so.)
    var gaps = function (sc) { return !sc.plan && sc.unknownAtUsual > 0; };
    // On foot nothing is charged, so the effort is weighed instead (spec §6): a way that adds more than the walk the
    // household accepts out of its way (track B's setting, 3 km by default) is shown, never advised.
    var cap = PR && PR.walkCapOf ? PR.walkCapOf(s) : 3;
    var far = function (sc) { return !!(sc.extra && sc.extra.walking && sc.extra.km > cap + EPS); };
    // More stops than the trip settings allow (the plan keeps to them): shown, never advised.
    var maxStops = Math.max(1, Math.round(U.num(plan.settings && plan.settings.maxStops, U.num(t.maxStops, 4))));
    var over = function (sc) { return sc.stops > maxStops; };
    var zone = U.key(t.preferredZone || '');
    var outside = function (sc) {
      return zone ? sc.sellerIds.filter(function (x) { var z = sellers[x]; return !!(z && z.type !== 'online' && U.key(z.zone || '') !== zone); }).length : 0;
    };
    var ok = function (sc) { return !gaps(sc) && !far(sc) && !over(sc); };
    var best = out[0];
    var wins = function (sc, than) {
      var needed = Math.max(rule * Math.max(0, sc.stops - than.stops), than.key === 'usual' ? rule : 0) + rule * Math.max(0, outside(sc) - outside(than));
      return sc.net > than.net + EPS && sc.net - than.net >= needed - EPS;
    };
    out.slice().sort(function (a, b) { return a.stops - b.stops || (b.plan ? 1 : 0) - (a.plan ? 1 : 0) || ORDER[a.key] - ORDER[b.key]; }).forEach(function (sc) {
      if (sc !== best && ok(sc) && wins(sc, best)) best = sc;
    });
    best.best = true;
    // Ways that net more than the advice, with why they are not the advice (the plan above apart: said below).
    var others = out.filter(function (sc) { return !sc.plan; });
    var close = others.filter(function (sc) { return sc !== best && ok(sc) && sc.net > best.net + 0.005; }).sort(function (a, b) { return b.net - a.net; })[0] || null; // by less than the rule asks
    var unsure = others.filter(function (sc) { return gaps(sc) && !over(sc) && wins(sc, best); })[0] || null; // would be advised with its prices known
    var distant = others.filter(function (sc) { return far(sc) && !gaps(sc) && !over(sc) && wins(sc, best); })[0] || null; // would be advised if it were nearer
    var many = others.filter(function (sc) { return over(sc) && wins(sc, best); })[0] || null; // would be advised with more stops allowed
    // The plan above, when it nets more than the advice: always named, with why it is not the advice.
    var mine = out.filter(function (sc) { return sc.plan; })[0] || null;
    var mineWhy = mine && mine !== best && mine.net > best.net + 0.005 ? (far(mine) ? 'far' : over(mine) ? 'many' : 'rule') : null;
    // A saving worked out from a total that rests on estimated or older prices (this way's or the usual one's) carries "≈",
    // and the advice says how much of it rests on verified prices — none too (spec §3: an estimate never reads as verified).
    var ap = function (sc) { return sc.approx || out[0].approx ? '≈ ' : ''; };
    // (verified prices can save more than the whole way, when the other moved items cost more: then both parts are said)
    var sure = function (sc) {
      if (!(ap(sc) && sc.saving > 0)) return '';
      if (sc.verifiedItems && sc.verifiedSaving > sc.saving + 0.005) return ' (verified prices save ' + dt(sc.verifiedSaving) + '; the others cost ' + dt(sc.verifiedSaving - sc.saving) + ' more)';
      return ' (' + (sc.verifiedItems ? dt(sc.verifiedSaving) + ' of it' : 'none of it') + ' on verified prices)';
    };
    var named = function (sc) { return sc.title + (sc.plan && sc.key !== 'usual' ? ' (the plan above)' : ''); };
    var idx = out.indexOf(best) + 1, reason;
    if (best.key === 'usual') {
      reason = 'Stay at ' + U0 + ': ' + (close || mineWhy === 'rule' ? 'no other way saves at least ' + dt(rule) + ' per extra stop after travel.'
        : distant || mineWhy === 'far' ? 'the ways that save more are too far out of your way on foot.'
          : many || mineWhy === 'many' ? 'the ways that save more need more stops than your trip settings allow.' : 'no other way saves money after the extra travel.');
    } else if (best.extra.walking) {
      reason = 'Go with ' + idx + ': ' + named(best) + ' saves ' + ap(best) + dt(best.saving) + sure(best) + ' for ' + best.extra.text + '.';
    } else {
      // (as the trip verdicts word it: what the goods save, then what the trip costs on top, then the net)
      var cost = best.extra.cost;
      reason = 'Go with ' + idx + ': ' + named(best) + (best.saving >= 0 ? ' is ' + ap(best) + dt(best.saving) + ' cheaper' + sure(best) : ' costs ' + ap(best) + dt(-best.saving) + ' more') +
        (cost > 0 ? '; the extra ' + best.extra.word + ' costs ' + dt(cost) : cost < 0 ? (best.saving >= 0 ? ' and' : ' but') + ' its trip costs ' + dt(-cost) + ' less' : '') +
        ' — ' + ap(best) + dt(best.net) + ' net.';
    }
    var unsureText = function (sc) { return ' ' + named(sc) + ' could net ' + ap(sc) + dt(sc.net) + ', but ' + plural(sc.unknown, 'item') + ' of this list ' + (sc.unknown === 1 ? 'has' : 'have') + ' no price there.'; };
    var distantText = function (sc) { return ' ' + named(sc) + ' would save ' + ap(sc) + dt(sc.saving) + ' for ' + sc.extra.text + ' — more than ' + trim(cap) + ' km out of your way.'; };
    var manyText = function (sc) { return ' ' + named(sc) + ' would net ' + ap(sc) + dt(sc.net) + ' with ' + plural(sc.stops, 'stop') + ' — more than the ' + maxStops + ' your trip settings allow.'; };
    var closeText = function (sc) {
      var more = sc.stops - best.stops;
      return ' ' + named(sc) + ' nets only ' + ap(sc) + dt(sc.net - best.net) + ' more' +
        (more > 0 ? ' for ' + (more === 1 ? 'one more stop' : more + ' more stops') : sc.sellerIds.indexOf(usual) === -1 && best.sellerIds.indexOf(usual) !== -1 ? ' without your usual shop' : '') +
        ' — below your ' + dt(rule) + ' rule' + (outside(sc) > outside(best) ? ' (counted again for each stop outside your preferred shopping area)' : '') + '.';
    };
    if (unsure) reason += unsureText(unsure);
    if (distant) reason += distantText(distant);
    if (many) reason += manyText(many);
    if (close) reason += closeText(close);
    if (mineWhy) reason += mineWhy === 'far' ? distantText(mine) : mineWhy === 'many' ? manyText(mine) : closeText(mine);
    // The plan above, not the advice and netting no more (it buys an item where a price is known rather than count it at an
    // estimate, or keeps to a rule of the household's products): said.
    else if (mine && mine !== best) {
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
