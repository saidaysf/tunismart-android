/* TuniSmart — prices saved from shop websites ("browse and tap Save").
   The person opens a shop's website in the app's own shop browser (track N, BrowseActivity) and taps Save on a product
   page; js/browse/extract.js reads that page, and only that page. Back in the app, the saves are taken from the phone app,
   checked again here (never trusted), kept on this phone until reviewed, matched to the household's products and shown for
   review; nothing is saved before the person confirms. A price saved this way is a website price: source 'online', feed
   'page', indicative, never official, never current (A.addPagePrice). No DOM at load time: loadable in Node. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};

  var SITES = [
    { id: 'monoprix', name: 'Monoprix', url: 'https://www.monoprix.tn/', chain: 'monoprix' },
    { id: 'carrefour', name: 'Carrefour', url: 'https://www.carrefour.tn/', chain: 'carrefour' },
    { id: 'geant', name: 'Géant Drive', url: 'https://www.geantdrive.tn/', chain: 'geant' },
    { id: 'mg', name: 'MG', url: 'https://mg.tn/', chain: 'mg' },
    { id: 'aziza', name: 'Aziza', url: 'https://www.aziza.tn/', chain: 'aziza' },
    { id: 'benyaghlane', name: 'Ben Yaghlane', url: 'https://benyaghlane.tn/', chain: 'benyaghlane' }
  ];
  /** The address the person types ("Another website…"). */
  var OTHER = { id: 'other', name: 'Another website…' };
  /** Shop websites of the chains the app knows, by domain (a subdomain counts too). */
  var HOST_CHAINS = [['monoprix.tn', 'monoprix'], ['monoprix.com.tn', 'monoprix'], ['carrefour.tn', 'carrefour'], ['geantdrive.tn', 'geant'], ['geant.tn', 'geant'],
    ['mg.tn', 'mg'], ['aziza.tn', 'aziza'], ['benyaghlane.tn', 'benyaghlane'], ['ben-yaghlane.com', 'benyaghlane'], ['benyaghlane.com', 'benyaghlane'], ['benyaghlene.com', 'benyaghlane'], ['benyaghlene.tn', 'benyaghlane']];
  var METHODS = { jsonld: 1, microdata: 1, meta: 1, platform: 1, text: 1, photo: 1 };
  var CHAINS = { monoprix: 1, carrefour: 1, geant: 1, mg: 1, aziza: 1, benyaghlane: 1 };
  var emptyPictures = 0; // pictures read by the last take() in which no price was found
  var MAX_SAVES = 30, MAX_ITEMS = 60, MAX_PENDING_SAVES = 60, MAX_PENDING_ITEMS = 600, MAX_ALTERNATIVES = 5;
  var CTX_KEY = 'tunismart_webprices_ctx', PENDING_KEY = 'tunismart_webprices_pending', CTX_TTL_MS = 6 * 3600 * 1000;

  function U() { return TS.util; }
  function S() { return TS.store; }
  function M() { return TS.match; }
  function native() { return root.TuniSmartNative || null; }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function round3(x) { return Math.round(x * 1000) / 1000; }

  // ---------- checking what comes back from the browser (never trusted) ----------
  /** Text from the page: a string (or a number), control and direction characters out, spaces collapsed, at most max. */
  function text(x, max) {
    if (typeof x === 'number' && isFinite(x)) x = String(x);
    if (typeof x !== 'string') return '';
    var s = x.slice(0, 2000).replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (s.length > max) s = s.slice(0, max).replace(/[\ud800-\udbff]$/, '').trim();
    return s;
  }
  function hostOf(u) {
    var m = /^https:\/\/([^\/?#]+)/i.exec(String(u || ''));
    if (!m || m[1].indexOf('@') !== -1) return '';
    var h = m[1].replace(/:\d*$/, '').replace(/\.$/, '').toLowerCase();
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) && h.length <= 253 ? h : '';
  }
  /** An https address without credentials, spaces or fragment, at most `max` characters; otherwise ''. */
  function httpsUrl(u, max) {
    if (typeof u !== 'string') return '';
    var s = u.trim().replace(/#.*$/, '');
    if (!/^https:\/\//i.test(s) || /[\s"'<>\\\u0000-\u001f\u007f]/.test(s) || !hostOf(s) || s.length > (max || 300)) return '';
    return s;
  }
  /** A price: a finite number (or a plain numeric text) above 0 and below 100000, to 3 decimals; otherwise null. */
  function price(x) {
    var n = typeof x === 'number' ? x : typeof x === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(x) ? Number(x) : NaN;
    return isFinite(n) && n > 0 && n < 100000 ? round3(n) : null;
  }
  function cleanItem(it) {
    if (!it || typeof it !== 'object') return null;
    var name = text(it.name, 160), p = price(it.price);
    if (!name || p === null) return null;
    var cur = text(it.currency, 10).toUpperCase();
    if (cur && cur !== 'TND' && cur !== 'DT') return null; // a price in another currency is never kept
    var old = price(it.oldPrice);
    var gtin = text(it.gtin, 20).replace(/\D/g, '');
    return {
      name: name, price: p, currency: 'TND', oldPrice: old !== null && old > p ? old : null, size: text(it.size, 40), brand: text(it.brand, 80),
      gtin: /^\d{8,14}$/.test(gtin) ? gtin : '', sku: text(it.sku, 80), image: httpsUrl(it.image), url: httpsUrl(it.url),
      method: typeof it.method === 'string' && own(METHODS, it.method) ? it.method : 'text',
      // (29/12) a flyer's line: sold by weight, and its condition ("avec la carte", "2ème à -50%")
      loose: it.loose === true, note: text(it.note, 120)
    };
  }
  function dayOf(x) { return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null; }
  /** (29/12) A flyer page read from its picture (TS.receipt.parseFlyer) → { items (method 'photo'), validFrom, validTo, chain }. */
  function fromFlyer(fl) {
    var out = { items: [], validFrom: null, validTo: null, chain: null };
    if (!fl || typeof fl !== 'object') return out;
    (Array.isArray(fl.items) ? fl.items : []).forEach(function (x) {
      if (!x || typeof x !== 'object' || out.items.length >= MAX_ITEMS) return;
      var it = cleanItem({ name: x.name, price: x.price, oldPrice: x.oldPrice, size: x.loose === true ? 'per kg' : x.size, method: 'photo', loose: x.loose === true, note: x.condition || '' });
      if (it) out.items.push(it);
    });
    out.validFrom = dayOf(fl.validFrom); out.validTo = dayOf(fl.validTo);
    if (out.validFrom && out.validTo && out.validTo < out.validFrom) out.validFrom = out.validTo = null;
    var ch = fl.shop && typeof fl.shop.chain === 'string' ? fl.shop.chain : null;
    out.chain = ch && own(CHAINS, ch) ? ch : null;
    return out;
  }
  /** The text the phone read on a page's picture (the shop browser's Save on a page with no price data) → fromFlyer. */
  function readPicture(pic, now) {
    var R = TS.receipt, fl = null;
    if (R && typeof R.parseFlyer === 'function' && pic && typeof pic === 'object') {
      try { fl = R.parseFlyer(pic, { today: U().isoDate(new Date(now || Date.now())) }); } catch (e) { fl = null; }
    }
    return fromFlyer(fl);
  }
  /** One save as kept here: { savedAt, pageUrl, pageTitle, host, listing, items } or null (nothing usable in it). */
  function cleanSave(s) {
    if (!s || typeof s !== 'object') return null;
    // (29/12) a page read from its picture: its lines become the promotions to review
    if (s.picture && typeof s.picture === 'object' && !(s.result && typeof s.result === 'object')) {
      var fp = readPicture(s.picture);
      if (!fp.items.length) { emptyPictures++; return null; }
      var pAt = typeof s.savedAt === 'string' && s.savedAt.length <= 40 ? Date.parse(s.savedAt) : NaN, pUrl = httpsUrl(s.pageUrl);
      return { savedAt: isFinite(pAt) ? new Date(pAt).toISOString() : new Date().toISOString(), pageUrl: pUrl, pageTitle: text(s.pageTitle, 300),
        host: hostOf(pUrl), listing: true, items: fp.items, picture: true, validFrom: fp.validFrom, validTo: fp.validTo, chain: fp.chain };
    }
    var r = s.result && typeof s.result === 'object' ? s.result : {};
    var list = Array.isArray(r.items) ? r.items : [], items = [];
    for (var i = 0; i < list.length && items.length < MAX_ITEMS; i++) { var it = cleanItem(list[i]); if (it) items.push(it); }
    if (!items.length) return null;
    var at = typeof s.savedAt === 'string' && s.savedAt.length <= 40 ? Date.parse(s.savedAt) : NaN;
    var pageUrl = httpsUrl(s.pageUrl) || httpsUrl(r.url);
    var host = hostOf(pageUrl) || hostOf(items[0].url) || (/^[a-z0-9.-]+$/.test(text(r.host, 253).toLowerCase()) ? text(r.host, 253).toLowerCase() : '');
    return {
      savedAt: isFinite(at) ? new Date(at).toISOString() : new Date().toISOString(), pageUrl: pageUrl,
      pageTitle: text(s.pageTitle, 300) || text(r.title, 300), host: host, listing: r.listing === true, items: items
    };
  }
  /** Saves from any source (the phone app's JSON text, or a list): checked, at most 30, the latest kept. */
  function cleanSaves(raw) {
    var list = raw;
    if (typeof raw === 'string') { try { list = raw.length <= 4000000 ? JSON.parse(raw) : []; } catch (e) { list = []; } }
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = Math.max(0, list.length - MAX_SAVES); i < list.length; i++) { var s = cleanSave(list[i]); if (s) out.push(s); }
    return out;
  }

  // ---------- this phone's storage (the context of the trip to the browser, saves waiting for review) ----------
  var mem = {};
  function lsGet(key) {
    try { var v = root.localStorage ? root.localStorage.getItem(key) : null; if (v !== null && v !== undefined) return JSON.parse(v); } catch (e) { /* unreadable */ }
    return own(mem, key) ? mem[key] : null;
  }
  function lsSet(key, val) {
    mem[key] = val;
    try { if (root.localStorage) { if (val === null) root.localStorage.removeItem(key); else root.localStorage.setItem(key, JSON.stringify(val)); } } catch (e) { /* kept in memory */ }
  }
  /** Where the browser was opened from ({ productId, site, at }), while it is recent; null otherwise. */
  function context(now) {
    var c = lsGet(CTX_KEY);
    if (!c || typeof c !== 'object' || !(Number(c.at) > 0) || (now || Date.now()) - Number(c.at) > CTX_TTL_MS) return null;
    return { productId: typeof c.productId === 'string' ? c.productId : null, site: typeof c.site === 'string' ? c.site : '', at: Number(c.at), validFrom: dayOf(c.validFrom), validTo: dayOf(c.validTo) };
  }
  function pending() { return cleanStored(lsGet(PENDING_KEY)); }
  function cleanStored(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var c = cleanSave({ savedAt: s.savedAt, pageUrl: s.pageUrl, pageTitle: s.pageTitle, result: { items: s.items, listing: s.listing, host: s.host } });
      if (!c) return;
      c.ctx = ctxOf(s.ctx);
      if (s.picture === true) { c.picture = true; c.validFrom = dayOf(s.validFrom); c.validTo = dayOf(s.validTo); c.chain = typeof s.chain === 'string' && own(CHAINS, s.chain) ? s.chain : null; }
      out.push(c);
    });
    return out;
  }
  /** The context a save was made in: the product the browser was opened from, the site, the flyer's dates; null if none. */
  function ctxOf(c) {
    if (!c || typeof c !== 'object') return null;
    var pid = typeof c.productId === 'string' && c.productId ? c.productId : null, site = typeof c.site === 'string' ? text(c.site, 40) : '';
    if (!pid && !site) return null;
    return { productId: pid, site: site, validFrom: dayOf(c.validFrom), validTo: dayOf(c.validTo) };
  }
  function count(saves) { return (saves || []).reduce(function (n, s) { return n + s.items.length; }, 0); }
  /** Adds saves to those waiting for review (the same save once); the oldest go beyond 60 saves or 600 prices. */
  function addPending(saves) {
    var cur = pending(), seen = {};
    cur.forEach(function (s) { seen[s.savedAt + '|' + s.pageUrl + '|' + s.items.length] = 1; });
    (saves || []).forEach(function (s) { var k = s.savedAt + '|' + s.pageUrl + '|' + s.items.length; if (!seen[k]) { seen[k] = 1; cur.push(s); } });
    while (cur.length > MAX_PENDING_SAVES || (cur.length > 1 && count(cur) > MAX_PENDING_ITEMS)) cur.shift();
    lsSet(PENDING_KEY, cur);
    return cur;
  }
  function setPending(saves) { lsSet(PENDING_KEY, saves && saves.length ? saves : null); }

  // ---------- opening the browser ----------
  function available() { return !!(TS.bridge && TS.bridge.has && TS.bridge.has('openShopBrowser') && TS.bridge.has('takeBrowseSaves')); }
  /** An address typed by the person: https only ("www.shop.tn" gets https://). { url } or { error }. */
  function address(typed) {
    var s = String(typed || '').trim();
    if (!s) return { error: 'Type the website’s address' };
    if (/^http:\/\//i.test(s)) return { error: 'Only secure (https) websites open in the app' };
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
    var u = httpsUrl(s, 2000);
    return u ? { url: u } : { error: 'This is not a website address' };
  }
  /** Opens `url` in the app's shop browser; ctx ({ productId, site, title }) is kept on this phone for the way back.
      Returns the phone app's answer: 'opened', 'bad_url', 'not_app_page', 'error' — or 'unavailable'. */
  function open(url, ctx) {
    ctx = ctx || {};
    var u = httpsUrl(url, 2000);
    if (!u) return 'bad_url';
    if (!available()) return 'unavailable';
    var site = siteOf(u);
    var title = text(ctx.title, 80) || (site ? site.name : hostOf(u));
    lsSet(CTX_KEY, { productId: typeof ctx.productId === 'string' && ctx.productId ? ctx.productId : null, site: text(ctx.site, 40) || (site ? site.id : ''), at: Date.now(),
      validFrom: dayOf(ctx.validFrom), validTo: dayOf(ctx.validTo) });
    var answer;
    try { answer = String(native().openShopBrowser(u, title)); } catch (e) { answer = 'error'; }
    if (answer !== 'opened') lsSet(CTX_KEY, null);
    return answer;
  }
  /** The saves made in the browser since the last call (the phone app forgets them), checked; [] without the app.
      Each carries the context it was saved in. */
  function take(now) {
    if (!available()) return [];
    var raw = '[]';
    try { raw = native().takeBrowseSaves(); } catch (e) { raw = '[]'; }
    emptyPictures = 0;
    var saves = cleanSaves(typeof raw === 'string' ? raw : '[]'), ctx = context(now);
    saves.forEach(function (s) { s.ctx = ctx && Date.parse(s.savedAt) >= ctx.at - 60000 ? ctxOf(ctx) : null; });
    return saves;
  }

  // ---------- shops ----------
  function bare(host) { return String(host || '').toLowerCase().replace(/^www\./, ''); }
  function siteOf(url) {
    var h = bare(hostOf(url));
    return SITES.filter(function (s) { return bare(hostOf(s.url)) === h; })[0] || null;
  }
  /** The shop's name from its website's address: "ben-yaghlane.com" → "Ben Yaghlane", "shop.example.com.tn" → "Example". */
  function siteLabel(host) {
    var parts = bare(host).split('.').filter(Boolean);
    if (!parts.length) return '';
    var i = parts.length - 2;
    if (i >= 1 && /^(com|net|org|gov|edu|co|info|biz)$/.test(parts[i])) i--;
    var name = parts[Math.max(0, i)] || parts[0];
    return name.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }).trim();
  }
  /** The chain ('monoprix', 'carrefour', 'geant', 'mg', 'aziza', 'benyaghlane') a website belongs to, or null. */
  function chainOfHost(host) {
    var h = bare(String(host || '').replace(/^https?:\/\//i, '').replace(/[\/?#:].*$/, ''));
    if (!h) return null;
    for (var i = 0; i < HOST_CHAINS.length; i++) {
      var d = HOST_CHAINS[i][0];
      if (h === d || h.slice(-(d.length + 1)) === '.' + d) return HOST_CHAINS[i][1];
    }
    var B = TS.branches;
    return B && B.chainOf ? B.chainOf(siteLabel(h)) || null : null;
  }
  function chainName(chain) {
    var B = TS.branches, n = B && B.chainName ? B.chainName(chain) : '';
    if (n) return n;
    var site = SITES.filter(function (s) { return s.chain === chain; })[0];
    return site ? site.name : '';
  }
  /** The household's shop for a website: the chain's shop (branches.js rules), or one named like the website; otherwise
      the shop to create ({ name, type, chain }). { sellerId, newShop, label } */
  function shopFor(host) {
    var chain = chainOfHost(host), B = TS.branches, label = chain ? chainName(chain) || siteLabel(host) : siteLabel(host) || bare(host);
    if (chain) {
      var cs = B && B.chainSeller ? B.chainSeller(chain) : null;
      if (cs) return { sellerId: cs.id, newShop: null, label: cs.name, chain: chain };
      return { sellerId: null, newShop: { name: label, type: 'supermarket', chain: chain }, label: label, chain: chain };
    }
    var k = U().key(label);
    if (!k) return { sellerId: null, newShop: null, label: '', chain: null };
    var same = S().all('sellers').filter(function (s) { return U().key(s.name) === k; })[0];
    if (same) return { sellerId: same.id, newShop: null, label: same.name, chain: null };
    return { sellerId: null, newShop: { name: label, type: 'online', chain: null }, label: label, chain: null };
  }
  /** (29/12) The shop of a save: the website's chain; else the chain named on a flyer's picture; else the site the browser
      was opened for (a flyer on Publitas is Carrefour's); else the website as a shop of its own. */
  function shopOfSave(s) {
    if (chainOfHost(s.host)) return shopFor(s.host);
    var site = s.ctx && s.ctx.site ? SITES.filter(function (x) { return x.id === s.ctx.site; })[0] : null;
    var ch = s.chain || (site ? site.chain : null);
    if (!ch) return shopFor(s.host);
    var B = TS.branches, cs = B && B.chainSeller ? B.chainSeller(ch) : null, label = chainName(ch) || ch;
    return cs ? { sellerId: cs.id, newShop: null, label: cs.name, chain: ch } : { sellerId: null, newShop: { name: label, type: 'supermarket', chain: ch }, label: label, chain: ch };
  }
  /** Creates the shop of a website (A.addSeller, or the chain's own shop as branches.js would: its id, a supermarket). */
  function createShop(ns) {
    var st = S(), CAT = TS.catalog;
    if (ns.chain) {
      var existing = TS.branches && TS.branches.chainSeller ? TS.branches.chainSeller(ns.chain) : null;
      if (existing) return { seller: existing, created: false };
      var raw = st.raw('sellers', ns.chain);
      if (!raw) {
        var def = CAT && CAT.DEFAULT_SELLERS ? CAT.DEFAULT_SELLERS.filter(function (d) { return d.id === ns.chain; })[0] : null;
        var doc = { id: ns.chain, name: def ? def.name : ns.name, type: def ? def.type : 'supermarket', zone: '', distanceKm: null, pluxee: def ? !!def.pluxee : false, deliveryFee: null, createdAt: Date.now() };
        return { seller: st.put('sellers', doc), created: true };
      }
    }
    var before = st.all('sellers').length, s = TS.actions.addSeller({ name: ns.name, type: ns.type || 'online' });
    return { seller: s, created: st.all('sellers').length > before };
  }

  // ---------- review rows ----------
  /** The product as an article is matched to it (as TS.match.sure): what it is, not what the household buys. */
  function identity(p) {
    var pref = p.pref || {}, out = {};
    ['id', 'name', 'aliases', 'category', 'barcode', 'brand', 'packQty', 'packUnit'].forEach(function (k) { if (p[k] !== undefined) out[k] = p[k]; });
    out.pref = { preferredBrand: pref.preferredBrand || '', acceptedBrands: pref.acceptedBrands || [] };
    return out;
  }
  function parsedSize(t) {
    var s = String(t || '').trim();
    var m = /^(?:per|par|le|au|\/)\s*(kg|l|litre|liter)$/i.exec(s);
    if (m) return { loose: true, packQty: 1, packUnit: /^k/i.test(m[1]) ? 'kg' : 'l' };
    var p = M() && s ? M().parseSize(s) : null;
    if (!p || !(p.packQty > 0) || !p.packUnit) return null;
    var unit = TS.units ? TS.units.canon(p.packUnit) || p.packUnit : p.packUnit;
    return { loose: false, packQty: p.packQty, packUnit: unit, packUses: p.uses ? p.uses.qty : null, useKind: p.uses ? p.uses.kind : null };
  }
  /** A pack in words, as the review shows it and parsedSize reads it back: "450 g", "1.5 L", "6 pcs", "per kg". */
  function sizeText(pk) {
    if (!pk) return '';
    if (pk.loose) return pk.packUnit === 'l' ? 'per L' : 'per kg';
    var q = String(U().round(pk.packQty, 3));
    switch (pk.packUnit) {
      case 'unit': return q + ' pcs';
      case 'pack': return q + (Number(pk.packQty) === 1 ? ' pack' : ' packs');
      case 'l': return q + ' L';
      case 'use': return q + ' uses';
      case 'wash': return q + ' washes';
      default: return q + ' ' + pk.packUnit;
    }
  }
  /** The pack of a row: the size on the page (or in the name), else the product's usual pack, else 1 pack. */
  function packOf(item, product) {
    var pk = parsedSize(item.size) || parsedSize(item.name);
    if (pk) return { pack: pk, known: true };
    if (product && product.packQty > 0 && product.packUnit) return { pack: { loose: false, packQty: Number(product.packQty), packUnit: product.packUnit, packUses: null, useKind: null }, known: false };
    return { pack: { loose: false, packQty: 1, packUnit: 'pack', packUses: null, useKind: null }, known: false };
  }
  /** The rows to review for `saves`: each price with its best product match (and up to 5 others), its shop and pack.
      Ticked: a sure match (on a page of several products, only the best row of that product), the product the browser
      was opened from when a single price was saved, or a possible match saved alone. Unmatched rows start unticked. */
  function rows(saves) {
    saves = saves || [];
    var st = S(), mt = M(), products = st.all('products').filter(function (p) { return p && p.name; });
    var arts = [], out = [], total = count(saves);
    saves.forEach(function (s, si) {
      var shop = shopOfSave(s), from = s.validFrom || (s.ctx && s.ctx.validFrom) || null, to = s.validTo || (s.ctx && s.ctx.validTo) || null;
      s.items.forEach(function (it, ii) {
        var a = { title: it.name, name: it.name, brand: it.brand, sizeText: it.size, barcode: it.gtin || null, _i: arts.length };
        arts.push(a);
        out.push({ key: 's' + si + '_' + ii, save: si, item: ii, name: it.name, price: it.price, oldPrice: it.oldPrice, size: it.size, brand: it.brand,
          url: it.url || s.pageUrl, pageUrl: s.pageUrl, host: bare(s.host), method: it.method, listing: s.listing || s.items.length > 1,
          sellerId: shop.sellerId, newShop: shop.newShop, shopLabel: shop.label, productId: null, score: 0, sure: false, alternatives: [], tick: false, why: 'none', ctx: s.ctx || null,
          picture: !!s.picture, loose: !!it.loose, note: it.note || '', validFrom: from, validTo: to });
      });
    });
    var best = {};
    if (mt && mt.candidates && arts.length) {
      var POSSIBLE = mt.POSSIBLE || 0.5, AUTO = mt.AUTO || 0.8;
      products.forEach(function (p) {
        var cands;
        try { cands = mt.candidates(identity(p), null, arts, { min: POSSIBLE }); } catch (e) { cands = []; }
        cands.forEach(function (c) { (best[c.item._i] = best[c.item._i] || []).push({ id: p.id, score: c.match.score }); });
      });
      Object.keys(best).forEach(function (i) {
        var l = best[i].sort(function (a, b) { return b.score - a.score; }), r = out[Number(i)];
        r.productId = l[0].id; r.score = l[0].score; r.sure = l[0].score >= AUTO; r.why = r.sure ? 'sure' : 'possible';
        r.alternatives = l.slice(1, 1 + MAX_ALTERNATIVES).map(function (x) { return x.id; });
      });
    }
    // the product the browser was opened from, for a single price saved
    if (total === 1 && out[0].ctx && st.get('products', out[0].ctx.productId)) {
      var r0 = out[0], pid = r0.ctx.productId, ctxHit = (best[0] || []).some(function (x) { return x.id === pid; });
      if (r0.productId && r0.productId !== pid && r0.sure && !ctxHit) {
        // a sure match to another product, and not even a possible one to the product the browser was opened from:
        // the page is probably another article. The match stays, unticked, with the product it was opened from offered.
        r0.alternatives = [pid].concat(r0.alternatives.filter(function (x) { return x !== pid; })).slice(0, MAX_ALTERNATIVES);
        r0.why = 'other'; r0.openedFrom = String(st.get('products', pid).name || '');
      } else {
        if (r0.productId && r0.productId !== pid) r0.alternatives = [r0.productId].concat(r0.alternatives.filter(function (x) { return x !== pid; })).slice(0, MAX_ALTERNATIVES);
        r0.productId = pid; r0.why = 'ctx';
      }
    }
    var bestOf = {};
    out.forEach(function (r) {
      if (!r.sure || !r.listing) return;
      var k = r.save + '|' + r.productId;
      if (!bestOf[k] || r.score > bestOf[k].score) bestOf[k] = r;
    });
    out.forEach(function (r) {
      if (!r.productId) { r.tick = false; return; }
      if (r.why === 'ctx') r.tick = true;
      else if (r.why === 'other') r.tick = false;
      else if (r.sure) r.tick = !r.listing || bestOf[r.save + '|' + r.productId] === r;
      else r.tick = !r.listing;
      var pk = packOf(r, st.get('products', r.productId));
      r.pack = pk.pack; r.sizeKnown = pk.known; r.sizeText = sizeText(pk.pack);
    });
    out.forEach(function (r) { if (!r.pack) { var pk = packOf(r, null); r.pack = pk.pack; r.sizeKnown = pk.known; r.sizeText = pk.known ? sizeText(pk.pack) : ''; } });
    return out;
  }
  function variantOf(r) {
    var PF = TS.pricefeed;
    try { if (PF && PF.util && PF.util.variantOf) return PF.util.variantOf({ title: r.name, sizeText: r.size, brand: r.brand }); } catch (e) { /* the name */ }
    return r.name.slice(0, 120);
  }
  /** Saves the rows picked ([{ key, productId, sellerId ('' = the shop to create), size (text) }]) as website prices.
      The same price of the same page saved again today is not written twice. Returns { saved, skipped, records, sellers,
      pending } (pending: the saves reviewed, for Undo). shown: the keys of the rows the review showed; the other prices
      of `saves` stay waiting. */
  function save(picks, saves, shown) {
    saves = saves || pending();
    var all = rows(saves), byKey = {}, st = S(), A = TS.actions, today = U().isoDate(new Date());
    all.forEach(function (r) { byKey[r.key] = r; });
    var res = { saved: 0, skipped: 0, records: [], sellers: [], pending: saves }, made = {};
    (picks || []).forEach(function (pk) {
      var r = pk && byKey[pk.key], product = r && pk.productId ? st.get('products', pk.productId) : null;
      if (!r || !product) { res.skipped++; return; }
      var sellerId = pk.sellerId && st.get('sellers', pk.sellerId) ? pk.sellerId : '';
      if (!sellerId) {
        if (!r.newShop) { res.skipped++; return; }
        var mk = (r.newShop.chain || '') + '|' + U().key(r.newShop.name);
        if (!made[mk]) { var c = createShop(r.newShop); made[mk] = c.seller.id; if (c.created) res.sellers.push(c.seller.id); }
        sellerId = made[mk];
      }
      // (29/12) a price read from a picture is the one the person checked (and corrected) in the review
      var pPrice = r.price, pOld = r.oldPrice;
      if (r.picture) {
        // an emptied price field is no price: that line is not saved
        if (pk.price !== undefined && pk.price !== null) pPrice = String(pk.price).trim() === '' ? null : price(String(pk.price).trim().replace(',', '.'));
        if (pk.oldPrice !== undefined) pOld = pk.oldPrice === null || pk.oldPrice === '' ? null : price(String(pk.oldPrice).replace(',', '.'));
        if (!(pPrice > 0)) { res.skipped++; return; }
        if (!(pOld > pPrice)) pOld = null;
      }
      var typed = parsedSize(pk.size);
      // the size the review offered as a guess (not on the page) and nobody touched is not typed: the chosen product's own pack applies
      if (typed && !r.sizeKnown && String(pk.size).trim() === r.sizeText) typed = null;
      var pack = typed || (r.sizeKnown ? r.pack : packOf(r, product).pack);
      var url = r.url || r.pageUrl;
      var dup = st.all('prices').some(function (x) {
        return x.feed === 'page' && x.productId === product.id && x.sellerId === sellerId && x.date === today && round3(Number(x.price)) === pPrice && (x.url || '') === (url || '');
      });
      if (dup) { res.skipped++; return; }
      var out = A.addPagePrice(product.id, {
        sellerId: sellerId, brand: r.brand, variant: variantOf(r), price: pPrice, oldPrice: pOld, loose: !!pack.loose,
        packQty: pack.loose ? 1 : pack.packQty, packUnit: pack.packUnit, packUses: pack.packUses || null, useKind: pack.useKind || null,
        url: url, title: r.name,
        offer: !!r.picture, validFrom: r.picture ? r.validFrom : null, validTo: r.picture ? r.validTo : null,
        note: r.picture ? 'Read from a flyer page' + (r.note ? ' · ' + r.note : '') : ''
      });
      if (out && out.record) { res.saved++; res.records.push(out.record.id); } else res.skipped++;
    });
    // the review shows a limited number of rows (shown: their keys): the prices it did not show stay waiting
    var keep = [];
    if (shown) {
      var seen = {}, done = [];
      shown.forEach(function (k) { seen[k] = 1; });
      saves.forEach(function (s, si) {
        var a = [], b = [];
        s.items.forEach(function (it, ii) { (seen['s' + si + '_' + ii] ? a : b).push(it); });
        if (a.length) done.push(withItems(s, a));
        if (b.length) keep.push(withItems(s, b));
      });
      res.pending = done;
    }
    setPending(keep.length ? keep : null);
    lsSet(CTX_KEY, null);
    return res;
  }
  function withItems(s, items) { var c = {}; Object.keys(s).forEach(function (k) { c[k] = s[k]; }); c.items = items; return c; }
  /** Undo of save(): the prices written go, the shops created for them too (when no other price uses them), and the
      saves wait for review again. */
  function undo(res) {
    if (!res) return;
    var st = S();
    (res.records || []).forEach(function (id) { if (st.get('prices', id)) st.remove('prices', id); });
    (res.sellers || []).forEach(function (id) {
      if (!st.all('prices').some(function (p) { return p.sellerId === id; })) st.remove('sellers', id);
    });
    if (res.pending && res.pending.length) addPending(res.pending);
  }
  /** Drops the saves waiting for review; returns them (for Undo). */
  function discard() {
    var cur = pending();
    setPending(null);
    lsSet(CTX_KEY, null);
    return cur;
  }

  /** (29/12) A flyer page read from a photo or a screenshot (TS.scan, TS.receipt.parseFlyer's result): its promotions wait
      for review like a page saved in the shop browser. Returns how many were read (0: nothing kept). */
  function addPictureSave(fl, opts) {
    var fp = fromFlyer(fl);
    if (!fp.items.length) return 0;
    addPending([{ savedAt: new Date().toISOString(), pageUrl: '', pageTitle: text((opts && opts.title) || 'Flyer photo', 300), host: '', listing: true,
      items: fp.items, picture: true, validFrom: fp.validFrom, validTo: fp.validTo, chain: fp.chain, ctx: null }]);
    return fp.items.length;
  }

  TS.webprices = {
    SITES: SITES, OTHER: OTHER, HOST_CHAINS: HOST_CHAINS, MAX_SAVES: MAX_SAVES, MAX_ITEMS: MAX_ITEMS,
    available: available, open: open, take: take, address: address, context: context,
    pending: pending, addPending: addPending, pendingCount: function () { return count(pending()); }, discard: discard,
    chainOfHost: chainOfHost, siteLabel: siteLabel, siteOf: siteOf, shopFor: shopFor, rows: rows, save: save, undo: undo,
    addPictureSave: addPictureSave, emptyPictures: function () { return emptyPictures; },
    util: { fromFlyer: fromFlyer, readPicture: readPicture, text: text, httpsUrl: httpsUrl, hostOf: hostOf, price: price, cleanItem: cleanItem, cleanSave: cleanSave, cleanSaves: cleanSaves, parsedSize: parsedSize, sizeText: sizeText, packOf: packOf, identity: identity },
    /** Tests: forget what is kept in memory (localStorage, when there is one, is cleared by the caller). */
    _reset: function () { mem = {}; }
  };
  if (typeof module === 'object' && module.exports) module.exports = TS.webprices;
})(typeof globalThis !== 'undefined' ? globalThis : this);
