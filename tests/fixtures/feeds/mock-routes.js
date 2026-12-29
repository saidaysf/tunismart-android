// Synthetic answers for the price-feed hosts a browser page can reach (btoc.azizacdn.com, api.tiktak.space, prices.openfoodfacts.org),
// for Playwright route mocks (tests/ui-A2a.js; tests/ui-smoke.js at integration). Node only, not part of the app.
// The fixtures' week (23–29 Dec 2026) is moved to the week of `now`, so the catalogue is current whenever the test runs.
// mg.tn and www.carrefour.tn are never requested by a page (native-only): nothing to mock for them.
'use strict';
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const DAY = 86400000;
function iso(ms) { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
/** The fixture dates → the same days relative to the Wednesday starting the week of `now`. */
function shifter(now) {
  const d = new Date(now); d.setHours(12, 0, 0, 0);
  const wed = d.getTime() - ((d.getDay() - 3 + 7) % 7) * DAY;
  const base = new Date(2026, 11, 23, 12).getTime(); // Wednesday 23 December 2026 in the fixtures
  return (text) => text.replace(/20\d\d-\d\d-\d\d/g, (m) => {
    const t = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, Number(m.slice(8, 10)), 12).getTime();
    return iso(wed + Math.round((t - base) / DAY) * DAY);
  });
}
const GROUP_FILE = { 515: 'aziza-week-food.json', 664: 'aziza-week-hygiene.json', 5: 'aziza-week-nonfood.json' };
const EMPTY = JSON.stringify({ items: [], paging: { current_page: 1, per_page: 17175, total: 0, last_page: 1 } });
// Article pictures on Aziza's CDNs (shown as thumbnails in the Add Items suggestions): a tiny grey PNG, 1 × 1 px.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** { status, contentType, headers, body } for a request a page makes, or null when it is not a feed host. */
function answer(url, now) {
  const shift = shifter(now || Date.now());
  const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body });
  const A = 'https://btoc.azizacdn.com/backend/public/api/aziza/';
  let m;
  if (url.indexOf(A + 'getProducts?category_ids=695&no_cache=') === 0) return json(shift(read('aziza-catalogues.json')));
  if ((m = /getProducts\?oc_debut=(\d{4}-\d{2}-\d{2})&oc_fin=\d{4}-\d{2}-\d{2}&category_ids=(\d+)/.exec(url))) {
    const cur = shift('2026-12-23'), next = shift('2026-12-30');
    if (m[1] === cur && GROUP_FILE[m[2]]) return json(shift(read(GROUP_FILE[m[2]])));
    if (m[1] === next && m[2] === '515') return json(shift(read('aziza-week-next.json')));
    return json(EMPTY);
  }
  if ((m = /^https:\/\/btoc\.azizacdn\.com\/backend\/public\/api\/aziza\/getProducts\/(\d+)$/.exec(url))) {
    return json(m[1] === '90000001' ? shift(read('aziza-detail.json')) : JSON.stringify({ status: 'success', items: { sku: m[1], ean: '' } }));
  }
  if (url === A + 'Magasins') return json(read('aziza-stores.json'));
  if (/^https:\/\/(btoc|int01)\.azizacdn\.com\/[^?#]+\.(jpe?g|png|webp|gif)(\?.*)?$/i.test(url)) return { status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PNG };
  if (url.indexOf('https://btoc.azizacdn.com/') === 0) return { status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' };
  // Ben Yaghlane's online shop (TikTak API, 28/12): its category list and the two pages of its promotions category
  const T = 'https://api.tiktak.space/api/v1/';
  if (url.indexOf(T + 'categories-read/?') === 0) return json(read('benyaghlane-categories.json'));
  if (url.indexOf(T + 'products-read/?') === 0) return json(read(/[?&]page=2(&|$)/.test(url) ? 'benyaghlane-promos-p2.json' : /[?&]page=1(&|$)/.test(url) ? 'benyaghlane-promos-p1.json' : 'benyaghlane-empty.json'));
  if (url.indexOf(T) === 0) return { status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' };
  if (/^https:\/\/cloudtiktak\.com\/media\/[^?#]+\.(jpe?g|png|webp|gif)(\?.*)?$/i.test(url)) return { status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PNG };
  if (url.indexOf('https://prices.openfoodfacts.org/api/v1/prices?') === 0) {
    return json(/product_code=6190000000017&/.test(url) ? read('openprices-milk.json') : JSON.stringify({ items: [], total: 0, page: 1, size: 20, pages: 0 }));
  }
  return null;
}
module.exports = { answer, shifter };
