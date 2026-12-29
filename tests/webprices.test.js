// Track W — prices saved from shop websites (js/app/webprices.js, A.addPagePrice, the feed code and labels for feed 'page'):
// what comes back from the shop browser is checked again (never trusted), websites map to the chains, saved prices are
// matched to the household's products with the chain's shop, and saving writes indicative website prices that the price
// feed never removes. Run with:  node --test tests/
// Self-contained: an in-memory phone storage and a fake phone app (TuniSmartNative). Every article, brand and website
// below is invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const copy = (o) => JSON.parse(JSON.stringify(o));
const mem = { docs: {} };
TS.db = {
  mode: () => 'indexeddb',
  open: () => Promise.resolve(),
  loadAll: () => Promise.resolve(Object.keys(mem.docs).map((k) => copy(mem.docs[k]))),
  writeBatch: (rows) => { rows.forEach((r) => { const k = r.c + ':' + r.id; if (r.doc === null) delete mem.docs[k]; else mem.docs[k] = { c: r.c, id: r.id, doc: copy(r.doc) }; }); return Promise.resolve(); },
  putBlob: () => Promise.resolve(), getBlob: () => Promise.resolve(null), deleteBlob: () => Promise.resolve(),
  clearAll: () => { mem.docs = {}; return Promise.resolve(); },
  persist: () => Promise.resolve(false)
};
globalThis.fetch = () => Promise.reject(new TypeError('no network in this test'));
['core/bridge.js', 'data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js', 'app/branches.js', 'app/webprices.js']
  .forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, pricefeed: PF, match: M, prices: P, webprices: W } = TS;

// ---------- the fake phone app ----------
const phoneApp = { opened: [], saves: [], answer: 'opened', takes: 0 };
function withApp() {
  globalThis.TuniSmartNative = {
    openShopBrowser: (url, title) => { phoneApp.opened.push({ url, title }); return phoneApp.answer; },
    takeBrowseSaves: () => { phoneApp.takes++; const s = phoneApp.saves; phoneApp.saves = []; return typeof s === 'string' ? s : JSON.stringify(s); }
  };
}
function withoutApp() { delete globalThis.TuniSmartNative; }
async function phone() {
  await S.reset();
  A.bootstrap(null);
  await S.flush();
  PF._reset();
  W._reset();
  phoneApp.opened = []; phoneApp.saves = []; phoneApp.answer = 'opened'; phoneApp.takes = 0;
  withApp();
}
let seq = 0;
function product(name, extra) {
  return S.put('products', Object.assign({ id: 'p_wp_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, createdAt: Date.now() }, extra || {}));
}
function item(name, price, extra) { return Object.assign({ name, price, currency: 'TND', oldPrice: null, size: '', brand: '', gtin: '', sku: '', image: '', url: '', method: 'jsonld' }, extra || {}); }
function save(host, items, extra) {
  return Object.assign({ savedAt: new Date().toISOString(), pageUrl: 'https://' + host + '/p/1', pageTitle: 'A page',
    result: { v: 1, url: 'https://' + host + '/p/1', host, title: 'A page', listing: items.length > 1, items } }, extra || {});
}

// ---------- checking what comes back ----------
test('W1: take() keeps only checked saves: prices above 0 and below 100000 in dinars, https addresses, clean capped texts', async () => {
  await phone();
  const long = 'x'.repeat(400);
  phoneApp.saves = [
    save('boutique.example.tn', [
      item('Huile d\u2019olive \u202eextra\u202c\u0007 vierge   1 L', 18.9, { oldPrice: 21.5, url: 'https://boutique.example.tn/huile', image: 'http://boutique.example.tn/i.jpg', method: 'evil', gtin: '61-1234-5678' }),
      item('Zero', 0), item('Huge', 100000), item('Negative', -2), item('Text price', 'abc'), item('In euros', 4.5, { currency: 'EUR' }),
      item('Old below', 3.2, { oldPrice: 3.2 }), item(long, 1.25, { url: 'javascript:alert(1)', size: long, brand: long }),
      item('', 2), { name: 'No price' }, null, 'junk'
    ]),
    save('vide.example.tn', [item('Nothing', 0)]),
    { savedAt: 'yesterday', pageUrl: 'http://insecure.example.tn/', result: { items: [item('Kept', 2.5, { currency: '' })], host: 'insecure.example.tn' } }
  ];
  const got = W.take();
  assert.equal(phoneApp.takes, 1);
  assert.equal(got.length, 2, 'the save with nothing usable is dropped');
  const a = got[0];
  assert.equal(a.host, 'boutique.example.tn');
  assert.equal(a.items.length, 3);
  const oil = a.items[0];
  assert.equal(oil.name, 'Huile d\u2019olive extra vierge 1 L', 'control and direction characters out, spaces collapsed');
  assert.equal(oil.price, 18.9);
  assert.equal(oil.oldPrice, 21.5);
  assert.equal(oil.image, '', 'an http picture is dropped');
  assert.equal(oil.url, 'https://boutique.example.tn/huile');
  assert.equal(oil.method, 'text', 'an unknown method is not kept');
  assert.equal(oil.gtin, '6112345678', 'digits only');
  assert.equal(a.items[1].name, 'Old below');
  assert.equal(a.items[1].oldPrice, null, 'an old price not above the price is dropped');
  const longOne = a.items[2];
  assert.equal(longOne.name.length, 160);
  assert.equal(longOne.size.length, 40);
  assert.equal(longOne.brand.length, 80);
  assert.equal(longOne.url, '', 'a javascript: address is dropped');
  const b = got[1];
  assert.equal(b.pageUrl, '', 'an http page address is dropped');
  assert.equal(b.host, 'insecure.example.tn');
  assert.ok(Date.parse(b.savedAt) > Date.now() - 60000, 'an unreadable time becomes now');
  assert.equal(b.items[0].currency, 'TND');
  assert.deepEqual(W.take(), [], 'the phone app forgets what it handed over');
});

test('W1b: take() — at most 30 saves (the latest) and 60 prices each; not JSON, not a list or no phone app: nothing', async () => {
  await phone();
  const many = [];
  for (let i = 0; i < 35; i++) many.push(save('s' + i + '.example.tn', [item('Article ' + i, 1 + i)]));
  const big = [];
  for (let k = 0; k < 75; k++) big.push(item('Article ' + k, 2 + k / 10));
  many.push(save('big.example.tn', big));
  phoneApp.saves = many;
  const got = W.take();
  assert.equal(got.length, 30);
  assert.equal(got[0].host, 's6.example.tn', 'the oldest saves go');
  assert.equal(got[29].items.length, 60);
  phoneApp.saves = '{"items":[]}';
  assert.deepEqual(W.take(), []);
  phoneApp.saves = 'not json at all';
  assert.deepEqual(W.take(), []);
  withoutApp();
  assert.equal(W.available(), false);
  assert.deepEqual(W.take(), []);
  globalThis.TuniSmartNative = { openShopBrowser: () => 'opened' };
  assert.equal(W.available(), false, 'both methods are needed');
  withApp();
  assert.equal(W.available(), true);
});

test('W2: chainOfHost — each shop website of SITES, its subdomains and the other domains of a chain; nothing for other websites', () => {
  const want = { monoprix: 'monoprix', carrefour: 'carrefour', geant: 'geant', mg: 'mg', aziza: 'aziza', benyaghlane: 'benyaghlane' };
  W.SITES.forEach((s) => { assert.equal(W.chainOfHost(new URL(s.url).hostname), want[s.id], s.url); assert.equal(W.chainOfHost(s.url), want[s.id], 'a whole address'); });
  assert.equal(W.SITES.length, 6);
  assert.deepEqual(W.SITES.map((s) => s.url), ['https://www.monoprix.tn/', 'https://www.carrefour.tn/', 'https://www.geantdrive.tn/', 'https://mg.tn/', 'https://www.aziza.tn/', 'https://benyaghlane.tn/']);
  assert.equal(W.chainOfHost('shop.monoprix.tn'), 'monoprix');
  assert.equal(W.chainOfHost('WWW.CARREFOUR.TN'), 'carrefour');
  assert.equal(W.chainOfHost('ben-yaghlane.com'), 'benyaghlane');
  assert.equal(W.chainOfHost('www.ben-yaghlane.com'), 'benyaghlane');
  assert.equal(W.chainOfHost('shop.benyaghlane.tn'), 'benyaghlane', 'the address benyaghlane.tn leads to');
  assert.equal(W.chainOfHost('benyaghlene.tn'), 'benyaghlane', 'the chain\'s other website (spelt with an e)');
  assert.equal(W.chainOfHost('geant.tn'), 'geant');
  assert.equal(W.chainOfHost('monoprix.com.tn'), 'monoprix');
  assert.equal(W.chainOfHost('magasin-general.example.tn'), null, 'only the part before the domain ending names a shop');
  assert.equal(W.chainOfHost('epicerie.example.tn'), null);
  assert.equal(W.chainOfHost('carrefour.tn.example.com'), null, 'a look-alike address is not the chain');
  assert.equal(W.chainOfHost('fakemonoprix.tn'), null);
  assert.equal(W.chainOfHost(''), null);
  assert.equal(W.siteLabel('www.ben-yaghlane.com'), 'Ben Yaghlane');
  assert.equal(W.siteLabel('shop.epicerie-fine.com.tn'), 'Epicerie Fine');
});

test('W3: review rows — matched to the household products, ticked when sure, the chain\'s shop chosen; unmatched rows unticked', async () => {
  await phone();
  const oil = product('Huile d\'olive', { packQty: 1, packUnit: 'l' });
  const coffee = product('Café moulu', { packQty: 250, packUnit: 'g' });
  phoneApp.saves = [
    save('www.monoprix.tn', [item('Huile d\'olive vierge extra 1 L', 18.9, { size: '1L', brand: 'Huilerie Test', oldPrice: 21.5 })]),
    save('www.geantdrive.tn', [item('Café moulu Cafetest 250 g', 7.45, { size: '250GR' }), item('Café moulu Cafetest 500 g', 13.9), item('Télévision 55 pouces', 1350)]),
    save('epicerie-test.tn', [item('Riz long grain', 3.2, { size: 'per kg' })])
  ];
  W.addPending(W.take());
  const rows = W.rows(W.pending());
  assert.equal(rows.length, 5);
  const [r0, r1, r2, r3, r4] = rows;
  assert.equal(r0.productId, oil.id);
  assert.ok(r0.sure && r0.tick, 'a sure match is ticked');
  assert.equal(r0.sellerId, 'monoprix', 'the chain\'s shop');
  assert.deepEqual([r0.pack.packQty, r0.pack.packUnit, r0.sizeKnown, r0.sizeText], [1, 'l', true, '1 L']);
  assert.equal(r0.oldPrice, 21.5);
  assert.equal(r1.productId, coffee.id);
  assert.equal(r1.sellerId, null, 'Géant is not one of the household\'s shops yet');
  assert.deepEqual(r1.newShop, { name: 'Géant', type: 'supermarket', chain: 'geant' });
  assert.equal(r1.sizeText, '250 g');
  assert.equal(r2.productId, coffee.id);
  assert.ok(r1.sure && r2.sure, 'both sizes are the product');
  assert.deepEqual([r1.tick, r2.tick], [true, false], 'on a page of several products, only the best row of a product is ticked');
  assert.equal(r3.productId, null);
  assert.equal(r3.tick, false, 'an unmatched row starts unticked');
  assert.equal(r4.productId, null);
  assert.deepEqual(r4.newShop, { name: 'Epicerie Test', type: 'online', chain: null }, 'a website of no chain: a shop named after it');
  assert.deepEqual([r4.pack.loose, r4.pack.packUnit], [true, 'kg'], '"per kg" is a loose price');
  // a shop named like the website is that shop
  A.addSeller({ name: 'Epicerie Test', type: 'online' });
  const again = W.rows(W.pending());
  assert.ok(again[4].sellerId && again[4].newShop === null);
});

test('W3b: a single price saved from a product\'s sheet goes to that product (ctx), even when another product matches better', async () => {
  await phone();
  const milk = product('Lait demi-écrémé', { packQty: 1, packUnit: 'l' });
  const other = product('Lait entier', { packQty: 1, packUnit: 'l' });
  assert.equal(W.open('https://www.aziza.tn/', { productId: milk.id }), 'opened');
  assert.deepEqual(phoneApp.opened, [{ url: 'https://www.aziza.tn/', title: 'Aziza' }]);
  assert.equal(W.context().productId, milk.id);
  phoneApp.saves = [save('www.aziza.tn', [item('Lait entier TestLait 1L', 1.35)])];
  const saves = W.take();
  W.addPending(saves);
  const rows = W.rows(W.pending());
  assert.equal(rows[0].productId, milk.id);
  assert.equal(rows[0].why, 'ctx');
  assert.equal(rows[0].tick, true);
  assert.ok(rows[0].alternatives.indexOf(other.id) !== -1, 'the matched product stays offered');
  // no context for a trip that was not opened
  phoneApp.answer = 'bad_url';
  assert.equal(W.open('https://www.aziza.tn/', { productId: milk.id }), 'bad_url');
  assert.equal(W.context(), null);
  assert.equal(W.open('http://www.aziza.tn/'), 'bad_url', 'https only, and the phone app is not asked');
  assert.equal(phoneApp.opened.length, 2);
  assert.deepEqual(W.address('www.example.tn/lait'), { url: 'https://www.example.tn/lait' });
  assert.ok(W.address('http://www.example.tn/').error);
  assert.ok(W.address('not a website').error);
  assert.ok(W.address('').error);
});

test('W4: saving writes indicative website prices (feed "page"), the chain\'s shop created when needed; the same price once a day; Undo', async () => {
  await phone();
  const oil = product('Huile d\'olive', { packQty: 1, packUnit: 'l' });
  const coffee = product('Café moulu', { packQty: 250, packUnit: 'g' });
  phoneApp.saves = [
    save('www.monoprix.tn', [item('Huile d\'olive vierge extra 1 L', 18.9, { size: '1L', brand: 'Huilerie Test', oldPrice: 21.5, url: 'https://www.monoprix.tn/huile-olive' })]),
    save('www.geantdrive.tn', [item('Café moulu Cafetest 250 g', 7.45, { size: '250GR' })])
  ];
  const saves = W.addPending(W.take());
  const rows = W.rows(saves);
  const res = W.save(rows.map((r) => ({ key: r.key, productId: r.productId, sellerId: r.sellerId || '', size: r.sizeText })), saves);
  assert.equal(res.saved, 2);
  assert.deepEqual(res.sellers, ['geant']);
  const geant = S.get('sellers', 'geant');
  assert.equal(geant.name, 'Géant');
  assert.equal(geant.type, 'supermarket');
  const recs = res.records.map((id) => S.get('prices', id));
  const r = recs[0];
  assert.equal(r.productId, oil.id);
  assert.equal(r.sellerId, 'monoprix');
  assert.equal(r.source, 'online');
  assert.equal(r.feed, 'page');
  assert.equal(r.indicative, true);
  assert.equal(r.url, 'https://www.monoprix.tn/huile-olive');
  assert.equal(r.title, 'Huile d\'olive vierge extra 1 L');
  assert.equal(r.date, TS.util.isoDate(new Date()));
  assert.ok(Math.abs(Date.parse(r.checkedAt) - Date.now()) < 60000);
  assert.deepEqual([r.packQty, r.packUnit, r.loose], [1, 'l', false]);
  assert.deepEqual(r.promo, { kind: 'discount', refPrice: 21.5 }, 'the page\'s "was" price is a discount claim');
  assert.equal(r.brand, 'Huilerie Test');
  assert.equal(S.get('products', oil.id).brand, undefined, 'a page price never gives the product a brand');
  assert.equal(recs[1].sellerId, 'geant');
  assert.deepEqual([recs[1].packQty, recs[1].packUnit], [250, 'g']);
  assert.equal(recs[1].promo, null);
  assert.deepEqual(W.pending(), [], 'the saves reviewed are gone');
  // the same page saved again today: not written twice
  const again = W.save(rows.map((x) => ({ key: x.key, productId: x.productId, sellerId: x.sellerId || 'geant', size: x.sizeText })), saves);
  assert.equal(again.saved, 0);
  assert.equal(again.skipped, 2);
  // Undo: the prices and the shop created for them go, the saves wait again
  W.undo(res);
  assert.equal(S.get('prices', res.records[0]), null);
  assert.equal(S.get('sellers', 'geant'), null);
  assert.ok(S.get('sellers', 'monoprix'), 'a shop that was there stays');
  assert.equal(W.pendingCount(), 2);
  assert.equal(coffee.id.length > 0, true);
});

test('W5: A.addPagePrice — a product and a price are needed; https only; a "was" price only above the price', async () => {
  await phone();
  const rice = product('Riz', { packQty: 1, packUnit: 'kg' });
  assert.equal(A.addPagePrice('nope', { sellerId: 'mg', price: 2 }), null);
  assert.equal(A.addPagePrice(rice.id, { sellerId: 'mg', price: 0 }), null);
  const a = A.addPagePrice(rice.id, { sellerId: 'mg', price: 2.4, oldPrice: 2.4, url: 'http://mg.tn/riz', title: 'Riz', packQty: 1, packUnit: 'kg' });
  assert.equal(a.record.promo, null);
  assert.equal(a.record.url, '');
  assert.equal(a.verdict, null);
  const b = A.addPagePrice(rice.id, { sellerId: 'mg', price: 2.1, oldPrice: 2.6, url: 'https://mg.tn/riz', title: 'Riz', loose: true, packQty: 1, packUnit: 'kg' });
  assert.equal(b.record.promo.kind, 'discount');
  assert.ok(b.verdict, 'a promotion gets the honest verdict, as with addPrice');
  assert.equal(b.record.loose, true);
});

test('W6: the price feed never removes or rewrites a page price; its label says "Website price · indicative · checked …" and the website', async () => {
  await phone();
  const oil = product('Huile d\'olive', { packQty: 1, packUnit: 'l' });
  const rec = A.addPagePrice(oil.id, { sellerId: 'monoprix', price: 18.9, url: 'https://www.monoprix.tn/huile', title: 'Huile d\'olive vierge extra 1 L', packQty: 1, packUnit: 'l' }).record;
  const realSure = M.sure, realVersion = M.VERSION;
  M.sure = () => false; M.VERSION = realVersion + 1;
  let removed;
  try { removed = await PF.recheck({ now: Date.now() }); } finally { M.sure = realSure; M.VERSION = realVersion; }
  assert.equal(removed, 0);
  assert.ok(S.get('prices', rec.id), 'still there after the re-check of automatic matches');
  const now = new Date();
  const st = P.status(S.get('prices', rec.id), now, 'pantry');
  assert.equal(st.kind, 'online');
  assert.equal(st.current, false, 'never current');
  assert.match(st.label, /^Website price · indicative · checked .+ · monoprix\.tn$/);
  const old = P.status(Object.assign({}, rec, { checkedAt: new Date(now.getTime() - 90 * 86400000).toISOString(), date: TS.util.isoDate(new Date(now.getTime() - 90 * 86400000)) }), now, 'pantry');
  assert.match(old.label, /^Old price · checked .+ · monoprix\.tn$/);
  assert.equal(P.sourceName(rec), 'monoprix.tn');
  assert.equal(P.isFeedSource(rec.source), true, 'the price form treats it as read online');
  // a price read by a connector keeps its label (no website added)
  const feedRec = Object.assign({}, rec, { feed: 'mg', url: 'https://mg.tn/x' });
  assert.doesNotMatch(P.status(feedRec, now, 'pantry').label, /mg\.tn/);
});

// ---------- review fixes (28/12): S6, S7, S13 ----------
test('S7: a sure match to another product is not replaced by the product the browser was opened from; it stays, unticked, with a hint', async () => {
  await phone();
  const oil = product('Huile d\u2019olive extra vierge', { packQty: 1, packUnit: 'l' });
  const sugar = product('Sucre en poudre', { packQty: 1, packUnit: 'kg' });
  assert.equal(W.open('https://www.aziza.tn/', { productId: sugar.id }), 'opened');
  phoneApp.saves = [save('www.aziza.tn', [item('Huile d\u2019olive extra vierge 1 L', 18.9)])];
  W.addPending(W.take());
  const r = W.rows(W.pending())[0];
  assert.equal(r.productId, oil.id, 'the sure match stays');
  assert.equal(r.why, 'other');
  assert.equal(r.tick, false, 'not ticked: the person chooses');
  assert.equal(r.openedFrom, 'Sucre en poudre');
  assert.ok(r.alternatives.indexOf(sugar.id) === 0, 'the product it was opened from is offered first');
  // a page that matches nothing: the product it was opened from is used, as before
  phoneApp.saves = [save('www.aziza.tn', [item('Article inconnu XYZ', 3.1)])];
  W._reset(); W.open('https://www.aziza.tn/', { productId: sugar.id });
  W.addPending(W.take());
  const r2 = W.rows(W.pending())[0];
  assert.deepEqual([r2.productId, r2.why, r2.tick], [sugar.id, 'ctx', true]);
});

test('S6: a size shown as a guess (not on the page) and left alone follows the product chosen in the review', async () => {
  await phone();
  const milk = product('Lait demi-\u00e9cr\u00e9m\u00e9', { packQty: 1, packUnit: 'l' });
  const rice = product('Riz long', { packQty: 1, packUnit: 'kg' });
  phoneApp.saves = [save('www.aziza.tn', [item('Lait demi-\u00e9cr\u00e9m\u00e9 Test', 1.35)])];
  W.addPending(W.take());
  const saves = W.pending(), r = W.rows(saves)[0];
  assert.equal(r.productId, milk.id);
  assert.equal(r.sizeKnown, false);
  assert.equal(r.sizeText, '1 L');
  // the person changes the product to the rice and does not touch the size field: the rice's own pack is used
  const sid = r.sellerId;
  const res = W.save([{ key: r.key, productId: rice.id, sellerId: sid, size: r.sizeText }], saves);
  assert.equal(res.saved, 1);
  const rec = S.get('prices', res.records[0]);
  assert.deepEqual([rec.productId, rec.packQty, rec.packUnit], [rice.id, 1, 'kg']);
  assert.ok(sid);
  // a size the person typed is kept (the first price is undone: the same price is not written twice a day)
  W.undo(res);
  const res2 = W.save([{ key: r.key, productId: rice.id, sellerId: sid, size: '5 kg' }], saves);
  const rec2 = S.get('prices', res2.records[0]);
  assert.deepEqual([rec2.packQty, rec2.packUnit], [5, 'kg']);
});

test('S13: Save keeps the prices the review did not show waiting; Undo brings back only the reviewed ones', async () => {
  await phone();
  const milk = product('Lait demi-\u00e9cr\u00e9m\u00e9', { packQty: 1, packUnit: 'l' });
  phoneApp.saves = [
    save('www.aziza.tn', [item('Lait demi-\u00e9cr\u00e9m\u00e9 A', 1.35), item('Lait demi-\u00e9cr\u00e9m\u00e9 B', 1.4), item('Lait demi-\u00e9cr\u00e9m\u00e9 C', 1.5)])
  ];
  W.addPending(W.take());
  const saves = W.pending(), rows = W.rows(saves);
  assert.equal(rows.length, 3);
  const shown = [rows[0].key];
  const res = W.save([{ key: rows[0].key, productId: milk.id, sellerId: rows[0].sellerId, size: '' }], saves, shown);
  assert.equal(res.saved, 1);
  assert.equal(W.pendingCount(), 2, 'the two prices that were not shown are still waiting');
  assert.deepEqual(W.pending()[0].items.map((i) => i.name), ['Lait demi-\u00e9cr\u00e9m\u00e9 B', 'Lait demi-\u00e9cr\u00e9m\u00e9 C']);
  assert.equal(res.pending[0].items.length, 1, 'Undo puts back the reviewed price only');
  W.undo(res);
  assert.equal(W.pendingCount(), 3);
  // without the list of shown rows: everything is cleared, as before
  const next = W.rows(W.pending())[0], again = W.save([{ key: next.key, productId: milk.id, sellerId: next.sellerId, size: '' }]);
  assert.equal(again.pending.length, 2);
  assert.equal(W.pendingCount(), 0);
});

// ---------- (29/12) flyer pages read from their picture ----------
const { build: buildOcr } = require('./fixtures/ocr/build.js');
const { FLYERS } = require('./fixtures/ocr/flyers.js');
/** What the shop browser saves when a page's data has no price: the text read on the screen (BrowseSaves.pictureEntry). */
function pictureSave(pageUrl, spec) {
  const body = buildOcr(spec);
  return { savedAt: new Date().toISOString(), pageUrl, pageTitle: 'Flyer', picture: { w: body.w, h: body.h, lines: body.lines.map((l) => ({ text: l.text, k: l.k, b: l.b, p: l.p })) } };
}

test('FL1: a flyer page read in the shop browser comes back as promotions to review, at the shop named on it, prices to check', async () => {
  await phone();
  const oil = product('Huile de tournesol', { packQty: 1, packUnit: 'l' });
  assert.equal(W.open('https://view.publitas.com/carrefour-tunisie/flyer/page/2', { site: 'carrefour', validFrom: '2026-12-24', validTo: '2027-01-05' }), 'opened');
  phoneApp.saves = [pictureSave('https://view.publitas.com/carrefour-tunisie/flyer/page/2', FLYERS['grid-six'].spec)];
  const saves = W.take();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].picture, true);
  assert.equal(saves[0].items.length, 6);
  assert.ok(saves[0].items.every((i) => i.method === 'photo'));
  assert.equal(saves[0].chain, 'carrefour', 'the chain printed on the page');
  assert.deepEqual(saves[0].ctx && saves[0].ctx.site, 'carrefour');
  W.addPending(saves);
  const rows = W.rows(W.pending());
  const r = rows.filter((x) => x.productId === oil.id)[0];
  assert.ok(r, rows.map((x) => x.name + ':' + x.productId).join(' | '));
  assert.deepEqual([r.picture, r.sellerId || (r.newShop && r.newShop.chain), r.price, r.oldPrice], [true, 'carrefour', 4.95, 6.6]);
  assert.ok(r.validTo, 'the flyer\'s dates go with it');
  // the person corrects the price read (4.950 → 4.590) and saves
  const res = W.save([{ key: r.key, productId: oil.id, sellerId: r.sellerId || '', size: r.sizeText, price: '4,590', oldPrice: '6.600' }], W.pending());
  assert.equal(res.saved, 1);
  const rec = S.get('prices', res.records[0]);
  assert.deepEqual([rec.price, rec.sellerId, rec.source, rec.feed, rec.indicative], [4.59, 'carrefour', 'online', 'page', true]);
  assert.deepEqual([rec.promo.kind, rec.promo.refPrice, rec.promo.expires], ['discount', 6.6, rec.validTo]);
  assert.match(rec.note, /^Read from a flyer page/);
  // a price emptied in the review is not saved
  W.addPending(saves);
  const r2 = W.rows(W.pending()).filter((x) => x.productId === oil.id)[0];
  const res2 = W.save([{ key: r2.key, productId: oil.id, sellerId: r2.sellerId || '', size: '', price: '' }], W.pending());
  assert.equal(res2.saved, 0);
});

test('FL2: a flyer photo (TS.scan) waits for review the same way; its dates and conditions are kept; a picture with no price is said', async () => {
  await phone();
  const n = W.addPictureSave({ items: [{ name: 'Lait demi-écrémé Exemple 1L', price: 1.29, oldPrice: 1.45, condition: 'avec la carte fidélité' }, { name: 'Tomates', price: 1.2, loose: true }, { name: '', price: 3 }],
    validFrom: '2026-12-24', validTo: '2027-01-05', shop: { chain: 'aziza' } });
  assert.equal(n, 2, 'a line without a name is not kept');
  const saves = W.pending();
  assert.deepEqual([saves[0].picture, saves[0].chain, saves[0].validFrom, saves[0].validTo, saves[0].host], [true, 'aziza', '2026-12-24', '2027-01-05', '']);
  assert.deepEqual(saves[0].items.map((i) => [i.method, i.note, i.loose, i.size]), [['photo', 'avec la carte fidélité', false, ''], ['photo', '', true, 'per kg']]);
  const rows = W.rows(saves);
  assert.ok(rows.every((x) => x.picture && x.validTo === '2027-01-05' && (x.sellerId === 'aziza' || (x.newShop && x.newShop.chain === 'aziza'))));
  assert.equal(W.addPictureSave({ items: [] }), 0);
  assert.equal(W.addPictureSave(null), 0);
  // the shop browser read a screen where no price could be found: nothing waits, and it is counted for the message
  phoneApp.saves = [{ savedAt: new Date().toISOString(), pageUrl: 'https://www.geant.tn/', pageTitle: 'x', picture: { w: 800, h: 600, lines: [{ text: 'BIENVENUE', k: 0, b: [10, 10, 200, 40], p: null }] } }];
  assert.deepEqual(W.take(), []);
  assert.equal(W.emptyPictures(), 1);
});
