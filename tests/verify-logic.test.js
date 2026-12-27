// V1 — independent check of the logic fixes made after milestone 2 (A1, A2, B3): a pick of an article already stored as
// an automatic match is protected from the re-check like any pick; the re-check removes none of the obvious true matches;
// the automatic branch survives a backup and an older copy; the "ways" card always carries the plan above with the Plan's
// numbers. Run with:  node --test tests/
// Self-contained like tests/fix-match.test.js: an in-memory phone storage and a fake network. Every article, brand, code
// and shop below is invented (design D12).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

// App timers (batched writes) must not keep this test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
const copy = (o) => JSON.parse(JSON.stringify(o));

// ---------- phone storage ----------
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

// ---------- network (fetch only: Aziza is read with fetch) ----------
const clock = { t: 0 };
const net = { calls: [], handler: null };
function reply(status, body) { return { status, body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json' } }; }
globalThis.fetch = function (url, init) {
  init = init || {};
  const call = { url: String(url), method: init.method || 'GET', t: clock.t };
  net.calls.push(call);
  const r = net.handler ? net.handler(call) : null;
  if (!r) return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, url: call.url, headers: { get: (k) => r.headers[k] || null }, text: () => Promise.resolve(r.body) });
};

['data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js',
  'app/feeds/aziza.js', 'app/feeds/mg.js', 'app/feeds/carrefour.js', 'app/feeds/openprices.js'].forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, pricefeed: PF, net: NET, feeds: FEEDS, match: M, trip: T, engine: E, scenarios: SC } = TS;

// ---------- this week's Aziza catalogue (invented articles) ----------
const WEEK = '2026-12-23', WEEK_END = '2026-12-29';
const NOW = new Date(2026, 11, 26, 10, 0, 0).getTime(); // Saturday 26 December 2026, 10:00
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FOOD = ['515', 'ALIMENTAIRE'];
let n = 0;
function article(name, marque, plus, price, shelf) {
  n++;
  return { id: n, name, sku: String(92000000 + n), marque, price, old_price: null, decrochage: null, plus, images: '', category_ids: shelf[0],
    category_name: shelf[1], oc_debut: WEEK + ' 00:00:00', oc_fin: WEEK_END + ' 00:00:00', promo: '', type: 'simple', khallili: 0 };
}
const SUNFLOWER = article('Huile de tournesol', 'SOLARIA', '1L', 6.2, FOOD);
const WEEK_ITEMS = { food: [SUNFLOWER], hygiene: [], nonfood: [] };
const G = {};
FEEDS.aziza.GROUPS.forEach((g) => { G[g.ids] = g.id; });
const CATALOGUES = { items: [{ id: 7101, name: 'Catalogue de la semaine', oc_debut: WEEK + ' 00:00:00', oc_fin: WEEK_END + ' 23:59:59', category_ids: '695' }] };
function aziza(call) {
  const u = call.url;
  let m;
  if (u.indexOf('https://btoc.azizacdn.com/backend/public/api/aziza/getProducts?category_ids=695&no_cache=') === 0) {
    return reply(200, require('fs').readFileSync(path.join(__dirname, 'fixtures', 'feeds', 'aziza-catalogues.json'), 'utf8'));
  }
  if ((m = /getProducts\?oc_debut=(\d{4}-\d{2}-\d{2})&oc_fin=(\d{4}-\d{2}-\d{2})&category_ids=([\d,]+)&offset=0$/.exec(u))) {
    const items = m[1] === WEEK && m[2] === WEEK_END ? WEEK_ITEMS[G[m[3]]] || [] : [];
    return reply(200, { items, paging: { current_page: 1, per_page: 17175, total: items.length, last_page: 1 } });
  }
  if ((m = /getProducts\/(\d+)$/.exec(u))) return reply(200, { status: 'success', items: { sku: m[1], ean: '' } });
  return null;
}
void CATALOGUES;

// ---------- helpers ----------
async function phone(handler) {
  await S.reset();
  A.bootstrap(null);
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  await S.flush();
  PF._reset();
  clock.t = NOW;
  NET._reset({ now: () => clock.t, sleep: (ms) => { clock.t += ms; return Promise.resolve(); } });
  net.calls = [];
  net.handler = handler || aziza;
  S.hooks.onLocalChange = null;
}
let seq = 0;
function product(name, extra, onList) {
  const p = S.put('products', Object.assign({ id: 'p_ver_' + (++seq), name, category: TS.catalog.classify(name).category, aliases: [], pref: {}, createdAt: Date.now() }, extra || {}));
  if (onList !== false) S.put('listItems', { listId: 'list_home', productId: p.id, name, qty: 1, unit: 'unit', done: false, createdAt: Date.now() });
  return p;
}
function only(...feeds) { ['aziza', 'mg', 'carrefour', 'openprices'].forEach((f) => PF.setEnabled(f, feeds.indexOf(f) !== -1)); }
/** A.addChosen without the price check it starts (that one runs on the real clock): the test runs its own. */
function addChosen(choice) {
  const real = PF.checkProduct;
  PF.checkProduct = () => Promise.resolve(null);
  try { return A.addChosen('list_home', choice); } finally { PF.checkProduct = real; }
}
/** A record as the connectors write it (pricefeed.js recordFor). */
function stored(id, productId, title, extra) {
  return S.put('prices', Object.assign({
    id, productId, sellerId: 'aziza', brand: '', variant: title, price: 4.5, packQty: 1, packUnit: 'pack', loose: false, date: '2026-12-26',
    source: 'official', feed: 'aziza', retailer: 'aziza', title, url: '', checkedAt: new Date(NOW - HOUR).toISOString(), sku: id.toUpperCase(),
    promo: null, quality: null, ingredients: '', note: '', by: 'me', createdAt: NOW - HOUR
  }, extra || {}));
}
/** A later matcher (another TS.match.VERSION) that doubts every article: what the re-check then keeps is only what it
    must never remove — the household's own, edited and picked records. */
async function recheckWithDoubtingMatcher(now) {
  const realSure = M.sure, realVersion = M.VERSION;
  M.sure = () => false;
  M.VERSION = realVersion + 1;
  try { return await PF.recheck({ now }); } finally { M.sure = realSure; M.VERSION = realVersion; }
}

// ---------- A2: a pick is protected, also when the article was stored before as an automatic match ----------
test('V1 A2: picking an article already stored as an automatic match of the product marks that record as picked — the re-check never removes it', async () => {
  await phone();
  only('aziza');
  const oil = product('Huile');
  // the quiet check matches this week's sunflower oil to the household's "Huile" on its own (an automatic record)
  await PF.checkProduct(oil.id, { reason: 'added', now: NOW });
  const recs = () => S.all('prices').filter((r) => r.productId === oil.id && r.sku === SUNFLOWER.sku);
  assert.equal(recs().length, 1);
  assert.ok(!recs()[0].picked, 'written automatically: not a pick');
  // later the household picks that very article in Add Items: it joins the household's "Huile" (a sure match)…
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  const res = addChosen({ kind: 'catalogue', productId: null, name: 'Huile de tournesol', brand: 'SOLARIA', packQty: 1, packUnit: 'l', feed: 'aziza', sku: SUNFLOWER.sku });
  assert.equal(res.product.id, oil.id);
  // …and the price check of the pick (a few minutes later) finds the same record (same id): it is now a pick
  await PF.checkProduct(oil.id, { reason: 'picked', pick: { feed: 'aziza', sku: SUNFLOWER.sku }, now: NOW + 5 * MIN });
  assert.equal(recs().length, 1, 'one record for the article, as before');
  assert.equal(recs()[0].picked, true, 'the record of the article the household picked is marked as picked');
  // once the item has left the list (bought, list cleared), a later matcher version that doubts the article keeps it
  S.all('listItems').slice().forEach((it) => S.remove('listItems', it.id));
  assert.equal(await recheckWithDoubtingMatcher(NOW + DAY), 0);
  assert.equal(recs().length, 1, 'a price the household picked is never removed by the re-check');
});

test('V1 A2: the re-check keeps every obvious true match the connectors wrote — whatever the day and the matcher version mark', async () => {
  await phone();
  only();
  // what the household calls its products (French, English, Arabic, with a usual size, a brand, an alias)
  const oil = product('Huile'), sugar = product('Sucre', { packQty: 1, packUnit: 'kg' }), milk = product('Lait demi-écrémé');
  const water = product('Water'), coffee = product('قهوة'), pasta = product('Pâtes', { brand: 'SPIGOLA' }), cream = product('Crème');
  const tuna = product('Thon', { aliases: ['Tuna'] }), salt = product('Sel');
  const right = [
    ['r1', oil.id, 'Huile de tournesol', { brand: 'SOLARIA', packQty: 1, packUnit: 'l' }],
    ['r2', oil.id, 'Huile végétale', { brand: 'OLEAVITA', packQty: 5, packUnit: 'l', feed: 'mg', retailer: 'mg', sellerId: 'mg', source: 'online', indicative: true }],
    ['r3', sugar.id, 'Sucre blanc', { brand: 'DOUCEA', packQty: 1, packUnit: 'kg' }],
    ['r4', milk.id, 'Lait demi écrémé UHT', { brand: 'LACTOVA', packQty: 1, packUnit: 'l' }],
    ['r5', water.id, 'Eau minérale naturelle', { brand: 'SAFIRA', packQty: 1.5, packUnit: 'l' }],
    ['r6', coffee.id, 'Café moulu', { brand: 'TORRADA', packQty: 250, packUnit: 'g' }],
    ['r7', pasta.id, 'Pâtes spaghetti', { brand: 'SPIGOLA', packQty: 500, packUnit: 'g' }],
    ['r8', cream.id, 'Crème fraîche épaisse', { brand: 'LACTA', packQty: 20, packUnit: 'cl' }],
    ['r9', tuna.id, "Thon entier à l'huile d'olive", { brand: 'MARINO', packQty: 160, packUnit: 'g' }],
    ['r10', salt.id, 'Sel fin iodé', { brand: 'SALINA', packQty: 1, packUnit: 'kg' }],
    // an Open Prices price found by the barcode of a kept article stays with it
    ['r11', oil.id, 'Huile de tournesol', { feed: 'openprices', source: 'community', barcode: '6199990000017', sku: '6199990000017' }]
  ];
  right.forEach(([id, pid, title, extra]) => stored(id, pid, title, extra));
  S.patch('prices', 'r1', { barcode: '6199990000017' });
  S.setMeta('feedRecheck', { v: String(M.VERSION - 1), day: '2026-12-01' }); // an older matcher's mark: the re-check runs
  assert.equal(await PF.recheck({ now: NOW }), 0);
  right.forEach(([id]) => assert.ok(S.get('prices', id), id + ' stays'));
  assert.equal(await PF.recheck({ now: NOW + DAY }), 0, 'the next day too');
});

// ---------- B3: the automatic branch in its own field, through a backup and with an older copy ----------
test('V1 B3: a backup keeps the household\'s branch and the automatic one apart; a branch stored the old way still works until autoBranch is set', async () => {
  await phone();
  const P = (lat, lng, extra) => Object.assign({ lat, lng, source: 'osm' }, extra);
  S.patch('sellers', 'carrefour', { branch: P(35.01, 9.0, { id: 'osm_c1', name: 'Carrefour Picked', auto: false, source: 'user' }), autoBranch: P(35.002, 9.0, { id: 'osm_c2', name: 'Carrefour Nearest', auto: true }) });
  S.patch('sellers', 'aziza', { autoBranch: P(35.003, 9.001, { id: 'osm_a1', name: 'Aziza Nearest', auto: true }) });
  // written by milestone 2 (the other phone, or an older backup): an automatic branch in `branch`, no autoBranch
  S.patch('sellers', 'mg', { branch: P(35.004, 9.002, { id: 'osm_m1', name: 'MG Nearest (old way)', auto: true }) });
  S.patch('sellers', 'monoprix', { branch: P(35.005, 9.003, { id: 'osm_p1', name: 'Monoprix Nearest (old way)', auto: true }), autoBranch: null });
  const ids = () => ['carrefour', 'aziza', 'mg', 'monoprix'].map((id) => { const b = T.branchOf(S.get('sellers', id)); return b ? b.id : null; });
  assert.deepEqual(ids(), ['osm_c1', 'osm_a1', 'osm_m1', null], 'the pick wins; an old-way automatic branch is used until autoBranch says otherwise');
  const backup = copy(await A.exportBackup({ photos: false }));
  await A.importBackup(copy(backup), { replace: true });
  assert.deepEqual(ids(), ['osm_c1', 'osm_a1', 'osm_m1', null], 'the same after a restore (Replace)');
  assert.equal(S.get('sellers', 'carrefour').autoBranch.id, 'osm_c2');
  await A.importBackup(copy(backup), {});
  assert.deepEqual(ids(), ['osm_c1', 'osm_a1', 'osm_m1', null], 'and after a merge');
  assert.equal(T.pointOf(S.get('sellers', 'carrefour')).auto, false);
  assert.equal(T.pointOf(S.get('sellers', 'aziza')).auto, true);
});

// ---------- A1: the plan above is always one of the ways, with the Plan's own numbers ----------
test('V1 A1: on varied baskets the plan above is one way, with the Plan\'s shops and goods; one way is best; an advice that nets less names the plan, and never a loss', () => {
  const NOWD = new Date(2026, 11, 26);
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const PRESETS = { car: { mode: 'car', costPerKm: 0.25, perStopCost: 0.5 }, walk: { mode: 'walk', costPerKm: 0, perStopCost: 0 }, taxi: { mode: 'taxi', costPerKm: 0.9, perStopCost: 1 } };
  let compared = 0, explained = 0;
  for (let k = 0; k < 120; k++) {
    let rid = 0;
    const SHOPS = ['carrefour', 'aziza', 'mg', 'attar', 'monoprix'];
    const sellers = SHOPS.map((id, i) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1), type: id === 'attar' ? 'souk' : 'supermarket', distanceKm: i === 0 ? 1 : U2(0.5 + rnd() * 4), zone: '' }));
    const nItems = 2 + Math.floor(rnd() * 7), products = [], prices = [], items = [];
    for (let i = 0; i < nItems; i++) {
      const id = 'v' + i;
      products.push({ id, name: 'Produit ' + i, category: 'pantry' });
      items.push({ id: 'i' + i, listId: 'L', productId: id, name: 'Produit ' + i, qty: 1 + Math.floor(rnd() * 2), unit: 'unit' });
      SHOPS.forEach((sid) => {
        if (rnd() < (sid === 'carrefour' ? 0.85 : 0.5)) {
          const base = 3 + Math.floor(rnd() * 12);
          const r = { id: 'r' + (++rid), productId: id, sellerId: sid, brand: '', price: base, packQty: 1, packUnit: 'unit', date: '2026-12-' + (15 + Math.floor(rnd() * 10)),
            source: pick(['verified', 'verified', 'receipt', 'estimate', 'official']), createdAt: rid };
          if (rnd() < 0.25) r.promo = { kind: 'discount', refPrice: base + 2, expires: '2026-12-31' };
          prices.push(r);
        }
      });
    }
    const transport = Object.assign({ maxStops: pick([2, 3, 4]), minExtraStopSaving: pick([0.5, 1, 3]), thresholdSetAt: '2026-12-01' }, PRESETS[pick(['car', 'car', 'walk', 'taxi'])]);
    const s = { household: { budget: { monthly: 750 }, adults: 2, transport, convenientSellerId: 'carrefour' }, sellers, products, prices, listItems: items,
      lists: [{ id: 'L', name: 'List' }], inventory: [], purchases: [], events: [], recipes: [] };
    const plan = E.planList(s, 'L', { now: NOWD });
    const list = SC.compare(s, 'L', plan, { now: NOWD });
    if (!list.length) continue;
    compared++;
    const tag = 'basket ' + k + ': ';
    assert.equal(list.filter((x) => x.best).length, 1, tag + 'one best way');
    const stops = plan.stops.filter((st) => st.lines.length).map((st) => st.sellerId).sort().join('|');
    const mine = list.filter((x) => x.plan);
    assert.equal(mine.length, 1, tag + 'the plan above is one way, once');
    assert.equal(mine[0].sellerIds.slice().sort().join('|'), stops, tag + 'with the Plan\'s shops');
    if (!mine[0].unknown) assert.ok(Math.abs(mine[0].total - (plan.goods + (plan.estimatedGoods || 0))) < 0.01, tag + 'and the Plan\'s goods');
    const best = list.filter((x) => x.best)[0];
    assert.ok(best.key === 'usual' || best.net > 0, tag + 'never advised at a loss after travel: ' + list.reason);
    if (best !== mine[0] && best.net < mine[0].net - 0.005) {
      explained++;
      assert.ok(list.reason.indexOf('(the plan above)') !== -1, tag + 'the plan above, which nets more, is named with why: ' + list.reason);
    }
  }
  assert.ok(compared > 80 && explained > 0, 'enough baskets compared (' + compared + ') and some advice below the plan explained (' + explained + ')');
  function U2(x) { return Math.round(x * 100) / 100; }
});
