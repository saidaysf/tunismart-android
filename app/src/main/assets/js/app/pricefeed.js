/* TuniSmart — online prices: runs the retailer connectors (js/app/feeds/*.js) and turns what they find into price records.
   - Records only for the household's products, with stable ids (pf_<feed>_<product>_<sku>_<validFrom|na>_<millimes>):
     two phones finding the same price write the same record; a changed price is a new record (history); a re-check with
     the same price only refreshes checkedAt/date (keepStamp). A record the household deleted is never put back.
   - Raw catalogues, store lists and check results stay in local caches (meta feedCache.<feed>, feedBranches.<retailer>,
     feedState): never synced, never in backups, only the fields used. Each list read is also copied, with its read time
     and asOf, to branchCache.<retailer>, where TS.branches looks for it; this module's age check uses its own key only,
     so that a rewrite of that copy never makes the list look fresh.
   - Upcoming offers are never written as records (design D4): they stay in the cache ("Not active yet").
   - Checks run on the phone while the app is open: a quiet pass on start / resume / back online (list items and
     watched products not checked for 12 h, at most 20 requests), and checkProduct() when an item is added or picked,
     or on "Check now". Nothing runs in Node or offline; nothing runs on a render. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;
  function S() { return TS.store; }
  function NET() { return TS.net; }
  function M() { return TS.match; }

  var HOUR = 3600000, DAY = 24 * HOUR;
  var STALE_MS = 12 * HOUR, PASS_GAP_MS = 5 * 60000, PASS_MAX_REQUESTS = 20, CHECK_MAX_REQUESTS = 15;
  var REFRESH_MIN_MS = HOUR; // an unchanged price found again refreshes its record at most this often
  var MAX_PER_FEED = 5;      // records written per product and feed in one check
  var CHAIN = ['carrefour', 'aziza', 'mg', 'monoprix', 'benyaghlane'];
  var BRANCH_TTL = { aziza: 7 * DAY, mg: 30 * DAY, carrefour: 30 * DAY };

  var feeds = {}, order = [];
  var work = {}, dirty = {};
  var chain = Promise.resolve();
  var running = 0, lastPassAt = 0, kickTimer = null;

  // ---------- small helpers ----------
  // Node, even when a test fakes `document` (app-map 4.0 point 8): no pass, no timer
  function isNode() { return typeof process === 'object' && !!(process && process.versions && process.versions.node); }
  function offline() { return !!(root.navigator && root.navigator.onLine === false); }
  function nowMs(v) { return typeof v === 'number' ? v : v instanceof Date ? v.getTime() : Date.now(); }
  function dayOf(ms) { return U.isoDate(new Date(ms)); }
  function round3(n) { return U.round(Number(n), 3); }
  function clean(s, max) { return String(s === null || s === undefined ? '' : s).replace(/[\u0000-\u001f\u007f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 160); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /** Stable id of a feed record: the same on every phone for the same product, article, validity and price. */
  function recordId(feed, productId, sku, validFrom, price) {
    function part(x) { return String(x === null || x === undefined || x === '' ? 'na' : x).replace(/[^A-Za-z0-9-]/g, '-'); }
    var id = ['pf', part(feed), part(productId), part(sku), part(validFrom), String(Math.round(Number(price) * 1000))].join('_');
    if (id.length <= 120) return id;
    var h = 5381;
    for (var i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0;
    return id.slice(0, 110) + '_' + h.toString(36);
  }

  // ---------- local caches (meta; written once per check or pass) ----------
  function cacheGet(key, fallback) {
    if (has(work, key)) return work[key];
    var v = S() ? S().meta(key, null) : null;
    return v === null || v === undefined ? fallback : v;
  }
  function cacheSet(key, value) { work[key] = value; dirty[key] = 1; }
  function flushCaches() {
    var keys = Object.keys(dirty);
    dirty = {};
    keys.forEach(function (k) {
      try { S().setMeta(k, U.clone(work[k])); } catch (e) { /* quota or storage errors: a cache is never essential */ }
    });
    work = {};
  }

  // ---------- registry ----------
  /** A connector: { id, retailer, transport, minIntervalMs, refresh(ctx) → Promise, lookup(product, ctx) →
      Promise<{ result, items, note }>, branches?(ctx) → Promise<[branch]>, items?(ctx) → [cacheItem] (cached articles),
      flyers?(ctx) → [flyer], background: bool (lookups may run in the quiet pass), blocked: bool (prices refused) }. */
  function register(def) {
    if (!def || !def.id || typeof def.lookup !== 'function') return false;
    if (!has(feeds, def.id)) order.push(def.id);
    feeds[def.id] = def;
    return true;
  }
  function feedList() { return order.map(function (id) { return feeds[id]; }); }

  function feedsOff() { var v = S() ? S().meta('feedsOff', null) : null; return v && typeof v === 'object' ? v : {}; }
  function enabled(id) { return !!feeds[id] && !feedsOff()[id]; }
  function setEnabled(id, on) {
    var off = {};
    var cur = feedsOff();
    Object.keys(cur).forEach(function (k) { if (cur[k]) off[k] = true; });
    if (on) delete off[id]; else off[id] = true;
    S().setMeta('feedsOff', off);
    return !off[id];
  }

  // ---------- one operation (a pass or a check) ----------
  function newOp(reason, o) {
    o = o || {};
    var now = nowMs(o.now);
    return {
      reason: reason, now: now, iso: new Date(now).toISOString(), today: dayOf(now), force: !!o.force,
      background: !!o.background, budget: o.budget || CHECK_MAX_REQUESTS, used: 0,
      records: [], states: {}, matched: {}
    };
  }
  function makeCtx(feed, op) {
    var key = 'feedCache.' + feed.id;
    return {
      feed: feed.id, now: op.now, today: op.today, reason: op.reason, force: op.force, background: op.background,
      manual: op.reason === 'manual',
      /** TS.net.request, counted against the operation's request budget. */
      request: function (url, opts) {
        if (op.used >= op.budget) return Promise.resolve({ ok: false, status: 0, url: url, headers: {}, body: null, error: 'budget', via: 'none', bytes: 0, ms: 0 });
        if (offline()) return Promise.resolve({ ok: false, status: 0, url: url, headers: {}, body: null, error: 'offline', via: 'none', bytes: 0, ms: 0 });
        op.used++;
        return NET() ? NET().request(url, opts) : Promise.resolve({ ok: false, status: 0, url: url, headers: {}, body: null, error: 'unavailable', via: 'none', bytes: 0, ms: 0 });
      },
      budgetLeft: function () { return op.budget - op.used; },
      cache: function () { return cacheGet(key, {}); },
      setCache: function (v) { cacheSet(key, v); },
      /** Articles of `items` that may be the product, best first ([{ item, match }]); the article the household picked
          for this product is among them whatever its words score (it is written as a sure match: takeMatches). */
      match: function (product, items) {
        if (!M()) return [];
        var list = items || [], opts = { barcodes: barcodesOf(product, op) };
        var out = M().candidates(product, null, list, opts), pk = op.pick;
        if (pk && pk.feed === feed.id && product && pk.productId === product.id &&
          !out.some(function (c) { return c.item && String(c.item.sku) === pk.sku; })) {
          list.some(function (it) {
            if (!it || String(it.sku) !== pk.sku) return false;
            out.unshift({ item: it, match: M().score(product, null, it, opts) });
            return true;
          });
        }
        return out;
      },
      /** Barcodes known for a product: its own, and those of articles matched to it during this operation. */
      barcodes: function (product) { return barcodesOf(product, op); },
      /** Records found for a product earlier in this operation by other connectors (not community ones). */
      found: function (product) { return op.records.filter(function (r) { return product && r.productId === product.id && r.source !== 'community'; }).map(U.clone); }
    };
  }
  function barcodesOf(product, op) {
    var out = [];
    if (product && product.barcode) out.push(String(product.barcode));
    ((op && op.matched[product && product.id]) || []).forEach(function (c) { if (c && out.indexOf(c) === -1) out.push(c); });
    return out;
  }
  function setState(op, productId, feedId, result, n, note, extra) {
    if (!op.states[productId]) op.states[productId] = {};
    var st = { at: op.iso, result: result, n: n || 0 };
    if (note) st.note = note;
    if (extra) Object.keys(extra).forEach(function (k) { st[k] = extra[k]; });
    op.states[productId][feedId] = st;
    return st;
  }
  function stateOf(productId, feedId) {
    var all = cacheGet('feedState', {});
    return (all[productId] && all[productId][feedId]) || null;
  }
  function enqueue(fn) {
    var p = chain.then(function () { running++; return fn(); }).then(function (v) { running--; return v; }, function (e) {
      running--;
      if (root.console && console.warn) console.warn('TuniSmart: price check failed', e);
      return null;
    });
    chain = p.then(null, function () { return null; });
    return p;
  }

  /** The chain seller a feed writes for: created when missing (fixed id, as seeded); null when the household removed it. */
  function ensureSeller(id) {
    var st = S();
    var cur = st.raw('sellers', id);
    if (cur) return cur.deleted ? null : cur;
    var def = ((TS.catalog && TS.catalog.DEFAULT_SELLERS) || []).filter(function (s) { return s.id === id; })[0];
    if (!def) return null;
    var doc = { id: def.id, name: def.name, type: def.type || 'supermarket', pluxee: !!def.pluxee, distanceKm: null, zone: '' };
    var seededAt = U.num(st.meta('seededAt', 0), 0);
    if (seededAt) doc.updatedAt = seededAt; // counts as starter data when this phone joins a household (sync.js)
    return st.put('sellers', doc, { keepStamp: true });
  }
  function ensureSellers(ids) { return (ids || CHAIN).map(ensureSeller); }
  function sellerRemoved(id) { var cur = S().raw('sellers', id); return !!(cur && cur.deleted); }

  // ---------- articles → records ----------
  function canonUnit(u) {
    var c = TS.units ? TS.units.canon(u) : u;
    return c || 'pack';
  }
  /** The article's name without its brand and size ("Huile de maïs 3,8L mg j'aime" → "Huile de maïs"). */
  function variantOf(item) {
    var t = ' ' + clean(item.title) + ' ';
    if (item.sizeText) t = t.split(item.sizeText).join(' ');
    t = t.replace(/\d+(?:[.,]\d+)?\s*(?:x\s*\d+(?:[.,]\d+)?\s*)?(?:kgs?|grs?|g|ml|cl|l|litres?|pcs?|cap(?:sules?)?|portions?|lavages?|doses?|tranches?|sachets?|oeufs?)(?![a-z])/gi, ' ');
    if (item.brand) {
      var b = String(item.brand).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['\u2019]/g, '[\'\u2019]?').replace(/\s+/g, '\\s*');
      try { t = t.replace(new RegExp('(^|\\s)' + b + '(?=\\s|$)', 'gi'), ' '); } catch (e) { /* keep the title */ }
    }
    t = t.replace(/\s+/g, ' ').replace(/^[\s,.;:\-|]+|[\s,.;:\-|]+$/g, '').trim();
    return (t || clean(item.title)).slice(0, 120);
  }
  function recordFor(product, item, feedId, op) {
    // an article without dates (a website price) is only as fresh as its read: one from a cached search is never "checked now"
    var read = !item.validFrom && !item.validTo && item.fetchedAt > 0 && item.fetchedAt < op.now ? item.fetchedAt : op.now;
    var size = item.packQty > 0 && item.packUnit ? { packQty: item.packQty, packUnit: item.packUnit, uses: item.uses || null } : (M() ? M().parseSize(item.sizeText) || M().parseSize(item.title) : null);
    var rec = {
      id: recordId(feedId, product.id, item.sku, item.validFrom, item.price),
      productId: product.id, sellerId: item.retailer, brand: clean(item.brand, 60), variant: variantOf(item),
      price: round3(item.price),
      packQty: size && size.packQty > 0 ? size.packQty : 1, packUnit: size && size.packQty > 0 ? canonUnit(size.packUnit) : 'pack', loose: false,
      packUses: size && size.uses ? size.uses.qty : null, useKind: size && size.uses ? size.uses.kind : null,
      date: item.source === 'community' && item.observedOn ? item.observedOn : dayOf(read),
      source: item.source || 'official', feed: feedId, retailer: item.retailer, title: clean(item.title, 160),
      url: item.url || '', checkedAt: new Date(read).toISOString(), sku: String(item.sku), promo: item.promo ? U.clone(item.promo) : null,
      quality: null, ingredients: '', note: clean(item.note, 200), by: S().memberId(), createdAt: op.now
    };
    if (item.barcode) rec.barcode = String(item.barcode);
    if (item.regularPrice > 0) rec.regularPrice = round3(item.regularPrice);
    if (item.validFrom) rec.validFrom = item.validFrom;
    if (item.validTo) rec.validTo = item.validTo;
    if (item.indicative) rec.indicative = true;
    return rec;
  }
  /** Is the article valid on `today`? 'current', 'upcoming' or 'expired' (no dates: current). */
  function validity(item, today) {
    if (item.validFrom && item.validFrom > today) return 'upcoming';
    if (item.validTo && item.validTo < today) return 'expired';
    return 'current';
  }
  /** Records for the matches of one feed: the sure ones (score >= AUTO), current, at most MAX_PER_FEED. */
  function takeMatches(product, feed, cands, op, pick) {
    var AUTO = M() ? M().AUTO : 0.8;
    var out = [], possible = 0, upcoming = 0;
    (cands || []).forEach(function (c) {
      var it = c.item, sc = c.match ? c.match.score : 0;
      var picked = pick && pick.feed === feed.id && String(pick.sku) === String(it.sku);
      if (picked) sc = 1;
      var v = validity(it, op.today);
      if (v === 'expired') return;
      if (sc >= AUTO && v === 'upcoming') { upcoming++; return; }
      if (sc >= AUTO && !it.noAuto) out.push(it);
      else if (sc >= AUTO && it.noAuto && picked) out.push(it);
      else if (sc >= (M() ? M().POSSIBLE : 0.5)) possible++;
    });
    var seen = {};
    out = out.filter(function (it) { var k = it.sku; if (seen[k]) return false; seen[k] = 1; return true; });
    // the picked article first: it is never the one cut by the limit
    for (var i = 1; pick && pick.feed === feed.id && i < out.length; i++) {
      if (String(out[i].sku) === String(pick.sku)) { out.unshift(out.splice(i, 1)[0]); break; }
    }
    out = out.slice(0, MAX_PER_FEED);
    out.forEach(function (it) {
      op.records.push(recordFor(product, it, feed.id, op));
      if (it.barcode) { var m = op.matched[product.id] = op.matched[product.id] || []; if (m.indexOf(String(it.barcode)) === -1) m.push(String(it.barcode)); }
    });
    return { written: out.length, possible: possible, upcoming: upcoming };
  }

  /** Write what an operation found: one batch, in one tick (one render). Returns the records written or refreshed. */
  function commit(op) {
    var st = S(), touched = [];
    var sellers = {};
    op.records.forEach(function (r) { sellers[r.sellerId] = 1; });
    Object.keys(sellers).forEach(function (id) { if (CHAIN.indexOf(id) !== -1) ensureSeller(id); });
    var fresh = [];
    op.records.forEach(function (rec) {
      if (!st.get('products', rec.productId) || sellerRemoved(rec.sellerId) || !st.get('sellers', rec.sellerId)) return;
      var cur = st.raw('prices', rec.id);
      if (cur && cur.deleted) return; // removed by the household: never put back
      if (cur) {
        var last = Date.parse(cur.checkedAt || '') || 0;
        if (op.now - last >= REFRESH_MIN_MS && (Date.parse(rec.checkedAt) || 0) > last) { // never back in time
          var f = { checkedAt: rec.checkedAt };
          if (rec.source !== 'community') f.date = rec.date;
          touched.push(st.patch('prices', rec.id, f, { keepStamp: true }));
        } else touched.push(cur);
        return;
      }
      fresh.push(rec);
    });
    if (fresh.length) st.putMany('prices', fresh, { keepStamp: true });
    touched = touched.concat(fresh);
    var states = cacheGet('feedState', {}), next = {};
    Object.keys(states).forEach(function (pid) { if (st.get('products', pid)) next[pid] = states[pid]; });
    Object.keys(op.states).forEach(function (pid) {
      var cur = next[pid] ? U.clone(next[pid]) : {};
      Object.keys(op.states[pid]).forEach(function (f) { cur[f] = op.states[pid][f]; });
      next[pid] = cur;
    });
    if (Object.keys(op.states).length) cacheSet('feedState', next);
    flushCaches();
    return touched;
  }

  function summaryOf(productId, op, touched) {
    var P = TS.prices, product = S().get('products', productId);
    var cat = product ? product.category : '';
    var mine = touched.filter(function (r) { return r && r.productId === productId; });
    var shops = {}, promos = 0, sure = [], site = [];
    mine.forEach(function (r) {
      // prices valid today: current ones, and website prices (kind 'online': indicative, and said so in statusLabel) —
      // never an old price (a community price seen months ago) nor one not active today
      if (validity(r, op.today) !== 'current') return;
      var st = statusFor(r, op.now, cat);
      if (!st.current && st.kind !== 'online') return;
      shops[r.sellerId] = 1;
      if (st.current && r.promo && r.promo.kind && (!P || P.promoActive(r, new Date(op.now), cat))) promos++;
      (st.current ? sure : site).push({ r: r, st: st });
    });
    // the best among the current prices; a website price only when there is none
    var best = bestOf(sure.length ? sure : site, op, cat);
    var failed = [], blocked = [];
    var states = op.states[productId] || {};
    Object.keys(states).forEach(function (f) {
      var s = states[f];
      if (s.result === 'blocked') { var rid = feeds[f] ? feeds[f].retailer : f; if (blocked.indexOf(rid) === -1) blocked.push(rid); }
      else if (s.result === 'error' || s.result === 'offline' || s.result === 'native-only' || s.result === 'busy') failed.push({ feed: f, result: s.result });
    });
    // shops with no feed that refuse automated reading (Monoprix) — unless the household removed that shop
    (TS.sources ? TS.sources.list() : []).forEach(function (r) { if (r.blocked && !r.feed && !sellerRemoved(r.id) && blocked.indexOf(r.id) === -1) blocked.push(r.id); });
    return { productId: productId, shops: Object.keys(shops).length, promos: promos, best: best, failed: failed, blocked: blocked };
  }
  /** The lowest price per unit of these records ([{ r, st }]), compared on one base only: the measured base most of them
      share (a price per pack never "beats" a price per litre). */
  function bestOf(rows, op, cat) {
    var P = TS.prices;
    if (!P || !P.unitPrices || !rows.length) return null;
    var when = new Date(op.now), n = {}, list = [], base = null, best = null;
    rows.forEach(function (x) {
      var up = P.unitPrices(x.r, when, cat);
      if (!up || !(up.unitPrice > 0) || !isFinite(up.unitPrice)) return;
      var b = (up.pack && up.pack.base) || 'pack';
      n[b] = (n[b] || 0) + 1;
      list.push({ x: x, up: up, base: b });
    });
    list.forEach(function (y) {
      if (base === null || (base === 'pack' && y.base !== 'pack') || (y.base !== 'pack' && n[y.base] > n[base])) base = y.base;
    });
    list.forEach(function (y) { if (y.base === base && (!best || y.up.unitPrice < best.up.unitPrice)) best = y; });
    if (!best) return null;
    var labels = TS.units && TS.units.unitPriceLabels ? TS.units.unitPriceLabels(best.up.unitPrice, base) : [];
    return { sellerId: best.x.r.sellerId, price: best.x.r.price, unitLabel: labels[0] || '', statusLabel: best.x.st.label };
  }

  /** Status of a record or cached article, from TS.prices.status (read at call time), never claiming more than the
      dates allow: before validFrom "Not active yet", after validTo an old price. */
  function statusFor(rec, now, category) {
    var P = TS.prices, today = dayOf(nowMs(now));
    var s = P && P.status ? P.status(rec, new Date(nowMs(now)), category) : { kind: 'user', label: 'Entered', current: true };
    s = { kind: s.kind, label: s.label, current: s.current };
    var v = validity(rec, today);
    if (v === 'upcoming' && s.kind !== 'upcoming') s = { kind: 'upcoming', label: 'Not active yet · from ' + (P && P.dayLabel ? P.dayLabel(rec.validFrom) : rec.validFrom), current: false };
    else if (v === 'expired' && s.current) s = { kind: 'historical', label: 'Old price', current: false };
    return s;
  }

  // ---------- one feed for one product ----------
  /** Run one connector for one product. In a pass (inPass) the catalogues were refreshed once before, only background
      connectors run and nothing is picked. */
  function checkFeed(feed, product, op, opts, inPass) {
    var pid = product.id;
    if (!enabled(feed.id)) { setState(op, pid, feed.id, 'off', 0, 'Turned off on this phone'); return Promise.resolve(); }
    if (feed.retailer && sellerRemoved(feed.retailer)) { setState(op, pid, feed.id, 'off', 0, 'Shop removed from your shops'); return Promise.resolve(); }
    if (feed.blocked) { setState(op, pid, feed.id, 'blocked', 0, feed.blockedNote || 'This shop refuses automated price reading'); return Promise.resolve(); }
    if (inPass && !feed.background) return Promise.resolve();
    if (offline()) { setState(op, pid, feed.id, 'offline', 0, 'No connection'); return Promise.resolve(); }
    var ctx = makeCtx(feed, op);
    var ready = !inPass && feed.refresh ? Promise.resolve(feed.refresh(ctx)).then(null, function () { return null; }) : Promise.resolve();
    return ready.then(function () { return feed.lookup(product, ctx); }).then(function (r) {
      r = r || { result: 'error', items: [] };
      var extra = {};
      if (r.extra) Object.keys(r.extra).forEach(function (k) { extra[k] = r.extra[k]; });
      if (feed.version) extra.v = feed.version(ctx);
      if (r.result !== 'ok' && r.result !== 'ambiguous') { setState(op, pid, feed.id, r.result || 'error', 0, r.note || '', extra); return; }
      var cands = (r.items || []).map(function (it) { return it && it.item ? it : { item: it, match: it.match || null }; });
      var t = takeMatches(product, feed, cands, op, inPass ? null : opts && opts.pick);
      var note = r.note || '';
      if (!t.written && t.upcoming) note = (note ? note + ' ' : '') + 'An offer starts soon.';
      setState(op, pid, feed.id, t.written ? 'ok' : (t.possible ? 'ambiguous' : 'not-found'), t.written, note, extra);
    }, function () { setState(op, pid, feed.id, 'error', 0, 'The check failed'); });
  }

  function runCheck(productId, opts) {
    opts = opts || {};
    var op = newOp(opts.reason || 'manual', { now: opts.now, budget: opts.budget || CHECK_MAX_REQUESTS, force: opts.reason === 'manual' });
    if (opts.pick && opts.pick.feed && opts.pick.sku !== null && opts.pick.sku !== undefined && opts.pick.sku !== '') {
      op.pick = { feed: String(opts.pick.feed), sku: String(opts.pick.sku), productId: productId };
    }
    var product = S() && S().get('products', productId);
    if (!product) return Promise.resolve({ productId: productId, shops: 0, promos: 0, best: null, failed: [], blocked: [] });
    var seq = Promise.resolve();
    feedList().forEach(function (feed) { seq = seq.then(function () { return checkFeed(feed, product, op, opts); }); });
    return seq.then(function () { return summaryOf(productId, op, commit(op)); });
  }

  /** Products the quiet pass looks after: items still to buy on the lists, and products whose promotions are watched. */
  function targets() {
    var st = S(), seen = {}, out = [];
    st.all('listItems').forEach(function (it) {
      if (it.done || !it.productId || seen[it.productId]) return;
      var p = st.get('products', it.productId);
      if (p) { seen[p.id] = 1; out.push(p); }
    });
    st.all('products').forEach(function (p) { if (p.watchPromos === true && !seen[p.id]) { seen[p.id] = 1; out.push(p); } });
    return out;
  }
  function stale(productId, feed, op, ctx) {
    var s = stateOf(productId, feed.id);
    if (!s || op.force) return true;
    if (feed.version && s.v !== feed.version(ctx)) return true; // a new catalogue since the last check
    return op.now - (Date.parse(s.at) || 0) >= STALE_MS;
  }

  function runPass(reason, opts) {
    opts = opts || {};
    var op = newOp(reason || 'start', { now: opts.now, budget: opts.budget || PASS_MAX_REQUESTS, background: true, force: opts.force });
    lastPassAt = op.now;
    var bg = feedList().filter(function (f) { return f.background && !f.blocked && enabled(f.id) && !(f.retailer && sellerRemoved(f.retailer)); });
    var seq = Promise.resolve();
    // 1. catalogues and flyers (each feed decides how old its cache may be)
    feedList().forEach(function (f) {
      if (!f.refresh || !enabled(f.id) || (f.retailer && sellerRemoved(f.retailer))) return;
      seq = seq.then(function () { return Promise.resolve(f.refresh(makeCtx(f, op))).then(null, function () { return null; }); });
    });
    // 2. products not checked for 12 h (or since the last catalogue)
    seq = seq.then(function () {
      var inner = Promise.resolve();
      targets().forEach(function (p) {
        bg.forEach(function (f) {
          inner = inner.then(function () {
            if (!stale(p.id, f, op, makeCtx(f, op))) return null;
            return checkFeed(f, p, op, null, true);
          });
        });
      });
      return inner;
    });
    return seq.then(function () { var touched = commit(op); return { reason: op.reason, requests: op.used, records: touched.length }; });
  }

  // ---------- public ----------
  /** A quiet background pass soon ('start' | 'resume' | 'online'). Never in Node, offline, while one runs, or within
      5 minutes of the last one. Returns true when one was scheduled. */
  function kick(reason) {
    if (isNode() || !NET() || !NET().online() || !S()) return false;
    if (kickTimer || running || Date.now() - lastPassAt < PASS_GAP_MS) return false;
    kickTimer = setTimeout(function () { kickTimer = null; pass(reason); }, 1200);
    return true;
  }
  /** Run a pass now (tests and kick). opts: { now, force, budget }. Resolves { reason, requests, records }. */
  function pass(reason, opts) { return enqueue(function () { return runPass(reason, opts); }); }

  /** Check one product with every connector now: reason 'added' | 'picked' | 'manual'; pick { feed, sku } = the
      article the household picked (written as a sure match). done(summary) with
      { productId, shops, promos, best: { sellerId, price, unitLabel, statusLabel } | null, failed: [{ feed, result }],
        blocked: [retailer ids] }. Returns the same summary as a promise. */
  function checkProduct(productId, opts, done) {
    if (typeof opts === 'function') { done = opts; opts = {}; }
    var p = enqueue(function () { return runCheck(productId, opts || {}); });
    p.then(function (s) { if (typeof done === 'function') { try { done(s); } catch (e) { if (root.console) console.error(e); } } });
    return p;
  }

  function allItems(today, now) {
    var out = [];
    feedList().forEach(function (f) {
      if (!f.items || !enabled(f.id)) return;
      var ctx = { feed: f.id, today: today, now: now, cache: function () { return cacheGet('feedCache.' + f.id, {}); } };
      (f.items(ctx) || []).forEach(function (it) { if (it && validity(it, today) !== 'expired') out.push(it); });
    });
    return out;
  }
  function withStatus(it, now) {
    var row = {};
    Object.keys(it).forEach(function (k) { row[k] = it[k]; });
    var rec = { source: it.source || 'official', date: it.observedOn || dayOf(nowMs(it.fetchedAt || now)), checkedAt: it.fetchedAt ? new Date(it.fetchedAt).toISOString() : null,
      validFrom: it.validFrom, validTo: it.validTo, indicative: it.indicative, promo: it.promo, price: it.price, packQty: it.packQty, packUnit: it.packUnit };
    var s = statusFor(rec, now, '');
    row.statusKind = s.kind;
    row.statusLabel = s.label;
    row.upcoming = s.kind === 'upcoming';
    return row;
  }
  /** (integration, from track A1's review) An article's words, normalised once per title and brand rather than on every
      keystroke for the whole cache (the Add Items field asks about 120 ms after each key). */
  var hayMemo = {}, hayCount = 0;
  function hayOf(it) {
    var k = String(it.title || '') + '\u0001' + String(it.brand || '');
    if (has(hayMemo, k)) return hayMemo[k];
    if (hayCount >= 20000) { hayMemo = {}; hayCount = 0; }
    hayCount++;
    return (hayMemo[k] = M().normalise(it.title + ' ' + (it.brand || '')).split(' '));
  }
  /** Articles in the local caches matching what is typed (synchronous; never a request). opts.limit (12). */
  function searchCatalogue(q, opts) {
    opts = opts || {};
    var words = M() ? M().normalise(q).split(' ').filter(Boolean) : [];
    if (!words.length) return [];
    var now = nowMs(opts.now), today = dayOf(now);
    var rows = [];
    allItems(today, now).forEach(function (it) {
      var hay = hayOf(it);
      var starts = 0;
      // every word must be found: the first one missing ends this article (a long pasted text costs no more per keystroke)
      var all = words.every(function (w, i) {
        var last = i === words.length - 1;
        var ok = hay.some(function (h) { return last ? h.indexOf(w) === 0 : (h === w || U.stem(h) === U.stem(w)); });
        if (ok && hay[0] && hay[0].indexOf(w) === 0) starts++;
        return ok;
      });
      if (all) rows.push({ it: it, rank: starts * 2 + (validity(it, today) === 'current' ? 1 : 0) });
    });
    rows.sort(function (a, b) { return b.rank - a.rank || a.it.price - b.it.price; });
    return rows.slice(0, opts.limit || 12).map(function (r) { return withStatus(r.it, now); });
  }
  /** Upcoming offers (validFrom in the future) that surely match these products: [cacheItem + { productId, score }].
      Remembered until the day, the products, a feed cache or the feed switches change (the Plan asks on every render). */
  var upMemo = null;
  function sameRefs(a, b) {
    if (!a || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function copyRows(rows) { return rows.map(function (r) { var o = {}; Object.keys(r).forEach(function (k) { o[k] = r[k]; }); return o; }); }
  function upcomingFor(productIds, opts) {
    var now = nowMs((opts || {}).now), today = dayOf(now), out = [];
    if (!M() || !S()) return out;
    var ids = (productIds || []).map(String);
    var key = today + '|' + ids.join('\u0001'), refs = [S().all('products'), S().meta('feedsOff', null), TS.prices];
    feedList().forEach(function (f) { refs.push(cacheGet('feedCache.' + f.id, null)); });
    if (upMemo && upMemo.key === key && sameRefs(upMemo.refs, refs)) return copyRows(upMemo.rows);
    var items = allItems(today, now).filter(function (it) { return validity(it, today) === 'upcoming'; });
    if (items.length) {
      ids.forEach(function (pid) {
        var p = S().get('products', pid);
        if (!p) return;
        M().candidates(p, null, items, { min: M().AUTO }).forEach(function (c) {
          var row = withStatus(c.item, now);
          row.productId = pid; row.score = c.match.score;
          out.push(row);
        });
      });
    }
    upMemo = { key: key, refs: refs, rows: out };
    return copyRows(out);
  }
  /** The last check of each connector for a product: { [feed]: { at, result, n, note } }. */
  function stateFor(productId) { var s = cacheGet('feedState', {})[productId]; return s ? U.clone(s) : {}; }
  /** Current flyers to open ("View flyer"): [{ retailer, title, validFrom, validTo, url }], dates null when unknown. */
  function flyers(opts) {
    var now = nowMs((opts || {}).now), today = dayOf(now), out = [];
    feedList().forEach(function (f) {
      if (!f.flyers || !enabled(f.id)) return;
      var ctx = { feed: f.id, today: today, now: now, cache: function () { return cacheGet('feedCache.' + f.id, {}); } };
      (f.flyers(ctx) || []).forEach(function (x) {
        if (!x || !x.url) return;
        if (x.validTo && x.validTo < today) return;
        if (x.validFrom && x.validFrom > today) return;
        out.push({ retailer: x.retailer || f.retailer, title: x.title || '', validFrom: x.validFrom || null, validTo: x.validTo || null, url: x.url, kind: x.kind || 'flyer' });
      });
    });
    return out;
  }
  /** Branches published by a retailer ('aziza' | 'mg' | 'carrefour'): [{ id, retailer, name, address, lat, lng, hours,
      source, ref, format? }], from the local cache when fresh enough (Aziza 7 days, MG and Carrefour 30), else read once;
      opts.force reads again when the list is over an hour old. Resolves [] when unavailable. */
  function branchesFrom(source, opts) {
    opts = opts || {};
    var f = feedList().filter(function (x) { return x.id === source || x.retailer === source; }).filter(function (x) { return x.branches; })[0];
    if (!f) return Promise.resolve([]);
    var key = 'feedBranches.' + f.retailer;
    var cached = cacheGet(key, null);
    var now = nowMs(opts.now), age = cached ? now - (cached.fetchedAt || 0) : Infinity;
    if (cached && cached.list && age < (opts.force ? HOUR : (BRANCH_TTL[f.retailer] || 7 * DAY))) return Promise.resolve(U.clone(cached.list));
    return enqueue(function () {
      var op = newOp('branches', { budget: 3, now: now });
      return Promise.resolve(f.branches(makeCtx(f, op))).then(function (r) {
        var list = r && r.list ? r.list : (Array.isArray(r) ? r : null);
        if (list && list.length) {
          var entry = { fetchedAt: now, list: list };
          if (r && r.asOf) entry.asOf = r.asOf;
          cacheSet(key, entry);
          // TS.branches (track B) reads retailer lists from branchCache.<retailer> and keeps a copy it did not write as it
          // is: this one carries the real read time and the list's own date (MG: 2023), never re-dated there
          cacheSet('branchCache.' + f.retailer, U.clone(entry));
          flushCaches();
          return U.clone(list);
        }
        return cached && cached.list ? U.clone(cached.list) : [];
      }, function () { return cached && cached.list ? U.clone(cached.list) : []; });
    }).then(function (v) { return v || []; });
  }
  /** When a branch list was read, and what its source says about its age: { fetchedAt, asOf } or null. */
  function branchInfo(source) { var c = cacheGet('feedBranches.' + source, null); return c ? { fetchedAt: c.fetchedAt || null, asOf: c.asOf || null } : null; }

  TS.pricefeed = {
    register: register, kick: kick, pass: pass, checkProduct: checkProduct, searchCatalogue: searchCatalogue,
    upcomingFor: upcomingFor, stateFor: stateFor, flyers: flyers, branchesFrom: branchesFrom, branchInfo: branchInfo,
    enabled: enabled, setEnabled: setEnabled, ensureSellers: ensureSellers, recordId: recordId, statusFor: statusFor,
    /** Registered connectors: [{ id, retailer, transport, background, blocked }]. */
    feeds: function () { return feedList().map(function (f) { return { id: f.id, retailer: f.retailer, transport: f.transport, background: !!f.background, blocked: !!f.blocked }; }); },
    util: { clean: clean, round3: round3, dayOf: dayOf, validity: validity, variantOf: variantOf },
    STALE_MS: STALE_MS, PASS_MAX_REQUESTS: PASS_MAX_REQUESTS,
    /** Tests: forget the working state (caches stay in the store). */
    _reset: function () { work = {}; dirty = {}; chain = Promise.resolve(); running = 0; lastPassAt = 0; upMemo = null; if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; } }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
