/* TuniSmart engine — live product search for the Add Items suggestions (TS.search).
   Pure functions over the engine snapshot (no DOM, no network):
   - build(snapshot, {now}) indexes the household's products (name, other names, brand, preferred and approved brands,
     the Open Food Facts name of their photo), the variants it recorded prices for (brand + variant + pack size, without
     the shop: each pack size is its own row), the brands it bought or listed before, and the synonym table (French,
     English, Arabic, Tunisian derja). It is kept until one of the snapshot's collections changes (S.all arrays are
     cached until then) or the day changes (price ages).
   - query(index, text, {limit}) ranks it: exact, then prefix, then word prefix, then contains, then one typo (5 letters
     or more); the household's history reorders rows within a rank; a size typed ("lait 1l", "huile 5 l") favours that
     pack size.
   A row's price is its best accepted offer whose status is verified, receipt or official; otherwise the best current
   one, otherwise the best one with its own label (old price, estimate): a status is never upgraded, nothing is guessed. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  function need(name, path) { return TS[name] || (typeof require === 'function' ? require(path) : null); }
  var U = need('util', '../core/util.js');
  var UNITS = need('units', './units.js');
  var P = need('prices', './prices.js');
  var PREF = need('prefs', './preferences.js');
  function SYN() { return TS.synonyms || (typeof require === 'function' ? require('./synonyms.js') : null); }

  /** Little words left out of matching (both sides): "huile d'olive" = "huile olive". */
  var STOP = dict(['de', 'du', 'des', 'd', 'l', 'la', 'le', 'les', 'a', 'au', 'aux', 'et', 'en', 'of', 'and', 'avec', 'with', 'pour', 'for', '\u0648']);
  /** Statuses that make a price the row's "best verified current price". */
  var TRUSTED = { verified: 1, receipt: 1, official: 1 };
  var EXACT = 4, PREFIX = 3, CONTAINS = 2, TYPO = 1;
  /** Weight of a word by where it was found. */
  var W = { name: 1, alias: 0.95, syn: 0.8, brand: 0.9, variant: 0.85, pbrand: 0.6, offName: 0.55, offBrand: 0.5 };
  var PER_PRODUCT = 5, MAX_ALTS = 40;

  function dict(list) { var o = Object.create(null); (list || []).forEach(function (k) { o[k] = 1; }); return o; }
  function alive(arr) { return (arr || []).filter(function (d) { return d && !d.deleted; }); }
  function uniq(arr) { var seen = Object.create(null); return arr.filter(function (x) { if (!x || seen[x]) return false; seen[x] = 1; return true; }); }

  // ------------------------------------------------------------------ normalising
  function digits(s) {
    return String(s).replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
      .replace(/[\u06f0-\u06f9]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); });
  }
  /** Arabic spelling differences that do not change the word: short vowels, tatweel, alef/hamza forms, taa marbuta, alef maqsura. */
  function arabic(s) {
    return digits(s).replace(/[\u064b-\u065f\u0670\u0640]/g, '')
      .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627').replace(/\u0629/g, '\u0647').replace(/\u0649/g, '\u064a')
      .replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064a');
  }
  // Brands, names and words repeat across products and builds: their normalised forms are kept (the arrays returned are
  // shared — callers never change them). Emptied when large.
  var cacheW = Object.create(null), cacheK = Object.create(null), cacheU = Object.create(null), cached = 0;
  function remember(map, s, v) { if (++cached > 20000) { cacheW = Object.create(null); cacheK = Object.create(null); cacheU = Object.create(null); cached = 0; map = null; } if (map) map[s] = v; return v; }
  /** Lowercase words without accents (U.norm: œ, Arabic letters kept), Arabic normalised, the Arabic article removed. */
  function words(text) {
    var s = String(text === null || text === undefined ? '' : text), c = cacheW[s];
    if (c) return c;
    var n = arabic(U.norm(s));
    var out = n ? n.split(' ').map(function (w) { return w.length > 3 && w.charAt(0) === '\u0627' && w.charAt(1) === '\u0644' ? w.slice(2) : w; }).filter(Boolean) : [];
    return remember(cacheW, s, out);
  }
  /** Matching form of a text: words without the little ones, singular (U.stem). */
  function keyWords(text) {
    var s = String(text === null || text === undefined ? '' : text), c = cacheK[s];
    if (c) return c;
    return remember(cacheK, s, words(s).filter(function (w) { return !STOP[w]; }).map(U.stem));
  }
  function skey(text) { return keyWords(text).join(' '); }
  /** U.key (the app's matching key of brands and variants), kept. */
  function ukey(text) {
    var s = String(text === null || text === undefined ? '' : text), c = cacheU[s];
    return c !== undefined ? c : remember(cacheU, s, U.key(s));
  }

  // ------------------------------------------------------------------ sizes
  var UNIT_WORDS = 'kg|kgs|kilos?|kilogrammes?|kilograms?|g|gr|grs|grammes?|grams?|l|lt|ltr|litres?|liters?|cl|ml|millilitres?|milliliters?|' +
    '\u0643\u063a|\u0643\u0644\u063a|\u0643\u064a\u0644\u0648|\u063a|\u063a\u0631\u0627\u0645|\u0644\u062a\u0631|\u0645\u0644';
  var EDGE = '(^|[^a-z0-9\\u0600-\\u06ff.,])', AFTER = '(?![a-z\\u0600-\\u06ff])';
  var MULTI_RE = new RegExp(EDGE + '(\\d+)\\s*[x\u00d7*]\\s*(\\d+(?:[.,]\\d+)?)\\s*(' + UNIT_WORDS + ')' + AFTER, 'i');
  var SIZE_RE = new RegExp(EDGE + '(\\d+(?:[.,]\\d+)?)\\s*(' + UNIT_WORDS + ')' + AFTER, 'i');
  function toNum(s) { return Number(String(s).replace(',', '.')); }
  /** A pack size written in a text: "1 L", "500g", "1,5 kg", "6 x 1 L", "1لتر". Returns { packQty, packUnit (kg|g|l|cl|ml),
      count, each, base, baseQty, rest (the text without it) } or null. */
  function parseSize(text) {
    var src = String(text || ''), s = digits(src).toLowerCase(), m, count = 1, each, unit;
    if ((m = MULTI_RE.exec(s))) { count = Number(m[2]); each = toNum(m[3]); unit = m[4]; }
    else if ((m = SIZE_RE.exec(s))) { each = toNum(m[2]); unit = m[3]; }
    else return null;
    var c = UNITS.canon(unit);
    if (!c || !(each > 0) || !(count > 0) || UNITS.DEF[c].base === 'unit' || UNITS.DEF[c].base === 'pack') return null;
    var qty = U.round(each * count, 4), b = UNITS.toBase(qty, c), start = m.index + m[1].length, end = m.index + m[0].length;
    return { packQty: qty, packUnit: c, count: count, each: each, base: b.base, baseQty: b.qty,
      rest: (src.slice(0, start) + ' ' + src.slice(end)).replace(/\s+/g, ' ').trim() };
  }
  /** The pack of a quantity in base units, for comparing sizes: null when it is not a measured or counted size. */
  function packBase(qty, unit) {
    if (!(U.num(qty) > 0) || !unit) return null;
    var c = UNITS.canon(unit);
    if (!c) return null;
    var b = UNITS.toBase(qty, c);
    return b.base === 'pack' || !(b.qty > 0) ? null : b;
  }
  function sizeLabel(qty, unit, uses) {
    var b = packBase(qty, unit), out = b ? UNITS.fmtBase(b.qty, b.base) : '';
    if (uses && uses.qty > 0) out += (out ? ' · ' : '') + U.round(uses.qty, 2) + (uses.base === 'use' ? ' uses' : ' washes');
    return out;
  }
  function sameSize(a, b) { return !!(a && b && a.base === b.base && Math.abs(a.qty - b.qty) <= Math.max(0.0005, b.qty * 0.02)); }

  /** What is being typed in one Add Items line: its words (sizes and quantities taken out) and the pack size it names.
      "2 kg tom" → words ['tom'] (2 kg kept for the item); "lait 1l" and "lait 1 l demi" name a 1 L pack. */
  function parseQuery(text) {
    var PARSE = TS.parse;
    var line = PARSE && PARSE.parseLine ? PARSE.parseLine(String(text || '')) : { name: String(text || '').trim(), qty: 1, unit: null, explicitQty: false };
    var name = line.name, size = null;
    var typed = line.unit ? packBase(line.qty, line.unit) : null;
    if (typed && (typed.base === 'kg' || typed.base === 'l')) size = typed;
    var inner = parseSize(name);
    if (inner) { name = inner.rest; if (!size) size = { qty: inner.baseQty, base: inner.base }; }
    var ws = keyWords(name), raw = words(name).filter(function (w) { return !STOP[w]; });
    return { text: name, words: ws, raw: raw.length === ws.length ? raw : ws, key: ws.join(' '), size: size, qty: line.qty, unit: line.unit, explicitQty: line.explicitQty };
  }

  /** A product name for a picked catalogue or Open Food Facts product: without its pack size and the brand's words, tidy
      (a name in capitals gets ordinary case). "LAIT DEMI ECREME DELICE 1L" with brand Délice → "Lait demi ecreme". */
  function cleanName(name, brand) {
    var s = String(name || '').replace(/\s+/g, ' ').trim(), sz = parseSize(s);
    if (sz && sz.rest) s = sz.rest;
    var bw = words(brand);
    if (bw.length) {
      var parts = s.split(' '), norm = parts.map(function (x) { return words(x).join(' '); });
      for (var i = 0; i + bw.length <= parts.length; i++) {
        var ok = true;
        for (var j = 0; j < bw.length; j++) if (norm[i + j] !== bw[j]) { ok = false; break; }
        if (ok && parts.length > bw.length) { parts.splice(i, bw.length); break; }
      }
      s = parts.join(' ');
    }
    s = s.replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–·,.;:\/]+|[\s\-–·,;:\/]+$/g, '').trim();
    var letters = s.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, '');
    if (letters.length >= 3 && letters === letters.toUpperCase()) s = s.toLowerCase();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  }

  // ------------------------------------------------------------------ synonyms
  var synIdx = null;
  function synonymIndex() {
    var src = SYN();
    if (synIdx && synIdx.src === src) return synIdx;
    var phrases = Object.create(null), groups = [], firsts = [], maxLen = 1;
    ((src && src.groups) || []).forEach(function (g) {
      var keys = uniq((g || []).map(skey));
      if (keys.length < 2) return;
      var gi = groups.length;
      groups.push(keys);
      firsts.push(words(g[0]).filter(function (w) { return !STOP[w]; }).join(' '));
      keys.forEach(function (k) { (phrases[k] = phrases[k] || []).push(gi); maxLen = Math.max(maxLen, k.split(' ').length); });
    });
    synIdx = { src: src, phrases: phrases, groups: groups, firsts: firsts, maxLen: maxLen };
    return synIdx;
  }
  /** Other names of a matching key: each synonym phrase found in it (longest first, not overlapping) replaced by the
      group's other phrases ("huile olive" → "olive oil", "zit zitoun", "زيت زيتون"), and their words. */
  function synonymsOf(key, out) {
    var SI = synonymIndex(), w = key.split(' '), i = 0;
    while (i < w.length) {
      var hit = null;
      for (var n = Math.min(SI.maxLen, w.length - i); n >= 1 && !hit; n--) {
        var ph = w.slice(i, i + n).join(' ');
        if (SI.phrases[ph]) hit = { ph: ph, n: n, groups: SI.phrases[ph] };
      }
      if (!hit) { i++; continue; }
      for (var g = 0; g < hit.groups.length; g++) {
        var grp = SI.groups[hit.groups[g]];
        for (var k = 0; k < grp.length; k++) {
          if (grp[k] === hit.ph) continue;
          if (out.alts.length < MAX_ALTS) out.alts.push(w.slice(0, i).concat(grp[k].split(' '), w.slice(i + hit.n)).join(' '));
          grp[k].split(' ').forEach(function (t) { out.words[t] = 1; });
        }
      }
      i += hit.n;
    }
    return out;
  }

  /** A text with each synonym phrase said the first way its group says it (French), for Open Food Facts, whose Tunisian
      products are named in French and which matches whole words only: "7lib" → "lait", "zit zitoun" → "huile olive"; a word
      the French name already has stays as typed ("javel"). */
  function toFrench(text) {
    var SI = synonymIndex(), raw = words(text).filter(function (w) { return !STOP[w]; }), keys = raw.map(U.stem), out = [], i = 0;
    while (i < keys.length) {
      var hit = null;
      for (var n = Math.min(SI.maxLen, keys.length - i); n >= 1 && !hit; n--) {
        var ph = keys.slice(i, i + n).join(' ');
        if (SI.phrases[ph]) hit = { n: n, g: SI.phrases[ph][0], ph: ph };
      }
      if (!hit) { out.push(raw[i]); i++; continue; }
      // Said another way only when the French name shares no word with what was typed ("javel" stays "javel", not "eau javel").
      var fr = SI.firsts[hit.g], frKeys = fr ? keyWords(fr) : [], typed = hit.ph.split(' ');
      var shares = typed.some(function (w) { return frKeys.indexOf(w) !== -1; });
      out.push(fr && !shares ? fr : raw.slice(i, i + hit.n).join(' '));
      i += hit.n;
    }
    return out.join(' ');
  }

  // ------------------------------------------------------------------ index
  function addWords(map, text, weight, raw) {
    var list = raw ? words(text).filter(function (x) { return !STOP[x]; }) : [];
    keyWords(text).concat(list).forEach(function (t) { if (!(map[t] >= weight)) map[t] = weight; });
  }
  /** What every row of a product shares: its matching keys (name, other names, synonyms) and words. Kept per product
      object (a changed product is a new object). */
  var entryCache = Object.create(null);
  function productEntry(p) {
    var c = entryCache[p.id];
    if (c && c.src === p) return c;
    var name = String(p.name || ''), sz = parseSize(name);
    var base = sz && sz.rest ? sz.rest : name;
    var nameKey = skey(base), aliasKeys = uniq((p.aliases || []).map(function (a) { var z = parseSize(a); return skey(z && z.rest ? z.rest : a); }));
    var syn = { alts: [], words: Object.create(null) };
    [nameKey].concat(aliasKeys).forEach(function (k) { if (k) synonymsOf(k, syn); });
    var tokens = Object.create(null);
    addWords(tokens, base, W.name, true);
    (p.aliases || []).forEach(function (a) { addWords(tokens, a, W.alias, true); });
    Object.keys(syn.words).forEach(function (t) { if (!(tokens[t] >= W.syn)) tokens[t] = W.syn; });
    c = { src: p, nameKey: nameKey, baseKeys: uniq([nameKey].concat(aliasKeys)), keys: uniq([nameKey].concat(aliasKeys, syn.alts)), tokens: tokens,
      pack: packBase(p.packQty, p.packUnit) || (sz ? { qty: sz.baseQty, base: sz.base } : null) };
    entryCache[p.id] = c;
    return c;
  }

  function sellerIndex(sellers) { var m = Object.create(null); alive(sellers).forEach(function (s) { m[s.id] = s; }); return m; }
  function groupKey(o) {
    return [ukey(o.brand), ukey(o.variant), o.loose ? 'loose' : o.pack.base, o.loose ? 0 : U.round(o.pack.qty, 4), o.uses ? o.uses.qty : 0].join('|');
  }
  function plain(o) { return !ukey(o.brand) && !ukey(o.variant); }
  /** The offer a row shows: the first (cheapest) of a trusted status, else the first current one, else the first. */
  function shownOffer(offers) {
    var t = null, c = null;
    for (var i = 0; i < offers.length; i++) {
      var st = offers[i].status || {};
      if (!t && TRUSTED[st.kind]) t = offers[i];
      if (!c && st.current) c = offers[i];
    }
    return t || c || offers[0] || null;
  }
  function priceFields(o, sellersById, ctx) {
    var none = { price: null, priceLabel: '', unitPriceLabel: '', sellerId: '', sellerName: '', statusKind: '', statusLabel: '', promo: null, loose: false };
    if (!o) return none;
    // Multi-buy, buy X get Y and "2nd at −%": one pack costs the shelf price; the deal is in the promotion chip.
    var multi = o.promo && (o.promo.kind === 'multibuy' || o.promo.kind === 'bxgy' || o.promo.kind === 'second');
    var price = multi ? U.num(o.rec && o.rec.price, o.effPackPrice) : o.effPackPrice;
    var up = '';
    if (o.uses && o.uses.qty > 0) up = UNITS.unitPriceLabels(price / o.uses.qty, o.uses.base)[0] || '';
    else if (o.pack && o.pack.base !== 'pack' && o.pack.qty > 0) up = UNITS.unitPriceLabels(price / o.pack.qty, o.pack.base)[0] || '';
    var s = sellersById[o.sellerId], promo = null;
    if (o.promo) {
      var v = null;
      try { v = P.evaluatePromotion(o, { now: ctx.now, records: ctx.records, otherOffers: ctx.offers, category: ctx.category }); } catch (e) { v = null; }
      var label = v ? v.label : 'Promotion · not verified', verdict = v ? v.verdict : 'unverified';
      if (o.promo.kind === 'conditional') {
        // A card / minimum-spend price says its condition first (as the plan does); until "We qualify" it is never a good-deal chip.
        var cond = (P.conditionText ? P.conditionText(o.promo.condition) : String(o.promo.condition || '').trim()) || 'a card or minimum spend';
        label = 'Only with ' + cond + ' · ' + label;
        if (!o.promo.met) verdict = 'conditional';
      } else if (v && v.minPacks > 1) label = 'Buy ' + v.minPacks + ' · ' + label; // the row shows one pack's shelf price
      promo = { kind: o.promo.kind, verdict: verdict, label: label, expires: o.promo.expires || null };
    } else if (o.ifQualified) promo = { kind: 'conditional', verdict: 'conditional', label: 'Card price not counted', expires: o.ifQualified.expires || null };
    return {
      price: U.round(price, 3), priceLabel: o.loose ? up : U.dt(price), unitPriceLabel: o.loose ? '' : up, sellerId: o.sellerId || '', sellerName: s ? s.name : '',
      statusKind: (o.status && o.status.kind) || '', statusLabel: (o.status && o.status.label) || '', promo: promo, loose: !!o.loose
    };
  }

  /** How often and how recently each product (byP) and each brand of it (byPB[productId][brand key]) was listed or bought. */
  function historyOf(s) {
    var byP = Object.create(null), byPB = Object.create(null);
    function bump(x, w, t, extra) {
      x.n += w;
      if (t > x.last) { x.last = t; if (extra && extra.brand) x.brand = extra.brand; }
      if (extra && extra.bought && t > x.bought) x.bought = t;
      if (extra && extra.brand && !x.brand) x.brand = extra.brand;
    }
    function slot(map, k) { return map[k] || (map[k] = { n: 0, last: 0, bought: 0, brand: '' }); }
    function brandSlot(pid, brand) { var m = byPB[pid] || (byPB[pid] = Object.create(null)); return slot(m, ukey(brand)); }
    alive(s.listItems).forEach(function (it) {
      if (!it.productId) return;
      var t = U.num(it.createdAt, 0) || 0;
      bump(slot(byP, it.productId), 1, t);
      if (it.brandOverride && ukey(it.brandOverride)) bump(brandSlot(it.productId, it.brandOverride), 1, t, { brand: String(it.brandOverride).trim() });
    });
    alive(s.purchases).forEach(function (pu) {
      var t = pu.date ? U.parseDate(pu.date).getTime() : U.num(pu.createdAt, 0) || 0;
      (pu.lines || []).forEach(function (l) {
        if (!l || !l.productId) return;
        bump(slot(byP, l.productId), 2, t, { bought: true });
        if (l.brand && ukey(l.brand)) bump(brandSlot(l.productId, l.brand), 2, t, { brand: String(l.brand).trim(), bought: true });
      });
    });
    return { byP: byP, byPB: byPB };
  }
  /** History boost: how often (listed 1, bought 2) and how recently. Never more than a rank step. */
  function boostOf(h, nowMs) {
    if (!h || !(h.n > 0)) return 0;
    var b = Math.min(60, 14 * Math.log(1 + h.n)), days = (nowMs - h.last) / 86400000;
    return b + (days <= 7 ? 30 : days <= 30 ? 18 : days <= 90 ? 8 : 0);
  }

  var memo = { idx: null };
  /** The search index of a snapshot (kept while its collections and the day are the same). */
  function build(s, opts) {
    s = s || {};
    opts = opts || {};
    var now = opts.now || new Date(), day = U.isoDate(now);
    var m = memo;
    if (m.idx && m.products === s.products && m.prices === s.prices && m.sellers === s.sellers && m.images === s.images &&
      m.listItems === s.listItems && m.purchases === s.purchases && m.day === day && m.syn === SYN()) return m.idx;
    var idx = makeIndex(s, now, day);
    memo = { idx: idx, products: s.products, prices: s.prices, sellers: s.sellers, images: s.images, listItems: s.listItems, purchases: s.purchases, day: day, syn: SYN() };
    return idx;
  }

  function copy(map) { var o = Object.create(null); for (var k in map) o[k] = map[k]; return o; }
  function combos(entry, bk, vk) {
    var out = entry.keys.slice();
    entry.baseKeys.forEach(function (k) {
      if (bk) out.push(k + ' ' + bk, bk + ' ' + k);
      if (vk) out.push(k + ' ' + vk);
      if (bk && vk) out.push(k + ' ' + bk + ' ' + vk, k + ' ' + vk + ' ' + bk, bk + ' ' + k + ' ' + vk);
    });
    return uniq(out);
  }
  function sameList(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /** The rows of a product that do not depend on the lists and purchases: its own row (best accepted price as the
      household buys it) and one per brand + variant + pack size recorded at any shop. Kept while the product, its price
      records, its photo, the shops, the brands it bought and the day are the same (adding items rebuilds only the history). */
  var pricedCache = Object.create(null);
  function pricedDocs(p, entry, recs, img, sh) {
    var boughtList = sh.bought[p.id] || [], boughtKey = boughtList.join('\u0001'), c = pricedCache[p.id];
    if (c && c.p === p && c.entry === entry && c.img === img && c.sellers === sh.sellers && c.day === sh.day && c.bought === boughtKey && sameList(c.recs, recs)) return c;
    var docs = [], now = sh.now, sellersById = sh.sellersById;
    var offers = recs.length ? P.latestOffers(recs, now, p.category) : [];
    var ctx = { now: now, records: recs, offers: offers, category: p.category };
    var common = { productId: p.id, name: p.name, imageId: p.imageId || null, imageSuggested: !!(img && img.match !== 'confirmed') };
    var shown = null;
    if (offers.length) {
      var rank = null;
      try { rank = PREF.rankOffers(p, offers, null, { bought: boughtList, sellersById: sellersById }); } catch (e) { rank = null; }
      var pool = rank ? rank.accepted.map(function (x) { return x.offer; }) : offers;
      // As the plan buys (E.productInsight): a price at a shop hidden from plans (or removed) is not the row's price while another one is.
      var live = pool.filter(function (o) { var sl = sellersById[o.sellerId]; return !!sl && !sl.disabled; });
      shown = shownOffer(live.length ? live : pool);
    }
    var pf = priceFields(shown, sellersById, ctx);
    if (!pf.statusLabel) pf.statusLabel = offers.length ? 'No accepted price' : 'No price yet';
    // The size the row's price is for (the price of a 6 x 1 L pack is not the price of "1 L"); the product's own size when the
    // row has no price, or the price is per kg / L (loose) or for a pack of unknown size (counted as the usual pack, as the plan does).
    var priced = shown && shown.rec && !shown.loose && shown.pack && shown.pack.base !== 'pack' &&
      !(shown.pack.base === 'unit' && Math.abs(shown.pack.qty - 1) < 1e-9 && !shown.uses && !entry.pack); // "1 unit" says nothing new
    var ownSize = priced ? sizeLabel(shown.rec.packQty, shown.rec.packUnit, shown.uses) : sizeLabel(p.packQty, p.packUnit);
    var ptok = copy(entry.tokens), pr = p.pref || {};
    [p.brand, pr.preferredBrand].concat(Array.isArray(pr.acceptedBrands) ? pr.acceptedBrands : String(pr.acceptedBrands || '').split(','))
      .forEach(function (b) { if (b) addWords(ptok, b, W.pbrand); });
    if (img && img.offName) addWords(ptok, img.offName, W.offName);
    if (img && Array.isArray(img.offBrands)) img.offBrands.forEach(function (b) { addWords(ptok, String(b).replace(/^[a-z]{2}:/, ''), W.offBrand); });
    docs.push(Object.assign({ kind: 'product', brand: '', variant: '', packQty: U.num(p.packQty, null), packUnit: p.packUnit || '',
      sizeLabel: ownSize, pack: entry.pack, keys: entry.keys, brandWords: [], variantWords: [], brandKey: '',
      hasOffers: offers.length > 0, tokens: ptok }, common, pf));

    var groups = Object.create(null), order = [];
    offers.forEach(function (o) {
      // A plain pack (no brand, no variant) loose, counted in packs or of the product's own size says nothing the product row does not.
      if (plain(o) && (o.loose || o.pack.base === 'pack' || sameSize(o.pack, entry.pack))) return;
      var gk = groupKey(o);
      if (!groups[gk]) { groups[gk] = []; order.push(gk); }
      groups[gk].push(o);
    });
    if (order.length === 1 && plain(groups[order[0]][0])) order = [];
    var excluded = dict((Array.isArray(pr.excludedSellers) ? pr.excludedSellers : String(pr.excludedSellers || '').split(',')).map(function (x) { return String(x).trim(); }));
    var brandsSeen = Object.create(null);
    order.forEach(function (gk) {
      var list = groups[gk]; // latestOffers sorts by unit price
      var usable = list.filter(function (o) { var sl = sellersById[o.sellerId]; return !excluded[o.sellerId] && !(sl && sl.disabled); });
      var o = shownOffer(usable.length ? usable : list), first = list[0], rec = (o && o.rec) || {};
      var brand = String(first.brand || '').trim(), variant = String(first.variant || '').trim(), bkey = ukey(brand);
      brandsSeen[bkey] = 1;
      var tok = copy(entry.tokens);
      if (brand) addWords(tok, brand, W.brand, true);
      if (variant) addWords(tok, variant, W.variant, true);
      var sized = !first.loose && first.pack.base !== 'pack';
      var packQty = sized ? U.num(rec.packQty, null) : null;
      docs.push(Object.assign({ kind: 'variant', brand: brand, variant: variant, packQty: packQty, packUnit: packQty ? rec.packUnit || '' : '',
        sizeLabel: first.loose ? 'loose' : sizeLabel(rec.packQty, rec.packUnit, first.uses), pack: sized ? first.pack : null,
        keys: combos(entry, skey(brand), skey(variant)), brandWords: keyWords(brand), variantWords: keyWords(variant), brandKey: bkey,
        feed: rec.feed || null, sku: rec.sku || null, barcode: rec.barcode || null, hasOffers: true, tokens: tok }, common, priceFields(o, sellersById, ctx)));
    });
    c = { p: p, entry: entry, img: img, sellers: sh.sellers, day: sh.day, bought: boughtKey, recs: recs, docs: docs, brandsSeen: brandsSeen, common: common };
    pricedCache[p.id] = c;
    return c;
  }

  function makeIndex(s, now, day) {
    var docs = [], dictT = Object.create(null), nowMs = now.getTime();
    var products = alive(s.products), recordsBy = Object.create(null), images = Object.create(null);
    alive(s.prices).forEach(function (r) { (recordsBy[r.productId] = recordsBy[r.productId] || []).push(r); });
    alive(s.images).forEach(function (im) { images[im.id] = im; });
    var sh = { now: now, day: day, sellers: s.sellers, sellersById: sellerIndex(s.sellers), bought: PREF.boughtBrandIndex(alive(s.purchases)) };
    var hist = historyOf(s);
    function add(doc) {
      doc.i = docs.length;
      docs.push(doc);
      var tokens = doc.tokens;
      for (var t in tokens) (dictT[t] = dictT[t] || []).push(doc.i, tokens[t]);
    }
    products.forEach(function (p) {
      var entry = productEntry(p), img = p.imageId ? images[p.imageId] : null;
      var pc = pricedDocs(p, entry, recordsBy[p.id] || [], img, sh);
      var pBoost = boostOf(hist.byP[p.id], nowMs), mine = hist.byPB[p.id] || {};
      pc.docs.forEach(function (d) {
        d.boost = d.kind === 'product' ? pBoost : boostOf(mine[d.brandKey], nowMs) + pBoost * 0.5;
        add(d);
      });
      // Brands bought or listed before with no price recorded: one row each, no price ("Bought 3 wk ago").
      Object.keys(mine).forEach(function (bkey) {
        var hb = mine[bkey];
        if (!bkey || pc.brandsSeen[bkey] || !hb.brand) return;
        var tok = copy(entry.tokens);
        addWords(tok, hb.brand, W.brand, true);
        var days = hb.bought ? Math.max(0, U.daysBetween(new Date(hb.bought), now)) : null;
        add(Object.assign({ kind: 'history', brand: hb.brand, variant: '', packQty: null, packUnit: '', sizeLabel: '', pack: null,
          keys: combos(entry, skey(hb.brand), ''), brandWords: keyWords(hb.brand), variantWords: [], brandKey: bkey, hasOffers: false, tokens: tok },
          pc.common, priceFields(null), { statusLabel: days === null ? 'On your lists before' : 'Bought ' + U.ageLabel(days), boost: boostOf(hb, nowMs) + pBoost * 0.5 }));
      });
    });
    return { docs: docs, dict: dictT, tokens: Object.keys(dictT).sort(), builtAt: nowMs, size: docs.length };
  }

  // ------------------------------------------------------------------ matching
  /** At most one letter added, removed, changed or two neighbours swapped. */
  function within1(a, b) {
    if (a === b) return true;
    var la = a.length, lb = b.length;
    if (la - lb > 1 || lb - la > 1) return false;
    var i = 0;
    while (i < la && i < lb && a.charAt(i) === b.charAt(i)) i++;
    if (la === lb) {
      if (a.slice(i + 1) === b.slice(i + 1)) return true;
      return i + 1 < la && a.charAt(i) === b.charAt(i + 1) && a.charAt(i + 1) === b.charAt(i) && a.slice(i + 2) === b.slice(i + 2);
    }
    return la > lb ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
  }
  /** One typo (5 letters or more), also while the word is being typed: a typo in the start of a word at most 2 letters
      longer ("tomqt" → tomate; "citron" is not the start of "citrouille"). */
  function typo(w, t) {
    if (w.length < 5 || /^\d+$/.test(w)) return false;
    if (within1(w, t)) return true;
    return t.length > w.length && t.length - w.length <= 2 && (within1(w, t.slice(0, w.length)) || within1(w, t.slice(0, w.length + 1)) || within1(w, t.slice(0, w.length - 1)));
  }
  /** How a typed word w (singular; raw: as typed) matches an indexed word t. */
  function classify(w, t, raw) {
    if (t === w) return EXACT;
    if (t.length > w.length && t.indexOf(w) === 0) return PREFIX;
    if (w.length >= 3 && t.indexOf(w) > 0) return CONTAINS;
    if (typo(w, t) || (raw && raw !== w && typo(raw, t))) return TYPO;
    return 0;
  }
  function quality(cls, w, t) {
    if (cls === EXACT) return 1;
    if (cls === PREFIX) return 0.6 + 0.35 * (w.length / t.length);
    if (cls === CONTAINS) return 0.4;
    return 0.3;
  }
  /** Every document matching one typed word: { docIndex: { s (quality × weight), c (best class) } }. */
  function matchWord(index, w, raw) {
    var out = Object.create(null), toks = index.tokens;
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i], cls = classify(w, t, raw);
      if (!cls) continue;
      var q = quality(cls, w, t), post = index.dict[t];
      for (var j = 0; j < post.length; j += 2) {
        var d = post[j], s = q * post[j + 1], cur = out[d];
        if (!cur) out[d] = { s: s, c: cls };
        else { if (s > cur.s) cur.s = s; if (cls > cur.c) cur.c = cls; }
      }
    }
    return out;
  }
  function startsWithWord(list, w) {
    for (var i = 0; i < list.length; i++) if (list[i] === w || list[i].indexOf(w) === 0) return true;
    return false;
  }
  function rowOf(d, score, tier, partial) {
    return {
      kind: d.kind, productId: d.productId, name: d.name, brand: d.brand, variant: d.variant, packQty: d.packQty, packUnit: d.packUnit,
      sizeLabel: d.sizeLabel, unitPriceLabel: d.unitPriceLabel, price: d.price, priceLabel: d.priceLabel, sellerId: d.sellerId, sellerName: d.sellerName,
      statusKind: d.statusKind, statusLabel: d.statusLabel, promo: d.promo, imageId: d.imageId, imageSuggested: d.imageSuggested, image: null,
      feed: d.feed || null, sku: d.sku || null, barcode: d.barcode || null, loose: !!d.loose, score: Math.round(score * 10) / 10, tier: tier, partial: !!partial
    };
  }

  /** Rows for a typed text (one Add Items line), best first. opts.limit (8). Fewer than 2 letters: none. */
  function query(index, text, opts) {
    opts = opts || {};
    var limit = opts.limit || 8;
    if (!index || !index.docs || !index.docs.length) return [];
    var pq = parseQuery(text), ws = pq.words;
    if (!ws.length || pq.key.replace(/ /g, '').length < 2) return [];
    var per = ws.map(function (w, k) { return matchWord(index, w, pq.raw[k]); });
    var scored = [], n = ws.length;
    function score(d, i, hits, partial) {
      var fine = 0, worst = EXACT, matched = 0;
      for (var x = 0; x < n; x++) {
        var h = per[x][i];
        if (!h) continue;
        matched++;
        fine += h.s;
        if (h.c < worst) worst = h.c;
      }
      var tier;
      if (partial) tier = 0;
      else if (d.keys.indexOf(pq.key) !== -1) tier = 5;
      else if (d.keys.some(function (k) { return k.indexOf(pq.key) === 0; })) tier = 4;
      else tier = worst >= PREFIX ? 3 : worst === CONTAINS ? 2 : 1;
      var sc = tier * 1000 + 100 * fine / n + d.boost;
      if (partial) sc += 400 * matched / n;
      if (d.kind === 'product') sc += 30;
      if (d.brandWords.length && ws.some(function (w) { return startsWithWord(d.brandWords, w); })) sc += 45;
      if (d.variantWords.length && ws.some(function (w) { return startsWithWord(d.variantWords, w); })) sc += 20;
      if (pq.size) { if (sameSize(d.pack, pq.size)) sc += 60; else if (d.pack && d.pack.base === pq.size.base && !d.loose) sc -= 40; }
      if (TRUSTED[d.statusKind]) sc += 8; else if (d.price !== null && d.price !== undefined) sc += 3;
      return { d: d, s: sc, tier: tier, partial: partial };
    }
    // Every word must match (AND); first word's matches are the candidates.
    var first = per[0];
    for (var key in first) {
      var i = Number(key), all = true;
      for (var x = 1; x < n; x++) if (!per[x][i]) { all = false; break; }
      if (all) scored.push(score(index.docs[i], i, null, false));
    }
    // No row has every word: rows with most of them, as alternatives.
    if (!scored.length && n > 1) {
      var counts = Object.create(null);
      // Only words found as typed or as the start of a word count: alternatives on a typo or a few letters inside would be noise.
      per.forEach(function (mp) { for (var k2 in mp) if (mp[k2].c >= PREFIX) counts[k2] = (counts[k2] || 0) + 1; });
      for (var k3 in counts) if (counts[k3] * 2 >= n) scored.push(score(index.docs[Number(k3)], Number(k3), null, true));
    }
    scored.sort(function (a, b) {
      return b.s - a.s || String(a.d.name).length - String(b.d.name).length || String(a.d.name).localeCompare(String(b.d.name)) || a.d.i - b.d.i;
    });
    var out = [], perProduct = Object.create(null);
    for (var r = 0; r < scored.length && out.length < limit; r++) {
      var d = scored[r].d, pid = d.productId || '';
      if ((perProduct[pid] || 0) >= PER_PRODUCT) continue;
      perProduct[pid] = (perProduct[pid] || 0) + 1;
      out.push(rowOf(d, scored[r].s, scored[r].tier, scored[r].partial));
    }
    return out;
  }

  /** True while the last typed word is only the start of a known word ("lai" of "lait"): a catalogue that matches whole
      words only would find nothing yet. */
  function isPartialWord(index, word) {
    var w = keyWords(word)[0];
    if (!w || !index || !index.tokens) return false;
    if (index.dict[w]) return false;
    var raw = words(word)[0];
    if (raw && index.dict[raw]) return false;
    var toks = index.tokens, lo = 0, hi = toks.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (toks[mid] < w) lo = mid + 1; else hi = mid; }
    return lo < toks.length && toks[lo].indexOf(w) === 0 && toks[lo] !== w;
  }

  var api = {
    build: build, query: query, parseQuery: parseQuery, parseSize: parseSize, cleanName: cleanName, isPartialWord: isPartialWord, toFrench: toFrench,
    words: words, keyWords: keyWords, key: skey, within1: within1, sizeLabel: sizeLabel, TRUSTED: TRUSTED,
    /** For tests: forget the kept index. */
    reset: function () { memo = { idx: null }; entryCache = Object.create(null); pricedCache = Object.create(null); synIdx = null; }
  };
  TS.search = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
