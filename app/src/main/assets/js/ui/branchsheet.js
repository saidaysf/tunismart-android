/* TuniSmart — the branch and place picker (bottom sheet): search, map, shops sorted by distance from home with their hours
   when known, favourite branches, "Use" (the branch used for distances), shops added by tapping the map, and the home pin.
   The phone's location is read only after a tap on "Use my location". */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, S = TS.store, UI = TS.ui;
  var esc = UI.esc, $ = UI.$;

  var MAP_PICK = 'branches', MAP_HOME = 'branches-home';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var cur = null;    // the state of the branch sheet on screen
  var draft = null;  // a form left to open this sheet (trip settings, shop sheet): its values come back with it
  var qTimer = null;

  function B() { return TS.branches || null; }
  function later(fn, ms) { var t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; }
  function seller(id) { return id ? S.get('sellers', id) : null; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function kmText(x) { return x === null || x === undefined ? '' : x < 1 ? Math.max(10, Math.round(x * 100) * 10) + ' m' : U.round(x, 1).toFixed(1) + ' km'; }
  function short(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function when(ms) {
    if (!ms) return '';
    var d = new Date(ms), now = new Date();
    if (U.isoDate(d) === U.isoDate(now)) return 'today ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    return d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  function field(label, inner) { return '<div class="field"><label>' + esc(label) + '</label>' + inner + '</div>'; }

  // ---------- form drafts (so "Set home" or "Choose branch" inside a form does not lose what was typed) ----------
  function stash(form) {
    draft = form && form.getAttribute ? { form: form.getAttribute('data-form') || '', id: form.getAttribute('data-id') || '', data: UI.formData(form), closedAt: 0 } : null;
  }
  /** The values of the form that opened the branch sheet, once, right after the sheet closed; null otherwise. */
  function takeDraft(formName, id) {
    if (!draft || draft.form !== formName || (id && draft.id !== id) || !draft.closedAt) return null;
    var d = draft;
    draft = null;
    return Date.now() - d.closedAt < 2000 ? d.data : null;
  }

  // ---------- state and rendering ----------
  function stateFor(opts) {
    var b = B(), s = seller(opts.sellerId);
    var chain = opts.retailer || (s && b ? b.chainOfSeller(s) : null) || null;
    return { mode: opts.mode === 'home' ? 'home' : 'pick', retailer: chain, sellerId: s ? s.id : null, single: !!(s && !chain), q: '', pin: null,
      homeDraft: null, status: '', rows: [], backTo: null, drawn: false, onClose: typeof opts.onClose === 'function' ? opts.onClose : null };
  }
  function title(st) {
    if (st.mode === 'home') return 'Your home on the map';
    var s = seller(st.sellerId), b = B();
    if (st.single && s) return s.name + ': place on the map';
    if (st.retailer) return (b.chainName(st.retailer) || (s && s.name) || 'Shop') + ' branches';
    return 'Shops near home';
  }
  function render(st) { cur = st; return st.mode === 'home' ? homeHtml(st) : pickHtml(st); }
  function sourceLabel(r) {
    var b = B();
    if (r.local) return 'your shop';
    if (r.source === 'osm') return 'OpenStreetMap';
    if (r.source === 'user' || r.source === 'map' || r.source === 'gps') return 'your pin';
    return (b.chainName(r.source) || r.source) + ' store list';
  }
  function rowOf(st, id) { return st && st.rows ? st.rows.filter(function (r) { return r.id === id; })[0] || null : null; }
  function rowHtml(st, r) {
    var meta = [];
    if (r.distanceKm !== null && r.distanceKm !== undefined) meta.push(kmText(r.distanceKm));
    if (r.address) meta.push(r.address);
    meta.push(r.hours ? short(r.hours, 48) : 'hours not known');
    meta.push(sourceLabel(r));
    var chain = r.retailer;
    var star = chain ? '<button class="b-star' + (r.favourite ? ' on' : '') + '" type="button" data-action="branch-fav" data-bid="' + esc(r.id) + '" aria-pressed="' + (r.favourite ? 'true' : 'false') + '" aria-label="Favourite branch">' + (r.favourite ? '&#9733;' : '&#9734;') + '</button>' : '<span class="b-star-gap"></span>';
    var act;
    if (r.local) act = st.single ? '<span class="chip green">its place</span>' : '<button class="btn quiet small" type="button" data-action="seller-edit" data-id="' + esc(r.sellerId) + '">Shop</button>';
    else if (chain && r.chosen) act = '<span class="chip green">' + (r.auto ? 'nearest · used' : 'used') + '</span>';
    else act = '<button class="btn soft small" type="button" data-action="branch-use" data-bid="' + esc(r.id) + '">' + (chain || st.single ? 'Use' : 'Add') + '</button>';
    return '<div class="inv b-row" data-bid="' + esc(r.id) + '">' + star +
      '<button class="pinfo" type="button" data-action="branch-focus" data-bid="' + esc(r.id) + '"><span class="pname">' + esc(r.name) +
      (r.localName ? ' <span class="b-ar" dir="rtl">' + esc(r.localName) + '</span>' : '') + '</span><span class="pmeta">' + esc(meta.join(' · ')) + '</span></button>' +
      '<div class="b-acts">' + act + '<button class="linkbtn" type="button" data-action="branch-maps" data-bid="' + esc(r.id) + '">Maps</button></div></div>';
  }
  function emptyText(st) {
    var b = B();
    if (st.q) return 'No shop matches “' + st.q + '”.';
    if (!b.home()) return 'No shops known yet. Set your home, then “Find shops near home” — or tap the map where a shop is.';
    return 'No shops known around your home yet. Tap “Find shops near home”, or tap the map where a shop is.';
  }
  function listHtml(st) {
    var s = seller(st.sellerId);
    st.rows = B().list({ retailer: st.retailer, sellerId: st.sellerId, q: st.q, type: st.single && s ? s.type : null, limit: 60 });
    if (!st.rows.length) return '<div class="notice">' + esc(emptyText(st)) + '</div>';
    return st.rows.map(function (r) { return rowHtml(st, r); }).join('') + osmAttribution(st.rows);
  }
  /** (integration) Where OpenStreetMap shops are listed: its attribution, with the date of the extract saved in the app
      (or of the search online). */
  function osmAttribution(rows) {
    var b = B(), info = b.bundleInfo ? b.bundleInfo() : null, live = false, saved = false;
    rows.forEach(function (r) { if (r.source === 'osm' && !r.local) { if (r.bundled) saved = true; else live = true; } });
    if (!saved && !live) return '';
    var at = b.checkedAt ? b.checkedAt().osm : null;
    var t = (info && info.attribution) || '© OpenStreetMap contributors (ODbL)';
    if (saved && info) t += ' · data of ' + dayText(info.date);
    if (live && at) t += (saved ? ', newer shops searched ' : ' · searched ') + when(at);
    return '<p class="small muted b-attr">' + esc(t) + '</p>';
  }
  function dayText(iso) { var d = new Date(iso); return isFinite(d.getTime()) ? d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear() : ''; }
  function typeSelect() {
    var types = (TS.catalog && TS.catalog.SELLER_TYPES) || [];
    return '<select class="input" name="type">' + types.filter(function (t) { return t.key !== 'online'; }).map(function (t) {
      return '<option value="' + esc(t.key) + '"' + (t.key === 'local' ? ' selected' : '') + '>' + esc(t.label) + '</option>';
    }).join('') + '</select>';
  }
  /** The small form under the map after a tap: put this shop here / add the missing branch / add a new shop. */
  function addHtml(st) {
    if (!st.pin) return '';
    var b = B(), s = seller(st.sellerId), p = st.pin, body;
    var where = '<input type="hidden" name="lat" value="' + p.lat.toFixed(6) + '"><input type="hidden" name="lng" value="' + p.lng.toFixed(6) + '">';
    if (st.single && s) body = '<div class="small">Put <b>' + esc(s.name) + '</b> at the place you tapped?</div>';
    else if (st.retailer) body = '<div class="small">Add a ' + esc(b.chainName(st.retailer) || (s ? s.name : 'shop')) + ' branch at the place you tapped (one missing from the lists)?</div>' +
      '<input type="hidden" name="name" value="' + esc(b.chainName(st.retailer) || (s ? s.name : '')) + '">';
    else body = '<div class="small" style="margin-bottom:8px">A shop at the place you tapped:</div>' + field('Name', '<input class="input" name="name" maxlength="60" autocomplete="off" placeholder="e.g. the butcher on the corner">') + field('Type', typeSelect());
    return '<form class="card flat b-add" data-form="branch-shop">' + body + where + '<div class="btns"><button class="btn primary small" type="submit">' + (st.single ? 'Save place' : 'Add shop') + '</button>' +
      '<button class="btn quiet small" type="button" data-action="branch-pin-cancel">Cancel</button></div></form>';
  }
  function liveNote() {
    return '“Find shops near home” looks online for newer shops: it sends your home’s area (its position rounded to about 1 km) to overpass-api.de, ' +
      'OpenStreetMap’s public search service. Without that tap nothing is sent to it: the shops come from the OpenStreetMap copy saved in the app.';
  }
  function noteText() {
    return 'Distances are straight lines from your home (a trip counts about 30% more by road). Places come from the shops’ own store lists where this version can read them, ' +
      'from OpenStreetMap (© OpenStreetMap contributors) and from your own pins; opening hours may be out of date. Tap the map where a missing shop is to add it.';
  }
  function pickSpec(st) {
    var b = B();
    var markers = st.rows.slice(0, 80).map(function (r) {
      return { id: r.id, lat: r.lat, lng: r.lng, title: r.name + (r.distanceKm !== null && r.distanceKm !== undefined ? ' · ' + kmText(r.distanceKm) : ''), chosen: !!(r.chosen && (r.retailer || st.single)), favourite: !!r.favourite };
    });
    return { home: b.home(), homeDraggable: false, homeLabel: 'Home', pin: st.pin, markers: markers, fit: true, fitCount: 6, freshView: !st.drawn,
      onTap: function (ll) { if (cur !== st) return; st.pin = ll; var el = $('branchAdd'); if (el) el.innerHTML = addHtml(st); updatePickMap(st); },
      onMarker: function (id) { if (cur === st) flashRow(id); } };
  }
  function updatePickMap(st, refit) { if (TS.map && TS.map.update) TS.map.update(MAP_PICK, pickSpec(st), refit); }
  function pickHtml(st) {
    var b = B(), home = b.home();
    var h = '<div class="b-sheet"><div class="row between b-home"><span class="small">' + (home ? 'Distances from your home' + (home.source === 'gps' ? ' (phone location)' : ' (set on the map)') :
      'Set your home to sort the shops by distance and count the detour.') + '</span><button class="btn ' + (home ? 'quiet' : 'soft') + ' small" type="button" data-action="branch-home">' + (home ? 'Change home' : 'Set home') + '</button></div>';
    h += '<input class="input b-q" id="branchQ" type="search" autocomplete="off" placeholder="Search a name, street or area" value="' + esc(st.q) + '">';
    h += '<div class="ts-map" data-map="' + MAP_PICK + '" aria-label="Map of the shops"></div>';
    h += '<div id="branchAdd">' + addHtml(st) + '</div>';
    h += '<div class="row between b-tools"><span class="small muted" id="branchStatus">' + esc(st.status) + '</span>' +
      (home ? '<button class="btn quiet small" type="button" data-action="branch-refresh">Find shops near home</button>' : '') + '</div>';
    // (integration) the only request to OpenStreetMap's servers about shops is this tap: what it sends, said plainly
    if (home) h += '<p class="small muted b-live">' + esc(liveNote()) + '</p>';
    h += '<div id="branchList">' + listHtml(st) + '</div>';
    h += '<p class="small muted b-note">' + esc(noteText()) + '</p></div>';
    if (TS.map && TS.map.spec) TS.map.spec(MAP_PICK, pickSpec(st));
    st.drawn = true;
    return h;
  }
  function whereText(st) {
    var b = B(), saved = b.home(), p = st.homeDraft, G = TS.geo;
    if (p) {
      var approx = G && G.approximate && G.approximate(p) ? G.accuracyText(p) : '';
      return 'New pin: ' + p.lat.toFixed(4) + ', ' + p.lng.toFixed(4) + (p.source === 'gps' ? ' (phone location' + (approx ? ', ' + approx + ' — drag the pin to your door' : '') + ')' : '') + ' — not saved yet.';
    }
    if (saved) return 'Saved home: ' + saved.lat.toFixed(4) + ', ' + saved.lng.toFixed(4) + (saved.source === 'gps' ? ' (phone location).' : ' (set on the map).');
    return 'No home yet — tap the map where your home is, or use the phone’s location.';
  }
  function homeSpec(st) {
    var p = st.homeDraft || B().home();
    return { home: p, homeDraggable: true, homeLabel: 'Home', markers: [], fit: false, freshView: true, view: p ? { lat: p.lat, lng: p.lng, zoom: 16 } : null,
      onTap: function (ll) { if (cur !== st) return; setDraft(st, { lat: ll.lat, lng: ll.lng, source: 'map' }); if (TS.map && TS.map.update) TS.map.update(MAP_HOME, homeSpec(st)); },
      onHome: function (ll) { if (cur !== st) return; setDraft(st, { lat: ll.lat, lng: ll.lng, source: 'map' }); } };
  }
  function setDraft(st, p) { st.homeDraft = p; var el = $('homeWhere'); if (el) el.textContent = whereText(st); }
  function homeHtml(st) {
    var saved = B().home();
    var h = '<div class="b-sheet"><p class="small muted" style="margin-top:0">Drag the pin, or tap the map where your home is. It is used only to measure the trips to your shops, ' +
      'and it is saved with the household’s settings (a partner sharing the household sees it too).</p>';
    h += '<div class="ts-map ts-map-home" data-map="' + MAP_HOME + '" aria-label="Map: your home"></div>';
    h += '<div class="small b-where" id="homeWhere">' + esc(whereText(st)) + '</div>';
    h += '<div class="btns"><button class="btn quiet" type="button" data-action="geo-locate">Use my location</button><button class="btn primary" type="button" data-action="branch-home-save">Save home</button></div>';
    if (saved) h += '<button class="btn quiet full" type="button" data-action="branch-home-clear" style="margin-top:8px">Forget my home</button>';
    h += '</div>';
    if (TS.map && TS.map.spec) TS.map.spec(MAP_HOME, homeSpec(st));
    return h;
  }
  function closer(st) {
    return function () {
      if (draft) draft.closedAt = Date.now();
      if (st.onClose) { try { st.onClose(); } catch (e) { /* ignore */ } }
      if (cur === st) cur = null;
      later(function () { if (TS.map && TS.map.cleanup) TS.map.cleanup(); }, 0);
    };
  }
  /** Show the sheet again for this state, in place (mode switch, home saved or forgotten). */
  function redraw(st) { UI.openSheet(title(st), function () { return render(st); }, { key: 'branches', onClose: closer(st) }); }
  function redrawList(st, refit) {
    if (cur !== st || UI.sheetKey() !== 'branches' || st.mode !== 'pick') return;
    var l = $('branchList');
    if (l) l.innerHTML = listHtml(st);
    var s = $('branchStatus');
    if (s) s.textContent = st.status;
    updatePickMap(st, refit);
  }
  function flashRow(id) {
    var row = Array.prototype.filter.call(document.querySelectorAll('#branchList .b-row'), function (x) { return x.getAttribute('data-bid') === id; })[0];
    if (!row) return;
    if (row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    row.classList.add('flash');
    later(function () { row.classList.remove('flash'); }, 1200);
  }

  // ---------- sources ----------
  function sourcesFor(st) {
    var b = B();
    if (st.retailer) return b.RETAILER_SOURCES.indexOf(st.retailer) !== -1 ? [st.retailer, 'osm'] : ['osm'];
    if (st.single) return ['osm'];
    return b.RETAILER_SOURCES.concat(['osm']);
  }
  function statusText(res, force) {
    var b = B(), parts = [];
    (res || []).forEach(function (r) {
      if (!r) return;
      var name = r.source === 'osm' ? 'OpenStreetMap' : (b.chainName(r.source) || r.source) + ' store list';
      // asOf: the date the retailer's own list gives (MG's is from 2023): said, so that "checked" is not read as "current".
      if (r.ok && r.bundled) parts.push(name + ': ' + (r.n || 0) + (r.n === 1 ? ' shop' : ' shops') + ' within ' + Math.round(b.RADIUS_M / 1000) + ' km (copy saved in the app, data of ' + dayText(r.asOf) + ')');
      else if (r.ok) parts.push(name + ': ' + (r.n || 0) + (r.source === 'osm' ? (r.n === 1 ? ' shop' : ' shops') + ' within ' + Math.round(b.RADIUS_M / 1000) + ' km' : r.n === 1 ? ' branch' : ' branches') +
        (r.asOf ? ' (list dated ' + String(r.asOf).slice(0, 10) + ')' : '') + (r.fetchedAt ? ', checked ' + when(r.fetchedAt) : ''));
      else if (r.error === 'offline') parts.push(name + ': offline — showing what is saved on this phone');
      else if (r.error === 'too-soon') parts.push(name + ': just asked — try again in a few seconds');
      else if (r.error === 'no-home') { if (force) parts.push('Set your home first: shops are looked up around it'); }
      // (F1) a list read with no usable branch in it is not a list that could not be read; why it was not read, in words
      else if (r.error === 'empty') parts.push(name + ': read ' + when(r.fetchedAt || Date.now()) + ', no usable branch in it');
      else if (r.error === 'off') parts.push(name + ': not read — switched off in Settings › Online prices');
      else if (r.error === 'native-only') parts.push(name + ': read only in the Android app');
      else if (r.error === 'blocked') parts.push(name + ': not read — the website refused automated reading');
      else if (r.error !== 'not-available' && r.error !== 'unknown source') parts.push(name + ': could not be read now — try again later');
    });
    return parts.join(' · ');
  }
  /** Read the lists again when their copy is old (force: "Find shops near home"). One request per source at most. */
  function doRefresh(st, force) {
    var b = B();
    if (!b) return Promise.resolve();
    st.status = 'Looking for shops…';
    var el = $('branchStatus');
    if (el && cur === st) el.textContent = st.status;
    // (integration) automatic (the sheet opening): auto — OpenStreetMap from the copy saved in the app, never asked online
    return Promise.all(sourcesFor(st).map(function (src) { return b.refresh(src, { force: !!force, auto: !force }); })).then(function (res) {
      st.status = statusText(res, force);
      redrawList(st, true);
    });
  }

  /** Open the picker. opts: {retailer (chain id), sellerId, mode 'pick'|'home', onClose}. Returns its state. */
  function open(opts) {
    opts = opts || {};
    if (!B()) { UI.toast('Shop places are not available in this version'); return null; }
    var st = stateFor(opts);
    UI.openSheet(title(st), function () { return render(st); }, { key: 'branches', push: UI.sheetOpen(), onClose: closer(st) });
    if (st.mode === 'pick') doRefresh(st, false);
    return st;
  }
  function openInMaps(lat, lng, label) {
    var N = UI.native || {};
    // (integration, P review R1) TS.ui.native.openMap opens the OpenStreetMap page itself when the phone does not show the
    // point (false): opening it here as well gave two pages. The link below is only for a page without openMap.
    if (typeof N.openMap === 'function') { N.openMap(lat, lng, label || ''); return; }
    var la = Number(lat).toFixed(6), lo = Number(lng).toFixed(6);
    if (N.openExternal) N.openExternal('https://www.openstreetmap.org/?mlat=' + la + '&mlon=' + lo + '#map=18/' + la + '/' + lo);
  }

  // ---------- handlers ----------
  UI.onClick('branch-open', function (el) {
    var form = el.closest ? el.closest('form[data-form]') : null;
    var sid = el.getAttribute('data-seller-id') || '', from = el.getAttribute('data-from-field');
    if (from && form && form.elements[from]) sid = form.elements[from].value || '';
    if (from && !sid) { UI.toast('Choose the shop first'); return; }
    var os = sid ? seller(sid) : null;
    if (os && os.type === 'online') { UI.toast(os.name + ' delivers: it has no branch to choose'); return; }
    if (form) stash(form);
    open({ sellerId: sid || null, retailer: el.getAttribute('data-retailer') || null });
  });
  UI.onClick('branch-home', function (el) {
    var form = el.closest ? el.closest('form[data-form]') : null;
    if (form) stash(form);
    if (cur && UI.sheetKey() === 'branches' && cur.mode === 'pick') { var st = cur; st.mode = 'home'; st.backTo = 'pick'; st.homeDraft = null; redraw(st); return; }
    open({ mode: 'home' });
  });
  UI.onClick('branch-use', function (el) {
    var st = cur, b = B(), r = rowOf(st, el.getAttribute('data-bid')), s;
    if (!st || !b || !r) return;
    if (st.single) s = b.use(st.sellerId, r);
    else if (r.retailer) s = b.use(st.sellerId || (r.newSeller ? null : r.sellerId), r);
    else s = b.addLocalShop({ name: r.name, type: r.type || 'local', lat: r.lat, lng: r.lng, address: r.address, source: r.source === 'osm' ? 'osm' : 'user', ref: r.ref });
    if (!s) { UI.toast('Could not save this place'); return; }
    var road = b.home() && s.distanceKm !== null && s.distanceKm !== undefined ? ' (about ' + U.round(s.distanceKm, 1).toFixed(1) + ' km by road)' : '';
    UI.toast((st.single ? s.name + ' is placed on the map' : r.retailer ? s.name + ': this branch is now used for distances' : 'Added ' + s.name + ' to your shops') + road);
    if (st.sellerId || st.retailer) { UI.closeSheet(); return; }
    redrawList(st);
  });
  UI.onClick('branch-fav', function (el) {
    var st = cur, r = rowOf(st, el.getAttribute('data-bid'));
    if (!st || !r || !r.retailer) return;
    var on = B().toggleFav(st.sellerId || (r.newSeller ? null : r.sellerId), r);
    UI.toast(on ? 'Added to favourite branches' : 'Removed from favourite branches');
    redrawList(st);
  });
  UI.onClick('branch-maps', function (el) {
    var r = rowOf(cur, el.getAttribute('data-bid'));
    if (r) openInMaps(r.lat, r.lng, r.name);
  });
  UI.onClick('branch-focus', function (el) {
    var r = rowOf(cur, el.getAttribute('data-bid'));
    if (!r || !TS.map) return;
    TS.map.focus(MAP_PICK, r, 17);
    var m = document.querySelector('[data-map="' + MAP_PICK + '"]');
    if (m && m.scrollIntoView) m.scrollIntoView({ block: 'nearest' });
  });
  UI.onClick('branch-refresh', function () { if (cur) return doRefresh(cur, true); });
  UI.onClick('branch-pin-cancel', function () {
    var st = cur;
    if (!st) return;
    st.pin = null;
    var el = $('branchAdd');
    if (el) el.innerHTML = '';
    updatePickMap(st);
  });
  UI.onSubmit('branch-shop', function (f) {
    var st = cur, b = B(), d = UI.formData(f), s;
    if (!st || !b) return;
    var p = { lat: U.num(d.lat), lng: U.num(d.lng) };
    if (st.single) s = b.use(st.sellerId, { lat: p.lat, lng: p.lng, name: (seller(st.sellerId) || {}).name, source: 'user' });
    else {
      if (!d.name) { UI.toast('Enter the shop’s name'); return; }
      s = b.addLocalShop({ name: d.name, type: d.type || 'local', lat: p.lat, lng: p.lng });
    }
    if (!s) { UI.toast('Could not save this place'); return; }
    st.pin = null;
    UI.toast(st.single ? s.name + ' is placed on the map' : 'Added ' + s.name + ' at the place you tapped');
    if (st.sellerId || st.retailer) { UI.closeSheet(); return; }
    var el = $('branchAdd');
    if (el) el.innerHTML = '';
    redrawList(st);
  });
  UI.onClick('geo-locate', function (el) {
    var st = cur, G = TS.geo;
    if (!st || !G) { UI.toast('Location is not available on this phone. Place the pin on the map yourself.'); return; }
    var label = el.textContent;
    el.disabled = true;
    el.textContent = 'Finding you…';
    return G.current().then(function (fix) {
      el.disabled = false;
      el.textContent = label;
      if (fix.error) { UI.toast(G.message(fix.error), null, null, 6000); return; }
      if (cur !== st || st.mode !== 'home') return;
      setDraft(st, { lat: fix.lat, lng: fix.lng, source: 'gps', accuracyM: fix.accuracyM });
      if (TS.map) { TS.map.update(MAP_HOME, homeSpec(st)); TS.map.focus(MAP_HOME, fix, G.approximate(fix) ? 14 : 17); }
    });
  });
  function afterHome(st) {
    if (st.backTo === 'pick') { st.mode = 'pick'; st.backTo = null; st.drawn = false; redraw(st); doRefresh(st, false); return; }
    UI.closeSheet();
  }
  UI.onClick('branch-home-save', function () {
    var st = cur, b = B();
    if (!st || !b) return;
    if (!st.homeDraft) { if (b.home()) afterHome(st); else UI.toast('Tap the map where your home is first'); return; }
    var p = st.homeDraft;
    if (!b.setHome({ lat: p.lat, lng: p.lng, label: 'Home', source: p.source === 'gps' ? 'gps' : 'map' })) { UI.toast('Could not save the home'); return; }
    st.homeDraft = null;
    // (integration) the copy of OpenStreetMap saved in the app, read once, gives each chain its nearest branch to the new home
    if (b.loadBundle) b.loadBundle().then(function (r) { if (r && r.loaded) { try { b.autoNearest(); } catch (e) { /* the home is saved */ } } });
    UI.toast('Home saved — trips are now measured from it');
    afterHome(st);
  });
  UI.onClick('branch-home-clear', function () {
    var st = cur, b = B();
    if (!st || !b) return;
    if (!UI.confirm('Forget your home? Trips go back to the distance typed for each shop.')) return;
    b.clearHome();
    st.homeDraft = null;
    UI.toast('Home forgotten');
    redraw(st);
  });
  // Search as you type, locally only (the lists are on the phone).
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || t.id !== 'branchQ' || !cur) return;
    var st = cur;
    clearTimeout(qTimer);
    qTimer = setTimeout(function () { st.q = t.value || ''; redrawList(st); }, 200);
  });

  TS.branchsheet = { open: open, openInMaps: openInMaps, stash: stash, takeDraft: takeDraft, state: function () { return cur; }, _statusText: statusText };
})(typeof globalThis !== 'undefined' ? globalThis : this);
