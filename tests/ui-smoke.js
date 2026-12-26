// Browser smoke test of the UI at phone size, light + dark, with persistence and offline checks.
// Usage: node tools/serve.js & ; PW_DIR=<dir containing node_modules/playwright> node tests/ui-smoke.js <screenshot dir>
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }

// A real JPEG for mocked Open Food Facts pictures
const PIXEL = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'img', 'banner.jpg'));

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [];
  // Only our server is reachable; Open Food Facts is mocked so the test is deterministic and sends nothing out.
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE)) return route.continue();
    if (u.includes('search.openfoodfacts.org/search')) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ hits: [{ code: '6191234567890', product_name: 'Lait demi-écrémé', brands: ['Délice'], quantity: '1 L', image_front_url: 'https://images.openfoodfacts.org/x/front.jpg', image_front_small_url: 'https://images.openfoodfacts.org/x/front.200.jpg' }] }) });
    }
    if (u.includes('images.openfoodfacts.org')) return route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*' }, body: PIXEL });
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });

  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  await page.waitForTimeout(400);
  const seeded = await page.locator('#items li.item').count();
  ok('first run seeds the December list', seeded >= 15, seeded + ' items');
  ok('title matches the reference', (await page.textContent('#listTitle')).trim() === 'Home Staples List');
  ok('sync pill is honest (local only)', /Local only/.test(await page.textContent('#syncPill')));
  ok('share label invites, does not claim sharing', /^Share with Hubby$/.test((await page.textContent('#shareLabel')).trim()));
  await shot('01-lists-light');

  // add several items at once
  await page.fill('#addInput', 'tomatoes 2 kg, lait x3; javel\nspice mix 2');
  await page.press('#addInput', 'Enter');
  await page.waitForTimeout(300);
  const toast1 = await page.textContent('#toastText');
  const names = await page.$$eval('#items .item-name', (els) => els.map((e) => e.textContent));
  ok('free-text add parses and merges', names.some((n) => /spice mix/i.test(n)) && /Added|merged|already/.test(toast1), toast1);
  // plus / minus
  const firstQty = await page.textContent('#items li.item:first-child .item-qty');
  await page.click('#items li.item:first-child .qbtn.plus');
  await page.waitForTimeout(150);
  const afterPlus = await page.textContent('#items li.item:first-child .item-qty');
  ok('plus increments the quantity', firstQty !== afterPlus, firstQty + ' → ' + afterPlus);
  await page.click('#items li.item:first-child .qbtn.minus');
  await page.waitForTimeout(150);
  ok('minus decrements it back', (await page.textContent('#items li.item:first-child .item-qty')) === firstQty);

  // item sheet + add price
  await page.click('#items li.item:first-child .item-main');
  await page.waitForSelector('#sheetBack.show');
  await page.waitForTimeout(250);
  await shot('02-item-sheet');
  ok('item sheet shows price status labels', (await page.locator('#sheetBody .chip').count()) > 0);
  await page.click('#sheetBody [data-action="add-price"]');
  await page.waitForSelector('form[data-form="price-add"]');
  await page.fill('form[data-form="price-add"] input[name="price"]', '2.350');
  await page.selectOption('form[data-form="price-add"] select[name="promoKind"]', 'discount');
  await page.fill('form[data-form="price-add"] input[name="refPrice"]', '3.900');
  await shot('03-add-price');
  await page.click('form[data-form="price-add"] button[type="submit"]');
  await page.waitForTimeout(300);
  ok('promotion gets an honest verdict', /not verified|deal|saving/i.test(await page.textContent('#toastText')), await page.textContent('#toastText'));
  ok('back button closes the sheet first', await page.evaluate(() => window.TuniSmartApp.handleBack()) && !(await page.isVisible('#sheetBack.show')));

  // photo finder (mocked Open Food Facts) → thumbnail → full-screen viewer
  const milkRow = page.locator('#items li.item', { hasText: /lait|milk/i }).first();
  await milkRow.locator('.item-main').click();
  await page.waitForSelector('#sheetBack.show');
  await page.click('#sheetBody [data-action="photo-find"]');
  await page.waitForSelector('.cand', { timeout: 8000 });
  await shot('04-photo-finder');
  await page.click('.cand');
  await page.waitForTimeout(600);
  ok('picked photo is only "suggested"', /may not be your exact product/.test(await page.textContent('#sheetBody')));
  await page.evaluate(() => window.TuniSmartApp.handleBack());
  await page.waitForTimeout(300);
  ok('list shows a small thumbnail', (await page.locator('#items .thumb').count()) >= 1);
  await page.click('#items .thumb-btn');
  await page.waitForSelector('#viewer.show');
  await page.waitForTimeout(200);
  await shot('05-viewer');
  ok('viewer opens full screen', await page.isVisible('#viewer.show'));
  await page.click('.viewer-close');

  // plan
  await page.click('.tab[data-tab="cart"]');
  await page.waitForSelector('#view-cart .stop, #view-cart .empty');
  await page.waitForTimeout(250);
  await shot('06-plan');
  const stops = await page.locator('#view-cart .stop').count();
  ok('plan shows shops', stops >= 1, stops + ' stop(s)');
  ok('plan labels the total as an estimate', /Estimated total/.test(await page.textContent('#view-cart')));
  ok('plan admits there is no live catalogue', /no live shop catalogue/.test(await page.textContent('#view-cart')));
  await page.click('#view-cart .stop .pline .check');
  await page.waitForTimeout(200);
  ok('ticking a line keeps it in place', (await page.locator('#view-cart .stop .pline.done').count()) === 1);
  await page.click('[data-action="finish-trip"]');
  await page.waitForSelector('form[data-form="finish"]');
  await shot('07-finish');
  await page.click('form[data-form="finish"] button[type="submit"]');
  await page.waitForTimeout(400);
  ok('trip saved', /Trip saved/.test(await page.textContent('#toastText')), await page.textContent('#toastText'));

  // savings
  await page.click('.tab[data-tab="savings"]');
  await page.waitForTimeout(300);
  await shot('08-savings');
  ok('savings shows spend vs budget', /of 750/.test(await page.textContent('#view-savings')));
  ok('measured and estimated kept apart', /Measured/.test(await page.textContent('#view-savings')) && /Estimated/.test(await page.textContent('#view-savings')));

  // home
  await page.click('.tab[data-tab="home"]');
  await page.waitForTimeout(250);
  await page.click('[data-action="plan-meals"]');
  await page.waitForTimeout(300);
  await shot('09-home');
  ok('stock updated by the trip', (await page.locator('#view-home .inv').count()) >= 1);
  ok('weekly meal plan generated', (await page.locator('#view-home .meal').count()) >= 7);

  // settings → dark theme
  await page.click('.tab[data-tab="savings"]');
  await page.click('#view-savings [data-action="open-settings"]');
  await page.waitForSelector('#sheetBack.show');
  await shot('10-settings');
  await page.click('[data-action="theme-set"][data-theme="dark"]');
  await page.waitForTimeout(200);
  await page.evaluate(() => window.TuniSmartApp.handleBack());
  await page.click('.tab[data-tab="lists"]');
  await page.waitForTimeout(250);
  ok('dark theme applied', (await page.getAttribute('html', 'data-theme')) === 'dark');
  await shot('11-lists-dark');

  // persistence across reload
  const countBefore = await page.locator('#items li.item').count();
  await page.reload();
  await page.waitForSelector('#items li.item');
  await page.waitForTimeout(400);
  ok('data persists after reload', (await page.locator('#items li.item').count()) === countBefore);
  ok('theme persists after reload', (await page.getAttribute('html', 'data-theme')) === 'dark');

  // offline: everything local keeps working
  await ctx.setOffline(true);
  await page.fill('#addInput', 'harissa');
  await page.press('#addInput', 'Enter');
  await page.waitForTimeout(250);
  ok('adding works offline', (await page.$$eval('#items .item-name', (els) => els.map((e) => e.textContent))).some((n) => /harissa/i.test(n)));
  await ctx.setOffline(false);

  const closeAll = async () => { for (let i = 0; i < 6 && await page.evaluate(() => TS.ui.sheetOpen() || TS.ui.viewerOpen()); i++) await page.evaluate(() => window.TuniSmartApp.handleBack()); };
  const toastText = () => page.textContent('#toastText');

  // removing an item at quantity 0, with undo
  const harissa = page.locator('#items li.item', { hasText: /harissa/i }).first();
  await harissa.locator('.qbtn.minus').click();
  await page.waitForTimeout(200);
  const removedToast = await toastText();
  ok('minus at 1 removes the item and offers Undo', /Removed/i.test(removedToast) && (await page.locator('#items li.item', { hasText: /harissa/i }).count()) === 0, removedToast);
  await page.click('#toastAction');
  await page.waitForTimeout(200);
  ok('Undo restores it', (await page.locator('#items li.item', { hasText: /harissa/i }).count()) === 1);

  // duplicate-purchase prevention: add again something bought on the trip
  const bought = await page.evaluate(() => TS.store.all('inventory')[0].name);
  await page.fill('#addInput', bought);
  await page.press('#addInput', 'Enter');
  await page.waitForTimeout(250);
  ok('re-adding something already at home warns', /Already at home/i.test(await toastText()), await toastText());

  // preferences persist across a restart
  const milkId = await page.evaluate(() => {
    const priced = TS.store.all('products').filter((p) => TS.store.all('prices').some((r) => r.productId === p.id));
    return (priced.filter((p) => /lait|milk/i.test(p.name))[0] || priced[0]).id;
  });
  await page.evaluate((id) => TS.sheets.openProduct(id, null), milkId);
  await page.waitForSelector('form[data-form="pref"]', { state: 'attached' });
  await page.evaluate(() => { document.querySelectorAll('#sheetBody details').forEach((d) => { d.open = true; }); });
  await page.selectOption('form[data-form="pref"] select[name="mode"]', 'preferred');
  await page.fill('form[data-form="pref"] input[name="preferredBrand"]', 'Délice');
  await page.click('form[data-form="pref"] button[type="submit"]');
  await page.waitForTimeout(250);
  // manual photo upload through the file chooser
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#sheetBody [data-action="photo-upload"]')]);
  await chooser.setFiles(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'img', 'banner.jpg'));
  await page.waitForFunction((id) => { const p = TS.store.get('products', id); const im = p && p.imageId && TS.store.get('images', p.imageId); return im && im.source === 'photo'; }, milkId, { timeout: 8000 });
  ok('manual photo upload is stored as the household\'s own photo', /Your photo/.test(await page.textContent('#sheetBody')));
  // price history: delete with undo
  const priceCount = await page.evaluate((id) => TS.store.all('prices').filter((r) => r.productId === id).length, milkId);
  await page.evaluate(() => { document.querySelectorAll('#sheetBody details').forEach((d) => { d.open = true; }); });
  await page.click('#sheetBody [data-action="price-delete"]');
  await page.waitForTimeout(200);
  const afterDelete = await page.evaluate((id) => TS.store.all('prices').filter((r) => r.productId === id).length, milkId);
  await page.click('#toastAction');
  await page.waitForTimeout(200);
  const afterUndo = await page.evaluate((id) => TS.store.all('prices').filter((r) => r.productId === id).length, milkId);
  ok('price delete + undo', afterDelete === priceCount - 1 && afterUndo === priceCount, priceCount + ' → ' + afterDelete + ' → ' + afterUndo);
  await closeAll();
  await page.reload();
  await page.waitForSelector('#items li.item');
  await page.waitForTimeout(300);
  const pref = await page.evaluate((id) => TS.store.get('products', id).pref, milkId);
  ok('product preferences persist after restart', pref && pref.mode === 'preferred' && pref.preferredBrand === 'Délice', JSON.stringify(pref && { mode: pref.mode, brand: pref.preferredBrand }));

  // every control on every screen and sheet is wired to a handler
  const seen = new Set();
  const collect = async () => (await page.evaluate(() => Array.from(document.querySelectorAll('[data-action],[data-change],[data-form]')).map((e) =>
    [['click', e.getAttribute('data-action')], ['change', e.getAttribute('data-change')], ['submit', e.getAttribute('data-form')]].filter((x) => x[1]).map((x) => x.join(':'))).flat()))
    .forEach((x) => seen.add(x));
  for (const t of ['lists', 'cart', 'home', 'savings']) { await page.click('.tab[data-tab="' + t + '"]'); await page.waitForTimeout(150); await collect(); }
  const sheetsToOpen = [
    ['lists', '[data-action="open-lists"]'], ['lists', '[data-action="open-history"]'], ['lists', '[data-action="open-list-options"]'], ['lists', '#sharePeople [data-action="open-share"]'],
    ['lists', '#items li.item .item-main'], ['cart', '[data-action="open-trip-settings"]'], ['cart', '[data-action="finish-trip"]'], ['home', '[data-action="add-stock"]'],
    ['savings', '[data-action="open-settings"]'], ['savings', '[data-action="open-trip"]']
  ];
  for (const [t, sel] of sheetsToOpen) {
    await closeAll();
    await page.click('.tab[data-tab="' + t + '"]');
    await page.waitForTimeout(120);
    const loc = page.locator('.view.active ' + sel);
    if (!(await loc.count())) { ok('control present: ' + sel, false); continue; }
    await loc.first().click();
    await page.waitForTimeout(200);
    await collect();
    if (sel.includes('item-main')) { // nested sheets from the item sheet
      await page.click('#sheetBody [data-action="add-price"]'); await page.waitForTimeout(150); await collect(); await page.evaluate(() => TS.ui.closeSheet());
      await page.click('#sheetBody [data-action="photo-find"]'); await page.waitForTimeout(400); await collect(); await page.evaluate(() => TS.ui.closeSheet());
    }
    if (sel.includes('open-settings')) { await page.locator('#sheetBody [data-action="seller-edit"]').first().click(); await page.waitForTimeout(150); await collect(); }
  }
  await closeAll();
  const reg = await page.evaluate(() => TS.ui.handlerNames());
  const unwired = [...seen].filter((x) => { const [k, n] = x.split(':'); return !(reg[k] || []).includes(n); });
  ok('every button and form on ' + seen.size + ' distinct controls has a handler', unwired.length === 0, unwired.join(', '));
  const unused = reg.click.filter((n) => ![...seen].includes('click:' + n));
  console.log('      (handlers not reached in this run: ' + unused.join(', ') + ')');

  // narrow phone
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok('no horizontal overflow at 320 px', overflow <= 0, 'overflow ' + overflow + 'px');
  await shot('12-lists-dark-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(200);
  await shot('13-plan-dark');

  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
