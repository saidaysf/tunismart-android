/* TuniSmart — Ben Yaghlane connector: the promotions of its online shop (shop.benyaghlane.tn, audit 26/12/2026:
   upgrade/audit/benyaghlane/shop-benyaghlane-tn). The shop runs on TikTak; its own pages read the public API
   api.tiktak.space (CORS *, robots.txt "Allow: /" for general clients), and so does this connector, from the app's page:
   - the shop's category list, to find the promotions category by its name ("Nos promos …", slug nos-promos-…), read at most
     once a week;
   - the articles of that category (about 200, 50 a page, at most 8 pages), read at most twice a day, 2 s apart.
   What it gives: the online shop's price, its discount (an amount or a percentage) and so the promotion price. The site
   gives no dates for its promotions, and its prices are the online shop's: they may differ in the stores. So the records
   are website prices — source 'online', indicative, checked when read — and the normal price is the shop's own claim: shown,
   and a saving counted only against another price the household has (TS.promos). Articles out of stock online, without a
   discount, or switched off on the website are left out. Nothing is sent but the requests themselves. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var BASE = 'https://api.tiktak.space/api/v1/';
  var COMPANY = '5LpPD0L';                   // the shop's own id on TikTak (in its pages' requests)
  var SHOP_URL = 'https://shop.benyaghlane.tn/';
  var PROMO_ID = 129729;                     // "Nos promos BY" at the audit, used when the list does not name one
  var PAGE_SIZE = 50, MAX_PAGES = 8, JSON_MAX = 524288;
  var HOUR = 3600000, DAY = 24 * HOUR;
  var ITEMS_MS = 12 * HOUR, RETRY_MS = HOUR, CATS_MS = 7 * DAY;
  var IMG = /^https:\/\/cloudtiktak\.com\/media\/[A-Za-z0-9_\-.\/%]+$/;

  function F() { return TS.pricefeed; }
  function clean(s, max) { return F().util.clean(s, max); }
  function num(v) { var n = typeof v === 'number' ? v : Number(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }
  function shallow(o) { var out = {}; Object.keys(o || {}).forEach(function (k) { out[k] = o[k]; }); return out; }
  function parse(body) { try { return JSON.parse(String(body || '').replace(/^\uFEFF/, '')); } catch (e) { return null; } }

  function categoriesUrl() { return BASE + 'categories-read/?company=' + COMPANY + '&active=true&size=200&page=1'; }
  function promosUrl(cat, page) {
    return BASE + 'products-read/?company=' + COMPANY + '&active=true&no_parent=true&show-children=false&has_category=' +
      encodeURIComponent(String(cat)) + '&size=' + PAGE_SIZE + '&page=' + page + '&ordering=name';
  }

  /** The category list → { promo: id of the promotions category or null, names: { id: name } (the shelves). */
  function parseCategories(json) {
    var list = json && Array.isArray(json.results) ? json.results : null;
    if (!list) return null;
    var promo = null, names = {};
    list.forEach(function (c) {
      if (!c || typeof c !== 'object' || !(num(c.id) > 0)) return;
      var id = String(num(c.id)), name = clean(c.name, 60), slug = String(c.seo_slug || '');
      if (name) names[id] = name;
      if (c.active === false) return;
      if (promo === null && (/^nos-promos/.test(slug) || /^nos promos\b/i.test(name))) promo = id;
    });
    return { promo: promo, names: names };
  }

  /** The promotion price: the price less a fixed amount, or less a percentage; null when it is not a discount. */
  function promoPrice(price, discount, type) {
    if (!(discount > 0)) return null;
    var t = String(type || '').toLowerCase(), p;
    if (t === 'fixed_amount' || t === 'fixed' || t === 'amount') p = price - discount;
    else if (t === 'percentage' || t === 'percent' || t === 'pourcentage') p = discount < 100 ? price * (1 - discount / 100) : null;
    else return null; // a kind of discount the audit did not see: not guessed
    p = U.round(p, 3);
    return p > 0 && p < price ? p : null;
  }

  /** One article of the promotions category → cache item (null when it is not a current promotion one can buy online). */
  function parseItem(raw, fetchedAt, shelves) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.active === false || raw.display_on_website === false) return null;
    var id = num(raw.id);
    if (!(id > 0) || Math.floor(id) !== id) return null;
    var name = clean(raw.name, 140), price = num(raw.price);
    if (!name || !(price > 0) || price >= 100000) return null;
    // stock kept on the website and none left (and no orders without stock): not on sale online now
    if (raw.active_stock === true && !(num(raw.stock) > 0) && raw.order_without_stock !== true) return null;
    var pp = promoPrice(price, num(raw.discount), raw.discount_type);
    if (pp === null) return null;
    var M = TS.match, size = M ? M.parseSize(name) : null;
    var off = U.round(price - pp, 3), pct = Math.round((off / price) * 100);
    var ean = String(raw.bar_code === null || raw.bar_code === undefined ? '' : raw.bar_code).replace(/\D/g, '');
    var shelf = '';
    (Array.isArray(raw.categories) ? raw.categories : []).some(function (c) { var n = shelves && shelves[String(c)]; if (n) { shelf = n; return true; } return false; });
    var thumb = typeof raw.photo_thumb === 'string' && IMG.test(raw.photo_thumb.trim()) ? raw.photo_thumb.trim() : '';
    var it = {
      feed: 'benyaghlane', retailer: 'benyaghlane', source: 'online', indicative: true, sku: String(id),
      barcode: ean.length >= 8 && ean.length <= 14 ? ean : null, title: name, brand: '', sizeText: '',
      price: pp, regularPrice: U.round(price, 3),
      promo: { kind: 'discount', refPrice: U.round(price, 3), refFrom: 'site', text: 'Ben Yaghlane online shop · −' + U.dt(off) + (pct >= 1 ? ' (−' + pct + '%)' : '') },
      url: SHOP_URL, image: thumb, category: shelf, fetchedAt: fetchedAt
    };
    if (size && size.packQty > 0) { it.packQty = size.packQty; it.packUnit = size.packUnit; if (size.uses) it.uses = size.uses; }
    return it;
  }
  /** One page of articles → { items, pages } (null when the answer is not that list). */
  function parseItems(json, fetchedAt, shelves) {
    var list = json && Array.isArray(json.results) ? json.results : null;
    if (!list) return null;
    var out = [];
    list.forEach(function (raw) { var it = parseItem(raw, fetchedAt, shelves); if (it) out.push(it); });
    var pages = num(json.total_pages);
    return { items: out, pages: pages > 0 ? Math.min(MAX_PAGES, Math.floor(pages)) : 1, count: num(json.count) };
  }

  /** Keep the promotions fresh: the category list once a week, the articles twice a day (after an error, an hour later). */
  function refresh(ctx) {
    var c = shallow(ctx.cache()), now = ctx.now;
    var age = now - (c.itemsAt || 0);
    var need = !c.itemsAt || age >= ITEMS_MS || (c.error && age >= RETRY_MS) || (ctx.force && age >= 5 * 60000);
    if (!need) return Promise.resolve({ result: c.error ? 'error' : 'ok' });
    var step = Promise.resolve();
    if (!c.catsAt || now - c.catsAt >= CATS_MS) {
      step = ctx.request(categoriesUrl(), { accept: 'json', maxBytes: JSON_MAX }).then(function (r) {
        if (!r.ok) return; // the id seen at the audit is used meanwhile; the list is asked again with the articles
        var cats = parseCategories(parse(r.body));
        if (!cats) return;
        c.catsAt = now; c.promoCat = cats.promo; c.shelves = cats.names;
      });
    }
    return step.then(function () {
      var cat = c.promoCat || PROMO_ID, items = [], have = {}, pages = 1, error = null, page = 1;
      function next() {
        if (page > pages || page > MAX_PAGES) return Promise.resolve();
        if (ctx.budgetLeft() <= 0) { error = error || 'partial'; return Promise.resolve(); }
        return ctx.request(promosUrl(cat, page), { accept: 'json', maxBytes: JSON_MAX }).then(function (r) {
          if (!r.ok) { error = F().util.refusal(r, 'benyaghlane') ? 'blocked' : (r.error || 'http_' + r.status); return; }
          var p = parseItems(parse(r.body), now, c.shelves || {});
          if (!p) { error = 'bad_json'; return; }
          if (page === 1) pages = p.pages;
          p.items.forEach(function (it) { if (!have[it.sku]) { have[it.sku] = 1; items.push(it); } });
          page++;
          return next();
        });
      }
      return next().then(function () {
        c.itemsAt = now;
        if (error && !items.length) {
          // nothing read: the articles read before stay (they say when they were checked) — never presented as new
          c.error = error;
        } else {
          c.items = items; c.fetchedAt = now; c.partial = !!error || page <= pages; c.error = null;
        }
        ctx.setCache(c);
        return { result: c.error ? (c.error === 'blocked' ? 'blocked' : 'error') : 'ok' };
      });
    });
  }

  function itemsOf(c) { return c && Array.isArray(c.items) ? c.items : []; }
  /** Match a product against the promotions read (no request: they are all in the cache). */
  function lookup(product, ctx) {
    var c = ctx.cache();
    if (!c.items || !c.items.length) {
      if (c.error === 'blocked') return Promise.resolve({ result: 'blocked', items: [], note: 'Ben Yaghlane’s online shop refused the request — the app tries again later' });
      if (c.error) return Promise.resolve({ result: 'error', items: [], note: 'Ben Yaghlane’s online promotions could not be read' });
      return Promise.resolve({ result: 'not-found', items: [], note: c.itemsAt ? 'No promotion in Ben Yaghlane’s online shop right now' : '' });
    }
    var note = c.partial ? 'Part of Ben Yaghlane’s online promotions could not be read.' : '';
    return Promise.resolve({ result: 'ok', items: ctx.match(product, itemsOf(c)), note: note });
  }

  TS.feeds = TS.feeds || {};
  TS.feeds.benyaghlane = {
    parseCategories: parseCategories, parseItem: parseItem, parseItems: parseItems, promoPrice: promoPrice,
    categoriesUrl: categoriesUrl, promosUrl: promosUrl, COMPANY: COMPANY, PROMO_ID: PROMO_ID, SHOP_URL: SHOP_URL
  };
  if (TS.pricefeed && TS.pricefeed.register) {
    TS.pricefeed.register({
      id: 'benyaghlane', retailer: 'benyaghlane', transport: 'cors', minIntervalMs: 2000, background: true,
      refresh: refresh, lookup: lookup,
      items: function (ctx) { return itemsOf(ctx.cache()); },
      // a new read of the promotions makes the products be matched again
      version: function (ctx) { var c = ctx.cache(); return c && c.fetchedAt ? String(c.fetchedAt) : ''; }
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
