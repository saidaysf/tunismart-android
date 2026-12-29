// Browser check of track W (browse and save): js/browse/extract.js on synthetic shop pages (one per platform and pattern,
// loaded with page.setContent, every request of those pages refused, read as the phone app reads them), then the round
// trip in the app with a mocked phone app (TuniSmartNative.openShopBrowser and takeBrowseSaves): the entry points, the
// review sheet "Prices saved from websites", saving, Undo, Discard, the labels of the price history, and everything hidden
// without the phone app. Every page, shop, product and price here is invented; nothing leaves the machine.
// Usage: node tools/serve.js <port> & ; BASE=http://127.0.0.1:<port>/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-E.js <screenshot dir>
'use strict';
const path = require('path');
const fs = require('fs');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || path.join(__dirname, 'shots-E');
fs.mkdirSync(OUT, { recursive: true });
const MOCKS = require('./fixtures/ui-mocks.js');
const PAGES = path.join(__dirname, 'fixtures', 'pages');
const EXTRACT = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js', 'browse', 'extract.js'), 'utf8');

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond, extra: extra || '' }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); }

// ---------- extract.js ----------
// The page is read as BrowseActivity reads it (CONTRACTS.md §1: the file, then tsExtractPage in try/catch), evaluated over
// the DevTools protocol as the phone's WebView evaluates it, so nothing of the page's own JSON or Array is needed to get the
// answer back. The page's address is given (setContent pages are about:blank). The answer is written out by this test's
// own serializer, then the built-ins the hostile page replaced are put back.
const SER = 'function ser(x){if(x===null||x===undefined)return "null";var t=typeof x;if(t==="number")return isFinite(x)?String(x):"null";if(t==="boolean")return x?"true":"false";' +
  'if(t==="string"){var s="\\"";for(var i=0;i<x.length;i++){var c=x.charCodeAt(i);if(c===34||c===92)s+="\\\\"+x.charAt(i);else if(c<32||c===0x2028||c===0x2029)s+="\\\\u"+("000"+c.toString(16)).slice(-4);else s+=x.charAt(i);}return s+"\\"";}' +
  'if(Object.prototype.toString.call(x)==="[object Array]"){var a="[";for(var j=0;j<x.length;j++)a+=(j?",":"")+ser(x[j]);return a+"]";}' +
  'var o="{",n=0;for(var k in x){if(Object.prototype.hasOwnProperty.call(x,k)){o+=(n++?",":"")+ser(k)+":"+ser(x[k]);}}return o+"}";}';
const RESTORE = '(function(){var o=window.__originals;if(!o)return;window.JSON=o.JSON;Array.isArray=o.isArray;Object.keys=o.keys;window.parseFloat=o.parseFloat;window.Number=o.Number;' +
  'String.prototype.trim=o.trim;for(var k in o.array)Array.prototype[k]=o.array[k];delete Object.prototype.price;delete Object.prototype.name;})();';
function reader(href, docExpr) {
  return '(function(){' + SER + 'var html0=document.documentElement.outerHTML,g0=Object.getOwnPropertyNames(window).length;' +
    'var r=(function(){try{' + EXTRACT + '\nreturn tsExtractPage(' + (docExpr || 'document') + ', ' + JSON.stringify(href) + ');}catch(e){return {v:1,error:String(e&&e.message||e),items:[]};}})();' +
    'var out=ser({r:r,same:document.documentElement.outerHTML===html0,globals:Object.getOwnPropertyNames(window).length-g0});' + RESTORE + 'return out;})()';
}

const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.0005;
const line = (r) => r.items.map((x) => x.name + '=' + x.price + (x.oldPrice ? '/' + x.oldPrice : '')).join('|');
const CASES = [
  { file: 'jsonld-product.html', href: 'https://boutique.example.tn/produit/lait-demi-ecreme-1l', check: (r, i) => r.listing === false && r.items.length === 1 && i.name === 'Lait demi-écrémé TestLait 1L' &&
    near(i.price, 1.35) && i.currency === 'TND' && i.oldPrice === null && i.brand === 'TestLait' && i.gtin === '6190000000019' && i.sku === 'TL-1L' && i.method === 'jsonld' &&
    i.url === 'https://boutique.example.tn/produit/lait-demi-ecreme-1l' && i.image === 'https://boutique.example.tn/img/lait-1l.jpg' && r.host === 'boutique.example.tn' },
  { file: 'jsonld-list.html', href: 'https://boutique.example.tn/epicerie', check: (r) => r.listing === true &&
    line(r) === 'Café moulu Cafetest 250 g=7.45|Riz long grain 1 kg=2.9|Sucre blanc 1 kg=1.35' && r.items.every((x) => x.method === 'jsonld') },
  { file: 'prestashop-product.html', href: 'https://drive.example.tn/biscuits/123-biscuits-vanille.html', check: (r, i) => r.items.length === 1 && i.name === 'Biscuits fourrés' &&
    near(i.price, 2.35) && near(i.oldPrice, 2.9) && i.size === '500G' && i.brand === 'Biscotest' && i.method === 'microdata' && i.url === 'https://drive.example.tn/biscuits/123-biscuits-vanille.html' },
  { file: 'prestashop-listing.html', href: 'https://drive.example.tn/promotions', check: (r) => r.listing === true &&
    line(r) === 'Lait chocolaté=0.92/1.1|Huile végétale 5L=17.5|Machine à café=1350|Sucre en morceaux 1kg=1.75' &&
    r.items[0].size === '20CL' && r.items[0].brand === 'TestLait' && r.items[0].url === 'https://drive.example.tn/lait/201-lait-chocolat.html' },
  { file: 'woocommerce-product.html', href: 'https://epicerie.example.tn/produit/thon-huile-olive/', check: (r, i) => r.items.length === 1 && i.name === 'Thon à l\'huile d\'olive 160 g' &&
    near(i.price, 4.6) && near(i.oldPrice, 5.2) && i.sku === 'TH-160' && i.method === 'platform' },
  { file: 'magento-product.html', href: 'https://maison.example.tn/lessive-liquide-3l.html', check: (r, i) => r.items.length === 1 && i.name === 'Lessive liquide Lavetest 3 L - 40 lavages' &&
    near(i.price, 18.9) && near(i.oldPrice, 21.5) && i.sku === 'LAV-3L' && i.method === 'platform' },
  { file: 'shopify-product.html', href: 'https://marche.example.tn/products/amandes-decortiquees?variant=222', check: (r, i) => r.items.length === 1 && i.name === 'Amandes décortiquées' &&
    near(i.price, 22) && near(i.oldPrice, 25) && i.size === '250 g' && i.brand === 'Marché Exemple' && i.sku === 'AM-250' && i.method === 'jsonld' && /variant=222$/.test(i.url) },
  { file: 'shopify-collection.html', href: 'https://marche.example.tn/collections/epicerie-fine', check: (r) => r.listing === true &&
    line(r) === 'Dattes Deglet 500 g=7.9/9.5|Miel de thym 250 g=24|Harissa traditionnelle=3.2' &&
    r.items[0].url === 'https://marche.example.tn/products/dattes-deglet-500g' && r.items.every((x) => x.method === 'platform') },
  { file: 'odoo-product.html', href: 'https://shop.example.tn/shop/spaghetti-5-500g-12', check: (r, i) => r.items.length === 1 && i.name === 'Spaghetti n°5 Pastatest 500 g' &&
    near(i.price, 1.2) && near(i.oldPrice, 1.45) && i.method === 'platform' },
  { file: 'easyshop-product.html', href: 'https://epicerie.example.tn/list_products/detail.php?id_produit=45', check: (r, i) => r.items.length === 1 && i.name === 'Couscous moyen 1 kg' &&
    near(i.price, 2.85) && i.oldPrice === null && i.method === 'platform' && i.url === 'https://epicerie.example.tn/list_products/detail.php?id_produit=45' },
  { file: 'text-fallback.html', href: 'https://the.example.tn/the-vert-menthe', check: (r, i) => r.items.length === 1 && i.name === 'Thé vert à la menthe 100 g' &&
    near(i.price, 3.45) && near(i.oldPrice, 3.9) && i.size === '100 g' && i.method === 'text' },
  { file: 'non-tnd.html', href: 'https://boutique.example.fr/confiture', check: (r) => r.items.length === 0 },
  { file: 'no-price.html', href: 'https://boutique.example.tn/farine', check: (r) => r.items.length === 0 },
  { file: 'hostile.html', href: 'https://boutique.example.tn/pois-chiches', check: (r, i) => r.items.length === 1 && i.name === 'Pois chiches 500 g' && near(i.price, 2.15) && i.method === 'jsonld' }
];

async function readPage(ctx, html, href, docExpr) {
  const page = await ctx.newPage();
  let requests = 0;
  const errors = [];
  await page.route('**', (route) => { requests++; return route.abort(); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForTimeout(50);
  const before = requests;
  const cdp = await ctx.newCDPSession(page);
  let res;
  try {
    const ev = await cdp.send('Runtime.evaluate', { expression: reader(href, docExpr), returnByValue: true });
    res = ev.exceptionDetails ? { r: { items: [], error: 'exception: ' + ((ev.exceptionDetails.exception && ev.exceptionDetails.exception.description) || ev.exceptionDetails.text) } } : JSON.parse(ev.result.value);
  } catch (e) { res = { r: { items: [], error: 'evaluate: ' + e.message } }; }
  await page.waitForTimeout(50);
  res.requests = requests - before;
  res.errors = errors;
  await cdp.detach().catch(() => {});
  await page.close();
  return res;
}

async function extraction(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 1400 } });
  const errors = [];
  for (const c of CASES) {
    const res = await readPage(ctx, fs.readFileSync(path.join(PAGES, c.file), 'utf8'), c.href);
    const r = res.r || { items: [] }, first = (r.items && r.items[0]) || {};
    let pass = false;
    try { pass = !r.error && r.v === 1 && Array.isArray(r.items) && c.check(r, first); } catch (e) { pass = false; }
    ok('extract.js on ' + c.file, pass, pass ? r.items.length + ' item(s)' + (r.items.length ? ', ' + first.method : '') : JSON.stringify(r).slice(0, 900));
    ok('extract.js on ' + c.file + ': the page unchanged, no global left, no request', res.same === true && res.globals === 0 && res.requests === 0,
      JSON.stringify({ same: res.same, globals: res.globals, requests: res.requests }));
    res.errors.forEach((m) => errors.push(c.file + ': ' + m));
  }
  // never throws: no document, and a document whose every property throws, give an answer with nothing found
  const blank = '<!doctype html><html><head><title>Vide</title></head><body><h1>Vide</h1></body></html>';
  const none = await readPage(ctx, blank, 'https://vide.example.tn/', 'null');
  const throwing = await readPage(ctx, blank, 'https://vide.example.tn/', '{ get documentElement() { throw new Error("no"); }, get body() { throw new Error("no"); }, get title() { throw new Error("no"); },' +
    ' get baseURI() { throw new Error("no"); }, querySelectorAll: function () { throw new Error("no"); }, querySelector: function () { throw new Error("no"); }, getElementsByTagName: function () { throw new Error("no"); } }');
  ok('extract.js never throws: no document, or one that throws everywhere, gives an empty answer',
    [none, throwing].every((x) => x.r && x.r.v === 1 && !x.r.error && Array.isArray(x.r.items) && x.r.items.length === 0), JSON.stringify([none.r, throwing.r]).slice(0, 400));
  ok('extraction pages: no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
}

// ---------- the app with a mocked phone app ----------
let seq = 0;
// (29/12) a flyer page as the shop browser saves it when a page's data has no price: the text read on the screen
const { build: buildOcr } = require('./fixtures/ocr/build.js');
const { FLYERS } = require('./fixtures/ocr/flyers.js');
function pictureSaveOf(pageUrl, spec) {
  const body = buildOcr(spec);
  return { savedAt: new Date().toISOString(), pageUrl, pageTitle: 'Flyer', picture: { w: body.w, h: body.h, lines: body.lines.map((l) => ({ text: l.text, k: l.k, b: l.b, p: l.p })) } };
}
function saveOf(host, items) {
  const url = 'https://' + host + '/page-' + (++seq);
  return { savedAt: new Date().toISOString(), pageUrl: url, pageTitle: 'Page ' + seq,
    result: { v: 1, url, host, title: 'Page ' + seq, listing: items.length > 1,
      items: items.map((x) => Object.assign({ currency: 'TND', oldPrice: null, size: '', brand: '', gtin: '', sku: '', image: '', url: '', method: 'jsonld' }, x)) } };
}
async function appContext(browser, withNative) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, colorScheme: 'light' });
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE)) return route.continue();
    const m = MOCKS.answer(u, { postData: route.request().postData() });
    if (m) return route.fulfill(m);
    console.log('UNMOCKED ' + u);
    return route.abort();
  });
  await ctx.addInitScript(MOCKS.pageHooks);
  if (withNative) {
    await ctx.addInitScript(() => {
      window.__wp = { opened: [], takes: 0 };
      // The phone app's two methods (track N): the shop browser opens, and hands back what was saved there. The saves wait
      // in localStorage (__wp_queue) in this mock, so that a reload finds saves made "while the app was closed".
      window.TuniSmartNative = {
        openShopBrowser: function (url, title) { window.__wp.opened.push({ url: url, title: title }); return 'opened'; },
        takeBrowseSaves: function () { window.__wp.takes++; var q = localStorage.getItem('__wp_queue') || '[]'; localStorage.removeItem('__wp_queue'); return q; }
      };
    });
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return { ctx, page, errors };
}
function helpers(page) {
  return {
    shot: (n) => page.screenshot({ path: path.join(OUT, n + '.png') }),
    wired: () => page.evaluate(() => {
      const reg = TS.ui.handlerNames(), out = [];
      document.querySelectorAll('#sheetBody [data-action]').forEach((e) => { if (reg.click.indexOf(e.getAttribute('data-action')) === -1) out.push('click:' + e.getAttribute('data-action')); });
      document.querySelectorAll('#sheetBody [data-change]').forEach((e) => { if (reg.change.indexOf(e.getAttribute('data-change')) === -1) out.push('change:' + e.getAttribute('data-change')); });
      document.querySelectorAll('#sheetBody [data-form]').forEach((e) => { if (reg.submit.indexOf(e.getAttribute('data-form')) === -1) out.push('form:' + e.getAttribute('data-form')); });
      return out;
    }),
    overflow: () => page.evaluate(() => {
      const b = document.getElementById('sheetBody'), rows = [].slice.call(document.querySelectorAll('#sheetBody .wp-row, #sheetBody .wp-set, #sheetBody .wp-chips'));
      return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, sheet: b ? b.scrollWidth - b.clientWidth : 0,
        rows: rows.reduce((m, r) => Math.max(m, r.scrollWidth - r.clientWidth), 0) };
    }),
    queue: (saves) => page.evaluate((s) => localStorage.setItem('__wp_queue', JSON.stringify(s)), saves),
    lastToast: () => page.evaluate(() => (window.__toasts.length ? window.__toasts[window.__toasts.length - 1] : { text: '', action: '' })),
    sheetTitle: () => page.evaluate(() => (document.getElementById('sheetBack').classList.contains('show') ? document.getElementById('sheetTitle').textContent : '')),
    rows: () => page.evaluate(() => [].slice.call(document.querySelectorAll('#sheetBody .wp-row')).map((r) => {
      const f = r.closest('form'), k = r.getAttribute('data-key'), shop = f.elements['shop_' + k];
      return { name: r.querySelector('.wp-name').textContent, text: r.textContent, tick: f.elements['tick_' + k].checked, pid: f.elements['pid_' + k].value,
        shop: shop.value, shopText: shop.selectedOptions[0] ? shop.selectedOptions[0].textContent : '', size: f.elements['size_' + k].value };
    })),
    pagePrices: () => page.evaluate(() => TS.store.all('prices').filter((p) => p.feed === 'page')),
    pending: () => page.evaluate(() => TS.webprices.pendingCount())
  };
}

(async () => {
  const browser = await pw.chromium.launch({ headless: true });
  await extraction(browser);

  const { ctx, page, errors } = await appContext(browser, true);
  const H = helpers(page);
  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  await page.waitForTimeout(300);
  ok('the shop browser is available with the phone app', await page.evaluate(() => TS.webprices.available()));
  ok('at startup the app asks the phone app for saves', (await page.evaluate(() => window.__wp.takes)) >= 1);
  await page.evaluate(() => {
    TS.actions.ensureProduct('Pois chiches', { id: 'wpe_chick', category: 'pantry', packQty: 500, packUnit: 'g' });
    TS.actions.ensureProduct('Café moulu', { id: 'wpe_coffee', category: 'pantry', packQty: 250, packUnit: 'g' });
  });

  // ---- Settings › Online prices › Shop websites
  await page.evaluate(() => TS.sheets.openSettings('online'));
  await page.waitForSelector('#set-websites');
  const set = await page.textContent('#set-websites');
  ok('Settings › Online prices has Shop websites: every site and "Another website…"', ['Monoprix', 'Carrefour', 'Géant Drive', 'MG', 'Aziza', 'Ben Yaghlane', 'Another website…'].every((s) => set.indexOf(s) !== -1) &&
    (await page.locator('#set-websites [data-action="wp-open"]').count()) === 6, set.slice(0, 200));
  ok('Shop websites says it plainly: the shop\'s website price, indicative, may differ in store; checks are never got around',
    /website price: indicative, and it may differ in store/.test(set) && /never gets around it/.test(set));
  ok('settings: every control has its handler', (await H.wired()).length === 0, (await H.wired()).join(', '));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => document.getElementById('set-websites').scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(150);
  const o1 = await H.overflow();
  ok('settings: no horizontal overflow at 320 px', o1.page <= 0 && o1.sheet <= 0 && o1.rows <= 1, JSON.stringify(o1));
  await H.shot('e-01-settings-shop-websites-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#set-websites [data-action="wp-open"][data-site="geant"]');
  const opened1 = await page.evaluate(() => window.__wp.opened.slice());
  ok('a site opens the shop browser at that site', opened1.length === 1 && opened1[0].url === 'https://www.geantdrive.tn/' && opened1[0].title === 'Géant Drive', JSON.stringify(opened1));
  await page.click('#set-websites [data-action="wp-other"]');
  await page.waitForSelector('form[data-form="wp-address"]');
  ok('"Another website…": every control has its handler', (await H.wired()).length === 0, (await H.wired()).join(', '));
  await page.fill('form[data-form="wp-address"] input[name="url"]', 'http://insecure.example.tn/');
  await page.click('form[data-form="wp-address"] button[type="submit"]');
  const t1 = await H.lastToast();
  ok('"Another website…" refuses an http address', /https/.test(t1.text) && (await page.evaluate(() => window.__wp.opened.length)) === 1, t1.text);
  await page.fill('form[data-form="wp-address"] input[name="url"]', 'www.epicerie-test.tn/produits');
  await page.click('form[data-form="wp-address"] button[type="submit"]');
  await page.waitForTimeout(100);
  ok('"Another website…" opens a typed address, with https', (await page.evaluate(() => window.__wp.opened[1] && window.__wp.opened[1].url)) === 'https://www.epicerie-test.tn/produits' &&
    (await H.sheetTitle()) === 'Settings', await H.sheetTitle());
  await page.evaluate(() => TS.ui.closeSheet(true));

  // ---- the item sheet's "look it up": Open <shop> in the app, with this product as the context
  await page.evaluate(() => TS.sheets.openProduct('wpe_chick'));
  await page.waitForSelector('#sheetBody [data-action="wp-open"]');
  const chips = await page.$$eval('#sheetBody .wp-chips [data-action="wp-open"]', (els) => els.map((e) => e.textContent.trim() + '|' + e.getAttribute('data-pid')));
  ok('the product sheet has "Open <shop> in the app" for this product', chips.indexOf('Open Carrefour in the app|wpe_chick') !== -1 && chips.length === 6, chips.join(', '));
  ok('product sheet: every control has its handler', (await H.wired()).length === 0, (await H.wired()).join(', '));
  await page.click('#sheetBody .wp-chips [data-action="wp-open"][data-site="carrefour"]');
  const ctxStored = await page.evaluate(() => JSON.parse(localStorage.getItem('tunismart_webprices_ctx') || 'null'));
  ok('the browser opens at the site with the product kept as the context', !!ctxStored && ctxStored.productId === 'wpe_chick' && (await page.evaluate(() => window.__wp.opened[2].url)) === 'https://www.carrefour.tn/', JSON.stringify(ctxStored));

  // ---- back from the browser with one price saved: the review opens, for the product of the context
  await H.queue([saveOf('www.carrefour.tn', [{ name: 'Conserve Legumtest 400 g', price: 1.95, size: '400 g', url: 'https://www.carrefour.tn/conserve-legumtest-400g' }])]);
  await page.evaluate(() => TuniSmartApp.onResume());
  await page.waitForTimeout(250);
  ok('back from the shop browser, "Prices saved from websites" opens', (await H.sheetTitle()) === 'Prices saved from websites', await H.sheetTitle());
  const r1 = await H.rows();
  ok('a price saved from a product\'s sheet: ticked, for that product, at the chain\'s shop, with its size', r1.length === 1 && r1[0].tick && r1[0].pid === 'wpe_chick' && r1[0].shop === 'carrefour' && r1[0].size === '400 g', JSON.stringify(r1));
  ok('the row shows the price, the size, the website and why it is there', r1.length === 1 && /1\.950 DT/.test(r1[0].text) && /400 g/.test(r1[0].text) && /carrefour\.tn/.test(r1[0].text) && /Saved from this product’s page/.test(r1[0].text), r1[0] && r1[0].text);
  ok('review: every control has its handler', (await H.wired()).length === 0, (await H.wired()).join(', '));
  ok('nothing is saved before Save', (await H.pagePrices()).length === 0);
  await H.shot('e-02-review-one-price');
  await page.click('#sheetBody form[data-form="wp-save"] button[type="submit"]');
  await page.waitForTimeout(200);
  const saved1 = await H.pagePrices(), ts1 = await H.lastToast();
  ok('Save writes a website price: source online, feed page, indicative, the page and the size', saved1.length === 1 && saved1[0].source === 'online' && saved1[0].indicative === true &&
    saved1[0].productId === 'wpe_chick' && saved1[0].sellerId === 'carrefour' && saved1[0].url === 'https://www.carrefour.tn/conserve-legumtest-400g' && saved1[0].packQty === 400 && saved1[0].packUnit === 'g' &&
    saved1[0].title === 'Conserve Legumtest 400 g' && !saved1[0].promo, JSON.stringify(saved1[0] || {}).slice(0, 400));
  ok('the toast says what was saved and offers Undo', /^Saved 1 website price$/.test(ts1.text) && ts1.action === 'Undo', JSON.stringify(ts1));
  ok('the saves are no longer waiting', (await H.pending()) === 0);

  // ---- the price history and the price form name it: website price, indicative, and the website
  await page.evaluate(() => TS.sheets.openProduct('wpe_chick'));
  await page.waitForTimeout(250);
  await page.evaluate(() => { document.querySelectorAll('#sheetBody details').forEach((d) => { if (/^Price history/.test(d.querySelector('summary').textContent)) { d.open = true; d.scrollIntoView({ block: 'start' }); } }); });
  await page.waitForTimeout(100);
  const hist = await page.evaluate(() => { const d = [].slice.call(document.querySelectorAll('#sheetBody details')).filter((x) => /^Price history/.test(x.querySelector('summary').textContent))[0]; return d ? d.textContent : ''; });
  ok('price history: "Website price · indicative · checked … · carrefour.tn"', /Website price · indicative · checked [^·]+ · carrefour\.tn/.test(hist), hist.slice(0, 300));
  ok('price history: the name as published on the page', /“Conserve Legumtest 400 g”/.test(hist), hist.slice(0, 300));
  await H.shot('e-03-price-history');
  await page.evaluate((id) => TS.sheets.openAddPrice('wpe_chick', null, id), saved1[0].id);
  await page.waitForTimeout(200);
  const srcOpt = await page.evaluate(() => { const s = document.querySelector('form[data-form="price-add"] select[name="source"]'); return s ? s.options[s.selectedIndex].textContent : ''; });
  ok('the price form keeps it as read online: "Website price, indicative — as published by Carrefour (carrefour.tn)"', srcOpt === 'Website price, indicative — as published by Carrefour (carrefour.tn)', srcOpt);
  await page.evaluate(() => TS.ui.closeSheet(true));

  // ---- a page of Monoprix, matched by name; Discard and its Undo; Save and its Undo
  await H.queue([saveOf('www.monoprix.tn', [{ name: 'Café moulu Cafetest 250 g', price: 7.45, size: '250 g', brand: 'Cafetest' }])]);
  await page.evaluate(() => TuniSmartApp.onResume());
  await page.waitForTimeout(250);
  const r2 = await H.rows();
  ok('a price saved from a shop page is matched to the product by its name and size', (await H.sheetTitle()) === 'Prices saved from websites' && r2.length === 1 && r2[0].tick && r2[0].pid === 'wpe_coffee' &&
    r2[0].shop === 'monoprix' && /Matched to your product/.test(r2[0].text), JSON.stringify(r2));
  await page.click('#sheetBody [data-action="wp-discard"]');
  await page.waitForTimeout(150);
  const td = await H.lastToast();
  ok('Discard all saves nothing and offers Undo', (await H.pending()) === 0 && (await H.pagePrices()).length === 1 && td.text === 'Discarded — nothing was saved' && td.action === 'Undo' && !(await H.sheetTitle()), JSON.stringify(td));
  await page.click('#toastAction');
  await page.waitForTimeout(150);
  ok('Undo of Discard puts the price back for review', (await H.pending()) === 1 && (await H.sheetTitle()) === 'Prices saved from websites');
  await page.click('#sheetBody form[data-form="wp-save"] button[type="submit"]');
  await page.waitForTimeout(150);
  const saved2 = await H.pagePrices();
  ok('Save writes it at Monoprix with the brand of the page', saved2.length === 2 && saved2.some((p) => p.productId === 'wpe_coffee' && p.sellerId === 'monoprix' && p.brand === 'Cafetest' && p.price === 7.45), JSON.stringify(saved2.map((p) => [p.productId, p.sellerId, p.price])));
  await page.click('#toastAction');
  await page.waitForTimeout(150);
  ok('Undo of Save removes the price, and the price waits for review again', (await H.pagePrices()).length === 1 && (await H.pending()) === 1 && /^Undone/.test((await H.lastToast()).text), (await H.lastToast()).text);
  await page.evaluate(() => TS.sheets.openSettings('online'));
  await page.waitForSelector('#set-websites [data-action="wp-review"]');
  ok('Settings offers to review the price waiting', /Review 1 saved price\b/.test(await page.textContent('#set-websites')));
  await page.click('#set-websites [data-action="wp-review"]');
  await page.waitForTimeout(150);
  ok('the review opens from Settings', (await H.sheetTitle()) === 'Prices saved from websites');
  await page.click('#sheetBody [data-action="wp-discard"]');
  await page.waitForTimeout(100);
  await page.evaluate(() => TS.ui.closeSheet(true));

  // ---- a page of several prices at Géant (not one of the household's shops yet): the best one ticked, the others not
  await H.queue([saveOf('www.geantdrive.tn', [
    { name: 'Pois chiches Legumtest 500 g', price: 2.15, oldPrice: 2.5, size: '500GR', url: 'https://www.geantdrive.tn/pois-chiches-500g' },
    { name: 'Pois chiches Legumtest 1 kg', price: 3.9, size: '1KG', url: 'https://www.geantdrive.tn/pois-chiches-1kg' },
    { name: 'Lentilles corail 500 g', price: 2.4, size: '500GR', url: 'https://www.geantdrive.tn/lentilles-corail-500g' }])]);
  await page.evaluate(() => TuniSmartApp.onResume());
  await page.waitForTimeout(250);
  const r3 = await H.rows();
  ok('several prices from one page: the best match ticked; another size of it and the unmatched one not', r3.length === 3 && r3[0].tick && r3[0].pid === 'wpe_chick' && !r3[1].tick && r3[1].pid === 'wpe_chick' &&
    !r3[2].tick && r3[2].pid === '' && /Not matched to your products/.test(r3[2].text), JSON.stringify(r3.map((r) => [r.name, r.tick, r.pid])));
  ok('the shop to create is the chain\'s own: "+ New shop: Géant"', r3.length === 3 && r3[0].shop === '__new' && r3[0].shopText === '+ New shop: Géant', JSON.stringify(r3[0] || {}));
  ok('the "was" price is shown as the shop\'s claim', r3.length === 3 && /was 2\.500 DT \(the shop’s claim\)/.test(r3[0].text), r3[0] && r3[0].text);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(150);
  const o2 = await H.overflow();
  ok('review: no horizontal overflow at 320 px', o2.page <= 0 && o2.sheet <= 0 && o2.rows <= 1, JSON.stringify(o2));
  await H.shot('e-04-review-page-of-prices-320');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#sheetBody form[data-form="wp-save"] button[type="submit"]');
  await page.waitForTimeout(200);
  const s3 = await page.evaluate(() => ({ recs: TS.store.all('prices').filter((p) => p.feed === 'page' && p.sellerId === 'geant'), geant: TS.store.get('sellers', 'geant') }));
  ok('Save writes the ticked price only, at the new shop Géant, with the "was" price as a discount claim', s3.recs.length === 1 && !!s3.geant && s3.geant.name === 'Géant' &&
    s3.recs[0].productId === 'wpe_chick' && s3.recs[0].packQty === 500 && s3.recs[0].packUnit === 'g' && !!s3.recs[0].promo && s3.recs[0].promo.kind === 'discount' && s3.recs[0].promo.refPrice === 2.5,
    JSON.stringify(s3).slice(0, 500));
  await page.click('#toastAction');
  await page.waitForTimeout(150);
  ok('Undo removes the price and the shop made for it', await page.evaluate(() => !TS.store.all('prices').some((p) => p.feed === 'page' && p.sellerId === 'geant') && !TS.store.get('sellers', 'geant')) &&
    (await H.pending()) === 3);
  await page.evaluate(() => { TS.webprices.discard(); TS.ui.closeSheet(true); });

  // ---- saved while the app was closed: the review opens at startup
  await H.queue([saveOf('www.monoprix.tn', [{ name: 'Café moulu Cafetest 250 g', price: 7.6, size: '250 g' }])]);
  await page.reload();
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  await page.waitForTimeout(400);
  ok('saves made while the app was closed open the review at startup', (await H.sheetTitle()) === 'Prices saved from websites' && /Matched to your product/.test(await page.textContent('#sheetBody')));
  await page.evaluate(() => TS.ui.closeSheet(true));
  ok('closing the review keeps the saves for later', (await H.pending()) === 1);
  // ---- (integration) "Prices and sources": a shop with no price online offers its website in the app, for this product
  await page.evaluate(() => TS.sheets.openProduct('wpe_chick'));
  await page.waitForSelector('#sheetBody .src-states');
  const states = await page.$$eval('#sheetBody .src-states p', (ps) => ps.map((p) => p.textContent.trim()));
  const stateBtns = await page.$$eval('#sheetBody .src-states [data-action="wp-open"]', (bs) => bs.map((b) => b.getAttribute('data-site') + '|' + b.getAttribute('data-pid') + '|' + b.textContent.trim()));
  ok('Prices and sources: "Monoprix: no price online — save one from its website, or add one you saw", with "Open Monoprix in the app"',
    states.indexOf('Monoprix: no price online — save one from its website, or add one you saw Open Monoprix in the app') !== -1 && stateBtns.indexOf('monoprix|wpe_chick|Open Monoprix in the app') !== -1,
    states.join(' / '));
  ok('…not for Carrefour, which has a price for it (saved from its website)', !states.some((t) => /^Carrefour: no price online/.test(t)) && !stateBtns.some((b) => /^carrefour\|/.test(b)), stateBtns.join(', '));
  ok('…every control has its handler', (await H.wired()).length === 0, (await H.wired()).join(', '));
  await page.evaluate(() => document.querySelector('#sheetBody .src-states').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400);
  await H.shot('e-05-prices-and-sources-open-shop');
  const nOpened = await page.evaluate(() => window.__wp.opened.length);
  await page.click('#sheetBody .src-states [data-action="wp-open"][data-site="monoprix"]');
  const ctxM = await page.evaluate(() => JSON.parse(localStorage.getItem('tunismart_webprices_ctx') || 'null'));
  const openedM = await page.evaluate((n) => window.__wp.opened.slice(n), nOpened);
  ok('…it opens the shop browser at Monoprix with this product as the context', openedM.length === 1 && openedM[0].url === 'https://www.monoprix.tn/' && !!ctxM && ctxM.productId === 'wpe_chick',
    JSON.stringify({ openedM, ctxM }));
  await page.evaluate(() => TS.ui.closeSheet(true));
  // ---- (29/12) a flyer page read from the screen: promotions to review, prices to check and correct, saved with its dates
  await page.evaluate(() => { TS.ui.closeSheet(true); TS.webprices.discard(); }); // only this page waits for review
  await page.evaluate(() => TS.webprices.open('https://view.publitas.com/carrefour-tunisie/flyer/page/2', { site: 'carrefour' }));
  await H.queue([pictureSaveOf('https://view.publitas.com/carrefour-tunisie/flyer/page/2', FLYERS['grid-six'].spec)]);
  await page.evaluate(() => TuniSmartApp.onResume());
  await page.waitForTimeout(250);
  const fr = await page.evaluate(() => [].slice.call(document.querySelectorAll('#sheetBody .wp-row')).map((r) => {
    const f = r.closest('form'), k = r.getAttribute('data-key'), el = (n) => f.elements[n + '_' + k];
    return { key: k, name: r.querySelector('.wp-name').textContent, text: r.textContent, price: el('price') ? el('price').value : null, old: el('old') ? el('old').value : null,
      tick: el('tick').checked, pid: el('pid').value, shop: el('shop').value };
  }));
  ok('a flyer page read from the screen: its promotions to review, each price editable, said to be read from the picture', (await H.sheetTitle()) === 'Prices saved from websites' &&
    fr.length === 6 && fr.every((r) => r.price !== null) && /Read from the picture of the page/.test(fr[0].text), JSON.stringify(fr.map((r) => [r.name, r.price, r.old, r.pid])).slice(0, 400));
  ok('…at the shop the flyer names (Carrefour), under a "Flyer page" heading, with the flyer\'s dates', fr.length === 6 && fr.every((r) => r.shop === 'carrefour') &&
    /^Flyer page/.test(await page.textContent('#sheetBody .wp-page')) && /until /.test(fr[0].text), fr.length ? fr[0].shop + ' · ' + fr[0].text.slice(0, 160) : '');
  const coffeeRow = fr.filter((r) => r.pid === 'wpe_coffee')[0];
  ok('…the coffee is matched to the household\'s Café moulu and ticked; the others are not ticked', !!coffeeRow && coffeeRow.tick && coffeeRow.price === '7.900' && fr.filter((r) => r.tick).length === 1,
    JSON.stringify(fr.map((r) => [r.name, r.tick, r.pid])));
  ok('review of a flyer page: every control has its handler', (await H.wired()).length === 0, (await H.wired()).join(', '));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(150);
  const o4 = await H.overflow();
  ok('review of a flyer page: no horizontal overflow at 320 px', o4.page <= 0 && o4.sheet <= 0 && o4.rows <= 1, JSON.stringify(o4));
  await H.shot('e-06-review-flyer-page-320');
  await page.setViewportSize({ width: 360, height: 740 });
  if (coffeeRow) {
    // a price emptied: refused with a message, nothing saved
    await page.fill('#sheetBody input[name="price_' + coffeeRow.key + '"]', '');
    await page.click('#sheetBody form[data-form="wp-save"] button[type="submit"]');
    await page.waitForTimeout(150);
    ok('…a ticked line with no price is refused with a message', /Enter the price of each ticked line read from a picture/.test((await H.lastToast()).text) && (await H.sheetTitle()) === 'Prices saved from websites',
      (await H.lastToast()).text);
    // the price corrected (as the person read it on the flyer) and saved
    await page.fill('#sheetBody input[name="price_' + coffeeRow.key + '"]', '7,500');
    await page.click('#sheetBody form[data-form="wp-save"] button[type="submit"]');
    await page.waitForTimeout(200);
  }
  const sf = await page.evaluate(() => TS.store.all('prices').filter((p) => p.feed === 'page' && p.productId === 'wpe_coffee' && /flyer/i.test(p.note || '')));
  ok('…saved with the price as corrected, at Carrefour, as a website price that is the flyer\'s offer, with its dates', sf.length === 1 && sf[0].price === 7.5 && sf[0].sellerId === 'carrefour' &&
    sf[0].source === 'online' && sf[0].indicative === true && !!sf[0].promo && sf[0].promo.kind === 'discount' && !!sf[0].validTo && sf[0].promo.expires === sf[0].validTo, JSON.stringify(sf).slice(0, 400));
  await page.evaluate(() => TS.ui.closeSheet(true));

  ok('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await ctx.close();

  // ---- without the phone app: no chips, no Shop websites, nothing at startup or on resume
  const plain = await appContext(browser, false);
  const p2 = plain.page;
  await p2.goto(BASE);
  await p2.waitForSelector('#items li.item', { timeout: 15000 });
  await p2.waitForTimeout(300);
  ok('without the phone app: no shop browser', !(await p2.evaluate(() => TS.webprices.available())));
  await p2.evaluate(() => TS.sheets.openSettings('online'));
  await p2.waitForTimeout(200);
  ok('without the phone app: Online prices has no Shop websites', (await p2.locator('#set-websites').count()) === 0 && (await p2.locator('#set-online').count()) === 1);
  const pid = await p2.evaluate(() => TS.actions.ensureProduct('Pois chiches', { category: 'pantry' }).product.id);
  await p2.evaluate((id) => { TS.ui.closeSheet(true); TS.sheets.openAddPrice(id); }, pid);
  await p2.waitForTimeout(200);
  ok('without the phone app: "Look it up online" has its links but no "Open <shop> in the app"', (await p2.locator('#sheetBody [data-action="wp-open"], #sheetBody [data-action="wp-other"]').count()) === 0 &&
    (await p2.locator('#sheetBody [data-action="ext-link"]').count()) >= 3);
  await p2.evaluate((id) => { TS.ui.closeSheet(true); TS.sheets.openProduct(id); }, pid);
  await p2.waitForTimeout(200);
  const states2 = await p2.$$eval('#sheetBody .src-states p', (ps) => ps.map((p) => p.textContent.trim()));
  ok('without the phone app: Prices and sources keeps "Monoprix: no price online — add one you saw", no "Open … in the app"',
    states2.indexOf('Monoprix: no price online — add one you saw') !== -1 && (await p2.locator('#sheetBody [data-action="wp-open"]').count()) === 0, states2.join(' / '));
  await p2.evaluate(() => { TS.ui.closeSheet(true); TuniSmartApp.onResume(); });
  await p2.waitForTimeout(200);
  ok('without the phone app: resuming opens nothing', !(await p2.evaluate(() => document.getElementById('sheetBack').classList.contains('show'))) && (await p2.evaluate(() => TS.webprices.take().length)) === 0);
  ok('without the phone app: no console or page errors', plain.errors.length === 0, plain.errors.slice(0, 5).join(' | '));
  await plain.ctx.close();

  await browser.close();
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
