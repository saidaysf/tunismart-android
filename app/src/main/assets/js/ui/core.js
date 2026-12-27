/* TuniSmart UI — shared helpers: icons, sheets, toasts, photo viewer, native bridge. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var PATHS = {
    back: '<path d="M15 5l-7 7 7 7"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    plusc: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    minusc: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
    sliders: '<path d="M8.5 3v18M15.5 3v18"/><circle cx="8.5" cy="9" r="2.3" fill="var(--bg)"/><circle cx="15.5" cy="15" r="2.3" fill="var(--bg)"/>',
    home: '<path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/>',
    list: '<path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/><circle cx="5" cy="6.5" r="1.1" fill="currentColor"/><circle cx="5" cy="12" r="1.1" fill="currentColor"/><circle cx="5" cy="17.5" r="1.1" fill="currentColor"/>',
    cart: '<path d="M3 4h2.2l2.3 11h10.2l2-7.5H6.4"/><circle cx="9.5" cy="19" r="1.4"/><circle cx="16.5" cy="19" r="1.4"/>',
    award: '<circle cx="12" cy="9" r="5.5"/><path d="M8.6 13.4L7.5 21l4.5-2.6 4.5 2.6-1.1-7.6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    camera: '<path d="M4 8h3l1.6-2.2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.4"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-5-5-8.5 8.5"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    store: '<path d="M4 9.5L5.5 4h13L20 9.5M4 9.5h16M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M5.5 12v8h13v-8"/>',
    tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7L21 12.3 12.3 21z"/><circle cx="8" cy="8" r="1.4"/>',
    share: '<circle cx="6" cy="12" r="2.3"/><circle cx="17.5" cy="6" r="2.3"/><circle cx="17.5" cy="18" r="2.3"/><path d="M8.1 10.9l7.3-3.8M8.1 13.1l7.3 3.8"/>',
    trash: '<path d="M4.5 7h15M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    swap: '<path d="M7 7h12l-3-3M17 17H5l3 3"/>',
    box: '<path d="M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5L12 12l8.5-4.5M12 12v9"/>',
    leaf: '<path d="M5 19c0-8 5-13 15-14-1 10-6 15-14 15"/><path d="M5 19l7-7"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
    cat: '<path d="M5 20v-8l-1-7 4 3h8l4-3-1 7v8z"/><circle cx="9.5" cy="13" r=".9" fill="currentColor"/><circle cx="14.5" cy="13" r=".9" fill="currentColor"/>',
    pot: '<path d="M4 10h16v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM2 10h20M9 7c0-1 1-1.5 1-2.5M13.5 7c0-1 1-1.5 1-2.5"/>',
    route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.8"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c1.2-4 4-5.5 7.5-5.5s6.3 1.5 7.5 5.5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.6M12 18.6v2.6M4.2 7.5l2.2 1.3M17.6 15.2l2.2 1.3M4.2 16.5l2.2-1.3M17.6 8.8l2.2-1.3"/>',
    barcode: '<path d="M4 5v14M7 5v14M10.5 5v14M13 5v14M16.5 5v14M20 5v14"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
    wallet: '<path d="M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1z"/><path d="M4 7l11-3v3M16 13.5h2"/>'
  };
  function icon(name, cls) { return '<svg class="i' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + (PATHS[name] || '') + '</svg>'; }

  var $ = function (id) { return document.getElementById(id); };
  var esc = U.esc;

  // ---------- toast ----------
  var toastTimer = null, toastFn = null;
  function toast(text, actionLabel, actionFn, ms) {
    $('toastText').textContent = text;
    var b = $('toastAction');
    toastFn = actionFn || null;
    b.textContent = actionLabel || '';
    b.classList.toggle('on', !!actionLabel);
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $('toast').classList.remove('show'); toastFn = null; }, ms || (actionLabel ? 5000 : 2400));
  }
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'toastAction' && toastFn) { var f = toastFn; toastFn = null; $('toast').classList.remove('show'); f(); }
  });

  // ---------- sheet ----------
  var sheetStack = [], current = null;
  /** The <details> of a sheet, keyed by summary text (numbers ignored: "Price history (3)" stays the same section after
      a delete) plus the occurrence of that text, so a re-render can keep the sections the user opened. */
  function detailsOf(rootEl) {
    var seen = {};
    return Array.prototype.map.call(rootEl.querySelectorAll('details'), function (d) {
      var sum = null;
      for (var i = 0; i < d.children.length; i++) { if (d.children[i].tagName === 'SUMMARY') { sum = d.children[i]; break; } }
      var text = (sum ? sum.textContent : '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
      seen[text] = (seen[text] || 0) + 1;
      return { el: d, key: text + '|' + seen[text] };
    });
  }
  function detailsState(rootEl) {
    var state = {};
    detailsOf(rootEl).forEach(function (x) { state[x.key] = x.el.open; });
    return state;
  }
  function restoreDetails(rootEl, state) {
    if (!state) return;
    detailsOf(rootEl).forEach(function (x) { if (Object.prototype.hasOwnProperty.call(state, x.key)) x.el.open = state[x.key]; });
  }
  function openSheet(title, html, opts) {
    opts = opts || {};
    if (TS.suggest && TS.suggest.close) TS.suggest.close();
    if (current && opts.push) {
      current.details = detailsState($('sheetBody'));
      current.scroll = $('sheetBody').scrollTop;
      sheetStack.push(current);
    }
    current = { title: title, html: html, render: opts.render || null, onClose: opts.onClose || null, key: opts.key || null };
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = opts.render ? opts.render() : (typeof html === 'function' ? html() : html);
    if (!opts.keepScroll) $('sheetBody').scrollTop = 0;
    $('sheetBack').classList.add('show');
    $('sheetBack').setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    if (opts.focus) setTimeout(function () { var f = $(opts.focus); if (f) f.focus(); }, 60);
    hydrate($('sheetBody'));
  }
  /** Re-render the open sheet (e.g. after a sync update) unless the user is typing in it. */
  function refreshSheet(force) {
    if (!current || !current.render) return;
    var a = document.activeElement;
    if (!force && a && $('sheetBody').contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;
    var st = $('sheetBody').scrollTop, open = detailsState($('sheetBody'));
    $('sheetBody').innerHTML = current.render();
    restoreDetails($('sheetBody'), open);
    $('sheetBody').scrollTop = st;
    hydrate($('sheetBody'));
  }
  function closeSheet(all) {
    if (current && current.onClose) { try { current.onClose(); } catch (e) { /* ignore */ } }
    if (!all && sheetStack.length) {
      current = sheetStack.pop();
      $('sheetTitle').textContent = current.title;
      $('sheetBody').innerHTML = current.render ? current.render() : (typeof current.html === 'function' ? current.html() : current.html);
      restoreDetails($('sheetBody'), current.details); // back from e.g. "Add price": same sections open, same place
      $('sheetBody').scrollTop = current.scroll || 0;
      hydrate($('sheetBody'));
      return;
    }
    sheetStack = []; current = null;
    $('sheetBack').classList.remove('show');
    $('sheetBack').setAttribute('aria-hidden', 'true');
    $('sheetBody').innerHTML = '';
    document.body.style.overflow = '';
  }
  function sheetOpen() { return !!current; }
  function sheetKey() { return current && current.key; }
  $('sheetBack').addEventListener('click', function (e) { if (e.target === $('sheetBack')) closeSheet(true); });

  /** Replace <i data-icon> placeholders and load product thumbnails asynchronously. */
  function hydrate(rootEl) {
    (rootEl || document).querySelectorAll('i[data-icon]').forEach(function (el) {
      el.outerHTML = icon(el.getAttribute('data-icon'));
    });
    (rootEl || document).querySelectorAll('img[data-img]').forEach(function (img) {
      var id = img.getAttribute('data-img');
      var cached = TS.images.cachedUrl(id);
      if (cached) { img.src = cached; return; }
      TS.images.url(id).then(function (u) { if (u) img.src = u; else img.style.visibility = 'hidden'; });
    });
    if (TS.map && TS.map.hydrate) TS.map.hydrate(rootEl || document);
  }

  // ---------- viewer with pinch / double-tap zoom and pan ----------
  var V = { scale: 1, x: 0, y: 0, pointers: {}, start: null, lastTap: 0 };
  function applyV() { $('viewerImg').style.transform = 'translate(' + V.x + 'px,' + V.y + 'px) scale(' + V.scale + ')'; }
  function resetV() { V.scale = 1; V.x = 0; V.y = 0; applyV(); }
  function openViewer(src, caption, sub) {
    $('viewerImg').src = src;
    $('viewerCaption').innerHTML = esc(caption || '') + (sub ? '<small>' + esc(sub) + '</small>' : '');
    resetV();
    $('viewer').classList.add('show');
    $('viewer').setAttribute('aria-hidden', 'false');
  }
  function closeViewer() { $('viewer').classList.remove('show'); $('viewer').setAttribute('aria-hidden', 'true'); $('viewerImg').removeAttribute('src'); }
  function viewerOpen() { return $('viewer').classList.contains('show'); }
  (function bindViewer() {
    var stage = $('viewerStage'), img = $('viewerImg');
    // transform-origin is 0 0: screen = layoutTopLeft + translate + p * scale.
    function base() { var r = img.getBoundingClientRect(); return { x: r.left - V.x, y: r.top - V.y }; }
    function zoomAt(cx, cy, ns) {
      ns = Math.max(1, Math.min(6, ns));
      var b = base();
      var px = (cx - b.x - V.x) / V.scale, py = (cy - b.y - V.y) / V.scale; // point under the finger, in image space
      V.scale = ns;
      V.x = cx - b.x - px * ns; V.y = cy - b.y - py * ns;
      if (ns === 1) { V.x = 0; V.y = 0; }
      applyV();
    }
    stage.addEventListener('pointerdown', function (e) {
      stage.setPointerCapture(e.pointerId);
      V.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(V.pointers);
      if (ids.length === 1) {
        var now = Date.now();
        if (now - V.lastTap < 300) { zoomAt(e.clientX, e.clientY, V.scale > 1 ? 1 : 2.5); V.lastTap = 0; }
        else V.lastTap = now;
        V.start = { x: e.clientX, y: e.clientY, ox: V.x, oy: V.y };
      } else if (ids.length === 2) {
        var a = V.pointers[ids[0]], b = V.pointers[ids[1]], bs = base();
        V.start = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: V.scale, cx: (a.x + b.x) / 2 - bs.x, cy: (a.y + b.y) / 2 - bs.y, ox: V.x, oy: V.y };
      }
    });
    stage.addEventListener('pointermove', function (e) {
      if (!V.pointers[e.pointerId]) return;
      V.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(V.pointers);
      if (ids.length === 2 && V.start && V.start.dist) {
        var a = V.pointers[ids[0]], b = V.pointers[ids[1]];
        var ns = Math.max(1, Math.min(6, V.start.scale * Math.hypot(a.x - b.x, a.y - b.y) / V.start.dist));
        var k = ns / V.start.scale;
        var cx = V.start.cx, cy = V.start.cy; // pinch centre relative to the image's layout position
        V.x = cx - (cx - V.start.ox) * k; V.y = cy - (cy - V.start.oy) * k;
        V.scale = ns;
        if (ns === 1) { V.x = 0; V.y = 0; }
        applyV();
      } else if (ids.length === 1 && V.start && V.start.ox !== undefined && V.scale > 1) {
        V.x = V.start.ox + (e.clientX - V.start.x); V.y = V.start.oy + (e.clientY - V.start.y);
        applyV();
      }
    });
    function up(e) {
      delete V.pointers[e.pointerId];
      var ids = Object.keys(V.pointers);
      if (ids.length === 1) { var p = V.pointers[ids[0]]; V.start = { x: p.x, y: p.y, ox: V.x, oy: V.y }; }
      else if (!ids.length) V.start = null;
    }
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
    stage.addEventListener('wheel', function (e) { e.preventDefault(); zoomAt(e.clientX, e.clientY, V.scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
    img.style.transformOrigin = '0 0';
  })();

  // ---------- native bridge (Android WebView) ----------
  var Native = root.TuniSmartNative || null;
  var NativeApi = {
    available: !!Native,
    setTheme: function (dark, bg) { try { if (Native && Native.setTheme) Native.setTheme(!!dark, bg || ''); } catch (e) { /* ignore */ } },
    setStatusIcons: function (darkIcons) { try { if (Native && Native.setStatusIcons) Native.setStatusIcons(!!darkIcons); } catch (e) { /* ignore */ } },
    share: function (title, text) {
      try { if (Native && Native.share) { Native.share(title || 'TuniSmart', text); return Promise.resolve(true); } } catch (e) { /* fall back */ }
      if (root.navigator && navigator.share) return navigator.share({ title: title, text: text }).then(function () { return true; });
      return NativeApi.copy(text).then(function () { toast('Copied — paste it in WhatsApp or SMS'); return true; });
    },
    copy: function (text) {
      if (root.navigator && navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
      return Promise.resolve(legacyCopy(text));
    },
    openExternal: function (url) {
      try { if (Native && Native.openExternal) { Native.openExternal(url); return; } } catch (e) { /* fall back */ }
      root.open(url, '_blank', 'noopener');
    },
    /** Shows a point in the phone's map app. true = the app handled it; false = an OpenStreetMap page was opened
        instead (browser preview, older APK) or the coordinates are not valid (then nothing is opened). */
    openMap: function (lat, lng, label) {
      var la = mapCoord(lat), lo = mapCoord(lng);
      if (!(la >= -90 && la <= 90 && lo >= -180 && lo <= 180)) return false;
      try { if (Native && Native.openMap && Native.openMap(la, lo, String(label || '')) === true) return true; } catch (e) { /* fall back */ }
      var a = la.toFixed(6), b = lo.toFixed(6);
      NativeApi.openExternal('https://www.openstreetmap.org/?mlat=' + a + '&mlon=' + b + '#map=17/' + a + '/' + b);
      return false;
    },
    /** Android's settings page for this app (location refused with "Don't ask again"). false = not in this APK:
        then offer no such button. */
    canOpenAppSettings: function () { return !!(Native && Native.openAppSettings); },
    openAppSettings: function () {
      try { if (Native && Native.openAppSettings) { Native.openAppSettings(); return true; } } catch (e) { /* not available */ }
      return false;
    },
    legacyData: function () {
      try { if (Native && Native.getLegacyData) { var s = Native.getLegacyData(); return s ? JSON.parse(s) : null; } } catch (e) { /* ignore */ }
      return null;
    },
    clearLegacyData: function () { try { if (Native && Native.clearLegacyData) Native.clearLegacyData(); } catch (e) { /* ignore */ } }
  };
  /** A coordinate given as a number or a numeric text; anything else (null, '', an object) is NaN, never 0. */
  function mapCoord(v) { return typeof v === 'number' || (typeof v === 'string' && /\S/.test(v)) ? Number(v) : NaN; }
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  /** Open a hidden file input and resolve with the chosen File (or null). */
  function pickFile(inputId) {
    return new Promise(function (resolve) {
      var inp = $(inputId);
      inp.value = '';
      inp.onchange = function () { resolve(inp.files && inp.files[0] ? inp.files[0] : null); };
      inp.click();
    });
  }

  function initials(name) {
    var p = String(name || '?').trim().split(/\s+/);
    return ((p[0] || '?').charAt(0) + (p[1] ? p[1].charAt(0) : '')).toUpperCase();
  }

  // ---------- event delegation: data-action (click), data-change (change), data-form (submit) ----------
  var clickH = {}, changeH = {}, submitH = {};
  function report(e) { if (root.console) console.error(e); toast(e && e.message ? e.message : 'Something went wrong'); }
  function run(fn, el, ev) {
    try { var r = fn(el, ev); if (r && typeof r.catch === 'function') r.catch(report); } catch (e) { report(e); }
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el) return;
    var fn = clickH[el.getAttribute('data-action')];
    if (!fn) return;
    if (el.tagName !== 'INPUT' && el.tagName !== 'LABEL') e.preventDefault();
    run(fn, el, e);
  });
  document.addEventListener('change', function (e) {
    var el = e.target.closest ? e.target.closest('[data-change]') : null;
    if (el && changeH[el.getAttribute('data-change')]) run(changeH[el.getAttribute('data-change')], el, e);
  });
  document.addEventListener('submit', function (e) {
    var f = e.target;
    var name = f.getAttribute && f.getAttribute('data-form');
    if (!name || !submitH[name]) return;
    e.preventDefault();
    run(submitH[name], f, e);
  });
  /** Named form fields → plain object (checkboxes → booleans, empty → ''). */
  function formData(form) {
    var out = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name) return;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else out[el.name] = el.value.trim();
    });
    return out;
  }
  function confirmBox(text) { return root.confirm ? root.confirm(text) : true; }

  TS.ui = {
    icon: icon, $: $, esc: esc, toast: toast, openSheet: openSheet, closeSheet: closeSheet, refreshSheet: refreshSheet, sheetOpen: sheetOpen, sheetKey: sheetKey,
    hydrate: hydrate, openViewer: openViewer, closeViewer: closeViewer, viewerOpen: viewerOpen, native: NativeApi, pickFile: pickFile, initials: initials,
    onClick: function (name, fn) { clickH[name] = fn; }, onChange: function (name, fn) { changeH[name] = fn; }, onSubmit: function (name, fn) { submitH[name] = fn; },
    formData: formData, confirm: confirmBox, report: report, detailsState: detailsState, restoreDetails: restoreDetails,
    /** For tests: names of every registered handler (no decorative buttons allowed). */
    handlerNames: function () { return { click: Object.keys(clickH), change: Object.keys(changeH), submit: Object.keys(submitH) }; }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
