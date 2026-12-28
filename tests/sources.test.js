// Track A2b — price status kinds (official, website, community, not active yet), validity days, history, D9 savings, the item
// sheet's "Prices and sources", the price form for local shops and Settings › Online prices. Run with:  node --test
// No network: the price feed, the sources table and the promotion check are fakes (their real modules are other tracks').
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const TS = require('./load-engine.js');
const { util: U, prices: P, budget: BUD } = TS;

// Saturday 26 Dec 2026, 10:10 (local time: the phone's day is the Tunisian day). Friday = 25 Dec.
const NOW = new Date(2026, 11, 26, 10, 10);
const at = (d, h, m) => new Date(2026, 11, d, h || 0, m || 0).toISOString();
let seq = 0;
const rec = (o) => Object.assign({ id: 's' + (++seq), productId: 'oil', sellerId: 'aziza', brand: 'Lilia', price: 4.2, packQty: 1, packUnit: 'l', date: '2026-12-26', source: 'verified', createdAt: seq }, o);
const official = (o) => rec(Object.assign({ source: 'official', feed: 'aziza', retailer: 'aziza', sku: '6191', title: 'Huile végétale Lilia 1L', url: 'https://www.aziza.tn/p/6191', checkedAt: at(26, 8, 10) }, o));
const st = (r, now, cat) => P.status(r, now || NOW, cat || 'pantry');
const brief = (s) => [s.kind, s.current, s.label];

// ---------------------------------------------------------------- statuses and labels
test('A2b-1: an official price is current inside its published days (inclusive), then an old price — never current', () => {
  const r = official({ validFrom: '2026-12-22', validTo: '2026-12-28' });
  assert.deepEqual(brief(st(r)), ['official', true, 'Official price · Aziza catalogue · checked 2 h ago']);
  assert.equal(st(r).weight, P.WEIGHT.official);
  assert.deepEqual([st(r).source, st(r).feed, st(r).checkedAt], ['official', 'aziza', r.checkedAt]);
  // its last day counts, whatever the time; the next day it is old
  assert.deepEqual(brief(st(r, new Date(2026, 11, 28, 23, 59))).slice(0, 2), ['official', true]);
  assert.deepEqual(brief(st(r, new Date(2026, 11, 29, 0, 1))), ['historical', false, 'Old price · valid until 28 Dec']);
  // validity written with a time (ISO) still means that day
  assert.equal(st(official({ validTo: '2026-12-28T00:00:00.000Z' }), new Date(2026, 11, 28, 22, 0)).kind, 'official');
  // not before its first day: "Not active yet", weight 0, never current
  const before = st(r, new Date(2026, 11, 21, 18, 0));
  assert.deepEqual(brief(before), ['upcoming', false, 'Not active yet · from 22 Dec']);
  assert.deepEqual([before.weight, before.upcoming, before.from], [0, true, '2026-12-22']);
});

test('A2b-2: an undated official price stays current 3 days after its last check; times are said in minutes, hours, days', () => {
  assert.equal(P.OFFICIAL_FRESH_DAYS, 3);
  const r = official({ checkedAt: at(23, 9, 0), date: '2026-12-23' });
  assert.deepEqual(brief(st(r)), ['official', true, 'Official price · Aziza catalogue · checked 3 d ago']);
  assert.deepEqual(brief(st(official({ checkedAt: at(22, 9, 0), date: '2026-12-22' }))), ['historical', false, 'Old price · checked 4 d ago']);
  assert.equal(P.checkedText(at(26, 9, 45), NOW), 'checked 25 min ago');
  assert.equal(P.checkedText(at(26, 10, 10), NOW), 'checked just now');
  assert.equal(P.checkedText(at(25, 20, 0), NOW), 'checked 14 h ago');
  assert.equal(P.checkedText('2026-12-26', NOW), 'checked today', 'only the day known');
  assert.equal(P.checkedText(at(24, 9, 0), NOW), 'checked 2 d ago');
  // without a check time, the record's date
  assert.equal(st(official({ checkedAt: null, date: '2026-12-25' })).label, 'Official price · Aziza catalogue · checked yesterday');
  // the connector's name, else the page's site
  assert.equal(st(official({ feed: 'shop-x', url: 'https://www.example.tn/x', validTo: '2026-12-30' })).label, 'Official price · example.tn · checked 2 h ago');
});

test('A2b-3: a published promotion is a "Verified promotion" with its last day; a single-day offer only on its weekday', () => {
  const promo = official({ price: 3.5, promo: { kind: 'discount', refPrice: 4.4 }, validFrom: '2026-12-22', validTo: '2026-12-29' });
  const s = st(promo);
  assert.deepEqual(brief(s), ['official', true, 'Verified promotion · until 29 Dec']);
  assert.equal(s.promoVerified, true);
  assert.equal(P.toOffer(promo, NOW, 'pantry').effPackPrice, 3.5);
  assert.equal(st(promo, new Date(2026, 11, 29, 12)).label, 'Verified promotion · today only');
  // explicit end date of the promotion wins over the catalogue's
  assert.equal(st(official({ promo: { kind: 'discount', refPrice: 5, expires: '2026-12-27' }, validTo: '2026-12-31' })).label, 'Verified promotion · until 27 Dec');

  // Friday-only (days: 5) inside the catalogue 22–31 Dec
  const fri = official({ price: 3.2, promo: { kind: 'discount', refPrice: 4.4, days: [5] }, validFrom: '2026-12-22', validTo: '2026-12-31' });
  const onFri = new Date(2026, 11, 25, 9, 0);
  assert.equal(P.promoActive(fri, onFri, 'pantry'), true);
  assert.equal(P.promoState(fri, onFri, 'pantry'), 'active');
  assert.equal(st(fri, onFri).label, 'Verified promotion · Fri only · until 31 Dec');
  assert.equal(P.promoActive(fri, NOW, 'pantry'), false, 'Saturday: not that day');
  assert.equal(P.promoState(fri, NOW, 'pantry'), 'not-today');
  // review: the record's price is the Friday price (a reduced price): on Saturday it is not the shop's current price — with no
  // Friday left in its catalogue (22–31 Dec) it is an old price; the catalogue's own price shows through latestOffers below
  assert.deepEqual(brief(st(fri)), ['historical', false, 'Old price · Fri offer over']);
  assert.deepEqual(P.promoWeekdays({ days: [6, 5, 5, 9] }), [5, 6]);
  assert.equal(P.promoWeekdays({ days: [0, 1, 2, 3, 4, 5, 6] }), null, 'every day = no limit');
  // On Saturday the offer is not the Friday price: the regular price, saying why
  const sat = P.latestOffers([fri], NOW, 'pantry')[0];
  assert.equal(sat.effPackPrice, 4.4);
  assert.deepEqual([sat.derived, sat.promoState, sat.promo, sat.status.current], ['regular-after-promo', 'not-today', null, false]);
  const friOffer = P.latestOffers([fri], onFri, 'pantry')[0];
  assert.deepEqual([friOffer.effPackPrice, friOffer.derived, friOffer.status.kind], [3.2, null, 'official']);
  // after its catalogue: ended
  assert.equal(P.promoState(fri, new Date(2027, 0, 1, 9), 'pantry'), 'ended');
});

test('A2b-4: website prices are indicative (never current); Open Prices are dated community prices (always old)', () => {
  const mg = rec({ sellerId: 'mg', source: 'online', feed: 'mg', retailer: 'mg', indicative: true, checkedAt: at(26, 9, 45), url: 'https://mg.tn/p/1' });
  const s = st(mg);
  assert.deepEqual(brief(s), ['online', false, 'Website price · indicative · checked 25 min ago']);
  assert.deepEqual([s.weight, s.indicative], [P.WEIGHT.online, true]);
  assert.ok(P.WEIGHT.online < P.WEIGHT.user && P.WEIGHT.official > P.WEIGHT.receipt);
  // undated website price: indicative until it is old (60 days, 21 for fresh food)
  assert.equal(st(rec({ source: 'online', feed: 'mg', checkedAt: at(20, 9) })).label, 'Website price · checked 6 d ago');
  assert.deepEqual(brief(st(rec({ source: 'online', feed: 'mg', indicative: true, checkedAt: '2026-10-20', date: '2026-10-20' }))), ['historical', false, 'Old price · checked 2 mo ago']);
  assert.equal(st(rec({ source: 'online', feed: 'mg', checkedAt: '2026-12-01', date: '2026-12-01' }), NOW, 'produce').kind, 'historical');
  // an official record flagged indicative is a website price
  assert.equal(st(official({ indicative: true, validTo: '2026-12-31' })).kind, 'online');

  const op = rec({ source: 'community', feed: 'openprices', date: '2026-11-12', checkedAt: at(26, 9) });
  assert.deepEqual(brief(st(op)), ['historical', false, 'Community price · Open Prices · 12 Nov']);
  assert.equal(st(op).community, true);
  assert.equal(st(rec({ source: 'community', feed: 'openprices', date: '2025-11-12' })).label, 'Community price · Open Prices · 12 Nov 2025');
  assert.equal(st(rec({ source: 'community', feed: 'openprices', date: '2026-12-26' })).current, false, 'even from today');
});

test('A2b-5: the household\'s own prices keep their labels; at a local shop they say "Entered by you"', () => {
  assert.equal(st(rec({ date: '2026-12-20' })).label, 'Verified · 6 d ago');
  assert.equal(st(rec({ source: 'receipt', date: '2026-12-23' })).label, 'Receipt · 3 d ago');
  assert.equal(st(rec({ source: 'user', date: '2026-12-25' })).label, 'Entered · yesterday');
  assert.equal(st(rec({ source: 'estimate' })).label, 'Estimate');
  const souk = { id: 'souk', name: 'Souk', type: 'souk' }, butcher = { id: 'b', name: 'Boucherie', type: 'butcher' }, sm = { id: 'aziza', type: 'supermarket' };
  assert.equal(P.localLabel(st(rec({ date: '2026-12-20' })), souk), 'Entered by you · 6 d ago');
  assert.equal(P.localLabel(st(rec({ source: 'user', date: '2026-12-26' })), butcher), 'Entered by you · today');
  assert.equal(P.localLabel(st(rec({ date: '2026-12-20' })), sm), 'Verified · 6 d ago', 'a supermarket keeps "Verified"');
  assert.equal(P.localLabel(st(rec({ source: 'receipt', date: '2026-12-23' })), souk), 'Receipt · 3 d ago');
  assert.ok(P.isLocalSeller(souk) && !P.isLocalSeller(sm) && !P.isLocalSeller(null));
  assert.ok(P.isFeedSource('official') && P.isFeedSource('online') && P.isFeedSource('community') && !P.isFeedSource('verified') && !P.isFeedSource('estimate'));
});

test('A2b-6: a promotion recorded with a later start is "Not active yet" until its first day, then counts', () => {
  const r = rec({ price: 3.6, date: '2026-12-26', promo: { kind: 'discount', refPrice: 4.5, validFrom: '2026-12-30', expires: '2027-01-05' } });
  assert.deepEqual(brief(st(r)), ['upcoming', false, 'Not active yet · from 30 Dec']);
  assert.equal(P.promoUpcoming(r, NOW), true);
  assert.equal(P.promoActive(r, NOW, 'pantry'), false);
  assert.equal(P.promoState(r, NOW, 'pantry'), 'upcoming');
  assert.equal(P.upcomingFrom(r, NOW), '2026-12-30');
  assert.deepEqual(P.latestOffers([r], NOW, 'pantry'), [], 'never an offer before it starts');
  const day1 = new Date(2026, 11, 30, 8);
  assert.equal(P.promoActive(r, day1, 'pantry'), true);
  assert.equal(st(r, day1).kind, 'verified');
  assert.equal(P.latestOffers([r], day1, 'pantry')[0].effPackPrice, 3.6);
  // without an end date it lasts the usual window after its start (not after the day it was seen)
  const open = rec({ price: 3.6, date: '2026-12-01', promo: { kind: 'multibuy', multiQty: 2, multiPrice: 7, validFrom: '2026-12-20' } });
  assert.equal(P.promoActive(open, NOW, 'pantry'), true, '6 days after its start, 25 after the day seen');
  assert.equal(P.promoEnd(open, 'pantry').date, '2027-01-03');
  // a catalogue that starts later (record validFrom)
  assert.equal(st(official({ validFrom: '2027-01-02', validTo: '2027-01-08' })).label, 'Not active yet · from 2 Jan 2027');
  assert.equal(P.isUpcoming(official({ validFrom: '2026-12-26' }), NOW), false, 'from today = active');
});

test('A2b-7: latestOffers keeps the source of each price, leaves out what has not started, and an old official price is not current', () => {
  const recs = [
    official({ id: 'cur', price: 4.2, validFrom: '2026-12-22', validTo: '2026-12-28', regularPrice: 4.6 }),
    official({ id: 'old', brand: 'Safia', price: 9, checkedAt: at(20, 9), date: '2026-12-20' }),
    official({ id: 'next', brand: 'Afia', price: 4, validFrom: '2026-12-29', validTo: '2027-01-04' }),
    rec({ id: 'web', sellerId: 'mg', brand: 'Lilia', source: 'online', feed: 'mg', retailer: 'mg', indicative: true, price: 4.35, checkedAt: at(26, 9, 45), url: 'https://mg.tn/p/1', title: 'HUILE LILIA 1L' })
  ];
  const offs = P.latestOffers(recs, NOW, 'pantry');
  assert.deepEqual(offs.map((o) => o.id).sort(), ['cur', 'old', 'web']);
  const cur = offs.find((o) => o.id === 'cur');
  assert.deepEqual([cur.source, cur.feed, cur.retailer, cur.url, cur.checkedAt, cur.title, cur.validFrom, cur.validTo, cur.indicative, cur.regularPrice],
    ['official', 'aziza', 'aziza', 'https://www.aziza.tn/p/6191', at(26, 8, 10), 'Huile végétale Lilia 1L', '2026-12-22', '2026-12-28', false, 4.6]);
  assert.equal(cur.status.current, true);
  assert.deepEqual([offs.find((o) => o.id === 'old').status.kind, offs.find((o) => o.id === 'old').status.current], ['historical', false]);
  const web = offs.find((o) => o.id === 'web');
  assert.deepEqual([web.status.kind, web.status.current, web.indicative], ['online', false, true]);
  // the household's own prices: no source details
  const own = P.toOffer(rec({}), NOW, 'pantry');
  assert.deepEqual([own.source, own.feed, own.url, own.checkedAt, own.title, own.validTo, own.indicative], ['verified', null, null, null, '', null, false]);
});

test('A2b-8: price history has official, website and community points with their kind; never estimates, "was" claims or later prices', () => {
  const recs = [
    rec({ id: 'v', date: '2026-11-20', price: 4.5, source: 'verified' }),
    official({ id: 'o', date: '2026-12-24', price: 4.2, checkedAt: at(24, 9), validTo: '2026-12-28' }),
    rec({ id: 'w', date: '2026-12-25', price: 4.35, source: 'online', feed: 'mg', checkedAt: at(25, 9) }),
    rec({ id: 'c', date: '2026-10-02', price: 4.1, source: 'community', feed: 'openprices' }),
    rec({ id: 'e', date: '2026-12-22', price: 3, source: 'estimate' }),
    official({ id: 'p', date: '2026-12-24', price: 3.5, promo: { kind: 'discount', refPrice: 6 }, validTo: '2026-12-28' }),
    official({ id: 'u', date: '2026-12-26', price: 3.9, validFrom: '2026-12-29' })
  ];
  const h = P.history(recs, { now: NOW, category: 'pantry' });
  assert.deepEqual(h.map((x) => [x.recId, x.kind, x.source]), [['c', 'historical', 'community'], ['v', 'user', 'verified'], ['o', 'official', 'official'], ['w', 'online', 'online']]);
  // the old trend and verdict code still read only unit prices and dates
  assert.ok(h.every((x) => typeof x.unitPrice === 'number' && x.base === 'l'));
});

// ---------------------------------------------------------------- D9: measured savings
test('A2b-9 (D9): a current official price at the usual shop is a measured reference; indicative, old or unconfirmed are estimates', () => {
  const line = { qtyBase: 2, base: 'l', cost: 9, brand: 'Lilia', sellerId: 'aziza', priceConfirmed: true };
  const at0 = (r) => BUD.lineSaving(line, { now: NOW, baselineSellerId: 'carrefour', category: 'pantry', records: [r] });
  const ref = (o) => official(Object.assign({ sellerId: 'carrefour', retailer: 'carrefour', feed: 'carrefour', price: 5.5, validTo: '2026-12-31' }, o));
  const m = at0(ref({}));
  assert.deepEqual([m.kind, m.amount, m.reason, m.refUnitPrice], ['measured', 2, 'cheaper-shop', 5.5]);
  assert.equal(at0(ref({ validTo: null, checkedAt: at(20, 9), date: '2026-12-20' })).kind, 'estimated', 'old official price');
  assert.equal(at0(ref({ indicative: true })).kind, 'estimated', 'indicative');
  assert.equal(at0(ref({ source: 'online' })).kind, 'estimated', 'website price');
  assert.equal(at0(ref({ source: 'community', date: '2026-12-25' })).kind, 'estimated', 'community price');
  assert.equal(at0(ref({ source: 'verified', date: '2026-12-24' })).kind, 'measured', 'as before: seen on the shelf');
  assert.equal(at0(ref({ source: 'user', date: '2026-12-24' })).kind, 'estimated', 'as before: from memory');
  assert.equal(BUD.lineSaving(Object.assign({}, line, { priceConfirmed: false }), { now: NOW, baselineSellerId: 'carrefour', category: 'pantry', records: [ref({})] }).kind, 'estimated', 'price paid not confirmed');
  assert.equal(at0(ref({ validFrom: '2026-12-29' })), null, 'a price not started is no reference');
});

// ---------------------------------------------------------------- UI harness (as prices.test.js: store + actions + views + sheets)
let ui = null;
function loadUi() {
  if (ui) return ui;
  const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
  const done = () => Promise.resolve();
  TS.db = { mode: () => 'indexeddb', open: done, loadAll: () => Promise.resolve([]), writeBatch: done, putBlob: done, getBlob: () => Promise.resolve(null), deleteBlob: done, clearAll: done, persist: () => Promise.resolve(false) };
  require(path.join(base, 'data/store.js'));
  require(path.join(base, 'app/actions.js'));
  const h = { click: {}, submit: {}, change: {}, sheet: null, toasts: [], els: {}, refreshed: [] };
  globalThis.document = { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  TS.sync = TS.sync || { configured: () => false, ready: () => false, householdId: () => null, session: () => null, status: () => ({ state: 'local' }), onStatus() {} };
  TS.ui = {
    icon: (n) => '<svg data-icon="' + n + '"></svg>', esc: U.esc, $: (id) => h.els[id] || (h.els[id] = { id, innerHTML: '', textContent: '', hidden: false }),
    onClick: (n, fn) => { h.click[n] = fn; }, onSubmit: (n, fn) => { h.submit[n] = fn; }, onChange: (n, fn) => { h.change[n] = fn; },
    openSheet: (title, html, opts) => { h.sheet = { title, html: opts && opts.render ? opts.render() : html, opts: opts || {} }; },
    closeSheet: () => { h.sheet = null; }, sheetOpen: () => false, sheetKey: () => (h.sheet && h.sheet.opts.key) || null, refreshSheet: (force) => { h.refreshed.push(!!force); }, hydrate: () => {},
    toast: (text, label, fn) => { h.toasts.push({ text, label, fn }); }, formData: (f) => Object.assign({}, f.data), confirm: () => true,
    native: { openExternal: (u) => { h.opened = u; } }, initials: (x) => String(x || '?').slice(0, 1), pickFile: () => Promise.resolve(null), openViewer: () => {}
  };
  require(path.join(base, 'ui/views.js'));
  require(path.join(base, 'ui/sheets.js'));
  const S = TS.store;
  const day = (n) => U.isoDate(U.addDays(new Date(), n));
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  S.put('household', { id: 'main', budget: { monthly: 750 }, adults: 2, partnerLabel: 'Hubby' });
  [{ id: 'carrefour', name: 'Carrefour', type: 'supermarket', distanceKm: 1, convenient: true }, { id: 'aziza', name: 'Aziza', type: 'supermarket', distanceKm: 2 },
    { id: 'mg', name: 'MG', type: 'supermarket', distanceKm: 2 }, { id: 'monoprix', name: 'Monoprix', type: 'supermarket', distanceKm: 3 },
    { id: 'souk', name: 'Souk', type: 'souk', distanceKm: 3, locationNote: 'Thursday market' }].forEach((x) => S.put('sellers', x));
  S.put('products', { id: 'oil', name: 'Sunflower oil', category: 'pantry' });
  S.put('products', { id: 'sug', name: 'Sugar', category: 'pantry' });
  S.put('prices', { id: 'off1', productId: 'oil', sellerId: 'aziza', brand: 'Lilia', price: 4.2, packQty: 1, packUnit: 'l', date: day(0), source: 'official', feed: 'aziza', retailer: 'aziza', sku: '6191',
    title: 'Huile végétale Lilia 1L', url: 'https://www.aziza.tn/p/6191', checkedAt: ago(120), validFrom: day(-4), validTo: day(3), createdAt: 1 });
  S.put('prices', { id: 'mg1', productId: 'oil', sellerId: 'mg', brand: 'Lilia', price: 4.35, packQty: 1, packUnit: 'l', date: day(0), source: 'online', feed: 'mg', retailer: 'mg', indicative: true,
    title: 'HUILE VEGETALE LILIA 1L', url: 'https://mg.tn/p/1', checkedAt: ago(25), createdAt: 2 });
  S.put('prices', { id: 'rc1', productId: 'oil', sellerId: 'carrefour', brand: 'Lilia', price: 4.6, packQty: 1, packUnit: 'l', date: day(-3), source: 'receipt', createdAt: 3 });
  S.put('prices', { id: 'sk1', productId: 'oil', sellerId: 'souk', brand: '', price: 8.6, packQty: 2, packUnit: 'l', date: day(-1), source: 'verified', createdAt: 4 });
  S.put('lists', { id: 'L', name: 'Home', position: 0 });
  S.put('listItems', { id: 'i1', listId: 'L', productId: 'oil', name: 'Sunflower oil', qty: 2, unit: 'l', position: 0 });
  S.setMeta('activeListId', 'L');
  ui = Object.assign(h, { S, A: TS.actions, V: TS.views, day, ago });
  return ui;
}
const el = (attrs, extra) => Object.assign({ getAttribute: (k) => (k in attrs ? attrs[k] : null) }, extra || {});
/** The price form as the user would submit it untouched (as in prices.test.js). */
function formOf(html) {
  const unesc = (x) => x.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const form = /<form data-form="price-add"[\s\S]*?<\/form>/.exec(html)[0];
  const data = {}, attrs = {};
  form.replace(/<input class="input" name="([^"]+)" value="([^"]*)"/g, (m, n, v) => { data[n] = unesc(v).trim(); });
  form.replace(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g, (m, n, v) => { data[n] = unesc(v).trim(); });
  form.replace(/<input type="checkbox" name="([^"]+)"( checked)?>/g, (m, n, c) => { data[n] = !!c; });
  form.replace(/<select class="input" name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g, (m, n, opts) => {
    const sel = /<option value="([^"]*)" selected>/.exec(opts) || /<option value="([^"]*)"/.exec(opts);
    data[n] = sel ? unesc(sel[1]) : '';
  });
  /<form ([^>]*)>/.exec(form)[1].replace(/([a-z-]+)="([^"]*)"/g, (m, k, v) => { attrs[k] = unesc(v); });
  return { html: form, data, attrs, getAttribute: (k) => (k in attrs ? attrs[k] : null) };
}
/** Fake modules of the other tracks for one test (their real ones keep what is not faked), restored afterwards. */
function withFakes(fakes, fn) {
  const prev = {};
  Object.keys(fakes).forEach((k) => { prev[k] = TS[k]; TS[k] = fakes[k] === null ? undefined : Object.assign(Object.create(prev[k] || null), fakes[k]); });
  try { return fn(); } finally { Object.keys(fakes).forEach((k) => { if (prev[k] === undefined) delete TS[k]; else TS[k] = prev[k]; }); }
}
const SOURCES = [
  { id: 'aziza', name: 'Aziza', feed: 'aziza', prices: 'auto', promos: 'auto', branches: 'retailer', note: 'Weekly catalogue of aziza.tn.' },
  { id: 'mg', name: 'MG', feed: 'mg', prices: 'indicative', promos: 'flyer', branches: 'retailer', note: 'Prices “à titre indicatif”.' },
  { id: 'carrefour', name: 'Carrefour', feed: 'carrefour', prices: 'none', promos: 'flyer', branches: 'retailer', note: 'Product search is blocked; flyers only.' },
  { id: 'monoprix', name: 'Monoprix', feed: null, prices: 'none', promos: 'none', branches: 'osm', note: 'Monoprix’s website blocks automated reading — add a price you saw' }
];
function fakeFeed(over) {
  const calls = { check: [], enabled: [] };
  const off = {};
  const pf = Object.assign({
    stateFor: (pid) => (pid === 'sug'
      ? { aziza: { at: ui.ago(120), result: 'not-found', n: 0 }, mg: { at: ui.ago(120), result: 'not-found', n: 0 }, carrefour: { at: ui.ago(120), result: 'blocked', n: 0 } }
      : { aziza: { at: ui.ago(120), result: 'ok', n: 1 }, mg: { at: ui.ago(25), result: 'ok', n: 1 } }),
    checkProduct: (pid, opts, cb) => { calls.check.push({ pid, opts, cb }); },
    enabled: (feed) => !off[feed],
    setEnabled: (feed, on) => { calls.enabled.push([feed, on]); off[feed] = !on; },
    upcomingFor: () => [],
    flyers: () => [{ retailer: 'carrefour', title: 'Carrefour flyer', validFrom: ui.day(-10), validTo: ui.day(5), url: 'https://view.publitas.com/carrefour-tunisie/flyer/' }]
  }, over || {});
  return { pf, calls, off };
}
const open = (pid) => { ui.click['open-product'](el({ 'data-id': pid })); return ui.sheet.html; };
const section = (html) => { const i = html.indexOf('<div class="section-title">Prices and sources</div>'); return i < 0 ? '' : html.slice(i, html.indexOf('<div class="section-title">At home', i)); };

test('A2b-10: item sheet — one row per shop with price, unit price, status, source, time checked and its page', () => {
  loadUi();
  const { pf } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES }, promos: { checkFor: (pid) => (pid === 'oil' ? { lines: ['Lilia at Aziza: real saving 0.800 DT against Carrefour'] } : null) } }, () => {
    const html = open('oil'), s = section(html);
    assert.ok(s, 'the section is there');
    assert.ok(html.indexOf('Where to buy') < html.indexOf('Prices and sources') && html.indexOf('Prices and sources') < html.indexOf('At home'), 'after Where to buy, before the stock');
    const rows = s.match(/<div class="offer src-row[^"]*">/g) || [];
    assert.equal(rows.length, 4, 'Aziza, Carrefour, Souk, MG');
    // official: green, catalogue title and dates, page link
    assert.match(s, /<div class="pname">Aziza <span class="small muted">Lilia · 1 L<\/span><\/div><div class="chips" style="margin-top:3px"><span class="chip green">Official price · Aziza catalogue · checked 2 h ago<\/span><\/div>/);
    assert.match(s, new RegExp('“Huile végétale Lilia 1L” · ' + P.dayText(ui.day(-4)) + ' – ' + P.dayText(ui.day(3)) + ' <button type="button" class="linkbtn src-open" data-action="ext-link" data-url="https://www\\.aziza\\.tn/p/6191">Open ↗</button>'));
    assert.match(s, /<div class="price">4\.200 DT<small>4\.200 DT\/L<br>0\.420 DT\/100 ml<\/small><\/div>/);
    // website price: warn, indicative, its page
    assert.match(s, /<span class="chip warn">Website price · indicative · checked 25 min ago<\/span>/);
    assert.match(s, /data-url="https:\/\/mg\.tn\/p\/1">Open ↗<\/button>/);
    // receipt and the souk's price entered by you (plain, with the shop's location note)
    assert.match(s, /<span class="chip green">Receipt · 3 d ago<\/span><\/div><div class="pmeta src-meta">on a receipt<\/div>/);
    assert.match(s, /<span class="chip ">Entered by you · yesterday<\/span><\/div><div class="pmeta src-meta">seen on the shelf \/ label · Thursday market<\/div>/);
    assert.match(s, /<div class="price">8\.600 DT<small>4\.300 DT\/L<br>0\.430 DT\/100 ml<\/small>/);
    // "Best per L" among the acceptable current prices (the website price is not current)
    assert.match(s, /<div class="src-best"><b>Best per L: Aziza · Lilia 1 L<\/b>4\.200 DT\/L — 0\.400 DT\/L less than at Carrefour, your usual shop\.<\/div>/);
    // Promotion check (track C), lines as given
    assert.match(s, /<div class="src-check"><b>Promotion check<\/b><div>Lilia at Aziza: real saving 0\.800 DT against Carrefour<\/div><\/div>/);
    // feed states: Monoprix has no prices online
    assert.match(s, /<div class="src-states"><p>Monoprix: no price online — add one you saw<\/p><\/div>/);
    assert.ok(!/Aziza: |MG: /.test(s.slice(s.indexOf('src-states'))), 'a shop whose row says it all has no line');
    // buttons and the watch toggle
    assert.match(s, /<button class="btn soft small" data-action="feed-check" data-pid="oil"><svg data-icon="search"><\/svg>Check prices now<\/button>/);
    assert.match(s, /<button class="btn soft small" data-action="add-price" data-pid="oil"><svg data-icon="plus"><\/svg>Add a price you saw<\/button>/);
    assert.match(s, /<label class="check-row"><input type="checkbox" data-change="feed-watch" data-id="oil"> Watch promotions for this product<\/label>/);
    // Where to buy uses the same status chips; a verified promotion says its end once
    assert.match(html, /<span class="chip green">Official price · Aziza catalogue · checked 2 h ago<\/span>/);
    // Price history shows the kinds and, for prices read online, where they come from
    const hist = html.slice(html.indexOf('<summary>Price history'));
    assert.match(hist, /<span class="chip warn">Website price · indicative · checked 25 min ago<\/span>/);
    assert.match(hist, /<div class="pmeta src-meta">“HUILE VEGETALE LILIA 1L” <button type="button" class="linkbtn src-open" data-action="ext-link" data-url="https:\/\/mg\.tn\/p\/1">Open ↗<\/button><\/div>/);
  });
});

test('A2b-11: item sheet — per-retailer lines when nothing was found, and the parts of absent modules are left out', () => {
  loadUi();
  const { pf } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    const s = section(open('sug'));
    assert.match(s, /<p>Aziza: not in this week’s catalogue · checked 2 h ago<\/p>/);
    assert.match(s, /<p>MG: not found on mg\.tn · checked 2 h ago<\/p>/);
    assert.match(s, /<p>Carrefour: no price online — add one you saw<\/p>/);
    assert.match(s, /<p>Monoprix: no price online — add one you saw<\/p>/);
    assert.ok(!/src-row|src-best|Promotion check/.test(s), 'no price, no verdict, no promotion check');
    assert.match(s, /data-action="feed-check" data-pid="sug"/);
    assert.match(open('sug'), /<b>No price recorded yet\.<\/b> TuniSmart never invents prices/);
  });
  // (integration, track W) with the shop browser of the phone app, a shop with no price online offers its website in the app,
  // for this product; a shop the browser does not know keeps its line; without the browser, the lines as they were
  const sites = [{ id: 'monoprix', name: 'Monoprix', url: 'https://www.monoprix.tn/', chain: 'monoprix' }, { id: 'carrefour', name: 'Carrefour', url: 'https://www.carrefour.tn/', chain: 'carrefour' }];
  [true, false].forEach((on) => {
    const f3 = fakeFeed();
    withFakes({ pricefeed: f3.pf, sources: { list: () => SOURCES.concat([{ id: 'souk', name: 'Souk', feed: null, prices: 'none', promos: 'none' }]) },
      webprices: { SITES: sites, available: () => on }, webpricesUI: { chips: () => '', settingsHtml: () => '', onStart() {}, onResume() {} } }, () => {
      const s = section(open('sug'));
      if (on) {
        assert.match(s, /<p>Carrefour: no price online — save one from its website, or add one you saw <button type="button" class="linkbtn" data-action="wp-open" data-site="carrefour" data-pid="sug">Open Carrefour in the app<\/button><\/p>/);
        assert.match(s, /<p>Monoprix: no price online — save one from its website, or add one you saw <button type="button" class="linkbtn" data-action="wp-open" data-site="monoprix" data-pid="sug">Open Monoprix in the app<\/button><\/p>/);
      } else {
        assert.match(s, /<p>Carrefour: no price online — add one you saw<\/p>/);
        assert.match(s, /<p>Monoprix: no price online — add one you saw<\/p>/);
        assert.ok(!/wp-open/.test(s), 'no shop browser: no button');
      }
      assert.match(s, /<p>Souk: no price online — add one you saw<\/p>/, 'no website in the browser for it: its line as it was');
      assert.match(s, /<p>MG: not found on mg\.tn · checked 2 h ago<\/p>/, 'the other lines do not change');
    });
  });
  // feed switched off on this phone, check never run, offline, website refusing, error
  const f2 = fakeFeed({ stateFor: () => ({ mg: { at: ui.ago(60), result: 'offline' }, carrefour: { at: ui.ago(60), result: 'error' } }) });
  f2.off.aziza = true;
  withFakes({ pricefeed: f2.pf, sources: { list: () => SOURCES.concat([{ id: 'carrefour', name: 'Carrefour', feed: 'carrefour', prices: 'auto', promos: 'none' }]) } }, () => {
    const s = section(open('sug'));
    assert.match(s, /<p>Aziza: reading its prices online is off on this phone \(Settings › Online prices\)<\/p>/);
    // review: an attempt that read nothing was tried, not checked
    assert.match(s, /<p>MG: not checked: the phone was offline · tried 1 h ago<\/p>/);
    assert.match(s, /<p>Carrefour: could not be checked · tried 1 h ago — try again later<\/p>/);
  });
  // a broken module never breaks the sheet
  withFakes({ pricefeed: { stateFor: () => { throw new Error('boom'); }, checkProduct() {} }, sources: { list: () => { throw new Error('boom'); } }, promos: { checkFor: () => { throw new Error('boom'); } } }, () => {
    const warn = console.warn; const warned = []; console.warn = (...a) => warned.push(a);
    try { const s = section(open('oil')); assert.match(s, /src-row/); assert.match(s, /Check prices now/); assert.ok(warned.length >= 2); } finally { console.warn = warn; }
  });
  // without the price feed, the sources and the promotion check: rows and "Add a price you saw" only — no dead button
  withFakes({ pricefeed: null, sources: null, promos: { checkFor: undefined, evaluate: undefined } }, () => {
    const html = open('oil'), s = section(html);
    assert.equal((s.match(/<div class="offer src-row/g) || []).length, 4);
    assert.ok(!/feed-check|feed-watch|src-states|Promotion check/.test(html), 'nothing that would not work');
    assert.match(s, /Add a price you saw/);
    assert.match(s, /<span class="chip green">Official price · Aziza catalogue · checked 2 h ago<\/span>/, 'prices already recorded keep their status');
  });
});

test('A2b-12: prices that start later show as "Not active yet" — recorded or announced in a catalogue — and never as offers', () => {
  const { S, day, ago } = loadUi();
  S.put('products', { id: 'cof', name: 'Coffee', category: 'pantry' });
  S.put('prices', { id: 'up1', productId: 'cof', sellerId: 'carrefour', brand: 'Bondin', price: 7.9, packQty: 250, packUnit: 'g', date: day(0), source: 'verified', promo: { kind: 'discount', refPrice: 9.5, validFrom: day(4), expires: day(10) }, createdAt: 50 });
  const { pf } = fakeFeed({ stateFor: () => ({}), upcomingFor: (ids) => (ids[0] === 'cof' ? [{ feed: 'aziza', retailer: 'aziza', sku: '77', title: 'Café Bondin 250g', brand: 'Bondin', packQty: 250, packUnit: 'g', price: 8.1, regularPrice: 9.9, promo: { kind: 'discount', refPrice: 9.9 }, validFrom: day(3), validTo: day(9), url: 'https://www.aziza.tn/p/77', fetchedAt: ago(30) }] : []) });
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    const html = open('cof'), s = section(html);
    assert.match(html, /<b>No price that applies today\.<\/b>/);
    const ups = s.match(/<div class="offer src-row src-upcoming">[\s\S]*?<\/small><\/div><\/div>/g) || [];
    assert.equal(ups.length, 2);
    assert.match(ups[0], /Carrefour[\s\S]*<span class="chip ">Not active yet · from /);
    assert.match(ups[0], /normal price 9\.500 DT · until /);
    assert.match(ups[1], /Aziza[\s\S]*<span class="chip ">Not active yet · from [\s\S]*“Café Bondin 250g”[\s\S]*data-url="https:\/\/www\.aziza\.tn\/p\/77"/);
    assert.match(ups[1], /<div class="price">8\.100 DT<small>32\.400 DT\/kg<br>3\.240 DT\/100 g<\/small>/);
    assert.ok(!/src-best/.test(s));
    assert.deepEqual(TS.engine.productInsight(S.snapshot(), 'cof', null, new Date()).accepted, [], 'no offer before it starts');
  });
  S.remove('prices', 'up1');
});

test('A2b-13: "Check prices now" asks the price feed (manual), says what was found, and is never run twice at once', () => {
  const { click, toasts, S } = loadUi();
  const { pf, calls } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    assert.equal(typeof click['feed-check'], 'function');
    open('oil');
    click['feed-check'](el({ 'data-pid': 'oil' }));
    assert.equal(calls.check.length, 1);
    assert.deepEqual([calls.check[0].pid, calls.check[0].opts], ['oil', { reason: 'manual' }]);
    assert.equal(toasts[toasts.length - 1].text, 'Checking prices for Sunflower oil…');
    assert.match(open('oil'), /data-action="feed-check" data-pid="oil" disabled><svg data-icon="search"><\/svg>Checking prices…<\/button>/);
    click['feed-check'](el({ 'data-pid': 'oil' }));
    assert.equal(calls.check.length, 1, 'not twice');
    assert.equal(toasts[toasts.length - 1].text, 'Already checking the prices of Sunflower oil…');
    const before = ui.refreshed.length;
    calls.check[0].cb({ productId: 'oil', shops: 2, promos: 1, best: { sellerId: 'aziza', price: 4.2, unitLabel: '4.200 DT/L', statusLabel: 'Official price' }, failed: [{ feed: 'carrefour', result: 'error' }], blocked: ['monoprix'] });
    // review: the best price keeps its status in the toast
    assert.equal(toasts[toasts.length - 1].text, 'Prices found online for Sunflower oil at 2 shops · 1 promotion · best 4.200 DT (4.200 DT/L) at Aziza (Official price) · 1 source could not be checked · Monoprix: no price online');
    assert.ok(ui.refreshed.length > before, 'the open item sheet is redrawn');
    assert.match(open('oil'), />Check prices now<\/button>/);
    calls.check[0].cb({ shops: 9 });
    assert.match(toasts[toasts.length - 1].text, /Monoprix: no price online$/, 'a late second answer changes nothing');
    // nothing found / offline / a failing feed
    click['feed-check'](el({ 'data-pid': 'sug' }));
    calls.check[1].cb({ productId: 'sug', shops: 0, promos: 0, best: null, failed: [], blocked: [] });
    assert.equal(toasts[toasts.length - 1].text, 'No price found online for Sugar — add one you saw');
    click['feed-check'](el({ 'data-pid': 'sug' }));
    calls.check[2].cb({ productId: 'sug', shops: 0, promos: 0, best: null, failed: [{ feed: 'aziza', result: 'offline' }, { feed: 'mg', result: 'offline' }], blocked: [] });
    assert.equal(toasts[toasts.length - 1].text, 'You are offline — the prices of Sugar were not checked');
  });
  withFakes({ pricefeed: { checkProduct: () => { throw new Error('boom'); } } }, () => {
    const warn = console.warn, warned = []; console.warn = (...a) => warned.push(a);
    try {
      click['feed-check'](el({ 'data-pid': 'sug' }));
      assert.equal(toasts[toasts.length - 1].text, 'Could not check the prices of Sugar — try again later');
      click['feed-check'](el({ 'data-pid': 'sug' }));
      assert.equal(toasts[toasts.length - 1].text, 'Could not check the prices of Sugar — try again later', 'free again after a failure');
    } finally { console.warn = warn; }
    assert.equal(warned.length, 2, 'a warning, not an error');
  });
  // without the price feed the click does nothing (and the button is not drawn)
  withFakes({ pricefeed: null }, () => { const n = toasts.length; click['feed-check'](el({ 'data-pid': 'oil' })); assert.equal(toasts.length, n); });
  assert.ok(S.get('products', 'oil'));
});

test('A2b-14 (D13): "Watch promotions for this product" sets product.watchPromos', () => {
  const { change, toasts, S } = loadUi();
  const { pf } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    assert.equal(typeof change['feed-watch'], 'function');
    change['feed-watch'](el({ 'data-id': 'sug' }, { checked: true }));
    assert.equal(S.get('products', 'sug').watchPromos, true);
    assert.equal(toasts[toasts.length - 1].text, 'Promotions on Sugar are watched, also when it is not on your list');
    assert.match(section(open('sug')), /<input type="checkbox" data-change="feed-watch" data-id="sug" checked> Watch promotions for this product/);
    change['feed-watch'](el({ 'data-id': 'sug' }, { checked: false }));
    assert.equal(S.get('products', 'sug').watchPromos, false);
    assert.equal(toasts[toasts.length - 1].text, 'Promotions on Sugar are watched only while it is on your list');
  });
});

test('A2b-15: Settings › Online prices lists each shop\'s capability and note, with a switch per price feed', () => {
  const { click, change, toasts } = loadUi();
  const { pf, calls, off } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    click['open-settings'](el({}));
    const html = ui.sheet.html, card = html.slice(html.indexOf('id="set-online"'), html.indexOf('<div class="section-title">Your data'));
    assert.ok(html.indexOf('id="set-online"') > 0, 'the card is there');
    assert.match(card, /<span class="pname">Aziza<\/span><span class="pmeta">official prices read automatically · promotions from its catalogue<\/span><span class="pmeta">Weekly catalogue of aziza\.tn\.<\/span><\/div><label class="check-row src-toggle"><input type="checkbox" data-change="feed-enable" data-feed="aziza" checked> Read<\/label>/);
    assert.match(card, /<span class="pname">MG<\/span><span class="pmeta">website prices, indicative only · flyer link only, no prices read from it<\/span>/);
    assert.match(card, /data-feed="mg" checked> Read/);
    assert.match(card, /<span class="pname">Monoprix<\/span><span class="pmeta">no prices online · no promotions online<\/span><span class="pmeta">Monoprix’s website blocks automated reading — add a price you saw<\/span><\/div><\/div>/);
    // (fix C3/F2) Carrefour's switch governs its flyer list and store list (its prices are never read): it has one too
    assert.match(card, /data-feed="carrefour" checked> Read/);
    assert.ok(!/data-feed="monoprix"/.test(card) && !/data-feed=""/.test(card), 'no switch where nothing is asked');
    assert.match(card, new RegExp('data-url="https://view\\.publitas\\.com/carrefour-tunisie/flyer/">View Carrefour flyer \\(' + P.dayText(ui.day(-10)) + ' – ' + P.dayText(ui.day(5)) + '\\) ↗</button>'));
    // How TuniSmart decides names the shops read online; the others have only the prices you see
    assert.match(html, /<p>Prices come from what you record \(shelf, receipt, memory or estimate\) and from the websites of Aziza and MG, read on this phone\. Aziza: official prices, current only while their published dates are valid \(undated: 3 days after a check\)\. MG: website prices, indicative only, never counted as current\./);
    assert.match(html, /There is no live connection to the other shops’ catalogues: local shops \(souk, butcher, greengrocer…\) and the others have only the prices you see\.<\/p>/);
    assert.match(html, /“Measured” needs a confirmed price paid and a shelf, receipt or current official price at your usual shop/);

    assert.equal(typeof change['feed-enable'], 'function');
    const forced = ui.refreshed.length;
    change['feed-enable'](el({ 'data-feed': 'mg' }, { checked: false }));
    assert.deepEqual(calls.enabled, [['mg', false]]);
    assert.equal(off.mg, true);
    assert.equal(toasts[toasts.length - 1].text, 'MG is no longer read online on this phone — nothing is asked of its website');
    assert.deepEqual(ui.refreshed.slice(forced), [true], 'the settings are redrawn even with the switch focused');
    click['open-settings'](el({}));
    assert.match(ui.sheet.html, /data-feed="mg"> Read<\/label>/);
    assert.match(ui.sheet.html, /from the websites of Aziza, read on this phone/);
    change['feed-enable'](el({ 'data-feed': 'aziza' }, { checked: false }));
    click['open-settings'](el({}));
    assert.match(ui.sheet.html, /<p>Prices come only from what you record \(shelf, receipt, memory or estimate\)\. Each price shows where it came from and how old it is; old prices are flagged, never shown as current\. There is no live connection to any shop’s catalogue\.<\/p>/, 'every feed off: the original words');
    change['feed-enable'](el({ 'data-feed': 'aziza' }, { checked: true }));
    assert.equal(toasts[toasts.length - 1].text, 'Aziza is read online on this phone again');
  });
  // without the online price checks: no card, the original texts
  withFakes({ pricefeed: null, sources: null }, () => {
    click['open-settings'](el({}));
    assert.ok(!/set-online|feed-enable/.test(ui.sheet.html));
    assert.match(ui.sheet.html, /<p>Prices come only from what you record \(shelf, receipt, memory or estimate\)\. Each price shows where it came from and how old it is; old prices are flagged, never shown as current\. There is no live connection to any shop’s catalogue\.<\/p>/);
    assert.match(ui.sheet.html, /“Measured” needs a confirmed price paid and a shelf or receipt price at your usual shop; everything else is labelled as an estimate\./);
    const n = toasts.length;
    change['feed-enable'](el({ 'data-feed': 'mg' }, { checked: true }));
    assert.equal(toasts.length, n, 'no price feed: nothing happens');
  });
});

test('A2b-16: the Plan\'s honesty line names the shops read online when their prices are used or read on this phone', () => {
  const { S, day, ago } = loadUi();
  const line = () => { TS.views.renderCart(); const m = /<p class="small muted" style="text-align:center">([^<]*)<\/p>/.exec(ui.els['view-cart'].innerHTML); return m && m[1]; };
  withFakes({ pricefeed: null }, () => {
    assert.deepEqual(TS.views.liveFeedNames(), []);
    assert.equal(line(), 'Prices come only from what you and Hubby recorded — no live shop catalogue is connected.');
  });
  const { pf, off } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    assert.deepEqual(TS.views.liveFeedNames(), ['Aziza', 'MG']);
    assert.equal(line(), 'Prices come from what you and Hubby recorded and prices read online for Aziza and MG — no live shop catalogue is connected for the other shops.');
    off.aziza = true; off.mg = true;
    assert.equal(line(), 'Prices come only from what you and Hubby recorded — no live shop catalogue is connected.', 'feeds off, none of their prices in the plan');
    // a price read online that the plan uses is named even with its feed switched off; Open Prices too
    S.put('products', { id: 'tea', name: 'Green tea', category: 'drinks' });
    off.carrefour = true;
    S.put('prices', { id: 'tea1', productId: 'tea', sellerId: 'carrefour', brand: 'Sabrine', price: 3.2, packQty: 200, packUnit: 'g', date: day(0), source: 'official', feed: 'carrefour', retailer: 'carrefour', validTo: day(3), checkedAt: ago(30), createdAt: 80 });
    S.put('listItems', { id: 'i2', listId: 'L', productId: 'tea', name: 'Green tea', qty: 1, unit: 'pack', position: 1 });
    S.put('products', { id: 'cof2', name: 'Coffee beans', category: 'drinks' });
    S.put('prices', { id: 'op1', productId: 'cof2', sellerId: 'carrefour', brand: 'Bondin', price: 9.5, packQty: 250, packUnit: 'g', date: day(-20), source: 'community', feed: 'openprices', createdAt: 81 });
    S.put('listItems', { id: 'i3', listId: 'L', productId: 'cof2', name: 'Coffee beans', qty: 1, unit: 'pack', position: 2 });
    assert.equal(line(), 'Prices come from what you and Hubby recorded, prices read online for Carrefour and Open Prices (shared by other shoppers, shown as old prices) — no live shop catalogue is connected for the other shops.');
    S.remove('listItems', 'i2');
    assert.equal(line(), 'Prices come from what you and Hubby recorded and Open Prices (shared by other shoppers, shown as old prices) — no live shop catalogue is connected.');
    assert.match(line(), /no live shop catalogue/, 'ui-smoke reads these words in every case');
    ['i3'].forEach((id) => S.remove('listItems', id)); ['tea1', 'op1'].forEach((id) => S.remove('prices', id));
    // (integration) prices saved from shops' web pages all have the feed 'page': each shop whose page prices the plan uses is named
    S.put('prices', { id: 'pg1', productId: 'tea', sellerId: 'carrefour', brand: 'Sabrine', price: 3.2, packQty: 200, packUnit: 'g', date: day(0), source: 'online', feed: 'page', indicative: true,
      url: 'https://www.carrefour.tn/the-vert-200g', checkedAt: ago(30), createdAt: 82 });
    S.put('listItems', { id: 'i2', listId: 'L', productId: 'tea', name: 'Green tea', qty: 1, unit: 'pack', position: 1 });
    S.put('prices', { id: 'pg2', productId: 'cof2', sellerId: 'monoprix', brand: 'Bondin', price: 9.5, packQty: 250, packUnit: 'g', date: day(0), source: 'online', feed: 'page', indicative: true,
      url: 'https://www.monoprix.tn/cafe-grains-250g', checkedAt: ago(30), createdAt: 83 });
    S.put('listItems', { id: 'i3', listId: 'L', productId: 'cof2', name: 'Coffee beans', qty: 1, unit: 'pack', position: 2 });
    const honest = line(), used = TS.views.lastPlan.stops.map((st) => st.sellerId).sort().join();
    assert.equal(used, 'carrefour,monoprix', 'the plan buys the tea at Carrefour and the coffee at Monoprix');
    assert.deepEqual(TS.views.liveFeedNames(TS.views.lastPlan).slice().sort(), ['Carrefour', 'Monoprix']);
    assert.match(honest, /^Prices come from what you and Hubby recorded and prices you saved from the websites of (Carrefour and Monoprix|Monoprix and Carrefour) \(indicative\) — no live shop catalogue is connected\.$/);
    ['i2', 'i3'].forEach((id) => S.remove('listItems', id)); ['pg1', 'pg2'].forEach((id) => S.remove('prices', id));
  });
});

test('A2b-17: price form — a new local shop keeps its type and place; its prices say "Entered by you", never official', () => {
  const { click, submit, S, toasts } = loadUi();
  click['add-price'](el({ 'data-pid': 'sug' }));
  const f = formOf(ui.sheet.html);
  assert.match(f.html, /<select class="input" name="newSellerType">[\s\S]*<option value="local" selected>Local shop<\/option>/);
  assert.match(f.html, /name="newSellerPlace" value="" placeholder="e\.g\. near the pharmacy">/);
  assert.match(f.html, /Prices you enter stay yours: they are never shown as a shop’s official price\./);
  const sources = /<select class="input" name="source">([\s\S]*?)<\/select>/.exec(f.html)[1];
  assert.deepEqual(sources.match(/value="[^"]*"/g), ['value="verified"', 'value="receipt"', 'value="user"', 'value="estimate"'], 'the form never offers a published source');
  assert.equal(f.data.date, U.isoDate(new Date()), 'date seen: today by default, editable');
  Object.assign(f.data, { sellerId: '__new', newSeller: 'Boucherie Ali', newSellerType: 'butcher', newSellerPlace: 'Rue de Marseille, next to the bakery', price: '1.2', packQty: '1', packUnit: 'kg', date: ui.day(-1) });
  submit['price-add'](f);
  const shop = S.all('sellers').find((s) => s.name === 'Boucherie Ali');
  assert.deepEqual([shop.type, shop.locationNote], ['butcher', 'Rue de Marseille, next to the bakery']);
  const r = S.all('prices').find((x) => x.productId === 'sug' && x.sellerId === shop.id);
  assert.deepEqual([r.price, r.packQty, r.packUnit, r.date, r.source], [1.2, 1, 'kg', ui.day(-1), 'verified']);
  assert.equal(toasts[toasts.length - 1].text, 'Price saved (Entered by you · yesterday)');
  const s = section(open('sug'));
  assert.match(s, /Boucherie Ali[\s\S]*<span class="chip ">Entered by you · yesterday<\/span><\/div><div class="pmeta src-meta">seen on the shelf \/ label · Rue de Marseille, next to the bakery<\/div>/);
  // the same shop again: not a second shop, its place kept
  click['add-price'](el({ 'data-pid': 'sug' }));
  const g = formOf(ui.sheet.html);
  Object.assign(g.data, { sellerId: '__new', newSeller: 'boucherie ali', newSellerType: 'local', newSellerPlace: 'elsewhere', price: '1.3' });
  submit['price-add'](g);
  assert.equal(S.all('sellers').filter((x) => U.key(x.name) === U.key('Boucherie Ali')).length, 1);
  assert.equal(S.get('sellers', shop.id).locationNote, 'Rue de Marseille, next to the bakery');
  // an unknown type is a local shop; no name: nothing saved
  click['add-price'](el({ 'data-pid': 'sug' }));
  const k = formOf(ui.sheet.html);
  Object.assign(k.data, { sellerId: '__new', newSeller: '', price: '1' });
  const n = S.all('sellers').length;
  submit['price-add'](k);
  assert.equal(toasts[toasts.length - 1].text, 'Enter the shop name');
  Object.assign(k.data, { newSeller: 'Hanout', newSellerType: 'castle' });
  submit['price-add'](k);
  assert.equal(S.all('sellers').length, n + 1);
  assert.equal(S.all('sellers').find((x) => x.name === 'Hanout').type, 'local');
  // a published source cannot be typed in by hand
  click['add-price'](el({ 'data-pid': 'sug' }));
  const o = formOf(ui.sheet.html);
  const count = S.all('prices').length;
  Object.assign(o.data, { price: '2', source: 'official' });
  submit['price-add'](o);
  assert.equal(toasts[toasts.length - 1].text, 'Choose where you saw this price');
  assert.equal(S.all('prices').length, count);
  S.all('prices').filter((x) => x.productId === 'sug').forEach((x) => S.remove('prices', x.id));
});

test('A2b-18: price form — a promotion can start later (promo.validFrom): "Not active yet", counted from its first day', () => {
  const { click, submit, S, toasts, day } = loadUi();
  click['add-price'](el({ 'data-pid': 'sug' }));
  const f = formOf(ui.sheet.html);
  assert.match(f.html, /<label>Promotion starts \(optional\)<\/label><input class="input" name="validFrom" value="" type="date">/);
  assert.match(f.html, /Blank = treated as ended 14 days after the date seen\. With a start day, that many days after it\./);
  Object.assign(f.data, { sellerId: 'aziza', price: '2.1', packQty: '1', packUnit: 'kg', promoKind: 'discount', refPrice: '2.6', validFrom: day(4), expires: day(2) });
  const count = S.all('prices').length;
  submit['price-add'](f);
  assert.equal(toasts[toasts.length - 1].text, 'The promotion must start before it ends');
  assert.equal(S.all('prices').length, count);
  f.data.expires = day(10);
  submit['price-add'](f);
  const r = S.all('prices').find((x) => x.productId === 'sug' && x.promo);
  assert.deepEqual([r.promo.kind, r.promo.validFrom, r.promo.expires, r.promo.refPrice], ['discount', day(4), day(10), 2.6]);
  assert.equal(toasts[toasts.length - 1].text, 'Price saved · Not active yet · from ' + P.dayText(day(4)) + ' — counted from that day');
  assert.equal(P.status(r, new Date(), 'pantry').kind, 'upcoming');
  // editing it shows its start; clearing the start makes it run now
  click['price-edit'](el({ 'data-id': r.id }));
  const g = formOf(ui.sheet.html);
  assert.equal(g.data.validFrom, day(4));
  g.data.validFrom = '';
  submit['price-add'](g);
  assert.equal(S.get('prices', r.id).promo.validFrom, undefined);
  assert.match(toasts[toasts.length - 1].text, /^Price updated/);
  S.remove('prices', r.id);
});

test('A2b-19: price form — a price read online keeps its source only while it says what was published', () => {
  const { click, submit, S, toasts, day, ago } = loadUi();
  S.put('prices', { id: 'opp', productId: 'sug', sellerId: 'aziza', brand: 'Sucre Tunisie', price: 1.9, packQty: 1, packUnit: 'kg', date: day(0), source: 'official', feed: 'aziza', retailer: 'aziza', sku: '88',
    title: 'Sucre blanc 1kg', url: 'https://www.aziza.tn/p/88', checkedAt: ago(60), validFrom: day(-2), validTo: day(4), promo: { kind: 'conditional', refPrice: 2.3, condition: 'with the Aziza card', met: false, loyalty: 'Aziza card', days: [5] }, createdAt: 60 });
  click['price-edit'](el({ 'data-id': 'opp' }));
  const f = formOf(ui.sheet.html);
  assert.equal(f.data.source, 'official');
  assert.match(f.html, /<option value="official" selected>Official price — as published by Aziza \(Aziza catalogue\)<\/option>/);
  assert.match(f.html, /Read online\. A different price, pack, date or promotion is your own price: choose where you saw it\./);
  // ticking "We qualify" (and a note) keeps it official, with what the form does not show (card, weekdays)
  Object.assign(f.data, { promoMet: true, note: 'we have the card' });
  submit['price-add'](f);
  let r = S.get('prices', 'opp');
  assert.deepEqual([r.source, r.price, r.promo.met, r.promo.loyalty, r.promo.days, r.note, r.feed, r.url], ['official', 1.9, true, 'Aziza card', [5], 'we have the card', 'aziza', 'https://www.aziza.tn/p/88']);
  assert.match(toasts[toasts.length - 1].text, /^Price updated/);
  // another price under the published source: refused
  click['price-edit'](el({ 'data-id': 'opp' }));
  const g = formOf(ui.sheet.html);
  const count = S.all('prices').length;
  g.data.price = '1.5';
  submit['price-add'](g);
  assert.equal(toasts[toasts.length - 1].text, 'This price was read online — for another price, pack, date or promotion, choose where you saw it (shelf, receipt…)');
  assert.equal(S.get('prices', 'opp').price, 1.9);
  g.data.price = '1.9'; g.data.sellerId = 'carrefour';
  submit['price-add'](g);
  assert.equal(S.get('prices', 'opp').sellerId, 'aziza', 'not moved to another shop');
  // the same, as your own price: a new record; the published one stays as it was
  Object.assign(g.data, { price: '1.5', sellerId: 'aziza', source: 'verified', promoKind: '' });
  submit['price-add'](g);
  assert.equal(S.all('prices').length, count + 1);
  r = S.get('prices', 'opp');
  assert.deepEqual([r.price, r.source], [1.9, 'official']);
  const mine = S.all('prices').find((x) => x.productId === 'sug' && x.id !== 'opp');
  assert.deepEqual([mine.price, mine.source, mine.feed, mine.url], [1.5, 'verified', undefined, undefined]);
  assert.equal(toasts[toasts.length - 1].text, 'Price saved (Verified · today) · the price read online is kept');
  S.all('prices').filter((x) => x.productId === 'sug').forEach((x) => S.remove('prices', x.id));
});

test('A2b-20: every new action, change and form of the item sheet and settings has a handler (no decorative buttons)', () => {
  const { click, change, submit } = loadUi();
  const { pf } = fakeFeed();
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES }, promos: { checkFor: () => ({ lines: ['x'] }) } }, () => {
    const pages = [open('oil'), open('sug')];
    click['open-settings'](el({})); pages.push(ui.sheet.html);
    click['add-price'](el({ 'data-pid': 'oil' })); pages.push(ui.sheet.html);
    const missing = [];
    pages.forEach((html) => {
      (html.match(/data-action="[^"]+"/g) || []).forEach((m) => { const n = m.slice(13, -1); if (!click[n]) missing.push('click ' + n); });
      (html.match(/data-change="[^"]+"/g) || []).forEach((m) => { const n = m.slice(13, -1); if (!change[n]) missing.push('change ' + n); });
      (html.match(/data-form="[^"]+"/g) || []).forEach((m) => { const n = m.slice(11, -1); if (!submit[n]) missing.push('form ' + n); });
    });
    assert.deepEqual(missing, []);
    // "Open ↗" opens the page in the browser, only http(s)
    click['ext-link'](el({ 'data-url': 'https://www.aziza.tn/p/6191' }));
    assert.equal(ui.opened, 'https://www.aziza.tn/p/6191');
  });
  const { S } = ui;
  S.put('prices', { id: 'js', productId: 'sug', sellerId: 'aziza', price: 1, packQty: 1, packUnit: 'kg', date: ui.day(0), source: 'official', feed: 'aziza', url: 'javascript:alert(1)', checkedAt: ui.ago(5), createdAt: 70 });
  assert.ok(!/javascript:/.test(open('sug')), 'a page that is not http(s) is not linked');
  S.remove('prices', 'js');
});

test('A2b-21: the Promotion check shows track C\'s facts when it gives no lines (validity, card, quantity, real saving)', () => {
  loadUi();
  const deal = { title: 'Lilia −20%', sellerId: 'aziza', validTo: ui.day(3), loyalty: 'Aziza card', met: false, minQty: 2, needOk: false, saving: 0.8, altSellerId: 'carrefour' };
  const fake = Object.assign({}, deal, { title: 'Afia 2+1', sellerId: 'mg', validTo: null, loyalty: null, minQty: 3, needOk: true, saving: undefined, verdict: 'fake' });
  withFakes({ promos: { checkFor: () => ({ deals: [deal, fake] }) } }, () => {
    assert.match(section(open('oil')), new RegExp('<div class="src-check"><b>Promotion check</b><div>Lilia −20% · Aziza: valid until ' + P.dayText(ui.day(3)) +
      ' · needs Aziza card · buy at least 2, more than you need · real saving 0\\.800 DT against Carrefour</div><div>Afia 2\\+1 · MG: buy at least 3 · not a real discount</div></div>'));
  });
  withFakes({ promos: { checkFor: () => [{ text: 'With the Aziza card you pay 3.360 DT (you have it).' }, 'Valid until Sunday.'] } }, () => {
    assert.match(section(open('oil')), /<b>Promotion check<\/b><div>With the Aziza card you pay 3\.360 DT \(you have it\)\.<\/div><div>Valid until Sunday\.<\/div><\/div>/);
  });
  withFakes({ promos: { checkFor: () => ({}) } }, () => { assert.ok(!/Promotion check/.test(open('oil')), 'nothing to say: no block'); });
});

// ---------------------------------------------------------------- review fixes (independent review of track A2b)
const last = () => ui.toasts[ui.toasts.length - 1].text;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

test('A2b-R1 (review): a single-day published price is never today\'s official price on another day; multi-buys keep the shelf price', () => {
  // catalogue 22 Dec – 1 Jan with two Fridays (25 Dec, 1 Jan); NOW = Saturday 26 Dec
  const fri = official({ price: 3.2, promo: { kind: 'discount', refPrice: 4.4, days: [5], validFrom: '2026-12-22', expires: '2027-01-01' }, validFrom: '2026-12-22', validTo: '2027-01-01' });
  const s = st(fri);
  assert.deepEqual(brief(s), ['upcoming', false, 'Not active today · Fri only · next 1 Jan 2027']);
  assert.deepEqual([s.weight, s.from], [0, '2027-01-01']);
  assert.equal(P.nextPromoDay(fri, NOW, 'pantry'), '2027-01-01');
  assert.equal(st(fri, new Date(2027, 0, 1, 9)).label, 'Verified promotion · today only', 'its next Friday (its last day)');
  // a card price on a day it does not run: the same; the plan never uses the Friday price on Saturday
  const card = official({ price: 3.0, promo: { kind: 'conditional', refPrice: 4.4, condition: 'Aziza card', loyalty: 'Aziza card', days: [5], expires: '2027-01-01' }, validFrom: '2026-12-22', validTo: '2027-01-01' });
  assert.deepEqual(brief(st(card)).slice(0, 2), ['upcoming', false]);
  P.latestOffers([fri, card], NOW, 'pantry').forEach((o) => assert.ok(!(o.status.current && (o.effPackPrice === 3.2 || o.effPackPrice === 3.0)), 'no current offer at a Friday price'));
  // a reduced price whose promotion ended before its catalogue: an old price, not the shop's current one
  const ended = official({ price: 3.2, promo: { kind: 'discount', refPrice: 4.4, expires: '2026-12-25' }, validFrom: '2026-12-22', validTo: '2026-12-31' });
  assert.deepEqual(brief(st(ended)), ['historical', false, 'Old price · promotion ended 25 Dec']);
  // a multi-buy on another day: its shelf price is still the shop's price
  const mb = official({ price: 2.5, promo: { kind: 'multibuy', multiQty: 2, multiPrice: 4, days: [5] }, validFrom: '2026-12-22', validTo: '2026-12-31' });
  assert.deepEqual(brief(st(mb)), ['official', true, 'Official price · Aziza catalogue · checked 2 h ago']);
  // the household's own prices keep their meaning (when they were seen), whatever the weekday
  assert.equal(st(rec({ price: 3.2, promo: { kind: 'discount', refPrice: 4.4, days: [5] } })).label, 'Verified · today');
  // the weekday of an ISO time is the phone's local day (as dayOf), not the UTC date
  const sat0030 = new Date(2026, 11, 26, 0, 30);
  assert.equal(P.promoActive(fri, sat0030.toISOString(), 'pantry'), false);
  assert.equal(P.promoActive(fri, sat0030, 'pantry'), false);
  assert.equal(P.promoActive(fri, new Date(2026, 11, 25, 23, 30).toISOString(), 'pantry'), true);
});

test('A2b-R2 (review): item sheet — a single-day price on another day shows as "Not active today", never as a current official price', () => {
  const { S, day, ago } = loadUi();
  const wd = (new Date().getDay() + 2) % 7;
  S.put('products', { id: 'egg', name: 'Eggs', category: 'pantry' });
  S.put('prices', { id: 'wk1', productId: 'egg', sellerId: 'aziza', brand: 'Ovo', price: 3.9, packQty: 12, packUnit: 'unit', date: day(0), source: 'official', feed: 'aziza', retailer: 'aziza', sku: '55',
    title: 'Oeufs Ovo x12', url: 'https://www.aziza.tn/p/55', checkedAt: ago(30), validFrom: day(-3), validTo: day(10), promo: { kind: 'discount', refPrice: 4.6, days: [wd], validFrom: day(-3), expires: day(10) }, createdAt: 90 });
  const { pf } = fakeFeed({ stateFor: () => ({}) });
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    const html = open('egg'), s = section(html);
    const label = 'Not active today · ' + WD[wd] + ' only · next ' + P.dayText(day(2));
    assert.match(s, new RegExp('<div class="offer src-row src-upcoming">[\\s\\S]*?<span class="chip ">' + label + '</span>[\\s\\S]*?<div class="price">3\\.900 DT'));
    assert.ok(!/<span class="chip green">[^<]*<\/span>[\s\S]{0,400}3\.900 DT/.test(html.replace(/src-upcoming[\s\S]*?<\/small><\/div><\/div>/g, '')), 'the single-day price is never green');
    // the Aziza row is the catalogue's stated normal price, as an estimate, saying why
    assert.match(s, /Aziza <span class="small muted">Ovo · 12 units<\/span><\/div><div class="chips" style="margin-top:3px"><span class="chip warn">Tag price, not seen<\/span>/);
    assert.match(s, /its promotion is not valid today — regular price/);
    assert.match(html.slice(html.indexOf('<summary>Price history')), new RegExp('<span class="chip ">' + label + '</span>'));
  });
  S.remove('prices', 'wk1');
});

test('A2b-R3 (review): the Promotion check reads track C\'s checks ({ label, text, ok } lines, its summary) and odd data never breaks the sheet', () => {
  loadUi();
  const c = { productId: 'oil', onList: true, text: 'Best: Huile Lilia 1L at Aziza saves 0.84 DT.', checks: [{ sellerId: 'aziza', shop: 'Aziza', title: 'Huile Lilia 1L', text: '−20% · 3.360 DT instead of 4.200 DT', verdict: 'genuine',
    lines: [{ label: 'Validity', text: 'Valid until 31 Dec (4 days left)', ok: true }, { label: 'Card', text: 'Only with Aziza card — not counted until you tick “We qualify”', ok: false }, { label: 'Real saving', text: '0.84 DT (20%) against Carrefour at 4.200 DT/L', ok: true }] }] };
  withFakes({ promos: { checkFor: () => c } }, () => {
    const s = section(open('oil'));
    assert.ok(!/object Object/.test(s), 'no "[object Object]"');
    assert.match(s, /<div class="src-check"><b>Promotion check<\/b><div class="src-check-sum">Best: Huile Lilia 1L at Aziza saves 0\.84 DT\.<\/div><div class="src-check-head">Aziza · Huile Lilia 1L: −20% · 3\.360 DT instead of 4\.200 DT<\/div><div>Validity: Valid until 31 Dec \(4 days left\)<\/div><div class="src-check-no">Card: Only with Aziza card — not counted until you tick “We qualify”<\/div><div>Real saving: 0\.84 DT \(20%\) against Carrefour at 4\.200 DT\/L<\/div><\/div>/);
  });
  // two promotions with the same line each keep it (one heading each)
  const two = { checks: [c.checks[0], Object.assign({}, c.checks[0], { shop: 'MG', title: 'Huile MG 1L' })] };
  withFakes({ promos: { checkFor: () => two } }, () => { assert.equal((section(open('oil')).match(/Validity: Valid until 31 Dec/g) || []).length, 2); });
  // nothing to judge: C's own words
  withFakes({ promos: { checkFor: () => ({ checks: [], text: 'No promotion on the prices recorded for this product.' }) } }, () => {
    assert.match(section(open('oil')), /<b>Promotion check<\/b><div class="src-check-sum">No promotion on the prices recorded for this product\.<\/div><\/div>/);
  });
  // data in another shape: the block is left out, the sheet still opens
  [{ checks: 'oops', lines: 'abc' }, { items: { a: 1 } }, { checks: [{ lines: [null, { label: 'X' }] }] }, 42].forEach((odd) => {
    withFakes({ promos: { checkFor: () => odd } }, () => {
      const s = section(open('oil'));
      assert.match(s, /src-row/);
      assert.ok(!/object Object/.test(s));
    });
  });
  withFakes({ promos: { checkFor: () => 42 } }, () => { assert.match(section(open('oil')), /<b>Promotion check<\/b><div>42<\/div>/); });
});

test('A2b-R4 (review): per-retailer lines never show a raw state, a stale "off", or a shop the household removed', () => {
  const { S } = loadUi();
  const f = fakeFeed({ stateFor: () => ({ aziza: { at: ui.ago(60), result: 'busy' }, mg: { at: ui.ago(60), result: 'some-new-code' } }) });
  withFakes({ pricefeed: f.pf, sources: { list: () => SOURCES } }, () => {
    const s = section(open('sug'));
    assert.match(s, /<p>Aziza: not checked: too many checks at once · tried 1 h ago — try again in a moment<\/p>/);
    assert.match(s, /<p>MG: could not be checked · tried 1 h ago — try again later<\/p>/);
    assert.ok(!/some-new-code|: busy/.test(s));
  });
  // switched off when last tried, on again now: not said to be off
  const g = fakeFeed({ stateFor: () => ({ aziza: { at: ui.ago(60), result: 'off', note: 'Turned off on this phone' } }) });
  withFakes({ pricefeed: g.pf, sources: { list: () => SOURCES } }, () => {
    assert.match(section(open('sug')), /<p>Aziza: not checked since it was switched on<\/p>/);
  });
  // a chain the household removed has no line, whatever its last state
  const mono = S.get('sellers', 'monoprix');
  S.remove('sellers', 'monoprix');
  const h = fakeFeed({ stateFor: () => ({ monoprix: { at: ui.ago(60), result: 'blocked' } }) });
  try {
    withFakes({ pricefeed: h.pf, sources: { list: () => SOURCES } }, () => { assert.ok(!/Monoprix:/.test(section(open('sug')))); });
  } finally { S.put('sellers', Object.assign({}, mono, { deleted: false })); }
});

test('A2b-R5 (review): Settings — no "Online prices" card without the price feed; Open Prices kept apart by the sources table is listed', () => {
  const { click, change, toasts } = loadUi();
  // a sources table but no price feed: nothing is read, so nothing is claimed
  withFakes({ pricefeed: null, sources: { list: () => SOURCES } }, () => {
    click['open-settings'](el({}));
    assert.ok(!/set-online|feed-enable|read automatically/.test(ui.sheet.html));
    assert.match(ui.sheet.html, /There is no live connection to any shop’s catalogue\.<\/p>/);
  });
  const { pf, off } = fakeFeed();
  const community = () => ({ id: 'openprices', name: 'Open Prices', feed: 'openprices', prices: 'community', promos: 'none', branches: 'none', note: 'Shared by shoppers (test).' });
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES, community } }, () => {
    click['open-settings'](el({}));
    const html = ui.sheet.html;
    assert.match(html, /<span class="pname">Open Prices<\/span><span class="pmeta">community prices, shown as old dated prices<\/span><span class="pmeta">Shared by shoppers \(test\)\.<\/span><\/div><label class="check-row src-toggle"><input type="checkbox" data-change="feed-enable" data-feed="openprices" checked> Read<\/label>/);
    assert.match(html, /Prices shared on Open Prices are shown as old, dated prices\./);
    assert.equal((html.match(/data-feed="openprices"/g) || []).length, 1);
    // only the community prices read: still no connection to any shop's catalogue
    off.aziza = true; off.mg = true;
    click['open-settings'](el({}));
    assert.match(ui.sheet.html, /There is no live connection to any shop’s catalogue: every shop has only the prices you see\.<\/p>/);
    change['feed-enable'](el({ 'data-feed': 'openprices' }, { checked: false }));
    assert.equal(toasts[toasts.length - 1].text, 'Open Prices (community prices) is no longer read online on this phone');
    click['open-settings'](el({}));
    assert.match(ui.sheet.html, /<p>Prices come only from what you record \(shelf, receipt, memory or estimate\)\. Each price shows where it came from and how old it is; old prices are flagged, never shown as current\. There is no live connection to any shop’s catalogue\.<\/p>/);
  });
  // a list that is not a list: no card, no error
  withFakes({ pricefeed: pf, sources: { list: () => ({ aziza: 1 }) } }, () => { click['open-settings'](el({})); assert.ok(!/set-online/.test(ui.sheet.html)); });
});

test('A2b-R6 (review): "Check prices now" — not offered with every feed off; a slow check is not called a failure; the best price keeps its status', () => {
  const { click } = loadUi();
  const f = fakeFeed();
  f.off.aziza = true; f.off.mg = true;
  withFakes({ pricefeed: f.pf, sources: { list: () => SOURCES } }, () => {
    assert.ok(!/data-action="feed-check"/.test(section(open('oil'))), 'no check that would read nothing');
    click['feed-check'](el({ 'data-pid': 'oil' }));
    assert.equal(f.calls.check.length, 0);
    assert.equal(last(), 'Reading prices online is switched off on this phone (Settings › Online prices)');
  });
  const g = fakeFeed();
  withFakes({ pricefeed: g.pf, sources: { list: () => SOURCES } }, () => {
    open('oil');
    const realSet = globalThis.setTimeout, timers = [];
    globalThis.setTimeout = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
    try { click['feed-check'](el({ 'data-pid': 'oil' })); } finally { globalThis.setTimeout = realSet; }
    const minute = timers.filter((t) => t.ms === 60000)[0];
    assert.ok(minute, 'a one-minute guard');
    minute.fn();
    assert.equal(last(), 'Still checking the prices of Sunflower oil — what is found will show in its sheet');
    assert.match(open('oil'), />Check prices now<\/button>/, 'the button is free again');
    g.calls.check[0].cb({ productId: 'oil', shops: 1, promos: 0, best: { sellerId: 'mg', price: 4.35, unitLabel: '4.350 DT/L', statusLabel: 'Website price · indicative · checked just now' }, failed: [{ feed: 'aziza', result: 'busy' }], blocked: [] });
    assert.equal(last(), 'Prices found online for Sunflower oil at 1 shop · best 4.350 DT (4.350 DT/L) at MG (Website price · indicative) · 1 source could not be checked', 'the late answer is still said');
    // nothing found while a source was not read: never "none found — add one"
    click['feed-check'](el({ 'data-pid': 'sug' }));
    g.calls.check[1].cb({ productId: 'sug', shops: 0, promos: 0, best: null, failed: [{ feed: 'mg', result: 'error' }, { feed: 'carrefour', result: 'native-only' }], blocked: [] });
    assert.equal(last(), 'No price found online for Sugar · 1 source could not be checked');
    // a second check started after the first was freed is not freed by the first one's answer
    click['feed-check'](el({ 'data-pid': 'oil' }));
    assert.match(open('oil'), /data-action="feed-check" data-pid="oil" disabled>/);
  });
});

test('A2b-R7 (review): "Best per …" leaves out a card price kept only because no regular price is known', () => {
  const { S, day } = loadUi();
  S.put('products', { id: 'ric', name: 'Rice', category: 'pantry' });
  S.put('prices', { id: 'rc-a', productId: 'ric', sellerId: 'aziza', brand: 'Riz A', price: 2.0, packQty: 1, packUnit: 'kg', date: day(-1), source: 'verified', promo: { kind: 'conditional', condition: 'with the Aziza card', met: false }, createdAt: 95 });
  S.put('prices', { id: 'rc-c', productId: 'ric', sellerId: 'carrefour', brand: 'Riz A', price: 2.6, packQty: 1, packUnit: 'kg', date: day(-1), source: 'verified', createdAt: 96 });
  S.put('prices', { id: 'rc-m', productId: 'ric', sellerId: 'monoprix', brand: 'Riz A', price: 2.4, packQty: 1, packUnit: 'kg', date: day(-1), source: 'verified', createdAt: 97 });
  withFakes({ pricefeed: null, sources: null }, () => {
    const s = section(open('ric'));
    assert.match(s, /<div class="src-best"><b>Best per kg: Monoprix · Riz A 1 kg<\/b>/);
  });
  ['rc-a', 'rc-c', 'rc-m'].forEach((id) => S.remove('prices', id));
});

test('A2b-R8 (review): check times are rounded to the unit shown (never "60 min ago" or "24 h ago")', () => {
  const t0 = new Date(2026, 11, 26, 12, 0);
  const minus = (ms) => new Date(t0.getTime() - ms).toISOString();
  assert.equal(P.checkedText(minus(59.7 * 60000), t0), 'checked 1 h ago');
  assert.equal(P.checkedText(minus(59.4 * 60000), t0), 'checked 59 min ago');
  assert.equal(P.checkedText(minus(60 * 60000 - 3), t0), 'checked 1 h ago');
  assert.equal(P.checkedText(minus(23.8 * 3600000), t0), 'checked yesterday');
  assert.equal(P.checkedText(minus(23.4 * 3600000), t0), 'checked 23 h ago');
});

test('A2b-R9 (review): a catalogue item announced for later keeps its own source (a website price is not shown as the shop\'s official one)', () => {
  const { S, day, ago } = loadUi();
  S.put('products', { id: 'oil9', name: 'Oil', category: 'pantry' });
  const item = (o) => Object.assign({ retailer: 'mg', title: 'HUILE 1L', brand: 'Lilia', packQty: 1, packUnit: 'l', price: 4.1, validFrom: day(3), validTo: day(9), fetchedAt: ago(30) }, o);
  const { pf } = fakeFeed({ stateFor: () => ({}), upcomingFor: () => [item({ feed: 'mg', sku: 'w1', source: 'online' }), item({ feed: 'openprices', sku: 'c1', source: 'community', retailer: 'aziza', price: 4.2 })] });
  withFakes({ pricefeed: pf, sources: { list: () => SOURCES } }, () => {
    const ups = section(open('oil9')).match(/<div class="offer src-row src-upcoming">[\s\S]*?<\/small><\/div><\/div>/g) || [];
    assert.equal(ups.length, 2);
    const web = ups.filter((u) => /MG/.test(u))[0], comm = ups.filter((u) => /Aziza/.test(u))[0];
    assert.ok(web && comm, 'both rows');
    assert.match(comm, /shared by Open Prices contributors/);
    assert.ok(!/shared by Open Prices/.test(web));
    assert.ok(!/class="chip green"/.test(web + comm), 'nothing announced for later is green');
  });
  const P9 = TS.prices;
  // the record built for the status keeps the source the online check wrote
  assert.equal(P9.isFeedSource('online') && P9.isFeedSource('community'), true);
});
