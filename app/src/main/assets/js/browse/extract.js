/* TuniSmart: read the product prices of a shop's web page, in the in-app shop browser.
   It runs inside the shop's page, only when the person taps Save, and only on that page:
     (function(){try{<this file>
     return tsExtractPage(document, location.href);}catch(e){return {v:1,error:String(e&&e.message||e),items:[]};}})()
   Returns { v: 1, url, host, title, listing, items: [ { name, price, currency, oldPrice, size, brand, gtin, sku, image,
   url, method } ] }, prices in DT (TND, "DT", "د.ت") with 3 decimals; items in another currency are skipped.
   Sources, in order: schema.org JSON-LD, microdata, product price meta tags, common shop platforms (PrestaShop,
   WooCommerce, Magento, Shopify, Odoo, easyshop), then the page's h1 and the most prominent price near it.
   Its own rules: ES5; no network; it never changes the page (no element, no style, no global, no timer); it never throws;
   everything is capped. The page's own scripts may have replaced JSON, Array.prototype or Object.keys: none of them is
   used (a small JSON reader of its own, plain loops). */
function tsExtractPage(doc, href) {
  'use strict';
  var MAX_ITEMS = 60, MAX_NAME = 160, MAX_STR = 300, MAX_URL = 300;
  var MAX_SCRIPTS = 30, MAX_JSON_CHARS = 400000, MAX_JSON_NODES = 30000, MAX_LD_PRODUCTS = 300;
  var MAX_SCOPES = 200, MAX_CARDS = 200, MAX_TEXT_NODES = 12000, MAX_CANDIDATES = 300;
  var out = { v: 1, url: '', host: '', title: '', listing: false, items: [] };
  var win = null, body = null, base = '', pageHref = '', layout = false;

  // ------------------------------------------------------------------ small helpers (no prototype methods of arrays)
  function isNum(x) { return typeof x === 'number' && x === x && x !== Infinity && x !== -Infinity; }
  function round3(x) { return ((x * 1000 + 0.5) | 0) / 1000; }
  function add(list, x) { list[list.length] = x; return x; }
  function str(x) {
    if (x === null || x === undefined) return '';
    if (typeof x === 'string') return x;
    if (typeof x === 'number') return isNum(x) ? '' + x : '';
    return '';
  }
  var RE_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
  var RE_INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
  var RE_SPACES = /[\s\u00a0\u2000-\u200a\u202f\u205f\u3000]+/g;
  /** Plain text: control and direction characters out, spaces collapsed, trimmed, at most `max` characters. */
  function clean(x, max) {
    var s = str(x);
    if (!s) return '';
    if (s.length > 5000) s = s.substring(0, 5000);
    s = s.replace(RE_INVISIBLE, '').replace(RE_CTRL, ' ').replace(RE_SPACES, ' ');
    s = s.replace(/^ +/, '').replace(/ +$/, '');
    max = max || MAX_STR;
    if (s.length > max) {
      s = s.substring(0, max);
      var c = s.charCodeAt(s.length - 1);
      if (c >= 0xd800 && c <= 0xdbff) s = s.substring(0, s.length - 1);
      s = s.replace(/ +$/, '');
    }
    return s;
  }
  var ENT = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', eacute: '\u00e9', egrave: '\u00e8', agrave: '\u00e0', ccedil: '\u00e7', ecirc: '\u00ea', ocirc: '\u00f4', rsquo: '\u2019', lsquo: '\u2018', ndash: '\u2013', mdash: '\u2014', laquo: '\u00ab', raquo: '\u00bb', deg: '\u00b0' };
  /** HTML entities left in JSON-LD texts ("Caf&eacute; &amp; lait", "&#8211;"). */
  function entities(s) {
    if (!s || s.indexOf('&') === -1) return s;
    return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, function (m, e) {
      var c = e.charAt(0) === '#' ? (e.charAt(1) === 'x' || e.charAt(1) === 'X' ? parseHex(e.substring(2)) : parseDec(e.substring(1))) : -1;
      if (c >= 0) return c > 0 && c < 0x110000 && !(c >= 0xd800 && c <= 0xdfff) ? fromCode(c) : ' ';
      var v = ENT[e.toLowerCase()];
      return typeof v === 'string' ? v : m;
    });
  }
  function parseDec(s) { var n = 0; for (var i = 0; i < s.length; i++) { var d = s.charCodeAt(i) - 48; if (d < 0 || d > 9) return -1; n = n * 10 + d; } return s.length ? n : -1; }
  function parseHex(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i), d = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1;
      if (d < 0) return -1;
      n = n * 16 + d;
    }
    return s.length ? n : -1;
  }
  function fromCode(c) {
    if (c <= 0xffff) return String.fromCharCode(c);
    c -= 0x10000;
    return String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 0x3ff));
  }
  function lower(s) { return str(s).toLowerCase(); }
  function has(s, part) { return str(s).indexOf(part) !== -1; }

  // ------------------------------------------------------------------ addresses (https only)
  function hostOf(u) {
    var m = /^https?:\/\/([^\/?#]+)/i.exec(str(u));
    if (!m) return '';
    var h = m[1];
    var at = h.lastIndexOf('@');
    if (at !== -1) h = h.substring(at + 1);
    h = h.replace(/:\d*$/, '').replace(/\.$/, '').toLowerCase();
    return /^[a-z0-9.-]{1,253}$/.test(h) && h.indexOf('.') !== -1 ? h : '';
  }
  /** An https address as text, or '': no credentials, no fragment; the query is dropped when the whole is too long. */
  function okHttps(u) {
    u = str(u).replace(/[\s"'<>\\^\u0060{|}]/g, function (c) { return c === ' ' ? '%20' : ''; });
    var hash = u.indexOf('#');
    if (hash !== -1) u = u.substring(0, hash);
    var m = /^https:\/\/([^\/?#]+)(.*)$/i.exec(u);
    if (!m || m[1].indexOf('@') !== -1 || !hostOf(u)) return '';
    u = 'https://' + m[1].toLowerCase() + m[2];
    if (u.length > MAX_URL) { var q = u.indexOf('?'); if (q !== -1) u = u.substring(0, q); }
    return u.length <= MAX_URL ? u : '';
  }
  function normPath(path) {
    var parts = path.split('/'), outp = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === '.') continue;
      if (p === '..') { if (outp.length > 1) outp.length = outp.length - 1; continue; }
      add(outp, p);
    }
    var s = '';
    for (var k = 0; k < outp.length; k++) s += (k ? '/' : '') + outp[k];
    if (/\/\.\.?$/.test(path) || /\/$/.test(path)) s = s.replace(/\/?$/, '/');
    return s.charAt(0) === '/' ? s : '/' + s;
  }
  /** An address of the page (absolute, protocol-relative, root-relative or relative) made absolute against the page. */
  function absUrl(u) {
    u = clean(u, 2000);
    if (!u || u.charAt(0) === '#') return '';
    if (/^https:\/\//i.test(u)) return okHttps(u);
    if (u.charAt(0) === '/' && u.charAt(1) === '/') return okHttps('https:' + u);
    if (/^[a-z][a-z0-9+.\-]*:/i.test(u)) return '';
    var m = /^(https:\/\/[^\/?#]+)([^?#]*)/i.exec(base);
    if (!m) return '';
    var dirPath = m[2] || '/';
    if (u.charAt(0) === '/') return okHttps(m[1] + normPath(u.replace(/[?#].*$/, '')) + (u.indexOf('?') !== -1 ? u.substring(u.indexOf('?')) : ''));
    if (u.charAt(0) === '?') return okHttps(m[1] + dirPath + u);
    var q = u.search(/[?#]/), pathPart = q === -1 ? u : u.substring(0, q), rest = q === -1 ? '' : u.substring(q);
    return okHttps(m[1] + normPath(dirPath.replace(/[^\/]*$/, '') + pathPart) + rest);
  }
  /** The same product address, for de-duplication (no query but a variant or product id, no trailing slash, lower case). */
  function urlKey(u) {
    u = lower(u);
    if (!u) return '';
    var keep = /[?&](variant|id_produit|id_product|product_id|id)=([^&#]+)/.exec(u);
    u = u.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https:\/\/www\./, 'https://');
    return u + (keep ? '?' + keep[1] + '=' + keep[2] : '');
  }

  // ------------------------------------------------------------------ amounts and currencies
  var RE_TND = /(^|[^a-z\u00c0-\u024f])(tnd|dt|d\.t\.?|dinars?|tn dinars?)(?![a-z\u00c0-\u024f])|\u062f\s?\.?\s?\u062a|\u062f\u064a\u0646\u0627\u0631/i;
  var RE_OTHER = /[\u20ac$\u00a3\u00a5\u20ba\u20b9]|(^|[^a-z\u00c0-\u024f])(eur|euros?|usd|gbp|chf|cad|aud|mad|dhs?|dzd|da|sar|aed|lyd|egp|qar|kwd|xof|fcfa|cfa)(?![a-z\u00c0-\u024f])|\u062f\s?\.?\s?[\u062c\u0645\u0625\u0627]|\u0644\s?\.?\s?\u062f|\u0631\s?\.?\s?\u0633|\u062f\u0631\u0647\u0645|\u0631\u064a\u0627\u0644/i;
  var RE_PER = /^\s*(?:ttc\s*|ht\s*)?(?:\/|par|le|la|au|the|per)\s*(kg|kilo|kilogramme|g|100\s?g|l|litre|liter|lt|100\s?ml|ml|cl|pi[e\u00e8]ce|unit[e\u00e9]?|u)(?![a-z])/i;
  /** A currency code or symbol as given by the page: 'TND', 'OTHER' or '' (unknown). */
  function curCode(x) {
    var s = clean(x, 40);
    if (!s) return '';
    var u = s.toUpperCase().replace(/[\s.]/g, '');
    if (u === 'TND' || u === 'DT' || u === 'TD' || u === 'DINAR' || u === 'DINARS' || RE_TND.test(s)) return 'TND';
    return 'OTHER';
  }
  function latinDigits(s) {
    return s.replace(/[\u0660-\u0669\u06f0-\u06f9\u066b\u066c]/g, function (c) {
      var k = c.charCodeAt(0);
      if (k === 0x066b) return ',';
      if (k === 0x066c) return ' ';
      return String.fromCharCode(48 + (k >= 0x06f0 ? k - 0x06f0 : k - 0x0660));
    });
  }
  /** A number written by a shop: "1,350" and "1.350" are 1.35 (dinars and millimes), "1 350,000" is 1350, "12.000" is 12,
      "1.234.567" is 1234567; with both marks the last one is the decimal mark. null when it is not a number. */
  function toNumber(tok) {
    var s = str(tok).replace(/[\s\u00a0\u202f'\u2019]/g, '');
    if (!/^\d[\d.,]*$/.test(s)) return null;
    var dots = 0, commas = 0, last = -1, i, c;
    for (i = 0; i < s.length; i++) { c = s.charAt(i); if (c === '.') { dots++; last = i; } else if (c === ',') { commas++; last = i; } }
    var intPart = s, frac = '';
    if (dots && commas) { intPart = s.substring(0, last); frac = s.substring(last + 1); }
    else if (dots + commas === 1) { intPart = s.substring(0, last); frac = s.substring(last + 1); }
    var n = 0;
    for (i = 0; i < intPart.length; i++) { c = intPart.charCodeAt(i); if (c >= 48 && c <= 57) n = n * 10 + (c - 48); }
    var f = 0, d = 1;
    for (i = 0; i < frac.length && i < 9; i++) { c = frac.charCodeAt(i); if (c < 48 || c > 57) return null; f = f * 10 + (c - 48); d *= 10; }
    var v = n + f / d;
    return isNum(v) ? v : null;
  }
  /** A machine value ("1.45", "12", "1,450", 12.5): a number, or null. */
  function machineNumber(x) {
    if (typeof x === 'number') return isNum(x) ? x : null;
    var s = clean(x, 40).replace(/^(?:tnd|dt)\s*/i, '').replace(/\s*(?:tnd|dt)$/i, '');
    if (/^\d+(?:\.\d+)?$/.test(s)) return toNumber(s);
    if (/^\d+,\d+$/.test(s)) return toNumber(s);
    if (/^\d{1,3}(?:,\d{3})+\.\d+$/.test(s) || /^\d{1,3}(?:\.\d{3})+,\d+$/.test(s)) return toNumber(s);
    return null;
  }
  var RE_AMOUNT = /\d{1,3}(?:[ \u00a0\u202f.,'\u2019]\d{3})+(?:[.,]\d{1,3})?(?![\d])|\d+(?:[.,]\d+)?/g;
  /** The amounts written in a text, each with the currency next to it and whether it is a price per kg, per litre…:
      [{ value, cur: 'TND'|'OTHER'|'', per: ''|'kg'|'l'|'100g'|'unit'… , at }] */
  function amountsIn(text) {
    var s = latinDigits(clean(text, 400)), list = [], m, guard = 0;
    RE_AMOUNT.lastIndex = 0;
    while ((m = RE_AMOUNT.exec(s)) && guard++ < 40) {
      var tok = m[0], at = m.index, end = at + tok.length;
      var before = s.substring(at > 12 ? at - 12 : 0, at), after = s.substring(end, end + 16);
      if (/^\s?%/.test(after) || /[\d]$/.test(before)) continue;
      // "x 2", "2 pièces", sizes ("500 g", "1,5 L") and dates are not prices
      if (/^\s?(?:kg|g|gr|grs|mg|l|lt|cl|ml|x|pcs?|pi[e\u00e8]ces?)(?![a-z])/i.test(after) && !RE_TND.test(after.substring(0, 6))) continue;
      if (/^[\/.\-]\d/.test(after) || /\d[\/\-]$/.test(before)) continue;
      var v = toNumber(tok);
      if (v === null) continue;
      var cur = '', near = after.substring(0, 9), prev = before.substring(before.length - 6);
      if (RE_TND.test(near) || RE_TND.test(prev)) cur = 'TND';
      else if (RE_OTHER.test(near) || RE_OTHER.test(prev)) cur = 'OTHER';
      var afterCur = after.replace(/^\s*(?:tnd|dt|d\.t\.?|dinars?|\u062f\s?\.?\s?\u062a)\.?/i, '');
      var pm = RE_PER.exec(afterCur), per = '';
      if (pm) {
        var u = lower(pm[1]).replace(/\s/g, '');
        per = /^(kg|kilo|kilogramme)$/.test(u) ? 'kg' : /^(l|litre|liter|lt)$/.test(u) ? 'l' : u === '100g' ? '100g' : u === '100ml' ? '100ml' : u === 'g' ? 'g' : u === 'ml' ? 'ml' : u === 'cl' ? 'cl' : 'unit';
      }
      add(list, { value: v, cur: cur, per: per, at: at });
    }
    return list;
  }
  /** The price written in a price element's text: the first amount in dinars (or the first amount when no currency is
      written), not a price per kg unless the whole text is one. { value, cur, per } or null. */
  function moneyIn(text) {
    var list = amountsIn(text), i, first = null;
    for (i = 0; i < list.length; i++) if (list[i].cur === 'TND' && !list[i].per) return list[i];
    for (i = 0; i < list.length; i++) if (list[i].cur === 'TND') return list[i];
    for (i = 0; i < list.length; i++) if (list[i].cur === 'OTHER') return list[i];
    for (i = 0; i < list.length; i++) if (!list[i].per && list[i].value > 0) { first = list[i]; break; }
    return first;
  }
  function okPrice(v) { return isNum(v) && v > 0 && v < 100000 ? round3(v) : null; }
  function abs(x) { return x < 0 ? -x : x; }
  function same(a, b) { return isNum(a) && isNum(b) && abs(a - b) < 0.0005; }
  function lookup(map, key) { var v = map[key]; return typeof v === 'string' ? v : ''; }
  function inList(list, x) { for (var i = 0; i < list.length; i++) if (list[i] === x) return true; return false; }
  /** A GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) with a valid check digit, as digits, or ''. */
  function gtinOf(x) {
    var d = clean(x, 40).replace(/\D/g, '');
    if (!/^(\d{8}|\d{12,14})$/.test(d) || /^0+$/.test(d)) return '';
    var sum = 0, n = d.length;
    for (var i = 0; i < n - 1; i++) { var v = d.charCodeAt(n - 2 - i) - 48; sum += i % 2 === 0 ? v * 3 : v; }
    return (10 - (sum % 10)) % 10 === d.charCodeAt(n - 1) - 48 ? d : '';
  }
  var RE_SIZE = /(\d+\s?[x\u00d7*]\s?)?\d+(?:[.,]\d+)?\s?(?:kgs?|kilos?|grs?|grammes?|g|mg|litres?|liters?|ltr|lt|l|cl|ml)(?![a-z\u00c0-\u024f])|\d+\s?(?:pi[e\u00e8]ces?|pcs?|unit[e\u00e9]s?|sachets?|rouleaux|capsules?|dosettes?|lavages?|doses?|portions?|tranches?|oeufs?)(?![a-z\u00c0-\u024f])|\d+(?:[.,]\d+)?\s?(?:\u0643\u063a|\u0643\u0644\u063a|\u063a\u0631\u0627\u0645|\u063a|\u0644\u062a\u0631|\u0645\u0644)/i;
  /** The pack size written in a text ("450GR", "6 x 1L", "1,5 L", "24 pièces"), as written, or ''. */
  function sizeIn(t) {
    var m = RE_SIZE.exec(latinDigits(clean(t, 400)));
    return m ? clean(m[0], 40) : '';
  }

  // ------------------------------------------------------------------ a small, lenient JSON reader (for JSON-LD)
  function JObj() { this.k = []; this.v = []; }
  function JArr() { this.a = []; }
  function readJson(src) {
    var s = src, i = 0, n = s.length, nodes = 0;
    function fail() { throw new Error('json'); }
    function ws() {
      while (i < n) {
        var c = s.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xa0 || c === 0xfeff || c === 0x2028 || c === 0x2029) { i++; continue; }
        if (c === 47 && s.charCodeAt(i + 1) === 47) { while (i < n && s.charCodeAt(i) !== 10) i++; continue; }
        if (c === 47 && s.charCodeAt(i + 1) === 42) { var e = s.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; continue; }
        break;
      }
    }
    function string(q) {
      var res = '', st = ++i;
      while (i < n) {
        var c = s.charAt(i);
        if (c === q) { res += s.substring(st, i); i++; return res; }
        if (c === '\\') {
          res += s.substring(st, i);
          var e = s.charAt(i + 1);
          if (e === 'u') { var h = parseHex(s.substring(i + 2, i + 6)); res += h >= 0 ? String.fromCharCode(h) : ''; i += 6; }
          else { res += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e === 'b' || e === 'f' ? ' ' : e; i += 2; }
          st = i;
          continue;
        }
        i++;
      }
      return fail();
    }
    function number() {
      var neg = false, v = 0, f = 0, d = 1, digits = 0, c;
      if (s.charAt(i) === '-') { neg = true; i++; } else if (s.charAt(i) === '+') i++;
      while (i < n && (c = s.charCodeAt(i)) >= 48 && c <= 57) { v = v * 10 + (c - 48); i++; digits++; }
      if (s.charAt(i) === '.') {
        i++;
        while (i < n && (c = s.charCodeAt(i)) >= 48 && c <= 57) { if (d < 1e12) { f = f * 10 + (c - 48); d *= 10; } i++; digits++; }
      }
      if (!digits) fail();
      var r = v + f / d;
      if (s.charAt(i) === 'e' || s.charAt(i) === 'E') {
        i++;
        var en = false, e = 0;
        if (s.charAt(i) === '-') { en = true; i++; } else if (s.charAt(i) === '+') i++;
        while (i < n && (c = s.charCodeAt(i)) >= 48 && c <= 57) { if (e < 400) e = e * 10 + (c - 48); i++; }
        for (var k = 0; k < e; k++) r = en ? r / 10 : r * 10;
      }
      return neg ? -r : r;
    }
    function value(depth) {
      if (++nodes > MAX_JSON_NODES || depth > 40) fail();
      ws();
      var c = s.charAt(i), st, key, o, a;
      if (c === '{') {
        o = new JObj(); i++;
        for (;;) {
          ws(); c = s.charAt(i);
          if (c === '}') { i++; return o; }
          if (c === ',') { i++; continue; }
          if (c === '"' || c === "'") key = string(c);
          else { st = i; while (i < n && /[A-Za-z0-9_$@\-]/.test(s.charAt(i))) i++; if (i === st) fail(); key = s.substring(st, i); }
          ws();
          if (s.charAt(i) !== ':') fail();
          i++;
          add(o.k, key); add(o.v, value(depth + 1));
          ws(); c = s.charAt(i);
          if (c === ',') { i++; continue; }
          if (c === '}') { i++; return o; }
          fail();
        }
      }
      if (c === '[') {
        a = new JArr(); i++;
        for (;;) {
          ws(); c = s.charAt(i);
          if (c === ']') { i++; return a; }
          if (c === ',') { i++; continue; }
          add(a.a, value(depth + 1));
          ws(); c = s.charAt(i);
          if (c === ',') { i++; continue; }
          if (c === ']') { i++; return a; }
          fail();
        }
      }
      if (c === '"' || c === "'") return string(c);
      if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) return number();
      if (s.substring(i, i + 4) === 'true') { i += 4; return true; }
      if (s.substring(i, i + 5) === 'false') { i += 5; return false; }
      if (s.substring(i, i + 4) === 'null') { i += 4; return null; }
      if (s.substring(i, i + 9) === 'undefined') { i += 9; return null; }
      return fail();
    }
    s = s.replace(/^\s*(?:<!--|\/\/\s*<!\[CDATA\[|<!\[CDATA\[)/, '').replace(/(?:-->|\/\/\s*\]\]>|\]\]>)\s*$/, '');
    n = s.length;
    var first = value(0), list = null;
    // several values in one script ("{…}{…}" or "{…},{…}"): all of them
    for (var g = 0; g < 20; g++) {
      ws();
      if (s.charAt(i) === ',' || s.charAt(i) === ';') { i++; ws(); }
      var c0 = s.charAt(i);
      if (c0 !== '{' && c0 !== '[') break;
      try { var more = value(0); } catch (e) { break; }
      if (!list) { list = new JArr(); add(list.a, first); }
      add(list.a, more);
    }
    return list || first;
  }
  function jget(o, key) {
    if (!(o instanceof JObj)) return undefined;
    for (var i = 0; i < o.k.length; i++) if (o.k[i] === key) return o.v[i];
    return undefined;
  }
  /** A schema.org property by its name, also written "schema:name" or "https://schema.org/name". */
  function jprop(o, key) {
    if (!(o instanceof JObj)) return undefined;
    for (var i = 0; i < o.k.length; i++) {
      var k = o.k[i];
      if (k === key || k === 'schema:' + key || k === 'http://schema.org/' + key || k === 'https://schema.org/' + key) return o.v[i];
    }
    return undefined;
  }
  function jlist(x) { if (x === undefined || x === null) return []; if (x instanceof JArr) return x.a; return [x]; }
  function jfirst(x) { var l = jlist(x); return l.length ? l[0] : undefined; }
  /** A text value: a string, a number, { "@value": … } or { name: … }, or the first of a list. */
  function jtext(x) {
    for (var d = 0; d < 5; d++) {
      if (typeof x === 'string') return entities(x);
      if (typeof x === 'number') return str(x);
      if (x instanceof JArr) { x = x.a.length ? x.a[0] : null; continue; }
      if (x instanceof JObj) { var v = jget(x, '@value'); if (v === undefined) v = jprop(x, 'name'); x = v; continue; }
      return '';
    }
    return '';
  }
  function isType(o, names) {
    var t = jlist(jget(o, '@type'));
    for (var i = 0; i < t.length; i++) {
      var s = lower(t[i]).replace(/^.*[\/:#]/, '');
      if (s && names.indexOf('|' + s + '|') !== -1) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ 1. schema.org JSON-LD
  var LD_PRODUCT = '|product|productmodel|individualproduct|someproducts|';
  var LD_KEYS = ['@graph', 'mainEntity', 'mainEntityOfPage', 'about', 'hasPart', 'itemListElement', 'makesOffer', 'offers', 'hasOfferCatalog'];
  var ldCur = '';
  function ldWalk(x, depth, found, listed) {
    if (depth > 14 || found.length >= MAX_LD_PRODUCTS) return;
    var i, l;
    if (x instanceof JArr) { for (i = 0; i < x.a.length && i < 3000; i++) ldWalk(x.a[i], depth + 1, found, listed); return; }
    if (!(x instanceof JObj)) return;
    if (isType(x, LD_PRODUCT)) { add(found, { node: x, group: null, offer: null, listed: listed }); return; }
    if (isType(x, '|productgroup|')) {
      l = jlist(jprop(x, 'hasVariant'));
      var nv = 0;
      for (i = 0; i < l.length && i < 300; i++) if (l[i] instanceof JObj) { add(found, { node: l[i], group: x, offer: null, listed: listed }); nv++; }
      if (!nv) add(found, { node: x, group: null, offer: null, listed: listed });
      return;
    }
    if (isType(x, '|offer|aggregateoffer|')) {
      var io = jprop(x, 'itemOffered');
      if (io instanceof JObj) add(found, { node: io, group: null, offer: x, listed: listed });
      return;
    }
    if (isType(x, '|itemlist|offercatalog|')) {
      l = jlist(jprop(x, 'itemListElement'));
      for (i = 0; i < l.length && i < 3000; i++) {
        var el = l[i];
        if (el instanceof JObj && isType(el, '|listitem|')) { var it = jprop(el, 'item'); if (it instanceof JObj) ldWalk(it, depth + 1, found, true); }
        else ldWalk(el, depth + 1, found, true);
      }
      return;
    }
    for (i = 0; i < LD_KEYS.length; i++) { var v = jprop(x, LD_KEYS[i]); if (v !== undefined) ldWalk(v, depth + 1, found, listed || LD_KEYS[i] === 'itemListElement'); }
  }
  /** An Offer's price: { price, cur, old, url, sku, gtin } or null. A range (lowPrice ≠ highPrice) is not a price. */
  function offerPrice(o) {
    var cur = curCode(jtext(jprop(o, 'priceCurrency')));
    var price = machineNumber(jtext(jprop(o, 'price'))), old = null;
    var specs = jlist(jprop(o, 'priceSpecification'));
    for (var i = 0; i < specs.length && i < 10; i++) {
      var sp = specs[i];
      if (!(sp instanceof JObj)) continue;
      var sv = machineNumber(jtext(jprop(sp, 'price'))), st = lower(jtext(jprop(sp, 'priceType'))), sc = curCode(jtext(jprop(sp, 'priceCurrency')));
      if (sv === null) continue;
      if (/strikethrough|listprice|msrp|srp|regular/.test(st)) { if (old === null) old = sv; }
      else if (price === null && !/minimum|maximum|invoice|installment/.test(st)) price = sv;
      if (!cur && sc) cur = sc;
    }
    if (price === null && isType(o, '|aggregateoffer|')) {
      var lo = machineNumber(jtext(jprop(o, 'lowPrice'))), hi = machineNumber(jtext(jprop(o, 'highPrice')));
      if (lo !== null && (hi === null || same(lo, hi))) price = lo;
    }
    price = okPrice(price);
    if (price === null) return null;
    old = okPrice(old);
    if (cur) ldCur = ldCur || cur;
    return { price: price, cur: cur, old: old, url: absUrl(jtext(jprop(o, 'url'))), sku: clean(jtext(jprop(o, 'sku')), 80), gtin: gtinOf(jtext(jprop(o, 'gtin13')) || jtext(jprop(o, 'gtin'))) };
  }
  /** The offer the page shows: the variant in the address (Shopify "?variant="), else the one at the visible price, else
      the first in dinars. */
  function pickOffer(offers, hint) {
    var vm = /[?&]variant=(\d+)/.exec(pageHref), list = [], i, p, other = null;
    for (i = 0; i < offers.length && i < 300; i++) {
      p = offerPrice(offers[i]);
      if (!p) continue;
      if (p.cur === 'OTHER') { other = other || p; continue; }
      add(list, p);
    }
    if (!list.length) return other;
    if (vm) for (i = 0; i < list.length; i++) if (list[i].url && list[i].url.indexOf('variant=' + vm[1]) !== -1) return list[i];
    if (hint) for (i = 0; i < list.length; i++) if (same(list[i].price, hint)) return list[i];
    return list[0];
  }
  function ldImage(x) {
    var f = jfirst(x);
    if (f instanceof JObj) f = jprop(f, 'url') || jprop(f, 'contentUrl');
    return absUrl(jtext(f));
  }
  var UNIT_CODES = { GRM: 'g', KGM: 'kg', LTR: 'l', MLT: 'ml', CLT: 'cl' };
  function ldSize(p) {
    var keys = ['size', 'weight', 'netWeight', 'netContent', 'volume'];
    for (var i = 0; i < keys.length; i++) {
      var x = jfirst(jprop(p, keys[i]));
      if (x === undefined || x === null) continue;
      var t = '';
      if (x instanceof JObj && jprop(x, 'value') !== undefined) t = jtext(jprop(x, 'value')) + ' ' + (jtext(jprop(x, 'unitText')) || lookup(UNIT_CODES, jtext(jprop(x, 'unitCode')).toUpperCase()));
      else t = jtext(x);
      var s = sizeIn(t);
      if (s) return s;
    }
    var props = jlist(jprop(p, 'additionalProperty'));
    for (var k = 0; k < props.length && k < 30; k++) {
      var nm = lower(jtext(jprop(props[k], 'name')));
      if (/poids|weight|contenance|volume|taille|size|format|conditionnement|\u0627\u0644\u0648\u0632\u0646/.test(nm)) { var s2 = sizeIn(jtext(jprop(props[k], 'value')) + ' ' + jtext(jprop(props[k], 'unitText'))); if (s2) return s2; }
    }
    return '';
  }
  /** One product of the JSON-LD with its price, or null. */
  function ldItem(f, hint) {
    var p = f.node, g = f.group, i;
    var name = clean(jtext(jprop(p, 'name')), MAX_NAME) || (g ? clean(jtext(jprop(g, 'name')), MAX_NAME) : '');
    if (!name) return null;
    var offers = [], l;
    if (f.offer) add(offers, f.offer);
    l = jlist(jprop(p, 'offers'));
    if (!l.length && g) l = jlist(jprop(g, 'offers'));
    for (i = 0; i < l.length && i < 300; i++) {
      var o = l[i];
      if (!(o instanceof JObj)) continue;
      add(offers, o);
      if (isType(o, '|aggregateoffer|')) { var sub = jlist(jprop(o, 'offers')); for (var k = 0; k < sub.length && k < 300; k++) if (sub[k] instanceof JObj) add(offers, sub[k]); }
    }
    if (!offers.length && jprop(p, 'price') !== undefined) add(offers, p);
    var op = pickOffer(offers, hint);
    if (!op) return null;
    var brand = jprop(p, 'brand');
    if (brand === undefined && g) brand = jprop(g, 'brand');
    if (brand === undefined) brand = jprop(p, 'manufacturer');
    var url = op.url || absUrl(jtext(jprop(p, 'url')));
    if (!url) { var id = jtext(jget(p, '@id')); if (/^https:\/\//i.test(id)) url = absUrl(id); }
    return {
      name: name, price: op.price, cur: op.cur, old: op.old, size: ldSize(p) || (g ? ldSize(g) : ''), brand: clean(jtext(brand), 80),
      gtin: gtinOf(jtext(jprop(p, 'gtin13'))) || gtinOf(jtext(jprop(p, 'gtin'))) || gtinOf(jtext(jprop(p, 'gtin14'))) || gtinOf(jtext(jprop(p, 'gtin12'))) || gtinOf(jtext(jprop(p, 'gtin8'))) || op.gtin,
      sku: clean(jtext(jprop(p, 'sku')), 80) || op.sku || clean(jtext(jprop(p, 'mpn')), 80),
      image: ldImage(jprop(p, 'image')) || (g ? ldImage(jprop(g, 'image')) : ''), url: url, per: '', listed: f.listed, method: 'jsonld'
    };
  }
  /** The products of every JSON-LD script of the page: [{ node, group, offer, listed }]. */
  function ldFound() {
    var found = [], scripts = qsa(doc, 'script[type="application/ld+json"], script[type="application/json+ld"]'), chars = 0;
    for (var i = 0; i < scripts.length && i < MAX_SCRIPTS; i++) {
      var t = '';
      try { t = str(scripts[i].textContent); } catch (e) { t = ''; }
      if (!t || chars + t.length > MAX_JSON_CHARS) continue;
      chars += t.length;
      try { ldWalk(readJson(t), 0, found, false); } catch (e2) { /* not JSON: the next script */ }
    }
    return found;
  }
  // ------------------------------------------------------------------ reading the page (never writing to it)
  function qsa(root, sel) { try { return (root || doc).querySelectorAll(sel) || []; } catch (e) { return []; } }
  function qs(root, sel) { try { return (root || doc).querySelector(sel); } catch (e) { return null; } }
  function attr(el, name) { try { return str(el.getAttribute(name)); } catch (e) { return ''; } }
  function hasAttr(el, name) { try { return !!el.hasAttribute(name); } catch (e) { return false; } }
  function text(el, max) { try { return clean(el.textContent, max || MAX_STR); } catch (e) { return ''; } }
  function tagOf(el) { try { return str(el.tagName).toUpperCase(); } catch (e) { return ''; } }
  function parentEl(el) { try { var p = el.parentNode; return p && p.nodeType === 1 ? p : null; } catch (e) { return null; } }
  function within(outer, el) { try { return outer === el || !!(outer.compareDocumentPosition(el) & 16); } catch (e) { return false; } }
  function after(a, b) { try { return !!(a.compareDocumentPosition(b) & 4); } catch (e) { return false; } }
  function matches(el, sel) {
    try { return el.matches ? !!el.matches(sel) : el.webkitMatchesSelector ? !!el.webkitMatchesSelector(sel) : false; } catch (e) { return false; }
  }
  function tokens(el) { return ' ' + lower(attr(el, 'class')).replace(/\s+/g, ' ') + ' '; }
  var HIDDEN_CLASS = / (d-none|hidden|hide|is-hidden|visually-hidden|sr-only|screen-reader-text|invisible) /;
  /** Shown to the person: not hidden by an attribute, a class or the page's styles (when the page is laid out). */
  function shown(el) {
    try {
      var e = el, d = 0;
      while (e && d++ < 40) {
        if (hasAttr(e, 'hidden') || HIDDEN_CLASS.test(tokens(e)) || /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attr(e, 'style'))) return false;
        e = parentEl(e);
      }
      if (layout) {
        if (el.getClientRects().length === 0) return false;
        var cs = win && win.getComputedStyle ? win.getComputedStyle(el) : null;
        if (cs && cs.visibility === 'hidden') return false;
      }
      return true;
    } catch (x) { return true; }
  }
  var RE_CHROME = / (cart|minicart|mini-cart|blockcart|cart-preview|cart-drawer|cart-dropdown|shopping-cart|panier|menu|mobile-menu|megamenu|mega-menu|navbar|navigation|breadcrumb|breadcrumbs|related|related-products|upsell|upsells|up-sells|cross-sells|crosssell|crossselling|product-accessories|accessories|product-recommendations|recommendations|recently-viewed|viewed-products|newsletter|cookie|cookies|site-header|site-footer|header|footer) /;
  /** Inside the page's header, menus, footer, cart, breadcrumbs, or a block of other products (related, upsells…). */
  function badContext(el) {
    var e = parentEl(el), d = 0, main = false;
    while (e && d++ < 60) {
      var t = tagOf(e);
      if (t === 'MAIN' || t === 'ARTICLE') main = true;
      if (t === 'NAV' || t === 'ASIDE' || t === 'DIALOG') return true;
      if ((t === 'HEADER' || t === 'FOOTER') && !main) return true;
      if (RE_CHROME.test(tokens(e)) || RE_CHROME.test(' ' + lower(attr(e, 'id')) + ' ')) return true;
      if (t === 'BODY') break;
      e = parentEl(e);
    }
    return false;
  }
  /** Struck through: an old price ("was …"). */
  function struck(el) {
    var e = el;
    for (var d = 0; e && d < 4; d++) {
      var t = tagOf(e);
      if (t === 'S' || t === 'DEL' || t === 'STRIKE') return true;
      if (d < 3 && / (old-price|regular-price|price-old|price--compare|compare-price|compare-at-price|was-price|price-was|price-before|crossed|strike|barre|ancien-prix|oe_default_price) /.test(tokens(e))) return true;
      e = parentEl(e);
    }
    try {
      var cs = layout && win && win.getComputedStyle ? win.getComputedStyle(el) : null;
      if (cs && /line-through/.test(str(cs.textDecorationLine) + ' ' + str(cs.textDecoration))) return true;
    } catch (x) { /* no style */ }
    return false;
  }
  /** The first element of `sels` (in that order) under `root` for which `ok(el)` is true. */
  function firstEl(root, sels, ok) {
    for (var i = 0; i < sels.length; i++) {
      var l = qsa(root, sels[i]);
      for (var k = 0; k < l.length && k < 60; k++) if (!ok || ok(l[k])) return l[k];
    }
    return null;
  }
  function metaContent(names) {
    for (var i = 0; i < names.length; i++) {
      var el = qs(doc, 'meta[property="' + names[i] + '"], meta[name="' + names[i] + '"]');
      var c = el ? clean(attr(el, 'content')) : '';
      if (c) return c;
    }
    return '';
  }
  function imgSrc(img) {
    if (!img) return '';
    var keys = ['data-full-size-image-url', 'data-zoom-image', 'data-large_image', 'data-src', 'data-lazy-src', 'data-original', 'content', 'src'];
    for (var i = 0; i < keys.length; i++) { var u = absUrl(attr(img, keys[i])); if (u) return u; }
    var ss = attr(img, 'srcset') || attr(img, 'data-srcset');
    return ss ? absUrl(ss.replace(/^\s+/, '').split(/[\s,]+/)[0]) : '';
  }
  /** An amount shown by an element: its machine value (content, data-price-amount) or its text, with the currency
      written next to it. { value, cur, per } or null. */
  function elAmount(el) {
    var t = text(el, 200), m = t ? moneyIn(t) : null;
    var c = attr(el, 'content') || attr(el, 'data-price-amount');
    var v = c ? machineNumber(c) : null;
    if (v !== null) return { value: v, cur: m ? m.cur : '', per: m ? m.per : '' };
    return m;
  }
  /** The first price of `sels` under `root`: shown, not struck through (unless o.old), not a price per 100 g; above o.min
      when given; never o.not (nor inside it), never where o.skip(el) says so. */
  function firstAmount(root, sels, o) {
    var res = null;
    o = o || {};
    firstEl(root, sels, function (el) {
      if (o.not && (within(el, o.not) || within(o.not, el))) return false;
      if ((o.skip && o.skip(el)) || !shown(el) || (!o.old && struck(el))) return false;
      var a = elAmount(el);
      if (!a || !(a.value > 0) || /^(100g|100ml|g|ml|cl)$/.test(a.per)) return false;
      if (o.min !== undefined && !(a.value > o.min + 0.0005)) return false;
      a.el = el;
      res = a;
      return true;
    });
    return res;
  }
  function firstText(root, sels, max) {
    var el = firstEl(root, sels, function (e) { return text(e, 4).length > 0; });
    return el ? text(el, max || MAX_STR) : '';
  }
  /** A name the page shows cut short ("Poudre instantanée cho..."), in full: the title of its element or of its link, or
      the alt of the product's picture, when one of them starts the same way. */
  function fullName(name, el, box) {
    if (!/(\.\.\.|…)$/.test(name)) return name;
    var start = lower(clean(name.replace(/\s*(\.\.\.|…)$/, ''))), cands = [];
    if (el) {
      add(cands, attr(el, 'title'));
      var a = tagOf(el) === 'A' ? null : qs(el, 'a[title]');
      if (a) add(cands, attr(a, 'title'));
    }
    var im = box ? qs(box, 'img[alt]') : null;
    if (im) { add(cands, attr(im, 'alt')); add(cands, attr(im, 'title')); }
    for (var i = 0; i < cands.length; i++) {
      var c = clean(cands[i], MAX_NAME);
      if (start.length >= 3 && c.length > start.length && lower(c).substring(0, start.length) === start) return c;
    }
    return name;
  }

  // ------------------------------------------------------------------ 2. microdata
  var RE_MD_PRODUCT = /schema\.org\/(Product|IndividualProduct|ProductModel|ProductGroup|SomeProducts)(?![A-Za-z])/i;
  var RE_MD_OFFER = /schema\.org\/(Offer|AggregateOffer)(?![A-Za-z])/i;
  function scopeOf(el) {
    var p = parentEl(el), d = 0;
    while (p && d++ < 80) { if (hasAttr(p, 'itemscope')) return p; p = parentEl(p); }
    return null;
  }
  /** The properties of an item (its own, not those of the items inside it): { '~name': [elements] }. */
  function mdProps(scope) {
    var props = {}, l = qsa(scope, '[itemprop]');
    for (var i = 0; i < l.length && i < 800; i++) {
      if (scopeOf(l[i]) !== scope) continue;
      var names = lower(attr(l[i], 'itemprop')).replace(/^.*\//, '').split(/\s+/);
      for (var k = 0; k < names.length && k < 6; k++) {
        if (!names[k]) continue;
        var key = '~' + names[k].replace(/^.*[\/:]/, '');
        if (!(props[key] instanceof JArr)) props[key] = new JArr();
        add(props[key].a, l[i]);
      }
    }
    return props;
  }
  function mdEls(props, name) { var x = props['~' + name]; return x instanceof JArr ? x.a : []; }
  function mdText(el, max) { var c = attr(el, 'content'); return clean(c || text(el, max || MAX_STR), max || MAX_STR); }
  function mdUrl(el) {
    var t = tagOf(el);
    if (t === 'IMG' || t === 'SOURCE') return imgSrc(el);
    return absUrl(attr(el, 'content') || attr(el, 'href') || attr(el, 'src') || (t === 'META' ? '' : text(el, 400)));
  }
  function mdFirst(props, names, fn) {
    for (var i = 0; i < names.length; i++) {
      var l = mdEls(props, names[i]);
      for (var k = 0; k < l.length && k < 10; k++) { var v = fn(l[k]); if (v) return v; }
    }
    return '';
  }
  function mdPrice(props) {
    var l = mdEls(props, 'price'), cur = '';
    var ce = mdEls(props, 'pricecurrency');
    if (ce.length) cur = curCode(mdText(ce[0], 20));
    for (var i = 0; i < l.length && i < 10; i++) {
      var a = elAmount(l[i]);
      if (a && a.value > 0) return { value: a.value, cur: cur || a.cur, per: a.per };
    }
    l = mdEls(props, 'lowprice');
    if (l.length) { var b = elAmount(l[0]); if (b && b.value > 0 && !mdEls(props, 'highprice').length) return { value: b.value, cur: cur || b.cur, per: b.per }; }
    return null;
  }
  /** One product of the microdata with its price, or null. */
  function mdItem(scope) {
    var props = mdProps(scope);
    var name = mdFirst(props, ['name'], function (el) { return mdText(el, MAX_NAME); });
    if (!name) return null;
    var price = null, offers = mdEls(props, 'offers');
    for (var i = 0; i < offers.length && i < 30 && !price; i++) {
      if (!hasAttr(offers[i], 'itemscope')) continue;
      var op = mdProps(offers[i]);
      price = mdPrice(op);
      if (!price) { var sub = mdEls(op, 'offers'); for (var k = 0; k < sub.length && k < 30 && !price; k++) if (hasAttr(sub[k], 'itemscope')) price = mdPrice(mdProps(sub[k])); }
    }
    if (!price) price = mdPrice(props);
    if (!price) return null;
    var brand = mdFirst(props, ['brand', 'manufacturer'], function (el) {
      if (hasAttr(el, 'itemscope')) { var bp = mdProps(el); return mdFirst(bp, ['name'], function (e2) { return mdText(e2, 80); }); }
      return mdText(el, 80);
    });
    var desc = mdFirst(props, ['description'], function (el) { var t = mdText(el, 400); return t.length <= 300 ? t : ''; });
    var nameEl = mdEls(props, 'name')[0];
    name = fullName(name, nameEl, scope);
    var link = nameEl ? (tagOf(nameEl) === 'A' ? nameEl : qs(nameEl, 'a[href]')) : null;
    return {
      name: name, price: price.value, cur: price.cur, per: price.per, old: null,
      size: mdFirst(props, ['size', 'weight'], function (el) { return sizeIn(mdText(el, 60)); }) || sizeIn(desc),
      brand: brand, gtin: mdFirst(props, ['gtin13', 'gtin', 'gtin14', 'gtin12', 'gtin8'], function (el) { return gtinOf(mdText(el, 40)); }),
      sku: mdFirst(props, ['sku', 'mpn'], function (el) { return mdText(el, 80); }),
      image: mdFirst(props, ['image'], mdUrl), url: mdFirst(props, ['url'], mdUrl) || (link ? absUrl(attr(link, 'href')) : ''),
      scope: scope, method: 'microdata'
    };
  }
  /** The microdata products of the page: [{ item, scope, top }] (top: not inside another product). */
  function mdFound() {
    var res = [], l = qsa(doc, '[itemscope][itemtype]');
    for (var i = 0; i < l.length && res.length < MAX_SCOPES; i++) {
      if (!RE_MD_PRODUCT.test(attr(l[i], 'itemtype'))) continue;
      if (hasAttr(l[i], 'itemprop') && /(^|\s)(isrelatedto|issimilarto|isaccessoryorsparepartfor|isconsumablefor|hasvariant)(\s|$)/i.test(attr(l[i], 'itemprop'))) continue;
      var top = true, p = scopeOf(l[i]), d = 0;
      while (p && d++ < 20) { if (RE_MD_PRODUCT.test(attr(p, 'itemtype'))) { top = false; break; } p = scopeOf(p); }
      add(res, { scope: l[i], top: top });
    }
    return res;
  }

  // ------------------------------------------------------------------ 3. price meta tags (Open Graph, Facebook catalogue)
  function metaItem(h1) {
    var regular = machineNumber(metaContent(['product:price:amount', 'og:price:amount']));
    var sale = machineNumber(metaContent(['product:sale_price:amount']));
    var price = sale !== null && regular !== null && sale < regular ? sale : regular !== null ? regular : sale;
    if (!(price > 0)) return null;
    var old = sale !== null && regular !== null && sale < regular ? regular : machineNumber(metaContent(['product:original_price:amount']));
    var name = (h1 ? text(h1, MAX_NAME) : '') || clean(metaContent(['og:title']), MAX_NAME);
    if (!name) return null;
    return {
      name: name, price: price, cur: curCode(metaContent(['product:price:currency', 'og:price:currency', 'product:sale_price:currency'])), old: old,
      size: '', brand: clean(metaContent(['product:brand', 'og:brand']), 80), gtin: gtinOf(metaContent(['product:ean', 'product:gtin', 'product:upc'])),
      sku: clean(metaContent(['product:retailer_item_id', 'product:sku']), 80), image: absUrl(metaContent(['og:image:secure_url', 'og:image'])), url: '', per: '', method: 'meta'
    };
  }
  // ------------------------------------------------------------------ 4. common shop platforms
  var PLATFORMS = {
    shopify: {
      sig: ['link[href*="cdn.shopify.com"]', 'script[src*="cdn.shopify.com"]', 'meta[name="shopify-digital-wallet"]', 'meta[name="shopify-checkout-api-token"]', '[id^="shopify-section"]'],
      name: ['h1.product__title', '.product__title h1', 'h1.product-single__title', 'h1.product-title', '.product-meta__title', 'h1'],
      price: ['.price--on-sale .price-item--sale', '.price__sale .price-item--sale', '[data-sale-price]', '.price__regular .price-item--regular', '[data-product-price]', '.product-single__price', '.product__price', '[data-price]', '.price-item--regular', '.price .money', '.product-price', '.money'],
      old: ['.price--on-sale s.price-item', 's.price-item--regular', '[data-compare-price]', '[data-compare-at-price]', '.product__price--compare', '.product-single__price--compare', '.compare-at-price', '.price--compare', '.price-compare', 's .money', 'del .money'],
      size: [], brand: ['.product__vendor', '.product-single__vendor', '.product-meta__vendor'], sku: ['.product-single__sku', '.product__sku', '.variant-sku'],
      cards: ['.card-wrapper', '.product-card', '.grid-product', '.product-item', '.grid-view-item', '.product-grid-item', '.productitem', '.product-block'],
      cardName: ['.card__heading a', '.card__heading', '.product-card__title', '.grid-product__title', '.product-item__title', '.grid-view-item__title', '.productitem--title', '.product-block__title', 'h3', 'h2', 'a[href*="/products/"]'],
      cardPrice: ['.price-item--sale', '.price__regular .price-item--regular', '.price-item--regular', '[data-price]', '.sale', '.price .money', '.money', '.price'],
      cardOld: ['s.price-item', '[data-compare-price]', '.compare-at-price', 's .money', 's', 'del'],
      cardSize: [], cardBrand: ['.card__vendor', '.product-card__vendor', '.grid-product__vendor', '.product-item__vendor'], anchors: 'a[href*="/products/"]'
    },
    prestashop: {
      sig: ['meta[name="generator"][content*="restaShop"]', '.js-product-miniature', '.product-miniature', '#add-to-cart-or-refresh', '.product-prices .current-price', '#our_price_display', '.ajax_block_product'],
      name: ['h1[itemprop="name"]', 'h1.product-title', 'h1.h1', '.product-information h1', '#pb-center-column h1', 'h1'],
      price: ['.product-prices .current-price [itemprop="price"]', '.product-prices .current-price-value', '.product-prices .current-price .price', '.current-price [itemprop="price"]', '.current-price span', '#our_price_display', '.our_price_display', '.product-prices .price'],
      old: ['.product-prices .regular-price', '.product-discount .regular-price', '#old_price_display', '.old-price'],
      size: ['[id^="product-description-short"]', '.product-description-short', '#short_description_content', '.product-short-description'],
      brand: ['.product-manufacturer a', '.product-manufacturer', '[class*="manufacturer"] a', '#product_manufacturer'], sku: ['.product-reference span', '[itemprop="sku"]'],
      cards: ['.js-product-miniature', '.product-miniature', '.ajax_block_product'],
      cardName: ['.product-title a', '.product-title', '.product-name', 'h2 a', 'h3 a', '[itemprop="name"]', 'h2', 'h3', 'h5'],
      cardPrice: ['[itemprop="price"]', '.product-price-and-shipping .price', '.content_price .price', '.price', '.product-price'],
      cardOld: ['.regular-price', '.old-price'],
      cardSize: ['[itemprop="description"]', '.product-description-short', '.product-desc'], cardBrand: ['.product-manufacturer', '[class*="manufacturer"]']
    },
    woocommerce: {
      sig: ['meta[name="generator"][content*="WooCommerce"]', 'body.woocommerce', 'body.woocommerce-page', '.woocommerce-Price-amount', '.wc-block-grid__product'],
      name: ['h1.product_title', '.product_title', 'h1'],
      price: ['.summary .price ins .amount', '.woocommerce-variation-price .price ins .amount', '.woocommerce-variation-price .price .amount', '.summary .price .woocommerce-Price-amount', 'p.price ins .woocommerce-Price-amount', 'p.price .woocommerce-Price-amount', '.price .woocommerce-Price-amount'],
      old: ['.summary .price del .amount', 'p.price del .woocommerce-Price-amount', '.price del .amount'],
      size: ['.woocommerce-product-details__short-description'], brand: ['.product_meta .posted_in a[href*="brand"]', '.product_meta .brand a'], sku: ['.product_meta .sku', '.sku'],
      cards: ['ul.products li.product', 'li.product', '.wc-block-grid__product', '.wc-block-components-product', '.product-grid-item'],
      cardName: ['.woocommerce-loop-product__title', '.wc-block-grid__product-title', '.wc-block-components-product-name', '.product-title', 'h2', 'h3'],
      cardPrice: ['.price ins .amount', '.price .woocommerce-Price-amount', '.price .amount', '.price'],
      cardOld: ['.price del .amount', '.price del .woocommerce-Price-amount', 'del'], cardSize: [], cardBrand: []
    },
    magento: {
      sig: ['script[type="text/x-magento-init"]', '.price-box[data-role="priceBox"]', '[data-price-type="finalPrice"]', 'body.catalog-product-view', 'body.catalog-category-view'],
      name: ['h1.page-title .base', 'h1.page-title', '.product-info-main h1', 'h1'],
      price: ['.product-info-main [data-price-type="finalPrice"][data-price-amount]', '.product-info-main .special-price .price', '.product-info-main .price-final_price .price', '.product-info-main .price-box .price', '[data-price-type="finalPrice"][data-price-amount]'],
      old: ['.product-info-main [data-price-type="oldPrice"][data-price-amount]', '.product-info-main .old-price .price', '[data-price-type="oldPrice"][data-price-amount]'],
      size: [], brand: ['.product.attribute.brand .value'], sku: ['.product.attribute.sku .value', '[itemprop="sku"]'],
      cards: ['li.product-item', '.product-item', '.item.product'],
      cardName: ['.product-item-link', '.product-item-name', '.product-name a', 'h2', 'h3'],
      cardPrice: ['[data-price-type="finalPrice"][data-price-amount]', '.special-price .price', '.price-final_price .price', '.price'],
      cardOld: ['[data-price-type="oldPrice"][data-price-amount]', '.old-price .price'], cardSize: [], cardBrand: []
    },
    odoo: {
      sig: ['meta[name="generator"][content*="Odoo"]', '.oe_website_sale', '#product_detail', '.oe_product', 'form[action*="/shop/cart/update"]', '.o_wsale_product_grid_wrapper'],
      name: ['#product_details h1', 'h1[itemprop="name"]', '.product_name', 'h1'],
      price: ['#product_details .oe_price', '.product_price .oe_price', '.oe_price', '#product_details [itemprop="price"]'],
      old: ['#product_details .oe_default_price', '.oe_default_price', '.product_price del'],
      size: [], brand: [], sku: ['[itemprop="sku"]'],
      cards: ['.oe_product', '.o_wsale_product_grid_wrapper', '.oe_product_cart'],
      cardName: ['.o_wsale_products_item_title a', 'h6 a', '[itemprop="name"]', '.oe_product_name a', 'h5 a', 'h6', 'h5'],
      cardPrice: ['.oe_price', '.product_price .oe_currency_value', '[itemprop="price"]'],
      cardOld: ['.oe_default_price', 'del'], cardSize: [], cardBrand: []
    },
    easyshop: {
      sig: ['a[href*="detail.php?id_produit="]', '[onclick*="add_item_cart("]'],
      name: ['.box h3', '.product-detail h3', '.detail h3', '.single-product h3', 'h1', 'h3', 'h2'],
      price: ['.box .price', 'p.price', '.price'], old: ['.box del', 'del', '.old-price'], size: ['.box p', '.description'], brand: [], sku: [],
      cards: ['.product', '.product-item', '.single-product', '.item'], need: 'a[href*="id_produit="]',
      cardName: ['.text h3 a', 'h3 a', 'h4 a', '.text h3', 'h3', 'h4'], cardPrice: ['.price', 'p.price'], cardOld: ['del', '.old-price'], cardSize: [], cardBrand: [],
      anchors: 'a[href*="id_produit="]'
    }
  };
  var PLATFORM_ORDER = ['shopify', 'prestashop', 'woocommerce', 'magento', 'odoo', 'easyshop'];
  function detectPlatform() {
    try { if (win && win.Shopify && typeof win.Shopify === 'object') return 'shopify'; } catch (e) { /* not readable */ }
    try { if (win && win.prestashop && typeof win.prestashop === 'object') return 'prestashop'; } catch (e2) { /* not readable */ }
    for (var i = 0; i < PLATFORM_ORDER.length; i++) {
      var P = PLATFORMS[PLATFORM_ORDER[i]];
      for (var k = 0; k < P.sig.length; k++) if (qs(doc, P.sig[k])) return PLATFORM_ORDER[i];
    }
    return '';
  }
  function inCard(el, P) {
    var e = parentEl(el);
    for (var d = 0; e && d < 30; d++) {
      for (var i = 0; i < P.cards.length; i++) if (matches(e, P.cards[i])) return true;
      e = parentEl(e);
    }
    return false;
  }
  var UNIT_SELS = ['[data-unit-price]', '.unit-price', '.price__unit', '.product__unit-price', '.product-unit-price', '.price-per-unit', '.unit_price', '.price-unit'];
  /** The pack size worked out from the price and the price per kg or per litre shown next to it (Shopify's unit
      price): 12.000 DT at 120.000 DT/kg is 100 g. Only a round result counts. */
  function unitSize(price, skip) {
    var el = firstEl(doc, UNIT_SELS, function (e) { return !skip(e) && shown(e) && /\d/.test(text(e, 60)); });
    if (!el) return '';
    var box = parentEl(el) || el, m = moneyIn(text(el, 120));
    if (!m || !(m.value > 0)) return '';
    var baseEl = qs(box, '[data-unit-price-base-unit], .unit-price__base, [data-unit-price-base]');
    var bt = baseEl ? lower(text(baseEl, 30)) : '';
    if (!bt) { var mm = /\/\s*(\d+(?:[.,]\d+)?\s*)?(kg|g|l|ml|cl)(?![a-z])/i.exec(text(box, 160)); bt = mm ? lower(mm[0].substring(1)) : ''; }
    var bm = /(\d+(?:[.,]\d+)?)?\s*(kg|g|l|ml|cl)(?![a-z])/i.exec(bt);
    if (!bm) return '';
    var q = bm[1] ? toNumber(bm[1]) : 1, u = lower(bm[2]);
    if (!(q > 0)) return '';
    var small = price / m.value * (u === 'kg' || u === 'l' ? q * 1000 : u === 'cl' ? q * 10 : q);
    if (!(small > 0) || small > 100000) return '';
    var r = small >= 50 ? ((small / 5 + 0.5) | 0) * 5 : ((small + 0.5) | 0);
    if (!(r > 0) || abs(small - r) / r > 0.03) return '';
    var weight = u === 'kg' || u === 'g';
    return r >= 1000 ? round3(r / 1000) + (weight ? ' kg' : ' L') : r + (weight ? ' g' : ' ml');
  }
  /** The product of a product page, read with the platform's own markup. */
  function platformProduct(P, h1) {
    var skip = function (el) { return badContext(el) || inCard(el, P); };
    var nameEl = firstEl(doc, P.name, function (el) { return !skip(el) && shown(el) && text(el, 4).length > 0; });
    var name = nameEl ? text(nameEl, MAX_NAME) : h1 ? text(h1, MAX_NAME) : '';
    if (!name) return null;
    var pr = firstAmount(doc, P.price, { skip: skip });
    if (!pr) return null;
    var old = firstAmount(doc, P.old, { old: true, min: pr.value, skip: skip, not: pr.el });
    var brandEl = firstEl(doc, P.brand, function (el) { return !skip(el) && text(el, 4).length > 0; });
    var descEl = firstEl(doc, P.size, function (el) { return !skip(el); });
    var skuEl = firstEl(doc, P.sku, function (el) { return !skip(el); });
    return {
      name: name, price: pr.value, cur: pr.cur, per: pr.per, old: old ? old.value : null,
      size: sizeIn(name) || (descEl ? sizeIn(text(descEl, 400)) : '') || unitSize(pr.value, skip),
      brand: brandEl ? text(brandEl, 80) : '', gtin: '', sku: skuEl ? clean(attr(skuEl, 'content') || text(skuEl, 80), 80) : '', image: '', url: '', method: 'platform'
    };
  }
  function clonedCard(c) {
    var e = c;
    for (var d = 0; e && d < 4; d++) { if (/ (cloned|swiper-slide-duplicate|slick-cloned) /.test(tokens(e))) return true; e = parentEl(e); }
    return false;
  }
  /** Product cards found from their links (Shopify "/products/…", easyshop "detail.php?id_produit="): the smallest
      block around a link that also shows a price and links to that one product only. */
  function anchorCards(P) {
    var res = [], l = qsa(doc, P.anchors);
    for (var i = 0; i < l.length && i < 400 && res.length < MAX_CARDS; i++) {
      var a = l[i], key = urlKey(absUrl(attr(a, 'href')));
      if (!key || badContext(a)) continue;
      var e = a, card = null;
      for (var d = 0; e && d < 7 && !card; d++) {
        var others = qsa(e, P.anchors), alone = true;
        for (var k = 0; k < others.length && k < 30; k++) if (urlKey(absUrl(attr(others[k], 'href'))) !== key) { alone = false; break; }
        if (!alone) break;
        if (firstEl(e, P.cardPrice, function (x) { return /\d/.test(text(x, 40)); })) card = e;
        else e = parentEl(e);
      }
      if (card && !inList(res, card)) add(res, card);
    }
    return res;
  }
  function cardItem(P, card) {
    var nameEl = firstEl(card, P.cardName, function (el) { return text(el, 4).length > 0 || !!attr(el, 'title'); });
    var name = nameEl ? text(nameEl, MAX_NAME) || clean(attr(nameEl, 'title'), MAX_NAME) : '';
    if (!name) { var im = qs(card, 'img[alt]'); name = im ? clean(attr(im, 'alt'), MAX_NAME) : ''; }
    if (!name) return null;
    name = fullName(name, nameEl, card);
    var pr = firstAmount(card, P.cardPrice, {});
    if (!pr) return null;
    var old = firstAmount(card, P.cardOld, { old: true, min: pr.value, not: pr.el });
    var link = nameEl && tagOf(nameEl) === 'A' ? nameEl : nameEl ? qs(nameEl, 'a[href]') : null;
    if (!link || !absUrl(attr(link, 'href'))) link = firstEl(card, [P.anchors || 'a[href]', 'a[href]'], function (x) { return !!absUrl(attr(x, 'href')); });
    var desc = P.cardSize && P.cardSize.length ? firstText(card, P.cardSize, 300) : '';
    return {
      name: name, price: pr.value, cur: pr.cur, per: pr.per, old: old ? old.value : null, size: sizeIn(name) || sizeIn(desc),
      brand: P.cardBrand && P.cardBrand.length ? firstText(card, P.cardBrand, 80) : '', gtin: '', sku: '',
      image: imgSrc(qs(card, 'img')), url: link ? absUrl(attr(link, 'href')) : '', method: 'platform'
    };
  }
  /** The products of a listing page, read from the platform's product cards. */
  function platformCards(P) {
    var cards = [], items = [], i, k;
    for (i = 0; i < P.cards.length && !cards.length; i++) {
      var l = qsa(doc, P.cards[i]);
      for (k = 0; k < l.length && cards.length < MAX_CARDS; k++) {
        var c = l[k], nested = false;
        if (P.need && !qs(c, P.need)) continue;
        for (var j = 0; j < cards.length && !nested; j++) if (within(cards[j], c) || within(c, cards[j])) nested = true;
        if (nested || clonedCard(c) || badContext(c) || !shown(c)) continue;
        add(cards, c);
      }
    }
    if (!cards.length && P.anchors) cards = anchorCards(P);
    for (i = 0; i < cards.length && items.length < MAX_CARDS; i++) { var it = cardItem(P, cards[i]); if (it) add(items, it); }
    return items;
  }
  // ------------------------------------------------------------------ 5. the page's h1 and the most prominent price near it
  function fontPx(el) {
    try {
      var cs = layout && win && win.getComputedStyle ? win.getComputedStyle(el) : null;
      var m = cs ? /^(\d+(?:\.\d+)?)px$/.exec(str(cs.fontSize)) : null;
      var px = m ? toNumber(m[1]) : null;
      var w = cs ? toNumber(str(cs.fontWeight)) : null;
      return { px: px || 16, bold: w !== null ? w >= 600 : /^(B|STRONG)$/.test(tagOf(el)) };
    } catch (e) { return { px: 16, bold: false }; }
  }
  function rectOf(el) { try { return layout ? el.getBoundingClientRect() : null; } catch (e) { return null; } }
  /** Steps up from `el` to the first block that also holds `h1` (99 when none within 12). */
  function stepsTo(el, h1) {
    var e = el;
    for (var d = 0; e && d < 12; d++) { if (within(e, h1)) return d; e = parentEl(e); }
    return 99;
  }
  var RE_NOT_PRICE = /(\u00e9conomis|economis|you save|save |saving|remise|r\u00e9duction|reduction|livraison|delivery|shipping|frais|exp\u00e9dition|minimum|d\u00e8s |des \d|from \d+ ?(dt|tnd)|offert|gratuit|free|cr\u00e9dit|credit|mois|month|\/\s?mois|\u0627\u0644\u062a\u0648\u0635\u064a\u0644)/i;
  var RE_UNIT_TEXT = /(prix|price)\s*(au|par|per|\/|unitaire|unit)|(le|au|par|\/)\s?(kg|kilo|litre|l)\b|p\.\s?u\.?/i;
  function textItem(h1) {
    if (!h1 || !body || !doc.createTreeWalker) return null;
    var name = text(h1, MAX_NAME);
    if (name.length < 2) return null;
    var walker = doc.createTreeWalker(body, 4, null, false), nd, seen = [], cands = [], count = 0;
    while ((nd = walker.nextNode()) && count++ < MAX_TEXT_NODES && cands.length < MAX_CANDIDATES) {
      var t = str(nd.nodeValue);
      if (!t || t.length > 300 || !/\d/.test(t)) continue;
      var el = parentEl(nd);
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|OPTION|SELECT|TITLE|svg)$/i.test(tagOf(el))) continue;
      // the block holding the whole amount with its currency ("12<sup>,500</sup> <small>DT</small>")
      var box = el;
      for (var k = 0; k < 3 && !RE_TND.test(text(box, 80)); k++) {
        var up = parentEl(box);
        if (!up || text(up, 120).length > 60) break;
        box = up;
      }
      if (inList(seen, box)) continue;
      add(seen, box);
      var tt = text(box, 120);
      if (tt.length > 80 || !RE_TND.test(tt)) continue;
      var m = moneyIn(tt);
      if (!m || m.cur !== 'TND' || m.per || !okPrice(m.value)) continue;
      var around = text(parentEl(box) || box, 160);
      if (RE_NOT_PRICE.test(tt) || RE_NOT_PRICE.test(around) || RE_UNIT_TEXT.test(tt) || / (unit-price|price-per-unit|unit_price|price-unit) /.test(tokens(box))) continue;
      if (badContext(box) || !shown(box)) continue;
      add(cands, { el: box, value: m.value, struck: struck(box) });
    }
    var hr = rectOf(h1), best = null, bestScore = -1e9, i;
    for (i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (c.struck) continue;
      var steps = stepsTo(c.el, h1), r = rectOf(c.el), dist = 0;
      if (hr && r) dist = abs(r.top - hr.bottom) + abs(r.left - hr.left) / 4;
      if (steps > 8 && !(hr && r && dist < 900)) continue;
      var f = fontPx(c.el);
      var score = f.px * 2 + (f.bold ? 6 : 0) + (after(h1, c.el) ? 10 : 0) - steps * 3 - dist / 40 + (/price|prix/.test(tokens(c.el) + tokens(parentEl(c.el) || c.el)) ? 8 : 0);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    if (!best) return null;
    var old = null;
    for (i = 0; i < cands.length; i++) {
      var o = cands[i];
      if (!o.struck || !(o.value > best.value + 0.0005) || o.value > best.value * 20) continue;
      var e = best.el, near = false;
      for (var d = 0; e && d < 4 && !near; d++) { if (within(e, o.el)) near = true; e = parentEl(e); }
      if (near) { old = o.value; break; }
    }
    return { name: name, price: best.value, cur: 'TND', per: '', old: old, size: sizeIn(name), brand: '', gtin: '', sku: '', image: '', url: '', method: 'text' };
  }

  // ------------------------------------------------------------------ the kind of page
  function pageKind() {
    var og = lower(metaContent(['og:type']));
    var bid = lower(attr(body, 'id')), bc = tokens(body);
    var path = lower(pageHref.replace(/^https:\/\/[^\/]+/, '').replace(/[?#].*$/, ''));
    var query = lower(pageHref.replace(/^[^?#]*\??/, '').replace(/#.*$/, ''));
    if (og === 'product' || og === 'og:product' || og === 'product.item' || og === 'product.group') return 'product';
    if (bid === 'product' || / (single-product|catalog-product-view|template-product|product-template|page-product) /.test(bc) || /(^| )template-product[\w-]* /.test(bc)) return 'product';
    if (/^(category|search|prices-drop|new-products|best-sales|manufacturer|supplier)$/.test(bid) ||
      / (post-type-archive-product|tax-product_cat|tax-product_tag|woocommerce-shop|catalog-category-view|catalogsearch-result-index|page-category|page-search|template-collection|template-search) /.test(bc) ||
      /(^| )template-(collection|search)[\w-]* /.test(bc)) return 'listing';
    if (qs(doc, '#product_detail, .o_wsale_product_page')) return 'product';
    if (qs(doc, '#products_grid, .o_wsale_products_page')) return 'listing';
    if (/detail\.php$/.test(path) && /(^|&)id_produit=/.test(query)) return 'product';
    if (/\/products\/[^\/]+\/?$/.test(path)) return 'product';
    if (/\/collections\/[^\/]+\/?$/.test(path) || /\/search\/?$/.test(path)) return 'listing';
    if (/\/(product|produit|produits)\/[^\/]+\/?$/.test(path)) return 'product';
    return '';
  }
  /** The page's main heading: the first h1 shown, outside the header, menus and footer. */
  function mainHeading() {
    var l = qsa(doc, 'h1');
    for (var i = 0; i < l.length && i < 20; i++) if (text(l[i], 300).length >= 2 && shown(l[i]) && !badContext(l[i])) return l[i];
    return null;
  }
  // ------------------------------------------------------------------ putting it together
  function safe(fn) { try { return fn(); } catch (e) { return null; } }
  var pageCurMemo = null;
  /** The currency the page prices are in, when the page says it: 'TND', 'OTHER' or ''. */
  function pageCur() {
    if (pageCurMemo !== null) return pageCurMemo;
    var c = curCode(metaContent(['product:price:currency', 'og:price:currency']));
    if (!c) { var el = qs(doc, '[itemprop="priceCurrency"]'); if (el) c = curCode(attr(el, 'content') || text(el, 20)); }
    if (!c) c = ldCur;
    if (!c) { try { var sh = win && win.Shopify, ac = sh && sh.currency ? sh.currency.active : ''; if (typeof ac === 'string') c = curCode(ac); } catch (e) { /* not readable */ } }
    if (!c) { try { var ps = win && win.prestashop, iso = ps && ps.currency ? ps.currency.iso_code : ''; if (typeof iso === 'string') c = curCode(iso); } catch (e2) { /* not readable */ } }
    if (!c) { var bc = tokens(body); if (/ currency-tnd /.test(bc)) c = 'TND'; else if (/ currency-[a-z]{3} /.test(bc)) c = 'OTHER'; }
    if (!c) { var sym = qs(doc, '.woocommerce-Price-currencySymbol'); if (sym) c = curCode(text(sym, 20)); }
    pageCurMemo = c || '';
    return pageCurMemo;
  }
  function nameKey(s) { return lower(s).replace(/[^a-z0-9\u00c0-\u024f\u0600-\u06ff]+/g, ' ').replace(/^ +| +$/g, ''); }
  /** The item as returned, or null: a name, a price in dinars, an old price only above the price. */
  function finish(raw) {
    if (!raw) return null;
    var price = okPrice(raw.price), name = clean(raw.name, MAX_NAME);
    if (price === null || !name) return null;
    var cur = raw.cur || '';
    if (cur === 'OTHER') return null;
    if (!cur) { var pc = pageCur(); if (pc === 'OTHER' || (pc !== 'TND' && !/\.tn$/.test(out.host))) return null; }
    var old = okPrice(raw.old);
    if (old !== null && !(old > price + 0.0005 && old <= price * 20)) old = null;
    var size = clean(raw.size, 40);
    if (raw.per === 'kg') size = 'per kg'; else if (raw.per === 'l') size = 'per L';
    return { name: name, price: price, currency: 'TND', oldPrice: old, size: size, brand: clean(raw.brand, 80), gtin: gtinOf(raw.gtin), sku: clean(raw.sku, 80),
      image: okHttps(raw.image), url: okHttps(raw.url), method: raw.method };
  }
  function copyItem(o) {
    return { name: o.name, price: o.price, cur: o.cur, per: o.per, old: o.old, size: o.size, brand: o.brand, gtin: o.gtin, sku: o.sku, image: o.image, url: o.url, method: o.method };
  }
  /** Fills what `main` lacks from the same product read in other ways; an old price only from a reading at the same price. */
  function enrich(main, others) {
    for (var i = 0; i < others.length; i++) {
      var o = others[i];
      if (!o || o === main) continue;
      var samePrice = same(o.price, main.price);
      if (!main.brand && o.brand) main.brand = o.brand;
      if (!main.size && o.size) main.size = o.size;
      if (!main.gtin && o.gtin) main.gtin = o.gtin;
      if (!main.sku && o.sku) main.sku = o.sku;
      if (!main.image && o.image) main.image = o.image;
      if (!main.url && o.url) main.url = o.url;
      if (samePrice && !(main.old > 0) && o.old > main.price) main.old = o.old;
      if (samePrice && !main.cur && o.cur) main.cur = o.cur;
      if (samePrice && !main.per && o.per) main.per = o.per;
    }
  }
  function canonical() {
    var l = qs(doc, 'link[rel="canonical"]'), u = l ? absUrl(attr(l, 'href')) : '';
    if (!u) u = absUrl(metaContent(['og:url']));
    var strip = function (h) { return h.replace(/^www\./, ''); };
    return u && strip(hostOf(u)) === strip(out.host) ? u : '';
  }
  function itemKey(it) { return urlKey(it.url) || nameKey(it.name) + '|' + it.price; }
  function addItem(raw, keys) {
    if (out.items.length >= MAX_ITEMS) return false;
    var f = finish(raw);
    if (!f) return false;
    var k = itemKey(f);
    if (inList(keys, k)) return false;
    add(keys, k);
    add(out.items, f);
    return true;
  }
  /** A product page: its one product, read in the order of the sources, completed by the others. */
  function productPage(h1, found, mdl, P) {
    var pm = P ? safe(function () { return platformProduct(P, h1); }) : null;
    var hint = pm ? pm.price : null, hk = h1 ? nameKey(text(h1, MAX_NAME)) : '';
    var pk = urlKey(pageHref).replace(/\?.*$/, ''), ck = urlKey(canonical()).replace(/\?.*$/, '');
    var ldMain = null, firstLd = null, i;
    for (i = 0; i < found.length && i < 80 && !ldMain; i++) {
      if (found[i].listed && found.length > 1) continue;
      var f = found[i], it = safe(function () { return ldItem(f, hint); });
      if (!it || !finish(it)) continue;
      var uk = urlKey(it.url).replace(/\?.*$/, '');
      if ((uk && (uk === pk || uk === ck)) || (hk && nameKey(it.name) === hk)) ldMain = it;
      else if (!firstLd) firstLd = it;
    }
    ldMain = ldMain || firstLd;
    var mdMain = null, sc = null;
    for (i = 0; h1 && i < mdl.length && !sc; i++) if (within(mdl[i].scope, h1)) sc = mdl[i].scope;
    for (i = 0; i < mdl.length && !sc; i++) if (mdl[i].top) sc = mdl[i].scope;
    if (sc) mdMain = safe(function () { return mdItem(sc); });
    var meta = safe(function () { return metaItem(h1); });
    var order = [ldMain, mdMain, meta, pm], main = null;
    for (i = 0; i < order.length && !main; i++) if (order[i] && finish(order[i])) main = copyItem(order[i]);
    if (!main) { var t = safe(function () { return textItem(h1); }); if (t && finish(t)) main = t; }
    if (!main) return;
    enrich(main, order);
    if (!main.url) main.url = canonical() || pageHref;
    if (!main.image) main.image = absUrl(metaContent(['og:image:secure_url', 'og:image']));
    addItem(main, []);
  }
  /** A listing page: its products from the richest source, completed by the platform's cards. */
  function listingPage(found, mdl, cards) {
    var ldl = [], mdItems = [], pl = [], i, it;
    for (i = 0; i < found.length && ldl.length < MAX_CARDS; i++) { var f = found[i]; it = safe(function () { return ldItem(f, null); }); if (it && finish(it)) add(ldl, it); }
    for (i = 0; i < mdl.length && mdItems.length < MAX_CARDS; i++) { if (!mdl[i].top) continue; var sc = mdl[i].scope; it = safe(function () { return mdItem(sc); }); if (it && finish(it)) add(mdItems, it); }
    for (i = 0; i < cards.length; i++) if (finish(cards[i])) add(pl, cards[i]);
    var best = ldl;
    if (mdItems.length > best.length) best = mdItems;
    if (pl.length > best.length) best = pl;
    var keys = [];
    for (i = 0; i < best.length && out.items.length < MAX_ITEMS; i++) {
      var b = copyItem(best[i]);
      if (best !== pl) {
        var bu = urlKey(b.url), bn = nameKey(b.name);
        for (var k = 0; k < pl.length; k++) {
          if ((bu && urlKey(pl[k].url) === bu) || (bn === nameKey(pl[k].name) && same(b.price, pl[k].price))) { enrich(b, [pl[k]]); break; }
        }
      }
      addItem(b, keys);
    }
  }
  function run() {
    pageHref = okHttps(href);
    if (!pageHref) { try { pageHref = okHttps(doc.location.href); } catch (e) { pageHref = ''; } }
    out.url = pageHref;
    out.host = hostOf(pageHref);
    try { out.title = clean(doc.title, MAX_STR); } catch (e1) { out.title = ''; }
    try { win = doc.defaultView || null; body = doc.body || null; } catch (e2) { return; }
    try { base = okHttps(doc.baseURI) || pageHref; } catch (e3) { base = pageHref; }
    if (!body) return;
    try { layout = !!(body.getClientRects && body.getClientRects().length > 0); } catch (e4) { layout = false; }
    var kind = safe(pageKind) || '', h1 = safe(mainHeading);
    var pid = safe(detectPlatform), P = pid ? PLATFORMS[pid] : null;
    var found = safe(ldFound) || [], mdl = safe(mdFound) || [], cards = null, i;
    var listing = kind === 'listing';
    if (!kind) {
      var ldTop = 0, ldListed = 0, mdTop = 0, h1In = false;
      for (i = 0; i < found.length; i++) if (found[i].listed) ldListed++; else ldTop++;
      for (i = 0; i < mdl.length; i++) if (mdl[i].top) { mdTop++; if (h1 && within(mdl[i].scope, h1)) h1In = true; }
      if (ldTop === 1 || mdTop === 1 || h1In) listing = false;
      else if (ldListed > 1 || mdTop > 1) listing = true;
      else if (P) { cards = safe(function () { return platformCards(P); }) || []; listing = cards.length > 1; }
    }
    if (listing) {
      if (!cards) cards = P ? safe(function () { return platformCards(P); }) || [] : [];
      listingPage(found, mdl, cards);
      out.listing = out.items.length > 0;
    }
    if (!out.items.length) productPage(h1, found, mdl, P);
  }

  try { run(); } catch (e) { /* what was found so far */ }
  return out;
}
