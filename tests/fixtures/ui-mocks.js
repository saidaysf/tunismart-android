// Shared Playwright route answers for the browser checks (tests/ui-smoke.js and the per-track tests/ui-*.js): every outside
// host the app can reach (the CSP of index.html and the code) gets a synthetic answer, so a run is offline and gives the
// same result every time. Node only, not part of the app. Every name, price, code and place here is invented (design D12).
//   search.openfoodfacts.org     Add Items suggestions, photo search: one invented hit (or the caller's own hits)
//   world.openfoodfacts.org      product by barcode: "not found"
//   images/static.openfoodfacts  pictures: a JPEG (the app's own banner)
//   btoc/int01.azizacdn.com      Aziza's catalogue, store list and pictures; prices.openfoodfacts.org (Open Prices):
//                                A2a's fixtures (feeds/mock-routes.js), the week moved to the week of the run
//   mg.tn pictures               a tiny PNG (MG's pages and search are read only by the Android app, never by a page)
//   tile.openstreetmap.org       map tiles: a tiny PNG
//   overpass-api.de              shops near the point asked about: five invented shops placed around it
//   nominatim.openstreetmap.org  allowed by the CSP, not used by the code: an empty answer
// Same origin, also answered (osmExtract): the app's saved copy of OpenStreetMap shops, data/osm-shops-tn.json, so that
// the branch picker lists invented shops only.
// Never answered here, on purpose: *.supabase.co (live sharing is not set up in these checks; tests/sync-two-phones.js
// covers it with tools/mock-supabase.js), mg.tn pages and www.carrefour.tn (native-only hosts: a page asking for them is a
// defect). answer() returns null for them, and the checks then abort the request and fail, printing its URL.
'use strict';
const fs = require('fs');
const path = require('path');
const FEEDS = require('./feeds/mock-routes.js');

const ASSETS = path.join(__dirname, '..', '..', 'app', 'src', 'main', 'assets');
const JPEG = fs.readFileSync(path.join(ASSETS, 'img', 'banner.jpg'));
// A 1×1 light grey PNG: map tiles and shop pictures (a blank map in the screenshots).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN49uIVAAVwArnX2GQ7AAAAAElFTkSuQmCC', 'base64');
const CORS = { 'access-control-allow-origin': '*' };

/** The Open Food Facts hit ui-smoke has always used: an invented milk (no price; Open Food Facts has none). */
const OFF_HITS = [{ code: '6191234567890', product_name: 'Lait demi-écrémé', brands: ['Délice'], quantity: '1 L',
  image_front_url: 'https://images.openfoodfacts.org/x/front.jpg', image_front_small_url: 'https://images.openfoodfacts.org/x/front.200.jpg' }];

function json(body, status) { return { status: status || 200, contentType: 'application/json', headers: CORS, body: typeof body === 'string' ? body : JSON.stringify(body) }; }
function picture(buf, type) { return { status: 200, contentType: type, headers: CORS, body: buf }; }
function hostOf(url) { const m = /^https?:\/\/([^\/?#:]+)/i.exec(String(url || '')); return m ? m[1].toLowerCase() : ''; }

/** Synthetic shops around the point a page asks Overpass about (offsets in metres), shaped like Overpass answers. */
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

/** The date the synthetic copy of OpenStreetMap says it was made; the branch picker shows it ("data of 1 Dec 2026"). */
const EXTRACT_DATE = '2026-12-01T06:00:00Z';
/** The app's own copy of OpenStreetMap shops (data/osm-shops-tn.json, same origin, read when the branch picker opens).
    The checks answer it with osmExtract() so that every shop they see is invented (the real copy is real shops). */
function isExtract(url) { return /\/data\/osm-shops-tn\.json([?#]|$)/.test(String(url || '')); }
/** A synthetic copy in the format of data/osm-shops-tn.json ('tunismart-osm-shops/1', tools/osm-extract.js): the five
    invented shops of overpassAnswer, around the area of the point given (rounded to 0.01° as the app rounds the home for
    Overpass), so a later "Find shops near home" finds the same shops at the same places. */
function osmExtract(point) {
  const lat = point ? Number(Number(point.lat).toFixed(2)) : 0, lng = point ? Number(Number(point.lng).toFixed(2)) : 0;
  const els = overpassAnswer('around:6000,' + lat + ',' + lng).elements;
  return { format: 'tunismart-osm-shops/1', date: EXTRACT_DATE, attribution: '© OpenStreetMap contributors (ODbL)', license: 'ODbL-1.0',
    source: 'invented shops for the browser checks (tests/fixtures/ui-mocks.js)',
    fields: ['ref', 'lat', 'lng', 'name', 'ar', 'alt', 'brand', 'kind', 'addr', 'hours'], count: els.length, leftOut: 0,
    rows: els.map((e) => ['n' + e.id, e.lat, e.lon, e.tags.name || '', '', '', e.tags.brand || '', e.tags.shop || '', '', e.tags.opening_hours || '']) };
}

/** { status, contentType, headers, body } for an outside request, or null when no synthetic answer exists for it.
    opts: { now (ms, for the feed fixtures' week), postData (the request body, for Overpass), offHits (array, or a function
    of the url giving the hits) }. */
function answer(url, opts) {
  opts = opts || {};
  const host = hostOf(url);
  if (!host) return null;
  if (host === 'search.openfoodfacts.org') {
    const hits = typeof opts.offHits === 'function' ? opts.offHits(url) : (opts.offHits || OFF_HITS);
    return json({ hits: hits || [] });
  }
  if (host === 'world.openfoodfacts.org') return json({ status: 0, status_verbose: 'product not found' });
  if (host === 'images.openfoodfacts.org' || host === 'static.openfoodfacts.org') return picture(JPEG, 'image/jpeg');
  // Aziza (catalogue, store list, pictures) and Open Prices: track A2a's synthetic fixtures.
  const feed = FEEDS.answer(url, opts.now || Date.now());
  if (feed) return feed;
  if (host === 'mg.tn' && /\.(jpe?g|png|webp|gif)(\?.*)?$/i.test(url)) return picture(PNG, 'image/png');
  if (host === 'tile.openstreetmap.org' && /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(url)) return picture(PNG, 'image/png');
  if (url === 'https://overpass-api.de/api/interpreter') return json(overpassAnswer(opts.postData));
  if (host === 'nominatim.openstreetmap.org') return json([]);
  return null;
}

/** Page hooks for the checks, added with ctx.addInitScript before the app loads: every message shown in the toast, in
    order (window.__toasts: [{ text, action }]), and every request for the phone's location (window.__geoCalls). */
function pageHooks() {
  window.__toasts = [];
  window.__geoCalls = 0;
  if (navigator.geolocation) {
    const g = navigator.geolocation, one = g.getCurrentPosition.bind(g), watch = g.watchPosition.bind(g);
    g.getCurrentPosition = function () { window.__geoCalls++; return one.apply(null, arguments); };
    g.watchPosition = function () { window.__geoCalls++; return watch.apply(null, arguments); };
  }
  document.addEventListener('DOMContentLoaded', function () {
    const t = document.getElementById('toastText'), a = document.getElementById('toastAction');
    if (!t || !window.MutationObserver) return;
    // Each message replaces the text node: every node added is one message, even two set in the same task (the
    // button label is known only for the last one of a batch).
    new MutationObserver(function (records) {
      records.forEach(function (r) { for (let i = 0; i < r.addedNodes.length; i++) window.__toasts.push({ text: r.addedNodes[i].textContent, action: '' }); });
      if (window.__toasts.length) window.__toasts[window.__toasts.length - 1].action = a ? a.textContent : '';
    }).observe(t, { childList: true });
  });
}

/** Mocked requests per host, for the run's log: "btoc.azizacdn.com 12, tile.openstreetmap.org 9 …". */
function counter() {
  const byHost = {};
  return {
    add(url) { const h = hostOf(url); byHost[h] = (byHost[h] || 0) + 1; },
    text() { return Object.keys(byHost).sort().map((h) => h + ' ' + byHost[h]).join(', ') || 'none'; },
    count(h) { return h ? byHost[h] || 0 : Object.keys(byHost).reduce((n, k) => n + byHost[k], 0); }
  };
}

module.exports = { answer, overpassAnswer, osmExtract, isExtract, EXTRACT_DATE, pageHooks, counter, hostOf, OFF_HITS, PNG, JPEG };
