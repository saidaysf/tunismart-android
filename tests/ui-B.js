// Browser check of track B (places & travel): Trip settings, the home pin on the map, the branch picker with OpenStreetMap
// shops, at phone size. Every outside host is mocked (OSM tiles, Overpass), and so is the app's saved copy of OpenStreetMap
// shops (merged app), with synthetic data placed relative to wherever the test puts the home; nothing leaves the machine.
// Usage: node tools/serve.js <port> & ; BASE=http://127.0.0.1:<port>/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-B.js <screenshot dir>
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || path.join(__dirname, 'shots-B');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }
const MOCKS = require('./fixtures/ui-mocks.js');
const TILE = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'vendor', 'leaflet', 'images', 'marker-shadow.png'));

/** Synthetic shops around the point the app asks about (offsets in metres), as Overpass would answer. */
function overpassAnswer(body) {
  const m = /around:(\d+),(-?[\d.]+),(-?[\d.]+)/.exec(decodeURIComponent(String(body || '').replace(/\+/g, ' ')));
  const lat = m ? Number(m[2]) : 0, lng = m ? Number(m[3]) : 0;
  const k = 111195, at = (n, e) => ({ lat: lat + n / k, lon: lng + e / (k * Math.cos(lat * Math.PI / 180)) });
  const el = (id, tags, n, e) => Object.assign({ type: 'node', id, tags }, at(n, e));
  return { elements: [
    el(1, { shop: 'supermarket', name: 'Aziza', brand: 'Aziza', opening_hours: 'Mo-Su 08:00-21:00' }, 450, 120),
    el(2, { shop: 'supermarket', name: 'Aziza' }, -1300, 400),
    el(3, { shop: 'supermarket', name: 'Carrefour Market', brand: 'Carrefour' }, 900, -700),
    el(4, { shop: 'butcher', name: 'Boucherie Test' }, -200, 300),
    el(5, { shop: 'greengrocer', name: 'Primeur Test' }, 150, -250)
  ] };
}

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [], outside = [], tiles = [], overpass = [], storeLists = [], extractReads = [];
  await ctx.route('**/*', (route) => {
    const req = route.request(), u = req.url();
    // Merged app (integration): OpenStreetMap shops come from a copy saved in the app (data/osm-shops-tn.json, same origin),
    // read when the home is saved and when the picker opens; Overpass is asked only on a tap on "Find shops near home".
    // The copy is answered with the same invented shops as Overpass below, around the home just saved (tests/fixtures/ui-mocks.js).
    if (u.startsWith(BASE) && MOCKS.isExtract(u)) {
      extractReads.push(u);
      return page.evaluate(() => TS.branches.home()).catch(() => null).then((home) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCKS.osmExtract(home)) }));
    }
    if (u.startsWith(BASE)) return route.continue();
    // The app's own photo suggestions (not track B): answered with no result, as ui-smoke mocks them.
    if (u.startsWith('https://search.openfoodfacts.org/search')) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ hits: [] }) });
    if (/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(u)) { tiles.push(u); return route.fulfill({ status: 200, contentType: 'image/png', body: TILE }); }
    if (u === 'https://overpass-api.de/api/interpreter') {
      overpass.push({ method: req.method(), body: req.postData() || '' });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(overpassAnswer(req.postData())) });
    }
    // Merged app: the picker also reads Aziza's own store list through the price feed (TS.pricefeed.branchesFrom, track
    // A2a). Answered with no store, so the branches come from the synthetic OpenStreetMap answer alone, as in this track's
    // own run (ui-smoke checks the store list itself).
    if (/^https:\/\/btoc\.azizacdn\.com\/backend\/public\/api\/aziza\/Magasins(\?|$)/.test(u)) {
      storeLists.push(u);
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' });
    }
    outside.push(u);
    return route.abort();
  });
  // Count every location request: the phone must be asked only after a tap on "Use my location" (never tapped here).
  await ctx.addInitScript(() => {
    window.__geoCalls = 0;
    if (navigator.geolocation) {
      const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
      navigator.geolocation.getCurrentPosition = function () { window.__geoCalls++; return real.apply(null, arguments); };
    }
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });

  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  // Merged app: the price feeds' quiet start pass (app.js, 3.5 s after start) would read Aziza's catalogue. Switched off
  // here, before it runs (Settings › Online prices), so "nothing else was contacted" keeps meaning what it says; ui-smoke
  // and ui-A2a check the start pass itself.
  await page.evaluate(() => { const F = window.TS.pricefeed; if (F && F.feeds && F.setEnabled) F.feeds().forEach((f) => F.setEnabled(f.id, false)); });
  await page.waitForTimeout(300);
  ok('Leaflet is not loaded at start', await page.evaluate(() => !window.L && !document.querySelector('script[src*="leaflet"]')));

  // ---- Trip settings
  await page.click('.tab[data-tab="cart"]');
  await page.waitForTimeout(150);
  await page.click('.view.active [data-action="open-trip-settings"]');
  await page.waitForSelector('form[data-form="transport"]');
  const modes = await page.$$eval('form[data-form="transport"] [data-action="trip-x-mode"]', (b) => b.map((x) => x.textContent));
  ok('On foot / By car first, taxi and louage kept', modes.join('|') === 'On foot|By car|Taxi|Louage / bus', modes.join('|'));
  ok('the official fuel price is offered with its date', (await page.inputValue('form[data-form="transport"] input[name="fuelPrice"]')) === '2.525' &&
    /Official price since 24 Nov 2022/.test(await page.textContent('.trip-fuel-note')));
  ok('car fields shown, walking hidden', await page.isVisible('.trip-car') && !(await page.isVisible('.trip-walk')));
  await page.click('[data-action="trip-x-mode"][data-mode="walk"]');
  ok('On foot shows the walking fields only', await page.isVisible('.trip-walk') && !(await page.isVisible('.trip-car')) && !(await page.isVisible('.trip-fare')));
  await page.click('[data-action="trip-x-mode"][data-mode="car"]');
  await page.fill('input[name="fuelL100"]', '6.5');
  await page.press('input[name="fuelL100"]', 'Tab');
  ok('fuel per km is computed from L/100 km × DT/L', /Fuel ≈ 0\.164 DT per km/.test(await page.textContent('.trip-perkm-out')), await page.textContent('.trip-perkm-out'));
  await page.click('[data-action="trip-x-thr"][data-v="0.5"]');
  await shot('B1-trip-settings');

  // ---- Home on the map
  await page.click('form[data-form="transport"] [data-action="branch-home"]');
  await page.waitForSelector('[data-map="branches-home"].leaflet-container', { timeout: 10000 });
  await page.waitForTimeout(600);
  ok('Leaflet loaded on first use (script + CSS from vendor/leaflet)', await page.evaluate(() => !!window.L && L.version === '1.9.4' && !!document.querySelector('link[href="vendor/leaflet/leaflet.css"]')));
  ok('tiles come from tile.openstreetmap.org only', tiles.length > 0, tiles.length + ' tiles');
  const attr = await page.textContent('[data-map="branches-home"] .leaflet-control-attribution');
  ok('attribution: Leaflet | © OpenStreetMap contributors', /Leaflet/.test(attr) && /© OpenStreetMap contributors/.test(attr), attr);
  const box = await page.locator('[data-map="branches-home"]').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(200);
  ok('a tap places the home pin (not saved yet)', /New pin: .* — not saved yet\./.test(await page.textContent('#homeWhere')) && (await page.locator('.ts-home-pin').count()) === 1);
  await shot('B2-home-map');
  await page.click('[data-action="branch-home-save"]');
  await page.waitForSelector('form[data-form="transport"]');
  await page.waitForTimeout(200);
  ok('back in Trip settings: the home is set and what was typed is still there', /Trips start from your home/.test(await page.textContent('form[data-form="transport"]')) &&
    (await page.inputValue('input[name="fuelL100"]')) === '6.5');
  await page.click('form[data-form="transport"] button[type="submit"]');
  await page.waitForTimeout(250);
  const tr = await page.evaluate(() => TS.store.household().transport);
  ok('saved: fuel, cost per km from fuel, the chosen 0.50 DT rule', tr.fuelL100 === 6.5 && tr.fuelPrice === 2.525 && Math.abs(tr.costPerKm - 0.1641) < 1e-9 && tr.minExtraStopSaving === 0.5 && !!tr.thresholdSetAt && !!tr.home,
    JSON.stringify({ l: tr.fuelL100, p: tr.fuelPrice, c: tr.costPerKm, r: tr.minExtraStopSaving }));
  ok('the map left with its sheet', await page.evaluate(() => { TS.ui.hydrate(document); return document.querySelectorAll('.leaflet-container').length === 0; }));

  // ---- Branch picker from the shop sheet
  await page.click('.tab[data-tab="savings"]');
  await page.waitForTimeout(150);
  await page.click('.view.active [data-action="open-settings"]');
  await page.waitForSelector('#set-shops');
  await page.click('#sheetBody [data-action="seller-edit"][data-id="aziza"]');
  await page.waitForSelector('form[data-form="seller"]');
  ok('shop sheet: Branch / location', /Branch \/ location/.test(await page.textContent('#sheetBody')) && (await page.locator('[data-action="branch-open"][data-seller-id="aziza"]').count()) === 1);
  await page.click('[data-action="branch-open"][data-seller-id="aziza"]');
  await page.waitForSelector('[data-map="branches"].leaflet-container', { timeout: 10000 });
  await page.waitForSelector('#branchList .b-row', { timeout: 10000 });
  await page.waitForTimeout(500);
  ok('opening the picker asks nothing online: the shops come from the OpenStreetMap copy saved in the app', overpass.length === 0 && extractReads.length === 1, overpass.length + ' Overpass request(s), ' + extractReads.length + ' read(s) of the copy');
  const rows = await page.$$eval('#branchList .b-row .pname', (r) => r.map((x) => x.textContent));
  ok('Aziza branches listed by distance', rows.length === 2 && rows.every((n) => /Aziza/.test(n)), rows.join(' | '));
  ok('hours shown when known', /Mo-Su 08:00-21:00/.test(await page.textContent('#branchList')) && /hours not known/.test(await page.textContent('#branchList')));
  ok('the nearest is used automatically', /nearest · used/.test(await page.textContent('#branchList .b-row:first-child')));
  ok('branches drawn on the map', (await page.locator('[data-map="branches"] path.leaflet-interactive').count()) >= 2);
  ok('the map shows the home and the nearest branches', await page.evaluate(() => {
    const m = TS.map.instance('branches'), b = m.getBounds(), h = TS.branches.home();
    return b.contains([h.lat, h.lng]) && TS.branchsheet.state().rows.slice(0, 2).every((r) => b.contains([r.lat, r.lng]));
  }));
  const credit = await page.textContent('#branchList .b-attr').catch(() => '');
  ok('the list credits OpenStreetMap, with the date of the copy', /© OpenStreetMap contributors/.test(credit) && /data of 1 Dec 2026/.test(credit), credit);
  await shot('B3-branches');
  // "Find shops near home": the only request about shops, to Overpass
  await page.click('[data-action="branch-refresh"]');
  await page.waitForFunction(() => !/Looking for shops/.test(document.getElementById('branchStatus').textContent), null, { timeout: 10000 }).catch(() => null);
  await page.waitForTimeout(300);
  ok('one Overpass request (POST, 6 km around the home)', overpass.length === 1 && overpass[0].method === 'POST' && /around%3A6000/.test(overpass[0].body), overpass.length + ' requests');
  const rows2 = await page.$$eval('#branchList .b-row .pname', (r) => r.map((x) => x.textContent));
  ok('the same shops found online are not listed twice', rows2.length === 2 && rows2.every((n) => /Aziza/.test(n)), rows2.join(' | '));
  await shot('B3b-branches-searched');
  await page.click('#branchList .b-row:nth-child(2) [data-action="branch-fav"]');
  await page.waitForTimeout(150);
  ok('★ favourite', (await page.getAttribute('#branchList .b-row:nth-child(2) [data-action="branch-fav"]', 'aria-pressed')) === 'true');
  await page.click('#branchList .b-row:nth-child(2) [data-action="branch-use"]');
  await page.waitForSelector('form[data-form="seller"]');
  await page.waitForTimeout(200);
  const az = await page.evaluate(() => TS.store.get('sellers', 'aziza'));
  ok('"Use": the branch used for distances, chosen by the household', az.branch && az.branch.auto === false && az.favBranches.length === 1, az.branch && az.branch.name);
  ok('the shop sheet shows the branch now', /km from home/.test(await page.textContent('form[data-form="seller"]')));

  // ---- all shops: tap the map to add a missing one
  await page.evaluate(() => TS.ui.closeSheet(true));
  await page.evaluate(() => TS.branchsheet.open({}));
  await page.waitForSelector('[data-map="branches"].leaflet-container', { timeout: 10000 });
  await page.waitForTimeout(500);
  ok('no second Overpass request (cached for the week)', overpass.length === 1, overpass.length + ' requests');
  await page.waitForFunction(() => !/Looking for shops/.test(document.getElementById('branchStatus').textContent), null, { timeout: 8000 }).catch(() => null);
  console.log('      (all shops, status: ' + (await page.textContent('#branchStatus').catch(() => '')) + ')');
  await page.fill('#branchQ', 'primeur');
  await page.waitForTimeout(350);
  ok('search filters the list on the phone', (await page.locator('#branchList .b-row').count()) === 1);
  await page.fill('#branchQ', '');
  await page.waitForTimeout(350);
  const mb = await page.locator('[data-map="branches"]').boundingBox();
  await page.mouse.click(mb.x + 20, mb.y + mb.height - 25); // bottom left: away from the zoom buttons and the attribution
  await page.waitForSelector('form[data-form="branch-shop"]');
  await page.fill('form[data-form="branch-shop"] input[name="name"]', 'Test corner shop');
  await page.click('form[data-form="branch-shop"] button[type="submit"]');
  await page.waitForTimeout(250);
  ok('a shop added by tapping the map', await page.evaluate(() => TS.store.all('sellers').some((s) => s.name === 'Test corner shop' && s.geo && s.geo.source === 'user')));

  // ---- every control has a handler (as ui-smoke checks)
  const reg = await page.evaluate(() => TS.ui.handlerNames());
  const seen = await page.evaluate(() => Array.prototype.concat.apply([], Array.prototype.map.call(document.querySelectorAll('[data-action],[data-change],[data-form]'), (e) =>
    [['click', e.getAttribute('data-action')], ['change', e.getAttribute('data-change')], ['submit', e.getAttribute('data-form')]].filter((x) => x[1]).map((x) => x.join(':')))));
  const unwired = seen.filter((x) => { const p = x.split(':'); return (reg[p[0]] || []).indexOf(p[1]) === -1; });
  ok('every control on the branch sheet has a handler', unwired.length === 0, unwired.join(', '));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(250);
  ok('no horizontal overflow at 320 px', (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await shot('B4-branches-320');

  ok('the location was never asked for (only "Use my location" would)', (await page.evaluate(() => window.__geoCalls)) === 0);
  ok('nothing else was contacted', outside.length === 0, outside.slice(0, 3).join(' '));
  if (storeLists.length) console.log('      (Aziza store list asked ' + storeLists.length + ' time(s), answered with no store)');
  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
