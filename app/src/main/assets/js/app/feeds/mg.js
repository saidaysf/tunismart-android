/* TuniSmart — MG connector (audit 26/12/2026: upgrade/audit/mg).
   mg.tn shows a small range (mostly MG's own brands) with prices its terms call "à titre indicatif", no dates, no
   promotions (has_discount is always false, even for flyer prices). So:
   - prices: the site's own search call (POST https://mg.tn/recherche, the phone app's native reader, rule 'mg-search'),
     only when an item is added or picked or on "Check now"; at least 3 s apart (net.js and Java); one search per product
     per 24 h (a "Check now" may repeat it after 10 minutes). Records are source 'online', indicative — never official or
     promotional. Articles that the site lists twice with different prices are never attached automatically;
   - promotions: only a link to MG's catalogue (mgcatalogue.tn), never read;
   - stores: mgall.json, the file MG's own map loads (2023), kept 30 days. Product pages are never fetched. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var SEARCH_URL = 'https://mg.tn/recherche', STORES_URL = 'https://mg.tn/themes/warehouse/assets/js/mgall.json';
  var FLYER_URL = 'https://mgcatalogue.tn/';
  var HOUR = 3600000, CACHE_MS = 24 * HOUR, MANUAL_MS = 10 * 60000, JSON_MAX = 524288, KEEP_PRODUCTS = 120;
  var DMS = /(\d+)\s*°\s*(\d+)\s*'\s*([\d.]+)\s*"\s*([NS])\s+(\d+)\s*°\s*(\d+)\s*'\s*([\d.]+)\s*"\s*([EW])/;
  /** MG's own brands, as the site spells them. */
  var BRANDS = [
    { name: "MG J'aime", re: /\bmg\s*j\s*['\u2019]?\s*aime\b/i },
    { name: 'Koll Youm', re: /\bkoll\s*youm\b/i },
    { name: 'Prestigia', re: /\bprestig(?:ia)?\b/i }
  ];

  function F() { return TS.pricefeed; }
  function clean(s, max) { return F().util.clean(s, max); }
  function num(v) { var n = typeof v === 'number' ? v : Number(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }
  function shallow(o) { var out = {}; Object.keys(o || {}).forEach(function (k) { out[k] = o[k]; }); return out; }
  function mgUrl(v) {
    var s = typeof v === 'string' ? v.trim() : '';
    if (!/^https:\/\/mg\.tn\//.test(s)) return '';
    try { s = encodeURI(decodeURI(s)); } catch (e) { s = encodeURI(s); }
    return s.length <= 300 ? s : '';
  }
  function brandOf(name, given) {
    var g = clean(given, 60);
    if (g) return g;
    for (var i = 0; i < BRANDS.length; i++) if (BRANDS[i].re.test(name)) return BRANDS[i].name;
    return '';
  }

  /** The search body: French words of the product name, form-encoded (≤ 512 bytes). */
  function searchBody(q) {
    var s = clean(q, 80);
    var body = 's=' + encodeURIComponent(s) + '&resultsPerPage=10&ajax=true';
    while (body.length > 512 && s.length > 1) { s = s.slice(0, -1); body = 's=' + encodeURIComponent(s) + '&resultsPerPage=10&ajax=true'; }
    return body;
  }
  /** The search answer → cache items (only the fields used). Same-name articles with different prices are marked. */
  function parseSearch(json, fetchedAt) {
    if (!json || typeof json !== 'object') return null;
    var raw = json.products;
    var list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.keys(raw).map(function (k) { return raw[k]; }) : null);
    if (!list) return null;
    var M = TS.match, out = [];
    list.forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      var id = clean(p.id_product, 12);
      var name = clean(p.name, 140);
      var price = num(p.price_amount);
      if (!/^\d{1,12}$/.test(id) || !name || !(price > 0) || price >= 100000) return;
      var cover = p.cover && typeof p.cover === 'object' ? p.cover : {};
      var by = cover.bySize && typeof cover.bySize === 'object' && !Array.isArray(cover.bySize) ? cover.bySize : {};
      var img = mgUrl((by.small_default && by.small_default.url) || (cover.small && cover.small.url) || (by.home_default && by.home_default.url) || (cover.medium && cover.medium.url));
      var size = M ? M.parseSize(name) : null;
      var it = {
        feed: 'mg', retailer: 'mg', source: 'online', indicative: true, sku: id, barcode: null, title: name,
        brand: brandOf(name, p.manufacturer_name), sizeText: '', price: U.round(price, 3), regularPrice: null, promo: null,
        validFrom: null, validTo: null, url: mgUrl(p.canonical_url) || mgUrl(p.url), image: img, category: clean(p.category_name, 60),
        fetchedAt: fetchedAt, note: 'MG website price, for information only (MG’s terms)'
      };
      if (size && size.packQty > 0) { it.packQty = size.packQty; it.packUnit = size.packUnit; if (size.uses) it.uses = size.uses; }
      out.push(it);
    });
    // the same article listed twice at different prices: never attach either automatically
    var byName = {};
    out.forEach(function (it) { var k = TS.match ? TS.match.normalise(it.title) : it.title.toLowerCase(); (byName[k] = byName[k] || []).push(it); });
    Object.keys(byName).forEach(function (k) {
      var g = byName[k];
      var prices = {};
      g.forEach(function (it) { prices[it.price] = 1; });
      if (g.length > 1 && Object.keys(prices).length > 1) g.forEach(function (it) { it.noAuto = true; it.note = 'MG lists this article twice with different prices'; });
    });
    var pag = json.pagination && typeof json.pagination === 'object' ? json.pagination : {};
    return { items: out, total: num(pag.total_items) };
  }
  /** One DMS position ("36°51'29.84\"N  10°16'8.66\"E") → { lat, lng } or null. */
  function parseDms(s) {
    var m = DMS.exec(String(s || ''));
    if (!m) return null;
    var lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600, lng = Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600;
    if (m[4] === 'S') lat = -lat;
    if (m[8] === 'W') lng = -lng;
    return { lat: U.round(lat, 6), lng: U.round(lng, 6) };
  }
  function title(s) { return String(s).toLowerCase().replace(/(^|[\s\-'])([a-z\u00e0-\u00ff])/g, function (m, a, b) { return a + b.toUpperCase(); }).replace(/\bMg\b/g, 'MG'); }
  /** mgall.json → branches (points outside Tunisia dropped). */
  function parseStores(json) {
    var list = Array.isArray(json) ? json : [];
    var out = [], seen = {};
    list.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var pos = parseDms(s.location);
      var name = clean(s.title, 100);
      var id = clean(s.id === null || s.id === undefined ? s.code : s.id, 20);
      if (!pos || !name || !id || seen[id] || pos.lat < 30 || pos.lat > 38 || pos.lng < 7 || pos.lng > 12) return;
      seen[id] = 1;
      out.push({
        id: 'mg_' + id.replace(/[^A-Za-z0-9-]/g, '-'), retailer: 'mg', name: title(name), address: title(clean(s.address, 160)),
        lat: pos.lat, lng: pos.lng, hours: null, source: 'mg', ref: clean(s.code, 20) || id, format: clean(s.type, 30)
      });
    });
    return out;
  }

  /** Search MG for the product (user actions only; cached per product for 24 h). */
  function lookup(product, ctx) {
    var c = ctx.cache(), now = ctx.now;
    var byProduct = (c && c.byProduct) || {};
    var hit = byProduct[product.id];
    var age = hit ? now - (hit.at || 0) : Infinity;
    var reuse = hit && (age < MANUAL_MS || (age < CACHE_MS && !ctx.manual));
    if (reuse) return Promise.resolve({ result: hit.result === 'ok' ? 'ok' : hit.result, items: hit.result === 'ok' ? ctx.match(product, hit.items || []) : [], note: hit.note || '' });
    var q = (TS.match && TS.match.searchTerms(product.name)) || clean(product.name, 60);
    if (!q) return Promise.resolve({ result: 'not-found', items: [] });
    return ctx.request(SEARCH_URL, { method: 'POST', source: 'mg-search', body: searchBody(q), accept: 'json', maxBytes: JSON_MAX, transport: 'native' }).then(function (r) {
      var entry = { at: now, q: q, items: [], result: 'ok' };
      if (!r.ok) {
        // (C2) MG refused: its challenge page, a 429 / 503, or the phone app holding the request back meanwhile (30 min after
        // a challenge, the Retry-After of a 429) — "no price online", with the next try, never "try again in a moment".
        // Only a challenge page is MG's own answer, kept a day as before; the others are asked again after the wait.
        var ref = F().util.refusal(r, 'mg');
        if (ref) {
          if (TS.net && TS.net.blockedBy(r)) { entry.result = 'blocked'; entry.note = 'MG’s website refused automated checks'; save(ctx, product.id, entry); }
          return { result: 'blocked', items: [], note: F().util.refusalNote('MG’s website', ref, now), extra: F().util.refusalExtra(ref) };
        }
        var res = r.error === 'native-only' ? 'native-only' : r.error === 'offline' ? 'offline' : r.error === 'busy' || r.error === 'budget' ? 'busy' : 'error';
        var note = res === 'native-only' ? 'Only readable in the phone app' : res === 'busy' ? 'Too many checks — try again in a moment' : 'MG’s website could not be read';
        if (res === 'native-only' || res === 'busy' || res === 'offline') return { result: res, items: [], note: note };
        entry.result = res; entry.note = note;
        save(ctx, product.id, entry);
        return { result: res, items: [], note: note };
      }
      var parsed = null;
      try { parsed = parseSearch(JSON.parse(String(r.body || '').replace(/^\uFEFF/, '')), now); } catch (e) { parsed = null; }
      if (!parsed) { entry.result = 'error'; entry.note = 'MG’s answer could not be read'; save(ctx, product.id, entry); return { result: 'error', items: [], note: entry.note }; }
      entry.items = parsed.items;
      save(ctx, product.id, entry);
      return { result: 'ok', items: ctx.match(product, parsed.items), note: parsed.items.length ? '' : 'Not on MG’s website' };
    });
  }
  function save(ctx, productId, entry) {
    var c = shallow(ctx.cache());
    var map = shallow(c.byProduct);
    map[productId] = entry;
    // (C4) an answer older than a day is never used again (lookup, itemsOf): not kept either
    Object.keys(map).forEach(function (k) { if (!map[k] || ctx.now - (map[k].at || 0) >= CACHE_MS) delete map[k]; });
    var keys = Object.keys(map).sort(function (a, b) { return (map[a].at || 0) - (map[b].at || 0); });
    while (keys.length > KEEP_PRODUCTS) delete map[keys.shift()];
    c.byProduct = map;
    ctx.setCache(c);
  }
  function itemsOf(c, now) {
    var out = [], seen = {};
    var map = (c && c.byProduct) || {};
    Object.keys(map).forEach(function (pid) {
      var e = map[pid];
      if (!e || now - (e.at || 0) >= CACHE_MS) return;
      (e.items || []).forEach(function (it) { if (!seen[it.sku]) { seen[it.sku] = 1; out.push(it); } });
    });
    return out;
  }
  function branches(ctx) {
    return ctx.request(STORES_URL, { accept: 'json', maxBytes: 262144, transport: 'native' }).then(function (r) {
      // (F1) why a list could not be read; a list read but empty is an empty list
      if (!r.ok) return { error: F().util.failureOf(r, 'mg') };
      try { return { list: parseStores(JSON.parse(String(r.body || '').replace(/^\uFEFF/, ''))), asOf: '2023' }; } catch (e) { return { error: 'error' }; }
    });
  }

  TS.feeds = TS.feeds || {};
  TS.feeds.mg = { parseSearch: parseSearch, parseStores: parseStores, parseDms: parseDms, searchBody: searchBody, SEARCH_URL: SEARCH_URL };
  if (TS.pricefeed && TS.pricefeed.register) {
    TS.pricefeed.register({
      id: 'mg', retailer: 'mg', transport: 'native', minIntervalMs: 3000, background: false,
      lookup: lookup, branches: branches,
      items: function (ctx) { return itemsOf(ctx.cache(), ctx.now); },
      flyers: function () { return [{ retailer: 'mg', title: 'MG catalogue', validFrom: null, validTo: null, url: FLYER_URL, kind: 'link' }]; }
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
