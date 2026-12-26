/* TuniSmart engine — personal product preferences.
   Each product carries its own profile; preferences and quality rules always beat a blind lowest price.
   Modes: 'cheapest' (cheapest acceptable), 'preferred' (favour a brand, surface meaningful savings), 'strict' (never substitute). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);
  var P = TS.prices || (typeof require === 'function' ? require('./prices.js') : null);
  /** The optimiser prices an offer for a need. It is loaded after this file in the app, so it is looked up when used. */
  function OPT() { return TS.optimizer || (typeof require === 'function' ? require('./optimizer.js') : null); }

  var MODES = [
    { key: 'cheapest', label: 'Cheapest acceptable', hint: 'Any brand that meets your rules — the cheapest wins.' },
    { key: 'preferred', label: 'Preferred brand', hint: 'Buy your brand, but tell me when an approved alternative saves real money.' },
    { key: 'strict', label: 'Exact product only', hint: 'Never substitute without asking. Set the brand or the variant to buy — without a brand, the product’s own brand is kept.' }
  ];
  /** Reason given to an acceptable offer that cannot be compared in the unit the others are compared in. */
  var OTHER_UNIT = 'Different unit — set its pack size';
  /** Why recorded prices give the plan nothing, by kind of price it cannot use. */
  var SKIP_TEXT = { old: 'only prices older than 6 months', hidden: 'only at shops hidden from plans', unit: 'different unit from the list' };
  /** The most common kind in counts { old, hidden, unit } as a reason ('no usable price' when none is counted). */
  function skipText(counts) {
    var top = null;
    ['old', 'hidden', 'unit'].forEach(function (k) { if (counts[k] > 0 && (top === null || counts[k] > counts[top])) top = k; });
    return top ? SKIP_TEXT[top] : 'no usable price';
  }
  /** Why the plan cannot use an offer the rules accept: 'hidden' (its shop is hidden from plans — checked when the shops
      are given), 'old' (not current and older than 6 months), 'unit' (cannot be costed for the need) — '' when it can. */
  function unusable(offer, need, usual, sellersById) {
    var O = OPT();
    if (sellersById) { var s = sellersById[offer.sellerId]; if (!s || s.disabled) return 'hidden'; }
    if (!O.isPlannable(offer)) return 'old';
    if (need && !O.costFor(need, offer, usual)) return 'unit';
    return '';
  }

  function defaultPref(product) {
    var essentialCat = product && product.category === 'cat' && (product.subtype === 'dry' || product.subtype === 'wet');
    return {
      mode: 'cheapest', preferredBrand: '', acceptedBrands: [], excludedBrands: [], variant: '', formulation: '',
      minQuality: essentialCat ? 2 : 0, preferredSeller: '', sellerOnly: null, excludedSellers: [], avoidIngredients: [],
      packMin: null, packMax: null, maxUnitPrice: null, limitBase: null, preferredQty: null, preferredUnit: null,
      allowSubstitution: true, allowBulk: true, exactBrand: ''
    };
  }

  /** The product's profile, with one-off overrides of a list item (exactBrand: the brand typed for this purchase). */
  function prefOf(product, overrides) {
    var own = (product && product.pref) || {};
    var p = Object.assign(defaultPref(product), own);
    if (overrides) Object.keys(overrides).forEach(function (k) { if (overrides[k] !== undefined && overrides[k] !== null && overrides[k] !== '') p[k] = overrides[k]; });
    ['acceptedBrands', 'excludedBrands', 'excludedSellers', 'avoidIngredients'].forEach(function (k) {
      if (!Array.isArray(p[k])) p[k] = String(p[k] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    });
    // "Exact product only" without a brand keeps to the product's own brand (Product details, or the first brand recorded).
    // Only the strict brand rule uses it: it never vets an unrated offer (that takes a brand the household chose or bought).
    p.strictBrand = p.mode === 'strict' ? (p.preferredBrand || (product && product.brand) || '') : '';
    // Items the first app version tied to one shop were imported as strict + preferred shop, with nothing else saved:
    // that shop stays the only one until the household saves the preferences form (which stores the choice).
    if (p.sellerOnly === null || p.sellerOnly === undefined) p.sellerOnly = own.mode === 'strict' && !!own.preferredSeller && own.allowBulk === undefined;
    p.sellerOnly = !!(p.sellerOnly && p.preferredSeller);
    return p;
  }

  function inList(value, list) {
    var k = U.key(value);
    if (!k) return false;
    return (list || []).some(function (b) { return U.key(b) === k; });
  }

  var USE_BASES = { wash: 1, use: 1 };
  var WORD = { kg: 'kg', l: 'L', unit: 'unit', pack: 'pack', wash: 'wash', use: 'use' };
  /** Pack size and unit price of an offer in the unit the limits are kept in: washes and DT per wash (or uses) from the
      washes-per-pack count or from a pack sold as "40 washes"; otherwise the pack itself when it is measured in that unit.
      null when the offer cannot be measured in it (a per-L limit says nothing about a price per kg or per pack). */
  function limitMeasures(offer, base) {
    if (offer.uses && offer.uses.base === base) return { size: offer.uses.qty, price: offer.perUse };
    if (offer.pack.base === base) return { size: offer.pack.qty, price: offer.unitPrice };
    return null;
  }
  function unmeasured(offer, base) {
    if (USE_BASES[base]) return (base === 'use' ? 'Uses' : 'Washes') + ' per pack unknown';
    if (offer.pack.base === 'pack') return 'Pack size unknown';
    return 'Sold per ' + (WORD[offer.pack.base] || offer.pack.base) + ', your limits are per ' + (WORD[base] || base);
  }

  /** Can this offer be bought for this product? Returns { ok, reasons, role }.
      base: comparison base of the product's offers — the unit of limits saved without their unit (pref.limitBase wins).
      opts.bought: brands the household has already bought for this product (they count as vetted, like approved brands). */
  function evaluateOffer(offer, product, overrides, base, opts) {
    var pref = prefOf(product, overrides);
    var reasons = [];
    var role = pref.preferredBrand && U.key(offer.brand) === U.key(pref.preferredBrand) ? 'preferred'
      : inList(offer.brand, pref.acceptedBrands) ? 'accepted' : 'alternative';
    // Vetted = a brand the household chose (preferred, approved) or already bought for this product — never the product's
    // own brand field, which is filled in from the first price recorded whatever its quality.
    var vetted = role !== 'alternative' || inList(offer.brand, opts && opts.bought);
    var branded = !!U.key(offer.brand);

    if (inList(offer.sellerId, pref.excludedSellers)) reasons.push('Shop excluded');
    if (pref.sellerOnly && offer.sellerId !== pref.preferredSeller) reasons.push('Only bought at your chosen shop');
    if (inList(offer.brand, pref.excludedBrands)) reasons.push('Brand excluded');

    if (pref.exactBrand) {
      // The brand typed for this purchase is the household's permission: it replaces the brand rules, not the others.
      if (U.key(offer.brand) !== U.key(pref.exactBrand)) reasons.push('Not the brand chosen for this purchase');
    } else if (pref.mode === 'strict') {
      if (pref.strictBrand && U.key(offer.brand) !== U.key(pref.strictBrand)) reasons.push('Not your exact product');
    } else if (pref.preferredBrand && role === 'alternative') {
      if (!pref.allowSubstitution) reasons.push('Substitutions off');
      else if (pref.acceptedBrands.length) reasons.push(branded ? 'Not an approved brand' : 'Brand unknown');
    } else if (pref.mode === 'cheapest' && pref.acceptedBrands.length && role === 'alternative') {
      // An unbranded record (v2 imports, quick entries) may be any brand: only loose goods pass an approved-brands list unbranded.
      if (branded) reasons.push('Not an approved brand');
      else if (!offer.loose) reasons.push('Brand unknown');
    }
    // The variant and formulation apply in every mode; a record without a variant cannot be said to match.
    if (pref.variant || pref.formulation) {
      var v = U.key(offer.variant);
      if (!v) reasons.push('Variant unknown');
      else {
        if (pref.variant && v.indexOf(U.key(pref.variant)) === -1) reasons.push('Different variant');
        if (pref.formulation && v.indexOf(U.key(pref.formulation)) === -1) reasons.push('Not ' + pref.formulation);
      }
    }

    var minQ = U.num(pref.minQuality, 0);
    if (minQ > 0) {
      if (offer.quality !== null && offer.quality !== undefined) { if (offer.quality < minQ) reasons.push('Below your quality level'); }
      else if (!vetted) reasons.push('Quality unknown');
    }
    if (pref.avoidIngredients.length) {
      if (offer.ingredients) {
        var ing = ' ' + U.key(offer.ingredients) + ' ';
        pref.avoidIngredients.forEach(function (a) { if (ing.indexOf(' ' + U.key(a) + ' ') !== -1) reasons.push('Contains ' + a); });
      } else if (!vetted) reasons.push('Ingredients unknown');
    }
    var packMin = U.num(pref.packMin), packMax = U.num(pref.packMax), maxPrice = U.num(pref.maxUnitPrice);
    var checkPack = !offer.loose && (packMin || packMax);
    if (checkPack || maxPrice) {
      // Limits stay in the unit they were saved in: 0.80 per wash is not read as 0.80 per litre when a price without
      // washes changes the comparison unit.
      var lb = pref.limitBase || base || offer.pack.base;
      var m = limitMeasures(offer, lb);
      if (!m) reasons.push(unmeasured(offer, lb));
      else {
        if (checkPack && packMin && m.size < packMin - 1e-9) reasons.push('Pack too small');
        if (checkPack && packMax && m.size > packMax + 1e-9) reasons.push('Pack too large');
        if (maxPrice && m.price > maxPrice + 1e-9) reasons.push('Above your max price');
      }
    }
    return { ok: reasons.length === 0, reasons: reasons, role: role };
  }

  /** Unit price of an offer in the comparison unit. A price per pack of unknown size counts as one usual pack of the
      product when that size is known (assumed); otherwise it cannot be compared (null). */
  function priceIn(offer, base, usual) {
    var v = P.comparablePrice(offer, base);
    if (v !== null && v !== undefined) return { price: v, assumed: false };
    if (offer.pack.base === 'pack' && !offer.loose && usual && usual.base === base) return { price: offer.unitPrice / usual.qty, assumed: true };
    return { price: null, assumed: false };
  }

  /** Rank offers for a product under its preference profile.
      opts.need: the list need { qty, base } — offers are then compared in its unit (otherwise in the offers' most common unit).
      Acceptable offers that cannot be compared in that unit are listed in `other` (with a reason), never ranked:
      they cannot be the best price nor a swap, but the plan may still price them for the need.
      opts.bought: brands already bought for the product (vetted). opts.sellersById: the shops, to rank as the plan buys. */
  function rankOffers(product, offers, overrides, opts) {
    opts = opts || {};
    offers = offers || [];
    var pref = prefOf(product, overrides);
    // Limits saved without their unit keep the offers' common unit, as when they were entered.
    var common = P.comparableBase(offers);
    var base = opts.need && opts.need.base ? opts.need.base : common;
    var usual = OPT().usualPack(product);
    var accepted = [], rejected = [], other = [];
    offers.forEach(function (o) {
      var ev = evaluateOffer(o, product, overrides, common, opts);
      var pr = priceIn(o, base, usual);
      var row = { offer: o, role: ev.role, reasons: ev.reasons, price: pr.price, sizeAssumed: pr.assumed };
      if (!ev.ok) rejected.push(row);
      else if (pr.price === null) { row.reasons = [OTHER_UNIT]; other.push(row); }
      else accepted.push(row);
    });
    accepted.sort(function (a, b) {
      var d = a.price - b.price;
      if (Math.abs(d) > 1e-9) return d;
      if (pref.preferredSeller) { var pa = a.offer.sellerId === pref.preferredSeller ? 0 : 1, pb = b.offer.sellerId === pref.preferredSeller ? 0 : 1; if (pa !== pb) return pa - pb; }
      return (b.offer.status.weight || 0) - (a.offer.status.weight || 0);
    });
    // opts.sellersById (the plan, the item sheet): ranked as the plan can buy — a price older than 6 months or at a shop
    // hidden from plans is never the best while a usable one exists.
    var pool = accepted;
    if (opts.sellersById) {
      var live = accepted.filter(function (r) { return !unusable(r.offer, null, null, opts.sellersById); });
      if (live.length) pool = live;
    }
    var preferredBest = pool.filter(function (r) { return r.role === 'preferred'; })[0] || null;
    var alternativeBest = pool.filter(function (r) { return r.role !== 'preferred'; })[0] || null;
    var best = pref.mode === 'preferred' ? (preferredBest || alternativeBest) : (pool[0] || null);
    // The preferred shop's price is the one to use unless the cheapest saves the swap tolerance (10% and 0.5 DT) — for the
    // list need when one is given, as the plan decides; otherwise per unit.
    if (best && pref.preferredSeller && best.offer.sellerId !== pref.preferredSeller) {
      var group = pref.mode === 'preferred' && preferredBest ? 'preferred' : null;
      var atShop = pool.filter(function (r) { return r.offer.sellerId === pref.preferredSeller && (!group || r.role === group); })[0];
      if (atShop) {
        var O = OPT(), from = atShop.price, to = best.price;
        var ca = opts.need ? O.costFor(opts.need, atShop.offer, usual) : null, cb = opts.need ? O.costFor(opts.need, best.offer, usual) : null;
        if (ca && cb) { from = ca.cost; to = cb.cost; }
        if (!(from - to >= O.SWAP.dt - 1e-9 && from - to >= O.SWAP.pct * from - 1e-9)) best = atShop;
      }
    }
    return { pref: pref, base: base, limitBase: pref.limitBase || common, accepted: accepted, rejected: rejected, other: other, best: best, preferredBest: preferredBest, alternativeBest: alternativeBest };
  }

  var PHRASES = { 'Quality unknown': 'quality not rated' };
  /** A reason as it reads after "Price recorded but excluded — ". */
  function reasonText(s) { return s ? (PHRASES[s] || s.charAt(0).toLowerCase() + s.slice(1)) : ''; }
  /** The most common first reason among rejected rows. */
  function reasonOf(rows) {
    var counts = {}, top = null;
    (rows || []).forEach(function (x) { var k = x.reasons[0]; if (!k) return; counts[k] = (counts[k] || 0) + 1; if (top === null || counts[k] > counts[top]) top = k; });
    return top === null ? null : reasonText(top);
  }
  /** Why a product with recorded prices has no acceptable one (null when one is acceptable or none is recorded). */
  function exclusionReason(rank) {
    if (!rank || rank.accepted.length || (rank.other && rank.other.length)) return null;
    return reasonOf(rank.rejected);
  }

  /** Offers the plan may use: { offers, reason (when none is left), missingBrand, brandGap, brandPriced, rank }.
      'preferred' mode uses only the preferred brand while the plan can use one of its prices (not too old, at a shop in
      plans, priced for the need); without one, an approved alternative is planned and reported (missingBrand, with
      brandGap saying why: 'no Persil price yet', 'no usable Persil price (different variant)'; brandPriced: a price of that
      brand is recorded) — or nothing at all when substitutions are off. A brand typed for one purchase (exactBrand) is the
      only brand allowed: without a price for it the item stays unpriced, never swapped.
      opts: as rankOffers ({ need, bought, sellersById }). */
  function planOffers(product, offers, overrides, opts) {
    opts = opts || {};
    var r = rankOffers(product, offers, overrides, opts);
    var pref = r.pref;
    var ok = r.accepted.concat(r.other); // the optimiser prices each of these for the need, whatever its unit
    var out = { offers: [], reason: null, missingBrand: null, brandGap: null, brandPriced: false, rank: r };
    var usual = OPT().usualPack(product);
    function take(rows) { out.offers = rows.map(function (x) { return x.offer; }); }
    function why(x) { return unusable(x.offer, opts.need, usual, opts.sellersById); }
    function ofBrand(rows, brand) { return rows.filter(function (x) { return U.key(x.offer.brand) === U.key(brand); }); }
    function brandGap(brand) {
      // Its prices pass the rules but the plan cannot use them (too old, at a hidden shop, another unit) — or the rules exclude them.
      var own = ofBrand(ok, brand), counts = { old: 0, hidden: 0, unit: 0 };
      own.forEach(function (x) { var k = why(x); if (k) counts[k]++; });
      if (own.length) return 'no usable ' + brand + ' price (' + skipText(counts) + ')';
      var rows = ofBrand(r.rejected, brand);
      return rows.length ? 'no usable ' + brand + ' price (' + reasonOf(rows) + ')' : 'no ' + brand + ' price yet';
    }
    if (pref.exactBrand) {
      take(ok);
      if (!ok.length) out.reason = brandGap(pref.exactBrand);
      return out;
    }
    if (pref.mode === 'preferred' && pref.preferredBrand) {
      var mine = ok.filter(function (x) { return x.role === 'preferred'; });
      if (mine.some(function (x) { return !why(x); })) { take(mine); return out; }
      if (!pref.allowSubstitution) { out.reason = brandGap(pref.preferredBrand) + ' (substitutions off)'; return out; }
      take(ok);
      if (ok.length) {
        out.missingBrand = pref.preferredBrand; out.brandGap = brandGap(pref.preferredBrand);
        out.brandPriced = ofBrand(ok, pref.preferredBrand).length + ofBrand(r.rejected, pref.preferredBrand).length > 0;
      } else out.reason = reasonOf(r.rejected);
      return out;
    }
    take(ok);
    if (!ok.length) out.reason = reasonOf(r.rejected);
    return out;
  }

  /** Offers allowed in the plan (see planOffers). */
  function plannableOffers(product, offers, overrides, opts) { return planOffers(product, offers, overrides, opts).offers; }

  /** In 'preferred' mode, suggest an approved alternative when it saves at least 10% and 0.5 DT for the needed quantity.
      need: the list need { qty, base, count } — or a quantity in the comparison unit (one pack of your brand when omitted).
      Both sides are costed for that need (pack rounding, multi-buys) and must be measured in its unit: a price per pack of
      unknown size is never compared with a price per kg. Never for strict products, a brand chosen for this purchase,
      or when substitutions are off. */
  function recommendSubstitution(product, offers, need, overrides, opts) {
    var n = need && typeof need === 'object' ? need : null;
    var r = rankOffers(product, offers, overrides, Object.assign({}, opts || {}, { need: n }));
    var pref = r.pref;
    if (pref.mode !== 'preferred' || pref.exactBrand || !pref.allowSubstitution || !r.preferredBest || !r.alternativeBest) return null;
    var O = OPT(), usual = O.usualPack(product);
    if (!n) {
      var a0 = r.preferredBest.offer;
      var q = U.num(need) > 0 ? U.num(need) : a0.uses && a0.uses.base === r.base ? a0.uses.qty : a0.pack.base === r.base ? a0.pack.qty : usual && usual.base === r.base ? usual.qty : 1;
      n = { qty: q, base: r.base, count: null };
    }
    function cheapest(rows) {
      var top = null;
      rows.forEach(function (x) {
        if (unusable(x.offer, null, null, opts && opts.sellersById)) return; // too old, or at a shop hidden from plans
        var c = O.costFor(n, x.offer, usual);
        if (c && c.comparable && (!top || c.cost < top.c.cost - 1e-9)) top = { row: x, c: c };
      });
      return top;
    }
    var a = cheapest(r.accepted.filter(function (x) { return x.role === 'preferred'; }));
    var b = cheapest(r.accepted.filter(function (x) { return x.role !== 'preferred'; }));
    if (!a || !b) return null;
    var saving = a.c.cost - b.c.cost;
    if (!(saving > 0)) return null;
    var pct = saving / a.c.cost;
    if (pct < O.SWAP.pct - 1e-9 || saving < O.SWAP.dt - 1e-9) return null;
    return { from: a.row.offer, to: b.row.offer, pct: pct, saving: saving, base: r.base, need: n, fromCost: a.c.cost, toCost: b.c.cost };
  }

  /** Brands bought for each product, from the purchase lines: { productId: [brand, …] }. */
  function boughtBrandIndex(purchases) {
    var idx = {};
    (purchases || []).forEach(function (p) {
      if (!p || p.deleted) return;
      (p.lines || []).forEach(function (l) { if (l && l.productId && l.brand) (idx[l.productId] = idx[l.productId] || []).push(l.brand); });
    });
    return idx;
  }

  /** The household's usual quantity for a product { qty, unit }, used when an item is added without a quantity. */
  function defaultQty(product) {
    var p = (product && product.pref) || {};
    var q = U.num(p.preferredQty);
    if (!(q > 0)) return null;
    return { qty: q, unit: p.preferredUnit && UNITS.canon(p.preferredUnit) ? p.preferredUnit : (product.lastUnit || 'unit') };
  }
  /** The usual quantity in a base unit — restock quantities are in the stock's base, while the form keeps the unit typed:
      500 g is 0.5 kg; a count goes through the product's usual pack (2 jugs of 4.5 L = 9 L). base: the base wanted (any
      when omitted). Returns { qty, base }, or null without a usual quantity or when it cannot be said in that base. */
  function usualBase(product, base) {
    var d = defaultQty(product);
    if (!d) return null;
    var b = UNITS.toBase(d.qty, d.unit);
    if (!base || b.base === base) return { qty: b.qty, base: b.base };
    var pack = b.base === 'unit' || b.base === 'pack' ? OPT().usualPack(product) : null;
    return pack && pack.base === base ? { qty: b.qty * pack.qty, base: base } : null;
  }

  var api = {
    MODES: MODES, OTHER_UNIT: OTHER_UNIT, SKIP_TEXT: SKIP_TEXT, defaultPref: defaultPref, prefOf: prefOf, evaluateOffer: evaluateOffer, rankOffers: rankOffers,
    planOffers: planOffers, plannableOffers: plannableOffers, recommendSubstitution: recommendSubstitution, skipText: skipText,
    exclusionReason: exclusionReason, reasonText: reasonText, boughtBrandIndex: boughtBrandIndex, defaultQty: defaultQty, usualBase: usualBase
  };
  TS.prefs = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
