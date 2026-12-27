/* TuniSmart UI — live suggestions under Add Items (TS.suggest).
   The line being typed (the segment around the caret: "2 kg tom" looks for "tom" and keeps 2 kg) is looked up at once in
   the household's products, variants and history (TS.search, ~120 ms after typing), then in the shops' catalogues on
   this phone and in Open Food Facts (TS.catsearch, after a pause). Tapping a row adds that exact product (A.addChosen)
   and clears only that line; Enter keeps adding the whole text as typed — a row is picked with Enter only once it was
   highlighted with the arrow keys of a hardware keyboard. The dropdown closes on a pick, a tap outside, an emptied
   field, Escape, a submit, a tab change, a sheet opening and Android Back (app.js and core.js call close()). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, UI = TS.ui;
  var esc = U.esc;
  var LOCAL_MS = 120, LOCAL_LIMIT = 8, OFF_SHOWN = 5, CATALOGUE_SHOWN = 4;
  var REMOTE_HOSTS = { 'images.openfoodfacts.org': 1, 'static.openfoodfacts.org': 1, 'btoc.azizacdn.com': 1, 'int01.azizacdn.com': 1, 'mg.tn': 1 };

  function $(id) { return root.document ? document.getElementById(id) : null; }
  function later(fn, ms) { var t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; }
  function S() { return TS.store; }
  function A() { return TS.actions; }
  function SR() { return TS.search; }
  function CS() { return TS.catsearch; }

  var st = { open: false, seg: null, local: [], catalogue: [], off: [], offStatus: '', rows: [], hi: -1, timer: null, bound: false, stockToast: null, skipInput: false };

  // ------------------------------------------------------------------ the line being typed
  /** Segments of the field as PARSE.splitInput cuts them (new line, ";", "،", "," but not a decimal comma), with their
      place in the text: [{ start, end, text }]. */
  function segments(value) {
    var out = [], start = 0, v = String(value || '');
    for (var i = 0; i <= v.length; i++) {
      var ch = v.charAt(i);
      var sep = i === v.length || ch === '\n' || ch === ';' || ch === '\u060c' ||
        (ch === ',' && !(/\d/.test(v.charAt(i - 1)) && /\d/.test(v.charAt(i + 1))));
      if (!sep) continue;
      out.push({ start: start, end: i, text: v.slice(start, i).replace(/\r/g, '') });
      start = i + 1;
    }
    return out;
  }
  /** The segment the caret is in (at the end of the text when the caret is unknown); atEnd: nothing but spaces after the caret. */
  function segmentAt(value, caret) {
    var v = String(value || ''), list = segments(v), at = caret === null || caret === undefined ? v.length : caret;
    for (var i = 0; i < list.length; i++) {
      if (at >= list[i].start && at <= list[i].end) return Object.assign({ index: i, atEnd: /^\s*$/.test(v.slice(at, list[i].end)) }, list[i]);
    }
    return null;
  }
  /** The field without one segment and one separator next to it (the one after the first segment, the one before any
      other), the other lines kept as typed; the caret where the segment was. */
  function withoutSegment(value, seg) {
    var v = String(value || ''), before = v.slice(0, seg.start), after = v.slice(seg.end);
    if (seg.start === 0) after = after.replace(/^[,;\u060c\n]/, '').replace(/^[ \t]+/, '');
    else before = before.slice(0, -1);
    before = before.replace(/[ \t]+$/, '');
    var text = before + after;
    if (!/[^\s,;\u060c]/.test(text)) return { text: '', caret: 0 };
    var lead = /^[\s,;\u060c]+/.exec(text), cut = lead ? lead[0].length : 0;
    text = text.slice(cut).replace(/[\s,;\u060c]+$/, '');
    return { text: text, caret: Math.max(0, Math.min(before.length - cut, text.length)) };
  }
  function caretOf(input) { try { return typeof input.selectionStart === 'number' ? input.selectionStart : null; } catch (e) { return null; } }

  // ------------------------------------------------------------------ rows
  function chipClass(kind) {
    if (kind === 'verified' || kind === 'receipt' || kind === 'official') return 'green';
    if (kind === 'historical' || kind === 'estimate' || kind === 'online') return 'warn';
    return '';
  }
  function promoChip(p) {
    if (!p || !p.label) return '';
    var V = TS.views;
    // 'verified': an active promotion of a shop's official catalogue (design §2.2: green); V.verdictChip only knows the
    // household's own verdicts (genuine / not a deal / risky) and would show it as unverified.
    if (V && V.verdictChip && p.verdict !== 'conditional' && p.verdict !== 'verified') return V.verdictChip({ verdict: p.verdict, label: p.label });
    var cls = p.verdict === 'genuine' || p.verdict === 'verified' ? 'green' : (p.verdict === 'not-a-deal' || p.verdict === 'risky') ? 'red' : 'warn';
    return '<span class="chip ' + cls + '">' + esc(p.label) + '</span>';
  }
  /** The status chip's label without the validity the promotion chip beside it gives too (F3: said once): "Verified
      promotion · until 29 Dec" next to "Promo −10% · until 29 Dec" reads "Verified promotion". The date stays on the
      promotion chip, which puts its conditions first and its date last: at 360 px the status chip is then whole and the
      date mostly shown ("… · until 29 …"); with the date on the status chip, it was cut off ("Verified promotion · unti…")
      and the status too at 320 px. Another wording ("· today only" next to "… · until 26 Dec") is kept. */
  function statusLabelBeside(statusLabel, promoLabel) {
    var s = String(statusLabel || ''), l = String(promoLabel || ''), i = l.lastIndexOf(' \u00b7 ');
    if (i <= 0) return s;
    var tail = l.slice(i);
    return s.length > tail.length && s.slice(s.length - tail.length) === tail ? s.slice(0, s.length - tail.length) : s;
  }
  function remoteAllowed(url) {
    var m = /^https:\/\/([^\/?#:]+)/i.exec(String(url || ''));
    return !!(m && REMOTE_HOSTS[m[1].toLowerCase()]);
  }
  function online() { return !!(TS.images && TS.images.online && TS.images.online()); }
  function thumbHtml(r) {
    if (r.imageId) return '<img class="thumb ac-img' + (r.imageSuggested ? ' suggested' : '') + '" data-img="' + esc(r.imageId) + '" alt="">';
    if (r.image && remoteAllowed(r.image) && online()) return '<img class="thumb ac-img ac-remote suggested" src="' + esc(r.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer">';
    var letter = String(r.name || '?').trim().charAt(0).toUpperCase() || '?';
    return '<span class="ac-letter" aria-hidden="true">' + esc(letter) + '</span>';
  }
  function rowHtml(r, i) {
    var sub = [r.brand, r.variant, r.sizeLabel, r.loose ? '' : r.unitPriceLabel].filter(function (x) { return x; }).join(' · ');
    var chips = '';
    var promo = promoChip(r.promo);
    if (r.statusLabel) chips += '<span class="chip ' + chipClass(r.statusKind) + '">' + esc(promo ? statusLabelBeside(r.statusLabel, r.promo.label) : r.statusLabel) + '</span>';
    chips += promo;
    var right = '';
    if (r.priceLabel) right = '<b>' + esc(r.priceLabel) + '</b>' + (r.sellerName ? '<small>' + esc(r.sellerName) + '</small>' : '');
    else if (r.kind === 'off') right = '<small>Open Food Facts</small>';
    return '<button type="button" class="ac-row' + (i === st.hi ? ' ac-hi' : '') + '" data-action="ac-pick" data-i="' + i + '" role="option" aria-selected="' + (i === st.hi) + '">' +
      '<span class="ac-th">' + thumbHtml(r) + '</span>' +
      '<span class="ac-tx"><b>' + esc(r.name) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + (chips ? '<span class="ac-chips">' + chips + '</span>' : '') + '</span>' +
      (right ? '<span class="ac-pr">' + right + '</span>' : '') + '</button>';
  }
  function createHtml(i) {
    var seg = st.seg, all = segments($('addInput') ? $('addInput').value : '').filter(function (s) { return s.text.trim(); });
    var label = all.length > 1 ? 'Add these ' + all.length + ' items as typed' : 'Add \u201c' + String(seg ? seg.text : '').trim() + '\u201d as typed';
    var known = false;
    try { known = all.length === 1 && !!TS.engine.matchProduct(S().snapshot(), TS.parse.parseLine(seg.text).name); } catch (e) { known = false; }
    return '<button type="button" class="ac-row ac-create' + (i === st.hi ? ' ac-hi' : '') + '" data-action="ac-create" role="option" aria-selected="' + (i === st.hi) + '">' +
      '<span class="ac-th"><span class="ac-letter ac-plus" aria-hidden="true">+</span></span>' +
      '<span class="ac-tx"><b>' + esc(label) + '</b><small>' + (all.length > 1 || known ? 'the same as pressing Enter' : 'a new item \u2014 prices can be added later') + '</small></span></button>';
  }
  function noteHtml() {
    var s = st.offStatus;
    if (s === 'pending') return '<div class="ac-note" role="status"><span class="ac-spin" aria-hidden="true"></span>Looking in Open Food Facts\u2026</div>';
    if (s === 'limited') return '<div class="ac-note">Catalogue search paused for a minute (Open Food Facts limit)</div>';
    if (s === 'error' || s === 'paused') return '<div class="ac-note">Open Food Facts not reachable \u2014 your products only</div>';
    if ((s === 'ok' || s === 'cached') && !st.off.length && !st.catalogue.length) return '<div class="ac-note">No match in Open Food Facts</div>';
    return '';
  }

  /** Open Food Facts rows the local or catalogue rows do not already show (same name, brand and size). */
  function freshOff(rows) {
    var seen = {};
    st.local.concat(st.catalogue).forEach(function (r) {
      seen[U.key(r.name) + '|' + U.key(r.brand) + '|' + (r.sizeLabel || '')] = 1;
      if (r.barcode) seen['#' + r.barcode] = 1;
    });
    return (rows || []).filter(function (r) { return !seen[U.key(r.name) + '|' + U.key(r.brand) + '|' + (r.sizeLabel || '')] && !(r.barcode && seen['#' + r.barcode]); }).slice(0, OFF_SHOWN);
  }

  function render() {
    var box = $('suggestBox');
    if (!box || !st.seg) return;
    st.rows = st.local.concat(st.catalogue, st.off);
    var h = '', i = 0;
    if (st.local.length) {
      var partial = st.local.every(function (r) { return r.partial; });
      h += '<div class="ac-group">' + (partial ? 'Closest matches' : 'Your products &amp; history') + '</div>';
      st.local.forEach(function (r) { h += rowHtml(r, i++); });
    }
    var note = noteHtml();
    if (st.catalogue.length || st.off.length || note) {
      h += '<div class="ac-group">Shops &amp; catalogues</div>';
      st.catalogue.forEach(function (r) { h += rowHtml(r, i++); });
      st.off.forEach(function (r) { h += rowHtml(r, i++); });
      h += note;
      if (st.off.length) h += '<div class="ac-attrib">' + esc(CS() ? CS().ATTRIBUTION : 'Open Food Facts') + '</div>';
    }
    h += createHtml(i);
    box.innerHTML = h;
    if (UI && UI.hydrate) UI.hydrate(box);
    var imgs = box.querySelectorAll ? box.querySelectorAll('img.ac-remote') : [];
    for (var k = 0; k < imgs.length; k++) imgs[k].addEventListener('error', hideImg);
    show(box);
  }
  function hideImg(e) { if (e && e.target) e.target.style.visibility = 'hidden'; }
  function show(box) {
    var input = $('addInput');
    if (box.hidden) box.hidden = false;
    st.open = true;
    if (input && input.setAttribute) input.setAttribute('aria-expanded', 'true');
    place();
  }
  /** Under the add bar, as wide as it, down to the tab bar at most. */
  function place() {
    var box = $('suggestBox'), form = $('addForm');
    if (!box || !form || box.hidden || !form.getBoundingClientRect) return;
    var fr = form.getBoundingClientRect(), op = box.offsetParent || document.body, or = op && op.getBoundingClientRect ? op.getBoundingClientRect() : { top: 0, left: 0 };
    box.style.top = Math.round(fr.bottom - or.top + 6) + 'px';
    box.style.left = Math.round(fr.left - or.left) + 'px';
    box.style.width = Math.round(fr.width) + 'px';
    var tab = $('tabbar'), floor = tab && tab.getBoundingClientRect ? tab.getBoundingClientRect().top : (root.innerHeight || 640);
    if (!(floor > fr.bottom)) floor = root.innerHeight || 640;
    box.style.maxHeight = Math.max(150, Math.round(floor - fr.bottom - 14)) + 'px';
  }

  // ------------------------------------------------------------------ looking up
  function update() {
    st.timer = null;
    var input = $('addInput');
    if (!input) return;
    var seg = segmentAt(input.value, caretOf(input));
    var text = seg ? seg.text.trim() : '';
    if (!seg || U.norm(text).replace(/ /g, '').length < 2) { close(); return; }
    var sameText = st.seg && st.seg.text === seg.text;
    st.seg = seg;
    if (!sameText) st.hi = -1;
    var Sx = SR(), idx = null;
    try { idx = Sx.build(S().snapshot()); st.local = Sx.query(idx, text, { limit: LOCAL_LIMIT }); } catch (e) { st.local = []; if (UI && UI.report && root.console) console.error(e); }
    var C = CS();
    st.catalogue = C ? C.catalogueRows(text, CATALOGUE_SHOWN) : [];
    if (!sameText) { st.off = []; st.offStatus = ''; }
    if (C) {
      var pq = Sx.parseQuery(text), ws = String(pq.text || '').trim().split(/\s+/), last = ws[ws.length - 1] || '';
      // Open Food Facts matches whole words: "lai" (the start of a word the household has) waits for the word to be finished.
      if (seg.atEnd && idx && Sx.isPartialWord(idx, last)) { C.cancel(); st.off = []; st.offStatus = 'partial'; }
      else {
        var asked = text;
        var r = C.request(text, function (res) {
          if (!st.open || !st.seg || st.seg.text.trim() !== asked) return;
          // A row highlighted with the arrow keys stays the same row: "Add … as typed" moves down under the new rows, a
          // highlighted older Open Food Facts row is dropped — Enter never picks a row the user did not choose.
          var before = st.local.length + st.catalogue.length, onCreate = st.hi >= 0 && st.hi === st.rows.length;
          st.off = freshOff(res.rows);
          st.offStatus = res.status;
          if (onCreate) st.hi = before + st.off.length;
          else if (st.hi >= before) st.hi = -1;
          render();
        });
        st.offStatus = r.status;
        if (r.status === 'cached') st.off = freshOff(r.rows);
        else if (r.status !== 'pending') st.off = [];
      }
    }
    render();
  }
  function schedule(ms) {
    if (st.timer) clearTimeout(st.timer);
    st.timer = later(update, ms);
  }

  // ------------------------------------------------------------------ picking
  function labelOf(res) {
    var it = res.item || {}, parts = [];
    if (res.brand && it.brandOverride) parts.push(it.brandOverride);
    if (it.variantOverride) parts.push(it.variantOverride);
    if (it.packOverride && TS.units) parts.push(TS.units.fmtBase(TS.units.toBase(it.packOverride.qty, it.packOverride.unit).qty, TS.units.toBase(it.packOverride.qty, it.packOverride.unit).base));
    return res.product.name + (parts.length ? ' (' + parts.join(' \u00b7 ') + ')' : '');
  }
  function stockText(s) {
    var V = TS.views;
    if (V && V.stockQty) return V.stockQty(s.stock.qty, s.stock.base, s.estimated);
    return TS.units.fmtBase(U.round(s.stock.qty, 3), s.stock.base);
  }
  /** The messages of the add bar (bindAddBar) for one line, the same texts. */
  function toastFor(res) {
    var label = labelOf(res), s = res.stock;
    st.stockToast = null; // a newer message replaces the one with Remove
    if (s && (s.level === 'plenty' || s.level === 'some')) {
      UI.toast('Already at home: ' + stockText(s) + ' of ' + res.product.name, res.merged ? null : 'Remove', res.merged ? null : function () { A().removeItem(res.item.id); });
      if (!res.merged) st.stockToast = { itemId: res.item.id, at: Date.now() };
    } else if (res.merged) UI.toast(label + ' was already on the list \u2014 quantity updated');
    else if (res.checking && pricesRead()) UI.toast('Checking prices for ' + label + '\u2026');
    else UI.toast('Added ' + label);
  }
  /** (B4) Some source reads prices on this phone (Settings › Online prices): with none, nothing is checked or said. */
  function pricesRead() { var PF = TS.pricefeed; return !PF || typeof PF.anyOn !== 'function' || !!PF.anyOn(); }
  function sellerName(id) { var s = id ? S().get('sellers', id) : null; return s ? s.name : String(id || ''); }
  /** "9.900 DT (5.500 DT/L)": the price, then its unit price (a price per pack: the price alone) — as the item sheet says it. */
  function priceText(b) {
    var u = b.unitLabel && !/\/pack$/.test(String(b.unitLabel)) ? String(b.unitLabel) : '';
    return U.dt(b.price) + (u ? ' (' + u + ')' : '');
  }
  /** A website that refused this check (summary.refused): "MG refused automated checks (next try after 10:31)". */
  function refusedText(r) {
    if (r.why === 'slow') return r.name + ' asked us to slow down' + (r.next ? ' until ' + r.next : '');
    return r.name + ' refused automated checks' + (r.next ? ' (next try after ' + r.next + ')' : '');
  }
  /** What the price check found, with "See" opening the item's sheet. */
  function checkedText(summary, res) {
    var label = labelOf(res);
    // (integration) a check that failed hands back null (track A2a): said, after "Checking prices for …", never left hanging
    if (!summary) return res && res.product ? 'Could not check the prices of ' + label + ' — try again from its sheet' : '';
    // (B4) every source switched off on this phone: no check ran, so nothing is said
    if (summary.off) return '';
    var shops = Number(summary.shops) || 0, promos = Number(summary.promos) || 0, b = summary.best, c = summary.card;
    if (shops > 0) {
      // (integration) the best price keeps its status, as the item sheet's check says it: an indicative website price (MG) is
      // never read as a shop's current price — "best 19.990 DT (11.106 DT/L) at MG (Website price · indicative)"
      var bestSt = b && b.statusLabel ? String(b.statusLabel).replace(/ \u00b7 checked [^\u00b7]*$/, '') : '';
      return label + ': ' + shops + ' shop' + (shops === 1 ? '' : 's') + (promos ? ' \u00b7 ' + promos + ' promotion' + (promos === 1 ? '' : 's') : '') +
        (b && b.price > 0 ? ' \u00b7 best ' + priceText(b) + (b.sellerId ? ' at ' + sellerName(b.sellerId) : '') + (bestSt ? ' (' + bestSt + ')' : '') : '') +
        // (B1) a card price the household has not confirmed ("We qualify") is told apart, never as the best price
        (c && c.price > 0 ? ' \u00b7 with ' + (c.condition || 'a card or minimum spend') + ': ' + priceText(c) + (c.sellerId ? ' at ' + sellerName(c.sellerId) : '') : '');
    }
    // A check that could not run is not "no price": offline, or shops that did not answer, are said as such.
    var failed = Array.isArray(summary.failed) ? summary.failed.filter(function (f) { return f && f.result; }) : [];
    if (failed.length && failed.every(function (f) { return f.result === 'offline'; })) return 'Prices for ' + label + ' not checked \u2014 no connection';
    var blocked = (summary.blocked || []).map(sellerName).filter(function (x) { return x; });
    if (failed.length) return 'No online price found for ' + label + ' \u2014 some shops could not be checked now, try again later';
    // (C1, C2) a website that refused the check says so, with when it is asked again — never "try again in a moment"
    var parts = (Array.isArray(summary.refused) ? summary.refused : []).filter(function (r) { return r && r.name; }).map(refusedText);
    if (blocked.length) parts.push(blocked.join(', ') + ' cannot be read automatically');
    return 'No online price for ' + label + ' yet \u2014 ' + (parts.length ? parts.join('; ') : 'add one you saw');
  }
  function checkedToast(summary, res) {
    var text = checkedText(summary, res);
    if (!text) return;
    function showIt() {
      var item = res.item && S().get('listItems', res.item.id);
      if (!item || item.deleted) return; // removed meanwhile (the stock message's Remove)
      UI.toast(text, 'See', function () { if (TS.sheets && TS.sheets.openProduct) TS.sheets.openProduct(res.product.id, res.item.id); }, 6000);
    }
    // The stock message of this pick keeps its Remove button on screen (5 s) before the price check is told.
    var mine = st.stockToast && st.stockToast.itemId === (res.item && res.item.id);
    var wait = mine ? st.stockToast.at + 5000 - Date.now() : 0;
    if (wait > 0) later(showIt, wait); else showIt();
  }
  function setField(input, text, caret) {
    input.value = text;
    try { if (input.setSelectionRange) input.setSelectionRange(caret, caret); } catch (e) { /* not focusable now */ }
    // Let the add bar resize the field (its own input listener); this one is not a new search.
    st.skipInput = true;
    var ev = null;
    try { ev = new root.Event('input', { bubbles: true }); } catch (e) {
      try { ev = document.createEvent('Event'); ev.initEvent('input', true, false); } catch (e2) { ev = null; }
    }
    if (ev && input.dispatchEvent) input.dispatchEvent(ev);
    st.skipInput = false;
  }
  /** Add the row picked; clears only its line. */
  function pick(row) {
    var input = $('addInput'), seg = st.seg;
    if (!row || !seg || !input) return null;
    var listId = A().activeListId() || A().createList('Home Staples List').id;
    var line = TS.parse.parseLine(seg.text), picking = true, early = null;
    // A price check that answers at once (offline, nothing to ask) is shown after the add message, in its place.
    var res = A().addChosen(listId, row, { row: line, onChecked: function (summary, r) { if (picking) early = [summary, r]; else checkedToast(summary, r); } });
    picking = false;
    var rest = withoutSegment(input.value, seg);
    close();
    setField(input, rest.text, rest.caret);
    if (res) toastFor(res);
    if (res && early) checkedToast(early[0], early[1]);
    return res;
  }
  function submitAsTyped() {
    var form = $('addForm');
    close();
    if (!form) return;
    if (form.requestSubmit) form.requestSubmit();
    else {
      var ev = null;
      try { ev = new root.Event('submit', { bubbles: true, cancelable: true }); } catch (e) { ev = null; }
      if (ev) form.dispatchEvent(ev);
    }
  }
  if (UI && UI.onClick) {
    UI.onClick('ac-pick', function (el) { pick(st.rows[Number(el.getAttribute('data-i'))]); });
    UI.onClick('ac-create', function () { submitAsTyped(); });
  }

  // ------------------------------------------------------------------ listeners
  function inside(node, el) { return !!(node && el && (node === el || (el.contains && el.contains(node)))); }
  function moveHighlight(dir) {
    var n = st.rows.length + 1; // the rows and "Add … as typed"
    st.hi = st.hi + dir;
    if (st.hi < -1) st.hi = n - 1;
    if (st.hi >= n) st.hi = -1;
    var box = $('suggestBox'), btns = box ? box.querySelectorAll('.ac-row') : [];
    for (var k = 0; k < btns.length; k++) {
      var on = k === st.hi;
      btns[k].classList.toggle('ac-hi', on);
      btns[k].setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && btns[k].scrollIntoView) btns[k].scrollIntoView({ block: 'nearest' });
    }
  }
  function onKey(e) {
    var input = $('addInput');
    if (!st.open || !input || e.target !== input) return;
    if (e.key === 'Escape' || e.key === 'Esc') { close(); e.stopPropagation(); e.preventDefault(); return; }
    if (e.key === 'ArrowDown' || e.key === 'Down') { e.preventDefault(); moveHighlight(1); return; }
    if (e.key === 'ArrowUp' || e.key === 'Up') { e.preventDefault(); moveHighlight(-1); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && st.hi >= 0) {
      // Only a row highlighted with the arrow keys: Enter otherwise adds the whole text as typed (the add bar's own key).
      e.preventDefault();
      e.stopPropagation();
      if (st.hi < st.rows.length) pick(st.rows[st.hi]); else submitAsTyped();
    }
  }
  function onPointer(e) {
    if (!st.open) return;
    var box = $('suggestBox');
    if (inside(e.target, box)) { e.preventDefault(); return; } // keep the keyboard and the caret in the field
    if (!inside(e.target, $('addForm'))) close();
  }

  var api = {
    /** Listeners of the dropdown (once; at document level, the add bar keeps its own). */
    bind: function () {
      if (st.bound || !root.document || !document.addEventListener) return;
      st.bound = true;
      var input = $('addInput');
      if (input && input.setAttribute) { input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-controls', 'suggestBox'); input.setAttribute('aria-expanded', 'false'); }
      document.addEventListener('input', function (e) {
        var inp = $('addInput');
        if (!inp || e.target !== inp || st.skipInput) return;
        if (!inp.value.trim()) { close(); return; }
        schedule(LOCAL_MS);
      });
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('submit', function (e) { if (e.target === $('addForm')) close(); }, true);
      document.addEventListener('pointerdown', onPointer, true);
      document.addEventListener('mousedown', onPointer, true);
      document.addEventListener('focusin', function (e) {
        var inp = $('addInput');
        if (!inp || e.target !== inp) return;
        // Ready before the first letter: the index of this snapshot.
        later(function () { try { SR().build(S().snapshot()); } catch (err) { /* shown when typing */ } }, 0);
        if (inp.value.trim()) schedule(LOCAL_MS);
      });
      if (root.addEventListener) root.addEventListener('resize', function () { if (st.open) place(); });
    },
    /** Close the dropdown; true when it was open (Android Back then does nothing else). */
    close: close,
    isOpen: function () { return !!st.open; },
    /** For tests and integration: the rows on screen, the segment, picking a row, the line helpers. */
    _state: function () { return st; },
    _pick: pick, _rowHtml: rowHtml,
    segments: segments, segmentAt: segmentAt, withoutSegment: withoutSegment, checkedText: checkedText, labelOf: labelOf
  };
  function close() {
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    if (CS()) CS().cancel();
    var was = st.open, box = $('suggestBox');
    st.open = false;
    st.seg = null; st.local = []; st.catalogue = []; st.off = []; st.rows = []; st.hi = -1; st.offStatus = '';
    if (box) { box.hidden = true; box.innerHTML = ''; }
    var input = $('addInput');
    if (input && input.setAttribute) input.setAttribute('aria-expanded', 'false');
    return was;
  }
  TS.suggest = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
