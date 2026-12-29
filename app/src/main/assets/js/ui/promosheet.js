/* TuniSmart UI — "Promotions" (28/12): every promotion the app reads (TS.promolist over TS.pricefeed's caches), the
   household's first: on the list, running low at home, things it buys; then the others by shop, with a search and a shop
   filter. Each row says where the price comes from and how far it is worth trusting (its status label), its dates or when
   it was checked, and the normal price as the shop gives it (a claim, or worked out from a percentage). Nothing is
   fetched here and nothing is saved without a tap ("Add to list"). Entry points: the Plan's deals card, the Plan when the
   list is empty, and At home. */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, UI = TS.ui, S = TS.store, A = TS.actions;
  var esc = UI.esc;
  var MAX_ROWS = 300;           // rows drawn at once (a search narrows them)
  var view = { shop: '' };      // the shop chosen in the filter ('' = all)

  function PL() { return TS.promolist; }
  function guard(fn, fallback) { try { return fn(); } catch (e) { if (root.console && console.error) console.error('promosheet:', e); return fallback; } }
  function shopName(id) { var s = S.get('sellers', id); return s ? s.name : (TS.sources && TS.sources.get(id) ? TS.sources.get(id).name : id); }
  function dayText(d) { return TS.prices && TS.prices.dayText ? TS.prices.dayText(d, new Date()) : String(d); }
  function data() { return guard(function () { return PL() ? PL().build() : null; }, null); }

  /** The normal price, as the shop gives it: a claim, or worked out from a percentage (never a measured saving). */
  function wasHtml(it) {
    var p = it.promo || {}, ref = U.num(it.regularPrice || p.refPrice, 0);
    if (p.kind === 'conditional') return '<span class="small muted">' + esc('with ' + (p.loyalty || p.condition || 'a card')) + '</span>';
    if (!(ref > it.price)) return '';
    var how = p.refFrom === 'pct' ? ' (worked out from the discount)' : ' (the shop’s own price)';
    return '<span class="small muted">' + (p.refFrom === 'pct' ? '≈ ' : '') + 'was <s>' + esc(U.dt(ref)) + '</s>' + esc(how) + '</span>';
  }
  function pctOf(it) {
    var ref = U.num(it.regularPrice || (it.promo && it.promo.refPrice), 0);
    return ref > it.price ? Math.round((1 - it.price / ref) * 100) : 0;
  }
  function validityText(it) {
    if (it.validity === 'upcoming' && it.validFrom) return 'from ' + dayText(it.validFrom);
    var p = it.promo || {};
    if (p.days && TS.promos && TS.promos.daysText) return TS.promos.daysText({ days: p.days }) + (it.validTo ? ' · until ' + dayText(it.validTo) : '');
    if (it.validTo) return 'until ' + dayText(it.validTo);
    return ''; // no dates: the status label says when it was checked
  }
  function whyText(r) {
    if (r.why === 'list') return 'On your list: ' + r.product;
    if (r.why === 'low') {
      var d = r.low && r.low.coverageDays !== null && r.low.coverageDays !== undefined ? Math.max(0, Math.round(r.low.coverageDays)) : null;
      return 'Running low at home: ' + r.product + (d !== null ? ' (about ' + d + ' day' + (d === 1 ? '' : 's') + ' left)' : '');
    }
    if (r.why === 'bought') return 'You buy this: ' + r.product;
    return '';
  }
  function rowHtml(r, i) {
    var it = r.item, size = it.sizeText || (it.packQty > 0 && it.packUnit ? U.round(it.packQty, 3) + ' ' + it.packUnit : '');
    var meta = [it.brand, size].filter(Boolean).join(' · '), pct = pctOf(it), when = validityText(it);
    if (when && it.statusLabel && String(it.statusLabel).indexOf(when) !== -1) when = ''; // the status label already says it
    var text = [it.title, it.brand, r.product, shopName(it.retailer)].join(' ').toLowerCase();
    var act;
    if (r.why === 'list' && r.itemId) act = '<button class="btn quiet small" data-action="open-item" data-id="' + esc(r.itemId) + '">Open the item</button>';
    else if (r.productId) act = '<button class="btn soft small" data-action="tip-add" data-id="' + esc(r.productId) + '">Add to list</button>';
    else act = '<button class="btn quiet small" data-action="promo-add" data-i="' + i + '">Add to list</button>';
    return '<div class="promo-row' + (r.why ? ' mine' : '') + '" data-promo-text="' + esc(text) + '">' +
      '<div class="promo-top"><div class="promo-name"><b>' + esc(it.title) + '</b>' + (meta ? '<span class="small muted">' + esc(meta) + '</span>' : '') +
      (r.why ? '<span class="small promo-why">' + esc(whyText(r)) + '</span>' : '') + '</div>' +
      '<div class="promo-price"><b>' + esc(U.dt(it.price)) + '</b>' + wasHtml(it) + '</div></div>' +
      '<div class="chips"><span class="chip">' + esc(shopName(it.retailer)) + '</span>' +
      (it.statusLabel ? '<span class="chip ' + (it.statusKind === 'official' ? 'green' : it.statusKind === 'upcoming' ? '' : 'warn') + '">' + esc(it.statusLabel) + '</span>' : '') +
      (when ? '<span class="chip">' + esc(when) + '</span>' : '') + (pct > 0 ? '<span class="chip green">−' + pct + '%</span>' : '') + '</div>' +
      '<div class="promo-act">' + act + '</div></div>';
  }
  function sectionHtml(title, rows, all) {
    if (!rows.length) return '';
    return '<div class="section-title">' + esc(title) + '<span class="small muted">' + rows.length + '</span></div><div class="card promo-list">' +
      rows.map(function (r) { return rowHtml(r, all.indexOf(r)); }).join('') + '</div>';
  }
  /** The sources sentence: what the app can read, and the shops whose promotions it cannot. */
  function sourcesHtml() {
    return '<p class="small muted" style="margin-top:0">Aziza: its weekly catalogue (official, with dates). Ben Yaghlane: its online shop (website prices, indicative — stores may differ). ' +
      'Carrefour and MG put their promotions only in flyer pictures, and Monoprix and Géant do not allow reading their websites: open them from Settings › Online prices.</p>' +
      '<p class="small muted">A “was” price is the shop’s own. The Plan counts a saving only against a price you have from another shop.</p>';
  }
  // ---------- (29/12) the shops' catalogues, to browse in the app and save promotions from ----------
  /** Can this phone open a website in the app's shop browser? */
  function browser() { var W = TS.webprices; return !!(W && W.available && guard(function () { return W.available(); }, false)); }
  function scanFlyers() { return !!(TS.scan && TS.scan.flyerBox && TS.scan.available && guard(function () { return TS.scan.available(); }, false)); }
  /** The current flyers the feeds know (Carrefour's dated flyers, Aziza's catalogue, MG's catalogue link), then the other
      shops' websites, where their catalogues are. */
  function catalogues() {
    var PF = TS.pricefeed, list = [], have = {};
    (PF && PF.flyers ? guard(function () { return PF.flyers(); }, []) : []).forEach(function (x) {
      if (!x || !/^https:\/\//.test(String(x.url || ''))) return;
      list.push({ site: x.retailer || '', title: x.title || 'Catalogue', url: x.url, validFrom: x.validFrom || '', validTo: x.validTo || '' });
      have[x.retailer] = 1;
    });
    [['geant', 'Géant', 'https://www.geant.tn/'], ['monoprix', 'Monoprix', 'https://www.monoprix.tn/'], ['benyaghlane', 'Ben Yaghlane', 'https://shop.benyaghlane.tn/']].forEach(function (x) {
      if (!have[x[0]]) list.push({ site: x[0], title: x[1] + ' (its website)', url: x[2], validFrom: '', validTo: '' });
    });
    return list;
  }
  function cataloguesHtml() {
    var inApp = browser(), list = catalogues();
    if (!list.length && !scanFlyers()) return '';
    var h = '<div class="section-title">Shop catalogues</div><div class="card flat promo-cats">' +
      '<p class="small muted" style="margin-top:0">' + (inApp ? 'Open a catalogue, go to a page and tap Save price: what is on the screen is read, then you tick the promotions to keep and check their prices. '
        : 'The catalogues open in your browser. ') + 'A PDF catalogue does not open in the app: take a screenshot of its page and use “Read a flyer page”.</p>';
    list.forEach(function (c) {
      var when = c.validFrom && c.validTo ? dayText(c.validFrom) + ' – ' + dayText(c.validTo) : c.validTo ? 'until ' + dayText(c.validTo) : '';
      h += '<div class="promo-cat row between"><div class="promo-name"><b>' + esc(c.title) + '</b>' + (when ? '<span class="small muted">' + esc(when) + '</span>' : '') + '</div>' +
        (inApp ? '<button type="button" class="btn soft small" data-action="promo-flyer" data-url="' + esc(c.url) + '" data-site="' + esc(c.site) + '" data-title="' + esc(c.title) + '" data-from="' + esc(c.validFrom) + '" data-to="' + esc(c.validTo) + '">Open in the app</button>'
          : '<button type="button" class="btn quiet small" data-action="ext-link" data-url="' + esc(c.url) + '">Open ↗</button>') + '</div>';
    });
    if (scanFlyers()) h += TS.scan.flyerBox();
    return h + '</div>';
  }
  UI.onClick('promo-flyer', function (el) {
    var W = TS.webprices;
    if (!W || !W.open) return;
    var answer = guard(function () {
      return W.open(el.getAttribute('data-url'), { site: el.getAttribute('data-site') || '', title: el.getAttribute('data-title') || '', validFrom: el.getAttribute('data-from') || null, validTo: el.getAttribute('data-to') || null });
    }, 'error');
    if (answer !== 'opened') UI.toast(answer === 'bad_url' ? 'This catalogue cannot be opened in the app' : 'Could not open the catalogue — try again');
  });

  function render() {
    var d = data();
    if (!d || !d.rows.length) {
      return cataloguesHtml() + '<div class="card flat"><p style="margin-top:0"><b>No promotions read yet.</b></p><p class="small muted">The app reads Aziza’s weekly catalogue and Ben Yaghlane’s online promotions while it is open and online. Check Settings › Online prices: both must be switched on.</p></div>';
    }
    var rows = d.rows.filter(function (r) { return !view.shop || r.item.retailer === view.shop; });
    var mine = function (why) { return rows.filter(function (r) { return r.why === why; }); };
    var others = rows.filter(function (r) { return !r.why; }).slice(0, MAX_ROWS);
    var h = sourcesHtml() + cataloguesHtml();
    h += '<div class="field"><input class="input" type="search" data-promo-q placeholder="Search the promotions" autocomplete="off" aria-label="Search the promotions"></div>';
    h += '<div class="chips promo-shops"><button type="button" class="chip' + (view.shop ? '' : ' green') + '" data-action="promo-shop" data-shop="">All (' + d.counts.all + ')</button>' +
      d.shops.map(function (s) { return '<button type="button" class="chip' + (view.shop === s.id ? ' green' : '') + '" data-action="promo-shop" data-shop="' + esc(s.id) + '">' + esc(shopName(s.id)) + ' (' + s.n + ')</button>'; }).join('') + '</div>';
    h += sectionHtml('On your list', mine('list'), d.rows) + sectionHtml('Running low at home', mine('low'), d.rows) + sectionHtml('Things you buy', mine('bought'), d.rows);
    var byShop = {};
    others.forEach(function (r) { (byShop[r.item.retailer] = byShop[r.item.retailer] || []).push(r); });
    Object.keys(byShop).forEach(function (k) {
      h += '<details class="card promo-list promo-shop"' + (view.shop ? ' open' : '') + '><summary class="row between"><b>' + esc('All of ' + shopName(k)) + '</b><span class="small muted">' + byShop[k].length + '</span></summary>' +
        byShop[k].map(function (r) { return rowHtml(r, d.rows.indexOf(r)); }).join('') + '</details>';
    });
    return h + '<p class="small muted promo-none" hidden>No promotion matches what you typed.</p>';
  }
  function open() {
    view.shop = '';
    UI.openSheet('Promotions', null, { push: UI.sheetOpen(), key: 'promotions', render: render });
  }
  UI.onClick('promo-open', open);
  UI.onClick('promo-shop', function (el) { view.shop = el.getAttribute('data-shop') || ''; UI.refreshSheet(true); });
  UI.onClick('promo-add', function (el) {
    var d = data(), r = d ? d.rows[Number(el.getAttribute('data-i'))] : null;
    if (!r || !A || !A.addChosen) return;
    var it = r.item, listId = A.activeListId();
    var res = guard(function () {
      return A.addChosen(listId, { kind: 'catalogue', name: it.title, brand: it.brand || '', packQty: it.packQty || null, packUnit: it.packUnit || null, feed: it.feed, sku: it.sku, barcode: it.barcode || null, image: it.image || '' });
    }, null);
    UI.toast(res && res.item ? (res.merged ? res.item.name + ' is already on the list' : 'Added ' + res.item.name + ' to the list') : 'Could not add it');
    UI.refreshSheet(true);
  });
  // the search narrows the rows in place (no re-render while typing)
  if (root.document && document.addEventListener) {
    document.addEventListener('input', function (e) {
      var q = e.target && e.target.hasAttribute && e.target.hasAttribute('data-promo-q') ? String(e.target.value || '').trim().toLowerCase() : null;
      if (q === null) return;
      var body = document.getElementById('sheetBody'), words = q.split(/\s+/).filter(Boolean), shown = 0;
      Array.prototype.forEach.call(body.querySelectorAll('.promo-row'), function (row) {
        var t = row.getAttribute('data-promo-text') || '', ok = words.every(function (w) { return t.indexOf(w) !== -1; });
        row.hidden = !ok;
        if (ok) shown++;
      });
      Array.prototype.forEach.call(body.querySelectorAll('details.promo-shop'), function (det) { if (words.length) det.open = true; });
      var none = body.querySelector('.promo-none');
      if (none) none.hidden = shown > 0;
    });
  }

  /** A short line for the Plan and At home: '' when no promotion concerns the household. counts from build(). */
  function summaryHtml(where) {
    var d = data();
    if (!d || !d.rows.length) {
      // (29/12) nothing read yet: the shops' catalogues can still be browsed, where this phone can open them
      if (!browser() && !scanFlyers()) return '';
      return '<div class="card flat promo-summary"><div class="row between"><div><b>Shop catalogues</b><p class="small muted" style="margin:2px 0 0">Browse the shops’ catalogues and save their promotions</p></div>' +
        '<button type="button" class="btn soft small" data-action="promo-open">Open</button></div></div>';
    }
    var c = d.counts, parts = [];
    if (c.list) parts.push(c.list + ' for your list');
    if (c.low) parts.push(c.low + ' for things running low at home');
    if (c.bought) parts.push(c.bought + ' for things you buy');
    var lead = parts.length ? parts.join(' · ') : 'None for your list or your stock';
    return '<div class="card flat promo-summary"><div class="row between"><div><b>Promotions this week</b><p class="small muted" style="margin:2px 0 0">' + esc(lead + ' · ' + c.all + ' in all') + '</p></div>' +
      '<button type="button" class="btn soft small" data-action="promo-open">' + (where === 'home' ? 'See them' : 'See all') + '</button></div></div>';
  }
  /** "On promotion at Aziza: 1.450 DT" for a product (At home's Running low), '' when none. */
  function productLine(productId) {
    var rows = guard(function () { return PL() ? PL().forProduct(productId) : []; }, []);
    var cur = rows.filter(function (r) { return r.item.validity !== 'upcoming'; });
    if (!cur.length) return '';
    var b = cur.slice().sort(function (a, b2) { return a.item.price - b2.item.price; })[0];
    return 'on promotion at ' + shopName(b.item.retailer) + ': ' + U.dt(b.item.price) + (cur.length > 1 ? ' (+' + (cur.length - 1) + ')' : '');
  }

  /** After a quiet price pass: the promotions for the list and for what is running low that were not said before, in a
      toast with "See" (kept on this phone only: meta promoTold). Nothing when nothing is new. */
  function announce() {
    var d = data(), told = S.meta('promoTold', null);
    var a = guard(function () { return PL().announcement(d, told); }, null);
    if (!a) return;
    S.setMeta('promoTold', { keys: a.keys, at: U.isoDate(new Date()) });
    UI.toast(a.text, 'See', open, 9000);
  }
  if (TS.pricefeed && TS.pricefeed.onPass) TS.pricefeed.onPass(function () { announce(); });

  TS.promosheet = { open: open, render: render, summaryHtml: summaryHtml, productLine: productLine, announce: announce };
})(typeof globalThis !== 'undefined' ? globalThis : this);
