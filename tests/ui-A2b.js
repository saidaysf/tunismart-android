// Track A2b browser check (modelled on ui-smoke.js): the item sheet's "Prices and sources", Settings › Online prices and the
// Plan's honesty line, at phone size and at 320 px, with synthetic prices and fake price-feed / sources / promotion modules.
// Usage: node tools/serve.js 18773 & ; BASE=http://127.0.0.1:18773/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-A2b.js <screenshot dir>
// Nothing leaves the machine: only BASE is served, Open Food Facts is mocked, every other host is aborted.
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const MOCKS = require('./fixtures/ui-mocks.js');
const BASE = process.env.BASE || 'http://127.0.0.1:18773/';
const OUT = process.argv[2] || path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }
const PIXEL = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'img', 'banner.jpg'));

// Fakes of the other tracks' modules and synthetic prices (no retailer data: invented titles, round prices).
function install() {
  const TS = window.TS, S = TS.store, U = TS.util, pid = 'a2b_p';
  S.put('products', { id: pid, name: 'Test sunflower oil', category: 'pantry' });
  S.put('listItems', { id: 'a2b_i', listId: TS.actions.activeListId(), productId: pid, name: 'Test sunflower oil', qty: 2, unit: 'l', position: -1 });
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const day = (n) => U.isoDate(U.addDays(new Date(), n));
  window.__calls = { check: [], enabled: [] };
  const off = {};
  TS.sources = { list: () => [
    { id: 'aziza', name: 'Aziza', feed: 'aziza', prices: 'auto', promos: 'auto', branches: 'retailer', note: 'Weekly catalogue (test data).' },
    { id: 'mg', name: 'MG', feed: 'mg', prices: 'indicative', promos: 'flyer', branches: 'retailer', note: 'Website prices are indicative (test data).' },
    { id: 'carrefour', name: 'Carrefour', feed: 'carrefour', prices: 'none', promos: 'flyer', branches: 'retailer', note: 'Flyers only (test data).' },
    { id: 'monoprix', name: 'Monoprix', feed: null, prices: 'none', promos: 'none', branches: 'osm', note: 'Its website blocks automated reading — add a price you saw' }] };
  TS.pricefeed = {
    stateFor: () => ({ aziza: { at: ago(120), result: 'ok', n: 1 }, mg: { at: ago(120), result: 'ok', n: 1 } }),
    checkProduct: (p, opts, done) => { window.__calls.check.push([p, opts]); setTimeout(() => done({ productId: p, shops: 2, promos: 1, best: { sellerId: 'aziza', price: 1.2, unitLabel: '1.200 DT/L' }, failed: [], blocked: ['monoprix'] }), 100); },
    enabled: (f) => !off[f], setEnabled: (f, on) => { window.__calls.enabled.push([f, on]); off[f] = !on; },
    upcomingFor: () => [{ feed: 'aziza', retailer: 'aziza', sku: 'T2', title: 'Test product announced in a later catalogue, a very long published name 1L', brand: 'Testbrand', packQty: 1, packUnit: 'l', price: 1.1, promo: { kind: 'discount', refPrice: 1.4 }, validFrom: day(3), validTo: day(9), url: 'https://www.aziza.tn/test/2', fetchedAt: ago(30) }],
    flyers: () => [{ retailer: 'carrefour', title: 'Carrefour flyer', validFrom: day(-5), validTo: day(9), url: 'https://view.publitas.com/test/flyer/' }]
  };
  TS.promos = Object.assign(TS.promos || {}, { checkFor: () => ({ lines: ['Testbrand −15% at Aziza until ' + TS.prices.dayText(day(3)) + ': real saving 0.300 DT against Carrefour, your usual shop'] }) });
  const base = { productId: pid, brand: 'Testbrand', variant: '', packQty: 1, packUnit: 'l', loose: false };
  S.put('prices', Object.assign({}, base, { id: 'a2b_off', sellerId: 'aziza', price: 1.2, date: day(0), source: 'official', feed: 'aziza', retailer: 'aziza', sku: 'T1',
    title: 'Test product as published by the shop, with a rather long name to check wrapping 1L', url: 'https://www.aziza.tn/test/1', checkedAt: ago(120), validFrom: day(-3), validTo: day(4), createdAt: Date.now() }));
  S.put('prices', Object.assign({}, base, { id: 'a2b_mg', sellerId: 'mg', price: 1.25, date: day(0), source: 'online', feed: 'mg', retailer: 'mg', indicative: true, title: 'TEST PRODUCT 1L', url: 'https://mg.tn/test/1', checkedAt: ago(25), createdAt: Date.now() }));
  S.put('prices', Object.assign({}, base, { id: 'a2b_rc', sellerId: 'carrefour', price: 1.5, date: day(-3), source: 'receipt', createdAt: Date.now() }));
  S.put('prices', Object.assign({}, base, { id: 'a2b_sk', sellerId: 'souk', brand: '', price: 2.6, packQty: 2, date: day(-1), source: 'verified', createdAt: Date.now() }));
}

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [];
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE)) return route.continue();
    if (u.includes('search.openfoodfacts.org/search')) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ hits: [] }) });
    if (u.includes('images.openfoodfacts.org')) return route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*' }, body: PIXEL });
    // the merged app's own price-feed start pass, should it run before the fakes are installed: shared synthetic answers
    const m = MOCKS.answer(u, { postData: route.request().postData() });
    if (m) return route.fulfill(m);
    console.log('UNMOCKED ' + u);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });
  const overflow = () => page.evaluate(() => {
    const b = document.getElementById('sheetBody'), rows = [].slice.call(document.querySelectorAll('#sheetBody .src-row, #sheetBody .src-set, #sheetBody .offer'));
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, sheet: b ? b.scrollWidth - b.clientWidth : 0,
      rows: rows.reduce((m, r) => Math.max(m, r.scrollWidth - r.clientWidth), 0) };
  });
  const wired = () => page.evaluate(() => {
    const reg = TS.ui.handlerNames(), out = [];
    document.querySelectorAll('#sheetBody [data-action]').forEach((e) => { if (reg.click.indexOf(e.getAttribute('data-action')) === -1) out.push('click:' + e.getAttribute('data-action')); });
    document.querySelectorAll('#sheetBody [data-change]').forEach((e) => { if (reg.change.indexOf(e.getAttribute('data-change')) === -1) out.push('change:' + e.getAttribute('data-change')); });
    document.querySelectorAll('#sheetBody [data-form]').forEach((e) => { if (reg.submit.indexOf(e.getAttribute('data-form')) === -1) out.push('form:' + e.getAttribute('data-form')); });
    return out;
  });

  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  await page.waitForTimeout(300);
  const pid = 'a2b_p';
  await page.evaluate(install);

  // item sheet (a test product on the list, opened as from its row)
  await page.evaluate(() => TS.sheets.openProduct('a2b_p', 'a2b_i'));
  await page.waitForSelector('#sheetBack.show');
  await page.waitForTimeout(300);
  const text = await page.textContent('#sheetBody');
  ok('item sheet has Prices and sources with one row per shop', (await page.locator('#sheetBody .src-row').count()) >= 5, (await page.locator('#sheetBody .src-row').count()) + ' rows');
  ok('official, website, local and upcoming statuses are shown', /Official price · Aziza catalogue · checked 2 h ago/.test(text) && /Website price · indicative · checked 25 min ago/.test(text) && /Entered by you · yesterday/.test(text) && /Not active yet · from/.test(text));
  ok('best per unit, promotion check and feed lines', /Best per L: Aziza/.test(text) && /Promotion check/.test(text) && /Monoprix: no price online — add one you saw/.test(text));
  ok('item sheet controls all have handlers', (await wired()).length === 0, (await wired()).join(', '));
  await shot('a2b-01-item-sheet');
  await page.evaluate(() => { const s = document.querySelector('#sheetBody .src-card'); if (s) s.scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(150);
  await shot('a2b-02-prices-and-sources');
  await page.click('#sheetBody [data-action="feed-check"]');
  await page.waitForTimeout(400);
  const calls = await page.evaluate(() => window.__calls.check);
  ok('Check prices now asks the price feed (manual)', calls.length === 1 && calls[0][0] === pid && calls[0][1].reason === 'manual', JSON.stringify(calls));
  ok('its result is said in a toast', /Prices found online for .* at 2 shops · 1 promotion · best 1\.200 DT \(1\.200 DT\/L\) at Aziza · Monoprix: no price online/.test(await page.textContent('#toastText')), await page.textContent('#toastText'));
  await page.click('#sheetBody input[data-change="feed-watch"]');
  await page.waitForTimeout(200);
  ok('Watch promotions sets the product', await page.evaluate((p) => TS.store.get('products', p).watchPromos === true, pid) && /are watched/.test(await page.textContent('#toastText')));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(250);
  const o1 = await overflow();
  ok('item sheet: no horizontal overflow at 320 px', o1.page <= 0 && o1.sheet <= 0 && o1.rows <= 1, JSON.stringify(o1));
  await page.evaluate(() => { const s = document.querySelector('#sheetBody .src-card'); if (s) s.scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(150);
  await shot('a2b-03-prices-and-sources-320');

  // settings
  await page.evaluate(() => { TS.ui.closeSheet(true); TS.sheets.openSettings('online'); });
  await page.waitForTimeout(400);
  const stext = await page.textContent('#sheetBody');
  ok('Settings has the Online prices card', (await page.locator('#sheetBody #set-online').count()) === 1 && /official prices read automatically/.test(stext) && /View Carrefour flyer/.test(stext));
  ok('How TuniSmart decides names the shops read online', /from the websites of Aziza and MG, read on this phone/.test(stext));
  ok('settings controls all have handlers', (await wired()).length === 0, (await wired()).join(', '));
  const o2 = await overflow();
  ok('settings: no horizontal overflow at 320 px', o2.page <= 0 && o2.sheet <= 0 && o2.rows <= 1, JSON.stringify(o2));
  await page.evaluate(() => { const s = document.getElementById('set-online'); if (s) s.scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(150);
  await shot('a2b-04-online-prices-320');
  await page.click('#sheetBody input[data-feed="mg"]');
  await page.waitForTimeout(250);
  ok('a switch turns a price feed off', JSON.stringify(await page.evaluate(() => window.__calls.enabled)) === '[["mg",false]]' && /no longer read online/.test(await page.textContent('#toastText')));
  ok('the switch stays off after the redraw', (await page.locator('#sheetBody input[data-feed="mg"]:not(:checked)').count()) === 1);

  // plan
  await page.evaluate(() => TS.ui.closeSheet(true));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(400);
  const plan = await page.textContent('#view-cart');
  ok('Plan line names the shops read online and keeps "no live shop catalogue"', /prices read online for Aziza/.test(plan) && /no live shop catalogue/.test(plan));
  await page.evaluate(() => { const p = [].slice.call(document.querySelectorAll('#view-cart p.small.muted')).pop(); if (p) p.scrollIntoView({ block: 'end' }); });
  await page.waitForTimeout(150);
  await shot('a2b-05-plan');

  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
