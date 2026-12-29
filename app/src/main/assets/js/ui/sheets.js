/* TuniSmart UI — bottom sheets: item details, prices, photos, preferences, stock, trips, lists, settings, sharing.
   Extra information lives here (progressive disclosure) so the main screens stay as simple as the reference design. */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, S = TS.store, A = TS.actions, E = TS.engine, CAT = TS.catalog, UNITS = TS.units, INV = TS.inventory, PREF = TS.prefs, UI = TS.ui, IMG = TS.images, V = TS.views, SY = TS.sync;
  var icon = UI.icon, esc = UI.esc, $ = UI.$;

  function money(n, d) { return U.dt(n, d); }
  function trimNum(n) { return n === null || n === undefined || n === '' ? '' : String(U.round(U.num(n, 0), 3)).replace(/\.0+$/, ''); }
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (String(sel) === String(v) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function field(label, inner, hint) { return '<div class="field"><label>' + esc(label) + '</label>' + inner + (hint ? '<div class="small muted" style="margin-top:4px">' + hint + '</div>' : '') + '</div>'; }
  function input(name, value, attrs) { return '<input class="input" name="' + esc(name) + '" value="' + esc(value === null || value === undefined ? '' : value) + '" ' + (attrs || '') + '>'; }
  function num(name, value, attrs) { return input(name, trimNum(value), 'inputmode="decimal" autocomplete="off" ' + (attrs || '')); }
  function check(name, on, label) { return '<label class="check-row"><input type="checkbox" name="' + esc(name) + '"' + (on ? ' checked' : '') + '> ' + esc(label) + '</label>'; }
  function splitList(s) { return String(s || '').split(/[,;\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function sellersSorted() {
    var cid = E.convenientId(S.snapshot());
    return S.all('sellers').slice().sort(function (a, b) { return ((b.id === cid) - (a.id === cid)) || (!!a.disabled - !!b.disabled) || a.name.localeCompare(b.name); });
  }
  var UNIT_OPTS = [['g', 'g'], ['kg', 'kg'], ['ml', 'ml'], ['cl', 'cl'], ['l', 'L'], ['unit', 'unit(s)'], ['dozen', 'dozen'], ['pack', 'pack(s)'], ['wash', 'wash(es)'], ['use', 'use(s)']];
  /** Unit picker. `only` narrows the choice, but the current unit is always offered: without it the select
      would show, and saving would store, its first option (g). Unknown units count as 'unit', as in UNITS.toBase. */
  function unitSelect(name, sel, only) {
    var cur = UNITS.canon(sel) || 'unit';
    return '<select class="input" name="' + esc(name) + '">' + UNIT_OPTS.filter(function (u) { return !only || only.indexOf(u[0]) !== -1 || u[0] === cur; }).map(function (u) { return opt(u[0], u[1], cur); }).join('') + '</select>';
  }
  function baseLabel(base) { return { kg: 'kg', l: 'L', unit: 'units', pack: 'packs', wash: 'washes', use: 'uses' }[base] || base || 'units'; }
  /** Singular of baseLabel, for "DT/…" and "per …". */
  function unitLabel(base) { return { kg: 'kg', l: 'L', unit: 'unit', pack: 'pack', wash: 'wash', use: 'use' }[base] || base || 'unit'; }
  /** Base of the product's own unit (usual pack, else list unit, else its category's), for labels when no stock or price gives one. */
  function productBase(p) { return UNITS.toBase(1, p.packUnit || p.lastUnit || CAT.category(p.category).unit || 'unit').base; }
  function linkProduct(it) { return S.patch('listItems', it.id, { productId: A.ensureProduct(it.name).product.id }); }
  function dateLabel(d) { return U.parseDate(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }

  // =================================================================================== item / product
  function photoStatus(img) {
    if (!img) return '<div class="small muted">No photo yet</div>';
    // The brand to buy on the open list (this purchase's brand, else the Plan's line, else the best acceptable offer),
    // so a picture of another brand is called out next to it; and an own photo not on both phones yet says so.
    var listId = A.activeListId(), planned = '', inPlan = false;
    var it = S.all('listItems').filter(function (i) { return i.listId === listId && i.productId === img.productId && !i.purchased; })[0];
    if (it && it.brandOverride) planned = it.brandOverride;
    else if (it) {
      var plan = V.lastPlan;
      if (plan && plan.listId === listId) plan.stops.forEach(function (st) { st.lines.forEach(function (l) { if (l.itemId === it.id) { inPlan = true; planned = l.offer.brand || ''; } }); });
      if (!inPlan) { var ins = E.productInsight(S.snapshot(), img.productId, it, new Date()); planned = ins && ins.best ? ins.best.offer.brand || '' : ''; }
    }
    var notes = IMG.photoNotes(img, planned);
    var warn = notes.length ? '<div class="small" style="color:var(--warn)">' + esc(notes.join(' · ')) + '</div>' : '';
    if (img.source === 'photo') return '<div class="small muted">Your photo</div>' + warn;
    if (img.match === 'confirmed') return '<div class="small muted">Photo confirmed by your household</div>' + warn;
    return '<div class="small" style="color:var(--warn)">' + esc(img.matchLabel || 'Suggested photo') + ' — may not be your exact product</div>' + warn +
      '<div class="btns" style="margin-top:6px"><button class="btn soft small" data-action="photo-confirm" data-id="' + esc(img.id) + '">' + icon('check') + 'It’s my product</button>' +
      '<button class="btn quiet small" data-action="photo-remove" data-id="' + esc(img.productId) + '">Not it</button></div>';
  }
  // ------------------------------------------------------------------ prices and sources (online price checks)
  /** A call into a part of the app built separately (price feed, sources, promotions): absent → fallback; an error there never
      breaks the sheet (a warning in the console, not an error). */
  function guard(fn, fallback) {
    try { var v = fn(); return v === undefined || v === null ? fallback : v; } catch (e) { if (root.console && console.warn) console.warn('TuniSmart:', e); return fallback; }
  }
  function sourcesList() {
    var v = TS.sources && TS.sources.list ? guard(function () { return TS.sources.list(); }, []) : [];
    return Array.isArray(v) ? v : [];
  }
  /** The retailers and, when the sources table keeps it apart (TS.sources.community), the community source (Open Prices):
      what Settings › Online prices and the texts about where prices come from name. */
  function allSources() {
    var list = sourcesList().slice();
    var c = TS.sources && TS.sources.community ? guard(function () { return TS.sources.community(); }, null) : null;
    if (c && typeof c === 'object' && c.id && !list.some(function (s) { return s && (s.id === c.id || (c.feed && s.feed === c.feed)); })) list.push(c);
    return list;
  }
  /** Is a source read online on this phone? Without the sources table this sheet cannot tell: as far as it knows, yes.
      (B4) The price feed's own answer when it gives one (TS.pricefeed.anyOn: also no source whose shop was removed). */
  function anyFeedOn() {
    var PF = TS.pricefeed;
    if (PF && typeof PF.anyOn === 'function') return guard(function () { return !!PF.anyOn(); }, true);
    var list = allSources();
    return !list.length || list.some(function (s) { return s && s.feed && s.prices && s.prices !== 'none' && feedOn(s.feed); });
  }
  function feedOn(feed) {
    var PF = TS.pricefeed;
    return !!(PF && feed && (PF.enabled ? guard(function () { return PF.enabled(feed) !== false; }, false) : true));
  }
  function safeUrl(u) { return /^https?:\/\/[^\s"'<>]+$/i.test(String(u || '')) ? String(u) : ''; }
  /** "Open ↗": the shop's own page in the browser (UI.native.openExternal through ext-link), only for an http(s) address. */
  function openLink(url, label) {
    var u = safeUrl(url);
    return u ? '<button type="button" class="linkbtn src-open" data-action="ext-link" data-url="' + esc(u) + '">' + esc(label || 'Open') + ' ↗</button>' : '';
  }
  var SOURCE_TEXT = { verified: 'seen on the shelf / label', receipt: 'on a receipt', user: 'from memory', estimate: 'estimate, not confirmed' };
  var FEED_WHERE = { aziza: 'aziza.tn', mg: 'mg.tn', carrefour: 'carrefour.tn', openprices: 'Open Prices' };
  /** Where a price comes from, in words: for a price read online its title as published and validity; otherwise how the
      household got it; for a local shop its location note. (The status chip already says the kind, source and age.) */
  function sourceBits(rec, seller, now) {
    var P = TS.prices, bits = [];
    if (P.isFeedSource(rec.source)) {
      if (rec.title) bits.push('“' + rec.title + '”');
      if (rec.validFrom && rec.validTo) bits.push(P.dayText(rec.validFrom, now) + ' – ' + P.dayText(rec.validTo, now));
      else if (rec.validTo) bits.push('valid until ' + P.dayText(rec.validTo, now));
      if (rec.source === 'community') bits.push('shared by Open Prices contributors');
    } else bits.push(SOURCE_TEXT[rec.source] || 'entered');
    if (seller && P.isLocalSeller(seller) && seller.locationNote) bits.push(seller.locationNote);
    return bits;
  }
  /** The price form's name for the source of a price read online (kept only while the price stays as published). */
  function feedSourceLabel(rec) {
    var shop = S.get('sellers', rec.retailer || rec.sellerId), where = TS.prices.sourceName(rec);
    if (rec.source === 'community') return 'Community price (' + (where || 'Open Prices') + ')';
    return (rec.source === 'online' || rec.indicative ? 'Website price, indicative' : 'Official price') + ' — as published' + (shop ? ' by ' + shop.name : '') + (where ? ' (' + where + ')' : '');
  }
  /** Did the form change what a price read online says (price, pack, brand, date, promotion)? */
  function changedFromPublished(cur, f) {
    function n(v) { var x = U.num(v, null); return x === null ? null : U.round(x, 3); }
    function t(v) { return String(v === null || v === undefined ? '' : v).trim(); }
    var cp = cur.promo && cur.promo.kind ? cur.promo : null, fp = f.promo && f.promo.kind ? f.promo : null;
    var keys = ['refPrice', 'multiQty', 'multiPrice', 'buy', 'get', 'pct'];
    if (n(cur.price) !== n(f.price) || n(cur.packQty || 1) !== n(f.packQty || 1) || t(UNITS.canon(cur.packUnit || 'unit')) !== t(UNITS.canon(f.packUnit || 'unit')) || !!cur.loose !== !!f.loose ||
      t(cur.brand) !== t(f.brand) || t(cur.variant) !== t(f.variant) || (cur.date && t(cur.date) !== t(f.date)) || n(cur.packUses) !== n(f.packUses)) return true;
    if (!cp !== !fp) return true;
    if (!cp) return false;
    return cp.kind !== fp.kind || keys.some(function (k) { return n(cp[k]) !== n(fp[k]); }) || t(cp.expires).slice(0, 10) !== t(fp.expires).slice(0, 10) || t(cp.validFrom).slice(0, 10) !== t(fp.validFrom).slice(0, 10) || t(cp.condition) !== t(fp.condition);
  }
  /** One row per shop: its best price for this product (acceptable before excluded, current before old, then the lowest price
      per comparable unit); n = how many prices the shop has (all of them are under Where to buy). */
  function shopRows(ins) {
    var P = TS.prices, all = ins.accepted.map(function (r) { return { r: r, ok: true }; }).concat(ins.rejected.map(function (r) { return { r: r, ok: false }; }));
    var base = P.comparableBase(all.map(function (x) { return x.r.offer; }));
    function rank(a, b) { return (b.ok - a.ok) || (b.current - a.current) || (a.v - b.v); }
    var groups = {}, order = [];
    all.forEach(function (x) {
      var o = x.r.offer, v = P.comparablePrice(o, base);
      x.current = !!(o.status && o.status.current); x.v = v > 0 ? v : Infinity;
      if (!groups[o.sellerId]) { groups[o.sellerId] = []; order.push(o.sellerId); }
      groups[o.sellerId].push(x);
    });
    return order.map(function (sid) { var g = groups[sid].sort(rank); g[0].n = g.length; return g[0]; }).sort(rank);
  }
  /** "normal price ", or "≈ normal price " when the connector worked it out from the price and a published percentage
      (promo.refFrom 'pct', B2: the shop published no normal price). x: a price record or its promotion. */
  function normalWord(x) {
    var p = x && x.promo ? x.promo : x;
    return p && p.refFrom === 'pct' ? '≈ normal price ' : 'normal price ';
  }
  function sourceRow(x, base, now) {
    var r = x.r, o = r.offer, seller = r.seller;
    var what = [o.brand, o.variant, o.loose ? 'sold loose' : UNITS.fmtBase(o.pack.qty, o.pack.base)].filter(Boolean).join(' · ');
    var up = o.uses && base === o.uses.base ? [U.dt(o.perUse) + '/' + o.uses.base] : UNITS.unitPriceLabels(o.unitPrice, o.pack.base);
    var bits = sourceBits(o.rec || {}, seller, now);
    var normal = o.promo ? (U.num(o.regularPackPrice, 0) || U.num(o.regularPrice, 0)) : 0;
    if (normal > o.effPackPrice + 0.0005) bits.push(normalWord(o.rec || o.promo) + money(normal));
    if (o.promoState === 'not-today') bits.push('its promotion is not valid today — regular price');
    if (x.n > 1) bits.push((x.n - 1) + ' other price' + (x.n > 2 ? 's' : '') + ' here under Where to buy');
    return '<div class="offer src-row' + (x.ok ? '' : ' rejected') + '"><div class="pinfo"><div class="pname">' + esc(seller ? seller.name : 'Unknown shop') +
      (what ? ' <span class="small muted">' + esc(what) + '</span>' : '') + '</div><div class="chips" style="margin-top:3px">' + V.statusChip(o.status, seller) + '</div>' +
      '<div class="pmeta src-meta">' + esc(bits.join(' · ')) + (safeUrl(o.url) ? ' ' + openLink(o.url) : '') + '</div></div>' +
      '<div class="price">' + money(o.effPackPrice) + '<small>' + (o.pack.base === 'pack' ? 'per pack' : up.map(esc).join('<br>')) + '</small></div></div>';
  }
  /** A local catalogue item of the price feed (design §2.7) seen as a price record, to give it a status. */
  function cacheRecord(it, pid) {
    var P = TS.prices;
    return { id: 'cache:' + it.feed + ':' + it.sku, productId: pid, sellerId: it.retailer, brand: it.brand || '', variant: '', price: U.num(it.price, 0),
      packQty: U.num(it.packQty, 1) || 1, packUnit: it.packUnit || 'unit', loose: false, feed: it.feed || null,
      // the item's own source when it is one the online checks write (a community price stays one), else by its terms
      source: P.isFeedSource(it.source) ? it.source : it.indicative ? 'online' : 'official',
      retailer: it.retailer || null, title: it.title || '', url: it.url || '', checkedAt: it.fetchedAt || null, date: P.dayOf(it.fetchedAt) || U.isoDate(new Date()),
      promo: it.promo && it.promo.kind ? it.promo : null, validFrom: it.validFrom || null, validTo: it.validTo || null, regularPrice: U.num(it.regularPrice, null), indicative: !!it.indicative };
  }
  /** Prices and promotions that have not started: recorded by hand (promotion start date) or announced in a catalogue the
      price feed keeps on this phone (design D4: never written as prices before they start). */
  function upcomingRows(ins, p, now) {
    var P = TS.prices, rows = [], seen = {};
    ins.records.forEach(function (x) { if (x.status && x.status.kind === 'upcoming') { rows.push(x); if (x.rec.feed && x.rec.sku) seen[x.rec.feed + '|' + x.rec.sku] = true; } });
    var PF = TS.pricefeed;
    if (PF && PF.upcomingFor) guard(function () { return PF.upcomingFor([p.id]); }, []).forEach(function (it) {
      if (!it || !(U.num(it.price, 0) > 0) || seen[it.feed + '|' + it.sku]) return;
      var rec = cacheRecord(it, p.id), st = P.status(rec, now, p.category);
      if (st.kind === 'upcoming') rows.push({ rec: rec, status: st, seller: S.get('sellers', it.retailer) });
    });
    return rows;
  }
  function upcomingRow(x, now) {
    var P = TS.prices, rec = x.rec, pack = P.packOf(rec), eff = P.effectivePackPrice(rec);
    var what = [rec.brand, rec.variant, rec.loose ? 'sold loose' : UNITS.fmtBase(pack.qty, pack.base)].filter(Boolean).join(' · ');
    var bits = sourceBits(rec, x.seller, now), reg = rec.promo && rec.promo.kind ? U.num(P.regularPackPrice(rec), 0) : 0;
    if (reg > eff + 0.0005) bits.push(normalWord(rec) + money(reg));
    if (rec.promo && rec.promo.expires) bits.push('until ' + P.dayText(rec.promo.expires, now));
    return '<div class="offer src-row src-upcoming"><div class="pinfo"><div class="pname">' + esc(x.seller ? x.seller.name : 'Unknown shop') + (what ? ' <span class="small muted">' + esc(what) + '</span>' : '') + '</div>' +
      '<div class="chips" style="margin-top:3px">' + V.statusChip(x.status, x.seller) + '</div><div class="pmeta src-meta">' + esc(bits.join(' · ')) + (safeUrl(rec.url) ? ' ' + openLink(rec.url) : '') + '</div></div>' +
      '<div class="price">' + money(eff) + '<small>' + (pack.base === 'pack' ? 'per pack' : UNITS.unitPriceLabels(eff / pack.qty, pack.base).map(esc).join('<br>')) + '</small></div></div>';
  }
  /** "Best per L": the lowest price per comparable unit among the acceptable current prices (two or more, sizes known). */
  function bestVerdict(ins, usualId) {
    // a card price kept only because no regular price is known (conditionAssumed) is not a price the household surely pays
    var P = TS.prices, cur = ins.accepted.filter(function (r) { return r.offer.status && r.offer.status.current && !r.offer.conditionAssumed; });
    var base = P.comparableBase(cur.map(function (r) { return r.offer; }));
    if (cur.length < 2 || !base || base === 'pack') return '';
    var priced = cur.map(function (r) { return { r: r, v: P.comparablePrice(r.offer, base) }; }).filter(function (x) { return x.v > 0; }).sort(function (a, b) { return a.v - b.v; });
    if (priced.length < 2) return '';
    var best = priced[0], o = best.r.offer, shop = best.r.seller ? best.r.seller.name : 'Unknown shop';
    var what = [o.brand, o.variant, o.loose ? '' : UNITS.fmtBase(o.pack.qty, o.pack.base)].filter(Boolean).join(' ');
    var txt = UNITS.unitPriceLabels(best.v, base)[0] + (o.promo ? ' with the promotion' + (U.num(o.regularPackPrice, 0) > o.effPackPrice + 0.0005 ? ' (' + normalWord(o.rec || o.promo) + money(o.regularPackPrice) + ')' : '') : '');
    var usual = priced.filter(function (x) { return x.r.offer.sellerId === usualId; })[0];
    if (o.sellerId === usualId) txt += ', at your usual shop';
    else if (usual && usual.v > best.v + 0.0005) txt += ' — ' + UNITS.unitPriceLabels(usual.v - best.v, base)[0] + ' less than at ' + (usual.r.seller ? usual.r.seller.name : 'your usual shop') + ', your usual shop';
    return '<div class="src-best"><b>Best per ' + esc(unitLabel(base)) + ': ' + esc(shop + (what ? ' · ' + what : '')) + '</b>' + esc(txt) + '.</div>';
  }
  /** What the price feed knows about one shop for this product, or '' when its price row says it all. */
  function feedStateText(s, st, hasPrice, now) {
    var when = st && st.at ? ' · ' + TS.prices.checkedText(st.at, now) : '';
    // an attempt that read nothing was tried, not checked ("not checked: the phone was offline · tried 1 h ago")
    var tried = when.replace(' · checked ', ' · tried ');
    if (!s.feed || !s.prices || s.prices === 'none') return hasPrice ? '' : 'no price online — add one you saw';
    if (!feedOn(s.feed)) return hasPrice ? '' : 'reading its prices online is off on this phone (Settings › Online prices)';
    if (!st || !st.result) return hasPrice ? '' : 'not checked yet';
    // (C1, C2) a website that refused the check: while the app waits before asking it again, when it will ask
    var PF = TS.pricefeed, soon = st.until > now.getTime() && PF && PF.util && PF.util.untilText ? PF.util.untilText(st.until, now) : '';
    switch (st.result) {
      case 'ok': return '';
      case 'not-found': return (s.feed === 'aziza' ? 'not in this week’s catalogue' : 'not found on ' + (FEED_WHERE[s.feed] || 'its website')) + when;
      case 'ambiguous': return 'several products match, none for sure' + when;
      // (integration, track A2a) a shop whose terms forbid reading its website (Carrefour: TS.feeds.carrefour.BLOCKED_NOTE)
      // is not read at all, which is not the same as a website that refused a check
      case 'blocked': return TS.feeds && TS.feeds[s.feed] && TS.feeds[s.feed].BLOCKED_NOTE ? 'no price online — its terms forbid systematic extraction from its website'
        : st.why === 'slow' ? 'not checked: its website asked us to slow down' + (soon ? ' until ' + soon : tried)
        : 'no price online — its website refuses automated reading' + (soon ? ' · next try after ' + soon : '');
      case 'offline': return 'not checked: the phone was offline' + tried;
      case 'native-only': return 'read only in the Android app';
      // switched off when it was last tried, on again now: not read since
      case 'off': return hasPrice ? '' : 'not checked since it was switched on';
      case 'busy': return 'not checked: too many checks at once' + tried + ' — try again in a moment';
      default: return 'could not be checked' + tried + ' — try again later';
    }
  }
  /** Per-retailer lines ("Monoprix: no price online — add one you saw", "MG: not found on mg.tn · checked 2 h ago").
      (integration) With the phone app's shop browser, a shop with no price online offers its website in the app instead:
      { text, site } (site: the TS.webprices.SITES entry). */
  function feedLines(pid, ins, now) {
    var PF = TS.pricefeed, list = sourcesList(), W = TS.webprices;
    if (!list.length) return [];
    var states = PF && PF.stateFor ? guard(function () { return PF.stateFor(pid); }, {}) : {}, priced = {}, lines = [];
    var browse = !!(W && W.SITES && TS.webpricesUI) && guard(function () { return W.available(); }, false);
    ins.accepted.concat(ins.rejected).forEach(function (r) { priced[r.offer.sellerId] = true; });
    list.forEach(function (s) {
      if (!s || !s.id) return;
      var seller = S.get('sellers', s.id), st = s.feed ? states[s.feed] : null;
      // a chain this household does not have (or removed: its prices are not read), or one hidden from plans and never checked
      if (!seller || (seller.disabled && !st)) return;
      var t = feedStateText(s, st, !!priced[s.id], now), name = s.name || (seller && seller.name) || s.id;
      var site = browse && t === 'no price online — add one you saw' ? W.SITES.filter(function (x) { return x.id === s.id; })[0] : null;
      if (site) lines.push({ text: name + ': no price online — save one from its website, or add one you saw', site: site });
      else if (t) lines.push(name + ': ' + t);
    });
    return lines;
  }
  var VERDICT_TEXT = { genuine: 'a real saving', weak: 'a small saving', fake: 'not a real discount', unneeded: 'more than you need', conditional: 'only if you qualify', upcoming: 'not active yet' };
  /** One line of the Promotion check as text: a string, or track C's { label, text, ok } ("Card: No card needed"). */
  function checkLineText(l) {
    if (l === null || l === undefined) return '';
    if (typeof l !== 'object') return String(l);
    var t = l.text === null || l.text === undefined ? '' : String(l.text);
    return t ? (l.label ? String(l.label) + ': ' : '') + t : '';
  }
  /** The "Promotion check" of track C (TS.promos.checkFor) for one promotion: its own lines when it gives them, else the facts
      it returns. Lines are { text, bad } (bad: a condition that is not met, from C's ok:false). */
  function promoCheckLines(d) {
    if (!d) return [];
    if (typeof d !== 'object') return [{ text: String(d), bad: false }];
    if (Array.isArray(d.lines) && d.lines.length) {
      return d.lines.map(function (l) { return { text: checkLineText(l), bad: !!(l && typeof l === 'object' && l.ok === false) }; }).filter(function (x) { return x.text; });
    }
    if (d.text) return [{ text: String(d.text), bad: false }];
    var facts = promoFacts(d);
    return facts ? [{ text: facts, bad: false }] : [];
  }
  /** The facts of a promotion given without lines (validity, card, quantity, real saving), as one line, or ''. */
  function promoFacts(d) {
    var P = TS.prices, parts = [];
    var head = [d.title, d.sellerId && S.get('sellers', d.sellerId) ? S.get('sellers', d.sellerId).name : ''].filter(Boolean).join(' · ');
    if (d.validTo) parts.push('valid until ' + P.dayText(d.validTo));
    if (d.loyalty) parts.push(d.met ? 'with ' + d.loyalty + ' (you have it)' : 'needs ' + d.loyalty);
    if (U.num(d.minQty, 0) > 1) parts.push('buy at least ' + d.minQty + (d.needOk === false ? ', more than you need' : ''));
    if (typeof d.saving === 'number') parts.push(d.saving > 0.0005 ? 'real saving ' + money(d.saving) + (d.altSellerId && S.get('sellers', d.altSellerId) ? ' against ' + S.get('sellers', d.altSellerId).name : '') : 'no real saving against the best alternative');
    if (d.reason) parts.push(String(d.reason));
    else if (typeof d.saving !== 'number' && VERDICT_TEXT[d.verdict]) parts.push(VERDICT_TEXT[d.verdict]);
    return parts.length ? (head ? head + ': ' : '') + parts.join(' · ') : '';
  }
  /** The heading of one promotion that comes with its own lines (track C: shop · title: the offer in words), or ''. */
  function promoCheckHead(d) {
    if (!d || typeof d !== 'object' || !(Array.isArray(d.lines) && d.lines.length)) return '';
    var shop = d.shop || (d.sellerId && S.get('sellers', d.sellerId) ? S.get('sellers', d.sellerId).name : '');
    var head = [shop, d.title].filter(Boolean).map(String).join(' · ');
    return head + (d.text ? (head ? ': ' : '') + String(d.text) : '');
  }
  function promoCheckHtml(pid, it) {
    var PR = TS.promos, PF = TS.pricefeed;
    if (!PR || !PR.checkFor) return '';
    // (integration) the purchase this sheet is about, and the promotions the shops' catalogues announce for later (track A2a,
    // design D4: kept on the phone, never price records before they start), as the Plan's deals card has them
    var opts = { itemId: it ? it.id : null, upcoming: PF && PF.upcomingFor ? function (ids) { return PF.upcomingFor(ids); } : null };
    var data = guard(function () { return PR.checkFor(pid, S.snapshot(), opts); }, null);
    if (!data) return '';
    // data in a shape this sheet does not expect never breaks the sheet: the block is left out
    return guard(function () { return promoCheckBlock(data); }, '');
  }
  /** A promotion the household's choices rule out (another brand for this purchase, an excluded shop…): named with why. */
  function promoRejectedText(x) {
    if (!x || typeof x !== 'object') return '';
    var shop = x.sellerId && S.get('sellers', x.sellerId) ? S.get('sellers', x.sellerId).name : '';
    var head = [shop, x.title].filter(Boolean).map(String).join(' · ');
    var why = Array.isArray(x.reasons) ? x.reasons.filter(Boolean).map(String).join(', ') : '';
    return head ? 'Not for you: ' + head + (why ? ' — ' + why : '') : '';
  }
  function promoCheckBlock(data) {
    var list = !Array.isArray(data) && typeof data === 'object' ? [data.items, data.deals, data.checks].filter(Array.isArray)[0] || null : null;
    var items = Array.isArray(data) ? data : list || [data], h = '', seen = {};
    // the check's own summary ("Best: … saves 0.90 DT.", "The last promotion recorded ended on 20 Dec.") before the promotions
    if (list && data.text) { h += '<div class="src-check-sum">' + esc(String(data.text)) + '</div>'; seen[String(data.text)] = true; }
    (items || []).forEach(function (d) {
      var head = promoCheckHead(d), mine = {};
      var lines = promoCheckLines(d).filter(function (x) {
        // the same words twice say nothing more (within one promotion; lines without a heading across the block)
        var k = x.text, dup = head ? mine[k] : seen[k];
        mine[k] = true; if (!head) seen[k] = true;
        return !dup;
      });
      if (!lines.length) return;
      if (head) h += '<div class="src-check-head">' + esc(head) + '</div>';
      h += lines.map(function (x) { return '<div' + (x.bad ? ' class="src-check-no"' : '') + '>' + esc(x.text) + '</div>'; }).join('');
    });
    // (integration) track C's promotions ruled out by the household's choices (checkFor's rejected): named with why, never proposed
    if (list && Array.isArray(data.rejected)) data.rejected.forEach(function (x) { var t = promoRejectedText(x); if (t && !seen[t]) { seen[t] = true; h += '<div class="src-check-no">' + esc(t) + '</div>'; } });
    return h ? '<div class="src-check"><b>Promotion check</b>' + h + '</div>' : '';
  }
  var checking = {}; // product id → a "Check prices now" on its way
  /** The item sheet's "Prices and sources" (design §6.2): one row per shop with its price, unit price, status, source, time
      checked and page; "Best per …"; what the price feed found or could not find per retailer; Check prices now; the
      Promotion check; Watch promotions (D13); Add a price you saw. Parts of modules that are absent are left out. */
  function pricesSourcesHtml(p, it, ins) {
    var P = TS.prices, now = new Date();
    var rows = shopRows(ins), ups = upcomingRows(ins, p, now), lines = feedLines(p.id, ins, now), promo = promoCheckHtml(p.id, it);
    // "Check prices now" only while some source is read on this phone: with every feed off a check reads nothing, and its
    // "no price found online" would not be true (the per-shop lines say they are off).
    var PF = TS.pricefeed, canCheck = !!(PF && PF.checkProduct) && anyFeedOn(), canWatch = !!(PF || (TS.promos && TS.promos.evaluate));
    if (!rows.length && !ups.length && !lines.length && !promo && !canCheck && !canWatch) return '';
    var base = P.comparableBase(ins.accepted.concat(ins.rejected).map(function (r) { return r.offer; }));
    var h = '<div class="section-title">Prices and sources</div><div class="card flat src-card">';
    if (rows.length || ups.length) {
      h += '<p class="small muted" style="margin:0 0 4px">Every price says where it comes from and when it was checked' + (base && base !== 'pack' ? '; sizes are compared per ' + esc(unitLabel(base)) + ', never by the shelf price alone' : '') + '.</p>' +
        rows.map(function (x) { return sourceRow(x, base, now); }).join('') + ups.map(function (x) { return upcomingRow(x, now); }).join('');
    }
    h += bestVerdict(ins, E.convenientId(S.snapshot())) + promo;
    if (lines.length) h += '<div class="src-states">' + lines.map(function (t) {
      return typeof t === 'string' ? '<p>' + esc(t) + '</p>' : '<p>' + esc(t.text) + ' <button type="button" class="linkbtn" data-action="wp-open" data-site="' + esc(t.site.id) + '" data-pid="' + esc(p.id) + '">Open ' + esc(t.site.name) + ' in the app</button></p>';
    }).join('') + '</div>';
    h += '<div class="btns">' + (canCheck ? '<button class="btn soft small" data-action="feed-check" data-pid="' + esc(p.id) + '"' + (checking[p.id] ? ' disabled' : '') + '>' + icon('search') + (checking[p.id] ? 'Checking prices…' : 'Check prices now') + '</button>' : '') +
      '<button class="btn soft small" data-action="add-price" data-pid="' + esc(p.id) + '"' + (it ? ' data-id="' + esc(it.id) + '"' : '') + '>' + icon('plus') + 'Add a price you saw</button></div>';
    if (canWatch) h += '<label class="check-row"><input type="checkbox" data-change="feed-watch" data-id="' + esc(p.id) + '"' + (p.watchPromos ? ' checked' : '') + '> Watch promotions for this product</label>' +
      '<p class="small muted" style="margin:0 0 0 28px">Items on your list are always watched; tick this to also see this product’s promotions on the Plan when it is not on the list.</p>';
    return h + '</div>';
  }

  function offerRow(r) {
    var o = r.offer;
    var pack = o.loose ? 'sold loose' : UNITS.fmtBase(o.pack.qty, o.pack.base);
    // Show the unit price actually paid for this quantity (a "3 for 10" deal does not apply when buying one).
    var c = r.cost, paid = c && c.unitCost !== null && c.unitCost !== undefined;
    var up = UNITS.unitPriceLabels(paid && c.unitBase === o.pack.base ? c.unitCost : o.unitPrice, o.pack.base);
    var perUse = o.perUse ? (paid && o.uses && c.unitBase === o.uses.base ? c.unitCost : o.perUse) : null;
    var rejected = r.reasons && r.reasons.length;
    // Promotion conditions next to the verdict: quantity to buy, end date, card / minimum spend (and whether it is counted).
    var flags = r.promoVerdict ? r.promoVerdict.flags : [];
    var needMore = flags.filter(function (f) { return f.code === 'requires-extra'; })[0];
    var cond = flags.filter(function (f) { return f.code === 'conditional'; })[0];
    var iq = o.ifQualified;
    var promoNote = iq ? 'With ' + (iq.condition || 'a card or minimum spend') + ': ' + money(iq.packPrice) + ' — not counted until you tick “We qualify” on that price.'
      : cond ? 'Only with: ' + (cond.condition || 'a card or minimum spend') + (o.conditionAssumed ? ' — no regular price recorded, so this price is used.' : '') : '';
    return '<div class="offer' + (rejected ? ' rejected' : '') + '"><div class="pinfo"><div class="pname">' + esc(r.seller ? r.seller.name : 'Unknown shop') +
      (r.role === 'preferred' ? ' <span class="chip green">your brand</span>' : r.role === 'accepted' ? ' <span class="chip">approved</span>' : '') + '</div>' +
      '<div class="pmeta">' + esc([o.brand, o.variant, pack, o.quality ? ['', 'basic', 'standard', 'premium'][o.quality] : ''].filter(Boolean).join(' · ')) + '</div>' +
      '<div class="chips" style="margin-top:3px">' + V.statusChip(o.status, r.seller) + V.verdictChip(r.promoVerdict) +
      (needMore ? '<span class="chip warn">Requires buying ' + esc(needMore.minPacks) + '</span>' : '') +
      // a verified (published) promotion's label already gives its last day
      (o.promo && o.promo.expires && !(o.status && o.status.promoVerified) ? '<span class="chip">ends ' + esc(TS.prices.dayLabel(o.promo.expires)) + '</span>' : '') +
      (iq ? '<span class="chip warn">card price not counted</span>' : '') +
      (o.derived && o.derived !== 'not-qualified' ? '<span class="chip warn">' + (o.promoState === 'not-today' ? 'promo not valid today — regular price' : 'promo ended — regular price') + '</span>' : '') + '</div>' +
      (promoNote ? '<div class="pmeta">' + esc(promoNote) + '</div>' : '') +
      (rejected ? '<div class="pmeta" style="color:var(--danger)">' + esc(r.reasons.join(' · ')) + '</div>' : '') + '</div>' +
      '<div class="price">' + (r.cost ? money(r.cost.cost) : money(o.effPackPrice)) + '<small>' + esc(o.pack.base === 'pack' ? 'per pack' : up.join(' · ')) +
      (perUse ? '<br>' + esc(U.dt(perUse) + '/' + o.uses.base) : '') + (r.cost && !o.loose && r.cost.packs > 1 ? '<br>' + r.cost.packs + ' packs' : '') + '</small></div></div>';
  }
  function searchLinks(name) {
    var q = encodeURIComponent(name);
    var links = [['Web', 'https://www.google.com/search?q=' + q + '+prix+Tunisie'], ['carrefour.tn', 'https://www.google.com/search?q=site%3Acarrefour.tn+' + q], ['monoprix.tn', 'https://www.google.com/search?q=site%3Amonoprix.tn+' + q]];
    return '<div class="chips">' + links.map(function (l) { return '<button type="button" data-action="ext-link" data-url="' + esc(l[1]) + '">' + esc(l[0]) + ' ↗</button>'; }).join('') + '</div>' +
      '<p class="small muted" style="margin:6px 0 0">Opens your browser. An online price is not confirmed for your local shop — record it as “Estimate” unless you saw it on the shelf.</p>' +
      // the shop's website in the app's own browser (Save price on a product page, reviewed before it is saved): phone app only
      guard(function () { return TS.webpricesUI ? TS.webpricesUI.chips(name) : ''; }, '');
  }

  function productSheetHtml(productId, itemId) {
    var p = S.get('products', productId);
    if (!p) return '<div class="empty"><b>This item no longer exists</b></div>';
    var it = itemId ? S.get('listItems', itemId) : null;
    var ins = E.productInsight(S.snapshot(), productId, it, new Date());
    var img = p.imageId ? S.get('images', p.imageId) : null;
    $('sheetTitle').textContent = p.name;
    var brands = {};
    S.all('prices').forEach(function (r) { if (r.productId === p.id && r.brand) brands[r.brand] = 1; });
    var h = '<datalist id="dl-brands">' + Object.keys(brands).map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist>';
    // photo — an own photo with no copy on this phone (and none in the household's storage) shows the camera, as the list
    // thumbnail does, never a blank square
    var shown = !!(p.imageId && !(IMG.onlyHere && IMG.onlyHere(img) && IMG.notHere(p.imageId)));
    h += '<div class="photo-hero"><button class="ph' + (shown && img && img.match !== 'confirmed' ? ' suggested' : '') + '" data-action="' + (shown ? 'view-photo' : 'photo-camera') + '" data-id="' + esc(p.id) + '" aria-label="' + (shown ? 'Open photo' : 'Take a photo') + '">' +
      (shown ? '<img data-img="' + esc(p.imageId) + '" alt="">' : icon('camera')) + '</button><div style="min-width:0;flex:1">' +
      '<div class="small muted">' + esc(CAT.category(p.category).label) + (p.brand ? ' · ' + esc(p.brand) : '') + '</div>' + photoStatus(img) +
      '<div class="btns" style="margin-top:6px"><button class="btn quiet small" data-action="photo-camera" data-id="' + esc(p.id) + '">' + icon('camera') + 'Camera</button>' +
      '<button class="btn quiet small" data-action="photo-upload" data-id="' + esc(p.id) + '">' + icon('image') + 'Upload</button>' +
      '<button class="btn quiet small" data-action="photo-find" data-id="' + esc(p.id) + '">' + icon('search') + 'Find</button></div></div></div>';
    // the list item — every unit the list parser understands is offered (cl, wash, use…), so saving keeps it
    if (it) {
      h += '<form class="card flat" data-form="item-edit" data-id="' + esc(it.id) + '"><div class="grid2">' +
        field('Quantity', num('qty', it.qty)) + field('Unit', unitSelect('unit', it.unit)) + '</div>' +
        field('Brand for this purchase', input('brandOverride', it.brandOverride || '', 'list="dl-brands" placeholder="Use my preferences"')) +
        pickedField(it) +
        field('Note', input('note', it.note || '', 'placeholder="e.g. ripe ones, big pack"')) +
        '<div class="btns" style="margin-top:0"><button class="btn primary" type="submit">Save</button>' +
        '<button class="btn quiet" type="button" data-action="item-done" data-id="' + esc(it.id) + '">' + (it.done ? 'Back on list' : 'In trolley') + '</button>' +
        '<button class="btn danger" type="button" data-action="item-remove" data-id="' + esc(it.id) + '">' + icon('trash') + '</button></div></form>';
    }
    // where to buy
    h += '<div class="section-title">Where to buy<button class="linkbtn" data-action="add-price" data-pid="' + esc(p.id) + '"' + (it ? ' data-id="' + esc(it.id) + '"' : '') + '>+ Add price</button></div>';
    if (!ins.accepted.length && !ins.rejected.length) {
      // Only prices that start later (shown as "Not active yet" under Prices and sources): none applies today.
      var later = ins.records.some(function (x) { return x.status && x.status.kind === 'upcoming'; });
      h += '<div class="card flat"><p class="small" style="margin:0 0 8px"><b>' + (later ? 'No price that applies today.' : 'No price recorded yet.') + '</b> TuniSmart never invents prices — add one you saw, or look it up:</p>' + searchLinks(p.name) + '</div>';
    } else {
      h += '<div class="card">';
      if (ins.need) h += '<div class="small muted" style="margin-bottom:4px">For ' + esc(UNITS.fmtBase(ins.need.qty, ins.need.base)) + (ins.need.assumed ? ' (pack size assumed from the latest price)' : '') + ', cheapest acceptable first:</div>';
      h += ins.accepted.map(offerRow).join('');
      if (ins.rejected.length) h += '<details class="more"><summary>' + ins.rejected.length + ' excluded by your preferences</summary>' + ins.rejected.map(offerRow).join('') + '</details>';
      if (ins.substitution) {
        var sub = ins.substitution;
        h += '<div class="notice">Approved alternative: <b>' + esc(sub.to.brand || 'another brand') + '</b> is ' + Math.round(sub.pct * 100) + '% cheaper than ' + esc(sub.from.brand || 'your brand') + ' (≈ ' + money(sub.saving, 2) + ' less for this quantity).</div>';
      }
      // The trend of one offer against its own earlier prices: named with its shop and brand, shown from a 3% change
      // (as in Savings' price movers) — a stable price is no news.
      var tr = ins.trend, trShop = tr ? S.get('sellers', tr.sellerId) : null;
      if (tr && Math.abs(tr.pct) >= 0.03) h += '<div class="notice">Regular price ' + (tr.pct > 0 ? 'up ' : 'down ') + Math.abs(Math.round(tr.pct * 100)) + '% at ' + esc(trShop ? trShop.name : 'another shop') +
        (tr.brand ? ' (' + esc(tr.brand) + ')' : '') + ', ' + tr.points + ' prices (now ' + esc(UNITS.unitPriceLabels(tr.last, tr.base)[0]) + ').</div>';
      h += '<details class="more"><summary>Look it up online</summary>' + searchLinks(p.name) + '</details></div>';
    }
    // prices and sources: where each shop's price comes from, what the online checks found, the promotion check
    h += pricesSourcesHtml(p, it, ins);
    // stock
    var entries = INV.entriesFor(p.id, S.all('inventory'));
    // No stock yet: the base a trip will record it in (the latest price's pack, e.g. rice in kg, milk in L), else the product's own.
    var stockBase = ins.stock.base || (ins.records.length ? ins.records[0].unit.pack.base : null) || productBase(p);
    // Each lot with its estimated quantity (use since it was last counted), place and dates; Edit changes them.
    var sctx = A.stockContext(), lotEst = INV.estimatesByLot(entries, sctx), oh = INV.onHand(p, S.all('inventory'), sctx, stockBase);
    var shown = entries.filter(function (e) { var x = lotEst[e.id]; return !x || x.qty > 1e-9 || x.expired; });
    h += '<div class="section-title">At home<button class="linkbtn" data-action="stock-add" data-id="' + esc(p.id) + '">+ Add</button></div><div class="card flat">';
    if (!shown.length) h += '<p class="small muted" style="margin:0">' + (entries.length ? 'Estimated as used up from your rate of use — + Add if some is left.' : 'None recorded.') + '</p>';
    else if (shown.length < entries.length) h += '<p class="small muted" style="margin:0 0 4px">' + (entries.length - shown.length) + ' older lot' + (entries.length - shown.length === 1 ? '' : 's') + ' estimated as used up.</p>';
    shown.forEach(function (e) {
      var x = lotEst[e.id] || { qty: UNITS.toBase(e.qty, e.unit).qty, base: UNITS.toBase(1, e.unit).base, estimated: false, expired: INV.isExpired(e, new Date()) };
      var loc = CAT.LOCATIONS.filter(function (l) { return l.key === e.location; })[0];
      var f = UNITS.toBase(1, e.unit).qty, u = UNITS.canon(e.unit) || 'unit', q = trimNum(U.round(x.qty / f, 3));
      var meta = [loc ? loc.label : e.location];
      if (e.expiry) meta.push((x.expired ? 'expired ' : 'best before ') + dateLabel(e.expiry));
      if (e.purchaseDate) meta.push('bought ' + dateLabel(e.purchaseDate));
      h += '<div class="inv"><div class="pinfo"><span class="pname">' + esc(V.stockQty(x.qty, x.base, x.estimated)) + '</span><span class="pmeta">' + esc(meta.join(' · ')) + '</span></div>' +
        '<button class="qbtn minus" data-action="stock-minus" data-id="' + esc(e.id) + '" aria-label="Used some">' + icon('minusc') + '</button><button class="qbtn plus" data-action="stock-plus" data-id="' + esc(e.id) + '" aria-label="Add some">' + icon('plusc') + '</button></div>' +
        '<details class="more" data-lot="' + esc(e.id) + '"><summary>Edit place, date, quantity</summary><form data-form="stock-entry" data-id="' + esc(e.id) + '"><div class="grid2">' +
        field('Kept in', '<select class="input" name="location" data-change="lot-location" data-id="' + esc(e.id) + '">' + CAT.LOCATIONS.map(function (l) { return opt(l.key, l.label, e.location); }).join('') + '</select>') +
        field('Best before', input('expiry', e.expiry || '', 'type="date"')) + '</div>' +
        field('Quantity now (' + ({ l: 'L', unit: 'units', pack: 'packs', dozen: 'dozens' }[u] || u) + ')', num('qty', q) + '<input type="hidden" name="qty0" value="' + esc(q) + '">',
          x.estimated && INV.asOf(e) ? 'Estimated from your use since ' + esc(dateLabel(INV.asOf(e))) + ' — change it if you counted.' : '') +
        '<button class="btn primary full" type="submit">Save</button></form></details>';
    });
    var cov = INV.coverageDays(oh.qty, oh.perDay);
    if (oh.perDay) h += '<p class="small muted" style="margin:6px 0 0">You use about ' + esc(UNITS.fmtBase(U.round(oh.perDay * 7, 3), oh.base || stockBase)) + ' a week (' + ({ set: 'your setting', rations: 'your cat rations' }[oh.rate.source] || 'learned') + ')' + (cov !== null && oh.qty > 1e-9 ? ' — enough for ≈ ' + Math.round(cov) + ' days (estimated).' : '.') + '</p>';
    h += '</div>';
    // preferences — the product's own rules: ins.pref also carries this item's one-off brand, which must not be saved as a preference
    var pref = PREF.prefOf(p);
    // Limits keep the unit they were saved in; otherwise the unit the offers are compared in (per wash/use when every offer knows it).
    // With no price and no saved unit the label's unit is only a guess: it is not saved, so the limits take the unit of the
    // first prices instead of excluding them.
    var prefBase = ins.limitBase || productBase(p);
    var sellers = sellersSorted();
    h += '<details class="more"><summary>Preferences &amp; quality rules</summary><form data-form="pref" data-id="' + esc(p.id) + '">' +
      '<input type="hidden" name="limitBase" value="' + esc(ins.limitBase || '') + '">' +
      field('How to choose', '<select class="input" name="mode">' + PREF.MODES.map(function (m) { return opt(m.key, m.label, pref.mode); }).join('') + '</select>', esc((PREF.MODES.filter(function (m) { return m.key === pref.mode; })[0] || PREF.MODES[0]).hint)) +
      // "Exact product only" without a brand keeps the product's own brand: shown as the placeholder.
      '<div class="grid2">' + field('Preferred brand', input('preferredBrand', pref.preferredBrand, 'list="dl-brands"' + (pref.mode === 'strict' && !pref.preferredBrand && p.brand ? ' placeholder="' + esc(p.brand) + ' (product brand)"' : ''))) + field('Variant', input('variant', pref.variant, 'placeholder="e.g. 1/2 écrémé"')) + '</div>' +
      field('Also acceptable brands', input('acceptedBrands', pref.acceptedBrands.join(', '), 'placeholder="comma separated"')) +
      field('Never these brands', input('excludedBrands', pref.excludedBrands.join(', '))) +
      '<div class="grid2">' + field('Minimum quality', '<select class="input" name="minQuality">' + opt(0, 'Any', pref.minQuality) + opt(1, 'Basic', pref.minQuality) + opt(2, 'Standard', pref.minQuality) + opt(3, 'Premium', pref.minQuality) + '</select>') +
      field('Formulation', input('formulation', pref.formulation, 'placeholder="e.g. sensitive, gel"')) + '</div>' +
      field('Preferred shop', '<select class="input" name="preferredSeller">' + opt('', 'No preference', pref.preferredSeller) + sellers.map(function (s) { return opt(s.id, s.name, pref.preferredSeller); }).join('') + '</select>',
        'Planned there when it is on the trip, unless another shop saves at least 10% and 0.5 DT.') +
      check('sellerOnly', pref.sellerOnly, 'Only buy it at this shop') +
      '<div class="field"><label>Never buy it at</label><div class="chips">' + sellers.map(function (s) {
        return '<label class="chip-check"><input type="checkbox" name="ex_' + esc(s.id) + '"' + (pref.excludedSellers.indexOf(s.id) !== -1 ? ' checked' : '') + '><span>' + esc(s.name) + '</span></label>';
      }).join('') + '</div></div>' +
      field('Avoid ingredients', input('avoidIngredients', pref.avoidIngredients.join(', '), 'placeholder="e.g. palm oil, sugar"')) +
      '<div class="grid2">' + field('Usual quantity', num('preferredQty', pref.preferredQty), 'Used when you add it without a quantity') +
        field('Unit', unitSelect('preferredUnit', pref.preferredUnit || p.lastUnit || CAT.category(p.category).unit || 'unit')) + '</div>' +
      '<div class="grid3">' + field('Pack min', num('packMin', pref.packMin)) + field('Pack max', num('packMax', pref.packMax)) + field('Max DT/' + unitLabel(prefBase), num('maxUnitPrice', pref.maxUnitPrice)) + '</div>' +
      '<p class="small muted" style="margin:-4px 0 8px">Pack sizes in ' + esc(baseLabel(prefBase) + (prefBase === 'wash' || prefBase === 'use' ? ' per pack' : '')) + '.</p>' +
      check('allowSubstitution', pref.allowSubstitution, 'Suggest approved alternatives when they save money') + check('allowBulk', pref.allowBulk, 'Suggest bulk / bigger packs when worth it') +
      '<button class="btn primary full" type="submit">Save preferences</button></form></details>';
    // price history
    if (ins.records.length) {
      h += '<details class="more"><summary>Price history (' + ins.records.length + ')</summary>';
      var hNow = new Date();
      ins.records.forEach(function (x) {
        var r = x.rec, rp = r.promo && r.promo.kind ? r.promo : null, days = rp ? TS.prices.promoWeekdays(rp) : null;
        var read = TS.prices.isFeedSource(r.source); // read online: its title, validity and page
        h += '<div class="offer"><div class="pinfo"><div class="pname">' + money(r.price) + ' <span class="small muted">' + esc(r.loose ? 'per ' + unitLabel(x.unit.pack.base) : UNITS.fmtBase(x.unit.pack.qty, x.unit.pack.base)) + '</span></div>' +
          '<div class="pmeta">' + esc([x.seller ? x.seller.name : '?', r.brand, r.quality ? ['', 'basic', 'standard', 'premium'][r.quality] : '', dateLabel(r.date)].filter(Boolean).join(' · ')) + '</div><div class="chips">' + V.statusChip(x.status, x.seller) +
          (rp ? '<span class="chip">promo: ' + esc(rp.kind) + '</span>' + (rp.validFrom ? '<span class="chip">from ' + esc(TS.prices.dayLabel(rp.validFrom)) + '</span>' : '') +
            (days ? '<span class="chip">' + esc(days.map(function (d) { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]; }).join('/')) + ' only</span>' : '') +
            (rp.loyalty ? '<span class="chip">' + esc(rp.loyalty) + '</span>' : '') + (rp.expires ? '<span class="chip">ends ' + esc(TS.prices.dayLabel(rp.expires)) + '</span>' : '') +
            (rp.kind === 'conditional' && (rp.met || U.num(rp.refPrice) > 0) ? '<span class="chip' + (rp.met ? ' green">we qualify' : ' warn">not counted') + '</span>' : '') : '') +
          (r.editedAt ? '<span class="chip">edited</span>' : '') + '</div>' +
          (read ? '<div class="pmeta src-meta">' + esc(sourceBits(r, x.seller, hNow).join(' · ')) + (safeUrl(r.url) ? ' ' + openLink(r.url) : '') + '</div>' : '') +
          (r.note ? '<div class="pmeta">' + esc(r.note) + '</div>' : '') + '</div>' +
          '<button class="icon-btn" data-action="price-edit" data-id="' + esc(r.id) + '" aria-label="Edit this price">' + icon('edit') + '</button>' +
          '<button class="icon-btn" data-action="price-delete" data-id="' + esc(r.id) + '" aria-label="Delete this price">' + icon('trash') + '</button></div>';
      });
      h += '</details>';
    }
    // product details
    var pb = p.packQty && p.packUnit ? { q: p.packQty, u: p.packUnit } : { q: '', u: 'unit' };
    h += '<details class="more"><summary>Product details</summary><form data-form="product-edit" data-id="' + esc(p.id) + '">' +
      field('Name', input('name', p.name)) +
      '<div class="grid2">' + field('Category', '<select class="input" name="category">' + CAT.CATEGORIES.map(function (c) { return opt(c.key, c.label, p.category); }).join('') + '</select>') + field('Brand', input('brand', p.brand || '', 'list="dl-brands"')) + '</div>' +
      '<div class="grid2">' + field('Usual pack size', num('packQty', pb.q)) + field('Pack unit', unitSelect('packUnit', pb.u, ['g', 'kg', 'ml', 'cl', 'l', 'unit', 'pack', 'wash', 'use'])) + '</div>' +
      '<div class="grid2">' + field('Uses per week', num('consumptionPerWeek', p.consumptionPerWeek), 'in ' + esc(baseLabel(stockBase))) + field('Reorder at', num('reorderAt', p.reorderAt), 'in ' + esc(baseLabel(stockBase))) + '</div>' +
      field('Keeps for (days)', num('shelfLifeDays', p.shelfLifeDays || ''), 'Default for ' + esc(CAT.category(p.category).label) + ': ' + CAT.category(p.category).shelfLifeDays + ' days') +
      field('Other names', input('aliases', (p.aliases || []).join(', '), 'placeholder="e.g. tmatem, طماطم"')) +
      check('trackStock', p.trackStock !== false, 'Track how much we have at home') +
      (p.category === 'cat' ? check('treat', p.subtype === 'treats', 'This is a treat (not essential)') : '') +
      '<button class="btn primary full" type="submit">Save</button></form></details>';
    return h;
  }
  function openProduct(productId, itemId) {
    var p = S.get('products', productId);
    if (!p) return;
    UI.openSheet(p.name, '', { key: 'product:' + productId, render: function () { return productSheetHtml(productId, itemId); } });
  }

  UI.onClick('open-item', function (el) {
    var id = el.getAttribute('data-id');
    var it = S.get('listItems', id);
    if (it) { if (!it.productId) it = linkProduct(it); openProduct(it.productId, it.id); }
    else if (S.get('products', id)) openProduct(id, null);
  });
  UI.onClick('open-product', function (el) { openProduct(el.getAttribute('data-id'), null); });
  UI.onSubmit('item-edit', function (f) {
    var d = UI.formData(f), id = f.getAttribute('data-id');
    var q = U.num(d.qty);
    if (!(q > 0)) { UI.toast('Enter a quantity above 0'); return; }
    var upd = { qty: q, unit: d.unit, brandOverride: d.brandOverride || null, note: d.note || '' };
    // (integration, track A1) Another brand: the article picked in the suggestions is no longer the one bought (its variant
    // and size stay, shown under "Picked in the suggestions" where they can be cleared).
    var was = S.get('listItems', id);
    if (was && was.pickedFrom && U.key(was.brandOverride || '') !== U.key(upd.brandOverride || '')) upd.pickedFrom = null;
    A.updateItem(id, upd);
    UI.toast('Saved');
  });
  /** (integration, track A1) The variant and pack size picked in the Add Items suggestions restrict the plan to them
      (E.overridesFor): shown in the item sheet, each one cleared with a tap. */
  function pickedField(it) {
    var picks = V && V.pickedChoices ? V.pickedChoices(it) : [];
    if (!picks.length) return '';
    var one = picks.length === 1 ? (picks[0].what === 'pack' ? 'this size' : 'this variant') : 'this variant and size';
    return field('Picked in the suggestions', '<div class="chips">' + picks.map(function (c) {
      return '<button type="button" data-action="item-unpick" data-id="' + esc(it.id) + '" data-what="' + esc(c.what) + '" aria-label="Clear the ' +
        (c.what === 'pack' ? 'pack size ' : 'variant ') + esc(c.text) + '">' + esc(c.text) + ' ✕</button>';
    }).join('') + '</div>', 'The plan only buys ' + one + '. Tap to clear it and compare them all.');
  }
  UI.onClick('item-unpick', function (el) {
    var it = S.get('listItems', el.getAttribute('data-id')), what = el.getAttribute('data-what');
    if (!it || (what !== 'variant' && what !== 'pack')) return;
    var upd = {};
    upd[what === 'pack' ? 'packOverride' : 'variantOverride'] = null;
    if (!(what === 'pack' ? it.variantOverride : it.packOverride)) upd.pickedFrom = null;
    A.updateItem(it.id, upd);
    UI.toast(what === 'pack' ? 'Any pack size now' : 'Any variant now');
  });
  UI.onClick('item-done', function (el) { var it = S.get('listItems', el.getAttribute('data-id')); if (it) { A.setDone(it.id, !it.done); UI.closeSheet(true); } });
  UI.onClick('item-remove', function (el) {
    var it = A.removeItem(el.getAttribute('data-id'));
    UI.closeSheet(true);
    if (it) UI.toast('Removed ' + it.name, 'Undo', function () { A.restoreItem(it); });
  });
  UI.onSubmit('pref', function (f) {
    var d = UI.formData(f), pid = f.getAttribute('data-id');
    var ex = S.all('sellers').filter(function (s) { return d['ex_' + s.id]; }).map(function (s) { return s.id; });
    var packMin = U.num(d.packMin), packMax = U.num(d.packMax), maxUnitPrice = U.num(d.maxUnitPrice), usualQty = U.num(d.preferredQty);
    A.setPref(pid, {
      mode: d.mode, preferredBrand: d.preferredBrand, variant: d.variant, acceptedBrands: splitList(d.acceptedBrands), excludedBrands: splitList(d.excludedBrands),
      minQuality: U.num(d.minQuality, 0), formulation: d.formulation, preferredSeller: d.preferredSeller, sellerOnly: !!(d.sellerOnly && d.preferredSeller), excludedSellers: ex, avoidIngredients: splitList(d.avoidIngredients),
      packMin: packMin, packMax: packMax, maxUnitPrice: maxUnitPrice,
      // The limits keep the unit the form showed them in (0.80 DT per wash stays per wash if the comparison unit changes later).
      limitBase: packMin || packMax || maxUnitPrice ? (d.limitBase || null) : null,
      preferredQty: usualQty > 0 ? usualQty : null, preferredUnit: usualQty > 0 ? d.preferredUnit : null,
      allowSubstitution: !!d.allowSubstitution, allowBulk: !!d.allowBulk
    });
    UI.toast('Preferences saved — they apply to every future plan');
  });
  UI.onSubmit('product-edit', function (f) {
    var d = UI.formData(f), pid = f.getAttribute('data-id');
    var p = S.get('products', pid);
    if (!d.name) { UI.toast('The name cannot be empty'); return; }
    var fields = { name: d.name, category: d.category, brand: d.brand, packQty: U.num(d.packQty), packUnit: U.num(d.packQty) ? d.packUnit : null,
      consumptionPerWeek: U.num(d.consumptionPerWeek), reorderAt: U.num(d.reorderAt), shelfLifeDays: U.num(d.shelfLifeDays), aliases: splitList(d.aliases), trackStock: !!d.trackStock };
    if (p.category === 'cat' || d.category === 'cat') fields.subtype = d.treat ? 'treats' : (p.subtype === 'treats' ? '' : p.subtype);
    A.updateProduct(pid, fields);
    if (d.name !== p.name) S.all('listItems').forEach(function (i) { if (i.productId === pid && !i.purchased) S.patch('listItems', i.id, { name: d.name }); });
    // A brand (or name, pack) set here is worth a picture search on this phone; it does nothing when nothing it looks for changed.
    if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(S.get('products', pid));
    UI.toast('Saved');
  });
  UI.onClick('price-delete', function (el) {
    var r = S.get('prices', el.getAttribute('data-id'));
    if (!r) return;
    A.deletePrice(r.id);
    UI.toast('Price deleted', 'Undo', function () { S.put('prices', Object.assign({}, r, { deleted: false })); });
  });
  UI.onClick('ext-link', function (el) { UI.native.openExternal(el.getAttribute('data-url')); });
  /** "9.900 DT (5.500 DT/L)": a price, then its unit price (a price per pack: the price alone) — as Add Items says it. */
  function priceUnitText(b) {
    var u = b.unitLabel && !/\/pack$/.test(String(b.unitLabel)) ? String(b.unitLabel) : '';
    return money(b.price) + (u ? ' (' + u + ')' : '');
  }
  /** The result of a price check in words: what was found, the best price and its unit price, the websites that refused
      the check (with when they are asked again), the shops that cannot be read. */
  function checkSummaryText(name, sum) {
    if (!sum) return 'Could not check the prices of ' + name + ' — try again later';
    // (B4) no source is read on this phone: nothing was checked, so nothing was "found" or "not found"
    if (sum.off) return 'The prices of ' + name + ' were not checked — no source is read online on this phone (Settings › Online prices)';
    var shops = U.num(sum.shops, 0), promos = U.num(sum.promos, 0), failed = Array.isArray(sum.failed) ? sum.failed : [], blocked = Array.isArray(sum.blocked) ? sum.blocked : [];
    var refused = Array.isArray(sum.refused) ? sum.refused.filter(function (r) { return r && r.name; }) : [], b = sum.best, c = sum.card;
    var nameOf = function (id) { var s = S.get('sellers', id); return s ? s.name : id; };
    // sources that were not read this time (offline, an error, too many checks); 'native-only' = never read in this preview
    var errs = failed.filter(function (f) { return f && f.result !== 'native-only'; });
    if (!shops && errs.length && errs.every(function (f) { return f.result === 'offline'; })) return 'You are offline — the prices of ' + name + ' were not checked';
    // the best price keeps its status (an indicative website price is never "the" price):
    // "best 19.990 DT (11.106 DT/L) at MG (Website price · indicative)"
    var bestSt = b && b.statusLabel ? String(b.statusLabel).replace(/ · checked [^·]*$/, '') : '';
    var t = shops ? 'Prices found online for ' + name + ' at ' + shops + ' shop' + (shops === 1 ? '' : 's') + (promos ? ' · ' + promos + ' promotion' + (promos === 1 ? '' : 's') : '') +
      (b && b.price > 0 ? ' · best ' + priceUnitText(b) + (b.sellerId ? ' at ' + nameOf(b.sellerId) : '') + (bestSt ? ' (' + bestSt + ')' : '') : '') +
      // (B1) a card price the household has not confirmed ("We qualify") is told apart, never as the best price
      (c && c.price > 0 ? ' · with ' + (c.condition || 'a card or minimum spend') + ': ' + priceUnitText(c) + (c.sellerId ? ' at ' + nameOf(c.sellerId) : '') : '')
      // with sources not read (or refusing the check), "none found" is not said of them
      : 'No price found online for ' + name + (errs.length || refused.length ? '' : ' — add one you saw');
    if (errs.length) t += ' · ' + errs.length + ' source' + (errs.length === 1 ? '' : 's') + ' could not be checked';
    // (C1, C2) "MG refused automated checks (next try after 10:31)", "MG asked us to slow down until 10:31"
    refused.forEach(function (r) {
      t += ' · ' + r.name + (r.why === 'slow' ? ' asked us to slow down' + (r.next ? ' until ' + r.next : '') : ' refused automated checks' + (r.next ? ' (next try after ' + r.next + ')' : ''));
    });
    if (blocked.length) t += ' · ' + blocked.map(nameOf).join(', ') + ': no price online';
    return t;
  }
  // "Check prices now" in the item sheet: one check of this product at every source the price feed reads (A2a), with toasts.
  UI.onClick('feed-check', function (el) {
    var PF = TS.pricefeed, pid = el.getAttribute('data-pid'), p = S.get('products', pid);
    if (!PF || !PF.checkProduct || !p) return;
    if (checking[pid]) { UI.toast('Already checking the prices of ' + p.name + '…'); return; }
    if (!anyFeedOn()) { UI.toast('Reading prices online is switched off on this phone (Settings › Online prices)'); return; }
    var token = {};
    checking[pid] = token;
    var settled = false, t = null;
    function free() { if (checking[pid] === token) checking[pid] = false; }
    function finish(sum) {
      if (settled) return;
      settled = true; free();
      if (t) clearTimeout(t);
      UI.toast(checkSummaryText(p.name, sum), null, null, 6000);
      if (UI.sheetKey && UI.sheetKey() === 'product:' + pid) UI.refreshSheet(false);
    }
    // A slow check (queued behind a background pass, a slow site) frees the button after a minute — it is still running, so
    // its answer is still said when it comes; nothing claims that it failed.
    t = setTimeout(function () {
      t = null;
      if (settled) return;
      free();
      UI.toast('Still checking the prices of ' + p.name + ' — what is found will show in its sheet');
      if (UI.sheetKey && UI.sheetKey() === 'product:' + pid) UI.refreshSheet(false);
    }, 60000);
    if (t && t.unref) t.unref();
    UI.toast('Checking prices for ' + p.name + '…');
    if (UI.sheetKey && UI.sheetKey() === 'product:' + pid) UI.refreshSheet(false);
    try { PF.checkProduct(pid, { reason: 'manual' }, finish); } catch (e) { finish(null); if (root.console && console.warn) console.warn('TuniSmart:', e); }
  });
  // Watch promotions for a product that is not on the list (design D13): product.watchPromos.
  UI.onChange('feed-watch', function (el) {
    var p = S.get('products', el.getAttribute('data-id'));
    if (!p) return;
    A.updateProduct(p.id, { watchPromos: !!el.checked });
    UI.toast(el.checked ? 'Promotions on ' + p.name + ' are watched, also when it is not on your list' : 'Promotions on ' + p.name + ' are watched only while it is on your list');
  });

  // ---------- photos ----------
  function withFile(inputId, pid) {
    return UI.pickFile(inputId).then(function (file) {
      if (!file) return;
      UI.toast('Saving photo…');
      // Say what happens next, not that it already happened: the other phone shows it once it is sent.
      return IMG.attachFile(pid, file).then(function () {
        UI.toast(!SY.ready() ? 'Photo saved — it stays on this phone' + (SY.configured() ? ' until sharing is connected' : '')
          : root.navigator && root.navigator.onLine === false ? 'Photo saved — it is sent to the other phone when you are back online' : 'Photo saved — sending it to the other phone');
      });
    });
  }
  UI.onClick('photo-camera', function (el) { return withFile('fileCamera', el.getAttribute('data-id')); });
  UI.onClick('photo-upload', function (el) { return withFile('fileUpload', el.getAttribute('data-id')); });
  UI.onClick('photo-confirm', function (el) { IMG.confirm(el.getAttribute('data-id')); UI.toast('Marked as your exact product'); });
  UI.onClick('photo-remove', function (el) { IMG.removeFromProduct(el.getAttribute('data-id')); UI.toast('Photo removed'); });
  function photoFinder(pid, query) {
    var p = S.get('products', pid);
    var q = query !== undefined ? query : IMG.queryFor(p);
    var h = '<form data-form="photo-search" data-id="' + esc(pid) + '" class="row" style="gap:8px">' + input('q', q, 'placeholder="Brand and product name"') + '<button class="btn soft" type="submit">' + icon('search') + '</button></form>' +
      '<div id="candBox"><p class="small muted">' + (IMG.online() ? 'Searching Open Food Facts…' : 'You are offline — photo search needs the internet. You can still take a photo.') + '</p></div>' +
      '<details class="more"><summary>Use the barcode instead</summary><form data-form="photo-barcode" data-id="' + esc(pid) + '" class="row" style="gap:8px">' + input('code', '', 'inputmode="numeric" placeholder="Barcode digits"') +
      '<button class="btn soft" type="submit">Look up</button></form><button class="btn quiet small" style="margin-top:8px" data-action="photo-scan" data-id="' + esc(pid) + '">' + icon('barcode') + 'Photograph the barcode</button>' +
      '<p class="small muted">A barcode identifies the exact product, so its picture is treated as confirmed.</p></details>' +
      '<p class="small muted">Pictures from Open Food Facts (open database). Names and packaging can differ from what your shop sells — a picked photo stays “suggested” until you confirm it.</p>';
    UI.openSheet('Find a photo', h, { push: true, key: 'photo:' + pid });
    if (IMG.online() && q) runSearch(pid, q);
  }
  function runSearch(pid, q) {
    var p = S.get('products', pid);
    var box = $('candBox');
    if (box) box.innerHTML = '<p class="small muted">Searching…</p>';
    return IMG.search(p, q).then(function (list) {
      var b = $('candBox');
      if (!b) return;
      if (!list.length) { b.innerHTML = '<p class="small muted">No pictures found. Try another wording (brand + product), or take a photo.</p>'; return; }
      photoFinder.last = list;
      b.innerHTML = '<div class="cands">' + list.map(function (c, i) {
        return '<button class="cand" data-action="photo-pick" data-id="' + esc(pid) + '" data-i="' + i + '"><img src="' + esc(c.thumb) + '" alt="" loading="lazy"><b>' + esc(c.name || 'Unnamed') + '</b><small>' + esc([c.brands.join(', '), c.quantity].filter(Boolean).join(' · ')) + '</small><br><small>' + esc(c.match.label) + '</small></button>';
      }).join('') + '</div>';
    }).catch(function (e) {
      var b = $('candBox');
      if (!b) return;
      // (integration, track A1) the phone's shared Open Food Facts limit (8 searches a minute) is used up: not a network fault
      b.innerHTML = e && e.limited ? '<p class="small muted">Too many Open Food Facts searches in the last minute. Try again in a minute, or take a photo.</p>'
        : '<p class="small muted">Photo search is not reachable right now. Try again later or take a photo.</p>';
    });
  }
  UI.onClick('photo-find', function (el) { photoFinder(el.getAttribute('data-id')); });
  UI.onSubmit('photo-search', function (f) { return runSearch(f.getAttribute('data-id'), UI.formData(f).q); });
  UI.onClick('photo-pick', function (el) {
    var c = (photoFinder.last || [])[Number(el.getAttribute('data-i'))];
    if (!c) return;
    UI.toast('Saving picture…');
    return IMG.attachRemote(el.getAttribute('data-id'), c, false).then(function () { UI.closeSheet(); UI.toast('Picture added as a suggestion — confirm it if it is exactly your product'); });
  });
  function attachBarcode(pid, code) {
    return IMG.lookupBarcode(code).then(function (c) {
      if (!c) { UI.toast('That barcode is not in Open Food Facts yet — take a photo instead'); return; }
      return IMG.attachRemote(pid, c, true).then(function () {
        var p = S.get('products', pid);
        if (p && !p.brand && c.brands[0]) A.updateProduct(pid, { brand: c.brands[0], barcode: c.code }); else A.updateProduct(pid, { barcode: c.code });
        // The brand may have been set just now (a no-op while the product keeps the barcode's picture).
        if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(S.get('products', pid));
        UI.closeSheet(); UI.toast('Found: ' + (c.name || 'product') + (c.brands[0] ? ' · ' + c.brands[0] : ''));
      });
    });
  }
  UI.onSubmit('photo-barcode', function (f) { return attachBarcode(f.getAttribute('data-id'), UI.formData(f).code); });
  UI.onClick('photo-scan', function (el) {
    var pid = el.getAttribute('data-id');
    return UI.pickFile('fileCamera').then(function (file) {
      if (!file) return;
      return IMG.detectBarcode(file).then(function (code) {
        if (!code) { UI.toast('No barcode recognised on this phone — type the digits instead'); return; }
        return attachBarcode(pid, code);
      });
    });
  });

  // =================================================================================== add price
  /** The quality the household last gave this brand of the product (null when that brand was never rated). */
  function lastRating(productId, brand) {
    var k = U.key(brand);
    var r = S.all('prices').filter(function (x) { return x.productId === productId && U.num(x.quality) > 0 && U.key(x.brand) === k; })
      .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })[0];
    return r ? r.quality : null;
  }
  /** Add a price — or, with recordId, correct that recorded price: the form starts from the record (shop, pack, promotion,
      quality, source and date) and saving updates the same record (A.updatePrice). */
  function openAddPrice(productId, itemId, recordId) {
    var p = S.get('products', productId);
    if (!p) return;
    var it = itemId ? S.get('listItems', itemId) : null;
    var rec = recordId ? S.get('prices', recordId) : null;
    var last = rec || S.all('prices').filter(function (r) { return r.productId === p.id; }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })[0];
    var cat = CAT.category(p.category);
    var looseDefault = last ? !!last.loose : (cat.unit === 'kg' && (p.category === 'produce' || p.category === 'meat' || p.category === 'poultry' || p.category === 'fish'));
    var sellers = sellersSorted().filter(function (s) { return !s.disabled || (rec && s.id === rec.sellerId); });
    var defSeller = last ? last.sellerId : (sellers[0] || {}).id;
    var rp = rec && rec.promo && rec.promo.kind ? rec.promo : null, kind0 = rp ? rp.kind : '';
    function box(kinds) { return ' data-kinds="' + kinds + '"' + (kind0 && kinds.split(' ').indexOf(kind0) !== -1 ? '' : ' hidden'); }
    function pv(k) { return rp && rp[k] !== null && rp[k] !== undefined ? rp[k] : ''; }
    // Essential cat food is left out of plans while its quality is unknown, so Quality is asked up front for it,
    // starting from the last rating recorded for the same brand. That rating belongs to that brand: brand0 / quality0 let
    // it follow another brand typed instead (price-brand), and saving never gives it to another brand.
    var essentialCat = p.category === 'cat' && (p.subtype === 'dry' || p.subtype === 'wet');
    var q0 = rec ? rec.quality : null, brand0 = null;
    if (!rec && essentialCat) {
      brand0 = last ? last.brand || '' : (p.brand || '');
      q0 = lastRating(p.id, brand0);
    }
    var minQ = U.num(PREF.prefOf(p).minQuality, 0);
    var quality = field('Quality', '<select class="input" name="quality">' + opt('', 'Not rated', q0 || '') + opt(1, 'Basic', q0) + opt(2, 'Standard', q0) + opt(3, 'Premium', q0) + '</select>',
      essentialCat && minQ > 0 ? 'Cat food is planned only at ' + ['', 'Basic', 'Standard', 'Premium'][Math.min(3, minQ)] + ' or better — rate it so it is not left out.' : '');
    var src0 = rec && rec.source ? rec.source : 'verified';
    // A price read online keeps its source only while it says what the shop published (ticking "We qualify", a note…).
    var readOnline = !!(rec && TS.prices.isFeedSource(rec.source));
    // (track U) "Read the price tag" (TS.scan): a photo of the shelf tag fills in this form for a new price, marked, to check.
    // Only when the phone app reads photos; nothing otherwise.
    var tagBox = !rec && TS.scan && TS.scan.tagBox ? guard(function () { return TS.scan.tagBox(p.id); }, '') : '';
    var h = tagBox + '<form data-form="price-add" data-id="' + esc(p.id) + '"' + (it ? ' data-item="' + esc(it.id) + '"' : '') + (rec ? ' data-rec="' + esc(rec.id) + '"' : '') + '>' +
      field('Shop', '<select class="input" name="sellerId" data-change="seller-pick">' + sellers.map(function (s) { return opt(s.id, s.name, defSeller); }).join('') +
        (rec && !sellers.some(function (s) { return s.id === rec.sellerId; }) ? opt(rec.sellerId, 'Unknown shop', defSeller) : '') + opt('__new', '+ Another shop…', '') + '</select>') +
      // A local shop (greengrocer, butcher, souk…) is created here with its type and, if wanted, where it is.
      '<div class="field" id="newSellerBox" hidden><label>New shop name</label>' + input('newSeller', '', 'placeholder="e.g. Hanout Ali, Souk Ez-Zahra"') +
        '<div class="grid2" style="margin-top:8px">' + field('Type', '<select class="input" name="newSellerType">' + CAT.SELLER_TYPES.map(function (t) { return opt(t.key, t.label, 'local'); }).join('') + '</select>') +
        field('Where is it? (optional)', input('newSellerPlace', '', 'placeholder="e.g. near the pharmacy"')) + '</div></div>' +
      '<div class="grid2">' + field('Price (DT)', num('price', rec ? rec.price : '', 'required placeholder="0.000"')) + field('Brand', input('brand', last ? last.brand : (p.brand || ''), 'list="dl-brands"' + (brand0 !== null ? ' data-change="price-brand"' : ''))) + '</div>' +
      check('loose', looseDefault, 'Sold loose — price is per kg or per litre') +
      '<div id="packBox"' + (looseDefault ? ' hidden' : '') + '><div class="grid2">' + field('Pack size', num('packQty', last && !last.loose ? last.packQty : (p.packQty || 1))) +
      field('Unit', unitSelect('packUnit', last && !last.loose ? last.packUnit : (p.packUnit || (cat.unit === 'kg' ? 'kg' : 'unit')), ['g', 'kg', 'ml', 'cl', 'l', 'unit', 'pack'])) + '</div></div>' +
      '<div id="looseBox"' + (looseDefault ? '' : ' hidden') + '>' + field('Per', '<select class="input" name="looseUnit">' + opt('kg', 'kg', last && last.packUnit === 'l' ? '' : 'kg') + opt('l', 'litre', last && last.packUnit === 'l' ? 'l' : '') + '</select>') + '</div>' +
      (p.category === 'cleaning' || p.category === 'personal' || p.category === 'cat' ? '<div class="grid2">' + field('Washes / uses per pack', num('packUses', last ? last.packUses : '')) +
        field('Counted as', '<select class="input" name="useKind">' + opt('wash', 'washes', last && last.useKind) + opt('use', 'uses / servings', last && last.useKind) + '</select>') + '</div>' : '') +
      field('Variant', input('variant', last ? last.variant : '', 'placeholder="e.g. 1/2 écrémé, 3 couches"')) +
      field('Where does this price come from?', '<select class="input" name="source">' + (readOnline ? opt(rec.source, feedSourceLabel(rec), src0) : '') +
        opt('verified', 'Seen on the shelf / label', src0) + opt('receipt', 'On a receipt', src0) + opt('user', 'From memory', src0) + opt('estimate', 'Estimate / online / not sure', src0) + '</select>',
        readOnline ? 'Read online. A different price, pack, date or promotion is your own price: choose where you saw it.' : 'Prices you enter stay yours: they are never shown as a shop’s official price.') +
      field('Date seen', input('date', rec && rec.date ? rec.date : U.isoDate(new Date()), 'type="date"')) +
      field('Promotion', '<select class="input" name="promoKind" data-change="promo-kind">' + opt('', 'No promotion', kind0) + opt('discount', 'Reduced price (was … now …)', kind0) + opt('multibuy', 'Multi-buy (e.g. 3 for 10 DT)', kind0) +
        opt('bxgy', 'Buy X get Y free', kind0) + opt('second', 'Second one at −%', kind0) + opt('conditional', 'Only with a card / minimum spend', kind0) + '</select>') +
      '<div class="promo-box"' + box('discount conditional') + '>' + field('Regular price on the tag (DT)', num('refPrice', pv('refPrice'))) + '</div>' +
      '<div class="promo-box grid2"' + box('multibuy') + '>' + field('How many', num('multiQty', pv('multiQty'), 'placeholder="3"')) + field('For (DT)', num('multiPrice', pv('multiPrice'), 'placeholder="10.000"')) + '</div>' +
      '<div class="promo-box grid2"' + box('bxgy') + '>' + field('Buy', num('buy', pv('buy'), 'placeholder="2"')) + field('Get free', num('get', pv('get'), 'placeholder="1"')) + '</div>' +
      '<div class="promo-box"' + box('second') + '>' + field('Discount on the 2nd (%)', num('pct', pv('pct'), 'placeholder="50"')) + '</div>' +
      '<div class="promo-box"' + box('conditional') + '>' + field('Condition', input('condition', pv('condition'), 'placeholder="e.g. with fidelity card, from 50 DT"')) +
        check('promoMet', !!(rp && rp.met), 'We qualify (we have the card / will spend the minimum)') + '</div>' +
      // A promotion announced for later (a flyer): shown as "Not active yet" and never counted before its first day.
      '<div class="promo-box"' + box('discount multibuy bxgy second conditional') + '>' + field('Promotion starts (optional)', input('validFrom', pv('validFrom'), 'type="date"'),
        'Blank = running now. A later day shows it as “Not active yet” until then.') + '</div>' +
      '<div class="promo-box"' + box('discount multibuy bxgy second conditional') + '>' + field('Promotion ends', input('expires', pv('expires'), 'type="date"'),
        'Blank = treated as ended ' + TS.prices.promoDays(p.category) + ' days after the date seen. With a start day, that many days after it.') + '</div>' +
      (essentialCat ? quality + (brand0 !== null ? '<input type="hidden" name="brand0" value="' + esc(brand0) + '"><input type="hidden" name="quality0" value="' + esc(q0 || '') + '">' : '') : '') +
      '<details class="more"><summary>' + (essentialCat ? 'Ingredients, note' : 'Quality, ingredients, note') + '</summary>' + (essentialCat ? '' : quality) +
      field('Ingredients / composition', input('ingredients', last ? last.ingredients : '')) + field('Note', input('note', rec ? rec.note || '' : '')) + '</details>' +
      '<button class="btn primary full" type="submit">' + (rec ? 'Save changes' : 'Save price') + '</button></form>' +
      '<details class="more"><summary>Look it up online</summary>' + searchLinks(p.name) + '</details>';
    UI.openSheet((rec ? 'Edit price · ' : 'Price · ') + p.name, h, { push: UI.sheetOpen(), key: 'price:' + p.id + (rec ? ':' + rec.id : ''), focus: null });
    setTimeout(function () { var f = document.querySelector('form[data-form="price-add"] input[name="price"]'); if (f) f.focus(); }, 80);
  }
  UI.onClick('add-price', function (el) {
    var pid = el.getAttribute('data-pid'), iid = el.getAttribute('data-id');
    if (!pid && iid) { var it = S.get('listItems', iid); if (it) pid = it.productId || linkProduct(it).productId; }
    openAddPrice(pid, iid);
  });
  // Correct a recorded price (pencil in Price history, "Review price" in a plan tip).
  UI.onClick('price-edit', function (el) {
    var r = S.get('prices', el.getAttribute('data-id'));
    if (!r) { UI.toast('This price no longer exists'); return; }
    openAddPrice(r.productId, null, r.id);
  });
  UI.onChange('seller-pick', function (el) { $('newSellerBox').hidden = el.value !== '__new'; });
  // Cat food: the quality pre-filled for one brand follows the brand typed (its own last rating, or Not rated) until a
  // quality is picked by hand.
  UI.onChange('price-brand', function (el) {
    var els = el.form && el.form.elements, q = els && els.quality, b0 = els && els.brand0, q0 = els && els.quality0;
    if (!q || !b0 || !q0 || q.value !== q0.value) return;
    var r = lastRating(el.form.getAttribute('data-id'), el.value);
    q.value = r ? String(r) : ''; q0.value = q.value; b0.value = el.value;
  });
  UI.onChange('promo-kind', function (el) {
    document.querySelectorAll('.promo-box').forEach(function (b) { b.hidden = !el.value || b.getAttribute('data-kinds').split(' ').indexOf(el.value) === -1; });
  });
  document.addEventListener('change', function (e) {
    if (e.target && e.target.name === 'loose' && e.target.form && e.target.form.getAttribute('data-form') === 'price-add') {
      $('packBox').hidden = e.target.checked; $('looseBox').hidden = !e.target.checked;
    }
  });
  UI.onSubmit('price-add', function (f) {
    var d = UI.formData(f), pid = f.getAttribute('data-id'), recId = f.getAttribute('data-rec');
    var P = TS.prices, now = new Date(), catg = (S.get('products', pid) || {}).category;
    var price = U.num(d.price);
    if (!(price > 0)) { UI.toast('Enter the price in DT'); return; }
    var cur = recId ? S.get('prices', recId) : null;
    // A price read online (official, website, Open Prices) keeps that source only while it still says what was published.
    var readOnline = !!(cur && P.isFeedSource(cur.source));
    if (P.isFeedSource(d.source) && !(readOnline && d.source === cur.source)) { UI.toast('Choose where you saw this price'); return; }
    var sellerId = d.sellerId, newShop = sellerId === '__new';
    if (newShop && !d.newSeller) { UI.toast('Enter the shop name'); return; }
    var promo = null;
    if (d.promoKind) {
      promo = { kind: d.promoKind, refPrice: U.num(d.refPrice), multiQty: U.num(d.multiQty), multiPrice: U.num(d.multiPrice), buy: U.num(d.buy), get: U.num(d.get), pct: U.num(d.pct), condition: d.condition || '', expires: d.expires || null };
      if (d.promoKind === 'conditional') promo.met = !!d.promoMet;
      if (d.validFrom) promo.validFrom = d.validFrom;
      if (d.promoKind === 'multibuy' && !(promo.multiQty > 1 && promo.multiPrice > 0)) { UI.toast('Enter how many and the total price'); return; }
      if (d.promoKind === 'bxgy' && !(promo.buy > 0 && promo.get > 0)) { UI.toast('Enter buy and get quantities'); return; }
      // A card / minimum-spend price is planned only for a household that qualifies; the others pay the regular price.
      if (d.promoKind === 'conditional' && !promo.met && !(promo.refPrice > 0)) { UI.toast('Enter the regular price on the tag, or tick “We qualify”'); return; }
      if (promo.validFrom && promo.expires && String(promo.validFrom) > String(promo.expires)) { UI.toast('The promotion must start before it ends'); return; }
      // What the form does not show (weekdays, loyalty card, minimum quantity, published text) stays with the same promotion.
      var keep = cur && cur.promo && cur.promo.kind === promo.kind ? cur.promo : null;
      if (keep) Object.keys(keep).forEach(function (k) { if (!(k in promo) && k !== 'validFrom') promo[k] = keep[k]; });
    }
    var quality = U.num(d.quality);
    // A quality pre-filled for one brand is never saved for another brand typed instead: that brand's own last rating, or none.
    if (d.brand0 !== undefined && U.key(d.brand) !== U.key(d.brand0) && String(d.quality) === String(d.quality0)) quality = lastRating(pid, d.brand);
    var fields = {
      sellerId: sellerId, brand: d.brand, variant: d.variant, price: price, loose: !!d.loose,
      packQty: d.loose ? 1 : (U.num(d.packQty, 1) || 1), packUnit: d.loose ? d.looseUnit : d.packUnit,
      packUses: U.num(d.packUses), useKind: d.useKind || null, date: d.date || U.isoDate(now), source: d.source, promo: promo,
      quality: quality, ingredients: d.ingredients, note: d.note
    };
    if (readOnline && d.source === cur.source && (newShop || sellerId !== cur.sellerId || changedFromPublished(cur, fields))) {
      UI.toast('This price was read online — for another price, pack, date or promotion, choose where you saw it (shelf, receipt…)'); return;
    }
    if (newShop) {
      // A local shop (greengrocer, butcher, souk…): its type, and where it is if the household said so.
      var type = CAT.SELLER_TYPES.some(function (t) { return t.key === d.newSellerType; }) ? d.newSellerType : 'local';
      var shop = A.addSeller({ name: d.newSeller, type: type }), place = String(d.newSellerPlace || '').trim().slice(0, 120);
      if (place && !shop.locationNote) shop = A.updateSeller(shop.id, { locationNote: place }) || shop;
      fields.sellerId = shop.id;
    }
    // Your own price instead of the one read online: a new record — the published one stays as it was, in the history.
    var asOwn = readOnline && d.source !== cur.source;
    if (asOwn) recId = null;
    // A promotion announced for later counts from its first day; until then the plan uses the other prices.
    var from = promo ? P.upcomingFrom({ promo: promo, date: fields.date }, now) : null;
    var later = from ? 'Not active yet · from ' + P.dayText(from, now) + ' — counted from that day' : '';
    // The plan counts the regular price for a card price not confirmed, and for a promotion already over (a receipt entered later).
    var unmet = !from && promo && ((promo.kind === 'conditional' && !promo.met) || !P.promoActive({ promo: promo, date: fields.date }, now, catg)) ? ' · plan uses the regular price' : '';
    if (recId) {
      var up = A.updatePrice(recId, fields);
      UI.closeSheet();
      if (!up) { UI.toast('This price no longer exists'); return; }
      UI.toast('Price updated' + (later ? ' · ' + later : up.verdict ? ' · ' + up.verdict.label + unmet : ''), 'Undo', function () { S.put('prices', Object.assign({}, up.previous)); });
      return;
    }
    var res = A.addPrice(pid, fields);
    UI.closeSheet();
    var saved = 'Price saved (' + P.localLabel(P.status(res.record, now, catg), S.get('sellers', fields.sellerId)) + ')' + (asOwn ? ' · the price read online is kept' : '');
    UI.toast(later ? 'Price saved · ' + later : res.verdict ? res.verdict.label + unmet : saved, null, null, res.verdict || later ? 6000 : 2400);
  });

  // =================================================================================== stock
  function openAddStock(productId) {
    var p = productId ? S.get('products', productId) : null;
    var cat = p ? CAT.category(p.category) : null;
    var h = '<form data-form="stock-add">' +
      '<datalist id="dl-products">' + S.all('products').map(function (x) { return '<option value="' + esc(x.name) + '">'; }).join('') + '</datalist>' +
      field('Item', input('name', p ? p.name : '', 'list="dl-products" required placeholder="e.g. rice, javel, croquettes"')) +
      '<div class="grid2">' + field('Quantity', num('qty', 1)) + field('Unit', unitSelect('unit', p && p.lastUnit ? UNITS.canon(p.lastUnit) : (cat ? cat.unit : 'unit'), ['g', 'kg', 'ml', 'l', 'unit', 'pack'])) + '</div>' +
      '<div class="grid2">' + field('Kept in', '<select class="input" name="location">' + opt('', 'Usual place', '') + CAT.LOCATIONS.map(function (l) { return opt(l.key, l.label, ''); }).join('') + '</select>') +
      field('Bought on (optional)', input('purchaseDate', '', 'type="date"')) + '</div>' +
      '<div class="grid2">' + field('Best before', input('expiry', '', 'type="date"')) + field('Paid (DT, optional)', num('paid')) + '</div>' +
      '<p class="small muted" style="margin:-4px 0 8px">Enter what you have now. It was not bought on a recorded trip, so it does not count as spending this month.</p>' +
      '<button class="btn primary full" type="submit">Add to stock</button></form>';
    UI.openSheet('Add to stock', h, { push: UI.sheetOpen() });
  }
  UI.onClick('add-stock', function () { openAddStock(null); });
  UI.onClick('stock-add', function (el) { openAddStock(el.getAttribute('data-id')); });
  UI.onSubmit('stock-add', function (f) {
    var d = UI.formData(f);
    if (!d.name) { UI.toast('Enter the item'); return; }
    var q = U.num(d.qty, 1);
    if (!(q > 0)) { UI.toast('Enter a quantity above 0'); return; }
    if (d.purchaseDate && d.purchaseDate > U.isoDate(new Date())) { UI.toast('“Bought on” cannot be in the future'); return; }
    var p = A.ensureProduct(d.name).product;
    var baseQty = UNITS.toBase(q, d.unit).qty;
    A.addStock(p.id, { qty: q, unit: d.unit, location: d.location || null, expiry: d.expiry || null, purchaseDate: d.purchaseDate || null, purchasePrice: U.num(d.paid) && baseQty ? U.num(d.paid) / baseQty : null });
    UI.closeSheet();
    UI.toast(p.name + ' added to stock');
  });
  // A lot's place, best-before and counted quantity (product sheet, "At home").
  UI.onChange('lot-location', function (el) {
    // Into the freezer: the frozen shelf life from today (never shorter than the date it has). Out of it: thawed food
    // keeps its fresh shelf life from today (never longer). Other moves keep the date.
    var e = S.get('inventory', el.getAttribute('data-id')), form = el.form;
    if (!e || !form || !form.elements.expiry) return;
    var cur = form.elements.expiry.value || '', today = U.isoDate(new Date()), d = null;
    if (cur && cur < today) return; // expired food is not made good by moving it
    var p = S.get('products', e.productId) || { id: e.productId, category: 'other' };
    if (el.value === 'freezer' && e.location !== 'freezer') { d = INV.expiryFor(p, 'freezer', new Date()); if (d && cur && d <= cur) d = null; }
    else if (e.location === 'freezer' && el.value !== 'freezer') { d = INV.expiryFor(p, el.value, new Date()); if (d && cur && d >= cur) d = null; }
    if (d) { form.elements.expiry.value = d; UI.toast('Best before set to ' + dateLabel(d) + ' — change it if the pack says otherwise'); }
  });
  UI.onSubmit('stock-entry', function (f) {
    var d = UI.formData(f), id = f.getAttribute('data-id');
    if (!S.get('inventory', id)) { UI.toast('This stock is no longer recorded'); return; }
    var fields = { location: d.location || null, expiry: d.expiry || '' };
    if (d.qty !== d.qty0) {
      var q = U.num(d.qty, null);
      if (q === null || q < 0) { UI.toast('Enter the quantity you have (0 if none is left)'); return; }
      fields.qty = q;
    }
    var e = S.get('inventory', id), undo = A.stockRestorePoint(e.productId);
    A.updateStockEntry(id, fields);
    UI.toast(fields.qty === 0 ? e.name + ': none left' : 'Saved', 'Undo', undo);
  });

  // =================================================================================== finish trip
  // The plan the open form was built from. V.lastPlan is replaced whenever the cart re-renders (sync, auto photos…),
  // so saving against it could record the lines under other shops than the form showed.
  var finishPlan = null;
  function openFinishTrip() {
    var plan = V.lastPlan;
    if (!plan || !plan.items.length) { UI.toast('Nothing on the plan'); return; }
    var hh = S.household();
    // Which lines, their planned quantity and amount and the Pluxee split per shop come from the engine; this lays them out.
    var draft = TS.budget.tripDraft(plan);
    // (track U) "Scan receipt" for each shop and the other items (TS.scan): the amounts are read from a photo of the receipt
    // and filled in, marked, for the household to check. Only when the phone app reads photos; nothing otherwise.
    var scan = TS.scan && TS.scan.tripParts ? guard(function () { return TS.scan.tripParts(draft); }, null) : null;
    function qtyField(x) {
      // Pieces on the list read as units, also when they are recorded as packs (no sized price).
      var unit = x.unit === 'kg' ? 'kg' : x.unit === 'l' ? 'L' : (x.unit === 'unit' || x.base === 'unit') && x.per === 1 ? 'units' : x.base === 'pack' ? 'packs' : '× ' + UNITS.fmtBase(x.per, x.base);
      return '<input class="input" name="qty_' + esc(x.itemId) + '" value="' + esc(trimNum(x.qty)) + '" inputmode="decimal" autocomplete="off" style="display:inline-block;width:58px;min-height:30px;padding:3px 6px;font-size:14px;text-align:right;vertical-align:middle" aria-label="Quantity of ' + esc(x.name) + ' bought (' + esc(unit) + ')"> ' + esc(unit);
    }
    function row(x, meta, paid) {
      return '<div class="pline"><input type="checkbox" name="inc_' + esc(x.itemId) + '" checked aria-label="Bought ' + esc(x.name) + '" style="width:22px;height:22px;accent-color:var(--green)">' +
        '<div class="pinfo"><span class="pname">' + esc(x.name) + '</span><span class="pmeta">' + qtyField(x) + (meta ? ' · ' + esc(meta) : '') + '</span></div>' +
        '<input class="input" style="width:96px;min-height:38px;text-align:right" name="paid_' + esc(x.itemId) + '" value="' + esc(paid) + '"' + (paid ? '' : ' placeholder="DT"') + ' inputmode="decimal" aria-label="Paid for ' + esc(x.name) + '"></div>';
    }
    var h = '<form data-form="finish">';
    h += '<p class="small muted" style="margin-top:0">' + (draft.anyDone ? 'Recording the items you ticked.' : 'Nothing was ticked, so every item in the plan is included — untick what you did not buy.') + ' Correct the quantity and the amount from your receipt; what you type is recorded as the price paid.</p>';
    draft.stops.forEach(function (st, si) {
      h += '<div class="stop"><div class="stop-head"><span class="stop-num">' + (si + 1) + '</span><div><b>' + esc(st.seller ? st.seller.name : 'Shop') + '</b></div></div>' + (scan ? scan.box(si) : '');
      st.lines.forEach(function (x) {
        // Brand and the planned unit price (the quantity is the field).
        var l = x.planLine, o = l.offer, meta = [], perUse = !!(o.uses && l.need && l.need.base === o.uses.base), known = l.unitCost !== undefined && l.unitCost !== null;
        var unit = known ? l.unitBase : perUse ? o.uses.base : o.pack.base, up = UNITS.unitPriceLabels(known ? l.unitCost : perUse ? o.perUse : o.unitPrice, unit)[0];
        if (o.brand) meta.push(o.brand + (o.variant ? ' ' + o.variant : ''));
        if (up && unit !== 'pack') meta.push(up);
        h += row(x, meta.join(' · '), x.cost.toFixed(3));
      });
      h += '<div class="grid2" style="padding:8px 14px">' + field('Paid with Pluxee', num('plux_' + st.sellerId, st.pluxee || 0)) + field('Paid by card', num('card_' + st.sellerId, 0)) + '</div></div>';
    });
    if (draft.others.length) {
      h += '<div class="stop"><div class="stop-head"><span class="stop-num">+</span><div><b>Other items</b><small>enter what you paid</small></div></div>' + (scan ? scan.box('other') : '');
      draft.others.forEach(function (x) { h += row(x, '', ''); });
      h += '<div style="padding:8px 14px">' + field('Bought at', '<select class="input" name="otherSeller">' + sellersSorted().map(function (s) { return opt(s.id, s.name, draft.stops[0] ? draft.stops[0].sellerId : hh.convenientSellerId); }).join('') + '</select>') + '</div></div>';
    }
    h += field('Date', input('date', U.isoDate(new Date()), 'type="date"')) +
      check('receiptConfirmed', false, 'All amounts match my receipt (record them as confirmed prices)') +
      '<button class="btn primary full" type="submit">' + icon('check') + 'Save trip</button></form>';
    finishPlan = plan;
    UI.openSheet('Finish trip', h, { key: 'finish' });
  }
  UI.onClick('finish-trip', openFinishTrip);
  UI.onSubmit('finish', function (f) {
    var plan = finishPlan;
    if (!plan) { UI.closeSheet(true); UI.toast('Open Finish trip again'); return; }
    var d = UI.formData(f), draft = TS.budget.tripDraft(plan);
    // Raw entries only: which amounts are confirmed prices is decided by the engine (TS.budget.buildTrip).
    var missingAmount = 0, badQty = 0;
    function entry(x, planLine) {
      if (!d['inc_' + x.itemId]) return null;
      var cost = U.num(d['paid_' + x.itemId]), qtyText = d['qty_' + x.itemId], qty = qtyText ? U.num(qtyText) : null;
      if (cost === null || cost < 0) { missingAmount++; return null; }
      if (qtyText && !(qty > 0)) { badQty++; return null; }
      return { itemId: x.itemId, planLine: planLine, need: planLine ? planLine.need : x.need, cost: cost, qty: qty };
    }
    var stopsIn = [];
    draft.stops.forEach(function (st) {
      var lines = st.lines.map(function (x) { return entry(x, x.planLine); }).filter(Boolean);
      // pluxeeDraft: what the field suggested, so the engine knows whether the household changed it.
      if (lines.length) stopsIn.push({ sellerId: st.sellerId, lines: lines, pluxee: U.num(d['plux_' + st.sellerId], 0), pluxeeDraft: st.pluxee, card: U.num(d['card_' + st.sellerId], 0) });
    });
    var other = draft.others.map(function (x) { return entry(x, null); }).filter(Boolean);
    if (other.length) {
      var ex = stopsIn.filter(function (s) { return s.sellerId === d.otherSeller; })[0];
      if (ex) ex.lines = ex.lines.concat(other); else stopsIn.push({ sellerId: d.otherSeller, lines: other, pluxee: 0, card: 0 });
    }
    if (missingAmount) { UI.toast('Enter what you paid for the ticked items (or untick them)'); return; }
    if (badQty) { UI.toast('Enter the quantity you bought (above 0) for the ticked items'); return; }
    if (!stopsIn.length) { UI.toast('Nothing selected'); return; }
    var created = A.finishTrip(plan, { date: d.date, receiptConfirmed: !!d.receiptConfirmed, stops: stopsIn });
    finishPlan = null;
    var t = V.tripsOf(created)[0];
    UI.closeSheet(true);
    if (!t) { UI.toast('Nothing was recorded — the items are no longer on the list'); return; }
    var sv = t.savings;
    UI.toast('Trip saved: ' + t.totalText + (t.saving > 0.005 ? ' · saved ' + (sv.measured > 0.005 ? money(sv.measured, 2) + ' measured' + (sv.estimated > 0.005 ? ' + ≈ ' + money(sv.estimated, 2) + ' est.' : '') : '≈ ' + money(t.saving, 2) + ' (estimate)') +
      (t.travelExtra > 0.005 ? ', net ≈ ' + money(t.net, 2) + ' after travel' : '') : ''), null, null, 6000);
  });

  // =================================================================================== history / trips
  function openHistory() {
    var trips = V.tripsOf(S.all('purchases'));
    var h = trips.length ? '' : '<div class="empty"><b>No trips yet</b>Finished shopping trips appear here with what you paid and saved.</div>';
    // (track U) "Scan a receipt": the prices on a receipt photo, saved after review (TS.scan; only when the phone app reads photos)
    if (TS.scan && TS.scan.historyEntry) h = guard(function () { return TS.scan.historyEntry(); }, '') + h;
    var byMonth = U.groupBy(trips, function (t) { return U.monthKey(t.date); });
    Object.keys(byMonth).sort().reverse().forEach(function (m) {
      var ts = byMonth[m], approx = ts.some(function (t) { return t.unconfirmed > 0.005; });
      h += '<div class="section-title">' + esc(V.monthName(m)) + '<span class="small muted">' + (approx ? '≈ ' : '') + money(U.sum(ts, function (t) { return t.total; }), 1) + '</span></div><div class="card flat">';
      ts.forEach(function (t) {
        h += '<div class="inv"><button class="pinfo" data-action="open-trip" data-id="' + esc(t.id) + '"><span class="pname">' + esc(t.shops.join(' + ')) + '</span><span class="pmeta">' + esc(dateLabel(t.date)) + ' · ' + t.lines + ' items' + (t.savingText ? ' · ' + esc(t.savingText) : '') + '</span></button><b>' + esc(t.totalText) + '</b></div>';
      });
      h += '</div>';
    });
    if (trips.some(function (t) { return t.unconfirmed > 0.005; })) h += '<p class="small muted">≈ = includes plan prices that were not checked against a receipt.</p>';
    UI.openSheet('History', h, { key: 'history', render: null });
  }
  UI.onClick('open-history', openHistory);
  UI.onClick('open-trip', function (el) {
    var id = el.getAttribute('data-id');
    var t = V.tripsOf(S.all('purchases')).filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    var unchecked = TS.budget.isUnchecked, sv = t.savings, parts = [];
    if (sv.measured > 0.005) parts.push(money(sv.measured, 2) + ' measured');
    if (sv.estimated > 0.005) parts.push('≈ ' + money(sv.estimated, 2) + ' estimated');
    var h = '<p class="small muted" style="margin-top:0">' + esc(dateLabel(t.date)) + '</p>';
    // Savings stay apart by kind; extra travel (shops visited vs. the usual shop alone) comes off before the net.
    if (parts.length) h += '<p class="small" style="margin-top:0">' + esc('Saved ' + parts.join(' + ') + (t.travelExtra > 0.005 ? ' − ≈ ' + money(t.travelExtra, 2) + ' extra travel → net ≈ ' + money(t.net, 2) : '')) + '</p>';
    t.purchases.forEach(function (p) {
      h += '<div class="card flat"><div class="row between"><b>' + esc(V.sellerName(p.sellerId)) + '</b><b>' + ((p.lines || []).some(unchecked) ? '≈ ' : '') + money(p.total) + '</b></div>';
      (p.lines || []).forEach(function (l) {
        h += '<div class="kv"><span>' + esc(l.name) + (l.qtyBase ? ' · ' + esc(UNITS.fmtBase(l.qtyBase, l.base)) : '') + (l.saving && l.saving.amount > 0 ? ' <span class="chip ' + (l.saving.kind === 'measured' ? 'green' : '') + '">' + (l.saving.kind === 'measured' ? 'saved ' : '≈ saved ') + money(l.saving.amount, 2) + '</span>' : '') + '</span><b>' + (unchecked(l) ? '≈ ' : '') + money(l.cost) + '</b></div>';
      });
      var pay = p.payments || {}, extra = U.num(p.transport && p.transport.extra, 0);
      h += '<p class="small muted" style="margin:6px 0 0">' + [pay.pluxee ? 'Pluxee ' + money(pay.pluxee) : '', pay.card ? 'card ' + money(pay.card) : '', pay.cash ? 'cash ' + money(pay.cash) : ''].filter(Boolean).join(' · ') + (p.transport && p.transport.cost ? ' · travel ≈ ' + money(p.transport.cost, 2) + (extra > 0.005 ? ' (' + money(extra, 2) + ' extra)' : '') : '') + '</p></div>';
    });
    if (t.unconfirmed > 0.005) h += '<p class="small muted">≈ = plan price, not checked against a receipt.</p>';
    h += '<button class="btn danger full" data-action="trip-delete" data-id="' + esc(id) + '">' + icon('trash') + 'Delete this trip</button><p class="small muted">Deleting removes the spending and savings of this trip. Stock and recorded prices stay as they are.</p>';
    UI.openSheet('Trip', h, { push: UI.sheetOpen(), key: 'trip:' + id });
  });
  UI.onClick('trip-delete', function (el) {
    if (!UI.confirm('Delete this trip from the history?')) return;
    A.deleteTrip(el.getAttribute('data-id'));
    UI.closeSheet(true);
    UI.toast('Trip deleted');
  });

  // =================================================================================== lists
  function listsHtml() {
    var active = A.activeListId();
    var lists = S.all('lists').slice().sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
    var h = '<div class="card flat">';
    lists.forEach(function (l) {
      var n = S.all('listItems').filter(function (i) { return i.listId === l.id && !i.done; }).length;
      h += '<div class="inv"><button class="pinfo" data-action="list-select" data-id="' + esc(l.id) + '"><span class="pname">' + esc(l.name) + (l.id === active ? ' <span class="chip green">open</span>' : '') + '</span><span class="pmeta">' + n + ' to buy</span></button></div>';
    });
    h += '</div><form data-form="list-new" class="row" style="gap:8px">' + input('name', '', 'placeholder="New list, e.g. Ramadan, Cats, Party"') + '<button class="btn soft" type="submit">Create</button></form>';
    return h;
  }
  UI.onClick('open-lists', function () { UI.openSheet('My lists', '', { key: 'lists', render: listsHtml }); });
  UI.onClick('list-select', function (el) { A.setActiveList(el.getAttribute('data-id')); UI.closeSheet(true); if (TS.app) TS.app.go('lists'); });
  UI.onSubmit('list-new', function (f) { var d = UI.formData(f); if (!d.name) return; A.createList(d.name); UI.closeSheet(true); if (TS.app) TS.app.go('lists'); UI.toast('List created'); });

  /** What the user changed in a field of the open sheet (null if untouched), so a re-render (sync, photos…) keeps it. */
  function keptValue(form, name) {
    var el = document.querySelector('#sheetBody form[data-form="' + form + '"] [name="' + name + '"]');
    return el && (el.value !== el.defaultValue || el.hasAttribute('data-kept')) ? el.value : null;
  }
  function listOptionsHtml() {
    var id = A.activeListId(), l = id ? S.get('lists', id) : null;
    // Exactly what Clear removes (A.clearBought): every ticked item of the list, also purchased ones the list no longer shows.
    var done = id ? A.itemsOf(id).filter(function (i) { return i.done; }).length : 0;
    var newName = keptValue('list-rename', 'name'), code = keptValue('import-code', 'code');
    return (l ? '<form data-form="list-rename" data-id="' + esc(l.id) + '" class="row" style="gap:8px">' + input('name', newName !== null ? newName : l.name, newName !== null ? 'data-kept' : '') + '<button class="btn soft" type="submit">Rename</button></form>' : '') +
      '<div class="btns">' + (done ? '<button class="btn quiet" data-action="clear-bought">Clear ' + done + ' bought</button>' : '') +
      '<button class="btn quiet" data-action="open-lists">Switch list</button></div>' +
      '<div class="section-title">Bring in a list</div><form data-form="import-code"><textarea class="input" name="code" rows="3"' + (code !== null ? ' data-kept' : '') + ' placeholder="Paste a TUNISMART1:… share code from the old app, or any list (one item per line)">' + esc(code || '') + '</textarea><button class="btn soft full" style="margin-top:8px" type="submit">Add to this list</button></form>' +
      // (track U) the prices of a receipt photo (TS.scan; only when the phone app reads photos)
      (TS.scan && TS.scan.menuEntry ? guard(function () { return TS.scan.menuEntry(); }, '') : '') +
      '<div class="btns"><button class="btn quiet" data-action="open-settings">' + icon('gear') + 'Settings</button>' + (S.all('lists').length > 1 && l ? '<button class="btn danger" data-action="list-delete" data-id="' + esc(l.id) + '">Delete list</button>' : '') + '</div>';
  }
  // Rendered (not a snapshot) so the Clear count follows the list: gone once cleared, back after Undo.
  UI.onClick('open-list-options', function () { UI.openSheet('List options', '', { key: 'list-options', render: listOptionsHtml }); });
  UI.onSubmit('list-rename', function (f) { A.renameList(f.getAttribute('data-id'), UI.formData(f).name); UI.closeSheet(true); });
  UI.onClick('list-delete', function (el) {
    var l = S.get('lists', el.getAttribute('data-id'));
    if (!l || !UI.confirm('Delete “' + l.name + '” and its items?')) return;
    A.deleteList(l.id); UI.closeSheet(true); UI.toast('List deleted');
  });
  UI.onSubmit('import-code', function (f) {
    var text = UI.formData(f).code;
    if (!text) return;
    var data = TS.seed.decodeShareCode(text);
    if (data) { var r = A.importV2(data); UI.closeSheet(true); UI.toast('Imported ' + r.items + ' items and ' + r.prices + ' prices (marked as entered, please check)'); return; }
    // A share code that does not decode was cut short when copied: never turn it into list items.
    if (/TUNISMART1:/i.test(text)) { UI.toast('This share code is incomplete — copy the whole message again and paste it here', null, null, 6000); return; }
    var res = A.addFromText(text, A.activeListId());
    UI.closeSheet(true);
    UI.toast('Added ' + res.length + ' item' + (res.length === 1 ? '' : 's'));
  });

  // =================================================================================== settings
  function andList(xs) { return xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]; }
  function isCommunitySource(s) { return s.feed === 'openprices' || s.id === 'openprices' || s.prices === 'community'; }
  /** Sources whose prices this phone reads online (a price feed that exists and is switched on), Open Prices included. */
  function feedsInUse() {
    if (!TS.pricefeed) return [];
    return allSources().filter(function (s) { return s && s.feed && s.prices && s.prices !== 'none' && feedOn(s.feed); });
  }
  /** "How TuniSmart decides", first paragraph: where prices come from. Without any price read online, the original text
      (no live connection to any shop's catalogue); otherwise the shops read online, by name, and what their prices are worth. */
  function pricesFromText() {
    var auto = [], ind = [], comm = false;
    feedsInUse().forEach(function (s) { if (isCommunitySource(s)) comm = true; else if (s.prices === 'auto') auto.push(s.name); else ind.push(s.name); });
    var tail = 'Each price shows where it came from and how old it is; old prices are flagged, never shown as current.';
    if (!auto.length && !ind.length && !comm) return 'Prices come only from what you record (shelf, receipt, memory or estimate). ' + tail + ' There is no live connection to any shop’s catalogue.';
    var shops = auto.concat(ind);
    return 'Prices come from what you record (shelf, receipt, memory or estimate)' + (shops.length ? ' and from the websites of ' + andList(shops) + ', read on this phone' : '') + '. ' +
      (auto.length ? andList(auto) + ': official prices, current only while their published dates are valid (undated: ' + TS.prices.OFFICIAL_FRESH_DAYS + ' days after a check). ' : '') +
      (ind.length ? andList(ind) + ': website prices, indicative only, never counted as current. ' : '') +
      (comm ? 'Prices shared on Open Prices are shown as old, dated prices. ' : '') +
      'A promotion announced for later shows as “Not active yet” and counts from its first day. ' + tail +
      // no shop read online (only the community prices): still no connection to any shop's catalogue
      (shops.length ? ' There is no live connection to the other shops’ catalogues: local shops (souk, butcher, greengrocer…) and the others have only the prices you see.'
        : ' There is no live connection to any shop’s catalogue: every shop has only the prices you see.');
  }
  var PRICE_CAP = { auto: 'official prices read automatically', indicative: 'website prices, indicative only', none: 'no prices online' };
  var PROMO_CAP = { auto: 'promotions from its catalogue', online: 'promotions of its online shop, indicative', flyer: 'flyer link only, no prices read from it', none: 'no promotions online' };
  /** Settings › Online prices: what each shop's website gives this phone, its note, what this phone reads there, its current
      flyers, and a switch per source the app contacts (TS.pricefeed.setEnabled through feed-enable): it governs every request
      to that website — prices, flyer list, store list (C3/F2). Hidden when the online price checks are not part of the app. */
  function onlinePricesHtml() {
    // shown only when the online price checks are part of the app: without them no source is read, whatever the table says
    var PF = TS.pricefeed, list = PF ? allSources() : [], now = new Date(), P = TS.prices;
    if (!list.length) return '';
    var flyers = PF.flyers ? guard(function () { return PF.flyers(); }, []) : [];
    if (!Array.isArray(flyers)) flyers = [];
    var h = '<div class="section-title" id="set-online">Online prices</div><div class="card flat src-settings">' +
      '<p class="small muted" style="margin-top:0">What this phone can read on each shop’s own website. A price read online always shows where it comes from and when it was checked; a shop with no prices online needs the prices you see.</p>';
    list.forEach(function (s) {
      if (!s || !s.name) return;
      var caps = isCommunitySource(s) ? ['community prices, shown as old dated prices'] : [PRICE_CAP[s.prices] || PRICE_CAP.none, PROMO_CAP[s.promos] || PROMO_CAP.none];
      var links = (flyers || []).filter(function (f) { return f && (f.retailer === s.id || (s.feed && f.retailer === s.feed)); }).map(function (f) {
        var when = f.validFrom && f.validTo ? ' (' + P.dayText(f.validFrom, now) + ' – ' + P.dayText(f.validTo, now) + ')' : f.validTo ? ' (until ' + P.dayText(f.validTo, now) + ')' : '';
        return openLink(f.url, 'View ' + (f.title || 'flyer') + when);
      }).join(' ');
      // a switch wherever this phone asks something (Carrefour: its flyer list and store list, never its prices)
      var canSwitch = !!(PF && PF.setEnabled && s.feed), on = canSwitch && feedOn(s.feed);
      h += '<div class="src-set"><div class="src-set-text"><span class="pname">' + esc(s.name) + '</span><span class="pmeta">' + esc(caps.join(' · ')) + '</span>' +
        (s.note ? '<span class="pmeta">' + esc(s.note) + '</span>' : '') + (s.reads ? '<span class="pmeta">Read on this phone: ' + esc(s.reads) + '</span>' : '') +
        (links ? '<span class="pmeta">' + links + '</span>' : '') + '</div>' +
        (canSwitch ? '<label class="check-row src-toggle"><input type="checkbox" data-change="feed-enable" data-feed="' + esc(s.feed) + '"' + (on ? ' checked' : '') + '> Read</label>' : '') + '</div>';
    });
    // Shop websites: a shop's website opened in the app, prices saved from its pages (phone app only)
    return h + guard(function () { return TS.webpricesUI ? TS.webpricesUI.settingsHtml() : ''; }, '') + '</div>';
  }
  UI.onChange('feed-enable', function (el) {
    var PF = TS.pricefeed, feed = el.getAttribute('data-feed'), on = !!el.checked;
    if (!PF || !PF.setEnabled || !feed) return;
    var ok = guard(function () { PF.setEnabled(feed, on); return true; }, false);
    var src = allSources().filter(function (s) { return s && s.feed === feed; })[0], name = src ? src.name : feed;
    // (F6) the source as a whole (its switch governs every request to it): "Open Prices (community prices) is read …"
    if (src && isCommunitySource(src)) name += ' (community prices)';
    UI.toast(!ok ? 'Could not change this setting' : on ? name + ' is read online on this phone again'
      : name + ' is no longer read online on this phone' + (src && isCommunitySource(src) ? '' : ' — nothing is asked of its website'));
    UI.refreshSheet(true);
  });
  function settingsHtml() {
    var hh = S.household();
    var tr = Object.assign({}, TS.optimizer.DEFAULT_TRANSPORT, hh.transport || {});
    var pets = hh.pets || {};
    var cid = E.convenientId(S.snapshot());
    var theme = S.meta('theme', 'system');
    var h = '<div class="section-title" id="set-household">Budget &amp; household</div><form class="card flat" data-form="household">' +
      '<div class="grid2">' + field('Monthly budget (DT)', num('budget', (hh.budget || {}).monthly), 'Baseline ' + esc(money(TS.budget.baselineOf(hh.budget), 0)) + ', kept to compare') + field('Pluxee per month (DT)', num('pluxeeMonthly', hh.pluxeeMonthly)) + '</div>' +
      '<div class="grid3">' + field('Adults', num('adults', hh.adults)) + field('Cats', num('cats', pets.cats)) + field('Cooked meals / day', num('mealsPerDay', hh.mealsPerDay)) + '</div>' +
      field('Partner’s name in the app', input('partnerLabel', hh.partnerLabel || 'Hubby')) +
      check('freezer', !(hh.storage && hh.storage.freezer === false), 'We have a freezer (bulk meat/bread can be frozen)') +
      '<button class="btn primary full" type="submit">Save</button></form>';
    h += '<div class="section-title" id="set-shops">Shops<button class="linkbtn" data-action="seller-edit">+ Add shop</button></div><div class="card flat">';
    sellersSorted().forEach(function (s) {
      var t = CAT.SELLER_TYPES.filter(function (x) { return x.key === s.type; })[0];
      h += '<div class="inv"><button class="pinfo" data-action="seller-edit" data-id="' + esc(s.id) + '"><span class="pname">' + esc(s.name) + (s.id === cid ? ' <span class="chip green">usual shop</span>' : '') + (s.disabled ? ' <span class="chip">hidden</span>' : '') + '</span><span class="pmeta">' +
        esc([t ? t.label : s.type, shopPlaceText(s), s.zone, s.pluxee ? 'Pluxee' : ''].filter(Boolean).join(' · ')) + '</span></button></div>';
    });
    h += '</div>';
    h += '<div class="section-title" id="set-trip">Trips</div>' + tripForm(tr);
    h += '<div class="section-title" id="set-cats">Cats</div><form class="card flat" data-form="cats"><div class="grid3">' + field('Dry food g/cat/day', num('dry', pets.dryGramsPerCatPerDay)) + field('Wet food g/cat/day', num('wet', pets.wetGramsPerCatPerDay)) + field('Litter kg/week', num('litter', pets.litterKgPerWeek)) + '</div>' +
      // Optional: pouches counted one by one, litter sold by the litre.
      '<div class="grid2">' + field('Wet pouches per cat per day', num('pouches', pets.wetPouchesPerCatPerDay)) + field('Litter, litres per week', num('litterLitres', pets.litterLitresPerWeek)) + '</div>' +
      '<p class="small muted" style="margin-top:0">Used for cost per serving and per month. Check the food’s feeding guide or ask your vet.</p><button class="btn primary full" type="submit">Save</button></form>';
    h += '<div class="section-title">Appearance</div><div class="card flat"><div class="seg">' + [['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(function (t) { return '<button class="' + (theme === t[0] ? 'on' : '') + '" data-action="theme-set" data-theme="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '<div class="btns"><button class="btn quiet" data-action="banner-change">' + icon('image') + 'Change banner photo</button>' + (S.meta('bannerImage', null) ? '<button class="btn quiet" data-action="banner-reset">Default banner</button>' : '') + '</div></div>';
    var sh = V.shareState();
    h += '<div class="section-title">Live sharing</div><div class="card flat"><div class="row between"><span class="small">' + esc(sh.detail || sh.text) + '</span><button class="btn soft small" data-action="open-share">' + (SY.configured() ? 'Manage' : 'Set up') + '</button></div></div>';
    h += onlinePricesHtml();
    h += '<div class="section-title">Your data</div><div class="card flat"><div class="btns" style="margin-top:0"><button class="btn quiet" data-action="export-backup">Save a backup</button><button class="btn quiet" data-action="import-backup">Restore / import</button></div>' +
      '<p class="small muted">A backup contains lists, prices, stock, trips, settings and your own photos (up to about 10 MB of photos; pictures found on Open Food Facts download again). When you restore, you choose: replace this phone’s data with the backup, or merge it, keeping newer changes made on this phone. You can also import a backup file from the previous TuniSmart version.</p>' +
      '<button class="btn danger full" data-action="reset-all">Erase everything on this phone</button></div>';
    h += '<details class="more"><summary>How TuniSmart decides</summary><div class="small muted" style="line-height:1.55">' +
      '<p>' + esc(pricesFromText()) + '</p>' +
      '<p>The plan picks the cheapest realistic total including travel. An extra shop is only added if it saves at least the amount you set per extra stop. Your brand and quality rules always come before the cheapest price.</p>' +
      '<p>Savings are counted once per item. “Measured” needs a confirmed price paid and a ' + (TS.pricefeed ? 'shelf, receipt or current official price' : 'shelf or receipt price') + ' at your usual shop; everything else is labelled as an estimate.</p>' +
      '<p>Photos from Open Food Facts are suggestions until you confirm them. Your own photos stay on the phone' + (SY.ready() ? ' and in your household’s private storage' : '') + '.</p></div></details>';
    return h;
  }
  // ---------- trip settings: how you travel, from where, and when an extra stop is worth it (TS.trip) ----------
  var TRIP_MODES = [['walk', 'On foot'], ['car', 'By car'], ['taxi', 'Taxi'], ['louage', 'Louage / bus']];
  /** The note under the fuel price: the official pump price (dated, checked) or the household's own. */
  function fuelNote(price) {
    var T = TS.trip, p = U.num(price, null), off = T && p > 0 ? T.officialFuel(p) : null;
    if (off) return 'Official price since ' + dateLabel(T.FUEL.date) + ' (' + off.label.toLowerCase() + '; checked ' + dateLabel(T.FUEL.checked) + ') — edit it if you pay another price.';
    return p > 0 ? 'Your price.' : 'Enter the price you pay.';
  }
  function perKmText(l100, price, costPerKm) {
    var a = U.num(l100, null), b = U.num(price, null);
    if (a > 0 && b > 0) return 'Fuel ≈ ' + money(a / 100 * b) + ' per km (' + trimNum(a) + ' L/100 km × ' + trimNum(b) + ' DT/L).';
    return 'Fill in both to count the fuel; until then ' + money(Math.max(0, U.num(costPerKm, 0.25))) + ' per km is used.';
  }
  function upFirst(t) { t = String(t || ''); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; }
  /** The usual shop's branch or place, under its choice in Trip settings. */
  function usualPlace(id) {
    var s = id ? S.get('sellers', id) : null, BR = TS.branches;
    if (!s) return 'Savings are measured against your usual shop.';
    return BR && BR.describe ? upFirst(BR.describe(s).text) : '';
  }
  function tripForm(tr) {
    // What a detour costs depends on how you travel: fuel by car (L/100 km × DT/L), a fare per km by taxi or louage,
    // distance and minutes on foot. With the home and the shops on the map, the plan measures each detour (TS.trip).
    var T = TS.trip, hh = S.household(), O = TS.optimizer;
    var d = TS.branchsheet && TS.branchsheet.takeDraft ? TS.branchsheet.takeDraft('transport') : null; // back from "Set home"
    var v = Object.assign({}, tr, d || {});
    var mode = T && T.MODE_LABEL[v.mode] ? v.mode : 'car';
    var tm = O.TRANSPORT_MODES.filter(function (m) { return m.key === mode; })[0] || O.TRANSPORT_MODES[0];
    var ts = T ? T.settings(hh) : null, home = ts ? ts.home : null;
    // Preferred shopping area: one of the areas set on the shops (Shops › Area / zone).
    var zones = [], seen = {}, zoneSel = v.preferredZone || '';
    S.all('sellers').forEach(function (s) { var z = String(s.zone || '').trim(), k = U.key(z); if (k && !seen[k]) { seen[k] = z; zones.push(z); } });
    if (zoneSel && seen[U.key(zoneSel)]) zoneSel = seen[U.key(zoneSel)]; else if (zoneSel) zones.push(zoneSel);
    // Fuel price: the official pump price (verified and dated) is offered while none is saved.
    var saved = U.num(v.fuelPrice, null), fuelPrice = d ? v.fuelPrice : (saved > 0 ? saved : (T ? T.FUEL.types[0].price : ''));
    var thr = d ? U.num(d.minExtraStopSaving, 1) : (T ? T.threshold(hh.transport || {}) : U.num(v.minExtraStopSaving, 3));
    var thrs = T ? T.THRESHOLDS : [0.5, 1, 3], custom = !thrs.some(function (x) { return Math.abs(x - thr) < 1e-9; });
    var usualId = d ? (d.convenientSellerId || '') : (E.convenientId(S.snapshot()) || '');
    // The usual shop is always offered (even online or switched off), else the first shop would be shown chosen and
    // Save would make it the usual shop; a usual shop that is gone shows "None chosen" (and Save leaves it as it is).
    var shops = S.all('sellers').filter(function (s) { return s.id === usualId || (s.type !== 'online' && !s.disabled); })
      .sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || '')); });
    var hasUsual = shops.some(function (s) { return s.id === usualId; });
    var walkKmh = U.num(v.walkKmh, ts ? ts.walkKmh : 4.5);
    // "Set home" and "Branch" open the branch picker (track B's TS.branchsheet, which registers branch-home / branch-open):
    // drawn only when it is loaded, never as buttons that do nothing.
    var picker = !!(TS.branchsheet && TS.branchsheet.open);
    return '<form class="card flat trip-form" data-form="transport" data-mode="' + mode + '"><input type="hidden" name="mode" value="' + mode + '">' +
      field('How do you go shopping?', '<div class="seg trip-modes">' + TRIP_MODES.map(function (m) {
        return '<button type="button" class="' + (m[0] === mode ? 'on' : '') + '" data-action="trip-x-mode" data-mode="' + m[0] + '">' + esc(m[1]) + '</button>'; }).join('') + '</div>') +
      '<div class="trip-sec trip-car"><div class="grid2">' + field('Fuel use (L/100 km)', num('fuelL100', v.fuelL100, 'placeholder="e.g. 6.5" data-change="trip-x-calc"')) +
        field('Fuel price (DT/L)', num('fuelPrice', fuelPrice, 'placeholder="the price you pay" data-change="trip-x-calc"')) + '</div>' +
        '<div class="small muted trip-fuel-note">' + esc(fuelNote(fuelPrice)) + '</div>' +
        (T ? '<div class="chips trip-fuel-chips">' + T.FUEL.types.map(function (f) {
          return '<button type="button" class="' + (U.num(fuelPrice) === f.price ? 'on' : '') + '" data-action="trip-x-fuel" data-price="' + f.price + '">' + esc(f.short + ' ' + trimNum(f.price)) + '</button>'; }).join('') + '</div>' : '') +
        '<div class="small trip-out trip-perkm-out">' + esc(perKmText(v.fuelL100, fuelPrice, v.costPerKm)) + '</div></div>' +
      '<div class="trip-sec trip-fare">' + field('Cost per km (DT)', num('costPerKm', v.costPerKm), '<span class="mode-hint">' + esc(tm.hint) + '</span>') + '</div>' +
      '<div class="trip-sec trip-walk">' + field('Walking speed (km/h)', num('walkKmh', walkKmh)) +
        '<p class="small muted" style="margin-top:0">On foot nothing is charged: the plan gives the extra distance and minutes, and warns about heavy items. A stop more than ' +
        esc(trimNum(ts ? ts.maxWalkKm : 3)) + ' km out of your way is not planned on foot.</p></div>' +
      '<div class="row between b-line"><span class="small">' + (home ? 'Trips start from <b>your home</b> (' + (home.source === 'gps' ? 'phone location' : 'set on the map') + ').' :
        'Trips start from: <b>not set</b> — put your home on the map to measure each detour.') + '</span>' + (picker ? '<button class="btn ' + (home ? 'quiet' : 'soft') + ' small" type="button" data-action="branch-home">' + (home ? 'Change' : 'Set home') + '</button>' : '') + '</div>' +
      field('Usual shop', '<select class="input" name="convenientSellerId" data-change="trip-x-usual">' + (hasUsual ? '' : opt('', 'None chosen', '')) + shops.map(function (s) { return opt(s.id, s.name, hasUsual ? usualId : ''); }).join('') + '</select>') +
      '<div class="row between b-line"><span class="small muted trip-usual-place">' + esc(usualPlace(usualId)) + '</span>' + (picker ? '<button class="btn quiet small" type="button" data-action="branch-open" data-from-field="convenientSellerId">Branch</button>' : '') + '</div>' +
      field('An extra stop is worth it from', '<div class="seg trip-thr">' + thrs.map(function (x) {
        return '<button type="button" class="' + (Math.abs(thr - x) < 1e-9 ? 'on' : '') + '" data-action="trip-x-thr" data-v="' + x + '">' + esc(money(x, x < 1 ? 2 : 0)) + '</button>'; }).join('') + '</div>' +
        '<input type="hidden" name="minExtraStopSaving" value="' + esc(trimNum(thr)) + '"><input type="hidden" name="thrChosen" value="' + (d && d.thrChosen ? '1' : '') + '">',
        (custom ? 'Now ' + esc(money(thr)) + ' (your own amount); tap one to change it. ' : '') + 'What the stop must save after its extra fuel or fare.') +
      '<p class="small muted" style="margin-top:0">Only the detour compared with your usual trip is counted: a shop on your way costs nothing extra.</p>' +
      '<details class="more"><summary>More trip settings</summary>' +
        '<div class="grid2">' + field('Cost per stop (DT)', num('perStopCost', v.perStopCost), 'parking, time; used while your home is not set') + field('Max shops', num('maxStops', v.maxStops)) + '</div>' +
        field('Distance of a shop not on the map (km)', num('defaultDistanceKm', v.defaultDistanceKm), 'for shops with no place and no distance typed') +
        field('Preferred shopping area', '<select class="input" name="preferredZone">' + opt('', 'No preference', zoneSel) + zones.map(function (z) { return opt(z, z, zoneSel); }).join('') + '</select>',
          zones.length ? 'Visited first; a shop outside it must save twice the minimum.' : 'Give your shops an area under Shops to choose one.') + '</details>' +
      '<button class="btn primary full" type="submit">Save</button></form>';
  }
  function openSettings(section) {
    UI.openSheet('Settings', '', { key: 'settings', render: settingsHtml, push: UI.sheetKey() === 'list-options' });
    if (section) setTimeout(function () { var t = $('set-' + section); if (t) t.scrollIntoView({ block: 'start' }); }, 50);
  }
  UI.onClick('open-settings', function (el) { openSettings(el.getAttribute('data-section')); });
  UI.onClick('open-trip-settings', function () {
    // A function: shown again after "Set home" or "Branch" (pushed sheets), with the home and the values typed before.
    UI.openSheet('Trip settings', function () {
      return tripForm(Object.assign({}, TS.optimizer.DEFAULT_TRANSPORT, S.household().transport || {})) + '<button class="btn quiet full" data-action="open-settings" data-section="shops">Shop distances &amp; Pluxee</button>';
    }, { key: 'trip-settings' });
  });
  UI.onSubmit('household', function (f) {
    var d = UI.formData(f), hh = S.household();
    var budget = U.num(d.budget);
    if (!(budget > 0)) { UI.toast('Enter the monthly budget'); return; }
    A.updateHousehold({ budget: Object.assign({}, hh.budget, { monthly: budget }), pluxeeMonthly: U.num(d.pluxeeMonthly, 0), adults: Math.max(1, Math.round(U.num(d.adults, 2))),
      // No "Area" field any more (the preferred area is in Trip settings): the stored hh.area is left as it is.
      pets: Object.assign({}, hh.pets, { cats: Math.max(0, Math.round(U.num(d.cats, 0))) }), mealsPerDay: Math.max(1, Math.min(3, Math.round(U.num(d.mealsPerDay, 1)))),
      partnerLabel: d.partnerLabel || 'Hubby', storage: Object.assign({}, hh.storage, { freezer: !!d.freezer }) });
    UI.toast('Saved');
  });
  UI.onSubmit('transport', function (f) {
    var d = UI.formData(f), hh = S.household(), T = TS.trip;
    var mode = T && T.MODE_LABEL[d.mode] ? d.mode : (TS.optimizer.TRANSPORT_MODES.some(function (m) { return m.key === d.mode; }) ? d.mode : 'car');
    var l100 = U.num(d.fuelL100, null), price = U.num(d.fuelPrice, null);
    l100 = l100 > 0 ? U.round(l100, 2) : null;
    price = price > 0 ? U.round(price, 3) : null;
    var next = Object.assign({}, hh.transport, { mode: mode, costPerKm: Math.max(0, U.num(d.costPerKm, 0)), perStopCost: Math.max(0, U.num(d.perStopCost, 0)), defaultDistanceKm: U.num(d.defaultDistanceKm, 3),
      maxStops: Math.max(1, Math.min(6, Math.round(U.num(d.maxStops, 4)))), preferredZone: d.preferredZone || '' });
    if (d.fuelPrice !== undefined) {
      var off = T && price ? T.officialFuel(price) : null;
      next.fuelL100 = l100;
      next.fuelPrice = price;
      // Only an official price has a source (design 2.4); the household's own price has none.
      next.fuelPriceSource = off ? { kind: 'official', fuel: off.key, label: off.label, date: T.FUEL.date, checked: T.FUEL.checked, url: T.FUEL.url } : null;
      if (mode === 'car' && l100 && price) next.costPerKm = U.round(l100 / 100 * price, 4); // the car's cost per km comes from its fuel
    }
    if (U.num(d.walkKmh, null) !== null) next.walkKmh = Math.max(2, Math.min(8, U.num(d.walkKmh)));
    // The extra-stop rule is written only when one was tapped (then it is the household's choice: thresholdSetAt).
    if (d.thrChosen) { next.minExtraStopSaving = Math.max(0, U.num(d.minExtraStopSaving, 1)); next.thresholdSetAt = new Date().toISOString(); }
    else if (d.minExtraStopSaving !== undefined && d.thrChosen === undefined) next.minExtraStopSaving = Math.max(0, U.num(d.minExtraStopSaving, 3)); // an older form
    var fields = { transport: next };
    if (d.convenientSellerId && d.convenientSellerId !== E.convenientId(S.snapshot()) && S.get('sellers', d.convenientSellerId)) fields.convenientSellerId = d.convenientSellerId;
    A.updateHousehold(fields);
    UI.toast('Trip settings saved — the plan is updated');
    if (UI.sheetKey() === 'trip-settings') UI.closeSheet(true);
  });
  // The way of travelling fills in its usual costs; the numbers stay editable and are what the plan uses.
  UI.onChange('transport-mode', function (el) {
    var m = TS.optimizer.TRANSPORT_MODES.filter(function (x) { return x.key === el.value; })[0], f = el.form;
    if (!m || !f) return;
    f.elements.costPerKm.value = trimNum(m.costPerKm);
    f.elements.perStopCost.value = trimNum(m.perStopCost);
    var hint = f.querySelector('.mode-hint');
    if (hint) hint.textContent = m.hint;
  });
  function tripFormOf(el) { return el && el.closest ? el.closest('form[data-form="transport"]') : null; }
  function tripCalc(f) {
    var e = f.elements, price = e.fuelPrice ? e.fuelPrice.value : '';
    var note = f.querySelector('.trip-fuel-note'), out = f.querySelector('.trip-perkm-out');
    if (note) note.textContent = fuelNote(price);
    if (out) out.textContent = perKmText(e.fuelL100 ? e.fuelL100.value : '', price, e.costPerKm ? e.costPerKm.value : '');
    Array.prototype.forEach.call(f.querySelectorAll('[data-action="trip-x-fuel"]'), function (b) { b.classList.toggle('on', U.num(b.getAttribute('data-price')) === U.num(price)); });
  }
  // On foot / By car / Taxi / Louage: shows that way's fields and fills in its usual costs (as transport-mode does).
  UI.onClick('trip-x-mode', function (el) {
    var f = tripFormOf(el), m = el.getAttribute('data-mode');
    if (!f || !f.elements.mode) return;
    f.elements.mode.value = m;
    f.setAttribute('data-mode', m);
    Array.prototype.forEach.call(f.querySelectorAll('[data-action="trip-x-mode"]'), function (b) { b.classList.toggle('on', b === el); });
    var tm = TS.optimizer.TRANSPORT_MODES.filter(function (x) { return x.key === m; })[0];
    if (tm) {
      if (f.elements.costPerKm) f.elements.costPerKm.value = trimNum(tm.costPerKm);
      if (f.elements.perStopCost) f.elements.perStopCost.value = trimNum(tm.perStopCost);
      var hint = f.querySelector('.mode-hint');
      if (hint) hint.textContent = tm.hint;
    }
    tripCalc(f);
  });
  UI.onClick('trip-x-fuel', function (el) {
    var f = tripFormOf(el);
    if (!f || !f.elements.fuelPrice) return;
    f.elements.fuelPrice.value = el.getAttribute('data-price');
    tripCalc(f);
  });
  UI.onChange('trip-x-calc', function (el) { var f = tripFormOf(el); if (f) tripCalc(f); });
  UI.onClick('trip-x-thr', function (el) {
    var f = tripFormOf(el);
    if (!f || !f.elements.minExtraStopSaving) return;
    f.elements.minExtraStopSaving.value = el.getAttribute('data-v');
    f.elements.thrChosen.value = '1';
    Array.prototype.forEach.call(f.querySelectorAll('[data-action="trip-x-thr"]'), function (b) { b.classList.toggle('on', b === el); });
  });
  UI.onChange('trip-x-usual', function (el) {
    var f = tripFormOf(el), t = f ? f.querySelector('.trip-usual-place') : null;
    if (t) t.textContent = usualPlace(el.value);
  });
  UI.onSubmit('cats', function (f) {
    var d = UI.formData(f), hh = S.household();
    A.updateHousehold({ pets: Object.assign({}, hh.pets, { dryGramsPerCatPerDay: U.num(d.dry), wetGramsPerCatPerDay: U.num(d.wet), litterKgPerWeek: U.num(d.litter),
      wetPouchesPerCatPerDay: U.num(d.pouches), litterLitresPerWeek: U.num(d.litterLitres) }) });
    UI.toast('Saved');
  });
  /** Settings › Shops and the shop sheet: where the shop is (its branch or map place, km from home) or its typed distance. */
  function shopPlaceText(s) {
    var d = TS.branches && TS.branches.describe ? TS.branches.describe(s) : null;
    if (d && d.kind) return d.text;
    return s.distanceKm !== null && s.distanceKm !== undefined ? trimNum(s.distanceKm) + ' km' : 'distance not set';
  }
  function sellerPlaceField(s) {
    if (!s) return field('Branch / location', '<div class="small muted">Save the shop first, then choose its branch or put it on the map.</div>');
    if (s.type === 'online') return '';
    var BR = TS.branches, d = BR && BR.describe ? BR.describe(s) : null, chain = BR && BR.chainOfSeller ? BR.chainOfSeller(s) : null;
    // the picker's button only when the branch sheet (track B) is loaded: it registers branch-open
    return field('Branch / location', '<div class="row between b-line"><span class="small">' + esc(upFirst(d ? d.text : '')) + '</span>' +
      (TS.branchsheet && TS.branchsheet.open ? '<button class="btn quiet small" type="button" data-action="branch-open" data-seller-id="' + esc(s.id) + '">' + (chain ? 'Choose branch' : 'Place on map') + '</button>' : '') + '</div>',
      d && d.kind ? 'Trips are measured to this place once your home is set; the distance above is used until then.' : null);
  }
  function sellerFormHtml(id, shown) {
    var s = id ? S.get('sellers', id) : null;
    var cid = E.convenientId(S.snapshot()), usual = !!(s && s.id === cid);
    // Back from the branch picker: the values typed before it (a distance typed by hand wins over the branch's).
    var d = s && TS.branchsheet && TS.branchsheet.takeDraft ? TS.branchsheet.takeDraft('seller', s.id) : null;
    var v = s ? Object.assign({}, s) : {};
    if (d) {
      v.name = d.name; v.type = d.type; v.zone = d.zone; v.deliveryFee = d.deliveryFee; v.pluxee = !!d.pluxee; v.disabled = !!d.disabled;
      if (d.distanceKm !== shown.km) v.distanceKm = d.distanceKm;
      if (d.locationNote !== undefined) v.locationNote = d.locationNote;
    }
    shown.km = s ? trimNum(v.distanceKm) : '';
    return '<form data-form="seller"' + (s ? ' data-id="' + esc(s.id) + '"' : '') + '>' + field('Name', input('name', s ? v.name : '', 'required')) +
      field('Type', '<select class="input" name="type">' + CAT.SELLER_TYPES.map(function (t) { return opt(t.key, t.label, s ? v.type : 'local'); }).join('') + '</select>') +
      '<div class="grid2">' + field('Distance from home (km)', num('distanceKm', s ? v.distanceKm : '')) + field('Area / zone', input('zone', s ? v.zone : '', 'placeholder="shops close together share a zone"')) + '</div>' +
      sellerPlaceField(s) +
      // (integration, track A2b) where a shop is, in the household's words (entered with a price, shown with its prices)
      (s && s.type === 'online' ? '' : field('Where it is (optional)', input('locationNote', s ? v.locationNote || '' : '', 'maxlength="120" placeholder="e.g. next to the pharmacy, at the market entrance"'))) +
      field('Delivery fee (DT, online shops)', num('deliveryFee', s ? v.deliveryFee : '')) +
      check('pluxee', s ? v.pluxee : false, 'Accepts Pluxee') + check('convenient', d ? !!d.convenient : usual, 'This is our usual, most convenient shop (savings are measured against it)') +
      check('disabled', s ? v.disabled : false, 'Hide this shop from plans') +
      '<input type="hidden" name="wasUsual" value="' + (usual ? '1' : '') + '">' +
      '<button class="btn primary full" type="submit">Save</button></form>';
  }
  UI.onClick('seller-edit', function (el) {
    var id = el.getAttribute('data-id') || null, s = id ? S.get('sellers', id) : null, shown = { km: null };
    // A function: shown again after "Choose branch" (a pushed sheet) with the branch just chosen.
    UI.openSheet(s ? s.name : 'New shop', function () { return sellerFormHtml(s ? s.id : null, shown); }, { push: true });
  });
  UI.onSubmit('seller', function (f) {
    var d = UI.formData(f), id = f.getAttribute('data-id');
    if (!d.name) { UI.toast('Enter a name'); return; }
    var fields = { name: d.name, type: d.type, distanceKm: U.num(d.distanceKm), zone: d.zone, deliveryFee: U.num(d.deliveryFee), pluxee: !!d.pluxee, disabled: !!d.disabled };
    // A field the form shows (not for online shops): at most 120 characters, cleared when emptied.
    if (d.locationNote !== undefined) fields.locationNote = String(d.locationNote || '').trim().slice(0, 120) || null;
    var s;
    if (id) s = A.updateSeller(id, fields);
    else {
      var known = {};
      S.all('sellers').forEach(function (x) { known[x.id] = true; });
      s = A.addSeller(fields);
      // addSeller hands back the shop that already has this name: a "new shop" form must not overwrite its settings.
      if (s && known[s.id]) { UI.toast('“' + s.name + '” is already in your shops — open it from the list to change it', null, null, 5000); return; }
      if (s) s = A.updateSeller(s.id, fields);
    }
    var msg = 'Saved', conv = f.elements.convenient;
    if (s && d.convenient) A.updateHousehold({ convenientSellerId: s.id });
    else if (s && conv && (f.elements.wasUsual ? f.elements.wasUsual.value === '1' : conv.defaultChecked) && s.id === E.convenientId(S.snapshot())) {
      // Unticked on the usual shop: clear both places the engine reads it from (household setting, the seller's own flag).
      if (S.household().convenientSellerId === s.id) A.updateHousehold({ convenientSellerId: null });
      if (s.convenient) A.updateSeller(s.id, { convenient: false });
      var next = E.convenientId(S.snapshot()), ns = next ? S.get('sellers', next) : null;
      msg = ns ? 'Saved — ' + ns.name + ' is now your usual shop' : 'Saved — no usual shop now, so savings are not counted until you choose one';
    }
    UI.closeSheet();
    UI.toast(msg);
  });
  UI.onClick('theme-set', function (el) { S.setMeta('theme', el.getAttribute('data-theme')); if (TS.app) TS.app.applyTheme(); });
  UI.onClick('banner-change', function () {
    return UI.pickFile('fileUpload').then(function (file) {
      if (!file) return;
      return IMG.downscale(file, 1400, 0.85).then(function (blob) { return TS.db.putBlob('banner', blob); }).then(function () { S.setMeta('bannerImage', Date.now()); if (TS.app) TS.app.applyBanner(); UI.toast('Banner updated'); });
    });
  });
  UI.onClick('banner-reset', function () { TS.db.deleteBlob('banner'); S.setMeta('bannerImage', null); if (TS.app) TS.app.applyBanner(); });
  UI.onClick('export-backup', function () {
    UI.toast('Preparing the backup…');
    return A.exportBackup().then(function (backup) {
      var json = JSON.stringify(backup);
      var name = 'tunismart-backup-' + U.isoDate(new Date()) + '.json';
      var n = backup.photosIncluded || 0, skipped = backup.photosSkipped || 0;
      var what = n ? ' with ' + n + ' photo' + (n === 1 ? '' : 's') : '';
      var left = skipped ? ' ' + skipped + ' older photo' + (skipped === 1 ? ' did' : 's did') + ' not fit and ' + (skipped === 1 ? 'was' : 'were') + ' left out.' : '';
      var N = root.TuniSmartNative, ok = null;
      if (N && N.saveFile) {
        // In the app the phone writes the file: an error there is a failure too. The download link below is for a
        // browser only — the app's WebView ignores it, so it must never claim a saved file here.
        try { ok = N.saveFile(name, json); } catch (e) { ok = false; }
        // A phone app that answers says whether the file was written; an older one only opens the "save to" choice.
        if (ok === false) { UI.toast('Could not write the backup file on this phone — free some space and try again', null, null, 6000); return; }
        UI.toast((ok === true ? 'Backup ready' : 'Backup prepared') + what + ' — choose where to keep it (Drive, e-mail…).' + left, null, null, left ? 8000 : 5000);
        return;
      }
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      UI.toast('Backup saved' + what + '.' + left, null, null, left ? 8000 : 3000);
    });
  });
  UI.onClick('import-backup', function () {
    return UI.pickFile('fileImport').then(function (file) {
      if (!file) return;
      return file.text().then(function (t) {
        var obj = JSON.parse(t), replace = false;
        if (obj && obj.app === 'TuniSmart' && obj.data) {
          // After a reinstall or on a new phone the backup must come back as it was; otherwise merging keeps newer changes.
          var at = obj.exportedAt ? new Date(obj.exportedAt) : null; // the local day it was made (the file has UTC)
          replace = UI.confirm('Replace this phone’s data with the backup from ' + (at && !isNaN(at.getTime()) ? dateLabel(at) : 'an earlier date') + '?\n\nOK: this phone gets exactly the backup — best after a reinstall or on a new phone.' +
            (SY.configured() ? ' Live sharing on this phone is disconnected — set it up again afterwards.' : '') + '\nCancel: other choices.');
          if (!replace && !UI.confirm('Merge the backup into this phone’s data instead? Newer changes made on this phone are kept.')) return;
          if (replace) { SY.forget(); resetShare(); }
          UI.toast(replace ? 'Restoring the backup…' : 'Merging the backup…');
        }
        return A.importBackup(obj, { replace: replace }).then(function (r) {
          if (r.kind !== 'backup') { UI.toast('Imported ' + r.items + ' items and ' + r.prices + ' prices from the old app'); return; }
          if (replace && TS.app) { TS.app.applyTheme(); TS.app.applyBanner(); }
          var msg = r.mode === 'replace' ? 'Backup restored: ' + r.count + ' records' : r.count ? 'Restored ' + r.count + ' records' : 'Nothing newer in the backup';
          if (r.kept) msg += ' · ' + r.kept + ' kept as they are newer on this phone';
          if (r.photos) msg += ' · ' + r.photos + ' photo' + (r.photos === 1 ? '' : 's');
          if (r.photosMissing) msg += ' · ' + r.photosMissing + ' photo' + (r.photosMissing === 1 ? ' was' : 's were') + ' not in the backup — take ' + (r.photosMissing === 1 ? 'it' : 'them') + ' again or use Find';
          UI.toast(msg, null, null, 7000);
        });
      });
    }).catch(function (e) { UI.toast('Could not read that file: ' + e.message); });
  });
  UI.onClick('reset-all', function () {
    if (!UI.confirm('Erase all TuniSmart data on this phone? Save a backup first if unsure.')) return;
    SY.forget();
    return A.resetAll().then(function () { root.location.reload(); });
  });

  // =================================================================================== sharing / profile
  // Members and the latest invite are kept here, not only in the DOM: any store or sync change re-renders this sheet.
  var memberState = { hid: null, rows: null, error: null }, memberSeq = 0, lastInvite = null;
  function membersHtml() {
    var m = memberState.hid === SY.householdId() ? memberState : {};
    if (m.rows) return m.rows.map(function (r) { return '<div class="kv"><span>' + esc(r.display_name || 'Member') + (r.user_id === S.memberId() ? ' (you)' : '') + '</span><b>' + esc(r.role || '') + '</b></div>'; }).join('') || 'Only you so far.';
    return m.error ? esc('Could not load members: ' + m.error) : 'Loading members…';
  }
  function inviteHtml() {
    var inv = lastInvite;
    if (inv && (inv.hid !== SY.householdId() || (inv.expiresAt && inv.expiresAt <= Date.now()))) inv = lastInvite = null; // expired, or another household
    if (!inv) return '';
    var text = 'Join our TuniSmart household: open TuniSmart → tap + next to “Share with” → sign in → enter the code ' + inv.code + (inv.exp ? ' (valid until ' + inv.exp + ')' : '') + '.';
    return '<div class="notice"><div class="small">Invite code</div><div class="big" style="letter-spacing:2px">' + esc(inv.code) + '</div>' + (inv.exp ? '<div class="small">valid until ' + esc(inv.exp) + ', single use</div>' : '') +
      '<button class="btn soft full" style="margin-top:8px" data-action="invite-send" data-text="' + esc(text) + '">' + icon('share') + 'Send it</button></div>';
  }
  /** After sign-out / disconnect: forget the members and invite (an answer still on its way is ignored). */
  function resetShare() { memberState = { hid: null, rows: null, error: null }; memberSeq++; lastInvite = null; }
  /** The partner under "your photo": a picture of them set from this phone (kept on it only) until their own photo comes
      from their phone — then that one, with nothing to change here. No row with two or more other members. */
  function partnerRow() {
    var pa = V.partnerInfo();
    if (!pa) return '';
    var name = esc(pa.name);
    var shown = V.shownPhoto([pa.own, pa.picture], function () { if (UI.sheetKey() === 'share') UI.refreshSheet(false); });
    // Their own photo once it shows on this phone; until then (not sent or downloaded yet) this phone's picture, which can be changed.
    var own = !!pa.own && shown === pa.own;
    var face = shown ? '<img data-img="' + esc(shown) + '" alt="">' : esc(UI.initials(pa.name));
    var text = '<div style="flex:1;min-width:0"><b>' + name + '</b><div class="small muted">' + (own ? name + '’s own photo' : 'Only on this phone — ' + name + '’s own photo replaces it once they add one.') + '</div></div>';
    if (own) return '<div class="row" style="margin-top:10px"><span class="avatar partner">' + face + '</span>' + text + '</div>';
    return '<div class="row" style="margin-top:10px"><button class="avatar partner" data-action="partner-photo" aria-label="' + (pa.picture ? 'Change ' + name + '’s photo' : 'Add a photo of ' + name) + '">' + face + '</button>' + text +
      (pa.picture ? '<button class="btn quiet small" data-action="partner-photo-remove">Remove</button>' : '') + '</div>';
  }
  function shareHtml() {
    var sh = V.shareState(), hh = S.household(), prof = S.profile();
    var me = (hh.members || {})[S.memberId()] || {};
    var h = '<div class="card flat"><div class="row"><button class="avatar" data-action="profile-photo" aria-label="Change my photo">' + (me.photoImageId ? '<img data-img="' + esc(me.photoImageId) + '" alt="">' : esc(UI.initials(prof.name))) + '</button>' +
      // "Me" / "Member" are the defaults, not names: the field starts empty with its placeholder.
      '<form data-form="profile" class="row" style="gap:8px;flex:1">' + input('name', /^(me|member)$/i.test(String(prof.name || '').trim()) ? '' : prof.name || '', 'placeholder="Your name"') + '<button class="btn soft" type="submit">Save</button></form></div>' + partnerRow() + '</div>';
    h += '<div class="section-title">Live sharing<span class="sync-pill ' + sh.cls + '">' + esc(sh.text) + '</span></div><div class="card flat"><p class="small" style="margin-top:0">' + esc(sh.detail) + '</p>';
    if (!SY.configured()) {
      h += '<p class="small muted">Both phones can see the same lists, prices, stock and photos within seconds. This needs a free Supabase project (one-time setup, see the README). Until then, everything works on this phone only and you can send the list as a message.</p>' +
        '<form data-form="sync-config">' + field('Project URL', input('url', '', 'placeholder="https://xxxx.supabase.co" autocapitalize="off" spellcheck="false"')) +
        field('Public anon key', '<textarea class="input" name="key" rows="3" autocapitalize="off" spellcheck="false" placeholder="eyJ… or sb_publishable_…"></textarea>', 'Never paste the secret service_role key here.') +
        '<button class="btn primary full" type="submit">Connect</button></form>';
    } else if (sh.state === 'signed-out' || !SY.session()) {
      h += '<form data-form="sync-auth">' + field('Email', input('email', '', 'type="email" autocomplete="email" autocapitalize="off"')) + field('Password', input('password', '', 'type="password" autocomplete="current-password" minlength="6"')) +
        '<div class="btns" style="margin-top:0"><button class="btn primary" type="submit" name="how" value="in">Sign in</button><button class="btn quiet" type="submit" name="how" value="up" data-action="auth-up">Create account</button></div></form>';
    } else if (!SY.householdId()) {
      h += '<form data-form="sync-join">' + field('Invite code from ' + (hh.partnerLabel || 'your partner'), input('code', '', 'autocapitalize="characters" placeholder="ABCD-EFGH"')) + '<button class="btn primary full" type="submit">Join our household</button></form>' +
        '<p class="small muted" style="text-align:center">or, if you are the first one</p><form data-form="sync-create"><button class="btn soft full" type="submit">Create our household from this phone</button></form>';
    } else {
      h += '<div id="memberBox" class="small muted">' + membersHtml() + '</div><div class="btns"><button class="btn primary" data-action="sync-invite">' + icon('plus') + 'Invite ' + esc(hh.partnerLabel || 'partner') + '</button><button class="btn quiet" data-action="sync-pull">Sync now</button></div>' +
        '<div id="inviteBox">' + inviteHtml() + '</div>';
    }
    if (SY.configured()) h += '<div class="btns">' + (SY.session() ? '<button class="btn quiet small" data-action="sync-signout">Sign out</button>' : '') +
      (SY.session() && SY.householdId() ? '<button class="btn quiet small" data-action="sync-leave">Leave this household</button>' : '') + '<button class="btn danger small" data-action="sync-forget">Disconnect this phone</button></div>';
    h += '</div><div class="section-title">Without live sharing</div><div class="card flat"><button class="btn soft full" data-action="share-plan">' + icon('share') + 'Send the list as a message</button></div>';
    return h;
  }
  function openShare() {
    // The invite is single use: show it while this sheet is open, not again next time (it may have been used by then).
    UI.openSheet('Sharing', '', { key: 'share', render: shareHtml, onClose: function () { lastInvite = null; } });
    loadMembers();
  }
  /** Fetch the household's members: when the sheet opens, after sign-in / create / join and on "Sync now" — not on every render. */
  function loadMembers() {
    if (!SY.ready()) return;
    var hid = SY.householdId(), seq = ++memberSeq;
    function show() { var box = $('memberBox'); if (box) box.innerHTML = membersHtml(); }
    SY.members().then(function (rows) {
      if (seq !== memberSeq || SY.householdId() !== hid) return; // superseded by a newer request, a sign-out or another household
      rows = rows || [];
      // Someone new joined since the last look: the invite has just been used.
      if (lastInvite && memberState.hid === hid && memberState.rows && rows.length > memberState.rows.length) lastInvite = null;
      memberState = { hid: hid, rows: rows, error: null };
      var hh = S.household(), map = Object.assign({}, hh.members || {}), me = S.memberId(), listed = {};
      var changed = false;
      rows.forEach(function (r) {
        listed[r.user_id] = 1;
        var m = map[r.user_id];
        if (!m || m.name !== r.display_name || m.left) { m = Object.assign({}, m, { name: r.display_name }); delete m.left; map[r.user_id] = m; changed = true; }
      });
      // A member the server no longer lists left the household (or was removed): no longer shown as the partner. Only
      // from a list that includes this account — any other answer is not this household's real list.
      if (listed[me]) Object.keys(map).forEach(function (k) { if (k !== 'me' && !listed[k] && map[k] && !map[k].left) { map[k] = Object.assign({}, map[k], { left: true }); changed = true; } });
      if (changed) A.updateHousehold({ members: map });
      show();
    }).catch(function (e) {
      if (seq !== memberSeq) return;
      if (memberState.hid !== hid || !memberState.rows) memberState = { hid: hid, rows: null, error: (e && e.message) || 'no connection' }; // keep a list already shown
      show();
    });
  }
  UI.onClick('open-share', openShare);
  UI.onSubmit('profile', function (f) {
    var name = UI.formData(f).name || 'Me';
    A.setProfile({ name: name });
    var hh = S.household(), map = Object.assign({}, hh.members || {});
    map[S.memberId()] = Object.assign({}, map[S.memberId()], { name: name });
    if (S.memberId() !== 'me') delete map.me;
    A.updateHousehold({ members: map });
    UI.toast('Saved');
  });
  UI.onClick('profile-photo', function () {
    return UI.pickFile('fileUpload').then(function (file) {
      if (!file) return;
      return IMG.downscale(file, 400, 0.85).then(function (blob) {
        var id = U.uid('img');
        return TS.db.putBlob(id, blob).then(function () {
          S.put('images', { id: id, productId: null, source: 'photo', kind: 'avatar', match: 'confirmed', confirmedBy: S.memberId(), cached: true, bytes: blob.size, createdAt: Date.now() });
          var hh = S.household(), map = Object.assign({}, hh.members || {});
          map[S.memberId()] = Object.assign({ name: S.profile().name }, map[S.memberId()], { photoImageId: id });
          A.updateHousehold({ members: map });
          SY.queueImageUpload(id);
        });
      });
    });
  });
  // A picture of the partner from this phone: downscaled like an avatar, kept in this phone's photo store and settings
  // only (never synced, saved in backups); it replaces the one set before. Their own photo, once they add one, wins.
  function partnerName() { return (V.partnerInfo() || { name: S.household().partnerLabel || 'Hubby' }).name; }
  function dropBlob(id) { Promise.resolve().then(function () { return TS.db.deleteBlob(id); }).catch(function () { /* unused: erased with the rest */ }); }
  UI.onClick('partner-photo', function () {
    return UI.pickFile('fileUpload').then(function (file) {
      if (!file) return;
      return IMG.downscale(file, 400, 0.85).then(function (blob) {
        var id = U.uid('partner'), old = V.partnerPhoto();
        return TS.db.putBlob(id, blob).then(function () {
          S.setMeta('partnerPhoto', id);
          if (old && old !== id) dropBlob(old);
          UI.toast('Photo of ' + partnerName() + ' saved on this phone');
        });
      });
    });
  });
  UI.onClick('partner-photo-remove', function () {
    var id = V.partnerPhoto(), name = partnerName();
    if (!id) return;
    return Promise.resolve().then(function () { return TS.db.getBlob(id); }).catch(function () { return null; }).then(function (blob) {
      S.setMeta('partnerPhoto', null);
      dropBlob(id);
      // Undo puts the same picture back (kept in memory meanwhile), unless another one was chosen since.
      UI.toast('Photo of ' + name + ' removed', blob ? 'Undo' : null, blob ? function () {
        if (V.partnerPhoto()) return;
        Promise.resolve().then(function () { return TS.db.putBlob(id, blob); }).then(function () { S.setMeta('partnerPhoto', id); }, UI.report);
      } : null);
    });
  });
  UI.onSubmit('sync-config', function (f) {
    var d = UI.formData(f);
    SY.configure(d.url, d.key);
    UI.refreshSheet(true);
  });
  /** Sign in, or create the account when `up`. */
  function authSubmit(f, up) {
    var d = UI.formData(f);
    if (!d.email || !d.password) { UI.toast('Enter email and password'); return; }
    UI.toast(up ? 'Creating account…' : 'Signing in…');
    return (up ? SY.signUp(d.email, d.password).then(function (r) {
      if (!r.signedIn) { UI.toast('Check your email to confirm the account, then sign in', null, null, 7000); return; }
      return SY.afterSignIn();
    }) : SY.signIn(d.email, d.password)).then(function () { UI.refreshSheet(true); loadMembers(); });
  }
  // "Create account" signs up directly: no flag shared with the submit handler, which a submit blocked by validation
  // (bad email, short password) used to leave set, turning the next "Sign in" into a sign-up. Needs no requestSubmit (Chrome < 76).
  UI.onClick('auth-up', function (el) {
    var f = el.form;
    if (!f || (f.reportValidity && !f.reportValidity())) return;
    return authSubmit(f, true);
  });
  UI.onSubmit('sync-auth', function (f, ev) { return authSubmit(f, !!(ev && ev.submitter && ev.submitter.value === 'up')); });
  UI.onSubmit('sync-create', function () {
    UI.toast('Creating your household and uploading this phone’s data…');
    return SY.createHousehold(S.household().name || 'Our home', S.profile().name || 'Me').then(function () { UI.refreshSheet(true); loadMembers(); UI.toast('Household created — now invite ' + (S.household().partnerLabel || 'your partner')); });
  });
  UI.onSubmit('sync-join', function (f) {
    var code = UI.formData(f).code;
    if (!code) { UI.toast('Enter the invite code'); return; }
    UI.toast('Joining…');
    return SY.joinHousehold(code, S.profile().name || 'Me').then(function () {
      var map = Object.assign({}, S.household().members || {});
      map[S.memberId()] = Object.assign({}, map[S.memberId()], { name: S.profile().name || 'Me' });
      delete map[S.memberId()].left; // back in a household this account had left
      A.updateHousehold({ members: map });
      UI.refreshSheet(true); loadMembers(); UI.toast('Joined — your lists are now shared');
    });
  });
  UI.onClick('sync-invite', function () {
    return SY.createInvite().then(function (inv) {
      var code = typeof inv === 'string' ? inv : String((inv && inv.code) || '');
      if (!code) { UI.toast('Could not create an invite — try again'); return; }
      var at = inv && inv.expires_at ? new Date(inv.expires_at) : null;
      if (at && isNaN(at.getTime())) at = null;
      lastInvite = { hid: SY.householdId(), code: code, expiresAt: at ? at.getTime() : null, exp: at ? at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '' };
      var box = $('inviteBox');
      if (box) box.innerHTML = inviteHtml();
    });
  });
  UI.onClick('invite-send', function (el) { UI.native.share('TuniSmart invite', el.getAttribute('data-text')); });
  UI.onClick('sync-pull', function () { return SY.pullNow().then(function () { UI.toast('Up to date'); loadMembers(); }); });
  UI.onClick('sync-signout', function () { SY.signOut(); resetShare(); UI.refreshSheet(true); });
  // Membership removed on the server (e.g. this phone created a household by mistake): it can then join the right one.
  UI.onClick('sync-leave', function () {
    if (!UI.confirm('Leave this household? This phone stops sharing with it and keeps its own data. You can then join with an invite code or create a household.')) return;
    UI.toast('Leaving the household…');
    return SY.leaveHousehold().then(function () { resetShare(); UI.refreshSheet(true); UI.toast('You left the household — your data stays on this phone'); });
  });
  UI.onClick('sync-forget', function () {
    if (!UI.confirm('Disconnect this phone from live sharing? Your data stays on this phone.')) return;
    SY.forget(); resetShare(); UI.refreshSheet(true);
  });

  TS.sheets = { openProduct: openProduct, openAddPrice: openAddPrice, openSettings: openSettings, openShare: openShare, openHistory: openHistory, openFinishTrip: openFinishTrip, loadMembers: loadMembers };
})(typeof globalThis !== 'undefined' ? globalThis : this);
