/* TuniSmart — screens for receipt and price-tag photos (track U).
   What is read from a photo is a proposal: it is shown marked ("from receipt", fields filled in from the tag), stays
   editable, and nothing is saved until the household confirms (Save trip, Save prices, Save price). The tick "All amounts
   match my receipt" of Finish trip is never set here.
   - Finish trip: "Scan receipt" for each shop and for the other items (TS.scan.tripParts, called by sheets.js). The receipt
     is read (TS.ocr), its lines matched to that shop's lines (TS.receipt.matchToPlan), their amounts filled in.
   - "Scan a receipt" (History, List options): the prices of a receipt, reviewed line by line, saved as receipt prices.
   - Price form: "Read the price tag" (TS.scan.tagBox) fills in the price, the pack or the price per kg, a "was" price and a
     brand the product already has.
   Shown only when the phone app reads photos (TS.ocr.available()). A part of the reading built separately (TS.receipt)
   that is missing says so in words; an error there never breaks a sheet. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, S = TS.store, A = TS.actions, UI = TS.ui, UNITS = TS.units;
  if (!U || !S || !A || !UI) return;
  var icon = UI.icon, esc = UI.esc;

  // =================================================================================== shared
  /** A call into a part built separately (photo reading, matching): an error there gives the fallback, never a broken sheet. */
  function guard(fn, fallback) {
    try { var v = fn(); return v === undefined || v === null ? fallback : v; } catch (e) { if (root.console && console.warn) console.warn('TuniSmart:', e); return fallback; }
  }
  function available() { return !!(TS.ocr && typeof TS.ocr.available === 'function' && guard(function () { return TS.ocr.available(); }, false)); }
  /** A function of the receipt and tag reader (TS.receipt), or null while this version has none. */
  function R(name) { var r = TS.receipt; return r && typeof r[name] === 'function' ? r[name] : null; }
  function num(v) { var x = U.num(v, null); return x !== null && isFinite(x) ? x : null; }
  function n3(v) { return U.round(v, 3).toFixed(3); }
  function trimNum(v) { return v === null || v === undefined || v === '' ? '' : String(U.round(U.num(v, 0), 3)).replace(/\.0+$/, ''); }
  function today() { return U.isoDate(new Date()); }
  function dateText(d) { return U.parseDate(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function them(n) { return n === 1 ? 'it' : 'them'; }
  function unitWord(u) { return u === 'l' ? 'L' : u || 'kg'; }
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (String(sel) === String(v) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function sheetEls(sel) { var b = UI.$('sheetBody'); return b ? Array.prototype.slice.call(b.querySelectorAll(sel)) : []; }
  function byAttr(sel, attr, value) { return sheetEls(sel).filter(function (e) { return e.getAttribute(attr) === String(value); })[0] || null; }
  function field(form, name) { var el = form && form.elements ? form.elements.namedItem(name) : null; return el && el.tagName ? el : null; }
  function hasOption(sel, v) { return Array.prototype.some.call(sel.options || [], function (o) { return o.value === String(v); }); }
  /** A date read from a photo, when it can be the day of the purchase (a misread year is not): 'YYYY-MM-DD' or null. */
  function validDate(d) {
    var s = String(d || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s > today()) return null;
    return U.daysBetween(s, new Date()) <= 400 ? s : null;
  }
  /** The household's products as the matcher wants them. */
  function productList() {
    return S.all('products').map(function (p) {
      return { id: p.id, name: p.name || '', brand: p.brand || '', variant: (p.pref && p.pref.variant) || '', packQty: num(p.packQty), packUnit: p.packUnit || null };
    });
  }
  function sortedProducts() { return S.all('products').slice().sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || '')); }); }

  // ---------- receipt lines (TS.receipt.parseReceipt items) ----------
  function weighed(it) { return !!it && (it.unit === 'kg' || it.unit === 'l'); }
  function amountOf(it) { var a = num(it && it.amount); return a !== null && a > 0 ? a : null; }
  /** What one piece cost on the receipt, or one kg / L of a weighed line, after its discount. */
  function paidUnit(it) {
    var a = amountOf(it), q = num(it && it.qty);
    if (a !== null) return q > 0 ? a / q : weighed(it) ? num(it.unitPrice) : a;
    var up = num(it && it.unitPrice);
    return up > 0 ? up : null;
  }
  /** The shop's price before a discount printed on the receipt, or null. */
  function regularUnit(it) {
    if (!(num(it && it.discount) > 0.0005)) return null;
    var up = num(it.unitPrice), q = num(it.qty), a = amountOf(it);
    if (up > 0) return up;
    return a !== null ? (a + num(it.discount)) / (q > 0 ? q : 1) : null;
  }
  function lineName(it, i) { return String((it && (it.name || it.raw)) || 'Line ' + (i + 1)).trim(); }
  /** The same article printed twice (scanned twice at the till): same name, same price each, not weighed. */
  function sameArticle(a, b) {
    if (!a || !b || weighed(a) || weighed(b)) return false;
    var ka = U.key(a.name || a.raw || ''), kb = U.key(b.name || b.raw || ''), ua = paidUnit(a), ub = paidUnit(b);
    return !!ka && ka === kb && ua > 0 && ub > 0 && Math.abs(ua - ub) < 0.0005;
  }
  /** What the receipt reader (TS.receipt.parseReceipt) is given besides the photo: today, so a misread date is not taken. */
  function readOpts() { return { today: today() }; }
  /** Whether the lines read make the receipt's total, from the reader's totalMatches and totalExplained (the stamp duty
      or rounding, a discount on the whole receipt, returns): { ok, text }, or null when no total was read. */
  function totalCheck(rc) {
    var total = num(rc && rc.total), sum = num(rc && rc.itemsSum);
    if (!(total > 0) || sum === null) return null;
    if (rc.totalMatches === true) return { ok: true, text: 'The lines add up to the receipt total.' };
    if (rc.totalExplained !== true) return { ok: false, text: 'The lines read add up to ' + U.dt(sum) + ', not the receipt total of ' + U.dt(total) + ': a line may be missing or misread — check them against the receipt.' };
    var why = [], fees = num(rc.fees), disc = num(rc.receiptDiscount), back = num(rc.returns);
    if (fees > 0.0005) why.push(U.dt(fees) + ' of stamp duty or rounding');
    if (disc > 0.0005) why.push('a discount of ' + U.dt(disc) + ' on the whole receipt');
    if (back > 0.0005) why.push('a return of ' + U.dt(back));
    return { ok: true, text: 'The lines add up to the receipt total' + (why.length ? ', counting ' + (why.length > 1 ? why.slice(0, -1).join(', ') + ' and ' + why[why.length - 1] : why[0]) : '') + '.' };
  }
  /** The reader's warnings, less those that the sentence of totalCheck already says (the return and the discount on the
      whole receipt only when it counts them). */
  function otherWarnings(rc, check) {
    var said = check ? (check.ok ? /^(The lines add up to|The receipt adds|A return of|A discount of)\b/ : /^The lines add up to\b/) : null;
    return (Array.isArray(rc && rc.warnings) ? rc.warnings : []).filter(function (w) { return w && !(said && said.test(String(w))); });
  }
  /** The household's seller for the chain a receipt names (TS.branches), or null. */
  function chainSellerId(rc) {
    var chain = rc && rc.shop && typeof rc.shop.chain === 'string' ? rc.shop.chain : null, BR = TS.branches;
    var s = chain && BR && BR.chainSeller ? guard(function () { return BR.chainSeller(chain); }, null) : null;
    return s ? s.id : null;
  }

  // =================================================================================== taking and reading a photo
  var reading = null; // the target being read ('trip:0', 'trip:other', 'tag:<product id>', 'receipt'): one photo at a time
  var BUSY = { receipt: 'Reading the receipt…', tag: 'Reading the price tag…', flyer: 'Reading the flyer page…' };
  /** The two ways to give a photo, behind the button that offers them: the camera, or a photo already on the phone. */
  function chooser(target, hint) {
    return '<div class="scan-choose" data-scan-choose="' + esc(target) + '" hidden>' + (hint ? '<p class="small muted">' + esc(hint) + '</p>' : '') +
      '<div class="btns"><button type="button" class="btn soft small" data-action="scan-pick" data-src="camera" data-for="' + esc(target) + '">' + icon('camera') + 'Take a photo</button>' +
      '<button type="button" class="btn quiet small" data-action="scan-pick" data-src="upload" data-for="' + esc(target) + '">' + icon('image') + 'Choose a photo</button></div></div>';
  }
  function outOf(target) { return byAttr('[data-scan-out]', 'data-scan-out', target); }
  function say(target, text, warn) {
    var out = outOf(target);
    if (!out) { UI.toast(text); return; }
    // a stop's receipt read before stays summed up under the message (its amounts are still filled in)
    var m = /^trip:(.+)$/.exec(String(target)), keep = m && trip && trip.results[m[1]] && finishForm() ? tripSummary(m[1]) : '';
    out.innerHTML = '<div class="scan-msg' + (warn ? ' warn' : '') + '" role="status">' + esc(text) + '</div>' + keep;
  }
  function setBusy(flow, on) {
    sheetEls('[data-for]').forEach(function (b) { if (b.getAttribute('data-for') === flow.target) b.disabled = !!on; });
    var out = outOf(flow.target);
    if (on && out) out.innerHTML = '<div class="scan-busy" role="status" aria-live="polite"><span class="scan-spin" aria-hidden="true"></span>' + esc(BUSY[flow.kind]) + '</div>';
    else if (!on && out && out.querySelector('.scan-busy')) out.innerHTML = '';
  }
  function hideChooser(target) { var c = byAttr('[data-scan-choose]', 'data-scan-choose', target); if (c) c.hidden = true; }
  function flowOf(target) {
    var t = String(target || ''), m = /^(trip|tag):(.+)$/.exec(t);
    if (t === 'receipt') return { target: t, kind: 'receipt', need: ['parseReceipt'], done: receiptRead };
    if (t === 'flyer') return { target: t, kind: 'flyer', need: ['parseFlyer'], done: flyerRead };
    if (m && m[1] === 'trip') return { target: t, kind: 'receipt', need: ['parseReceipt', 'matchToPlan'], done: function (ocr) { tripRead(m[2], ocr); } };
    if (m && m[1] === 'tag') return { target: t, kind: 'tag', need: ['parseTag'], done: function (ocr) { tagRead(m[2], ocr); } };
    return null;
  }
  /** Why this photo cannot be read in this version, or '' when it can. */
  function notReady(flow) {
    if (!available()) return 'Reading photos works only in the TuniSmart app on Android';
    return flow.need.some(function (n) { return !R(n); }) ? 'This version of TuniSmart cannot read ' + (flow.kind === 'tag' ? 'price tags' : flow.kind === 'flyer' ? 'flyers' : 'receipts') + ' from photos yet' : '';
  }
  UI.onClick('scan-open', function (el) {
    var flow = flowOf(el.getAttribute('data-for'));
    if (!flow) return;
    var no = notReady(flow);
    if (no) { say(flow.target, no, true); return; }
    var c = byAttr('[data-scan-choose]', 'data-scan-choose', flow.target), out = outOf(flow.target);
    if (c) c.hidden = !c.hidden;
    // a message about an earlier photo goes when the next one is chosen (a summary stays)
    var msg = out ? out.querySelector('.scan-msg') : null;
    if (c && !c.hidden && msg && !out.querySelector('.scan-sum')) out.innerHTML = '';
  });
  // The file input is opened in the tap itself (a phone opens the camera or the picker only from a tap).
  UI.onClick('scan-pick', function (el) {
    var flow = flowOf(el.getAttribute('data-for'));
    if (!flow) return;
    var no = notReady(flow);
    if (no) { say(flow.target, no, true); return; }
    if (reading) { UI.toast('Still reading the last photo — one moment'); return; }
    return UI.pickFile(el.getAttribute('data-src') === 'camera' ? 'fileCamera' : 'fileUpload').then(function (file) {
      if (file) return read(file, flow);
    });
  });
  function read(file, flow) {
    reading = flow.target;
    setBusy(flow, true);
    return TS.ocr.readFile(file, { kind: flow.kind }).then(function (res) {
      reading = null;
      setBusy(flow, false);
      if (!res || !res.ok) { say(flow.target, res && res.message ? res.message : TS.ocr.message('error', flow.kind), true); return; }
      try { flow.done(res.ocr); } catch (e) {
        if (root.console && console.warn) console.warn('TuniSmart:', e);
        say(flow.target, 'Couldn’t use what was read on this photo — enter it yourself, or try another photo', true);
      }
    }, function () {
      reading = null;
      setBusy(flow, false);
      say(flow.target, TS.ocr.message('error', flow.kind), true);
    });
  }

  // ---------- fields filled in from a photo: marked until the household changes them ----------
  function markEl(el, on) {
    if (!el || !el.classList) return;
    if (on) el.classList.add('scan-filled'); else el.classList.remove('scan-filled');
    var line = el.closest ? el.closest('.pline') : null, meta = line ? line.querySelector('.pmeta') : null;
    if (!meta) return;
    var any = !!line.querySelector('.scan-filled'), chip = meta.querySelector('.scan-chip');
    if (any && !chip) meta.insertAdjacentHTML('beforeend', ' <span class="chip green scan-chip">from receipt</span>');
    else if (!any && chip) chip.parentNode.removeChild(chip);
  }
  function userEdit(e) {
    var el = e.target;
    if (!el || !el.classList || e.isTrusted === false || !el.classList.contains('scan-filled')) return;
    markEl(el, false);
    if (trip && el.name && el.form && el.form.getAttribute('data-form') === 'finish') delete trip.marks[el.name];
  }
  document.addEventListener('input', userEdit);
  document.addEventListener('change', userEdit);
  /** A change made here (a box ticked, a promotion chosen) runs the form's own handlers, as a tap would. */
  function fire(el) {
    var ev;
    try { ev = new root.Event('change', { bubbles: true }); } catch (e) { ev = root.document.createEvent('Event'); ev.initEvent('change', true, true); }
    el.dispatchEvent(ev);
  }
  /** The values of a form's named fields, and putting them back (a sheet drawn again after one opened over it). */
  function keepForm(form) {
    return Array.prototype.map.call(form.elements, function (el) { return el.name ? [el.name, el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value] : null; }).filter(Boolean);
  }
  function putForm(form, vals) {
    vals.forEach(function (v) {
      var el = field(form, v[0]);
      if (!el) return;
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!v[1]; else el.value = v[1];
    });
  }

  // =================================================================================== Finish trip: Scan receipt
  // The Finish trip form open now: its draft (TS.budget.tripDraft: the lines of each shop and the other items), what each
  // receipt filled in (results by stop: '0', '1'…, 'other') and which field each one filled (marks: field name → stop).
  var trip = null;
  /** Called by sheets.js as it draws Finish trip: null when photos cannot be read (nothing is shown), else the parts. */
  function tripParts(draft) {
    trip = available() && draft ? { draft: draft, results: {}, marks: {}, keep: null } : null;
    return trip ? { box: tripBox } : null;
  }
  function tripBox(key) {
    var t = 'trip:' + key;
    return '<div class="scan-trip" data-scan-trip="' + esc(key) + '"><div class="scan-bar"><button type="button" class="btn soft small" data-action="scan-open" data-for="' + esc(t) + '">' + icon('camera') + 'Scan receipt</button>' +
      '<span class="small muted">Fills in the amounts from a photo of the receipt</span></div>' + chooser(t, 'The whole receipt of this shop, flat and well lit.') +
      '<div class="scan-out" data-scan-out="' + esc(t) + '"></div></div>';
  }
  function finishForm() { return sheetEls('form[data-form="finish"]')[0] || null; }
  /** The lines a receipt of this stop can fill: its own and, when "Bought at" is this shop, the other items. */
  function tripLines(key, form) {
    var d = trip.draft, out = [];
    function add(x, planned) {
      var owner = trip.marks['paid_' + x.itemId];
      if (owner !== undefined && owner !== key) return; // already filled from the receipt of another stop
      var o = x.planLine && x.planLine.offer, loose = !!x.loose || (!x.counted && (x.base === 'kg' || x.base === 'l'));
      var qf = field(form, 'qty_' + x.itemId), q = qf ? num(qf.value) : null;
      out.push({ key: x.itemId, name: x.name || '', brand: (o && o.brand) || '', variant: (o && o.variant) || '', qty: q > 0 ? q : x.qty,
        unit: loose ? x.base : 'unit', expected: planned ? num(x.cost) : null });
    }
    if (key === 'other') (d.others || []).forEach(function (x) { add(x, false); });
    else {
      var st = (d.stops || [])[Number(key)];
      if (!st) return out;
      (st.lines || []).forEach(function (x) { add(x, true); });
      var sel = field(form, 'otherSeller');
      if (sel && sel.value === st.sellerId) (d.others || []).forEach(function (x) { add(x, false); });
    }
    return out;
  }
  /** The quantity a receipt line gives a trip line, when both count the same way (pieces, or kg / L). */
  function qtyFor(ln, hit, it) {
    // no quantity printed on the receipt: the reader's "1 piece" is a placeholder and must not replace the trip's quantity
    if (it && it.qtyKnown === false) return null;
    var q = num(hit.qty !== undefined && hit.qty !== null ? hit.qty : it.qty);
    if (!(q > 0)) return null;
    var u = hit.unit || it.unit || null, iu = u === 'kg' || u === 'l' ? u : 'unit';
    return iu === ln.unit ? q : null;
  }
  function setVal(form, key, res, name, value) {
    var el = field(form, name);
    if (!el || (el.tagName === 'SELECT' && !hasOption(el, value))) return false;
    if (!Object.prototype.hasOwnProperty.call(res.prev, name)) res.prev[name] = el.value;
    el.value = value;
    trip.marks[name] = key;
    markEl(el, true);
    return true;
  }
  /** A new photo for the same stop replaces what the last one filled in: the fields go back to their values before it. */
  function clearFill(key, form) {
    var res = trip && trip.results[key];
    if (!res) return;
    Object.keys(res.prev).forEach(function (name) {
      var el = field(form, name);
      if (el && trip.marks[name] === key) { el.value = res.prev[name]; delete trip.marks[name]; markEl(el, false); }
    });
    delete trip.results[key];
  }
  function tripRead(key, ocr) {
    var form = finishForm(), t = 'trip:' + key;
    if (!form || !trip) return;
    var rc = guard(function () { return R('parseReceipt')(ocr, readOpts()); }, null);
    var items = rc && Array.isArray(rc.items) ? rc.items.filter(function (it) { return it && typeof it === 'object'; }) : [];
    if (!items.some(function (it) { return amountOf(it) !== null; })) { say(t, 'No price lines found on this photo — try again with the whole receipt flat and well lit', true); return; }
    clearFill(key, form);
    var lines = tripLines(key, form);
    var m = guard(function () { return R('matchToPlan')(items, lines); }, null);
    if (!m || typeof m !== 'object') { say(t, 'Couldn’t match this receipt to the trip — enter the amounts yourself', true); return; }
    var byKey = m.byKey && typeof m.byKey === 'object' ? m.byKey : {}, assigned = {}, used = {};
    lines.forEach(function (ln) { var h = byKey[ln.key]; if (h && items[Number(h.index)]) assigned[Number(h.index)] = true; });
    var res = { receipt: rc, items: items, filled: [], unticked: [], missing: [], unmatched: [], unsure: [], prev: {}, date: validDate(rc.date), saved: 0, otherShop: '' };
    // an other item not on a shop's receipt may come from another shop: not reported missing there
    var other = {};
    if (key !== 'other') (trip.draft.others || []).forEach(function (x) { other[x.itemId] = true; });
    lines.forEach(function (ln) {
      var hit = byKey[ln.key], i = hit ? Number(hit.index) : -1, it = items[i];
      var amount = hit && it && !used[i] ? (num(hit.amount) > 0 ? num(hit.amount) : amountOf(it)) : null;
      if (!(amount > 0)) { if (!other[ln.key]) res.missing.push(ln.name); return; }
      used[i] = true;
      var qty = qtyFor(ln, hit, it), idx = [i];
      // the same article printed twice is one line of this trip: its amounts and pieces add up
      if (ln.unit === 'unit') {
        items.forEach(function (o, j) { if (!assigned[j] && !used[j] && sameArticle(it, o)) { used[j] = true; idx.push(j); amount += amountOf(o); } });
        if (idx.length > 1) qty = U.sum(idx, function (k) { var q = num(items[k].qty); return q > 0 ? q : 1; });
      }
      setVal(form, key, res, 'paid_' + ln.key, n3(amount));
      if (qty !== null) setVal(form, key, res, 'qty_' + ln.key, trimNum(qty));
      res.filled.push({ key: ln.key, name: ln.name, amount: amount });
      // a name the reader is not sure of (matchToPlan's sure: false) is filled in too, and named in the summary to check
      if (hit.sure === false) res.unsure.push(ln.name + ' (read as “' + lineName(it, i) + '”)');
      var inc = field(form, 'inc_' + ln.key);
      if (inc && !inc.checked) res.unticked.push(ln.name);
    });
    items.forEach(function (it, i) { if (!used[i] && amountOf(it) !== null) res.unmatched.push(i); });
    var sid = chainSellerId(rc);
    if (key === 'other') {
      var sel = field(form, 'otherSeller');
      if (sid && sel && sel.value !== sid) setVal(form, key, res, 'otherSeller', sid);
    } else {
      // a receipt that names another chain than this stop's shop: maybe the wrong receipt
      var st = (trip.draft.stops || [])[Number(key)], BR = TS.branches;
      var mine = st && st.seller && BR && BR.chainOfSeller ? guard(function () { return BR.chainOfSeller(st.seller); }, null) : null;
      var theirs = rc.shop && typeof rc.shop.chain === 'string' ? rc.shop.chain : null;
      if (mine && theirs && mine !== theirs) res.otherShop = (BR.chainName ? guard(function () { return BR.chainName(theirs); }, '') : '') || theirs;
    }
    trip.results[key] = res;
    hideChooser(t);
    var out = outOf(t);
    if (out) out.innerHTML = tripSummary(key);
  }
  function names(list) { return list.length > 8 ? list.slice(0, 8).join(', ') + '…' : list.join(', '); }
  function tripSummary(key) {
    var res = trip.results[key], form = finishForm(), rc = res.receipt || {};
    var read = res.items.filter(function (it) { return amountOf(it) !== null; }).length;
    var total = num(rc.total), filledSum = U.sum(res.filled, function (f) { return f.amount; }), check = totalCheck(rc);
    var h = '<div class="scan-sum" role="status"><b>' + esc('Read ' + plural(read, 'line') + ' · ' + res.filled.length + ' filled in · ' + res.unmatched.length + ' not on this trip') + '</b>';
    h += '<p>' + esc((total > 0 ? 'Receipt total ' + U.dt(total) : 'No total found on the receipt') + ' · lines filled in ' + U.dt(filledSum)) + '</p>';
    if (check) h += '<p class="scan-total' + (check.ok ? '' : ' scan-warn') + '">' + esc(check.text) + '</p>';
    if (res.otherShop) h += '<p class="scan-warn">' + esc('This receipt looks like ' + res.otherShop + '’s — check that it is the receipt of this shop.') + '</p>';
    if (res.unsure.length) h += '<p class="scan-warn">' + esc('Possible matches — check them: ' + names(res.unsure) + '.') + '</p>';
    if (res.unmatched.length) {
      h += '<p>' + esc('Not on this trip: ' + res.unmatched.map(function (i) { var it = res.items[i]; return lineName(it, i) + ' ' + U.dt(amountOf(it)); }).join(' · ')) + '</p>' +
        (res.saved ? '<p>' + esc('Saved ' + plural(res.saved, 'price') + ' of these lines.') + '</p>' : '') +
        '<div class="btns"><button type="button" class="btn quiet small" data-action="scan-trip-others" data-key="' + esc(key) + '">' + icon('tag') + 'Save their prices…</button></div>';
    }
    if (res.unticked.length) h += '<p class="scan-warn">' + esc('On the receipt but not ticked: ' + names(res.unticked) + ' — tick ' + them(res.unticked.length) + ' if you bought ' + them(res.unticked.length) + '.') + '</p>';
    if (res.missing.length) h += '<p>' + esc('Not found on the receipt: ' + names(res.missing) + ' — untick ' + them(res.missing.length) + ' if you did not buy ' + them(res.missing.length) + '.') + '</p>';
    var dateEl = form ? field(form, 'date') : null;
    if (res.date && dateEl && dateEl.value !== res.date) h += '<p>' + esc('The receipt is dated ' + dateText(res.date) + '.') + ' <button type="button" class="linkbtn" data-action="scan-trip-date" data-key="' + esc(key) + '">Use this date</button></p>';
    otherWarnings(rc, check).slice(0, 2).forEach(function (w) { h += '<p class="scan-warn">' + esc(String(w)) + '</p>'; });
    h += '<p class="small muted">Amounts read from the receipt are marked “from receipt”: check them against the paper. Nothing is saved until you tap Save trip.</p>' +
      '<div class="btns"><button type="button" class="btn quiet small" data-action="scan-open" data-for="trip:' + esc(key) + '">' + icon('camera') + 'Scan again</button>' +
      '<button type="button" class="btn quiet small" data-action="scan-trip-clear" data-key="' + esc(key) + '">Undo the amounts</button></div></div>';
    return h;
  }
  /** Finish trip drawn again (back from the review of the other prices): what was typed, filled and read comes back. */
  function restoreTrip() {
    var form = finishForm();
    if (!form || !trip) return;
    if (trip.keep) putForm(form, trip.keep);
    Object.keys(trip.marks).forEach(function (name) { markEl(field(form, name), true); });
    Object.keys(trip.results).forEach(function (key) { var out = outOf('trip:' + key); if (out) out.innerHTML = tripSummary(key); });
  }
  UI.onClick('scan-trip-clear', function (el) {
    var key = el.getAttribute('data-key'), form = finishForm();
    if (!trip || !form || !trip.results[key]) return;
    clearFill(key, form);
    var out = outOf('trip:' + key);
    if (out) out.innerHTML = '';
    UI.toast('The amounts from the receipt were taken out');
  });
  UI.onClick('scan-trip-date', function (el) {
    var key = el.getAttribute('data-key'), res = trip && trip.results[key], form = finishForm();
    if (!res || !form || !res.date) return;
    setVal(form, key, res, 'date', res.date);
    var out = outOf('trip:' + key);
    if (out) out.innerHTML = tripSummary(key);
  });
  // The lines that are not on this trip: their prices through the receipt review, over Finish trip (which comes back as it was).
  UI.onClick('scan-trip-others', function (el) {
    var key = el.getAttribute('data-key'), res = trip && trip.results[key], form = finishForm();
    if (!res || !form || !res.unmatched.length) return;
    var st = key === 'other' ? null : (trip.draft.stops || [])[Number(key)], sel = field(form, 'otherSeller'), dateEl = field(form, 'date');
    trip.keep = keepForm(form);
    // saved (n > 0) or undone (n < 0): the summary says how many of these prices are saved
    function onSaved(n) {
      res.saved = Math.max(0, res.saved + n);
      var out = trip && trip.results[key] === res && finishForm() ? outOf('trip:' + key) : null;
      if (out) out.innerHTML = tripSummary(key);
    }
    openReview({ items: res.unmatched.map(function (i) { return res.items[i]; }), receipt: res.receipt, sellerId: st ? st.sellerId : sel ? sel.value : '',
      date: validDate(dateEl && dateEl.value) || res.date || today(), fromTrip: true, onSaved: onSaved },
    { push: true, onClose: function () { setTimeout(restoreTrip, 0); } });
  });

  // =================================================================================== the receipt review (prices only)
  var review = null, reviewSeq = 0;
  function lastShop() {
    var id = S.meta('scan.lastShop', null);
    if (id && S.get('sellers', id)) return id;
    var p = S.all('purchases').slice().sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0); })[0];
    if (p && S.get('sellers', p.sellerId)) return p.sellerId;
    var cid = TS.engine && TS.engine.convenientId ? guard(function () { return TS.engine.convenientId(S.snapshot()); }, null) : null;
    return cid && S.get('sellers', cid) ? cid : ((S.all('sellers')[0] || {}).id || '');
  }
  /** The shop of a receipt: the household's seller for the chain it names, a new shop with the chain's name when the
      household has none, one of the household's shops named on it, else the last shop used. */
  function shopFor(rc) {
    var shop = rc && rc.shop && typeof rc.shop === 'object' ? rc.shop : null, BR = TS.branches;
    var chain = shop && typeof shop.chain === 'string' ? shop.chain : null;
    var sid = chainSellerId(rc);
    if (sid) return { id: sid, read: true };
    var name = chain && BR && BR.chainName ? guard(function () { return BR.chainName(chain); }, '') : '';
    if (name) return { id: '__new', name: name, read: true, chain: true };
    var text = shop && shop.text ? ' ' + U.key(shop.text) + ' ' : '';
    var own = text ? S.all('sellers').filter(function (s) { var k = U.key(s.name || ''); return k.length > 2 && text.indexOf(' ' + k + ' ') !== -1; })[0] : null;
    return own ? { id: own.id, read: true } : { id: lastShop(), read: false };
  }
  /** Opens the review of receipt lines. src: { items, receipt, sellerId?, date?, fromTrip?, onSaved? }; opts: { push, onClose }. */
  function openReview(src, opts) {
    opts = opts || {};
    var items = (src.items || []).filter(function (it) { return it && typeof it === 'object' && amountOf(it) !== null; });
    var mi = R('matchItems'), ms = mi && items.length ? guard(function () { return mi(items, productList()); }, []) : [], byIndex = {};
    (Array.isArray(ms) ? ms : []).forEach(function (m, k) { if (m && typeof m === 'object') byIndex[m.index !== undefined && m.index !== null ? Number(m.index) : k] = m; });
    var rc = src.receipt || null, dateRead = !src.date && validDate(rc && rc.date);
    review = { id: ++reviewSeq, items: items, matches: items.map(function (it, i) { return byIndex[i] || null; }), receipt: rc,
      shop: src.sellerId ? { id: src.sellerId, read: false } : shopFor(rc), date: validDate(src.date) || dateRead || today(), dateRead: !!dateRead,
      fromTrip: !!src.fromTrip, onSaved: src.onSaved || null };
    UI.openSheet(src.fromTrip ? 'Other prices on the receipt' : 'Prices on the receipt', reviewHtml(), { push: !!opts.push, key: 'scan-review', onClose: opts.onClose || null });
  }
  function shopOptions(sel) {
    return S.all('sellers').filter(function (s) { return !s.disabled || s.id === sel; }).sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || '')); })
      .map(function (s) { return opt(s.id, s.name, sel); }).join('') + opt('__new', '+ Another shop…', sel);
  }
  function productOptions(m, pid, all) {
    function o(p, sel) { return '<option value="' + esc(p.id) + '"' + (sel ? ' selected' : '') + '>' + esc(p.name + (p.brand ? ' · ' + p.brand : '')) + '</option>'; }
    var alts = (m && Array.isArray(m.alternatives) ? m.alternatives : []).filter(function (id, k, arr) { return id && id !== pid && arr.indexOf(id) === k && S.get('products', id); }).slice(0, 5);
    var skip = {};
    var h = '<option value=""' + (pid ? '' : ' selected') + '>Choose the product…</option>';
    if (pid) { skip[pid] = 1; h += '<optgroup label="Best match">' + o(S.get('products', pid), true) + '</optgroup>'; }
    if (alts.length) h += '<optgroup label="Other matches">' + alts.map(function (id) { skip[id] = 1; return o(S.get('products', id), false); }).join('') + '</optgroup>';
    return h + '<optgroup label="All products">' + all.filter(function (p) { return !skip[p.id]; }).map(function (p) { return o(p, false); }).join('') + '</optgroup>';
  }
  /** How a product is bought by weight: 'kg' or 'l' when its last price is sold loose, else (no price yet) 'kg' for fresh
      food counted in kg — as the price form decides; '' when it is not. */
  function byWeight(p) {
    if (!p) return '';
    var last = S.all('prices').filter(function (r) { return r.productId === p.id; }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); })[0];
    if (last) return last.loose ? (last.packUnit === 'l' ? 'l' : 'kg') : '';
    var cat = TS.catalog && TS.catalog.category ? guard(function () { return TS.catalog.category(p.category); }, null) : null;
    return cat && cat.unit === 'kg' && ['produce', 'meat', 'poultry', 'fish'].indexOf(p.category) !== -1 ? 'kg' : '';
  }
  /** A line's product as matched (sure or possible), and whether it starts ticked: matched and with a price. A line with no
      weight on it (the reader counts it as one article: qty 1, unit 'unit') of a product bought by weight starts unticked:
      its price per kg is not on the receipt. */
  function rowState(it, i) {
    var m = review.matches[i], pid = m && m.productId && S.get('products', m.productId) ? String(m.productId) : '';
    var noWeight = pid && !weighed(it) ? byWeight(S.get('products', pid)) : '';
    return { m: m, pid: pid, noWeight: noWeight, on: !!pid && paidUnit(it) > 0 && !noWeight };
  }
  function rowHtml(it, i, all) {
    var st = rowState(it, i), m = st.m, pid = st.pid, on = st.on;
    var price = paidUnit(it), w = weighed(it), q = num(it.qty), reg = regularUnit(it), label = lineName(it, i), bits = [];
    var status = !pid ? '<span class="chip warn">no product found</span>' : m.sure ? '<span class="chip green">match</span>' : '<span class="chip">possible match — check</span>';
    if (it.confidence === 'low') status += '<span class="chip warn">hard to read</span>';
    if (st.noWeight) {
      status += '<span class="chip warn">' + (st.noWeight === 'l' ? 'no volume' : 'no weight') + ' on the receipt</span>';
      bits.push('its price per ' + unitWord(st.noWeight) + ' is unknown: tick it only if it was a pack');
    }
    if (it.raw && String(it.raw).trim() !== label) bits.push('“' + String(it.raw).trim() + '”');
    if (reg > price + 0.0005) bits.push('after a discount: ' + U.dt(reg) + (w ? '/' + unitWord(it.unit) : ' each') + ' before');
    return '<div class="scan-row" data-i="' + i + '"><label class="scan-row-top"><input type="checkbox" name="on_' + i + '" data-change="scan-tick"' + (on ? ' checked' : '') + '>' +
      '<span class="scan-row-name">' + esc(label) + '</span><b>' + esc(U.dt(amountOf(it))) + '</b></label>' +
      '<div class="scan-row-meta">' + status + (bits.length ? '<span class="small muted">' + esc(bits.join(' · ')) + '</span>' : '') + '</div>' +
      '<select class="input" name="pid_' + i + '" data-change="scan-pid" aria-label="' + esc('Product for ' + label) + '">' + productOptions(m, pid, all) + '</select>' +
      '<div class="scan-row-nums"><label>' + esc(w ? 'Price per ' + unitWord(it.unit) + ' (DT)' : 'Price each (DT)') +
      '<input class="input" name="price_' + i + '" value="' + (price > 0 ? n3(price) : '') + '" inputmode="decimal" autocomplete="off" placeholder="0.000"></label>' +
      '<label>' + esc(w ? 'Quantity (' + unitWord(it.unit) + ')' : 'Quantity') + '<input class="input" name="qty_' + i + '" value="' + esc(q > 0 ? trimNum(q) : w ? '' : '1') + '" inputmode="decimal" autocomplete="off"></label></div></div>';
  }
  function saveLabel(n) { return icon('check') + '<span class="scan-count">' + (n ? 'Save ' + plural(n, 'price') : 'Save prices') + '</span>'; }
  function reviewHtml() {
    var rv = review, rc = rv.receipt || {}, all = sortedProducts(), total = num(rc.total), read = [];
    var rows = rv.items.map(function (it, i) { return rowHtml(it, i, all); });
    var ticked = rv.items.filter(function (it, i) { return rowState(it, i).on; }).length;
    if (rv.shop.read) read.push('shop read from the receipt');
    if (rv.dateRead) read.push('date read from the receipt');
    var h = '<form data-form="scan-review" data-review="' + rv.id + '">' +
      '<p class="scan-note">' + esc(rv.fromTrip ? 'These lines are on the receipt but not on this trip. This saves their prices only, not what you spent.' : 'This saves prices only. To record what you spent, use Finish trip.') + '</p>' +
      '<div class="grid2"><div class="field"><label>Shop</label><select class="input" name="sellerId" data-change="scan-shop">' + shopOptions(rv.shop.id) + '</select></div>' +
      '<div class="field"><label>Date</label><input class="input" type="date" name="date" value="' + esc(rv.date) + '" max="' + today() + '"></div></div>' +
      '<div class="field scan-newshop"' + (rv.shop.id === '__new' ? '' : ' hidden') + '><label>New shop name</label><input class="input" name="newSeller" value="' + esc(rv.shop.name || '') + '" placeholder="e.g. the shop’s name on the receipt"></div>' +
      '<p class="small muted scan-meta">' + esc(plural(rv.items.length, 'line') + ' with a price' + (total > 0 ? ' · receipt total ' + U.dt(total) : '') + (read.length ? ' · ' + read.join(', ') : '')) + '</p>';
    // the whole receipt read here (not the lines left over from Finish trip): whether it adds up, and what to check
    var check = rv.fromTrip ? null : totalCheck(rc);
    if (check) h += '<p class="small scan-total' + (check.ok ? ' muted' : ' scan-warn') + '">' + esc(check.text) + '</p>';
    if (!rv.fromTrip) otherWarnings(rc, check).slice(0, 2).forEach(function (w) { h += '<p class="small scan-warn">' + esc(String(w)) + '</p>'; });
    if (!rows.length) h += '<p class="scan-msg">No price lines to save.</p>';
    h += '<div class="scan-rows">' + rows.join('') + '</div>' +
      '<button class="btn primary full" type="submit">' + saveLabel(ticked) + '</button>' +
      '<p class="small muted">Each ticked line is saved as your price “on a receipt” at this shop: per pack (the size in its name, else the product’s usual pack), or per kg for a weighed line. Check the product of each line; untick what you do not want.</p></form>';
    return h;
  }
  function recount(f) {
    if (!f || !review) return;
    var n = review.items.filter(function (it, i) { var c = field(f, 'on_' + i); return c && c.checked; }).length;
    var b = f.querySelector('button[type="submit"]');
    if (b) b.innerHTML = saveLabel(n);
  }
  UI.onChange('scan-tick', function (el) { recount(el.form); });
  // A product picked for a line ticks it; "Choose the product…" unticks it.
  UI.onChange('scan-pid', function (el) {
    var m = /^pid_(\d+)$/.exec(el.name || ''), on = m && el.form ? field(el.form, 'on_' + m[1]) : null;
    if (on) on.checked = !!el.value;
    recount(el.form);
  });
  UI.onChange('scan-shop', function (el) {
    var box = el.form ? el.form.querySelector('.scan-newshop') : null;
    if (box) box.hidden = el.value !== '__new';
  });
  // A quantity corrected by hand: the price each follows from the amount printed on the receipt.
  document.addEventListener('input', function (e) {
    var el = e.target, f = el && el.form, m = el && /^qty_(\d+)$/.exec(el.name || '');
    if (!m || !f || !review || f.getAttribute('data-form') !== 'scan-review' || f.getAttribute('data-review') !== String(review.id)) return;
    var it = review.items[Number(m[1])], q = num(el.value), a = amountOf(it), pe = field(f, 'price_' + m[1]);
    if (pe && a !== null && q > 0) pe.value = n3(a / q);
  });
  /** The pack a receipt line gives: its size when its name says one (TS.match.parseSize), else null. */
  function packFromName(it) {
    var M = TS.match, text = String((it && (it.name || it.raw)) || '');
    var s = M && typeof M.parseSize === 'function' && text ? guard(function () { return M.parseSize(text); }, null) : null;
    var u = s && s.packUnit ? UNITS.canon(s.packUnit) : null;
    return s && num(s.packQty) > 0 && ['g', 'kg', 'ml', 'cl', 'l', 'unit'].indexOf(u) !== -1 ? { packQty: num(s.packQty), packUnit: u } : null;
  }
  /** The price record of one ticked line (A.addPrice fields): a receipt price, per kg / L and loose for a weighed line,
      else per pack; a discount printed on the receipt is kept as a promotion with the shop's regular price. The brand is
      one the product already has, when the line names it. */
  function recordFields(it, price, product, sellerId, date) {
    var f = { sellerId: sellerId, price: U.round(price, 3), date: date || today(), source: 'receipt', note: 'From a receipt photo' };
    var brand = product ? guard(function () { return knownBrand(product, { brand: '', name: String((it && it.raw) || '') + ' ' + String((it && it.name) || '') }); }, null) : null;
    if (brand) f.brand = brand;
    if (weighed(it)) { f.loose = true; f.packQty = 1; f.packUnit = it.unit; }
    else {
      var size = packFromName(it);
      f.loose = false;
      if (size) { f.packQty = size.packQty; f.packUnit = size.packUnit; }
      else if (product && num(product.packQty) > 0 && product.packUnit) { f.packQty = num(product.packQty); f.packUnit = product.packUnit; }
      else { f.packQty = 1; f.packUnit = 'unit'; }
    }
    var reg = regularUnit(it);
    if (reg > f.price + 0.0005) f.promo = { kind: 'discount', refPrice: U.round(reg, 3), expires: null };
    return f;
  }
  UI.onSubmit('scan-review', function (f) {
    var rv = review;
    if (!rv || f.getAttribute('data-review') !== String(rv.id)) { UI.closeSheet(); return; }
    var d = UI.formData(f), rows = [], noProduct = 0, noPrice = 0;
    rv.items.forEach(function (it, i) {
      if (!d['on_' + i]) return;
      var pid = d['pid_' + i], price = U.num(d['price_' + i], null);
      if (!pid || !S.get('products', pid)) { noProduct++; return; }
      if (!(price > 0)) { noPrice++; return; }
      rows.push({ it: it, pid: pid, price: price });
    });
    if (noProduct) { UI.toast('Choose the product of each ticked line, or untick it'); return; }
    if (noPrice) { UI.toast('Enter a price above 0 for each ticked line, or untick it'); return; }
    if (!rows.length) { UI.toast('Tick the lines whose prices you want to save'); return; }
    if (d.date && d.date > today()) { UI.toast('The date cannot be in the future'); return; }
    var sellerId = d.sellerId, madeSeller = null;
    if (sellerId === '__new') {
      if (!d.newSeller) { UI.toast('Enter the shop name'); return; }
      sellerId = madeSeller = A.addSeller({ name: d.newSeller, type: rv.shop.chain && rv.shop.name === d.newSeller ? 'supermarket' : 'local' }).id;
    }
    if (!S.get('sellers', sellerId)) { UI.toast('Choose the shop'); return; }
    var date = d.date || today();
    // what the saves change besides the prices, to put back on Undo: the products' brands and the shop last used
    var brands = {}, prevShop = S.meta('scan.lastShop', null);
    var ids = rows.map(function (r) {
      var p0 = S.get('products', r.pid), had = p0 ? p0.brand : undefined;
      var out = A.addPrice(r.pid, recordFields(r.it, r.price, p0, sellerId, date));
      var p1 = S.get('products', r.pid);
      if (p1 && p1.brand && !had && !brands[r.pid]) brands[r.pid] = { was: had, now: p1.brand };
      return out.record.id;
    });
    S.setMeta('scan.lastShop', sellerId);
    if (rv.onSaved) guard(function () { rv.onSaved(ids.length); return true; }, false);
    review = null;
    var shop = S.get('sellers', sellerId), n = ids.length;
    UI.closeSheet();
    UI.toast('Saved ' + plural(n, 'price') + ' from the receipt · ' + (shop ? shop.name : 'shop'), 'Undo', function () {
      ids.forEach(function (id) { A.deletePrice(id); });
      Object.keys(brands).forEach(function (pid) { var p = S.get('products', pid); if (p && p.brand === brands[pid].now) S.patch('products', pid, { brand: brands[pid].was || '' }); });
      if (madeSeller && !S.all('prices').some(function (x) { return x.sellerId === madeSeller; })) S.remove('sellers', madeSeller);
      S.setMeta('scan.lastShop', prevShop);
      if (rv.onSaved) guard(function () { rv.onSaved(-n); return true; }, false);
      UI.toast('The ' + plural(n, 'price') + ' from the receipt ' + (n === 1 ? 'was' : 'were') + ' removed');
    }, 8000);
  });

  // ---------- "Scan a receipt": History and List options ----------
  function openScanReceipt() {
    if (!available()) { UI.toast('Reading photos works only in the TuniSmart app on Android'); return; }
    var h = '<div class="scan-intro"><p>Take a photo of a shop receipt: TuniSmart reads its lines and prices, so you don’t type them. You check every line before anything is saved.</p>' +
      '<p class="scan-note">This saves prices only. To record what you spent, use Finish trip.</p>' +
      '<div class="btns"><button type="button" class="btn primary" data-action="scan-pick" data-src="camera" data-for="receipt">' + icon('camera') + 'Take a photo</button>' +
      '<button type="button" class="btn quiet" data-action="scan-pick" data-src="upload" data-for="receipt">' + icon('image') + 'Choose a photo</button></div>' +
      '<p class="small muted">Lay the receipt flat in good light, with all of it in the photo. It is read on this phone, also offline.</p>' +
      '<div class="scan-out" data-scan-out="receipt"></div></div>';
    UI.openSheet('Scan a receipt', h, { push: UI.sheetOpen(), key: 'scan-receipt' });
  }
  UI.onClick('scan-receipt', openScanReceipt);
  function receiptRead(ocr) {
    if (UI.sheetKey() !== 'scan-receipt') return; // the sheet was closed while the photo was read
    var rc = guard(function () { return R('parseReceipt')(ocr, readOpts()); }, null);
    var items = rc && Array.isArray(rc.items) ? rc.items.filter(function (it) { return it && typeof it === 'object' && amountOf(it) !== null; }) : [];
    if (!items.length) { say('receipt', 'No price lines found on this photo — try again with the whole receipt flat and well lit', true); return; }
    openReview({ items: items, receipt: rc }, { push: false });
  }
  // ---------- (29/12) a flyer page: a screenshot of a shop's catalogue (a PDF one too), or a photo of a paper flyer ----------
  /** Its promotions wait for review with the prices saved from websites (TS.webprices), where the household ticks those
      to keep and checks each price; nothing is saved before that. */
  function flyerRead(ocr) {
    var W = TS.webprices, WU = TS.webpricesUI;
    var fl = guard(function () { return R('parseFlyer')(ocr, readOpts()); }, null);
    var n = fl && W && W.addPictureSave ? guard(function () { return W.addPictureSave(fl, { title: 'Flyer photo' }); }, 0) : 0;
    if (!n) { say('flyer', 'No promotion could be read on this picture — take the page closer, with the prices sharp', true); return; }
    say('flyer', 'Read ' + plural(n, 'promotion') + ' — tick those to keep and check their prices', false);
    if (WU && WU.openReview) WU.openReview();
  }
  function flyerBox() {
    if (!available()) return '';
    return '<div class="scan-tag"><div class="scan-bar"><button type="button" class="btn soft small" data-action="scan-open" data-for="flyer">' + icon('image') + 'Read a flyer page</button>' +
      '<span class="small muted">A screenshot of a catalogue, or a photo of a paper flyer</span></div>' + chooser('flyer', 'The whole page in the picture, the prices sharp.') +
      '<div class="scan-out" data-scan-out="flyer"></div></div>';
  }
  function historyEntry() {
    if (!available()) return '';
    return '<div class="card flat scan-entry"><div class="scan-entry-text"><b>Scan a receipt</b><span>Save the prices on a shop receipt without typing them. To record what you spent, use Finish trip.</span></div>' +
      '<button type="button" class="btn soft small" data-action="scan-receipt">' + icon('camera') + 'Scan</button></div>';
  }
  function menuEntry() {
    if (!available()) return '';
    return '<div class="section-title">Prices from a receipt</div><div class="card flat scan-entry"><div class="scan-entry-text"><span>Take a photo of a shop receipt: its prices are read for you to check, then saved.</span></div>' +
      '<button type="button" class="btn soft small" data-action="scan-receipt">' + icon('camera') + 'Scan a receipt</button></div>';
  }

  // =================================================================================== price form: Read the price tag
  function tagBox(productId) {
    if (!available() || !productId) return '';
    var t = 'tag:' + productId;
    return '<div class="scan-tag"><div class="scan-bar"><button type="button" class="btn soft small" data-action="scan-open" data-for="' + esc(t) + '">' + icon('tag') + 'Read the price tag</button>' +
      '<span class="small muted">Fills in this form from a photo of the shelf tag</span></div>' + chooser(t, 'The whole tag in the photo, sharp and well lit.') +
      '<div class="scan-out" data-scan-out="' + esc(t) + '"></div></div>';
  }
  function priceForm(pid) { return sheetEls('form[data-form="price-add"]').filter(function (f) { return f.getAttribute('data-id') === String(pid); })[0] || null; }
  function setInput(form, name, value) {
    var el = field(form, name);
    if (!el || value === null || value === undefined || (el.tagName === 'SELECT' && !hasOption(el, value))) return false;
    el.value = String(value);
    markEl(el, true);
    return true;
  }
  /** The brands the household already knows for a product: its own, its preferences' and its recorded prices'. */
  function brandsOf(p) {
    var out = [], seen = {};
    function add(b) { var s = String(b || '').trim(), k = U.key(s); if (k && !seen[k]) { seen[k] = 1; out.push({ key: k, name: s }); } }
    add(p.brand);
    var pref = TS.prefs && TS.prefs.prefOf ? guard(function () { return TS.prefs.prefOf(p); }, {}) : (p.pref || {});
    add(pref.preferredBrand);
    (Array.isArray(pref.acceptedBrands) ? pref.acceptedBrands : []).forEach(add);
    (Array.isArray(pref.excludedBrands) ? pref.excludedBrands : []).forEach(add);
    S.all('prices').forEach(function (r) { if (r.productId === p.id) add(r.brand); });
    return out;
  }
  /** The brand a tag names when it is one the product already has (as the household spells it), else null. */
  function knownBrand(p, tag) {
    var list = brandsOf(p), tb = U.key(tag.brand || ''), text = ' ' + U.key(String(tag.brand || '') + ' ' + String(tag.name || '')) + ' ', hit = null;
    list.forEach(function (b) { if (!hit && tb && b.key === tb) hit = b.name; });
    list.forEach(function (b) { if (!hit && b.key.length > 1 && text.indexOf(' ' + b.key + ' ') !== -1) hit = b.name; });
    return hit;
  }
  function words(s) { return U.key(s).split(' ').filter(function (w) { return w.length > 2 && !/^\d/.test(w); }); }
  /** Another of the household's products the tag's name looks like (TS.receipt.matchItems; else shared words), or null. */
  function otherProduct(p, tag) {
    var name = String(tag.name || '').trim();
    if (!name) return null;
    var mi = R('matchItems');
    if (mi) {
      var res = guard(function () { return mi([{ raw: name, name: name, qty: null, unit: null, unitPrice: num(tag.price), amount: num(tag.price), discount: 0, code: '', confidence: tag.confidence || 'medium', row: 0 }], productList()); }, null);
      var m = Array.isArray(res) ? res[0] : null;
      if (!m || !m.productId || m.productId === p.id || !(m.sure || num(m.score) >= 0.6)) return null;
      if (!m.sure && Array.isArray(m.alternatives) && m.alternatives.indexOf(p.id) !== -1) return null;
      return S.get('products', m.productId);
    }
    var tw = words(name), mine = words(p.name).filter(function (w) { return tw.indexOf(w) !== -1; }).length, best = null, bestN = 0;
    S.all('products').forEach(function (x) {
      if (x.id === p.id) return;
      var k = words(x.name).filter(function (w) { return tw.indexOf(w) !== -1; }).length;
      if (k > bestN) { best = x; bestN = k; }
    });
    return best && bestN > mine ? best : null;
  }
  function tagRead(pid, ocr) {
    var form = priceForm(pid), p = S.get('products', pid), t = 'tag:' + pid;
    if (!form || !p) return;
    // the brands the product already has, so that the reader can name one printed on the tag
    var tag = guard(function () { return R('parseTag')(ocr, { brands: brandsOf(p).map(function (b) { return b.name; }) }); }, null), price = tag ? num(tag.price) : null;
    if (!tag || !(price > 0)) { say(t, 'No price found on this photo — try again with the whole tag in the photo, sharp and well lit', true); return; }
    var loose = !!tag.loose && (tag.unitBase === 'kg' || tag.unitBase === 'l');
    var shown = loose && num(tag.unitPrice) > 0 ? num(tag.unitPrice) : price, bits = [];
    if (tag.name) bits.push('“' + String(tag.name).trim().slice(0, 80) + '”');
    setInput(form, 'price', n3(shown));
    bits.push(U.dt(shown) + (loose ? '/' + unitWord(tag.unitBase) : ''));
    // Sold loose or a pack only on what the tag says (a price per kg / L, or a size); a tag that says neither changes neither.
    var looseEl = field(form, 'loose'), u = tag.packUnit ? UNITS.canon(tag.packUnit) : null, q = num(tag.packQty);
    var sized = !loose && q > 0 && ['g', 'kg', 'ml', 'cl', 'l', 'unit'].indexOf(u) !== -1;
    if (looseEl && (loose || sized)) {
      if (looseEl.checked !== loose) { looseEl.checked = loose; fire(looseEl); }
      if (loose) { markEl(looseEl, true); setInput(form, 'looseUnit', tag.unitBase); }
      else if (setInput(form, 'packQty', trimNum(q))) {
        setInput(form, 'packUnit', u);
        bits.push(UNITS.fmtBase(UNITS.toBase(q, u).qty, UNITS.toBase(q, u).base));
      }
    }
    var old = num(tag.oldPrice), kind = field(form, 'promoKind');
    if (old > price + 0.0005 && kind && hasOption(kind, 'discount')) {
      if (kind.value !== 'discount') { kind.value = 'discount'; fire(kind); }
      markEl(kind, true);
      setInput(form, 'refPrice', n3(old));
      bits.push('was ' + U.dt(old));
    }
    var brand = knownBrand(p, tag);
    if (brand && setInput(form, 'brand', brand)) bits.push(brand);
    var dateEl = field(form, 'date');
    if (dateEl) dateEl.value = today();
    var other = otherProduct(p, tag);
    var h = '<div class="scan-sum" role="status"><b>' + esc('Read from the tag: ' + bits.join(' · ') + ' — check it before saving') + '</b>';
    if (other) h += '<p class="scan-warn">' + esc('The tag’s name looks like ' + other.name + ', not ' + p.name + ' — check that this is the right tag.') + '</p>';
    if (tag.confidence === 'low') h += '<p class="scan-warn">The photo was hard to read — check every field.</p>';
    (Array.isArray(tag.warnings) ? tag.warnings : []).slice(0, 2).forEach(function (w) { if (w) h += '<p class="scan-warn">' + esc(String(w)) + '</p>'; });
    h += '<p class="small muted">The fields filled in from the tag are marked. Where the price comes from stays “Seen on the shelf / label”.</p></div>';
    hideChooser(t);
    var out = outOf(t);
    if (out) out.innerHTML = h;
  }

  TS.scan = {
    available: available, tripParts: tripParts, tagBox: tagBox, flyerBox: flyerBox, historyEntry: historyEntry, menuEntry: menuEntry, openReceipt: openScanReceipt, openReview: openReview,
    /** For tests: the state of the open Finish trip and review, and the record a receipt line gives. */
    _state: function () { return { trip: trip, review: review, reading: reading }; }, _recordFields: recordFields, _packFromName: packFromName
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
