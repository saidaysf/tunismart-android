// Integration of the photo reading and browse-and-save tracks (CONTRACTS.md of 27/12: N = the Android app, U = the photo
// screens, W = the web side of the shop browser): what the phone app answers is what the web app expects, and README.txt
// says what they do. The Java is read as text (it is compiled only by GitHub Actions); the web side runs here. Run with:  node --test tests/
// Self-contained: an in-memory phone storage and a fake phone app (TuniSmartNative). Every shop, product and price is invented.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const TS = require('./load-engine.js');
const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'app', 'src', 'main', 'assets', 'js');
const JAVA = path.join(ROOT, 'app', 'src', 'main', 'java', 'com', 'tunismart', 'shopper');
const java = (f) => fs.readFileSync(path.join(JAVA, f), 'utf8');
/** The code of a Java file without its comments (a "//" inside a string such as "https://" is kept). */
const codeOnly = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };
globalThis.fetch = () => Promise.reject(new TypeError('no network in this test'));
const copy = (o) => JSON.parse(JSON.stringify(o));
const mem = { docs: {} };
TS.db = {
  mode: () => 'indexeddb', open: () => Promise.resolve(),
  loadAll: () => Promise.resolve(Object.keys(mem.docs).map((k) => copy(mem.docs[k]))),
  writeBatch: (rows) => { rows.forEach((r) => { const k = r.c + ':' + r.id; if (r.doc === null) delete mem.docs[k]; else mem.docs[k] = { c: r.c, id: r.id, doc: copy(r.doc) }; }); return Promise.resolve(); },
  putBlob: () => Promise.resolve(), getBlob: () => Promise.resolve(null), deleteBlob: () => Promise.resolve(),
  clearAll: () => { mem.docs = {}; return Promise.resolve(); }, persist: () => Promise.resolve(false)
};
['core/bridge.js', 'app/ocr.js', 'data/store.js', 'data/seed.js', 'data/sources.js', 'app/actions.js', 'app/net.js', 'app/pricefeed.js', 'app/branches.js', 'app/webprices.js']
  .forEach((f) => require(path.join(JS, f)));
const { store: S, actions: A, ocr: O, webprices: W, bridge: B } = TS;

test('IP1: every answer of recognizeText (MainActivity, PhotoText) has its own words in TS.ocr; limits, ids and the body agree', async () => {
  const main = codeOnly(java('MainActivity.java')), photo = codeOnly(java('PhotoText.java'));
  const method = /public String recognizeText\([^)]*\) \{[\s\S]*?\n {8}\}\n/.exec(main);
  assert.ok(method, 'MainActivity.Bridge.recognizeText');
  const codes = new Set();
  [method[0], photo].forEach((src) => src.split('\n').filter((l) => /\breturn\b|\berror\s*=|errorMeta\(/.test(l) && !/\.put\(/.test(l))
    .forEach((l) => { for (const m of l.matchAll(/"([a-z_]+)"/g)) codes.add(m[1]); }));
  assert.deepEqual([...codes].sort(), ['bad_image', 'bad_request', 'busy', 'error', 'no_memory', 'not_app_page', 'ocr_failed', 'queued', 'too_large', 'unavailable'],
    'the codes the phone app answers (a new one needs its words in js/app/ocr.js)');
  const generic = /^Couldn’t read the text — try again with the whole receipt flat and well lit$/;
  const own = { busy: /^Still reading the last photo/, too_large: /too large to read/, bad_image: /could not be opened/, no_memory: /^Not enough memory on the phone/,
    unavailable: /does not work on this phone — enter the amounts yourself$/, not_app_page: /only in the TuniSmart app$/, error: generic, bad_request: generic, ocr_failed: generic };
  [...codes].filter((c) => c !== 'queued').forEach((c) => {
    const m = O.message(c), t = O.message(c, 'tag');
    assert.match(m, own[c], c);
    assert.ok(m.length < 110 && m.indexOf(c) === -1 && /^[A-Z]/.test(m), 'short words, not the code: ' + c);
    assert.ok(typeof t === 'string' && t.indexOf(c) === -1, 'tag wording: ' + c);
  });
  assert.match(O.message('unavailable', 'tag'), /enter the price yourself$/);
  assert.match(O.message('ocr_failed', 'tag'), /the whole price tag in the photo, sharp and well lit$/);
  // the same limits on both sides: 12,000,000 characters of base64, 1500 lines
  const ocrSrc = fs.readFileSync(path.join(JS, 'app', 'ocr.js'), 'utf8');
  const javaMax = Number(/MAX_CHARS = (\d+)/.exec(photo)[1]), javaLines = Number(/MAX_LINES = (\d+)/.exec(photo)[1]);
  assert.equal(Number(/MAX_CHARS = (\d+)/.exec(ocrSrc)[1]), javaMax);
  assert.equal(Number(/MAX_LINES = (\d+)/.exec(ocrSrc)[1]), javaLines);
  assert.equal(javaMax, 12000000);
  // the ids TS.bridge makes pass PhotoText.validId (letters, digits, '_' and '-', 1 to 64): the id goes into a script
  assert.match(photo, /if \(n < 1 \|\| n > MAX_ID\) return false;/);
  const seen = [];
  globalThis.TuniSmartNative = { recognizeText: (id) => { seen.push(id); return 'busy'; } };
  try {
    for (let i = 0; i < 3; i++) assert.deepEqual(await B.call((N, id) => N.recognizeText(id, 'x'), 1000), { meta: { status: 0, error: 'busy' }, body: null });
  } finally { delete globalThis.TuniSmartNative; }
  assert.equal(seen.length, 3);
  seen.forEach((id) => assert.match(id, /^[A-Za-z0-9_-]{1,64}$/));
  // the body: N delivers the JSON text (a string, like every fetchText body); an object is read the same
  const body = { w: 800, h: 600, lines: [{ text: 'LAIT 1L', k: 0, b: [1, 2, 3, 4], p: null, words: [{ text: 'LAIT', b: null }] }] };
  assert.match(photo, /buildScript\(photo\.id, error == null \? OK_META : errorMeta\(error\), error == null \? body : null\)/);
  assert.deepEqual(O._readBody(JSON.stringify(body)), O._readBody(copy(body)));
  assert.equal(O._readBody(JSON.stringify(body)).lines[0].text, 'LAIT 1L');
});

test('IP2: a page saved in the shop browser (BrowseSaves.java) comes back through TS.webprices.take() with every field; the caps agree', async () => {
  await S.reset();
  A.bootstrap(null);
  await S.flush();
  W._reset();
  const saves = java('BrowseSaves.java'), browse = codeOnly(java('BrowseActivity.java')), main = codeOnly(java('MainActivity.java'));
  // the caps of the store are those of the web side
  assert.equal(Number(/MAX_SAVES = (\d+)/.exec(saves)[1]), W.MAX_SAVES);
  assert.equal(Number(/MAX_ITEMS = (\d+)/.exec(saves)[1]), W.MAX_ITEMS);
  assert.equal(Number(/MAX_NAME = (\d+)/.exec(saves)[1]), 160);
  assert.deepEqual(/METHODS = \{([^}]*)\}/.exec(saves)[1].split(',').map((s) => s.trim().replace(/"/g, '')), ['jsonld', 'microdata', 'meta', 'platform', 'text']);
  assert.match(saves, /new SimpleDateFormat\("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale\.US\)/);
  // what the page is given back: the array, then forgotten; "[]" when there is none, when the frame is not the app's, on errors
  assert.match(main, /public String takeBrowseSaves\(\) \{\s*try \{\s*if \(!appPage\) return "\[\]";\s*return BrowseSaves\.take\(MainActivity\.this\);\s*\} catch \(Throwable t\) \{\s*return "\[\]";/);
  assert.match(browse, /BrowseSaves\.append\(this, BrowseSaves\.entry\(pageUrl, pageTitle, result\)\)/);
  // the web app takes them at startup and on every resume (MainActivity calls TuniSmartApp.onResume())
  assert.match(main, /webView\.evaluateJavascript\("window\.TuniSmartApp&&TuniSmartApp\.onResume\(\)", null\)/);
  const app = fs.readFileSync(path.join(JS, 'ui', 'app.js'), 'utf8');
  assert.match(app, /TS\.webpricesUI\.onResume\(\)/);
  assert.match(app, /TS\.webpricesUI\.onStart\(\)/);
  // two saves exactly as BrowseSaves writes them (entry + cleanResult): a product page, and a page where nothing was found
  const item = (o) => Object.assign({ name: 'Lait demi-écrémé Exemple 1 L', price: 1.35, oldPrice: null, currency: 'TND', size: '1 L', brand: 'Exemple', gtin: '', sku: 'EX-1', image: '', url: '', method: 'jsonld' }, o);
  const written = [
    { savedAt: '2026-12-27T18:42:05Z', pageUrl: 'https://www.shop.example.tn/lait-1l', pageTitle: 'Lait demi-écrémé Exemple 1 L',
      result: { v: 1, url: 'https://www.shop.example.tn/lait-1l', host: 'www.shop.example.tn', title: 'Lait', listing: false,
        items: [item({ oldPrice: 1.5, url: 'https://www.shop.example.tn/lait-1l', image: 'https://www.shop.example.tn/i/lait.jpg' }), item({ name: 'Riz long 1 kg', price: 2.9, size: '', method: '' })] } },
    { savedAt: '2026-12-27T18:43:00Z', pageUrl: 'https://www.shop.example.tn/', pageTitle: 'Accueil', result: { v: 1, error: 'bad_result', items: [] } }
  ];
  let takes = 0;
  globalThis.TuniSmartNative = { openShopBrowser: () => 'opened', takeBrowseSaves: () => { takes++; return takes === 1 ? JSON.stringify(written) : '[]'; } };
  try {
    assert.equal(W.available(), true);
    const got = W.take();
    assert.equal(takes, 1);
    assert.equal(got.length, 1, 'a page where nothing was found gives nothing to review');
    const s = got[0];
    assert.deepEqual([s.savedAt, s.pageUrl, s.pageTitle, s.host, s.listing], ['2026-12-27T18:42:05.000Z', 'https://www.shop.example.tn/lait-1l', 'Lait demi-écrémé Exemple 1 L', 'www.shop.example.tn', false]);
    assert.deepEqual(s.items.map((x) => [x.name, x.price, x.oldPrice, x.currency, x.size, x.brand, x.sku, x.url, x.image, x.method]), [
      ['Lait demi-écrémé Exemple 1 L', 1.35, 1.5, 'TND', '1 L', 'Exemple', 'EX-1', 'https://www.shop.example.tn/lait-1l', 'https://www.shop.example.tn/i/lait.jpg', 'jsonld'],
      ['Riz long 1 kg', 2.9, null, 'TND', '', 'Exemple', 'EX-1', '', '', 'text']]);
    assert.deepEqual(W.take(), [], 'taken once: the phone app forgets them');
  } finally { delete globalThis.TuniSmartNative; }
  assert.equal(W.available(), false, 'without the phone app');
  assert.deepEqual(W.take(), []);
});

test('IP3: README.txt says what the photos and the shop browser do, and what leaves the phone', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.txt'), 'utf8').replace(/\s+/g, ' ');
  // the features, and that nothing is saved without the person's confirmation
  ['"Scan receipt"', '"Scan a receipt"', '"Read the price tag"', '"Open <shop> in the app"', '"Save price"', '"Prices saved from websites"', '"Shop websites"'].forEach((s) => {
    assert.ok(readme.indexOf(s) !== -1, 'README names ' + s);
  });
  assert.match(readme, /Nothing read from a photo or a shop's page is saved until you confirm it\./);
  // the sources: a website price is indicative, a "was" price the shop's claim; receipts and tags are the household's own
  assert.match(readme, /"Website price · indicative"/);
  assert.match(readme, /the shop's own claim/);
  assert.match(readme, /a receipt gives your own receipt prices \("Receipt"\), a shelf tag a price "seen on the shelf \/ label"/);
  // privacy: no "No analytics" any more — ML Kit's statistics are said, the photos stay on the phone
  assert.doesNotMatch(readme, /No analytics/);
  assert.match(readme, /ML Kit itself sends Google performance and usage statistics about the text recognition, not the photos/);
  assert.match(readme, /the app never sends the photos or their text anywhere/);
  // the shop browser: a browser the person drives, reading one page on Save price, never getting around a check
  assert.match(readme, /The app reads a page only when you tap Save price, and only that page/);
  assert.match(readme, /If a site shows a check, you pass it yourself as you would in any browser; if it refuses, the app does not try to get around it\./i);
  assert.match(readme, /the cookies it sets stay in the app/);
  // the APK and the build: ARM only, as app/build.gradle filters it
  const gradle = fs.readFileSync(path.join(ROOT, 'app', 'build.gradle'), 'utf8');
  assert.match(gradle, /abiFilters 'arm64-v8a', 'armeabi-v7a'/);
  assert.match(readme, /The APK runs on ARM phones only \(arm64-v8a and armeabi-v7a/);
  // the browser checks: every script ui-all.js runs is named
  const all = fs.readFileSync(path.join(__dirname, 'ui-all.js'), 'utf8');
  const scripts = /const SCRIPTS = \[([^\]]*)\]/.exec(all)[1].match(/ui-[A-Za-z0-9]+/g);
  assert.deepEqual(scripts, ['ui-smoke', 'ui-A1', 'ui-A2a', 'ui-A2b', 'ui-B', 'ui-C', 'ui-D', 'ui-E']);
  scripts.slice(1).forEach((s) => assert.ok(readme.indexOf(s + ' ') !== -1, 'README names ' + s));
  assert.match(readme, /the seven feature checks/);
});
