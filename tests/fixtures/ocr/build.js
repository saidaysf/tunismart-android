// Lays out synthetic receipts and shelf tags as the text ML Kit reads on a photo: the body that
// TuniSmartNative.recognizeText returns (contract section 1): { w, h, lines: [{ text, k, b, p, words: [{ text, b }] }] },
// lines in block order, b = [left, top, right, bottom], p = corner points clockwise from the top-left.
// Every shop, address, phone number, tax id and cashier here is invented (design D12); chain names are real, nothing else.
//
// spec = { w (px, 1000), font (text height, 24), pitch (row height / font, 1.45), margin (40), charW (character width /
//          height, 0.55), skew (degrees, clockwise), blocks: 'rows' (one block per section, lines row by row) | 'columns'
//          (in each section, the left cells, the middle cells and the right cells are three blocks: the names, then the
//          prices) | 'lines' (every line its own block), merge (one line per printed row, its words where they are
//          printed), noise: { seed, digits (chance that an amount loses a digit to a look-alike letter), jitter (px) },
//          drop: 'all' | 'p' | 'b' | 'words' | { seed, lines (share of lines without any box, or their indexes) }, rows: [row] }
// row  = 'text' | [cell, …] (first cell on the left, last one right-aligned, others in columns) | { cells: [cell…], flow }
//        (flow: cells one after the other) | '' (a gap that starts a new block) | { space } (empty space, px: a picture
//        on a flyer page; the block goes on)
// cell = 'text' | { text, x (share of the width), align: 'left' | 'right', size (height px), dy (0 top-aligned … 1
//        bottom-aligned), gap (space before it, in heights of the cell before) }
// Run `node tests/fixtures/ocr/build.js <name>` to print one fixture as JSON.
'use strict';

function rng(seed) { // mulberry32: the same noise on every run
  let a = (seed || 1) >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const LOOK = { 0: 'O', 1: 'l', 5: 'S', 8: 'B' };
/** One digit of the first three-decimal amount in `text` read as a look-alike letter ("1,350" → "1,35O"). */
function noisy(text, rand) {
  const m = /\d{1,4}[.,]\d{3}(?!\d)/.exec(text);
  if (!m) return text;
  const at = [];
  for (let i = 0; i < m[0].length; i++) if (LOOK[m[0][i]] && i !== m[0].length - 4) at.push(m.index + i);
  if (!at.length) return text;
  const i = at[Math.floor(rand() * at.length)];
  return text.slice(0, i) + LOOK[text[i]] + text.slice(i + 1);
}
/** Integer coordinates, as Android's Rect and Point give them. */
function int(n) { return Math.round(n); }
function ean13(first12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 ? 3 : 1);
  return first12 + String((10 - (sum % 10)) % 10);
}

function build(spec) {
  const w = spec.w || 1000, font = spec.font || 24, pitch = spec.pitch || 1.45, margin = spec.margin === undefined ? 40 : spec.margin;
  const charW = spec.charW || 0.55, noise = spec.noise || {}, rand = rng(noise.seed || 7), dropRand = rng((spec.drop && spec.drop.seed) || 11);
  // 1. place every cell on the straight page
  const placed = []; // { text, x0, y0, x1, y1, size, section, col, row, words }
  let y = margin, section = 0, rowNo = 0;
  (spec.rows || []).forEach((row) => {
    if (row && typeof row === 'object' && !Array.isArray(row) && row.space !== undefined) { y += row.space; return; }
    if (row === '' || row === null) { y += font * pitch * 0.5; section++; return; }
    const r = typeof row === 'string' ? { cells: [row] } : Array.isArray(row) ? { cells: row, columns: true } : row;
    const cells = r.cells.map((c) => (typeof c === 'string' ? { text: c } : Object.assign({}, c))).filter((c) => c.text !== '');
    const H = Math.max.apply(null, cells.map((c) => c.size || font).concat([font * 0.5]));
    let x = margin, prev = null;
    cells.forEach((c, i) => {
      const size = c.size || font, cw = size * charW, width = c.text.length * cw;
      let x0;
      if (c.x !== undefined) x0 = c.align === 'right' ? c.x * w - width : c.x * w;
      else if (r.columns && cells.length > 1 && i === cells.length - 1) x0 = w - margin - width;
      else if (r.columns && i > 0) x0 = (cells.length === 3 ? [0, 0.6] : [0, 0.5, 0.66])[i] * w;
      else if (i === 0) x0 = margin;
      else x0 = x + (c.gap === undefined ? 0.4 : c.gap) * (prev.size || font);
      const dy = c.dy === undefined ? 1 : c.dy, y0 = y + (H - size) * dy;
      const col = !r.columns || cells.length === 1 ? 0 : i === 0 ? 0 : i === cells.length - 1 ? 2 : 1;
      const words = [];
      let off = 0;
      c.text.split(' ').forEach((word) => {
        if (word) words.push({ text: word, x0: x0 + off * cw, x1: x0 + (off + word.length) * cw });
        off += word.length + 1;
      });
      placed.push({ text: c.text, x0, y0, x1: x0 + width, y1: y0 + size, size, section, col, row: rowNo, words });
      x = x0 + width; prev = { size };
    });
    y += H * pitch; rowNo++;
  });
  const h = Math.round(y + margin);
  // 2. the photo is turned by `skew` around its centre
  const a = (spec.skew || 0) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), cx = w / 2, cy = h / 2;
  const jit = noise.jitter || 0;
  function turn(px, py) { const dx = px - cx, dy = py - cy; return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]; }
  function quad(x0, y0, x1, y1) { return [turn(x0, y0), turn(x1, y0), turn(x1, y1), turn(x0, y1)]; }
  function bbox(q) {
    const xs = q.map((pt) => pt[0]), ys = q.map((pt) => pt[1]);
    return [int(Math.min.apply(null, xs)), int(Math.min.apply(null, ys)), int(Math.max.apply(null, xs)), int(Math.max.apply(null, ys))];
  }
  // 3. ML Kit lines, in block order
  let groups;
  if (spec.merge) {
    const byRow = {};
    placed.forEach((c) => { (byRow[c.row] = byRow[c.row] || []).push(c); });
    groups = Object.keys(byRow).map(Number).sort((p, q) => p - q).map((k) => {
      const cs = byRow[k];
      return { key: cs[0].section, cells: [{ text: cs.map((c) => c.text).join(' '), x0: Math.min.apply(null, cs.map((c) => c.x0)),
        y0: Math.min.apply(null, cs.map((c) => c.y0)), x1: Math.max.apply(null, cs.map((c) => c.x1)), y1: Math.max.apply(null, cs.map((c) => c.y1)),
        size: Math.max.apply(null, cs.map((c) => c.size)), words: [].concat.apply([], cs.map((c) => c.words.map((wd) => Object.assign({ y0: c.y0, y1: c.y1 }, wd)))) }] };
    });
  } else groups = placed.map((c) => ({ key: spec.blocks === 'columns' ? c.section * 3 + c.col : spec.blocks === 'lines' ? null : c.section, cells: [c] }));
  const order = [];
  groups.forEach((g, i) => { if (!order.some((o) => o.key === g.key && g.key !== null)) order.push({ key: g.key === null ? 'l' + i : g.key, first: i }); });
  const keyOf = (g, i) => (g.key === null ? 'l' + i : g.key);
  const lines = [];
  order.forEach((o, k) => {
    groups.forEach((g, i) => {
      if (keyOf(g, i) !== o.key) return;
      g.cells.forEach((c) => {
        const jx = jit ? (rand() - 0.5) * 2 * jit : 0, jy = jit ? (rand() - 0.5) * 2 * jit : 0;
        let text = c.text;
        if (noise.digits && rand() < noise.digits) text = noisy(text, rand);
        const q = quad(c.x0 + jx, c.y0 + jy, c.x1 + jx, c.y1 + jy);
        const words = text.split(' ').filter(Boolean).map((t, j) => {
          const wd = c.words[j] || c.words[c.words.length - 1];
          return { text: t, b: bbox(quad(wd.x0 + jx, (wd.y0 === undefined ? c.y0 : wd.y0) + jy, wd.x1 + jx, (wd.y1 === undefined ? c.y1 : wd.y1) + jy)) };
        });
        const line = { text, k, b: bbox(q), p: [].concat.apply([], q.map((pt) => [int(pt[0]), int(pt[1])])), words };
        const d = spec.drop;
        if (d === 'all' || (d && (Array.isArray(d.lines) ? d.lines.indexOf(lines.length) !== -1 : d.lines && dropRand() < d.lines))) { line.b = null; line.p = null; line.words.forEach((wd) => { wd.b = null; }); }
        if (d === 'p') line.p = null;
        if (d === 'b') line.b = null;
        if (d === 'words') line.words.forEach((wd) => { wd.b = null; });
        lines.push(line);
      });
    });
  });
  return { w, h, lines };
}

module.exports = { build, ean13, rng };

if (require.main === module) {
  const name = process.argv[2];
  const all = Object.assign({}, require('./receipts.js').RECEIPTS, require('./tags.js').TAGS, require('./flyers.js').FLYERS);
  if (!all[name]) { console.log('Fixtures: ' + Object.keys(all).join(', ')); process.exit(name ? 1 : 0); }
  console.log(JSON.stringify(build(all[name].spec)));
}
