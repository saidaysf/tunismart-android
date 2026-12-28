// Browser checks of track U (receipt and price-tag photos), at phone size, light and dark: Finish trip › Scan receipt for
// each shop and for the other items, the receipt review ("Scan a receipt" in History and in List options) and "Read the
// price tag" in the price form.
// The phone app's text recognition is mocked before the app loads: window.TuniSmartNative.recognizeText answers 'queued',
// then TS.bridge._done with an invented OCR answer, as the Android app does (CONTRACTS.md §1). Pictures are PNGs made here
// and go in through the page's own file inputs (Playwright file chooser). Most checks give TS.receipt canned results, so
// the screens are tested on their own; the checks of the real parser (track R) print "SKIP … (parser not merged yet)"
// while TS.receipt has no parseReceipt / parseTag, and run on clean, simple fixtures once it is merged; then each flow runs
// end to end on track R's fixtures (tests/fixtures/ocr), the app answering with their JSON text (twice with an object, which
// TS.ocr takes too). Every name, price and shop is invented; nothing leaves the machine.
// Usage: node tools/serve.js <port> & ; BASE=http://127.0.0.1:<port>/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-D.js <screenshot dir>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const MOCKS = require('./fixtures/ui-mocks.js');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || path.join(__dirname, 'shots-D');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }
function skip(name) { console.log('SKIP ' + name + ' (parser not merged yet)'); }

// ---------- pictures made here: white PNGs with dark bars, like printed lines ----------
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4), crc = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h) {
  const row = w * 3 + 1, raw = Buffer.alloc(row * h, 255), step = Math.max(2, Math.round(h / 40));
  for (let y = 0; y < h; y++) {
    raw[y * row] = 0;
    if (Math.floor(y / step) % 2 === 1) for (let x = Math.round(w * 0.1); x < Math.round(w * 0.8); x++) { const o = y * row + 1 + x * 3; raw[o] = raw[o + 1] = raw[o + 2] = 60; }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const SMALL = { name: 'receipt.png', mimeType: 'image/png', buffer: png(120, 200) };
const BIG = { name: 'receipt-big.png', mimeType: 'image/png', buffer: png(3000, 1500) };
const BROKEN = { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('this is not a picture') };

// ---------- track R's fixtures (tests/fixtures/ocr): invented receipts and tags as the phone's text recognition reads them ----------
const OCR_FX = path.join(__dirname, 'fixtures', 'ocr');
const { build } = require(path.join(OCR_FX, 'build.js'));
const { RECEIPTS } = require(path.join(OCR_FX, 'receipts.js'));
const { TAGS } = require(path.join(OCR_FX, 'tags.js'));
const FX = {
  sample: JSON.parse(fs.readFileSync(path.join(OCR_FX, 'receipt-sample.json'), 'utf8')), // Monoprix, six lines, one with a discount
  mg: build(RECEIPTS['mg-weighed'].spec),                        // MG: weighed lines (kg), milk ×2
  columns: build(RECEIPTS['carrefour-market-columns'].spec),     // Carrefour Market: names and prices in columns, stamp duty
  aziza: build(RECEIPTS['aziza-mixed'].spec),                    // Aziza: a discount on the whole receipt
  returned: build(RECEIPTS['carrefour-express-noisy'].spec),     // Carrefour Express: a return, unclear digits
  mismatch: build(RECEIPTS['carrefour-mismatch'].spec),          // a line missing: the lines do not make the total
  tag: JSON.parse(fs.readFileSync(path.join(OCR_FX, 'tag-sample.json'), 'utf8')),        // milk, 1 L, 1.350 DT
  tagLoose: build(TAGS['tag-loose-kg'].spec)                      // tomatoes, 1.800 DT/kg
};
const FX_DATE = '2026-12-27'; // the date printed on the fixtures

// ---------- dates (local, as the app counts them) ----------
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const NOW = new Date();
const TODAY = iso(NOW), YESTERDAY = iso(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1));
const dmy = (s) => s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4);
// the fixtures' date is taken only when it is not after today nor more than 400 days before it (else: today)
const FX_OK = FX_DATE <= TODAY && (Date.parse(TODAY) - Date.parse(FX_DATE)) / 864e5 <= 400;

// ---------- what the phone's text recognition answers (CONTRACTS.md §1): one line per row, top to bottom ----------
function ocrBody(rows) {
  const W = 1000, lines = [];
  let top = 40;
  rows.forEach((r) => {
    const h = r.h || 36, cw = Math.round(h * 0.6), words = [];
    let x = 40;
    String(r.text).split(' ').filter(Boolean).forEach((w) => { words.push({ text: w, b: [x, top, x + w.length * cw, top + h] }); x += (w.length + 1) * cw; });
    if (r.amount) { const aw = r.amount.length * cw; words.push({ text: r.amount, b: [W - 40 - aw, top, W - 40, top + h] }); }
    const l = words[0].b[0], rr = words[words.length - 1].b[2];
    lines.push({ text: words.map((w) => w.text).join(' '), k: 0, b: [l, top, rr, top + h], p: [l, top, rr, top, rr, top + h, l, top + h], words });
    top += h + 18;
  });
  return { w: W, h: top + 40, lines };
}
const SOME_TEXT = ocrBody([{ text: 'SHOP' }, { text: 'ARTICLE', amount: '1,000' }, { text: 'TOTAL', amount: '1,000' }]);
const BLANK = { w: 400, h: 600, lines: [{ text: '  ', k: 0, b: null, p: null, words: [] }] };
// Clean, simple fixtures for the real parser (track R), once merged: the checks on them are loose.
const REAL_RECEIPT = ocrBody([{ text: 'CARREFOUR', h: 48 }, { text: dmy(YESTERDAY) + ' 10:15' }, { text: 'LAIT DEMI ECREME 1L', amount: '1,350' },
  { text: 'RIZ LONG 1KG', amount: '2,950' }, { text: 'TOTAL', amount: '4,300' }, { text: 'ESPECES', amount: '5,000' }]);
const REAL_TAG = ocrBody([{ text: 'LAIT DEMI ECREME 1L', h: 36 }, { text: '1,350', h: 150 }, { text: 'DT', h: 60 }]);

// ---------- canned results of TS.receipt (CONTRACTS.md §2) ----------
function line(name, qty, unit, unitPrice, amount, extra) {
  return Object.assign({ raw: name.toUpperCase(), name, qty, unit, unitPrice, amount, discount: 0, code: '', confidence: 'high', row: 0 }, extra || {});
}
function receipt(shop, date, items, total) {
  return { shop: shop ? { text: shop.toUpperCase(), chain: shop } : null, date, items, total, itemsSum: total, totalMatches: true, warnings: [] };
}
// Finish trip, the Carrefour stop: three lines of the trip, two that are not on it
const R1 = receipt('carrefour', YESTERDAY, [line('Lait Demi Ecreme 1L', 2, 'unit', 1.32, 2.64), line('Riz Long 1Kg', 1, 'unit', 3.1, 3.1), line('Tomates', 1.55, 'kg', 1.8, 2.79),
  line('Cafe Moulu 250G', 1, 'unit', 6.4, 6.4), line('Yaourt Nature', 4, 'unit', 0.6, 2.2, { discount: 0.2 })], 17.13);
// the same stop again, with another chain's receipt
const R2 = receipt('monoprix', null, [line('Lait Demi Ecreme 1L', 2, 'unit', 1.3, 2.6)], 2.6);
// the other items, bought at Aziza
const R3 = receipt('aziza', null, [line('Savon Liquide 1L', 1, 'unit', 4.5, 4.5)], 4.5);
// "Scan a receipt": a known product with its brand on the line, a weighed line, a line of no known product, a discount
const R4 = receipt('carrefour', YESTERDAY, [line('Cafe Moulu Vero 250G', 1, 'unit', 6.4, 6.4), line('Tomates', 0.75, 'kg', 1.9, 1.425),
  line('Article Inconnu', 1, 'unit', 3, 3, { confidence: 'low' }), line('Yaourt Nature', 4, 'unit', 0.6, 2.2, { discount: 0.2 })], 13.025);
// a chain the household has no shop for
const R5 = receipt('geant', null, [line('Riz Long 1Kg', 1, 'unit', 2.99, 2.99)], 2.99);
function tag(f) { return Object.assign({ name: '', brand: '', price: null, oldPrice: null, packQty: null, packUnit: null, unitPrice: null, unitBase: null, loose: false, promoPct: null, barcode: '', confidence: 'high', warnings: [] }, f); }
const T1 = tag({ name: 'LAIT DEMI ECREME LUMO 1L', brand: 'Lumo', price: 1.25, oldPrice: 1.45, packQty: 1, packUnit: 'l', unitPrice: 1.25, unitBase: 'l', promoPct: 14 });
const T2 = tag({ name: 'TOMATES', brand: 'Marque Inconnue', price: 1.9, unitPrice: 1.9, unitBase: 'kg', loose: true, confidence: 'medium' });
const T3 = tag({ name: 'CAFE MOULU 250G', price: 6.4, packQty: 250, packUnit: 'g', unitPrice: 25.6, unitBase: 'kg' });

/** The phone app, as far as photos go (added before the app loads). sessionStorage 'ud-native' = 'none': a browser. */
function nativeMock() {
  if (sessionStorage.getItem('ud-native') === 'none') return;
  function jpegSize(s) {
    if (s.charCodeAt(0) !== 0xff || s.charCodeAt(1) !== 0xd8) return null;
    let i = 2;
    while (i + 9 < s.length) {
      if (s.charCodeAt(i) !== 0xff) return null;
      const m = s.charCodeAt(i + 1), len = (s.charCodeAt(i + 2) << 8) | s.charCodeAt(i + 3);
      if (m >= 0xc0 && m <= 0xc3) return { h: (s.charCodeAt(i + 5) << 8) | s.charCodeAt(i + 6), w: (s.charCodeAt(i + 7) << 8) | s.charCodeAt(i + 8) };
      i += 2 + len;
    }
    return null;
  }
  // asObject: the answer as an object instead of its JSON text (TS.ocr reads both)
  const st = window.__ocr = { mode: 'ok', delay: 150, body: null, asObject: false, error: 'ocr_failed', refusal: 'busy', calls: [] };
  window.TuniSmartNative = {
    recognizeText: function (id, b64) {
      const s = String(b64 || ''), call = { id: String(id), len: s.length, head: s.slice(0, 4), prefixed: /^data:/.test(s), w: 0, h: 0 };
      try { const z = jpegSize(atob(s)); if (z) { call.w = z.w; call.h = z.h; } } catch (e) { /* not base64 of a JPEG */ }
      st.calls.push(call);
      if (st.mode === 'refuse') return st.refusal;
      const mode = st.mode, body = st.body, err = st.error, asObject = st.asObject;
      setTimeout(function () {
        if (mode === 'fail') window.TS.bridge._done(id, { status: 0, error: err }, null);
        else window.TS.bridge._done(id, { status: 200 }, asObject ? JSON.parse(JSON.stringify(body)) : JSON.stringify(body));
      }, st.delay);
      return 'queued';
    }
  };
}

/** In the page: canned TS.receipt functions (the real ones kept aside), and a count of the photos read. */
function pageSetup() {
  const R = window.TS.receipt || (window.TS.receipt = {});
  const real = window.__real = {};
  ['parseReceipt', 'parseTag', 'matchItems', 'matchToPlan'].forEach((k) => { real[k] = typeof R[k] === 'function' ? R[k] : null; });
  const key = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const first = (s) => key(s).split(' ')[0] || '';
  // canned matches, by the first word of a line: [product id, sure, alternatives]
  const TABLE = { lait: ['p_ud_milk', true, []], riz: ['p_ud_rice', true, []], tomates: ['p_ud_tomato', true, []], savon: ['p_ud_soap', true, []],
    cafe: ['p_ud_coffee', true, []], yaourt: ['p_ud_yogurt', false, ['p_ud_milk']] };
  const C = window.__canned = { receipt: null, tag: null, throwReceipt: false, calls: { parseReceipt: 0, parseTag: 0, matchItems: [], matchToPlan: [] } };
  C.install = function () {
    const T = window.TS.receipt;
    T.parseReceipt = function () { C.calls.parseReceipt++; if (C.throwReceipt) throw new Error('canned parser error'); return JSON.parse(JSON.stringify(C.receipt)); };
    T.parseTag = function () { C.calls.parseTag++; return JSON.parse(JSON.stringify(C.tag)); };
    T.matchItems = function (items, products) {
      C.calls.matchItems.push({ n: items.length, products: products.length });
      return items.map((it, i) => { const t = TABLE[first(it.name || it.raw)]; return { index: i, productId: t ? t[0] : null, score: t ? (t[1] ? 0.92 : 0.64) : 0, sure: !!t && t[1], alternatives: t ? t[2] : [] }; });
    };
    T.matchToPlan = function (items, lines) {
      C.calls.matchToPlan.push(JSON.parse(JSON.stringify(lines)));
      const byKey = {}, used = {};
      lines.forEach((ln) => {
        const w = first(ln.name), i = items.findIndex((it, j) => !used[j] && first(it.name || it.raw) === w);
        if (i >= 0) { used[i] = true; byKey[ln.key] = { index: i, amount: items[i].amount, qty: items[i].qty, unit: items[i].unit, sure: true }; }
      });
      return { byKey, unmatched: items.map((it, i) => i).filter((i) => !used[i]) };
    };
  };
  C.useReal = function () { Object.keys(real).forEach((k) => { if (real[k]) window.TS.receipt[k] = real[k]; else delete window.TS.receipt[k]; }); };
  C.install();
  const readFile = window.TS.ocr.readFile;
  window.__reads = 0;
  window.TS.ocr.readFile = function (file, opts) { return readFile(file, opts).then((r) => { setTimeout(() => { window.__reads++; }, 0); return r; }); };
}

/** Synthetic household data: a list bought at Carrefour, one item with no price (Other items), two products not on it. */
function seed(today) {
  const S = window.TS.store, A = window.TS.actions;
  const list = A.createList('Receipt test');
  [{ id: 'p_ud_milk', name: 'Lait demi-écrémé', category: 'dairy', brand: 'Lumo', packQty: 1, packUnit: 'l' },
    { id: 'p_ud_rice', name: 'Riz long', category: 'pantry', brand: '', packQty: 1, packUnit: 'kg' },
    { id: 'p_ud_tomato', name: 'Tomates', category: 'produce', brand: '', packQty: 1, packUnit: 'kg' },
    { id: 'p_ud_soap', name: 'Savon liquide', category: 'personal', brand: '', packQty: 1, packUnit: 'l' },
    { id: 'p_ud_coffee', name: 'Café moulu', category: 'pantry', brand: 'Vero', packQty: 250, packUnit: 'g' },
    { id: 'p_ud_yogurt', name: 'Yaourt nature', category: 'dairy', brand: '', packQty: 1, packUnit: 'unit' }
  ].forEach((p) => S.put('products', Object.assign({ subtype: '', aliases: [], pref: {}, trackStock: true, createdAt: Date.now() }, p)));
  [['milk', 2, 'unit'], ['rice', 1, 'unit'], ['tomato', 1.5, 'kg'], ['soap', 1, 'unit']].forEach((x, i) => {
    S.put('listItems', { id: 'li_ud_' + x[0], listId: list.id, productId: 'p_ud_' + x[0], name: S.get('products', 'p_ud_' + x[0]).name, qty: x[1], unit: x[2], done: false, position: i, createdAt: Date.now() + i });
  });
  A.addPrice('p_ud_milk', { sellerId: 'carrefour', brand: 'Lumo', price: 1.35, packQty: 1, packUnit: 'l', loose: false, date: today, source: 'verified' });
  A.addPrice('p_ud_rice', { sellerId: 'carrefour', price: 2.95, packQty: 1, packUnit: 'kg', loose: false, date: today, source: 'verified' });
  A.addPrice('p_ud_tomato', { sellerId: 'carrefour', price: 1.8, packQty: 1, packUnit: 'kg', loose: true, date: today, source: 'verified' });
  return list.id;
}

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [], unmocked = [], outside = [];
  let page = null;
  await ctx.route('**/*', (route) => {
    const req = route.request(), u = req.url();
    if (u.startsWith(BASE) && MOCKS.isExtract(u)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCKS.osmExtract({ lat: 36.8, lng: 10.18 })) });
    if (u.startsWith(BASE)) return route.continue();
    outside.push(u);
    const m = MOCKS.answer(u, { postData: req.postData() });
    if (m) return route.fulfill(m);
    unmocked.push(req.method() + ' ' + u);
    console.log('UNMOCKED ' + req.method() + ' ' + u);
    return route.abort();
  });
  await ctx.addInitScript(MOCKS.pageHooks);
  await ctx.addInitScript(nativeMock);
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });

  // ---------- helpers ----------
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const text = (sel) => page.textContent(sel).catch(() => '');
  const outText = (t) => text('#sheetBody [data-scan-out="' + t + '"]');
  const closeAll = () => ev(() => { TS.ui.closeSheet(true); document.getElementById('toast').classList.remove('show'); });
  const hideToast = () => ev(() => document.getElementById('toast').classList.remove('show'));
  const toastsSince = (n) => ev((k) => window.__toasts.slice(k), n);
  const toastCount = () => ev(() => window.__toasts.length);
  const setOcr = (f) => ev((x) => Object.assign(window.__ocr, x), f);
  const setCanned = (f) => ev((x) => Object.assign(window.__canned, x), f);
  const tab = async (name) => { await page.click('.tab[data-tab="' + name + '"]'); await page.waitForTimeout(150); };
  async function typeInto(sel, value) { await page.focus(sel); await page.keyboard.press('Control+A'); await page.keyboard.type(value); }
  /** Gives a photo to target through its chooser (opened first when hidden): returns the id of the file input used. */
  async function photo(target, src, file, during) {
    const n0 = await ev(() => window.__reads);
    const box = '#sheetBody [data-scan-choose="' + target + '"]';
    if (target !== 'receipt' && !(await page.isVisible(box))) await page.click('#sheetBody [data-action="scan-open"][data-for="' + target + '"]');
    const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.click('#sheetBody [data-action="scan-pick"][data-src="' + src + '"][data-for="' + target + '"]')]);
    const input = await (await fc.element()).getAttribute('id');
    await fc.setFiles(file);
    if (during) await during();
    await page.waitForFunction((n) => window.__reads > n, n0, { timeout: 20000 });
    await page.waitForTimeout(60);
    return input;
  }
  const unwired = new Set();
  async function wiring() {
    const reg = await ev(() => TS.ui.handlerNames());
    const seen = await ev(() => Array.prototype.concat.apply([], Array.prototype.map.call(document.querySelectorAll('[data-action],[data-change],[data-form]'), (e) =>
      [['click', e.getAttribute('data-action')], ['change', e.getAttribute('data-change')], ['submit', e.getAttribute('data-form')]].filter((x) => x[1]).map((x) => x.join(':')))));
    seen.filter((x) => { const p = x.split(':'); return (reg[p[0]] || []).indexOf(p[1]) === -1; }).forEach((x) => unwired.add(x));
  }
  const overflow = () => ev(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, (() => { const b = document.getElementById('sheetBody'); return b ? b.scrollWidth - b.clientWidth : 0; })()));
  const tripState = () => ev(() => {
    const f = document.querySelector('#sheetBody form[data-form="finish"]');
    if (!f) return null;
    const el = (n) => f.elements.namedItem(n);
    const v = (n) => { const e = el(n); return e ? (e.type === 'checkbox' ? e.checked : e.value) : null; };
    const m = (n) => { const e = el(n); return !!e && e.classList.contains('scan-filled'); };
    const out = { date: v('date'), mDate: m('date'), otherSeller: v('otherSeller'), mOther: m('otherSeller'), confirmed: v('receiptConfirmed'), chips: f.querySelectorAll('.scan-chip').length };
    ['milk', 'rice', 'tomato', 'soap'].forEach((k) => {
      const id = 'li_ud_' + k, p = el('paid_' + id);
      out[k] = { paid: v('paid_' + id), qty: v('qty_' + id), inc: v('inc_' + id), mPaid: m('paid_' + id), mQty: m('qty_' + id), chip: !!(p && p.closest('.pline').querySelector('.scan-chip')) };
    });
    return out;
  });
  const reviewState = () => ev(() => {
    const f = document.querySelector('#sheetBody form[data-form="scan-review"]');
    if (!f) return null;
    const rows = Array.prototype.map.call(f.querySelectorAll('.scan-row'), (r) => {
      const i = r.getAttribute('data-i'), sel = f.elements.namedItem('pid_' + i);
      return { on: f.elements.namedItem('on_' + i).checked, pid: sel.value, first: sel.options[0].text, groups: Array.prototype.map.call(sel.querySelectorAll('optgroup'), (g) => g.label + ':' + g.children.length),
        price: f.elements.namedItem('price_' + i).value, qty: f.elements.namedItem('qty_' + i).value, priceLabel: r.querySelector('.scan-row-nums label').firstChild.textContent, text: r.textContent };
    });
    return { title: document.getElementById('sheetTitle').textContent, note: (f.querySelector('.scan-note') || {}).textContent, shop: f.elements.namedItem('sellerId').value, date: f.elements.namedItem('date').value,
      meta: (f.querySelector('.scan-meta') || {}).textContent, newShop: !f.querySelector('.scan-newshop').hidden, newName: f.elements.namedItem('newSeller').value, rows,
      submit: f.querySelector('button[type="submit"]').textContent, products: TS.store.all('products').length };
  });
  const receiptPrices = () => ev(() => TS.store.all('prices').filter((r) => r.note === 'From a receipt photo').map((r) => ({ id: r.id, productId: r.productId, sellerId: r.sellerId, brand: r.brand, price: r.price,
    packQty: r.packQty, packUnit: r.packUnit, loose: r.loose, date: r.date, source: r.source, promo: r.promo })));
  async function openFinish() {
    await closeAll();
    await tab('cart');
    await page.click('.view.active [data-action="finish-trip"]');
    await page.waitForSelector('#sheetBody form[data-form="finish"]');
  }
  async function openPriceForm(itemKey) {
    await closeAll();
    await tab('lists');
    await page.click('#items [data-action="open-item"][data-id="li_ud_' + itemKey + '"]');
    await page.waitForSelector('#sheetBody [data-action="add-price"][data-pid="p_ud_' + itemKey + '"]');
    await page.click('#sheetBody [data-action="add-price"][data-pid="p_ud_' + itemKey + '"] >> nth=0');
    await page.waitForSelector('#sheetBody form[data-form="price-add"][data-id="p_ud_' + itemKey + '"]');
  }
  const tagState = (pid) => ev((id) => {
    const f = document.querySelector('#sheetBody form[data-form="price-add"][data-id="' + id + '"]');
    const v = (n) => { const e = f.elements.namedItem(n); return e ? (e.type === 'checkbox' ? e.checked : e.value) : null; };
    const m = (n) => { const e = f.elements.namedItem(n); return !!e && e.classList.contains('scan-filled'); };
    const box = f.querySelector('.promo-box[data-kinds="discount conditional"]');
    return { price: v('price'), mPrice: m('price'), loose: v('loose'), mLoose: m('loose'), packQty: v('packQty'), packUnit: v('packUnit'), mPack: m('packQty'), looseUnit: v('looseUnit'),
      promoKind: v('promoKind'), refPrice: v('refPrice'), mRef: m('refPrice'), refShown: !!box && !box.hidden, brand: v('brand'), mBrand: m('brand'), source: v('source'), date: v('date'),
      packBox: !document.getElementById('packBox').hidden, looseBox: !document.getElementById('looseBox').hidden,
      firstIsTag: document.getElementById('sheetBody').firstElementChild.classList.contains('scan-tag'),
      out: (document.querySelector('#sheetBody [data-scan-out="tag:' + id + '"]') || {}).textContent || '' };
  }, pid);

  // ============================================================ start
  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  // The price feeds' quiet start pass (3.5 s after start) is switched off, as in the other track checks.
  await ev(() => { const F = window.TS.pricefeed; if (F && F.feeds && F.setEnabled) F.feeds().forEach((f) => F.setEnabled(f.id, false)); });
  await page.waitForTimeout(300);
  await ev(pageSetup);
  ok('the phone app reads photos here (mocked recognizeText): TS.ocr.available()', await ev(() => !!(TS.ocr && TS.ocr.available() && TS.scan && TS.scan.available())));
  await ev(seed, TODAY);
  await tab('cart');
  const plan = await ev(() => { const p = TS.views.lastPlan; return p ? { stops: p.stops.map((s) => s.sellerId), unpriced: p.unpriced } : null; });
  ok('the test list is planned at Carrefour, the soap with no price', !!plan && plan.stops.join() === 'carrefour' && plan.unpriced.indexOf('li_ud_soap') !== -1, JSON.stringify(plan));

  // ============================================================ Finish trip › Scan receipt
  await openFinish();
  const targets = await page.$$eval('#sheetBody [data-action="scan-open"]', (b) => b.map((x) => x.getAttribute('data-for')));
  ok('Finish trip: a Scan receipt button for the shop and for the other items', targets.join() === 'trip:0,trip:other', targets.join());
  ok('the buttons say what they do', /Scan receipt/.test(await text('#sheetBody .scan-trip')) && /Fills in the amounts from a photo of the receipt/.test(await text('#sheetBody .scan-trip')));
  await shot('D1-finish-scan-buttons');

  // a version without the receipt reader (TS.receipt empty): it says so, and nothing breaks
  await ev(() => { window.__keepReceipt = TS.receipt; TS.receipt = {}; });
  await page.click('#sheetBody [data-action="scan-open"][data-for="trip:0"]');
  ok('no receipt reader yet: "cannot read receipts from photos yet", no photo asked for', /This version of TuniSmart cannot read receipts from photos yet/.test(await outText('trip:0')) &&
    !(await page.isVisible('#sheetBody [data-scan-choose="trip:0"]')), await outText('trip:0'));
  await ev(() => { TS.receipt = window.__keepReceipt; window.__canned.install(); });

  // the camera, with the busy state while the phone reads
  await page.click('#sheetBody [data-action="scan-open"][data-for="trip:0"]');
  const choices = await page.$$eval('#sheetBody [data-scan-choose="trip:0"] [data-action="scan-pick"]', (b) => b.map((x) => x.getAttribute('data-src') + ':' + x.textContent.trim()));
  ok('the button offers Take a photo and Choose a photo', choices.join('|') === 'camera:Take a photo|upload:Choose a photo', choices.join('|'));
  ok('the earlier message went when the chooser opened', !/cannot read/.test(await outText('trip:0')));
  await setCanned({ receipt: R1 });
  await setOcr({ mode: 'ok', delay: 900, body: ocrBody([{ text: 'CARREFOUR' }, { text: 'LAIT DEMI ECREME 1L', amount: '2,640' }]) });
  let busy = null;
  const cam = await photo('trip:0', 'camera', SMALL, async () => {
    await page.waitForSelector('#sheetBody [data-scan-out="trip:0"] .scan-busy', { timeout: 5000 }).catch(() => null);
    busy = await ev(() => ({ text: (document.querySelector('#sheetBody [data-scan-out="trip:0"] .scan-busy') || {}).textContent || '',
      disabled: Array.prototype.every.call(document.querySelectorAll('#sheetBody [data-for="trip:0"]'), (b) => b.disabled) }));
  });
  ok('Take a photo opens the camera input (fileCamera, capture=environment)', cam === 'fileCamera' && (await page.getAttribute('#fileCamera', 'capture')) === 'environment', cam);
  ok('while the phone reads: "Reading the receipt…", the buttons of this shop wait', !!busy && busy.text === 'Reading the receipt…' && busy.disabled, JSON.stringify(busy));
  const call1 = await ev(() => window.__ocr.calls[window.__ocr.calls.length - 1]);
  ok('the photo goes to the app as JPEG base64, without a data: prefix, at its own size (small)', !!call1 && call1.head === '/9j/' && !call1.prefixed && call1.w === 120 && call1.h === 200, JSON.stringify(call1));
  let st = await tripState();
  ok('matched lines: their amounts filled in', st.milk.paid === '2.640' && st.rice.paid === '3.100' && st.tomato.paid === '2.790', [st.milk.paid, st.rice.paid, st.tomato.paid].join(' '));
  ok('their quantities too, when the units agree (pieces, kg)', st.milk.qty === '2' && st.rice.qty === '1' && st.tomato.qty === '1.55' && st.tomato.mQty, [st.milk.qty, st.rice.qty, st.tomato.qty].join(' '));
  ok('filled-in fields are marked "from receipt"', st.milk.mPaid && st.rice.mPaid && st.tomato.mPaid && st.chips === 3 && /from receipt/.test(await text('#sheetBody .pline .scan-chip')), 'chips ' + st.chips);
  ok('a line not on the receipt is left as it was (other item, empty)', st.soap.paid === '' && !st.soap.mPaid);
  ok('"All amounts match my receipt" stays unticked', st.confirmed === false);
  const lines1 = await ev(() => window.__canned.calls.matchToPlan[window.__canned.calls.matchToPlan.length - 1]);
  const byKey1 = {}; (lines1 || []).forEach((l) => { byKey1[l.key] = l; });
  ok('matchToPlan gets this stop\'s lines: key, name, brand, quantity, unit and planned amount',
    !!byKey1.li_ud_milk && byKey1.li_ud_milk.name === 'Lait demi-écrémé' && byKey1.li_ud_milk.brand === 'Lumo' && byKey1.li_ud_milk.unit === 'unit' && byKey1.li_ud_milk.qty === 2 && Math.abs(byKey1.li_ud_milk.expected - 2.7) < 0.001 &&
    !!byKey1.li_ud_tomato && byKey1.li_ud_tomato.unit === 'kg' && byKey1.li_ud_tomato.qty === 1.5 && Math.abs(byKey1.li_ud_tomato.expected - 2.7) < 0.001 &&
    !!byKey1.li_ud_rice && Math.abs(byKey1.li_ud_rice.expected - 2.95) < 0.001, JSON.stringify(lines1));
  ok('…and the other items while "Bought at" is this shop, with no planned amount', !!byKey1.li_ud_soap && byKey1.li_ud_soap.expected === null);
  const sum1 = await text('#sheetBody [data-scan-out="trip:0"] .scan-sum');
  ok('summary: lines read, filled in, not on this trip', /Read 5 lines · 3 filled in · 2 not on this trip/.test(sum1), sum1.slice(0, 120));
  ok('summary: the receipt total against the lines filled in', /Receipt total 17\.130 DT · lines filled in 8\.530 DT/.test(sum1));
  ok('summary: the lines not on this trip, with their amounts', /Not on this trip: Cafe Moulu 250G 6\.400 DT · Yaourt Nature 2\.200 DT/.test(sum1) && (await page.$('#sheetBody [data-action="scan-trip-others"][data-key="0"]')) !== null);
  ok('summary: an other item missing from a shop\'s receipt is not called missing', !/Not found on the receipt/.test(sum1));
  ok('summary: nothing is saved until Save trip', /Nothing is saved until you tap Save trip/.test(sum1));
  ok('summary: the date of the receipt offered', sum1.indexOf('The receipt is dated') !== -1 && /Use this date/.test(sum1));
  await shot('D2-finish-filled');
  await wiring();
  await page.click('#sheetBody [data-action="scan-trip-date"][data-key="0"]');
  st = await tripState();
  ok('"Use this date" puts the receipt\'s date in, marked', st.date === YESTERDAY && st.mDate, st.date);
  // a change by hand: the field is no longer marked
  await typeInto('#sheetBody input[name="paid_li_ud_rice"]', '3.050');
  st = await tripState();
  ok('an amount changed by hand is no longer marked', st.rice.paid === '3.050' && !st.rice.mPaid && st.milk.mPaid, JSON.stringify(st.rice));

  // ---- the lines not on this trip: their prices through the review, over Finish trip
  await page.click('#sheetBody [data-action="scan-trip-others"][data-key="0"]');
  await page.waitForSelector('#sheetBody form[data-form="scan-review"]');
  let rv = await reviewState();
  ok('Save their prices… opens the review of those lines', rv.title === 'Other prices on the receipt' && rv.rows.length === 2, rv.title + ' · ' + rv.rows.length);
  ok('it says it saves prices only, not what was spent', /This saves their prices only, not what you spent/.test(rv.note), rv.note);
  ok('shop = this stop\'s shop, date = the trip\'s date', rv.shop === 'carrefour' && rv.date === YESTERDAY, rv.shop + ' ' + rv.date);
  ok('a sure match: ticked, its product chosen, the others listed', rv.rows[0].on && rv.rows[0].pid === 'p_ud_coffee' && /match/.test(rv.rows[0].text) &&
    rv.rows[0].groups.join() === 'Best match:1,All products:' + (rv.products - 1), rv.rows[0].groups.join());
  ok('a possible match: ticked, "possible match — check", its alternatives first', rv.rows[1].on && rv.rows[1].pid === 'p_ud_yogurt' && /possible match — check/.test(rv.rows[1].text) &&
    rv.rows[1].groups.join() === 'Best match:1,Other matches:1,All products:' + (rv.products - 2), rv.rows[1].groups.join());
  ok('price each and quantity from the receipt; a discount shown with the price before it', rv.rows[0].price === '6.400' && rv.rows[0].qty === '1' && rv.rows[1].price === '0.550' && rv.rows[1].qty === '4' &&
    /after a discount: 0\.600 DT each before/.test(rv.rows[1].text), rv.rows[1].price + ' ' + rv.rows[1].qty);
  ok('the button counts the ticked lines', /Save 2 prices/.test(rv.submit), rv.submit);
  await shot('D3-review-from-trip');
  await wiring();
  let t0 = await toastCount();
  await page.click('#sheetBody form[data-form="scan-review"] button[type="submit"]');
  await page.waitForSelector('#sheetBody form[data-form="finish"]');
  await page.waitForTimeout(150);
  let saved = await receiptPrices();
  let toasts = await toastsSince(t0);
  ok('saved: one receipt price per ticked line, with Undo', saved.length === 2 && toasts.some((t) => t.text === 'Saved 2 prices from the receipt · Carrefour' && t.action === 'Undo'), JSON.stringify(toasts));
  const coffee1 = saved.filter((r) => r.productId === 'p_ud_coffee')[0], yog1 = saved.filter((r) => r.productId === 'p_ud_yogurt')[0];
  ok('the record: source receipt, the shop, the date, the pack from the size in the name', !!coffee1 && coffee1.source === 'receipt' && coffee1.sellerId === 'carrefour' && coffee1.date === YESTERDAY &&
    coffee1.price === 6.4 && coffee1.packQty === 250 && coffee1.packUnit === 'g' && coffee1.loose === false && coffee1.brand === '', JSON.stringify(coffee1));
  ok('a discounted line: the price paid, a discount promotion with the price before it, the product\'s pack', !!yog1 && yog1.price === 0.55 && yog1.packQty === 1 && yog1.packUnit === 'unit' &&
    !!yog1.promo && yog1.promo.kind === 'discount' && yog1.promo.refPrice === 0.6, JSON.stringify(yog1));
  st = await tripState();
  ok('back on Finish trip: what was filled in and typed is still there, still marked', st.milk.paid === '2.640' && st.milk.mPaid && st.rice.paid === '3.050' && !st.rice.mPaid &&
    st.tomato.paid === '2.790' && st.date === YESTERDAY && st.chips === 3, JSON.stringify({ m: st.milk, r: st.rice, d: st.date }));
  ok('…and the summary says the prices are saved', /Saved 2 prices of these lines/.test(await outText('trip:0')));
  await page.click('#toastAction');
  await page.waitForTimeout(150);
  ok('Undo deletes the prices just saved', (await receiptPrices()).length === 0);
  ok('…and the summary no longer says they are saved', !/Saved 2 prices/.test(await outText('trip:0')));
  await hideToast();

  // ---- a second photo for the same shop replaces the first; the gallery; a receipt of another chain
  await setCanned({ receipt: R2 });
  await setOcr({ delay: 150 });
  const up = await photo('trip:0', 'upload', SMALL);
  st = await tripState();
  ok('Choose a photo opens the gallery input (fileUpload)', up === 'fileUpload', up);
  ok('a new photo replaces what the last one filled in (its date too); a change by hand stays', st.milk.paid === '2.600' && st.milk.mPaid && st.tomato.paid === '2.700' && !st.tomato.mPaid &&
    st.tomato.qty === '1.5' && st.rice.paid === '3.050' && st.date === TODAY && !st.mDate, JSON.stringify({ m: st.milk.paid, t: st.tomato.paid + '/' + st.tomato.qty, r: st.rice.paid, d: st.date }));
  ok('a receipt of another chain: "looks like Monoprix\'s — check"', /This receipt looks like Monoprix’s — check that it is the receipt of this shop/.test(await outText('trip:0')));
  ok('the lines not found are named, with what to do', /Not found on the receipt: Riz long, Tomates — untick them if you did not buy them/.test(await outText('trip:0')), await outText('trip:0'));
  t0 = await toastCount();
  await page.click('#sheetBody [data-action="scan-trip-clear"][data-key="0"]');
  st = await tripState();
  toasts = await toastsSince(t0);
  ok('"Undo the amounts" puts back what was there before the photo', st.milk.paid === '2.700' && !st.milk.mPaid && st.chips === 0 && (await outText('trip:0')).trim() === '' &&
    toasts.some((t) => t.text === 'The amounts from the receipt were taken out'), JSON.stringify({ m: st.milk, chips: st.chips }));
  await hideToast();

  // ---- the other items' receipt: their amounts, and "Bought at" from the chain on it
  await setCanned({ receipt: R3 });
  await photo('trip:other', 'upload', SMALL);
  st = await tripState();
  const linesO = await ev(() => window.__canned.calls.matchToPlan[window.__canned.calls.matchToPlan.length - 1]);
  ok('Other items: matched against the other items only', (linesO || []).map((l) => l.key).join() === 'li_ud_soap' && linesO[0].expected === null, JSON.stringify(linesO));
  ok('Other items: the amount filled in and "Bought at" set to the shop of the receipt, both marked', st.soap.paid === '4.500' && st.soap.mPaid && st.otherSeller === 'aziza' && st.mOther,
    st.soap.paid + ' ' + st.otherSeller);
  ok('Other items: its own summary', /Read 1 line · 1 filled in · 0 not on this trip/.test(await outText('trip:other')));

  // ---- one photo at a time
  await setCanned({ receipt: R1 });
  await setOcr({ delay: 1500 });
  t0 = await toastCount();
  await photo('trip:0', 'camera', SMALL, async () => {
    await page.click('#sheetBody [data-action="scan-open"][data-for="trip:other"] >> nth=0');
    await page.click('#sheetBody [data-action="scan-pick"][data-src="camera"][data-for="trip:other"]');
  });
  toasts = await toastsSince(t0);
  ok('a second photo while one is read: "Still reading the last photo — one moment"', toasts.some((t) => t.text === 'Still reading the last photo — one moment'), JSON.stringify(toasts));
  await hideToast();
  await setOcr({ delay: 150 });

  // ---- what goes wrong, in words (the amounts read before stay, summed up under the message)
  const msg = async (label, f, file) => {
    await setOcr(f.ocr || {});
    if (f.canned) await setCanned(f.canned);
    await photo('trip:0', 'upload', file || SMALL);
    const o = await outText('trip:0'), warn = await page.$('#sheetBody [data-scan-out="trip:0"] .scan-msg.warn');
    await setOcr({ mode: 'ok' });
    await setCanned({ throwReceipt: false });
    return { o, warn: !!warn };
  };
  let m1 = await msg('ocr_failed', { ocr: { mode: 'fail', error: 'ocr_failed', body: SOME_TEXT } });
  ok('the reading failed: "Couldn’t read the text — try again with the whole receipt flat and well lit"', m1.warn && /Couldn’t read the text — try again with the whole receipt flat and well lit/.test(m1.o) && /Read 5 lines/.test(m1.o), m1.o.slice(0, 160));
  m1 = await msg('busy', { ocr: { mode: 'refuse', refusal: 'busy' } });
  ok('the app is busy: "Still reading the last photo — try again in a moment"', m1.warn && /Still reading the last photo — try again in a moment/.test(m1.o), m1.o.slice(0, 120));
  m1 = await msg('too_large', { ocr: { mode: 'refuse', refusal: 'too_large' } });
  ok('too large: "This photo is too large to read…"', m1.warn && /This photo is too large to read — take it again or choose a smaller one/.test(m1.o), m1.o.slice(0, 120));
  m1 = await msg('no_text', { ocr: { mode: 'ok', body: BLANK } });
  ok('no text on the photo: "No text found on this photo…"', m1.warn && /No text found on this photo — try again with the whole receipt flat and well lit/.test(m1.o), m1.o.slice(0, 120));
  const callsBefore = await ev(() => window.__ocr.calls.length);
  m1 = await msg('bad_image', { ocr: { mode: 'ok', body: SOME_TEXT } }, BROKEN);
  ok('a file that is not a picture: "This photo could not be opened…", nothing sent to the app', m1.warn && /This photo could not be opened — take it again or choose another one/.test(m1.o) &&
    (await ev(() => window.__ocr.calls.length)) === callsBefore, m1.o.slice(0, 120));
  m1 = await msg('parser error', { ocr: { mode: 'ok', body: SOME_TEXT }, canned: { throwReceipt: true } });
  ok('an error in the receipt reader: "No price lines found…", the sheet keeps working', m1.warn && /No price lines found on this photo/.test(m1.o) && !!(await tripState()), m1.o.slice(0, 120));
  ok('the tick "All amounts match my receipt" was never set', (await tripState()).confirmed === false);
  await wiring();

  // ============================================================ "Scan a receipt" from History (offline), the review
  await closeAll();
  await tab('savings');
  await page.click('.view.active [data-action="open-history"]');
  await page.waitForSelector('#sheetBody .scan-entry');
  ok('History: "Scan a receipt", saying it saves prices, not spending', /Scan a receipt/.test(await text('#sheetBody .scan-entry')) && /To record what you spent, use Finish trip/.test(await text('#sheetBody .scan-entry')));
  await shot('D4-history-entry');
  await page.click('#sheetBody .scan-entry [data-action="scan-receipt"]');
  await page.waitForSelector('#sheetBody [data-scan-out="receipt"]', { state: 'attached' });
  ok('the Scan a receipt sheet: the line about prices only, the camera and the gallery', (await text('#sheetTitle')) === 'Scan a receipt' &&
    /This saves prices only\. To record what you spent, use Finish trip\./.test(await text('#sheetBody')) &&
    (await page.$$('#sheetBody [data-action="scan-pick"][data-for="receipt"]')).length === 2);
  await shot('D5-scan-sheet');
  await wiring();
  await ctx.setOffline(true);
  await setCanned({ receipt: R4 });
  await setOcr({ mode: 'ok', delay: 300, body: SOME_TEXT });
  let busyR = '';
  await photo('receipt', 'upload', BIG, async () => {
    await page.waitForSelector('#sheetBody [data-scan-out="receipt"] .scan-busy', { timeout: 5000 }).catch(() => null);
    busyR = await text('#sheetBody [data-scan-out="receipt"] .scan-busy');
  });
  await page.waitForSelector('#sheetBody form[data-form="scan-review"]', { timeout: 5000 }).catch(() => null);
  ok('offline, a photo is read on the phone: the review opens', !!(await page.$('#sheetBody form[data-form="scan-review"]')) && busyR === 'Reading the receipt…', busyR);
  const call2 = await ev(() => window.__ocr.calls[window.__ocr.calls.length - 1]);
  ok('a large photo is made smaller before it goes: longest side 2400 px (3000 × 1500 → 2400 × 1200)', !!call2 && call2.w === 2400 && call2.h === 1200 && call2.head === '/9j/', JSON.stringify(call2));
  rv = await reviewState();
  ok('the review: "This saves prices only. To record what you spent, use Finish trip."', rv.title === 'Prices on the receipt' && rv.note === 'This saves prices only. To record what you spent, use Finish trip.', rv.note);
  ok('shop from the chain on the receipt, date read from it, both said', rv.shop === 'carrefour' && rv.date === YESTERDAY && /shop read from the receipt/.test(rv.meta) && /date read from the receipt/.test(rv.meta), rv.meta);
  ok('every line with a price, ticked when matched (sure or possible)', rv.rows.length === 4 && rv.rows.map((r) => r.on).join() === 'true,true,false,true', rv.rows.map((r) => r.on).join());
  ok('a weighed line: price per kg and its kg', rv.rows[1].priceLabel === 'Price per kg (DT)' && rv.rows[1].price === '1.900' && rv.rows[1].qty === '0.75' && rv.rows[1].pid === 'p_ud_tomato', rv.rows[1].priceLabel + ' ' + rv.rows[1].price);
  ok('a line of no known product: unticked, "no product found", "hard to read", every product offered', !rv.rows[2].on && rv.rows[2].pid === '' && rv.rows[2].first === 'Choose the product…' &&
    /no product found/.test(rv.rows[2].text) && /hard to read/.test(rv.rows[2].text) && rv.rows[2].groups.join() === 'All products:' + rv.products, rv.rows[2].groups.join());
  ok('the button: Save 3 prices', /Save 3 prices/.test(rv.submit), rv.submit);
  await shot('D6-review');
  await wiring();
  // a ticked line without a product is refused, in words
  await page.check('#sheetBody input[name="on_2"]');
  ok('ticking a line counts it', /Save 4 prices/.test((await reviewState()).submit));
  t0 = await toastCount();
  await page.click('#sheetBody form[data-form="scan-review"] button[type="submit"]');
  await page.waitForTimeout(150);
  toasts = await toastsSince(t0);
  ok('a ticked line with no product: "Choose the product of each ticked line, or untick it", nothing saved', toasts.some((t) => t.text === 'Choose the product of each ticked line, or untick it') && (await receiptPrices()).length === 0, JSON.stringify(toasts));
  await hideToast();
  await page.selectOption('#sheetBody select[name="pid_2"]', 'p_ud_soap');
  rv = await reviewState();
  ok('a product chosen for a line keeps it ticked', rv.rows[2].on && /Save 4 prices/.test(rv.submit));
  await page.selectOption('#sheetBody select[name="pid_2"]', '');
  rv = await reviewState();
  ok('"Choose the product…" unticks it', !rv.rows[2].on && /Save 3 prices/.test(rv.submit), rv.submit);
  await typeInto('#sheetBody input[name="qty_0"]', '2');
  ok('a quantity corrected: the price each follows from the amount on the receipt', (await reviewState()).rows[0].price === '3.200');
  t0 = await toastCount();
  await page.click('#sheetBody form[data-form="scan-review"] button[type="submit"]');
  await page.waitForTimeout(200);
  saved = await receiptPrices();
  toasts = await toastsSince(t0);
  ok('Save: one receipt price per ticked line, a toast with Undo, back to History', saved.length === 3 && toasts.some((t) => t.text === 'Saved 3 prices from the receipt · Carrefour' && t.action === 'Undo') &&
    (await ev(() => TS.ui.sheetKey())) === 'history', JSON.stringify(toasts));
  const c4 = saved.filter((r) => r.productId === 'p_ud_coffee')[0], t4 = saved.filter((r) => r.productId === 'p_ud_tomato')[0], y4 = saved.filter((r) => r.productId === 'p_ud_yogurt')[0];
  ok('a pack line: per pack (the size in its name), its brand when the line names one the product has', !!c4 && c4.price === 3.2 && c4.packQty === 250 && c4.packUnit === 'g' && !c4.loose && c4.brand === 'Vero' &&
    c4.source === 'receipt' && c4.sellerId === 'carrefour' && c4.date === YESTERDAY, JSON.stringify(c4));
  ok('a weighed line: its price per kg, sold loose', !!t4 && t4.price === 1.9 && t4.loose === true && t4.packQty === 1 && t4.packUnit === 'kg', JSON.stringify(t4));
  ok('a discounted line: a discount promotion with the price before it', !!y4 && y4.price === 0.55 && !!y4.promo && y4.promo.kind === 'discount' && y4.promo.refPrice === 0.6, JSON.stringify(y4));
  ok('the shop is remembered for the next receipt', (await ev(() => TS.store.meta('scan.lastShop', null))) === 'carrefour');
  t0 = await toastCount();
  await page.click('#toastAction');
  await page.waitForTimeout(150);
  toasts = await toastsSince(t0);
  ok('Undo deletes the 3 prices', (await receiptPrices()).length === 0 && toasts.some((t) => t.text === 'The 3 prices from the receipt were removed'), JSON.stringify(toasts));
  await ctx.setOffline(false);
  await hideToast();

  // ============================================================ "Scan a receipt" from List options; a chain with no shop yet
  await closeAll();
  await tab('lists');
  await page.click('#listOptionsBtn');
  await page.waitForSelector('#sheetBody .scan-entry');
  ok('List options: "Prices from a receipt" with Scan a receipt', /Prices from a receipt/.test(await text('#sheetBody')) && (await page.$('#sheetBody .scan-entry [data-action="scan-receipt"]')) !== null);
  await shot('D7-list-options-entry');
  await page.click('#sheetBody .scan-entry [data-action="scan-receipt"]');
  await page.waitForSelector('#sheetBody [data-scan-out="receipt"]', { state: 'attached' });
  await setCanned({ receipt: R5 });
  await photo('receipt', 'camera', SMALL);
  await page.waitForSelector('#sheetBody form[data-form="scan-review"]', { timeout: 5000 }).catch(() => null);
  rv = await reviewState();
  ok('a chain the household has no shop for: a new shop with its name, today\'s date', !!rv && rv.shop === '__new' && rv.newShop && rv.newName === 'Géant' && rv.date === TODAY, rv && (rv.shop + ' ' + rv.newName + ' ' + rv.date));
  t0 = await toastCount();
  await page.click('#sheetBody form[data-form="scan-review"] button[type="submit"]');
  await page.waitForTimeout(200);
  const geant = await ev(() => TS.store.all('sellers').filter((s) => s.name === 'Géant')[0] || null);
  saved = await receiptPrices();
  ok('saved at the new shop (a supermarket), back to List options', !!geant && geant.type === 'supermarket' && saved.length === 1 && saved[0].sellerId === geant.id && (await ev(() => TS.ui.sheetKey())) === 'list-options',
    JSON.stringify(geant && { id: geant.id, type: geant.type }));
  await page.click('#toastAction');
  await page.waitForTimeout(100);
  await hideToast();
  ok('Undo also removes the shop the save created, and it is no longer the shop last used (S12)', !!geant && (await ev((id) => !TS.store.get('sellers', id) || !!TS.store.get('sellers', id).deleted, geant.id)) && (await ev(() => TS.store.meta('scan.lastShop', null))) !== geant.id);
  // a receipt naming no shop: the last shop used
  await ev(() => TS.store.setMeta('scan.lastShop', 'aziza'));
  await ev(() => TS.scan.openReview({ items: [{ raw: 'RIZ LONG 1KG', name: 'Riz Long 1Kg', qty: 1, unit: 'unit', unitPrice: 2.99, amount: 2.99, discount: 0, code: '', confidence: 'high', row: 0 }], receipt: { shop: null, date: null, items: [], total: null } }, {}));
  rv = await reviewState();
  ok('a receipt naming no shop: the last shop used, not said to be read', !!rv && !!geant && rv.shop === 'aziza' && !/shop read/.test(rv.meta), rv && rv.shop);
  ok('nothing was saved without Save, and Undo left nothing behind', (await receiptPrices()).length === 0);
  // (integration) the reader counts a line with no weight on it as one article (qty 1, unit 'unit'): for a product bought
  // by weight its price per kg is not on the receipt, so it starts unticked and says so; a pack line of a kg product does not
  await ev(() => TS.scan.openReview({ items: [{ raw: 'TOMATES', name: 'Tomates', qty: 1, unit: 'unit', unitPrice: 2.79, amount: 2.79, discount: 0, code: '', confidence: 'high', row: 0 },
    { raw: 'RIZ LONG 1KG', name: 'Riz Long 1Kg', qty: 1, unit: 'unit', unitPrice: 2.99, amount: 2.99, discount: 0, code: '', confidence: 'high', row: 1 }], receipt: { shop: null, date: null, items: [], total: null } }, {}));
  rv = await reviewState();
  ok('a line with no weight, of a product bought by weight: unticked, "no weight on the receipt"; a 1 kg pack line ticked', !!rv && rv.rows.length === 2 && !rv.rows[0].on && rv.rows[0].pid === 'p_ud_tomato' &&
    /no weight on the receipt/.test(rv.rows[0].text) && /its price per kg is unknown: tick it only if it was a pack/.test(rv.rows[0].text) && rv.rows[1].on && rv.rows[1].pid === 'p_ud_rice' &&
    !/no weight/.test(rv.rows[1].text) && /Save 1 price/.test(rv.submit), rv && rv.rows.map((r) => r.on + ':' + r.pid).join(' ') + ' · ' + rv.submit);
  await closeAll();

  // ============================================================ price form › Read the price tag
  await openPriceForm('milk');
  ok('price form: "Read the price tag" at the top', (await tagState('p_ud_milk')).firstIsTag && /Read the price tag/.test(await text('#sheetBody .scan-tag')));
  await setCanned({ tag: T1 });
  await setOcr({ mode: 'ok', delay: 500, body: SOME_TEXT });
  let busyT = '';
  const camT = await photo('tag:p_ud_milk', 'camera', SMALL, async () => {
    await page.waitForSelector('#sheetBody [data-scan-out="tag:p_ud_milk"] .scan-busy', { timeout: 5000 }).catch(() => null);
    busyT = await text('#sheetBody [data-scan-out="tag:p_ud_milk"] .scan-busy');
  });
  let tg = await tagState('p_ud_milk');
  ok('the tag: camera, "Reading the price tag…"', camT === 'fileCamera' && busyT === 'Reading the price tag…', busyT);
  ok('the tag fills in the price, marked', tg.price === '1.250' && tg.mPrice, tg.price);
  ok('…the pack size and unit', !tg.loose && tg.packBox && tg.packQty === '1' && tg.packUnit === 'l' && tg.mPack, tg.packQty + ' ' + tg.packUnit);
  ok('…the old price as a discount with the regular price', tg.promoKind === 'discount' && tg.refPrice === '1.450' && tg.refShown && tg.mRef, tg.promoKind + ' ' + tg.refPrice);
  ok('…a brand the product has', tg.brand === 'Lumo' && tg.mBrand);
  ok('the source stays "Seen on the shelf / label", the date is today', tg.source === 'verified' && tg.date === TODAY, tg.source + ' ' + tg.date);
  ok('"Read from the tag: … — check it before saving"', /Read from the tag: “LAIT DEMI ECREME LUMO 1L” · 1\.250 DT · 1 L · was 1\.450 DT · Lumo — check it before saving/.test(tg.out) &&
    /Where the price comes from stays “Seen on the shelf \/ label”/.test(tg.out) && !/looks like/.test(tg.out), tg.out.slice(0, 200));
  await shot('D8-tag-filled');
  await wiring();
  await page.click('#sheetBody form[data-form="price-add"] button[type="submit"]');
  await page.waitForTimeout(200);
  const tagRec = await ev(() => TS.store.all('prices').filter((r) => r.productId === 'p_ud_milk' && r.price === 1.25)[0] || null);
  ok('saved as a shelf price: source verified, the pack, the brand, the discount with its regular price', !!tagRec && tagRec.source === 'verified' && tagRec.packQty === 1 && tagRec.packUnit === 'l' && !tagRec.loose &&
    tagRec.brand === 'Lumo' && !!tagRec.promo && tagRec.promo.kind === 'discount' && tagRec.promo.refPrice === 1.45, JSON.stringify(tagRec && { s: tagRec.source, p: tagRec.promo }));
  // correcting a recorded price: no tag reading there
  await closeAll();
  await ev((id) => { const b = document.createElement('button'); b.setAttribute('data-action', 'price-edit'); b.setAttribute('data-id', id); document.body.appendChild(b); b.click(); b.remove(); }, tagRec ? tagRec.id : '');
  await page.waitForSelector('#sheetBody form[data-form="price-add"]', { timeout: 5000 }).catch(() => null);
  ok('editing a recorded price: no "Read the price tag"', !!(await page.$('#sheetBody form[data-form="price-add"][data-rec]')) && !(await page.$('#sheetBody .scan-tag')));
  // a loose tag, a brand the product does not have
  await openPriceForm('tomato');
  await setCanned({ tag: T2 });
  await setOcr({ delay: 150 });
  const upT = await photo('tag:p_ud_tomato', 'upload', SMALL);
  tg = await tagState('p_ud_tomato');
  ok('a tag per kg: loose, per kg, the price per kg', upT === 'fileUpload' && tg.loose && tg.looseBox && tg.looseUnit === 'kg' && tg.price === '1.900' && /1\.900 DT\/kg/.test(tg.out), tg.price + ' ' + tg.looseUnit);
  ok('a brand the product does not have is not filled in', tg.brand !== 'Marque Inconnue' && !tg.mBrand, tg.brand);
  // the tag of another product
  await openPriceForm('rice');
  await ev(() => { window.__keepReceipt = TS.receipt; TS.receipt = {}; });
  await page.click('#sheetBody [data-action="scan-open"][data-for="tag:p_ud_rice"]');
  ok('no tag reader yet: "cannot read price tags from photos yet"', /This version of TuniSmart cannot read price tags from photos yet/.test(await outText('tag:p_ud_rice')));
  await ev(() => { TS.receipt = window.__keepReceipt; window.__canned.install(); });
  await setCanned({ tag: T3 });
  await photo('tag:p_ud_rice', 'camera', SMALL);
  tg = await tagState('p_ud_rice');
  ok('a tag that names another product: "looks like Café moulu, not Riz long — check"', /The tag’s name looks like Café moulu, not Riz long — check that this is the right tag\./.test(tg.out) &&
    tg.price === '6.400' && tg.packQty === '250' && tg.packUnit === 'g', tg.out.slice(0, 200));
  await shot('D9-tag-other-product');
  await wiring();

  // ============================================================ the real parser (track R), once merged
  const real = await ev(() => ({ parseReceipt: !!window.__real.parseReceipt, matchToPlan: !!window.__real.matchToPlan, matchItems: !!window.__real.matchItems, parseTag: !!window.__real.parseTag }));
  if (real.parseReceipt && real.matchToPlan) {
    await ev(() => window.__canned.useReal());
    await openFinish();
    await setOcr({ mode: 'ok', delay: 150, body: REAL_RECEIPT });
    await photo('trip:0', 'upload', SMALL);
    const o = await outText('trip:0'), s = await tripState();
    ok('real parser: Finish trip reads a simple receipt and fills in a line', /Read \d+ lines?/.test(o) && s.chips >= 1, o.slice(0, 160));
    await ev(() => window.__canned.install());
  } else skip('real parser: Finish trip reads a simple receipt and fills in a line');
  if (real.parseReceipt) {
    await ev(() => window.__canned.useReal());
    await closeAll();
    await tab('savings');
    await page.click('.view.active [data-action="open-history"]');
    await page.click('#sheetBody .scan-entry [data-action="scan-receipt"]');
    await page.waitForSelector('#sheetBody [data-scan-out="receipt"]', { state: 'attached' });
    await setOcr({ mode: 'ok', delay: 150, body: REAL_RECEIPT });
    await photo('receipt', 'upload', SMALL);
    await page.waitForSelector('#sheetBody form[data-form="scan-review"]', { timeout: 5000 }).catch(() => null);
    const r = await reviewState();
    ok('real parser: the review lists the lines of a simple receipt', !!r && r.rows.length >= 1, r ? r.rows.length + ' rows · shop ' + r.shop : await text('#sheetBody'));
    ok('real parser: the shop is read from the receipt (Carrefour)', !!r && r.shop === 'carrefour', r && r.shop);
    await ev(() => window.__canned.install());
  } else {
    skip('real parser: the review lists the lines of a simple receipt');
    skip('real parser: the shop is read from the receipt (Carrefour)');
  }
  if (real.parseTag) {
    await ev(() => window.__canned.useReal());
    await openPriceForm('rice');
    await setOcr({ mode: 'ok', delay: 150, body: REAL_TAG });
    await photo('tag:p_ud_rice', 'upload', SMALL);
    const t = await tagState('p_ud_rice');
    ok('real parser: a simple tag fills in a price', Number(t.price) > 0 && /Read from the tag/.test(t.out), t.price + ' · ' + t.out.slice(0, 120));
    await ev(() => window.__canned.install());
  } else skip('real parser: a simple tag fills in a price');

  // ============================================================ end to end on track R's fixtures (tests/fixtures/ocr)
  // The real parser and matcher, the mocked app answering 'queued' then TS.bridge._done(id, { status: 200 }, the JSON text
  // of a fixture) — or the object itself (asObject), which TS.ocr takes as well. What the screens show comes from R's output.
  if (real.parseReceipt && real.matchToPlan && real.matchItems && real.parseTag) {
    await ev(() => {
      const C = window.__canned, RR = window.__real;
      C.realOpts = [];
      ['parseReceipt', 'parseTag'].forEach((k) => { const f = RR[k]; RR[k] = function (o, opts) { C.realOpts.push({ fn: k, opts: JSON.parse(JSON.stringify(opts || null)) }); return f(o, opts); }; });
      C.useReal();
    });
    const lastOpts = (fn) => ev((k) => (window.__canned.realOpts.filter((x) => x.fn === k).pop() || {}).opts || null, fn);

    // ---- Finish trip: an MG receipt (weighed lines) for the Carrefour stop, as JSON text
    await openFinish();
    const pre = await tripState(), nBuy = await ev(() => TS.store.all('purchases').length);
    await setOcr({ mode: 'ok', delay: 150, body: FX.mg, asObject: false });
    await photo('trip:0', 'upload', SMALL);
    let fe = await tripState(), fo = await outText('trip:0');
    ok('fixtures, Finish trip (MG receipt, JSON text): the milk and the tomatoes filled in with their quantities, marked', fe.milk.paid === '2.700' && fe.milk.qty === '2' && fe.milk.mPaid &&
      fe.tomato.paid === '2.241' && fe.tomato.qty === '1.245' && fe.tomato.mPaid && fe.tomato.mQty && !fe.rice.mPaid && fe.rice.paid === pre.rice.paid && fe.chips === 2,
      JSON.stringify({ m: fe.milk.paid + '/' + fe.milk.qty, t: fe.tomato.paid + '/' + fe.tomato.qty, r: fe.rice.paid, chips: fe.chips }));
    ok('…"Read 5 lines · 2 filled in · 3 not on this trip", the total against the lines filled in', /Read 5 lines · 2 filled in · 3 not on this trip/.test(fo) && /Receipt total 12\.521 DT · lines filled in 4\.941 DT/.test(fo), fo.slice(0, 160));
    ok('…"The lines add up to the receipt total."', fo.indexOf('The lines add up to the receipt total.') !== -1 && !/Possible matches/.test(fo), fo.slice(0, 240));
    ok('…the lines not on this trip, with their amounts', /Not on this trip: Banane 2\.555 DT · Pomme de Terre 1\.575 DT · Fromage Triangle Laitia 3\.450 DT/.test(fo), fo.slice(0, 300));
    ok('…another chain than this stop\'s ("looks like MG’s"), the line not found named', /This receipt looks like MG’s — check that it is the receipt of this shop/.test(fo) &&
      /Not found on the receipt: Riz long — untick it if you did not buy it/.test(fo) && fe.confirmed === false, fo.slice(0, 400));
    const ro = await lastOpts('parseReceipt');
    ok('…the reader is given today\'s date (opts.today), so a misread date is not taken', !!ro && ro.today === TODAY, JSON.stringify(ro));
    // ---- a second photo for the same stop: Carrefour Market, names and prices in columns, stamp duty
    await setOcr({ body: FX.columns });
    await photo('trip:0', 'upload', SMALL);
    fe = await tripState(); fo = await outText('trip:0');
    ok('fixtures, Finish trip (Carrefour Market, columns): a possible match filled in and named to check; no quantity printed, so the trip\'s own quantity is left alone (S1)', fe.milk.paid === '1.420' && fe.milk.qty === pre.milk.qty && !fe.milk.mQty && fe.milk.mPaid &&
      fo.indexOf('Possible matches — check them: Lait demi-écrémé (read as “Lait Entier Lacta 1L”).') !== -1, fe.milk.paid + ' · ' + fo.slice(0, 300));
    ok('…what the MG photo filled in is back as it was', fe.tomato.paid === pre.tomato.paid && fe.tomato.qty === pre.tomato.qty && !fe.tomato.mPaid && fe.chips === 1, JSON.stringify(fe.tomato));
    ok('…"The lines add up to the receipt total, counting 0.100 DT of stamp duty or rounding." (said once)', fo.indexOf('The lines add up to the receipt total, counting 0.100 DT of stamp duty or rounding.') !== -1 &&
      !/The receipt adds/.test(fo) && !/looks like/.test(fo) && /Read 5 lines · 1 filled in · 4 not on this trip/.test(fo), fo.slice(0, 300));
    // ---- the other items: Aziza, a discount on the whole receipt, the answer as an object
    await setOcr({ body: FX.aziza, asObject: true });
    await photo('trip:other', 'upload', SMALL);
    fe = await tripState(); fo = await outText('trip:other');
    ok('fixtures, Finish trip › other items (Aziza, an object): the soap filled in, "Bought at" Aziza, both marked', fe.soap.paid === '3.200' && fe.soap.mPaid && fe.otherSeller === 'aziza' && fe.mOther,
      fe.soap.paid + ' ' + fe.otherSeller);
    ok('…"counting a discount of 0.500 DT on the whole receipt" (said once)', fo.indexOf('The lines add up to the receipt total, counting a discount of 0.500 DT on the whole receipt.') !== -1 &&
      !/is not shared among the lines/.test(fo) && /Read 4 lines · 1 filled in · 3 not on this trip/.test(fo), fo.slice(0, 300));
    ok('…and nothing was saved (no trip, no price)', (await ev(() => TS.store.all('purchases').length)) === nBuy && (await receiptPrices()).length === 0);
    await shot('D14-fixtures-finish');
    await wiring();

    // ---- "Scan a receipt" (History): the Monoprix sample, as JSON text, reviewed and saved
    await closeAll();
    await tab('savings');
    await page.click('.view.active [data-action="open-history"]');
    await page.click('#sheetBody .scan-entry [data-action="scan-receipt"]');
    await page.waitForSelector('#sheetBody [data-scan-out="receipt"]', { state: 'attached' });
    await setOcr({ body: FX.sample, asObject: false });
    await photo('receipt', 'upload', SMALL);
    await page.waitForSelector('#sheetBody form[data-form="scan-review"]', { timeout: 5000 }).catch(() => null);
    let fr = await reviewState();
    const totalOf = () => text('#sheetBody form[data-form="scan-review"] .scan-total');
    ok('fixtures, Scan a receipt (Monoprix sample, JSON text): six lines, the milk and the yogurt ticked', !!fr && fr.rows.length === 6 && fr.rows.map((r) => r.on).join() === 'true,true,false,false,false,false' &&
      fr.rows[0].pid === 'p_ud_milk' && fr.rows[1].pid === 'p_ud_yogurt', fr && fr.rows.map((r) => r.on + ':' + r.pid).join(' '));
    ok('…shop Monoprix and the receipt\'s date, both said to be read', !!fr && fr.shop === 'monoprix' && /shop read from the receipt/.test(fr.meta) &&
      fr.date === (FX_OK ? FX_DATE : TODAY) && /date read from the receipt/.test(fr.meta) === FX_OK, fr && fr.shop + ' ' + fr.date + ' · ' + fr.meta);
    ok('…prices each and quantities as printed; the discounted line with its price before', !!fr && fr.rows[0].price === '1.350' && fr.rows[0].qty === '1' && fr.rows[1].price === '0.650' && fr.rows[1].qty === '2' &&
      fr.rows[3].price === '0.650' && /after a discount: 0\.750 DT each before/.test(fr.rows[3].text), fr && fr.rows.map((r) => r.price + '×' + r.qty).join(' '));
    ok('…"The lines add up to the receipt total."; Save 2 prices', (await totalOf()) === 'The lines add up to the receipt total.' && /Save 2 prices/.test(fr.submit), (await totalOf()) + ' · ' + fr.submit);
    await shot('D15-fixtures-review');
    await wiring();
    ok('…nothing saved before Save', (await receiptPrices()).length === 0);
    const lastShopBefore = await ev(() => TS.store.meta('scan.lastShop', null));
    t0 = await toastCount();
    await page.click('#sheetBody form[data-form="scan-review"] button[type="submit"]');
    await page.waitForTimeout(200);
    saved = await receiptPrices();
    toasts = await toastsSince(t0);
    const fm = saved.filter((r) => r.productId === 'p_ud_milk')[0], fy = saved.filter((r) => r.productId === 'p_ud_yogurt')[0], fdate = FX_OK ? FX_DATE : TODAY;
    ok('…Save: two receipt prices at Monoprix, a toast with Undo', saved.length === 2 && toasts.some((t) => t.text === 'Saved 2 prices from the receipt · Monoprix' && t.action === 'Undo'), JSON.stringify(toasts));
    ok('…the milk per 1 L pack (from its name), the yogurt per piece; source receipt, the date read, no unknown brand', !!fm && !!fy && fm.price === 1.35 && fm.packQty === 1 && fm.packUnit === 'l' && !fm.loose &&
      fm.brand === '' && fy.price === 0.65 && fy.packQty === 1 && fy.packUnit === 'unit' && [fm, fy].every((r) => r.source === 'receipt' && r.sellerId === 'monoprix' && r.date === fdate && !r.promo),
      JSON.stringify(saved.map((r) => [r.productId, r.price, r.packQty, r.packUnit, r.brand, r.date])));
    t0 = await toastCount();
    await page.click('#toastAction');
    await page.waitForTimeout(150);
    ok('…Undo removes them', (await receiptPrices()).length === 0 && (await toastsSince(t0)).some((t) => t.text === 'The 2 prices from the receipt were removed'));
    ok('…and puts back the shop last used for receipts (S12)', (await ev(() => TS.store.meta('scan.lastShop', null))) === lastShopBefore, String(lastShopBefore));
    await hideToast();
    // a receipt whose lines do not make its total, then one with a return (as an object)
    await ev(() => TS.scan.openReceipt());
    await page.waitForSelector('#sheetBody [data-scan-out="receipt"]', { state: 'attached' });
    await setOcr({ body: FX.mismatch, asObject: false });
    await photo('receipt', 'upload', SMALL);
    await page.waitForSelector('#sheetBody form[data-form="scan-review"]', { timeout: 5000 }).catch(() => null);
    let ft = await totalOf(), fb = await text('#sheetBody');
    ok('fixtures, Scan a receipt (a line missing): says the lines do not make the total, once, as a warning',
      ft === 'The lines read add up to 3.500 DT, not the receipt total of 4.700 DT: a line may be missing or misread — check them against the receipt.' &&
      !!(await page.$('#sheetBody form[data-form="scan-review"] .scan-total.scan-warn')) && fb.indexOf('the receipt total is 4.700 DT') === -1, ft + ' | ' + fb.slice(0, 200));
    await ev(() => TS.scan.openReceipt());
    await page.waitForSelector('#sheetBody [data-scan-out="receipt"]', { state: 'attached' });
    await setOcr({ body: FX.returned, asObject: true });
    await photo('receipt', 'upload', SMALL);
    await page.waitForSelector('#sheetBody form[data-form="scan-review"]', { timeout: 5000 }).catch(() => null);
    ft = await totalOf(); fb = await text('#sheetBody');
    fr = await reviewState();
    ok('fixtures, Scan a receipt (a return, an object): "counting a return of 1.500 DT", the reader\'s other warning kept', ft === 'The lines add up to the receipt total, counting a return of 1.500 DT.' &&
      !/is not counted as an article/.test(fb) && /Some digits were unclear and were corrected: check the amounts\./.test(fb) && !!fr && fr.rows.length === 4 && fr.shop === 'carrefour', ft + ' | ' + (fr && fr.shop));
    await closeAll();

    // ---- price form › Read the price tag: the milk tag (JSON text), then a loose tomato tag (an object)
    await openPriceForm('milk');
    const nMilk = await ev(() => TS.store.all('prices').filter((r) => r.productId === 'p_ud_milk').length);
    await setOcr({ body: FX.tag, asObject: false });
    await photo('tag:p_ud_milk', 'upload', SMALL);
    let fg = await tagState('p_ud_milk');
    ok('fixtures, Read the price tag (milk, JSON text): the price and the 1 L pack filled in, marked', fg.price === '1.350' && fg.mPrice && !fg.loose && fg.packQty === '1' && fg.packUnit === 'l' && fg.mPack,
      fg.price + ' ' + fg.packQty + ' ' + fg.packUnit);
    ok('…a brand the product does not have (Delice) is not filled in; source "Seen on the shelf", today', fg.brand !== 'Delice' && !fg.mBrand && fg.source === 'verified' && fg.date === TODAY, fg.brand + ' ' + fg.source + ' ' + fg.date);
    ok('…"Read from the tag: “Lait Demi Ecreme Uht 1L” · 1.350 DT · 1 L — check it before saving", no other product named',
      /Read from the tag: “Lait Demi Ecreme Uht 1L” · 1\.350 DT · 1 L — check it before saving/.test(fg.out) && !/looks like/.test(fg.out), fg.out.slice(0, 200));
    const to = await lastOpts('parseTag');
    ok('…the reader is given the product\'s brands (opts.brands)', !!to && Array.isArray(to.brands) && to.brands.indexOf('Lumo') !== -1, JSON.stringify(to));
    ok('…nothing saved before Save price', (await ev(() => TS.store.all('prices').filter((r) => r.productId === 'p_ud_milk').length)) === nMilk);
    await page.click('#sheetBody form[data-form="price-add"] button[type="submit"]');
    await page.waitForTimeout(200);
    const fRec = await ev(() => TS.store.all('prices').filter((r) => r.productId === 'p_ud_milk').sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || null);
    ok('…Save price: a shelf price (verified) of 1.350 DT per 1 L', (await ev(() => TS.store.all('prices').filter((r) => r.productId === 'p_ud_milk').length)) === nMilk + 1 &&
      !!fRec && fRec.price === 1.35 && fRec.source === 'verified' && fRec.packQty === 1 && fRec.packUnit === 'l' && !fRec.loose, JSON.stringify(fRec && [fRec.price, fRec.source, fRec.packQty, fRec.packUnit]));
    await openPriceForm('tomato');
    await setOcr({ body: FX.tagLoose, asObject: true });
    await photo('tag:p_ud_tomato', 'upload', SMALL);
    fg = await tagState('p_ud_tomato');
    ok('fixtures, Read the price tag (tomatoes per kg, an object): loose, per kg, 1.800 DT/kg; the household\'s other "Tomatoes" not called the right one',
      fg.loose && fg.looseBox && fg.looseUnit === 'kg' && fg.price === '1.800' && fg.mPrice && /Read from the tag: “Tomate” · 1\.800 DT\/kg — check it before saving/.test(fg.out) && !/looks like/.test(fg.out),
      fg.price + ' ' + fg.looseUnit + ' · ' + fg.out.slice(0, 160));
    await shot('D16-fixtures-tag');
    await wiring();
    await setOcr({ asObject: false });
    await ev(() => window.__canned.install());
  } else skip('end to end on track R\'s fixtures (Finish trip, Scan a receipt, Read the price tag)');

  // ============================================================ dark, 320 px
  await ev(() => { TS.store.setMeta('theme', 'dark'); TS.app.applyTheme(); });
  ok('dark theme on', (await page.getAttribute('html', 'data-theme')) === 'dark');
  await openFinish();
  await setCanned({ receipt: R1 });
  await setOcr({ mode: 'ok', delay: 150, body: SOME_TEXT });
  await photo('trip:0', 'camera', SMALL);
  await shot('D10-finish-filled-dark');
  ok('no horizontal overflow at 360 px (Finish trip, filled in)', (await overflow()) <= 0);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(200);
  ok('no horizontal overflow at 320 px (Finish trip, filled in)', (await overflow()) <= 0);
  await shot('D11-finish-filled-dark-320');
  await page.click('#sheetBody [data-action="scan-trip-others"][data-key="0"]');
  await page.waitForSelector('#sheetBody form[data-form="scan-review"]');
  ok('no horizontal overflow at 320 px (receipt review)', (await overflow()) <= 0);
  await shot('D12-review-dark-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(150);
  ok('no horizontal overflow at 360 px (receipt review)', (await overflow()) <= 0);
  await openPriceForm('rice');
  await setCanned({ tag: T1 });
  await photo('tag:p_ud_rice', 'camera', SMALL);
  ok('no horizontal overflow at 360 px (price form, tag read)', (await overflow()) <= 0);
  await shot('D13-tag-dark');
  await ev(() => { TS.store.setMeta('theme', 'light'); TS.app.applyTheme(); });
  await closeAll();

  // ============================================================ no photo reading: nothing shown
  // an app too old to read photos (no recognizeText)
  await ev(() => { window.__keepNative = window.TuniSmartNative; window.TuniSmartNative = { setTheme: function () {} }; });
  await tab('savings');
  await page.click('.view.active [data-action="open-history"]');
  await page.waitForSelector('#sheetTitle');
  ok('an older app (no recognizeText): no "Scan a receipt" in History', !(await ev(() => TS.ocr.available())) && !(await page.$('#sheetBody .scan-entry')));
  await closeAll();
  await ev(() => { window.TuniSmartNative = window.__keepNative; });
  // a browser: no TuniSmartNative at all (a new load)
  await ev(() => sessionStorage.setItem('ud-native', 'none'));
  await page.reload();
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  await ev(() => { const F = window.TS.pricefeed; if (F && F.feeds && F.setEnabled) F.feeds().forEach((f) => F.setEnabled(f.id, false)); });
  await page.waitForTimeout(300);
  ok('in a browser: TS.ocr.available() is false', await ev(() => typeof window.TuniSmartNative === 'undefined' && !TS.ocr.available() && !TS.scan.available()));
  await openFinish();
  ok('in a browser: no Scan receipt in Finish trip', !(await page.$('#sheetBody .scan-trip')) && !(await page.$('#sheetBody [data-action="scan-open"]')));
  await closeAll();
  await tab('savings');
  await page.click('.view.active [data-action="open-history"]');
  await page.waitForSelector('#sheetTitle');
  ok('in a browser: no Scan a receipt in History', !(await page.$('#sheetBody .scan-entry')) && !/Scan a receipt/.test(await text('#sheetBody')));
  await closeAll();
  await tab('lists');
  await page.click('#listOptionsBtn');
  await page.waitForSelector('#sheetBody form[data-form="import-code"]');
  ok('in a browser: no Prices from a receipt in List options', !/Prices from a receipt/.test(await text('#sheetBody')));
  await openPriceForm('milk');
  ok('in a browser: no Read the price tag in the price form', !(await page.$('#sheetBody .scan-tag')) && (await ev(() => document.getElementById('sheetBody').firstElementChild.getAttribute('data-form'))) === 'price-add');
  await closeAll();
  t0 = await toastCount();
  await ev(() => TS.scan.openReceipt());
  toasts = await toastsSince(t0);
  ok('in a browser: Scan a receipt, if reached, says photos are read only in the app', !(await ev(() => TS.ui.sheetOpen())) && toasts.some((t) => t.text === 'Reading photos works only in the TuniSmart app on Android'), JSON.stringify(toasts));
  await wiring();
  await ev(() => sessionStorage.removeItem('ud-native'));

  ok('every control on these screens has a handler', unwired.size === 0, Array.from(unwired).join(', '));
  ok('nothing was asked of an outside host that no mock answers', unmocked.length === 0, unmocked.slice(0, 3).join(' '));
  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
