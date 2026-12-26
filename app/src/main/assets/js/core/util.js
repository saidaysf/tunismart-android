/* TuniSmart — shared utilities (no DOM, usable in Node tests). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  var U = {
    uid: function (prefix) {
      var r;
      if (root.crypto && typeof root.crypto.randomUUID === 'function') r = root.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      else r = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      return (prefix ? prefix + '_' : '') + r;
    },
    num: function (v, fallback) {
      if (v === null || v === undefined || v === '') return fallback === undefined ? null : fallback;
      var n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      return isFinite(n) ? n : (fallback === undefined ? null : fallback);
    },
    round: function (n, d) {
      var f = Math.pow(10, d === undefined ? 3 : d);
      return Math.round((Number(n) + Number.EPSILON) * f) / f;
    },
    /** Tunisian dinar, 3 decimals (millimes) by default. */
    dt: function (n, d) {
      if (n === null || n === undefined || !isFinite(n)) return '—';
      return U.round(n, d === undefined ? 3 : d).toFixed(d === undefined ? 3 : d) + ' DT';
    },
    isoDate: function (d) {
      var x = d instanceof Date ? d : (d ? U.parseDate(d) : new Date());
      return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
    },
    parseDate: function (s) {
      if (s instanceof Date) return s;
      if (typeof s === 'number') return new Date(s);
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
      if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      var d = new Date(s);
      return isNaN(d) ? new Date() : d;
    },
    /** Whole days from a to b (b - a), calendar based, timezone-safe. */
    daysBetween: function (a, b) {
      var x = U.parseDate(a), y = U.parseDate(b);
      var ux = Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
      var uy = Date.UTC(y.getFullYear(), y.getMonth(), y.getDate());
      return Math.round((uy - ux) / 86400000);
    },
    addDays: function (d, n) {
      var x = U.parseDate(d);
      return new Date(x.getFullYear(), x.getMonth(), x.getDate() + n);
    },
    monthKey: function (d) { var x = U.parseDate(d || new Date()); return x.getFullYear() + '-' + pad(x.getMonth() + 1); },
    daysInMonth: function (d) { var x = U.parseDate(d || new Date()); return new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate(); },
    /** Lowercase, accents removed, punctuation collapsed. Keeps Arabic letters. */
    norm: function (s) {
      return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
    },
    /** Simple singular form for matching ("tomatoes" -> "tomato", "oeufs" -> "oeuf"). */
    stem: function (word) {
      var w = String(word || '');
      if (w.length > 4 && /oes$/.test(w)) return w.slice(0, -2);
      if (w.length > 3 && /[^s]s$/.test(w)) return w.slice(0, -1);
      if (w.length > 4 && /x$/.test(w)) return w.slice(0, -1);
      return w;
    },
    key: function (s) { return U.norm(s).split(' ').map(U.stem).join(' '); },
    median: function (arr) {
      var a = (arr || []).filter(function (v) { return v !== null && v !== undefined && isFinite(v); }).slice().sort(function (p, q) { return p - q; });
      if (!a.length) return null;
      var m = Math.floor(a.length / 2);
      return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    },
    sum: function (arr, fn) {
      var t = 0;
      (arr || []).forEach(function (v, i) { var x = fn ? fn(v, i) : v; if (isFinite(x)) t += Number(x); });
      return t;
    },
    clone: function (o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); },
    esc: function (v) {
      return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (ch) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
      });
    },
    values: function (obj) { return Object.keys(obj || {}).map(function (k) { return obj[k]; }); },
    groupBy: function (arr, fn) {
      var out = {};
      (arr || []).forEach(function (v) { var k = fn(v); (out[k] = out[k] || []).push(v); });
      return out;
    },
    /** All k-combinations of an array (k >= 1). */
    combinations: function (arr, k) {
      var out = [];
      (function rec(start, combo) {
        if (combo.length === k) { out.push(combo.slice()); return; }
        for (var i = start; i < arr.length; i++) { combo.push(arr[i]); rec(i + 1, combo); combo.pop(); }
      })(0, []);
      return out;
    },
    ageLabel: function (days) {
      if (days === null || days === undefined) return '';
      if (days <= 0) return 'today';
      if (days === 1) return 'yesterday';
      if (days < 14) return days + ' d ago';
      if (days < 60) return Math.round(days / 7) + ' wk ago';
      return Math.round(days / 30) + ' mo ago';
    }
  };

  TS.util = U;
  if (typeof module === 'object' && module.exports) module.exports = U;
})(typeof globalThis !== 'undefined' ? globalThis : this);
