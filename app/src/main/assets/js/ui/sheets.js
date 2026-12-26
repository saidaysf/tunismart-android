/* TuniSmart UI — bottom sheets: item details, prices, photos, preferences, stock, trips, lists, settings, sharing.
   Extra information lives here (progressive disclosure) so the main screens stay as simple as the reference design. */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, S = TS.store, A = TS.actions, E = TS.engine, CAT = TS.catalog, UNITS = TS.units, INV = TS.inventory, PREF = TS.prefs, UI = TS.ui, IMG = TS.images, V = TS.views, SY = TS.sync;
  var icon = UI.icon, esc = UI.esc, $ = UI.$;

  function money(n, d) { return U.dt(n, d); }
  function trimNum(n) { return n === null || n === undefined || n === '' ? '' : String(U.round(U.num(n, 0), 3)).replace(/\.0+$/, ''); }
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (String(sel) === String(v) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function field(label, inner, hint) { return '<div class="field"><label>' + esc(label) + '</label>' + inner + (hint ? '<div class="small muted" style="margin-top:4px">' + hint + '</div>' : '') + '</div>'; }
  function input(name, value, attrs) { return '<input class="input" name="' + esc(name) + '" value="' + esc(value === null || value === undefined ? '' : value) + '" ' + (attrs || '') + '>'; }
  function num(name, value, attrs) { return input(name, trimNum(value), 'inputmode="decimal" autocomplete="off" ' + (attrs || '')); }
  function check(name, on, label) { return '<label class="check-row"><input type="checkbox" name="' + esc(name) + '"' + (on ? ' checked' : '') + '> ' + esc(label) + '</label>'; }
  function splitList(s) { return String(s || '').split(/[,;\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function sellersSorted() {
    var cid = E.convenientId(S.snapshot());
    return S.all('sellers').slice().sort(function (a, b) { return ((b.id === cid) - (a.id === cid)) || (!!a.disabled - !!b.disabled) || a.name.localeCompare(b.name); });
  }
  var UNIT_OPTS = [['g', 'g'], ['kg', 'kg'], ['ml', 'ml'], ['cl', 'cl'], ['l', 'L'], ['unit', 'unit(s)'], ['dozen', 'dozen'], ['pack', 'pack(s)'], ['wash', 'wash(es)'], ['use', 'use(s)']];
  /** Unit picker. `only` narrows the choice, but the current unit is always offered: without it the select
      would show, and saving would store, its first option (g). Unknown units count as 'unit', as in UNITS.toBase. */
  function unitSelect(name, sel, only) {
    var cur = UNITS.canon(sel) || 'unit';
    return '<select class="input" name="' + esc(name) + '">' + UNIT_OPTS.filter(function (u) { return !only || only.indexOf(u[0]) !== -1 || u[0] === cur; }).map(function (u) { return opt(u[0], u[1], cur); }).join('') + '</select>';
  }
  function baseLabel(base) { return { kg: 'kg', l: 'L', unit: 'units', pack: 'packs', wash: 'washes', use: 'uses' }[base] || base || 'units'; }
  /** Singular of baseLabel, for "DT/…" and "per …". */
  function unitLabel(base) { return { kg: 'kg', l: 'L', unit: 'unit', pack: 'pack', wash: 'wash', use: 'use' }[base] || base || 'unit'; }
  /** Base of the product's own unit (usual pack, else list unit, else its category's), for labels when no stock or price gives one. */
  function productBase(p) { return UNITS.toBase(1, p.packUnit || p.lastUnit || CAT.category(p.category).unit || 'unit').base; }
  function linkProduct(it) { return S.patch('listItems', it.id, { productId: A.ensureProduct(it.name).product.id }); }
  function dateLabel(d) { return U.parseDate(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }

  // =================================================================================== item / product
  function photoStatus(img) {
    if (!img) return '<div class="small muted">No photo yet</div>';
    // The brand to buy on the open list (this purchase's brand, else the Plan's line, else the best acceptable offer),
    // so a picture of another brand is called out next to it; and an own photo not on both phones yet says so.
    var listId = A.activeListId(), planned = '', inPlan = false;
    var it = S.all('listItems').filter(function (i) { return i.listId === listId && i.productId === img.productId && !i.purchased; })[0];
    if (it && it.brandOverride) planned = it.brandOverride;
    else if (it) {
      var plan = V.lastPlan;
      if (plan && plan.listId === listId) plan.stops.forEach(function (st) { st.lines.forEach(function (l) { if (l.itemId === it.id) { inPlan = true; planned = l.offer.brand || ''; } }); });
      if (!inPlan) { var ins = E.productInsight(S.snapshot(), img.productId, it, new Date()); planned = ins && ins.best ? ins.best.offer.brand || '' : ''; }
    }
    var notes = IMG.photoNotes(img, planned);
    var warn = notes.length ? '<div class="small" style="color:var(--warn)">' + esc(notes.join(' · ')) + '</div>' : '';
    if (img.source === 'photo') return '<div class="small muted">Your photo</div>' + warn;
    if (img.match === 'confirmed') return '<div class="small muted">Photo confirmed by your household</div>' + warn;
    return '<div class="small" style="color:var(--warn)">' + esc(img.matchLabel || 'Suggested photo') + ' — may not be your exact product</div>' + warn +
      '<div class="btns" style="margin-top:6px"><button class="btn soft small" data-action="photo-confirm" data-id="' + esc(img.id) + '">' + icon('check') + 'It’s my product</button>' +
      '<button class="btn quiet small" data-action="photo-remove" data-id="' + esc(img.productId) + '">Not it</button></div>';
  }
  function offerRow(r) {
    var o = r.offer;
    var pack = o.loose ? 'sold loose' : UNITS.fmtBase(o.pack.qty, o.pack.base);
    // Show the unit price actually paid for this quantity (a "3 for 10" deal does not apply when buying one).
    var c = r.cost, paid = c && c.unitCost !== null && c.unitCost !== undefined;
    var up = UNITS.unitPriceLabels(paid && c.unitBase === o.pack.base ? c.unitCost : o.unitPrice, o.pack.base);
    var perUse = o.perUse ? (paid && o.uses && c.unitBase === o.uses.base ? c.unitCost : o.perUse) : null;
    var rejected = r.reasons && r.reasons.length;
    // Promotion conditions next to the verdict: quantity to buy, end date, card / minimum spend (and whether it is counted).
    var flags = r.promoVerdict ? r.promoVerdict.flags : [];
    var needMore = flags.filter(function (f) { return f.code === 'requires-extra'; })[0];
    var cond = flags.filter(function (f) { return f.code === 'conditional'; })[0];
    var iq = o.ifQualified;
    var promoNote = iq ? 'With ' + (iq.condition || 'a card or minimum spend') + ': ' + money(iq.packPrice) + ' — not counted until you tick “We qualify” on that price.'
      : cond ? 'Only with: ' + (cond.condition || 'a card or minimum spend') + (o.conditionAssumed ? ' — no regular price recorded, so this price is used.' : '') : '';
    return '<div class="offer' + (rejected ? ' rejected' : '') + '"><div class="pinfo"><div class="pname">' + esc(r.seller ? r.seller.name : 'Unknown shop') +
      (r.role === 'preferred' ? ' <span class="chip green">your brand</span>' : r.role === 'accepted' ? ' <span class="chip">approved</span>' : '') + '</div>' +
      '<div class="pmeta">' + esc([o.brand, o.variant, pack, o.quality ? ['', 'basic', 'standard', 'premium'][o.quality] : ''].filter(Boolean).join(' · ')) + '</div>' +
      '<div class="chips" style="margin-top:3px">' + V.statusChip(o.status) + V.verdictChip(r.promoVerdict) +
      (needMore ? '<span class="chip warn">Requires buying ' + esc(needMore.minPacks) + '</span>' : '') +
      (o.promo && o.promo.expires ? '<span class="chip">ends ' + esc(TS.prices.dayLabel(o.promo.expires)) + '</span>' : '') +
      (iq ? '<span class="chip warn">card price not counted</span>' : '') +
      (o.derived && o.derived !== 'not-qualified' ? '<span class="chip warn">promo ended — regular price</span>' : '') + '</div>' +
      (promoNote ? '<div class="pmeta">' + esc(promoNote) + '</div>' : '') +
      (rejected ? '<div class="pmeta" style="color:var(--danger)">' + esc(r.reasons.join(' · ')) + '</div>' : '') + '</div>' +
      '<div class="price">' + (r.cost ? money(r.cost.cost) : money(o.effPackPrice)) + '<small>' + esc(o.pack.base === 'pack' ? 'per pack' : up.join(' · ')) +
      (perUse ? '<br>' + esc(U.dt(perUse) + '/' + o.uses.base) : '') + (r.cost && !o.loose && r.cost.packs > 1 ? '<br>' + r.cost.packs + ' packs' : '') + '</small></div></div>';
  }
  function searchLinks(name) {
    var q = encodeURIComponent(name);
    var links = [['Web', 'https://www.google.com/search?q=' + q + '+prix+Tunisie'], ['carrefour.tn', 'https://www.google.com/search?q=site%3Acarrefour.tn+' + q], ['monoprix.tn', 'https://www.google.com/search?q=site%3Amonoprix.tn+' + q]];
    return '<div class="chips">' + links.map(function (l) { return '<button type="button" data-action="ext-link" data-url="' + esc(l[1]) + '">' + esc(l[0]) + ' ↗</button>'; }).join('') + '</div>' +
      '<p class="small muted" style="margin:6px 0 0">Opens your browser. An online price is not confirmed for your local shop — record it as “Estimate” unless you saw it on the shelf.</p>';
  }

  function productSheetHtml(productId, itemId) {
    var p = S.get('products', productId);
    if (!p) return '<div class="empty"><b>This item no longer exists</b></div>';
    var it = itemId ? S.get('listItems', itemId) : null;
    var ins = E.productInsight(S.snapshot(), productId, it, new Date());
    var img = p.imageId ? S.get('images', p.imageId) : null;
    $('sheetTitle').textContent = p.name;
    var brands = {};
    S.all('prices').forEach(function (r) { if (r.productId === p.id && r.brand) brands[r.brand] = 1; });
    var h = '<datalist id="dl-brands">' + Object.keys(brands).map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist>';
    // photo — an own photo with no copy on this phone (and none in the household's storage) shows the camera, as the list
    // thumbnail does, never a blank square
    var shown = !!(p.imageId && !(IMG.onlyHere && IMG.onlyHere(img) && IMG.notHere(p.imageId)));
    h += '<div class="photo-hero"><button class="ph' + (shown && img && img.match !== 'confirmed' ? ' suggested' : '') + '" data-action="' + (shown ? 'view-photo' : 'photo-camera') + '" data-id="' + esc(p.id) + '" aria-label="' + (shown ? 'Open photo' : 'Take a photo') + '">' +
      (shown ? '<img data-img="' + esc(p.imageId) + '" alt="">' : icon('camera')) + '</button><div style="min-width:0;flex:1">' +
      '<div class="small muted">' + esc(CAT.category(p.category).label) + (p.brand ? ' · ' + esc(p.brand) : '') + '</div>' + photoStatus(img) +
      '<div class="btns" style="margin-top:6px"><button class="btn quiet small" data-action="photo-camera" data-id="' + esc(p.id) + '">' + icon('camera') + 'Camera</button>' +
      '<button class="btn quiet small" data-action="photo-upload" data-id="' + esc(p.id) + '">' + icon('image') + 'Upload</button>' +
      '<button class="btn quiet small" data-action="photo-find" data-id="' + esc(p.id) + '">' + icon('search') + 'Find</button></div></div></div>';
    // the list item — every unit the list parser understands is offered (cl, wash, use…), so saving keeps it
    if (it) {
      h += '<form class="card flat" data-form="item-edit" data-id="' + esc(it.id) + '"><div class="grid2">' +
        field('Quantity', num('qty', it.qty)) + field('Unit', unitSelect('unit', it.unit)) + '</div>' +
        field('Brand for this purchase', input('brandOverride', it.brandOverride || '', 'list="dl-brands" placeholder="Use my preferences"')) +
        field('Note', input('note', it.note || '', 'placeholder="e.g. ripe ones, big pack"')) +
        '<div class="btns" style="margin-top:0"><button class="btn primary" type="submit">Save</button>' +
        '<button class="btn quiet" type="button" data-action="item-done" data-id="' + esc(it.id) + '">' + (it.done ? 'Back on list' : 'In trolley') + '</button>' +
        '<button class="btn danger" type="button" data-action="item-remove" data-id="' + esc(it.id) + '">' + icon('trash') + '</button></div></form>';
    }
    // where to buy
    h += '<div class="section-title">Where to buy<button class="linkbtn" data-action="add-price" data-pid="' + esc(p.id) + '"' + (it ? ' data-id="' + esc(it.id) + '"' : '') + '>+ Add price</button></div>';
    if (!ins.accepted.length && !ins.rejected.length) {
      h += '<div class="card flat"><p class="small" style="margin:0 0 8px"><b>No price recorded yet.</b> TuniSmart never invents prices — add one you saw, or look it up:</p>' + searchLinks(p.name) + '</div>';
    } else {
      h += '<div class="card">';
      if (ins.need) h += '<div class="small muted" style="margin-bottom:4px">For ' + esc(UNITS.fmtBase(ins.need.qty, ins.need.base)) + (ins.need.assumed ? ' (pack size assumed from the latest price)' : '') + ', cheapest acceptable first:</div>';
      h += ins.accepted.map(offerRow).join('');
      if (ins.rejected.length) h += '<details class="more"><summary>' + ins.rejected.length + ' excluded by your preferences</summary>' + ins.rejected.map(offerRow).join('') + '</details>';
      if (ins.substitution) {
        var sub = ins.substitution;
        h += '<div class="notice">Approved alternative: <b>' + esc(sub.to.brand || 'another brand') + '</b> is ' + Math.round(sub.pct * 100) + '% cheaper than ' + esc(sub.from.brand || 'your brand') + ' (≈ ' + money(sub.saving, 2) + ' less for this quantity).</div>';
      }
      // The trend of one offer against its own earlier prices: named with its shop and brand, shown from a 3% change
      // (as in Savings' price movers) — a stable price is no news.
      var tr = ins.trend, trShop = tr ? S.get('sellers', tr.sellerId) : null;
      if (tr && Math.abs(tr.pct) >= 0.03) h += '<div class="notice">Regular price ' + (tr.pct > 0 ? 'up ' : 'down ') + Math.abs(Math.round(tr.pct * 100)) + '% at ' + esc(trShop ? trShop.name : 'another shop') +
        (tr.brand ? ' (' + esc(tr.brand) + ')' : '') + ', ' + tr.points + ' prices (now ' + esc(UNITS.unitPriceLabels(tr.last, tr.base)[0]) + ').</div>';
      h += '<details class="more"><summary>Look it up online</summary>' + searchLinks(p.name) + '</details></div>';
    }
    // stock
    var entries = INV.entriesFor(p.id, S.all('inventory'));
    // No stock yet: the base a trip will record it in (the latest price's pack, e.g. rice in kg, milk in L), else the product's own.
    var stockBase = ins.stock.base || (ins.records.length ? ins.records[0].unit.pack.base : null) || productBase(p);
    // Each lot with its estimated quantity (use since it was last counted), place and dates; Edit changes them.
    var sctx = A.stockContext(), lotEst = INV.estimatesByLot(entries, sctx), oh = INV.onHand(p, S.all('inventory'), sctx, stockBase);
    var shown = entries.filter(function (e) { var x = lotEst[e.id]; return !x || x.qty > 1e-9 || x.expired; });
    h += '<div class="section-title">At home<button class="linkbtn" data-action="stock-add" data-id="' + esc(p.id) + '">+ Add</button></div><div class="card flat">';
    if (!shown.length) h += '<p class="small muted" style="margin:0">' + (entries.length ? 'Estimated as used up from your rate of use — + Add if some is left.' : 'None recorded.') + '</p>';
    else if (shown.length < entries.length) h += '<p class="small muted" style="margin:0 0 4px">' + (entries.length - shown.length) + ' older lot' + (entries.length - shown.length === 1 ? '' : 's') + ' estimated as used up.</p>';
    shown.forEach(function (e) {
      var x = lotEst[e.id] || { qty: UNITS.toBase(e.qty, e.unit).qty, base: UNITS.toBase(1, e.unit).base, estimated: false, expired: INV.isExpired(e, new Date()) };
      var loc = CAT.LOCATIONS.filter(function (l) { return l.key === e.location; })[0];
      var f = UNITS.toBase(1, e.unit).qty, u = UNITS.canon(e.unit) || 'unit', q = trimNum(U.round(x.qty / f, 3));
      var meta = [loc ? loc.label : e.location];
      if (e.expiry) meta.push((x.expired ? 'expired ' : 'best before ') + dateLabel(e.expiry));
      if (e.purchaseDate) meta.push('bought ' + dateLabel(e.purchaseDate));
      h += '<div class="inv"><div class="pinfo"><span class="pname">' + esc(V.stockQty(x.qty, x.base, x.estimated)) + '</span><span class="pmeta">' + esc(meta.join(' · ')) + '</span></div>' +
        '<button class="qbtn minus" data-action="stock-minus" data-id="' + esc(e.id) + '" aria-label="Used some">' + icon('minusc') + '</button><button class="qbtn plus" data-action="stock-plus" data-id="' + esc(e.id) + '" aria-label="Add some">' + icon('plusc') + '</button></div>' +
        '<details class="more" data-lot="' + esc(e.id) + '"><summary>Edit place, date, quantity</summary><form data-form="stock-entry" data-id="' + esc(e.id) + '"><div class="grid2">' +
        field('Kept in', '<select class="input" name="location" data-change="lot-location" data-id="' + esc(e.id) + '">' + CAT.LOCATIONS.map(function (l) { return opt(l.key, l.label, e.location); }).join('') + '</select>') +
        field('Best before', input('expiry', e.expiry || '', 'type="date"')) + '</div>' +
        field('Quantity now (' + ({ l: 'L', unit: 'units', pack: 'packs', dozen: 'dozens' }[u] || u) + ')', num('qty', q) + '<input type="hidden" name="qty0" value="' + esc(q) + '">',
          x.estimated && INV.asOf(e) ? 'Estimated from your use since ' + esc(dateLabel(INV.asOf(e))) + ' — change it if you counted.' : '') +
        '<button class="btn primary full" type="submit">Save</button></form></details>';
    });
    var cov = INV.coverageDays(oh.qty, oh.perDay);
    if (oh.perDay) h += '<p class="small muted" style="margin:6px 0 0">You use about ' + esc(UNITS.fmtBase(U.round(oh.perDay * 7, 3), oh.base || stockBase)) + ' a week (' + ({ set: 'your setting', rations: 'your cat rations' }[oh.rate.source] || 'learned') + ')' + (cov !== null && oh.qty > 1e-9 ? ' — enough for ≈ ' + Math.round(cov) + ' days (estimated).' : '.') + '</p>';
    h += '</div>';
    // preferences — the product's own rules: ins.pref also carries this item's one-off brand, which must not be saved as a preference
    var pref = PREF.prefOf(p);
    // Limits keep the unit they were saved in; otherwise the unit the offers are compared in (per wash/use when every offer knows it).
    // With no price and no saved unit the label's unit is only a guess: it is not saved, so the limits take the unit of the
    // first prices instead of excluding them.
    var prefBase = ins.limitBase || productBase(p);
    var sellers = sellersSorted();
    h += '<details class="more"><summary>Preferences &amp; quality rules</summary><form data-form="pref" data-id="' + esc(p.id) + '">' +
      '<input type="hidden" name="limitBase" value="' + esc(ins.limitBase || '') + '">' +
      field('How to choose', '<select class="input" name="mode">' + PREF.MODES.map(function (m) { return opt(m.key, m.label, pref.mode); }).join('') + '</select>', esc((PREF.MODES.filter(function (m) { return m.key === pref.mode; })[0] || PREF.MODES[0]).hint)) +
      // "Exact product only" without a brand keeps the product's own brand: shown as the placeholder.
      '<div class="grid2">' + field('Preferred brand', input('preferredBrand', pref.preferredBrand, 'list="dl-brands"' + (pref.mode === 'strict' && !pref.preferredBrand && p.brand ? ' placeholder="' + esc(p.brand) + ' (product brand)"' : ''))) + field('Variant', input('variant', pref.variant, 'placeholder="e.g. 1/2 écrémé"')) + '</div>' +
      field('Also acceptable brands', input('acceptedBrands', pref.acceptedBrands.join(', '), 'placeholder="comma separated"')) +
      field('Never these brands', input('excludedBrands', pref.excludedBrands.join(', '))) +
      '<div class="grid2">' + field('Minimum quality', '<select class="input" name="minQuality">' + opt(0, 'Any', pref.minQuality) + opt(1, 'Basic', pref.minQuality) + opt(2, 'Standard', pref.minQuality) + opt(3, 'Premium', pref.minQuality) + '</select>') +
      field('Formulation', input('formulation', pref.formulation, 'placeholder="e.g. sensitive, gel"')) + '</div>' +
      field('Preferred shop', '<select class="input" name="preferredSeller">' + opt('', 'No preference', pref.preferredSeller) + sellers.map(function (s) { return opt(s.id, s.name, pref.preferredSeller); }).join('') + '</select>',
        'Planned there when it is on the trip, unless another shop saves at least 10% and 0.5 DT.') +
      check('sellerOnly', pref.sellerOnly, 'Only buy it at this shop') +
      '<div class="field"><label>Never buy it at</label><div class="chips">' + sellers.map(function (s) {
        return '<label class="chip-check"><input type="checkbox" name="ex_' + esc(s.id) + '"' + (pref.excludedSellers.indexOf(s.id) !== -1 ? ' checked' : '') + '><span>' + esc(s.name) + '</span></label>';
      }).join('') + '</div></div>' +
      field('Avoid ingredients', input('avoidIngredients', pref.avoidIngredients.join(', '), 'placeholder="e.g. palm oil, sugar"')) +
      '<div class="grid2">' + field('Usual quantity', num('preferredQty', pref.preferredQty), 'Used when you add it without a quantity') +
        field('Unit', unitSelect('preferredUnit', pref.preferredUnit || p.lastUnit || CAT.category(p.category).unit || 'unit')) + '</div>' +
      '<div class="grid3">' + field('Pack min', num('packMin', pref.packMin)) + field('Pack max', num('packMax', pref.packMax)) + field('Max DT/' + unitLabel(prefBase), num('maxUnitPrice', pref.maxUnitPrice)) + '</div>' +
      '<p class="small muted" style="margin:-4px 0 8px">Pack sizes in ' + esc(baseLabel(prefBase) + (prefBase === 'wash' || prefBase === 'use' ? ' per pack' : '')) + '.</p>' +
      check('allowSubstitution', pref.allowSubstitution, 'Suggest approved alternatives when they save money') + check('allowBulk', pref.allowBulk, 'Suggest bulk / bigger packs when worth it') +
      '<button class="btn primary full" type="submit">Save preferences</button></form></details>';
    // price history
    if (ins.records.length) {
      h += '<details class="more"><summary>Price history (' + ins.records.length + ')</summary>';
      ins.records.forEach(function (x) {
        var r = x.rec, rp = r.promo && r.promo.kind ? r.promo : null;
        h += '<div class="offer"><div class="pinfo"><div class="pname">' + money(r.price) + ' <span class="small muted">' + esc(r.loose ? 'per ' + unitLabel(x.unit.pack.base) : UNITS.fmtBase(x.unit.pack.qty, x.unit.pack.base)) + '</span></div>' +
          '<div class="pmeta">' + esc([x.seller ? x.seller.name : '?', r.brand, r.quality ? ['', 'basic', 'standard', 'premium'][r.quality] : '', dateLabel(r.date)].filter(Boolean).join(' · ')) + '</div><div class="chips">' + V.statusChip(x.status) +
          (rp ? '<span class="chip">promo: ' + esc(rp.kind) + '</span>' + (rp.expires ? '<span class="chip">ends ' + esc(TS.prices.dayLabel(rp.expires)) + '</span>' : '') +
            (rp.kind === 'conditional' && (rp.met || U.num(rp.refPrice) > 0) ? '<span class="chip' + (rp.met ? ' green">we qualify' : ' warn">not counted') + '</span>' : '') : '') +
          (r.editedAt ? '<span class="chip">edited</span>' : '') + '</div>' +
          (r.note ? '<div class="pmeta">' + esc(r.note) + '</div>' : '') + '</div>' +
          '<button class="icon-btn" data-action="price-edit" data-id="' + esc(r.id) + '" aria-label="Edit this price">' + icon('edit') + '</button>' +
          '<button class="icon-btn" data-action="price-delete" data-id="' + esc(r.id) + '" aria-label="Delete this price">' + icon('trash') + '</button></div>';
      });
      h += '</details>';
    }
    // product details
    var pb = p.packQty && p.packUnit ? { q: p.packQty, u: p.packUnit } : { q: '', u: 'unit' };
    h += '<details class="more"><summary>Product details</summary><form data-form="product-edit" data-id="' + esc(p.id) + '">' +
      field('Name', input('name', p.name)) +
      '<div class="grid2">' + field('Category', '<select class="input" name="category">' + CAT.CATEGORIES.map(function (c) { return opt(c.key, c.label, p.category); }).join('') + '</select>') + field('Brand', input('brand', p.brand || '', 'list="dl-brands"')) + '</div>' +
      '<div class="grid2">' + field('Usual pack size', num('packQty', pb.q)) + field('Pack unit', unitSelect('packUnit', pb.u, ['g', 'kg', 'ml', 'cl', 'l', 'unit', 'pack', 'wash', 'use'])) + '</div>' +
      '<div class="grid2">' + field('Uses per week', num('consumptionPerWeek', p.consumptionPerWeek), 'in ' + esc(baseLabel(stockBase))) + field('Reorder at', num('reorderAt', p.reorderAt), 'in ' + esc(baseLabel(stockBase))) + '</div>' +
      field('Keeps for (days)', num('shelfLifeDays', p.shelfLifeDays || ''), 'Default for ' + esc(CAT.category(p.category).label) + ': ' + CAT.category(p.category).shelfLifeDays + ' days') +
      field('Other names', input('aliases', (p.aliases || []).join(', '), 'placeholder="e.g. tmatem, طماطم"')) +
      check('trackStock', p.trackStock !== false, 'Track how much we have at home') +
      (p.category === 'cat' ? check('treat', p.subtype === 'treats', 'This is a treat (not essential)') : '') +
      '<button class="btn primary full" type="submit">Save</button></form></details>';
    return h;
  }
  function openProduct(productId, itemId) {
    var p = S.get('products', productId);
    if (!p) return;
    UI.openSheet(p.name, '', { key: 'product:' + productId, render: function () { return productSheetHtml(productId, itemId); } });
  }

  UI.onClick('open-item', function (el) {
    var id = el.getAttribute('data-id');
    var it = S.get('listItems', id);
    if (it) { if (!it.productId) it = linkProduct(it); openProduct(it.productId, it.id); }
    else if (S.get('products', id)) openProduct(id, null);
  });
  UI.onClick('open-product', function (el) { openProduct(el.getAttribute('data-id'), null); });
  UI.onSubmit('item-edit', function (f) {
    var d = UI.formData(f), id = f.getAttribute('data-id');
    var q = U.num(d.qty);
    if (!(q > 0)) { UI.toast('Enter a quantity above 0'); return; }
    A.updateItem(id, { qty: q, unit: d.unit, brandOverride: d.brandOverride || null, note: d.note || '' });
    UI.toast('Saved');
  });
  UI.onClick('item-done', function (el) { var it = S.get('listItems', el.getAttribute('data-id')); if (it) { A.setDone(it.id, !it.done); UI.closeSheet(true); } });
  UI.onClick('item-remove', function (el) {
    var it = A.removeItem(el.getAttribute('data-id'));
    UI.closeSheet(true);
    if (it) UI.toast('Removed ' + it.name, 'Undo', function () { A.restoreItem(it); });
  });
  UI.onSubmit('pref', function (f) {
    var d = UI.formData(f), pid = f.getAttribute('data-id');
    var ex = S.all('sellers').filter(function (s) { return d['ex_' + s.id]; }).map(function (s) { return s.id; });
    var packMin = U.num(d.packMin), packMax = U.num(d.packMax), maxUnitPrice = U.num(d.maxUnitPrice), usualQty = U.num(d.preferredQty);
    A.setPref(pid, {
      mode: d.mode, preferredBrand: d.preferredBrand, variant: d.variant, acceptedBrands: splitList(d.acceptedBrands), excludedBrands: splitList(d.excludedBrands),
      minQuality: U.num(d.minQuality, 0), formulation: d.formulation, preferredSeller: d.preferredSeller, sellerOnly: !!(d.sellerOnly && d.preferredSeller), excludedSellers: ex, avoidIngredients: splitList(d.avoidIngredients),
      packMin: packMin, packMax: packMax, maxUnitPrice: maxUnitPrice,
      // The limits keep the unit the form showed them in (0.80 DT per wash stays per wash if the comparison unit changes later).
      limitBase: packMin || packMax || maxUnitPrice ? (d.limitBase || null) : null,
      preferredQty: usualQty > 0 ? usualQty : null, preferredUnit: usualQty > 0 ? d.preferredUnit : null,
      allowSubstitution: !!d.allowSubstitution, allowBulk: !!d.allowBulk
    });
    UI.toast('Preferences saved — they apply to every future plan');
  });
  UI.onSubmit('product-edit', function (f) {
    var d = UI.formData(f), pid = f.getAttribute('data-id');
    var p = S.get('products', pid);
    if (!d.name) { UI.toast('The name cannot be empty'); return; }
    var fields = { name: d.name, category: d.category, brand: d.brand, packQty: U.num(d.packQty), packUnit: U.num(d.packQty) ? d.packUnit : null,
      consumptionPerWeek: U.num(d.consumptionPerWeek), reorderAt: U.num(d.reorderAt), shelfLifeDays: U.num(d.shelfLifeDays), aliases: splitList(d.aliases), trackStock: !!d.trackStock };
    if (p.category === 'cat' || d.category === 'cat') fields.subtype = d.treat ? 'treats' : (p.subtype === 'treats' ? '' : p.subtype);
    A.updateProduct(pid, fields);
    if (d.name !== p.name) S.all('listItems').forEach(function (i) { if (i.productId === pid && !i.purchased) S.patch('listItems', i.id, { name: d.name }); });
    // A brand (or name, pack) set here is worth a picture search on this phone; it does nothing when nothing it looks for changed.
    if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(S.get('products', pid));
    UI.toast('Saved');
  });
  UI.onClick('price-delete', function (el) {
    var r = S.get('prices', el.getAttribute('data-id'));
    if (!r) return;
    A.deletePrice(r.id);
    UI.toast('Price deleted', 'Undo', function () { S.put('prices', Object.assign({}, r, { deleted: false })); });
  });
  UI.onClick('ext-link', function (el) { UI.native.openExternal(el.getAttribute('data-url')); });

  // ---------- photos ----------
  function withFile(inputId, pid) {
    return UI.pickFile(inputId).then(function (file) {
      if (!file) return;
      UI.toast('Saving photo…');
      // Say what happens next, not that it already happened: the other phone shows it once it is sent.
      return IMG.attachFile(pid, file).then(function () {
        UI.toast(!SY.ready() ? 'Photo saved — it stays on this phone' + (SY.configured() ? ' until sharing is connected' : '')
          : root.navigator && root.navigator.onLine === false ? 'Photo saved — it is sent to the other phone when you are back online' : 'Photo saved — sending it to the other phone');
      });
    });
  }
  UI.onClick('photo-camera', function (el) { return withFile('fileCamera', el.getAttribute('data-id')); });
  UI.onClick('photo-upload', function (el) { return withFile('fileUpload', el.getAttribute('data-id')); });
  UI.onClick('photo-confirm', function (el) { IMG.confirm(el.getAttribute('data-id')); UI.toast('Marked as your exact product'); });
  UI.onClick('photo-remove', function (el) { IMG.removeFromProduct(el.getAttribute('data-id')); UI.toast('Photo removed'); });
  function photoFinder(pid, query) {
    var p = S.get('products', pid);
    var q = query !== undefined ? query : IMG.queryFor(p);
    var h = '<form data-form="photo-search" data-id="' + esc(pid) + '" class="row" style="gap:8px">' + input('q', q, 'placeholder="Brand and product name"') + '<button class="btn soft" type="submit">' + icon('search') + '</button></form>' +
      '<div id="candBox"><p class="small muted">' + (IMG.online() ? 'Searching Open Food Facts…' : 'You are offline — photo search needs the internet. You can still take a photo.') + '</p></div>' +
      '<details class="more"><summary>Use the barcode instead</summary><form data-form="photo-barcode" data-id="' + esc(pid) + '" class="row" style="gap:8px">' + input('code', '', 'inputmode="numeric" placeholder="Barcode digits"') +
      '<button class="btn soft" type="submit">Look up</button></form><button class="btn quiet small" style="margin-top:8px" data-action="photo-scan" data-id="' + esc(pid) + '">' + icon('barcode') + 'Photograph the barcode</button>' +
      '<p class="small muted">A barcode identifies the exact product, so its picture is treated as confirmed.</p></details>' +
      '<p class="small muted">Pictures from Open Food Facts (open database). Names and packaging can differ from what your shop sells — a picked photo stays “suggested” until you confirm it.</p>';
    UI.openSheet('Find a photo', h, { push: true, key: 'photo:' + pid });
    if (IMG.online() && q) runSearch(pid, q);
  }
  function runSearch(pid, q) {
    var p = S.get('products', pid);
    var box = $('candBox');
    if (box) box.innerHTML = '<p class="small muted">Searching…</p>';
    return IMG.search(p, q).then(function (list) {
      var b = $('candBox');
      if (!b) return;
      if (!list.length) { b.innerHTML = '<p class="small muted">No pictures found. Try another wording (brand + product), or take a photo.</p>'; return; }
      photoFinder.last = list;
      b.innerHTML = '<div class="cands">' + list.map(function (c, i) {
        return '<button class="cand" data-action="photo-pick" data-id="' + esc(pid) + '" data-i="' + i + '"><img src="' + esc(c.thumb) + '" alt="" loading="lazy"><b>' + esc(c.name || 'Unnamed') + '</b><small>' + esc([c.brands.join(', '), c.quantity].filter(Boolean).join(' · ')) + '</small><br><small>' + esc(c.match.label) + '</small></button>';
      }).join('') + '</div>';
    }).catch(function () { var b = $('candBox'); if (b) b.innerHTML = '<p class="small muted">Photo search is not reachable right now. Try again later or take a photo.</p>'; });
  }
  UI.onClick('photo-find', function (el) { photoFinder(el.getAttribute('data-id')); });
  UI.onSubmit('photo-search', function (f) { return runSearch(f.getAttribute('data-id'), UI.formData(f).q); });
  UI.onClick('photo-pick', function (el) {
    var c = (photoFinder.last || [])[Number(el.getAttribute('data-i'))];
    if (!c) return;
    UI.toast('Saving picture…');
    return IMG.attachRemote(el.getAttribute('data-id'), c, false).then(function () { UI.closeSheet(); UI.toast('Picture added as a suggestion — confirm it if it is exactly your product'); });
  });
  function attachBarcode(pid, code) {
    return IMG.lookupBarcode(code).then(function (c) {
      if (!c) { UI.toast('That barcode is not in Open Food Facts yet — take a photo instead'); return; }
      return IMG.attachRemote(pid, c, true).then(function () {
        var p = S.get('products', pid);
        if (p && !p.brand && c.brands[0]) A.updateProduct(pid, { brand: c.brands[0], barcode: c.code }); else A.updateProduct(pid, { barcode: c.code });
        // The brand may have been set just now (a no-op while the product keeps the barcode's picture).
        if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(S.get('products', pid));
        UI.closeSheet(); UI.toast('Found: ' + (c.name || 'product') + (c.brands[0] ? ' · ' + c.brands[0] : ''));
      });
    });
  }
  UI.onSubmit('photo-barcode', function (f) { return attachBarcode(f.getAttribute('data-id'), UI.formData(f).code); });
  UI.onClick('photo-scan', function (el) {
    var pid = el.getAttribute('data-id');
    return UI.pickFile('fileCamera').then(function (file) {
      if (!file) return;
      return IMG.detectBarcode(file).then(function (code) {
        if (!code) { UI.toast('No barcode recognised on this phone — type the digits instead'); return; }
        return attachBarcode(pid, code);
      });
    });
  });

  // =================================================================================== add price
  /** The quality the household last gave this brand of the product (null when that brand was never rated). */
  function lastRating(productId, brand) {
    var k = U.key(brand);
    var r = S.all('prices').filter(function (x) { return x.productId === productId && U.num(x.quality) > 0 && U.key(x.brand) === k; })
      .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })[0];
    return r ? r.quality : null;
  }
  /** Add a price — or, with recordId, correct that recorded price: the form starts from the record (shop, pack, promotion,
      quality, source and date) and saving updates the same record (A.updatePrice). */
  function openAddPrice(productId, itemId, recordId) {
    var p = S.get('products', productId);
    if (!p) return;
    var it = itemId ? S.get('listItems', itemId) : null;
    var rec = recordId ? S.get('prices', recordId) : null;
    var last = rec || S.all('prices').filter(function (r) { return r.productId === p.id; }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })[0];
    var cat = CAT.category(p.category);
    var looseDefault = last ? !!last.loose : (cat.unit === 'kg' && (p.category === 'produce' || p.category === 'meat' || p.category === 'poultry' || p.category === 'fish'));
    var sellers = sellersSorted().filter(function (s) { return !s.disabled || (rec && s.id === rec.sellerId); });
    var defSeller = last ? last.sellerId : (sellers[0] || {}).id;
    var rp = rec && rec.promo && rec.promo.kind ? rec.promo : null, kind0 = rp ? rp.kind : '';
    function box(kinds) { return ' data-kinds="' + kinds + '"' + (kind0 && kinds.split(' ').indexOf(kind0) !== -1 ? '' : ' hidden'); }
    function pv(k) { return rp && rp[k] !== null && rp[k] !== undefined ? rp[k] : ''; }
    // Essential cat food is left out of plans while its quality is unknown, so Quality is asked up front for it,
    // starting from the last rating recorded for the same brand. That rating belongs to that brand: brand0 / quality0 let
    // it follow another brand typed instead (price-brand), and saving never gives it to another brand.
    var essentialCat = p.category === 'cat' && (p.subtype === 'dry' || p.subtype === 'wet');
    var q0 = rec ? rec.quality : null, brand0 = null;
    if (!rec && essentialCat) {
      brand0 = last ? last.brand || '' : (p.brand || '');
      q0 = lastRating(p.id, brand0);
    }
    var minQ = U.num(PREF.prefOf(p).minQuality, 0);
    var quality = field('Quality', '<select class="input" name="quality">' + opt('', 'Not rated', q0 || '') + opt(1, 'Basic', q0) + opt(2, 'Standard', q0) + opt(3, 'Premium', q0) + '</select>',
      essentialCat && minQ > 0 ? 'Cat food is planned only at ' + ['', 'Basic', 'Standard', 'Premium'][Math.min(3, minQ)] + ' or better — rate it so it is not left out.' : '');
    var src0 = rec && rec.source ? rec.source : 'verified';
    var h = '<form data-form="price-add" data-id="' + esc(p.id) + '"' + (it ? ' data-item="' + esc(it.id) + '"' : '') + (rec ? ' data-rec="' + esc(rec.id) + '"' : '') + '>' +
      field('Shop', '<select class="input" name="sellerId" data-change="seller-pick">' + sellers.map(function (s) { return opt(s.id, s.name, defSeller); }).join('') +
        (rec && !sellers.some(function (s) { return s.id === rec.sellerId; }) ? opt(rec.sellerId, 'Unknown shop', defSeller) : '') + opt('__new', '+ Another shop…', '') + '</select>') +
      '<div class="field" id="newSellerBox" hidden><label>New shop name</label>' + input('newSeller', '', 'placeholder="e.g. Hanout Ali, Souk Ez-Zahra"') + '</div>' +
      '<div class="grid2">' + field('Price (DT)', num('price', rec ? rec.price : '', 'required placeholder="0.000"')) + field('Brand', input('brand', last ? last.brand : (p.brand || ''), 'list="dl-brands"' + (brand0 !== null ? ' data-change="price-brand"' : ''))) + '</div>' +
      check('loose', looseDefault, 'Sold loose — price is per kg or per litre') +
      '<div id="packBox"' + (looseDefault ? ' hidden' : '') + '><div class="grid2">' + field('Pack size', num('packQty', last && !last.loose ? last.packQty : (p.packQty || 1))) +
      field('Unit', unitSelect('packUnit', last && !last.loose ? last.packUnit : (p.packUnit || (cat.unit === 'kg' ? 'kg' : 'unit')), ['g', 'kg', 'ml', 'cl', 'l', 'unit', 'pack'])) + '</div></div>' +
      '<div id="looseBox"' + (looseDefault ? '' : ' hidden') + '>' + field('Per', '<select class="input" name="looseUnit">' + opt('kg', 'kg', last && last.packUnit === 'l' ? '' : 'kg') + opt('l', 'litre', last && last.packUnit === 'l' ? 'l' : '') + '</select>') + '</div>' +
      (p.category === 'cleaning' || p.category === 'personal' || p.category === 'cat' ? '<div class="grid2">' + field('Washes / uses per pack', num('packUses', last ? last.packUses : '')) +
        field('Counted as', '<select class="input" name="useKind">' + opt('wash', 'washes', last && last.useKind) + opt('use', 'uses / servings', last && last.useKind) + '</select>') + '</div>' : '') +
      field('Variant', input('variant', last ? last.variant : '', 'placeholder="e.g. 1/2 écrémé, 3 couches"')) +
      field('Where does this price come from?', '<select class="input" name="source">' + opt('verified', 'Seen on the shelf / label', src0) + opt('receipt', 'On a receipt', src0) + opt('user', 'From memory', src0) + opt('estimate', 'Estimate / online / not sure', src0) + '</select>') +
      field('Date seen', input('date', rec && rec.date ? rec.date : U.isoDate(new Date()), 'type="date"')) +
      field('Promotion', '<select class="input" name="promoKind" data-change="promo-kind">' + opt('', 'No promotion', kind0) + opt('discount', 'Reduced price (was … now …)', kind0) + opt('multibuy', 'Multi-buy (e.g. 3 for 10 DT)', kind0) +
        opt('bxgy', 'Buy X get Y free', kind0) + opt('second', 'Second one at −%', kind0) + opt('conditional', 'Only with a card / minimum spend', kind0) + '</select>') +
      '<div class="promo-box"' + box('discount conditional') + '>' + field('Regular price on the tag (DT)', num('refPrice', pv('refPrice'))) + '</div>' +
      '<div class="promo-box grid2"' + box('multibuy') + '>' + field('How many', num('multiQty', pv('multiQty'), 'placeholder="3"')) + field('For (DT)', num('multiPrice', pv('multiPrice'), 'placeholder="10.000"')) + '</div>' +
      '<div class="promo-box grid2"' + box('bxgy') + '>' + field('Buy', num('buy', pv('buy'), 'placeholder="2"')) + field('Get free', num('get', pv('get'), 'placeholder="1"')) + '</div>' +
      '<div class="promo-box"' + box('second') + '>' + field('Discount on the 2nd (%)', num('pct', pv('pct'), 'placeholder="50"')) + '</div>' +
      '<div class="promo-box"' + box('conditional') + '>' + field('Condition', input('condition', pv('condition'), 'placeholder="e.g. with fidelity card, from 50 DT"')) +
        check('promoMet', !!(rp && rp.met), 'We qualify (we have the card / will spend the minimum)') + '</div>' +
      '<div class="promo-box"' + box('discount multibuy bxgy second conditional') + '>' + field('Promotion ends', input('expires', pv('expires'), 'type="date"'),
        'Blank = treated as ended ' + TS.prices.promoDays(p.category) + ' days after the date seen.') + '</div>' +
      (essentialCat ? quality + (brand0 !== null ? '<input type="hidden" name="brand0" value="' + esc(brand0) + '"><input type="hidden" name="quality0" value="' + esc(q0 || '') + '">' : '') : '') +
      '<details class="more"><summary>' + (essentialCat ? 'Ingredients, note' : 'Quality, ingredients, note') + '</summary>' + (essentialCat ? '' : quality) +
      field('Ingredients / composition', input('ingredients', last ? last.ingredients : '')) + field('Note', input('note', rec ? rec.note || '' : '')) + '</details>' +
      '<button class="btn primary full" type="submit">' + (rec ? 'Save changes' : 'Save price') + '</button></form>' +
      '<details class="more"><summary>Look it up online</summary>' + searchLinks(p.name) + '</details>';
    UI.openSheet((rec ? 'Edit price · ' : 'Price · ') + p.name, h, { push: UI.sheetOpen(), key: 'price:' + p.id + (rec ? ':' + rec.id : ''), focus: null });
    setTimeout(function () { var f = document.querySelector('form[data-form="price-add"] input[name="price"]'); if (f) f.focus(); }, 80);
  }
  UI.onClick('add-price', function (el) {
    var pid = el.getAttribute('data-pid'), iid = el.getAttribute('data-id');
    if (!pid && iid) { var it = S.get('listItems', iid); if (it) pid = it.productId || linkProduct(it).productId; }
    openAddPrice(pid, iid);
  });
  // Correct a recorded price (pencil in Price history, "Review price" in a plan tip).
  UI.onClick('price-edit', function (el) {
    var r = S.get('prices', el.getAttribute('data-id'));
    if (!r) { UI.toast('This price no longer exists'); return; }
    openAddPrice(r.productId, null, r.id);
  });
  UI.onChange('seller-pick', function (el) { $('newSellerBox').hidden = el.value !== '__new'; });
  // Cat food: the quality pre-filled for one brand follows the brand typed (its own last rating, or Not rated) until a
  // quality is picked by hand.
  UI.onChange('price-brand', function (el) {
    var els = el.form && el.form.elements, q = els && els.quality, b0 = els && els.brand0, q0 = els && els.quality0;
    if (!q || !b0 || !q0 || q.value !== q0.value) return;
    var r = lastRating(el.form.getAttribute('data-id'), el.value);
    q.value = r ? String(r) : ''; q0.value = q.value; b0.value = el.value;
  });
  UI.onChange('promo-kind', function (el) {
    document.querySelectorAll('.promo-box').forEach(function (b) { b.hidden = !el.value || b.getAttribute('data-kinds').split(' ').indexOf(el.value) === -1; });
  });
  document.addEventListener('change', function (e) {
    if (e.target && e.target.name === 'loose' && e.target.form && e.target.form.getAttribute('data-form') === 'price-add') {
      $('packBox').hidden = e.target.checked; $('looseBox').hidden = !e.target.checked;
    }
  });
  UI.onSubmit('price-add', function (f) {
    var d = UI.formData(f), pid = f.getAttribute('data-id'), recId = f.getAttribute('data-rec');
    var price = U.num(d.price);
    if (!(price > 0)) { UI.toast('Enter the price in DT'); return; }
    var sellerId = d.sellerId;
    if (sellerId === '__new') {
      if (!d.newSeller) { UI.toast('Enter the shop name'); return; }
      sellerId = A.addSeller({ name: d.newSeller, type: 'local' }).id;
    }
    var promo = null;
    if (d.promoKind) {
      promo = { kind: d.promoKind, refPrice: U.num(d.refPrice), multiQty: U.num(d.multiQty), multiPrice: U.num(d.multiPrice), buy: U.num(d.buy), get: U.num(d.get), pct: U.num(d.pct), condition: d.condition || '', expires: d.expires || null };
      if (d.promoKind === 'conditional') promo.met = !!d.promoMet;
      if (d.promoKind === 'multibuy' && !(promo.multiQty > 1 && promo.multiPrice > 0)) { UI.toast('Enter how many and the total price'); return; }
      if (d.promoKind === 'bxgy' && !(promo.buy > 0 && promo.get > 0)) { UI.toast('Enter buy and get quantities'); return; }
      // A card / minimum-spend price is planned only for a household that qualifies; the others pay the regular price.
      if (d.promoKind === 'conditional' && !promo.met && !(promo.refPrice > 0)) { UI.toast('Enter the regular price on the tag, or tick “We qualify”'); return; }
    }
    var quality = U.num(d.quality);
    // A quality pre-filled for one brand is never saved for another brand typed instead: that brand's own last rating, or none.
    if (d.brand0 !== undefined && U.key(d.brand) !== U.key(d.brand0) && String(d.quality) === String(d.quality0)) quality = lastRating(pid, d.brand);
    var fields = {
      sellerId: sellerId, brand: d.brand, variant: d.variant, price: price, loose: !!d.loose,
      packQty: d.loose ? 1 : (U.num(d.packQty, 1) || 1), packUnit: d.loose ? d.looseUnit : d.packUnit,
      packUses: U.num(d.packUses), useKind: d.useKind || null, date: d.date || U.isoDate(new Date()), source: d.source, promo: promo,
      quality: quality, ingredients: d.ingredients, note: d.note
    };
    // The plan counts the regular price for a card price not confirmed, and for a promotion already over (a receipt entered later).
    var unmet = promo && ((promo.kind === 'conditional' && !promo.met) || !TS.prices.promoActive({ promo: promo, date: fields.date }, new Date(), (S.get('products', pid) || {}).category)) ? ' · plan uses the regular price' : '';
    if (recId) {
      var up = A.updatePrice(recId, fields);
      UI.closeSheet();
      if (!up) { UI.toast('This price no longer exists'); return; }
      UI.toast('Price updated' + (up.verdict ? ' · ' + up.verdict.label + unmet : ''), 'Undo', function () { S.put('prices', Object.assign({}, up.previous)); });
      return;
    }
    var res = A.addPrice(pid, fields);
    UI.closeSheet();
    UI.toast(res.verdict ? res.verdict.label + unmet : 'Price saved (' + V.statusChip(TS.prices.status(res.record, new Date(), (S.get('products', pid) || {}).category)).replace(/<[^>]+>/g, '') + ')', null, null, res.verdict ? 6000 : 2400);
  });

  // =================================================================================== stock
  function openAddStock(productId) {
    var p = productId ? S.get('products', productId) : null;
    var cat = p ? CAT.category(p.category) : null;
    var h = '<form data-form="stock-add">' +
      '<datalist id="dl-products">' + S.all('products').map(function (x) { return '<option value="' + esc(x.name) + '">'; }).join('') + '</datalist>' +
      field('Item', input('name', p ? p.name : '', 'list="dl-products" required placeholder="e.g. rice, javel, croquettes"')) +
      '<div class="grid2">' + field('Quantity', num('qty', 1)) + field('Unit', unitSelect('unit', p && p.lastUnit ? UNITS.canon(p.lastUnit) : (cat ? cat.unit : 'unit'), ['g', 'kg', 'ml', 'l', 'unit', 'pack'])) + '</div>' +
      '<div class="grid2">' + field('Kept in', '<select class="input" name="location">' + opt('', 'Usual place', '') + CAT.LOCATIONS.map(function (l) { return opt(l.key, l.label, ''); }).join('') + '</select>') +
      field('Bought on (optional)', input('purchaseDate', '', 'type="date"')) + '</div>' +
      '<div class="grid2">' + field('Best before', input('expiry', '', 'type="date"')) + field('Paid (DT, optional)', num('paid')) + '</div>' +
      '<p class="small muted" style="margin:-4px 0 8px">Enter what you have now. It was not bought on a recorded trip, so it does not count as spending this month.</p>' +
      '<button class="btn primary full" type="submit">Add to stock</button></form>';
    UI.openSheet('Add to stock', h, { push: UI.sheetOpen() });
  }
  UI.onClick('add-stock', function () { openAddStock(null); });
  UI.onClick('stock-add', function (el) { openAddStock(el.getAttribute('data-id')); });
  UI.onSubmit('stock-add', function (f) {
    var d = UI.formData(f);
    if (!d.name) { UI.toast('Enter the item'); return; }
    var q = U.num(d.qty, 1);
    if (!(q > 0)) { UI.toast('Enter a quantity above 0'); return; }
    if (d.purchaseDate && d.purchaseDate > U.isoDate(new Date())) { UI.toast('“Bought on” cannot be in the future'); return; }
    var p = A.ensureProduct(d.name).product;
    var baseQty = UNITS.toBase(q, d.unit).qty;
    A.addStock(p.id, { qty: q, unit: d.unit, location: d.location || null, expiry: d.expiry || null, purchaseDate: d.purchaseDate || null, purchasePrice: U.num(d.paid) && baseQty ? U.num(d.paid) / baseQty : null });
    UI.closeSheet();
    UI.toast(p.name + ' added to stock');
  });
  // A lot's place, best-before and counted quantity (product sheet, "At home").
  UI.onChange('lot-location', function (el) {
    // Into the freezer: the frozen shelf life from today (never shorter than the date it has). Out of it: thawed food
    // keeps its fresh shelf life from today (never longer). Other moves keep the date.
    var e = S.get('inventory', el.getAttribute('data-id')), form = el.form;
    if (!e || !form || !form.elements.expiry) return;
    var cur = form.elements.expiry.value || '', today = U.isoDate(new Date()), d = null;
    if (cur && cur < today) return; // expired food is not made good by moving it
    var p = S.get('products', e.productId) || { id: e.productId, category: 'other' };
    if (el.value === 'freezer' && e.location !== 'freezer') { d = INV.expiryFor(p, 'freezer', new Date()); if (d && cur && d <= cur) d = null; }
    else if (e.location === 'freezer' && el.value !== 'freezer') { d = INV.expiryFor(p, el.value, new Date()); if (d && cur && d >= cur) d = null; }
    if (d) { form.elements.expiry.value = d; UI.toast('Best before set to ' + dateLabel(d) + ' — change it if the pack says otherwise'); }
  });
  UI.onSubmit('stock-entry', function (f) {
    var d = UI.formData(f), id = f.getAttribute('data-id');
    if (!S.get('inventory', id)) { UI.toast('This stock is no longer recorded'); return; }
    var fields = { location: d.location || null, expiry: d.expiry || '' };
    if (d.qty !== d.qty0) {
      var q = U.num(d.qty, null);
      if (q === null || q < 0) { UI.toast('Enter the quantity you have (0 if none is left)'); return; }
      fields.qty = q;
    }
    var e = S.get('inventory', id), undo = A.stockRestorePoint(e.productId);
    A.updateStockEntry(id, fields);
    UI.toast(fields.qty === 0 ? e.name + ': none left' : 'Saved', 'Undo', undo);
  });

  // =================================================================================== finish trip
  // The plan the open form was built from. V.lastPlan is replaced whenever the cart re-renders (sync, auto photos…),
  // so saving against it could record the lines under other shops than the form showed.
  var finishPlan = null;
  function openFinishTrip() {
    var plan = V.lastPlan;
    if (!plan || !plan.items.length) { UI.toast('Nothing on the plan'); return; }
    var hh = S.household();
    // Which lines, their planned quantity and amount and the Pluxee split per shop come from the engine; this lays them out.
    var draft = TS.budget.tripDraft(plan);
    function qtyField(x) {
      // Pieces on the list read as units, also when they are recorded as packs (no sized price).
      var unit = x.unit === 'kg' ? 'kg' : x.unit === 'l' ? 'L' : (x.unit === 'unit' || x.base === 'unit') && x.per === 1 ? 'units' : x.base === 'pack' ? 'packs' : '× ' + UNITS.fmtBase(x.per, x.base);
      return '<input class="input" name="qty_' + esc(x.itemId) + '" value="' + esc(trimNum(x.qty)) + '" inputmode="decimal" autocomplete="off" style="display:inline-block;width:58px;min-height:30px;padding:3px 6px;font-size:14px;text-align:right;vertical-align:middle" aria-label="Quantity of ' + esc(x.name) + ' bought (' + esc(unit) + ')"> ' + esc(unit);
    }
    function row(x, meta, paid) {
      return '<div class="pline"><input type="checkbox" name="inc_' + esc(x.itemId) + '" checked aria-label="Bought ' + esc(x.name) + '" style="width:22px;height:22px;accent-color:var(--green)">' +
        '<div class="pinfo"><span class="pname">' + esc(x.name) + '</span><span class="pmeta">' + qtyField(x) + (meta ? ' · ' + esc(meta) : '') + '</span></div>' +
        '<input class="input" style="width:96px;min-height:38px;text-align:right" name="paid_' + esc(x.itemId) + '" value="' + esc(paid) + '"' + (paid ? '' : ' placeholder="DT"') + ' inputmode="decimal" aria-label="Paid for ' + esc(x.name) + '"></div>';
    }
    var h = '<form data-form="finish">';
    h += '<p class="small muted" style="margin-top:0">' + (draft.anyDone ? 'Recording the items you ticked.' : 'Nothing was ticked, so every item in the plan is included — untick what you did not buy.') + ' Correct the quantity and the amount from your receipt; what you type is recorded as the price paid.</p>';
    draft.stops.forEach(function (st, si) {
      h += '<div class="stop"><div class="stop-head"><span class="stop-num">' + (si + 1) + '</span><div><b>' + esc(st.seller ? st.seller.name : 'Shop') + '</b></div></div>';
      st.lines.forEach(function (x) {
        // Brand and the planned unit price (the quantity is the field).
        var l = x.planLine, o = l.offer, meta = [], perUse = !!(o.uses && l.need && l.need.base === o.uses.base), known = l.unitCost !== undefined && l.unitCost !== null;
        var unit = known ? l.unitBase : perUse ? o.uses.base : o.pack.base, up = UNITS.unitPriceLabels(known ? l.unitCost : perUse ? o.perUse : o.unitPrice, unit)[0];
        if (o.brand) meta.push(o.brand + (o.variant ? ' ' + o.variant : ''));
        if (up && unit !== 'pack') meta.push(up);
        h += row(x, meta.join(' · '), x.cost.toFixed(3));
      });
      h += '<div class="grid2" style="padding:8px 14px">' + field('Paid with Pluxee', num('plux_' + st.sellerId, st.pluxee || 0)) + field('Paid by card', num('card_' + st.sellerId, 0)) + '</div></div>';
    });
    if (draft.others.length) {
      h += '<div class="stop"><div class="stop-head"><span class="stop-num">+</span><div><b>Other items</b><small>enter what you paid</small></div></div>';
      draft.others.forEach(function (x) { h += row(x, '', ''); });
      h += '<div style="padding:8px 14px">' + field('Bought at', '<select class="input" name="otherSeller">' + sellersSorted().map(function (s) { return opt(s.id, s.name, draft.stops[0] ? draft.stops[0].sellerId : hh.convenientSellerId); }).join('') + '</select>') + '</div></div>';
    }
    h += field('Date', input('date', U.isoDate(new Date()), 'type="date"')) +
      check('receiptConfirmed', false, 'All amounts match my receipt (record them as confirmed prices)') +
      '<button class="btn primary full" type="submit">' + icon('check') + 'Save trip</button></form>';
    finishPlan = plan;
    UI.openSheet('Finish trip', h, { key: 'finish' });
  }
  UI.onClick('finish-trip', openFinishTrip);
  UI.onSubmit('finish', function (f) {
    var plan = finishPlan;
    if (!plan) { UI.closeSheet(true); UI.toast('Open Finish trip again'); return; }
    var d = UI.formData(f), draft = TS.budget.tripDraft(plan);
    // Raw entries only: which amounts are confirmed prices is decided by the engine (TS.budget.buildTrip).
    var missingAmount = 0, badQty = 0;
    function entry(x, planLine) {
      if (!d['inc_' + x.itemId]) return null;
      var cost = U.num(d['paid_' + x.itemId]), qtyText = d['qty_' + x.itemId], qty = qtyText ? U.num(qtyText) : null;
      if (cost === null || cost < 0) { missingAmount++; return null; }
      if (qtyText && !(qty > 0)) { badQty++; return null; }
      return { itemId: x.itemId, planLine: planLine, need: planLine ? planLine.need : x.need, cost: cost, qty: qty };
    }
    var stopsIn = [];
    draft.stops.forEach(function (st) {
      var lines = st.lines.map(function (x) { return entry(x, x.planLine); }).filter(Boolean);
      // pluxeeDraft: what the field suggested, so the engine knows whether the household changed it.
      if (lines.length) stopsIn.push({ sellerId: st.sellerId, lines: lines, pluxee: U.num(d['plux_' + st.sellerId], 0), pluxeeDraft: st.pluxee, card: U.num(d['card_' + st.sellerId], 0) });
    });
    var other = draft.others.map(function (x) { return entry(x, null); }).filter(Boolean);
    if (other.length) {
      var ex = stopsIn.filter(function (s) { return s.sellerId === d.otherSeller; })[0];
      if (ex) ex.lines = ex.lines.concat(other); else stopsIn.push({ sellerId: d.otherSeller, lines: other, pluxee: 0, card: 0 });
    }
    if (missingAmount) { UI.toast('Enter what you paid for the ticked items (or untick them)'); return; }
    if (badQty) { UI.toast('Enter the quantity you bought (above 0) for the ticked items'); return; }
    if (!stopsIn.length) { UI.toast('Nothing selected'); return; }
    var created = A.finishTrip(plan, { date: d.date, receiptConfirmed: !!d.receiptConfirmed, stops: stopsIn });
    finishPlan = null;
    var t = V.tripsOf(created)[0];
    UI.closeSheet(true);
    if (!t) { UI.toast('Nothing was recorded — the items are no longer on the list'); return; }
    var sv = t.savings;
    UI.toast('Trip saved: ' + t.totalText + (t.saving > 0.005 ? ' · saved ' + (sv.measured > 0.005 ? money(sv.measured, 2) + ' measured' + (sv.estimated > 0.005 ? ' + ≈ ' + money(sv.estimated, 2) + ' est.' : '') : '≈ ' + money(t.saving, 2) + ' (estimate)') +
      (t.travelExtra > 0.005 ? ', net ≈ ' + money(t.net, 2) + ' after travel' : '') : ''), null, null, 6000);
  });

  // =================================================================================== history / trips
  function openHistory() {
    var trips = V.tripsOf(S.all('purchases'));
    var h = trips.length ? '' : '<div class="empty"><b>No trips yet</b>Finished shopping trips appear here with what you paid and saved.</div>';
    var byMonth = U.groupBy(trips, function (t) { return U.monthKey(t.date); });
    Object.keys(byMonth).sort().reverse().forEach(function (m) {
      var ts = byMonth[m], approx = ts.some(function (t) { return t.unconfirmed > 0.005; });
      h += '<div class="section-title">' + esc(V.monthName(m)) + '<span class="small muted">' + (approx ? '≈ ' : '') + money(U.sum(ts, function (t) { return t.total; }), 1) + '</span></div><div class="card flat">';
      ts.forEach(function (t) {
        h += '<div class="inv"><button class="pinfo" data-action="open-trip" data-id="' + esc(t.id) + '"><span class="pname">' + esc(t.shops.join(' + ')) + '</span><span class="pmeta">' + esc(dateLabel(t.date)) + ' · ' + t.lines + ' items' + (t.savingText ? ' · ' + esc(t.savingText) : '') + '</span></button><b>' + esc(t.totalText) + '</b></div>';
      });
      h += '</div>';
    });
    if (trips.some(function (t) { return t.unconfirmed > 0.005; })) h += '<p class="small muted">≈ = includes plan prices that were not checked against a receipt.</p>';
    UI.openSheet('History', h, { key: 'history', render: null });
  }
  UI.onClick('open-history', openHistory);
  UI.onClick('open-trip', function (el) {
    var id = el.getAttribute('data-id');
    var t = V.tripsOf(S.all('purchases')).filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    var unchecked = TS.budget.isUnchecked, sv = t.savings, parts = [];
    if (sv.measured > 0.005) parts.push(money(sv.measured, 2) + ' measured');
    if (sv.estimated > 0.005) parts.push('≈ ' + money(sv.estimated, 2) + ' estimated');
    var h = '<p class="small muted" style="margin-top:0">' + esc(dateLabel(t.date)) + '</p>';
    // Savings stay apart by kind; extra travel (shops visited vs. the usual shop alone) comes off before the net.
    if (parts.length) h += '<p class="small" style="margin-top:0">' + esc('Saved ' + parts.join(' + ') + (t.travelExtra > 0.005 ? ' − ≈ ' + money(t.travelExtra, 2) + ' extra travel → net ≈ ' + money(t.net, 2) : '')) + '</p>';
    t.purchases.forEach(function (p) {
      h += '<div class="card flat"><div class="row between"><b>' + esc(V.sellerName(p.sellerId)) + '</b><b>' + ((p.lines || []).some(unchecked) ? '≈ ' : '') + money(p.total) + '</b></div>';
      (p.lines || []).forEach(function (l) {
        h += '<div class="kv"><span>' + esc(l.name) + (l.qtyBase ? ' · ' + esc(UNITS.fmtBase(l.qtyBase, l.base)) : '') + (l.saving && l.saving.amount > 0 ? ' <span class="chip ' + (l.saving.kind === 'measured' ? 'green' : '') + '">' + (l.saving.kind === 'measured' ? 'saved ' : '≈ saved ') + money(l.saving.amount, 2) + '</span>' : '') + '</span><b>' + (unchecked(l) ? '≈ ' : '') + money(l.cost) + '</b></div>';
      });
      var pay = p.payments || {}, extra = U.num(p.transport && p.transport.extra, 0);
      h += '<p class="small muted" style="margin:6px 0 0">' + [pay.pluxee ? 'Pluxee ' + money(pay.pluxee) : '', pay.card ? 'card ' + money(pay.card) : '', pay.cash ? 'cash ' + money(pay.cash) : ''].filter(Boolean).join(' · ') + (p.transport && p.transport.cost ? ' · travel ≈ ' + money(p.transport.cost, 2) + (extra > 0.005 ? ' (' + money(extra, 2) + ' extra)' : '') : '') + '</p></div>';
    });
    if (t.unconfirmed > 0.005) h += '<p class="small muted">≈ = plan price, not checked against a receipt.</p>';
    h += '<button class="btn danger full" data-action="trip-delete" data-id="' + esc(id) + '">' + icon('trash') + 'Delete this trip</button><p class="small muted">Deleting removes the spending and savings of this trip. Stock and recorded prices stay as they are.</p>';
    UI.openSheet('Trip', h, { push: UI.sheetOpen(), key: 'trip:' + id });
  });
  UI.onClick('trip-delete', function (el) {
    if (!UI.confirm('Delete this trip from the history?')) return;
    A.deleteTrip(el.getAttribute('data-id'));
    UI.closeSheet(true);
    UI.toast('Trip deleted');
  });

  // =================================================================================== lists
  function listsHtml() {
    var active = A.activeListId();
    var lists = S.all('lists').slice().sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
    var h = '<div class="card flat">';
    lists.forEach(function (l) {
      var n = S.all('listItems').filter(function (i) { return i.listId === l.id && !i.done; }).length;
      h += '<div class="inv"><button class="pinfo" data-action="list-select" data-id="' + esc(l.id) + '"><span class="pname">' + esc(l.name) + (l.id === active ? ' <span class="chip green">open</span>' : '') + '</span><span class="pmeta">' + n + ' to buy</span></button></div>';
    });
    h += '</div><form data-form="list-new" class="row" style="gap:8px">' + input('name', '', 'placeholder="New list, e.g. Ramadan, Cats, Party"') + '<button class="btn soft" type="submit">Create</button></form>';
    return h;
  }
  UI.onClick('open-lists', function () { UI.openSheet('My lists', '', { key: 'lists', render: listsHtml }); });
  UI.onClick('list-select', function (el) { A.setActiveList(el.getAttribute('data-id')); UI.closeSheet(true); if (TS.app) TS.app.go('lists'); });
  UI.onSubmit('list-new', function (f) { var d = UI.formData(f); if (!d.name) return; A.createList(d.name); UI.closeSheet(true); if (TS.app) TS.app.go('lists'); UI.toast('List created'); });

  /** What the user changed in a field of the open sheet (null if untouched), so a re-render (sync, photos…) keeps it. */
  function keptValue(form, name) {
    var el = document.querySelector('#sheetBody form[data-form="' + form + '"] [name="' + name + '"]');
    return el && (el.value !== el.defaultValue || el.hasAttribute('data-kept')) ? el.value : null;
  }
  function listOptionsHtml() {
    var id = A.activeListId(), l = id ? S.get('lists', id) : null;
    // Exactly what Clear removes (A.clearBought): every ticked item of the list, also purchased ones the list no longer shows.
    var done = id ? A.itemsOf(id).filter(function (i) { return i.done; }).length : 0;
    var newName = keptValue('list-rename', 'name'), code = keptValue('import-code', 'code');
    return (l ? '<form data-form="list-rename" data-id="' + esc(l.id) + '" class="row" style="gap:8px">' + input('name', newName !== null ? newName : l.name, newName !== null ? 'data-kept' : '') + '<button class="btn soft" type="submit">Rename</button></form>' : '') +
      '<div class="btns">' + (done ? '<button class="btn quiet" data-action="clear-bought">Clear ' + done + ' bought</button>' : '') +
      '<button class="btn quiet" data-action="open-lists">Switch list</button></div>' +
      '<div class="section-title">Bring in a list</div><form data-form="import-code"><textarea class="input" name="code" rows="3"' + (code !== null ? ' data-kept' : '') + ' placeholder="Paste a TUNISMART1:… share code from the old app, or any list (one item per line)">' + esc(code || '') + '</textarea><button class="btn soft full" style="margin-top:8px" type="submit">Add to this list</button></form>' +
      '<div class="btns"><button class="btn quiet" data-action="open-settings">' + icon('gear') + 'Settings</button>' + (S.all('lists').length > 1 && l ? '<button class="btn danger" data-action="list-delete" data-id="' + esc(l.id) + '">Delete list</button>' : '') + '</div>';
  }
  // Rendered (not a snapshot) so the Clear count follows the list: gone once cleared, back after Undo.
  UI.onClick('open-list-options', function () { UI.openSheet('List options', '', { key: 'list-options', render: listOptionsHtml }); });
  UI.onSubmit('list-rename', function (f) { A.renameList(f.getAttribute('data-id'), UI.formData(f).name); UI.closeSheet(true); });
  UI.onClick('list-delete', function (el) {
    var l = S.get('lists', el.getAttribute('data-id'));
    if (!l || !UI.confirm('Delete “' + l.name + '” and its items?')) return;
    A.deleteList(l.id); UI.closeSheet(true); UI.toast('List deleted');
  });
  UI.onSubmit('import-code', function (f) {
    var text = UI.formData(f).code;
    if (!text) return;
    var data = TS.seed.decodeShareCode(text);
    if (data) { var r = A.importV2(data); UI.closeSheet(true); UI.toast('Imported ' + r.items + ' items and ' + r.prices + ' prices (marked as entered, please check)'); return; }
    // A share code that does not decode was cut short when copied: never turn it into list items.
    if (/TUNISMART1:/i.test(text)) { UI.toast('This share code is incomplete — copy the whole message again and paste it here', null, null, 6000); return; }
    var res = A.addFromText(text, A.activeListId());
    UI.closeSheet(true);
    UI.toast('Added ' + res.length + ' item' + (res.length === 1 ? '' : 's'));
  });

  // =================================================================================== settings
  function settingsHtml() {
    var hh = S.household();
    var tr = Object.assign({}, TS.optimizer.DEFAULT_TRANSPORT, hh.transport || {});
    var pets = hh.pets || {};
    var cid = E.convenientId(S.snapshot());
    var theme = S.meta('theme', 'system');
    var h = '<div class="section-title" id="set-household">Budget &amp; household</div><form class="card flat" data-form="household">' +
      '<div class="grid2">' + field('Monthly budget (DT)', num('budget', (hh.budget || {}).monthly), 'Baseline ' + esc(money(TS.budget.baselineOf(hh.budget), 0)) + ', kept to compare') + field('Pluxee per month (DT)', num('pluxeeMonthly', hh.pluxeeMonthly)) + '</div>' +
      '<div class="grid3">' + field('Adults', num('adults', hh.adults)) + field('Cats', num('cats', pets.cats)) + field('Cooked meals / day', num('mealsPerDay', hh.mealsPerDay)) + '</div>' +
      field('Partner’s name in the app', input('partnerLabel', hh.partnerLabel || 'Hubby')) +
      check('freezer', !(hh.storage && hh.storage.freezer === false), 'We have a freezer (bulk meat/bread can be frozen)') +
      '<button class="btn primary full" type="submit">Save</button></form>';
    h += '<div class="section-title" id="set-shops">Shops<button class="linkbtn" data-action="seller-edit">+ Add shop</button></div><div class="card flat">';
    sellersSorted().forEach(function (s) {
      var t = CAT.SELLER_TYPES.filter(function (x) { return x.key === s.type; })[0];
      h += '<div class="inv"><button class="pinfo" data-action="seller-edit" data-id="' + esc(s.id) + '"><span class="pname">' + esc(s.name) + (s.id === cid ? ' <span class="chip green">usual shop</span>' : '') + (s.disabled ? ' <span class="chip">hidden</span>' : '') + '</span><span class="pmeta">' +
        esc([t ? t.label : s.type, s.distanceKm !== null && s.distanceKm !== undefined ? trimNum(s.distanceKm) + ' km' : 'distance not set', s.zone, s.pluxee ? 'Pluxee' : ''].filter(Boolean).join(' · ')) + '</span></button></div>';
    });
    h += '</div>';
    h += '<div class="section-title" id="set-trip">Trips</div>' + tripForm(tr);
    h += '<div class="section-title" id="set-cats">Cats</div><form class="card flat" data-form="cats"><div class="grid3">' + field('Dry food g/cat/day', num('dry', pets.dryGramsPerCatPerDay)) + field('Wet food g/cat/day', num('wet', pets.wetGramsPerCatPerDay)) + field('Litter kg/week', num('litter', pets.litterKgPerWeek)) + '</div>' +
      // Optional: pouches counted one by one, litter sold by the litre.
      '<div class="grid2">' + field('Wet pouches per cat per day', num('pouches', pets.wetPouchesPerCatPerDay)) + field('Litter, litres per week', num('litterLitres', pets.litterLitresPerWeek)) + '</div>' +
      '<p class="small muted" style="margin-top:0">Used for cost per serving and per month. Check the food’s feeding guide or ask your vet.</p><button class="btn primary full" type="submit">Save</button></form>';
    h += '<div class="section-title">Appearance</div><div class="card flat"><div class="seg">' + [['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(function (t) { return '<button class="' + (theme === t[0] ? 'on' : '') + '" data-action="theme-set" data-theme="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '<div class="btns"><button class="btn quiet" data-action="banner-change">' + icon('image') + 'Change banner photo</button>' + (S.meta('bannerImage', null) ? '<button class="btn quiet" data-action="banner-reset">Default banner</button>' : '') + '</div></div>';
    var sh = V.shareState();
    h += '<div class="section-title">Live sharing</div><div class="card flat"><div class="row between"><span class="small">' + esc(sh.detail || sh.text) + '</span><button class="btn soft small" data-action="open-share">' + (SY.configured() ? 'Manage' : 'Set up') + '</button></div></div>';
    h += '<div class="section-title">Your data</div><div class="card flat"><div class="btns" style="margin-top:0"><button class="btn quiet" data-action="export-backup">Save a backup</button><button class="btn quiet" data-action="import-backup">Restore / import</button></div>' +
      '<p class="small muted">A backup contains lists, prices, stock, trips, settings and your own photos (up to about 10 MB of photos; pictures found on Open Food Facts download again). When you restore, you choose: replace this phone’s data with the backup, or merge it, keeping newer changes made on this phone. You can also import a backup file from the previous TuniSmart version.</p>' +
      '<button class="btn danger full" data-action="reset-all">Erase everything on this phone</button></div>';
    h += '<details class="more"><summary>How TuniSmart decides</summary><div class="small muted" style="line-height:1.55">' +
      '<p>Prices come only from what you record (shelf, receipt, memory or estimate). Each price shows where it came from and how old it is; old prices are flagged, never shown as current. There is no live connection to any shop’s catalogue.</p>' +
      '<p>The plan picks the cheapest realistic total including travel. An extra shop is only added if it saves at least the amount you set per extra stop. Your brand and quality rules always come before the cheapest price.</p>' +
      '<p>Savings are counted once per item. “Measured” needs a confirmed price paid and a shelf or receipt price at your usual shop; everything else is labelled as an estimate.</p>' +
      '<p>Photos from Open Food Facts are suggestions until you confirm them. Your own photos stay on the phone' + (SY.ready() ? ' and in your household’s private storage' : '') + '.</p></div></details>';
    return h;
  }
  function tripForm(tr) {
    // Choosing how you travel fills in its usual costs (transport-mode handler); online shops carry their own delivery fee.
    var modes = TS.optimizer.TRANSPORT_MODES, mode = modes.filter(function (m) { return m.key === tr.mode; })[0] || modes[0];
    // Preferred shopping area: one of the areas set on the shops (Shops › Area / zone).
    var zones = [], seen = {}, zoneSel = tr.preferredZone || '';
    S.all('sellers').forEach(function (s) { var z = String(s.zone || '').trim(), k = U.key(z); if (k && !seen[k]) { seen[k] = z; zones.push(z); } });
    if (zoneSel && seen[U.key(zoneSel)]) zoneSel = seen[U.key(zoneSel)]; else if (zoneSel) zones.push(zoneSel);
    return '<form class="card flat" data-form="transport">' +
      field('Usually travel by', '<select class="input" name="mode" data-change="transport-mode">' + modes.map(function (m) { return opt(m.key, m.label, mode.key); }).join('') + '</select>') +
      '<div class="grid2">' + field('Cost per km (DT)', num('costPerKm', tr.costPerKm), '<span class="mode-hint">' + esc(mode.hint) + '</span>') + field('Cost per stop (DT)', num('perStopCost', tr.perStopCost), 'parking, time') + '</div>' +
      '<div class="grid3">' + field('Default km', num('defaultDistanceKm', tr.defaultDistanceKm)) + field('Max shops', num('maxStops', tr.maxStops)) + field('Min DT / extra shop', num('minExtraStopSaving', tr.minExtraStopSaving)) + '</div>' +
      field('Preferred shopping area', '<select class="input" name="preferredZone">' + opt('', 'No preference', zoneSel) + zones.map(function (z) { return opt(z, z, zoneSel); }).join('') + '</select>',
        zones.length ? 'Visited first; a shop outside it must save twice the minimum.' : 'Give your shops an area under Shops to choose one.') +
      '<p class="small muted" style="margin-top:0">An extra shop is only planned when it saves at least the minimum after travel. Set each shop’s distance under Shops for accurate costs.</p>' +
      '<button class="btn primary full" type="submit">Save</button></form>';
  }
  function openSettings(section) {
    UI.openSheet('Settings', '', { key: 'settings', render: settingsHtml, push: UI.sheetKey() === 'list-options' });
    if (section) setTimeout(function () { var t = $('set-' + section); if (t) t.scrollIntoView({ block: 'start' }); }, 50);
  }
  UI.onClick('open-settings', function (el) { openSettings(el.getAttribute('data-section')); });
  UI.onClick('open-trip-settings', function () {
    var hh = S.household();
    UI.openSheet('Trip settings', tripForm(Object.assign({}, TS.optimizer.DEFAULT_TRANSPORT, hh.transport || {})) + '<button class="btn quiet full" data-action="open-settings" data-section="shops">Shop distances &amp; Pluxee</button>', { key: 'trip-settings' });
  });
  UI.onSubmit('household', function (f) {
    var d = UI.formData(f), hh = S.household();
    var budget = U.num(d.budget);
    if (!(budget > 0)) { UI.toast('Enter the monthly budget'); return; }
    A.updateHousehold({ budget: Object.assign({}, hh.budget, { monthly: budget }), pluxeeMonthly: U.num(d.pluxeeMonthly, 0), adults: Math.max(1, Math.round(U.num(d.adults, 2))),
      // No "Area" field any more (the preferred area is in Trip settings): the stored hh.area is left as it is.
      pets: Object.assign({}, hh.pets, { cats: Math.max(0, Math.round(U.num(d.cats, 0))) }), mealsPerDay: Math.max(1, Math.min(3, Math.round(U.num(d.mealsPerDay, 1)))),
      partnerLabel: d.partnerLabel || 'Hubby', storage: Object.assign({}, hh.storage, { freezer: !!d.freezer }) });
    UI.toast('Saved');
  });
  UI.onSubmit('transport', function (f) {
    var d = UI.formData(f), hh = S.household();
    A.updateHousehold({ transport: Object.assign({}, hh.transport, { mode: d.mode, costPerKm: U.num(d.costPerKm, 0), perStopCost: U.num(d.perStopCost, 0), defaultDistanceKm: U.num(d.defaultDistanceKm, 3),
      maxStops: Math.max(1, Math.min(6, Math.round(U.num(d.maxStops, 4)))), minExtraStopSaving: Math.max(0, U.num(d.minExtraStopSaving, 3)), preferredZone: d.preferredZone || '' }) });
    UI.toast('Trip settings saved — the plan is updated');
    if (UI.sheetKey() === 'trip-settings') UI.closeSheet(true);
  });
  // The way of travelling fills in its usual costs; the numbers stay editable and are what the plan uses.
  UI.onChange('transport-mode', function (el) {
    var m = TS.optimizer.TRANSPORT_MODES.filter(function (x) { return x.key === el.value; })[0], f = el.form;
    if (!m || !f) return;
    f.elements.costPerKm.value = trimNum(m.costPerKm);
    f.elements.perStopCost.value = trimNum(m.perStopCost);
    var hint = f.querySelector('.mode-hint');
    if (hint) hint.textContent = m.hint;
  });
  UI.onSubmit('cats', function (f) {
    var d = UI.formData(f), hh = S.household();
    A.updateHousehold({ pets: Object.assign({}, hh.pets, { dryGramsPerCatPerDay: U.num(d.dry), wetGramsPerCatPerDay: U.num(d.wet), litterKgPerWeek: U.num(d.litter),
      wetPouchesPerCatPerDay: U.num(d.pouches), litterLitresPerWeek: U.num(d.litterLitres) }) });
    UI.toast('Saved');
  });
  UI.onClick('seller-edit', function (el) {
    var s = el.getAttribute('data-id') ? S.get('sellers', el.getAttribute('data-id')) : null;
    var cid = E.convenientId(S.snapshot());
    var h = '<form data-form="seller"' + (s ? ' data-id="' + esc(s.id) + '"' : '') + '>' + field('Name', input('name', s ? s.name : '', 'required')) +
      field('Type', '<select class="input" name="type">' + CAT.SELLER_TYPES.map(function (t) { return opt(t.key, t.label, s ? s.type : 'local'); }).join('') + '</select>') +
      '<div class="grid2">' + field('Distance from home (km)', num('distanceKm', s ? s.distanceKm : '')) + field('Area / zone', input('zone', s ? s.zone : '', 'placeholder="shops close together share a zone"')) + '</div>' +
      field('Delivery fee (DT, online shops)', num('deliveryFee', s ? s.deliveryFee : '')) +
      check('pluxee', s ? s.pluxee : false, 'Accepts Pluxee') + check('convenient', s ? s.id === cid : false, 'This is our usual, most convenient shop (savings are measured against it)') +
      check('disabled', s ? s.disabled : false, 'Hide this shop from plans') +
      '<button class="btn primary full" type="submit">Save</button></form>';
    UI.openSheet(s ? s.name : 'New shop', h, { push: true });
  });
  UI.onSubmit('seller', function (f) {
    var d = UI.formData(f), id = f.getAttribute('data-id');
    if (!d.name) { UI.toast('Enter a name'); return; }
    var fields = { name: d.name, type: d.type, distanceKm: U.num(d.distanceKm), zone: d.zone, deliveryFee: U.num(d.deliveryFee), pluxee: !!d.pluxee, disabled: !!d.disabled };
    var s;
    if (id) s = A.updateSeller(id, fields);
    else {
      var known = {};
      S.all('sellers').forEach(function (x) { known[x.id] = true; });
      s = A.addSeller(fields);
      // addSeller hands back the shop that already has this name: a "new shop" form must not overwrite its settings.
      if (s && known[s.id]) { UI.toast('“' + s.name + '” is already in your shops — open it from the list to change it', null, null, 5000); return; }
      if (s) s = A.updateSeller(s.id, fields);
    }
    var msg = 'Saved', conv = f.elements.convenient;
    if (s && d.convenient) A.updateHousehold({ convenientSellerId: s.id });
    else if (s && conv && conv.defaultChecked && s.id === E.convenientId(S.snapshot())) {
      // Unticked on the usual shop: clear both places the engine reads it from (household setting, the seller's own flag).
      if (S.household().convenientSellerId === s.id) A.updateHousehold({ convenientSellerId: null });
      if (s.convenient) A.updateSeller(s.id, { convenient: false });
      var next = E.convenientId(S.snapshot()), ns = next ? S.get('sellers', next) : null;
      msg = ns ? 'Saved — ' + ns.name + ' is now your usual shop' : 'Saved — no usual shop now, so savings are not counted until you choose one';
    }
    UI.closeSheet();
    UI.toast(msg);
  });
  UI.onClick('theme-set', function (el) { S.setMeta('theme', el.getAttribute('data-theme')); if (TS.app) TS.app.applyTheme(); });
  UI.onClick('banner-change', function () {
    return UI.pickFile('fileUpload').then(function (file) {
      if (!file) return;
      return IMG.downscale(file, 1400, 0.85).then(function (blob) { return TS.db.putBlob('banner', blob); }).then(function () { S.setMeta('bannerImage', Date.now()); if (TS.app) TS.app.applyBanner(); UI.toast('Banner updated'); });
    });
  });
  UI.onClick('banner-reset', function () { TS.db.deleteBlob('banner'); S.setMeta('bannerImage', null); if (TS.app) TS.app.applyBanner(); });
  UI.onClick('export-backup', function () {
    UI.toast('Preparing the backup…');
    return A.exportBackup().then(function (backup) {
      var json = JSON.stringify(backup);
      var name = 'tunismart-backup-' + U.isoDate(new Date()) + '.json';
      var n = backup.photosIncluded || 0, skipped = backup.photosSkipped || 0;
      var what = n ? ' with ' + n + ' photo' + (n === 1 ? '' : 's') : '';
      var left = skipped ? ' ' + skipped + ' older photo' + (skipped === 1 ? ' did' : 's did') + ' not fit and ' + (skipped === 1 ? 'was' : 'were') + ' left out.' : '';
      var N = root.TuniSmartNative, ok = null;
      if (N && N.saveFile) {
        // In the app the phone writes the file: an error there is a failure too. The download link below is for a
        // browser only — the app's WebView ignores it, so it must never claim a saved file here.
        try { ok = N.saveFile(name, json); } catch (e) { ok = false; }
        // A phone app that answers says whether the file was written; an older one only opens the "save to" choice.
        if (ok === false) { UI.toast('Could not write the backup file on this phone — free some space and try again', null, null, 6000); return; }
        UI.toast((ok === true ? 'Backup ready' : 'Backup prepared') + what + ' — choose where to keep it (Drive, e-mail…).' + left, null, null, left ? 8000 : 5000);
        return;
      }
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      UI.toast('Backup saved' + what + '.' + left, null, null, left ? 8000 : 3000);
    });
  });
  UI.onClick('import-backup', function () {
    return UI.pickFile('fileImport').then(function (file) {
      if (!file) return;
      return file.text().then(function (t) {
        var obj = JSON.parse(t), replace = false;
        if (obj && obj.app === 'TuniSmart' && obj.data) {
          // After a reinstall or on a new phone the backup must come back as it was; otherwise merging keeps newer changes.
          var at = obj.exportedAt ? new Date(obj.exportedAt) : null; // the local day it was made (the file has UTC)
          replace = UI.confirm('Replace this phone’s data with the backup from ' + (at && !isNaN(at.getTime()) ? dateLabel(at) : 'an earlier date') + '?\n\nOK: this phone gets exactly the backup — best after a reinstall or on a new phone.' +
            (SY.configured() ? ' Live sharing on this phone is disconnected — set it up again afterwards.' : '') + '\nCancel: other choices.');
          if (!replace && !UI.confirm('Merge the backup into this phone’s data instead? Newer changes made on this phone are kept.')) return;
          if (replace) { SY.forget(); resetShare(); }
          UI.toast(replace ? 'Restoring the backup…' : 'Merging the backup…');
        }
        return A.importBackup(obj, { replace: replace }).then(function (r) {
          if (r.kind !== 'backup') { UI.toast('Imported ' + r.items + ' items and ' + r.prices + ' prices from the old app'); return; }
          if (replace && TS.app) { TS.app.applyTheme(); TS.app.applyBanner(); }
          var msg = r.mode === 'replace' ? 'Backup restored: ' + r.count + ' records' : r.count ? 'Restored ' + r.count + ' records' : 'Nothing newer in the backup';
          if (r.kept) msg += ' · ' + r.kept + ' kept as they are newer on this phone';
          if (r.photos) msg += ' · ' + r.photos + ' photo' + (r.photos === 1 ? '' : 's');
          if (r.photosMissing) msg += ' · ' + r.photosMissing + ' photo' + (r.photosMissing === 1 ? ' was' : 's were') + ' not in the backup — take ' + (r.photosMissing === 1 ? 'it' : 'them') + ' again or use Find';
          UI.toast(msg, null, null, 7000);
        });
      });
    }).catch(function (e) { UI.toast('Could not read that file: ' + e.message); });
  });
  UI.onClick('reset-all', function () {
    if (!UI.confirm('Erase all TuniSmart data on this phone? Save a backup first if unsure.')) return;
    SY.forget();
    return A.resetAll().then(function () { root.location.reload(); });
  });

  // =================================================================================== sharing / profile
  // Members and the latest invite are kept here, not only in the DOM: any store or sync change re-renders this sheet.
  var memberState = { hid: null, rows: null, error: null }, memberSeq = 0, lastInvite = null;
  function membersHtml() {
    var m = memberState.hid === SY.householdId() ? memberState : {};
    if (m.rows) return m.rows.map(function (r) { return '<div class="kv"><span>' + esc(r.display_name || 'Member') + (r.user_id === S.memberId() ? ' (you)' : '') + '</span><b>' + esc(r.role || '') + '</b></div>'; }).join('') || 'Only you so far.';
    return m.error ? esc('Could not load members: ' + m.error) : 'Loading members…';
  }
  function inviteHtml() {
    var inv = lastInvite;
    if (inv && (inv.hid !== SY.householdId() || (inv.expiresAt && inv.expiresAt <= Date.now()))) inv = lastInvite = null; // expired, or another household
    if (!inv) return '';
    var text = 'Join our TuniSmart household: open TuniSmart → tap + next to “Share with” → sign in → enter the code ' + inv.code + (inv.exp ? ' (valid until ' + inv.exp + ')' : '') + '.';
    return '<div class="notice"><div class="small">Invite code</div><div class="big" style="letter-spacing:2px">' + esc(inv.code) + '</div>' + (inv.exp ? '<div class="small">valid until ' + esc(inv.exp) + ', single use</div>' : '') +
      '<button class="btn soft full" style="margin-top:8px" data-action="invite-send" data-text="' + esc(text) + '">' + icon('share') + 'Send it</button></div>';
  }
  /** After sign-out / disconnect: forget the members and invite (an answer still on its way is ignored). */
  function resetShare() { memberState = { hid: null, rows: null, error: null }; memberSeq++; lastInvite = null; }
  /** The partner under "your photo": a picture of them set from this phone (kept on it only) until their own photo comes
      from their phone — then that one, with nothing to change here. No row with two or more other members. */
  function partnerRow() {
    var pa = V.partnerInfo();
    if (!pa) return '';
    var name = esc(pa.name);
    var shown = V.shownPhoto([pa.own, pa.picture], function () { if (UI.sheetKey() === 'share') UI.refreshSheet(false); });
    // Their own photo once it shows on this phone; until then (not sent or downloaded yet) this phone's picture, which can be changed.
    var own = !!pa.own && shown === pa.own;
    var face = shown ? '<img data-img="' + esc(shown) + '" alt="">' : esc(UI.initials(pa.name));
    var text = '<div style="flex:1;min-width:0"><b>' + name + '</b><div class="small muted">' + (own ? name + '’s own photo' : 'Only on this phone — ' + name + '’s own photo replaces it once they add one.') + '</div></div>';
    if (own) return '<div class="row" style="margin-top:10px"><span class="avatar partner">' + face + '</span>' + text + '</div>';
    return '<div class="row" style="margin-top:10px"><button class="avatar partner" data-action="partner-photo" aria-label="' + (pa.picture ? 'Change ' + name + '’s photo' : 'Add a photo of ' + name) + '">' + face + '</button>' + text +
      (pa.picture ? '<button class="btn quiet small" data-action="partner-photo-remove">Remove</button>' : '') + '</div>';
  }
  function shareHtml() {
    var sh = V.shareState(), hh = S.household(), prof = S.profile();
    var me = (hh.members || {})[S.memberId()] || {};
    var h = '<div class="card flat"><div class="row"><button class="avatar" data-action="profile-photo" aria-label="Change my photo">' + (me.photoImageId ? '<img data-img="' + esc(me.photoImageId) + '" alt="">' : esc(UI.initials(prof.name))) + '</button>' +
      // "Me" / "Member" are the defaults, not names: the field starts empty with its placeholder.
      '<form data-form="profile" class="row" style="gap:8px;flex:1">' + input('name', /^(me|member)$/i.test(String(prof.name || '').trim()) ? '' : prof.name || '', 'placeholder="Your name"') + '<button class="btn soft" type="submit">Save</button></form></div>' + partnerRow() + '</div>';
    h += '<div class="section-title">Live sharing<span class="sync-pill ' + sh.cls + '">' + esc(sh.text) + '</span></div><div class="card flat"><p class="small" style="margin-top:0">' + esc(sh.detail) + '</p>';
    if (!SY.configured()) {
      h += '<p class="small muted">Both phones can see the same lists, prices, stock and photos within seconds. This needs a free Supabase project (one-time setup, see the README). Until then, everything works on this phone only and you can send the list as a message.</p>' +
        '<form data-form="sync-config">' + field('Project URL', input('url', '', 'placeholder="https://xxxx.supabase.co" autocapitalize="off" spellcheck="false"')) +
        field('Public anon key', '<textarea class="input" name="key" rows="3" autocapitalize="off" spellcheck="false" placeholder="eyJ… or sb_publishable_…"></textarea>', 'Never paste the secret service_role key here.') +
        '<button class="btn primary full" type="submit">Connect</button></form>';
    } else if (sh.state === 'signed-out' || !SY.session()) {
      h += '<form data-form="sync-auth">' + field('Email', input('email', '', 'type="email" autocomplete="email" autocapitalize="off"')) + field('Password', input('password', '', 'type="password" autocomplete="current-password" minlength="6"')) +
        '<div class="btns" style="margin-top:0"><button class="btn primary" type="submit" name="how" value="in">Sign in</button><button class="btn quiet" type="submit" name="how" value="up" data-action="auth-up">Create account</button></div></form>';
    } else if (!SY.householdId()) {
      h += '<form data-form="sync-join">' + field('Invite code from ' + (hh.partnerLabel || 'your partner'), input('code', '', 'autocapitalize="characters" placeholder="ABCD-EFGH"')) + '<button class="btn primary full" type="submit">Join our household</button></form>' +
        '<p class="small muted" style="text-align:center">or, if you are the first one</p><form data-form="sync-create"><button class="btn soft full" type="submit">Create our household from this phone</button></form>';
    } else {
      h += '<div id="memberBox" class="small muted">' + membersHtml() + '</div><div class="btns"><button class="btn primary" data-action="sync-invite">' + icon('plus') + 'Invite ' + esc(hh.partnerLabel || 'partner') + '</button><button class="btn quiet" data-action="sync-pull">Sync now</button></div>' +
        '<div id="inviteBox">' + inviteHtml() + '</div>';
    }
    if (SY.configured()) h += '<div class="btns">' + (SY.session() ? '<button class="btn quiet small" data-action="sync-signout">Sign out</button>' : '') +
      (SY.session() && SY.householdId() ? '<button class="btn quiet small" data-action="sync-leave">Leave this household</button>' : '') + '<button class="btn danger small" data-action="sync-forget">Disconnect this phone</button></div>';
    h += '</div><div class="section-title">Without live sharing</div><div class="card flat"><button class="btn soft full" data-action="share-plan">' + icon('share') + 'Send the list as a message</button></div>';
    return h;
  }
  function openShare() {
    // The invite is single use: show it while this sheet is open, not again next time (it may have been used by then).
    UI.openSheet('Sharing', '', { key: 'share', render: shareHtml, onClose: function () { lastInvite = null; } });
    loadMembers();
  }
  /** Fetch the household's members: when the sheet opens, after sign-in / create / join and on "Sync now" — not on every render. */
  function loadMembers() {
    if (!SY.ready()) return;
    var hid = SY.householdId(), seq = ++memberSeq;
    function show() { var box = $('memberBox'); if (box) box.innerHTML = membersHtml(); }
    SY.members().then(function (rows) {
      if (seq !== memberSeq || SY.householdId() !== hid) return; // superseded by a newer request, a sign-out or another household
      rows = rows || [];
      // Someone new joined since the last look: the invite has just been used.
      if (lastInvite && memberState.hid === hid && memberState.rows && rows.length > memberState.rows.length) lastInvite = null;
      memberState = { hid: hid, rows: rows, error: null };
      var hh = S.household(), map = Object.assign({}, hh.members || {}), me = S.memberId(), listed = {};
      var changed = false;
      rows.forEach(function (r) {
        listed[r.user_id] = 1;
        var m = map[r.user_id];
        if (!m || m.name !== r.display_name || m.left) { m = Object.assign({}, m, { name: r.display_name }); delete m.left; map[r.user_id] = m; changed = true; }
      });
      // A member the server no longer lists left the household (or was removed): no longer shown as the partner. Only
      // from a list that includes this account — any other answer is not this household's real list.
      if (listed[me]) Object.keys(map).forEach(function (k) { if (k !== 'me' && !listed[k] && map[k] && !map[k].left) { map[k] = Object.assign({}, map[k], { left: true }); changed = true; } });
      if (changed) A.updateHousehold({ members: map });
      show();
    }).catch(function (e) {
      if (seq !== memberSeq) return;
      if (memberState.hid !== hid || !memberState.rows) memberState = { hid: hid, rows: null, error: (e && e.message) || 'no connection' }; // keep a list already shown
      show();
    });
  }
  UI.onClick('open-share', openShare);
  UI.onSubmit('profile', function (f) {
    var name = UI.formData(f).name || 'Me';
    A.setProfile({ name: name });
    var hh = S.household(), map = Object.assign({}, hh.members || {});
    map[S.memberId()] = Object.assign({}, map[S.memberId()], { name: name });
    if (S.memberId() !== 'me') delete map.me;
    A.updateHousehold({ members: map });
    UI.toast('Saved');
  });
  UI.onClick('profile-photo', function () {
    return UI.pickFile('fileUpload').then(function (file) {
      if (!file) return;
      return IMG.downscale(file, 400, 0.85).then(function (blob) {
        var id = U.uid('img');
        return TS.db.putBlob(id, blob).then(function () {
          S.put('images', { id: id, productId: null, source: 'photo', kind: 'avatar', match: 'confirmed', confirmedBy: S.memberId(), cached: true, bytes: blob.size, createdAt: Date.now() });
          var hh = S.household(), map = Object.assign({}, hh.members || {});
          map[S.memberId()] = Object.assign({ name: S.profile().name }, map[S.memberId()], { photoImageId: id });
          A.updateHousehold({ members: map });
          SY.queueImageUpload(id);
        });
      });
    });
  });
  // A picture of the partner from this phone: downscaled like an avatar, kept in this phone's photo store and settings
  // only (never synced, saved in backups); it replaces the one set before. Their own photo, once they add one, wins.
  function partnerName() { return (V.partnerInfo() || { name: S.household().partnerLabel || 'Hubby' }).name; }
  function dropBlob(id) { Promise.resolve().then(function () { return TS.db.deleteBlob(id); }).catch(function () { /* unused: erased with the rest */ }); }
  UI.onClick('partner-photo', function () {
    return UI.pickFile('fileUpload').then(function (file) {
      if (!file) return;
      return IMG.downscale(file, 400, 0.85).then(function (blob) {
        var id = U.uid('partner'), old = V.partnerPhoto();
        return TS.db.putBlob(id, blob).then(function () {
          S.setMeta('partnerPhoto', id);
          if (old && old !== id) dropBlob(old);
          UI.toast('Photo of ' + partnerName() + ' saved on this phone');
        });
      });
    });
  });
  UI.onClick('partner-photo-remove', function () {
    var id = V.partnerPhoto(), name = partnerName();
    if (!id) return;
    return Promise.resolve().then(function () { return TS.db.getBlob(id); }).catch(function () { return null; }).then(function (blob) {
      S.setMeta('partnerPhoto', null);
      dropBlob(id);
      // Undo puts the same picture back (kept in memory meanwhile), unless another one was chosen since.
      UI.toast('Photo of ' + name + ' removed', blob ? 'Undo' : null, blob ? function () {
        if (V.partnerPhoto()) return;
        Promise.resolve().then(function () { return TS.db.putBlob(id, blob); }).then(function () { S.setMeta('partnerPhoto', id); }, UI.report);
      } : null);
    });
  });
  UI.onSubmit('sync-config', function (f) {
    var d = UI.formData(f);
    SY.configure(d.url, d.key);
    UI.refreshSheet(true);
  });
  /** Sign in, or create the account when `up`. */
  function authSubmit(f, up) {
    var d = UI.formData(f);
    if (!d.email || !d.password) { UI.toast('Enter email and password'); return; }
    UI.toast(up ? 'Creating account…' : 'Signing in…');
    return (up ? SY.signUp(d.email, d.password).then(function (r) {
      if (!r.signedIn) { UI.toast('Check your email to confirm the account, then sign in', null, null, 7000); return; }
      return SY.afterSignIn();
    }) : SY.signIn(d.email, d.password)).then(function () { UI.refreshSheet(true); loadMembers(); });
  }
  // "Create account" signs up directly: no flag shared with the submit handler, which a submit blocked by validation
  // (bad email, short password) used to leave set, turning the next "Sign in" into a sign-up. Needs no requestSubmit (Chrome < 76).
  UI.onClick('auth-up', function (el) {
    var f = el.form;
    if (!f || (f.reportValidity && !f.reportValidity())) return;
    return authSubmit(f, true);
  });
  UI.onSubmit('sync-auth', function (f, ev) { return authSubmit(f, !!(ev && ev.submitter && ev.submitter.value === 'up')); });
  UI.onSubmit('sync-create', function () {
    UI.toast('Creating your household and uploading this phone’s data…');
    return SY.createHousehold(S.household().name || 'Our home', S.profile().name || 'Me').then(function () { UI.refreshSheet(true); loadMembers(); UI.toast('Household created — now invite ' + (S.household().partnerLabel || 'your partner')); });
  });
  UI.onSubmit('sync-join', function (f) {
    var code = UI.formData(f).code;
    if (!code) { UI.toast('Enter the invite code'); return; }
    UI.toast('Joining…');
    return SY.joinHousehold(code, S.profile().name || 'Me').then(function () {
      var map = Object.assign({}, S.household().members || {});
      map[S.memberId()] = Object.assign({}, map[S.memberId()], { name: S.profile().name || 'Me' });
      delete map[S.memberId()].left; // back in a household this account had left
      A.updateHousehold({ members: map });
      UI.refreshSheet(true); loadMembers(); UI.toast('Joined — your lists are now shared');
    });
  });
  UI.onClick('sync-invite', function () {
    return SY.createInvite().then(function (inv) {
      var code = typeof inv === 'string' ? inv : String((inv && inv.code) || '');
      if (!code) { UI.toast('Could not create an invite — try again'); return; }
      var at = inv && inv.expires_at ? new Date(inv.expires_at) : null;
      if (at && isNaN(at.getTime())) at = null;
      lastInvite = { hid: SY.householdId(), code: code, expiresAt: at ? at.getTime() : null, exp: at ? at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '' };
      var box = $('inviteBox');
      if (box) box.innerHTML = inviteHtml();
    });
  });
  UI.onClick('invite-send', function (el) { UI.native.share('TuniSmart invite', el.getAttribute('data-text')); });
  UI.onClick('sync-pull', function () { return SY.pullNow().then(function () { UI.toast('Up to date'); loadMembers(); }); });
  UI.onClick('sync-signout', function () { SY.signOut(); resetShare(); UI.refreshSheet(true); });
  // Membership removed on the server (e.g. this phone created a household by mistake): it can then join the right one.
  UI.onClick('sync-leave', function () {
    if (!UI.confirm('Leave this household? This phone stops sharing with it and keeps its own data. You can then join with an invite code or create a household.')) return;
    UI.toast('Leaving the household…');
    return SY.leaveHousehold().then(function () { resetShare(); UI.refreshSheet(true); UI.toast('You left the household — your data stays on this phone'); });
  });
  UI.onClick('sync-forget', function () {
    if (!UI.confirm('Disconnect this phone from live sharing? Your data stays on this phone.')) return;
    SY.forget(); resetShare(); UI.refreshSheet(true);
  });

  TS.sheets = { openProduct: openProduct, openAddPrice: openAddPrice, openSettings: openSettings, openShare: openShare, openHistory: openHistory, openFinishTrip: openFinishTrip, loadMembers: loadMembers };
})(typeof globalThis !== 'undefined' ? globalThis : this);
