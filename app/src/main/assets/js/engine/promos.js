/* TuniSmart engine — promotion intelligence (upgrade, track C). Pure functions over an engine snapshot: no network, no DOM.
   Watched: the items of one list (not yet bought) and the products the household marked watchPromos (D13) — nothing else.
   Every promotion on their price records (any source: the household's own entries, receipts, official catalogues) is
   checked for: its dates and weekdays; a loyalty card (counted only once the household ticked "We qualify"); the quantity
   it makes the household buy against the need (a multi-buy or a big pack above the need counts only with bulk buys
   allowed and a known rate of use that finishes it before it goes off); the pack size and the normal price
   (P.evaluatePromotion: inflated "was" price, a smaller pack cheaper per unit); then the real saving against the best
   price the preferences accept elsewhere (PREF.planOffers / rankOffers: a substitute they forbid is never proposed).
   A promotion whose unit price is not below that price is a fake discount, listed with the reason. Nothing is invented:
   a deal with no price to compare says so.

   evaluate(snapshot, listId, { now, plan, upcoming }) → { deals, ignored, upcoming, byShop, checkedAt, watched, shops }
     deal = { productId, itemId, sellerId, recId, kind, title, text, unitPrice, regularUnit, altUnit, altSellerId, base, saving,
              pct, validFrom, validTo, validToAssumed, daysLeft, expiresSoon, days, loyalty, met, minQty, minPacks, needOk, qty,
              needQty, flags:[code], verdict:'genuine'|'weak'|'fake'|'unneeded'|'conditional'|'upcoming', reason, score,
              refKind:'alternative'|'history'|'shelf'|'claimed'|null, status, onList, essential, tags:[text], checkedAt, url }
     byShop = [{ sellerId, deals, saving, trip, verdict:{ worth, net, text }, usual, heavyKg }]
     opts.upcoming: TS.pricefeed.upcomingFor (a function of product ids) or an array of feed cache items (D4: promotions
     that have not started are never price records).
   tagFor(item, snapshot) → { text, kind:'deal'|'weak' } | null      the chip on a Lists row (memoised per snapshot)
   checkFor(productId, snapshot, opts) → { productId, itemId, checks:[{ …, lines:[{ label, text, ok }] }], text }
     html-free data for the item sheet's "Promotion check" (validity, card, quantity, real saving vs the best alternative). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  function need(name, path) { return TS[name] || (typeof require === 'function' ? require(path) : null); }
  var U = need('util', '../core/util.js');
  var UNITS = need('units', './units.js');
  var CAT = need('catalog', './catalog.js');
  var P = need('prices', './prices.js');
  var PREF = need('prefs', './preferences.js');
  var INV = need('inventory', './inventory.js');
  var O = need('optimizer', './optimizer.js');
  /** The engine facade loads before this file in the app; looked up when used (Node may load this file alone). */
  function ENG() { return TS.engine || (typeof require === 'function' ? require('./engine.js') : null); }

  /** Kinds whose current prices are references (D9: official prices count like verified ones and receipts). */
  var VERIFIED = { verified: 1, receipt: 1, official: 1 };
  var SOON_DAYS = 2;        // "expiring soon": the last day is today or within two days
  var GENUINE_PCT = 0.05;   // a genuine deal is at least 5 % below the price it is compared with (as P.evaluatePromotion)
  var MIN_SAVING = 0.05;    // DT: below this a promotion is not listed as a deal
  var EPS = 1e-9;

  function alive(a) { return (a || []).filter(function (d) { return d && !d.deleted; }); }
  function byId(a) { var m = {}; alive(a).forEach(function (d) { m[d.id] = d; }); return m; }
  function iso(d) { return U.isoDate(d); }
  function dt(n) { return U.dt(n); }
  function dt2(n) { return U.dt(n, 2); }
  function unitLabel(v, base) { return UNITS.unitPriceLabels(v, base)[0] || U.dt(v); }
  function trim(n, d) { return String(U.round(n, d === undefined ? 1 : d)).replace(/\.0+$/, ''); }
  function shopName(sellers, id) { var s = sellers[id]; return s ? s.name : 'another shop'; }
  function cap(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
  function overridesOf(item, product) {
    var E = ENG();
    // Track A1 extends E.overridesFor (variant and pack picked; the product tells whether a picked size clashes with its
    // own limits); without it, the brand typed for this purchase as before.
    if (E && E.overridesFor) return E.overridesFor(item, product);
    return item && item.brandOverride ? { exactBrand: item.brandOverride } : null;
  }

  // ------------------------------------------------------------------ validity
  /** First day of a record's promotion: its own start, else the start of the price it is on (a weekly catalogue) — as the
      price module reads it (track A2b's promoStart). */
  function startOf(rec) {
    var p = rec && rec.promo, v = (p && p.validFrom) || (rec && rec.validFrom);
    return v ? iso(v) : null;
  }
  /** promo.days: weekdays 0..6 (0 = Sunday) when the offer is only valid those days (single-day catalogue offers). */
  function dayOk(p, date) {
    var days = p && p.days;
    if (!days || !days.length) return true;
    var wd = U.parseDate(date).getDay();
    for (var i = 0; i < days.length; i++) if (Number(days[i]) === wd) return true;
    return false;
  }
  var WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  function daysText(p) {
    if (!p || !p.days || !p.days.length) return '';
    return p.days.map(function (d) { return WEEKDAYS[Number(d)] || ''; }).filter(Boolean).join(', ') + ' only';
  }
  /** Valid today: P.promoActive (its dates or the default window), not before its first day, on one of its weekdays.
      (Track A2b moves the first-day and weekday rules into P.promoActive; they are checked here as well.) */
  function validNow(rec, now, category) {
    if (!rec || !rec.promo || !rec.promo.kind || !P.promoActive(rec, now, category)) return false;
    var st = startOf(rec);
    if (st && st > iso(now)) return false;
    return dayOk(rec.promo, now);
  }
  /** The next day the promotion is valid (from today, or from tomorrow), within its dates; null when there is none. */
  function nextDay(rec, now, category, fromTomorrow) {
    var p = rec && rec.promo;
    if (!p || !p.kind) return null;
    var end = p.expires ? iso(p.expires) : null;
    var d = U.parseDate(iso(now));
    if (fromTomorrow) d = U.addDays(d, 1);
    var st = startOf(rec);
    if (st && iso(d) < st) d = U.parseDate(st);
    for (var i = 0; i < 31; i++) {
      var x = iso(U.addDays(d, i));
      if (end && x > end) return null;
      if (dayOk(p, x)) return x;
    }
    return null;
  }
  /** First day of a promotion that is not valid today but will be (a first day ahead, or another weekday); else null. */
  function upcomingDay(rec, now, category) {
    var p = rec && rec.promo;
    if (!p || !p.kind || validNow(rec, now, category)) return null;
    var st = startOf(rec), today = iso(now);
    if (p.expires && iso(p.expires) < today) return null;
    if (st && st > today) return nextDay(rec, now, category, false) || st;
    if (P.promoUpcoming && P.promoUpcoming(rec, now)) return nextDay(rec, now, category, false);
    if (p.days && p.days.length && !dayOk(p, now) && P.promoActive(Object.assign({}, rec, { promo: Object.assign({}, p, { days: null, validFrom: null }) }), now, category)) {
      return nextDay(rec, now, category, true);
    }
    return null;
  }
  function validityOf(rec, category, now, from) {
    var p = rec.promo || {}, end = P.promoEnd(rec, category);
    var to = end ? end.date : null, left = to ? U.daysBetween(from || now, to) : null;
    return { validFrom: startOf(rec), validTo: to, validToAssumed: !!(end && end.assumed), daysLeft: left,
      expiresSoon: !!(to && !(end && end.assumed) && left !== null && left >= 0 && left <= SOON_DAYS), days: p.days && p.days.length ? p.days.slice() : null };
  }

  // ------------------------------------------------------------------ quantities
  /** Quantity bought with a cost (O.costFor) in the need's unit, or null when it cannot be measured in it. */
  function measured(c, o, need, usual) {
    if (!c) return null;
    if (o.uses && need.base === o.uses.base) return c.packs * o.uses.qty;
    if (c.sizeAssumed && usual) return c.packs * usual.qty;
    if (need.base === 'pack') return c.packs;
    if (o.pack.base === need.base) return c.bought;
    return null;
  }
  /** One pack of an offer in the need's unit (washes, the usual pack for a pack of unknown size, its own size). */
  function packMeasure(o, need, usual) {
    if (o.uses && need.base === o.uses.base) return o.uses.qty;
    if (o.pack.base === 'pack' && !o.loose && usual && usual.base === need.base) return usual.qty;
    if (need.base === 'pack') return 1;
    if (o.pack.base === need.base) return o.pack.qty;
    return null;
  }
  /** A need of exactly `packs` packs of an offer (to cost a multi-buy at its quantity). */
  function packsNeed(o, need, usual, packs) {
    var m = packMeasure(o, need, usual);
    return { qty: packs * (m || 1), base: m ? need.base : o.pack.base, count: packs };
  }
  function qtyText(q, base) { return UNITS.fmtBase(U.round(q, 3), base); }

  // ------------------------------------------------------------------ offer wording
  /** "the shop’s −30%" when the normal price was worked out by a connector from a published percentage (refFrom 'pct'), else null. */
  function claimWords(rec) {
    var p = rec.promo || {};
    if (p.refFrom !== 'pct') return null;
    var r = U.num(p.refPrice, 0), pr = U.num(rec.price, 0), pc = r > 0 && pr > 0 ? Math.round((r - pr) / r * 100) : 0;
    return pc > 0 ? 'the shop’s −' + pc + '%' : 'the shop’s percentage';
  }
  function offerWords(rec) {
    var p = rec.promo || {}, price = U.num(rec.price, 0), ref = U.num(p.refPrice, 0);
    if (p.kind === 'multibuy' && U.num(p.multiQty) > 0 && U.num(p.multiPrice) > 0) return p.multiQty + ' for ' + dt(U.num(p.multiPrice));
    if (p.kind === 'bxgy' && U.num(p.buy) > 0) return 'Buy ' + p.buy + ' get ' + U.num(p.get, 1) + ' free';
    if (p.kind === 'second') return '2nd at −' + U.num(p.pct, 50) + '%';
    var pct = ref > price && price > 0 ? Math.round((ref - price) / ref * 100) : 0;
    var card = p.kind === 'conditional' ? (P.conditionText(p.condition) || p.loyalty || 'a card') : '';
    if (pct) return '−' + pct + '%' + (card ? ' with ' + card : '') + ' · ' + dt(price) + ' instead of ' + dt(ref);
    return (card ? 'Card price (' + card + ')' : 'Reduced price') + ' · ' + dt(price);
  }
  /** The offer in a few words, before the comparison: "−25%", "−20% with the Carrefour card", "3 for 8.000 DT". */
  function headWords(rec) {
    var p = rec.promo || {}, price = U.num(rec.price, 0), ref = U.num(p.refPrice, 0);
    if (p.kind === 'multibuy' || p.kind === 'bxgy' || p.kind === 'second') return offerWords(rec);
    var pct = ref > price && price > 0 ? Math.round((ref - price) / ref * 100) : 0;
    var card = p.kind === 'conditional' ? (P.conditionText(p.condition) || p.loyalty || 'a card') : '';
    return pct ? '−' + pct + '%' + (card ? ' with ' + card : '') : card ? 'Card price (' + card + ')' : 'Reduced price';
  }
  /** Short label for a Lists chip: as the shop advertises it. */
  function tagWords(rec) {
    var p = rec.promo || {}, price = U.num(rec.price, 0), ref = U.num(p.refPrice, 0);
    if (p.kind === 'multibuy' && U.num(p.multiQty) > 0) return p.multiQty + ' for ' + trim(U.num(p.multiPrice), 3) + ' DT';
    if (p.kind === 'bxgy' && U.num(p.buy) > 0) return 'Buy ' + p.buy + ' get ' + U.num(p.get, 1);
    if (p.kind === 'second') return '2nd −' + U.num(p.pct, 50) + '%';
    if (ref > price && price > 0) return '−' + Math.round((ref - price) / ref * 100) + '%';
    return p.kind === 'conditional' ? 'Card price' : 'Promo';
  }
  function titleOf(product, d) {
    var rec = d.rec || {};
    if (rec.title) return String(rec.title);
    var name = product.name || '', parts = [name];
    if (d.brand && U.key(name).indexOf(U.key(d.brand)) === -1) parts.push(d.brand);
    if (d.variant && U.key(name).indexOf(U.key(d.variant)) === -1) parts.push(d.variant);
    if (!d.loose && d.pack && d.pack.base !== 'pack' && !(d.pack.base === 'unit' && d.pack.qty === 1)) parts.push(UNITS.fmtBase(d.pack.qty, d.pack.base));
    return parts.join(' ');
  }

  // ------------------------------------------------------------------ one product
  /** The item to judge a product on: its list item, or (watched only) its usual quantity or one usual unit. */
  function itemFor(product, item) {
    if (item) return item;
    var dq = PREF.defaultQty(product);
    return { id: null, qty: dq ? dq.qty : 1, unit: dq ? dq.unit : (product.lastUnit || CAT.category(product.category).unit || 'unit') };
  }

  /** Best acceptable alternatives to a promotion: what the plan would buy without it (its preferences, shops in plans,
      prices it may rest on — current ones first), each costed for the need. { all, regular } rows { offer, unit, sellerId }. */
  function alternatives(d, J) {
    // The promotion itself is left out; the same pack's regular price at that shop stays (a card price not confirmed).
    var others = J.offers.filter(function (o) { return o !== d && !(o.id === d.id && !o.derived) && !J.notYet[o.id]; });
    var planSet = PREF.planOffers(J.product, others, J.ov, J.prefOpts).offers;
    var rows = [];
    planSet.forEach(function (o) {
      var sh = J.sellers[o.sellerId];
      if (!sh || sh.disabled || !O.isPlannable(o)) return;
      // A tag's "was" price (all that is left of an ended reduced price) is the shop's claim: never a price to measure
      // a saving against, nor a "normal price" (app-map 5.1).
      if (o.status && o.status.claim) return;
      var c = O.costFor(J.need, o, J.usual), q = measured(c, o, J.need, J.usual);
      if (!c || !(q > 0)) return;
      rows.push({ offer: o, unit: c.cost / q, sellerId: o.sellerId, current: !!(o.status && o.status.current) });
    });
    var cur = rows.filter(function (r) { return r.current; });
    if (cur.length) rows = cur;
    rows.sort(function (a, b) { return a.unit - b.unit || (b.offer.status.weight || 0) - (a.offer.status.weight || 0); });
    return { all: rows[0] || null, regular: rows.filter(function (r) { return !r.offer.promo; })[0] || null };
  }

  /** Judges one promotional offer d (its promotion counted as valid) for a product context J. */
  function judge(d, J, why) {
    var rec = d.rec || {}, p = rec.promo || {};
    var base = J.need.base, flags = [], tags = [];
    var res = { productId: J.product.id, itemId: J.item ? J.item.id : null, onList: J.onList, sellerId: d.sellerId, recId: rec.id || d.id,
      kind: p.kind || null, title: titleOf(J.product, d), essential: CAT.isEssential(J.product), status: d.status, base: base,
      loyalty: p.kind === 'conditional' ? (p.loyalty || P.conditionText(p.condition) || 'a card or minimum spend') : (p.loyalty || null),
      met: p.kind === 'conditional' ? !!p.met : null, minQty: U.num(p.minQty, null), minPacks: d.minPacks || 1, flags: flags, tags: tags,
      checkedAt: rec.checkedAt || null, url: rec.url || null, feed: rec.feed || null,
      unitPrice: null, regularUnit: null, altUnit: null, altSellerId: null, saving: null, pct: null, qty: null, needQty: J.need.qty,
      needOk: true, refKind: null, firm: false, verdict: 'weak', reason: '', text: offerWords(rec), offer: offerWords(rec), tag: tagWords(rec) };
    Object.assign(res, validityOf(rec, J.product.category, J.now, why && why.from));
    if (res.loyalty && p.kind === 'conditional') tags.push('card');
    if (res.days) flags.push('weekdays');
    if (res.expiresSoon) flags.push('expires-soon');
    function out(verdict, reason) { res.verdict = verdict; res.reason = reason; return res; }

    // The cost of the need with the promotion.
    var c = O.costFor(J.need, d, J.usual), q0 = measured(c, d, J.need, J.usual);
    if (!c || !(q0 > 0)) return out('weak', 'Pack size unknown — the saving can’t be checked. Set its size in the price.');
    var alt = alternatives(d, J);
    var ev = P.evaluatePromotion(d, { now: J.now, records: J.records, need: J.need, otherOffers: J.acceptedOffers, category: J.product.category,
      consumptionPerDay: J.rate.perDay, shelfLifeDays: J.shelf });
    ev.flags.forEach(function (f) { if (flags.indexOf(f.code) === -1) flags.push(f.code); });
    var flag = function (code) { return ev.flags.filter(function (f) { return f.code === code; })[0] || null; };

    // The quantity the promotion makes the household buy: a multi-buy below its quantity, or a pack far above the need,
    // is judged as a stock-up — only with bulk buys allowed, nothing much at home and a rate of use that finishes it in time.
    var take = c, qTake = q0, minPacks = d.minPacks || 1, overbuy = null;
    if (minPacks > c.packs) {
      take = O.costFor(packsNeed(d, J.need, J.usual, minPacks), d, J.usual);
      qTake = measured(take, d, packsNeed(d, J.need, J.usual, minPacks), J.usual);
      overbuy = 'multi';
    } else if (base !== 'pack' && q0 > J.need.qty * 2 - EPS && q0 - J.need.qty > EPS && (!alt.all || q0 > measured(O.costFor(J.need, alt.all.offer, J.usual), alt.all.offer, J.need, J.usual) + EPS)) {
      overbuy = 'pack';
    }
    if (!take || !(qTake > 0)) return out('weak', 'The offer can’t be costed for your quantity.');
    var unitPaid = take.cost / qTake;
    res.unitPrice = unitPaid; res.qty = qTake; res.packs = take.packs;
    var pm = packMeasure(d, J.need, J.usual), regPack = P.regularPackPrice(rec);
    res.regularUnit = pm && regPack > 0 ? regPack / pm : null;
    if (overbuy) {
      var needTxt = overbuy === 'multi' ? 'Requires buying ' + minPacks + ' (you need ' + c.packs + ')' : 'The ' + qtyText(q0, base) + ' pack is more than you need (' + qtyText(J.need.qty, base) + ')';
      var useDays = J.rate.perDay > 0 && (!J.rate.base || J.rate.base === d.pack.base) ? (take.packs * d.pack.qty) / J.rate.perDay : null;
      var shelf = rec.bestBefore ? U.daysBetween(J.now, rec.bestBefore) : J.shelf;
      var waste = useDays === null || !shelf ? null : useDays > shelf;
      res.needOk = false;
      if (!J.pref.allowBulk) return out('unneeded', needTxt + ' — bulk buys are off for this product.');
      if (J.stock && J.stock.level === 'plenty') return out('unneeded', needTxt + ' and you have plenty at home — buying more would not save money.');
      if (waste === null) return out('unneeded', needTxt + ' — not counted: how fast you use it is not known yet.');
      if (waste) return out('unneeded', needTxt + ' — the extra would likely go off before you use it.');
      res.needOk = true;
      flags.push('stock-up');
      tags.push(overbuy === 'multi' ? 'buy ' + minPacks : 'big pack');
      var week = J.rate.perDay * 7;
      res.needText = needTxt.replace(/^Requires buying/, 'Buy') + '; you use about ' + qtyText(week, d.pack.base) + ' a week, so the extra is used before it goes off';
    }

    // The price it is compared with: the best price the preferences accept elsewhere; else what the household usually pays
    // for this brand; else the shelf's regular price (multi-buys, card labels); else only the "was" price the tag claims.
    var refUnit = null, refKind = null, refSeller = null;
    if (alt.all) { refUnit = alt.all.unit; refKind = 'alternative'; refSeller = alt.all.sellerId; }
    // (the usual price per unit of the pack, times the pack, per unit of the need)
    else if (ev.baselineUnit && pm) { refUnit = ev.baselineUnit * d.pack.qty / pm; refKind = 'history'; }
    // (the shelf price of a multi-buy, the price without the card, or an official regular price, D9)
    // (a normal price a connector worked out from the price and a published percentage — refFrom 'pct', B2 — was never seen
    // on a shelf: it is the shop's own claim, like the "was" price on a tag, so it is shown and never counted)
    else if (res.regularUnit && p.refFrom !== 'pct' && (p.kind === 'multibuy' || p.kind === 'bxgy' || p.kind === 'second' || p.kind === 'conditional' || (d.status && d.status.kind === 'official') || rec.source === 'official')) { refUnit = res.regularUnit; refKind = 'shelf'; }
    else if (res.regularUnit && U.num(p.refPrice) > 0) { refUnit = res.regularUnit; refKind = 'claimed'; res.claimFrom = claimWords(rec); flags.push('claimed-reference'); }
    res.refKind = refKind; res.altSellerId = refSeller; res.altUnit = refUnit;
    if (alt.all) res.altCurrent = alt.all.current;
    var shopWord = refSeller ? shopName(J.sellers, refSeller) : '';
    if (refUnit === null) return out('weak', 'No normal price known — the saving can’t be checked.');

    // Fake discounts: not below the best normal price elsewhere, or below a "was" price that is itself inflated.
    if (alt.regular && unitPaid >= alt.regular.unit - EPS) {
      return out('fake', 'Still dearer per ' + unitWord(base) + ' than ' + shopName(J.sellers, alt.regular.sellerId) + (alt.regular.current ? '’s normal price (' : '’s last recorded price (') +
        unitLabel(unitPaid, base) + ' vs ' + unitLabel(alt.regular.unit, base) + ') — not a real saving.');
    }
    var larger = flag('larger-pack-worse');
    if (larger && !(ev.realSavingPct >= GENUINE_PCT)) return out('fake', larger.text);
    // A "was" price above what the household usually pays is misleading unless the price is still clearly below usual.
    var inflated = flag('inflated-reference');
    if (inflated && refKind !== 'alternative' && !(ev.realSavingPct >= GENUINE_PCT)) return out('fake', inflated.text);
    if (refKind === 'history' && unitPaid >= refUnit - EPS) return out('fake', 'Not below what you usually pay (' + unitLabel(refUnit, base) + ') — not a real saving.');
    if (refKind === 'shelf' && unitPaid >= refUnit - EPS) return out('fake', 'The offer costs as much per ' + unitWord(base) + ' as the normal shelf price.');
    if (alt.all && unitPaid >= alt.all.unit - EPS) {
      return out('weak', 'Cheaper with the promotion at ' + shopWord + ' (' + unitLabel(alt.all.unit, base) + ').');
    }

    var saving = qTake * (refUnit - unitPaid), pct = (refUnit - unitPaid) / refUnit;
    res.saving = saving; res.pct = pct;
    // One pack is one unit of the need: pack prices ("each" for multi-buys); otherwise prices per kg, L, wash…
    var one = pm !== null && Math.abs(pm - 1) < EPS, multi = p.kind === 'multibuy' || p.kind === 'bxgy' || p.kind === 'second';
    var lab = function (v) { return one ? dt(v) + (multi ? ' each' : '') : unitLabel(v, base); };
    res.text = headWords(rec) + ' · ' + lab(unitPaid) + ' instead of ' + (refKind === 'history' ? 'the usual ' + lab(refUnit) : lab(refUnit) +
      (refKind === 'alternative' ? (refSeller === d.sellerId ? ' normally' : ' at ' + shopWord) : refKind === 'claimed' ? (res.claimFrom ? ' (worked out from ' + res.claimFrom + ')' : ' (the shop’s “was” price)') : ' normally')) +
      (res.needText ? ' · ' + res.needText : '');
    if (saving < MIN_SAVING - EPS) return out('weak', 'Saves only ' + dt2(Math.max(0, saving)) + (shopWord ? ' against ' + shopWord : '') + '.');
    // Only the tag's own "was" price to compare with: what it claims is shown, never counted.
    if (refKind === 'claimed') return out('weak', 'No other price recorded for it — the saving is only what ' + (res.claimFrom || 'the tag') + ' claims, so it is not counted.');
    var current = !!(d.status && d.status.current);
    if (!current) flags.push('old-price');
    // The price it is compared with must be current too: a saving measured against an old or estimated price elsewhere
    // is shown with "≈" and never called genuine.
    var refFirm = refKind !== 'alternative' || !!alt.all.current;
    if (!refFirm) flags.push('old-reference');
    res.firm = current && refFirm;
    // Cheaper than the alternative but not below what the household usually pays for this brand: a small deal at most.
    var aboveUsual = refKind === 'alternative' && ev.verdict === 'not-a-deal' && ev.baselineUnit && !larger;
    // (an inflated tag says nothing against a saving measured on another shop's real price: flagged, still genuine)
    var misled = inflated && refKind !== 'alternative';
    var genuine = refKind !== 'claimed' && pct >= GENUINE_PCT - EPS && current && refFirm && ev.verdict !== 'risky' && !misled && !larger && !aboveUsual;
    var refStatus = !refFirm && alt.all.offer.status ? alt.all.offer.status : null;
    res.counted = true;
    return out(genuine ? 'genuine' : 'weak', genuine ? '' : misled ? inflated.text : !current ? 'The promotion’s price is not current (' + (d.status ? d.status.label : 'old') + ').' :
      !refFirm ? 'Compared with ' + (refStatus && refStatus.kind === 'estimate' ? 'an estimated price' : 'an older price') + ' at ' + shopWord +
        (refStatus && refStatus.label ? ' (' + refStatus.label + ')' : '') + ' — the saving is not confirmed.' :
      aboveUsual ? 'Not below what you usually pay for this brand.' :
        ev.verdict === 'risky' ? 'A deal, but some of it may go to waste.' : pct < GENUINE_PCT ? 'A small saving (' + Math.round(pct * 100) + '%).' : '');
  }
  function unitWord(base) { return { kg: 'kg', l: 'L', unit: 'unit', pack: 'pack', wash: 'wash', use: 'use' }[base] || base; }

  /** A promotion record (or feed item) that has not started, judged as of its first day against today's prices. */
  function judgeUpcoming(rec, day, J) {
    var at = U.parseDate(day);
    var d = P.toOffer(rec, at, J.product.category);
    if (!d.promo) { d.promo = rec.promo; d.minPacks = P.promoMinPacks(rec); d.effPackPrice = P.effectivePackPrice(rec); d.unitPrice = d.effPackPrice / d.pack.qty; if (d.uses) d.perUse = d.effPackPrice / d.uses.qty; }
    d.status = P.status(rec, J.now, J.product.category);
    var ev0 = PREF.evaluateOffer(d, J.product, J.ov, J.common, { bought: J.bought });
    if (!ev0.ok) return null;
    var r = judge(d, J, { from: J.now });
    if (!r.counted) return null; // an offer that will not save money is not announced
    r.counted = false;
    r.firm = false;
    // (once the price module knows first days, a record that has not started reads "Not active yet", not current: not an old price)
    r.flags = r.flags.filter(function (f) { return f !== 'old-price'; });
    r.upcomingFrom = day;
    r.verdict = 'upcoming';
    r.reason = 'From ' + P.dayLabel(day) + ' — not active yet, not counted.';
    r.expiresSoon = false;
    return r;
  }

  function productContext(w, env) {
    var product = w.product, item = w.item, now = env.now, category = product.category;
    var records = (ENG().pricesByProduct(env.s)[product.id] || []).filter(function (r) { return r && !r.deleted; });
    var offers = P.latestOffers(records, now, category);
    var it = itemFor(product, item), ov = overridesOf(item, product);
    var prefOpts = { need: O.needOf(it, product, offers), bought: env.bought[product.id] || [], sellersById: env.sellers };
    var recById = {};
    records.forEach(function (r) { recById[r.id] = r; });
    // Offers whose promotion is not valid today (a first day ahead, another weekday) are neither deals nor alternatives
    // until the price module knows those rules (track A2b); their regular price is not known here.
    var notYet = {};
    offers.forEach(function (o) { var r = recById[o.id]; if (o.promo && r && r.promo && !validNow(r, now, category)) notYet[o.id] = true; });
    return { product: product, item: item, onList: w.onList, now: now, records: records, offers: offers, recById: recById, ov: ov, prefOpts: prefOpts,
      need: prefOpts.need, bought: prefOpts.bought, usual: O.usualPack(product), pref: PREF.prefOf(product, ov), common: P.comparableBase(offers),
      acceptedOffers: PREF.rankOffers(product, offers, ov).accepted.map(function (x) { return x.offer; }), notYet: notYet,
      rate: INV.consumptionRate(product, env.ctx), shelf: U.num(product.shelfLifeDays, 0) || CAT.category(category).shelfLifeDays,
      stock: INV.duplicateCheck(product, env.inventory, env.ctx), sellers: env.sellers };
  }

  function judgeProduct(w, env) {
    var out = { deals: [], ignored: [], upcoming: [], rejected: [] };
    if (!(ENG().pricesByProduct(env.s)[w.product.id] || []).length) return out; // nothing recorded: nothing to judge
    var J = productContext(w, env);
    if (!J.records.length) return out;
    var cat = J.product.category, seen = {};
    J.offers.forEach(function (o) {
      var sh = J.sellers[o.sellerId];
      if (!sh || sh.disabled) return;
      var stored = J.recById[o.id];
      if (stored) seen[stored.id] = true;
      // Not started yet (first day ahead, another weekday): announced as upcoming, never counted.
      var up = stored ? upcomingDay(stored, J.now, cat) : null;
      if (up) { var u = judgeUpcoming(stored, up, J); if (u) out.upcoming.push(u); return; }
      var d = null, cond = null;
      if (o.ifQualified) {
        // A card / minimum-spend price the household has not confirmed: what it would save, never counted.
        var rq = J.recById[o.ifQualified.recId];
        if (!rq || !validNow(rq, J.now, cat)) return;
        d = P.toOffer(Object.assign({}, rq, { promo: Object.assign({}, rq.promo, { met: true }) }), J.now, cat);
        cond = 'unmet';
      } else if (o.promo && o.promo.kind && !o.derived) {
        if (!stored || !validNow(stored, J.now, cat)) return;
        d = o;
        if (o.conditionAssumed) cond = 'assumed';
      }
      if (!d) return; // a regular price (or a promotion that ended): only an alternative
      if (!O.isPlannable(d)) return;
      var ok = PREF.evaluateOffer(d, J.product, J.ov, J.common, { bought: J.bought });
      if (!ok.ok) { out.rejected.push({ productId: J.product.id, sellerId: d.sellerId, recId: d.id, title: titleOf(J.product, d), reasons: ok.reasons }); return; }
      var r = judge(d, J);
      if (r.counted && J.pref.mode === 'preferred' && J.pref.preferredBrand && U.key(d.brand) !== U.key(J.pref.preferredBrand)) {
        r.flags.push('other-brand'); r.tags.push('other brand');
      }
      if (cond) {
        // Not confirmed: what it would save, never counted; one that would not save anything keeps its own reason.
        var card = r.loyalty || 'a card or minimum spend';
        r.met = false;
        if (r.counted) {
          r.verdict = 'conditional';
          r.reason = 'Only with ' + card + ': would save ' + dt2(r.saving) +
            (cond === 'assumed' ? ' — no regular price recorded; tick “We qualify” on this price if you have it.' : ' — tick “We qualify” on this price to count it.');
        } else r.reason = 'With ' + card + ': ' + r.reason.charAt(0).toLowerCase() + r.reason.slice(1);
        r.counted = false;
      }
      if (r.counted) out.deals.push(r); else out.ignored.push(r);
    });
    // Promotions recorded ahead of their first day (the price form's "Promotion starts"): once the price module knows first
    // days (track A2b) they are no offers at all (P.latestOffers leaves them out), so they are looked for among the records
    // too — the latest one per pack and first day, at a shop in plans.
    var today = iso(J.now), ahead = {};
    J.records.forEach(function (r) {
      if (seen[r.id] || !r.promo || !r.promo.kind || !(U.num(r.price, 0) > 0)) return;
      var sh = J.sellers[r.sellerId], st = startOf(r);
      if (!sh || sh.disabled || !st || st <= today) return;
      var k = P.offerKey(r) + '|' + st, cur = ahead[k];
      if (!cur || String(r.date || '') > String(cur.date || '') || (String(r.date || '') === String(cur.date || '') && Number(r.createdAt || 0) > Number(cur.createdAt || 0))) ahead[k] = r;
    });
    Object.keys(ahead).forEach(function (k) {
      var r = ahead[k], day = upcomingDay(r, J.now, cat), u = day ? judgeUpcoming(r, day, J) : null;
      if (u) out.upcoming.push(u);
    });
    return out;
  }

  // ------------------------------------------------------------------ the list
  /** (28/12) Products running low at home (TS.inventory.lowStock), by id: { coverageDays, estimated }. */
  function lowOf(s, now) {
    var INV = need('inventory', './inventory.js'), out = {};
    if (!INV || !INV.lowStock) return out;
    var inventory = alive(s.inventory), ctx = { now: now, purchases: alive(s.purchases), events: alive(s.events), household: s.household || {}, products: alive(s.products), inventory: inventory };
    try { INV.lowStock(alive(s.products), inventory, ctx).forEach(function (x) { out[x.product.id] = { coverageDays: x.coverageDays, estimated: !!x.estimated }; }); } catch (e) { /* nothing known to be low */ }
    return out;
  }
  function watchedOf(s, listId, now) {
    var products = byId(s.products), chosen = {}, order = [];
    // Items still to buy (one per product); those already in the trolley are no longer looked at.
    alive(s.listItems).forEach(function (it) {
      if (it.listId !== listId || it.purchased || it.done || !it.productId || !products[it.productId] || chosen[it.productId]) return;
      chosen[it.productId] = it; order.push(it.productId);
    });
    var out = order.map(function (pid) { return { product: products[pid], item: chosen[pid], onList: true }; });
    // (28/12) then what is running low at home and not on the list: its promotions are said, with "low at home"
    var low = lowOf(s, now || new Date());
    alive(s.products).forEach(function (p) { if (low[p.id] && !chosen[p.id]) { chosen[p.id] = true; out.push({ product: p, item: null, onList: false, low: low[p.id] }); } });
    alive(s.products).forEach(function (p) { if (p.watchPromos === true && !chosen[p.id]) out.push({ product: p, item: null, onList: false }); });
    return out;
  }
  function envOf(s, now) {
    var hh = s.household || {}, inventory = alive(s.inventory);
    return { s: s, now: now, sellers: byId(s.sellers), inventory: inventory, bought: PREF.boughtBrandIndex(alive(s.purchases)),
      ctx: { now: now, purchases: alive(s.purchases), events: alive(s.events), household: hh, products: alive(s.products), inventory: inventory } };
  }
  function scoreOf(d, atShop) {
    var pct = Math.max(0, Math.min(1, d.pct || 0));
    return (d.saving || 0) * (1 + pct) * (d.essential ? 1.25 : 1) * (d.onList ? 1.5 : d.lowAtHome ? 1 : 0.5) * (1 + 0.15 * Math.max(0, atShop - 1)) *
      (d.expiresSoon ? 1.15 : 1) * (d.verdict === 'genuine' ? 1.2 : 0.85);
  }
  function rank(deals) {
    var at = {};
    deals.forEach(function (d) { at[d.sellerId] = (at[d.sellerId] || 0) + 1; });
    deals.forEach(function (d) { d.score = scoreOf(d, at[d.sellerId]); d.shopDeals = at[d.sellerId]; });
    return deals.sort(function (a, b) {
      return b.score - a.score || b.saving - a.saving || (a.daysLeft === null ? 99 : a.daysLeft) - (b.daysLeft === null ? 99 : b.daysLeft);
    });
  }
  function core(s, watched, now) {
    var env = envOf(s, now), deals = [], ignored = [], upcoming = [], rejected = [], shops = {};
    watched.forEach(function (w) {
      var r = judgeProduct(w, env);
      if (w.low) [r.deals, r.ignored, r.upcoming].forEach(function (l) { l.forEach(function (d) { d.lowAtHome = true; d.lowDays = w.low.coverageDays; }); });
      deals = deals.concat(r.deals); ignored = ignored.concat(r.ignored); upcoming = upcoming.concat(r.upcoming); rejected = rejected.concat(r.rejected);
      (ENG().pricesByProduct(s)[w.product.id] || []).forEach(function (x) { if (x && !x.deleted && env.sellers[x.sellerId]) shops[x.sellerId] = 1; });
    });
    var checked = null;
    deals.concat(ignored).forEach(function (d) { if (d.checkedAt && (!checked || String(d.checkedAt) > checked)) checked = String(d.checkedAt); });
    // Not counted, most useful first: a card deal to confirm, a misleading discount, a multi-buy not needed, then the rest.
    var order = { conditional: 0, fake: 1, unneeded: 2 };
    var ord = function (d) { return order[d.verdict] === undefined ? 3 : order[d.verdict]; };
    ignored.sort(function (a, b) { return ord(a) - ord(b) || (b.saving || 0) - (a.saving || 0) || (b.onList ? 1 : 0) - (a.onList ? 1 : 0); });
    upcoming.sort(function (a, b) { return String(a.upcomingFrom).localeCompare(String(b.upcomingFrom)) || (b.saving || 0) - (a.saving || 0); });
    return { deals: rank(deals), ignored: ignored, upcoming: upcoming, rejected: rejected, checkedAt: checked, watched: watched, shops: Object.keys(shops).length, env: env };
  }

  // Memoised per snapshot (store arrays are cached until their collection changes), list and day.
  var memo = { key: null, val: null };
  function keyOf(s, listId, now) {
    var k = [listId, iso(now), s.household];
    ['products', 'sellers', 'prices', 'listItems', 'inventory', 'purchases', 'events'].forEach(function (c) { k.push(s[c]); k.push(s[c] ? s[c].length : 0); });
    return k;
  }
  function same(a, b) { if (!a || !b || a.length !== b.length) return false; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
  function coreFor(s, listId, now) {
    var k = keyOf(s, listId, now);
    if (same(k, memo.key)) return memo.val;
    var v = core(s, watchedOf(s, listId, now), now);
    memo = { key: k, val: v };
    return v;
  }

  /** Upcoming promotions from the feed caches (never price records before they start, D4), for the watched products. */
  function feedUpcoming(c, source) {
    if (!source) return [];
    var ids = c.watched.map(function (w) { return w.product.id; }), byPid = {};
    c.watched.forEach(function (w) { byPid[w.product.id] = w; });
    function get(list) { try { var x = typeof source === 'function' ? source(list) : source; return Array.isArray(x) ? x : []; } catch (e) { return []; } }
    var items = [];
    if (typeof source === 'function') {
      var all = get(ids);
      if (all.every(function (x) { return x && x.productId; }) || ids.length <= 1) items = all.map(function (x) { return x && !x.productId && ids.length === 1 ? Object.assign({ productId: ids[0] }, x) : x; });
      else ids.forEach(function (pid) { get([pid]).forEach(function (x) { if (x) items.push(x.productId ? x : Object.assign({ productId: pid }, x)); }); });
    } else items = get(null);
    var out = [], seen = {}, today = iso(c.env.now), ctxCache = {};
    items.forEach(function (x) {
      var w = x && byPid[x.productId], sid = x && (x.retailer || x.sellerId), sh = sid ? c.env.sellers[sid] : null;
      if (!w || !sh || sh.disabled || !(U.num(x.price, 0) > 0)) return;
      var promo = x.promo && x.promo.kind ? Object.assign({}, x.promo) : U.num(x.regularPrice, 0) > U.num(x.price, 0) ? { kind: 'discount', refPrice: U.num(x.regularPrice) } : null;
      if (!promo) return; // a future catalogue price that is not a promotion
      promo.validFrom = promo.validFrom || x.validFrom || null;
      promo.expires = promo.expires || x.validTo || null;
      if (!promo.validFrom || iso(promo.validFrom) <= today) return; // current ones are price records (D4)
      var rec = { id: 'up_' + (x.feed || sid) + '_' + (x.sku || x.barcode || x.title || ''), productId: x.productId, sellerId: sid, brand: x.brand || '', variant: x.variant || '',
        price: U.num(x.price), packQty: U.num(x.packQty, 1) || 1, packUnit: x.packUnit || 'unit', date: today, source: 'official', promo: promo,
        title: x.title || '', url: x.url || null, feed: x.feed || null, sku: x.sku || null, checkedAt: x.fetchedAt || null };
      var k = [rec.productId, sid, rec.price, promo.validFrom].join('|');
      if (seen[k]) return;
      seen[k] = 1;
      var J = ctxCache[w.product.id] || (ctxCache[w.product.id] = productContext(w, c.env));
      var day = nextDay(rec, U.parseDate(promo.validFrom), w.product.category, false) || iso(promo.validFrom);
      var r = judgeUpcoming(rec, day, J);
      if (r) { r.recId = null; out.push(r); }
    });
    return out;
  }

  function ruleOf(s, plan) {
    if (plan && plan.settings && isFinite(U.num(plan.settings.minExtraStopSaving, NaN))) return Math.max(0, U.num(plan.settings.minExtraStopSaving));
    var hh = (s && s.household) || {}, T = TS.trip;
    if (T && T.settings) {
      try { var st = T.settings(hh); if (st && isFinite(U.num(st.minExtraStopSaving, NaN))) return Math.max(0, U.num(st.minExtraStopSaving)); } catch (e) { /* the household's own value */ }
    }
    // D6: the extra-stop rule defaults to 1 DT; the old default (exactly 3, never set by the household) reads as 1.
    var t = hh.transport || {}, v = U.num(t.minExtraStopSaving, null);
    if (v === null || (v === 3 && !t.thresholdSetAt)) return 1;
    return Math.max(0, v);
  }
  function tripCost(x) { if (!x) return 0; if (isFinite(U.num(x.cost, NaN))) return U.num(x.cost); if (isFinite(U.num(x.fuelCost, NaN))) return U.num(x.fuelCost); return 0; }
  /** The context of TS.trip (track B) for this household, or null when trips are not measured on the map: as the plan does
      (track B's optimiser), only once the home is set and the usual shop — when there is one — is on the map. Without the
      usual shop's place, a route on the map would charge the whole trip there and back as extra (spec §6). */
  function tripContext(s, usual, sellers) {
    var T = TS.trip;
    if (!T || !T.extra) return null;
    try {
      var hh = (s && s.household) || {}, ctx = null;
      sellers = sellers || byId(s && s.sellers);
      var uid = usual && sellers[usual] ? usual : null;
      if (T.context) ctx = T.context(hh.transport || {}, sellers, uid);
      else if (T.settings && T.pointOf) {
        ctx = Object.assign({}, T.settings(hh) || {}, { sellersById: sellers, usualId: uid, usual: uid ? T.pointOf(sellers[uid]) : null });
      }
      return ctx && ctx.home && (!ctx.usualId || ctx.usual) ? ctx : null;
    } catch (e) { return null; }
  }
  /** How far out of the way the household walks for a stop (track B's setting, 3 km by default). */
  function walkCapOf(s) {
    var hh = (s && s.household) || {}, T = TS.trip, v = null;
    if (T && T.settings) { try { var st = T.settings(hh); v = st ? U.num(st.maxWalkKm, null) : null; } catch (e) { v = null; } }
    if (v === null) v = U.num((hh.transport || {}).maxWalkKm, null);
    return v !== null && v > 0 ? v : 3;
  }
  /** Extra travel to add one shop to the usual trip: TS.trip (track B: home and branch coordinates) when the plan measures
      trips on the map, otherwise the plan's own model (O.transportCost: distances set per shop, zones; a missing distance
      is assumed). */
  function tripTo(sid, s, usual) {
    var hh = s.household || {}, sellers = byId(s.sellers), seller = sellers[sid], T = TS.trip;
    var geo = seller ? tripContext(s, usual, sellers) : null;
    if (geo) {
      try {
        var x = T.extra([sid], geo);
        if (x && isFinite(U.num(x.extraKm, NaN))) return Object.assign({ source: 'trip', cost: tripCost(x), assumed: (x.assumedDistance || []).indexOf(sid) !== -1 }, x);
      } catch (e) { /* the plan's model below */ }
    }
    var t = Object.assign({}, O.DEFAULT_TRANSPORT, hh.transport || {});
    var withIt = O.transportCost(usual ? [usual, sid] : [sid], sellers, t), base = O.transportCost(usual ? [usual] : [], sellers, t);
    var km = Math.max(0, withIt.km - base.km), walking = t.mode === 'walk', kmh = U.num(t.walkKmh, 4.5) || 4.5;
    return { source: 'plan', mode: t.mode || 'car', extraKm: km, extraMinutes: walking ? Math.round(km / kmh * 60) : null, cost: Math.max(0, withIt.cost - base.cost),
      walking: walking, approx: true, assumed: withIt.assumedDistance.indexOf(sid) !== -1 || (usual ? withIt.assumedDistance.indexOf(usual) !== -1 : false) };
  }
  function heavyOf(ds) { return U.sum(ds, function (d) { return d.base === 'kg' || d.base === 'l' ? d.qty || 0 : 0; }); }
  function verdictFor(saving, trip, rule, heavy, walkCap) {
    var T = TS.trip, v = null, cap = U.num(walkCap, null) > 0 ? U.num(walkCap) : 3;
    if (trip && trip.source === 'trip' && T && T.verdict) { try { v = T.verdict(saving, trip, rule, { heavyKg: heavy, maxWalkKm: cap }); } catch (e) { v = null; } }
    var heavyText = heavy >= 5 ? 'heavy: ≈ ' + trim(heavy, 0) + ' kg to carry' : '';
    if (v && typeof v.worth === 'boolean' && v.text) {
      if (trip.walking && heavyText && !/heavy/i.test(v.text)) v = Object.assign({}, v, { text: v.text.replace(/\.?$/, '') + ' — ' + heavyText + '.' });
      return v;
    }
    var cost = tripCost(trip), net = saving - cost, km = trip ? trip.extraKm || 0 : 0, word = trip && trip.mode === 'car' && trip.source === 'trip' ? 'fuel' : 'travel';
    if (trip && trip.walking) {
      // On foot nothing is charged: the effort is said, and a stop far out of the way is not called worth it (spec §6).
      var far = km > cap + EPS, enough = saving >= rule - EPS;
      return { worth: enough && !far, net: saving, text: '+' + trim(km) + ' km on foot' + (trip.extraMinutes ? ' (about ' + trip.extraMinutes + ' min)' : '') + ' to save ' + dt(saving) +
        (heavyText ? ' — ' + heavyText : '') + (!enough ? ': below your ' + dt(rule) + ' rule for an extra stop.' : far ? ' — more than ' + trim(cap) + ' km out of your way on foot; it may be worth it by car.' : '.') +
        (trip.assumed ? ' Distance assumed.' : '') };
    }
    var text = net >= rule - EPS ? dt(saving) + ' saved − ' + dt(cost) + ' ' + word + ' = ' + dt(net) + ' net: worth the trip'
      : net > EPS ? dt(saving) + ' saved − ' + dt(cost) + ' ' + word + ' = ' + dt(net) + ' net: below your ' + dt(rule) + ' rule for an extra stop'
        : 'Saves ' + dt(saving) + ' but the extra ' + word + ' costs ' + dt(cost) + ': not worth the trip';
    return { worth: net >= rule - EPS, net: net, text: text + (km > 0.05 ? ' (+' + trim(km) + ' km)' : '') + '.' + (trip && trip.assumed ? ' Distance assumed — set it in trip settings.' : '') };
  }
  /** Deals grouped by shop with the extra trip each needs: several deals at one shop can make the visit worthwhile. */
  function byShopOf(deals, s, plan) {
    var groups = {}, order = [];
    deals.forEach(function (d) { if (!groups[d.sellerId]) { groups[d.sellerId] = []; order.push(d.sellerId); } groups[d.sellerId].push(d); });
    var usual = plan && plan.baseline ? plan.baseline.sellerId : (ENG().convenientId ? ENG().convenientId(s) : null), rule = ruleOf(s, plan), cap = walkCapOf(s);
    return order.map(function (sid) {
      var ds = groups[sid], saving = U.sum(ds, function (d) { return d.saving; }), heavy = heavyOf(ds);
      if (sid === usual) return { sellerId: sid, deals: ds.length, saving: saving, trip: null, usual: true, heavyKg: heavy, verdict: { worth: true, net: saving, text: 'At your usual shop — no extra trip.' } };
      var trip = tripTo(sid, s, usual);
      return { sellerId: sid, deals: ds.length, saving: saving, trip: trip, usual: false, heavyKg: heavy, verdict: verdictFor(saving, trip, rule, heavy, cap) };
    }).sort(function (a, b) { return b.saving - a.saving; });
  }

  function evaluate(s, listId, opts) {
    opts = opts || {};
    var now = opts.now || new Date();
    var c = coreFor(s, listId, now);
    var up = c.upcoming.concat(feedUpcoming(c, opts.upcoming));
    return { deals: c.deals, ignored: c.ignored, upcoming: up, byShop: byShopOf(c.deals, s, opts.plan), checkedAt: c.checkedAt,
      watched: c.watched.length, shops: c.shops, rule: ruleOf(s, opts.plan) };
  }

  /** The chip of a Lists row: the best deal counted for that item (as the shop advertises it, and where). Drawn for every
      row of the Lists screen: an unexpected record never breaks the list (no chip, the error in the console). */
  function tagFor(item, s, opts) {
    try { return tagOf(item, s, opts); } catch (e) { if (root.console && root.console.error) root.console.error('promos.tagFor', e); return null; }
  }
  function tagOf(item, s, opts) {
    if (!item || !item.listId || item.done || item.purchased || !item.productId) return null;
    var c = coreFor(s, item.listId, (opts && opts.now) || new Date());
    var d = c.deals.filter(function (x) { return x.itemId === item.id; })[0];
    if (!d) return null;
    var sellers = c.env.sellers, rec = (ENG().pricesByProduct(s)[d.productId] || []).filter(function (r) { return r.id === d.recId; })[0] || { promo: { kind: d.kind } };
    return { text: tagWords(rec) + ' at ' + shopName(sellers, d.sellerId), kind: d.verdict === 'genuine' ? 'deal' : 'weak', sellerId: d.sellerId, saving: d.saving };
  }

  // ------------------------------------------------------------------ the item sheet's "Promotion check"
  function checkLines(d, sellers) {
    var lines = [];
    if (d.verdict === 'upcoming') lines.push({ label: 'Validity', text: 'Starts ' + P.dayLabel(d.upcomingFrom) + (d.validTo ? ', until ' + P.dayLabel(d.validTo) : '') + ' — not active yet', ok: false });
    else if (d.validTo) {
      lines.push({ label: 'Validity', ok: true, text: d.validToAssumed ? 'No end date recorded — counted until ' + P.dayLabel(d.validTo) :
        'Valid until ' + P.dayLabel(d.validTo) + (d.daysLeft === 0 ? ' (last day today)' : d.daysLeft !== null ? ' (' + d.daysLeft + ' day' + (d.daysLeft === 1 ? '' : 's') + ' left)' : '') });
    }
    if (d.days) lines.push({ label: 'Days', text: daysText({ days: d.days }), ok: true });
    if (d.kind === 'conditional') lines.push({ label: 'Card', ok: !!d.met, text: 'Only with ' + d.loyalty + (d.met ? ' — you said you qualify' : ' — not counted until you tick “We qualify”') });
    else lines.push({ label: 'Card', ok: true, text: 'No card needed' });
    if (d.minPacks > 1 || d.flags.indexOf('stock-up') !== -1 || d.verdict === 'unneeded') {
      lines.push({ label: 'Quantity', ok: d.needOk, text: d.verdict === 'unneeded' ? d.reason : d.needText || ('Requires buying ' + d.minPacks + ' — fits your need (' + qtyText(d.needQty, d.base) + ')') });
    } else lines.push({ label: 'Quantity', ok: true, text: 'Fits your need (' + qtyText(d.needQty, d.base) + ')' });
    if (d.saving > 0 && (d.counted || d.verdict === 'conditional' || d.verdict === 'upcoming')) {
      lines.push({ label: 'Real saving', ok: d.verdict !== 'conditional' && d.verdict !== 'upcoming', text: dt2(d.saving) + ' (' + Math.round(d.pct * 100) + '%) against ' +
        (d.refKind === 'alternative' ? shopName(sellers, d.altSellerId) + ' at ' + unitLabel(d.altUnit, d.base) : d.refKind === 'history' ? 'what you usually pay (' + unitLabel(d.altUnit, d.base) + ')'
          : d.refKind === 'claimed' ? (d.claimFrom ? 'the normal price worked out from ' + d.claimFrom + ' (' : 'the normal price the shop states (') + unitLabel(d.altUnit, d.base) + ')' : 'the normal shelf price (' + unitLabel(d.altUnit, d.base) + ')') });
    } else if (d.verdict !== 'unneeded') lines.push({ label: 'Real saving', ok: false, text: d.reason || 'None' });
    return lines;
  }
  function checkFor(productId, s, opts) {
    opts = opts || {};
    var now = opts.now || new Date();
    var items = alive(s.listItems).filter(function (i) { return i.productId === productId && !i.purchased && !i.done; });
    var item = opts.itemId ? items.filter(function (i) { return i.id === opts.itemId; })[0] || null : null;
    if (!item) item = items.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); })[0] || null;
    var c, product = byId(s.products)[productId];
    if (!product) return null;
    if (item) c = coreFor(s, item.listId, now);
    else c = core(s, [{ product: product, item: null, onList: false }], now);
    function mine(d) { return d.productId === productId && (!item || !d.itemId || d.itemId === item.id); }
    var up = c.upcoming.concat(feedUpcoming({ watched: c.watched.filter(function (w) { return w.product.id === productId; }), env: c.env }, opts.upcoming));
    var rows = c.deals.filter(mine).concat(c.ignored.filter(mine), up.filter(mine));
    var sellers = c.env.sellers;
    var checks = rows.map(function (d) {
      return { sellerId: d.sellerId, shop: shopName(sellers, d.sellerId), recId: d.recId, title: d.title, text: d.text, verdict: d.verdict, counted: !!d.counted,
        reason: d.reason, saving: d.saving, lines: checkLines(d, sellers), deal: d };
    });
    var best = rows.filter(function (d) { return d.counted; })[0], ended = null;
    // (F4) A promotion the shop publishes reads "Verified promotion" on its price: when it saves nothing counted on what the
    // household needs, the check says that it is real, and why it saves nothing (its own reason).
    var real = best ? null : rows.filter(function (d) { return !d.counted && d.verdict !== 'upcoming' && d.reason && d.status && d.status.promoVerified; })[0] || null;
    var rejected = c.rejected.filter(function (x) { return x.productId === productId; });
    // (integration) With no price recorded at all there is nothing to compare: no verdict, no text (the item sheet then shows
    // no "Promotion check"). Promotions the household's choices rule out are said as such, never as "no promotion".
    var recorded = (ENG().pricesByProduct(s)[productId] || []).some(function (r) { return r && !r.deleted && U.num(r.price, 0) > 0; });
    if (!rows.length) {
      // The last promotion recorded for it ended: said, with the day (its regular price is what the plan uses).
      (ENG().pricesByProduct(s)[productId] || []).forEach(function (r) {
        if (!r || r.deleted || !r.promo || !r.promo.kind || validNow(r, now, product.category) || upcomingDay(r, now, product.category)) return;
        var e = P.promoEnd(r, product.category);
        if (e && e.date && (!ended || e.date > ended)) ended = e.date;
      });
    }
    return { productId: productId, itemId: item ? item.id : null, onList: !!item, checks: checks,
      // Promotions the preferences rule out (another brand for an exact product…): named, never proposed.
      rejected: rejected,
      text: !rows.length ? (rejected.length ? (rejected.length === 1 ? 'One promotion is' : rejected.length + ' promotions are') + ' ruled out by your choices for this product.'
        : ended ? 'The last promotion recorded ended on ' + P.dayLabel(ended) + '.' : recorded ? 'No promotion on the prices recorded for this product.' : '')
        : best ? 'Best: ' + best.title + ' at ' + shopName(sellers, best.sellerId) + ' saves ' + dt2(best.saving) + '.'
        : 'No promotion here saves money on what you need.' + (real ? ' ' + shopName(sellers, real.sellerId) + '’s promotion is real (published by the shop), but ' +
          (real.verdict === 'fake' || real.verdict === 'unneeded' ? 'it saves nothing on what you need: ' : 'no saving on what you need can be counted: ') +
          real.reason.charAt(0).toLowerCase() + real.reason.slice(1) : '') };
  }

  var api = {
    VERIFIED: VERIFIED, SOON_DAYS: SOON_DAYS, GENUINE_PCT: GENUINE_PCT, MIN_SAVING: MIN_SAVING,
    evaluate: evaluate, tagFor: tagFor, checkFor: checkFor, validNow: validNow, upcomingDay: upcomingDay, ruleOf: ruleOf, tripTo: tripTo, verdictFor: verdictFor,
    tripContext: tripContext, walkCapOf: walkCapOf,
    offerWords: offerWords, tagWords: tagWords, daysText: daysText,
    _reset: function () { memo = { key: null, val: null }; }
  };
  TS.promos = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
