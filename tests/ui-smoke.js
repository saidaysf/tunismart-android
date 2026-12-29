// Browser smoke test of the UI at phone size, light + dark, with persistence and offline checks, then the upgrade end to
// end on the same phone: suggestions while typing, a shop catalogue pick and its price check, the item sheet's prices and
// sources, Settings › Online prices, trip settings, deals for the list, the ways to buy it with the trip verdicts, and the
// branch picker with its map.
// Offline and deterministic: only the local server is reached; every outside host the app can contact gets a synthetic
// answer (tests/fixtures/ui-mocks.js, tests/fixtures/feeds), and a request to any other host fails the run with its URL.
// Usage: node tools/serve.js <port> & ; BASE=http://127.0.0.1:<port>/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-smoke.js <screenshot dir>
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const FEEDS = require('./fixtures/feeds/mock-routes.js');
const MOCKS = require('./fixtures/ui-mocks.js');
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
  const mocked = MOCKS.counter(), unmocked = [], storeLists = [], extractReads = [];
  // Only our server is reachable; every outside host is mocked so the test is deterministic and sends nothing out.
  await ctx.route('**/*', (route) => {
    const req = route.request(), u = req.url();
    // The app's saved copy of OpenStreetMap shops (same origin, read when the branch picker opens): invented shops around
    // the home instead of the real ones (tests/fixtures/ui-mocks.js), so every shop the checks see is synthetic.
    if (u.startsWith(BASE) && MOCKS.isExtract(u)) {
      extractReads.push(u);
      return page.evaluate(() => TS.branches.home()).catch(() => null).then((home) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCKS.osmExtract(home || { lat: 36.8065, lng: 10.1815 })) }));
    }
    if (u.startsWith(BASE)) return route.continue();
    if (u.includes('search.openfoodfacts.org/search')) {
      mocked.add(u);
      // the upgrade checks type an oil: Open Food Facts knows none (the one invented hit is a milk)
      if (/[?&]q=[^&]*tourn/i.test(u)) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ hits: [] }) });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ hits: [{ code: '6191234567890', product_name: 'Lait demi-écrémé', brands: ['Délice'], quantity: '1 L', image_front_url: 'https://images.openfoodfacts.org/x/front.jpg', image_front_small_url: 'https://images.openfoodfacts.org/x/front.200.jpg' }] }) });
    }
    if (u.includes('images.openfoodfacts.org')) { mocked.add(u); return route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*' }, body: PIXEL }); }
    // Price feeds a page reads (Aziza's catalogue, store list and pictures; Open Prices): synthetic (tests/fixtures/feeds)
    if (/\/api\/aziza\/Magasins/.test(u)) storeLists.push(u);
    const a = FEEDS.answer(u, Date.now()); if (a) { mocked.add(u); return route.fulfill(a); }
    // Everything else the app can reach (map tiles, Overpass, Open Food Facts by barcode, shop pictures): tests/fixtures/ui-mocks.js
    const m = MOCKS.answer(u, { postData: req.postData() }); if (m) { mocked.add(u); return route.fulfill(m); }
    unmocked.push(req.method() + ' ' + u);
    console.log('UNMOCKED ' + req.method() + ' ' + u);
    return route.abort();
  });
  // Every message shown in the toast (window.__toasts) and every request for the phone's location (window.__geoCalls).
  await ctx.addInitScript(MOCKS.pageHooks);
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
  // The price feeds' quiet start pass (app.js: 3.5 s after start, run 1.2 s later) reads the synthetic Aziza catalogue.
  // The run waits for it, so what follows never depends on when it lands.
  const startPass = await page.waitForFunction(() => { const c = TS.store.meta('feedCache.aziza', null); return !!(c && c.current); }, null, { timeout: 15000 }).then(() => true, () => false);
  await page.waitForTimeout(800);
  ok('the start pass read the shop catalogue (synthetic Aziza answers)', startPass && mocked.count('btoc.azizacdn.com') > 0, mocked.text());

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

  // ===== The upgrade end to end on the same phone (synthetic data only; every outside host answered by a mock) =====
  const flat = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const mark = () => page.evaluate(() => window.__toasts.length);
  const toastsSince = (n) => page.evaluate((k) => window.__toasts.slice(k).map((t) => t.text + (t.action ? ' [' + t.action + ']' : '')), n);
  const unwiredIn = (sel) => page.evaluate((s) => {
    const r = TS.ui.handlerNames(), out = [];
    document.querySelectorAll(s + ' [data-action], ' + s + ' [data-change], ' + s + ' [data-form]').forEach((e) => {
      [['click', 'data-action'], ['change', 'data-change'], ['submit', 'data-form']].forEach((x) => { const n = e.getAttribute(x[1]); if (n && (r[x[0]] || []).indexOf(n) === -1) out.push(x[0] + ':' + n); });
    });
    return out;
  }, sel);
  const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const scrollTo = (sel) => page.evaluate((s) => { const e = document.querySelector(s); if (e) e.scrollIntoView({ block: 'start' }); }, sel);
  await closeAll();
  await page.evaluate(() => { TS.store.setMeta('theme', 'light'); TS.app.applyTheme(); });

  // the new controls are all registered (a dropdown row or a map button is on screen only part of the time)
  const NEW_HANDLERS = { click: ['ac-pick', 'ac-create', 'feed-check', 'branch-open', 'branch-home', 'branch-use', 'branch-fav', 'branch-maps', 'branch-focus', 'branch-refresh', 'branch-pin-cancel',
    'branch-home-save', 'branch-home-clear', 'geo-locate', 'trip-x-mode', 'trip-x-fuel', 'trip-x-thr', 'deal-branch'], change: ['feed-watch', 'feed-enable', 'trip-x-calc', 'trip-x-usual'], submit: ['branch-shop'] };
  const reg2 = await page.evaluate(() => TS.ui.handlerNames());
  const missingNew = [];
  Object.keys(NEW_HANDLERS).forEach((k) => NEW_HANDLERS[k].forEach((n) => { if ((reg2[k] || []).indexOf(n) === -1) missingNew.push(k + ':' + n); }));
  ok('the new controls are wired (suggestions, online prices, branches and map, trips, deals)', missingNew.length === 0, missingNew.join(', '));

  // 1. Live suggestions under Add Items, with a shop catalogue row (the synthetic Aziza week: sunflower oil, −10 %)
  await page.click('.tab[data-tab="lists"]');
  await page.waitForTimeout(200);
  await page.fill('#addInput', '');
  await page.focus('#addInput');
  await page.keyboard.type('huile tourn', { delay: 20 });
  const sgOpen = await page.waitForFunction(() => { const b = document.getElementById('suggestBox'); return !!b && !b.hidden && /Aziza/.test(b.textContent); }, null, { timeout: 6000 }).then(() => true, () => false);
  await page.waitForTimeout(800); // past the Open Food Facts pause (450 ms) and its answer
  const sg = await page.evaluate(() => {
    const b = document.getElementById('suggestBox'), rows = Array.from(b.querySelectorAll('.ac-row[data-action="ac-pick"]'));
    const cat = rows.filter((r) => /Aziza/.test(r.textContent))[0];
    return { open: !b.hidden, text: b.textContent.replace(/\s+/g, ' '), cat: cat ? { text: cat.textContent.replace(/\s+/g, ' ').trim(), chips: Array.from(cat.querySelectorAll('.chip')).map((c) => c.className + '|' + c.textContent) } : null };
  });
  ok('typing shows suggestions with a shop catalogue row: name, brand, size, unit price, price and shop', sgOpen && !!sg.cat && /Huile de tournesol/.test(sg.cat.text) && /Soleo/i.test(sg.cat.text) && /1\.8 L/.test(sg.cat.text) &&
    /9\.900 DT/.test(sg.cat.text) && /5\.500 DT\/L/.test(sg.cat.text), flat(sg.cat ? sg.cat.text : sg.text).slice(0, 220));
  ok('the catalogue row shows the shop\'s official price and promotion as such (green), with its dates', !!sg.cat && sg.cat.chips.some((c) => /\bgreen\b/.test(c) && /(Verified promotion|Official price)/.test(c)), sg.cat ? sg.cat.chips.join(' ; ') : '');
  ok('the last row still adds the text as typed', /Add “huile tourn” as typed/.test(sg.text), sg.text.slice(-120));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(250);
  const nar = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, right: Math.round(document.getElementById('suggestBox').getBoundingClientRect().right), open: !document.getElementById('suggestBox').hidden }));
  ok('no horizontal overflow at 320 px with the suggestions open', nar.open && nar.overflow <= 0 && nar.right <= 320, JSON.stringify(nar));
  await shot('20-suggest-catalogue-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(250);
  await shot('21-suggest-catalogue');

  // 2. Picking the article adds that exact product, then its prices are checked (Aziza mocked; MG and Carrefour are not read in a browser)
  const t0 = await mark();
  const catRow = page.locator('#suggestBox .ac-row[data-action="ac-pick"]', { hasText: 'Aziza' }).first();
  if (await catRow.count()) await catRow.tap();
  const gotSee = await page.waitForFunction((n) => window.__toasts.slice(n).some((t) => /Huile de tournesol/.test(t.text) && t.action === 'See'), t0, { timeout: 10000 }).then(() => true, () => false);
  const pk = await page.evaluate(() => {
    const S = TS.store, A = TS.actions;
    const it = A.itemsOf(A.activeListId()).filter((i) => i.pickedFrom && i.pickedFrom.feed === 'aziza' && String(i.pickedFrom.sku) === '90000004')[0];
    const recs = it ? S.all('prices').filter((r) => r.productId === it.productId && r.feed === 'aziza' && !r.deleted) : [];
    return { value: document.getElementById('addInput').value, open: !document.getElementById('suggestBox').hidden,
      item: it ? { id: it.id, productId: it.productId, name: it.name, qty: it.qty, unit: it.unit, brand: it.brandOverride || '', pack: it.packOverride || null } : null,
      recs: recs.map((r) => ({ source: r.source, price: r.price, validFrom: r.validFrom || '', validTo: r.validTo || '', promo: r.promo ? r.promo.kind : '', checkedAt: r.checkedAt || '', url: r.url || '', indicative: !!r.indicative })) };
  });
  const said = await toastsSince(t0);
  ok('picking it adds that exact article (brand and size) and closes the suggestions', !!pk.item && /Soleo/i.test(pk.item.brand) && !!pk.item.pack && pk.item.pack.qty === 1.8 && !pk.open && pk.value === '', JSON.stringify(pk.item) + ' field=' + JSON.stringify(pk.value));
  ok('its prices are checked at once: "Checking prices for …", then what was found, with "See"', gotSee && /^Checking prices for Huile de tournesol/.test(said[0] || '') &&
    // (28/12) Ben Yaghlane's online promotion is a second shop, indicative: never the best nor a verified promotion
    said.some((t) => /^Huile de tournesol.*2 shops · 1 promotion · best 9\.900 DT \(5\.500 DT\/L\) at Aziza.*\[See\]$/.test(t)), said.join(' → '));
  ok('the catalogue price is stored as the shop\'s official price: dated, valid this week, with its page', pk.recs.some((r) => r.source === 'official' && r.price === 9.9 && !r.indicative && !!r.validFrom && !!r.validTo && !!r.checkedAt && /^https:\/\//.test(r.url)), JSON.stringify(pk.recs));
  const rowText = await page.evaluate(() => { const li = Array.from(document.querySelectorAll('#items li.item')).filter((x) => /Huile de tournesol/.test(x.textContent))[0]; return li ? li.textContent.replace(/\s+/g, ' ').trim() : ''; });
  ok('its list row shows the brand and size picked (they restrict the plan)', /Soleo/i.test(rowText) && /1\.8 L/.test(rowText), rowText.slice(0, 160));

  // 3. "See" opens the item sheet: Prices and sources
  const seeOn = await page.evaluate(() => document.getElementById('toast').classList.contains('show') && document.getElementById('toastAction').textContent === 'See');
  if (seeOn) await page.click('#toastAction');
  else if (pk.item) await page.evaluate((it) => TS.sheets.openProduct(it.productId, it.id), pk.item);
  await page.waitForSelector('#sheetBack.show', { timeout: 5000 }).catch(() => null);
  await page.waitForTimeout(300);
  const readSources = () => page.evaluate(() => {
    const b = document.getElementById('sheetBody');
    return { text: b.textContent.replace(/\s+/g, ' '), rows: Array.from(b.querySelectorAll('.src-row')).map((r) => ({ text: r.textContent.replace(/\s+/g, ' ').trim(), chips: Array.from(r.querySelectorAll('.chip')).map((c) => c.className + '|' + c.textContent) })),
      chips: Array.from(b.querySelectorAll('.chip')).map((c) => c.className + '|' + c.textContent.trim()), states: Array.from(b.querySelectorAll('.src-states p')).map((p) => p.textContent.trim()),
      check: !!b.querySelector('[data-action="feed-check"]'), watch: !!b.querySelector('input[data-change="feed-watch"]'), add: !!b.querySelector('.src-card [data-action="add-price"]') };
  });
  const src = await readSources();
  ok('"See" opens the item: Prices and sources has the Aziza row (price, unit price, official status)', seeOn && /Prices and sources/.test(src.text) &&
    src.rows.some((r) => /Aziza/.test(r.text) && /9\.900 DT/.test(r.text) && /5\.500 DT\/L/.test(r.text) && r.chips.some((c) => /\bgreen\b/.test(c) && /(Verified promotion|Official price)/.test(c))), 'See ' + seeOn + ' · ' + src.rows.map((r) => r.text).join(' || ').slice(0, 300));
  ok('every shop with no online price says why, without inventing one (Monoprix, Carrefour, MG)', src.states.some((s) => /^Monoprix: no price online/.test(s)) && src.states.some((s) => /^Carrefour: /.test(s)) && src.states.some((s) => /^MG: /.test(s)), src.states.join(' | '));
  ok('Check prices now, Add a price you saw and Watch promotions are there', src.check && src.add && src.watch, JSON.stringify({ check: src.check, add: src.add, watch: src.watch }));
  const t1 = await mark();
  if (src.check) await page.click('#sheetBody [data-action="feed-check"]');
  await page.waitForFunction((n) => window.__toasts.slice(n).some((t) => /Huile de tournesol/.test(t.text) && !/^Checking prices/.test(t.text)), t1, { timeout: 10000 }).catch(() => null);
  const said1 = await toastsSince(t1);
  ok('Check prices now asks again and says what it found', /^Checking prices for Huile de tournesol/.test(said1[0] || '') && said1.some((t) => /Huile de tournesol/.test(t) && /(9\.900 DT|5\.500 DT\/L)/.test(t) && /Aziza/.test(t)), said1.join(' → '));
  const unw1 = await unwiredIn('#sheetBody');
  ok('every control of this item sheet has a handler', unw1.length === 0, unw1.join(', '));
  await scrollTo('#sheetBody .src-card');
  await page.waitForTimeout(150);
  await shot('22-item-prices-and-sources');

  // 4. The same milk at Aziza this week (official), next week (announced), and in Open Prices (community, 2025): one sheet
  await closeAll();
  const milk = await page.evaluate(() => { const p = TS.store.all('products').filter((x) => /^lait$/i.test(x.name) && !x.deleted)[0]; return p ? p.id : null; });
  let ms = { text: '', chips: [], rows: [] };
  if (milk) {
    await page.evaluate((id) => TS.sheets.openProduct(id, null), milk);
    await page.waitForSelector('#sheetBack.show', { timeout: 5000 }).catch(() => null);
    await page.waitForTimeout(250);
    const t2 = await mark();
    if (await page.locator('#sheetBody [data-action="feed-check"]').count()) await page.click('#sheetBody [data-action="feed-check"]');
    await page.waitForFunction((n) => window.__toasts.slice(n).some((t) => !/^Checking prices/.test(t.text)), t2, { timeout: 10000 }).catch(() => null);
    await page.waitForTimeout(500);
    ms = await readSources();
  }
  ok('this week\'s Aziza milk price reads as official and current (green)', !!milk && /1\.450 DT/.test(ms.text) && ms.chips.some((c) => /\bgreen\b/.test(c) && /(Verified promotion|Official price)/.test(c)), milk ? ms.chips.join(' ; ').slice(0, 300) : 'no Lait product');
  ok('next week\'s announced price reads "Not active yet" (not counted)', /Not active yet · from/.test(ms.text) && /1\.390 DT/.test(ms.text), (ms.text.match(/.{0,60}Not active yet.{0,60}/) || [''])[0]);
  ok('the Open Prices price shows as dated community data, never as a verified one', ms.chips.some((c) => /Community price · Open Prices/.test(c) && !/\bgreen\b/.test(c)) && !ms.chips.some((c) => /\bgreen\b/.test(c) && /Community/.test(c)), ms.chips.filter((c) => /Community|Old/.test(c)).join(' ; '));
  await scrollTo('#sheetBody .src-card');
  await page.waitForTimeout(150);
  await shot('23-item-milk-statuses');

  // 5. Settings › Online prices: what each shop gives, a switch per price feed
  await closeAll();
  await page.evaluate(() => TS.sheets.openSettings('online'));
  await page.waitForSelector('#sheetBody #set-online', { timeout: 5000 }).catch(() => null);
  await page.waitForTimeout(300);
  const readOnline = () => page.evaluate(() => {
    const b = document.getElementById('sheetBody'), head = b.querySelector('#set-online'), card = head ? head.nextElementSibling : null;
    const sets = card ? Array.from(card.querySelectorAll('.src-set')).map((s) => { const sw = s.querySelector('input[data-change="feed-enable"]'); return { text: s.textContent.replace(/\s+/g, ' ').trim(), feed: sw ? sw.getAttribute('data-feed') : '', on: sw ? sw.checked : null }; }) : [];
    const how = Array.from(b.querySelectorAll('details')).filter((d) => /How TuniSmart decides/.test(d.textContent))[0];
    return { sets, how: how ? how.textContent.replace(/\s+/g, ' ') : '' };
  });
  const onl = await readOnline();
  const setOf = (re) => onl.sets.filter((s) => re.test(s.text))[0];
  const sAz = setOf(/^Aziza/), sMg = setOf(/^MG/), sOp = setOf(/^Open Prices/), sCa = setOf(/^Carrefour/), sMo = setOf(/^Monoprix/);
  ok('Settings › Online prices: Aziza, MG and Open Prices read (switches on); Carrefour flyers and store list only (its switch on); Monoprix blocked, said plainly', !!sAz && sAz.feed === 'aziza' && sAz.on === true && !!sMg && sMg.feed === 'mg' && /indicative/i.test(sMg.text) &&
    !!sOp && sOp.feed === 'openprices' && sOp.on === true && !!sCa && sCa.feed === 'carrefour' && sCa.on === true && /never its prices/.test(sCa.text) && !!sMo && !sMo.feed && /blocks automated reading/.test(sMo.text), onl.sets.map((s) => s.text.slice(0, 70) + (s.feed ? ' [' + s.feed + (s.on ? ' on' : ' off') + ']' : '')).join(' || '));
  ok('"How TuniSmart decides" names the shops read online', /Aziza/.test(onl.how) && /no live connection/.test(onl.how), onl.how.slice(0, 260));
  const t3 = await mark();
  await page.click('#sheetBody input[data-change="feed-enable"][data-feed="openprices"]');
  await page.waitForTimeout(250);
  const opOff = await page.evaluate(() => TS.pricefeed.enabled('openprices'));
  const said3 = await toastsSince(t3);
  await page.click('#sheetBody input[data-change="feed-enable"][data-feed="openprices"]');
  await page.waitForTimeout(250);
  const opOn = await page.evaluate(() => TS.pricefeed.enabled('openprices'));
  ok('a switch turns a source off on this phone and back on', opOff === false && opOn === true && /no longer read online/.test(said3.join(' ')), JSON.stringify({ off: opOff, on: opOn, toasts: said3 }));
  const unw2 = await unwiredIn('#sheetBody');
  ok('every control in Settings has a handler', unw2.length === 0, unw2.join(', '));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(250);
  const ovSet = await page.evaluate(() => { const b = document.getElementById('sheetBody'); return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, sheet: b.scrollWidth - b.clientWidth }; });
  ok('Settings: no horizontal overflow at 320 px', ovSet.page <= 0 && ovSet.sheet <= 0, JSON.stringify(ovSet));
  await scrollTo('#sheetBody #set-online');
  await page.waitForTimeout(150);
  await shot('24-settings-online-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(200);

  // 6. Trip settings: on foot / by car, the official fuel price, the extra-stop rule
  await closeAll();
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(200);
  await page.click('.view.active [data-action="open-trip-settings"]');
  await page.waitForSelector('form[data-form="transport"]', { timeout: 5000 }).catch(() => null);
  await page.waitForTimeout(200);
  const tf = await page.evaluate(() => {
    const f = document.querySelector('form[data-form="transport"]');
    if (!f) return null;
    return { modes: Array.from(f.querySelectorAll('[data-action="trip-x-mode"]')).map((b) => b.textContent), fuel: f.querySelector('input[name="fuelPrice"]').value,
      note: (f.querySelector('.trip-fuel-note') || {}).textContent || '', thr: Array.from(f.querySelectorAll('[data-action="trip-x-thr"]')).map((b) => b.textContent), text: f.textContent.replace(/\s+/g, ' ') };
  });
  ok('trip settings: On foot / By car first (taxi, louage kept), the official fuel price with its date, the 0.50 / 1 / 3 DT rule, only the detour counted', !!tf && tf.modes.join('|') === 'On foot|By car|Taxi|Louage / bus' &&
    tf.fuel === '2.525' && /Official price since/.test(tf.note) && tf.thr.length === 3 && /Only the detour compared with your usual trip is counted/.test(tf.text), JSON.stringify(tf && { modes: tf.modes, fuel: tf.fuel, note: tf.note, thr: tf.thr }));
  let perkm = '', tr = {};
  if (tf) {
    await page.click('form[data-form="transport"] [data-action="trip-x-mode"][data-mode="car"]');
    await page.fill('form[data-form="transport"] input[name="fuelL100"]', '6.5');
    await page.press('form[data-form="transport"] input[name="fuelL100"]', 'Tab');
    await page.waitForTimeout(150);
    perkm = await page.textContent('form[data-form="transport"] .trip-perkm-out');
    await page.click('form[data-form="transport"] [data-action="trip-x-thr"][data-v="1"]');
    await shot('25-trip-settings');
    await page.click('form[data-form="transport"] button[type="submit"]');
    await page.waitForTimeout(300);
    tr = await page.evaluate(() => TS.store.household().transport || {});
  }
  ok('by car the extra fuel per km = L/100 km × DT/L (6.5 × 2.525), saved with the 1 DT rule', /Fuel ≈ 0\.164 DT per km/.test(perkm) && tr.mode === 'car' && tr.fuelL100 === 6.5 && tr.fuelPrice === 2.525 && Math.abs(tr.costPerKm - 0.1641) < 0.001 && tr.minExtraStopSaving === 1,
    flat(perkm) + ' ' + JSON.stringify({ mode: tr.mode, l: tr.fuelL100, p: tr.fuelPrice, c: tr.costPerKm, r: tr.minExtraStopSaving }));

  // 7. Home and branches on the map (invented places around the centre of Tunis, the map's default view), two promotions
  await closeAll();
  const setup = await page.evaluate(() => {
    const S = TS.store, A = TS.actions, U = TS.util, B = TS.branches;
    const day = (n) => U.isoDate(U.addDays(new Date(), n));
    const home = { lat: 36.8065, lng: 10.1815 };
    const at = (northKm, eastKm) => ({ lat: home.lat + northKm / 111.195, lng: home.lng + eastKm / (111.195 * Math.cos(home.lat * Math.PI / 180)) });
    B.setHome({ lat: home.lat, lng: home.lng, label: 'Test home', source: 'map' });
    const use = (sid, name, p) => B.use(sid, Object.assign({ id: 'smk-' + sid, name: name, address: 'Test street', source: 'user' }, p));
    use('carrefour', 'Carrefour test branch', at(0.9, 0)); // the usual shop
    use('aziza', 'Aziza test branch', at(0, 1.5));
    use('mg', 'MG test branch', at(-25, 0));
    const listId = A.activeListId();
    [['smk_oil', 'Test olive oil', 2], ['smk_cof', 'Test ground coffee', 1]].forEach((x, k) => {
      S.put('products', { id: x[0], name: x[1], category: 'pantry', aliases: [], pref: {} });
      S.put('listItems', { id: x[0] + '_i', listId: listId, productId: x[0], name: x[1], qty: x[2], unit: 'unit', done: false, position: 950 + k });
    });
    let n = 0;
    const price = (pid, sellerId, p, promo) => S.put('prices', { id: 'smk_' + (++n), productId: pid, sellerId: sellerId, brand: '', price: p, packQty: 1, packUnit: 'unit', date: day(0), source: 'verified', promo: promo || null });
    // a real −25 % at a near Aziza (2 needed); a real −20 % at an MG 25 km away (1 needed)
    price('smk_oil', 'carrefour', 8.0); price('smk_oil', 'aziza', 6.0, { kind: 'discount', refPrice: 8.0, expires: day(5) });
    price('smk_cof', 'carrefour', 4.0); price('smk_cof', 'mg', 2.4, { kind: 'discount', refPrice: 3.0, expires: day(4) });
    const sel = (id) => { const s = S.get('sellers', id); return s && s.branch ? { name: s.branch.name, auto: !!s.branch.auto, km: s.distanceKm } : null; };
    return { home: !!(S.household().transport || {}).home, carrefour: sel('carrefour'), aziza: sel('aziza'), mg: sel('mg') };
  });
  ok('home and the branches used for distances are set on the map', setup.home && !!setup.carrefour && !!setup.aziza && !!setup.mg && setup.aziza.auto === false, JSON.stringify(setup));

  // 8. The Plan: deals for the list, the per-shop trip verdicts, the ways to buy the whole list
  await page.click('.tab[data-tab="cart"]');
  await page.waitForSelector('#view-cart .card.deals', { timeout: 6000 }).catch(() => null);
  await page.waitForTimeout(300);
  const readDeals = () => page.evaluate(() => {
    const v = document.getElementById('view-cart'), d = v.querySelector('.card.deals');
    const total = Array.from(v.querySelectorAll('.card')).filter((c) => /Estimated total/.test(c.textContent))[0];
    return { has: !!d, above: !!(d && total && (d.compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING)), text: d ? d.textContent.replace(/\s+/g, ' ') : '',
      boxes: d ? Array.from(d.querySelectorAll('.deal-shop')).map((b) => ({ cls: b.className, text: b.textContent.replace(/\s+/g, ' ').trim() })) : [] };
  });
  const dl = await readDeals();
  ok('Deals for your list sits at the top of the Plan, with what each deal saves', dl.has && dl.above && /Deals for your list/.test(dl.text) && /Test olive oil/.test(dl.text) && /save \d+\.\d\d DT/.test(dl.text), dl.text.slice(0, 220));
  const good = dl.boxes.filter((b) => /^Aziza:/.test(b.text))[0], bad = dl.boxes.filter((b) => /^MG:/.test(b.text))[0];
  ok('a near shop\'s deals: saving − extra fuel = net, worth the trip', !!good && /\bgood\b/.test(good.cls) && /\d+\.\d{3} DT saved [−-] \d+\.\d{3} DT fuel = \d+\.\d{3} DT net: worth the trip/.test(good.text), good ? good.text : JSON.stringify(dl.boxes));
  ok('a far shop\'s deal costs more in fuel than it saves: not worth the trip', !!bad && /\bbad\b/.test(bad.cls) && /Saves \d+\.\d{3} DT but the extra fuel costs \d+\.\d{3} DT: not worth the trip/.test(bad.text), bad ? bad.text : JSON.stringify(dl.boxes));
  await scrollTo('#view-cart .card.deals');
  await page.waitForTimeout(150);
  await shot('26-plan-deals');
  const ways = page.locator('#view-cart details.scn-list');
  if (await ways.count()) { await ways.first().locator('summary').click(); await page.waitForTimeout(200); }
  const sc = await page.evaluate(() => {
    const d = document.querySelector('#view-cart details.scn-list');
    return d ? { rows: Array.from(d.querySelectorAll('.scn')).map((s) => ({ best: s.classList.contains('best'), text: s.textContent.replace(/\s+/g, ' ').trim() })), why: (d.querySelector('.scn-why') || {}).textContent || '' } : null;
  });
  ok('the ways to buy the whole list: total, savings, extra km, fuel and net for each, one marked best with its reason', !!sc && sc.rows.length >= 2 && sc.rows.filter((r) => r.best).length === 1 &&
    sc.rows.some((r) => /net/.test(r.text) && /km/.test(r.text)) && /^(Go with|Stay at)/.test(sc.why.trim()), sc ? sc.rows.map((r) => (r.best ? '* ' : '') + r.text).join(' || ').slice(0, 420) + ' — ' + flat(sc.why).slice(0, 160) : 'no ways shown');
  await scrollTo('#view-cart details.scn-list');
  await page.waitForTimeout(150);
  await shot('27-plan-ways');
  const unwPlan = await unwiredIn('#view-cart');
  ok('every Plan button has a handler (deals, branches, ways)', unwPlan.length === 0, unwPlan.join(', '));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(250);
  const ovPlan = await pageOverflow();
  const wide = await page.evaluate(() => Array.from(document.querySelectorAll('#view-cart .deal, #view-cart .scn, #view-cart .deal-shop')).filter((e) => e.scrollWidth > e.clientWidth + 1).length);
  ok('Plan with the deals and the ways open: no horizontal overflow at 320 px', ovPlan <= 0 && wide === 0, 'overflow ' + ovPlan + 'px, ' + wide + ' wide box(es)');
  await shot('28-plan-deals-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(250);

  // 9. "Choose the branch" → the branch picker with its map (OpenStreetMap tiles mocked) → "Use" another branch → new verdict
  const goodBefore = good ? good.text : '';
  const pickBtn = page.locator('#view-cart .deal-shop [data-action="deal-branch"][data-seller="aziza"]');
  if (await pickBtn.count()) await pickBtn.first().click();
  const mapOk = await page.waitForSelector('[data-map="branches"].leaflet-container', { timeout: 10000 }).then(() => true, () => false);
  await page.waitForSelector('#branchList .b-row', { timeout: 10000 }).catch(() => null);
  await page.waitForFunction(() => /store list|OpenStreetMap/.test((document.getElementById('branchStatus') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => null);
  await page.waitForTimeout(500);
  const bp = await page.evaluate(() => {
    const attr = document.querySelector('[data-map="branches"] .leaflet-control-attribution');
    // each row's texts kept apart (" | "), so that a chip such as "used" never runs into the words around it
    const textsOf = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), out = []; let n; while ((n = w.nextNode())) { const t = n.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } return out.join(' | '); };
    return { rows: Array.from(document.querySelectorAll('#branchList .b-row')).map(textsOf), status: (document.getElementById('branchStatus') || {}).textContent || '',
      attr: attr ? attr.textContent : '', leaflet: window.L ? L.version : null,
      credit: (document.querySelector('#branchList .b-attr') || {}).textContent || '', live: (document.querySelector('#sheetBody .b-live') || {}).textContent || '' };
  });
  ok('"Choose the branch" opens the picker with its map: Leaflet from the app, OpenStreetMap tiles (mocked), attribution', mapOk && bp.leaflet === '1.9.4' && mocked.count('tile.openstreetmap.org') > 0 && /Leaflet/.test(bp.attr) && /© OpenStreetMap contributors/.test(bp.attr),
    JSON.stringify({ map: mapOk, leaflet: bp.leaflet, tiles: mocked.count('tile.openstreetmap.org'), attr: bp.attr }));
  ok('Aziza\'s branches listed with their distance from home, the one in use marked', bp.rows.length >= 2 && bp.rows.some((r) => /Aziza test branch/.test(r) && /\bused\b/.test(r)) && bp.rows.every((r) => /\d(?:[.,]\d+)? k?m\b/.test(r)), bp.rows.join(' || ').slice(0, 420));
  ok('Aziza\'s own store list is read through the price feed (synthetic answer), and the picker says when', storeLists.length >= 1 && bp.rows.some((r) => /Rue Exemple/.test(r)) && /Aziza store list/.test(bp.status), storeLists.length + ' store-list request(s); status: ' + bp.status);
  ok('opening the picker asks nothing online about shops: they come from the OpenStreetMap copy saved in the app, credited with its date; what a search would send is said',
    extractReads.length === 1 && mocked.count('overpass-api.de') === 0 && /© OpenStreetMap contributors/.test(bp.credit) && /data of 1 Dec 2026/.test(bp.credit) &&
    /copy saved in the app/.test(bp.status) && /overpass-api\.de/.test(bp.live) && /nothing is sent/i.test(bp.live),
    extractReads.length + ' read(s) of the copy, ' + mocked.count('overpass-api.de') + ' Overpass request(s); credit: ' + bp.credit + '; note: ' + bp.live.slice(0, 160));
  const unw3 = await unwiredIn('#sheetBody');
  ok('every control in the branch picker has a handler', unw3.length === 0, unw3.join(', '));
  await shot('29-branch-picker');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(300);
  const ovB = await pageOverflow();
  ok('branch picker: no horizontal overflow at 320 px', ovB <= 0, 'overflow ' + ovB + 'px');
  await shot('30-branch-picker-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(300);
  const useBtn = page.locator('#branchList .b-row', { hasText: 'Rue Exemple' }).first().locator('[data-action="branch-use"]');
  if (await useBtn.count()) await useBtn.click();
  await page.waitForTimeout(400);
  const azNow = await page.evaluate(() => { const s = TS.store.get('sellers', 'aziza'); return s && s.branch ? { name: s.branch.name, source: s.branch.source, auto: !!s.branch.auto } : null; });
  await closeAll();
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(300);
  const goodAfter = ((await readDeals()).boxes.filter((b) => /^Aziza:/.test(b.text))[0] || {}).text || '';
  ok('"Use" that branch: the plan measures the trip to it (the verdict changes with it)', !!azNow && /Rue Exemple/.test(azNow.name) && !azNow.auto && !!goodAfter && goodAfter !== goodBefore && /worth the trip/.test(goodAfter), JSON.stringify(azNow) + ' | ' + goodBefore + ' → ' + goodAfter);

  // 10. The list row chip, the location, dark theme
  await page.click('.tab[data-tab="lists"]');
  await page.waitForTimeout(250);
  const tags = await page.$$eval('#items .deal-tag', (els) => els.map((e) => e.textContent));
  ok('the list row of an item with a real deal carries a small promotion chip', tags.some((t) => /−25% at Aziza/.test(t)), tags.join(' | '));
  ok('the phone\'s location was never asked for (only "Use my location" would)', (await page.evaluate(() => window.__geoCalls)) === 0);
  await page.evaluate(() => { TS.store.setMeta('theme', 'dark'); TS.app.applyTheme(); });
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(250);
  await scrollTo('#view-cart .card.deals');
  await page.waitForTimeout(150);
  await shot('31-plan-deals-dark');

  console.log('      (outside requests answered by mocks: ' + mocked.text() + ')');
  ok('nothing left the machine: every outside request was answered by a mock', unmocked.length === 0, unmocked.slice(0, 5).join(' | '));
  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
