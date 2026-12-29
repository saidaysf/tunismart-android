/* TuniSmart — "Shops & catalogues" suggestions for Add Items (TS.catsearch).
   - Open Food Facts product search (search-a-licious, Tunisian products): names, brands, sizes and photos only, never
     prices. Asked only for 3 letters or more, after a 450 ms pause, one request at a time (a newer text aborts the older
     request), never offline nor for a while after a failure; answers are kept per query (in memory and in a small local
     meta key, never synced, never in backups).
   - One limiter for every Open Food Facts search of this phone (these suggestions, the automatic photo search and the
     photo finder): at most 8 a minute in total, the automatic one at most 5, these suggestions at most 6.
   - The shops' own catalogues already on this phone (TS.pricefeed.searchCatalogue, when that module is present), which
     may carry official prices and promotions with their status. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var MIN_CHARS = 3, PAUSE_MS = 450, TIMEOUT_MS = 8000;
  var CACHE_KEY = 'acOffCache', CACHE_MAX = 30, CACHE_DAYS = 7, HITS_MAX = 8, SAVE_MS = 2000;
  var IMG_HOSTS = { 'images.openfoodfacts.org': 1, 'static.openfoodfacts.org': 1 };
  var CATALOGUE_IMG_HOSTS = { 'images.openfoodfacts.org': 1, 'static.openfoodfacts.org': 1, 'btoc.azizacdn.com': 1, 'int01.azizacdn.com': 1, 'mg.tn': 1, 'cloudtiktak.com': 1 };
  var FIELDS = 'code,product_name,product_name_fr,product_name_ar,brands,quantity,image_front_small_url,image_small_url,image_front_url';

  function later(fn, ms) { var t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; }
  function SR() { return TS.search; }

  // ------------------------------------------------------------------ shared limiter
  var WINDOW_MS = 60000, MAX_ALL = 8, CAPS = { auto: 5, suggest: 6 };
  var stamps = [];
  function prune(now) { while (stamps.length && now - stamps[0].t >= WINDOW_MS) stamps.shift(); }
  var limiter = {
    MAX: MAX_ALL, WINDOW_MS: WINDOW_MS, CAPS: CAPS,
    /** Milliseconds before a search of this kind ('suggest', 'photo', 'auto') may go; 0 = now. */
    waitMs: function (kind) {
      var now = Date.now();
      prune(now);
      var mine = stamps.filter(function (s) { return s.kind === kind; }), cap = CAPS[kind];
      var w = 0;
      if (stamps.length >= MAX_ALL) w = stamps[stamps.length - MAX_ALL].t + WINDOW_MS - now;
      if (cap && mine.length >= cap) w = Math.max(w, mine[mine.length - cap].t + WINDOW_MS - now);
      return w > 0 ? w : 0;
    },
    /** Counts a search now when allowed (true) — false when it must wait. */
    take: function (kind) {
      if (limiter.waitMs(kind) > 0) return false;
      stamps.push({ t: Date.now(), kind: kind || 'suggest' });
      return true;
    },
    /** Resolves once a search of this kind is counted; rejects (error.limited) when that would take more than maxWaitMs
        (no limit when omitted). */
    acquire: function (kind, maxWaitMs) {
      var started = Date.now();
      return new Promise(function (resolve, reject) {
        (function attempt() {
          var w = limiter.waitMs(kind);
          if (w <= 0) { stamps.push({ t: Date.now(), kind: kind || 'suggest' }); resolve(true); return; }
          if (maxWaitMs !== undefined && maxWaitMs !== null && Date.now() - started + w > maxWaitMs) {
            var e = new Error('Too many Open Food Facts searches — try again in a minute');
            e.limited = true;
            reject(e);
            return;
          }
          later(attempt, w + 25);
        })();
      });
    },
    /** Searches counted in the last minute. */
    used: function () { prune(Date.now()); return stamps.length; },
    reset: function () { stamps = []; }
  };

  // ------------------------------------------------------------------ answers kept
  var mem = null, saveTimer = null;
  function store() { return TS.store; }
  function loadCache() {
    if (mem) return mem;
    mem = Object.create(null);
    var S = store(), saved = null;
    try { saved = S && S.meta ? S.meta(CACHE_KEY, null) : null; } catch (e) { saved = null; }
    var now = Date.now();
    if (saved && saved.v === 1 && saved.q) Object.keys(saved.q).forEach(function (k) {
      var e = saved.q[k];
      if (e && Array.isArray(e.h) && now - Number(e.at || 0) < CACHE_DAYS * 86400000) mem[k] = { at: Number(e.at), h: e.h };
    });
    return mem;
  }
  function saveSoon() {
    if (saveTimer) return;
    saveTimer = later(function () {
      saveTimer = null;
      var S = store();
      if (!S || !S.setMeta || !mem) return;
      var keys = Object.keys(mem).sort(function (a, b) { return mem[b].at - mem[a].at; }).slice(0, CACHE_MAX), out = {};
      keys.forEach(function (k) { out[k] = mem[k]; });
      try { S.setMeta(CACHE_KEY, { v: 1, q: out }); } catch (e) { /* storage full: the memory copy is enough */ }
    }, SAVE_MS);
  }
  function remember(key, hits) {
    var c = loadCache();
    c[key] = { at: Date.now(), h: hits };
    var keys = Object.keys(c);
    if (keys.length > CACHE_MAX) keys.sort(function (a, b) { return c[a].at - c[b].at; }).slice(0, keys.length - CACHE_MAX).forEach(function (k) { delete c[k]; });
    saveSoon();
  }
  function cached(key) {
    var e = loadCache()[key];
    return e && Date.now() - e.at < CACHE_DAYS * 86400000 ? e.h : null;
  }

  // ------------------------------------------------------------------ rows
  function host(url) { var m = /^https:\/\/([^\/?#:]+)/i.exec(String(url || '')); return m ? m[1].toLowerCase() : ''; }
  function allowedImage(url, hosts) { return hosts[host(url)] ? String(url) : null; }
  function hasArabic(s) { return /[\u0600-\u06ff]/.test(String(s || '')); }
  function brandName(tag) {
    var b = String(tag || '').replace(/^[a-z]{2}:/, '').trim();
    return b.split(' ').map(function (w) { return w ? w.charAt(0).toUpperCase() + w.slice(1) : w; }).join(' ');
  }
  /** The few fields kept of an Open Food Facts hit. */
  function slim(h) {
    var brands = Array.isArray(h.brands) ? h.brands : String(h.brands || '').split(',');
    return { c: String(h.code || ''), n: String(h.product_name_fr || h.product_name || '').trim(), a: String(h.product_name_ar || '').trim(),
      b: brandName(brands[0]), q: String(h.quantity || '').trim(), i: h.image_front_small_url || h.image_small_url || '', l: h.image_front_url || '' };
  }
  /** Rows of kept hits for the typed text (Arabic text: Arabic names first). */
  function toRows(hits, text) {
    var S = SR(), ar = hasArabic(text), seen = Object.create(null), out = [];
    (Array.isArray(hits) ? hits : []).forEach(function (h, k) {
      if (!h || typeof h !== 'object') return; // a kept answer damaged in storage: skipped
      var raw = String((ar ? (h.a || h.n) : (h.n || h.a)) || '').trim(), qty = String(h.q || ''), brand = String(h.b || '');
      if (!raw) return;
      var size = S.parseSize(qty) || S.parseSize(raw);
      var name = S.cleanName(raw, brand) || raw;
      var sizeLabel = size ? S.sizeLabel(size.packQty, size.packUnit) : qty.slice(0, 18);
      var dedupe = U.key(name) + '|' + U.key(brand) + '|' + sizeLabel;
      if (seen[dedupe]) return;
      seen[dedupe] = 1;
      out.push({
        kind: 'off', productId: null, name: name, brand: brand, variant: '', packQty: size ? size.packQty : null, packUnit: size ? size.packUnit : '',
        sizeLabel: sizeLabel, unitPriceLabel: '', price: null, priceLabel: '', sellerId: '', sellerName: '', statusKind: '', statusLabel: 'No price yet',
        promo: null, image: allowedImage(h.i, IMG_HOSTS), imageLarge: allowedImage(h.l, IMG_HOSTS), feed: 'off', sku: h.c || null, barcode: h.c || null,
        score: 100 - k
      });
    });
    return out;
  }
  // ------------------------------------------------------------------ catalogue promotions: only what applies today
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function dayField(v) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v === null || v === undefined ? '' : v)); return m ? m[1] : null; }
  function dayText(d) { var P = TS.prices; return P && P.dayLabel ? P.dayLabel(d) : d; }
  function weekdaysOf(p) {
    var out = [];
    (p && Array.isArray(p.days) ? p.days : []).forEach(function (d) { d = Number(d); if (d >= 0 && d <= 6 && Math.floor(d) === d && out.indexOf(d) === -1) out.push(d); });
    return out.length ? out : null;
  }
  /** Where a catalogue item's promotion stands today (phone's day, end day included): 'active', 'upcoming' (starts later),
      'not-today' (an offer for other weekdays) or 'ended'. TS.prices.promoState decides when it knows (validFrom, days);
      otherwise the same rules here, and a promotion without an end lasts 14 days from its start (the app's rule). */
  function seenDay(it, today) {
    if (dayField(it.observedOn)) return dayField(it.observedOn);
    var t = typeof it.fetchedAt === 'number' ? it.fetchedAt : Date.parse(String(it.fetchedAt || ''));
    return isFinite(t) && t > 0 ? U.isoDate(new Date(t)) : today;
  }
  function daysText(p) { var ds = weekdaysOf(p); return ds ? ds.map(function (d) { return WEEKDAYS[d]; }).join('/') : 'Other days'; }
  function promoStateOf(it, now) {
    var p = it.promo, P = TS.prices, today = U.isoDate(now), seen = seenDay(it, today);
    if (P && typeof P.promoState === 'function') {
      try { var st = P.promoState({ promo: p, validFrom: it.validFrom, validTo: it.validTo, date: seen }, now); if (st) return st; } catch (e) { /* the rules below */ }
    }
    var start = dayField(p.validFrom) || dayField(it.validFrom), end = dayField(p.expires) || dayField(it.validTo);
    if (start && today < start) return 'upcoming';
    if (end ? today > end : U.daysBetween(start || seen, now) > 14) return 'ended';
    var ds = weekdaysOf(p);
    if (ds && ds.indexOf(now.getDay()) === -1) return 'not-today';
    return 'active';
  }
  /** A short label for an active catalogue promotion, its conditions first (they survive a narrow screen):
      "Fri only · Promo −10% · until 31 Dec", "Aziza card price · until 31 Dec". The published wording stays in promo.text. */
  function promoLabel(p, it, price) {
    var parts = [], ds = weekdaysOf(p), end = dayField(p.expires) || dayField(it.validTo), P = TS.prices;
    var ref = U.num(p.refPrice, null) || U.num(it.regularPrice, null), pct = ref && price && ref > price ? Math.round((ref - price) / ref * 100) : 0;
    var said = /[-\u2212]\s?(\d{1,2})(?:[.,]\d+)?\s?%/.exec(String(p.text || '')); // the discount as published ("-10 %")
    if (!pct && said) pct = Number(said[1]);
    if (ds) parts.push(daysText(p) + ' only');
    if (p.kind === 'conditional') parts.push((p.loyalty || (P && P.conditionText ? P.conditionText(p.condition) : p.condition) || 'Card') + ' price');
    else parts.push(pct >= 1 && pct <= 90 ? 'Promo \u2212' + pct + '%' : 'Promotion');
    if (U.num(p.minQty, 0) > 1) parts.push('buy ' + U.num(p.minQty, 0));
    if (end) parts.push('until ' + dayText(end));
    return parts.join(' \u00b7 ');
  }

  /** Catalogue rows from the shops' catalogues kept on this phone (none without TS.pricefeed). A promotion is shown only on
      the days it applies; an offer not active today says so in the row's status (never shown as today's price).
      opts.now (tests): the day to judge on. */
  function catalogueRows(text, limit, opts) {
    var PF = TS.pricefeed;
    if (!PF || typeof PF.searchCatalogue !== 'function') return [];
    var q = SR().parseQuery(text).text, items;
    if (U.norm(q).replace(/ /g, '').length < 2) return [];
    try { items = PF.searchCatalogue(q) || []; } catch (e) { return []; }
    var S = store(), UNITS = TS.units, out = [], now = (opts && opts.now) || new Date();
    if (!Array.isArray(items)) return [];
    items.slice(0, limit || 4).forEach(function (it, k) {
      if (!it || !(it.title || it.name)) return;
      var size = it.packQty > 0 && it.packUnit ? { packQty: Number(it.packQty), packUnit: it.packUnit } : SR().parseSize(it.sizeText || it.title);
      var price = U.num(it.price, null), up = '';
      if (price !== null && size) {
        var b = UNITS.toBase(size.packQty, size.packUnit);
        if (b.qty > 0 && b.base !== 'pack') up = UNITS.unitPriceLabels(price / b.qty, b.base)[0] || '';
      }
      var seller = S && it.retailer ? S.get('sellers', it.retailer) : null, promo = null;
      var statusKind = it.statusKind || '', statusLabel = it.statusLabel || (price !== null ? 'Not verified' : 'No price yet');
      var p = it.promo && typeof it.promo === 'object' && it.promo.kind ? it.promo : null;
      var state = p && statusKind !== 'upcoming' && statusKind !== 'historical' ? promoStateOf(it, now) : null;
      if (state === 'active') {
        // Green only for a shop's own (official) promotion that applies today; a card price stays conditional (warn).
        promo = { kind: p.kind, verdict: p.kind === 'conditional' ? 'conditional' : statusKind === 'official' ? 'verified' : 'unverified', label: promoLabel(p, it, price),
          text: String(p.text || '').slice(0, 120), expires: dayField(p.expires) || dayField(it.validTo) };
      } else if (state === 'upcoming') {
        statusKind = 'upcoming';
        statusLabel = 'Not active yet \u00b7 from ' + dayText(dayField(p.validFrom) || dayField(it.validFrom));
      } else if (state === 'not-today') {
        // A price for other weekdays (Aziza's one-day offers): its days, never as today's price.
        statusKind = 'not-today';
        statusLabel = daysText(p) + ' only \u00b7 not today';
      } else if (state === 'ended') {
        var ended = dayField(p.expires) || dayField(it.validTo);
        statusKind = 'historical';
        statusLabel = 'Old price' + (ended ? ' \u00b7 offer ended ' + dayText(ended) : '');
      }
      out.push({
        kind: 'catalogue', productId: null, name: SR().cleanName(it.title || it.name, it.brand) || it.title || it.name, brand: String(it.brand || '').trim(), variant: '',
        packQty: size ? size.packQty : null, packUnit: size ? size.packUnit : '', sizeLabel: size ? SR().sizeLabel(size.packQty, size.packUnit) : String(it.sizeText || '').slice(0, 18),
        unitPriceLabel: up, price: price, priceLabel: price !== null ? U.dt(price) : '', sellerId: it.retailer || '', sellerName: seller ? seller.name : (it.retailer || ''),
        statusKind: statusKind, statusLabel: statusLabel, promo: promo,
        image: allowedImage(it.image, CATALOGUE_IMG_HOSTS), imageLarge: null, feed: it.feed || null, sku: it.sku || null, barcode: it.barcode || null, url: it.url || '',
        score: 200 - k
      });
    });
    return out;
  }

  // ------------------------------------------------------------------ requests
  var current = null, failures = 0, pausedUntil = 0;
  function online() {
    if (TS.images && typeof TS.images.online === 'function') return TS.images.online();
    return !!(root.navigator && root.document && root.navigator.onLine !== false);
  }
  /** What Open Food Facts is asked for a typed line: its words without quantities, each synonym in French ("7lib" → "lait"). */
  function offQuery(text) {
    var S = SR(), pq = S.parseQuery(text);
    var q = U.norm(S.toFrench(pq.text)).split(' ').filter(function (w) { return w && !/^\d+([.,]\d+)?$/.test(w); }).join(' ');
    return q;
  }
  function urlFor(q) {
    return 'https://search.openfoodfacts.org/search?q=' + encodeURIComponent(q + ' countries:"en:tunisia"') +
      '&langs=fr,ar,en&page_size=10&boost_phrase=true&fields=' + FIELDS;
  }
  function stop(req) {
    if (!req) return;
    req.dead = true;
    if (req.timer) clearTimeout(req.timer);
    if (req.abortTimer) clearTimeout(req.abortTimer);
    if (req.ctrl) { try { req.ctrl.abort(); } catch (e) { /* already finished */ } }
  }
  function fire(req) {
    req.timer = null;
    if (req.dead) return;
    if (!online()) { finish(req, { status: 'offline', rows: [] }); return; }
    if (Date.now() < pausedUntil) { finish(req, { status: 'paused', rows: [] }); return; }
    if (!limiter.take('suggest')) { finish(req, { status: 'limited', rows: [] }); return; }
    req.ctrl = root.AbortController ? new root.AbortController() : null;
    var timedOut = false;
    if (req.ctrl) req.abortTimer = later(function () { timedOut = true; req.ctrl.abort(); }, TIMEOUT_MS);
    var f = root.fetch;
    var p;
    try { p = f(urlFor(req.q), req.ctrl ? { signal: req.ctrl.signal } : undefined); } catch (e) { p = Promise.reject(e); }
    req.started = true;
    p.then(function (r) {
      if (!r || !r.ok) { var err = new Error('HTTP ' + (r ? r.status : '?')); err.status = r ? r.status : 0; throw err; }
      return r.json();
    }).then(function (d) {
      if (req.abortTimer) clearTimeout(req.abortTimer);
      var hits = ((d && d.hits) || []).map(slim).filter(function (h) { return h.n || h.a; }).slice(0, HITS_MAX);
      failures = 0;
      remember(req.q, hits);
      if (req.dead) return;
      finish(req, { status: 'ok', rows: toRows(hits, req.text) });
    }).catch(function (e) {
      if (req.abortTimer) clearTimeout(req.abortTimer);
      if (req.dead && !timedOut) return; // a newer text took over: nothing to say
      failures++;
      var wait = Math.min(600000, 60000 * Math.pow(2, failures - 1));
      if (e && e.status === 429) wait = Math.max(wait, 300000);
      pausedUntil = Date.now() + wait;
      if (!req.dead) finish(req, { status: 'error', rows: [] });
    });
  }
  function finish(req, result) {
    if (current === req) current = null;
    req.dead = true;
    result.query = req.q;
    if (typeof req.done === 'function') { try { req.done(result); } catch (e) { if (TS.ui && TS.ui.report) TS.ui.report(e); } }
  }

  /** Ask for catalogue suggestions of a typed line. Returns at once { status, rows?, query }:
      'short' (fewer than 3 letters), 'cached' (rows kept from an earlier answer), 'offline', 'paused' (after a failure),
      or 'pending' — then done({ status: 'ok' | 'error' | 'limited' | 'offline' | 'paused', rows, query }) is called once,
      unless a newer request or cancel() replaced it first. */
  function request(text, done) {
    var q = offQuery(text);
    if (q.replace(/ /g, '').length < MIN_CHARS) { cancel(); return { status: 'short', rows: [], query: q }; }
    var hits = cached(q);
    if (hits) { cancel(); return { status: 'cached', rows: toRows(hits, text), query: q }; }
    if (!online()) { cancel(); return { status: 'offline', rows: [], query: q }; }
    if (Date.now() < pausedUntil) { cancel(); return { status: 'paused', rows: [], query: q }; }
    if (current && current.q === q) { current.done = done; current.text = text; return { status: 'pending', rows: [], query: q }; }
    cancel();
    var req = { q: q, text: text, done: done, dead: false, timer: null, ctrl: null };
    current = req;
    req.timer = later(function () { fire(req); }, PAUSE_MS);
    return { status: 'pending', rows: [], query: q };
  }
  /** Forget the waiting or running request (its answer, if any, is still kept for next time). */
  function cancel() {
    var req = current;
    current = null;
    if (!req) return;
    if (req.started) req.dead = true; // let a running request finish quietly, unless a newer one needs the line
    stop(req);
  }

  TS.catsearch = {
    limiter: limiter, request: request, cancel: cancel, catalogueRows: catalogueRows, toRows: toRows, offQuery: offQuery, urlFor: urlFor,
    MIN_CHARS: MIN_CHARS, PAUSE_MS: PAUSE_MS, ATTRIBUTION: 'Product names & photos: Open Food Facts (ODbL / CC BY-SA) — no prices',
    pending: function () { return !!current; },
    /** For tests: forget everything (limiter, kept answers, pause). */
    _reset: function () { cancel(); limiter.reset(); mem = null; failures = 0; pausedUntil = 0; if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
