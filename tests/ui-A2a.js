// Browser check of track A2a (online price feeds) at phone size: the scripts load without errors, the start pass runs
// from app.js against mocked retailer hosts, a product check writes honest records, nothing native-only is fetched.
// Usage: node tools/serve.js 18772 & ; BASE=http://127.0.0.1:18772/ PW_DIR=<dir with node_modules/playwright> node tests/ui-A2a.js [shots dir]
// Every answer is synthetic (tests/fixtures/feeds, via mock-routes.js); any other outside request is aborted and counted.
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const FEEDS = require('./fixtures/feeds/mock-routes.js');
const BASE = process.env.BASE || 'http://127.0.0.1:18772/';
const OUT = process.argv[2] || path.join(__dirname, 'shots-A2a');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const outside = [], aborted = [], errors = [];
  await ctx.route('**/*', (route) => {
    const req = route.request(), u = req.url();
    if (u.startsWith(BASE)) return route.continue();
    outside.push(req.method() + ' ' + u);
    const a = FEEDS.answer(u, Date.now());
    if (a) return route.fulfill(a);
    // the photo finder (not this track): no picture found
    if (u.includes('search.openfoodfacts.org/search')) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"hits":[]}' });
    aborted.push(u);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  const mods = await page.evaluate(() => ({
    net: !!(window.TS.net && window.TS.net.request), online: window.TS.net.online(), feeds: window.TS.pricefeed.feeds().map((f) => f.id),
    sources: window.TS.sources.list().map((s) => s.id), match: !!window.TS.match.score, native: window.TS.net.canNative('mg.tn')
  }));
  ok('modules load (net, pricefeed with 4 connectors, sources, match)', mods.net && mods.match && mods.feeds.join() === 'aziza,mg,carrefour,openprices' && mods.sources.length === 7, JSON.stringify(mods));
  ok('the browser preview counts as online and has no native reader', mods.online === true && mods.native === false);

  // app.js kicks a quiet pass 3.5 s after start (+1.2 s): it reads Aziza's catalogue, and nothing native-only
  await page.waitForFunction(() => window.TS.store.meta('feedCache.aziza', null) && window.TS.store.meta('feedCache.aziza', null).current, null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const aziza = outside.filter((u) => /btoc\.azizacdn\.com/.test(u));
  ok('start pass read the catalogue list and this week\'s and next week\'s articles (7 requests)', aziza.length === 7, aziza.length + ' requests');
  ok('no request to native-only hosts from the page (mg.tn, carrefour.tn)', !outside.some((u) => /mg\.tn|carrefour\.tn/.test(u)));
  ok('no Open Prices request without a user action', !outside.some((u) => /prices\.openfoodfacts\.org/.test(u)), outside.filter((u) => !/azizacdn/.test(u)).map((u) => u.slice(0, 70)).join(' | '));
  const starter = await page.evaluate(() => window.TS.store.all('prices').filter((r) => r.feed).length);
  ok('no starter item is mistaken for a catalogue article ("Eau de Javel" is not "Eau minérale")', starter === 0, starter + ' feed records');

  // the household adds milk; a check (what the add flow will call) writes the official and community prices
  await page.fill('#addInput', 'lait');
  await page.press('#addInput', 'Enter');
  await page.waitForTimeout(400);
  const sum = await page.evaluate(() => {
    const S = window.TS.store, p = S.all('products').filter((x) => /^lait$/i.test(x.name))[0];
    if (!p) return null;
    return window.TS.pricefeed.checkProduct(p.id, { reason: 'manual' }).then((s) => ({
      s, recs: S.all('prices').filter((r) => r.productId === p.id && r.feed).map((r) => ({ feed: r.feed, source: r.source, sellerId: r.sellerId, price: r.price, date: r.date, validTo: r.validTo || null, promo: r.promo && r.promo.kind })),
      state: window.TS.pricefeed.stateFor(p.id), up: window.TS.pricefeed.upcomingFor([p.id]).length
    }));
  });
  ok('the check writes Aziza\'s catalogue price with its validity', sum && sum.recs.some((r) => r.feed === 'aziza' && r.source === 'official' && r.price === 1.45 && r.validTo && r.promo === 'discount'), JSON.stringify(sum && sum.recs));
  ok('Open Prices: one community price at a known shop, with its own (old) date', sum && sum.recs.filter((r) => r.feed === 'openprices').length === 1 && sum.recs.some((r) => r.source === 'community' && r.date === '2025-08-22'));
  ok('Carrefour is "blocked", MG "native-only" in the preview', sum && sum.state.carrefour.result === 'blocked' && sum.state.mg.result === 'native-only', JSON.stringify(sum && sum.state));
  ok('next week\'s price is upcoming, not a record', sum && sum.up === 1 && !sum.recs.some((r) => r.price === 1.39));
  ok('the summary counts one current shop (an old community price is not current)', sum && sum.s.shops === 1 && sum.s.best && sum.s.best.sellerId === 'aziza', JSON.stringify(sum && sum.s));
  const extra = await page.evaluate(() => ({ fl: window.TS.pricefeed.flyers().map((f) => f.retailer + ':' + f.kind), rows: window.TS.pricefeed.searchCatalogue('lai').map((r) => r.title + '|' + r.statusKind) }));
  ok('flyers: Aziza\'s current catalogue and MG\'s link', extra.fl.indexOf('aziza:flyer') !== -1 && extra.fl.indexOf('mg:link') !== -1, extra.fl.join(', '));
  ok('autocomplete source answers from the cache', extra.rows.length >= 2, extra.rows.join(' ; '));
  await page.screenshot({ path: path.join(OUT, 'A2a-list.png') });
  ok('every outside request was mocked', aborted.length === 0, aborted.slice(0, 3).join(' | '));
  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
