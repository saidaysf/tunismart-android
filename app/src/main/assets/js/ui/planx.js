/* TuniSmart UI — "Deals for your list" and the ways to buy the list, on the Plan (upgrade, track C).
   Html from engine results only (TS.promos.evaluate, TS.scenarios.compare); nothing is shown when there is nothing real.
   Buttons use existing handlers (open-item, open-product, price-edit in sheets.js) and deal-branch below, which is drawn
   only when the branch sheet (track B) is loaded. A failure here never breaks the Plan: the block is left out. */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, UI = TS.ui;
  var esc = UI.esc;
  var TOP = 3;        // deals shown before "n more"
  var MAX_SHOPS = 3;  // per-shop trip verdicts
  var MAX_DIM = 8;    // promotions not counted, listed with their reason

  function money(n, d) { return U.dt(n, d); }
  function dt2(n) { return U.dt(n, 2); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function sellersOf(s) { var m = {}; (s.sellers || []).forEach(function (x) { if (x && !x.deleted) m[x.id] = x; }); return m; }
  function shop(m, id) { return m[id] ? m[id].name : 'another shop'; }
  function day(iso) { return TS.prices && TS.prices.dayLabel ? TS.prices.dayLabel(iso) : String(iso); }
  function statusChip(st) { var V = TS.views; return V && V.statusChip ? V.statusChip(st) : ''; }
  /** Where the price comes from: its status chip (source and age). A shop catalogue's current offer says so even before
      the price module knows the 'official' kind (track A2b: there it reads "Entered"); an old one keeps its "Old price". */
  function sourceChip(d, m) {
    var st = d.status;
    if (d.feed && st && st.current && st.kind === 'user') return '<span class="chip">' + esc(shop(m, d.sellerId)) + ' catalogue</span>';
    return statusChip(st);
  }
  function pad(n) { return ('0' + n).slice(-2); }
  function logError(e) { if (root.console && root.console.error) root.console.error('planx:', e && e.stack ? e.stack : e); }
  /** Promotions announced by the shops' catalogues that have not started (track A2a), when the feed module is loaded. */
  function upcomingSource() {
    var F = TS.pricefeed;
    return F && F.upcomingFor ? function (ids) { return F.upcomingFor(ids); } : null;
  }
  function canPickBranch() { return !!(TS.branchsheet && TS.branchsheet.open); }

  function checkedText(v) {
    if (v === null || v === undefined || v === '') return '';
    var d = new Date(isFinite(Number(v)) ? Number(v) : v);
    if (isNaN(d.getTime())) return '';
    if (U.isoDate(d) === U.isoDate(new Date())) return 'checked today ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    return 'checked ' + day(U.isoDate(d));
  }
  function validityChip(d) {
    // A promotion that has not started: its first day is said once, by its status chip ("Not active yet · from …") or else
    // by its reason ("From … — not active yet").
    if (d.verdict === 'upcoming') return '';
    if (!d.validTo) return '';
    if (d.validToAssumed) return '<span class="chip">end date not known</span>';
    if (d.daysLeft === 0) return '<span class="chip warn">last day today</span>';
    // A published promotion's status chip already gives its last day ("Verified promotion · until 2 Jan", track A2b): said once,
    // unless it ends within two days (then the warning colour says so).
    if (!d.expiresSoon && d.status && d.status.promoVerified) return '';
    return '<span class="chip' + (d.expiresSoon ? ' warn' : '') + '">until ' + esc(day(d.validTo)) + '</span>';
  }
  function tagChips(d) {
    var out = [];
    if (!d.onList) out.push(d.lowAtHome ? 'low at home' : 'watched');
    if (d.kind === 'conditional' && d.loyalty) out.push(d.met ? 'with ' + d.loyalty : 'needs ' + d.loyalty);
    (d.tags || []).forEach(function (t) { if (t !== 'card') out.push(t); });
    if (d.days && TS.promos && TS.promos.daysText) out.push(TS.promos.daysText({ days: d.days }));
    return out.map(function (t) { return '<span class="chip">' + esc(t) + '</span>'; }).join('');
  }
  function titleBtn(d, m) {
    var act = d.itemId ? 'open-item' : 'open-product', id = d.itemId || d.productId;
    return '<button class="deal-title" data-action="' + act + '" data-id="' + esc(id) + '"><b>' + esc(d.title) + '</b> <span class="small muted">· ' + esc(shop(m, d.sellerId)) + '</span></button>';
  }
  /** A counted deal: what it is, how it compares, its price status, validity and tags, and the money saved. */
  function dealRow(d, i, m) {
    // "≈" unless the saving rests on current prices on both sides (the promotion's and the one it is compared with).
    var sure = d.firm !== undefined ? !!d.firm : !!(d.status && d.status.current);
    return '<div class="deal"><span class="deal-rank">' + (i + 1) + '</span><div class="deal-body">' + titleBtn(d, m) +
      '<p>' + esc(d.text) + '</p>' + (d.verdict === 'weak' && d.reason ? '<p class="muted">' + esc(d.reason) + '</p>' : '') +
      '<div class="chips">' + sourceChip(d, m) + validityChip(d) + tagChips(d) + '<span class="chip green">save ' + (sure ? '' : '≈ ') + dt2(d.saving) + '</span></div>' +
      // (28/12) running low at home and not on the list: added in one tap
      (d.lowAtHome && !d.onList ? '<div class="btns"><button class="btn soft small" data-action="tip-add" data-id="' + esc(d.productId) + '">Add to list</button></div>' : '') + '</div></div>';
  }
  /** A promotion not counted (fake, not needed, card not confirmed, not started): with the reason. */
  function dimRow(d, mark, m) {
    var review = d.verdict === 'conditional' && d.recId ? ' <button class="linkbtn" data-action="price-edit" data-id="' + esc(d.recId) + '">We qualify? Edit the price</button>' : '';
    var why = String(d.reason || d.text || '');
    // (not started: the status chip already gives the first day — "From 30 Dec — " is not said again)
    if (d.verdict === 'upcoming' && d.status && d.status.kind === 'upcoming' && /^From [^—]+ — /.test(why)) why = why.replace(/^From [^—]+ — /, '');
    return '<div class="deal dim"><span class="deal-rank">' + mark + '</span><div class="deal-body">' + titleBtn(d, m) +
      '<p>' + (d.offer ? '<span class="muted">' + esc(d.offer) + '</span> — ' : '') + esc(why) + review + '</p>' +
      '<div class="chips">' + sourceChip(d, m) + validityChip(d) + '</div></div></div>';
  }
  /** (A1) A shop's verdict weighs its deals alone; the plan weighs the whole list. Where the two would read differently,
      the plan's choice is said: it stops there anyway (for its other items too), or it buys those items elsewhere.
      (This card is the first one on the Plan, drawn above the summary and the stops: "the plan below".) */
  function planNote(b, deals, plan, m) {
    if (!plan || !plan.stops) return '';
    var at = {}, n = 0;
    plan.stops.forEach(function (st) { (st.lines || []).forEach(function (l) { at[l.itemId] = st.sellerId; if (st.sellerId === b.sellerId) n++; }); });
    var worth = !!(b.verdict && b.verdict.worth);
    if (n && !worth) return ' The plan below stops there anyway, for ' + plural(n, 'item') + '.';
    if (n || !worth) return '';
    var where = [], k = 0;
    deals.forEach(function (d) {
      var x = d.sellerId === b.sellerId && d.itemId ? at[d.itemId] : null;
      if (!x || x === b.sellerId) return;
      k++;
      if (where.indexOf(x) === -1) where.push(x);
    });
    return ' The plan below does not stop there' + (k ? ': it buys ' + (k === b.deals ? (k === 1 ? 'that item' : 'those items') : k + ' of them') + ' at ' +
      where.map(function (x) { return shop(m, x); }).join(' and ') : '') + '.';
  }
  function shopBox(b, m, note) {
    var cls = b.trip && b.trip.walking ? 'walk' : b.verdict && b.verdict.worth ? 'good' : 'bad';
    return '<div class="deal-shop ' + cls + '"><b>' + esc(shop(m, b.sellerId)) + ': ' + plural(b.deals, 'deal') + ' = ' + money(b.saving) + '</b>' + esc(b.verdict ? b.verdict.text : '') + esc(note || '') +
      (canPickBranch() ? ' <button class="linkbtn" data-action="deal-branch" data-seller="' + esc(b.sellerId) + '">Choose the branch</button>' : '') + '</div>';
  }

  /** The card at the top of the Plan; '' when no promotion concerns the list (or when anything fails: never the Plan). */
  function dealsHtml(plan, s) {
    try { return dealsBody(plan, s); } catch (e) { logError(e); return ''; }
  }
  function dealsBody(plan, s) {
    if (!plan || !s || !TS.promos || !TS.promos.evaluate) return '';
    var ev = TS.promos.evaluate(s, plan.listId, { plan: plan, upcoming: upcomingSource() });
    if (!ev || (!ev.deals.length && !ev.ignored.length && !ev.upcoming.length)) return '';
    var m = sellersOf(s), checked = checkedText(ev.checkedAt);
    var h = '<div class="card deals"><div class="row between"><b>' + (ev.deals.concat(ev.ignored).some(function (d) { return d.lowAtHome; }) ? 'Deals for your list and your stock' : 'Deals for your list') + '</b>' + (checked ? '<span class="small muted">' + esc(checked) + '</span>' : '') + '</div>' +
      // (the order of TS.promos: the money saved, weighed as spec §4 asks — promos.scoreOf)
      '<p class="small muted deal-intro">' + (ev.deals.length ? plural(ev.watched, 'item') + ' checked against the prices of ' + plural(ev.shops, 'shop') +
        '. Ranked by money saved, weighed by the discount, essentials, your list, other deals at the same shop, expiry and how sure the saving is.'
        : 'No promotion saves money on this list right now.') + '</p>';
    h += ev.deals.slice(0, TOP).map(function (d, i) { return dealRow(d, i, m); }).join('');
    var rest = ev.deals.slice(TOP), parts = [];
    if (rest.length) parts.push(rest.length + ' more');
    if (ev.ignored.length) parts.push(ev.ignored.length + ' not counted');
    if (ev.upcoming.length) parts.push(ev.upcoming.length + ' coming soon');
    if (parts.length) {
      h += '<details class="more"><summary>' + parts.join(' · ') + '</summary>' +
        rest.map(function (d, i) { return dealRow(d, i + TOP, m); }).join('') +
        ev.ignored.slice(0, MAX_DIM).map(function (d) { return dimRow(d, '✕', m); }).join('') +
        (ev.ignored.length > MAX_DIM ? '<p class="small muted">and ' + (ev.ignored.length - MAX_DIM) + ' more not counted.</p>' : '') +
        ev.upcoming.map(function (d) { return dimRow(d, '↗', m); }).join('') + '</details>';
    }
    var usual = (ev.byShop || []).filter(function (b) { return b.usual; })[0];
    h += (ev.byShop || []).filter(function (b) { return !b.usual; }).slice(0, MAX_SHOPS).map(function (b) { return shopBox(b, m, planNote(b, ev.deals, plan, m)); }).join('');
    if (usual) h += '<p class="small muted deal-usual">At ' + esc(shop(m, usual.sellerId)) + ', your usual shop: ' + plural(usual.deals, 'deal') + ' = ' + money(usual.saving) + ' — no extra trip.</p>';
    return h + '</div>';
  }

  /** The compact comparison in the Plan's summary card; '' when there is nothing to compare (or when anything fails). */
  function scenariosHtml(plan, s) {
    try { return scenariosBody(plan, s); } catch (e) { logError(e); return ''; }
  }
  function scenariosBody(plan, s) {
    if (!plan || !s || !TS.scenarios || !TS.scenarios.compare) return '';
    var list = TS.scenarios.compare(s, plan.listId, plan);
    if (!list || list.length < 2) return '';
    var walking = list.some(function (x) { return x.extra && x.extra.walking; });
    // "Goods": each way's goods without travel (the Plan's "Estimated total" above adds the travel); its travel and net are
    // compared with the usual trip.
    var h = '<details class="more scn-list"><summary>' + list.length + ' ways to buy this list</summary>' +
      '<p class="small muted scn-mode">' + (walking ? 'On foot' : 'Travel by ' + esc(list[0].extra && list[0].extra.mode ? list[0].extra.mode : 'car')) + ' · same items in each, priced as recorded · ' +
        (walking ? 'the walk: compared with your usual trip' : 'travel and net: compared with your usual trip') + '</p>';
    list.forEach(function (sc, i) {
      var other = sc.key !== 'usual';
      // A saving worked out from a total that rests on estimated or older prices (this way's or the usual shop's) is "≈" too,
      // and says how much of it rests on verified prices — none included.
      var ap = sc.approx || list[0].approx ? '≈ ' : '';
      var sure = sc.verifiedItems ? (sc.verifiedSaving > sc.saving + 0.005 ? ' (verified prices save ' + money(sc.verifiedSaving) + '; the others cost ' + money(sc.verifiedSaving - sc.saving) + ' more)' :
        ' (' + money(sc.verifiedSaving) + ' on verified prices)') : ap && sc.saving > 0 ? ' (none on verified prices)' : '';
      var sub = (sc.plan ? 'the plan above' : '') + (sc.plan && sc.sub ? ' · ' : '') + (sc.sub || '');
      h += '<div class="scn' + (sc.best ? ' best' : '') + '"><div class="row between"><b>' + (i + 1) + ' · ' + esc(sc.title) + '</b>' + (sc.best ? '<span class="chip green">best</span>' : '') + '</div>' +
        (sub ? '<div class="small muted">' + esc(sub) + '</div>' : '') +
        '<div class="scn-num">Goods <strong>' + (sc.approx ? '≈ ' : '') + money(sc.total) + '</strong>' +
        (other ? ' · ' + (sc.saving >= 0 ? 'saves ' + ap + money(sc.saving) : 'costs ' + ap + money(-sc.saving) + ' more') +
          sure + ' · ' + esc(sc.extra.text) +
          (sc.extra.walking ? '' : ' · <strong>net ' + ap + (sc.net >= 0 ? '+' : '−') + money(Math.abs(sc.net)) + '</strong>') : '') +
        ' · ' + plural(sc.stops, 'stop') + '</div></div>';
    });
    // "Go with 2: …" / "Stay at Carrefour: …": the advice in bold, the why after it.
    var why = String(list.reason || ''), cut = why.indexOf(': '), rest = cut > 0 ? why.slice(cut + 2) : '';
    if (why) h += '<p class="small scn-why">' + (cut > 0 ? '<b>' + esc(why.slice(0, cut)) + '.</b> ' + esc(rest.charAt(0).toUpperCase() + rest.slice(1)) : esc(why)) + '</p>';
    return h + '</details>';
  }

  if (UI.onClick) {
    UI.onClick('deal-branch', function (el) {
      var B = TS.branchsheet;
      if (B && B.open) B.open({ sellerId: el.getAttribute('data-seller'), mode: 'pick' });
    });
  }

  TS.planx = { dealsHtml: dealsHtml, scenariosHtml: scenariosHtml, checkedText: checkedText };
})(typeof globalThis !== 'undefined' ? globalThis : this);
