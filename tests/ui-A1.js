// Browser check of the Add Items suggestions (track A1) at phone size: the dropdown under the add bar, a tap adds that
// row and clears only its line, Enter still adds every line, Escape / Back / a tap outside / a tab change close it,
// arrows + Enter pick (hardware keyboard), Open Food Facts rows arrive after a pause, no overflow at 320 px.
// Usage: node tools/serve.js <port> & ; BASE=http://127.0.0.1:<port>/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-A1.js <screenshot dir>
// Only the local server is reachable: Open Food Facts is mocked (an invented product); in the merged app the other hosts it
// reaches (the price feeds' start pass and checks) get the shared synthetic answers (tests/fixtures/ui-mocks.js); anything
// else is aborted and printed.
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const MOCKS = require('./fixtures/ui-mocks.js');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }
const PIXEL = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'img', 'banner.jpg'));

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [], offAsked = [];
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE)) return route.continue();
    if (u.includes('search.openfoodfacts.org/search')) {
      offAsked.push(u);
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ hits: [{ code: '6190000000017', product_name: 'Javel parfum citron', product_name_fr: 'Javel parfum citron', brands: ['xx:exemple'], quantity: '2 L',
          image_front_url: 'https://images.openfoodfacts.org/x/front.jpg', image_front_small_url: 'https://images.openfoodfacts.org/x/front.200.jpg' }] }) });
    }
    if (u.includes('images.openfoodfacts.org')) return route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*' }, body: PIXEL });
    const m = MOCKS.answer(u, { postData: route.request().postData() }); // the merged app's other hosts (price feeds…)
    if (m) return route.fulfill(m);
    console.log('UNMOCKED ' + u);
    return route.abort();
  });
  await ctx.addInitScript(MOCKS.pageHooks); // window.__toasts: every message shown, in order
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });
  const open = () => page.evaluate(() => !document.getElementById('suggestBox').hidden);
  const typeText = async (text) => { await page.fill('#addInput', ''); await page.focus('#addInput'); await page.keyboard.type(text, { delay: 15 }); await page.waitForTimeout(260); };

  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  await page.waitForTimeout(400);

  // 1. Typing shows the household's rows under the add bar.
  await typeText('tomat');
  ok('dropdown opens while typing', await open());
  const geo = await page.evaluate(() => {
    const f = document.getElementById('addForm').getBoundingClientRect(), b = document.getElementById('suggestBox').getBoundingClientRect();
    const z = Number(getComputedStyle(document.getElementById('suggestBox')).zIndex);
    return { formBottom: f.bottom, boxTop: b.top, left: Math.round(b.left - f.left), width: Math.round(b.width - f.width), z, rows: document.querySelectorAll('#suggestBox .ac-row').length,
      text: document.getElementById('suggestBox').textContent, focus: document.activeElement && document.activeElement.id };
  });
  ok('placed right under the add bar, as wide as it', geo.boxTop >= geo.formBottom && geo.boxTop - geo.formBottom < 20 && Math.abs(geo.left) <= 1 && Math.abs(geo.width) <= 1, JSON.stringify(geo).slice(0, 160));
  ok('above the tab bar and the list fade, below sheets', geo.z > 5 && geo.z < 15, 'z ' + geo.z);
  ok('local rows first: Tomatoes', /Your products & history/i.test(geo.text) && /Tomatoes/.test(geo.text), geo.text.slice(0, 120));
  ok('the last row adds the text as typed', /Add “tomat” as typed/.test(geo.text));
  await shot('A1-01-suggest');

  // 2. A tap on a row adds it, clears only its line, keeps the focus (and the keyboard) in the field.
  await page.fill('#addInput', 'spice mix 2, ');
  await page.focus('#addInput');
  await page.keyboard.press('End');
  await page.keyboard.type('pumpk', { delay: 15 });
  await page.waitForTimeout(260);
  const before = await page.evaluate(() => TS.actions.itemsOf(TS.actions.activeListId()).length);
  const toastMark = await page.evaluate(() => window.__toasts.length);
  await page.locator('#suggestBox .ac-row[data-action="ac-pick"]').first().tap();
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => ({ value: document.getElementById('addInput').value, focus: document.activeElement && document.activeElement.id,
    toast: document.getElementById('toastText').textContent, n: TS.actions.itemsOf(TS.actions.activeListId()).length, open: !document.getElementById('suggestBox').hidden }));
  ok('a tap adds the row and clears only its line', after.value === 'spice mix 2' && !after.open, JSON.stringify(after));
  ok('the field keeps the focus', after.focus === 'addInput', String(after.focus));
  // The first message after the tap is the add bar's. With the price feeds merged, the price check's result may follow it
  // within the 250 ms (in its place, as designed), so the message is read from the messages shown, not from the toast left.
  const said = await page.evaluate((n) => window.__toasts.slice(n).map((t) => t.text), toastMark);
  ok('the add bar\'s message', /^(Added Pumpkin|Pumpkin was already on the list — quantity updated|Already at home: .+ of Pumpkin)$/.test(said.length ? said[0] : after.toast), (said.length ? said.join(' → ') : after.toast) + ' (' + before + ' → ' + after.n + ')');

  // 3. Enter still adds every line as typed.
  await page.fill('#addInput', 'tomatoes 2 kg, lait x3; javel\nspice mix 2');
  await page.waitForTimeout(260);
  await page.press('#addInput', 'Enter');
  await page.waitForTimeout(300);
  const names = await page.$$eval('#items .item-name', (els) => els.map((e) => e.textContent));
  ok('Enter adds the whole text (every line)', names.some((n) => /spice mix/i.test(n)) && names.some((n) => /^lait$/i.test(n)) && !(await open()), (await page.textContent('#toastText')));
  ok('the field is empty after Enter', (await page.inputValue('#addInput')) === '');

  // 4. Closing: Escape, Android Back, a tap outside, an emptied field, a tab change.
  await typeText('tomat');
  await page.keyboard.press('Escape');
  ok('Escape closes it (and nothing else)', !(await open()) && (await page.evaluate(() => document.querySelector('.tab.active').getAttribute('data-tab'))) === 'lists');
  await typeText('tomat');
  const back = await page.evaluate(() => window.TuniSmartApp.handleBack());
  ok('Back closes it first', back === true && !(await open()) && (await page.evaluate(() => document.querySelector('.tab.active').getAttribute('data-tab'))) === 'lists');
  await typeText('tomat');
  await page.touchscreen.tap(180, 30); // the banner, outside the add bar and the dropdown
  await page.waitForTimeout(150);
  ok('a tap outside closes it', !(await open()));
  await typeText('tomat');
  await page.fill('#addInput', '');
  await page.waitForTimeout(200);
  ok('an emptied field closes it', !(await open()));
  await typeText('tomat');
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(200);
  ok('a tab change closes it', !(await open()));
  await page.click('.tab[data-tab="lists"]');
  await page.waitForTimeout(200);

  // 5. Hardware keyboard: arrows then Enter pick the highlighted row.
  await typeText('onio');
  await page.keyboard.press('ArrowDown');
  const hi = await page.evaluate(() => document.querySelectorAll('#suggestBox .ac-row.ac-hi').length);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  ok('arrow + Enter picks the highlighted row', hi === 1 && (await page.inputValue('#addInput')) === '' && /Onions/.test(await page.textContent('#toastText')), await page.textContent('#toastText'));

  // 6. Open Food Facts rows after a pause (names, brands, sizes, photos — no price), with the attribution.
  await typeText('javel citron');
  await page.waitForTimeout(900);
  const off = await page.evaluate(() => document.getElementById('suggestBox').textContent);
  ok('Open Food Facts rows arrive after the pause', /Shops & catalogues/i.test(off) && /Javel parfum citron/.test(off) && /No price yet/.test(off) && /Open Food Facts \(ODbL/.test(off), off.slice(0, 200));
  // The suggestions' own requests (the automatic photo search of products added above asks too, with its own fields).
  const asked = offAsked.filter((u) => /&langs=fr,ar,en/.test(u));
  ok('one suggestion request, for the words typed', asked.length === 1 && /q=javel%20citron/.test(asked[0]), asked.length + ' ' + (asked[0] || '').slice(0, 90));
  await shot('A1-02-catalogue');
  const seen = await page.evaluate(() => Array.from(document.querySelectorAll('#suggestBox [data-action]')).map((e) => e.getAttribute('data-action')));
  const reg = await page.evaluate(() => TS.ui.handlerNames().click);
  ok('every dropdown button has a handler', seen.length > 0 && seen.every((n) => reg.indexOf(n) !== -1), [...new Set(seen)].join(', '));
  await page.locator('#suggestBox .ac-row', { hasText: 'Javel parfum citron' }).first().tap();
  await page.waitForTimeout(400);
  const made = await page.evaluate(() => { const p = TS.store.all('products').filter((x) => x.name === 'Javel parfum citron')[0]; const it = p && TS.actions.itemsOf(TS.actions.activeListId()).filter((i) => i.productId === p.id)[0];
    return p && it ? { brand: p.brand, pack: [p.packQty, p.packUnit], over: it.packOverride, picked: it.pickedFrom, img: !!p.imageId } : null; });
  ok('an Open Food Facts pick makes the product, with its size, brand and photo as a suggestion', made && made.brand === 'Exemple' && made.pack[0] === 2 && made.over && made.picked && made.picked.feed === 'off', JSON.stringify(made));

  // 7. Narrow phone with the dropdown open, light and dark.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(150);
  await typeText('tomat');
  const narrow = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, right: document.getElementById('suggestBox').getBoundingClientRect().right }));
  ok('no horizontal overflow at 320 px with the dropdown open', narrow.overflow <= 0 && narrow.right <= 320, JSON.stringify(narrow));
  await shot('A1-03-320');
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(100);
  await shot('A1-04-320-dark');

  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
