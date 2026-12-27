/* TuniSmart — Open Prices connector (audit 26/12/2026: upgrade/audit/opendata).
   Prices shared by shoppers on Open Prices (Open Food Facts, ODbL), found by barcode: the product's own barcode, or the
   EAN of an article matched during the same check. Very few Tunisian prices exist and some are wrong, so:
   - only on user actions (added, picked, "Check now"): the site asks robots not to crawl its API; at most 1 request per
     2 s (net.js); one lookup per barcode per 24 h;
   - records are source 'community' with the price's own date (always shown as old prices), the shop and the proof type;
   - only prices in TND at a shop the household has (the chain sellers, or a shop of the same name); a price far from
     the household's other prices for the product is left out. Others stay in the cache and are mentioned in the state. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var API = 'https://prices.openfoodfacts.org/api/v1/prices';
  var HOUR = 3600000, CACHE_MS = 24 * HOUR, JSON_MAX = 524288, KEEP_CODES = 200, MAX_CODES = 2;
  // Tested on normalised names (TS.match.normalise: "ة" is "ه" there). Most Tunisian prices on Open Prices are at
  // "المغازة العامة" (MG, Sousse: 40 of 47 in the audit), with no brand tag.
  var CHAINS = [
    { id: 'aziza', re: /\baziza\b|\u0639\u0632\u064a\u0632\u0647/ },
    { id: 'carrefour', re: /\bcarrefour\b|\u0643\u0627\u0631\u0641\u0648\u0631/ },
    { id: 'monoprix', re: /\bmonoprix\b|\u0645\u0648\u0646\u0648\u0628\u0631\u064a/ },
    { id: 'mg', re: /(^|\s)mg(\s|$)|maga[sz]in general|\u0645\u063a\u0627\u0632\u0647 \u0627\u0644\u0639\u0627\u0645\u0647/ },
    { id: 'benyaghlane', re: /\bben\s*yagh?l[ae]ne?\b|\u0628\u0646 \u064a\u063a\u0644\u0627\u0646/ }
  ];
  /** The starter shops named after a kind of shop ("Butcher", "Droguerie"): never "a shop of the same name". */
  var GENERIC = { souk: 1, produce: 1, droguerie: 1, butcher: 1, poultry: 1, fish: 1, attar: 1, cremerie: 1 };
  var PROOF = { PRICE_TAG: 'price tag', RECEIPT: 'receipt', GDPR_REQUEST: 'shop data', SHOP_IMPORT: 'shop data' };

  function F() { return TS.pricefeed; }
  function clean(s, max) { return F().util.clean(s, max); }
  function num(v) { var n = typeof v === 'number' ? v : Number(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }
  function day(s) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s || '')); return m ? m[1] : null; }
  function shallow(o) { var out = {}; Object.keys(o || {}).forEach(function (k) { out[k] = o[k]; }); return out; }
  function norm(s) { return TS.match ? TS.match.normalise(s) : String(s || '').toLowerCase(); }

  function lookupUrl(code) { return API + '?product_code=' + encodeURIComponent(code) + '&currency=TND&order_by=-date&size=20'; }

  /** The answer → community price items (TND only, with a date). */
  function parsePrices(json, code, fetchedAt) {
    var list = json && Array.isArray(json.items) ? json.items : null;
    if (!list) return null;
    var out = [];
    list.forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      var price = num(p.price), date = day(p.date);
      if (!(price > 0) || price >= 10000 || !date || String(p.currency || '').toUpperCase() !== 'TND') return;
      var loc = p.location && typeof p.location === 'object' ? p.location : {};
      var prod = p.product && typeof p.product === 'object' ? p.product : {};
      var proof = p.proof && typeof p.proof === 'object' ? p.proof : {};
      var shop = clean(loc.osm_name || loc.osm_brand, 80);
      var city = clean(loc.osm_address_city, 60);
      var qty = num(prod.product_quantity), unit = String(prod.product_quantity_unit || '').toLowerCase();
      var it = {
        feed: 'openprices', retailer: '', source: 'community', sku: String(num(p.id) || '').slice(0, 14), barcode: String(code),
        title: clean(prod.product_name, 140) || 'Barcode ' + code, brand: clean(String(prod.brands || '').split(',')[0], 60),
        sizeText: clean(prod.quantity, 30), price: U.round(price, 3), regularPrice: null, promo: null, validFrom: null, validTo: null,
        observedOn: date, shop: shop, shopBrand: clean(loc.osm_brand, 60), city: city, proof: PROOF[proof.type] || '',
        url: 'https://prices.openfoodfacts.org/products/' + encodeURIComponent(code), image: '', fetchedAt: fetchedAt
      };
      if (!it.sku) return;
      if (qty > 0 && (unit === 'g' || unit === 'ml')) { it.packQty = qty; it.packUnit = unit; }
      var was = num(p.price_without_discount);
      if (p.price_is_discounted === true && was > price) { it.promo = { kind: 'discount', refPrice: U.round(was, 3), expires: date, text: 'Reduced price seen on ' + date }; it.regularPrice = U.round(was, 3); }
      it.note = ['Open Prices (ODbL)', [shop, city].filter(Boolean).join(', '), it.proof, 'seen ' + date].filter(Boolean).join(' · ');
      out.push(it);
    });
    return out;
  }
  /** The household's shop for a community price: a chain seller, or a shop of the same name. '' when none. */
  function sellerFor(it, sellers) {
    var name = norm(it.shopBrand + ' ' + it.shop);
    for (var i = 0; i < CHAINS.length; i++) if (CHAINS[i].re.test(name)) return CHAINS[i].id;
    var hit = (sellers || []).filter(function (s) {
      if (!s || GENERIC[s.id]) return false; // "Droguerie Ben Ali" in another town is not the household's droguerie
      var k = norm(s.name);
      return k.length >= 3 && (' ' + name + ' ').indexOf(' ' + k + ' ') !== -1;
    })[0];
    return hit ? hit.id : '';
  }
  /** Price per base unit of a record or community item: { base, value } or null. */
  function unitOf(r) {
    var P = TS.prices;
    if (!P || !P.packOf || !r || !(r.price > 0)) return null;
    var pk = P.packOf({ price: r.price, packQty: r.packQty || 1, packUnit: r.packUnit || 'pack' });
    return pk && pk.qty > 0 ? { base: pk.base, value: r.price / pk.qty } : null;
  }
  /** Leave out prices more than 4 times away from the product's other prices: the household's own records and those
      found earlier in this check, else the other community prices when there are at least 3 (typing errors). */
  function plausibleOnes(items, product, ctx) {
    var S = TS.store;
    var own = (S ? S.all('prices') : []).filter(function (r) { return r.productId === product.id && r.source !== 'community'; });
    if (ctx && ctx.found) own = own.concat(ctx.found(product));
    var refs = own.map(unitOf).filter(Boolean), community = !refs.length;
    if (community) refs = items.map(unitOf).filter(Boolean);
    return items.filter(function (it) {
      var u = unitOf(it);
      if (!u) return true;
      var same = refs.filter(function (x) { return x.base === u.base; }).map(function (x) { return x.value; });
      if (!same.length || (community && same.length < 3)) return true;
      var med = U.median(same);
      return u.value <= med * 4 && u.value >= med / 4;
    });
  }

  function lookup(product, ctx) {
    var codes = ctx.barcodes(product).map(function (c) { return String(c).replace(/\D/g, ''); }).filter(function (c) { return c.length >= 8 && c.length <= 14; });
    if (!codes.length) return Promise.resolve({ result: 'not-found', items: [], note: 'No barcode known for this product' });
    var c = ctx.cache(), now = ctx.now;
    var byCode = (c && c.byCode) || {};
    var all = [], errors = 0, asked = 0, refused = null, stop = false;
    var seq = Promise.resolve();
    codes.slice(0, MAX_CODES).forEach(function (code) {
      seq = seq.then(function () {
        var hit = byCode[code];
        if (hit && now - (hit.at || 0) < CACHE_MS) { all = all.concat(hit.items || []); return null; }
        if (stop) return null;
        asked++;
        return ctx.request(lookupUrl(code), { accept: 'json', maxBytes: JSON_MAX }).then(function (r) {
          // (C1) Open Prices refused (a challenge page, or the back-off after one), or the request failed on the way (what
          // a challenge page without CORS headers looks like in the app): no other barcode is asked now
          if (!r.ok) { errors++; refused = refused || F().util.refusal(r, 'openprices'); if (refused || r.error) stop = true; return; }
          var items = null;
          try { items = parsePrices(JSON.parse(String(r.body || '').replace(/^\uFEFF/, '')), code, now); } catch (e) { items = null; }
          if (!items) { errors++; return; }
          all = all.concat(items);
          var c2 = shallow(ctx.cache()), map = shallow(c2.byCode);
          map[code] = { at: now, items: items };
          var keys = Object.keys(map).sort(function (a, b) { return (map[a].at || 0) - (map[b].at || 0); });
          while (keys.length > KEEP_CODES) delete map[keys.shift()];
          c2.byCode = map;
          ctx.setCache(c2);
        });
      });
    });
    return seq.then(function () {
      if (!all.length && refused) return { result: 'blocked', items: [], note: F().util.refusalNote('Open Prices', refused, now), extra: F().util.refusalExtra(refused) };
      if (!all.length) return { result: errors && errors === asked ? 'error' : 'not-found', items: [], note: errors && errors === asked ? 'Open Prices could not be read' : 'No community price for this barcode' };
      var sellers = TS.store ? TS.store.all('sellers') : [];
      var used = [], elsewhere = [];
      var ok = plausibleOnes(all, product, ctx), odd = all.length - ok.length;
      ok.forEach(function (it) {
        var sid = sellerFor(it, sellers);
        if (!sid) { if (it.shop && elsewhere.indexOf(it.shop) === -1) elsewhere.push(it.shop); return; }
        var x = shallow(it);
        x.retailer = sid;
        used.push({ item: x, match: { score: 1, reasons: ['barcode'] } }); // found by the product's barcode
      });
      var note = [elsewhere.length ? 'Also seen at ' + elsewhere.slice(0, 3).join(', ') : '', odd ? odd + ' unlikely price' + (odd > 1 ? 's' : '') + ' left out' : ''].filter(Boolean).join(' · ');
      return { result: used.length ? 'ok' : 'not-found', items: used.slice(0, 5), note: note };
    });
  }

  TS.feeds = TS.feeds || {};
  TS.feeds.openprices = { parsePrices: parsePrices, sellerFor: sellerFor, plausibleOnes: plausibleOnes, lookupUrl: lookupUrl };
  if (TS.pricefeed && TS.pricefeed.register) {
    TS.pricefeed.register({ id: 'openprices', retailer: '', transport: 'cors', minIntervalMs: 2000, background: false, community: true, lookup: lookup });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
