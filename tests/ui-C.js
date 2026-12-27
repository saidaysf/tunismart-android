// Track C browser check: deals card, the ways to buy the list and the list-row chips at phone size (360 and 320 px,
// light and dark). Modelled on tests/ui-smoke.js. Synthetic prices and promotions only; every host but the local
// server is blocked (track C code makes no request).
// Usage: node tools/serve.js 18775 & ; PW_DIR=<dir with node_modules/playwright> BASE=http://127.0.0.1:18775/ node tests/ui-C.js <shots dir>
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:18775/';
const OUT = process.argv[2] || path.join(__dirname, 'shots-C');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [], outside = [];
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE)) return route.continue();
    outside.push(u);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png'), fullPage: true });

  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  // Merged app: the price feeds' quiet start pass (app.js, 3.5 s after start) would read Aziza's catalogue. Switched off
  // here, before it runs (Settings › Online prices), so "no request left the local server" still holds for this check
  // (track C's code makes no request); ui-smoke and ui-A2a check the start pass itself.
  await page.evaluate(() => { const F = window.TS.pricefeed; if (F && F.feeds && F.setEnabled) F.feeds().forEach((f) => F.setEnabled(f.id, false)); });
  await page.waitForTimeout(300);

  // Synthetic data: distances, a 1 DT extra-stop rule, and promotions on four items of the seeded list.
  const setup = await page.evaluate(() => {
    const S = TS.store, A = TS.actions, U = TS.util;
    const day = (n) => U.isoDate(U.addDays(new Date(), n));
    const hh = S.household();
    S.put('household', Object.assign({}, hh, { convenientSellerId: 'carrefour', transport: Object.assign({}, hh.transport || {}, { mode: 'car', costPerKm: 0.25, perStopCost: 0.5, maxStops: 4, minExtraStopSaving: 1, thresholdSetAt: day(0) }) }));
    [['carrefour', 1], ['aziza', 2], ['mg', 2.5], ['monoprix', 3]].forEach(([id, d]) => { const s = S.get('sellers', id); if (s) S.put('sellers', Object.assign({}, s, { distanceKm: d, disabled: false })); });
    // four synthetic products added to the active list (no seeded price interferes)
    const listId = A.activeListId();
    const items = ['Test oil', 'Test coffee', 'Test yoghurt', 'Test couscous'].map((name, k) => {
      const pid = 'uic_p' + k;
      S.put('products', { id: pid, name, category: 'pantry', aliases: [], pref: {} });
      const it = { id: 'uic_i' + k, listId, productId: pid, name, qty: k === 0 ? 2 : 1, unit: 'unit', done: false, position: 900 + k };
      S.put('listItems', it);
      return it;
    });
    let n = 0;
    const put = (it, sellerId, price, promo) => S.put('prices', { id: 'uic_' + (++n), productId: it.productId, sellerId, brand: '', price, packQty: 1, packUnit: 'unit', date: day(0), source: 'verified', promo: promo || null });
    // 1: a real −25 % at Aziza; 2: a fake "−20 %" at MG (dearer than Carrefour's normal price);
    // 3: a multi-buy of 6 for one needed; 4: a promotion starting in three days
    put(items[0], 'carrefour', 8.0); put(items[0], 'aziza', 6.0, { kind: 'discount', refPrice: 8.0, expires: day(5) });
    put(items[1], 'carrefour', 4.0); put(items[1], 'mg', 4.4, { kind: 'discount', refPrice: 5.5, expires: day(1) });
    put(items[2], 'carrefour', 1.0); put(items[2], 'aziza', 1.0, { kind: 'multibuy', multiQty: 6, multiPrice: 4.8, expires: day(6) });
    put(items[3], 'carrefour', 3.0); put(items[3], 'mg', 2.4, { kind: 'discount', refPrice: 3.0, validFrom: day(3), expires: day(9) });
    return items.map((i) => i.name);
  });
  ok('synthetic promotions on four list items', setup.length === 4, setup.join(', '));

  // Plan
  await page.click('.tab[data-tab="cart"]');
  await page.waitForSelector('#view-cart .card');
  await page.waitForTimeout(250);
  const plan = await page.textContent('#view-cart');
  ok('deals card on the Plan', (await page.locator('#view-cart .card.deals').count()) === 1);
  ok('deals card above the summary', await page.evaluate(() => {
    const d = document.querySelector('#view-cart .card.deals'), t = Array.from(document.querySelectorAll('#view-cart .card')).find((c) => /Estimated total/.test(c.textContent));
    return !!(d && t && (d.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING));
  }));
  ok('a counted deal says what it saves', /save \d+\.\d\d DT/.test(plan));
  ok('Plan keeps "Estimated total" and the catalogue text', /Estimated total/.test(plan) && /no live shop catalogue/.test(plan));
  await page.locator('#view-cart .card.deals details.more > summary').click();
  await page.waitForTimeout(150);
  const dealsText = await page.textContent('#view-cart .card.deals');
  ok('fake discount listed with its reason', /not a real saving/.test(dealsText));
  ok('multi-buy beyond the need not counted', /Requires buying 6 \(you need 1\)/.test(dealsText));
  ok('upcoming promotion not counted', /not active yet, not counted/.test(dealsText));
  const scn = page.locator('#view-cart details.scn-list');
  ok('ways to buy the list in the summary card', (await scn.count()) === 1);
  if (await scn.count()) {
    await scn.locator('summary').click();
    await page.waitForTimeout(150);
    ok('one scenario marked best', (await page.locator('#view-cart .scn.best').count()) === 1);
    ok('recommendation sentence', /^(Go with|Stay at)/.test((await page.textContent('#view-cart .scn-why')).trim()));
  }
  await shot('C1-plan-360-light');

  // every control drawn here has a handler
  const reg = await page.evaluate(() => TS.ui.handlerNames());
  const acts = await page.evaluate(() => Array.from(document.querySelectorAll('#view-cart [data-action], #items [data-action]')).map((e) => e.getAttribute('data-action')));
  const unwired = Array.from(new Set(acts)).filter((a) => (reg.click || []).indexOf(a) === -1);
  ok('every Plan button has a handler', unwired.length === 0, unwired.join(', '));

  // 320 px with everything open, light then dark
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(200);
  let over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok('Plan: no horizontal overflow at 320 px', over <= 0, 'overflow ' + over + 'px');
  const wide = await page.evaluate(() => Array.from(document.querySelectorAll('#view-cart .deal, #view-cart .scn, #view-cart .deal-shop')).filter((e) => e.scrollWidth > e.clientWidth + 1).length);
  ok('no deal or scenario box wider than its card', wide === 0, wide + ' box(es)');
  await shot('C2-plan-320-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); });
  await page.waitForTimeout(150);
  await shot('C3-plan-320-dark');

  // Lists: the chip on the row with the real deal only
  await page.click('.tab[data-tab="lists"]');
  await page.waitForTimeout(200);
  const tags = await page.$$eval('#items .deal-tag', (els) => els.map((e) => e.textContent));
  ok('list row chip for the real deal', tags.length >= 1 && tags.some((t) => /−25% at Aziza/.test(t)), tags.join(' | '));
  over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok('Lists: no horizontal overflow at 320 px', over <= 0, 'overflow ' + over + 'px');
  await shot('C4-lists-320-dark');

  ok('no request left the local server', outside.length === 0, outside.slice(0, 3).join(' | '));
  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
