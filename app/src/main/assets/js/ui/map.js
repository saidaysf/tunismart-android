/* TuniSmart — in-app maps (Leaflet 1.9.4 from vendor/leaflet, OpenStreetMap tiles). Leaflet is loaded the first time a map
   is shown, so start-up pays nothing. Sheets are re-rendered with innerHTML, so maps are placeholders
   (<div data-map="key">) created by hydrate() and removed once their container has left the page. No tile prefetching. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};

  var BASE = 'vendor/leaflet/';
  var TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var PREFIX = '<a href="https://leafletjs.com">Leaflet</a>';
  /** Until the home is set: the centre of Tunis, the capital (public city coordinates), showing Greater Tunis. */
  var DEFAULT_VIEW = { lat: 36.8065, lng: 10.1815, zoom: 11 };
  var SETTLE_MS = 260;   // the sheet's opening transition: Leaflet measures its container once
  var loading = null, maps = [], specs = {}, views = {};

  function doc() { return root.document || null; }
  function numAttr(el, name) { var v = el.getAttribute(name); if (v === null || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; }
  function point(p) { return TS.trip && TS.trip.pointFrom ? TS.trip.pointFrom(p) : (p && isFinite(p.lat) && isFinite(p.lng) ? { lat: Number(p.lat), lng: Number(p.lng) } : null); }
  /** The tile layer's options. In the app (the TuniSmartNative bridge) the tiles go without a Referer: the OSMF tile policy
      says native apps must not send one (they are known by the app's User-Agent); the web preview keeps the browser's Referer,
      as the policy asks of websites. */
  function tileOptions() {
    var o = { maxZoom: 19, detectRetina: false, keepBuffer: 1, updateWhenIdle: true, attribution: ATTRIBUTION };
    if (root.TuniSmartNative) o.referrerPolicy = 'no-referrer';
    return o;
  }
  function later(fn, ms) { var t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; }

  /** Leaflet's script and stylesheet, injected once; resolves to L, or null when it cannot load (the caller shows the list). */
  function ensure() {
    if (root.L && root.L.map) return Promise.resolve(root.L);
    if (loading) return loading;
    var d = doc();
    if (!d || !d.createElement || !d.head) return Promise.resolve(null);
    loading = new Promise(function (resolve) {
      var left = 2, scriptOk = false, cssDone = false;
      function part() { left--; if (left === 0) resolve(scriptOk && root.L && root.L.map ? root.L : null); }
      function cssEnd() { if (cssDone) return; cssDone = true; part(); }
      var link = d.createElement('link');
      link.rel = 'stylesheet';
      link.href = BASE + 'leaflet.css';
      link.onload = cssEnd;
      link.onerror = cssEnd;   // without its CSS the map is untidy but still usable
      later(cssEnd, 4000);     // old WebViews may not fire load on <link>
      var s = d.createElement('script');
      s.src = BASE + 'leaflet.js';
      s.onload = function () { scriptOk = true; part(); };
      s.onerror = function () { part(); };
      d.head.appendChild(link);
      d.head.appendChild(s);
    }).then(function (L) {
      if (L) L.Icon.Default.imagePath = BASE + 'images/';
      else loading = null; // try again next time
      return L;
    });
    return loading;
  }

  /** What a placeholder shows: a spec registered under its key (TS.map.spec), else its data attributes
      (data-lat, data-lng, data-zoom, data-label, data-draggable="1"). */
  function specOf(el) {
    var key = el.getAttribute('data-map') || '';
    if (key && specs[key]) return specs[key];
    var lat = numAttr(el, 'data-lat'), lng = numAttr(el, 'data-lng');
    var p = lat !== null && lng !== null ? point({ lat: lat, lng: lng }) : null;
    return { view: p ? { lat: p.lat, lng: p.lng, zoom: numAttr(el, 'data-zoom') || 15 } : null, home: p, homeDraggable: el.getAttribute('data-draggable') === '1', homeLabel: el.getAttribute('data-label') || '' };
  }
  function homeIcon(L) { return L.divIcon({ className: 'ts-home-pin', html: '<span>&#8962;</span>', iconSize: [30, 30], iconAnchor: [15, 15] }); }
  function pinIcon(L) { return L.divIcon({ className: 'ts-new-pin', html: '<span>+</span>', iconSize: [26, 26], iconAnchor: [13, 13] }); }
  function esc(v) { return TS.util ? TS.util.esc(v) : String(v); }

  /** Markers of one map from its spec: home (draggable when asked), a new-shop pin, and branches as small circles. */
  function draw(entry) {
    var L = root.L, m = entry.map, sp = entry.spec || {};
    if (entry.layer) { m.removeLayer(entry.layer); }
    entry.layer = L.layerGroup().addTo(m);
    var home = point(sp.home);
    if (home) {
      var hm = L.marker([home.lat, home.lng], { icon: homeIcon(L), draggable: !!sp.homeDraggable, keyboard: false, title: sp.homeLabel || 'Home', zIndexOffset: 1000, autoPan: true });
      if (sp.homeDraggable) hm.on('dragend', function () { var ll = hm.getLatLng(); if (sp.onHome) sp.onHome({ lat: ll.lat, lng: ll.lng }); });
      hm.addTo(entry.layer);
      entry.home = hm;
    } else entry.home = null;
    var pin = point(sp.pin);
    if (pin) L.marker([pin.lat, pin.lng], { icon: pinIcon(L), keyboard: false, zIndexOffset: 900 }).addTo(entry.layer);
    (sp.markers || []).forEach(function (b) {
      var p = point(b);
      if (!p) return;
      // bubblingMouseEvents false: tapping a shop does not also count as a tap on the map (adding a shop there).
      var c = L.circleMarker([p.lat, p.lng], { radius: b.chosen ? 9 : 6, weight: b.chosen ? 3 : 2, color: b.chosen ? '#0b6b3a' : b.favourite ? '#b7791f' : '#2f6fdb',
        fillColor: b.chosen ? '#1fa463' : '#ffffff', fillOpacity: 0.9, bubblingMouseEvents: false });
      c.bindTooltip(esc(b.title || ''), { direction: 'top', offset: [0, -6] });
      if (sp.onMarker) c.on('click', function () { sp.onMarker(b.id); });
      c.addTo(entry.layer);
    });
  }
  /** Where a new map looks: the last view of the same key, a given view, the home with its nearest markers, or Tunis. */
  function place(entry, fresh) {
    var L = root.L, m = entry.map, sp = entry.spec || {};
    var v = !fresh && views[entry.key] ? views[entry.key] : null;
    if (v) { m.setView([v.lat, v.lng], v.zoom); return; }
    var view = point(sp.view), home = point(sp.home);
    if (view) { m.setView([view.lat, view.lng], sp.view.zoom || 15); return; }
    var pts = [];
    if (home) pts.push([home.lat, home.lng]);
    (sp.markers || []).slice(0, sp.fitCount || 6).forEach(function (b) { var p = point(b); if (p) pts.push([p.lat, p.lng]); });
    if (pts.length > 1 && sp.fit !== false) { m.fitBounds(L.latLngBounds(pts), { padding: [24, 24], maxZoom: 16 }); return; }
    if (pts.length === 1) { m.setView(pts[0], home ? 15 : 14); return; }
    m.setView([DEFAULT_VIEW.lat, DEFAULT_VIEW.lng], DEFAULT_VIEW.zoom);
  }
  function create(el, L) {
    var key = el.getAttribute('data-map') || '', sp = specOf(el);
    el.setAttribute('data-map-ready', '1');
    var m = L.map(el, { zoomControl: true, attributionControl: true, worldCopyJump: false, minZoom: 5, maxZoom: 19 });
    m.attributionControl.setPrefix(PREFIX);
    L.tileLayer(TILE_URL, tileOptions()).addTo(m);
    var entry = { key: key, el: el, map: m, spec: sp, layer: null, home: null };
    place(entry, !!sp.freshView);
    draw(entry);
    m.on('moveend', function () { var c = m.getCenter(); views[key] = { lat: c.lat, lng: c.lng, zoom: m.getZoom() }; });
    m.on('click', function (ev) { var s2 = entry.spec || {}; if (s2.onTap && ev && ev.latlng) s2.onTap({ lat: ev.latlng.lat, lng: ev.latlng.lng }); });
    // Attribution links open in the phone's browser, not inside the app.
    el.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('.leaflet-control-attribution a[href]') : null;
      if (!a) return;
      e.preventDefault();
      if (TS.ui && TS.ui.native && TS.ui.native.openExternal) TS.ui.native.openExternal(a.getAttribute('href'));
    });
    later(function () { if (el.isConnected !== false) { try { m.invalidateSize(); } catch (e) { /* removed */ } } }, SETTLE_MS);
    maps.push(entry);
    return entry;
  }
  /** Remove the maps whose container has left the page (sheets re-render with innerHTML). */
  function cleanup() {
    var d = doc();
    if (!d) return;
    maps = maps.filter(function (x) {
      if (d.documentElement.contains(x.el)) return true;
      try { x.map.remove(); } catch (e) { /* already gone */ }
      return false;
    });
  }
  /** Called by TS.ui.hydrate after each render: old maps removed, new placeholders turned into maps (Leaflet loaded on first use). */
  function hydrate(rootEl) {
    cleanup();
    var r = rootEl || doc();
    if (!r || !r.querySelectorAll) return;
    var todo = Array.prototype.filter.call(r.querySelectorAll('[data-map]'), function (el) { return el.getAttribute('data-map-ready') !== '1'; });
    if (!todo.length) return;
    todo.forEach(function (el) { el.setAttribute('data-map-ready', '0'); });
    ensure().then(function (L) {
      todo.forEach(function (el) {
        if (!doc() || !doc().documentElement.contains(el) || el.getAttribute('data-map-ready') === '1') return;
        if (!L) {
          el.setAttribute('data-map-ready', 'failed');
          el.innerHTML = '<div class="ts-map-off">The map could not be loaded. The list below still works.</div>';
          return;
        }
        try { create(el, L); } catch (e) { if (root.console) console.error(e); el.innerHTML = '<div class="ts-map-off">The map could not be shown. The list below still works.</div>'; }
      });
    });
  }
  /** Register (or read) the spec of the maps with this key: {view {lat, lng, zoom}, home, homeDraggable, homeLabel, pin,
      markers [{id, lat, lng, title, chosen, favourite}], fit, fitCount, freshView, onTap(latlng), onHome(latlng), onMarker(id)}. */
  function spec(key, obj) { if (obj !== undefined) specs[key] = obj; return specs[key] || null; }
  /** Redraw the markers of the live maps with this key from their (updated) spec, without moving the view — except, with
      `refit`, when the map had no shops yet (the first answer of a source arrives after the map was drawn). */
  function update(key, obj, refit) {
    if (obj !== undefined) specs[key] = obj;
    cleanup();
    maps.forEach(function (x) {
      if (x.key !== key) return;
      var had = !!(x.spec && x.spec.markers && x.spec.markers.length);
      x.spec = specs[key] || x.spec;
      try { draw(x); if (refit && !had) place(x, true); } catch (e) { /* ignore */ }
    });
  }
  /** Move the live maps with this key to a point (after "Use my location"). */
  function focus(key, p, zoom) {
    var q = point(p);
    if (!q) return;
    views[key] = { lat: q.lat, lng: q.lng, zoom: zoom || 16 };
    maps.forEach(function (x) { if (x.key === key) x.map.setView([q.lat, q.lng], zoom || 16); });
  }
  function forget(key) { delete views[key]; }
  function instance(key) { cleanup(); var x = maps.filter(function (m) { return m.key === key; })[0]; return x ? x.map : null; }

  TS.map = { hydrate: hydrate, ensure: ensure, spec: spec, update: update, focus: focus, forget: forget, instance: instance, cleanup: cleanup,
    DEFAULT_VIEW: DEFAULT_VIEW, TILE_URL: TILE_URL, ATTRIBUTION: ATTRIBUTION, tileOptions: tileOptions };
})(typeof globalThis !== 'undefined' ? globalThis : this);
