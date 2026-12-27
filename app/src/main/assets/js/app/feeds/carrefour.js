/* TuniSmart — Carrefour connector (audit 26/12/2026: upgrade/audit/carrefour, second look v2_* included).
   The app does not read Carrefour product prices: the site's terms (CGV, 13/07/2024) forbid "l'extraction répétée et
   systématique d'éléments du site" (the same rule kept Géant out), and the first automated product searches got the
   firewall's "The request is blocked." (HTTP 403). The second look found that the site's own query format is served;
   using it for prices stays the household's decision, not this connector's — each product's feed state says 'blocked'.
   What it does read, through the phone app's native reader (GET only; no CORS on this site):
   - the current flyers (CatalogList, the query of the site's /catalogues page), once a day: "View flyer" links with their
     validity. The flyer contents (Publitas) are not read: pairing their text with prices is unreliable;
   - the store list (ourStoresList, the query of the site's /nos-magasins page), kept 30 days. Hours are indicative. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var GRAPHQL = 'https://www.carrefour.tn/graphql';
  // Exactly as the site's own code sends them (upgrade/audit/carrefour/queries-v2/*.OK200.as-sent.txt): Apollo's
  // __typename, the site's minification, form-encoded parameters in the order query, operationName, variables.
  var Q_STORES = 'query{ourStoresList{type starting_hour closing_hour format working_hours available_for_delivery governorate longtitude available_for_VPC store_id ourstores_id lattitude vll_code city address post_code store_name __typename}}';
  var Q_FLYERS = 'query CatalogList($enseigne:String){catalogList(enseigne:$enseigne){cat_image catalog_url catalogue_id from_date_cat image_alt image_url is_new online_start_date online_to_date store_type title to_date_cat __typename}}';
  var V_FLYERS = '{"enseigne":null}';
  var HOUR = 3600000, FLYERS_MS = 24 * HOUR, FLYERS_RETRY_MS = 6 * HOUR, JSON_MAX = 524288;
  var BLOCKED_NOTE = 'Carrefour’s terms forbid systematic extraction from its website — add a price you saw';

  function F() { return TS.pricefeed; }
  function clean(s, max) { return F().util.clean(s, max); }
  function num(v) { var n = typeof v === 'number' ? v : Number(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }
  function day(s) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s || '')); return m ? m[1] : null; }
  function shallow(o) { var out = {}; Object.keys(o || {}).forEach(function (k) { out[k] = o[k]; }); return out; }
  /** application/x-www-form-urlencoded, as a browser form encodes it (space as +; ! ' ( ) ~ escaped). */
  function form(s) { return encodeURIComponent(s).replace(/[!'()~]/g, function (ch) { return '%' + ch.charCodeAt(0).toString(16).toUpperCase(); }).replace(/%20/g, '+'); }
  function url(query, operationName, variables) {
    return GRAPHQL + '?query=' + form(query) + (operationName ? '&operationName=' + form(operationName) : '') + '&variables=' + form(variables || '{}');
  }

  /** CatalogList → flyers [{ id, title, validFrom, validTo, url, storeType }] (Publitas links only). */
  function parseFlyers(json) {
    var list = json && json.data && Array.isArray(json.data.catalogList) ? json.data.catalogList : null;
    if (!list) return null;
    var out = [];
    list.forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      var link = typeof c.catalog_url === 'string' ? c.catalog_url.trim() : '';
      var from = day(c.from_date_cat), to = day(c.to_date_cat);
      if (!/^https:\/\/view\.publitas\.com\/[A-Za-z0-9_\-\/]+$/.test(link) || !from || !to || to < from) return;
      out.push({ id: clean(c.catalogue_id, 12), title: clean(c.title, 120) || 'Carrefour flyer', validFrom: from, validTo: to, url: link, storeType: clean(c.store_type, 30) });
    });
    return out;
  }
  function hoursOf(s) {
    var a = clean(s.starting_hour, 10), b = clean(s.closing_hour, 10), w = clean(s.working_hours, 40);
    var t = a && b ? a.replace('h', ':') + '–' + b.replace('h', ':') : '';
    return [t, w].filter(Boolean).join(' · ') || null;
  }
  /** ourStoresList → branches. */
  function parseStores(json) {
    var list = json && json.data && Array.isArray(json.data.ourStoresList) ? json.data.ourStoresList : null;
    if (!list) return null;
    var out = [], seen = {};
    list.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var id = clean(s.ourstores_id, 12), name = clean(s.store_name, 100);
      var lat = num(s.lattitude), lng = num(s.longtitude);
      if (!id || !name || seen[id] || lat === null || lng === null || lat < 30 || lat > 38 || lng < 7 || lng > 12) return;
      seen[id] = 1;
      out.push({
        id: 'carrefour_' + id.replace(/[^A-Za-z0-9-]/g, '-'), retailer: 'carrefour', name: name,
        address: [clean(s.address, 160), [clean(s.post_code, 10), clean(s.city, 60)].filter(Boolean).join(' ')].filter(Boolean).join(', '),
        lat: U.round(lat, 6), lng: U.round(lng, 6), hours: hoursOf(s), source: 'carrefour', ref: id, format: clean(s.type, 40)
      });
    });
    return out;
  }

  function refresh(ctx) {
    var c = shallow(ctx.cache()), now = ctx.now;
    var age = now - (c.flyersAt || 0);
    // a network error is tried again after 6 h; a firewall refusal only the next day (never tried around)
    var wait = c.flyersError && c.flyersError !== 'blocked' ? FLYERS_RETRY_MS : FLYERS_MS;
    if (c.flyersAt && age < wait) return Promise.resolve({ result: 'ok' });
    return ctx.request(url(Q_FLYERS, 'CatalogList', V_FLYERS), { accept: 'json', maxBytes: JSON_MAX, transport: 'native' }).then(function (r) {
      if (r.error === 'native-only' || r.error === 'offline' || r.error === 'budget' || r.error === 'busy') return { result: r.error };
      c.flyersAt = now;
      // (C2) a challenge page, a 429 / 503, or the phone app's back-off after one: a refusal, asked again the next day
      if (!r.ok) { c.flyersError = F().util.refusal(r, 'carrefour') ? 'blocked' : (r.error || 'http_' + r.status); ctx.setCache(c); return { result: 'error' }; }
      var list = null;
      try { list = parseFlyers(JSON.parse(String(r.body || '').replace(/^\uFEFF/, ''))); } catch (e) { list = null; }
      if (!list) { c.flyersError = 'bad_json'; ctx.setCache(c); return { result: 'error' }; }
      c.flyersError = null;
      c.flyers = list;
      ctx.setCache(c);
      return { result: 'ok' };
    });
  }
  function flyers(ctx) {
    return ((ctx.cache() || {}).flyers || []).map(function (f) { return { retailer: 'carrefour', title: f.title, validFrom: f.validFrom, validTo: f.validTo, url: f.url }; });
  }
  function branches(ctx) {
    return ctx.request(url(Q_STORES, '', '{}'), { accept: 'json', maxBytes: JSON_MAX, transport: 'native' }).then(function (r) {
      // (F1) why a list could not be read; a list read but empty is an empty list
      if (!r.ok) return { error: F().util.failureOf(r, 'carrefour') };
      try { return { list: parseStores(JSON.parse(String(r.body || '').replace(/^\uFEFF/, ''))) || [] }; } catch (e) { return { error: 'error' }; }
    });
  }

  TS.feeds = TS.feeds || {};
  TS.feeds.carrefour = { parseFlyers: parseFlyers, parseStores: parseStores, flyersUrl: url(Q_FLYERS, 'CatalogList', V_FLYERS), storesUrl: url(Q_STORES, '', '{}'), BLOCKED_NOTE: BLOCKED_NOTE };
  if (TS.pricefeed && TS.pricefeed.register) {
    TS.pricefeed.register({
      id: 'carrefour', retailer: 'carrefour', transport: 'native', minIntervalMs: 2000, background: false, blocked: true, blockedNote: BLOCKED_NOTE,
      refresh: refresh, flyers: flyers, branches: branches,
      lookup: function () { return Promise.resolve({ result: 'blocked', items: [], note: BLOCKED_NOTE }); }
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
