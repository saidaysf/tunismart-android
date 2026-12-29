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
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // ---------- sites that refuse (C1, C2) ----------
  /** When a site that refused may be asked again, as the app says it: "10:31" (rounded up to the minute), "tomorrow 01:30"
      (a back-off lasts 6 h at most); '' when unknown. */
  function untilText(ms, now) {
    if (!(ms > 0)) return '';
    var d = new Date(Math.ceil(ms / 60000) * 60000), t = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    return dayOf(d.getTime()) === dayOf(nowMs(now)) ? t : 'tomorrow ' + t;
  }
  /** A site's refusal in an answer of ctx.request: { why: 'blocked' | 'slow', until } — its challenge page, a 429 / 503,
      or a request held back while TS.net backs off from the site's group (until: epoch ms, 0 when unknown) — else null. */
  function refusal(r, group) {
    var N = NET();
    if (!r || r.ok || !N) return null;
    var why = N.blockedBy && N.blockedBy(r) ? 'blocked' : r.status === 429 || r.status === 503 ? 'slow' : r.error === 'rate_limited' ? '' : null;
    if (why === null) return null;
    var b = N.backoff ? N.backoff(group) : null;
    return { why: why || (b ? b.why : 'blocked'), until: b ? b.until : 0 };
  }
  /** Its words: "MG’s website refused automated checks — next try after 10:31", "… asked us to slow down until 10:31". */
  function refusalNote(site, ref, now) {
    var t = untilText(ref && ref.until, now);
    if (ref && ref.why === 'slow') return site + ' asked us to slow down' + (t ? ' until ' + t : '');
    return site + ' refused automated checks' + (t ? ' — next try after ' + t : '');
  }
  /** What a lookup's state keeps of it ({ why, until }), for the item sheet and the summary. */
  function refusalExtra(ref) { var x = { why: ref.why }; if (ref.until > 0) x.until = ref.until; return x; }
  /** Why an answer gives no list, in the codes a store list reports (F1): blocked, native-only, offline, busy, error. */
  function failureOf(r, group) {
    if (refusal(r, group)) return 'blocked';
    var e = r && r.error;
    return e === 'native-only' || e === 'offline' ? e : e === 'busy' || e === 'budget' ? 'busy' : 'error';
  }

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
  /** (B4) Can a check read any price? A connector that reads prices (not one whose shop refuses that: Carrefour) switched
      on, its shop not removed. With none, checkProduct asks nothing and says so (summary.off). */
  function anyOn() {
    return feedList().some(function (f) { return !f.blocked && enabled(f.id) && !(f.retailer && S() && sellerRemoved(f.retailer)); });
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
      var rec = recordFor(product, it, feed.id, op);
      // (fix A2) the article the household picked for this product: never removed by recheck()
      if (pick && pick.feed === feed.id && String(pick.sku) === String(it.sku)) rec.picked = true;
      op.records.push(rec);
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
        var last = Date.parse(cur.checkedAt || '') || 0, f = null;
        if (op.now - last >= REFRESH_MIN_MS && (Date.parse(rec.checkedAt) || 0) > last) { // never back in time
          f = { checkedAt: rec.checkedAt };
          if (rec.source !== 'community') f.date = rec.date;
        }
        // (V1) the article the household picked, stored before as an automatic match (same record): marked as picked too,
        // so that recheck() never removes it once the list item is gone
        if (rec.picked && !cur.picked) { f = f || {}; f.picked = true; }
        touched.push(f ? st.patch('prices', rec.id, f, { keepStamp: true }) : cur);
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

  function emptySummary(productId) { return { productId: productId, shops: 0, promos: 0, best: null, card: null, failed: [], blocked: [], refused: [] }; }
  /** The name a summary gives a feed's source: the household's shop, else the sources table's ('Open Prices'). */
  function feedName(f) {
    var id = feeds[f] ? feeds[f].retailer : '', s = id && S() ? S().get('sellers', id) : null;
    var src = !(s && s.name) && TS.sources && TS.sources.get ? TS.sources.get(id || f) : null;
    return (s && s.name) || (src && src.name) || id || f;
  }
  function summaryOf(productId, op, touched) {
    var P = TS.prices, product = S().get('products', productId);
    var cat = product ? product.category : '';
    var mine = touched.filter(function (r) { return r && r.productId === productId; });
    var shops = {}, promos = 0, sure = [], site = [], cards = [];
    mine.forEach(function (r) {
      // prices valid today: current ones, and website prices (kind 'online': indicative, and said so in statusLabel) —
      // never an old price (a community price seen months ago) nor one not active today
      if (validity(r, op.today) !== 'current') return;
      var st = statusFor(r, op.now, cat);
      if (!st.current && st.kind !== 'online') return;
      shops[r.sellerId] = 1;
      var active = !!(r.promo && r.promo.kind && (!P || P.promoActive(r, new Date(op.now), cat)));
      // (B1) a card / minimum-spend price the household has not confirmed ("We qualify": promo.met) is neither a promotion
      // it gets nor a price it pays (the plan uses the regular price): told apart, "with the Aziza card", never the best
      if (active && r.promo.kind === 'conditional' && !r.promo.met) { cards.push({ r: r, st: st }); return; }
      if (st.current && active) promos++;
      (st.current ? sure : site).push({ r: r, st: st });
    });
    // the best among the current prices; a website price only when there is none
    var best = bestOf(sure.length ? sure : site, op, cat), cb = bestOf(cards, op, cat), card = null;
    if (cb) {
      var cp = cards.filter(function (x) { return x.r.sellerId === cb.sellerId && x.r.price === cb.price; })[0].r.promo;
      var cond = cp.loyalty ? 'the ' + cp.loyalty : (P && P.conditionText ? P.conditionText(cp.condition) : cp.condition);
      card = { sellerId: cb.sellerId, price: cb.price, unitLabel: cb.unitLabel, condition: cond || 'a card or minimum spend' };
    }
    var failed = [], blocked = [], refused = [];
    var states = op.states[productId] || {};
    Object.keys(states).forEach(function (f) {
      var s = states[f], fd = feeds[f];
      if (s.result === 'blocked') {
        // a shop whose prices are never read (Carrefour's terms), or a website that refused this check (C1, C2: with the
        // time it may be asked again)
        if (fd && fd.blocked) { if (fd.retailer && blocked.indexOf(fd.retailer) === -1) blocked.push(fd.retailer); }
        else {
          var soon = s.until > op.now;
          refused.push({ feed: f, retailer: fd ? fd.retailer || '' : '', name: feedName(f), why: s.why || 'blocked', until: soon ? s.until : null, next: soon ? untilText(s.until, op.now) : '' });
        }
      } else if (s.result === 'error' || s.result === 'offline' || s.result === 'native-only' || s.result === 'busy') failed.push({ feed: f, result: s.result });
    });
    // shops with no feed that refuse automated reading (Monoprix) — unless the household removed that shop
    (TS.sources ? TS.sources.list() : []).forEach(function (r) { if (r.blocked && !r.feed && !sellerRemoved(r.id) && blocked.indexOf(r.id) === -1) blocked.push(r.id); });
    return { productId: productId, shops: Object.keys(shops).length, promos: promos, best: best, card: card, failed: failed, blocked: blocked, refused: refused };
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
    if (feed.retailer && sellerRemoved(feed.retailer)) { setState(op, pid, feed.id, 'off', 0, 'Shop removed from your shops'); return Promise.resolve(); }
    // a shop whose prices are never read (Carrefour's terms) says so whatever its switch (C3: the switch governs its flyer
    // list and store list); nothing is asked either way
    if (feed.blocked) { setState(op, pid, feed.id, 'blocked', 0, feed.blockedNote || 'This shop refuses automated price reading'); return Promise.resolve(); }
    if (!enabled(feed.id)) { setState(op, pid, feed.id, 'off', 0, 'Turned off on this phone'); return Promise.resolve(); }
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
    if (!product) return Promise.resolve(emptySummary(productId));
    // (B4) no source reads prices (every switch off, or their shops removed): each connector only notes why, nothing is
    // asked, and the summary says that no check ran (summary.off) — the messages then say nothing
    var none = !anyOn();
    var seq = Promise.resolve();
    feedList().forEach(function (feed) { seq = seq.then(function () { return checkFeed(feed, product, op, opts); }); });
    return seq.then(function () { var sum = summaryOf(productId, op, commit(op)); if (none) sum.off = true; return sum; });
  }

  /** Products the quiet pass looks after: items still to buy on the lists, products running low at home (28/12: their
      promotions are said too), and products whose promotions are watched. */
  function targets() {
    var st = S(), seen = {}, out = [];
    st.all('listItems').forEach(function (it) {
      if (it.done || !it.productId || seen[it.productId]) return;
      var p = st.get('products', it.productId);
      if (p) { seen[p.id] = 1; out.push(p); }
    });
    lowAtHome().forEach(function (p) { if (!seen[p.id]) { seen[p.id] = 1; out.push(p); } });
    st.all('products').forEach(function (p) { if (p.watchPromos === true && !seen[p.id]) { seen[p.id] = 1; out.push(p); } });
    return out;
  }
  /** Products whose stock at home is low (TS.inventory.lowStock: at the reorder level, or a few days of use left). */
  function lowAtHome() {
    var st = S(), INV = TS.inventory;
    if (!INV || !INV.lowStock) return [];
    var ctx = { now: new Date(), purchases: st.all('purchases'), events: st.all('events'), household: st.household ? st.household() : {}, products: st.all('products'), inventory: st.all('inventory') };
    try { return INV.lowStock(ctx.products, ctx.inventory, ctx).map(function (x) { return x.product; }); } catch (e) { return []; }
  }
  function stale(productId, feed, op, ctx) {
    var s = stateOf(productId, feed.id);
    if (!s || op.force) return true;
    if (feed.version && s.v !== feed.version(ctx)) return true; // a new catalogue since the last check
    return op.now - (Date.parse(s.at) || 0) >= STALE_MS;
  }

  // ---------- (fix A2) earlier automatic matches checked again ----------
  /** Sources a connector writes on its own (the price form never offers them). */
  var AUTO_SOURCES = { official: 1, online: 1, community: 1 };
  /** A stored record as the article it was written for, with the shop's shelf (food, category) of that article when it
      is still among the cached ones (`art`). */
  function articleOf(r, art) {
    art = art || {};
    var a = { title: r.title || art.title || '', brand: r.brand || art.brand || '', barcode: r.barcode || art.barcode || null };
    if (typeof art.food === 'boolean') a.food = art.food;
    if (art.category) a.category = art.category;
    if (r.packQty > 0 && r.packUnit && r.packUnit !== 'pack') { a.packQty = r.packQty; a.packUnit = r.packUnit; }
    else if (art.packQty > 0 && art.packUnit) { a.packQty = art.packQty; a.packUnit = art.packUnit; }
    return a;
  }
  /** Records a connector wrote on its own for an article the matcher, as it is now, is no longer sure is the product (an
      earlier version took "Huile cheveux …" for the household's "Huile"): removed with the store's normal delete, which
      syncs as a deletion — once per matcher version and per day, at the start of a pass. Never a record the household
      entered or edited, nor one it picked (rec.picked, or the article a list item was picked from), nor one whose article
      cannot be read again (no title, not among the cached articles). The household's limits are set aside
      (TS.match.sure): only what the article is counts. An Open Prices record (found by barcode) goes with the record
      whose barcode it was found by, unless the product keeps that barcode. The products concerned are checked again in
      the pass. Returns the number of records removed. */
  function recheck(op) {
    var st = S(), mt = M();
    if (!st || !mt || !mt.sure) return 0;
    var mark = { v: String(mt.VERSION || 1), day: op.today }, last = cacheGet('feedRecheck', null);
    if (last && last.v === mark.v && last.day === mark.day) return 0;
    cacheSet('feedRecheck', mark);
    var picks = {}, articles = {}, byProduct = {}, gone = [];
    st.all('listItems').forEach(function (it) {
      var pf = it.pickedFrom;
      if (it.productId && pf && pf.feed && pf.sku !== null && pf.sku !== undefined && pf.sku !== '') picks[it.productId + '|' + pf.feed + '|' + pf.sku] = 1;
    });
    allItems(op.today, op.now).forEach(function (it) { if (it.feed) articles[it.feed + '|' + it.sku] = it; });
    st.all('prices').forEach(function (r) { (byProduct[r.productId] = byProduct[r.productId] || []).push(r); });
    Object.keys(byProduct).forEach(function (pid) {
      var product = st.get('products', pid);
      if (!product) return;
      var kept = {}, wrong = {}, sure = {}, community = [];
      if (product.barcode) kept[String(product.barcode)] = 1;
      byProduct[pid].forEach(function (r) {
        var key = r.feed + '|' + r.sku, art = articles[key];
        // a price saved from a web page (feed 'page') was matched and confirmed by the household: never re-checked here
        var auto = !!r.feed && r.feed !== 'page' && AUTO_SOURCES[r.source] === 1 && !r.editedAt && !r.picked && !picks[pid + '|' + key];
        if (auto && r.source === 'community') { community.push(r); return; }
        if (auto && (art || r.title)) {
          if (!has(sure, key)) sure[key] = mt.sure(product, articleOf(r, art));
          if (!sure[key]) { if (r.barcode) wrong[String(r.barcode)] = 1; gone.push(r); return; }
        }
        if (r.barcode) kept[String(r.barcode)] = 1;
      });
      community.forEach(function (r) { var c = String(r.barcode || ''); if (c && wrong[c] && !kept[c]) gone.push(r); });
    });
    if (!gone.length) return 0;
    var states = U.clone(cacheGet('feedState', {})), cleared = false;
    gone.forEach(function (r) {
      st.remove('prices', r.id);
      if (states[r.productId] && states[r.productId][r.feed]) { delete states[r.productId][r.feed]; cleared = true; }
    });
    if (cleared) cacheSet('feedState', states);
    return gone.length;
  }

  function runPass(reason, opts) {
    opts = opts || {};
    var op = newOp(reason || 'start', { now: opts.now, budget: opts.budget || PASS_MAX_REQUESTS, background: true, force: opts.force });
    lastPassAt = op.now;
    // (fix A2) automatic matches of an earlier matcher checked again (once per matcher version and per day)
    try { op.rechecked = recheck(op); } catch (e) { if (root.console && console.warn) console.warn('TuniSmart: re-check failed', e); }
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
    kickTimer = setTimeout(function () { kickTimer = null; pass(reason).then(passDone); }, 1200);
    return true;
  }
  /** (28/12) Called after each quiet pass with its result (the Promotions screen says what is new). */
  var passListeners = [];
  function onPass(fn) { if (typeof fn === 'function') passListeners.push(fn); }
  function passDone(r) { passListeners.forEach(function (fn) { try { fn(r); } catch (e) { if (root.console && console.warn) console.warn('TuniSmart: after a price pass', e); } }); }
  /** Run a pass now (tests and kick). opts: { now, force, budget }. Resolves { reason, requests, records }. */
  function pass(reason, opts) { return enqueue(function () { return runPass(reason, opts); }); }

  /** Check one product with every connector now: reason 'added' | 'picked' | 'manual'; pick { feed, sku } = the
      article the household picked (written as a sure match). done(summary) with
      { productId, shops, promos, best: { sellerId, price, unitLabel, statusLabel } | null,
        card: { sellerId, price, unitLabel, condition: 'the Aziza card' } | null (a card price not confirmed: never best),
        failed: [{ feed, result }], blocked: [retailer ids whose prices are never read],
        refused: [{ feed, retailer, name, why: 'blocked' | 'slow', until, next: '10:31' }] (a site that refused this check),
        off?: true (no source reads prices — every switch off, or their shops removed: nothing was asked) }. Returns
      the same summary as a promise. */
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
  /** (28/12) Every promotion the feeds have read and that is not over: the shops' catalogue offers and online promotions,
      current first, then those that have not started (validity 'upcoming'): [cacheItem + { statusKind, statusLabel, upcoming,
      validity }]. An article that is a price only (no promotion), or one never written automatically (noAuto), is left out. */
  function promotions(opts) {
    var now = nowMs((opts || {}).now), today = dayOf(now);
    return allItems(today, now).filter(function (it) {
      return it && !it.noAuto && it.price > 0 && ((it.promo && it.promo.kind) || it.regularPrice > it.price);
    }).map(function (it) { var row = withStatus(it, now); row.validity = validity(it, today); return row; })
      .sort(function (a, b) { return (a.validity === 'upcoming' ? 1 : 0) - (b.validity === 'upcoming' ? 1 : 0); });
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
      opts.force reads again when the list is over an hour old. Resolves [] for a retailer without a list, or for a list read
      but empty (F1: "no usable branch"); { error } when it could not be read and no copy is kept: 'off' (switched off in
      Settings › Online prices — F2: nothing is asked then), 'blocked', 'native-only', 'offline', 'busy' or 'error'. */
  function branchesFrom(source, opts) {
    opts = opts || {};
    var f = feedList().filter(function (x) { return x.id === source || x.retailer === source; }).filter(function (x) { return x.branches; })[0];
    if (!f) return Promise.resolve([]);
    var key = 'feedBranches.' + f.retailer;
    var cached = cacheGet(key, null);
    var now = nowMs(opts.now), age = cached ? now - (cached.fetchedAt || 0) : Infinity;
    if (cached && cached.list && age < (opts.force ? HOUR : (BRANCH_TTL[f.retailer] || 7 * DAY))) return Promise.resolve(U.clone(cached.list));
    if (!enabled(f.id)) return Promise.resolve({ error: 'off' });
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
        if (cached && cached.list) return U.clone(cached.list);
        return list ? [] : { error: (r && r.error) || 'error' };
      }, function () { return cached && cached.list ? U.clone(cached.list) : { error: 'error' }; });
    }).then(function (v) { return v || { error: 'error' }; });
  }
  /** When a branch list was read, and what its source says about its age: { fetchedAt, asOf } or null. */
  function branchInfo(source) { var c = cacheGet('feedBranches.' + source, null); return c ? { fetchedAt: c.fetchedAt || null, asOf: c.asOf || null } : null; }

  TS.pricefeed = {
    register: register, kick: kick, pass: pass, checkProduct: checkProduct, searchCatalogue: searchCatalogue, promotions: promotions, onPass: onPass,
    upcomingFor: upcomingFor, stateFor: stateFor, flyers: flyers, branchesFrom: branchesFrom, branchInfo: branchInfo,
    enabled: enabled, setEnabled: setEnabled, anyOn: anyOn, ensureSellers: ensureSellers, recordId: recordId, statusFor: statusFor,
    /** Registered connectors: [{ id, retailer, transport, background, blocked }]. */
    feeds: function () { return feedList().map(function (f) { return { id: f.id, retailer: f.retailer, transport: f.transport, background: !!f.background, blocked: !!f.blocked }; }); },
    util: { clean: clean, round3: round3, dayOf: dayOf, validity: validity, variantOf: variantOf,
      untilText: untilText, refusal: refusal, refusalNote: refusalNote, refusalExtra: refusalExtra, failureOf: failureOf },
    STALE_MS: STALE_MS, PASS_MAX_REQUESTS: PASS_MAX_REQUESTS,
    /** (fix A2) The re-check of earlier automatic matches that starts each pass, alone (once per matcher version and
        day): opts { now }. Resolves the number of records removed. */
    recheck: function (opts) { return enqueue(function () { var n = recheck(newOp('recheck', opts || {})); flushCaches(); return n; }); },
    /** Tests: forget the working state (caches stay in the store). */
    _reset: function () { work = {}; dirty = {}; chain = Promise.resolve(); running = 0; lastPassAt = 0; upMemo = null; if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; } }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
