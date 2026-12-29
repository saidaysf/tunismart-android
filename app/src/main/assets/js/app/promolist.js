/* TuniSmart — the shops' promotions read by the price feeds (TS.pricefeed.promotions: Aziza's weekly catalogue, Ben
   Yaghlane's online shop), with what each one means for the household (28/12):
   - on its list (an item still to buy),
   - running low at home (TS.inventory.lowStock: at the reorder level, or a few days of use left),
   - something it buys (bought in the last 6 months, or its promotions watched),
   - or nothing known (the rest, by shop).
   An article is linked to a product only when the matcher is sure (TS.match.AUTO), as the price checks are. No request:
   only the feeds' caches. build() is remembered until the day, the products, the lists, the stock, the purchases, a
   feed cache or the feed switches change, so a screen may ask for it on every render. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;
  function S() { return TS.store; }
  function M() { return TS.match; }
  function PF() { return TS.pricefeed; }

  var BOUGHT_DAYS = 183, MAX_PRODUCTS = 200;
  var ORDER = { list: 0, low: 1, bought: 2 };

  function alive(a) { return (a || []).filter(function (d) { return d && !d.deleted; }); }
  function keysOf(text) {
    var out = {}, mt = M();
    mt.tokens(text).forEach(function (w) { out[w] = 1; var c = mt.concept(w); if (c) out[c] = 1; });
    return Object.keys(out);
  }

  /** The household's products worth looking for, each with why: [{ product, why: 'list'|'low'|'bought', itemId, low }]. */
  function wanted(st, now) {
    var out = [], seen = {}, listId = TS.actions && TS.actions.activeListId ? TS.actions.activeListId() : null;
    alive(st.all('listItems')).forEach(function (it) {
      if (it.done || !it.productId || seen[it.productId] || (listId && it.listId !== listId)) return;
      var p = st.get('products', it.productId);
      if (p) { seen[p.id] = 1; out.push({ product: p, why: 'list', itemId: it.id }); }
    });
    var INV = TS.inventory;
    if (INV && INV.lowStock) {
      var ctx = { now: now, purchases: st.all('purchases'), events: st.all('events'), household: st.household ? st.household() : {}, products: st.all('products'), inventory: st.all('inventory') };
      var lows = [];
      try { lows = INV.lowStock(ctx.products, ctx.inventory, ctx); } catch (e) { lows = []; }
      lows.forEach(function (x) { if (!seen[x.product.id]) { seen[x.product.id] = 1; out.push({ product: x.product, why: 'low', low: { coverageDays: x.coverageDays, estimated: !!x.estimated } }); } });
    }
    var since = U.isoDate(new Date(now.getTime() - BOUGHT_DAYS * 86400000)), recent = {};
    // a purchase is a trip: its lines name the products bought
    alive(st.all('purchases')).forEach(function (pu) {
      if (String(pu.date || '').slice(0, 10) < since) return;
      (Array.isArray(pu.lines) ? pu.lines : []).forEach(function (l) { if (l && l.productId) recent[l.productId] = 1; });
      if (pu.productId) recent[pu.productId] = 1;
    });
    alive(st.all('products')).forEach(function (p) {
      if (seen[p.id] || !(recent[p.id] || p.watchPromos === true)) return;
      seen[p.id] = 1; out.push({ product: p, why: 'bought' });
    });
    return out.slice(0, MAX_PRODUCTS);
  }

  var FEEDS = ['aziza', 'benyaghlane', 'mg'];
  var memo = null, itemsMemo = null, matchCache = {};
  function cacheRefs(st, today) {
    var refs = [today, st.meta('feedsOff', null)];
    FEEDS.forEach(function (f) { refs.push(st.meta('feedCache.' + f, null)); });
    return refs;
  }
  function refsOf(st, today) {
    return cacheRefs(st, today).concat([st.all('products'), st.all('listItems'), st.all('inventory'), st.all('purchases'),
      TS.actions && TS.actions.activeListId ? TS.actions.activeListId() : null]);
  }
  /** The promotions and their word index, read again only when a feed cache, the switches or the day change. */
  function itemsFor(st, now) {
    var refs = cacheRefs(st, U.isoDate(now));
    if (itemsMemo && same(itemsMemo.refs, refs)) return itemsMemo;
    var items = PF().promotions({ now: now.getTime() }), idx = {};
    items.forEach(function (it, i) { keysOf(String(it.title || '') + ' ' + String(it.brand || '')).forEach(function (k) { (idx[k] = idx[k] || []).push(i); }); });
    itemsMemo = { refs: refs, items: items, idx: idx };
    matchCache = {};
    return itemsMemo;
  }
  /** The articles that surely are this product ([{ i, score }]), remembered while the product and the promotions stay the
      same: ticking an item or adding stock does not match anything again. */
  function matchesOf(product, im) {
    var c = matchCache[product.id], mt = M();
    if (c && c.p === product && c.im === im) return c.list;
    var ids = {}, sub = [], pos = [];
    keysOf([product.name].concat(product.aliases || []).join(' ')).forEach(function (k) { (im.idx[k] || []).forEach(function (i) { if (!ids[i]) { ids[i] = 1; sub.push(im.items[i]); pos.push(i); } }); });
    if (product.barcode) im.items.forEach(function (it, i) { if (!ids[i] && it.barcode && String(it.barcode) === String(product.barcode)) { ids[i] = 1; sub.push(it); pos.push(i); } });
    var list = [];
    if (sub.length) {
      var cands;
      try { cands = mt.candidates(product, null, sub, { min: mt.AUTO }); } catch (e) { cands = []; }
      cands.forEach(function (x) { list.push({ i: pos[sub.indexOf(x.item)], score: x.match.score }); });
    }
    matchCache[product.id] = { p: product, im: im, list: list };
    return list;
  }
  function same(a, b) { if (!a || a.length !== b.length) return false; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }

  /** { rows: [{ item (a promotions() row), productId, product (name), why, itemId, low, score }], counts: { list, low, bought,
      all, upcoming }, shops: [{ id, n }] } — rows: the household's first (list, low, bought; the best saving first), then
      the others by shop and by discount. opts.now. */
  function build(opts) {
    var st = S(), mt = M(), pf = PF();
    var empty = { rows: [], counts: { list: 0, low: 0, bought: 0, all: 0, upcoming: 0 }, shops: [] };
    if (!st || !mt || !pf || !pf.promotions) return empty;
    var now = (opts && opts.now) ? new Date(opts.now) : new Date(), today = U.isoDate(now);
    var refs = refsOf(st, today);
    if (memo && same(memo.refs, refs)) return memo.val;
    var im = itemsFor(st, now), items = im.items;
    // each article once: the best reason (list, then low, then bought), then the best score
    var best = {}, all = {};
    wanted(st, now).forEach(function (w) {
      matchesOf(w.product, im).forEach(function (c) {
        var i = c.i, cur = best[i];
        (all[i] = all[i] || []).push(w.product.id); // every product it is, for the product's own line (forProduct)
        if (cur && (ORDER[cur.why] < ORDER[w.why] || (ORDER[cur.why] === ORDER[w.why] && cur.score >= c.score))) return;
        best[i] = { productId: w.product.id, product: w.product.name, why: w.why, itemId: w.itemId || null, low: w.low || null, score: c.score };
      });
    });
    var rows = items.map(function (it, i) {
      var b = best[i] || {};
      return { item: it, productId: b.productId || null, product: b.product || '', why: b.why || null, itemId: b.itemId || null, low: b.low || null, score: b.score || 0, productIds: all[i] || [] };
    });
    function off(r) { var it = r.item, ref = U.num(it.regularPrice || (it.promo && it.promo.refPrice), 0); return ref > it.price ? (ref - it.price) / ref : 0; }
    rows.sort(function (a, b) {
      var wa = a.why ? ORDER[a.why] : 9, wb = b.why ? ORDER[b.why] : 9;
      return wa - wb || (a.item.validity === 'upcoming') - (b.item.validity === 'upcoming') ||
        (a.why ? 0 : String(a.item.retailer).localeCompare(String(b.item.retailer))) || off(b) - off(a) || String(a.item.title).localeCompare(String(b.item.title));
    });
    var counts = { list: 0, low: 0, bought: 0, all: rows.length, upcoming: 0 }, shops = {};
    rows.forEach(function (r) {
      if (r.why) counts[r.why]++;
      if (r.item.validity === 'upcoming') counts.upcoming++;
      var k = String(r.item.retailer || '');
      shops[k] = (shops[k] || 0) + 1;
    });
    var val = { rows: rows, counts: counts, shops: Object.keys(shops).map(function (k) { return { id: k, n: shops[k] }; }) };
    memo = { refs: refs, val: val };
    return val;
  }
  /** Every promotion that is this product (At home's Running low), whichever reason the row is shown under. */
  function forProduct(productId, opts) {
    return build(opts).rows.filter(function (r) { return r.productIds.indexOf(productId) !== -1; });
  }

  /** What to tell the household after a price check: the promotions for its list and for what is running low that it was
      not told about before (told: { keys } as returned last time, or null). → { text, keys, n } or null when nothing is new.
      keys: every such promotion now (shop, article and price), to keep for next time. */
  function announcement(d, told) {
    var rows = (d && d.rows ? d.rows : []).filter(function (r) { return (r.why === 'list' || r.why === 'low') && r.item.validity !== 'upcoming'; });
    var keys = rows.map(function (r) { return r.item.retailer + '|' + r.item.sku + '|' + r.item.price; });
    var old = {};
    ((told && told.keys) || []).forEach(function (k) { old[k] = 1; });
    var fresh = rows.filter(function (r, i) { return !old[keys[i]]; });
    if (!fresh.length) return null;
    var list = fresh.filter(function (r) { return r.why === 'list'; }).length, low = fresh.length - list, parts = [];
    if (list) parts.push(list + ' for your list');
    if (low) parts.push(low + ' for things running low at home');
    return { text: 'New promotion' + (fresh.length === 1 ? '' : 's') + ': ' + parts.join(' · '), keys: keys, n: fresh.length };
  }

  TS.promolist = { build: build, forProduct: forProduct, announcement: announcement, _reset: function () { memo = null; itemsMemo = null; matchCache = {}; } };
  if (typeof module === 'object' && module.exports) module.exports = TS.promolist;
})(typeof globalThis !== 'undefined' ? globalThis : this);
