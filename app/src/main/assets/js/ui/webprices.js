/* TuniSmart UI — prices saved from shop websites (js/app/webprices.js): the "Open <shop> in the app" chips of "Look it up
   online", the Shop websites entry of Settings › Online prices, and the review sheet "Prices saved from websites", opened
   when the person comes back from the shop browser with saves. Nothing is saved before Save; Discard drops the saves.
   All of it only with the phone app's shop browser (TS.webprices.available()). */
(function (root) {
  'use strict';
  var TS = root.TS;
  var U = TS.util, S = TS.store, UI = TS.ui, W = TS.webprices;
  var esc = UI.esc;
  var MAX_ROWS = 60;
  var started = false, review = null;

  function on() { try { return !!(W && W.available()); } catch (e) { return false; } }
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (String(sel) === String(v) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function site(id) { return W.SITES.filter(function (s) { return s.id === id; })[0] || null; }
  /** The product a "Look it up online" block belongs to: the one of the open sheet with that name, else the first by name. */
  function productIdFor(name) {
    var m = /^(?:price|product):([^:]+)/.exec(UI.sheetKey() || ''), p = m ? S.get('products', m[1]) : null;
    if (p && p.name === name) return p.id;
    var same = S.all('products').filter(function (x) { return x.name === name; })[0];
    return same ? same.id : '';
  }

  // ---------- entry points ----------
  /** "Open <shop> in the app" chips for searchLinks (sheets.js); '' without the shop browser. */
  function chips(name) {
    if (!on()) return '';
    var pid = productIdFor(name);
    return '<div class="chips wp-chips">' + W.SITES.map(function (s) {
      return '<button type="button" data-action="wp-open" data-site="' + esc(s.id) + '" data-pid="' + esc(pid) + '">Open ' + esc(s.name) + ' in the app</button>';
    }).join('') + '<button type="button" data-action="wp-other" data-pid="' + esc(pid) + '">' + esc(W.OTHER.name) + '</button></div>' +
      '<p class="small muted wp-note">Opens the shop’s website inside the app: go to the product’s page and tap Save price — no typing. You check each price before it is saved, as the shop’s website price (indicative).</p>';
  }
  /** Settings › Online prices: the Shop websites entry; '' without the shop browser. */
  function settingsHtml() {
    if (!on()) return '';
    var n = W.pendingCount();
    return '<div class="wp-set" id="set-websites"><span class="pname">Shop websites</span>' +
      '<p class="small muted">Open a shop’s website inside the app, go to a product’s page and tap Save price: the price is read from that page, with no typing, and you check it before it is saved.</p>' +
      '<div class="chips wp-chips">' + W.SITES.map(function (s) { return '<button type="button" data-action="wp-open" data-site="' + esc(s.id) + '" data-pid="">' + esc(s.name) + '</button>'; }).join('') +
      '<button type="button" data-action="wp-other" data-pid="">' + esc(W.OTHER.name) + '</button></div>' +
      '<p class="small muted wp-honest">A price saved this way is the shop’s website price: indicative, and it may differ in store.</p>' +
      '<p class="small muted">Some websites show a check to pass first, or refuse to open: the app never gets around it.</p>' +
      (n ? '<button type="button" class="btn soft small" data-action="wp-review">Review ' + n + ' saved price' + (n === 1 ? '' : 's') + '</button>' : '') + '</div>';
  }
  function openSite(url, ctx) {
    var answer = W.open(url, ctx);
    if (answer === 'opened') return true;
    UI.toast(answer === 'bad_url' ? 'This address cannot be opened in the app' : 'Could not open the website — try again');
    return false;
  }
  UI.onClick('wp-open', function (el) {
    var s = site(el.getAttribute('data-site')), pid = el.getAttribute('data-pid') || '';
    if (!s) return;
    openSite(s.url, { productId: pid && S.get('products', pid) ? pid : null, site: s.id, title: s.name });
  });
  UI.onClick('wp-other', function (el) {
    var pid = el.getAttribute('data-pid') || '';
    UI.openSheet('Another website', '<form data-form="wp-address" data-pid="' + esc(pid) + '"><div class="field"><label>Website address</label>' +
      '<input class="input" name="url" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="www.example.tn"></div>' +
      '<p class="small muted">Secure (https) websites only. Go to a product’s page there and tap Save price; you check the price before it is saved.</p>' +
      '<button class="btn primary full" type="submit">Open in the app</button></form>', { push: UI.sheetOpen(), key: 'webprices-address', focus: null });
  });
  UI.onSubmit('wp-address', function (f) {
    var d = UI.formData(f), a = W.address(d.url), pid = f.getAttribute('data-pid') || '';
    if (a.error) { UI.toast(a.error); return; }
    if (openSite(a.url, { productId: pid && S.get('products', pid) ? pid : null, site: 'other' })) UI.closeSheet();
  });
  UI.onClick('wp-review', function () { openReview(); });

  // ---------- the review sheet ----------
  var WHY = {
    sure: 'Matched to your product',
    possible: 'Possible match — check the product',
    ctx: 'Saved from this product’s page',
    other: 'Looks like another product — check which one this price is for',
    none: 'Not matched to your products — choose one to save it'
  };
  function productOptions(r, products) {
    var first = r.productId ? [r.productId].concat(r.alternatives) : r.alternatives, seen = {}, h = opt('', 'Choose a product…', r.productId || '');
    first.forEach(function (id) { var p = S.get('products', id); if (p && !seen[id]) { seen[id] = 1; h += opt(id, p.name, r.productId); } });
    products.forEach(function (p) { if (!seen[p.id]) h += opt(p.id, p.name, r.productId); });
    return h;
  }
  function shopOptions(r, sellers) {
    var h = r.sellerId ? '' : opt('', 'Choose the shop…', r.newShop ? '__new' : '');
    sellers.forEach(function (s) { h += opt(s.id, s.name, r.sellerId || ''); });
    if (r.newShop) h += opt('__new', '+ New shop: ' + r.newShop.name, r.sellerId ? '' : '__new');
    return h;
  }
  function rowHtml(r, products, sellers) {
    var k = esc(r.key);
    var meta = [r.size || (r.sizeKnown ? r.sizeText : ''), r.brand, r.host].filter(Boolean).join(' · ');
    return '<div class="wp-row" data-key="' + k + '">' +
      '<label class="check-row wp-tick"><input type="checkbox" name="tick_' + k + '"' + (r.tick ? ' checked' : '') + '> <span class="wp-name">' + esc(r.name) + '</span></label>' +
      (r.picture
        // (29/12) read from a picture: the person checks and corrects the numbers before saving
        ? '<div class="wp-price wp-edit"><label class="small">Price (DT) <input class="input" name="price_' + k + '" inputmode="decimal" autocomplete="off" value="' + esc(Number(r.price).toFixed(3)) + '"></label>' +
          '<label class="small">Was <input class="input" name="old_' + k + '" inputmode="decimal" autocomplete="off" placeholder="—" value="' + (r.oldPrice ? esc(Number(r.oldPrice).toFixed(3)) : '') + '"></label></div>'
        : '<div class="wp-price"><b>' + esc(U.dt(r.price)) + '</b>' + (r.oldPrice ? ' <span class="small muted">was <s>' + esc(U.dt(r.oldPrice)) + '</s> (the shop’s claim)</span>' : '') + '</div>') +
      (meta ? '<div class="small muted wp-meta">' + esc(meta) + '</div>' : '') +
      '<div class="small wp-why ' + (r.why === 'sure' || r.why === 'ctx' ? 'ok' : 'check') + '">' + esc(WHY[r.why] || WHY.none) + '</div>' +
      (r.why === 'other' && r.openedFrom ? '<div class="small muted wp-meta">Opened from “' + esc(r.openedFrom) + '” — pick it below if this price is for it.</div>' : '') +
      (r.method === 'text' ? '<div class="small wp-why check">Read from the page’s text — check the price.</div>' : '') +
      (r.picture ? '<div class="small wp-why check">Read from the picture of the page — check the name, the price and the product.</div>' +
        (r.note || r.validTo ? '<div class="small muted wp-meta">' + esc([r.note, r.validTo ? 'until ' + (TS.prices && TS.prices.dayText ? TS.prices.dayText(r.validTo, new Date()) : r.validTo) : ''].filter(Boolean).join(' · ')) + '</div>' : '') : '') +
      '<div class="field"><label>Product</label><select class="input" name="pid_' + k + '">' + productOptions(r, products) + '</select></div>' +
      '<div class="field"><label>Shop</label><select class="input" name="shop_' + k + '">' + shopOptions(r, sellers) + '</select></div>' +
      '<div class="field"><label>Size</label><input class="input" name="size_' + k + '" value="' + esc(r.sizeText || '') + '" autocomplete="off" placeholder="e.g. 500 g, 1 L, 6 pcs, per kg">' +
      (r.sizeKnown ? '' : '<div class="small muted" style="margin-top:4px">Not on the page — check it.</div>') + '</div></div>';
  }
  function reviewHtml(saves, rows) {
    var products = S.all('products').slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    var sellers = S.all('sellers').filter(function (s) { return !s.disabled; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    var shown = rows.slice(0, MAX_ROWS), h = '<form data-form="wp-save" class="wp-review">' +
      '<p class="small muted" style="margin-top:0">Read from the pages you saved. Nothing is saved until you tap Save. Each price is saved as the shop’s website price: indicative, and it may differ in store.</p>';
    var last = -1;
    shown.forEach(function (r) {
      if (r.save !== last) {
        last = r.save;
        var s = saves[r.save];
        h += '<div class="section-title wp-page">' + esc((s.picture ? 'Flyer page' + (s.host ? ' · ' + s.host : '') : (s.host || 'Website')) + (s.items.length > 1 ? ' · ' + s.items.length + ' prices' : '')) + '</div>';
      }
      h += rowHtml(r, products, sellers);
    });
    if (rows.length > shown.length) h += '<p class="small muted">' + (rows.length - shown.length) + ' more prices from these pages are not shown — open a product’s own page to save it.</p>';
    return h + '<div class="btns"><button class="btn primary" type="submit">Save ticked prices</button><button class="btn quiet" type="button" data-action="wp-discard">Discard all</button></div></form>';
  }
  /** Rows in the order shown: those ticked first, then the possible matches, then the others (each group in page order). */
  function ordered(rows) {
    function rank(r) { return r.tick ? 0 : r.productId ? 1 : 2; }
    return rows.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) { return (a.r.save - b.r.save) || (rank(a.r) - rank(b.r)) || (a.i - b.i); }).map(function (x) { return x.r; });
  }
  /** Opens the review of every save waiting (replacing an open review). */
  function openReview() {
    var saves = W.pending();
    if (!saves.length) { UI.toast('No prices saved from websites are waiting'); return false; }
    var rows = ordered(W.rows(saves));
    review = { saves: saves, rows: rows.slice(0, MAX_ROWS) };
    if (UI.sheetKey() === 'webprices') UI.closeSheet();
    UI.openSheet('Prices saved from websites', reviewHtml(saves, rows), { push: UI.sheetOpen(), key: 'webprices', focus: null });
    return true;
  }
  UI.onSubmit('wp-save', function (f) {
    if (!review) { UI.closeSheet(); return; }
    var d = UI.formData(f), picks = [], noProduct = 0, noShop = 0, noPrice = 0;
    review.rows.forEach(function (r) {
      if (!d['tick_' + r.key]) return;
      var pid = d['pid_' + r.key] || '', sid = d['shop_' + r.key] || '';
      if (!pid) noProduct++;
      if (!sid) noShop++;
      var pick = { key: r.key, productId: pid, sellerId: sid === '__new' ? '' : sid, size: d['size_' + r.key] || '' };
      if (r.picture) {
        pick.price = d['price_' + r.key] || ''; pick.oldPrice = d['old_' + r.key] || '';
        var pv = Number(String(pick.price).replace(',', '.'));
        if (!(pv > 0 && pv < 100000)) noPrice++;
      }
      picks.push(pick);
    });
    if (!picks.length) { UI.toast('Tick the prices to save, or Discard all'); return; }
    if (noProduct) { UI.toast('Choose the product of each ticked price'); return; }
    if (noShop) { UI.toast('Choose the shop of each ticked price'); return; }
    if (noPrice) { UI.toast('Enter the price of each ticked line read from a picture'); return; }
    var res = W.save(picks, review.saves, review.rows.map(function (r) { return r.key; }));
    review = null;
    UI.closeSheet();
    var more = W.pendingCount(), moreText = more ? ' · ' + more + ' more wait for your review' : '';
    if (!res.saved) { UI.toast('Nothing new saved — ' + (res.skipped === 1 ? 'this price was' : 'these prices were') + ' already saved today' + moreText); return; }
    UI.toast('Saved ' + res.saved + ' website price' + (res.saved === 1 ? '' : 's') + (res.skipped ? ' · ' + res.skipped + ' already saved today' : '') + moreText, 'Undo', function () {
      W.undo(res);
      UI.toast('Undone — the prices wait for your review (Settings › Online prices)');
    }, 6000);
  });
  UI.onClick('wp-discard', function () {
    var dropped = W.discard();
    review = null;
    UI.closeSheet();
    UI.toast('Discarded — nothing was saved', 'Undo', function () { W.addPending(dropped); openReview(); }, 6000);
  });

  // ---------- coming back from the shop browser (TuniSmartApp.onResume) and at startup ----------
  function collect() {
    if (!on()) return 0;
    var saves = W.take();
    if (saves.length) W.addPending(saves);
    // (29/12) a page whose picture showed no price that could be read: said, rather than nothing happening
    var empty = W.emptyPictures ? W.emptyPictures() : 0;
    if (empty && !saves.length) UI.toast('No price could be read on the screen you saved — zoom in on the prices and tap Save price again', null, null, 7000);
    return saves.length;
  }
  function onResume() {
    if (!started) return; // before the app's storage is ready: onStart takes the saves
    if (collect()) openReview();
  }
  function onStart() {
    started = true;
    if (!on()) return;
    if (collect()) { openReview(); return; }
    var n = W.pendingCount();
    if (n) UI.toast(n + ' price' + (n === 1 ? '' : 's') + ' saved from websites wait' + (n === 1 ? 's' : '') + ' for your review', 'Review', openReview, 8000);
  }

  TS.webpricesUI = { chips: chips, settingsHtml: settingsHtml, openReview: openReview, onResume: onResume, onStart: onStart };
})(typeof globalThis !== 'undefined' ? globalThis : this);
