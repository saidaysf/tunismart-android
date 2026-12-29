/* TuniSmart UI — the four screens. Views only render engine results; business rules live in js/engine and js/app. */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, S = TS.store, A = TS.actions, E = TS.engine, CAT = TS.catalog, UNITS = TS.units, INV = TS.inventory, BUD = TS.budget, UI = TS.ui;
  var icon = UI.icon, esc = UI.esc, $ = UI.$;
  var HIDE_PURCHASED_MS = 12 * 3600 * 1000;

  function trimNum(n) { return String(U.round(U.num(n, 0), 3)).replace(/\.0+$/, ''); }
  function money(n, d) { return U.dt(n, d); }
  function monthName(key) { var p = String(key).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); }
  function sellerName(id) { var s = S.get('sellers', id); return s ? s.name : 'Unknown shop'; }
  // As the engine's context (household, products, stock): cat rations and estimates match the Home screen.
  function ctxNow() { return A.stockContext(); }

  /** A price's status: green for a price seen in the shop, on a receipt or published by the shop as current (official, verified
      promotion); warn for website (indicative), old and community prices and estimates; plain for "entered" and "not active yet".
      With the shop, a household price at a local shop says "Entered by you", in plain grey (never official-looking). */
  function statusChip(st, seller) {
    if (!st) return '';
    var k = st.kind, P = TS.prices;
    var local = !!(seller && P && P.isLocalSeller && P.isLocalSeller(seller) && (k === 'verified' || k === 'user'));
    var cls = local ? '' : k === 'verified' || k === 'receipt' || k === 'official' ? 'green' : (k === 'historical' || k === 'estimate' || k === 'online') ? 'warn' : '';
    var label = seller && TS.prices && TS.prices.localLabel ? TS.prices.localLabel(st, seller) : st.label;
    return '<span class="chip ' + cls + '">' + esc(label) + '</span>';
  }
  /** Where the Plan's prices come from besides the household, for the honesty line under it: the shops whose prices read
      online are used in this plan, or are read on this phone (a feed switched on, with prices); and whether Open Prices
      community prices are. { shops: [names], pages: [names], community: bool } — empty without such prices. shops: a feed reads
      them; pages: only prices the household saved from a shop's web page (indicative; no catalogue is connected for them). */
  function liveFeeds(plan) {
    var PF = TS.pricefeed, out = { shops: [], pages: [], community: false }, seen = {}, srcs = [];
    try { srcs = TS.sources && TS.sources.list ? TS.sources.list() || [] : []; } catch (e) { srcs = []; }
    // (integration) prices saved from shops' web pages share the feed 'page': each shop is named, not only the first one
    function feedKey(r) { return r.feed === 'page' ? 'page|' + (r.sellerId || '') : r.feed; }
    function add(r) {
      if (!r || !r.feed || seen[feedKey(r)] || (r.source !== 'official' && r.source !== 'online' && r.source !== 'community')) return;
      seen[feedKey(r)] = true;
      if (r.source === 'community') { out.community = true; return; }
      var s = srcs.filter(function (x) { return x && x.feed === r.feed; })[0], name = s && s.name ? s.name : sellerName(r.retailer || r.sellerId);
      var list = r.feed === 'page' ? out.pages : out.shops;
      if (list.indexOf(name) === -1) list.push(name);
    }
    if (plan && plan.stops) plan.stops.forEach(function (st) { (st.lines || []).forEach(function (l) { add(l.offer && l.offer.rec); }); });
    if (PF) S.all('prices').forEach(function (r) {
      if (!r.feed || seen[feedKey(r)]) return;
      var on = false;
      try { on = PF.enabled ? PF.enabled(r.feed) !== false : true; } catch (e) { on = false; }
      if (on) add(r);
    });
    out.pages = out.pages.filter(function (n) { return out.shops.indexOf(n) === -1; });
    return out;
  }
  function liveFeedNames(plan) { var f = liveFeeds(plan); return f.shops.concat(f.pages); }
  function andList(xs) { return xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]; }
  /** The honesty line under the Plan (ui-smoke reads "no live shop catalogue" in it). */
  function sourcesLine(plan, partner) {
    var f = liveFeeds(plan), who = 'what you and ' + partner + ' recorded';
    if (!f.shops.length && !f.pages.length && !f.community) return 'Prices come only from ' + who + ' — no live shop catalogue is connected.';
    var from = [who];
    if (f.shops.length) from.push('prices read online for ' + andList(f.shops));
    if (f.pages.length) from.push('prices you saved from the website' + (f.pages.length === 1 ? ' of ' : 's of ') + andList(f.pages) + ' (indicative)');
    if (f.community) from.push('Open Prices (shared by other shoppers, shown as old prices)');
    return 'Prices come from ' + andList(from) + ' — no live shop catalogue is connected' + (f.shops.length ? ' for the other shops.' : '.');
  }
  function verdictChip(v) {
    if (!v) return '';
    var cls = v.verdict === 'genuine' ? 'green' : (v.verdict === 'not-a-deal' || v.verdict === 'risky') ? 'red' : 'warn';
    return '<span class="chip ' + cls + '">' + esc(v.label) + '</span>';
  }
  function qtyParts(qty, unit) {
    var c = UNITS.canon(unit) || 'unit';
    var u = c === 'unit' || c === 'pack' ? '' : c === 'l' ? 'L' : c === 'dozen' ? 'dz' : c;
    return { n: trimNum(qty), u: u };
  }
  /** An own photo with no copy on this phone and none in the household's storage: the camera (a tap opens Camera and
      Find in the item's sheet), never an empty picture. */
  function noPhotoThumb(product) {
    return '<button class="thumb-btn" data-action="view-photo" data-id="' + esc(product.id) + '" aria-label="No photo of ' + esc(product.name) + ' on this phone" style="color:var(--muted)">' + icon('camera') + '</button>';
  }
  function thumb(product, cls) {
    if (!product || !product.imageId) return '';
    var IMG = TS.images, img = S.get('images', product.imageId);
    if (IMG.onlyHere && IMG.onlyHere(img) && !IMG.cachedUrl(product.imageId)) {
      if (IMG.notHere(product.imageId)) return noPhotoThumb(product);
      // Not looked for yet: shown if this phone has it, else the item's buttons become the camera once the look-up says so.
      IMG.localUrl(product.imageId).then(function (u) {
        // Still missing when the look-up answers (the photo may have reached the household's storage meanwhile).
        var cur = S.get('products', product.id);
        if (u || !cur || cur.imageId !== product.imageId || !IMG.onlyHere(S.get('images', cur.imageId)) || IMG.cachedUrl(cur.imageId) || !root.document || !document.querySelectorAll) return;
        var btns = document.querySelectorAll('.thumb-btn');
        for (var i = 0; i < btns.length; i++) if (btns[i].getAttribute('data-id') === product.id) btns[i].outerHTML = noPhotoThumb(cur);
      });
    }
    var suggested = img && img.match !== 'confirmed';
    return '<button class="thumb-btn" data-action="view-photo" data-id="' + esc(product.id) + '" aria-label="Photo of ' + esc(product.name) + '">' +
      '<img class="thumb' + (suggested ? ' suggested' : '') + (cls ? ' ' + cls : '') + '" data-img="' + esc(product.imageId) + '" alt=""></button>';
  }

  // ======================= LISTS (reference screen) =======================
  function shareState() {
    var st = TS.sync.status();
    var map = { local: ['Local only', ''], 'signed-out': ['Sign in to share', 'warn'], 'no-household': ['Not shared yet', 'warn'], connecting: ['Connecting…', ''],
      live: ['Live', 'live'], offline: ['Offline' + (st.pending ? ' · ' + st.pending + ' to sync' : ''), 'warn'], error: ['Sync problem', 'warn'] };
    return { state: st.state, text: (map[st.state] || map.local)[0], cls: (map[st.state] || map.local)[1], detail: st.detail };
  }
  function members() {
    var hh = S.household(), me = S.memberId();
    var all = hh.members || {};
    return { me: all[me] || { name: S.profile().name || 'Me' }, others: Object.keys(all).filter(function (k) { return k !== me && k !== 'me' && !all[k].left; }).map(function (k) { return Object.assign({ id: k }, all[k]); }) };
  }
  /** The picture of the partner set from this phone (Sharing sheet): its id in this phone's photo store, or null. Kept on
      this phone only (never synced, saved in backups); shown only while there is one partner (partnerInfo). */
  function partnerPhoto() { var id = S.meta('partnerPhoto', null); return id && typeof id === 'string' ? id : null; }
  /** The partner as this phone shows them: the only other member, or before anyone joined the partner still to come
      (named in Settings). Null with two or more other members. own = their own photo, picture = this phone's of them. */
  function partnerInfo() {
    var mm = members(), m = mm.others[0] || null, label = S.household().partnerLabel || 'Hubby';
    if (mm.others.length > 1) return null;
    var n = m && m.name ? String(m.name).trim() : ''; // "Me" / "Member" are not names (as on the list)
    return { member: m, name: n && !/^(me|member)$/i.test(n) ? m.name : label, own: (m && m.photoImageId) || null, picture: partnerPhoto() };
  }
  /** The first of `ids` (one person's pictures, best first) that is on this phone now, or null (initials). The ones before
      it are looked for, and `again` runs when one arrives; a picture that cannot be read leaves the next one. */
  function shownPhoto(ids, again) {
    var shown = null;
    ids.some(function (id) {
      if (!id) return false;
      if (TS.images.cachedUrl(id)) { shown = id; return true; }
      try { TS.images.url(id).then(function () { if (TS.images.cachedUrl(id)) again(); }, function () { /* initials stay */ }); } catch (e) { /* storage unreadable: initials */ }
      return false;
    });
    return shown;
  }
  function avatar(m, partner) {
    var inner = m && m.photoImageId ? '<img data-img="' + esc(m.photoImageId) + '" alt="">' : esc(UI.initials(m && m.name));
    return '<button class="avatar' + (partner ? ' partner' : '') + '" data-action="open-share" aria-label="' + esc((m && m.name) || 'Profile') + '">' + inner + '</button>';
  }
  function renderShare() {
    var hh = S.household();
    var sh = shareState();
    var mm = members();
    var live = TS.sync.ready() && mm.others.length > 0;
    var label = hh.partnerLabel || 'Hubby';
    // A member who never set a name is stored as "Me" / "Member": show the partner's name from Settings instead.
    function named(m) { var n = m && m.name ? String(m.name).trim() : ''; return n && !/^(me|member)$/i.test(n) ? m : Object.assign({}, m, { name: label }); }
    var partner = mm.others[0] ? named(mm.others[0]).name : label;
    var pill = $('syncPill'), problem = S.storageProblem ? S.storageProblem() : null;
    if (problem) {
      // Storage first: the couple must know when changes may not be kept on this phone. The pill retries.
      $('shareLabel').textContent = 'Storage problem — changes may not be kept';
      pill.textContent = 'Retry';
      pill.className = 'sync-pill warn';
      pill.title = problem.text;
      pill.setAttribute('data-action', 'storage-retry');
    } else {
      $('shareLabel').textContent = (live ? 'Shared with ' : 'Share with ') + partner;
      var photos = TS.sync.status().photos || 0;
      pill.textContent = sh.text + (photos && (sh.state === 'offline' || sh.state === 'error') ? ' · ' + photos + ' photo' + (photos === 1 ? '' : 's') + ' to send' : '');
      pill.className = 'sync-pill ' + sh.cls;
      pill.title = sh.detail || '';
      pill.setAttribute('data-action', 'open-share');
    }
    // An avatar photo is shown once it is on this phone; until then the initials (never an empty circle). The partner's
    // own photo comes first, then the picture of them set on this phone (`fallback`, only while there is one partner).
    function face(m, partnerFace, fallback) {
      return avatar(Object.assign({}, m, { photoImageId: shownPhoto([m && m.photoImageId, fallback], renderShare) }), partnerFace);
    }
    var pic = mm.others.length < 2 ? partnerPhoto() : null;
    // Before anyone joined, a picture of the partner stands for them (the row is about whom the list is shared with).
    var people = mm.others.length ? mm.others.map(function (m) { return face(named(m), true, pic); }).join('') : pic ? face({ name: label }, true, pic) : face(mm.me, false);
    $('sharePeople').innerHTML = people + '<button class="add-person" data-action="open-share" aria-label="Invite ' + esc(hh.partnerLabel || 'your partner') + '">' + icon('plus') + '</button>';
    UI.hydrate($('sharePeople'));
  }

  /** The exact choices picked for a list item in the Add Items suggestions (A.addChosen): its variant (variantOverride) and
      pack size (packOverride {qty, unit}) — [{ what: 'variant'|'pack', text }]. The plan buys only those (E.overridesFor);
      a size the plan leaves aside (the product's price limit is kept in another unit) is not shown as a restriction. */
  function pickedChoices(it) {
    var out = [];
    if (!it) return out;
    var v = it.variantOverride ? String(it.variantOverride).trim() : '';
    if (v) out.push({ what: 'variant', text: v });
    var po = it.packOverride;
    if (po && U.num(po.qty, 0) > 0 && UNITS.canon(po.unit)) {
      var b = UNITS.toBase(U.num(po.qty), po.unit);
      var ov = E && E.overridesFor ? E.overridesFor(it, it.productId ? S.get('products', it.productId) : null) : null;
      if (b.base !== 'pack' && b.qty > 0 && (!E || !E.overridesFor || (ov && ov.packMin !== undefined))) out.push({ what: 'pack', text: UNITS.fmtBase(b.qty, b.base) });
    }
    return out;
  }
  function itemRow(it, ctx, inv, snap) {
    var p = S.get('products', it.productId);
    var q = qtyParts(it.qty, it.unit);
    var sub = [];
    if (!it.done && p) {
      var dup = INV.duplicateCheck(p, inv, ctx);
      if (dup.level === 'plenty' || dup.level === 'some') sub.push('<span class="chip warn">At home: ' + esc(stockQty(dup.stock.qty, dup.stock.base, dup.estimated)) + '</span>'); // an estimate says so
    }
    // A promotion that really saves on this item (track C: TS.promos, counted deals only), as the shop advertises it.
    var tag = !it.done && snap ? TS.promos.tagFor(it, snap) : null;
    if (tag) sub.push('<span class="chip deal-tag' + (tag.kind === 'deal' ? ' green' : '') + '">' + esc(tag.text) + '</span>');
    if (it.brandOverride) sub.push('<span class="chip">' + esc(it.brandOverride) + '</span>');
    // (integration, track A1) the variant and pack size picked in the suggestions restrict the plan: shown, cleared in the item sheet
    pickedChoices(it).forEach(function (c) { sub.push('<span class="chip">' + esc(c.text) + '</span>'); });
    if (it.note) sub.push(esc(it.note));
    if (it.done && it.doneBy && it.doneBy !== S.memberId()) { var who = (S.household().members || {})[it.doneBy]; if (who) sub.push('Got by ' + esc(who.name)); }
    return '<li class="item' + (it.done ? ' done' : '') + '" data-id="' + esc(it.id) + '">' + thumb(p) +
      '<button class="item-main" data-action="open-item" data-id="' + esc(it.id) + '"><span class="item-text"><span class="item-name">' + esc(it.name) + '</span>' +
      (sub.length ? '<span class="item-sub">' + sub.join(' ') + '</span>' : '') + '</span></button>' +
      '<span class="item-qty">' + esc(q.n) + (q.u ? '<small>' + esc(q.u) + '</small>' : '') + '</span>' +
      '<button class="qbtn plus" data-action="qty" data-dir="1" data-id="' + esc(it.id) + '" aria-label="More ' + esc(it.name) + '">' + icon('plusc') + '</button>' +
      '<button class="qbtn minus" data-action="qty" data-dir="-1" data-id="' + esc(it.id) + '" aria-label="Less ' + esc(it.name) + '">' + icon('minusc') + '</button></li>';
  }

  function renderLists() {
    var listId = A.activeListId();
    var list = listId ? S.get('lists', listId) : null;
    $('listTitle').textContent = list ? list.name : 'My list';
    renderShare();
    var ctx = ctxNow(), inv = S.all('inventory'), snap = listId && TS.promos && TS.promos.tagFor ? S.snapshot() : null;
    var items = listId ? A.itemsOf(listId).filter(function (i) { return !(i.purchased && Date.now() - (i.purchasedAt || 0) > HIDE_PURCHASED_MS); }) : [];
    var open = items.filter(function (i) { return !i.done; }), done = items.filter(function (i) { return i.done; });
    var html = open.map(function (it) { return itemRow(it, ctx, inv, snap); }).join('');
    if (done.length) {
      html += '<li class="done-head"><span>In the trolley · ' + done.length + '</span><button class="linkbtn" data-action="clear-bought">Clear</button></li>';
      html += done.map(function (it) { return itemRow(it, ctx, inv); }).join('');
    }
    if (!items.length) html = '<li class="list-empty"><b>Your list is empty</b>Type above — for example <em>tomatoes 2 kg, milk x3, javel</em>. Separate items with commas or new lines.</li>';
    $('items').innerHTML = html;
    UI.hydrate($('items'));
  }

  // Add bar: free text, several items at once.
  function bindAddBar() {
    var form = $('addForm'), ta = $('addInput');
    function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(120, ta.scrollHeight) + 'px'; }
    // A known brand typed with the product ("Lait Délice" → Lait) is named as the item has it now ("Lait (Délice)"):
    // a brand someone chose for it before stays, so that one is named.
    function itemLabel(r) { var b = r.brand && r.item ? r.item.brandOverride : ''; return r.product.name + (b ? ' (' + b + ')' : ''); }
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : submit(); } });
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    function submit() {
      var text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      var listId = A.activeListId() || A.createList('Home Staples List').id;
      var res = A.addFromText(text, listId);
      ta.value = ''; grow();
      if (!res.length) return;
      var atHome = res.filter(function (r) { return r.stock && (r.stock.level === 'plenty' || r.stock.level === 'some'); });
      var merged = res.filter(function (r) { return r.merged; });
      if (res.length === 1 && atHome.length) {
        var r = res[0];
        UI.toast('Already at home: ' + stockQty(r.stock.stock.qty, r.stock.stock.base, r.stock.estimated) + ' of ' + r.product.name, r.merged ? null : 'Remove', r.merged ? null : function () { A.removeItem(r.item.id); });
      } else if (res.length === 1 && merged.length) UI.toast(itemLabel(res[0]) + ' was already on the list — quantity updated');
      else if (res.length === 1 && res[0].brand) UI.toast('Added ' + itemLabel(res[0]));
      else UI.toast('Added ' + res.length + ' item' + (res.length > 1 ? 's' : '') + (atHome.length ? ' · ' + atHome.length + ' already at home' : '') + (merged.length ? ' · ' + merged.length + ' merged' : ''));
      res.forEach(function (r) { if (r.created) TS.images.autoSuggest(r.product); });
    }
  }

  UI.onClick('qty', function (el) {
    var r = A.stepQty(el.getAttribute('data-id'), Number(el.getAttribute('data-dir')));
    if (r && r.removed) UI.toast('Removed ' + r.item.name, 'Undo', function () { A.restoreItem(r.item); });
  });
  UI.onClick('clear-bought', function () {
    var listId = A.activeListId();
    var done = A.itemsOf(listId).filter(function (i) { return i.done; });
    A.clearBought(listId);
    UI.toast('Cleared ' + done.length + ' item' + (done.length === 1 ? '' : 's'), 'Undo', function () { done.forEach(A.restoreItem); });
  });
  UI.onClick('view-photo', function (el) {
    var p = S.get('products', el.getAttribute('data-id'));
    if (!p || !p.imageId) return;
    var img = S.get('images', p.imageId) || {};
    TS.images.url(p.imageId).then(function (u) {
      if (!u) {
        var IMG = TS.images;
        UI.toast(IMG.unavailableText ? IMG.unavailableText(img) : 'Photo not on this phone', null, null, 6000);
        // A photo nobody can send to this phone: the item's sheet offers Camera, Upload and Find instead.
        if (IMG.onlyHere && IMG.onlyHere(img) && UI.sheetKey() !== 'product:' + p.id && TS.sheets) TS.sheets.openProduct(p.id, null);
        return;
      }
      var sub = img.source === 'photo' ? 'Your photo' : img.match === 'confirmed' ? 'Confirmed by your household' : (img.matchLabel || 'Suggested') + ' — not confirmed, may differ from your product';
      UI.openViewer(u, p.name + (p.brand ? ' · ' + p.brand : ''), sub);
    });
  });

  // ======================= PLAN (cart) =======================
  /** (integration, track B) The plan's extra trip compared with the usual one (home → usual shop → home), measured on the
      map (plan.trip: the home and the shops' places are known): "+5.2 km by car, about 10 min more than your usual trip";
      '' when trips are not measured on the map (the radial model, whose texts stay as they were). Straight lines × a road
      factor: an estimate, said with "about". */
  function tripLine(plan) {
    var x = plan && plan.trip;
    if (!x || !isFinite(U.num(x.extraKm, NaN))) return '';
    var km = U.num(x.extraKm, 0);
    if (km <= 0.05) return 'no extra distance compared with your usual trip';
    var how = x.walking ? 'on foot' : x.mode === 'car' ? 'by car' : 'by ' + String(x.label || x.mode || 'car').toLowerCase();
    return '+' + trimNum(U.round(km, 1)) + ' km ' + how + ', about ' + Math.max(1, Math.round(U.num(x.extraMinutes, 0))) + ' min more than your usual trip';
  }
  /** What one stop adds to the rest of the plan on the map (stop.detour, track B): "adds 1.2 km on foot (about 16 min)",
      "adds 2.1 km (0.380 DT)"; '' when not measured on the map or when the stop is on the way. */
  function detourText(d) {
    if (!d || !isFinite(U.num(d.km, NaN)) || U.num(d.km, 0) <= 0.05) return '';
    var t = 'adds ' + trimNum(U.round(U.num(d.km), 1)) + ' km';
    if (d.walking) return t + ' on foot (about ' + Math.max(1, Math.round(U.num(d.minutes, 0))) + ' min)';
    return t + ' (' + money(Math.max(0, U.num(d.cost, 0))) + ')';
  }
  function lineMeta(l) {
    var o = l.offer, parts = [];
    if (o.loose) parts.push(UNITS.fmtBase(l.bought, o.pack.base));
    else if (o.pack.base === 'pack') parts.push(l.packs + (l.packs === 1 ? ' pack' : ' packs'));
    else parts.push((l.packs > 1 ? l.packs + ' × ' : '') + UNITS.fmtBase(o.pack.qty, o.pack.base));
    if (o.brand) parts.push(o.brand + (o.variant ? ' ' + o.variant : ''));
    // Unit price actually paid on this line (computed by the optimiser): below a multi-buy's quantity it is the regular price.
    var perUse = o.uses && l.need.base === o.uses.base, known = l.unitCost !== undefined && l.unitCost !== null;
    var unit = known ? l.unitBase : perUse ? o.uses.base : o.pack.base;
    var up = UNITS.unitPriceLabels(known ? l.unitCost : perUse ? o.perUse : o.unitPrice, unit)[0];
    // A price per pack compared as the product's usual pack size: no per-kg/L figure is shown, it would rest on that assumption.
    if (up && unit !== 'pack' && !l.sizeAssumed) parts.push(up);
    return parts.join(' · ');
  }
  /** Chips for a Plan line's promotion: ended (priced at the regular price), a quantity to buy, a card / minimum-spend
      condition, a card price not counted. They may wrap: the line keeps its width at 320 px. */
  function promoChips(l) {
    var o = l.offer, flags = (l.promoVerdict && l.promoVerdict.flags) || [], out = [];
    var more = flags.filter(function (f) { return f.code === 'requires-extra'; })[0], cond = flags.filter(function (f) { return f.code === 'conditional'; })[0];
    // (integration, track A2b) a single-day or weekday offer on another day has not ended: "not valid today"
    if (o.derived && o.derived !== 'not-qualified') out.push(o.promoState === 'not-today' ? 'promo not valid today — regular price' : 'promo ended — regular price');
    if (more && more.minPacks) out.push('Requires buying ' + more.minPacks);
    if (cond) { var c = cond.condition || 'a card or minimum spend'; out.push('Only with: ' + (c.length > 40 ? c.slice(0, 39) + '…' : c)); }
    if (o.ifQualified) out.push('card price not counted');
    return out.map(function (t) { return '<span class="chip warn" style="white-space:normal">' + esc(t) + '</span>'; }).join('');
  }
  function tipHtml(t) {
    var actions = '';
    if (t.action && t.action.kind === 'swap' && t.action.brand) actions += '<button class="btn soft small" data-action="tip-swap" data-id="' + esc(t.itemId) + '" data-brand="' + esc(t.action.brand) + '">Use ' + esc(t.action.brand) + '</button>';
    if (t.action && t.action.kind === 'remove') actions += '<button class="btn soft small" data-action="tip-skip" data-id="' + esc(t.itemId) + '" data-amount="' + esc(t.saving || 0) + '">Skip — use what we have</button>';
    if (t.action && t.action.kind === 'reduce' && t.action.qty > 0) actions += '<button class="btn soft small" data-action="tip-reduce" data-id="' + esc(t.itemId) + '" data-qty="' + esc(t.action.qty) + '" data-unit="' + esc(t.action.unit || '') + '" data-amount="' + esc(t.saving || 0) + '">Buy ' + esc(UNITS.fmtQty(t.action.qty, t.action.unit)) + ' instead</button>';
    if (t.action && t.action.kind === 'add') actions += '<button class="btn soft small" data-action="tip-add" data-id="' + esc(t.productId) + '"' + (t.action.qty > 0 ? ' data-qty="' + esc(t.action.qty) + '" data-unit="' + esc(t.action.unit || '') + '">Add ' + esc(UNITS.fmtQty(t.action.qty, t.action.unit)) : '>Add to list') + '</button>';
    if (t.action && t.action.kind === 'edit-price' && t.action.recId) actions += '<button class="btn soft small" data-action="price-edit" data-id="' + esc(t.action.recId) + '">Review price</button>';
    if (t.action && t.action.kind === 'price' && t.itemId) actions += '<button class="btn soft small" data-action="add-price" data-id="' + esc(t.itemId) + '">Add price</button>';
    if (t.itemId) actions += '<button class="btn quiet small" data-action="open-item" data-id="' + esc(t.itemId) + '">Details</button>';
    actions += '<button class="btn quiet small" data-action="tip-hide" data-key="' + esc(tipKey(t)) + '">Hide</button>';
    var ic = { swap: 'swap', brand: 'award', seller: 'store', stock: 'box', bulk: 'box', promo: 'tag', timing: 'clock', where: 'store', restock: 'alert', season: 'leaf' }[t.type] || 'info';
    return '<div class="tip"><div class="tip-ic">' + icon(ic) + '</div><div><b>' + esc(t.title) + '</b><p>' + esc(t.text) + '</p><div class="tip-actions">' + actions + '</div></div></div>';
  }
  // t.code tells apart tips of one type for the same item (a promotion verdict, "Only if you qualify"…): hiding one keeps the others.
  function tipKey(t) { return t.type + (t.code ? '/' + t.code : '') + ':' + (t.itemId || t.productId || '') + ':' + U.isoDate(new Date()); }

  function renderCart() {
    var el = $('view-cart');
    var listId = A.activeListId();
    var list = listId ? S.get('lists', listId) : null;
    var snap = listId ? S.snapshot() : null;
    var plan = listId ? E.planList(snap, listId, { includeDone: true }) : null;
    TS.views.lastPlan = plan;
    var hh = S.household();
    var head = '<header class="page-head"><div><h1>Shopping plan</h1><p>' + esc(list ? list.name : 'No list') + (plan ? ' · ' + plan.items.length + ' item' + (plan.items.length === 1 ? '' : 's') : '') + '</p></div>' +
      '<div class="row"><button class="icon-btn" data-action="share-plan" aria-label="Send the list">' + icon('share') + '</button>' +
      '<button class="icon-btn" data-action="open-trip-settings" aria-label="Trip settings">' + icon('route') + '</button></div></header>';
    if (!plan || !plan.items.length) {
      el.innerHTML = head + '<div class="section"><div class="empty"><b>Nothing to buy</b>Add items on the Lists tab and the best way to buy them appears here.</div>' +
        (TS.promosheet ? TS.promosheet.summaryHtml('plan') : '') + '</div>';
      return;
    }
    var stops = plan.stops.filter(function (s) { return s.lines.length; });
    var conv = plan.baseline ? sellerName(plan.baseline.sellerId) : null;
    var h = '<div class="section">';
    // --- deals for this list (track C, TS.planx): nothing when no promotion concerns it
    if (TS.planx && TS.planx.dealsHtml) h += TS.planx.dealsHtml(plan, snap);
    // --- every promotion read (28/12, TS.promosheet): those for the list, the stock and what the household buys, then all
    if (TS.promosheet) h += TS.promosheet.summaryHtml('plan');
    // --- summary. As in the list sent with Send: the total covers priced items only, '≈' when a line rests on an estimate,
    // an old price or a price worked out from a tag (or an item is only estimated), and the items with no price are counted.
    var unsure = plan.uncovered.length, noPrice = plan.unpriced.length, approx;
    // A card deal not confirmed is costed at a real regular price (its own status says how sure that is); a card price used
    // because no regular price is recorded assumes the household qualifies, so it is not a firm price.
    stops.forEach(function (st) { st.lines.forEach(function (l) { if ((l.offer.derived && l.offer.derived !== 'not-qualified') || l.offer.conditionAssumed || !(l.status && l.status.current)) unsure++; }); });
    approx = unsure ? '≈ ' : '';
    h += '<div class="card"><div class="small muted">Estimated total</div><div class="big">' + approx + money(plan.total) + '</div>' +
      '<div class="small muted" style="margin-top:2px">goods ' + money(plan.goods + plan.estimatedGoods) + ' · travel ' + money(plan.transport.cost) + (plan.transport.km ? ' (' + trimNum(U.round(plan.transport.km, 1)) + ' km, ' + plan.transport.stops + ' stop' + (plan.transport.stops === 1 ? '' : 's') + ')' : '') + '</div>' +
      (noPrice ? '<div class="small muted">For ' + (plan.items.length - noPrice) + ' of ' + plan.items.length + ' items — ' + noPrice + ' with no price ' + (noPrice === 1 ? 'is' : 'are') + ' not included.</div>' : '');
    if (plan.savings && stops.length && !(stops.length === 1 && stops[0].sellerId === plan.baseline.sellerId)) {
      // Savings count only like-for-like items with current prices at both shops; say what was left out.
      var left = [], nOld = plan.savings.oldPriceItems || 0, nMix = (plan.savings.mixedItems || 0) + (plan.savings.unsizedItems || 0);
      if (nOld) left.push(nOld + ' item' + (nOld === 1 ? '' : 's') + ' with old or estimated prices');
      if (nMix) left.push(nMix + ' item' + (nMix === 1 ? '' : 's') + ' whose pack sizes can’t be compared');
      // On the map (track B, plan.trip) the extra distance and time are said too; on foot nothing is paid for travel.
      var tl = tripLine(plan), onFootFree = plan.trip && plan.trip.walking && Math.abs(U.num(plan.savings.extraTransport, 0)) < 0.0005;
      if (plan.savings.net > 0.05) h += '<p class="small" style="margin:10px 0 0"><b>Saves ≈ ' + money(plan.savings.net) + '</b> compared with buying everything at ' + esc(conv) + ' (' + money(plan.savings.gross) + ' cheaper goods, ' + (onFootFree ? 'no travel cost on foot' : money(plan.savings.extraTransport) + ' extra travel') + (tl ? '; ' + esc(tl) : '') + '). Estimate from ' + plan.savings.comparableItems + ' item' + (plan.savings.comparableItems === 1 ? '' : 's') + ' priced at both' + (left.length ? '; not counted: ' + left.join(' and ') : '') + '.</p>';
      else if (left.length) h += '<p class="small muted" style="margin:10px 0 0">No saving claimed against ' + esc(conv) + ': ' + left.join(' and ') + '.</p>';
    } else if (plan.baseline && stops.length === 1 && stops[0].sellerId === plan.baseline.sellerId) {
      // Only a claim when other shops' prices were actually compared for this list.
      h += '<p class="small muted" style="margin:10px 0 0">' + (plan.comparedShops > 0 ? esc(conv) + ' alone is the best plan: other shops would not save at least ' + money(plan.settings.minExtraStopSaving, 1) + ' per extra stop after travel.'
        : 'No prices from other shops for this list yet — add some to compare.') + '</p>';
    }
    var kinds = plan.confidence.kinds, kc = [];
    [['verified', 'verified', 'green'], ['official', 'official', 'green'], ['receipt', 'from receipts', 'green'], ['user', 'entered', ''], ['online', 'online (indicative)', 'warn'],
      ['historical', 'old', 'warn'], ['estimate', 'estimates', 'warn']].forEach(function (k) {
      if (kinds[k[0]]) kc.push('<span class="chip ' + k[2] + '">' + kinds[k[0]] + ' ' + k[1] + '</span>');
    });
    if (plan.unpriced.length) kc.push('<span class="chip red">' + plan.unpriced.length + ' without price</span>');
    if (kc.length) h += '<div class="chips" style="margin-top:10px">' + kc.join('') + '</div>';
    // --- the ways to buy this list, compact (track C, TS.planx): nothing when there is no other shop to compare
    if (TS.planx && TS.planx.scenariosHtml) h += TS.planx.scenariosHtml(plan, snap);
    h += '<details class="more"><summary>Payment &amp; budget</summary>' +
      '<div class="kv"><span>Pluxee usable here</span><b>' + money(plan.pluxee.suggested) + '</b></div>' +
      '<div class="kv"><span>Pluxee left this month</span><b>' + money(plan.pluxee.remaining) + '</b></div>' +
      '<div class="kv"><span>Cash / card needed</span><b>≈ ' + money(plan.cashEstimate + plan.transport.cost) + '</b></div>' +
      '<div class="kv"><span>Budget left after this trip' + (noPrice ? ' (priced items only)' : '') + '</span><b>' + approx + money(plan.budgetLeft - plan.total) + '</b></div>' +
      (plan.transport.assumedDistance.length ? '<p class="small muted">Distance unknown for ' + plan.transport.assumedDistance.map(function (id) {
        // Shops of the preferred shopping area are assumed nearer (half the default distance).
        var km = (plan.transport.assumedKm || {})[id], defKm = U.num((hh.transport || {}).defaultDistanceKm, 3);
        return esc(sellerName(id)) + (km !== undefined && Math.abs(km - defKm) > 1e-9 ? ' (' + trimNum(km) + ' km, in your shopping area)' : '');
      }).join(', ') + ' — assumed ' + trimNum(U.num((hh.transport || {}).defaultDistanceKm, 3)) + ' km. Set it in trip settings.</p>' : '') +
      '</details></div>';
    // --- tips
    var hidden = S.meta('hiddenTips', {}) || {};
    var tips = plan.tips.filter(function (t) { return !hidden[tipKey(t)]; });
    // Money first: only tips that save money or prevent a bad buy are shown up front; the rest stay one tap away.
    var main = tips.filter(function (t) { return t.saving > 0.05 || t.type === 'promo' || t.type === 'stock'; }).slice(0, 2);
    var more = tips.filter(function (t) { return main.indexOf(t) === -1; });
    h += main.map(tipHtml).join('');
    if (more.length) h += '<details class="more"><summary>' + more.length + ' more suggestion' + (more.length === 1 ? '' : 's') + '</summary>' + more.map(tipHtml).join('') + '</details>';
    // --- stops
    stops.forEach(function (st, i) {
      var s = st.seller || {};
      var meta = [st.lines.length + ' item' + (st.lines.length === 1 ? '' : 's'), money(st.subtotal)];
      // On the map (track B): what this stop adds to the trip, and on foot the weight to carry from it.
      var dt = detourText(st.detour);
      if (dt) meta.push(dt);
      if (st.detour && st.detour.walking && TS.trip && TS.trip.heavyKg) {
        var kg = TS.trip.heavyKg(st.lines);
        if (kg >= U.num(TS.trip.HEAVY_KG, 5)) meta.push('heavy items: about ' + Math.round(kg) + ' kg to carry');
      }
      if (st.netGain !== null && st.netGain > 0.05) meta.push('worth ' + money(st.netGain, 2) + ' after travel' + (st.oldLines ? ' (unconfirmed prices)' : ''));
      if (st.pluxeeEligible > 0) meta.push('Pluxee OK');
      h += '<div class="stop"><div class="stop-head"><span class="stop-num">' + (i + 1) + '</span><div><b>' + esc(s.name || 'Shop') + '</b><small>' + esc(meta.join(' · ')) + '</small></div></div>';
      st.lines.forEach(function (l) {
        var it = plan.rows[l.itemId] ? plan.rows[l.itemId].item : S.get('listItems', l.itemId) || {};
        h += '<div class="pline' + (it.done ? ' done' : '') + '"><button class="check" data-action="toggle-done" data-id="' + esc(l.itemId) + '" aria-label="' + (it.done ? 'Not in trolley' : 'In trolley') + ': ' + esc(l.name) + '">' + (it.done ? icon('check') : '') + '</button>' +
          '<button class="pinfo" data-action="open-item" data-id="' + esc(l.itemId) + '"><span class="pname">' + esc(l.name) + '</span><span class="pmeta">' + esc(lineMeta(l)) + '</span>' +
          // "size unknown": this price was compared with prices of another basis (packs of unknown size against kg/L…)
          '<span class="chips">' + statusChip(l.status, s) + verdictChip(l.promoVerdict) + promoChips(l) + (l.sizeUnknown ? '<span class="chip warn">size unknown</span>' : '') + '</span></button><span class="pcost">' + money(l.cost) + '</span></div>';
      });
      h += '</div>';
    });
    // --- items with no usable price (excluded from the total) and items only priced at shops outside the plan (estimated)
    var whyExcluded = plan.excludedReasons || {}, pricedAt = plan.uncoveredInfo || {};
    [[plan.unpriced, plan.excluded && plan.excluded.length ? 'No usable price' : 'No price yet', 'Not included in the total. Add a price you saw, or look it up online.', function (id) {
      return whyExcluded[id] ? ' · Price recorded but excluded — ' + whyExcluded[id] : '';
    }],
     [plan.uncovered, 'Not priced at these shops', 'Included in the total as an estimate (median of the other shops you recorded).', function (id) {
      var u = pricedAt[id];
      return u ? ' · ' + (u.shops === 1 ? 'Only priced at ' : 'Priced at ') + sellerName(u.sellerId) + (u.extraTravel > 0.005 ? ' (+' + money(u.extraTravel, 2) + ' travel)' : '') : '';
    }]].forEach(function (grp) {
      if (!grp[0].length) return;
      h += '<div class="card flat"><b class="small">' + grp[1] + '</b><p class="small muted" style="margin:4px 0 6px">' + grp[2] + '</p>';
      grp[0].forEach(function (id) {
        var row = plan.rows[id], it = row ? row.item : S.get('listItems', id);
        if (!it) return;
        h += '<div class="pline' + (it.done ? ' done' : '') + '" style="padding-left:0;padding-right:0"><button class="check" data-action="toggle-done" data-id="' + esc(id) + '" aria-label="In trolley: ' + esc(it.name) + '">' + (it.done ? icon('check') : '') + '</button>' +
          '<button class="pinfo" data-action="open-item" data-id="' + esc(id) + '"><span class="pname">' + esc(it.name) + '</span><span class="pmeta">' + esc(UNITS.fmtQty(it.qty, it.unit) + (plan.estimates[id] ? ' · ≈ ' + money(plan.estimates[id]) : '') + grp[3](id)) + '</span></button>' +
          '<button class="btn soft small" data-action="add-price" data-id="' + esc(id) + '">Add price</button></div>';
      });
      h += '</div>';
    });
    h += '<button class="btn primary full" data-action="finish-trip">' + icon('check') + 'Finish trip</button>';
    // Stays true: it names the shops whose prices read online are in this plan or read on this phone (a feed on, with prices).
    h += '<p class="small muted" style="text-align:center">' + esc(sourcesLine(plan, hh.partnerLabel || 'your partner')) + '</p></div>';
    el.innerHTML = head + h;
    UI.hydrate(el);
  }

  UI.onClick('toggle-done', function (el) {
    var it = S.get('listItems', el.getAttribute('data-id'));
    if (it) A.setDone(it.id, !it.done);
  });
  UI.onClick('tip-swap', function (el) {
    var brand = el.getAttribute('data-brand');
    if (!brand) return; // an empty brand override would be ignored by the plan
    A.updateItem(el.getAttribute('data-id'), { brandOverride: brand });
    UI.toast('Plan updated with ' + brand);
  });
  UI.onClick('tip-skip', function (el) {
    // Said as the engine counts it (BUD.creditedAvoided): once for the same stock, and not if it is bought within 2 weeks.
    var amount = U.num(el.getAttribute('data-amount'), 0);
    function credited() { return BUD.creditedAvoided(S.all('events'), S.all('purchases')).length; }
    var before = credited();
    var it = A.skipBecauseInStock(el.getAttribute('data-id'), amount);
    if (!it) return;
    UI.toast('Removed ' + it.name + (!(amount > 0) ? '' : credited() > before ? ' — an estimated avoided purchase (not counted if you buy it within 2 weeks)' : ' — already counted as avoided for this stock'));
  });
  UI.onClick('tip-add', function (el) {
    // Restock tips and Home's "Running low" carry the quantity to buy (next week's use, whole packs).
    var pid = el.getAttribute('data-id'), listId = A.activeListId(), q = U.num(el.getAttribute('data-qty'), 0), u = el.getAttribute('data-unit') || null;
    var had = S.all('listItems').some(function (i) { return i.listId === listId && i.productId === pid && !i.done; });
    var it = A.addProductToList(pid, listId, q > 0 ? q : null, q > 0 ? u : null);
    UI.toast(!it ? 'Could not add it' : had ? it.name + ' is already on the list' : 'Added ' + it.name + ' (' + UNITS.fmtQty(it.qty, it.unit) + ') to the list');
  });
  UI.onClick('tip-reduce', function (el) {
    // Said as the engine counts it (BUD.creditedAvoided), like "Already at home — skip"; an unpriced cut saves nothing.
    var amount = U.num(el.getAttribute('data-amount'), 0);
    function credited() { return BUD.creditedAvoided(S.all('events'), S.all('purchases')).length; }
    var before = credited();
    var it = A.reduceBecauseInStock(el.getAttribute('data-id'), U.num(el.getAttribute('data-qty'), 0), el.getAttribute('data-unit') || null, amount);
    if (it) UI.toast(it.name + ': ' + UNITS.fmtQty(it.qty, it.unit) + ' to buy' + (!(amount > 0) ? '' : credited() > before
      ? ' — the part at home is an estimated avoided purchase (not counted if you buy more within 2 weeks)' : ' — the part at home was already counted as avoided'));
  });
  UI.onClick('tip-hide', function (el) { var h = Object.assign({}, S.meta('hiddenTips', {}) || {}); h[el.getAttribute('data-key')] = 1; S.setMeta('hiddenTips', h); });
  UI.onClick('share-plan', function () {
    // Plan the list that is open now (the Plan tab may never have been opened, or may show another list),
    // keeping items already in the trolley like the Plan tab does.
    var listId = A.activeListId(), list = listId ? S.get('lists', listId) : null;
    var plan = listId ? E.planList(S.snapshot(), listId, { includeDone: true }) : null;
    if (!plan || !plan.items.length) { UI.toast('The list is empty — nothing to send'); return; }
    var lines = [(list ? list.name : 'Shopping list') + ' — TuniSmart'], priced = 0, unsure = 0;
    function tick(it) { return it && it.done ? '✓ ' : '• '; }
    plan.stops.filter(function (s) { return s.lines.length; }).forEach(function (st) {
      lines.push('', (st.seller ? st.seller.name : 'Shop') + ':');
      st.lines.forEach(function (l) {
        var it = plan.rows[l.itemId].item, s = l.status || {};
        var cond = ((l.promoVerdict && l.promoVerdict.flags) || []).filter(function (f) { return f.code === 'conditional'; })[0];
        // Say how sure each price is: an estimate or an old price is never sent as the shop's current price. A card /
        // minimum-spend deal not confirmed keeps the label's regular price: that promotion has not ended.
        var how = l.offer.derived && l.offer.derived !== 'not-qualified' ? (l.offer.promoState === 'not-today' ? 'regular price: its promotion is not valid today — check it' : 'regular price worked out from an ended promotion — check it')
          : l.offer.conditionAssumed ? 'no regular price recorded, so the card price is used'
          : !s.current ? String(s.label || 'price not confirmed').toLowerCase() : '';
        var deal = l.offer.ifQualified ? 'card price not counted' : cond ? 'only with ' + (cond.condition || 'a card or minimum spend') : '';
        priced++;
        if (how) unsure++;
        lines.push(tick(it) + l.name + ' — ' + lineMeta(l) + (how ? ' · ' + how : '') + (deal ? ' · ' + deal : '') + ' (≈ ' + money(l.cost) + ')');
      });
    });
    [[plan.uncovered, 'Not priced at these shops (estimated in the total):'], [plan.unpriced, 'No price yet (not in the total):']].forEach(function (grp) {
      var rows = grp[0].map(function (id) { return plan.rows[id]; }).filter(Boolean);
      if (!rows.length) return;
      lines.push('', grp[1]);
      rows.forEach(function (r) { lines.push(tick(r.item) + r.item.name + ' ' + UNITS.fmtQty(r.item.qty, r.item.unit) + (grp[0] === plan.uncovered && plan.estimates[r.id] ? ' (≈ ' + money(plan.estimates[r.id]) + ', estimate)' : '')); });
    });
    var covered = priced + plan.uncovered.length;
    lines.push('', 'Estimated total ≈ ' + money(plan.total) + ' for ' + covered + ' of ' + plan.items.length + ' item' + (plan.items.length === 1 ? '' : 's') +
      (plan.transport.cost > 0 ? ', travel ≈ ' + money(plan.transport.cost) + ' included' : ''));
    if (plan.unpriced.length) lines.push(plan.unpriced.length + ' item' + (plan.unpriced.length === 1 ? ' has' : 's have') + ' no price and ' + (plan.unpriced.length === 1 ? 'is' : 'are') + ' not included.');
    if (unsure + plan.uncovered.length) lines.push((unsure + plan.uncovered.length) + ' of the prices ' + (unsure + plan.uncovered.length === 1 ? 'is an estimate or old' : 'are estimates or old') + ' — check them in the shop.');
    UI.native.share('Shopping list', lines.join('\n'));
  });

  // ======================= HOME (stock, meals, cats) =======================
  /** A stock quantity. Estimates (use since the lot was last counted) are rounded and marked — never shown as counted. */
  function stockQty(q, base, estimated) {
    if (!estimated) return UNITS.fmtBase(U.round(q, 3), base);
    var m = base === 'kg' || base === 'l';
    var r = m ? (q < 1 ? Math.round(q * 100) / 100 : Math.round(q * 10) / 10) : q < 1 ? Math.round(q * 2) / 2 : Math.round(q);
    return (r > 0 ? '≈ ' + UNITS.fmtBase(r, base) : '< ' + UNITS.fmtBase(m ? 0.01 : 0.5, base)) + ' (est.)';
  }
  function dayMonth(iso) { return U.parseDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); }
  function renderHome() {
    var el = $('view-home');
    var hi = E.homeInsights(S.snapshot(), new Date());
    var listId = A.activeListId();
    var h = '<header class="page-head"><div><h1>At home</h1><p>Stock worth ≈ ' + money(hi.stockValue, 1) + '</p></div>' +
      '<button class="icon-btn" data-action="add-stock" aria-label="Add to stock">' + icon('plus') + '</button></header><div class="section">';
    // Expired lots first (never counted as stock): thrown away, or still good (a new best-before date in the product sheet).
    var soon = (hi.expired || []).concat(hi.expiring);
    if (soon.length) {
      h += '<div class="section-title">Use soon</div><div class="card">';
      soon.forEach(function (x) {
        var d = x.daysLeft, p = x.product || { name: x.entry.name }, id = esc(x.entry.id);
        h += '<div class="inv"><button class="pinfo" data-action="open-product" data-id="' + esc(x.entry.productId) + '"><span class="pname">' + esc(p.name) + '</span><span class="pmeta">' +
          esc(stockQty(x.qtyBase, x.base, x.estimated) + ' · ' + (d < 0 ? 'expired ' + (-d) + ' d ago' : d === 0 ? 'expires today' : 'use within ' + d + ' d')) + '</span></button>' +
          (x.expired ? '<button class="btn quiet small" data-action="stock-wasted" data-id="' + id + '">Thrown away</button><button class="btn quiet small" data-action="lot-edit" data-id="' + id + '">Still good</button>'
            : '<button class="btn quiet small" data-action="used-up" data-id="' + id + '">Used up</button>') + '</div>';
      });
      h += '</div>';
    }
    var low = hi.low.filter(function (x) { return !S.all('listItems').some(function (i) { return i.listId === listId && i.productId === x.product.id && !i.done; }); });
    // (28/12) the shops' promotions for the list, what is running low and what the household buys
    if (TS.promosheet) h += TS.promosheet.summaryHtml('home');
    if (low.length) {
      h += '<div class="section-title">Running low</div><div class="card">';
      low.slice(0, 8).forEach(function (x) {
        var rq = x.restock; // next week's use plus a margin, in whole packs
        h += '<div class="inv"><button class="pinfo" data-action="open-product" data-id="' + esc(x.product.id) + '"><span class="pname">' + esc(x.product.name) + '</span><span class="pmeta">' +
          (x.coverageDays !== null ? 'about ' + Math.max(0, Math.round(x.coverageDays)) + ' days left' + (x.estimated ? ' (estimated)' : '') : 'at your reorder level') +
          (TS.promosheet ? (function (t) { return t ? ' · ' + esc(t) : ''; })(TS.promosheet.productLine(x.product.id)) : '') + '</span></button>' +
          '<button class="btn soft small" data-action="tip-add" data-id="' + esc(x.product.id) + '"' + (rq ? ' data-qty="' + esc(rq.qty) + '" data-unit="' + esc(rq.unit) + '">Add ' + esc(rq.label) : '>Add to list') + '</button></div>';
      });
      h += '</div>';
    }
    h += mealsCard() + catsCard();
    // stock: one row per product and place (estimated remaining, days of use, earliest best-before)
    h += '<div class="section-title">Stock<span class="small muted">' + hi.entries.length + ' item' + (hi.entries.length === 1 ? '' : 's') + '</span></div>';
    if (!hi.entries.length) h += '<div class="card flat"><p class="small muted" style="margin:0">Nothing recorded yet. Finishing a shopping trip adds what you bought here automatically, or tap + to add what is already in your cupboards.</p></div>';
    CAT.LOCATIONS.forEach(function (loc) {
      var rows = hi.byLocation[loc.key];
      if (!rows || !rows.length) return;
      rows.sort(function (a, b) { return a.product.name.localeCompare(b.product.name); });
      h += '<details class="card" style="padding:4px 15px"' + (rows.length <= 6 ? ' open' : '') + '><summary class="row between" style="padding:10px 0;cursor:pointer;list-style:none"><b>' + esc(loc.label) + '</b><span class="small muted">' + rows.length + '</span></summary>';
      rows.forEach(function (x) {
        var usable = x.qtyBase > 1e-9, meta = [];
        var next = x.lots.filter(function (l) { return !l.expired && l.qty > 1e-9 && l.entry.expiry; }).sort(function (a, b) { return String(a.entry.expiry).localeCompare(String(b.entry.expiry)); })[0];
        if (usable) meta.push(stockQty(x.qtyBase, x.base, x.estimated));
        if (x.expiredBase > 1e-9) meta.push('expired: ' + stockQty(x.expiredBase, x.base, x.lots.some(function (l) { return l.expired && l.estimated; })));
        if (usable && x.coverageDays !== null && isFinite(x.coverageDays)) meta.push('≈ ' + Math.round(x.coverageDays) + ' days');
        if (next) meta.push('exp. ' + dayMonth(next.entry.expiry));
        h += '<div class="inv">' + thumb(x.product) + '<button class="pinfo" data-action="open-product" data-id="' + esc(x.product.id) + '"><span class="pname">' + esc(x.product.name) + '</span><span class="pmeta">' + esc(meta.join(' · ')) + '</span></button>' +
          (usable ? '<button class="qbtn minus" data-action="stock-minus" data-group="1" data-id="' + esc(x.entry.id) + '" aria-label="Used some ' + esc(x.product.name) + '">' + icon('minusc') + '</button>' +
            '<button class="qbtn plus" data-action="stock-plus" data-group="1" data-id="' + esc(x.lastEntry.id) + '" aria-label="More ' + esc(x.product.name) + '">' + icon('plusc') + '</button>' : '') + '</div>';
      });
      h += '</details>';
    });
    if (hi.season.length) {
      // Cheapest first with the household's current prices; one line when something is cheap enough to freeze or preserve.
      var pv = hi.season.filter(function (x) { return x.preserve; })[0];
      h += '<div class="section-title">In season now</div><div class="season">' + hi.season.map(function (x) {
        return '<span class="chip green">' + esc(x.label + (x.unitPrice !== null ? ' ' + UNITS.unitPriceLabels(x.unitPrice, x.base)[0] : '')) + '</span>';
      }).join('') + '</div>' +
        (pv ? '<p class="small muted" style="margin:6px 0 0">' + esc(pv.label + ': ' + Math.round(pv.belowPct * 100) + '% below what you usually pay — a good time to ' + pv.preserve.text + '.') + '</p>' : '');
    }
    h += '</div>';
    el.innerHTML = h;
    UI.hydrate(el);
  }
  function mealsCard() {
    var mp = S.meta('mealPlan', null);
    var hidden = ((S.household().food || {}).excludedRecipes || []).length;
    var unhide = hidden ? '<p class="small muted" style="margin:8px 0 0">' + hidden + (hidden === 1 ? ' meal you said is' : ' meals you said are') + ' not for you · <button class="linkbtn" data-action="meal-unhide">Suggest again</button></p>' : '';
    var h = '<div class="section-title">Meals this week' + (mp ? '<button class="linkbtn" data-action="plan-meals">Re-plan</button>' : '') + '</div><div class="card">';
    if (!mp || !mp.slots || !mp.slots.length) {
      // No nutrition targets are checked: the card promises only what the planner does.
      return h + '<p class="small muted" style="margin:0 0 10px">A seasonal week that uses what is already at home first and varies the proteins.</p><button class="btn soft full" data-action="plan-meals">' + icon('pot') + 'Plan this week\'s meals</button>' + unhide + '</div>';
    }
    var days = ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5', 'Day 6', 'Day 7'];
    if (mp.start) { var d0 = U.parseDate(mp.start); days = days.map(function (x, i) { return U.addDays(d0, i).toLocaleDateString('en-GB', { weekday: 'short' }); }); }
    var recipes = [];
    mp.slots.forEach(function (sl) {
      if (!recipes.some(function (r) { return r.recipeId === sl.recipeId; })) recipes.push(sl);
      var note = sl.reuses && sl.reuses.length ? 'uses the rest of the ' + sl.reuses.slice(0, 2).join(' and ') : '';
      h += '<div class="meal"><span class="muted">' + esc(days[sl.day] || 'Day ' + (sl.day + 1)) + '</span><b>' + esc(sl.name) + (note ? '<small class="muted" style="display:block;font-weight:600">' + esc(note) + '</small>' : '') + '</b><span class="small muted">' + (sl.complete ? '≈ ' + money(sl.cost, 1) : 'part priced') + '</span></div>';
    });
    var miss = mp.missingPrices || [];
    h += '<p class="small muted" style="margin:8px 0">' + (miss.length ? 'Priced part ≈ ' + money(mp.total, 1) + ' — no price yet for ' + esc(miss.slice(0, 4).join(', ')) + (miss.length > 4 ? ' and ' + (miss.length - 4) + ' more' : '') + '.' : '≈ ' + money(mp.total, 1) + ' for the week (' + money(mp.total / 7 / (U.num(S.household().adults, 2) || 2), 2) + ' per person per day).') + '</p>';
    h += '<button class="btn soft full" data-action="meal-needs">' + icon('list') + 'Add missing ingredients to the list</button>';
    h += '<details class="more"><summary>Not for us?</summary><p class="small muted" style="margin:4px 0 6px">Tap a meal you never want suggested: the week is planned again without it.</p><div class="chips">' +
      recipes.map(function (sl) { return '<button type="button" data-action="meal-exclude" data-id="' + esc(sl.recipeId) + '" aria-label="Not for us: ' + esc(sl.name) + '">✕ ' + esc(sl.name) + '</button>'; }).join('') + '</div>' + unhide + '</details></div>';
    return h;
  }
  function catsCard() {
    var cc = E.catCosts(S.snapshot(), new Date());
    if (!cc.cats) return '';
    var h = '<div class="section-title">Cats</div><div class="card">';
    if (cc.essentialMonthly || cc.treatsMonthly) {
      h += '<div class="kv"><span>Food &amp; litter / month</span><b>≈ ' + money(cc.essentialMonthly, 1) + '</b></div>';
      if (cc.treatsMonthly) h += '<div class="kv"><span>Treats / month</span><b>≈ ' + money(cc.treatsMonthly, 1) + '</b></div>';
    }
    // Rations count once per food type, for the product in use; the others say what switching would cost.
    var switchable = {};
    cc.rows.forEach(function (r) { if (r.ifSwitched) switchable[r.subtype] = true; });
    cc.rows.forEach(function (r) {
      var pr = r.price, meta = [];
      if (pr) {
        meta.push(UNITS.unitPriceLabels(pr.unitPrice, pr.base)[0]);
        if (pr.status && !pr.status.current) meta.push(pr.status.label);
        if (r.perServing) meta.push(money(r.perServing, 3) + ' per serving');
        if (r.perCatDay) meta.push('≈ ' + money(r.perCatDay, 3) + ' per cat per day');
        if (r.monthly) meta.push('≈ ' + money(r.monthly, 1) + '/month');
        else if (r.ifSwitched) meta.push('if you switched ≈ ' + money(r.ifSwitched, 1) + '/month');
      } else meta.push(r.excluded && r.excluded.length ? 'price recorded but excluded — ' + r.excluded.join(', ') : 'no price yet');
      h += '<div class="inv"><button class="pinfo" data-action="open-product" data-id="' + esc(r.product.id) + '"><span class="pname">' + esc(r.product.name) + (r.essential ? '' : ' <span class="chip">treat</span>') +
        (r.inUse && switchable[r.subtype] ? ' <span class="chip green">in use</span>' : '') + '</span><span class="pmeta">' + esc(meta.join(' · ')) + '</span></button></div>';
    });
    if (cc.missingRations) h += '<p class="small muted" style="margin:8px 0">Add daily grams per cat to see cost per serving and per month.</p><button class="btn quiet small" data-action="open-settings" data-section="cats">Set rations</button>';
    h += '<p class="small muted" style="margin:8px 0 0">Essentials are never suggested as cuts. Cheaper food is only proposed when it meets the quality you set.</p></div>';
    return h;
  }

  /** What a stock row's '-' starts from (in the lot's unit): the estimate shown — the lot's own, or (Home row) the
      usable stock of the product in that place. */
  function stockNow(e, group, out) {
    var p = S.get('products', e.productId) || { id: e.productId, name: e.name };
    var est = INV.estimateLots(p, S.all('inventory'), A.stockContext(), UNITS.toBase(1, e.unit).base);
    var mine = est.lots.filter(function (l) { return group ? !l.expired && (l.entry.location || '') === (e.location || '') : l.entry.id === e.id; });
    if (out) out.estimated = mine.some(function (l) { return l.estimated; }); // as the row shows it
    return U.sum(mine, function (l) { return l.qty; }) / UNITS.toBase(1, e.unit).qty;
  }
  UI.onClick('used-up', function (el) {
    var e = S.get('inventory', el.getAttribute('data-id'));
    if (!e) return;
    var undo = A.stockRestorePoint(e.productId);
    A.usedUp(e.id);
    UI.toast(e.name + ' used up', 'Undo', undo);
  });
  UI.onClick('stock-wasted', function (el) {
    var e = S.get('inventory', el.getAttribute('data-id'));
    if (!e) return;
    var undo = A.stockRestorePoint(e.productId);
    A.wasteStock(e.id);
    UI.toast(e.name + ': recorded as thrown away', 'Undo', undo);
  });
  UI.onClick('lot-edit', function (el) {
    // "Still good": the product sheet opens on this lot, at its best-before date.
    var e = S.get('inventory', el.getAttribute('data-id'));
    if (!e || !TS.sheets) return;
    TS.sheets.openProduct(e.productId, null);
    var boxes = document.querySelectorAll('#sheetBody details[data-lot]');
    for (var i = 0; i < boxes.length; i++) {
      if (boxes[i].getAttribute('data-lot') !== e.id) continue;
      boxes[i].open = true;
      var inp = boxes[i].querySelector('input[name="expiry"]');
      if (inp) inp.focus();
    }
  });
  UI.onClick('stock-minus', function (el) {
    var e = S.get('inventory', el.getAttribute('data-id'));
    if (!e) return;
    var group = el.getAttribute('data-group') === '1', have = stockNow(e, group);
    var c = UNITS.canon(e.unit), step = c === 'kg' || c === 'l' ? (have > 1 ? 0.5 : 0.25) : c === 'g' || c === 'ml' ? 100 : 1, take = Math.min(step, have);
    var undo = A.stockRestorePoint(e.productId);
    A.adjustStock(e.id, -take, { group: group });
    var left = S.all('inventory').some(function (x) { return x.productId === e.productId && (group ? (x.location || '') === (e.location || '') : x.id === e.id); });
    if (!left) { UI.toast(e.name + ' finished', 'Undo', undo); return; }
    // The estimate already expected use since the last count: a tap within it is recorded, the row does not drop for it.
    var shown = {}, after = stockNow(e, group, shown), b = UNITS.toBase(1, e.unit);
    if (after > have - take + 1e-6) UI.toast(e.name + ': ' + stockQty(after * b.qty, b.base, shown.estimated) + ' left — ' + (after >= have - 1e-6 ? 'this use was' : 'part of this use was') + ' already in the estimate', 'Undo', undo);
  });
  UI.onClick('stock-plus', function (el) {
    var e = S.get('inventory', el.getAttribute('data-id'));
    if (!e) return;
    var c = UNITS.canon(e.unit), step = c === 'kg' || c === 'l' ? 0.5 : c === 'g' || c === 'ml' ? 100 : 1;
    // Above what was recorded it is stock that arrived without a purchase; up to it, it only corrects the estimate.
    A.adjustStock(e.id, step, { group: el.getAttribute('data-group') === '1' });
  });
  /** Plan the week and keep it on this phone. previous = the recipes of the plan before (repeating them scores worse). */
  function storeMealPlan(previous, start) {
    var mp = E.mealPlan(S.snapshot(), { previous: previous });
    if (!mp.slots.length) return null;
    S.setMeta('mealPlan', { start: start || U.isoDate(new Date()), previous: previous, slots: mp.slots, total: mp.total, missingPrices: mp.missingPrices });
    return mp;
  }
  UI.onClick('plan-meals', function () {
    var prev = (S.meta('mealPlan', null) || {}).slots || [];
    if (!storeMealPlan(prev.map(function (s) { return s.recipeId; }))) UI.toast('No recipes yet');
  });
  UI.onClick('meal-needs', function () {
    var mp = S.meta('mealPlan', null);
    if (!mp || !mp.slots) return;
    // Rebuilt from the plan's recipes against the stock at home now: what a trip already bought is not added again.
    var n = A.addNeedsToList(E.mealNeeds(S.snapshot(), mp.slots, { now: new Date() }), A.activeListId());
    UI.toast(n ? 'Added ' + n + ' ingredient' + (n === 1 ? '' : 's') + ' to the list' : 'Everything is already at home or on the list');
  });
  /** Recipes the household does not want (household data, shared): the stored week is planned again without them. */
  function setExcludedRecipes(ids) {
    A.updateHousehold({ food: Object.assign({}, S.household().food || {}, { excludedRecipes: ids }) });
    var mp = S.meta('mealPlan', null);
    if (mp && mp.slots && !storeMealPlan(mp.previous || [], mp.start)) S.setMeta('mealPlan', null);
  }
  UI.onClick('meal-exclude', function (el) {
    var id = el.getAttribute('data-id'), prev = ((S.household().food || {}).excludedRecipes || []).slice();
    if (!id || prev.indexOf(id) !== -1) return;
    var r = S.get('recipes', id);
    setExcludedRecipes(prev.concat([id]));
    UI.toast((r ? r.name : 'This meal') + ' won’t be suggested again', 'Undo', function () { setExcludedRecipes(prev); });
  });
  UI.onClick('meal-unhide', function () {
    var prev = ((S.household().food || {}).excludedRecipes || []).slice();
    setExcludedRecipes([]);
    UI.toast('Those meals can be suggested again', 'Undo', function () { setExcludedRecipes(prev); });
  });

  // ======================= SAVINGS & BUDGET =======================
  function heroAmount(n) {
    var neg = n < 0, a = Math.abs(n), int = Math.floor(a + 1e-9), mil = Math.round((a - int) * 1000);
    if (mil === 1000) { int += 1; mil = 0; }
    return (neg ? '−' : '') + int + '<small>.' + ('00' + mil).slice(-3) + ' DT</small>'; // no padStart: old WebViews
  }
  /** Single-series bar list: one colour, value at the tip, optional dashed reference line (e.g. the budget). */
  function bars(rows, opts) {
    opts = opts || {};
    if (!rows.length) return '<p class="small muted" style="margin:0">' + esc(opts.empty || 'Nothing yet.') + '</p>';
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([opts.ref || 0, 1e-9]));
    var refPct = opts.ref ? opts.ref / max : null;
    var h = '<div class="bars' + (refPct !== null ? ' has-ref' : '') + '"' + (refPct !== null ? ' style="--ref:' + refPct.toFixed(4) + '"' : '') + '>';
    rows.forEach(function (r) {
      h += '<button class="bar' + (r.dim ? ' dim' : '') + '" data-action="bar-info" data-info="' + esc(r.info || (r.label + ': ' + r.valueLabel)) + '"><span class="bar-label">' + esc(r.label) + '</span>' +
        '<span class="track"><i style="width:' + Math.max(0.5, r.value / max * 100).toFixed(2) + '%"></i></span><b>' + esc(r.valueLabel) + '</b></button>';
    });
    if (refPct !== null) h += '<span class="ref-line" aria-hidden="true"></span>';
    h += '</div>';
    if (refPct !== null) h += '<div class="ref-key small muted"><span class="ref-dash"></span>' + esc(opts.refLabel) + '</div>';
    return h;
  }
  UI.onClick('bar-info', function (el) { UI.toast(el.getAttribute('data-info')); });

  function renderSavings() {
    var el = $('view-savings');
    var now = new Date(), snap = S.snapshot();
    var sum = E.budgetSummary(snap, now);
    // Month by month with each month's own budget, the baseline, what was used and the plan prices not checked.
    var hist = sum.history;
    var hh = S.household();
    var pace = sum.pace || { spentPct: 0, dayPct: 0, state: 'ok' }, state = pace.state;
    var stateLabel = state === 'over' ? icon('alert') + ' Over budget' : state === 'warn' ? icon('alert') + ' Ahead of pace' : icon('check') + ' On track';
    // Spending that includes plan prices not checked against a receipt is "≈", and so is every figure made from it.
    var approx = sum.unconfirmedSpent > 0.005, ap = approx ? '≈ ' : '';
    var h = '<header class="page-head"><div><h1>Savings</h1><p>' + esc(monthName(sum.month)) + '</p></div>' +
      '<button class="icon-btn" data-action="open-settings" aria-label="Settings">' + icon('gear') + '</button></header><div class="section">';
    h += '<div class="card"><div class="small muted">' + (sum.remaining >= 0 ? 'Left to spend this month' : 'Over this month\'s budget') + '</div><div class="hero-num">' + heroAmount(Math.abs(sum.remaining)) + '</div>' +
      '<div class="meter ' + state + '" role="img" aria-label="Spent ' + esc(money(sum.spent)) + ' of ' + esc(money(sum.budget)) + ' (' + Math.round(pace.spentPct * 100) + '%)"><i style="width:' + Math.min(100, pace.spentPct * 100).toFixed(1) + '%"></i><span class="pace" style="left:' + (pace.dayPct * 100).toFixed(1) + '%"></span></div>' +
      '<div class="row between small"><span class="muted">Spent ' + (approx ? '≈ ' : '') + money(sum.spent, 1) + ' of ' + money(sum.budget, 0) + '</span><span class="state ' + state + '">' + stateLabel + '</span></div>' +
      // Amounts saved as the plan had them, without checking the receipt, are not what was paid.
      (approx ? '<div class="small muted" style="margin-top:4px">' + esc('incl. ≈ ' + money(sum.unconfirmedSpent, 1) + ' from plan prices, not checked against a receipt') + '</div>' : '') +
      '<div class="small muted" style="margin-top:4px">' + esc(ap + money(sum.perPerson, 1) + ' per adult this month' + (sum.catSpent > 0 ? ', cats not included' : '')) + '</div></div>';
    var projSub = sum.projected === null ? 'not enough data yet' : !sum.projectedIsEstimate ? 'final' : sum.projectedBasis === 'history' ? 'at your usual pace' : 'from what was used so far';
    var usedSub = sum.consumedEstimate !== null ? 'used ≈ ' + money(sum.consumedEstimate, 0) + ' this month' : sum.consumedUnclear ? 'used: too few stock updates' : 'at purchase prices';
    h += '<div class="kpis">' +
      kpi('Weekly average', ap + money(sum.weekly, 1), sum.trips + ' trip' + (sum.trips === 1 ? '' : 's')) +
      kpi('Daily average', ap + money(sum.daily, 1), ap + money(sum.perPersonDaily, 1) + ' per adult' + (sum.catSpent > 0 ? ' excl. cats' : '')) +
      kpi('Projected month', sum.projected !== null ? '≈ ' + money(sum.projected, 0) : '—', projSub) +
      kpi('Pluxee left', money(sum.pluxee.remaining, 1), 'of ' + money(sum.pluxee.monthly, 0)) +
      kpi('Paid cash / card', ap + money(sum.byPayment.cash + sum.byPayment.card, 1), money(sum.byPayment.pluxee, 1) + ' Pluxee') +
      kpi('Stock at home', '≈ ' + money(sum.stockValue, 1), usedSub) +
      '</div>';
    // savings
    var sv = sum.savings;
    h += '<div class="section-title">Savings this month</div><div class="card">';
    h += '<div class="grid2"><div><div class="small muted">Measured</div><div class="big">' + money(sv.measured, 2) + '</div></div><div><div class="small muted">Estimated</div><div class="big muted">≈ ' + money(sv.estimated, 2) + '</div></div></div>';
    if (sv.transportExtra > 0) h += '<p class="small muted" style="margin:6px 0 0">Minus ' + money(sv.transportExtra, 2) + ' extra travel → net ≈ ' + money(sv.net, 2) + '</p>';
    // One bar per reason: "≈" as soon as part of it is an estimate; a tap tells the measured and the estimated parts.
    var reasons = Object.keys(sv.byReason).map(function (k) {
      var r = sv.byReason[k], label = BUD.REASONS[k] || k, est = r.estimated > 0.0005, parts = [];
      if (r.measured > 0.0005) parts.push(money(r.measured, 2) + ' measured');
      if (est) parts.push('≈ ' + money(r.estimated, 2) + ' estimated');
      return { label: label, value: r.total, valueLabel: (est ? '≈ ' : '') + money(r.total, 2), info: label + ': ' + parts.join(' + ') };
    }).filter(function (x) { return x.value > 0.0005; }).sort(function (a, b) { return b.value - a.value; });
    if (reasons.length) h += '<div style="margin-top:12px">' + bars(reasons) + '</div>';
    h += '<details class="more"><summary>How savings are counted</summary><p class="small muted" style="margin:0">Each bought item counts at most one saving, compared with the regular price at ' + esc(sellerName(hh.convenientSellerId)) +
      // (integration, D9 / track A2b) a current official price read online counts as a comparison price, like the shelf and receipts
      '. <b>Measured</b> = you confirmed the price paid and the comparison price was ' + (TS.pricefeed ? 'seen in the shop, on a receipt or published by the shop as its current official price' : 'seen in the shop or on a receipt') +
      '. Everything else is <b>estimated</b> and shown separately — the two are never added together as a confirmed figure.</p></details></div>';
    // categories and months: one tap away (progressive disclosure)
    var cats = Object.keys(sum.byCategory).map(function (k) { return { key: k, v: sum.byCategory[k] }; }).filter(function (x) { return x.v > 0; }).sort(function (a, b) { return b.v - a.v; });
    var catRows = cats.slice(0, 7).map(function (x) { return { label: CAT.category(x.key).label, value: x.v, valueLabel: money(x.v, 1), info: CAT.category(x.key).label + ' · ' + money(x.v) + ' · ' + Math.round(x.v / (sum.spent || 1) * 100) + '% of spending' }; });
    if (cats.length > 7) { var rest = U.sum(cats.slice(7), function (x) { return x.v; }); catRows.push({ label: 'Other', value: rest, valueLabel: money(rest, 1) }); }
    h += '<details class="more"><summary>Spending by category and month</summary>';
    h += '<div class="section-title">Spending by category</div><div class="card">' + bars(catRows, { empty: 'Finish a shopping trip to see where the money goes.' }) + '</div>';
    // months: each against its own budget and the starting baseline; partly recorded months are never "lowest"; a month
    // holding plan prices not checked against a receipt is "≈"
    var months = hist.months.slice(0, 6).reverse(), base = hist.baseline;
    function vsBase(v) { return v <= 0 ? money(-v, 0) + ' below' : money(v, 0) + ' above'; }
    function mAp(m) { return m.unconfirmed > 0.005 ? '≈ ' : ''; }
    if (months.length) {
      h += '<div class="section-title">Month by month</div><div class="card">' +
        bars(months.map(function (m) {
          return { label: monthName(m.month).replace(/ \d{4}$/, '') + (!m.complete ? ' (so far)' : m.partial ? ' (part)' : ''), value: m.spent, valueLabel: mAp(m) + money(m.spent, 0), dim: !m.complete || m.partial,
            info: monthName(m.month) + ': spent ' + mAp(m) + money(m.spent, 0) + (m.complete ? '' : ' so far') + (mAp(m) ? ' (incl. ≈ ' + money(m.unconfirmed, 0) + ' not checked against a receipt)' : '') +
              ' · budget ' + money(m.budget, 0) + ' · ' + mAp(m) + vsBase(m.vsBaseline) + ' the ' + money(base, 0) + ' baseline' +
              (m.consumed !== null ? ' · used ≈ ' + money(m.consumed, 0) : '') + (m.complete && m.partial ? ' · partly recorded' : '') };
        }), { ref: base, refLabel: 'Baseline ' + money(base, 0) + (Math.abs(sum.budget - base) > 0.5 ? ' · budget now ' + money(sum.budget, 0) : '') });
      var last = hist.months.filter(function (m) { return m.complete; })[0], low = hist.lowest, notes = [];
      if (last && last.consumed !== null) notes.push(monthName(last.month) + ': spent ' + mAp(last) + money(last.spent, 0) + ', used ≈ ' + money(last.consumed, 0));
      if (low) notes.push('Lowest full month: ' + monthName(low.month) + ', ' + mAp(low) + vsBase(low.vsBaseline) + ' the baseline');
      if (notes.length) h += '<p class="small muted" style="margin:8px 0 0">' + esc(notes.join(' · ')) + '</p>';
      h += '</div>';
    }
    h += '</details>';
    // price movers: one shop's price for one brand compared with itself, so both are named
    if (sum.movers.length) {
      h += '<div class="section-title">Price changes</div><div class="card">';
      sum.movers.forEach(function (m) {
        var up = m.trend.pct > 0, where = [m.trend.brand, m.trend.sellerId ? sellerName(m.trend.sellerId) : ''].filter(Boolean);
        h += '<div class="inv"><button class="pinfo" data-action="open-product" data-id="' + esc(m.product.id) + '"><span class="pname">' + esc(m.product.name) + '</span><span class="pmeta">' + esc(where.concat([UNITS.unitPriceLabels(m.trend.last, m.trend.base)[0] + ' vs usual ' + UNITS.unitPriceLabels(m.trend.previous, m.trend.base)[0]]).join(' · ')) + '</span></button>' +
          '<span class="chip ' + (up ? 'red' : 'green') + '">' + (up ? '▲ +' : '▼ ') + Math.round(m.trend.pct * 100) + '%</span></div>';
      });
      h += '</div>';
    }
    // recent trips
    var trips = tripsOf(S.all('purchases')).slice(0, 5);
    h += '<div class="section-title">Recent trips<button class="linkbtn" data-action="open-history">All</button></div><div class="card">';
    if (!trips.length) h += '<p class="small muted" style="margin:0">No trips yet. Tick items in the Plan tab while shopping, then tap “Finish trip”.</p>';
    trips.forEach(function (t) {
      h += '<div class="inv"><button class="pinfo" data-action="open-trip" data-id="' + esc(t.id) + '"><span class="pname">' + esc(t.shops.join(' + ')) + '</span><span class="pmeta">' + esc(U.parseDate(t.date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })) + ' · ' + t.lines + ' items' + (t.savingText ? ' · ' + esc(t.savingText) : '') + '</span></button><b>' + esc(t.totalText) + '</b></div>';
    });
    h += '</div></div>';
    el.innerHTML = h;
  }
  function kpi(label, value, sub) { return '<div class="kpi"><small>' + esc(label) + '</small><b>' + esc(value) + '</b><span>' + esc(sub || '') + '</span></div>'; }
  /** Trips for display: the engine's figures per trip (BUD.tripSummaries) with shop names and short labels. The saving is
      "net ≈" after extra travel, "≈" when part of it is estimated; a total holding plan prices not checked is "≈". */
  function tripsOf(purchases) {
    return BUD.tripSummaries(purchases).map(function (t) {
      t.shops = t.sellerIds.map(sellerName);
      t.savingText = !(t.saving > 0.005) ? '' : t.travelExtra > 0.005 ? 'net ≈ ' + money(t.net, 2) + ' after travel' : t.savings.estimated > 0.005 ? 'saved ≈ ' + money(t.saving, 2) : 'saved ' + money(t.saving, 2);
      t.totalText = (t.unconfirmed > 0.005 ? '≈ ' : '') + money(t.total, 1);
      return t;
    });
  }

  TS.views = {
    renderLists: renderLists, renderShare: renderShare, renderCart: renderCart, renderHome: renderHome, renderSavings: renderSavings,
    bindAddBar: bindAddBar, statusChip: statusChip, liveFeedNames: liveFeedNames, liveFeeds: liveFeeds, sourcesLine: sourcesLine, verdictChip: verdictChip, lineMeta: lineMeta, tripsOf: tripsOf, sellerName: sellerName, monthName: monthName,
    members: members, partnerInfo: partnerInfo, partnerPhoto: partnerPhoto, shownPhoto: shownPhoto, shareState: shareState, stockQty: stockQty, lastPlan: null,
    pickedChoices: pickedChoices, tripLine: tripLine
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
