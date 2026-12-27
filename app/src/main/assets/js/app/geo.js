/* TuniSmart — the phone's location, only after a tap on "Use my location" (never at start, never in the background).
   Nothing is stored here: the caller saves the home or a shop place the user confirms. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};

  var GUARD_MS = 60000;      // the WebView may never answer when the permission dialog was interrupted
  var OPTIONS = { enableHighAccuracy: false, timeout: 20000, maximumAge: 600000 };
  var APPROX_M = 1000;
  var MESSAGES = {
    denied: 'Location is not allowed for TuniSmart. Allow it in the phone’s settings, or place the pin on the map yourself.',
    off: 'Location is switched off or the phone has no fix yet. Switch it on, or place the pin on the map yourself.',
    timeout: 'The phone did not find its location in time. Try again outdoors, or place the pin on the map yourself.',
    unavailable: 'Location is not available on this phone. Place the pin on the map yourself.'
  };
  var pending = null;

  function geolocation() {
    var nav = root.navigator;
    return nav && nav.geolocation && typeof nav.geolocation.getCurrentPosition === 'function' ? nav.geolocation : null;
  }

  /** The phone's position: {lat, lng, accuracyM, at} or {error: 'denied'|'off'|'timeout'|'unavailable'}. Never rejects;
      a second tap while waiting shares the same request. */
  function current() {
    if (pending) return pending;
    var g = geolocation();
    if (!g) return Promise.resolve({ error: 'unavailable' });
    var done = false;
    var p = new Promise(function (resolve) {
      var guard = null;
      function finish(r) {
        if (done) return;
        done = true;
        if (guard) clearTimeout(guard);
        pending = null;
        resolve(r);
      }
      guard = setTimeout(function () { finish({ error: 'timeout' }); }, GUARD_MS);
      if (guard && guard.unref) guard.unref();
      try {
        g.getCurrentPosition(function (pos) {
          var c = pos && pos.coords;
          var lat = c ? Number(c.latitude) : NaN, lng = c ? Number(c.longitude) : NaN;
          if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { finish({ error: 'off' }); return; }
          var acc = c && isFinite(c.accuracy) ? Math.round(Number(c.accuracy)) : null;
          finish({ lat: lat, lng: lng, accuracyM: acc, at: pos.timestamp ? Number(pos.timestamp) : Date.now() });
        }, function (err) {
          var code = err && err.code;
          finish({ error: code === 1 ? 'denied' : code === 2 ? 'off' : code === 3 ? 'timeout' : 'unavailable' });
        }, OPTIONS);
      } catch (e) {
        finish({ error: 'unavailable' });
      }
    });
    pending = done ? null : p; // an answer given at once (cached fix, refusal) is not kept as "in flight"
    return p;
  }

  /** What to tell the user for an error (with what they can do instead). */
  function message(error) { return MESSAGES[error] || MESSAGES.unavailable; }
  /** True when the fix is too rough to trust without checking the pin. */
  function approximate(fix) { return !!(fix && fix.accuracyM !== null && fix.accuracyM !== undefined && fix.accuracyM > APPROX_M); }
  /** "approximate (± 2 km)" for a rough fix, "" for a good one. */
  function accuracyText(fix) {
    if (!approximate(fix)) return '';
    var km = Math.max(1, Math.round(fix.accuracyM / 1000));
    return 'approximate (± ' + km + ' km)';
  }

  TS.geo = { current: current, message: message, approximate: approximate, accuracyText: accuracyText, available: function () { return !!geolocation(); },
    GUARD_MS: GUARD_MS, OPTIONS: OPTIONS, MESSAGES: MESSAGES };
})(typeof globalThis !== 'undefined' ? globalThis : this);
