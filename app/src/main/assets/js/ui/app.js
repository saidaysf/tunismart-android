/* TuniSmart UI — app shell: start-up, navigation, theme, banner, back button, insets, re-rendering. */
(function (root) {
  'use strict';
  var TS = root.TS;
  var S = TS.store, A = TS.actions, UI = TS.ui, V = TS.views, SY = TS.sync, IMG = TS.images;
  var $ = UI.$;
  var tab = 'lists', renderQueued = false, bannerUrl = null;
  var LIGHT_BG = '#f3f4f5', DARK_BG = '#1b1b1e';

  function decorateStatic() {
    var put = function (sel, name) { document.querySelectorAll(sel).forEach(function (el) { if (!el.querySelector('svg')) el.insertAdjacentHTML('afterbegin', UI.icon(name)); }); };
    put('.hero-back', 'back'); put('.hero-history', 'clock'); put('.add-plus', 'plus'); put('#listOptionsBtn', 'sliders');
    put('.sheet-close', 'close'); put('.viewer-close', 'close');
    UI.hydrate(document.getElementById('tabbar'));
  }

  // ---------- theme & banner ----------
  var mq = root.matchMedia ? root.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    var pref = S.meta('theme', 'system');
    var dark = pref === 'dark' || (pref === 'system' && mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', dark ? DARK_BG : LIGHT_BG);
    UI.native.setTheme(dark, dark ? DARK_BG : LIGHT_BG);
    lastIcons = null; updateScrim();
  }
  // Over the banner photo the status bar needs dark icons; elsewhere a strip of background colour sits behind it.
  var lastIcons = null;
  function updateScrim() {
    var hero = $('hero');
    var overPhoto = tab === 'lists' && hero && root.scrollY < hero.offsetHeight - 40;
    $('statusScrim').classList.toggle('on', !overPhoto);
    var darkIcons = overPhoto || document.documentElement.getAttribute('data-theme') !== 'dark';
    if (darkIcons !== lastIcons) { lastIcons = darkIcons; UI.native.setStatusIcons(darkIcons); }
  }
  root.addEventListener('scroll', updateScrim, { passive: true });
  if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);
  function applyBanner() {
    var img = $('heroImg');
    if (bannerUrl) { URL.revokeObjectURL(bannerUrl); bannerUrl = null; }
    if (!S.meta('bannerImage', null)) { img.src = 'img/banner.jpg'; return; }
    TS.db.getBlob('banner').then(function (b) { if (b) { bannerUrl = URL.createObjectURL(b); img.src = bannerUrl; } else img.src = 'img/banner.jpg'; });
  }

  // ---------- navigation & rendering ----------
  function go(t) {
    if (TS.suggest && TS.suggest.close) TS.suggest.close();
    if (['lists', 'cart', 'home', 'savings'].indexOf(t) === -1) t = 'lists';
    tab = t;
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + t); });
    document.querySelectorAll('.tab').forEach(function (b) { var on = b.getAttribute('data-tab') === t; b.classList.toggle('active', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
    $('listFade').style.display = t === 'lists' ? '' : 'none';
    render();
    root.scrollTo(0, 0);
    updateScrim();
  }
  function render() {
    // Keep the sections the user opened (e.g. "Payment & budget" on the Plan while ticking items off).
    var view = document.getElementById('view-' + tab), open = view ? UI.detailsState(view) : null;
    try {
      if (tab === 'lists') V.renderLists();
      else if (tab === 'cart') V.renderCart();
      else if (tab === 'home') V.renderHome();
      else V.renderSavings();
    } catch (e) { UI.report(e); }
    if (view) UI.restoreDetails(view, open);
  }
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    (root.requestAnimationFrame || setTimeout)(function () { renderQueued = false; render(); UI.refreshSheet(false); });
  }

  // ---------- Android integration ----------
  function handleBack() {
    if (TS.suggest && TS.suggest.close && TS.suggest.close()) return true;
    if (UI.viewerOpen()) { UI.closeViewer(); return true; }
    if (UI.sheetOpen()) { UI.closeSheet(false); return true; }
    if (tab !== 'lists') { go('lists'); return true; }
    return false;
  }
  function setInsets(top, bottom) {
    var r = document.documentElement.style;
    r.setProperty('--inset-top', Math.max(0, Number(top) || 0) + 'px');
    r.setProperty('--inset-bottom', Math.max(0, Number(bottom) || 0) + 'px');
  }
  root.TuniSmartApp = {
    handleBack: handleBack, setInsets: setInsets,
    onResume: function () {
      applyTheme();
      // A new month may have started while the app was in the background: take its opening stock before anything is added.
      try { A.ensureStockSnapshot(); } catch (e) { /* storage not ready yet: start() takes it */ }
      if (SY.ready()) SY.start();
      scheduleRender();
      if (TS.pricefeed && TS.pricefeed.kick) TS.pricefeed.kick('resume');
      // back from the shop browser: the prices saved on its pages, for review
      if (TS.webpricesUI && TS.webpricesUI.onResume) { try { TS.webpricesUI.onResume(); } catch (e) { if (root.console) console.warn('TuniSmart: website prices', e); } }
    }
  };

  function legacyData() {
    var out = UI.native.legacyData() || {};
    try { // same-origin leftovers (only when served from the old origin, e.g. during development)
      var ls = root.localStorage;
      if (!out.v1 && ls.getItem('tunismart_ai_pwa_ezzahra_v1')) out.v1 = JSON.parse(ls.getItem('tunismart_ai_pwa_ezzahra_v1'));
      if (!out.v2 && ls.getItem('tunismart_v2')) out.v2 = JSON.parse(ls.getItem('tunismart_v2'));
    } catch (e) { /* ignore */ }
    return out.v1 || out.v2 ? out : null;
  }

  /** At start and back online: retry the picture search for products on the open list that this phone added or
      changed last (a brand set by a price or an edit, a search cut off by the network). Never for the partner's
      products — both phones could attach different pictures. Searches are queued one at a time by IMG.autoSuggest. */
  function autoPhotos() {
    if (!IMG.online() || S.storageProblem()) return;
    var me = S.memberId(), seen = {};
    A.itemsOf(A.activeListId()).map(function (i) { return S.get('products', i.productId); })
      .filter(function (p) { if (!p || seen[p.id]) return false; seen[p.id] = 1; return p.updatedBy === me && IMG.needsSearch(p); })
      .slice(0, 6).forEach(function (p) { IMG.autoSuggest(p); });
  }

  function bindEvents() {
    document.getElementById('tabbar').addEventListener('click', function (e) {
      var b = e.target.closest('.tab');
      if (b) go(b.getAttribute('data-tab'));
    });
    UI.onClick('close-sheet', function () { UI.closeSheet(false); });
    UI.onClick('close-viewer', function () { UI.closeViewer(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') handleBack(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') scheduleRender(); });
    S.on(function (info) { if (info && info.saveError) UI.toast('Could not save on this phone — storage may be full'); scheduleRender(); });
    // The share row says when changes may not be kept on this phone; its pill retries (a reload for unreadable storage).
    UI.onClick('storage-retry', function () {
      var p = S.storageProblem();
      if (!p) return;
      if (p.reload) { root.location.reload(); return; }
      UI.toast('Trying to save again…');
      S.flush();
    });
    SY.onStatus(function () { if (tab === 'lists') V.renderShare(); if (UI.sheetKey() === 'share' || UI.sheetKey() === 'settings') UI.refreshSheet(false); });
    V.bindAddBar();
    if (TS.suggest && TS.suggest.bind) TS.suggest.bind();
  }

  function start() {
    decorateStatic();
    S.init().catch(function (e) { if (root.console) console.warn('TuniSmart: storage', e); }).then(function () {
      // Saved data that could not be read, or a temporary fallback store, is never seeded: the starter list would be
      // written over the household's own data. The share row shows the problem with Retry instead.
      var problem = S.storageProblem();
      if (!problem) A.bootstrap(legacyData());
      applyTheme();
      applyBanner();
      bindEvents();
      go('lists');
      if (problem) { UI.toast(problem.text, null, null, 8000); return; }
      // prices saved in the shop browser while the app was closed, or still waiting for review
      if (TS.webpricesUI && TS.webpricesUI.onStart) { try { TS.webpricesUI.onStart(); } catch (e) { if (root.console) console.warn('TuniSmart: website prices', e); } }
      SY.start().catch(function () { /* status shows the problem */ });
      setTimeout(autoPhotos, 3000);
      root.addEventListener('online', function () { setTimeout(autoPhotos, 2000); });
      setTimeout(function () { if (TS.pricefeed && TS.pricefeed.kick) TS.pricefeed.kick('start'); }, 3500);
      root.addEventListener('online', function () { setTimeout(function () { if (TS.pricefeed && TS.pricefeed.kick) TS.pricefeed.kick('online'); }, 2500); });
    });
  }

  TS.app = { go: go, render: render, applyTheme: applyTheme, applyBanner: applyBanner, tab: function () { return tab; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})(typeof globalThis !== 'undefined' ? globalThis : this);
