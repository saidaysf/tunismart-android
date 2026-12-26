// Add Items tests — a brand the household already recorded, typed with a product it already has ("Lait Délice"), goes on
// that product with the brand for this purchase instead of making a second product. Run with:  node --test
// Self-contained: the real store and actions on an in-memory phone storage (nothing leaves this process) and, for the
// add bar's messages, the real screen code on a minimal fake page.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

// App timers (batched writes, toasts) must not keep this test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));

// ---------- phone storage (stands in for IndexedDB) and no network ----------
TS.db = {
  mode: () => 'indexeddb', open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), writeBatch: () => Promise.resolve(),
  putBlob: () => Promise.resolve(), getBlob: () => Promise.resolve(null), deleteBlob: () => Promise.resolve(), clearAll: () => Promise.resolve(),
  persist: () => Promise.resolve(false)
};
globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
['data/store.js', 'data/seed.js', 'app/actions.js', 'app/images.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, images: IMG, engine: E } = TS;

// ---------- helpers ----------
/** A phone with its starter data, the household's milk ("Lait") and a Délice and a (cheaper) Vitalait price at Carrefour. */
async function home() {
  await S.reset();
  A.bootstrap(null);
  const lait = A.ensureProduct('Lait').product;
  A.addPrice(lait.id, { sellerId: 'carrefour', brand: 'Délice', price: 1.45, packQty: 1, packUnit: 'l', source: 'verified' });
  A.addPrice(lait.id, { sellerId: 'carrefour', brand: 'Vitalait', price: 1.3, packQty: 1, packUnit: 'l', source: 'verified' });
  return S.get('products', lait.id);
}
/** Type text into Add Items of a new list of its own (so nothing merges with an earlier line); the first result row. */
function addOnNewList(text) { return A.addFromText(text, A.createList(text).id)[0]; }
function planLine(listId, itemId) {
  let line = null;
  E.planList(S.snapshot(), listId, { now: new Date() }).stops.forEach((st) => st.lines.forEach((l) => { if (l.itemId === itemId) line = l; }));
  return line;
}

test('Add Items: "Lait Délice", "Délice lait" and "2 lait délice" go on the household\'s Lait, with Délice for this purchase', async () => {
  const lait = await home();
  const products = S.all('products').length;
  [['Lait Délice', 1], ['Délice lait', 1], ['2 lait délice', 2], ['lait DELICE x2', 2], ['Lait Delice', 1]].forEach(([text, qty]) => {
    const r = addOnNewList(text);
    assert.deepEqual([r.product.id, r.created, r.merged, r.brand], [lait.id, false, undefined, 'Délice'], text + ': the brand as recorded');
    assert.deepEqual([r.item.productId, r.item.name, r.item.brandOverride, r.item.qty], [lait.id, 'Lait', 'Délice', qty], text);
  });
  assert.equal(S.all('products').length, products, 'no second milk product');
  const now = S.get('products', lait.id);
  assert.deepEqual([now.name, now.brand, now.pref, now.aliases], [lait.name, lait.brand, {}, []], 'the product and its saved preferences are not changed');
  // What the other callers of ensureProduct get (stock, meal needs, old-app import): the product, and the brand found.
  assert.deepEqual(A.ensureProduct('Lait Délice'), { product: now, created: false, brand: 'Délice' });
  assert.deepEqual(A.ensureProduct('lait'), { product: now, created: false });
});

test('Add Items: a brand recorded only as a product\'s brand, or as another product\'s preferred or accepted brand, is known too', async () => {
  await S.reset();
  A.bootstrap(null); // no price of any of these brands
  const lait = A.ensureProduct('Lait').product, yaourt = A.ensureProduct('Yaourt').product, beurre = A.ensureProduct('Beurre').product;
  A.setPref(yaourt.id, { mode: 'preferred', preferredBrand: 'Délice', acceptedBrands: ['Vitalait'] });
  A.updateProduct(beurre.id, { brand: 'Président' });
  const products = S.all('products').length;
  [['Lait Délice', 'Délice'], ['lait vitalait', 'Vitalait'], ['Lait President', 'Président']].forEach(([text, brand]) => {
    const r = addOnNewList(text);
    assert.deepEqual([r.product.id, r.created, r.item.brandOverride], [lait.id, false, brand], text);
  });
  assert.equal(S.all('products').length, products);
});

test('Add Items: the other words must name a product exactly (name or alias, in their order); a brand of several words is removed whole', async () => {
  await home();
  const thon = S.put('products', { name: 'Thon à l\'huile', category: 'pantry', brand: '', aliases: ['tuna'], pref: {}, trackStock: true, createdAt: Date.now() });
  A.addPrice(thon.id, { sellerId: 'carrefour', brand: 'Sidi Daoud', price: 3.2, packQty: 1, packUnit: 'unit', source: 'verified' });
  ['Thon à l\'huile Sidi Daoud', 'Sidi Daoud thon à l\'huile', 'thon Sidi Daoud a l\'huile', 'Tuna Sidi Daoud'].forEach((text) => {
    const r = addOnNewList(text);
    assert.deepEqual([r.product.id, r.created, r.item.brandOverride], [thon.id, false, 'Sidi Daoud'], text);
  });
  const other = addOnNewList('à l\'huile thon Sidi Daoud');
  assert.deepEqual([other.created, other.product.name, other.product.brand, other.item.brandOverride], [true, 'À l\'huile thon Sidi Daoud', 'Sidi Daoud', undefined],
    'other words in another order: a new product with the brand found, as before');
  const part = addOnNewList('Thon Sidi');
  assert.equal(part.created, true, 'part of a brand is not that brand');
});

test('Add Items: as before for the product\'s own name, an unknown brand, and a product really named with the brand', async () => {
  const lait = await home();
  let r = addOnNewList('Lait');
  assert.deepEqual([r.product.id, r.created, r.brand, 'brandOverride' in r.item], [lait.id, false, '', false], 'Lait alone');
  r = addOnNewList('Lait Zzz');
  assert.deepEqual([r.created, r.product.name, r.product.brand, r.brand, 'brandOverride' in r.item], [true, 'Lait Zzz', '', '', false], 'unknown brand: a new product');
  const own = S.put('products', { name: 'Lait Délice', category: 'dairy', brand: '', aliases: [], pref: {}, trackStock: true, createdAt: Date.now() }); // made before
  r = addOnNewList('lait délice');
  assert.deepEqual([r.product.id, r.created, r.brand, 'brandOverride' in r.item], [own.id, false, '', false], 'the exact name comes first');
});

test('Add Items: words that say what the product is or describe it, and a brand typed alone, are not read this way', async () => {
  await home();
  ['Eau', 'Thon'].forEach((name) => A.ensureProduct(name));
  // Recorded as brands by mistake: removing any of them would leave "Eau", "Thon" or "Lait" — never done.
  const odd = A.ensureProduct('Divers').product;
  A.setPref(odd.id, { acceptedBrands: ['de Javel', 'Javel', 'Eau', 'à l\'huile', 'Huile', 'Demi-écrémé', 'Écrémé'] });
  ['Eau de Javel', 'Lait demi-écrémé', 'Thon à l\'huile', 'Délice'].forEach((text) => {
    const r = addOnNewList(text);
    assert.deepEqual([r.created, r.product.name, r.product.brand, r.brand, r.item.brandOverride], [true, text, '', '', undefined], text + ': a new product, as before');
  });
});

test('Add Items: already on the list — the brand is set only on an item that has none, and the quantity is merged as before', async () => {
  const lait = await home();
  const list = A.createList('Courses');
  const first = A.addFromText('Lait', list.id)[0].item;
  let r = A.addFromText('Lait Délice', list.id)[0];
  assert.deepEqual([r.merged, r.item.id, r.item.brandOverride, r.item.qty, r.brand], [true, first.id, 'Délice', 1, 'Délice'], 'an item with no brand takes the one typed');
  r = A.addFromText('2 lait délice', list.id)[0];
  assert.deepEqual([r.merged, r.item.brandOverride, r.item.qty], [true, 'Délice', 3]);
  A.updateItem(first.id, { brandOverride: 'Vitalait' }); // chosen in the item's sheet
  r = A.addFromText('Lait Délice', list.id)[0];
  assert.deepEqual([r.merged, r.item.brandOverride, r.item.qty, r.brand], [true, 'Vitalait', 3, 'Délice'], 'a brand chosen for the item is never replaced');
  r = A.addFromText('lait délice x2', list.id)[0];
  assert.deepEqual([r.item.brandOverride, r.item.qty], ['Vitalait', 5]);
  r = A.addFromText('Lait', list.id)[0];
  assert.deepEqual([r.item.brandOverride, r.item.qty], ['Vitalait', 5], 'no brand typed: the item keeps its brand');
  assert.deepEqual(A.itemsOf(list.id).map((i) => i.productId), [lait.id], 'one item');
  assert.deepEqual(S.get('products', lait.id).pref, {}, 'the product\'s preferences are not changed');
});

test('Add Items: the plan buys the brand typed for that item, and still checks the stock at home of the product', async () => {
  const lait = await home();
  const branded = addOnNewList('Lait Délice').item, plain = addOnNewList('Lait').item;
  const line = planLine(branded.listId, branded.id);
  assert.ok(line, 'the item is in the plan');
  assert.deepEqual([line.offer.brand, line.offer.rec.price], ['Délice', 1.45], 'Délice, not the cheaper Vitalait');
  assert.equal(planLine(plain.listId, plain.id).offer.brand, 'Vitalait', 'Lait typed alone: the cheapest milk, as before');
  A.addStock(lait.id, { qty: 6, unit: 'l' });
  const r = addOnNewList('Lait Délice');
  assert.ok(r.stock && (r.stock.level === 'some' || r.stock.level === 'plenty'), 'the milk at home is found: ' + JSON.stringify(r.stock));
});

test('Add Items: the picture search is not started for the existing product as if it were new', async () => {
  const lait = await home();
  S.patch('products', lait.id, { autoImageSig: IMG.signature(S.get('products', lait.id)) }, { keepStamp: true }); // looked for already
  const saved = { online: IMG.online, search: IMG.search }, searched = [];
  IMG.online = () => true;
  IMG.search = (p) => { searched.push(p.name); return Promise.resolve([]); };
  try {
    const r = addOnNewList('Lait Délice');
    await sleep(20);
    assert.equal(r.created, false);
    assert.deepEqual(searched, [], 'Lait is not searched again');
    assert.equal(IMG.needsSearch(S.get('products', lait.id)), false, 'its name and brand are unchanged');
    addOnNewList('Lait Zzz');
    await sleep(20);
    assert.deepEqual(searched, ['Lait Zzz'], 'a new product is looked for, as before');
  } finally { Object.assign(IMG, saved); }
});

test('Old-app import: "Lait Délice" goes on Lait, and Délice stays the brand of the new item and of its prices', async () => {
  const lait = await home();
  const list = A.createList('Import');
  const products = S.all('products').length;
  const res = A.importV2({ items: [
    { name: 'Lait Délice', qty: 2, unit: 'unit', prices: [{ seller: 'Monoprix', price: 1.5, date: '2026-12-10' }] },
    { name: 'Lait Zzz', qty: 1, unit: 'unit', prices: [{ seller: 'Monoprix', price: 1.1, date: '2026-12-10' }] }] });
  assert.deepEqual([res.items, res.prices], [2, 2]);
  assert.equal(S.all('products').length, products + 1, 'only "Lait Zzz" is new');
  const onLait = A.itemsOf(list.id).find((i) => i.productId === lait.id);
  assert.deepEqual([onLait.name, onLait.brandOverride, onLait.qty], ['Lait', 'Délice', 2]);
  const imported = {};
  S.all('prices').filter((r) => r.note === 'Imported from TuniSmart v2').forEach((r) => { imported[S.get('products', r.productId).name] = r.brand; });
  assert.deepEqual(imported, { Lait: 'Délice', 'Lait Zzz': '' });
});

test('Old-app import: "Lait" and "Lait Délice" on the old list — the Délice price is kept, and Lait takes Délice only if it has no brand', async () => {
  const lait = await home();
  const list = A.createList('Import');
  // The old app's prices without a date all get the same import date: same shop, price and day for both lines.
  const v2 = { items: [
    { name: 'Lait', qty: 1, unit: 'unit', prices: [{ seller: 'Monoprix', price: 1.5 }] },
    { name: 'Lait Délice', qty: 2, unit: 'unit', prices: [{ seller: 'Monoprix', price: 1.5 }] }] };
  const fromV2 = () => S.all('prices').filter((r) => r.note === 'Imported from TuniSmart v2').map((r) => [r.productId, r.brand, r.price]).sort();
  assert.deepEqual(A.importV2(JSON.parse(JSON.stringify(v2))), { kind: 'v2', items: 1, prices: 2 });
  assert.deepEqual(fromV2(), [[lait.id, '', 1.5], [lait.id, 'Délice', 1.5]], 'the Délice price is not taken for a copy of the plain one');
  assert.deepEqual(A.itemsOf(list.id).map((i) => [i.productId, i.qty, i.brandOverride]), [[lait.id, 1, 'Délice']], 'one Lait item, with Délice as in Add Items');
  assert.deepEqual(A.importV2(JSON.parse(JSON.stringify(v2))), { kind: 'v2', items: 0, prices: 0 }, 'imported again: nothing new');
  assert.equal(fromV2().length, 2);
  // A brand chosen for the item stays; an old line already ticked changes nothing on the item still to buy.
  const other = A.createList('Again');
  const chosen = A.addFromText('Lait', other.id)[0].item;
  A.updateItem(chosen.id, { brandOverride: 'Vitalait' });
  A.importV2({ items: [{ name: 'Lait Délice', qty: 2, unit: 'unit', prices: [] }] });
  assert.equal(S.get('listItems', chosen.id).brandOverride, 'Vitalait');
  const third = A.createList('Third');
  const plain = A.addFromText('Lait', third.id)[0].item;
  A.importV2({ items: [{ name: 'Lait Délice', qty: 2, unit: 'unit', done: true, prices: [] }] });
  assert.deepEqual(A.itemsOf(third.id).map((i) => [i.id, i.brandOverride]), [[plain.id, undefined]]);
});

// ---------- the add bar on a fake page (the screen code is loaded once, by the first test that needs it) ----------
let page = null;
/** ui/core.js and views.js on a minimal fake page (elements kept by id, their listeners kept by event name), with the
    add bar bound as the app starts it. The last message shown is page.byId.toastText.textContent. */
function ui() {
  if (!page) {
    const byId = {};
    const el = (id) => ({ id, style: {}, dataset: {}, attrs: {}, on: {}, children: [], textContent: '', innerHTML: '', value: '',
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener(type, fn) { this.on[type] = fn; }, removeEventListener() {},
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, removeAttribute(k) { delete this.attrs[k]; },
      appendChild() {}, removeChild() {}, remove() {}, querySelectorAll() { return []; }, querySelector() { return null; }, contains() { return false; },
      click() {}, focus() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; } });
    page = { byId };
    page.doc = { addEventListener() {}, getElementById: (id) => byId[id] || (byId[id] = el(id)), querySelector: () => el('q'), querySelectorAll: () => [],
      createElement: (t) => el('new-' + t), documentElement: el('html'), body: el('body'), readyState: 'complete', visibilityState: 'visible' };
    globalThis.document = page.doc;
    require(path.join(JS, 'ui', 'core.js'));
    require(path.join(JS, 'ui', 'views.js'));
    TS.views.bindAddBar();
  }
  globalThis.document = page.doc;
  return page;
}
function offPage() { delete globalThis.document; }
/** Type in Add Items and press Add: the message shown. */
function typeAndAdd(text) {
  const $ = ui().doc.getElementById;
  $('addInput').value = text;
  $('toastText').textContent = '';
  $('addForm').on.submit({ preventDefault() {} });
  return $('toastText').textContent;
}

test('Add bar: the message names the brand for this purchase; other messages are as before', async () => {
  const lait = await home();
  const pg = ui(), saved = IMG.autoSuggest, looked = [];
  IMG.autoSuggest = (p) => { looked.push(p.id); return Promise.resolve(null); };
  try {
    A.createList('Courses'); // the list on screen
    assert.equal(typeAndAdd('Lait Délice'), 'Added Lait (Délice)');
    assert.equal(typeAndAdd('lait délice'), 'Lait (Délice) was already on the list — quantity updated');
    const item = A.itemsOf(A.activeListId())[0];
    A.updateItem(item.id, { brandOverride: 'Vitalait' });
    assert.equal(typeAndAdd('Lait Délice'), 'Lait (Vitalait) was already on the list — quantity updated', 'the brand the item keeps is named');
    assert.equal(typeAndAdd('Lait'), 'Lait was already on the list — quantity updated');
    assert.equal(typeAndAdd('Lait Zzz'), 'Added 1 item');
    assert.equal(typeAndAdd('Délice lait, tomatoes'), 'Added 2 items · 1 merged');
    // Looked for a picture as when its own name is typed (once, by Add Items) — not a second time as a new product.
    looked.length = 0;
    A.createList('Other');
    typeAndAdd('Lait');
    const asItself = looked.filter((id) => id === lait.id).length;
    looked.length = 0;
    A.createList('Third');
    typeAndAdd('Lait Délice');
    assert.equal(looked.filter((id) => id === lait.id).length, asItself);
    // Milk at home: the usual warning about the product (with Remove), whatever brand was typed.
    A.addStock(lait.id, { qty: 6, unit: 'l' });
    A.createList('Fourth');
    assert.match(typeAndAdd('Lait Délice'), /^Already at home: .+ of Lait$/);
    assert.equal(pg.byId.toastAction.textContent, 'Remove');
  } finally { IMG.autoSuggest = saved; offPage(); }
});
