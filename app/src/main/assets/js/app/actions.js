/* TuniSmart — household actions (business operations). The UI calls these; they never touch the DOM. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, S = TS.store, E = TS.engine, CAT = TS.catalog, UNITS = TS.units, P = TS.prices, BUD = TS.budget, INV = TS.inventory;

  function today() { return U.isoDate(new Date()); }
  /** Two profiles are the same person: the same account, or (before sign-in) the same name set on both phones.
      Unknown ("Me", "Member", empty) is not the same person. */
  function samePerson(a, b) {
    a = a || {}; b = b || {};
    if (a.memberId && b.memberId && a.memberId !== 'me' && b.memberId !== 'me') return a.memberId === b.memberId;
    var na = U.norm(a.name), nb = U.norm(b.name);
    return !!na && na === nb && na !== 'me' && na !== 'member';
  }
  /** The verdict on a promotion price being saved (addPrice, updatePrice), judged as on the day it was seen — a receipt
      entered weeks later is not judged on the regular price its promotion has since fallen back to. Smaller packs are
      looked for among every offer the household would buy, whatever unit it is in (the verdict compares like with like). */
  function promoVerdict(product, recd) {
    var now = new Date(), cat = product ? product.category : null;
    var at = recd.date && U.daysBetween(recd.date, now) > 0 ? U.parseDate(recd.date) : now;
    var snap = S.snapshot(), others = [];
    if (product) {
      var rk = TS.prefs.rankOffers(product, E.offersFor(snap, product, now), null, { bought: TS.prefs.boughtBrandIndex(snap.purchases)[product.id] || [] });
      others = rk.accepted.concat(rk.other).map(function (x) { return x.offer; });
    }
    return P.evaluatePromotion(P.toOffer(recd, at, cat), { now: at, records: E.pricesByProduct(snap)[recd.productId] || [], otherOffers: others, category: cat });
  }

  var A = {
    /** First run / migrations / monthly stock snapshot. legacy = data passed from the previous app version. */
    bootstrap: function (legacy) {
      if (S.isEmpty()) {
        var seed = TS.seed.firstRun(legacy && legacy.v1 ? legacy.v1 : null);
        Object.keys(seed).forEach(function (c) { S.putMany(c, seed[c]); });
        S.setMeta('activeListId', 'list_home');
        S.setMeta('seededAt', Date.now());
        if (legacy && legacy.v2) A.importV2(legacy.v2);
      }
      if (!S.meta('profile')) S.setMeta('profile', { memberId: 'me', name: 'Me' });
      A.ensureStockSnapshot();
    },
    /** The month's opening stock, valued like the closing stock (A.stockContext: estimated remaining quantities, expired
        perishables at 0), so what was used is not overstated. Taken once per month; a value already taken stays as it is. */
    ensureStockSnapshot: function () {
      var hh = S.household();
      var key = U.monthKey(new Date());
      if (!hh.id || (hh.stockSnapshots && hh.stockSnapshots[key] !== undefined)) return;
      var snaps = Object.assign({}, hh.stockSnapshots || {});
      snaps[key] = U.round(INV.stockValue(S.all('inventory'), A.stockContext()), 3);
      S.patch('household', 'main', { stockSnapshots: snaps });
    },

    // ---------- lists ----------
    activeListId: function () {
      var id = S.meta('activeListId');
      if (id && S.get('lists', id)) return id;
      var first = S.all('lists').slice().sort(function (a, b) { return (a.position || 0) - (b.position || 0); })[0];
      return first ? first.id : null;
    },
    setActiveList: function (id) { S.setMeta('activeListId', id); },
    createList: function (name) {
      var l = S.put('lists', { name: name || 'New list', createdAt: Date.now(), position: S.all('lists').length });
      A.setActiveList(l.id);
      return l;
    },
    renameList: function (id, name) { if (name && name.trim()) S.patch('lists', id, { name: name.trim() }); },
    deleteList: function (id) {
      S.all('listItems').filter(function (i) { return i.listId === id; }).forEach(function (i) { S.remove('listItems', i.id); });
      S.remove('lists', id);
      if (S.meta('activeListId') === id) S.setMeta('activeListId', null);
    },
    itemsOf: function (listId) {
      return S.all('listItems').filter(function (i) { return i.listId === listId; })
        .sort(function (a, b) { return (a.done ? 1 : 0) - (b.done ? 1 : 0) || (a.position || 0) - (b.position || 0) || (a.createdAt || 0) - (b.createdAt || 0); });
    },
    clearBought: function (listId) {
      A.itemsOf(listId).filter(function (i) { return i.done; }).forEach(function (i) { S.remove('listItems', i.id); });
    },

    // ---------- products & items ----------
    ensureProduct: function (name, extra) {
      var snap = S.snapshot();
      var p = E.matchProduct(snap, name);
      if (p) return { product: p, created: false };
      var g = CAT.classify(name);
      // A brand the household already recorded (prices, products, preferences) named in the typed text: "harissa Sicam".
      var known = {}, brand = '';
      function addBrand(b) { if (b && String(b).trim()) known[U.key(b)] = known[U.key(b)] || String(b).trim(); }
      // The typed name without the brand's words (whole words, any case or accents), the other words in their order.
      function withoutBrand(b) {
        var words = U.norm(name).split(' '), bw = U.key(b).split(' ');
        for (var i = 0; i + bw.length <= words.length; i++) {
          if (bw.every(function (w, j) { return U.stem(words[i + j]) === w; })) return words.slice(0, i).concat(words.slice(i + bw.length)).join(' ');
        }
        return '';
      }
      if (TS.images && TS.images.knownBrandIn) {
        snap.prices.forEach(function (r) { addBrand(r.brand); });
        snap.products.forEach(function (x) { var pr = x.pref || {}; addBrand(x.brand); addBrand(pr.preferredBrand); (pr.acceptedBrands || []).forEach(addBrand); });
        brand = TS.images.knownBrandIn(name, U.values(known));
        // "Lait Délice" when Lait is already a product (exact name or alias, as above): that product, and Délice (as
        // recorded) as the brand typed for this purchase — a list item takes it as its brand, the product is unchanged.
        var rest = brand ? withoutBrand(brand) : '';
        p = rest ? E.matchProduct(snap, rest) : null;
        if (p) return { product: p, created: false, brand: brand };
      }
      p = S.put('products', Object.assign({ name: name, category: g.category, subtype: g.subtype, brand: brand, aliases: [], pref: {}, trackStock: true, createdAt: Date.now() }, extra || {}));
      return { product: p, created: true };
    },
    /** Parse free text and add each line to a list. Merges duplicates; reports stock at home. */
    addFromText: function (text, listId) {
      var parsed = TS.parse.parseList(text);
      var results = [];
      parsed.forEach(function (row) {
        var ep = A.ensureProduct(row.name);
        var product = ep.product;
        var unit = row.unit || (row.explicitQty ? 'unit' : (CAT.category(product.category).unit || 'unit'));
        if (!row.unit && product.lastUnit) unit = row.explicitQty && UNITS.canon(product.lastUnit) === 'kg' ? 'unit' : product.lastUnit;
        var check = E.checkAdd(S.snapshot(), product, listId, new Date());
        // A known brand typed with an existing product ("Lait Délice"): the brand for this purchase (ep.brand). The
        // product's own preferences stay as they are; a brand already chosen for the item on the list is never replaced.
        if (check.onList) {
          var upd = { qty: U.round(U.num(check.onList.qty, 0) + (row.explicitQty ? row.qty : 0), 3) || check.onList.qty };
          if (ep.brand && !check.onList.brandOverride) upd.brandOverride = ep.brand;
          var merged = S.patch('listItems', check.onList.id, upd);
          results.push({ item: merged, product: product, merged: true, stock: check.stock, brand: ep.brand || '' });
          return;
        }
        var position = A.itemsOf(listId).length;
        // Typed without a quantity or unit: the household's usual quantity for this product (Preferences), if it set one.
        var usual = !row.explicitQty && !row.unit ? TS.prefs.defaultQty(product) : null;
        var item = S.put('listItems', Object.assign({ listId: listId, productId: product.id, name: product.name, qty: usual ? usual.qty : row.qty, unit: usual ? usual.unit : unit, done: false, position: position, addedBy: S.memberId(), createdAt: Date.now() }, ep.brand ? { brandOverride: ep.brand } : {}));
        results.push({ item: item, product: product, created: ep.created, stock: check.stock, brand: ep.brand || '' });
      });
      // This phone added them: look for a picture (once per name/brand/variant; queued, one search at a time).
      if (TS.images && TS.images.autoSuggest) results.forEach(function (r) { if (!r.merged) TS.images.autoSuggest(r.product); });
      // (integration) ... and its prices and promotions online (track A2a; design D10 "item added"), quietly: one check per
      // product newly on the list, queued one after the other; what is found shows in its sheet, on the Plan and in the deals.
      var PF = TS.pricefeed;
      // (B4) none when no source reads prices on this phone (Settings › Online prices): nothing would be asked
      if (PF && typeof PF.checkProduct === 'function' && (typeof PF.anyOn !== 'function' || PF.anyOn())) results.forEach(function (r) {
        if (r.merged || !r.product) return;
        try { PF.checkProduct(r.product.id, { reason: 'added' }, function () { /* a check that fails (null) says nothing here */ }); } catch (e) { /* never blocks adding */ }
      });
      return results;
    },
    /** Add one product picked in the Add Items suggestions (TS.suggest), with the rules of addFromText for one line:
        merged with the same product already on the list (the quantity typed is added; a brand chosen for the item before
        is never replaced), the household's usual quantity when none was typed, the stock at home reported.
        choice: a TS.search or TS.catsearch row { kind, productId?, name, brand, variant, packQty, packUnit, loose, feed,
        sku, barcode, image, imageLarge }. A catalogue or Open Food Facts product the household does not have becomes a
        product (with its brand and pack size); its Open Food Facts photo is attached as a suggestion. The item keeps the
        brand picked (brandOverride), the variant (variantOverride: rows of the household's own prices only), the pack
        size (packOverride; a count typed with a picked 1 L pack is that many litres) and where it was picked (pickedFrom).
        opts.row: the typed line parsed (TS.parse.parseLine: qty, unit, explicitQty). When TS.pricefeed is present, its
        checkProduct runs for the product (result.checking = true) and opts.onChecked(summary, result) gets its summary.
        Returns { item, product, merged, created, stock, brand, choice, checking } or null without a name. */
    addChosen: function (listId, choice, opts) {
      opts = opts || {};
      choice = choice || {};
      var row = opts.row || { qty: 1, unit: null, explicitQty: false };
      var SR = TS.search, kind = choice.kind || 'product';
      var product = choice.productId ? S.get('products', choice.productId) : null, created = false, typedBrand = '';
      // A pack size picked: a measured or counted size (not "1 pack", not loose goods), and not the product row itself
      // (that one is the product as the household buys it).
      var pack = null;
      if (kind !== 'product' && kind !== 'history' && !choice.loose && U.num(choice.packQty, 0) > 0 && UNITS.canon(choice.packUnit)) {
        var pb = UNITS.toBase(choice.packQty, choice.packUnit);
        if (pb.base !== 'pack' && pb.qty > 0) pack = { qty: U.round(Number(choice.packQty), 4), unit: UNITS.canon(choice.packUnit), base: pb.base, baseQty: pb.qty };
      }
      if ((!product || product.deleted) && (kind === 'catalogue' || kind === 'off')) {
        // An article the household already has a price for (the same shop code, or the same barcode) is that product:
        // picking it again under the shop's own name must not make a second product (product = the household's need).
        // (fix A2) Only through a price the household entered, edited or picked, or a shop match the matcher is still
        // sure of: a price written for a wrong match ("Huile cheveux …" as "Huile") never makes the pick that product —
        // the article then becomes a product of its own.
        var sku = choice.sku ? String(choice.sku) : '', code = choice.barcode ? String(choice.barcode) : '';
        var MT = TS.match;
        var linked = function (owner, r) {
          if (!r.feed || r.picked || r.editedAt || !MT || !MT.sure) return true;
          var rsku = String(r.sku || '');
          if (S.all('listItems').some(function (it) { var pf = it.pickedFrom; return it.productId === owner.id && pf && pf.feed === r.feed && String(pf.sku || '') === rsku; })) return true;
          var art = { title: r.title || choice.name || '', brand: r.brand || choice.brand || '', barcode: r.barcode || choice.barcode || null };
          if (r.packQty > 0 && r.packUnit && r.packUnit !== 'pack') { art.packQty = r.packQty; art.packUnit = r.packUnit; }
          return MT.sure(owner, art);
        };
        S.all('prices').some(function (r) {
          var same = (sku && choice.feed && choice.feed !== 'off' && r.feed === choice.feed && String(r.sku || '') === sku) || (code && String(r.barcode || '') === code);
          var owner = same ? S.get('products', r.productId) : null;
          if (owner && !linked(owner, r)) owner = null;
          if (owner) product = owner;
          return !!owner;
        });
      }
      if (!product || product.deleted) {
        var name = (SR && SR.cleanName ? SR.cleanName(choice.name, choice.brand) : '') || String(choice.name || '').trim();
        if (!name) return null;
        var extra = {};
        if (choice.brand && String(choice.brand).trim()) extra.brand = String(choice.brand).trim();
        if (pack) { extra.packQty = pack.qty; extra.packUnit = pack.unit; }
        var ep = A.ensureProduct(name, extra);
        product = ep.product; created = ep.created; typedBrand = ep.brand || '';
      }
      var brand = String(choice.brand || typedBrand || '').trim();
      var variant = kind === 'variant' ? String(choice.variant || '').trim() : '';
      var picked = choice.feed || choice.sku ? { feed: choice.feed || null, sku: choice.sku || null } : null;
      var unit = row.unit || (row.explicitQty ? 'unit' : (CAT.category(product.category).unit || 'unit'));
      if (!row.unit && product.lastUnit) unit = row.explicitQty && UNITS.canon(product.lastUnit) === 'kg' ? 'unit' : product.lastUnit;
      var check = E.checkAdd(S.snapshot(), product, listId, new Date());
      var res;
      if (check.onList) {
        var on = check.onList, upd = { qty: U.round(U.num(on.qty, 0) + (row.explicitQty ? row.qty : 0), 3) || on.qty };
        if (brand && !on.brandOverride) upd.brandOverride = brand;
        // The variant and size picked join the item only when it has none and its brand (if any) is the one picked.
        var sameBrand = !on.brandOverride || !brand || U.key(on.brandOverride) === U.key(brand);
        if (sameBrand && !on.variantOverride && !on.packOverride) {
          if (variant) upd.variantOverride = variant;
          if (pack) upd.packOverride = { qty: pack.qty, unit: pack.unit };
          if (picked && (variant || pack || brand)) upd.pickedFrom = picked;
        }
        res = { item: S.patch('listItems', on.id, upd), product: product, merged: true, stock: check.stock, brand: brand };
      } else {
        // Typed without a quantity or unit: the household's usual quantity for this product (Preferences), if it set one.
        var usual = !row.explicitQty && !row.unit ? TS.prefs.defaultQty(product) : null;
        var qty = usual ? usual.qty : row.qty, u = usual ? usual.unit : unit;
        if (pack && (pack.base === 'kg' || pack.base === 'l')) {
          // The plan buys the size picked: a count is that many packs, nothing typed is one pack.
          var b = UNITS.toBase(qty, u);
          if (b.base === 'unit' || b.base === 'pack') { qty = U.round(U.num(qty, 1) * pack.qty, 3); u = pack.unit; }
          else if (!row.explicitQty && !usual && b.base === pack.base) { qty = pack.qty; u = pack.unit; }
        }
        var fields = { listId: listId, productId: product.id, name: product.name, qty: qty, unit: u, done: false, position: A.itemsOf(listId).length, addedBy: S.memberId(), createdAt: Date.now() };
        if (brand) fields.brandOverride = brand;
        if (variant) fields.variantOverride = variant;
        if (pack) fields.packOverride = { qty: pack.qty, unit: pack.unit };
        if (picked) fields.pickedFrom = picked;
        res = { item: S.put('listItems', fields), product: product, created: created, stock: check.stock, brand: brand };
      }
      res.choice = choice;
      res.checking = false;
      var IMG = TS.images, image = choice.imageLarge || choice.image;
      if (kind === 'off' && image && !product.imageId && IMG && IMG.attachRemote && (!IMG.online || IMG.online())) {
        // The Open Food Facts photo of the product picked, as a suggestion (dashed) the household can confirm or change.
        IMG.attachRemote(product.id, { image: image, code: choice.barcode || choice.sku || '', name: choice.name || '', brands: brand ? [brand] : [],
          match: { label: 'Picked from Open Food Facts', score: null } }, false).catch(function () { return null; });
      } else if (!res.merged && IMG && IMG.autoSuggest) IMG.autoSuggest(product);
      var PF = TS.pricefeed;
      if (PF && typeof PF.checkProduct === 'function') {
        res.checking = true;
        var why = { reason: 'picked' };
        if (picked) why.pick = { feed: picked.feed, sku: picked.sku, barcode: choice.barcode || null };
        try {
          PF.checkProduct(product.id, why, function (summary) { if (typeof opts.onChecked === 'function') opts.onChecked(summary, res); });
        } catch (e) { res.checking = false; }
      }
      return res;
    },
    stepQty: function (itemId, dir) {
      var it = S.get('listItems', itemId);
      if (!it) return null;
      var c = UNITS.canon(it.unit);
      var step = (c === 'kg' || c === 'l') ? (U.num(it.qty, 1) < 1 || (dir < 0 && U.num(it.qty, 1) <= 1) ? 0.25 : 0.5) : (c === 'g' || c === 'ml') ? 100 : 1;
      var q = U.round(U.num(it.qty, 1) + dir * step, 3);
      if (q <= 0) { S.remove('listItems', itemId); return { removed: true, item: it }; }
      return { item: S.patch('listItems', itemId, { qty: q }) };
    },
    updateItem: function (itemId, fields) {
      var it = S.get('listItems', itemId);
      if (!it) return null;
      if (fields.name && fields.name !== it.name) {
        var ep = A.ensureProduct(fields.name);
        fields.productId = ep.product.id;
      }
      if (fields.unit) { var p = S.get('products', fields.productId || it.productId); if (p) S.patch('products', p.id, { lastUnit: fields.unit }); }
      return S.patch('listItems', itemId, fields);
    },
    removeItem: function (itemId) { var it = S.get('listItems', itemId); if (it) S.remove('listItems', itemId); return it; },
    restoreItem: function (item) { if (item) S.put('listItems', Object.assign({}, item, { deleted: false })); },
    setDone: function (itemId, done) {
      return S.patch('listItems', itemId, { done: !!done, doneBy: done ? S.memberId() : null, doneAt: done ? Date.now() : null, purchased: done ? (S.get('listItems', itemId) || {}).purchased : false });
    },
    updateProduct: function (productId, fields) { return S.patch('products', productId, fields); },
    setPref: function (productId, prefFields) {
      var p = S.get('products', productId);
      if (!p) return null;
      return S.patch('products', productId, { pref: Object.assign({}, p.pref || {}, prefFields) });
    },

    // ---------- prices & sellers ----------
    /** Record a price. Returns the record and, for promotions, the honest verdict. */
    addPrice: function (productId, f) {
      var product = S.get('products', productId);
      var recd = S.put('prices', {
        productId: productId, sellerId: f.sellerId, brand: (f.brand || '').trim(), variant: (f.variant || '').trim(),
        price: U.num(f.price), packQty: U.num(f.packQty, 1) || 1, packUnit: f.packUnit || 'unit', loose: !!f.loose,
        packUses: U.num(f.packUses, null), useKind: f.useKind || null, date: f.date || today(), source: f.source || 'verified',
        promo: f.promo && f.promo.kind ? f.promo : null, quality: U.num(f.quality, null), ingredients: f.ingredients || '',
        note: f.note || '', by: S.memberId(), createdAt: Date.now()
      });
      if (product && recd.brand && !product.brand) {
        var branded = S.patch('products', productId, { brand: recd.brand });
        // The product now has a brand: this phone looks for its picture right away (as when an item is added).
        if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(branded);
      }
      return { record: recd, verdict: recd.promo ? promoVerdict(product, recd) : null };
    },
    /** A price saved from a shop's web page (the in-app shop browser, js/app/webprices.js), once the household confirmed
        it: a website price — source 'online', feed 'page', indicative, checked now, dated today — with the page's https
        address and the name as on the page. The page's "was" price is the shop's own claim: a 'discount' promotion with
        that regular price, only when it is above the price. Unlike addPrice it never gives the product a brand.
        (29/12) f.offer: a flyer's price (read from its picture): a 'discount' promotion even without a "was" price;
        f.validFrom / f.validTo ('YYYY-MM-DD'): the flyer's dates, on the record and its promotion.
        Returns { record, verdict }, or null without the product or a price. */
    addPagePrice: function (productId, f) {
      var product = S.get('products', productId), price = U.round(U.num(f.price, 0), 3), old = U.num(f.oldPrice, null);
      if (!product || !(price > 0)) return null;
      var url = /^https:\/\/[^\s"'<>]+$/i.test(String(f.url || '')) ? String(f.url).slice(0, 2000) : '';
      var dayOf = function (x) { return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null; };
      var vf = dayOf(f.validFrom), vt = dayOf(f.validTo);
      if (vf && vt && vt < vf) vf = vt = null;
      var promo = old > price ? { kind: 'discount', refPrice: U.round(old, 3) } : f.offer === true ? { kind: 'discount' } : null;
      if (promo && vf) promo.validFrom = vf;
      if (promo && vt) promo.expires = vt;
      var doc = {
        productId: productId, sellerId: f.sellerId, brand: String(f.brand || '').trim().slice(0, 80), variant: String(f.variant || '').trim().slice(0, 120),
        price: price, packQty: U.num(f.packQty, 1) || 1, packUnit: f.packUnit || 'unit', loose: !!f.loose,
        packUses: U.num(f.packUses, null), useKind: f.useKind || null, date: today(), source: 'online', feed: 'page',
        url: url, title: String(f.title || '').trim().slice(0, 160), checkedAt: new Date().toISOString(), indicative: true,
        promo: promo, quality: null, ingredients: '',
        note: String(f.note || '').slice(0, 200), by: S.memberId(), createdAt: Date.now()
      };
      if (vf) doc.validFrom = vf;
      if (vt) doc.validTo = vt;
      var recd = S.put('prices', doc);
      return { record: recd, verdict: recd.promo ? promoVerdict(product, recd) : null };
    },
    /** Correct a recorded price (typo, wrong shop or pack size): the same record is updated — same id, author and creation
        time — with the source and date the form shows (the record's own unless changed), and marked as edited.
        Returns { record, verdict, previous } (previous = the record before the change, for Undo). */
    updatePrice: function (id, f) {
      var cur = S.get('prices', id);
      if (!cur) return null;
      var product = S.get('products', cur.productId);
      var price = U.num(f.price);
      var recd = S.patch('prices', id, {
        sellerId: f.sellerId || cur.sellerId, brand: (f.brand || '').trim(), variant: (f.variant || '').trim(),
        price: price > 0 ? price : cur.price, packQty: U.num(f.packQty, 1) || 1, packUnit: f.packUnit || 'unit', loose: !!f.loose,
        packUses: U.num(f.packUses, null), useKind: f.useKind || null, date: f.date || cur.date, source: f.source || cur.source,
        promo: f.promo && f.promo.kind ? f.promo : null, quality: U.num(f.quality, null), ingredients: f.ingredients || '',
        note: f.note || '', editedBy: S.memberId(), editedAt: Date.now()
      });
      // As when a price is added: a product without a brand takes the corrected record's brand, and its picture is looked for.
      if (product && recd.brand && !product.brand) {
        var branded = S.patch('products', product.id, { brand: recd.brand });
        if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(branded);
      }
      return { record: recd, verdict: recd.promo ? promoVerdict(product, recd) : null, previous: cur };
    },
    deletePrice: function (id) { S.remove('prices', id); },
    addSeller: function (f) {
      var existing = S.all('sellers').filter(function (s) { return U.key(s.name) === U.key(f.name); })[0];
      if (existing) return existing;
      return S.put('sellers', { name: f.name.trim(), type: f.type || 'local', zone: f.zone || '', distanceKm: U.num(f.distanceKm, null), pluxee: !!f.pluxee, deliveryFee: U.num(f.deliveryFee, null), createdAt: Date.now() });
    },
    updateSeller: function (id, f) { return S.patch('sellers', id, f); },

    // ---------- inventory ----------
    /** Context for stock estimates (rate of use since each lot was counted, cat rations, expiry) and stock values:
        INV.stockValue(S.all('inventory'), A.stockContext()) is the household's stock valued like the Home screen. */
    stockContext: function () {
      return { now: new Date(), products: S.all('products'), purchases: S.all('purchases'), events: S.all('events'), household: S.household(), inventory: S.all('inventory') };
    },
    /** Stock that arrived or left without a purchase (signed DT value), so the month's consumption is not misread. */
    recordStockAdjust: function (productId, qtyBase, base, value, reason) {
      return S.put('events', { type: 'stock-adjust', productId: productId, qtyBase: U.round(U.num(qtyBase, 0), 4), base: base, value: U.round(U.num(value, 0), 3), date: today(), reason: reason || 'correction' });
    },
    /** Every lot of a product (est = INV.estimateLots, one base) takes its estimated quantity, counted today, so changing
        one lot moves no other estimate; lots estimated as used up go. Only when a rate of use is known (otherwise nothing
        was estimated). skip: ids the caller writes itself. The use confirmed since the old as-of day is in the estimate,
        so it starts again from 0. */
    checkpointStock: function (est, skip) {
      if (!est || !est.perDay) return;
      var day = today();
      est.lots.forEach(function (l) {
        if (skip && skip.indexOf(l.entry.id) !== -1) return;
        if (l.qty <= 1e-9) { S.remove('inventory', l.entry.id); return; }
        if (INV.asOf(l.entry) === day && !(l.qty < l.recorded - 1e-9)) return; // already counted today
        var fields = { qty: U.round(l.qty / UNITS.toBase(1, l.entry.unit).qty, 3), countedAt: day, estimatedQty: l.estimated };
        if (l.entry.usedSince) fields.usedSince = 0;
        S.patch('inventory', l.entry.id, fields);
      });
    },
    /** Add a lot. A trip's lots (f.fromTrip) are paid for by the trip; anything else (f.purchaseDate optional) is stock
        that arrived without spending and is recorded as a 'stock-adjust' event with its DT value.
        Lots stay separate by place and, for perishables, by best-before; long-life goods in the same place are merged
        keeping the earliest best-before, only when the two dates are within a month of each other and the earlier is more
        than a month away (or neither has one): a new pack never takes an old pack's early date. A lot counted on another day is merged only once its estimated
        use is applied (rate of use known), so no use is lost and the new quantity never revives what was already used.
        Lots the estimate says were used up before any lot still holding stock arrived are cleared.
        Cat food and litter: when this lot makes it the product in use (rations), the product used until now keeps the
        use estimated so far and this product's older lots start from today (the ration is never drawn twice). */
    addStock: function (productId, f) {
      f = f || {};
      var product = S.get('products', productId);
      var p0 = product || { id: productId, name: f.name };
      var loc = f.location || (product ? CAT.category(product.category).storage : 'pantry');
      var unit = f.unit || 'unit', day = today(), expiry = f.expiry || null;
      var add = UNITS.toBase(U.num(f.qty, 1), unit);
      var price = U.num(f.purchasePrice, null);
      var counted = f.fromTrip ? String(f.purchaseDate || day).slice(0, 10) : day;
      if (product && product.category === 'cat') {
        var c1 = A.stockContext(), st = product.subtype || '';
        // As it was before this lot: without this trip's own line for the product, should the purchase be recorded already.
        var c0 = !f.fromTrip ? c1 : Object.assign({}, c1, { purchases: c1.purchases.map(function (pu) {
          var mine = function (l) { return l.productId === productId; };
          if (!pu.date || U.isoDate(pu.date) !== counted || !(pu.lines || []).some(mine)) return pu;
          return Object.assign({}, pu, { lines: pu.lines.filter(function (l) { return !mine(l); }) });
        }) });
        var was = INV.catProductInUse(st, c0);
        var will = INV.catProductInUse(st, Object.assign({}, c0, {
          purchases: f.fromTrip ? c0.purchases.concat([{ date: counted, createdAt: Date.now(), lines: [{ productId: productId, qtyBase: add.qty }] }]) : c0.purchases,
          inventory: c0.inventory.concat([{ productId: productId, qty: add.qty, unit: add.base, countedAt: counted, createdAt: Date.now() }]) }));
        var estWas = was && will && was.id !== will.id && will.id === productId ? INV.estimateLots(was, c0.inventory, c0) : null;
        if (estWas && estWas.perDay && estWas.rate.source === 'rations') {
          A.checkpointStock(estWas);
          var estWill = INV.estimateLots(product, c0.inventory, c0);
          if (estWill.perDay) A.checkpointStock(estWill);
          else estWill.lots.forEach(function (l) { if (INV.asOf(l.entry) !== day) S.patch('inventory', l.entry.id, l.entry.usedSince ? { countedAt: day, usedSince: 0 } : { countedAt: day }); });
        }
      }
      var ctx = A.stockContext();
      var before = f.fromTrip ? 0 : INV.stockValue(INV.entriesFor(productId, ctx.inventory), ctx);
      var est = INV.estimateLots(p0, ctx.inventory, ctx, add.base);
      var perishable = INV.isPerishable({ expiry: expiry, purchaseDate: f.purchaseDate || counted }, product);
      // Long-life goods: best-before dates within a month of each other, the earlier still more than a month away.
      function closeDates(a, b) { return (!a && !b) || (!!a && !!b && Math.abs(U.daysBetween(a, b)) <= 30 && U.daysBetween(day, a < b ? a : b) > 30); }
      var target = est.lots.filter(function (l) {
        if ((l.entry.location || '') !== loc || l.expired) return false;
        if (perishable && (l.entry.expiry || null) !== expiry) return false;
        var same = INV.asOf(l.entry) === counted;
        if (!same && !(est.perDay && counted === day)) return false;
        return !((same ? l.recorded : l.qty) > 1e-9) || perishable || closeDates(l.entry.expiry || null, expiry);
      })[0];
      var doc;
      if (target) {
        var sameDay = INV.asOf(target.entry) === counted;
        if (!sameDay) A.checkpointStock(est, [target.entry.id]);
        var cur = sameDay ? target.recorded : target.qty;
        // Value-preserving: the merged lot is worth what both parts were (an unknown price counts as 0 once one is known).
        var avg = price !== null || U.num(target.entry.purchasePrice, null) !== null ? (U.num(target.entry.purchasePrice, 0) * cur + U.num(price, 0) * add.qty) / ((cur + add.qty) || 1) : null;
        var exp = cur > 1e-9 ? target.entry.expiry || null : null;
        if (expiry && (!exp || expiry < exp)) exp = expiry;
        var fields = { qty: U.round((cur + add.qty) / UNITS.toBase(1, target.entry.unit).qty, 3), purchasePrice: avg, expiry: exp };
        if (!sameDay) { fields.countedAt = day; fields.estimatedQty = target.estimated; if (target.entry.usedSince) fields.usedSince = 0; }
        doc = S.patch('inventory', target.entry.id, fields);
      } else {
        doc = S.put('inventory', { productId: productId, name: product ? product.name : f.name, qty: U.num(f.qty, 1), unit: unit, location: loc,
          purchaseDate: f.purchaseDate || day, countedAt: f.fromTrip ? null : day, expiry: expiry, purchasePrice: price, createdAt: Date.now() });
      }
      var ctx2 = A.stockContext();
      if (!f.fromTrip && add.qty > 0) A.recordStockAdjust(productId, add.qty, add.base, INV.stockValue(INV.entriesFor(productId, ctx2.inventory), ctx2) - before, f.reason || 'added');
      INV.estimateLots(p0, ctx2.inventory, ctx2, add.base).lots.forEach(function (l) {
        if (l.prunable && l.entry.id !== doc.id) S.remove('inventory', l.entry.id);
      });
      return doc;
    },
    /** The one place where the household changes lots by hand. Quantities start from the estimate Home shows;
        mutate(q, lots, me, opts) changes q (base quantities by lot id) and returns the ids of the lots the household
        changed. Those are counted today — still an estimate after a '+' (opts.estimate), counted after a count; the
        product's other lots are checkpointed (checkpointStock). opts.use (set by '-'): the change is use the household
        confirmed — it comes out of the recorded quantities, the lots keep their as-of day and nothing is checkpointed, so
        the estimate draws only the expected use beyond it and a use is never counted twice.
        opts.patch: { location, expiry } for this lot. What the household confirmed as used is a 'consumed' event with its
        value at purchase prices (opts.wasted: a 'wasted' one, never counted as use). Stock that arrived without a purchase
        is a 'stock-adjust' event: more than a lot was known to hold at its as-of day, or a perishable that expired before
        this month and is still good. A higher number within that only corrects the estimate of use. */
    changeStock: function (entryId, mutate, opts) {
      opts = opts || {};
      var e = S.get('inventory', entryId);
      if (!e) return null;
      var product = S.get('products', e.productId) || { id: e.productId, name: e.name };
      var base = UNITS.toBase(1, e.unit).base, day = today(), ctx = A.stockContext();
      var est = INV.estimateLots(product, ctx.inventory, ctx, base);
      var me = est.lots.filter(function (l) { return l.entry.id === entryId; })[0];
      if (!me) return null;
      var q = {};
      est.lots.forEach(function (l) { q[l.entry.id] = l.qty; });
      var touched = mutate(q, est.lots, me, opts) || [entryId];
      var used = 0, usedValue = 0, since = null, wasted = 0, wastedValue = 0, gained = 0, gainedValue = 0, gainedMe = 0, gainedMeValue = 0;
      est.lots.forEach(function (l) {
        var id = l.entry.id;
        if (touched.indexOf(id) === -1) return;
        var nq = Math.max(0, U.num(q[id], 0)), f = UNITS.toBase(1, l.entry.unit).qty, price = U.num(l.entry.purchasePrice, 0), a = INV.asOf(l.entry);
        if (opts.use) {
          var take = Math.max(0, l.qty - nq), rest = l.recorded - take;
          if (!(take > 1e-9)) return;
          used += take; usedValue += take * price;
          if (a && (!since || a < since)) since = a;
          if (rest <= 1e-9) { S.remove('inventory', id); return; }
          S.patch('inventory', id, { qty: U.round(rest / f, 3), usedSince: U.round(U.num(l.entry.usedSince, 0) + take / f, 4) });
          return;
        }
        var thrown = opts.wasted ? Math.max(0, l.qty - nq) : 0;
        var gone = Math.max(0, l.recorded - nq - thrown);
        var g = Math.max(0, nq - (l.recorded + l.used));
        wasted += thrown; wastedValue += thrown * price;
        used += gone; usedValue += gone * price; gained += g; gainedValue += g * price;
        if (id === entryId) { gainedMe = g; gainedMeValue = g * price; }
        if (gone > 1e-9 && a && (!since || a < since)) since = a;
        if (nq <= 1e-9) { S.remove('inventory', id); return; }
        var fields = { qty: U.round(nq / f, 3), countedAt: day, estimatedQty: opts.estimate ? l.estimated : false };
        if (l.entry.usedSince) fields.usedSince = 0;
        S.patch('inventory', id, Object.assign(fields, id === entryId ? opts.patch : null));
      });
      var skip = touched.slice();
      if (opts.patch && touched.indexOf(entryId) === -1) {
        skip.push(entryId);
        if (est.perDay && !(me.qty > 1e-9)) S.remove('inventory', entryId);
        else S.patch('inventory', entryId, Object.assign(est.perDay ? { qty: U.round(me.qty / UNITS.toBase(1, e.unit).qty, 3), countedAt: day, estimatedQty: me.estimated, usedSince: 0 } : {}, opts.patch));
      }
      if (!opts.use) A.checkpointStock(est, skip);
      if (used > 1e-9) S.put('events', { type: 'consumed', productId: product.id, qtyBase: U.round(used, 4), base: base, value: U.round(usedValue, 3), date: day, since: since || day });
      if (wasted > 1e-9) S.put('events', { type: 'wasted', productId: product.id, qtyBase: U.round(wasted, 4), base: base, value: U.round(wastedValue, 3), date: day });
      var now = S.get('inventory', entryId), adjQty = gained, adjValue = gainedValue;
      // "Still good": a perishable that expired BEFORE this month counted 0 in the month's opening stock, so what it holds
      // now arrived without a purchase. One that expired this month only gets back what the opening stock counted.
      if (me.expired && now && !INV.isExpired(now, new Date()) && String(e.expiry) < day.slice(0, 8) + '01' && INV.isPerishable(e, S.get('products', e.productId))) {
        var back = UNITS.toBase(now.qty, now.unit).qty;
        adjQty += back - gainedMe; adjValue += back * U.num(now.purchasePrice, 0) - gainedMeValue;
      }
      if (adjQty > 1e-9 || adjValue > 0.0005) A.recordStockAdjust(product.id, adjQty, base, Math.max(0, adjValue), opts.reason || 'correction');
      return now;
    },
    /** '-' (used some) or '+' (more than shown), delta in the lot's unit. '-' is use the household confirmed (changeStock
        opts.use): it takes from this lot first, then from the next one to use in the same place, and the estimate draws only
        expected use beyond it. A '-' that takes all the tapped row showed means it is finished: those lots go, like "Used
        up". '+' sets this lot to what was shown plus the step, still an estimate if that was one. opts.group: the tap was
        on a Home row (the product's usable stock in that place); otherwise on one lot (product sheet). */
    adjustStock: function (entryId, delta, opts) {
      opts = opts || {};
      var e0 = S.get('inventory', entryId);
      if (!e0) return null;
      var d = UNITS.toBase(U.num(delta, 0), e0.unit).qty;
      return A.changeStock(entryId, function (q, lots, me, o) {
        var place = me.entry.location || '';
        if (d >= 0) { q[me.entry.id] += d; return [me.entry.id]; }
        function here(l) { return l === me || (!l.expired && (l.entry.location || '') === place && l.qty > 1e-9); }
        var row = opts.group ? lots.filter(here) : [me];
        if (-d >= U.sum(row, function (l) { return l.qty; }) - 1e-6) {
          row.forEach(function (l) { q[l.entry.id] = 0; });
          return row.map(function (l) { return l.entry.id; });
        }
        o.use = true;
        var left = -d, touched = [];
        [me].concat(lots.filter(function (l) { return l !== me && here(l); })
          .sort(function (a, b) { return (a.daysLeft === null ? 1e9 : a.daysLeft) - (b.daysLeft === null ? 1e9 : b.daysLeft); }))
          .forEach(function (l) {
            if (left <= 1e-9) return;
            var take = Math.min(q[l.entry.id], left);
            if (!(take > 1e-9)) return;
            q[l.entry.id] -= take; left -= take;
            touched.push(l.entry.id);
          });
        return touched;
      }, { reason: 'correction', estimate: d >= 0 });
    },
    /** Eaten or used: the lot goes and what was left counts as use. */
    usedUp: function (entryId) { return A.changeStock(entryId, function (q, lots, me) { q[me.entry.id] = 0; return [me.entry.id]; }); },
    /** "Thrown away": the lot goes and what was left is recorded as waste, which never counts as use. */
    wasteStock: function (entryId) { return A.changeStock(entryId, function (q, lots, me) { q[me.entry.id] = 0; return [me.entry.id]; }, { wasted: true }); },
    /** Edit a lot (product sheet): fields { location, expiry ('' = none), qty (counted, in the lot's unit) }. */
    updateStockEntry: function (entryId, fields) {
      fields = fields || {};
      var patch = {};
      if (fields.location) patch.location = fields.location;
      if (fields.expiry !== undefined) patch.expiry = fields.expiry || null;
      var counted = fields.qty !== undefined && fields.qty !== null && fields.qty !== '';
      return A.changeStock(entryId, function (q, lots, me) {
        if (!counted) return []; // only the place or the date changed: the quantity stays an estimate
        q[me.entry.id] = Math.max(0, UNITS.toBase(U.num(fields.qty, 0), me.entry.unit).qty);
        return [me.entry.id];
      }, { reason: 'correction', patch: patch });
    },
    /** For Undo: a function that puts a product's lots back as they are now and drops its stock events written since. */
    stockRestorePoint: function (productId) {
      var lots = S.all('inventory').filter(function (x) { return x.productId === productId; }).map(function (x) { return U.clone(x); });
      var had = {};
      S.all('events').forEach(function (x) { had[x.id] = true; });
      return function () {
        var keep = {};
        lots.forEach(function (l) { keep[l.id] = true; S.put('inventory', Object.assign({}, l, { deleted: false })); });
        S.all('inventory').forEach(function (x) { if (x.productId === productId && !keep[x.id]) S.remove('inventory', x.id); });
        S.all('events').forEach(function (x) { if (!had[x.id] && x.productId === productId && (x.type === 'consumed' || x.type === 'wasted' || x.type === 'stock-adjust')) S.remove('events', x.id); });
      };
    },

    // ---------- shopping ----------
    /** Record a finished shopping trip: purchases, receipt prices, stock, savings. The rules (quantity bought, which
        amounts are confirmed prices, receipt records, Pluxee/card/cash split, travel of the shops visited) are in
        TS.budget.buildTrip; this only stores the result.
        input = { date, receiptConfirmed, stops:[{ sellerId, pluxee, card, lines:[{ itemId, planLine | need, cost, qty }] }] } */
    finishTrip: function (plan, input) {
      input = input || {};
      A.ensureStockSnapshot(); // the month's opening stock is taken before this trip adds to it
      var snap = S.snapshot();
      var date = input.date || today();
      var trip = BUD.buildTrip(Object.assign({}, input, { date: date }), {
        now: new Date(), items: E.byId(snap.listItems), products: E.byId(snap.products), prices: E.pricesByProduct(snap),
        sellersById: E.byId(snap.sellers), transport: snap.household.transport, convenientId: E.convenientId(snap)
      });
      var tripId = U.uid('trip'), me = S.memberId();
      trip.receipts.forEach(function (r) { S.put('prices', Object.assign(r, { by: me, createdAt: Date.now() })); });
      trip.stock.forEach(function (x) { A.addStock(x.productId, x.fields); });
      // Dated in an earlier month (shopping on the 30th, saved on the 1st): its stock was at home when the later months began.
      var later = BUD.snapshotsWithTrip(S.household().stockSnapshots, date, trip.stockValue);
      if (later) S.patch('household', 'main', { stockSnapshots: later });
      trip.items.forEach(function (id) {
        var it = S.get('listItems', id);
        if (it) S.patch('listItems', id, { done: true, purchased: true, purchasedAt: Date.now(), doneBy: it.doneBy || me });
      });
      return trip.purchases.map(function (p) {
        return S.put('purchases', Object.assign({ type: 'purchase', date: date, tripId: tripId }, p, { by: me, createdAt: Date.now() }));
      });
    },
    /** Delete a trip from the history: its spending and savings go. The stock it added stays at home, so it is recorded
        as stock that arrived without spending (the month's consumption does not change). */
    deleteTrip: function (tripId) {
      var ps = S.all('purchases').filter(function (p) { return (p.tripId || p.id) === tripId; });
      var kept = BUD.deletedTripStock(ps, E.byId(S.all('products')));
      ps.forEach(function (p) { S.remove('purchases', p.id); });
      kept.forEach(function (e) { S.put('events', e); });
      return ps.length;
    },
    /** "Already at home — skip": remove from the list and count an estimated avoided purchase. */
    skipBecauseInStock: function (itemId, estimatedCost) {
      var it = A.removeItem(itemId);
      if (it && estimatedCost > 0) S.put('events', { type: 'avoided', productId: it.productId, amount: U.round(estimatedCost, 3), date: today() });
      return it;
    },
    /** "Partly at home — buy the rest": the item keeps only what is still needed (qty in `unit`), marked fromStock so the
        Plan does not offer the same cut again, and only the covered part's estimated cost counts as avoided. */
    reduceBecauseInStock: function (itemId, qty, unit, estimatedCost) {
      var it = S.get('listItems', itemId);
      if (!it || !(U.num(qty, 0) > 0)) return null;
      var cut = UNITS.toBase(U.num(it.qty, 0), it.unit).qty - UNITS.toBase(U.num(qty, 0), unit || it.unit).qty;
      var up = S.patch('listItems', itemId, { qty: U.round(U.num(qty, 0), 3), unit: unit || it.unit, fromStock: { qtyBase: U.round(Math.max(0, cut), 4), base: UNITS.toBase(1, it.unit).base, date: today() } });
      if (estimatedCost > 0) S.put('events', { type: 'avoided', productId: it.productId, amount: U.round(estimatedCost, 3), date: today() });
      return up;
    },
    addProductToList: function (productId, listId, qty, unit) {
      var p = S.get('products', productId);
      if (!p) return null;
      var onList = S.all('listItems').filter(function (i) { return i.listId === listId && i.productId === productId && !i.done; })[0];
      if (onList) return onList;
      // No quantity given: the household's usual quantity for this product (Preferences), with its unit.
      var usual = !qty ? TS.prefs.defaultQty(p) : null;
      var added = S.put('listItems', { listId: listId, productId: productId, name: p.name, qty: qty || (usual ? usual.qty : 1),
        unit: (qty && unit) || (usual ? usual.unit : unit || p.lastUnit || CAT.category(p.category).unit || 'unit'), done: false, position: A.itemsOf(listId).length, addedBy: S.memberId(), createdAt: Date.now() });
      if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(p);
      return added;
    },
    addNeedsToList: function (needs, listId) {
      var added = 0;
      (needs || []).forEach(function (n) {
        var p = n.product || A.ensureProduct(n.name).product;
        var unit = n.base === 'kg' ? 'kg' : n.base === 'l' ? 'l' : 'unit';
        var qty = unit === 'unit' ? Math.ceil(n.toBuy) : U.round(Math.max(n.toBuy, unit === 'kg' ? 0.25 : 0.25), 2);
        var existing = S.all('listItems').filter(function (i) { return i.listId === listId && i.productId === p.id && !i.done; })[0];
        if (existing) {
          // Already on the list: a smaller quantity in the same kind of unit is topped up (kg and pieces never mixed).
          var have = UNITS.toBase(U.num(existing.qty, 0), existing.unit), f = UNITS.toBase(1, existing.unit).qty;
          if (have.base === n.base && have.qty < qty - 1e-9 && f > 0) { S.patch('listItems', existing.id, { qty: U.round(qty / f, 3) }); added++; }
          return;
        }
        A.addProductToList(p.id, listId, qty, unit); added++;
      });
      return added;
    },

    // ---------- household ----------
    updateHousehold: function (fields) {
      // A new monthly budget is recorded for the month it was set in; the starting baseline (750 DT) never changes with it.
      if (fields && fields.budget) fields = Object.assign({}, fields, { budget: BUD.budgetWith(S.household().budget || {}, U.num(fields.budget.monthly, null), new Date()) });
      return S.patch('household', 'main', fields);
    },
    setProfile: function (fields) { S.setMeta('profile', Object.assign({}, S.profile(), fields)); },

    // ---------- import / export ----------
    /** The backup file (one JSON): every synced document with its deletions and change times, a few settings of this
        phone, and the household's own photos as data URLs (newest first, up to opts.maxPhotoBytes — 10 MB by default —
        read one at a time). Never the sharing sign-in or keys. Resolves the object. */
    exportBackup: function (opts) {
      opts = opts || {};
      var meta = {};
      ['seededAt', 'activeListId', 'profile', 'theme', 'bannerImage', 'hiddenTips', 'mealPlan', 'partnerPhoto'].forEach(function (k) { var v = S.meta(k, null); if (v !== null && v !== undefined) meta[k] = U.clone(v); });
      var out = { app: 'TuniSmart', version: 4, exportedAt: new Date().toISOString(), data: S.dump(false), meta: meta, photos: {}, photosIncluded: 0, photosSkipped: 0 };
      if (opts.photos === false || !TS.images || !TS.images.backupPhotos) return Promise.resolve(out);
      return TS.images.backupPhotos(U.num(opts.maxPhotoBytes, 10 * 1024 * 1024)).then(function (ph) {
        out.photos = ph.photos; out.photosIncluded = ph.count; out.photosSkipped = ph.skipped;
        return out;
      });
    },
    /** Restore a backup. opts.replace: erase this phone's data and load the backup as it was (after a reinstall or on a
        new phone). Otherwise merge: a backed-up document is taken when this phone does not have it, still has the
        untouched starter version, or has an older version; newer changes on this phone are kept.
        Resolves { kind: 'backup', mode, count (restored), kept (newer here), photos, photosMissing }. A v2 file adds items. */
    importBackup: function (obj, opts) {
      opts = opts || {};
      if (!(obj && obj.app === 'TuniSmart' && obj.data)) {
        if (obj && Array.isArray(obj.items)) return Promise.resolve(A.importV2(obj));
        return Promise.reject(new Error('Not a TuniSmart backup'));
      }
      var replace = !!opts.replace, meta = obj.meta || {}, IMG = TS.images;
      var res = { kind: 'backup', mode: replace ? 'replace' : 'merge', count: 0, kept: 0, photos: 0, photosMissing: 0 };
      return (replace ? S.reset() : Promise.resolve()).then(function () {
        var seededAt = U.num(S.meta('seededAt', 0), 0);
        S.SYNCED.forEach(function (c) {
          (obj.data[c] || []).forEach(function (d) {
            if (!d || !d.id) return;
            var doc = U.clone(d);
            delete doc._rev; // a server version this phone may not have seen: sync compares from scratch
            var cur = S.raw(c, d.id);
            if (cur) {
              var du = U.num(doc.updatedAt, 0), cu = U.num(cur.updatedAt, 0);
              if (du === cu) return; // the same version
              var untouched = seededAt && !cur._rev && cu <= seededAt + 1500; // starter data as seeded on this phone (not the household's copy)
              if (!untouched && du < cu) { res.kept++; return; }
            }
            S.put(c, doc, { keepStamp: true });
            res.count++;
          });
        });
        if (replace) {
          if (meta.profile && meta.profile.memberId) S.setMeta('profile', meta.profile);
          if (meta.seededAt) S.setMeta('seededAt', meta.seededAt);
          if (meta.theme) S.setMeta('theme', meta.theme);
          if (meta.activeListId && S.get('lists', meta.activeListId)) S.setMeta('activeListId', meta.activeListId);
          // Tips hidden today and the meal plan of the week still running (both kept on this phone only); an older week is not.
          if (meta.hiddenTips && typeof meta.hiddenTips === 'object') S.setMeta('hiddenTips', meta.hiddenTips);
          var mealAge = meta.mealPlan && meta.mealPlan.slots && meta.mealPlan.start ? U.daysBetween(meta.mealPlan.start, new Date()) : -1;
          if (mealAge >= 0 && mealAge <= 6) S.setMeta('mealPlan', meta.mealPlan);
        } else if (res.count) {
          // Restored documents keep their older change times: this phone's starter-data window must not cover them,
          // or joining a household would drop them as untouched starter data.
          var bs = U.num(meta.seededAt, 0);
          S.setMeta('seededAt', bs && seededAt ? Math.min(bs, seededAt) : null);
        }
        if (!S.meta('profile')) S.setMeta('profile', { memberId: 'me', name: 'Me' });
        A.ensureStockSnapshot();
        var photos = Object.assign({}, obj.photos || {});
        if (!replace && S.meta('bannerImage', null)) delete photos.banner; // keep this phone's own banner
        // The picture of the partner set on a phone (Sharing sheet) comes back with its photo; a merge keeps this phone's own.
        // Only with a photo restorePhotos can store (a base64 data URL): a damaged one would leave the setting without its picture.
        var partner = typeof meta.partnerPhoto === 'string' && /^partner_\w+$/.test(meta.partnerPhoto) && /^data:[^,]*;base64[^,]*,/.test(String(photos[meta.partnerPhoto] || '')) ? meta.partnerPhoto : null;
        if (partner && !replace && S.meta('partnerPhoto', null)) { delete photos[partner]; partner = null; }
        // A merge can bring the other phone's backup: its picture "of the partner" shows this phone's own user. Like the
        // profile (which only Replace takes), it is taken only from a backup made by the same person.
        if (partner && !replace && !samePerson(meta.profile, S.profile())) { delete photos[partner]; partner = null; }
        return IMG && IMG.restorePhotos ? IMG.restorePhotos(photos).then(function (n) {
          res.photos = n;
          if (photos.banner) S.setMeta('bannerImage', meta.bannerImage || Date.now());
          if (partner) S.setMeta('partnerPhoto', partner);
          // Own photos that came back without their picture (older backup, or left out): on a phone without live
          // sharing nobody else has them, so these products go back to "no photo" (camera, Find, automatic search).
          if (TS.sync && TS.sync.configured()) return null;
          return S.all('products').filter(function (p) { return p.imageId; }).reduce(function (pr, p) {
            return pr.then(function () {
              return IMG.photoMissing(p.imageId).then(function (missing) { if (missing) { S.patch('products', p.id, { imageId: null }); res.photosMissing++; } });
            });
          }, Promise.resolve());
        }) : null;
      }).then(function () { return S.flush(); }).then(function () { return res; });
    },
    /** Merge items + prices from the v2 single-file app (backup JSON or share code payload). */
    importV2: function (data) {
      var listId = A.activeListId();
      var items = TS.seed.fromV2Items(data.items);
      var added = 0, prices = 0;
      items.forEach(function (it) {
        // "Lait Délice" with Lait already a product goes on Lait: Délice stays the brand of the new item and of its prices.
        // Lait already on the list (the old list's own "Lait" line, say): as in Add Items, Délice only if that item has no brand.
        var ep = A.ensureProduct(it.name), p = ep.product, brand = ep.brand || '';
        // Products bought on an earlier trip stay on the list as done + purchased (hidden after 12 h): only an item
        // still to buy counts as already there — or, for an item ticked in the old app, one in the trolley.
        var onList = S.all('listItems').filter(function (i) { return i.listId === listId && i.productId === p.id && (it.done ? !i.purchased : !i.done); })[0];
        if (!onList) { S.put('listItems', Object.assign({ listId: listId, productId: p.id, name: p.name, qty: it.qty, unit: it.unit, done: it.done, position: A.itemsOf(listId).length, createdAt: Date.now() }, brand ? { brandOverride: brand } : {})); added++; }
        else if (brand && !it.done && !onList.brandOverride) S.patch('listItems', onList.id, { brandOverride: brand });
        if (TS.images && TS.images.autoSuggest) TS.images.autoSuggest(p);
        it.prices.forEach(function (pr) {
          var seller = A.addSeller({ name: pr.seller, type: 'local' });
          // A Délice price is not the same record as a plain one of the same shop, price and day (old prices without a date share one).
          var dup = S.all('prices').some(function (r) { return r.productId === p.id && r.sellerId === seller.id && U.num(r.price) === pr.price && r.date === pr.date && (!brand || U.key(r.brand) === U.key(brand)); });
          if (!dup) { S.put('prices', { productId: p.id, sellerId: seller.id, brand: brand, price: pr.price, packQty: 1, packUnit: it.unit === 'kg' || it.unit === 'l' ? it.unit : 'pack', loose: it.unit === 'kg', date: pr.date, source: 'user', note: 'Imported from TuniSmart v2', createdAt: Date.now() }); prices++; }
        });
      });
      if (data.location && !S.household().area) A.updateHousehold({ area: data.location });
      return { kind: 'v2', items: added, prices: prices };
    },
    resetAll: function () { return S.reset(); }
  };
  TS.actions = A;
})(typeof globalThis !== 'undefined' ? globalThis : this);
