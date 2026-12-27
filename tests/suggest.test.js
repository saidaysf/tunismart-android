// Add Items suggestions — picking a row (A.addChosen, same rules and messages as typing the line), the item's one-off
// choices (E.overridesFor), the dropdown on a fake page (TS.suggest), and the catalogue search (TS.catsearch): one
// request at a time, a kept answer, nothing offline, the shared Open Food Facts limit. Run with:  node --test
// Self-contained: the real store and actions on an in-memory phone storage, a fake network and fake timers; nothing
// leaves this process. Products and answers are invented.
'use strict';
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

// App timers (batched writes, toasts, the 120 ms pause) must not keep this test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const flush = () => new Promise((r) => setImmediate(r));

// ---------- phone storage (stands in for IndexedDB) and no network ----------
TS.db = {
  mode: () => 'indexeddb', open: () => Promise.resolve(), loadAll: () => Promise.resolve([]), writeBatch: () => Promise.resolve(),
  putBlob: () => Promise.resolve(), getBlob: () => Promise.resolve(null), deleteBlob: () => Promise.resolve(), clearAll: () => Promise.resolve(),
  persist: () => Promise.resolve(false)
};
const noNetwork = () => Promise.reject(new TypeError('Failed to fetch'));
globalThis.fetch = noNetwork;
['data/store.js', 'data/seed.js', 'app/actions.js', 'app/images.js', 'app/catsearch.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, images: IMG, engine: E, catsearch: CS } = TS;
const realAutoSuggest = IMG.autoSuggest;
const parse = (t) => TS.parse.parseLine(t);

/** A phone with its starter data and the household's milk ("Lait") with a Délice and a Vitalait price at Carrefour. */
async function home() {
  await S.reset();
  A.bootstrap(null);
  const lait = A.ensureProduct('Lait').product;
  A.addPrice(lait.id, { sellerId: 'carrefour', brand: 'Délice', price: 1.45, packQty: 1, packUnit: 'l', source: 'verified' });
  A.addPrice(lait.id, { sellerId: 'carrefour', brand: 'Vitalait', price: 1.3, packQty: 1, packUnit: 'l', source: 'verified' });
  return S.get('products', lait.id);
}
const productRow = (p) => ({ kind: 'product', productId: p.id, name: p.name, brand: '', variant: '', packQty: null, packUnit: '' });
const variantRow = (p, brand, qty, unit, extra) => Object.assign({ kind: 'variant', productId: p.id, name: p.name, brand, variant: '', packQty: qty, packUnit: unit }, extra || {});
const offRow = { kind: 'off', productId: null, name: 'Lait demi-écrémé UHT', brand: 'Jaouda', variant: '', packQty: 1, packUnit: 'l', feed: 'off', sku: '6190000000017',
  barcode: '6190000000017', image: 'https://images.openfoodfacts.org/images/products/x/front_small.jpg', imageLarge: 'https://images.openfoodfacts.org/images/products/x/front.jpg' };
function fields(item) { return [item.productId, item.name, item.qty, item.unit, item.brandOverride, item.variantOverride, item.packOverride, item.pickedFrom]; }
function quiet(fn) {
  const saved = { auto: IMG.autoSuggest, online: IMG.online, attach: IMG.attachRemote, pf: TS.pricefeed };
  IMG.autoSuggest = () => Promise.resolve(null);
  delete TS.pricefeed;
  return Promise.resolve().then(fn).finally(() => { IMG.autoSuggest = saved.auto; IMG.online = saved.online; IMG.attachRemote = saved.attach; if (saved.pf) TS.pricefeed = saved.pf; else delete TS.pricefeed; });
}

// ---------- A.addChosen: the rules of addFromText ----------
test('Pick: the household\'s product row adds exactly what typing the line adds (quantity, unit, usual quantity)', () => quiet(async () => {
  const lait = await home();
  ['Lait', 'lait x3', '2 l lait', '500 ml lait'].forEach((text) => {
    const typed = A.addFromText(text, A.createList('typed ' + text).id)[0];
    const picked = A.addChosen(A.createList('picked ' + text).id, productRow(lait), { row: parse(text) });
    assert.deepEqual(fields(picked.item), fields(typed.item), text);
    assert.deepEqual([picked.merged, picked.created, picked.brand, picked.checking], [typed.merged, typed.created, '', false], text);
  });
  // The household's usual quantity when none is typed (Preferences).
  A.setPref(lait.id, { preferredQty: 2, preferredUnit: 'l' });
  const typed = A.addFromText('Lait', A.createList('usual typed').id)[0];
  const picked = A.addChosen(A.createList('usual picked').id, productRow(S.get('products', lait.id)), { row: parse('Lait') });
  assert.deepEqual([picked.item.qty, picked.item.unit], [typed.item.qty, typed.item.unit]);
  assert.deepEqual([picked.item.qty, picked.item.unit], [2, 'l']);
}));

test('Pick: on a list that has the product, the quantity typed is added and a brand chosen before is never replaced', () => quiet(async () => {
  const lait = await home();
  const typedList = A.createList('typed').id, pickedList = A.createList('picked').id;
  A.addFromText('Lait', typedList); A.addChosen(pickedList, productRow(lait), { row: parse('Lait') });
  const t2 = A.addFromText('lait x2', typedList)[0], p2 = A.addChosen(pickedList, productRow(lait), { row: parse('lait x2') });
  assert.deepEqual([p2.merged, p2.item.qty, p2.item.unit], [true, t2.item.qty, t2.item.unit]);
  const t3 = A.addFromText('lait', typedList)[0], p3 = A.addChosen(pickedList, productRow(lait), { row: parse('lait') });
  assert.deepEqual([p3.merged, p3.item.qty], [true, t3.item.qty], 'nothing typed: the quantity stays');
  assert.equal(A.itemsOf(pickedList).length, 1, 'one line');
  // A brand chosen for the item before (typed "Lait Vitalait") stays; the size picked with another brand is not taken.
  const mixed = A.createList('mixed').id;
  A.addFromText('Lait Vitalait', mixed);
  const m = A.addChosen(mixed, variantRow(lait, 'Délice', 1, 'l'), { row: parse('lait') });
  assert.deepEqual([m.merged, m.item.brandOverride, m.item.packOverride, m.item.variantOverride], [true, 'Vitalait', undefined, undefined]);
  // Same brand: the item takes the size picked.
  const same = A.createList('same').id;
  A.addFromText('Lait Délice', same);
  const s = A.addChosen(same, variantRow(lait, 'Délice', 1, 'l'), { row: parse('lait') });
  assert.deepEqual([s.merged, s.item.brandOverride, s.item.packOverride], [true, 'Délice', { qty: 1, unit: 'l' }]);
  // Without a brand yet: the brand picked is set.
  const plain = A.createList('plain').id;
  A.addFromText('Lait', plain);
  assert.equal(A.addChosen(plain, variantRow(lait, 'Délice', 1, 'l'), { row: parse('lait') }).item.brandOverride, 'Délice');
}));

test('Pick: a brand and pack size row keeps them on the item; a count typed is that many packs of the size picked', () => quiet(async () => {
  const lait = await home();
  const one = A.addChosen(A.createList('a').id, variantRow(lait, 'Délice', 1, 'l'), { row: parse('lai') });
  assert.deepEqual(fields(one.item), [lait.id, 'Lait', 1, 'l', 'Délice', undefined, { qty: 1, unit: 'l' }, undefined]);
  assert.equal(one.brand, 'Délice');
  assert.deepEqual([A.addChosen(A.createList('b').id, variantRow(lait, 'Délice', 1, 'l'), { row: parse('lait x3') }).item.qty, 'l'], [3, 'l']);
  const big = A.addChosen(A.createList('c').id, variantRow(lait, 'Délice', 2, 'l'), { row: parse('3 lait') }).item;
  assert.deepEqual([big.qty, big.unit], [6, 'l'], '3 packs of 2 L');
  const measured = A.addChosen(A.createList('d').id, variantRow(lait, 'Délice', 2, 'l'), { row: parse('5 l lait') }).item;
  assert.deepEqual([measured.qty, measured.unit], [5, 'l'], 'a measured quantity stays as typed');
  const v = A.addChosen(A.createList('e').id, variantRow(lait, 'Délice', 1, 'l', { variant: 'Demi-écrémé', feed: 'aziza', sku: 'AZ1' }), { row: parse('lait') }).item;
  assert.deepEqual([v.variantOverride, v.pickedFrom], ['Demi-écrémé', { feed: 'aziza', sku: 'AZ1' }]);
  // A brand bought before (history row): the brand, no size.
  const h = A.addChosen(A.createList('f').id, { kind: 'history', productId: lait.id, name: 'Lait', brand: 'Jaouda' }, { row: parse('lait') }).item;
  assert.deepEqual([h.brandOverride, h.packOverride], ['Jaouda', undefined]);
  assert.equal(S.all('products').filter((p) => p.name === 'Lait').length, 1, 'no second milk');
}));

test('Pick: an Open Food Facts product the household lacks becomes a product, with its photo as a suggestion', () => quiet(async () => {
  await home();
  const attached = [];
  IMG.online = () => true;
  IMG.attachRemote = (pid, cand, confirmed) => { attached.push([pid, cand, confirmed]); return Promise.resolve(null); };
  const before = S.all('products').length;
  const list = A.createList('off').id;
  const r = A.addChosen(list, offRow, { row: parse('lait demi') });
  assert.equal(S.all('products').length, before + 1);
  assert.deepEqual([r.created, r.product.name, r.product.brand, r.product.packQty, r.product.packUnit], [true, 'Lait demi-écrémé UHT', 'Jaouda', 1, 'l']);
  assert.deepEqual(fields(r.item).slice(1), ['Lait demi-écrémé UHT', 1, 'l', 'Jaouda', undefined, { qty: 1, unit: 'l' }, { feed: 'off', sku: '6190000000017' }]);
  assert.equal(attached.length, 1);
  assert.deepEqual([attached[0][0], attached[0][1].image, attached[0][1].code, attached[0][2]], [r.product.id, offRow.imageLarge, '6190000000017', false]);
  // The same pick again: the same product and line.
  const again = A.addChosen(list, offRow, { row: parse('lait demi') });
  assert.deepEqual([again.merged, again.product.id, S.all('products').length], [true, r.product.id, before + 1]);
  // Offline: no photo download now (the automatic search runs later, as for a typed line).
  IMG.online = () => false;
  attached.length = 0;
  A.addChosen(A.createList('off2').id, Object.assign({}, offRow, { name: 'Leben', brand: 'Délice' }), { row: parse('leben') });
  assert.equal(attached.length, 0);
  assert.equal(A.addChosen(list, { kind: 'off', name: '   ' }, { row: parse('x') }), null, 'no name, nothing added');
}));

test('Pick: with the price module, the product is checked as picked and the summary comes back', () => quiet(async () => {
  const lait = await home();
  const calls = [];
  TS.pricefeed = { checkProduct: (pid, why, done) => { calls.push([pid, why]); done({ productId: pid, shops: 2, promos: 1, best: { sellerId: 'carrefour', price: 1.45 }, failed: [], blocked: [] }); } };
  const got = [];
  const r = A.addChosen(A.createList('pf').id, offRow, { row: parse('lait'), onChecked: (summary, res) => got.push([summary.shops, res.item.id]) });
  assert.equal(r.checking, true);
  assert.deepEqual(calls[0], [r.product.id, { reason: 'picked', pick: { feed: 'off', sku: '6190000000017', barcode: '6190000000017' } }]);
  assert.deepEqual(got, [[2, r.item.id]]);
  A.addChosen(A.createList('pf2').id, productRow(lait), { row: parse('lait') });
  assert.deepEqual(calls[1], [lait.id, { reason: 'picked' }], 'the household\'s own row: nothing more to say about where it was picked');
}));

// ---------- E.overridesFor ----------
test('Item choices: brand as before; variant and pack size picked become preference overrides the plan honours', () => quiet(async () => {
  assert.equal(E.overridesFor(null), null);
  assert.equal(E.overridesFor({}), null);
  assert.deepEqual(E.overridesFor({ brandOverride: 'Délice' }), { exactBrand: 'Délice' }, 'unchanged for a brand');
  assert.deepEqual(E.overridesFor({ brandOverride: 'Délice', variantOverride: 'Light', packOverride: { qty: 1, unit: 'l' } }),
    { exactBrand: 'Délice', variant: 'Light', packMin: 0.9, packMax: 1.1, limitBase: 'l' });
  assert.deepEqual(E.overridesFor({ packOverride: { qty: 500, unit: 'g' } }), { packMin: 0.45, packMax: 0.55, limitBase: 'kg' });
  assert.equal(E.overridesFor({ packOverride: { qty: 2, unit: 'pack' } }), null, 'a pack of unknown size says nothing');
  assert.equal(E.overridesFor({ packOverride: { qty: 1, unit: 'l' } }, { pref: { maxUnitPrice: 0.8, limitBase: 'wash' } }), null, 'a max price per wash is not read per litre');
  assert.deepEqual(E.overridesFor({ packOverride: { qty: 1, unit: 'l' } }, { pref: { maxUnitPrice: 3, limitBase: 'l' } }), { packMin: 0.9, packMax: 1.1, limitBase: 'l' });

  // The plan buys the size picked: 5 L of oil as five 1 L bottles, not the (cheaper) 5 L jug.
  await S.reset();
  A.bootstrap(null);
  const oil = A.ensureProduct('Huile').product;
  A.addPrice(oil.id, { sellerId: 'mg', brand: 'Safia', price: 12.5, packQty: 5, packUnit: 'l', source: 'verified' });
  A.addPrice(oil.id, { sellerId: 'mg', brand: 'Safia', price: 2.9, packQty: 1, packUnit: 'l', source: 'verified' });
  function line(listId) { let out = null; E.planList(S.snapshot(), listId, { now: new Date() }).stops.forEach((st) => st.lines.forEach((l) => { out = l; })); return out; }
  const free = A.createList('free').id;
  A.addFromText('5 l huile', free);
  assert.deepEqual([line(free).offer.pack.qty, line(free).cost], [5, 12.5]);
  const picked = A.createList('picked').id;
  A.addChosen(picked, variantRow(oil, 'Safia', 1, 'l'), { row: parse('5 l huile') });
  assert.deepEqual([line(picked).offer.pack.qty, line(picked).packs, line(picked).cost], [1, 5, 14.5]);
  // A variant picked: only offers of that variant.
  A.addPrice(oil.id, { sellerId: 'carrefour', brand: 'Safia', variant: 'Tournesol', price: 3.5, packQty: 1, packUnit: 'l', source: 'verified' });
  const v = A.createList('variant').id;
  A.addChosen(v, variantRow(oil, 'Safia', 1, 'l', { variant: 'Tournesol' }), { row: parse('huile') });
  assert.deepEqual([line(v).offer.variant, line(v).offer.sellerId], ['Tournesol', 'carrefour']);
}));

// ---------- the dropdown and the add bar's messages on a fake page ----------
let page = null;
/** core.js, views.js and suggest.js on a minimal fake page: elements kept by id (their own listeners by event name),
    the document's listeners kept in order (capture ones too), as the app binds them. */
function ui() {
  if (!page) {
    const byId = {}, docOn = {};
    const rect = (top) => ({ left: 20, top, width: 280, height: 50, right: 300, bottom: top + 50 });
    const el = (id) => ({ id, style: {}, dataset: {}, attrs: {}, on: {}, children: [], textContent: '', innerHTML: '', value: '', hidden: id === 'suggestBox',
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener(type, fn) { this.on[type] = fn; }, removeEventListener() {},
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, removeAttribute(k) { delete this.attrs[k]; },
      appendChild() {}, removeChild() {}, remove() {}, querySelectorAll() { return []; }, querySelector() { return null; }, contains(n) { return n === this; },
      click() {}, focus() {}, getBoundingClientRect() { return rect(id === 'tabbar' ? 600 : 200); },
      dispatchEvent(real) { const ev = { type: real.type, target: this }; if (this.on[ev.type]) this.on[ev.type](ev); (docOn[ev.type] || []).forEach((f) => f(ev)); return true; },
      setSelectionRange(a) { this.selectionStart = a; } });
    page = { byId, docOn };
    page.doc = { addEventListener(type, fn) { (docOn[type] = docOn[type] || []).push(fn); }, getElementById: (id) => byId[id] || (byId[id] = el(id)),
      querySelector: () => el('q'), querySelectorAll: () => [], createElement: (t) => el('new-' + t), documentElement: el('html'), body: el('body'),
      readyState: 'complete', visibilityState: 'visible' };
    globalThis.document = page.doc;
    require(path.join(JS, 'ui', 'core.js'));
    require(path.join(JS, 'ui', 'views.js'));
    require(path.join(JS, 'ui', 'suggest.js'));
    TS.views.bindAddBar();
    TS.suggest.bind();
    page.doc.getElementById('addForm').requestSubmit = function () { this.on.submit({ preventDefault() {}, target: this, type: 'submit' }); };
  }
  globalThis.document = page.doc;
  return page;
}
function offPage() { delete globalThis.document; }
/** A document event as the browser sends it (capture listeners first, then the others: the order they were added). */
function fire(type, props) {
  const ev = Object.assign({ type, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } }, props);
  for (const f of page.docOn[type] || []) { f(ev); if (ev.stopped) break; }
  return ev;
}
/** Type into Add Items (the caret at the end) and wait for the local suggestions. */
async function typeIn(text) {
  const input = page.doc.getElementById('addInput');
  input.value = text;
  input.selectionStart = text.length;
  fire('input', { target: input });
  await sleep(160);
}
function clickAction(name, attrs) {
  const btn = { tagName: 'BUTTON', getAttribute: (k) => (k === 'data-action' ? name : (attrs || {})[k] === undefined ? null : String(attrs[k])) };
  return fire('click', { target: { closest: () => btn, id: '' } });
}

test('Dropdown: its buttons have handlers (the screen check only sees controls on screen)', () => {
  ui();
  try {
    const names = TS.ui.handlerNames().click;
    ['ac-pick', 'ac-create'].forEach((n) => assert.ok(names.indexOf(n) !== -1, n));
    assert.equal(typeof TS.suggest.bind, 'function');
    assert.equal(TS.suggest.close(), false, 'nothing open: Back goes on');
    assert.equal(TS.suggest.isOpen(), false);
  } finally { offPage(); }
});

test('Dropdown: typing shows the household\'s rows; a tap adds that row and clears only its line; Escape and an emptied field close it', () => quiet(async () => {
  const lait = await home();
  const pg = ui(), $ = pg.doc.getElementById;
  try {
    A.createList('Courses');
    await typeIn('tomatoes 2 kg, lai');
    assert.equal(TS.suggest.isOpen(), true);
    assert.equal($('suggestBox').hidden, false);
    const st = TS.suggest._state();
    assert.equal(st.seg.text.trim(), 'lai', 'the line being typed');
    assert.equal(st.rows[0].productId, lait.id);
    assert.match($('suggestBox').innerHTML, /data-action="ac-pick" data-i="0"/);
    assert.match($('suggestBox').innerHTML, /data-action="ac-create"/);
    assert.match($('suggestBox').innerHTML, /Your products &amp; history/);
    assert.match($('suggestBox').style.top, /^\d+px$/);
    // Pressing on the dropdown keeps the keyboard (the field keeps the focus).
    assert.equal(fire('pointerdown', { target: $('suggestBox') }).defaultPrevented, true);
    const delice = st.rows.findIndex((r) => r.brand === 'Délice');
    clickAction('ac-pick', { 'data-i': delice });
    assert.equal($('addInput').value, 'tomatoes 2 kg', 'the other line stays');
    assert.equal(TS.suggest.isOpen(), false);
    const items = A.itemsOf(A.activeListId());
    assert.deepEqual(items.map((i) => [i.name, i.brandOverride, i.packOverride]), [['Lait', 'Délice', { qty: 1, unit: 'l' }]]);
    assert.equal($('toastText').textContent, 'Added Lait (Délice · 1 L)');
    // Escape closes it (and nothing else); an emptied field closes it; a tap outside closes it.
    await typeIn('lai');
    assert.equal(TS.suggest.isOpen(), true);
    const esc = fire('keydown', { key: 'Escape', target: $('addInput') });
    assert.deepEqual([esc.stopped, TS.suggest.isOpen()], [true, false]);
    await typeIn('lai');
    await typeIn('');
    assert.equal(TS.suggest.isOpen(), false);
    await typeIn('lai');
    fire('pointerdown', { target: $('items') });
    assert.equal(TS.suggest.isOpen(), false);
    await typeIn('l');
    assert.equal(TS.suggest.isOpen(), false, 'fewer than 2 letters');
  } finally { offPage(); }
}));

test('Dropdown: Enter adds the whole text as typed; arrows then Enter pick a row (a hardware keyboard)', () => quiet(async () => {
  await home();
  const pg = ui(), $ = pg.doc.getElementById;
  try {
    const list = A.createList('Keys').id;
    await typeIn('tomatoes 2 kg, lait x3; javel');
    const enter = fire('keydown', { key: 'Enter', target: $('addInput') });
    assert.equal(enter.defaultPrevented, false, 'the add bar\'s own Enter goes on');
    $('addForm').requestSubmit(); // what the add bar's Enter does
    fire('submit', { target: $('addForm') });
    assert.equal(TS.suggest.isOpen(), false);
    const typed = A.createList('Typed').id;
    A.addFromText('tomatoes 2 kg, lait x3; javel', typed);
    assert.deepEqual(A.itemsOf(list).map((i) => [i.name, i.qty, i.unit]), A.itemsOf(typed).map((i) => [i.name, i.qty, i.unit]), 'every line, as typed');
    assert.equal(A.itemsOf(list).length, 3);
    A.setActiveList(list);
    await typeIn('lait');
    assert.equal(fire('keydown', { key: 'ArrowDown', target: $('addInput') }).defaultPrevented, true);
    assert.equal(TS.suggest._state().hi, 0);
    const pickEnter = fire('keydown', { key: 'Enter', target: $('addInput') });
    assert.deepEqual([pickEnter.defaultPrevented, pickEnter.stopped], [true, true], 'the add bar does not add the text too');
    assert.equal($('addInput').value, '');
    assert.match($('toastText').textContent, /^Lait was already on the list — quantity updated$/);
  } finally { offPage(); }
}));

test('Dropdown messages: the add bar\'s texts — stock at home with Remove, merged, added; then the price check with See', () => quiet(async () => {
  const lait = await home();
  const pg = ui(), $ = pg.doc.getElementById;
  const typeAndAdd = (text) => { $('addInput').value = text; $('toastText').textContent = ''; $('addForm').on.submit({ preventDefault() {} }); return $('toastText').textContent; };
  try {
    A.createList('Typed');
    assert.equal(typeAndAdd('Lait Délice'), 'Added Lait (Délice)');
    A.createList('Picked');
    TS.suggest._state().seg = TS.suggest.segmentAt('lait', null);
    $('addInput').value = 'lait';
    TS.suggest._pick(variantRow(lait, 'Délice', null, ''));
    assert.equal($('toastText').textContent, 'Added Lait (Délice)', 'a brand row: the same words');
    TS.suggest._state().seg = TS.suggest.segmentAt('lait délice', null);
    TS.suggest._pick(variantRow(lait, 'Délice', null, ''));
    assert.equal($('toastText').textContent, 'Lait (Délice) was already on the list — quantity updated');
    // Milk at home: the same warning as typing, with Remove (which takes the new line away).
    A.addStock(lait.id, { qty: 6, unit: 'l' });
    A.createList('Stock typed');
    const typed = typeAndAdd('Lait');
    A.createList('Stock picked');
    TS.suggest._state().seg = TS.suggest.segmentAt('lait', null);
    const r = TS.suggest._pick(productRow(lait));
    assert.equal($('toastText').textContent, typed);
    assert.match(typed, /^Already at home: .+ of Lait$/);
    assert.equal($('toastAction').textContent, 'Remove');
    fire('click', { target: { id: 'toastAction', closest: () => null } });
    assert.equal(S.get('listItems', r.item.id), null, 'Remove took the line away');

    // With the price module: "Checking prices for …", then what it found, with See opening the item's sheet.
    let answer = null;
    const opened = [];
    TS.pricefeed = { checkProduct: (pid, why, done) => { answer = done; } };
    TS.sheets = { openProduct: (pid, itemId) => opened.push([pid, itemId]) };
    A.createList('Checked');
    TS.suggest._state().seg = TS.suggest.segmentAt('jaouda', null);
    const c = TS.suggest._pick(offRow);
    assert.equal($('toastText').textContent, 'Checking prices for Lait demi-écrémé UHT (Jaouda · 1 L)…');
    answer({ productId: c.product.id, shops: 2, promos: 1, best: { sellerId: 'carrefour', price: 1.45 }, failed: [], blocked: [] });
    assert.equal($('toastText').textContent, 'Lait demi-écrémé UHT (Jaouda · 1 L): 2 shops · 1 promotion · best 1.450 DT at Carrefour');
    assert.equal($('toastAction').textContent, 'See');
    fire('click', { target: { id: 'toastAction', closest: () => null } });
    assert.deepEqual(opened, [[c.product.id, c.item.id]]);
    assert.equal(TS.suggest.checkedText({ shops: 0, promos: 0, best: null, failed: [], blocked: ['monoprix'] }, c),
      'No online price for Lait demi-écrémé UHT (Jaouda · 1 L) yet — Monoprix cannot be read automatically');
    assert.equal(TS.suggest.checkedText({ shops: 0, promos: 0, best: null, failed: [], blocked: [] }, c), 'No online price for Lait demi-écrémé UHT (Jaouda · 1 L) yet — add one you saw');
  } finally { delete TS.sheets; offPage(); }
}));

// ---------- TS.catsearch: requests, kept answers, the shared limit ----------
/** A fake network: every request waits until the test answers it; an aborted one fails as the browser's does. */
function fakeNet() {
  const calls = [];
  globalThis.fetch = (url, init) => {
    const call = { url: String(url), init, aborted: false };
    calls.push(call);
    return new Promise((resolve, reject) => {
      call.ok = (body) => resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
      call.status = (code) => resolve({ ok: false, status: code, json: () => Promise.resolve({}) });
      call.fail = () => reject(new TypeError('Failed to fetch'));
      if (init && init.signal) init.signal.addEventListener('abort', () => { call.aborted = true; const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    });
  };
  return calls;
}
const HITS = { hits: [
  { code: '6190000000017', product_name: 'LAIT DEMI ECREME DELICE 1L', product_name_fr: 'Lait demi-écrémé', product_name_ar: 'حليب نصف دسم', brands: ['xx:délice'], quantity: '1 L',
    image_front_small_url: 'https://images.openfoodfacts.org/images/products/619/front_small.jpg', image_front_url: 'https://images.openfoodfacts.org/images/products/619/front.jpg' },
  { code: '6190000000024', product_name: 'Lait entier', brands: ['xx:vitalait'], quantity: '1لتر', image_front_small_url: 'https://elsewhere.example/x.jpg' },
  { code: '6190000000031', product_name: '', brands: [] }
] };
async function withClock(fn) {
  const saved = { online: IMG.online, fetch: globalThis.fetch };
  // The store is emptied on real timers: a write it scheduled under fake timers must not be cleared from the next fake clock.
  await S.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1798000000000 });
  CS._reset();
  IMG.online = () => true;
  try { await fn(); } finally { CS._reset(); mock.timers.reset(); IMG.online = saved.online; globalThis.fetch = saved.fetch; }
}

test('Catalogue search: after a 450 ms pause, names, brands, sizes and photos only — never a price; the answer is kept', () => withClock(async () => {
  const calls = fakeNet(), done = [];
  assert.equal(CS.request('la', () => done.push('short')).status, 'short');
  const r = CS.request('lait', (res) => done.push(res));
  assert.equal(r.status, 'pending');
  mock.timers.tick(449);
  assert.equal(calls.length, 0, 'not before the pause');
  mock.timers.tick(1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/search\.openfoodfacts\.org\/search\?q=lait%20countries%3A%22en%3Atunisia%22&langs=fr,ar,en&page_size=10/);
  calls[0].ok(HITS);
  await flush(); await flush();
  assert.equal(done.length, 1);
  assert.equal(done[0].status, 'ok');
  assert.deepEqual(done[0].rows.map((x) => [x.kind, x.name, x.brand, x.sizeLabel, x.price, x.statusLabel, x.barcode, !!x.image]),
    [['off', 'Lait demi-écrémé', 'Délice', '1 L', null, 'No price yet', '6190000000017', true], ['off', 'Lait entier', 'Vitalait', '1 L', null, 'No price yet', '6190000000024', false]]);
  // Kept: the same words again (quantities aside) answer at once, without a request.
  ['lait', 'Lait ', '2 lait', 'LAIT x3'].forEach((q) => assert.equal(CS.request(q, () => done.push('again')).status, 'cached', q));
  assert.equal(calls.length, 1);
  assert.equal(CS.request('حليب', () => {}).status, 'cached', 'asked in French: "lait"');
  assert.deepEqual(CS.request('حليب', () => {}).rows.map((x) => x.name)[0], 'حليب نصف دسم', 'Arabic names for Arabic text');
  mock.timers.tick(2000);
  const kept = S.meta('acOffCache', null);
  assert.ok(kept && kept.q && kept.q.lait && kept.q.lait.h.length === 2, 'a small local copy (never synced)');
  assert.ok(!S.snapshot().products.some((p) => /délice/i.test(p.name)), 'nothing written to the household');
}));

test('Catalogue search: one request at a time — a newer text aborts the older one, which then says nothing', () => withClock(async () => {
  const calls = fakeNet(), done = [];
  CS.request('huile', (res) => done.push(['huile', res.status]));
  mock.timers.tick(450);
  assert.equal(calls.length, 1);
  CS.request('huile olive', (res) => done.push(['huile olive', res.status]));
  await flush();
  assert.equal(calls[0].aborted, true, 'the stale request is aborted');
  mock.timers.tick(450);
  assert.equal(calls.length, 2);
  calls[1].ok({ hits: [] });
  await flush(); await flush();
  assert.deepEqual(done, [['huile olive', 'ok']]);
  // Typing more before the pause ends: only the last text is asked.
  CS.request('sucre', (res) => done.push(['sucre', res.status]));
  mock.timers.tick(200);
  CS.request('sucre roux', (res) => done.push(['sucre roux', res.status]));
  mock.timers.tick(450);
  assert.equal(calls.length, 3);
  assert.match(calls[2].url, /q=sucre%20roux/);
  CS.cancel();
  await flush();
  assert.equal(calls[2].aborted, true);
  assert.equal(CS.pending(), false);
}));

test('Catalogue search: silent offline; after a failure it pauses (longer after "too many requests")', () => withClock(async () => {
  const calls = fakeNet(), done = [];
  IMG.online = () => false;
  assert.equal(CS.request('farine', () => done.push('x')).status, 'offline');
  mock.timers.tick(5000);
  assert.deepEqual([calls.length, done.length], [0, 0]);
  IMG.online = () => true;
  CS.request('farine', (res) => done.push(res.status));
  mock.timers.tick(450);
  calls[0].fail();
  await flush(); await flush();
  assert.deepEqual(done, ['error']);
  assert.equal(CS.request('semoule', () => {}).status, 'paused', 'no request soon after a failure');
  mock.timers.tick(60000);
  assert.equal(CS.request('semoule', (res) => done.push(res.status)).status, 'pending');
  mock.timers.tick(450);
  calls[1].status(429);
  await flush(); await flush();
  mock.timers.tick(240000);
  assert.equal(CS.request('pois chiches', () => {}).status, 'paused', 'at least 5 minutes after "too many requests"');
  mock.timers.tick(60000);
  assert.equal(CS.request('pois chiches', () => {}).status, 'pending');
}));

test('Open Food Facts limit: at most 8 searches a minute on this phone, suggestions, photo finder and automatic photos together', () => withClock(async () => {
  const L = CS.limiter, calls = fakeNet();
  for (let i = 0; i < 5; i++) assert.equal(L.take('auto'), true);
  assert.equal(L.take('auto'), false, 'the automatic photo search: 5 at most');
  assert.equal(L.take('photo'), true);
  assert.equal(L.take('suggest'), true);
  assert.equal(L.take('photo'), true);
  assert.equal(L.used(), 8);
  assert.equal(L.take('photo'), false, '8 in total');
  assert.ok(L.waitMs('photo') > 0 && L.waitMs('photo') <= 60000);
  // A suggestion asked now is told so, without a request.
  const done = [];
  CS.request('harissa', (res) => done.push(res.status));
  mock.timers.tick(450);
  assert.deepEqual([done, calls.length], [['limited'], 0]);
  // The photo finder waits up to 10 s, then fails (its sheet says the search is not reachable now).
  let failed = null;
  IMG.search({ name: 'Harissa', brand: '' }, 'harissa').catch((e) => { failed = e; });
  mock.timers.tick(10100);
  await flush();
  assert.ok(failed && failed.limited, 'the photo finder gave up');
  assert.equal(calls.length, 0);
  // The automatic search waits for its turn and then asks.
  let found = null;
  IMG.search({ name: 'Harissa', brand: '' }, 'harissa', { background: true }).then((list) => { found = list; });
  mock.timers.tick(50000);
  await flush();
  assert.equal(calls.length, 1, 'once the minute is over');
  calls[0].ok({ hits: [] });
  await flush(); await flush();
  assert.deepEqual(found, []);
  // A minute later everything is free again.
  mock.timers.tick(61000);
  assert.equal(L.used(), 0);
  for (let i = 0; i < 6; i++) assert.equal(L.take('suggest'), true);
  assert.equal(L.take('suggest'), false, 'the suggestions: 6 at most, leaving room for the photo finder');
  assert.equal(L.take('photo'), true);
}));

test('Automatic photo search asks as background (it waits for the shared limit instead of failing)', () => quiet(async () => {
  await S.reset();
  A.bootstrap(null);
  const p = A.ensureProduct('Harissa Zzz').product;
  const saved = { search: IMG.search, online: IMG.online, auto: IMG.autoSuggest };
  const seen = [];
  IMG.autoSuggest = realAutoSuggest;
  IMG.online = () => true;
  IMG.search = (prod, text, opts) => { seen.push(opts); return Promise.resolve([]); };
  try {
    await IMG.autoSuggest(p);
    assert.deepEqual(seen, [{ background: true }]);
  } finally { IMG.search = saved.search; IMG.online = saved.online; IMG.autoSuggest = saved.auto; }
}));

test('Shop catalogues on this phone (TS.pricefeed): their rows with official prices and promotions; none without the module', () => {
  delete TS.pricefeed;
  assert.deepEqual(CS.catalogueRows('lait'), []);
  const asked = [];
  TS.pricefeed = { searchCatalogue: (q) => { asked.push(q); return [{ feed: 'aziza', retailer: 'aziza', sku: 'AZ-1', barcode: '', title: 'LAIT DEMI ECREME DELICE 1L', brand: 'Délice', sizeText: '1L',
    packQty: 1, packUnit: 'l', price: 1.39, promo: { kind: 'discount', text: '-10 %', expires: '2026-12-31' }, image: 'https://btoc.azizacdn.com/p.jpg', statusKind: 'official', statusLabel: 'Official price' }]; } };
  try {
    // (Judged on a fixed day: the promotion ends on 31 Dec 2026.)
    const rows = CS.catalogueRows('2 lait', 4, { now: new Date(2026, 11, 27, 10) });
    assert.deepEqual(asked, ['Lait'], 'the words, without the quantity');
    assert.deepEqual(rows.map((r) => [r.kind, r.name, r.brand, r.sizeLabel, r.price, r.priceLabel, r.unitPriceLabel, r.sellerId, r.statusKind, r.statusLabel, r.promo.label, r.image, r.sku]),
      [['catalogue', 'Lait demi ecreme', 'Délice', '1 L', 1.39, '1.390 DT', '1.390 DT/L', 'aziza', 'official', 'Official price', 'Promo −10% · until 31 Dec', 'https://btoc.azizacdn.com/p.jpg', 'AZ-1']]);
    assert.deepEqual([rows[0].promo.verdict, rows[0].promo.text], ['verified', '-10 %'], 'an official promotion of today; the published wording kept');
    TS.pricefeed.searchCatalogue = () => { throw new Error('cache not ready'); };
    assert.deepEqual(CS.catalogueRows('lait'), [], 'a failing module shows nothing, breaks nothing');
  } finally { delete TS.pricefeed; }
});

// ---------- review fixes (independent review of track A1) ----------
test('Shop catalogues: a promotion is shown only on the days it applies — upcoming, other weekdays, ended, card prices', () => {
  const SUN = new Date(2026, 11, 27, 10), FRI = new Date(2027, 0, 1, 10); // Sunday 27 Dec 2026, Friday 1 Jan 2027
  const base = { feed: 'aziza', retailer: 'aziza', barcode: '', brand: 'Délice', packQty: 1, packUnit: 'l', statusKind: 'official', statusLabel: 'Official price' };
  const items = [
    // An offer for Fridays only, inside its catalogue's dates (synthetic, shaped like the Aziza feed's items).
    Object.assign({}, base, { sku: 'D1', title: 'LAIT DELICE 1L', price: 1.2, regularPrice: 1.5, validFrom: '2026-12-25', validTo: '2027-01-08',
      promo: { kind: 'discount', refPrice: 1.5, validFrom: '2026-12-25', expires: '2027-01-08', days: [5], text: 'Aziza weekly catalogue · -20% · Friday only' } }),
    // Next week's catalogue (the price feed already says "not active yet").
    Object.assign({}, base, { sku: 'D2', title: 'LAIT VITALAIT 1L', brand: 'Vitalait', price: 1.1, validFrom: '2027-01-02', validTo: '2027-01-08', statusKind: 'upcoming', statusLabel: 'Not active yet · from 2 Jan',
      promo: { kind: 'discount', refPrice: 1.4, validFrom: '2027-01-02', expires: '2027-01-08' } }),
    // A promotion starting later on an item of the current catalogue.
    Object.assign({}, base, { sku: 'D3', title: 'LAIT JAOUDA 1L', brand: 'Jaouda', price: 1.0, validFrom: '2026-12-20', validTo: '2027-01-08',
      promo: { kind: 'discount', refPrice: 1.3, validFrom: '2027-01-02', expires: '2027-01-08' } }),
    // A promotion that ended.
    Object.assign({}, base, { sku: 'D4', title: 'LAIT CANDIA 1L', brand: 'Candia', price: 0.9, validFrom: '2026-12-01', validTo: '2027-01-08',
      promo: { kind: 'discount', refPrice: 1.3, validFrom: '2026-12-01', expires: '2026-12-05' } })
  ];
  TS.pricefeed = { searchCatalogue: () => items.map((x) => Object.assign({}, x)) };
  try {
    const sun = CS.catalogueRows('lait', 4, { now: SUN });
    const view = (r) => [r.sku, r.statusKind, r.statusLabel, r.promo ? r.promo.label : null];
    assert.deepEqual(sun.map(view), [
      ['D1', 'not-today', 'Fri only · not today', null],
      ['D2', 'upcoming', 'Not active yet · from 2 Jan', null],
      ['D3', 'upcoming', 'Not active yet · from 2 Jan', null],
      ['D4', 'historical', 'Old price · offer ended 5 Dec', null]
    ], 'never an active promotion outside its dates or days');
    const fri = CS.catalogueRows('lait', 4, { now: FRI })[0];
    assert.deepEqual([fri.statusKind, fri.promo.label, fri.promo.verdict], ['official', 'Fri only · Promo −20% · until 8 Jan', 'verified'], 'on its day');
    // A card price: its condition first, never a green chip (the household may not have the card).
    items.length = 0;
    items.push(Object.assign({}, base, { sku: 'C1', title: 'HUILE SAFIA 1L', brand: 'Safia', price: 4.2, validFrom: '2026-12-25', validTo: '2026-12-31',
      promo: { kind: 'conditional', condition: 'Aziza card', loyalty: 'Aziza card', validFrom: '2026-12-25', expires: '2026-12-31', text: 'Aziza card price' } }));
    const card = CS.catalogueRows('huile', 4, { now: SUN })[0];
    assert.deepEqual([card.promo.label, card.promo.verdict], ['Aziza card price · until 31 Dec', 'conditional']);
    // Malformed answers from the price module break nothing.
    TS.pricefeed.searchCatalogue = () => ({ not: 'a list' });
    assert.deepEqual(CS.catalogueRows('lait', 4, { now: SUN }), []);
  } finally { delete TS.pricefeed; }
});

test('Open Food Facts answers kept on this phone: a damaged copy is skipped, not shown and not fatal', () => {
  const rows = CS.toRows([null, 7, { n: 'Lait demi-écrémé', b: 'Délice', q: '1 L', c: '619' }, { n: 'Sans taille', q: 12 }, { a: '', n: '' }], 'lait');
  assert.deepEqual(rows.map((r) => [r.name, r.brand, r.sizeLabel, r.price, r.statusLabel]), [['Lait demi-écrémé', 'Délice', '1 L', null, 'No price yet'], ['Sans taille', '', '12', null, 'No price yet']]);
  assert.deepEqual(CS.toRows('not a list', 'lait'), []);
});

test('Dropdown: an official promotion of today is a green chip; a price check that could not run says so', () => quiet(async () => {
  const lait = await home();
  const pg = ui(), $ = pg.doc.getElementById;
  try {
    A.createList('Promo');
    const today = new Date(), iso = (d) => TS.util.isoDate(TS.util.addDays(today, d));
    TS.pricefeed = { searchCatalogue: () => [{ feed: 'aziza', retailer: 'aziza', sku: 'AZ-9', title: 'LAIT DEMI ECREME 1L', brand: 'Délice', packQty: 1, packUnit: 'l', price: 1.3,
      validFrom: iso(-2), validTo: iso(3), promo: { kind: 'discount', refPrice: 1.45, validFrom: iso(-2), expires: iso(3) }, statusKind: 'official', statusLabel: 'Official price' }] };
    await typeIn('lait');
    assert.match($('suggestBox').innerHTML, /<span class="chip green">Promo −10% · until [^<]+<\/span>/, 'green, as the design says for a verified promotion');
    TS.suggest.close();
    const res = { product: lait, item: { id: 'x', brandOverride: 'Délice' }, brand: 'Délice' };
    assert.equal(TS.suggest.checkedText({ shops: 0, promos: 0, best: null, failed: [{ feed: 'aziza', result: 'offline' }], blocked: ['monoprix'] }, res),
      'Prices for Lait (Délice) not checked — no connection', 'offline is not "no price"');
    assert.equal(TS.suggest.checkedText({ shops: 0, promos: 0, best: null, failed: [{ feed: 'aziza', result: 'error' }], blocked: [] }, res),
      'No online price found for Lait (Délice) — some shops could not be checked now, try again later');
    assert.equal(TS.suggest.checkedText({ shops: 1, promos: 0, best: { sellerId: 'aziza', price: 1.3 }, failed: [{ feed: 'mg', result: 'error' }], blocked: [] }, res),
      'Lait (Délice): 1 shop · best 1.300 DT at Aziza');
  } finally { delete TS.pricefeed; offPage(); }
}));

test('Dropdown: a highlighted "Add … as typed" stays highlighted when Open Food Facts rows arrive (Enter adds the text as typed)', () => quiet(async () => {
  await home();
  const pg = ui(), $ = pg.doc.getElementById;
  const saved = { fetch: globalThis.fetch, online: IMG.online };
  CS._reset();
  IMG.online = () => true;
  const asked = [];
  globalThis.fetch = (url) => { asked.push(String(url)); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(HITS) }); };
  try {
    const list = A.createList('Keys 2').id;
    await typeIn('zqwlait');
    const st = TS.suggest._state();
    assert.deepEqual([st.local.length, st.catalogue.length, st.offStatus], [0, 0, 'pending'], 'nothing local yet; Open Food Facts asked after the pause');
    fire('keydown', { key: 'ArrowDown', target: $('addInput') });
    assert.equal(st.hi, 0, '"Add … as typed" (the only row) highlighted');
    await sleep(560);
    await flush(); await flush(); await flush();
    assert.equal(asked.length, 1);
    assert.ok(st.off.length >= 1, 'the Open Food Facts rows arrived');
    assert.equal(st.hi, st.rows.length, 'still "Add … as typed", now under the new rows');
    fire('keydown', { key: 'Enter', target: $('addInput') });
    assert.deepEqual(A.itemsOf(list).map((i) => i.name), ['Zqwlait'], 'the text as typed, not the Open Food Facts row');
  } finally { globalThis.fetch = saved.fetch; IMG.online = saved.online; CS._reset(); offPage(); }
}));

test('Pick: a shop or Open Food Facts article the household already prices is that product, never a second one', () => quiet(async () => {
  const lait = await home();
  // A price the price module wrote for the household's milk, from a shop's catalogue (synthetic codes).
  S.put('prices', { productId: lait.id, sellerId: 'aziza', brand: 'Délice', variant: '', price: 1.39, packQty: 1, packUnit: 'l', source: 'official', date: TS.util.isoDate(new Date()),
    feed: 'aziza', sku: 'AZ-77', barcode: '6190000000017', createdAt: Date.now() });
  const before = S.all('products').length;
  const cat = A.addChosen(A.createList('cat').id, { kind: 'catalogue', productId: null, name: 'Lait demi ecreme', brand: 'Délice', packQty: 1, packUnit: 'l', feed: 'aziza', sku: 'AZ-77' }, { row: parse('lait') });
  assert.deepEqual([cat.product.id, cat.created, S.all('products').length], [lait.id, false, before], 'the household\'s milk');
  assert.deepEqual([cat.item.brandOverride, cat.item.packOverride, cat.item.pickedFrom], ['Délice', { qty: 1, unit: 'l' }, { feed: 'aziza', sku: 'AZ-77' }]);
  const off = A.addChosen(A.createList('off').id, Object.assign({}, offRow), { row: parse('lait') });
  assert.deepEqual([off.product.id, S.all('products').length], [lait.id, before], 'the same barcode: the same product');
  // Another article is still a new product.
  const other = A.addChosen(A.createList('other').id, { kind: 'catalogue', productId: null, name: 'Lait de chèvre', brand: 'Exemple', packQty: 1, packUnit: 'l', feed: 'aziza', sku: 'AZ-78' }, { row: parse('lait') });
  assert.deepEqual([other.created, S.all('products').length], [true, before + 1]);
}));
