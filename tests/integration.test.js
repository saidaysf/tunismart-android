// Integration seams — the five upgrade tracks wired into one app (A1 suggestions, A2a feeds, A2b statuses, B places and
// trips, C promotions). Each test covers one piece of wiring done at integration and fails without it.
// Run with:  node --test
// Synthetic data only: a made-up home at 35.0 N, 9.0 E (as tests/branches.test.js), made-up shops, prices and articles.
// No network: TS.net is a fake and any real fetch fails the test.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const TS = require('./load-engine.js');

const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'app', 'src', 'main', 'assets', 'js');
const { util: U, engine: E, promos: PR, optimizer: OPT, budget: BUD, prices: P } = TS;

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
let realFetches = 0;
globalThis.fetch = function () { realFetches++; return Promise.reject(new TypeError('no network in tests')); };
const tick = () => new Promise((r) => realSetTimeout(r, 5));

const day = (n) => U.isoDate(U.addDays(new Date(), n || 0));
const M_PER_DEG = 6371008.8 * Math.PI / 180;
const at = (northM, eastM) => ({ lat: 35.0 + northM / M_PER_DEG, lon: 9.0 + (eastM || 0) / (M_PER_DEG * Math.cos(35 * Math.PI / 180)) });
const pt = (northM, eastM) => { const p = at(northM, eastM); return { lat: p.lat, lng: p.lon }; };
const HOME = { lat: 35.0, lng: 9.0, source: 'map' };
let seq = 0;
const rec = (o) => Object.assign({ id: 'r' + (++seq), productId: 'oil', sellerId: 'carrefour', brand: '', price: 1, packQty: 1, packUnit: 'l', date: day(0), source: 'verified', createdAt: seq }, o);

// ---------------------------------------------------------------- the page stand-in (as tests/sources.test.js)
const H = { click: {}, submit: {}, change: {}, sheet: null, toasts: [], els: {}, shared: [] };
function elOf(id) {
  return H.els[id] || (H.els[id] = { id, innerHTML: '', textContent: '', value: '', hidden: false, style: {}, scrollTop: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, contains() { return false; }, focus() {} });
}
const done0 = () => Promise.resolve();
TS.db = { mode: () => 'indexeddb', open: done0, loadAll: () => Promise.resolve([]), writeBatch: done0, putBlob: done0, getBlob: () => Promise.resolve(null), deleteBlob: done0, clearAll: done0, persist: () => Promise.resolve(false) };
TS.sync = { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({ state: 'local' }), onStatus() {} };
const IMG = { search: () => Promise.resolve([]) };
TS.images = { online: () => true, queryFor: (p) => (p ? p.name : ''), search: (p, q) => IMG.search(p, q), onlyHere: () => false, notHere: () => false, photoNotes: () => [],
  autoSuggest() {}, cachedUrl: () => null, url: () => Promise.resolve(null) };
TS.ui = {
  icon: (n) => '<svg data-icon="' + n + '"></svg>', esc: U.esc, $: elOf,
  onClick: (n, fn) => { H.click[n] = fn; }, onSubmit: (n, fn) => { H.submit[n] = fn; }, onChange: (n, fn) => { H.change[n] = fn; },
  openSheet: (title, html, opts) => {
    opts = opts || {};
    const render = opts.render || (typeof html === 'function' ? html : null);
    H.sheet = { title, render, html: render ? render() : html, key: opts.key || null, opts };
  },
  refreshSheet: () => { if (H.sheet && H.sheet.render) H.sheet.html = H.sheet.render(); },
  closeSheet: () => { H.sheet = null; }, sheetOpen: () => !!H.sheet, sheetKey: () => (H.sheet && H.sheet.key) || null, hydrate: () => {},
  toast: (text) => { H.toasts.push(text); }, formData: (f) => Object.assign({}, f.data), confirm: () => true,
  native: { openExternal() {}, share: (title, text) => { H.shared.push(text); } }, initials: (x) => String(x || '?').slice(0, 1), pickFile: () => Promise.resolve(null), openViewer() {}
};
require(path.join(JS, 'data/store.js'));
require(path.join(JS, 'app/actions.js'));
require(path.join(JS, 'app/branches.js'));
const S = TS.store, A = TS.actions, BR = TS.branches;
// The page stand-in once the store is loaded (store.js hooks page events when it finds a page).
globalThis.document = { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, getElementById: elOf, body: { style: {} }, activeElement: null };
// The OpenStreetMap extract is handed over by the test (in Node nothing is read otherwise): counted, to see when it is read.
const bundleReads = { n: 0, json: null };
if (BR._setBundleFetch) BR._setBundleFetch(() => { bundleReads.n++; return Promise.resolve(bundleReads.json); });
['ui/views.js', 'ui/sheets.js', 'ui/suggest.js', 'ui/branchsheet.js'].forEach((f) => require(path.join(JS, f)));
const V = TS.views, SG = TS.suggest;
const net = { calls: [], reply: null };
TS.net = { online: () => true, json: (url, opts) => { net.calls.push({ url, opts }); return Promise.resolve(net.reply ? net.reply(url, opts) : { ok: false, status: 503, error: 'HTTP 503' }); } };

const el = (attrs, extra) => Object.assign({ getAttribute: (k) => (k in attrs ? String(attrs[k]) : null) }, extra || {});
const click = (name, attrs) => { assert.ok(H.click[name], 'no handler for ' + name); return H.click[name](el(attrs || {})); };
/** The form data-form="name" in html as the browser sends it (inputs, checkboxes, selects), with some fields changed. */
function formOf(html, name, changes) {
  const i = html.indexOf('data-form="' + name + '"');
  assert.ok(i !== -1, 'no ' + name + ' form');
  const start = html.lastIndexOf('<form', i), part = html.slice(start, html.indexOf('</form>', i));
  const unesc = (x) => x.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const data = {}, attrs = {};
  (part.match(/<input[^>]*>/g) || []).forEach((tag) => {
    const n = /\sname="([^"]*)"/.exec(tag), v = /\svalue="([^"]*)"/.exec(tag);
    if (!n) return;
    data[n[1]] = /type="checkbox"/.test(tag) ? /\schecked(?=[\s>])/.test(tag) : unesc(v ? v[1] : '').trim();
  });
  part.replace(/<select[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g, (m, n, opts) => {
    const sel = /<option value="([^"]*)" selected>/.exec(opts) || /<option value="([^"]*)"/.exec(opts);
    data[n] = sel ? unesc(sel[1]) : '';
  });
  /<form ([^>]*)>/.exec(part)[1].replace(/([a-z-]+)="([^"]*)"/g, (m, k, v) => { attrs[k] = unesc(v); });
  Object.keys(changes || {}).forEach((k) => { assert.ok(k in data, 'no field ' + k + ' in the ' + name + ' form'); data[k] = changes[k]; });
  return { data, elements: {}, getAttribute: (k) => (k in attrs ? attrs[k] : null) };
}
/** Fake modules of the other tracks for one test (what is not faked stays the real one), restored afterwards. */
async function withFakes(fakes, fn) {
  const prev = {};
  Object.keys(fakes).forEach((k) => { prev[k] = TS[k]; TS[k] = fakes[k] === null ? undefined : Object.assign(Object.create(prev[k] || null), fakes[k]); });
  try { return await fn(); } finally { Object.keys(fakes).forEach((k) => { if (prev[k] === undefined) delete TS[k]; else TS[k] = prev[k]; }); }
}

const SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', convenient: true },
  { id: 'aziza', name: 'Aziza', type: 'supermarket' },
  { id: 'mg', name: 'MG', type: 'supermarket' },
  { id: 'souk', name: 'Souk', type: 'souk', locationNote: 'Thursday market' },
  { id: 'web', name: 'Web shop', type: 'online' }
];
async function fresh(o) {
  o = o || {};
  await S.reset();
  BR._reset();
  if (PR._reset) PR._reset();
  H.sheet = null; H.toasts = []; H.shared = []; H.els = {};
  net.calls = []; net.reply = null;
  S.put('household', Object.assign({ id: 'main', budget: { monthly: 750 }, adults: 2, convenientSellerId: 'carrefour',
    transport: Object.assign({ mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: '2026-12-01' }, o.transport || {}) }, o.household || {}));
  (o.sellers || SELLERS).forEach((x) => S.put('sellers', Object.assign({}, x)));
  (o.products || [{ id: 'oil', name: 'Sunflower oil', category: 'pantry' }]).forEach((x) => S.put('products', x));
  (o.prices || []).forEach((x) => S.put('prices', x));
  S.put('lists', { id: 'L', name: 'Home', position: 0 });
  (o.items || []).forEach((x, i) => S.put('listItems', Object.assign({ listId: 'L', position: i, done: false }, x)));
  S.setMeta('activeListId', 'L');
}
const openItem = (id) => { click('open-item', { 'data-id': id }); return H.sheet.html; };

// ================================================================ C ↔ A2b: the item sheet's "Promotion check"
test('C ↔ A2b: no price recorded → no promotion verdict and no "Promotion check" block; with a price, its plain "no promotion"', async () => {
  await fresh({ products: [{ id: 'oil', name: 'Sunflower oil', category: 'pantry' }, { id: 'sug', name: 'Sugar', category: 'pantry' }],
    prices: [rec({ productId: 'sug', price: 1.4, packUnit: 'kg' })], items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: 1, unit: 'l' }] });
  const none = PR.checkFor('oil', S.snapshot());
  assert.deepEqual([none.checks.length, none.text], [0, ''], 'nothing to compare: no text');
  assert.doesNotMatch(openItem('i1'), /Promotion check/);
  assert.equal(PR.checkFor('sug', S.snapshot()).text, 'No promotion on the prices recorded for this product.');
});

test('C ↔ A2b: the sheet asks for its own purchase and the catalogues’ coming promotions; a promotion ruled out by the purchase’s brand is named with why', async () => {
  await fresh({ products: [{ id: 'lait', name: 'Lait', category: 'dairy' }],
    prices: [rec({ productId: 'lait', brand: 'Délice', price: 1.35 }), rec({ id: 'vita2', productId: 'lait', sellerId: 'aziza', brand: 'Vitalait', price: 1.0, promo: { kind: 'discount', refPrice: 1.4, expires: day(5) } })],
    items: [{ id: 'i1', productId: 'lait', name: 'Lait', qty: 6, unit: 'l', brandOverride: 'Délice' }, { id: 'i2', productId: 'lait', name: 'Lait', qty: 1, unit: 'l', listId: 'L2' }] });
  // the opts the sheet passes (A2a's upcomingFor behind them)
  const seen = [], asked = [];
  await withFakes({ promos: { checkFor: (pid, s, opts) => { seen.push(opts); return null; } }, pricefeed: { upcomingFor: (ids) => { asked.push(ids); return []; } } }, () => {
    openItem('i1');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].itemId, 'i1', 'this purchase, not the newest one on another list');
    assert.equal(typeof seen[0].upcoming, 'function');
    const before = asked.length;
    seen[0].upcoming(['lait']);
    assert.deepEqual(asked.slice(before), [['lait']], 'the coming promotions come from TS.pricefeed.upcomingFor');
  });
  // the real check: Délice chosen for this purchase, the Vitalait promotion is not for this household
  const ck = PR.checkFor('lait', S.snapshot(), { itemId: 'i1' });
  assert.deepEqual(ck.rejected.map((x) => x.recId), ['vita2']);
  assert.equal(ck.text, 'One promotion is ruled out by your choices for this product.');
  const html = openItem('i1');
  assert.match(html, /<div class="src-check"><b>Promotion check<\/b><div class="src-check-sum">One promotion is ruled out by your choices for this product\.<\/div><div class="src-check-no">Not for you: Aziza · [^<]+ — [^<]+<\/div><\/div>/);
});

test('C ↔ A2a: a catalogue promotion that starts later is announced in the item sheet (never counted)', async () => {
  await fresh({ prices: [rec({ price: 6.2 })], items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: 2, unit: 'l' }] });
  const row = { productId: 'oil', retailer: 'aziza', sellerId: 'aziza', feed: 'aziza', sku: 'T1', title: 'Huile Test 1L', brand: '', price: 4.9, regularPrice: 6.5, packQty: 1, packUnit: 'l',
    promo: { kind: 'discount', refPrice: 6.5, validFrom: day(3), expires: day(9) }, validFrom: day(3), validTo: day(9), fetchedAt: Date.now() };
  await withFakes({ pricefeed: { upcomingFor: (ids) => (ids.indexOf('oil') !== -1 ? [Object.assign({}, row)] : []) } }, () => {
    const ck = PR.checkFor('oil', S.snapshot(), { itemId: 'i1', upcoming: (ids) => TS.pricefeed.upcomingFor(ids) });
    const up = ck.checks.filter((c) => c.verdict === 'upcoming');
    assert.equal(up.length, 1, 'the coming promotion is in the check');
    assert.equal(up[0].counted, false);
    const html = openItem('i1');
    assert.match(html, /Promotion check/);
    const block = html.slice(html.indexOf('<div class="src-check">'), html.indexOf('</div></div>', html.indexOf('<div class="src-check">')));
    assert.ok(block.indexOf('<div class="src-check-head">Aziza · Huile Test 1L: ') !== -1, block);
    assert.match(block, /<div class="src-check-no">Validity: Starts [^<]+ — not active yet<\/div>/);
  });
});

// ================================================================ A1 ↔ A2a: typed adds and the price check
test('A1 ↔ A2a: an item typed in is checked online quietly ({reason: "added"}, once per product new on the list); a failed check (null) breaks nothing', async () => {
  await fresh({ products: [], items: [] });
  const calls = [];
  await withFakes({ pricefeed: { checkProduct: (pid, opts, cb) => { calls.push({ pid, opts, cb }); } } }, () => {
    const res = A.addFromText('Milk, Eggs', 'L');
    assert.equal(res.length, 2);
    assert.deepEqual(calls.map((c) => [c.pid, c.opts.reason]), res.map((r) => [r.product.id, 'added']));
    assert.equal(typeof calls[0].cb, 'function');
    calls[0].cb(null); calls[1].cb({ productId: res[1].product.id, shops: 0, promos: 0, best: null, failed: [], blocked: [] });
    assert.equal(A.addFromText('milk x2', 'L')[0].merged, true);
    assert.equal(calls.length, 2, 'merged into the item already on the list: not checked again');
    assert.equal(H.toasts.length, 0, 'quiet: what is found shows in the sheet and the Plan');
  });
});

test('A1 ↔ A2a/A2b: the suggestion toast after a check — null says it could not check; the best price keeps its status', async () => {
  await fresh();
  const res = { product: { id: 'oil', name: 'Sunflower oil' }, item: { id: 'i1' } };
  assert.equal(SG.checkedText(null, res), 'Could not check the prices of Sunflower oil — try again from its sheet');
  const t = SG.checkedText({ shops: 1, promos: 0, best: { sellerId: 'mg', price: 19.99, statusLabel: 'Website price · indicative · checked 2 min ago' } }, res);
  assert.equal(t, 'Sunflower oil: 1 shop · best 19.990 DT at MG (Website price · indicative)');
});

// ================================================================ C ↔ A2b: wording of promotions not valid today, D9 savings text
test('C ↔ A2b: a weekday promotion on another day reads "not valid today" (Plan chip and the list sent), not "ended"', async () => {
  const today = new Date().getDay(), days = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== today);
  await fresh({ prices: [rec({ price: 4.0, sellerId: 'carrefour', promo: { kind: 'discount', refPrice: 5.0, days: days, expires: day(6) }, date: day(-1) })],
    items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: 1, unit: 'l' }] });
  const o = E.offersFor(S.snapshot(), S.get('products', 'oil'))[0];
  assert.deepEqual([o.derived, o.promoState], ['regular-after-promo', 'not-today']);
  V.renderCart();
  assert.match(elOf('view-cart').innerHTML, /<span class="chip warn" style="white-space:normal">promo not valid today — regular price<\/span>/);
  assert.doesNotMatch(elOf('view-cart').innerHTML, /promo ended/);
  click('share-plan');
  assert.match(H.shared[0], /Sunflower oil — .* · regular price: its promotion is not valid today — check it/);
});

test('A2b (D9): with the price feeds, "How savings are counted" names the shop’s current official price as a comparison price', async () => {
  await fresh();
  await withFakes({ pricefeed: { enabled: () => true } }, () => {
    V.renderSavings();
    assert.match(elOf('view-savings').innerHTML, /the comparison price was seen in the shop, on a receipt or published by the shop as its current official price/);
  });
});

// ================================================================ A1: the variant and size picked in the suggestions
test('A1: the variant and pack size picked show on the list row; a size the plan leaves aside is not shown as a restriction', async () => {
  await fresh({ items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: 1, unit: 'l', brandOverride: 'Lilia', variantOverride: 'Tournesol', packOverride: { qty: 1, unit: 'l' }, pickedFrom: { feed: 'aziza', sku: 'T1' } }] });
  V.renderLists();
  const row = elOf('items').innerHTML;
  assert.match(row, /<span class="chip">Lilia<\/span> <span class="chip">Tournesol<\/span> <span class="chip">1 L<\/span>/);
  assert.deepEqual(V.pickedChoices(S.get('listItems', 'i1')), [{ what: 'variant', text: 'Tournesol' }, { what: 'pack', text: '1 L' }]);
  // the product's price limit is kept per kg: the engine leaves the 1 L size to the plan (E.overridesFor), so no chip
  S.patch('products', 'oil', { pref: { maxUnitPrice: 9, limitBase: 'kg' } });
  assert.deepEqual(V.pickedChoices(S.get('listItems', 'i1')).map((c) => c.what), ['variant']);
});

test('A1: the item sheet shows the picked variant and size, each cleared with a tap; another brand drops the article picked', async () => {
  await fresh({ items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: 1, unit: 'l', brandOverride: 'Lilia', variantOverride: 'Tournesol', packOverride: { qty: 1, unit: 'l' }, pickedFrom: { feed: 'aziza', sku: 'T1' } }] });
  let html = openItem('i1');
  assert.match(html, /<label>Picked in the suggestions<\/label><div class="chips"><button type="button" data-action="item-unpick" data-id="i1" data-what="variant" aria-label="Clear the variant Tournesol">Tournesol ✕<\/button><button type="button" data-action="item-unpick" data-id="i1" data-what="pack" aria-label="Clear the pack size 1 L">1 L ✕<\/button><\/div>/);
  assert.match(html, /The plan only buys this variant and size\. Tap to clear it and compare them all\./);
  click('item-unpick', { 'data-id': 'i1', 'data-what': 'variant' });
  let it = S.get('listItems', 'i1');
  assert.deepEqual([it.variantOverride, it.packOverride, it.pickedFrom], [null, { qty: 1, unit: 'l' }, { feed: 'aziza', sku: 'T1' }], 'the size stays, so does where it was picked');
  // another brand for this purchase: the article picked is no longer the one bought (its size stays, visible)
  html = openItem('i1');
  H.submit['item-edit'](formOf(html, 'item-edit', { brandOverride: 'Safia' }));
  it = S.get('listItems', 'i1');
  assert.deepEqual([it.brandOverride, it.packOverride, it.pickedFrom], ['Safia', { qty: 1, unit: 'l' }, null]);
  click('item-unpick', { 'data-id': 'i1', 'data-what': 'pack' });
  assert.equal(S.get('listItems', 'i1').packOverride, null);
  assert.doesNotMatch(openItem('i1'), /Picked in the suggestions/);
  assert.deepEqual(H.toasts.slice(-1), ['Any pack size now']);
});

// ================================================================ A2b ↔ B: the trip form and the shop sheet
test('A2b ↔ B: "Set home" and "Branch" are drawn only when the branch picker that answers them is loaded (no dead buttons)', async () => {
  await fresh();
  await withFakes({ branchsheet: null }, () => {
    click('open-trip-settings');
    assert.doesNotMatch(H.sheet.html, /data-action="branch-home"|data-action="branch-open"/);
    click('seller-edit', { 'data-id': 'aziza' });
    assert.doesNotMatch(H.sheet.html, /data-action="branch-open"/);
  });
  click('open-trip-settings');
  assert.match(H.sheet.html, /data-action="branch-home"/); assert.match(H.sheet.html, /data-action="branch-open" data-from-field="convenientSellerId"/);
  click('seller-edit', { 'data-id': 'aziza' });
  assert.match(H.sheet.html, /data-action="branch-open" data-seller-id="aziza"/);
  assert.equal(typeof H.click['branch-home'], 'function'); assert.equal(typeof H.click['branch-open'], 'function');
});

test('A2b ↔ B: the shop sheet shows and edits where a shop is (seller.locationNote, at most 120 characters); online shops have none', async () => {
  await fresh();
  click('seller-edit', { 'data-id': 'souk' });
  assert.match(H.sheet.html, /<label>Where it is \(optional\)<\/label><input class="input" name="locationNote" value="Thursday market" maxlength="120"/);
  H.submit.seller(formOf(H.sheet.html, 'seller', { locationNote: '  Behind the bus station, ' + 'x'.repeat(150) }));
  assert.equal(S.get('sellers', 'souk').locationNote.length, 120);
  assert.match(S.get('sellers', 'souk').locationNote, /^Behind the bus station, x+$/);
  click('seller-edit', { 'data-id': 'souk' });
  H.submit.seller(formOf(H.sheet.html, 'seller', { locationNote: '' }));
  assert.equal(S.get('sellers', 'souk').locationNote, null, 'emptied: cleared');
  click('seller-edit', { 'data-id': 'web' });
  assert.doesNotMatch(H.sheet.html, /name="locationNote"/);
});

// ================================================================ A2a ↔ A2b: what the item sheet says about a shop read online
test('A2a ↔ A2b: a shop whose terms forbid reading its website says so; a website that refused a check keeps its own words', async () => {
  await fresh({ items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: 1, unit: 'l' }] });
  const ago = new Date(Date.now() - 3600000).toISOString();
  const SRC = [{ id: 'carrefour', name: 'Carrefour', feed: 'carrefour', prices: 'auto', promos: 'flyer' }, { id: 'mg', name: 'MG', feed: 'mg', prices: 'indicative', promos: 'flyer' }];
  await withFakes({ sources: { list: () => SRC }, feeds: { carrefour: { BLOCKED_NOTE: 'Carrefour’s terms forbid systematic extraction from its website — add a price you saw' } },
    pricefeed: { enabled: () => true, stateFor: () => ({ carrefour: { at: ago, result: 'blocked', n: 0 }, mg: { at: ago, result: 'blocked', n: 0 } }), checkProduct() {}, upcomingFor: () => [] } }, () => {
    const html = openItem('i1');
    assert.match(html, /<p>Carrefour: no price online — its terms forbid systematic extraction from its website<\/p>/);
    assert.match(html, /<p>MG: no price online — its website refuses automated reading<\/p>/);
  });
});

// ================================================================ A1: the photo finder and the shared Open Food Facts limit
test('A1: the photo finder says to try again in a minute when the phone’s shared Open Food Facts limit is used up', async () => {
  await fresh();
  IMG.search = () => Promise.reject(Object.assign(new Error('Open Food Facts: limit'), { limited: true }));
  click('photo-find', { 'data-id': 'oil' });
  await tick();
  assert.match(elOf('candBox').innerHTML, /Too many Open Food Facts searches in the last minute\. Try again in a minute, or take a photo\./);
  IMG.search = () => Promise.reject(new Error('network'));
  click('photo-find', { 'data-id': 'oil' });
  await tick();
  assert.match(elOf('candBox').innerHTML, /Photo search is not reachable right now/);
  IMG.search = () => Promise.resolve([]);
});

// ================================================================ B ↔ budget / engine: one travel model for plan, trips and tips
const MAP_SELLERS = [
  { id: 'carrefour', name: 'Carrefour', type: 'supermarket', convenient: true, branch: Object.assign({ id: 'cb', name: 'Carrefour Test' }, pt(1000, 0)) },
  { id: 'aziza', name: 'Aziza', type: 'supermarket', branch: Object.assign({ id: 'ab', name: 'Aziza Test' }, pt(0, 2000)) }
];
const CAR = { mode: 'car', fuelL100: 7, fuelPrice: 2.525, home: HOME };
test('B: recorded trips (BUD.tripTravel) are measured like the plan — on the map once the home and the usual shop are placed', async () => {
  await fresh({ sellers: MAP_SELLERS, transport: CAR });
  const byId = {}; S.all('sellers').forEach((s) => { byId[s.id] = s; });
  const tr = S.household().transport;
  const r = BUD.tripTravel(['carrefour', 'aziza'], byId, tr, 'carrefour');
  const both = OPT.travelCost(['carrefour', 'aziza'], byId, tr, 'carrefour'), usual = OPT.travelCost(['carrefour'], byId, tr, 'carrefour');
  assert.ok(both.trip, 'measured on the map');
  assert.ok(Math.abs(r.cost - both.cost) < 1e-9 && Math.abs(r.extra - (both.cost - usual.cost)) < 1e-9, JSON.stringify(r));
  const radial = OPT.transportCost(['carrefour', 'aziza'], byId, tr).cost;
  assert.ok(Math.abs(radial - both.cost) > 0.05, 'the two models differ here, so the test can tell them apart');
});

test('B: a stock-up tip at a shop not on the trip takes off the extra travel measured on the map', async () => {
  await fresh({ sellers: MAP_SELLERS, transport: CAR, products: [{ id: 'jav', name: 'Javel', category: 'cleaning', trackStock: true, consumptionPerWeek: 0.5 }],
    prices: [rec({ productId: 'jav', price: 1.8 }), rec({ productId: 'jav', sellerId: 'aziza', price: 6, packQty: 5 })],
    items: [{ id: 'i1', productId: 'jav', name: 'Javel', qty: 1, unit: 'l' }] });
  const plan = E.planList(S.snapshot(), 'L');
  assert.deepEqual(plan.stops.filter((s) => s.lines.length).map((s) => s.sellerId), ['carrefour']);
  const byId = {}; S.all('sellers').forEach((s) => { byId[s.id] = s; });
  const tr = S.household().transport;
  const extra = OPT.travelCost(['carrefour', 'aziza'], byId, tr, 'carrefour').cost - OPT.travelCost(['carrefour'], byId, tr, 'carrefour').cost;
  const radial = OPT.transportCost(['carrefour', 'aziza'], byId, tr).cost - OPT.transportCost(['carrefour'], byId, tr).cost;
  assert.notEqual(U.dt(extra, 2), U.dt(radial, 2));
  const tip = plan.tips.find((t) => t.type === 'bulk');
  assert.ok(tip, 'the 5 L at Aziza is advised');
  assert.ok(tip.text.indexOf('after ' + U.dt(extra, 2) + ' extra travel') !== -1, tip.text);
});

// ================================================================ C ↔ B: the Plan says the trip on the map
function planWorld(transport, aziza, litres) {
  return fresh({ sellers: [MAP_SELLERS[0], Object.assign({}, MAP_SELLERS[1], { branch: Object.assign({ id: 'ab', name: 'Aziza Test' }, aziza) })], transport,
    products: [{ id: 'oil', name: 'Sunflower oil', category: 'pantry' }, { id: 'ric', name: 'Rice', category: 'pantry' }],
    prices: [rec({ price: 9.0 }), rec({ sellerId: 'aziza', price: 5.0 }), rec({ productId: 'ric', price: 2.0, packUnit: 'kg' })],
    items: [{ id: 'i1', productId: 'oil', name: 'Sunflower oil', qty: litres, unit: 'l' }, { id: 'i2', productId: 'ric', name: 'Rice', qty: 1, unit: 'kg' }] });
}
const km1 = (x) => String(U.round(x, 1)).replace(/\.0$/, '');
test('C ↔ B: by car, the Plan says the extra distance and time of the trip on the map, and what each stop adds', async () => {
  await planWorld(CAR, pt(0, 2000), 2);
  V.renderCart();
  const plan = V.lastPlan, x = plan.trip, h = elOf('view-cart').innerHTML;
  assert.ok(x && x.extraKm > 0.05 && !x.walking, 'measured on the map');
  assert.equal(V.tripLine(plan), '+' + km1(x.extraKm) + ' km by car, about ' + Math.max(1, Math.round(x.extraMinutes)) + ' min more than your usual trip');
  assert.ok(h.indexOf(' extra travel; ' + V.tripLine(plan) + ').') !== -1, 'in the savings sentence');
  const az = plan.stops.find((s) => s.sellerId === 'aziza');
  assert.ok(az && az.detour);
  assert.ok(h.indexOf('adds ' + km1(az.detour.km) + ' km (' + U.dt(az.detour.cost) + ')') !== -1, 'the stop says what it adds');
});

test('C ↔ B: on foot, no travel money is claimed — the distance, the time and the weight to carry are said instead', async () => {
  await planWorld({ mode: 'walk', home: HOME, maxWalkKm: 3 }, pt(0, 800), 6);
  V.renderCart();
  const plan = V.lastPlan, x = plan.trip, h = elOf('view-cart').innerHTML;
  assert.ok(x && x.walking && x.extraKm > 0.05);
  assert.ok(h.indexOf('cheaper goods, no travel cost on foot; +' + km1(x.extraKm) + ' km on foot, about ' + Math.max(1, Math.round(x.extraMinutes)) + ' min more than your usual trip).') !== -1);
  const az = plan.stops.find((s) => s.sellerId === 'aziza');
  assert.ok(h.indexOf('adds ' + km1(az.detour.km) + ' km on foot (about ' + Math.max(1, Math.round(az.detour.minutes)) + ' min) · heavy items: about 6 kg to carry') !== -1);
});

test('C ↔ B: without a home the Plan keeps its old travel words (nothing about trips on the map)', async () => {
  await planWorld({ mode: 'car' }, pt(0, 2000), 2);
  V.renderCart();
  assert.equal(V.lastPlan.trip, null);
  assert.equal(V.tripLine(V.lastPlan), '');
  assert.match(elOf('view-cart').innerHTML, /cheaper goods, [\d.]+ DT extra travel\)\. Estimate from/);
});

// ================================================================ B: the OpenStreetMap extract saved in the app
const OSM = require(path.join(ROOT, 'tools', 'osm-extract.js'));
const node = (id, tags, p) => Object.assign({ type: 'node', id, tags }, p);
/** A synthetic Overpass answer around the made-up home (no real shop). */
const RAW = { osm3s: { timestamp_osm_base: '2026-12-27T07:14:05Z', copyright: 'synthetic' }, elements: [
  node(101, { shop: 'supermarket', name: 'Aziza', brand: 'Aziza', opening_hours: 'Mo-Su 08:00-21:00', 'addr:street': 'Rue Test', 'addr:housenumber': '4', 'addr:city': 'Testville', phone: '+216 00 000 000' }, at(400)),
  { type: 'way', id: 202, center: at(430, 10), tags: { shop: 'supermarket', name: 'Aziza' } },
  node(105, { shop: 'butcher', name: 'Boucherie\u200b Test', 'addr:street': 'Rue Test' }, at(0, 600)),
  node(106, { shop: 'greengrocer' }, at(0, 700)),
  node(107, { shop: 'supermarket', name: 'إم جي تست', 'name:ar': 'إم جي تست', 'name:fr': 'MG Test' }, at(900, 900)),
  node(108, { amenity: 'marketplace', shop: 'seafood', name: 'Souk Test' }, at(-300, -300)),
  node(112, { shop: 'butcher', butcher: 'poultry', name: 'Volaille Test' }, at(0, -500)),
  node(120, { shop: 'bakery', name: 'Far Bakery' }, at(9000)),
  node(121, { shop: 'supermarket', brand: 'Carrefour', name: 'Carrefour Far' }, at(12000)),
  node(101, { shop: 'supermarket', name: 'Aziza' }, at(400))
] };
const shipped = path.join(ROOT, 'app', 'src', 'main', 'assets', 'data', 'osm-shops-tn.json');

test('B: tools/osm-extract.js keeps what the app reads (place to 5 decimals, names, brand, kind, short address, hours) and nothing else', () => {
  const x = OSM.extract(RAW);
  assert.deepEqual([x.format, x.date, x.attribution, x.license], ['tunismart-osm-shops/1', '2026-12-27T07:14:05Z', '© OpenStreetMap contributors (ODbL)', 'ODbL-1.0']);
  assert.deepEqual(x.fields, ['ref', 'lat', 'lng', 'name', 'ar', 'alt', 'brand', 'kind', 'addr', 'hours']);
  assert.deepEqual(x.rows.map((r) => r[0]), ['n101', 'n105', 'n107', 'n108', 'n112', 'n120', 'n121', 'w202'], 'nameless and repeated elements left out, in id order');
  const row = (ref) => x.rows.find((r) => r[0] === ref);
  assert.deepEqual(row('n101'), ['n101', U.round(at(400).lat, 5), 9, 'Aziza', '', '', 'Aziza', 'supermarket', '4 Rue Test, Testville', 'Mo-Su 08:00-21:00']);
  assert.equal(JSON.stringify(x).indexOf('+216'), -1, 'no phone number (nor any other tag)');
  assert.equal(row('n105')[3], 'Boucherie Test', 'zero-width spaces removed');
  assert.deepEqual(row('n107').slice(3, 6), ['إم جي تست', '', 'MG Test'], 'an Arabic-only name keeps its Latin name');
  assert.equal(row('n108')[7], 'marketplace', 'a market first');
  assert.equal(row('n112')[7], 'poultry');
  const text = OSM.toText(x);
  assert.deepEqual(JSON.parse(text), x);
  assert.throws(() => OSM.extract({ elements: [] }), /no data date/);
});

test('B: the extract read through TS.branches gives exactly the shops an Overpass answer gives, around the home only', async () => {
  await fresh({ sellers: SELLERS.slice(0, 3) });
  BR.setHome(HOME);
  assert.equal(BR.useBundle(JSON.parse(OSM.toText(OSM.extract(RAW)))), true);
  assert.deepEqual(BR.bundleInfo(), { date: '2026-12-27T07:14:05Z', n: 7, attribution: '© OpenStreetMap contributors (ODbL)' }, 'the Aziza drawn twice (node and building) is one shop');
  const fromAnswer = BR.parseOverpass(RAW).map((b) => [b.id, b.retailer, b.name, b.localName, b.address, b.hours, b.type, b.ref]);
  const listed = BR.list({ limit: 100 }).filter((b) => b.source === 'osm');
  assert.ok(listed.every((b) => b.bundled));
  const strip = (s) => String(s || '').replace(/\u200b/g, '');
  const mine = (b) => [b.id, b.retailer, strip(b.name), b.localName || '', b.address, b.hours, b.type, b.ref];
  assert.deepEqual(listed.map(mine).sort(), fromAnswer.filter((b) => b[0] !== 'osm_n120').map((b) => [b[0], b[1], strip(b[2]), b[3] || '', b[4], b[5], b[6], b[7]]).sort(),
    'the bakery 9 km away is out of the 6 km; the Carrefour branch 12 km away is in (a chain’s nearest branch, within 15 km)');
  assert.equal(listed.find((b) => b.id === 'osm_n107').retailer, 'mg', 'the chain found from the Latin name');
  assert.equal(BR.useBundle({ format: 'other', rows: [] }), false);
});

test('B: the picker reads the extract only when it opens (not at start, not in Trip settings), with no request; its shops carry the OpenStreetMap attribution and date', async () => {
  await fresh({ sellers: SELLERS.slice(0, 3) });
  bundleReads.n = 0; bundleReads.json = JSON.parse(OSM.toText(OSM.extract(RAW)));
  BR.setHome(HOME);
  V.renderLists(); V.renderCart();
  click('open-trip-settings'); click('seller-edit', { 'data-id': 'aziza' });
  assert.equal(bundleReads.n, 0, 'nothing read at start or on other screens');
  click('branch-open', {});
  await tick();
  assert.equal(bundleReads.n, 1);
  assert.equal(net.calls.length, 0, 'opening the picker never asks OpenStreetMap online');
  const st = TS.branchsheet.state();
  assert.equal(st.status, 'OpenStreetMap: 5 shops within 6 km (copy saved in the app, data of 27 Dec 2026)', 'the bakery 9 km and the Carrefour 12 km away are not counted');
  assert.match(elOf('branchList').innerHTML, /<p class="small muted b-attr">© OpenStreetMap contributors \(ODbL\) · data of 27 Dec 2026<\/p>$/);
  assert.match(H.sheet.html, /<p class="small muted b-live">“Find shops near home” looks online for newer shops: it sends your home’s area \(its position rounded to about 1 km\) to overpass-api\.de/);
  assert.equal(TS.trip.branchOf(S.get('sellers', 'aziza')).id, 'osm_n101', 'the chains get their nearest branch from it');
  click('branch-open', {});
  await tick();
  assert.equal(bundleReads.n, 1, 'read once');
  // the tap is the one search online (track B's Overpass request, unchanged)
  net.reply = () => ({ ok: true, status: 200, data: { elements: [node(301, { shop: 'bakery', name: 'New Bakery' }, at(100, 100))] } });
  await click('branch-refresh');
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].url, BR.OVERPASS_URL);
  assert.ok(TS.branchsheet.state().rows.some((r) => r.name === 'New Bakery'), 'the newer shop is listed with the saved ones');
  assert.match(elOf('branchList').innerHTML, /© OpenStreetMap contributors \(ODbL\) · data of 27 Dec 2026, newer shops searched today \d\d:\d\d/);
  assert.equal(realFetches, 0);
});

test('B: a tap on "Find shops near home" while the picker is still reading the extract searches online all the same', async () => {
  await fresh({ sellers: SELLERS.slice(0, 3) });
  BR.setHome(HOME);
  let release;
  bundleReads.n = 0; bundleReads.json = new Promise((r) => { release = r; });
  const auto = BR.refresh('osm', { auto: true });
  try {
    await tick();
    assert.equal(bundleReads.n, 1, 'the extract is being read');
    net.reply = () => ({ ok: true, status: 200, data: { elements: [node(301, { shop: 'bakery', name: 'New Bakery' }, at(100, 100))] } });
    const r = await Promise.race([BR.refresh('osm', { force: true }), new Promise((ok) => realSetTimeout(() => ok({ waited: true }), 500))]);
    assert.equal(net.calls.length, 1, 'the tap is not answered by the automatic read');
    assert.deepEqual([r.ok, r.n], [true, 1]);
  } finally { release(JSON.parse(OSM.toText(OSM.extract(RAW)))); }
  const a = await auto;
  assert.deepEqual([a.ok, a.bundled], [true, true]);
  assert.equal(net.calls.length, 1, 'the automatic read asks nothing online');
});

test('B ↔ P: "Maps" on a shop opens one page — the phone’s map app, or else the OpenStreetMap page openMap opens itself', async () => {
  await fresh({ sellers: SELLERS.slice(0, 3) });
  bundleReads.n = 0; bundleReads.json = JSON.parse(OSM.toText(OSM.extract(RAW)));
  BR.setHome(HOME);
  click('branch-open', {});
  await tick();
  const r = TS.branchsheet.state().rows.find((x) => isFinite(x.lat) && isFinite(x.lng));
  assert.ok(r, 'a shop with a place');
  const N = TS.ui.native, prev = { openMap: N.openMap, openExternal: N.openExternal }, opened = [];
  try {
    N.openExternal = (u) => { opened.push(u); };
    // the browser preview or an older APK: track P's openMap opens the OpenStreetMap page itself and returns false
    N.openMap = (lat, lng, label) => { opened.push('openMap ' + label); return false; };
    click('branch-maps', { 'data-bid': r.id });
    assert.deepEqual(opened, ['openMap ' + r.name], 'one page, not two');
    opened.length = 0;
    delete N.openMap; // a page without openMap: the OpenStreetMap link
    click('branch-maps', { 'data-bid': r.id });
    assert.equal(opened.length, 1);
    assert.match(opened[0], /^https:\/\/www\.openstreetmap\.org\/\?mlat=/);
  } finally {
    if (prev.openMap) N.openMap = prev.openMap; else delete N.openMap;
    N.openExternal = prev.openExternal;
  }
});

test('B: the extract shipped in the app — its format, data date, licence and size (≤ 400 KB), and the query it was made with', () => {
  const text = fs.readFileSync(shipped, 'utf8');
  assert.ok(Buffer.byteLength(text) <= 400 * 1024, Buffer.byteLength(text) + ' bytes');
  const x = JSON.parse(text);
  assert.deepEqual([x.format, x.date, x.attribution, x.license], ['tunismart-osm-shops/1', '2026-12-27T07:14:05Z', '© OpenStreetMap contributors (ODbL)', 'ODbL-1.0']);
  assert.deepEqual(x.fields, OSM.FIELDS);
  assert.equal(x.count, x.rows.length);
  assert.ok(x.rows.length > 0 && x.rows.every((r) => /^[nwr]\d+$/.test(r[0]) && r.length <= x.fields.length && r[1] > 30 && r[1] < 38 && r[2] > 7 && r[2] < 12 && (r[3] || r[6])),
    'every row: an element, a place in Tunisia, a name or a brand');
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]Users|"phone"|"email"|"website"|"operator"/);
  BR._reset();
  assert.equal(BR.useBundle(x), true);
  assert.ok(BR.bundleInfo().n > 0);
  BR._reset();
  const q = fs.readFileSync(path.join(ROOT, 'tools', 'osm-shops-tn.overpassql'), 'utf8');
  assert.match(q, /area\["ISO3166-1"="TN"\]\[admin_level=2\]/);
  assert.match(q, /out center tags;/);
});
