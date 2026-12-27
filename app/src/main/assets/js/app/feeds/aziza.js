/* TuniSmart — Aziza connector (audit 26/12/2026: upgrade/audit/aziza, second look included).
   Aziza's own website backend (btoc.azizacdn.com, CORS *, about 300 requests/min allowed; we stay at 1/s):
   - the weekly catalogue: about 400 articles, the same price in every store, valid Wednesday to Tuesday. These are the
     catalogue's offer prices (official, promotional), never the everyday shelf price. The list of catalogues is read at
     most every 6 h; the articles once per catalogue (3 requests); next week's catalogue is kept as upcoming (D4);
   - product details (the EAN) for matched articles only, kept for good;
   - the store list (no token needed; test records and points outside Tunisia dropped), kept a week.
   Single-day offers carry the whole week's dates: only the weekday flags say the day, so the record's validity is that
   day. Card prices (type 'azizamobile') are conditional. A normal price is known only from `decrochage` (and not from
   odd values such as 0.5, or 50 on a single article). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var BASE = 'https://btoc.azizacdn.com/backend/public/api/aziza/';
  var GROUPS = [
    { id: 'food', ids: '515,516,525,528,538,546,550,561,567,575,579,585,588,595,600,606,610,616,618' },
    { id: 'hygiene', ids: '664,684,498,642,677' },
    { id: 'nonfood', ids: '5,25,68,112,279,336,364,387,409,424,434,447,485' }
  ];
  var HOUR = 3600000;
  var LIST_MS = 6 * HOUR, LIST_RETRY_MS = HOUR, ITEMS_RETRY_MS = 6 * HOUR, JSON_MAX = 524288, EAN_KEEP = 600, DETAILS_PER_LOOKUP = 3;
  var FLYER_URL = 'https://www.aziza.tn/catalogues-pdf';
  var DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  /** Weekday flags of an article (0 = Sunday). `promo` only repeats some of them (and is empty in product details). */
  var DAY_FLAGS = {
    super_dimanche: [0], super_lundi: [1], super_mardi: [2], super_mercredi: [3], super_jeudi: [4], super_vendredi: [5],
    superfriday: [5], super_samedi: [6], super_weekend: [6, 0], only_saturday_sunday: [6, 0]
  };

  function F() { return TS.pricefeed; }
  function clean(s, max) { return F().util.clean(s, max); }
  function num(v) { var n = typeof v === 'number' ? v : Number(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }
  function truthy(v) { return v === 1 || v === true || v === '1'; }
  function day(s) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s || '')); return m ? m[1] : null; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function addDays(d, n) { var x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
  function weekday(d) { return new Date(d + 'T12:00:00Z').getUTCDay(); }
  function shallow(o) { var out = {}; Object.keys(o || {}).forEach(function (k) { out[k] = o[k]; }); return out; }

  /** The site's cache buster: today if it is a Wednesday, else the Wednesday before (dd/mm/yyyy, the phone's day). */
  function lastWednesday(ms) {
    var d = new Date(ms);
    d.setDate(d.getDate() - ((d.getDay() - 3 + 7) % 7));
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
  }
  function listUrl(ms) { return BASE + 'getProducts?category_ids=695&no_cache=' + lastWednesday(ms); }
  function itemsUrl(cat, group) { return BASE + 'getProducts?oc_debut=' + cat.from + '&oc_fin=' + cat.to + '&category_ids=' + group.ids + '&offset=0'; }
  function detailUrl(sku) { return BASE + 'getProducts/' + encodeURIComponent(sku); }

  /** The catalogues of the list: [{ id, from, to, name }] (validity dates inclusive). */
  function parseCatalogues(json) {
    var items = json && Array.isArray(json.items) ? json.items : [];
    var out = [];
    items.forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      var from = day(c.oc_debut), to = day(c.oc_fin);
      if (!from || !to || to < from || c.id === null || c.id === undefined) return;
      out.push({ id: String(c.id).slice(0, 20), from: from, to: to, name: clean(c.name, 60) });
    });
    return out;
  }
  /** The catalogue valid today and the next one (validity starting later). */
  function pickCatalogues(list, today) {
    var cur = null, next = null;
    (list || []).forEach(function (c) {
      if (c.from <= today && today <= c.to) {
        // the weekly catalogue wins over a "Promo de la semaine" entry covering the same days (the site hides those)
        var promoName = /^promo de la semaine$/i.test(c.name || '');
        if (!cur || (cur.promoName && !promoName) || (!!cur.promoName === promoName && c.from > cur.from)) cur = { id: c.id, from: c.from, to: c.to, promoName: promoName };
      } else if (c.from > today && (!next || c.from < next.from)) next = { id: c.id, from: c.from, to: c.to };
    });
    if (cur) delete cur.promoName;
    return { current: cur, next: next };
  }

  function dayFlags(raw) {
    var days = {};
    var p = String(raw.promo || '').toLowerCase();
    if (DAY_FLAGS[p]) DAY_FLAGS[p].forEach(function (d) { days[d] = 1; });
    Object.keys(DAY_FLAGS).forEach(function (k) { if (truthy(raw[k])) DAY_FLAGS[k].forEach(function (d) { days[d] = 1; }); });
    var out = Object.keys(days).map(Number).sort();
    return out.length ? out : null;
  }
  /** The dates of `days` (weekdays) between from and to, in order. */
  function datesIn(days, from, to) {
    var out = [];
    for (var d = from, i = 0; d <= to && i < 31; d = addDays(d, 1), i++) if (days.indexOf(weekday(d)) !== -1) out.push(d);
    return out;
  }
  function daysText(days) {
    var names = days.slice().sort(function (a, b) { return ((a + 6) % 7) - ((b + 6) % 7); }).map(function (d) { return DAY_NAMES[d]; });
    return (names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]) + ' only';
  }
  function imageOf(raw) {
    var v = Array.isArray(raw.images) ? raw.images[0] : raw.images;
    v = typeof v === 'string' ? v.trim() : '';
    return /^https:\/\/(btoc|int01)\.azizacdn\.com\/[A-Za-z0-9_\-.\/%]+$/.test(v) ? v : '';
  }

  /** (fix A2) Ids of the food group's categories (515 is "ALIMENTAIRE"), and of the hygiene and non-food groups' (622 is
      "NON ALIMENTAIRE", the heading of both). */
  var FOOD_IDS = {}, NONFOOD_IDS = { '622': 1 };
  GROUPS.forEach(function (g) { g.ids.split(',').forEach(function (id) { (g.id === 'food' ? FOOD_IDS : NONFOOD_IDS)[id] = 1; }); });
  /** (fix A2) Does Aziza sell the article as food? true / false from its category ids — a food one wins, as for a tuna
      filed under "MAISON ET CUISINE" too — or else from its category's name; null when neither says (then the matcher
      judges by the words only). Passed to the matcher as item.food: a hair oil sold as non-food is never "Huile". */
  function shopFood(raw) {
    var ids = String(raw.category_ids === null || raw.category_ids === undefined ? '' : raw.category_ids).split(',').map(function (s) { return s.trim(); });
    if (ids.some(function (id) { return FOOD_IDS[id] === 1; })) return true;
    if (ids.some(function (id) { return NONFOOD_IDS[id] === 1; })) return false;
    var n = U.norm(String(raw.category_name || ''));
    return n === 'alimentaire' ? true : n === 'non alimentaire' ? false : null;
  }

  /** One catalogue article → cache item (null when unusable). */
  function parseItem(raw, cat, fetchedAt) {
    if (!raw || typeof raw !== 'object') return null;
    var M = TS.match;
    var sku = clean(raw.sku, 24);
    if (!/^[0-9A-Za-z]{3,24}$/.test(sku)) return null;
    var name = clean(raw.name, 140);
    if (!name || /^promo de la semaine$/i.test(name)) return null;
    var price = num(raw.price);
    if (!(price > 0) || price >= 100000) return null;
    var from = day(raw.oc_debut) || cat.from, to = day(raw.oc_fin) || cat.to;
    if (!from || !to || to < from) return null;
    var validFrom = from, validTo = to;
    var days = dayFlags(raw);
    if (days) {
      var ds = datesIn(days, from, to);
      if (!ds.length) return null;
      validFrom = ds[0]; validTo = ds[ds.length - 1];
    }
    if (truthy(raw.arrivage_samedi)) { var sat = datesIn([6], from, to)[0]; if (sat && sat > validFrom) validFrom = sat; }
    var d = num(raw.decrochage);
    var lot = /^\s*(lot|pack)\b/i.test(name);
    // A normal price only from a plausible percentage: not 0.5 (unexplained), not 50 on a single article (probably 1+1)
    var pct = d !== null && d >= 1 && d <= 90 && !(d >= 50 && !lot) ? d : null;
    var regular = pct ? U.round(price / (1 - pct / 100), 3) : null;
    var card = String(raw.type || '').toLowerCase() === 'azizamobile';
    var promo = card ? { kind: 'conditional', condition: 'Aziza card', loyalty: 'Aziza card' } : { kind: 'discount' };
    // (B2) worked out from the percentage: Aziza publishes the price and the percentage, never the normal price itself
    if (regular) { promo.refPrice = regular; promo.refFrom = 'pct'; }
    promo.validFrom = validFrom;
    promo.expires = validTo;
    if (days) promo.days = days;
    promo.text = [card ? 'Aziza card price' : 'Aziza weekly catalogue', pct ? '-' + Math.round(pct) + '%' : '', days ? daysText(days) : ''].filter(Boolean).join(' · ');
    var sizeText = clean(raw.plus, 40);
    var size = M ? (M.parseSize(sizeText) || M.parseSize(name)) : null;
    var it = {
      feed: 'aziza', retailer: 'aziza', source: 'official', sku: sku, barcode: null, title: name, brand: clean(raw.marque, 60),
      sizeText: sizeText, price: U.round(price, 3), regularPrice: regular, promo: promo, validFrom: validFrom, validTo: validTo,
      weekFrom: from, weekTo: to, url: 'https://www.aziza.tn/details-article/' + encodeURIComponent(sku), image: imageOf(raw),
      category: clean(raw.category_name, 60), catalogueId: cat.id, fetchedAt: fetchedAt
    };
    if (size && size.packQty > 0) { it.packQty = size.packQty; it.packUnit = size.packUnit; if (size.uses) it.uses = size.uses; }
    if (truthy(raw.khallili)) it.noAuto = true; // a reservation scheme (deposit), not a shelf price
    var food = shopFood(raw);
    if (food !== null) it.food = food;
    return it;
  }
  /** One answer of the weekly list → { items, total, pages }. */
  function parseItems(json, cat, fetchedAt) {
    var list = json && Array.isArray(json.items) ? json.items : null;
    if (!list) return null;
    var out = [];
    list.forEach(function (raw) { var it = parseItem(raw, cat, fetchedAt); if (it) out.push(it); });
    var paging = json.paging && typeof json.paging === 'object' ? json.paging : {};
    return { items: out, total: num(paging.total), pages: num(paging.last_page) || 1 };
  }
  /** A product detail → its EAN ('' when Aziza does not give one, null when the answer is unusable). */
  function parseDetail(json) {
    var it = json && json.items && typeof json.items === 'object' && !Array.isArray(json.items) ? json.items : null;
    if (!it) return null;
    var ean = String(it.ean === null || it.ean === undefined ? '' : it.ean).replace(/\D/g, '');
    return ean.length >= 8 && ean.length <= 14 ? ean : '';
  }
  /** The store list → branches (test records and points outside Tunisia dropped). */
  function parseStores(json) {
    var list = Array.isArray(json) ? json : (json && Array.isArray(json.items) ? json.items : []);
    var out = [], seen = {};
    list.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var code = clean(s.magasin_code, 20), name = clean(s.storename, 100);
      if (!code || !name || /^test/i.test(code) || /^test$/i.test(name)) return;
      var lat = num(s.latitude), lng = num(s.longitude);
      if (lat === null || lng === null || lat < 30 || lat > 38 || lng < 7 || lng > 12 || seen[code]) return;
      seen[code] = 1;
      out.push({
        id: 'aziza_' + code.replace(/[^A-Za-z0-9-]/g, '-'), retailer: 'aziza', name: 'Aziza ' + name,
        address: [clean(s.city, 60), clean(s.region_name, 60)].filter(Boolean).join(', '), lat: U.round(lat, 6), lng: U.round(lng, 6),
        hours: null, source: 'aziza', ref: String(s.storelocator_id === null || s.storelocator_id === undefined ? code : s.storelocator_id)
      });
    });
    return out;
  }

  // ---------- cache ----------
  /** The catalogue valid today: the cached current one — or the cached next one once its week has begun (Wednesday,
      before the next refresh, or offline: its articles stay found and its offers are current). */
  function currentOf(c, today) {
    if (!c) return null;
    if (c.current && c.current.from <= today && today <= c.current.to) return c.current;
    return c.next && c.next.from <= today && today <= c.next.to ? c.next : null;
  }
  function complete(w) { return !!(w && w.groups && GROUPS.every(function (g) { return typeof w.groups[g.id] === 'number'; })); }
  /** Groups still to read, or an empty catalogue worth asking again (6 h later). */
  function needsFill(w, now) {
    if (!w || (w.error && now - (w.errorAt || 0) < LIST_RETRY_MS)) return false; // a failed read waits an hour
    return !complete(w) || (!w.items.length && now - (w.fetchedAt || 0) >= ITEMS_RETRY_MS);
  }
  /** Read the missing article groups of a catalogue (cache entry w). */
  function fillWeek(ctx, w) {
    var seq = Promise.resolve(), now = ctx.now, stop = false;
    if (complete(w) && !w.items.length && now - (w.fetchedAt || 0) >= ITEMS_RETRY_MS) w.groups = {}; // empty: try again later
    GROUPS.forEach(function (g) {
      if (w.groups && typeof w.groups[g.id] === 'number') return;
      seq = seq.then(function () {
        if (stop) return null;
        return ctx.request(itemsUrl(w, g), { accept: 'json', maxBytes: JSON_MAX }).then(function (r) {
          // (C1) a refusal, or a request that failed on the way, ends the reading: the other groups wait for the next try
          if (!r.ok) { w.error = F().util.refusal(r, 'aziza') ? 'blocked' : r.error || ('http_' + r.status); w.errorAt = now; stop = w.error === 'blocked' || !!r.error; return; }
          var parsed = null;
          try { parsed = parseItems(JSON.parse(String(r.body || '').replace(/^\uFEFF/, '')), w, now); } catch (e) { parsed = null; }
          if (!parsed) { w.error = 'bad_json'; w.errorAt = now; return; }
          var have = {};
          w.items.forEach(function (it) { have[it.sku] = 1; });
          parsed.items.forEach(function (it) { if (!have[it.sku]) { have[it.sku] = 1; w.items.push(it); } });
          w.groups[g.id] = parsed.items.length;
          if (parsed.pages > 1) w.partial = true; // all items have always come in one page; say so if that changes
          w.fetchedAt = now;
        });
      });
    });
    return seq.then(function () { if (complete(w)) { delete w.error; delete w.errorAt; } return w; });
  }
  function weekFor(c, cat) {
    if (!cat) return null;
    var cur = c.current && c.current.id === cat.id ? c.current : (c.next && c.next.id === cat.id ? c.next : null);
    if (cur) { cur = shallow(cur); cur.items = cur.items.slice(); cur.groups = shallow(cur.groups); return cur; }
    return { id: cat.id, from: cat.from, to: cat.to, items: [], groups: {}, fetchedAt: 0 };
  }
  /** Keep the catalogue list fresh and read the articles of the current and next catalogues once each. */
  function refresh(ctx) {
    var c = shallow(ctx.cache());
    var now = ctx.now, today = ctx.today;
    // the cached current week has ended (the next one may have begun): the list is read again within the hour
    var cur = c.current && c.current.from <= today && today <= c.current.to ? c.current : null;
    var age = now - (c.listAt || 0);
    var needList = !c.listAt || age >= LIST_MS || ((!cur || c.listError) && age >= LIST_RETRY_MS) || (ctx.force && age >= 5 * 60000);
    var step = Promise.resolve(), changed = needList;
    var was = [c.current ? c.current.id : '', c.next ? c.next.id : ''].join('|');
    if (needList) {
      step = ctx.request(listUrl(now), { accept: 'json', maxBytes: JSON_MAX }).then(function (r) {
        c.listAt = now;
        if (!r.ok) { c.listError = F().util.refusal(r, 'aziza') ? 'blocked' : (r.error || 'http_' + r.status); return; }
        var list;
        try { list = parseCatalogues(JSON.parse(String(r.body || '').replace(/^\uFEFF/, ''))); } catch (e) { list = null; }
        if (!list) { c.listError = 'bad_json'; return; }
        c.listError = null;
        c.catalogues = list;
      });
    }
    return step.then(function () {
      var pick = pickCatalogues(c.catalogues || [], today);
      var wCur = weekFor(c, pick.current), wNext = weekFor(c, pick.next);
      var fillCur = needsFill(wCur, now), fillNext = needsFill(wNext, now);
      if (fillCur || fillNext) changed = true;
      return Promise.resolve(fillCur ? fillWeek(ctx, wCur) : wCur).then(function () {
        return fillNext ? fillWeek(ctx, wNext) : wNext;
      }).then(function () {
        c.current = wCur; c.next = wNext;
        // the cached catalogue (two weeks of articles) is written only when it changed: not on every check
        if (changed || was !== [wCur ? wCur.id : '', wNext ? wNext.id : ''].join('|')) ctx.setCache(c);
        return { result: c.listError ? 'error' : (wCur ? 'ok' : 'not-found') };
      });
    });
  }

  function itemsOf(c, today) {
    var ean = (c && c.ean) || {};
    var out = [];
    [currentOf(c, today), c && c.next && c.next.from > today ? c.next : null].forEach(function (w) {
      if (!w) return;
      w.items.forEach(function (it) {
        if (ean[it.sku]) { it = shallow(it); it.barcode = ean[it.sku]; }
        out.push(it);
      });
    });
    return out;
  }
  /** Match the product against this week's (and next week's) articles; read the EAN of sure matches. */
  function lookup(product, ctx) {
    var c = ctx.cache(), today = ctx.today;
    var cur = currentOf(c, today);
    // (C1) Aziza's website refused the catalogue (a challenge page, or the back-off after one): said so, with the next try
    function refused() {
      var b = TS.net && TS.net.backoff ? TS.net.backoff('aziza') : null, ref = { why: b ? b.why : 'blocked', until: b ? b.until : 0 };
      return Promise.resolve({ result: 'blocked', items: [], note: F().util.refusalNote('Aziza’s website', ref, ctx.now), extra: F().util.refusalExtra(ref) });
    }
    if (!cur) {
      if (c.listError === 'blocked') return refused();
      if (c.listError) return Promise.resolve({ result: 'error', items: [], note: 'Aziza’s catalogue could not be read' });
      return Promise.resolve({ result: 'not-found', items: [], note: 'No current Aziza catalogue' });
    }
    if (!complete(cur) && !cur.items.length) return cur.error === 'blocked' ? refused() : Promise.resolve({ result: 'error', items: [], note: 'Aziza’s catalogue could not be read' });
    var note = complete(cur) ? '' : 'Part of Aziza’s catalogue could not be read.';
    if (complete(cur) && !cur.items.length) note = 'Aziza’s catalogue is empty this week.';
    var cands = ctx.match(product, itemsOf(c, today));
    var AUTO = TS.match ? TS.match.AUTO : 0.8;
    var ean = c.ean || {};
    var need = cands.filter(function (x) { return x.match.score >= AUTO && !Object.prototype.hasOwnProperty.call(ean, x.item.sku); }).slice(0, DETAILS_PER_LOOKUP);
    var found = {}, stop = false;
    var seq = Promise.resolve();
    need.forEach(function (x) {
      seq = seq.then(function () {
        if (stop || ctx.budgetLeft() <= 0) return null;
        return ctx.request(detailUrl(x.item.sku), { accept: 'json', maxBytes: 65536 }).then(function (r) {
          // (C1) a refusal, or a request that failed on the way: no other detail now (the EANs are asked again later)
          if (!r.ok) { if (r.error || F().util.refusal(r, 'aziza')) stop = true; return; }
          var e;
          try { e = parseDetail(JSON.parse(String(r.body || '').replace(/^\uFEFF/, ''))); } catch (err) { e = null; }
          if (e !== null) found[x.item.sku] = e;
        });
      });
    });
    return seq.then(function () {
      var skus = Object.keys(found);
      if (skus.length) {
        var c2 = shallow(ctx.cache()), map = shallow(c2.ean);
        skus.forEach(function (k) { map[k] = found[k]; });
        var keys = Object.keys(map);
        if (keys.length > EAN_KEEP) keys.slice(0, keys.length - EAN_KEEP).forEach(function (k) { delete map[k]; });
        c2.ean = map;
        ctx.setCache(c2);
        cands.forEach(function (x) { if (found[x.item.sku]) { x.item = shallow(x.item); x.item.barcode = found[x.item.sku]; } });
      }
      return { result: 'ok', items: cands, note: note };
    });
  }
  function branches(ctx) {
    return ctx.request(BASE + 'Magasins', { accept: 'json', maxBytes: JSON_MAX }).then(function (r) {
      // (F1) why a list could not be read; a list read but empty is an empty list
      if (!r.ok) return { error: F().util.failureOf(r, 'aziza') };
      try { return { list: parseStores(JSON.parse(String(r.body || '').replace(/^\uFEFF/, ''))) }; } catch (e) { return { error: 'error' }; }
    });
  }
  function flyers(ctx) {
    var cur = currentOf(ctx.cache(), ctx.today);
    return cur ? [{ retailer: 'aziza', title: 'Aziza weekly catalogue', validFrom: cur.from, validTo: cur.to, url: FLYER_URL }] : [];
  }

  TS.feeds = TS.feeds || {};
  TS.feeds.aziza = {
    parseCatalogues: parseCatalogues, pickCatalogues: pickCatalogues, parseItem: parseItem, parseItems: parseItems,
    parseDetail: parseDetail, parseStores: parseStores, lastWednesday: lastWednesday, datesIn: datesIn, listUrl: listUrl, itemsUrl: itemsUrl, GROUPS: GROUPS
  };
  if (TS.pricefeed && TS.pricefeed.register) {
    TS.pricefeed.register({
      id: 'aziza', retailer: 'aziza', transport: 'cors', minIntervalMs: 1000, background: true,
      refresh: refresh, lookup: lookup, branches: branches, flyers: flyers,
      items: function (ctx) { return itemsOf(ctx.cache(), ctx.today); },
      version: function (ctx) { var cur = currentOf(ctx.cache(), ctx.today); return cur ? cur.id : ''; }
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
