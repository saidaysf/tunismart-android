/* TuniSmart engine — free-text shopping list parsing (English, French, Tunisian Arabic). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);

  var NUM = '(\\d+(?:[.,]\\d+)?|\\d+\\/\\d+|½|¼|¾)';
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  var UNIT_RE = UNITS.allAliases().map(escapeRe).join('|');
  // "2 kg tomatoes", "500g pasta", "2 x milk", "1,5 kg de pommes de terre", "3 bottles of water"
  // The number must be followed by a unit, an "x", or a space ("7up" stays a name).
  var LEAD = new RegExp('^' + NUM + '(?:\\s*(' + UNIT_RE + ')(?=[\\s.]|$)\\.?|\\s*[x×](?=\\s)|(?=\\s))\\s*(?:(?:de|du|des|of)\\s+|d[\'’])?(.+)$', 'i');
  // "milk x2", "milk x 2" (a space is required before the x: "spice mix 2" is not "spice mi" x2)
  var TRAIL_X = new RegExp('^(.+?)\\s+[x×]\\s*' + NUM + '$', 'i');
  // "tomatoes 2kg", "tomates 1,5 kg"
  var TRAIL_UNIT = new RegExp('^(.+?)\\s+' + NUM + '\\s*(' + UNIT_RE + ')\\.?$', 'i');
  // "x2 milk"
  var LEAD_X = new RegExp('^(?:x|×)\\s*' + NUM + '\\s+(.+)$', 'i');

  function arabicDigits(s) {
    return String(s).replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
      .replace(/[\u06f0-\u06f9]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); });
  }
  function toNum(s) {
    if (s === '½') return 0.5; if (s === '¼') return 0.25; if (s === '¾') return 0.75;
    if (/\//.test(s)) { var p = s.split('/'); return Number(p[0]) / Number(p[1]); }
    return Number(String(s).replace(',', '.'));
  }
  function cleanName(n) {
    return String(n || '').replace(/^[\s\-–•*·]+/, '').replace(/\s+/g, ' ').trim();
  }

  /** Split pasted text into lines. Commas split items unless they are decimal commas (1,5 kg).
      No regex lookbehind: older Android WebViews cannot parse one, and that would stop the whole app. */
  function splitInput(text) {
    var DEC = '\u0001';
    return String(text || '').replace(/(\d),(?=\d)/g, '$1' + DEC).split(/\r?\n|;|\u060c|,/)
      .map(function (s) { return s.split(DEC).join(',').trim(); }).filter(Boolean);
  }

  /** Parse one line into { name, qty, unit, explicitQty }. */
  function parseLine(line) {
    var raw = cleanName(arabicDigits(line));
    var m, name = raw, qty = 1, unit = null, explicit = false;
    if ((m = LEAD_X.exec(raw))) { qty = toNum(m[1]); name = m[2]; explicit = true; }
    else if ((m = LEAD.exec(raw)) && m[3] && !/^[%°]/.test(m[3])) {
      qty = toNum(m[1]); unit = m[2] ? UNITS.canon(m[2]) : null; name = m[3]; explicit = true;
    } else if ((m = TRAIL_UNIT.exec(raw))) { name = m[1]; qty = toNum(m[2]); unit = UNITS.canon(m[3]); explicit = true; }
    else if ((m = TRAIL_X.exec(raw))) { name = m[1]; qty = toNum(m[2]); explicit = true; }
    name = cleanName(name);
    if (!name) { name = raw; qty = 1; unit = null; explicit = false; }
    if (!isFinite(qty) || qty <= 0) qty = 1;
    return { name: name.charAt(0).toUpperCase() + name.slice(1), qty: U.round(qty, 3), unit: unit, explicitQty: explicit, raw: raw };
  }

  function parseList(text) { return splitInput(text).map(parseLine); }

  var api = { splitInput: splitInput, parseLine: parseLine, parseList: parseList };
  TS.parse = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
