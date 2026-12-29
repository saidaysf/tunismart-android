/* TuniSmart engine — reading receipts and shelf price tags from the text recognised on a photo (TS.receipt; pure: no DOM,
   no network, no storage). The text comes from ML Kit on the phone (TuniSmartNative.recognizeText): lines in block order,
   each with its text, its block index k, its box b = [left, top, right, bottom], its corner points p (clockwise from the
   top-left) and its words; any box may be null.
   - rows(ocr): the printed rows, top to bottom, rebuilt from the boxes and straightened by the median slope of the lines,
     so the name and the price ML Kit read in two blocks (two columns) form one row again.
   - parseAmount(text): "1,350", "1.350 DT", "-0,500", "12,5", "1 350" → a number in DT (OCR confusions repaired).
   - parseReceipt(ocr): the shop's chain, the date, the article lines (quantity, weight, discount, code), the total and
     whether the lines add up to it. Totals, payments, taxes, stamps, headers and footers are never articles.
   - parseTag(ocr): a shelf label: the price (the biggest amount), the old price, the size, the unit price, the barcode.
   - parseFlyer(ocr, opts): a shop's flyer or catalogue page: each price paired with the name above it in its column,
     its old price, percentage, size, condition; the validity dates and the chain.
   - matchItems / matchToPlan: which household product or trip line each receipt line is, by TS.match's rules with
     receipt abbreviations allowed ("LT 1/2 ECR" is "lait demi écrémé"). Deterministic, with the reasons.
   Nothing here saves anything: the screens show every value for review, and the household confirms. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  // Loaded before this file in the app and in load-engine.js; read at call time all the same.
  function MATCH() { return TS.match || null; }
  function UNITS() { return TS.units || null; }

  var MAX_LINES = 1500, MAX_TEXT = 300, MAX_WORDS = 60;
  var EPS = 0.0051; // amounts are in millimes: within half a millime is equal

  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function r3(n) { return U.round(n, 3); }
  function fin(v) { return typeof v === 'number' && isFinite(v); }
  function near(a, b, tol) { return fin(a) && fin(b) && Math.abs(a - b) <= (tol === undefined ? EPS : tol); }
  function fmt(n) { return fin(n) ? r3(n).toFixed(3) : '?'; }
  /** Arabic-Indic digits to Latin, compatibility forms folded (NFKC), dashes and minus signs to "-". */
  function latin(s) {
    s = str(s).replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
      .replace(/[\u06f0-\u06f9]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); })
      .replace(/\u066b/g, ',').replace(/\u066c/g, ' ');
    if (s.normalize) s = s.normalize('NFKC');
    return s.replace(/[\u2212\u2010-\u2015]/g, '-').replace(/[\u00a0\u2007\u202f\t]/g, ' ');
  }
  /** Keywords form: lower case, no accents, punctuation as single spaces ("S/TOTAL" → "s total", "M.F" → "m f"). */
  function kw(s) { return U.norm(latin(s)); }

  // ---------- digits and amounts ----------
  var LOOK = { O: '0', o: '0', l: '1', I: '1', '|': '1', S: '5', B: '8' };
  /** Letters OCR reads for digits, put back where a number is expected: inside an amount with three decimals
      ("1,35O" → "1,350", "l.250" → "1.250", "S,5OO" → "5,500") and inside a long code. The text keeps its length;
      `fixed` counts the repairs. */
  function repairDigits(s) {
    var fixed = 0;
    function fix(tok) { return tok.replace(/[OolI|SB]/g, function (c) { fixed++; return LOOK[c]; }); }
    var out = s.replace(/(^|[^A-Za-z0-9])([0-9OolI|SB]{1,4}[.,][0-9OolI|SB]{3})(?![A-Za-z0-9])/g, function (m, pre, tok) {
      if (!/[OolI|SB]/.test(tok) || tok.replace(/[^0-9]/g, '').length < 2) return m;
      return pre + fix(tok);
    });
    out = out.replace(/(^|[^A-Za-z0-9])([0-9OolI|SB]{8,14})(?![A-Za-z0-9])/g, function (m, pre, tok) {
      var letters = tok.replace(/[0-9]/g, '').length;
      if (!letters || letters > 2 || tok.length - letters < 6) return m;
      return pre + fix(tok);
    });
    return { text: out, fixed: fixed };
  }
  /** Spaces OCR puts inside a number: "1 ,350", "1, 350", "1 . 350" → "1,350". */
  function joinSpaces(s) {
    return s.replace(/(\d) +([.,]) *(\d)/g, '$1$2$3').replace(/(\d)([.,]) +(\d{3})(?![\d.,])/g, '$1$2$3');
  }
  var CUR = '(?:d\\.? ?t\\.?|t\\.?n\\.?d\\.?|dinars?|dt|tnd|d\\.?|\u062f\\.? ?\u062a\\.?|\u062f\u064a\u0646\u0627\u0631)';
  var CUR_START = new RegExp('^' + CUR + ' *(?=[-+]?[0-9OolI|SB])', 'i');
  var CUR_END = new RegExp('(?:[0-9OolI|SB] *)' + CUR + '$', 'i');

  /** A number in DT from an amount as printed: "1,350", "1.350", "1 350", "12,5", "0,190", "-0,500", "1.350 DT",
      "1,350TND", "1.350 D", "1.350,000" (thousands). Three decimals are dinars and millimes. OCR confusions are repaired
      in the number (O, o → 0; l, I → 1; S → 5; B → 8; a space inside it). Anything else, or a size ("1,5 L"): null. */
  function parseAmount(text) {
    if (typeof text === 'number') return isFinite(text) ? r3(text) : null;
    var s = latin(text).trim();
    if (!s || s.length > 40) return null;
    var neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
    s = s.replace(CUR_START, '');
    var m = CUR_END.exec(s);
    if (m) s = s.slice(0, m.index + 1);
    s = s.trim();
    if (/^[-+]/.test(s)) { neg = neg || s.charAt(0) === '-'; s = s.slice(1).trim(); }
    if (/-$/.test(s)) { neg = true; s = s.slice(0, -1).trim(); }
    if (!/^[0-9OolI|SB][0-9OolI|SB., ]*$/.test(s)) return null;
    s = s.replace(/ *([.,]) */g, '$1');
    var digits = s.replace(/[^0-9]/g, '').length, letters = s.replace(/[^OolI|SB]/g, '').length;
    // letters only inside a clear amount: a decimal part of three, or fewer letters than digits ("1,5l" is a size)
    var dm = /[.,]([0-9OolI|SB]+)$/.exec(s);
    if (!digits || (letters && (letters > 3 || (dm ? /[OolI|SB]/.test(dm[1]) && dm[1].length !== 3 : letters >= digits)))) return null;
    s = s.replace(/[OolI|SB]/g, function (c) { return LOOK[c]; });
    if (/ /.test(s)) {
      if (/^\d{1,3}( \d{3})+[.,]\d{1,3}$/.test(s)) s = s.replace(/ /g, '');
      else if (/^\d{1,3} \d{3}$/.test(s)) s = s.replace(' ', ',');
      else return null;
    }
    var seps = s.replace(/[^.,]/g, '');
    var intPart, dec = '';
    if (!seps.length) intPart = s;
    else if (seps.length === 1) { var at = s.search(/[.,]/); intPart = s.slice(0, at); dec = s.slice(at + 1); }
    else {
      var last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
      var head = s.slice(0, last), sep = s.charAt(last);
      if (head.indexOf(sep) !== -1 || !/^\d{1,3}([.,]\d{3})+$/.test(head)) return null;
      intPart = head.replace(/[.,]/g, ''); dec = s.slice(last + 1);
    }
    if (!/^\d+$/.test(intPart) || (seps.length && !/^\d{1,3}$/.test(dec))) return null;
    var v = Number(intPart + (dec ? '.' + dec : ''));
    if (!isFinite(v)) return null;
    return r3(neg ? -v : v);
  }

  var AMT_RE = /(^|[^0-9.,\/])(-)?(\d{1,6})([.,])(\d{1,3})(?![0-9])(?![.,][0-9])(-(?![0-9]))?/g;
  var SIZE_AFTER = /^ ?(?:kgs?|kilos?|grs?|g|l|lt|ltr|litres?|ml|cl|m|cm|mm|%)(?![a-z])/i;
  var CUR_AFTER = new RegExp('^ ?' + CUR + '(?![a-z])', 'i');
  var PER_AFTER = new RegExp('^ ?(?:' + CUR + ' ?)?(?:\\/ ?|(?:le|la|par|au) )(kgs?|kilos?|kilogrammes?|l|lt|litres?|u|unites?|pieces?|pce|pc)(?![a-z])', 'i');
  /** Amounts with decimals in a line, left to right: { v, s, e (indices), dec, neg, cur, per ('kg'|'l'|'unit'|null) }.
      A number followed by a unit ("1,5 L", "0,512 KG") or a percentage is a size, not an amount: left out. */
  function scanAmounts(t) {
    var out = [], m;
    AMT_RE.lastIndex = 0;
    while ((m = AMT_RE.exec(t))) {
      var s = m.index + m[1].length, e = m.index + m[0].length;
      var after = t.slice(e);
      if (SIZE_AFTER.test(after)) continue;
      var v = Number(m[3] + '.' + m[5]);
      var per = PER_AFTER.exec(after), u = per ? per[1].toLowerCase() : '';
      out.push({
        v: r3(m[2] || m[6] ? -v : v), s: s, e: e, dec: m[5].length, neg: !!(m[2] || m[6]), cur: CUR_AFTER.test(after),
        per: !u ? null : /^k/.test(u) ? 'kg' : /^l/.test(u) ? 'l' : 'unit'
      });
    }
    return out;
  }

  // ---------- geometry: lines, skew, rows ----------
  function boxOf(b) {
    if (!b || typeof b.length !== 'number' || b.length < 4) return null;
    var l = Number(b[0]), t = Number(b[1]), r = Number(b[2]), bo = Number(b[3]);
    if (!fin(l) || !fin(t) || !fin(r) || !fin(bo) || r < l || bo < t) return null;
    return { l: l, t: t, r: r, b: bo };
  }
  /** Corner points as 8 numbers (ML Kit's order: top-left, top-right, bottom-right, bottom-left), or null. */
  function pointsOf(p) {
    if (!p || typeof p.length !== 'number') return null;
    var out = [], i;
    if (p.length === 8) for (i = 0; i < 8; i++) out.push(Number(p[i]));
    else if (p.length === 4) {
      for (i = 0; i < 4; i++) {
        var q = p[i];
        if (!q || typeof q !== 'object') return null;
        out.push(Number(q.x !== undefined ? q.x : q[0]), Number(q.y !== undefined ? q.y : q[1]));
      }
    } else return null;
    for (i = 0; i < 8; i++) if (!fin(out[i])) return null;
    return out;
  }
  function clean(s) { return latin(s).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT); }
  /** The OCR body's lines { i, text, k, b, p, words } — also from a plain text (one row per line) or an array of strings. */
  function linesOf(ocr) {
    var src = typeof ocr === 'string' ? ocr.split(/\r?\n/) : Array.isArray(ocr) ? ocr : ocr && Array.isArray(ocr.lines) ? ocr.lines : [];
    var out = [];
    for (var i = 0; i < src.length && out.length < MAX_LINES; i++) {
      var L = typeof src[i] === 'string' ? { text: src[i] } : src[i];
      if (!L || typeof L !== 'object') continue;
      var text = clean(L.text);
      if (!text) continue;
      var words = [];
      if (Array.isArray(L.words)) {
        for (var j = 0; j < L.words.length && words.length < MAX_WORDS; j++) {
          var W = L.words[j], wt = W && typeof W === 'object' ? clean(W.text) : '';
          if (wt) words.push({ text: wt, b: boxOf(W.b) });
        }
      }
      out.push({ i: out.length, text: text, k: fin(L.k) ? L.k : -1, b: boxOf(L.b), p: pointsOf(L.p), words: words });
    }
    return out;
  }
  function dist(x0, y0, x1, y1) { return Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)); }
  /** The slope of the text (radians, clockwise positive): the median angle of the lines' top and bottom edges, from
      lines longer than high; without corner points, from the centres of a line's first and last words. 0 when unknown. */
  function skewOf(lines) {
    var angles = [], loose = [], i;
    for (i = 0; i < lines.length; i++) {
      var p = lines[i].p;
      if (!p) continue;
      var dx = (p[2] - p[0]) + (p[4] - p[6]), dy = (p[3] - p[1]) + (p[5] - p[7]);
      var len = dist(0, 0, dx, dy) / 2, hgt = (dist(p[0], p[1], p[6], p[7]) + dist(p[2], p[3], p[4], p[5])) / 2;
      var a = Math.atan2(dy, dx);
      if (!(len > 0) || Math.abs(a) > 0.35) continue; // beyond ~20° it is not the page's slope
      if (len >= 1.5 * hgt) angles.push(a); else if (len >= 0.8 * hgt) loose.push(a);
    }
    if (!angles.length) angles = loose;
    if (!angles.length) {
      for (i = 0; i < lines.length; i++) {
        var ws = lines[i].words, f = ws.length > 1 ? ws[0].b : null, g = ws.length > 1 ? ws[ws.length - 1].b : null;
        if (!f || !g) continue;
        var x0 = (f.l + f.r) / 2, y0 = (f.t + f.b) / 2, x1 = (g.l + g.r) / 2, y1 = (g.t + g.b) / 2;
        if (x1 - x0 < 3 * (f.b - f.t)) continue;
        var a2 = Math.atan2(y1 - y0, x1 - x0);
        if (Math.abs(a2) <= 0.35) angles.push(a2);
      }
    }
    var med = U.median(angles);
    return med === null || Math.abs(med) < 0.002 ? 0 : med;
  }
  /** Turns a point by -angle around (cx, cy): the page straightened. */
  function rotator(angle, cx, cy) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return function (x, y) { var dx = x - cx, dy = y - cy; return [cx + dx * c + dy * s, cy - dx * s + dy * c]; };
  }
  function pointsBox(p, rot) {
    var l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
    for (var i = 0; i < 8; i += 2) {
      var q = rot(p[i], p[i + 1]);
      l = Math.min(l, q[0]); r = Math.max(r, q[0]); t = Math.min(t, q[1]); b = Math.max(b, q[1]);
    }
    return { l: l, t: t, r: r, b: b };
  }
  /** The straightened box of text whose upright box `b` was taken on the slanted page: its centre turned, its width and
      height recovered from the box (w' = w cos + h sin, h' = w sin + h cos). */
  function straightBox(b, angle, rot) {
    var q = rot((b.l + b.r) / 2, (b.t + b.b) / 2), bw = b.r - b.l, bh = b.b - b.t, W = bw, H = bh;
    if (angle) {
      var co = Math.cos(angle), si = Math.abs(Math.sin(angle)), d = co * co - si * si;
      W = (bw * co - bh * si) / d; H = (bh * co - bw * si) / d;
      if (!(W > 0)) W = bw * co;
      if (!(H > 0)) H = Math.max(1, bh * co * 0.5);
    }
    return { l: q[0] - W / 2, r: q[0] + W / 2, t: q[1] - H / 2, b: q[1] + H / 2 };
  }
  /** Lines with straightened boxes: line.box (null when it has none) and line.wbox (words, box or null). */
  function prepare(ocr) {
    var lines = linesOf(ocr), angle = skewOf(lines), i;
    var w = ocr && fin(ocr.w) ? ocr.w : 0, h = ocr && fin(ocr.h) ? ocr.h : 0;
    var rot = rotator(angle, w / 2, h / 2), geo = 0;
    for (i = 0; i < lines.length; i++) {
      var L = lines[i], box = L.p ? pointsBox(L.p, rot) : L.b ? straightBox(L.b, angle, rot) : null;
      L.wbox = L.words.map(function (W) { return { text: W.text, box: W.b ? straightBox(W.b, angle, rot) : null }; });
      if (!box) {
        L.wbox.forEach(function (W) {
          if (!W.box) return;
          if (!box) box = { l: W.box.l, t: W.box.t, r: W.box.r, b: W.box.b };
          else { box.l = Math.min(box.l, W.box.l); box.t = Math.min(box.t, W.box.t); box.r = Math.max(box.r, W.box.r); box.b = Math.max(box.b, W.box.b); }
        });
      }
      L.box = box && box.b > box.t && box.r >= box.l ? box : null;
      if (L.box) geo++;
    }
    return { lines: lines, angle: angle, geo: geo };
  }
  function cellOf(text, x) { return { text: text, l: x.l, r: x.r, t: x.t, b: x.b }; }
  /** A line's cells: its words, cut where a gap is wider than three characters (ML Kit sometimes reads a name and a
      price far to its right as one line). */
  function cellsOf(L) {
    var box = L.box, ws = L.wbox;
    if (ws.length < 2 || ws.some(function (W) { return !W.box; })) return [cellOf(L.text, box)];
    var chars = 0;
    ws.forEach(function (W) { chars += W.text.length + 1; });
    var gapMax = Math.max(3 * (box.r - box.l) / Math.max(1, chars - 1), 1.5 * (box.b - box.t));
    var out = [], cur = null;
    ws.slice().sort(function (a, b) { return a.box.l - b.box.l; }).forEach(function (W) {
      if (cur && W.box.l - cur.r > gapMax) { out.push(cur); cur = null; }
      if (!cur) cur = cellOf(W.text, W.box);
      else {
        cur.text += ' ' + W.text;
        cur.l = Math.min(cur.l, W.box.l); cur.r = Math.max(cur.r, W.box.r); cur.t = Math.min(cur.t, W.box.t); cur.b = Math.max(cur.b, W.box.b);
      }
    });
    out.push(cur);
    return out.length === 1 ? [cellOf(L.text, box)] : out;
  }
  function r1(n) { return n === null ? null : Math.round(n * 10) / 10; }
  function rowOut(cells) {
    var t = null, b = null;
    var cs = cells.map(function (c) {
      if (c.t !== null) { t = t === null ? c.t : Math.min(t, c.t); b = b === null ? c.b : Math.max(b, c.b); }
      return { text: c.text, l: r1(c.l), r: r1(c.r), t: r1(c.t), b: r1(c.b) };
    });
    return { text: cs.map(function (c) { return c.text; }).join(' '), cells: cs, t: r1(t), b: r1(b) };
  }
  var AMOUNT_TEXT = /^[-+]?[0-9OolI|SB]{1,6} ?[.,] ?[0-9OolI|SB]{1,3}-?(?: ?(?:dt|tnd|d|[a-f]|t\d|\*|x))*$/i;
  function numericText(t) { return AMOUNT_TEXT.test(t) || /^\d{1,3}(?:[.,]\d{1,3})?(?: ?(?:x|kg|u|pcs?))?$/i.test(t); }
  /** Without any box: the lines in ML Kit's order, one row each — except a block of names followed by blocks of the
      same length holding only numbers (columns read one after the other): those are put side by side again. */
  function textRows(lines) {
    var blocks = [], cur = null, out = [];
    lines.forEach(function (L) { if (!cur || L.k !== cur.k || L.k < 0) { cur = { k: L.k, lines: [] }; blocks.push(cur); } cur.lines.push(L); });
    function numericBlock(B) {
      var n = 0;
      B.lines.forEach(function (L) { if (numericText(L.text)) n++; });
      return B.lines.length > 1 && n >= B.lines.length - 1 && numericText(B.lines[B.lines.length - 1].text);
    }
    for (var i = 0; i < blocks.length; i++) {
      var B = blocks[i], cols = [];
      if (B.k >= 0 && B.lines.length > 1 && !numericBlock(B)) {
        for (var j = i + 1; j < blocks.length && cols.length < 3 && blocks[j].lines.length === B.lines.length && numericBlock(blocks[j]); j++) cols.push(blocks[j]);
      }
      if (!cols.length) { B.lines.forEach(function (L) { out.push({ cells: [{ text: L.text, l: null, r: null, t: null, b: null }], zipped: false }); }); continue; }
      for (var r = 0; r < B.lines.length; r++) {
        var cells = [{ text: B.lines[r].text, l: null, r: null, t: null, b: null }];
        cols.forEach(function (C) { cells.push({ text: C.lines[r].text, l: null, r: null, t: null, b: null }); });
        out.push({ cells: cells, zipped: true });
      }
      i += cols.length;
    }
    return out.map(function (R) { var o = rowOut(R.cells); if (R.zipped) o.zipped = true; return o; });
  }
  /** The printed rows: cells whose vertical extents overlap by half the smaller height, and that do not overlap side by
      side, are one row. Lines without a box come right after the line ML Kit gave before them. */
  function buildRows(prep) {
    if (!prep.geo) return textRows(prep.lines);
    var cells = [], rows = [], i, j;
    prep.lines.forEach(function (L) {
      if (!L.box) return;
      cellsOf(L).forEach(function (c) { c.h = Math.max(1, c.b - c.t); c.cy = (c.t + c.b) / 2; c.line = L.i; cells.push(c); });
    });
    cells.sort(function (a, b) { return a.cy - b.cy || a.l - b.l; });
    for (i = 0; i < cells.length; i++) {
      var c = cells[i], best = null, bestOv = 0;
      for (j = rows.length - 1; j >= 0 && j >= rows.length - 12; j--) {
        var R = rows[j], ov = (Math.min(c.b, R.b) - Math.max(c.t, R.t)) / Math.min(c.h, R.b - R.t);
        if (ov < 0.5 || ov <= bestOv) continue;
        var clash = R.cells.some(function (o) { return Math.min(o.r, c.r) - Math.max(o.l, c.l) > 0.3 * Math.min(o.r - o.l, c.r - c.l); });
        if (!clash) { best = R; bestOv = ov; }
      }
      if (best) {
        var n = best.cells.length;
        best.cells.push(c);
        best.t = (best.t * n + c.t) / (n + 1); best.b = (best.b * n + c.b) / (n + 1);
      } else rows.push({ cells: [c], t: c.t, b: c.b });
    }
    rows.forEach(function (R, k) { R.key = (R.t + R.b) / 2; R.ord = 0; R.cells.sort(function (a, b) { return a.l - b.l; }); });
    var rowOfLine = {}, prev = null, ord = 0;
    rows.forEach(function (R) { R.cells.forEach(function (x) { if (!rowOfLine[x.line]) rowOfLine[x.line] = R; }); });
    prep.lines.forEach(function (L) {
      if (L.box) { prev = rowOfLine[L.i] || prev; return; }
      rows.push({ cells: [{ text: L.text, l: null, r: null, t: null, b: null }], key: prev ? prev.key : -1e15, ord: ++ord, nobox: true });
    });
    rows.sort(function (a, b) { return a.key - b.key || a.ord - b.ord; });
    return rows.map(function (R) { return rowOut(R.cells); });
  }
  /** rows(ocr) with how it was read: { rows, angle (degrees), geometry: 'boxes' | 'partial' | 'text' }. */
  function layout(ocr) {
    var prep = prepare(ocr);
    return {
      rows: buildRows(prep), angle: Math.round(prep.angle * 1800 / Math.PI) / 10,
      geometry: !prep.geo ? 'text' : prep.geo < prep.lines.length ? 'partial' : 'boxes'
    };
  }
  /** The OCR body (section 1 of the contract) as printed rows, top to bottom: [{ text, cells: [{ text, l, r, t, b }], t, b }].
      Coordinates are the straightened page's (turned around the image's centre); null when the line had no box. */
  function rows(ocr) { return layout(ocr).rows; }

  // ---------- receipts: what a row is ----------
  /** The chains the app knows (js/app/branches.js), as printed at the top of a receipt: French, Arabic, OCR misspellings. */
  var CHAINS = [
    { id: 'monoprix', re: /\bm[o0]n[o0]pr[i1l!]?x\b|\bmonopri\b|\u0645\u0648\u0646\u0648\u0628\u0631\u064a/ },
    { id: 'carrefour', re: /\bcar+ef+[o0]u?r\b|\u0643\u0627\u0631\u0641\u0648\u0631/ },
    { id: 'aziza', re: /\ba[z2][i1l]za\b|\u0639\u0632\u064a\u0632/ },
    { id: 'mg', re: /(^| )m ?g( |$)|\bmaga[sz][i1l]n gen[e]?ral[e]?\b|\u0627\u0644\u0645\u063a\u0627\u0632/ },
    { id: 'geant', re: /\bg[e3]ant\b|\u062c\u064a\u0627\u0646/ },
    { id: 'benyaghlane', re: /\bben ?yag?h?l[ae]n[e]?\b|\u0628\u0646 \u064a\u063a\u0644\u0627\u0646/ }
  ];
  function chainIn(k) {
    for (var i = 0; i < CHAINS.length; i++) if (CHAINS[i].re.test(k)) return CHAINS[i].id;
    return null;
  }
  /** The chain a header row names — not on an address or a phone row, where the name may be a street or a local shop's. */
  var K_ADDRESS = /\b(rue|avenue|av|route|rte|boulevard|bd|cite|lotissement|immeuble|residence|bp|tel|fax|gsm|adresse)\b/;
  function chainInHeader(k) { return K_ADDRESS.test(k) ? null : chainIn(k); }
  // Keywords, tested on the keywords form (kw): "S/TOTAL" is "s total", "N°" is "n", "M.F" is "m f".
  var K_FEE = /\b(timbres?|timbre fiscal|droits? de timbre|arrondi|arrondis)\b/;
  var K_TAX = /^(tva|t v a|taux|bases?|ht|h t|montant ht|total ht|tot ht|total tva|tot tva|taxes?|fodec|dont tva|dont)\b|\b(tva|t v a|h t|ht|hors taxes?)\b/;
  var TAX_TABLE = /^ *(?:[a-f]|t\d)? *\d{1,2}(?:[.,]\d{1,2})? ?%/i;
  var K_SUB = /\b(s total|ss total|sous total|stotal|soustotal|subtotal|sub total|s tot)\b/;
  var K_INFO = /^(carte fidelite|carte client|fidelite|points?|solde|cumul|nombre|nb|nbre|economies?|vous avez|cagnotte)\b|\b(nombre d articles|nombre articles|nb articles|nbre articles|points fidelite|vos economies|vous avez economise|economie realisee)\b|\b(total|tot|montant) (remises?|economies?|reductions?|avantages?|articles?|art|qte|quantites?|points?|fidelite)\b/;
  var K_PAY = /^(especes|espece|esp|cash|carte|cartes|cb|c b|tpe|ticket restaurant|tickets restaurant|ticket resto|tickets resto|pluxee|sodexo|cheque|cheques|chq|rendu|rendue|monnaie|a rendre|rendre|visa|mastercard|master card|bons? d achat|bon achat|avoir|paiement|reglement|regle|credit|virement|e dinar|edinar|mode de paiement|cheque cadeau|acompte)\b|\b(especes|rendu|monnaie|a rendre|pluxee|sodexo|tickets? restaurant|carte bancaire|tpe)\b/;
  var K_CHANGE = /\b(rendu|rendue|monnaie|a rendre|rendre)\b/;
  var K_TOTAL = /^(total|totale|totaux|tot|net a payer|net|a payer|montant|montant total|ttc|total ttc|montant ttc|net a regler|a regler|somme)\b|\b(net a payer|a payer|total ttc|montant ttc|total a payer|net a regler)\b/;
  var K_NOT_TOTAL = /\b(total|tot|montant) (ht|h t|tva|remises?|economies?|articles?|art|qte|quantites?|points?|reductions?|avantages?|fidelite)\b/;
  var K_CANCEL = /\b(annulation|annulations|annul|annule|annulee|correction|void|storno|retour|retours|rembourse|remboursement|remb)\b/;
  var K_DISC = /^(remise|remises|rem|promo|promotion|promos|reduction|reduc|ristourne|discount|rabais|coupon|bons? de reduction|avantage|offre|prix barre|economie immediate)\b/;
  var DISC_FILLER = /^(remises?|rem|promos?|promotions?|reductions?|reduc|ristournes?|discount|rabais|coupons?|bons?|avantages?|offres?|offert|prix|barre|economies?|immediate|instantanee?|fidelite|carte|clients?|speciale?|exceptionnelle|sur|articles?|art|des|les|caisse|magasin)$/;
  /** The words of a discount row's name besides the discount words: "PROMO BISCUIT" → "biscuit", "REMISE FIDELITE" → "". */
  function discRest(name) {
    return kw(name).split(' ').filter(function (w) { return w.length >= 3 && !/\d/.test(w) && !DISC_FILLER.test(w); }).join(' ');
  }
  var K_META = /^(tel|telephone|fax|gsm|mf|m f|mat fisc|matricule|rc|r c|rne|code tva|id fiscal|caisse|caissier|caissiere|hotesse|operateur|vendeur|ticket|n ticket|no ticket|num ticket|merci|bienvenue|www|http|https|date|heure|terminal|transaction|autorisation|copie|duplicata|siege|capital|email|e mail|a bientot|au revoir|tva intra)\b|\b(tel|fax|mf|m f|caisse|caissiere?|ticket|merci|bienvenue|www|http|a bientot|votre visite|date|heure)\b/;
  /** Header words that may also begin an article's name: noise only on a row without an amount. */
  var K_META_WEAK = /^(mat|identifiant|num|numero|client|code client|qte|qt|designation|libelle|article|articles|prix|p u|pu|adresse|magasin n|ref|reference|facture|site|horaires?|ouvert|conservez|echange|soit)\b/;
  var DATE_TIME = /(^|[^0-9])(\d{1,2}[\/.\-]\d{1,2}[\/.\-](?:\d{4}|\d{2})|\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}|(?:[01]?\d|2[0-3]) ?[:h] ?[0-5]\d)(?![0-9])/i;
  var CODE_RE = /^[*#]? ?(\d{4,14}) +(?=\S)/;
  var END_TAIL = /^(?: ?(?:dt|tnd|d|[a-f]|t\d{1,2}|tva ?\d{0,2}|\d{1,2}(?:[.,]\d{1,2})? ?%|\*+|=|\([a-z0-9]\)))* *$/i;
  var SPACED_END = /(^| )(-?)(\d{1,3}) (\d{3})(-?)((?: ?(?:dt|tnd|d|[a-f]|t\d|\*))*) *$/i;
  var QTY_RE = /(^|[^0-9a-z.,])(\d{1,4}(?:[.,]\d{1,3})?) ?(kgs?|grs?|g|l|lt|pcs?|pce|u|unites?)? ?[x\u00d7*@] ?(\d{1,6}[.,]\d{1,3})(?![0-9])(?![.,]\d)/i;
  var WEIGHT_RE = /(^|[^0-9a-z.,])(\d{1,3}[.,]\d{1,3}) ?(kgs?|grs?|g) ?(?:[x\u00d7*@] ?)?(\d{1,6}[.,]\d{1,3}) ?(?:dt|tnd|d)? ?(?:\/ ?|le |par )(?:kgs?|kilos?)(?![a-z])/i;
  var QTY_PREFIX = /^(\d{1,2}) ?(?:[x\u00d7*] ?)? (?=[a-z\u00c0-\u024f]{2})(?!(?:kgs?|grs?|g|l|lt|ltr|ml|cl|pcs?|x|u|unites?|%)(?![a-z]))/i;
  function numOf(s) { return Number(String(s).replace(',', '.')); }
  function letters(s) { var m = String(s).match(/[A-Za-z\u00c0-\u024f\u0600-\u06ff]/g); return m ? m.length : 0; }
  function cut(s, ranges) {
    var out = s;
    ranges.sort(function (a, b) { return b[0] - a[0]; }).forEach(function (r) { out = out.slice(0, r[0]) + ' ' + out.slice(r[1]); });
    return out;
  }
  function cleanName(s) {
    return s.replace(/[=@]+/g, ' ').replace(/(^| )[x\u00d7*]( |$)/gi, function (m, a, b, off, all) {
      // an "x" between a count and a size is the pack's multiplication sign ("6 X 1,5L", "1,5L X 6"): it stays,
      // so the size is read for the whole pack and not for one bottle
      var before = all.slice(0, off), after = all.slice(off + m.length);
      return /\d(?:[.,]\d+)? ?(?:kgs?|grs?|g|cl|ml|lt|ltr|l)?$/i.test(before) && /^\d/.test(after) ? ' x ' : ' ';
    }).replace(/^[\s*#.:;,_\-+\/]+|[\s*#.:;,_\-+=\/]+$/g, '')
      .replace(/\s+/g, ' ').trim();
  }
  function tol(v) { return Math.max(0.011, Math.abs(v) * 0.002); }

  /** One row of a receipt read: its kind, its amount at the end (end), its quantity (qty), its code and its name. */
  function analyseRow(text, noQty) {
    var rep = repairDigits(text), t = joinSpaces(rep.text), k = kw(t);
    var a = { text: text, k: k, fixed: rep.fixed, code: '', name: '', letters: 0, end: null, qty: null, cols: false, kind: '' };
    var body = t, m = CODE_RE.exec(t);
    if (m && !DATE_TIME.test(m[1] + ' ')) { a.code = m[1]; body = t.slice(m[0].length); }
    var amounts = scanAmounts(body), cuts = [], i;
    // a quantity: "2 x 1,350", "2X1.350 = 2.700", "1,245 kg x 1,800 DT/kg", "0.512 KG X 4.990"
    var qw = noQty ? null : WEIGHT_RE.exec(body), q = qw || (noQty ? null : QTY_RE.exec(body));
    if (q) {
      var qs = q.index + q[1].length, qe = q.index + q[0].length;
      if (qw || !SIZE_AFTER.test(body.slice(qe))) {
        var unitWord = (q[3] || '').toLowerCase(), qv = numOf(q[2]), unit = 'unit';
        if (/^(g|grs?)$/.test(unitWord)) { qv = qv / 1000; unit = 'kg'; } else if (/^kg/.test(unitWord)) unit = 'kg';
        else if (/^l/.test(unitWord)) unit = 'l';
        else if (!unitWord && /[.,]/.test(q[2])) unit = 'kg';
        if (qv > 0) { a.qty = { q: r3(qv), unit: unit, p: numOf(q[4]), dec: q[4].length - q[4].search(/[.,]/) - 1, s: qs, e: qe }; cuts.push([qs, qe]); }
      }
    }
    // the amount the row ends with (after the quantity, if any): tax letters, currency and "*" may follow it
    for (i = amounts.length - 1; i >= 0; i--) {
      var x = amounts[i];
      if (a.qty && x.s < a.qty.e) break;
      if (x.per || !END_TAIL.test(body.slice(x.e))) continue;
      a.end = x; cuts.push([x.s, body.length]);
      break;
    }
    // "PACK 6X0,33 3,990": a price without millimes that does not make the amount is part of the name
    if (a.qty && !qw && a.qty.unit === 'unit' && a.qty.dec < 3 &&
      (a.end ? !near(a.qty.q * a.qty.p, Math.abs(a.end.v), tol(a.end.v)) : letters(body.slice(0, a.qty.s)) >= 2)) return analyseRow(text, true);
    if (!a.end && !a.qty && (m = SPACED_END.exec(body)) && letters(body.slice(0, m.index)) >= 2) {
      var sv = Number(m[3] + '.' + m[4]), sneg = !!(m[2] || m[5]);
      a.end = { v: sneg ? -sv : sv, s: m.index + m[1].length, e: body.length, dec: 3, neg: sneg, cur: false, per: null, spaced: true };
      cuts.push([a.end.s, body.length]);
    }
    // columns: "… 2 1,350 2,700" (quantity, price, amount) or "… 1,350 2,700" (price, amount)
    if (a.end && !a.qty) {
      var before = body.slice(0, a.end.s), c3 = /(^| )(\d{1,4}(?:[.,]\d{1,3})?) +(\d{1,6}[.,]\d{1,3}) +$/.exec(before);
      var c2 = c3 ? null : /(^| )(\d{1,6}[.,]\d{1,3}) +$/.exec(before);
      if (c3 && numOf(c3[2]) > 0 && near(numOf(c3[2]) * numOf(c3[3]), Math.abs(a.end.v), tol(a.end.v))) {
        a.qty = { q: numOf(c3[2]), unit: /[.,]/.test(c3[2]) ? 'kg' : 'unit', p: numOf(c3[3]), s: c3.index + c3[1].length, e: before.length };
        a.cols = true; cuts.push([a.qty.s, a.qty.e]);
      } else if (c2 && numOf(c2[2]) > 0) {
        var ratio = Math.abs(a.end.v) / numOf(c2[2]), n = Math.round(ratio);
        if (n >= 1 && n <= 99 && Math.abs(ratio - n) < 0.002) {
          a.qty = { q: n, unit: 'unit', p: numOf(c2[2]), s: c2.index + c2[1].length, e: before.length };
          a.cols = true; cuts.push([a.qty.s, a.qty.e]);
        }
      }
    }
    var name = cleanName(cut(body, cuts));
    if (!a.qty && a.end && (m = QTY_PREFIX.exec(name)) && Number(m[1]) > 0) {
      a.qty = { q: Number(m[1]), unit: 'unit', p: null, prefix: true };
      name = cleanName(name.slice(m[0].length));
    }
    a.name = name; a.letters = letters(name);
    var nk = kw(name);
    if (!/[a-z0-9\u0600-\u06ff]/i.test(t)) a.kind = 'blank';
    else if (K_FEE.test(k)) a.kind = 'fee';
    else if (TAX_TABLE.test(t) || K_TAX.test(k)) a.kind = 'tax';
    else if (K_SUB.test(k)) a.kind = 'subtotal';
    else if (K_INFO.test(k)) a.kind = 'meta';
    else if (K_PAY.test(k)) a.kind = K_CHANGE.test(k) ? 'change' : 'payment';
    else if (K_TOTAL.test(k) && !K_NOT_TOTAL.test(k)) a.kind = 'total';
    else if (K_CANCEL.test(k)) a.kind = 'cancel';
    else if (K_DISC.test(nk) && (a.end || !a.qty)) a.kind = 'discount';
    else if (K_META.test(k) || (!a.end && (K_META_WEAK.test(k) || DATE_TIME.test(t)))) a.kind = 'meta';
    else if (a.qty && !a.qty.prefix && !a.cols) a.kind = 'qty';
    else if (a.end) a.kind = a.end.neg ? 'negative' : a.letters >= 2 ? 'item' : 'amount';
    else if (/^\d{8,14}$/.test(t.replace(/ /g, ''))) { a.kind = 'code'; a.code = t.replace(/ /g, ''); }
    else a.kind = a.letters >= 2 ? 'name' : 'junk';
    return a;
  }
  /** The words a total, payment or change label is made of: another word means the row may be an article ("TOTAL CLEAN", "CARTE SIM"). */
  var LABEL_WORD = /^(?:\d+|total|totale|totaux|tot|net|a|payer|regler|montant|somme|ttc|general|final|facture|ticket|tickets|achat|achats|caisse|dt|tnd|d|du|de|des|la|le|les|apres|avant|remise|remises|paye|paiement|reglement|regle|especes?|esp|cash|carte|cartes|cb|c|b|tpe|bancaire|bleue|visa|mastercard|master|card|cheques?|chq|restaurant|resto|pluxee|sodexo|bons?|avoir|credit|virement|e|dinar|edinar|mode|cadeau|acompte|rendu|rendue|monnaie|rendre|ht|tva|client|cliente|clients|recu|encaisse|euro)$/;
  function plainLabel(name) { return kw(name).split(' ').every(function (w) { return !w || LABEL_WORD.test(w); }); }
  /** Priority of a total row: "NET A PAYER" over "TOTAL TTC" over "TOTAL" over "MONTANT". */
  function totalRank(k) {
    if (/\b(net a payer|a payer|net a regler|a regler)\b/.test(k)) return 3;
    if (/\b(ttc)\b/.test(k)) return 2;
    if (/^(total|totale|totaux|tot|somme|montant total)\b/.test(k)) return 1;
    return 0;
  }
  var SMALL_WORDS = { de: 1, du: 1, des: 1, la: 1, le: 1, les: 1, a: 1, au: 1, aux: 1, et: 1, en: 1, par: 1, pour: 1, sur: 1, avec: 1, sans: 1 };
  /** Title Case for display: "LAIT DEMI ECREME 1L" → "Lait Demi Ecreme 1L", "HUILE D'OLIVE" → "Huile d'Olive". */
  function titleCase(s) {
    return str(s).split(' ').filter(Boolean).map(function (w, i) {
      if (/^[0-9]/.test(w)) return w.replace(/[A-Z]+/g, function (u) { return u === 'L' ? u : u.toLowerCase(); });
      var lw = w.toLowerCase();
      if (i > 0 && SMALL_WORDS[lw]) return lw;
      var up = lw.replace(/(^|[-'\u2019\/.])([a-z\u00e0-\u00ff])/g, function (x, p, c) { return p + c.toUpperCase(); });
      return i > 0 && /^[dl]['\u2019]/i.test(up) ? up.charAt(0).toLowerCase() + up.slice(1) : up;
    }).join(' ');
  }
  function daysIn(y, mo) { return new Date(y, mo, 0).getDate(); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  /** The receipt's date as 'YYYY-MM-DD': dd/mm/yyyy, dd/mm/yy, dd-mm-yyyy, dd.mm.yyyy or yyyy-mm-dd (digits repaired). A
      date after opts.today (plus a day) or more than five years before it is not the receipt's. */
  function dateIn(texts, today) {
    var lim = today ? U.parseDate(today) : null;
    for (var i = 0; i < texts.length; i++) {
      var t = latin(texts[i]).replace(/[0-9OolISB]{1,4}(?:[\/.\-][0-9OolISB]{1,4}){2}/g, function (x) {
        return x.replace(/[^0-9]/g, '').length >= 4 ? x.replace(/[OolISB]/g, function (c) { return LOOK[c]; }) : x;
      });
      var re = /(^|[^0-9])(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})(?![0-9])|(^|[^0-9.,])(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})(?![0-9])/g, m;
      while ((m = re.exec(t))) {
        var y = Number(m[2] || m[8]), mo = Number(m[3] || m[7]), d = Number(m[4] || m[6]);
        if (y < 100) y += 2000;
        if (y < 2000 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) continue;
        if (lim) {
          var dd = U.daysBetween(lim, new Date(y, mo - 1, d));
          if (dd > 1 || dd < -1830) continue;
        }
        return y + '-' + pad2(mo) + '-' + pad2(d);
      }
    }
    return null;
  }

  // ---------- receipts: the lines put together ----------
  var CHAIN_NAMES = { monoprix: 'Monoprix', carrefour: 'Carrefour', aziza: 'Aziza', mg: 'MG', geant: 'G\u00e9ant', benyaghlane: 'Ben Yaghlane' };
  function shopText(text) { return titleCase(cleanName(text)).replace(/\bMg\b/g, 'MG').replace(/\bM\.g\b/g, 'M.G'); }
  /** Do two names (keywords form) share a word of three letters or more? An empty name is like any name. */
  function similar(a, b) {
    if (!a || !b) return true;
    var B = ' ' + b + ' ';
    var A = a.split(' ').filter(function (w) { return w.length >= 3 && !/^\d/.test(w); });
    return !A.length || A.some(function (w) { return B.indexOf(' ' + w + ' ') !== -1; });
  }
  /** Are all the words of a (three letters or more) in b? An empty a is in any name. */
  function within(a, b) {
    var B = ' ' + b + ' ';
    return a.split(' ').filter(function (w) { return w.length >= 3 && !/^\d/.test(w); }).every(function (w) { return B.indexOf(' ' + w + ' ') !== -1; });
  }
  function weakName(name) { return !/[A-Za-z\u00c0-\u024f\u0600-\u06ff]{3}/.test(name); }
  /** The nearest row of an article (name and amount) within two rows of row i, before (dir -1) or after (+1); -1 if none. */
  function neighbour(A, i, dir) {
    for (var j = i + dir, n = 0; j >= 0 && j < A.length && n < 2; j += dir) {
      if (A[j].kind === 'item') return j;
      if (A[j].kind !== 'blank' && A[j].kind !== 'junk') n++;
    }
    return -1;
  }

  /** Reads a receipt: { shop: { text, chain } | null, date, items: [{ raw, name, qty, unit, unitPrice, amount, discount,
      code, confidence, row }], total, itemsSum, totalMatches, warnings } — and subtotal, fees (stamp duty, rounding),
      receiptDiscount (on the whole receipt), returns, and totalExplained: the lines make the total once those are counted.
      amount: what was paid for the line, after a discount line under it; unitPrice: the price per unit or per kg as
      printed (or the amount over the quantity); a line without a quantity is one article (qty 1, unit 'unit').
      totalMatches: |itemsSum - total| <= 0.005 (amounts are whole millimes, so the test allows for rounding).
      opts.today ('YYYY-MM-DD'): a date after it, or five years before it, is not the receipt's. */
  function parseReceipt(ocr, opts) {
    opts = opts || {};
    var lay = layout(ocr), R = lay.rows, A = R.map(function (row) { return analyseRow(row.text); }), i, a, ch;
    var firstItem = A.length;
    for (i = 0; i < A.length; i++) if (/^(item|qty|negative|amount)$/.test(A[i].kind)) { firstItem = i; break; }
    // the shop: a chain named above the first article (its line as printed, or the chain's name when the line is a
    // greeting or an address: "BIENVENUE CHEZ …", "WWW.…"), else in a footer line ("MERCI …")
    var shop = null;
    for (i = 0; i < Math.min(firstItem, 15) && !shop; i++) {
      if ((ch = chainInHeader(A[i].k))) { shop = { text: A[i].kind === 'meta' ? CHAIN_NAMES[ch] : shopText(R[i].text), chain: ch }; A[i].kind = 'meta'; }
    }
    for (i = firstItem; i < A.length && !shop; i++) {
      if (A[i].kind === 'meta' && (ch = chainIn(A[i].k))) shop = { text: CHAIN_NAMES[ch], chain: ch };
    }
    // quantity lines without their own amount: under their article (most receipts) or above it
    var after = 0, before = 0, want;
    for (i = 0; i < A.length; i++) {
      a = A[i];
      if (a.kind !== 'qty' || a.end || a.letters >= 2) continue;
      want = a.qty.q * a.qty.p;
      var pj = neighbour(A, i, -1), nj = neighbour(A, i, 1);
      if (pj >= 0 && near(A[pj].end.v, want, tol(want))) after++;
      if (nj >= 0 && near(A[nj].end.v, want, tol(want))) before++;
    }
    var qtyBefore = before > after, codeBefore = false;
    for (i = 0; i < A.length; i++) if (A[i].kind === 'code') { codeBefore = i < firstItem; break; }
    // a shop that is not a chain: a name in the first rows — not the name the first article needs (a photo of the
    // articles alone: "BANANE" / "0,512 KG X 4,990" / "2,555")
    var fk = firstItem < A.length ? A[firstItem] : null;
    var needsName = !!fk && (fk.kind === 'amount' || (fk.kind === 'qty' && fk.letters < 2 && (!!fk.end || !qtyBefore)));
    for (i = 0; i < Math.min(firstItem, 6) && !shop; i++) {
      if (needsName && firstItem - i <= 2) break;
      if (A[i].kind === 'name' && A[i].letters >= 3 && !A[i].end) { shop = { text: shopText(R[i].text), chain: null }; A[i].kind = 'meta'; }
    }

    var items = [], st = 'head', pend = null, pq = null, wait = null, cancelNext = false, last = null, lastRow = -1, pendCode = '';
    var fees = 0, gdisc = 0, returns = 0, subtotal = null, totals = [], paid = 0, change = 0, orphans = 0, lostQty = 0, voided = 0;
    function make(i, nameRow, name, amount, a) {
      return { raw: [], name: name, qty: null, unit: null, unitPrice: null, amount: r3(amount), discount: 0, code: a.code || '', row: nameRow,
        lastRow: i, qtyKnown: false, repaired: a.fixed > 0, computed: false, mismatch: false, loose: !!R[i].zipped };
    }
    function push(it) {
      if (pendCode && !it.code) it.code = pendCode;
      pendCode = ''; items.push(it); last = it; lastRow = it.lastRow; st = 'items'; pend = null;
    }
    function setQty(it, q) {
      it.qty = q.q; it.unit = q.unit; it.qtyKnown = true;
      if (fin(q.p)) {
        it.unitPrice = r3(q.p);
        if (!near(q.q * q.p, it.amount + it.discount, tol(it.amount))) it.mismatch = true;
      } else if (q.q > 0) it.unitPrice = r3((it.amount + it.discount) / q.q);
    }
    function addRow(it, i) { it.raw.push(R[i].text); it.lastRow = lastRow = i; if (A[i].fixed) it.repaired = true; }
    function voidItem(av, name, strict) {
      var key = kw(name);
      for (var j = items.length - 1; j >= 0; j--) {
        var it = items[j];
        if (!near(it.amount + it.discount, av) && !near(it.amount, av)) continue;
        if (strict ? !key || !similar(key, kw(it.name)) : !similar(key, kw(it.name))) continue;
        items.splice(j, 1); voided++;
        last = items[items.length - 1] || null; lastRow = last ? last.lastRow : -1;
        return true;
      }
      return false;
    }
    function discount(it, av, i) { it.discount = r3(it.discount + av); it.amount = r3(it.amount - av); addRow(it, i); }
    function item(i, a) {
      var it = make(i, i, a.name, a.end.v, a);
      it.raw = [R[i].text];
      if (a.qty) setQty(it, a.qty);
      else if (pq && pq.own === null && i - pq.i <= 2) {
        if (near(pq.qty.q * pq.qty.p, it.amount, tol(it.amount))) { setQty(it, pq.qty); it.raw.unshift(R[pq.i].text); pq = null; }
        else if (pq.prev && !pq.prev.qtyKnown) { setQty(pq.prev, pq.qty); pq.prev.raw.push(R[pq.i].text); pq = null; }
      }
      if (cancelNext) { cancelNext = false; voidItem(it.amount, a.name); pend = null; return; }
      push(it);
    }
    function qtyRow(i, a) {
      var q = a.qty, own = a.end ? a.end.v : null, it;
      want = r3(q.q * q.p);
      if (a.letters >= 2) { // "BANANE 0,512 KG X 4,990 2,555": the article on one row
        it = make(i, i, a.name, own !== null ? own : want, a);
        it.raw = [R[i].text]; setQty(it, q); it.computed = own === null;
        push(it);
        if (own === null) wait = { it: it, i: i };
        return;
      }
      if (own !== null) {
        if (pend && i - pend.i <= 2) {
          it = make(i, pend.i, pend.name, own, pend.a); it.raw = [R[pend.i].text, R[i].text]; setQty(it, q);
          if (a.fixed) it.repaired = true;
          push(it); return;
        }
        if (last && !last.qtyKnown && i - lastRow <= 2 && near(last.amount + last.discount, own, tol(own))) { setQty(last, q); addRow(last, i); return; }
        if (pq) lostQty++;
        pq = { i: i, qty: q, own: own, prev: null }; return;
      }
      var prevOk = !!last && !last.qtyKnown && i - lastRow <= 2 && near(last.amount + last.discount, want, tol(want));
      if (pend && i - pend.i <= 2) {
        it = make(i, pend.i, pend.name, want, pend.a); it.raw = [R[pend.i].text, R[i].text]; setQty(it, q); it.computed = true;
        if (a.fixed) it.repaired = true;
        push(it); wait = { it: it, i: i }; return;
      }
      if (prevOk && !qtyBefore) { setQty(last, q); addRow(last, i); return; }
      if (qtyBefore || !last || last.qtyKnown || i - lastRow > 2) {
        if (pq) lostQty++;
        pq = { i: i, qty: q, own: null, prev: prevOk ? last : null }; return;
      }
      // under an article whose amount it does not make: the article one or two rows up that it does make takes it
      for (var k = items.length - 2; k >= 0 && i - items[k].lastRow <= 2; k--) {
        if (!items[k].qtyKnown && near(items[k].amount + items[k].discount, want, tol(want))) {
          setQty(items[k], q); items[k].raw.push(R[i].text); if (A[i].fixed) items[k].repaired = true;
          return;
        }
      }
      setQty(last, q); last.mismatch = true; addRow(last, i); // else: under an article whose amount it does not make
    }
    function amountRow(i, a) {
      if (wait && i - wait.i <= 1) { // "LAIT" / "2 x 1,350" / "2,700"
        var w = wait.it;
        if (!near(w.amount, a.end.v, tol(a.end.v))) w.mismatch = true;
        w.amount = a.end.v; w.computed = false; addRow(w, i); wait = null; return;
      }
      if (pend && i - pend.i <= 2) { // a name, and its price on the row under it
        var it = make(i, pend.i, pend.name, a.end.v, pend.a); it.raw = [R[pend.i].text, R[i].text];
        if (a.fixed) it.repaired = true;
        it.loose = true; push(it); return;
      }
      orphans++;
    }

    for (i = 0; i < A.length; i++) {
      a = A[i];
      var v = a.end ? a.end.v : null, av = v === null ? null : Math.abs(v), kind = a.kind;
      if (wait && i - wait.i > 1) wait = null;
      if (st === 'tail' && /^(item|qty|negative|amount|name|discount|cancel|code)$/.test(kind)) continue;
      if (!/^(blank|junk|qty|amount|code|name)$/.test(kind)) pend = null;
      // an article named like a total or a payment ("TOTAL CLEAN" detergent, "CARTE SIM") whose amount is not what the lines
      // make: an article, not the end of the receipt
      if ((kind === 'total' || kind === 'payment' || kind === 'change') && v !== null && st !== 'tail' && a.letters >= 2 && !plainLabel(a.name)) {
        var sofar = U.sum(items, function (x) { return x.amount; });
        if (!near(sofar, av, tol(av)) && !near(r3(sofar + fees - gdisc - returns), av, tol(av))) kind = 'item';
      }
      switch (kind) {
        case 'fee': if (v !== null) fees = r3(fees + v); break;
        case 'subtotal': if (v !== null) { subtotal = v; if (st !== 'tail') st = 'sub'; } break;
        case 'total': if (v !== null) { totals.push({ v: v, rank: totalRank(a.k), fixed: a.fixed }); st = 'tail'; } break;
        case 'payment': if (v !== null) { paid = r3(paid + av); if (st !== 'head') st = 'tail'; } break;
        case 'change': if (v !== null) { change = r3(change + av); if (st !== 'head') st = 'tail'; } break;
        case 'cancel':
          if (v === null) cancelNext = true;
          else if (!voidItem(av, a.name)) returns = r3(returns + av);
          break;
        case 'discount':
          if (v === null) break;
          var rest = a.end.neg || st === 'sub' ? '' : discRest(a.name);
          // "PROMO BISCUIT 1,200": an article sold under a promotion — unless every word of it is in the article above ("REMISE LAIT 0,200")
          if (rest && !(last && i - lastRow <= 2 && within(rest, kw(last.name)) && av < last.amount + EPS)) item(i, a);
          else if (st === 'sub' || !last || av > last.amount + EPS) gdisc = r3(gdisc + av);
          else discount(last, av, i);
          break;
        case 'negative':
          if (cancelNext) { cancelNext = false; if (!voidItem(av, a.name)) returns = r3(returns + av); }
          else if (voidItem(av, a.name, true)) { /* the same article again with a minus: cancelled */ }
          else if (last && st === 'items' && i - lastRow <= 2 && !a.name && near(last.amount, av)) voidItem(av, '');
          else if (last && st === 'items' && i - lastRow <= 2 && av < last.amount + EPS) discount(last, av, i);
          else if (st === 'sub' || !last) gdisc = r3(gdisc + av);
          else returns = r3(returns + av);
          break;
        case 'qty': qtyRow(i, a); break;
        case 'item': item(i, a); break;
        case 'amount': amountRow(i, a); break;
        case 'name':
          if (pq && pq.own !== null && i - pq.i <= 2) {
            var it = make(i, i, a.name, pq.own, a); it.raw = [R[pq.i].text, R[i].text]; setQty(it, pq.qty);
            pq = null; push(it);
          } else pend = { i: i, name: a.name, a: a };
          break;
        case 'code':
          if (codeBefore) pendCode = a.code; else if (last && !last.code) last.code = a.code;
          break;
        default: break; // blank, junk, meta, tax
      }
    }
    if (pq) lostQty++;

    var warnings = [], total = null, totalFixed = false;
    if (totals.length) {
      var best = totals[0];
      totals.forEach(function (x) { if (x.rank > best.rank) best = x; });
      total = best.v; totalFixed = best.fixed > 0;
    }
    if (total === null && subtotal !== null) { total = subtotal; warnings.push('No total was found: the subtotal is used.'); }
    else if (total === null && paid > 0 && paid > change) { total = r3(paid - change); warnings.push('No total was found: the payments are used.'); }
    var itemsSum = r3(U.sum(items, function (it) { return it.amount; }));
    var expected = r3(itemsSum + fees - gdisc - returns);
    var totalMatches = total !== null && near(itemsSum, total);
    var totalExplained = totalMatches || (total !== null && near(expected, total));
    var repaired = totalFixed, mism = [];
    var out = items.map(function (it) {
      var c = 3;
      if (it.repaired || it.computed || it.loose) c = 2;
      if (it.mismatch || weakName(it.name)) c = 1;
      if (c === 3 && !totalExplained) c = 2;
      if (it.repaired) repaired = true;
      var name = titleCase(it.name);
      if (it.mismatch) mism.push('Check "' + name + '": ' + U.round(it.qty, 3) + ' x ' + fmt(it.unitPrice) + ' DT is not ' + fmt(it.amount + it.discount) + ' DT.');
      var known = it.qtyKnown;
      return {
        // qtyKnown: a quantity was printed and it makes the amount; without it qty is the placeholder "1 piece" (or a quantity to check)
        raw: it.raw.join(' | '), name: name, qty: known ? it.qty : 1, unit: known ? it.unit : 'unit', qtyKnown: !!known && !it.mismatch,
        unitPrice: known ? it.unitPrice : r3(it.amount + it.discount), amount: r3(it.amount), discount: r3(it.discount),
        code: it.code, confidence: c === 3 ? 'high' : c === 2 ? 'medium' : 'low', row: it.row
      };
    });
    if (!out.length) warnings.unshift('No article lines were found. Try again with the whole receipt flat and well lit.');
    else if (total === null) warnings.push('No total was found on the receipt.');
    else if (!totalExplained) warnings.push('The lines add up to ' + fmt(itemsSum) + ' DT, the receipt total is ' + fmt(total) + ' DT.');
    else if (!totalMatches && fees > 0) warnings.push('The receipt adds ' + fmt(fees) + ' DT of stamp duty or rounding to the lines.');
    if (returns > 0) warnings.push('A return of ' + fmt(returns) + ' DT is not counted as an article.');
    if (gdisc > 0) warnings.push('A discount of ' + fmt(gdisc) + ' DT on the whole receipt is not shared among the lines.');
    mism.slice(0, 3).forEach(function (w) { warnings.push(w); });
    if (repaired) warnings.push('Some digits were unclear and were corrected: check the amounts.');
    if (orphans) warnings.push(orphans === 1 ? 'One amount without a name was left out.' : orphans + ' amounts without a name were left out.');
    if (lostQty) warnings.push(lostQty === 1 ? 'One quantity line could not be matched to an article.' : lostQty + ' quantity lines could not be matched to an article.');
    if (lay.geometry === 'text' && out.length) warnings.push('The text came without positions: check that each price is on the right line.');
    else if (lay.geometry === 'partial' && out.length) warnings.push('Some lines came without positions: check that each price is on the right line.');
    return {
      shop: shop, date: dateIn(R.map(function (r) { return r.text; }), opts.today), items: out,
      total: total, itemsSum: itemsSum, totalMatches: totalMatches, warnings: warnings,
      subtotal: subtotal, fees: r3(fees), receiptDiscount: gdisc, returns: returns, totalExplained: totalExplained
    };
  }

  // ---------- shelf price tags ----------
  var T_UNIT = /\b(prix au|prix du|prix par|prix le|le|la|par|au|les) (kg|kilo|kilogramme|litre|l|lt|100 ?g|100 ?gr|100 ?ml|piece|unite)\b|\b(prix unitaire|p u|pu|prix kg|prix l|prix litre)\b/;
  var T_OLD = /\b(au lieu de|au lieu|ancien prix|ancien|prix normal|avant|prix initial|prix habituel|prix barre|prix de reference)\b/;
  var T_PROMO = /\b(promo|promotion|promos|remise|reduction|offre|offre speciale|soldes?|prix choc|super prix|bon plan)\b/;
  var T_NOT_NAME = /^(prix|promo|promotion|offre|remise|reduction|soldes?|au lieu|ancien|avant|le kg|le litre|dt|tnd|d|ean|code|ref|reference|art|article|origine|categorie|cat|calibre|variete|date|valable|du|jusqu|tva|ttc|p u|pu|unite|piece|poids|net|contenance|lot)\b/;
  var CUR_WORD = /^(?:d\.? ?t\.?|t\.?n\.?d\.?|dt|tnd|d|\u062f\.? ?\u062a\.?|\u062f\u064a\u0646\u0627\u0631)$/i;
  var LABEL_WORDS = { bio: 1, promo: 1, nouveau: 1, nouvelle: 1, new: 1, offre: 1, prix: 1, extra: 1, premium: 1, light: 1, classic: 1, classique: 1, special: 1 };
  /** Is `code` an EAN-8 or EAN-13 whose check digit is right? */
  function eanOk(code) {
    if (typeof code !== 'string' || !/^(\d{8}|\d{13})$/.test(code)) return false;
    var sum = 0, n = code.length;
    for (var i = n - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(code.charAt(i)) * w;
    return (10 - sum % 10) % 10 === Number(code.charAt(n - 1));
  }
  /** The first EAN-13 (else EAN-8) with a valid check digit in the texts: digits in one run or in groups ("6 191234 567890"). */
  function barcodeIn(texts) {
    var found8 = null;
    for (var i = 0; i < texts.length; i++) {
      var t = repairDigits(latin(texts[i])).text, runs = t.match(/\d[\d ]{6,20}\d/g) || [];
      for (var j = 0; j < runs.length; j++) {
        var parts = [runs[j].replace(/ /g, '')].concat(runs[j].split(' '));
        for (var k = 0; k < parts.length; k++) {
          if (eanOk(parts[k]) && parts[k].length === 13) return parts[k];
          if (!found8 && eanOk(parts[k])) found8 = parts[k];
        }
      }
    }
    return found8;
  }
  function boxH(x) { return x ? x.b - x.t : 0; }
  /** The base of a unit price from its label ("Prix au kg", "le litre", "P.U.", "au 100 g") and the factor to it. */
  function unitBaseOf(ctx, per) {
    if (/\b100 ?(g|gr)\b/.test(ctx)) return { base: 'kg', f: 10 };
    if (/\b100 ?ml\b/.test(ctx)) return { base: 'l', f: 10 };
    if (per) return { base: per, f: 1 };
    if (/\b(kg|kilo|kilogramme)\b/.test(ctx)) return { base: 'kg', f: 1 };
    if (/\b(litre|l|lt)\b/.test(ctx)) return { base: 'l', f: 1 };
    return { base: 'unit', f: 1 };
  }

  /** Reads a shelf price tag: { name, brand, price, oldPrice, packQty, packUnit, unitPrice, unitBase, loose, promoPct,
      barcode, confidence, warnings }.
      - price: the most prominent amount (word-box height), big dinars and small millimes read together ("1" "350" is
        1.350), "DT", "TND" and "د.ت" allowed; unitPrice from "Prix au kg", "le kg", "/kg", "Prix au litre", "P.U.",
        "au 100 g" (given per kg), else the price over the size; loose: the price itself is per kg or per litre.
      - oldPrice from "au lieu de", "ancien prix", "prix normal", "avant", or a second, higher amount on a promotion tag;
        promoPct as printed ("-20%"), else from the old price. barcode: an EAN-8 or EAN-13 with a valid check digit.
      - name: the most prominent text that is not a price or a label; brand: a short line of its own beside the name, or
        one of opts.brands named on the tag. Strings are '' and numbers null when not read. */
  function parseTag(ocr, opts) {
    opts = opts || {};
    var prep = prepare(ocr), lines = prep.lines, hs = [], warnings = [], i;
    lines.forEach(function (L) { if (L.box) hs.push(boxH(L.box)); });
    var medH = U.median(hs) || 0, geo = prep.geo > 0;
    // atoms: the words with a box (or the whole line when its words have none), digits repaired
    var atoms = [];
    lines.forEach(function (L) {
      var ws = L.wbox.length && L.wbox.every(function (W) { return W.box; }) ? L.wbox : null;
      if (ws) ws.forEach(function (W, j) { var r = repairDigits(W.text); atoms.push({ text: joinSpaces(r.text), fixed: r.fixed, box: W.box, h: boxH(W.box), L: L, j: j, n: ws.length }); });
      else { var r2 = repairDigits(L.text); atoms.push({ text: joinSpaces(r2.text), fixed: r2.fixed, box: L.box, h: boxH(L.box), L: L, j: 0, n: 1, whole: true }); }
    });
    /** The word printed just right of `x` (box: its box, or the box of a dinars-and-millimes pair) on the same band, in
        any line ("DT" is often a line of its own); without boxes, the next word of the line. */
    function nextAtom(x, box) {
      var k;
      if (!box) { for (k = 0; k < atoms.length; k++) if (atoms[k].L === x.L && atoms[k].j === x.j + 1) return atoms[k]; return null; }
      var h = box.b - box.t, cy = (box.t + box.b) / 2, best = null, bd = Infinity;
      for (k = 0; k < atoms.length; k++) {
        var o = atoms[k];
        if (o === x || !o.box || o.box.l < box.r - 0.2 * h) continue;
        var gap = o.box.l - box.r;
        if (gap > 1.5 * h || Math.abs((o.box.t + o.box.b) / 2 - cy) > 0.5 * h) continue;
        if (gap < bd) { bd = gap; best = o; }
      }
      return best;
    }
    /** "le kg", "/kg", "le litre" printed under the price, as on fruit and vegetable labels: 'kg' | 'l' | null. */
    function perBelow(box) {
      var h = box.b - box.t, out = null;
      lines.forEach(function (O) {
        if (out || !O.box || O.box.t < box.b - 0.3 * boxH(O.box) || O.box.t - box.b > 0.8 * h) return;
        if (O.box.r < box.l - 0.5 * h || O.box.l > box.r + 0.5 * h) return;
        var k = kw(O.text).replace(/^(dt|tnd|d) /, '');
        var m = /^(?:prix )?(?:(?:le|la|par|au|du) )?(kg|kilo|kilogramme|litre)$/.exec(k) || /^(?:le|la|par|au|du) (l|lt)$/.exec(k);
        if (m) out = /^k/.test(m[1]) ? 'kg' : 'l';
      });
      return out;
    }
    var cands = [];
    function add(v, h, x, extra) {
      if (!(v > 0) || v >= 100000) return;
      var last = extra && extra.last ? extra.last : x, box = x.box;
      if (box && last.box && last !== x) box = { l: box.l, t: Math.min(box.t, last.box.t), r: last.box.r, b: Math.max(box.b, last.box.b) };
      var nx = nextAtom(last, box), cur = !!(extra && extra.cur), per = extra && extra.per ? extra.per : null;
      if (nx && CUR_WORD.test(nx.text.replace(/\/.*$/, ''))) {
        cur = true;
        var pm = /\/ ?(kg|kilo|l|litre|lt)/i.exec(nx.text);
        if (pm) per = /^k/i.test(pm[1]) ? 'kg' : 'l';
        nx = nextAtom(nx, nx.box);
      }
      if (nx && !per) { var pn = /^(?:\/ ?|le |par )?(kg|kilo|l|litre|lt)$/i.exec(nx.text); if (pn) per = /^k/i.test(pn[1]) ? 'kg' : 'l'; }
      if (!per && box) per = perBelow(box);
      cands.push({ v: r3(v), h: h, L: x.L, cur: cur, per: per, fixed: x.fixed + (last !== x ? last.fixed : 0), top: x.box ? x.box.t : 0 });
    }
    // big dinars followed by small millimes ("1" then "350", "1," then "350", "4" then ",990DT")
    var used = {};
    atoms.forEach(function (A, ai) {
      if (!A.box || !/^\d{1,3}[.,]?$/.test(A.text)) return;
      var best = null, bd = Infinity;
      atoms.forEach(function (B, bi) {
        if (bi === ai || !B.box || used[bi]) return;
        var m = /^([.,])?(\d{3})(dt|tnd|d|\u062f\.?\u062a\.?)?\.?$/i.exec(B.text);
        if (!m) return;
        var gap = B.box.l - A.box.r, sepd = /[.,]$/.test(A.text) || !!m[1];
        if (gap < -0.3 * A.h || gap > 1.2 * A.h) return;
        var topOk = B.box.t >= A.box.t - 0.3 * A.h && B.box.t <= A.box.t + 0.6 * A.h;
        var midOk = Math.abs((B.box.t + B.box.b) / 2 - (A.box.t + A.box.b) / 2) <= 0.3 * A.h;
        if (!(topOk || midOk)) return;
        if (!(sepd || B.h <= 0.85 * A.h || gap <= 0.6 * A.h)) return;
        if (gap < bd) { bd = gap; best = { bi: bi, B: B, cur: !!m[3] }; }
      });
      if (best) {
        used[ai] = used[best.bi] = 1;
        add(Number(A.text.replace(/[.,]$/, '')) + Number(best.B.text.replace(/\D/g, '').slice(0, 3)) / 1000, A.h, A, { last: best.B, cur: best.cur });
      }
    });
    atoms.forEach(function (A, ai) {
      if (used[ai]) return;
      if (A.whole) { // a line without word boxes: every amount in it; "DT" may be the next line
        var nextL = lines[A.L.i + 1], nextT = nextL ? nextL.text : '';
        scanAmounts(A.text).forEach(function (x) {
          if (x.neg) return;
          var cur = x.cur, per = x.per;
          if (!cur && !A.box && /^ *$/.test(A.text.slice(x.e)) && CUR_WORD.test(nextT.replace(/\/.*$/, ''))) {
            cur = true;
            var pm = /\/ ?(kg|kilo|l|litre|lt)/i.exec(nextT);
            if (pm && !per) per = /^k/i.test(pm[1]) ? 'kg' : 'l';
          }
          cands.push({ v: Math.abs(x.v), h: A.h, L: A.L, cur: cur, per: per, fixed: A.fixed, top: A.box ? A.box.t : 0, at: x.s });
        });
        return;
      }
      var m = /^(.*?)(?:\/ ?(kg|kilo|l|litre|lt))?$/i.exec(A.text), core = m[1], per = m[2] ? (/^k/i.test(m[2]) ? 'kg' : 'l') : null;
      var hasCur = CUR_END.test(core);
      if (!/[.,]\d/.test(core) && !hasCur) {
        var nx = nextAtom(A, A.box);
        if (!(/^\d{1,4}$/.test(core) && nx && CUR_WORD.test(nx.text.replace(/\/.*$/, '')))) return;
      }
      var v = parseAmount(core);
      if (v !== null && v > 0) add(v, A.h, A, { cur: hasCur, per: per });
    });
    // what each amount is, from the words around it on its line, or from a label line just left of or above it
    function labelOf(L) {
      if (!L.box) return '';
      var best = null, bd = Infinity, lh = boxH(L.box);
      lines.forEach(function (O) {
        if (O === L || !O.box || letters(O.text) < 3 || scanAmounts(joinSpaces(repairDigits(O.text).text)).length) return;
        var h = boxH(O.box), dx = L.box.l - O.box.r, dy = L.box.t - O.box.b;
        var left = dx >= -h && dx <= 4 * h && Math.abs((O.box.t + O.box.b) / 2 - (L.box.t + L.box.b) / 2) <= Math.max(h, lh / 2);
        var above = dy >= -0.3 * h && dy <= 1.5 * h && O.box.r > L.box.l && O.box.l < L.box.r && h <= 1.2 * lh;
        if (!left && !above) return;
        var d = Math.max(0, left ? dx : dy);
        if (d < bd) { bd = d; best = O; }
      });
      return best ? kw(best.text) : '';
    }
    var promoText = lines.map(function (L) { return kw(L.text); }).join(' | '), isPromo = T_PROMO.test(promoText) || /-\s?\d{1,2}\s?%/.test(lines.map(function (L) { return L.text; }).join(' '));
    cands.forEach(function (c) {
      var own = kw(c.L.text), ctx = letters(own.replace(/\b(dt|tnd|d|kg|kilo|l|litre)\b/g, '')) >= 3 ? own : own + ' ' + labelOf(c.L);
      c.kind = c.per || T_UNIT.test(ctx) ? 'unit' : T_OLD.test(ctx) ? 'old' : 'main';
      c.ctx = ctx;
    });
    var mains = cands.filter(function (c) { return c.kind === 'main'; }), units = cands.filter(function (c) { return c.kind === 'unit'; });
    var olds = cands.filter(function (c) { return c.kind === 'old'; });
    function byProminence(a, b) {
      if (geo && Math.abs(a.h - b.h) > 0.08 * Math.max(a.h, b.h)) return b.h - a.h;
      if (a.cur !== b.cur) return a.cur ? -1 : 1;
      if (isPromo && a.v !== b.v) return a.v - b.v;
      return a.top - b.top;
    }
    mains.sort(byProminence);
    var main = mains[0] || null, loose = false, unitPrice = null, unitBase = null, fromUnit = false;
    if (!main && units.length) { // only a price per kg or per litre: a loose product
      main = units.slice().sort(byProminence)[0]; fromUnit = true;
      units = units.filter(function (c) { return c !== main; });
    }
    var price = main ? main.v : null;
    if (main && (main.per || fromUnit || /\b(le|la|par|au) (kg|kilo|litre)\b/.test(main.ctx))) {
      var ub = unitBaseOf(main.ctx, main.per);
      if (ub.base !== 'unit' && ub.f === 1) { loose = true; unitPrice = price; unitBase = ub.base; }
    }
    var oldPrice = null;
    if (olds.length) oldPrice = olds.slice().sort(function (a, b) { return b.v - a.v; })[0].v;
    else if (isPromo && price !== null) {
      mains.slice(1).forEach(function (c) { if (c.v > price && (!geo || c.h >= 0.35 * main.h) && (oldPrice === null || c.v > oldPrice)) oldPrice = c.v; });
    }
    if (oldPrice !== null && price !== null && oldPrice <= price + EPS) { oldPrice = null; warnings.push('The old price is not higher than the price: it was left out.'); }
    // name: the tallest text line that is not a price or a label, with the lines of about its height next to it
    var named = lines.filter(function (L) {
      var k = kw(L.text), t = joinSpaces(repairDigits(L.text).text);
      return letters(L.text) >= 3 && !scanAmounts(t).length && !T_NOT_NAME.test(k) && !T_UNIT.test(k) && !T_OLD.test(k) &&
        !/^(promo|promotion|offre|soldes?)\b/.test(k) && !/^-?\s?\d{1,2}\s?%/.test(L.text) && !barcodeIn([L.text]);
    });
    var anchor = null;
    named.forEach(function (L) { if (!anchor || (geo && boxH(L.box) > 1.1 * boxH(anchor.box))) anchor = L; });
    var nameLines = [], brand = '';
    if (anchor) {
      nameLines = [anchor];
      var ah = boxH(anchor.box);
      [-1, 1].forEach(function (dir) {
        var edge = anchor;
        for (var n = 0; n < 2; n++) {
          var nextL = null;
          named.forEach(function (L) {
            if (nameLines.indexOf(L) !== -1 || !L.box || !edge.box) return;
            var gap = dir < 0 ? edge.box.t - L.box.b : L.box.t - edge.box.b, h = boxH(L.box);
            if (gap < -0.3 * h || gap > 0.8 * Math.max(h, ah)) return;
            if (h < 0.75 * ah || h > 1.33 * ah) return;
            if (!nextL || Math.abs(L.box.t - edge.box.t) < Math.abs(nextL.box.t - edge.box.t)) nextL = L;
          });
          if (!nextL) break;
          if (dir < 0) nameLines.unshift(nextL); else nameLines.push(nextL);
          edge = nextL;
        }
      });
      // a brand: a short line of its own, in capitals, next to the name and smaller than it
      named.forEach(function (L) {
        if (brand || nameLines.indexOf(L) !== -1) return;
        var ws = L.text.split(' ');
        if (ws.length > 2 || !/^[A-Z\u00c0-\u00dc'&.\- ]+$/.test(L.text) || ws.some(function (w) { return LABEL_WORDS[kw(w)]; })) return;
        if (geo && L.box && anchor.box) {
          var first = nameLines[0].box, lastB = nameLines[nameLines.length - 1].box, h = boxH(L.box);
          var near1 = (L.box.b <= first.t + 0.3 * h && first.t - L.box.b <= 2 * ah) || (L.box.t >= lastB.b - 0.3 * h && L.box.t - lastB.b <= 2 * ah);
          if (!near1 || h > ah) return;
        }
        brand = titleCase(L.text);
      });
    }
    var name = titleCase(nameLines.map(function (L) { return cleanName(L.text); }).join(' '));
    var all = lines.map(function (L) { return L.text; });
    if (Array.isArray(opts.brands) && MATCH()) {
      var hay = all.join(' ');
      opts.brands.some(function (b) { if (b && MATCH().brandIn(hay, b, true)) { brand = String(b); return true; } return false; });
    }
    // size: from the name, else from a line with no price and no unit-price label ("Poids net : 500 g")
    var M = MATCH(), size = null;
    if (M) {
      size = M.parseSize(name);
      for (i = 0; i < lines.length && !(size && size.packQty); i++) {
        var lk = kw(lines[i].text);
        if (nameLines.indexOf(lines[i]) !== -1 || T_UNIT.test(lk) || scanAmounts(joinSpaces(repairDigits(lines[i].text).text)).length) continue;
        size = M.parseSize(lines[i].text);
      }
    }
    var packQty = null, packUnit = null;
    if (size && size.packQty > 0 && /^(g|kg|ml|cl|l|unit)$/.test(size.packUnit) && !loose) { packQty = size.packQty; packUnit = size.packUnit; }
    // the unit price printed on the tag, else the price over the size
    var printed = units.slice().sort(byProminence)[0] || null;
    if (printed && !loose) {
      var pb = unitBaseOf(printed.ctx, printed.per);
      unitPrice = r3(printed.v * pb.f); unitBase = pb.base;
    }
    var UN = UNITS();
    if (price !== null && packQty && UN) {
      var bq = UN.toBase(packQty, packUnit), computed = bq.qty > 0 ? r3(price / bq.qty) : null;
      if (unitPrice === null && computed !== null) { unitPrice = computed; unitBase = bq.base; }
      else if (computed !== null && unitBase === bq.base && Math.abs(computed - unitPrice) > 0.03 * Math.max(computed, unitPrice) + EPS) {
        warnings.push('The unit price on the tag does not match its price and size.');
      }
    }
    var pct = null, pm2 = /-\s?(\d{1,2})\s?%/.exec(all.join(' ')) || /(\d{1,2})\s?%\s*(?:de\s+)?(?:remise|reduction|offert|moins)/i.exec(all.join(' '));
    if (pm2) pct = Number(pm2[1]);
    else if (oldPrice !== null && price !== null) pct = Math.round((oldPrice - price) / oldPrice * 100);
    // how sure: a price clearly bigger than every other amount, a name, no repaired digit
    var conf = 'low';
    if (main) {
      var others = cands.filter(function (c) { return c !== main && c.kind !== 'old' && Math.abs(c.v - main.v) > EPS; });
      var clear = !geo ? main.cur : !others.length || others.every(function (c) { return main.h >= 1.25 * c.h; });
      // a price read from a unit-price label is sure only when it is also the tag's big text (a loose product's price)
      var big = !fromUnit || main.h >= 1.3 * medH;
      conf = geo && clear && name && !main.fixed && big ? 'high' : geo || main.cur ? 'medium' : 'low';
      if (geo && others.length && others.some(function (c) { return c.kind === 'main' && c.h >= 0.92 * main.h && c.v !== oldPrice; })) {
        warnings.push('Two prices on the tag look alike: check which one you pay.');
      }
      if (main.fixed) warnings.push('Some digits were unclear and were corrected: check the price.');
    } else warnings.unshift('No price was found on the tag.');
    if (!name) warnings.push("The product's name could not be read.");
    if (!geo && main) warnings.push('The text came without positions: check the price.');
    return {
      name: name, brand: brand, price: price, oldPrice: oldPrice, packQty: packQty, packUnit: packUnit, unitPrice: unitPrice,
      unitBase: unitBase, loose: loose, promoPct: pct, barcode: barcodeIn(all) || '', confidence: conf, warnings: warnings
    };
  }

  // ---------- which household product a receipt line is ----------
  /** Receipt abbreviations, in matching form: product-independent expansions (a prefix of a product's own word is
      found without them: "YAOU" is "yaourt", "VEG" is "végétale" when the product says so). */
  var ABBR = {
    lt: 'lait', ecr: 'ecreme', ecrem: 'ecreme', ecrm: 'ecreme', dem: 'demi', ent: 'entier', yrt: 'yaourt', yt: 'yaourt', yaou: 'yaourt',
    yaour: 'yaourt', yog: 'yaourt', nat: 'nature', choc: 'chocolat', chocol: 'chocolat', chclt: 'chocolat', bisc: 'biscuit', bsct: 'biscuit',
    hle: 'huile', hl: 'huile', huil: 'huile', veg: 'vegetale', veget: 'vegetale', tourn: 'tournesol', oliv: 'olive', from: 'fromage',
    frm: 'fromage', fromag: 'fromage', beur: 'beurre', marg: 'margarine', conf: 'confiture', confit: 'confiture', conc: 'concentre',
    concent: 'concentre', dbl: 'double', tom: 'tomate', har: 'harissa', sard: 'sardine', poul: 'poulet', esc: 'escalope', escal: 'escalope',
    bf: 'boeuf', spag: 'spaghetti', spagh: 'spaghetti', mac: 'macaroni', sem: 'semoule', semoul: 'semoule', far: 'farine', farin: 'farine',
    suc: 'sucre', sucr: 'sucre', caf: 'cafe', moul: 'moulu', less: 'lessive', lessiv: 'lessive', liq: 'liquide', vaiss: 'vaisselle',
    jav: 'javel', adouc: 'adoucissant', pap: 'papier', hyg: 'hygienique', toil: 'toilette', mouch: 'mouchoir', sav: 'savon',
    shamp: 'shampoing', shp: 'shampoing', dentif: 'dentifrice', min: 'minerale', miner: 'minerale', gaz: 'gazeuse', boiss: 'boisson',
    pdt: 'pomme de terre', cr: 'creme', crm: 'creme', fraich: 'fraiche', oef: 'oeuf', bgt: 'baguette', pt: 'petit', gd: 'grand',
    pqt: 'paquet', bte: 'boite', sach: 'sachet', conserv: 'conserve', surg: 'surgele', cafe: 'cafe'
  };
  var PREP_WORDS = { de: 1, du: 1, des: 1, d: 1, a: 1, au: 1, aux: 1, l: 1, la: 1, le: 1, en: 1, pour: 1 };
  var synWords = null;
  /** Every word of TS.synonyms (matching form): words that say what an article is, never a brand. */
  function synonymWords(M) {
    if (synWords) return synWords;
    synWords = {};
    var G = TS.synonyms && TS.synonyms.groups;
    if (Array.isArray(G)) G.forEach(function (g) { g.forEach(function (ph) { M.tokens(ph).forEach(function (w) { synWords[w] = 1; }); }); });
    return synWords;
  }
  function isSkeleton(r, p) {
    if (r.length < 2 || r.length >= p.length || r.charAt(0) !== p.charAt(0)) return false;
    for (var i = 1, j = 1; i < r.length; i++) {
      while (j < p.length && p.charAt(j) !== r.charAt(i)) j++;
      if (j >= p.length) return false;
      j++;
    }
    return r.length >= 3 || (!/[aeiouy]/.test(r) && p.length <= 5);
  }
  // Per call of matchItems / matchToPlan, the catalogue's shelf and TS.match's concept of each word are looked up once.
  var memoCat = null, memoConcept = null;
  function catOf(text) {
    var C = TS.catalog, k = '#' + text;
    if (!C || !text) return 'other';
    if (memoCat && memoCat.hasOwnProperty(k)) return memoCat[k];
    var v = C.classify(text).category;
    if (memoCat) memoCat[k] = v;
    return v;
  }
  function conceptOf(M, w) {
    var k = '#' + w;
    if (memoConcept && memoConcept.hasOwnProperty(k)) return memoConcept[k];
    var v = M.concept(w);
    if (memoConcept) memoConcept[k] = v;
    return v;
  }
  function memoised(fn) {
    memoCat = {}; memoConcept = {};
    try { return fn(); } finally { memoCat = null; memoConcept = null; }
  }
  /** A product prepared once: its words (matching form) by role, its head word, its category and its size. */
  function prepProduct(p, order) {
    var M = MATCH();
    var name = str(p && p.name), aliases = p && Array.isArray(p.aliases) ? p.aliases.filter(Boolean) : [];
    var nameW = M.tokens(name), varW = M.tokens(p && p.variant), brandW = M.tokens(p && p.brand);
    aliases.forEach(function (a) { M.tokens(a).forEach(function (w) { if (nameW.indexOf(w) === -1) nameW.push(w); }); });
    var size = p && p.packQty > 0 && p.packUnit ? { packQty: Number(p.packQty), packUnit: p.packUnit } : M.parseSize(name);
    return {
      src: p || {}, id: p && p.id !== undefined ? p.id : null, order: order, nameW: nameW, varW: varW, brandW: brandW,
      head: M.headOf(name), cat: catOf(name), base: size ? M.sizeBase(size) : null,
      forScore: { name: name, aliases: aliases, brand: str(p && p.brand), packQty: p && p.packQty, packUnit: p && p.packUnit, pref: { variant: str(p && p.variant) } }
    };
  }
  /** A receipt name in matching form, word by word: { w (as written), t (matching form, '' for small words, numbers and
      units), next }. "1/2" before a word is "demi". */
  function receiptWords(text) {
    var M = MATCH();
    var s = str(text).replace(/(^|[^0-9])1 ?\/ ?2(?! ?(?:kg|kgs|g|gr|l|lt|litre|cl|ml)(?![a-z]))/gi, '$1 demi ');
    var ws = M.normalise(s).split(' ').filter(Boolean);
    // "LT" after a number is a litre, at the start of a name the receipt's "lait"
    return ws.map(function (w, i) { return { w: w, t: M.tokens(w)[0] || (ABBR[w] && !/^\d/.test(ws[i - 1] || '') ? w : ''), next: ws[i + 1] || '' }; });
  }
  /** How well a receipt name is the product: the name's words lined up with the product's (same word, same concept, a
      prefix, a known abbreviation, the consonants of the word), brand words set aside, then TS.match.score on the name
      so rebuilt — the same scale and the same traps ("CHOC AU LAIT" is not "Lait"). null when no word lines up. */
  function scoreName(rw, P, sizeText) {
    var M = MATCH(), syn = synonymWords(M);
    var out = [], why = [], q = 1, hit = false, headAt = -1, brandHit = false, i, j;
    var roles = [['n', P.nameW], ['v', P.varW], ['b', P.brandW]];
    for (i = 0; i < rw.length; i++) {
      var r = rw[i].t, cr = r ? conceptOf(M, r) : '', word = { w: rw[i].w, role: '', i: i };
      if (r) {
        var found = null;
        for (j = 0; j < roles.length && !found; j++) {
          var list = roles[j][1];
          for (var k = 0; k < list.length && !found; k++) {
            var pw = list[k];
            if (r === pw || cr === conceptOf(M, pw)) found = { w: rw[i].w, role: roles[j][0], p: pw, q: 1 };
            else if (r.length >= 3 && pw.indexOf(r) === 0) found = { w: pw, role: roles[j][0], p: pw, q: 0.9, why: r + '=' + pw };
          }
        }
        if (!found && ABBR[r]) {
          var ex = ABBR[r], exT = M.tokens(ex)[0] || ex;
          for (j = 0; j < roles.length && !found; j++) {
            if (roles[j][1].some(function (pw) { return pw === exT || conceptOf(M, pw) === conceptOf(M, exT); })) found = { w: ex, role: roles[j][0], p: exT, q: 0.95, why: r + '=' + ex };
          }
          if (!found) word.w = ex; // a known abbreviation of another word: written out, so the rules see it
        }
        if (!found) {
          for (j = 0; j < roles.length && !found; j++) {
            for (var k2 = 0; k2 < roles[j][1].length && !found; k2++) {
              var pw2 = roles[j][1][k2];
              if (isSkeleton(r, pw2)) found = { w: pw2, role: roles[j][0], p: pw2, q: r.length >= 3 ? 0.75 : 0.6, why: r + '~' + pw2 };
            }
          }
        }
        if (found) {
          word.w = found.w; word.role = found.role; q *= found.q;
          if (found.why) why.push(found.why);
          if (found.role === 'n' || found.role === 'v') hit = true;
          if (found.role === 'n' && headAt === -1 && (found.p === P.head || conceptOf(M, found.p) === conceptOf(M, P.head))) headAt = out.length;
          if (found.role === 'b') brandHit = true;
        }
      }
      out.push(word);
    }
    if (!hit) return null;
    // brand words: the product's own brand; a plain word (no product word, no concept, no abbreviation) before the
    // article's head ("DELICE LAIT …"); after it, a plain word the catalogue files on the product's own shelf ("LAIT
    // DELICE 1L") — not one it files elsewhere ("HUILE … SAFIA" stays: a water brand says it may not be the oil)
    var brandWords = [], title = [], leadGuess = false;
    out.forEach(function (x, n) {
      var t = rw[x.i].t, plain = !x.role && !!t && !syn[t] && !ABBR[t] && conceptOf(M, t) === t, cat = plain ? catOf(x.w) : '';
      var unknownLead = plain && headAt > 0 && n < headAt && !PREP_WORDS[rw[x.i].next] &&
        !(UNITS() && UNITS().canon(t) === 'pack') && (cat === 'other' || cat === P.cat);
      var sameShelf = plain && headAt >= 0 && n > headAt && P.cat !== 'other' && cat === P.cat;
      // a first word the catalogue files on no shelf may be a brand ("ZINA LAIT") or another kind of article ("SAUCE TOMATES"):
      // a guess, so the match stays "possible"
      if (unknownLead && cat === 'other' && !x.role) leadGuess = true;
      if (x.role === 'b' || unknownLead || sameShelf) { brandWords.push(x.w); return; }
      title.push(x.w);
    });
    if (brandWords.length && !brandHit) why.push('brand?' + brandWords.join(' '));
    var item = { title: title.join(' '), brand: brandHit ? P.forScore.brand : brandWords.join(' '), sizeText: sizeText || '' };
    var m = M.score(P.forScore, null, item);
    var s = m.score - (1 - q) * 0.5;
    // the sizes, as a tie-breaker between products named alike
    var rs = M.parseSize(sizeText || ''), rb = rs ? M.sizeBase(rs) : null;
    if (rb && P.base && rb.base === P.base.base) {
      if (Math.abs(rb.qty - P.base.qty) < 1e-6) { s += 0.03; why.push('same size'); } else { s -= 0.05; why.push('other size'); }
    }
    if (brandHit) why.push('brand');
    if (leadGuess && s >= M.AUTO) { s = M.AUTO - 0.01; why.push('first word unknown'); }
    return { score: U.round(Math.max(0, Math.min(1, s)), 3), why: why.concat(m.reasons), title: item.title };
  }
  function itemName(it) { return typeof it === 'string' ? it : it ? str(it.name || it.raw) : ''; }
  function scoredFor(name, P) {
    var rw = receiptWords(name), out = [];
    P.forEach(function (p) {
      var s = scoreName(rw, p, name);
      if (s) out.push({ p: p, score: s.score, why: s.why });
    });
    return out.sort(function (a, b) { return b.score - a.score || a.p.order - b.p.order; });
  }

  /** Which household product each receipt item is: [{ index, productId | null, score (0..1), sure, alternatives:
      [productId, … up to 5], why }]. productId when the best score is at least TS.match.POSSIBLE; sure when it is at
      least TS.match.AUTO and no other product comes within 0.02 of it. products: [{ id, name, brand, variant, packQty,
      packUnit, aliases }]. */
  function matchItems(items, products) { return memoised(function () { return matchItemsNow(items, products); }); }
  function matchItemsNow(items, products) {
    var M = MATCH();
    var list = Array.isArray(items) ? items : [];
    if (!M) return list.map(function (it, index) { return { index: index, productId: null, score: 0, sure: false, alternatives: [], why: [] }; });
    var P = (Array.isArray(products) ? products : []).filter(function (p) { return p && p.name; }).map(prepProduct);
    return list.map(function (it, index) {
      var sc = scoredFor(itemName(it), P), best = sc[0] || null, second = sc[1] || null;
      var productId = best && best.score >= M.POSSIBLE ? best.p.id : null;
      var sure = !!best && best.score >= M.AUTO && !(second && best.score - second.score < 0.02);
      var alternatives = sc.filter(function (x) { return x.score >= 0.35 && x.p.id !== productId; }).slice(0, 5).map(function (x) { return x.p.id; });
      return { index: index, productId: productId, score: best ? best.score : 0, sure: sure, alternatives: alternatives, why: best ? best.why : [] };
    });
  }
  /** A receipt quantity in the trip line's unit when they measure the same thing (1.245 kg for a line in g is 1245;
      2 bottles of "1L" for a line in L is 2); else as on the receipt. */
  function qtyFor(it, line) {
    var UN = UNITS(), M = MATCH(), q = fin(it.qty) ? it.qty : null, u = it.unit || null;
    if (q === null || !UN || !line || !line.unit) return { qty: q, unit: u };
    var lc = UN.canon(line.unit), ld = lc ? UN.DEF[lc] : null;
    if (!ld || lc === u) return { qty: q, unit: u };
    var have = null;
    if (u === 'kg' || u === 'l') have = { qty: q, base: u };
    else if (u === 'unit' && M) { var sz = M.parseSize(itemName(it)), b = sz ? M.sizeBase(sz) : null; if (b) have = { qty: q * b.qty, base: b.base }; }
    if (have && have.base === ld.base && ld.f > 0) return { qty: r3(have.qty / ld.f), unit: line.unit };
    if (u === 'unit' && ld.base === 'unit') return { qty: r3(q / ld.f), unit: line.unit };
    return { qty: q, unit: u };
  }
  /** Puts receipt items on the trip's lines, one to one: a sure name before a possible one, then the closer amount to
      the line's expected one; a line takes one item at most. lines: [{ key, name, brand, variant, qty, unit, expected }].
      Returns { byKey: { key: { index, amount, qty, unit, sure, score } }, unmatched: [index …] }. sure: the name is a
      sure match and the amount is within 0.4 to 2.5 times the expected one. */
  function matchToPlan(items, lines) { return memoised(function () { return matchToPlanNow(items, lines); }); }
  function matchToPlanNow(items, lines) {
    var M = MATCH(), list = Array.isArray(items) ? items : [], byKey = {}, unmatched = [], pairs = [];
    var L = (Array.isArray(lines) ? lines : []).filter(function (l) { return l && l.key !== undefined && l.key !== null && l.name; });
    if (M) {
      var P = L.map(function (l, j) { var p = prepProduct({ id: l.key, name: l.name, brand: l.brand, variant: l.variant }, j); p.line = l; return p; });
      list.forEach(function (it, i) {
        var amt = it ? U.num(it.amount) : null;
        scoredFor(itemName(it), P).forEach(function (x) {
          if (x.score < M.POSSIBLE) return;
          var exp = U.num(x.p.line.expected);
          var close = exp > 0 && amt !== null ? Math.max(0, 1 - Math.abs(amt - exp) / Math.max(exp, Math.abs(amt))) : 0.5;
          pairs.push({ i: i, p: x.p, score: x.score, tier: x.score >= M.AUTO ? 2 : 1, key: x.score + 0.15 * close });
        });
      });
    }
    pairs.sort(function (a, b) { return b.tier - a.tier || b.key - a.key || a.i - b.i || a.p.order - b.p.order; });
    var usedItem = {}, usedLine = {};
    pairs.forEach(function (x) {
      var lk = '#' + x.p.id;
      if (usedItem[x.i] || usedLine[lk]) return;
      usedItem[x.i] = usedLine[lk] = 1;
      var it = list[x.i], amt = U.num(it.amount), exp = U.num(x.p.line.expected), conv = qtyFor(it, x.p.line);
      var plausible = !(exp > 0) || (amt > 0 && amt / exp >= 0.4 && amt / exp <= 2.5);
      byKey[x.p.id] = { index: x.i, amount: amt, qty: conv.qty, unit: conv.unit, sure: x.tier === 2 && plausible, score: x.score };
    });
    list.forEach(function (it, i) { if (!usedItem[i]) unmatched.push(i); });
    return { byKey: byKey, unmatched: unmatched };
  }

  // ---------- shop flyers and catalogue pages ----------
  /** Lower case without accents, one character for one, so a range found in it is the same range in the text. */
  function fold(s) {
    if (/^[\x00-\x7f]*$/.test(s)) return s.toLowerCase();
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i), d = c.normalize ? c.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c;
      d = d.toLowerCase();
      out += d.length === 1 ? d : c;
    }
    return out;
  }
  // Tested on the folded text; group 1 is the character before the phrase (or the start).
  function fre(body) { return new RegExp('(^|[^a-z0-9])(?:' + body + ')(?![a-z0-9])', 'g'); }
  var F_COND = fre([
    '(?:avec |sur |prix |offre )?(?:la |votre |ma |sa )?carte (?:de |)(?:fidelite|client|privilege|adherent)s?',
    'prix carte', 'avec (?:la |votre |ma )?carte',
    '(?:le |la )?\\d ?(?:eme|e|ieme) (?:produit |article )?(?:a |au prix de )?-? ?\\d{1,2} ?%',
    '-? ?\\d{1,2} ?% sur (?:le |la )?\\d ?(?:eme|e|ieme)(?: produit| article)?',
    '\\d{1,2} achetes? ?[=+,:]? ?(?:le |la )?\\d{1,2}(?: ?eme)? (?:offerte?s?|gratuite?s?)',
    '\\d ?\\+ ?\\d(?: offerte?s?| gratuite?s?)?', '\\d{1,2} pour (?:le prix de )?\\d{1,2}(?![.,]?\\d)', '(?:lot|pack) de \\d{1,2}', 'les \\d{1,2}(?= pour)'
  ].join('|'));
  var F_PCT = /(^|[^0-9a-z])-\s?(\d{1,2})\s?%|(^|[^0-9a-z.,])(\d{1,2})\s?%\s(?:de\s)?(?:remise|reduction|moins|offerte?s?|gratuite?s?)/g;
  var F_PER = fre('(?:prix |soit )?(?:le|la|par|au|du) (?:kg|kilo|kilogramme|litre)s?|\\/ ?(?:kgs?|kilo|l|lt|litre)|(?:le|la|par) (?:l|lt)');
  var F_PER_UNIT = fre("(?:la|par|l'|l ) ?(?:piece|pce|unite|boite|barquette|botte|paquet|sachet|bouteille)s?");
  var F_OLD = fre('au lieu de|au lieu|prix normal|ancien prix|prix initial|prix habituel|prix de reference|prix barre|avant');
  var F_INFO = fre('soit|prix (?:au|du|par) (?:kg|kilo|litre|l|100 ?g)|p\\.? ?u\\.?|prix unitaire');
  var F_MKT = fre('prix choc|super prix|bon plan|bonne affaire|top affaire|a partir de|promotions?|promos?|offres? speciales?|offres?|' +
    'exclusivites?|exclusi(?:f|fs|ve|ves)|nouveaux?|nouvelles?|nouveautes?|offerte?s?|gratuite?s?|seulement|uniquement|prix|dt|tnd|d\\.? ?t\\.?|' +
    'special(?:e|es)?|choc|imbattables?|incroyables?|exceptionnel(?:le)?s?|mega|economisez|economie');
  var F_AMT = /(^|[^0-9a-z.,])(-?\d{1,6} ?[.,] ?\d{1,3})(?![0-9])(?! ?(?:kgs?|grs?|g|l|lt|ltr|litres?|ml|cl|%)(?![a-z]))(?: ?(?:dt|tnd|d)(?![a-z]))?/g;
  var F_NOISE = fre('limite des stocks|dans la limite|non contractuel(?:le)?s?|sauf erreur|valables?|www|http|tel|fax|page|catalogue|' +
    'ne pas jeter|imprime|photos?|voir en magasin|disponibles?');
  // dates: "Du 24/12 au 05/01", "du 24.12.2026 au 05.01.2027", "du 24 decembre au 5 janvier", "jusqu'au 05/01/2027", "a partir du 24/12"
  var F_MONTHS = 'janv|fevr?|mars|avr|mai|juin|juil|aout|sept?|oct|nov|dec';
  var MONTH_NO = { janv: 1, fev: 2, fevr: 2, mars: 3, avr: 4, mai: 5, juin: 6, juil: 7, aout: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  var F_DAY = '(\\d{1,2})(?:er)? ?(?:([\\/.\\-]) ?(\\d{1,2})(?: ?[\\/.\\-] ?(\\d{4}|\\d{2}))?|(' + F_MONTHS + ')[a-z]*\\.?(?: (\\d{4}))?)(?![0-9])';
  var F_RANGE = new RegExp('(^|[^a-z0-9])(du |de )?' + F_DAY + ' ?(?:au|a|-|>|jusqu.? ?(?:au|a)) ?' + F_DAY);
  var F_UNTIL = new RegExp('(?:jusqu.? ?(?:au|a)|fin le|expire le) ?(?:le )?' + F_DAY);
  var F_FROM = new RegExp('(?:a partir du|a partir de|des le|a compter du) ?' + F_DAY);
  var F_FULLDATE = /(^|[^0-9.,])\d{1,2}[\/.\-]\d{1,2}[\/.\-](?:\d{4}|\d{2})(?![0-9])/;
  var F_SIZE = /(^|[^a-z0-9])((?:\d{1,3} ?[x\u00d7*] ?)?\d{1,4}(?:[.,]\d{1,3})? ?(?:kgs?|grs?|g|cl|ml|lt?|ltr|litres?)(?: ?[x\u00d7*] ?\d{1,3})?)(?![a-z0-9])/i;
  /** A range per match of `re` in st.g, masked in st.g afterwards (so later phrases never overlap it); [start, end, match]. */
  function grab(re, st) {
    var out = [], m;
    re.lastIndex = 0;
    while ((m = re.exec(st.g))) {
      var pre = m[1] || m[3] || '', s = m.index + pre.length, e = m.index + m[0].length;
      if (e <= s) { re.lastIndex = m.index + 1; continue; }
      out.push([s, e, m]);
    }
    out.forEach(function (x) { st.g = st.g.slice(0, x[0]) + new Array(x[1] - x[0] + 1).join(' ') + st.g.slice(x[1]); st.ranges.push([x[0], x[1]]); });
    return out;
  }
  function spaced(s) { return s.replace(/\s+/g, ' ').trim(); }
  /** What a flyer text cell holds besides a name: conditions, a percentage, "le kg", an old-price or unit-price label,
      marketing words; and the name left once they are taken out (as printed). */
  function partsOf(c) {
    var st = { g: c.f, ranges: [] }, p = { conds: [], pct: null, per: null, old: false, info: false, name: '', amounts: [] };
    grab(F_COND, st).forEach(function (x) { p.conds.push(spaced(c.text.slice(x[0], x[1]))); });
    grab(F_PCT, st).forEach(function (x) { if (p.pct === null) p.pct = Number(x[2][2] || x[2][4]); });
    grab(F_PER, st).forEach(function (x) { if (!p.per) p.per = /k/.test(x[2][0]) ? 'kg' : 'l'; });
    if (grab(F_PER_UNIT, st).length && !p.per) p.per = 'unit';
    p.old = grab(F_OLD, st).length > 0;
    p.info = grab(F_INFO, st).length > 0;
    grab(F_AMT, st).forEach(function (x) { p.amounts.push(x[2][2]); });
    grab(F_MKT, st);
    var rest = cut(c.text, st.ranges).replace(/\u062f\.? ?\u062a\.?|\u062f\u064a\u0646\u0627\u0631/g, ' ').replace(/[!?:;*"\u00ab\u00bb()[\]{}]+/g, ' ');
    p.name = cleanName(rest);
    return p;
  }
  var F_PER_END = /\s*(?:\/\s*|(?:le|la|par|au)\s+)(kgs?|kilos?|kilogrammes?|l|lt|litres?)\.?$/i;
  /** A cell that is only an amount ("2,990", "2 990", "2,990 DT", "12 DT", "3,490 DT/kg"): { v, cur, per, dec, spaced }. */
  function cellAmount(t) {
    var s = latin(t).trim(), per = null, m = F_PER_END.exec(s);
    if (m) { per = /^k/i.test(m[1]) ? 'kg' : 'l'; s = s.slice(0, m.index).trim(); }
    if (!s || /^[-+]|-$/.test(s)) return null;
    var cur = CUR_START.test(s) || CUR_END.test(s), v = parseAmount(s);
    if (v === null || !(v > 0) || v >= 10000) return null;
    var core = s.replace(CUR_START, ''), ce = CUR_END.exec(core);
    if (ce) core = core.slice(0, ce.index + 1);
    core = core.trim().replace(/ *([.,]) */g, '$1');
    var dm = /[.,](\d+)$/.exec(core);
    return { v: v, cur: cur, per: per, dec: dm ? dm[1].length : 0, spaced: /^\d{1,3} \d{3}$/.test(core) };
  }
  function has(re, s) { re.lastIndex = 0; return re.test(s); }
  /** "DT", "TND", "د.ت", "DT/kg", "DT le kg" on its own: { per } or null. */
  function curCell(t) {
    var m = F_PER_END.exec(t), core = (m ? t.slice(0, m.index) : t).trim();
    if (!core || !CUR_WORD.test(core)) return null;
    return { per: m ? (/^k/i.test(m[1]) ? 'kg' : 'l') : null };
  }
  function dayOf(m, i) {
    var y = m[i + 3] || m[i + 5];
    y = y ? Number(y) : 0;
    if (y && y < 100) y += 2000;
    return { d: Number(m[i]), mo: m[i + 2] ? Number(m[i + 2]) : MONTH_NO[m[i + 4]] || 0, y: y, sep: m[i + 1] || 'name' };
  }
  /** The dates a folded text prints: { a (from), b (to) } as { d, mo, y (0 when not printed) }, or null. Without "du",
      a range needs slashes or month names ("24.12 - 05.01" could be two amounts). */
  function dateParts(f) {
    var m, a = null, b = null;
    if ((m = F_RANGE.exec(f))) {
      a = dayOf(m, 3); b = dayOf(m, 9);
      if (!m[2] && !(/[\/n]/.test(a.sep) && /[\/n]/.test(b.sep))) a = b = null;
    }
    if (!a && (m = F_UNTIL.exec(f))) b = dayOf(m, 1);
    if (!a && !b && (m = F_FROM.exec(f))) a = dayOf(m, 1);
    return a || b ? { a: a, b: b } : null;
  }
  function okDay(y, mo, d) { return y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo); }
  /** The flyer's validity { from, to } ('YYYY-MM-DD' or null) from the first text that prints one. Without a year, the
      year that makes the validity contain or follow today (T); a validity that ended more than 31 days before today, or
      starts more than 60 days after it, is not taken. */
  function flyerDates(texts, T) {
    var ty = T.getFullYear();
    function off(y, mo, d) { return U.daysBetween(T, new Date(y, mo - 1, d)); }
    for (var i = 0; i < texts.length; i++) {
      var dp = dateParts(texts[i]);
      if (!dp) continue;
      var a = dp.a, b = dp.b, best = null, wrap = !!(a && b && a.mo * 40 + a.d > b.mo * 40 + b.d);
      for (var Y = ty - 1; Y <= ty + 1; Y++) {
        var ay = a ? (a.y || (b && b.y ? b.y - (wrap ? 1 : 0) : Y)) : 0;
        var by = b ? (b.y || (a ? ay + (wrap ? 1 : 0) : Y)) : 0;
        if ((a && !okDay(ay, a.mo, a.d)) || (b && !okDay(by, b.mo, b.d))) continue;
        var s = a ? off(ay, a.mo, a.d) : null, e = b ? off(by, b.mo, b.d) : null;
        if ((s !== null && e !== null && e < s) || (e !== null && e < -31) || (s !== null && s > 60) || (e === null && s < -60) || (s === null && e > 120)) continue;
        var rank = e === null || e >= 0 ? 0 : 1, key = rank * 1e4 + (rank ? -e : Math.abs(s !== null ? s : e));
        if (!best || key < best.key) best = { key: key, from: a ? ay + '-' + pad2(a.mo) + '-' + pad2(a.d) : null, to: b ? by + '-' + pad2(b.mo) + '-' + pad2(b.d) : null };
      }
      if (best) return { from: best.from, to: best.to };
    }
    return { from: null, to: null };
  }
  var MIL_RE = /^[.,]?([0-9OolI|SB]{2,3})\s?(dt|tnd|d|\u062f\.?\u062a\.?)?\.?(?:\s?\/\s?(kgs?|kilo|l|lt|litre))?$/i;
  var INT_RE = /^(\d{1,3})[.,]?$/;
  /** The flyer's cells (a line's words, cut at wide gaps) with what each one is: kind 'date' | 'price' (an amount alone)
      | 'int' (a short integer: big dinars?) | 'mil' (millimes?) | 'weak' (an amount that needs "DT" beside it) | 'cur'
      | 'shop' | 'noise' | 'oldp' (an amount after "au lieu de") | 'info' (a unit price: "soit 5,980 le kg") | 'text' (a
      name line) | 'size' ("1L" alone) | 'tag' (a percentage, a condition, "le kg", "au lieu de" alone) | 'junk'. */
  function flyerCells(prep) {
    var cells = [];
    prep.lines.forEach(function (L) {
      if (!L.box) return;
      cellsOf(L).forEach(function (x) {
        var rep = repairDigits(x.text), c = { text: x.text, rt: joinSpaces(rep.text).trim(), fixed: rep.fixed, f: fold(x.text), l: x.l, t: x.t, r: x.r, b: x.b, line: L.i };
        c.h = Math.max(1, c.b - c.t); c.cx = (c.l + c.r) / 2; c.cy = (c.t + c.b) / 2; c.n = cells.length;
        classify(c);
        cells.push(c);
      });
    });
    return cells;
  }
  function classify(c) {
    var a = cellAmount(c.rt), m, cu;
    if (dateParts(c.f) || F_FULLDATE.test(c.f)) c.kind = 'date';
    else if (a && (a.dec === 3 || a.spaced || a.cur)) { c.kind = 'price'; c.amt = a; }
    else if (INT_RE.test(c.rt)) c.kind = 'int';
    else if ((m = MIL_RE.exec(c.rt)) && m[1].replace(/\D/g, '').length >= 2 && (m[1].length === 3 || /^\d\d$/.test(m[1]))) { c.kind = 'mil'; c.mil = m; }
    else if (a) { c.kind = 'weak'; c.amt = a; }
    else if ((cu = curCell(c.rt))) { c.kind = 'cur'; c.per = cu.per; }
    else {
      var p = c.parts = partsOf(c), k = kw(c.text), nl = letters(p.name);
      if (chainInHeader(k) && !/\d/.test(k) && k.split(' ').length <= 4) c.kind = 'shop';
      else if (has(F_NOISE, c.f) && !p.amounts.length) c.kind = 'noise';
      else if (p.amounts.length && (p.old || p.info)) { c.kind = p.old ? 'oldp' : 'info'; c.amt = p.old ? { v: parseAmount(p.amounts[0]) } : null; }
      else if (p.amounts.length && nl >= 3 && /[.,] ?\d{3}$/.test(p.amounts[p.amounts.length - 1])) {
        c.kind = 'price'; c.amt = { v: parseAmount(p.amounts[p.amounts.length - 1]), cur: false, per: p.per === 'unit' ? null : p.per }; c.inline = p.name;
      } else if (nl >= 3) c.kind = 'text';
      else if (F_SIZE.test(p.name)) c.kind = 'size';
      else if (p.conds.length || p.pct !== null || p.per || p.old) c.kind = 'tag';
      else c.kind = 'junk';
      if (c.amt && !(c.amt.v > 0)) c.kind = 'junk';
    }
  }
  /** The chain a flyer names: a short line that is only a chain's name ("CARREFOUR MARKET"), else a line without digits
      that names one ("Les offres de Noël chez Aziza"). */
  function flyerShop(list) {
    var i, k, ch;
    for (i = 0; i < list.length; i++) {
      k = kw(list[i].text);
      if ((ch = chainInHeader(k)) && !/\d/.test(k) && k.split(' ').length <= 4) return { text: shopText(list[i].text), chain: ch };
    }
    for (i = 0; i < list.length; i++) {
      k = kw(list[i].text);
      if (!/\d/.test(k) && (ch = chainInHeader(k))) return { text: CHAIN_NAMES[ch], chain: ch };
    }
    return null;
  }
  /** Is line N in price M's column: over the price, or half of it in the price's slot between its neighbours on the row? */
  function inColumn(N, M, share) {
    return Math.min(N.r, M.sr) - Math.max(N.l, M.sl) >= share * (N.r - N.l) || (N.r > M.l && N.l < M.r && share < 0.8);
  }
  /** Is line N on price M's name side: above it (below it on a page that prints the names under the prices)? */
  function nameSide(N, M, below) { return below ? N.cy > M.b - 0.25 * M.h && N.b > M.b : N.cy < M.t + 0.25 * M.h && N.t < M.t; }
  function sideGap(N, M, below) { return Math.max(0, below ? N.t - M.b : M.t - N.b); }
  /** How far name line N is from price M, or null when it is not M's: above the price in its column (under it when
      `below`), or just left of it on its band. */
  function nameDist(N, M, below) {
    var h = M.h, gx = Math.max(0, M.l - N.r, N.l - M.r);
    if (nameSide(N, M, below)) {
      if (!inColumn(N, M, 0.5)) return null;
      var dy = sideGap(N, M, below);
      return dy > 8 * h ? null : dy + 2 * gx;
    }
    if (N.cy >= M.t - 0.1 * h && N.cy <= M.b + 0.1 * h && N.r <= M.l + 0.3 * h && N.cx >= M.sl) {
      var dx = Math.max(0, M.l - N.r);
      return dx > 10 * h ? null : dx;
    }
    return null;
  }
  /** A percentage, a condition, "le kg" or "DT/kg" near price M (within its slot; above it up to two price heights,
      under it up to one): how far, or null. */
  function tagDist(c, M) {
    var gx = Math.max(0, M.l - c.r, c.l - M.r), gy = Math.max(0, M.t - c.b, c.t - M.b);
    if (gx > 2.5 * M.h || gy > (c.t >= M.b ? 1 : 2) * M.h || c.cx < M.sl || c.cx > M.sr) return null;
    return gx + gy;
  }
  /** A labelled old price ("au lieu de 3,500") near price M: how far, or null. */
  function oldDist(c, M) {
    var gx = Math.max(0, M.l - c.r, c.l - M.r), gy = Math.max(0, M.t - c.b, c.t - M.b);
    return gx > 3 * M.h || gy > 2 * M.h ? null : gx + gy;
  }

  /** Reads a shop flyer or catalogue page (a grid of products, each with its name above or left of a big price): the
      candidate promotions for the household to review. Returns { items: [{ name, price, oldPrice, pct, size, loose,
      condition, confidence, box }], validFrom, validTo, shop, warnings } (see CONTRACTS). A price is paired with the
      name lines above it in its column, nearest first (three at most); a price without a name is left out and counted
      in a warning; nothing is guessed: without positions there are no items. opts.today ('YYYY-MM-DD') dates the
      validity when the flyer prints no year. */
  function parseFlyer(ocr, opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    var body = ocr, warnings = [], i;
    if (typeof body === 'string' && /^\s*[\[{]/.test(body)) { try { body = JSON.parse(body); } catch (e) { body = ocr; } }
    if (body === null || (typeof body !== 'object' && typeof body !== 'string')) body = null;
    var T = /^\d{4}-\d{2}-\d{2}/.test(str(opts.today)) ? U.parseDate(str(opts.today)) : new Date();
    var prep = prepare(body), lines = prep.lines;
    // the validity: in reading order, one line at a time, then two lines together ("Du 24/12" / "au 05/01")
    var ordered = lines.filter(function (L) { return L.box; }).sort(function (a, b) { return a.box.t - b.box.t || a.box.l - b.box.l; })
      .concat(lines.filter(function (L) { return !L.box; }));
    var dl = ordered.map(function (L) { return fold(L.text); }).filter(function (f) { return /\d/.test(f) && /du|au|jusqu|partir|des le|compter|fin le|expire|\//.test(f); });
    var dtexts = dl.slice();
    for (i = 0; i + 1 < dl.length; i++) dtexts.push(dl[i] + ' ' + dl[i + 1]);
    var dates = flyerDates(dtexts, T);
    var out = { items: [], validFrom: dates.from, validTo: dates.to, shop: null, warnings: warnings };
    function ended() { if (out.validTo && U.daysBetween(T, U.parseDate(out.validTo)) < 0) warnings.push('These offers ended on ' + out.validTo + '.'); }
    if (!prep.geo) {
      out.shop = flyerShop(ordered);
      warnings.push(lines.length ? 'The text came without positions: the prices cannot be paired with their names.' : 'No text was found on the picture.');
      ended();
      return out;
    }
    var cells = flyerCells(prep), byT = cells.slice().sort(function (a, b) { return a.t - b.t; }), used = {};
    function lowerT(arr, top) { var lo = 0, hi = arr.length; while (lo < hi) { var mid = (lo + hi) >> 1; if (arr[mid].t < top) lo = mid + 1; else hi = mid; } return lo; }
    function around(x, dy, fn) { for (var j = lowerT(byT, x.t - dy); j < byT.length && byT[j].t <= x.b + dy; j++) if (byT[j] !== x) fn(byT[j]); }
    // 1. the amounts: alone in a cell, big dinars with small raised millimes, an integer or "12,5" with "DT" beside it
    var cands = [];
    function cand(c, v) {
      var P = { v: r3(v), l: c.l, t: c.t, r: c.r, b: c.b, h: c.h, cur: false, per: null, split: false, fixed: c.fixed, label: c.kind === 'oldp' ? 'old' : '',
        inline: c.inline || '', cells: [c], names: [], tags: [], olds: [] };
      used[c.n] = 1; cands.push(P);
      return P;
    }
    function grow(P, o) { P.l = Math.min(P.l, o.l); P.t = Math.min(P.t, o.t); P.r = Math.max(P.r, o.r); P.b = Math.max(P.b, o.b); P.cells.push(o); P.fixed += o.fixed; used[o.n] = 1; }
    function curNear(P) { // "DT" right of the amount, or under its end
      var best = null, bd = Infinity, h = P.h;
      around(P, h, function (o) {
        if (o.kind !== 'cur' || used[o.n]) return;
        var gap = o.l - P.r, right = gap >= -0.3 * h && gap <= 1.2 * h && o.t >= P.t - 0.4 * h && o.b <= P.b + 0.4 * h;
        var under = o.t >= P.b - 0.3 * o.h && o.t - P.b <= 0.6 * h && o.l < P.r + 0.5 * h && o.r > P.l;
        var d = right ? Math.max(0, gap) : under ? o.t - P.b + h : Infinity;
        if (d < bd) { bd = d; best = o; }
      });
      return best;
    }
    function withCur(P, cu) { if (!cu) return P; P.cur = true; if (cu.per) P.per = cu.per; grow(P, cu); return P; }
    cells.filter(function (c) { return c.kind === 'int'; }).sort(function (a, b) { return b.h - a.h || a.n - b.n; }).forEach(function (A) {
      if (used[A.n]) return;
      var best = null, bd = Infinity, h = A.h;
      around(A, h, function (B) {
        // millimes: "990", ",990", "99", and "990DT" (a price of its own only when no big dinars stand left of it)
        var mil = B.kind === 'mil' || (B.kind === 'int' && /^\d{2,3}$/.test(B.rt)) || (B.kind === 'price' && !B.amt.dec && !B.amt.spaced && MIL_RE.test(B.rt));
        if (used[B.n] || !mil) return;
        var gap = B.l - A.r;
        if (gap < -0.3 * h || gap > h || B.t < A.t - 0.35 * h || B.t > A.t + 0.5 * h || B.h > 0.85 * h || B.cy > A.cy + 0.1 * h) return;
        if (gap < bd) { bd = gap; best = B; }
      });
      var iv = Number(INT_RE.exec(A.rt)[1]), P;
      if (best) {
        var m = best.mil || MIL_RE.exec(best.rt), digits = m[1].replace(/[OolI|SB]/g, function (x) { return LOOK[x]; });
        P = cand(A, Number(iv + '.' + digits));
        P.split = true; P.fixed += m[1].replace(/[0-9]/g, '').length; P.cur = !!m[2];
        if (m[3]) P.per = /^k/i.test(m[3]) ? 'kg' : 'l';
        grow(P, best);
        withCur(P, curNear(P));
      } else if (iv > 0) {
        var cu = curNear(A);
        if (cu) withCur(cand(A, iv), cu);
      }
    });
    cells.forEach(function (c) {
      if (used[c.n]) return;
      if (c.kind === 'price' || c.kind === 'oldp') {
        var P = cand(c, c.amt.v);
        P.cur = !!c.amt.cur; P.per = c.amt.per || null;
        withCur(P, curNear(P));
      } else if (c.kind === 'weak') {
        var cu = curNear(c);
        if (cu) { var W = cand(c, c.amt.v); W.per = c.amt.per || null; withCur(W, cu); }
      }
    });
    cands.forEach(function (P) { P.cx = (P.l + P.r) / 2; P.cy = (P.t + P.b) / 2; });
    // 2. "au lieu de" on its own labels the amount right of it or under it
    cells.forEach(function (c) {
      if (c.kind !== 'tag' || !c.parts.old) return;
      var best = null, bd = Infinity;
      cands.forEach(function (P) {
        var right = P.l >= c.r - 0.3 * c.h && P.l - c.r <= 4 * c.h && Math.abs(P.cy - c.cy) <= Math.max(c.h, 0.5 * P.h);
        var below = P.t >= c.b - 0.3 * c.h && P.t - c.b <= 1.5 * Math.max(c.h, 0.5 * P.h) && P.l < c.r + c.h && P.r > c.l - c.h;
        var d = right ? P.l - c.r : below ? P.t - c.b : Infinity;
        if (d < bd) { bd = d; best = P; }
      });
      if (best) { best.label = 'old'; c.oldUsed = true; }
    });
    // 3. the prices, biggest first; a smaller amount beside one is its old price when higher (else a unit price: not a price)
    var mains = [], olds = [], badOld = 0;
    cands.slice().sort(function (a, b) { return b.h - a.h || a.t - b.t || a.l - b.l; }).forEach(function (C) {
      if (C.label === 'old') { olds.push(C); return; }
      var M = null, md = Infinity;
      mains.forEach(function (X) {
        if (C.h >= 0.8 * X.h) return;
        var gx = Math.max(0, X.l - C.r, C.l - X.r), gy = Math.max(0, X.t - C.b, C.t - X.b);
        var stacked = C.l < X.r + 0.5 * X.h && C.r > X.l - 0.5 * X.h, band = Math.abs(C.cy - X.cy) <= 0.6 * X.h;
        if (!((stacked && gy <= X.h) || (band && gx <= 0.8 * X.h))) return;
        if (gx + gy < md) { md = gx + gy; M = X; }
      });
      if (!M) mains.push(C);
      else if (C.v > M.v + EPS && !(C.per && C.per !== M.per)) M.olds.push({ P: C, d: md });
    });
    // the price's slot: halfway to the prices beside it on its row
    mains.forEach(function (M) {
      M.sl = -Infinity; M.sr = Infinity;
      mains.forEach(function (Q) {
        if (Q === M || Math.min(Q.b, M.b) - Math.max(Q.t, M.t) <= 0.3 * Math.min(Q.b - Q.t, M.b - M.t)) return;
        if (Q.cx < M.cx) M.sl = Math.max(M.sl, (Q.r + M.l) / 2); else M.sr = Math.min(M.sr, (M.r + Q.l) / 2);
      });
    });
    var ms = mains.slice().sort(function (a, b) { return a.t - b.t; }), maxH = 0;
    ms.forEach(function (M) { maxH = Math.max(maxH, M.h); });
    function nearestMain(c, distFn) {
      var best = null, bd = Infinity;
      for (var j = lowerT(ms, c.t - 3 * maxH); j < ms.length && ms[j].t <= c.b + 8 * maxH; j++) {
        var d = distFn(c, ms[j]);
        if (d !== null && d < bd) { bd = d; best = ms[j]; }
      }
      return best ? { M: best, d: bd } : null;
    }
    olds.forEach(function (O) { var n = nearestMain(O, oldDist); if (n) n.M.olds.push({ P: O, d: n.d, label: true }); });
    // 4. which side the names are printed: above the prices (most pages), or under them (the price on the picture): the
    // side of the nearest text line in each price's column, by a majority of the prices
    var up = 0, down = 0;
    ms.forEach(function (M) {
      var ga = Infinity, gb = Infinity;
      around(M, 3 * M.h, function (o) {
        if (o.kind !== 'text' || !inColumn(o, M, 0.5)) return;
        if (nameSide(o, M, false)) ga = Math.min(ga, sideGap(o, M, false));
        else if (nameSide(o, M, true)) gb = Math.min(gb, sideGap(o, M, true));
      });
      if (gb < ga) down++; else if (ga < gb) up++;
    });
    var below = down > up;
    function nameOf(c, M) { return nameDist(c, M, below); }
    // 5. each name line, size, percentage and condition to one price
    cells.forEach(function (c) {
      var n;
      if (c.kind === 'text' || c.kind === 'size') { if ((n = nearestMain(c, nameOf))) n.M.names.push({ c: c, d: n.d }); }
      else if ((c.kind === 'tag' && !c.oldUsed) || (c.kind === 'cur' && !used[c.n] && c.per)) { if ((n = nearestMain(c, tagDist))) n.M.tags.push(c); }
    });
    // 6. the items: the nearest name line within five price heights, the lines touching it above or below (three at most)
    var W = body && fin(body.w) ? body.w : 0, H = body && fin(body.h) ? body.h : 0, back = rotator(-prep.angle, W / 2, H / 2);
    function pictureBox(x) { // the straightened box turned back onto the picture, in whole pixels
      var l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      [[x.l, x.t], [x.r, x.t], [x.r, x.b], [x.l, x.b]].forEach(function (q) {
        var p = prep.angle ? back(q[0], q[1]) : q;
        l = Math.min(l, p[0]); t = Math.min(t, p[1]); r = Math.max(r, p[0]); b = Math.max(b, p[1]);
      });
      var bx = [Math.round(l), Math.round(t), Math.round(r), Math.round(b)];
      if (W > 0) { bx[0] = Math.max(0, Math.min(W, bx[0])); bx[2] = Math.max(0, Math.min(W, bx[2])); }
      if (H > 0) { bx[1] = Math.max(0, Math.min(H, bx[1])); bx[3] = Math.max(0, Math.min(H, bx[3])); }
      return bx;
    }
    var built = [], nameless = 0, fixedAny = false, disagree = [], SIZE_ALL = new RegExp(F_SIZE.source, 'gi');
    mains.forEach(function (M) {
      var list = M.names.sort(function (a, b) { return a.d - b.d || b.c.t - a.c.t; }), group = [], bands = 0;
      var ext = null;
      var first = list.length ? list[0].c : null;
      if (first && (!nameSide(first, M, below) || sideGap(first, M, below) <= 5 * M.h)) {
        group.push(first); bands = 1; ext = { l: first.l, t: first.t, r: first.r, b: first.b, h: first.h };
      }
      for (var k = 1; ext && k < list.length && group.length < 4; k++) {
        var x = list[k].c, vg = x.b <= ext.t + 0.3 * x.h ? ext.t - x.b : x.t >= ext.b - 0.3 * x.h ? x.t - ext.b : -1;
        // touching the name above or below it, in the column (not a banner across the page), on the name's side of the price
        if (vg > 1.6 * Math.max(x.h, ext.h) || x.r <= ext.l - ext.h || x.l >= ext.r + ext.h || (below ? x.cy < M.t : x.cy > M.b)) continue;
        if (!inColumn(x, M, 0.8) && !(first && !nameSide(first, M, below))) continue;
        if (vg >= -0.3 * x.h) { if (bands + (M.inline ? 1 : 0) >= 3) continue; bands++; }
        group.push(x);
        ext.l = Math.min(ext.l, x.l); ext.t = Math.min(ext.t, x.t); ext.r = Math.max(ext.r, x.r); ext.b = Math.max(ext.b, x.b);
      }
      group.sort(function (a, b) { return Math.abs(a.cy - b.cy) < 0.5 * Math.min(a.h, b.h) ? a.l - b.l : a.cy - b.cy; });
      var raw = group.map(function (c) { return c.parts.name; });
      if (M.inline) raw.push(M.inline);
      var nameRaw = cleanName(raw.join(' ').replace(/\s+/g, ' ')), core = nameRaw.replace(SIZE_ALL, ' ');
      if (letters(core) < 3) { nameless++; M.nameless = true; return; }
      group.forEach(function (c) { c.taken = true; });
      var conds = [], pct = null, per = M.per;
      function take(p) {
        if (!p) return;
        p.conds.forEach(function (s) { if (conds.indexOf(s) === -1) conds.push(s); });
        if (pct === null && p.pct !== null) pct = p.pct;
        if (!per && p.per && p.per !== 'unit') per = p.per;
      }
      group.forEach(function (c) { take(c.parts); });
      take(M.cells[0].parts);
      M.tags.forEach(function (c) { if (c.parts) take(c.parts); else if (!per && c.per) per = c.per; });
      // the old price: a labelled one first, then the nearest; never one that is not higher
      var old = null;
      M.olds.sort(function (a, b) { return (b.label ? 1 : 0) - (a.label ? 1 : 0) || a.d - b.d; }).forEach(function (o) {
        if (old) return;
        if (o.P.v > M.v + EPS) old = o.P; else if (o.label) badOld++;
      });
      var computed = old ? Math.round((old.v - M.v) / old.v * 100) : null, off = pct !== null && computed !== null && Math.abs(pct - computed) > 3;
      var fixed = M.fixed + (old ? old.fixed : 0), words = core.split(' ').filter(function (w) { return letters(w) >= 2; }).length;
      var conf = M.split || conds.length || words < 2 ? 2 : 3;
      if (off || fixed > 0) conf = 1;
      if (fixed > 0) fixedAny = true;
      var name = titleCase(nameRaw), sm = F_SIZE.exec(nameRaw), area = { l: M.l, t: M.t, r: M.r, b: M.b };
      if (off) disagree.push('Check "' + name + '": -' + pct + '% and the old price ' + fmt(old.v) + ' DT do not agree.');
      group.forEach(function (c) { area.l = Math.min(area.l, c.l); area.t = Math.min(area.t, c.t); area.r = Math.max(area.r, c.r); area.b = Math.max(area.b, c.b); });
      built.push({ M: M, item: {
        name: name, price: M.v, oldPrice: old ? old.v : null, pct: pct !== null ? pct : computed, size: sm ? spaced(sm[2]) : '',
        loose: per === 'kg' || per === 'l', condition: conds.join(', '), confidence: conf === 3 ? 'high' : conf === 2 ? 'medium' : 'low', box: pictureBox(area)
      } });
    });
    // a price as big as this one, right beside it and without a name of its own, may be its old price (or this one the
    // old price): both stay as printed, and the item is to be checked
    var beside = [], lone = mains.filter(function (M) { return M.nameless; });
    built.forEach(function (x) {
      var M = x.M;
      if (!lone.some(function (Q) {
        var hh = Math.max(M.h, Q.h), gx = Math.max(0, M.l - Q.r, Q.l - M.r), gy = Math.max(0, M.t - Q.b, Q.t - M.b);
        return Q.h >= 0.75 * M.h && M.h >= 0.75 * Q.h && ((Math.abs(Q.cy - M.cy) <= 0.5 * hh && gx <= hh) || (Q.l < M.r && Q.r > M.l && gy <= 0.8 * hh));
      })) return;
      x.item.confidence = 'low';
      beside.push('Check "' + x.item.name + '": another price is printed beside it.');
    });
    // top to bottom, then left to right: prices whose middles are within half a price height are one row
    built.sort(function (a, b) { return a.M.cy - b.M.cy || a.M.l - b.M.l; });
    var rowsOut = [], row = null;
    built.forEach(function (x) {
      if (row && x.M.cy - row.cy <= 0.5 * Math.max(row.h, x.M.h)) row.list.push(x);
      else { row = { cy: x.M.cy, h: x.M.h, list: [x] }; rowsOut.push(row); }
    });
    rowsOut.forEach(function (R) { R.list.sort(function (a, b) { return a.M.l - b.M.l; }); R.list.forEach(function (x) { out.items.push(x.item); }); });
    out.shop = flyerShop(cells.filter(function (c) { return !c.taken && c.kind !== 'date'; }).sort(function (a, b) { return a.t - b.t || a.l - b.l; }));
    if (!mains.length) warnings.push('No prices were found on the page.');
    if (nameless) warnings.push(nameless === 1 ? 'One price without a name was left out.' : nameless + ' prices without a name were left out.');
    if (badOld) warnings.push(badOld === 1 ? 'An old price that is not higher than its price was left out.' : badOld + ' old prices that are not higher than their prices were left out.');
    disagree.concat(beside).slice(0, 3).forEach(function (w) { warnings.push(w); });
    if (fixedAny) warnings.push('Some digits were unclear and were corrected: check the prices.');
    if (prep.geo < lines.length) warnings.push('Some lines came without positions and were left out.');
    ended();
    return out;
  }

  var api = {
    rows: rows, layout: layout, parseAmount: parseAmount, parseReceipt: parseReceipt, parseTag: parseTag, parseFlyer: parseFlyer,
    matchItems: matchItems, matchToPlan: matchToPlan,
    // small pure helpers, for the screens and the tests
    chainOf: function (text) { return chainIn(kw(text)); }, eanOk: eanOk, titleCase: titleCase
  };
  TS.receipt = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
