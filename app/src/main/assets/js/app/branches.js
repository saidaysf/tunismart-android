/* TuniSmart — shop branches and places. Sources: the retailers' own store lists (TS.pricefeed.branchesFrom, when the price
   connectors are present), OpenStreetMap shops around the home — from the extract saved in the app (data/osm-shops-tn.json,
   loaded only when the branch picker opens; no request), and from Overpass only on a tap on "Find shops near home" (cached
   a week per area) — and the household's own pins. Chain shops stay one seller each (carrefour, aziza…) with the branch used for distances and
   favourite branches; single shops (a butcher, the souk…) get their own place (`geo`). Caches are local meta: never
   synced, never in backups. Writes to sellers and the household go through the store (automatic ones keep their stamp).
   The household's pick is `branch`; the nearest branch chosen automatically is `autoBranch` (B3: never `branch`). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util;

  var OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
  var RADIUS_M = 6000;
  var OSM_TTL_MS = 7 * 86400000;      // shops around one area: a week
  var OSM_FORCE_MIN_MS = 10 * 60000;  // "Find shops" again: not more than once per 10 minutes per area
  var OSM_GAP_MS = 15000;             // never two Overpass requests closer than this, whatever is tapped
  var OSM_MAX_AREAS = 3;
  var RETAILER_TTL_MS = 7 * 86400000;
  var TIMEOUT_MS = 25000;
  var DUP_M = 80;                     // same brand closer than this: one shop (OSM often has a node and a way)
  var AUTO_MAX_KM = 15;               // the nearest known branch is chosen automatically only this close to home
  var MAX_FAVS = 20;
  var RETAILER_SOURCES = ['aziza', 'mg', 'carrefour'];
  /** (integration) The OpenStreetMap extract saved in the app (tools/osm-extract.js), same origin: no request leaves the
      phone to read it. Its shops are used around the home: single shops within RADIUS_M, a chain's branches within
      AUTO_MAX_KM (so the nearest branch can be chosen as with a search online). */
  var BUNDLE_URL = 'data/osm-shops-tn.json', BUNDLE_FORMAT = 'tunismart-osm-shops/1';
  var BUNDLE_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
  /** Grocery shops (where the chains' branches are) and the other kinds of shops a household uses. They are asked for in
      two parts so that a dense area's bakeries and butchers never crowd the supermarkets out of the answer (Overpass
      cuts a long answer in map-tile order, not by distance). A chain's name alone (no brand tag) counts only on a grocery
      shop: a bakery, a butcher or a spice shop called "Aziza" or "Ben Yaghlane" is not that chain's branch. */
  var GROCERY_TAGS = ['supermarket', 'convenience', 'general', 'variety_store', 'department_store', 'wholesale'];
  var LOCAL_TAGS = ['greengrocer', 'butcher', 'poultry', 'seafood', 'bakery', 'deli', 'dairy', 'cheese', 'spices', 'chemist', 'frozen_food',
    'health_food', 'farm', 'beverages', 'water', 'nuts'];
  var GROCERY_MAX = 300, LOCAL_MAX = 200;
  /** Chain sellers and how OpenStreetMap names or brands them (tested on U.norm text: accents removed, Arabic kept).
      aliases: other names of a shop that stands for the whole chain (for the automatic nearest branch). */
  var CHAINS = [
    { id: 'carrefour', name: 'Carrefour', re: /\bcarrefour\b|كارفور/ },
    { id: 'monoprix', name: 'Monoprix', re: /\bmonoprix\b|مونوبري/ },
    { id: 'aziza', name: 'Aziza', re: /\baziza\b|عزيزة/ },
    { id: 'mg', name: 'MG', re: /(^| )mg( |$)|\bmaga[sz]in generale?\b|المغازة العامة/, aliases: ['Magasin Général', 'Magasin General'] },
    { id: 'geant', name: 'Géant', re: /\bgeant\b|جيان/ },
    { id: 'benyaghlane', name: 'Ben Yaghlane', re: /\bben ?yag?h?l[ae]ne?\b|بن يغلان/, aliases: ['BenYaghlane'] }
  ];
  var CHAIN_BY_ID = {};
  CHAINS.forEach(function (c) { CHAIN_BY_ID[c.id] = c; });
  var PRIORITY = { copy: 0, osm: 1, aziza: 2, mg: 2, carrefour: 2, retailer: 2, user: 3, seller: 4 };

  function store() { return TS.store || null; }
  function trip() { return TS.trip || null; }
  function iso() { return new Date().toISOString(); }
  function r6(x) { return Math.round(x * 1e6) / 1e6; }

  // ---------- pure helpers (Node-testable) ----------
  /** A coordinate from a number, a numeric string ("36,8065") or degrees-minutes-seconds ("36°48'23.4\"N"); null otherwise. */
  function coord(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).trim();
    if (/^[-+]?\d+(?:[.,]\d+)?$/.test(s)) return Number(s.replace(',', '.'));
    var m = /^([-+]?\d+(?:[.,]\d+)?)\s*[°º˚d:\s]\s*(?:(\d+(?:[.,]\d+)?)\s*['’′m:\s]?\s*)?(?:(\d+(?:[.,]\d+)?)\s*(?:"|''|’’|″|s)?\s*)?([NSEWnsew])?$/.exec(s);
    if (!m) return null;
    var deg = Math.abs(Number(m[1].replace(',', '.'))), min = m[2] ? Number(m[2].replace(',', '.')) : 0, sec = m[3] ? Number(m[3].replace(',', '.')) : 0;
    if (min >= 60 || sec >= 60) return null;
    var val = deg + min / 60 + sec / 3600;
    if (/^-/.test(m[1]) || /[SWsw]/.test(m[4] || '')) val = -val;
    return isFinite(val) ? val : null;
  }
  function metres(a, b) { var d = trip() ? trip().distanceKm(a, b) : null; return d === null ? Infinity : d * 1000; }

  function chainIn(texts) {
    for (var i = 0; i < texts.length; i++) {
      if (!texts[i]) continue;
      var n = U.norm(texts[i]);
      for (var k = 0; k < CHAINS.length; k++) if (CHAINS[k].re.test(n)) return CHAINS[k].id;
    }
    return null;
  }
  /** The chain seller id an OSM shop (its tags) or a name belongs to, or null. The brand tag counts first; a name alone
      counts on a grocery shop (or a record without a shop type), never on a bakery, a butcher or a market. */
  function chainOf(x) {
    if (!x) return null;
    if (typeof x === 'string') return chainIn([x]);
    var byBrand = chainIn([x.brand, x['brand:fr'], x['brand:ar'], x['brand:en']]);
    if (byBrand) return byBrand;
    var kind = x.shop || x.amenity;
    if (kind && GROCERY_TAGS.indexOf(String(kind)) === -1) return null;
    return chainIn([x.name, x['name:fr'], x['name:en'], x['name:ar']]);
  }
  /** A shop that stands for the whole chain (its id is the chain's, or its name is just the chain's name): only those get
      the nearest branch automatically. "Carrefour La Marsa", a shop the household named itself, is one branch: its place
      is the household's choice. */
  function genericChainSeller(s, chain) {
    var c = CHAIN_BY_ID[chain];
    if (!s || !c) return false;
    if (s.id === chain) return true;
    var k = U.key(s.name || '');
    return [c.name].concat(c.aliases || []).some(function (n) { return U.key(n) === k; });
  }
  /** The chain a seller of the household is (its id, or its name), or null for a single shop. */
  function chainOfSeller(s) {
    if (!s || s.type === 'online') return null;
    if (CHAIN_BY_ID[s.id]) return s.id;
    return chainOf(s.name || '');
  }
  /** The household's shop type for an OSM shop. */
  function typeOf(tags) {
    var shop = tags.shop, b = String(tags.butcher || '') + ' ' + String(tags.name || '');
    if (tags.amenity === 'marketplace') return 'souk';
    if (shop === 'supermarket') return 'supermarket';
    if (shop === 'greengrocer' || shop === 'farm') return 'produce';
    if (shop === 'poultry' || (shop === 'butcher' && /poultry|chicken|volaille|poulet|دجاج/i.test(b))) return 'poultry';
    if (shop === 'butcher') return 'butcher';
    if (shop === 'seafood') return 'fish';
    if (shop === 'chemist') return 'droguerie';
    if (shop === 'spices' || shop === 'nuts' || shop === 'health_food') return 'bulk';
    if (shop === 'wholesale') return 'wholesale';
    return 'local';
  }
  function addressOf(tags) {
    var street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
    return [street, tags['addr:suburb'] || tags['addr:city'] || tags['addr:place']].filter(Boolean).join(', ');
  }

  function overpassQuery(lat, lng, radiusM) {
    var around = '(around:' + Math.round(radiusM || RADIUS_M) + ',' + Number(lat).toFixed(4) + ',' + Number(lng).toFixed(4) + ')';
    return '[out:json][timeout:25];' +
      'nwr["shop"~"^(' + GROCERY_TAGS.join('|') + ')$"]' + around + ';out tags center qt ' + GROCERY_MAX + ';' +
      '(nwr["shop"~"^(' + LOCAL_TAGS.join('|') + ')$"]' + around + ';nwr["amenity"="marketplace"]' + around + ';);out tags center qt ' + LOCAL_MAX + ';';
  }

  /** Overpass JSON → branches {id, retailer, name, localName, address, lat, lng, hours, source:'osm', ref, type, shop},
      nameless shops left out, duplicates (same brand closer than 80 m) merged. */
  function parseOverpass(json) {
    var out = [];
    ((json && json.elements) || []).forEach(function (el) {
      if (!el || !el.tags) return;
      var tags = el.tags;
      var lat = coord(el.lat !== undefined ? el.lat : el.center && el.center.lat), lng = coord(el.lon !== undefined ? el.lon : el.center && el.center.lon);
      if (!trip() || !trip().pointFrom({ lat: lat, lng: lng })) return;
      var chain = chainOf(tags);
      var name = String(tags.name || tags['name:fr'] || tags['name:en'] || tags['name:ar'] || tags.brand || (chain ? CHAIN_BY_ID[chain].name : '')).trim();
      if (!name) return;
      var t = el.type === 'way' ? 'w' : el.type === 'relation' ? 'r' : 'n';
      var local = tags['name:ar'] && tags['name:ar'] !== name ? String(tags['name:ar']) : '';
      out.push({ id: 'osm_' + t + el.id, retailer: chain, name: name, localName: local, address: addressOf(tags), lat: r6(lat), lng: r6(lng),
        hours: String(tags.opening_hours || ''), source: 'osm', ref: (el.type || 'node') + '/' + el.id, type: chain ? 'supermarket' : typeOf(tags), shop: String(tags.shop || tags.amenity || '') });
    });
    return dedupe(out);
  }

  // ---------- the OpenStreetMap extract saved in the app (integration) ----------
  var ELEMENT_TYPE = { n: 'node', w: 'way', r: 'relation' };
  /** The extract's rows → Overpass elements with the tags read here, so they become branches exactly like an answer
      (the short address is already made: it goes in addr:street; a Latin name of an Arabic-named shop in name:fr).
      null when it is not an extract of this format. */
  function bundleElements(json) {
    if (!json || json.format !== BUNDLE_FORMAT || !Array.isArray(json.fields) || !Array.isArray(json.rows)) return null;
    var at = {}, out = [];
    json.fields.forEach(function (k, i) { at[k] = i; });
    json.rows.forEach(function (r) {
      if (!Array.isArray(r)) return;
      var g = function (k) { var v = at[k] === undefined ? '' : r[at[k]]; return v === undefined || v === null ? '' : String(v); };
      var ref = g('ref'), type = ELEMENT_TYPE[ref.charAt(0)], id = Number(ref.slice(1));
      if (!type || !(id > 0)) return;
      var tags = {}, kind = g('kind');
      if (kind) tags[kind === 'marketplace' ? 'amenity' : 'shop'] = kind;
      if (g('name')) tags.name = g('name');
      if (g('ar')) tags['name:ar'] = g('ar');
      if (g('alt')) tags['name:fr'] = g('alt');
      if (g('brand')) tags.brand = g('brand');
      if (g('addr')) tags['addr:street'] = g('addr');
      if (g('hours')) tags.opening_hours = g('hours');
      out.push({ type: type, id: id, lat: r[at.lat], lon: r[at.lng], tags: tags });
    });
    return out;
  }
  var bundle = { state: 'none', promise: null, rows: null, date: '', n: 0, attribution: '' };
  var bundleFetch = null; // tests: function () → Promise of the extract's JSON (in Node nothing is read otherwise)
  /** Use an extract (the parsed JSON of data/osm-shops-tn.json). Returns true when it is one. */
  function useBundle(json) {
    var els = bundleElements(json);
    if (!els) return false;
    var rows = parseOverpass({ elements: els });
    rows.forEach(function (b) { b.bundled = true; });
    bundle = { state: 'ready', promise: null, rows: rows, date: String(json.date || ''), n: rows.length, attribution: String(json.attribution || BUNDLE_ATTRIBUTION) };
    return true;
  }
  /** Read the extract once, lazily (the branch picker opening; never at start). Resolves {ok, n, date, loaded (read just
      now)} or {ok:false, error}; never rejects. Same-origin file: in the app it is part of the APK. */
  function loadBundle() {
    if (bundle.state === 'ready') return Promise.resolve({ ok: true, n: bundle.n, date: bundle.date, loaded: false });
    if (bundle.promise) return bundle.promise;
    // Node (tests, even with a page stand-in): never read unless a test hands the extract over (_setBundleFetch).
    var node = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
    var get = bundleFetch || (node || typeof root.fetch !== 'function' ? null : function () {
      return root.fetch(BUNDLE_URL, { credentials: 'same-origin' }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      });
    });
    if (!get) return Promise.resolve({ ok: false, error: 'unavailable' });
    bundle.state = 'loading';
    var p = Promise.resolve().then(get).then(function (json) {
      if (!useBundle(json)) throw new Error('not an extract');
      return { ok: true, n: bundle.n, date: bundle.date, loaded: true };
    }).catch(function (e) {
      bundle = { state: 'failed', promise: null, rows: null, date: '', n: 0, attribution: '' };
      return { ok: false, error: String(e && e.message || e || 'error') };
    });
    bundle.promise = p;
    return p;
  }
  function bundleMs() { return bundle.state === 'ready' ? Date.parse(bundle.date) || 0 : 0; }
  /** The extract's shops around a point: single shops within RADIUS_M, chain branches within AUTO_MAX_KM (near only:
      within RADIUS_M for all). */
  function bundleAround(p, near) {
    if (bundle.state !== 'ready' || !p) return [];
    var T = trip(), r1 = RADIUS_M / 1000;
    return bundle.rows.filter(function (b) {
      var d = T ? T.distanceKm(p, b) : null;
      return d !== null && d <= (b.retailer && !near ? AUTO_MAX_KM : r1);
    });
  }
  /** What the picker says about the extract: {date (ISO), n, attribution} once it is read, else null. */
  function bundleInfo() { return bundle.state === 'ready' ? { date: bundle.date, n: bundle.n, attribution: bundle.attribution } : null; }

  /** A branch from any source in one shape, or null without a usable place. */
  function normBranch(b, source) {
    if (!b || typeof b !== 'object') return null;
    var lat = coord(b.lat !== undefined ? b.lat : b.latitude), lng = coord(b.lng !== undefined ? b.lng : b.lon !== undefined ? b.lon : b.longitude);
    if (!trip() || !trip().pointFrom({ lat: lat, lng: lng })) return null;
    var src = String(b.source || source || 'user');
    var retailer = b.retailer || (CHAIN_BY_ID[source] ? source : null) || chainOf(b.name || '') || null;
    var id = b.id ? String(b.id) : src + '_' + (b.ref ? String(b.ref).replace(/[^A-Za-z0-9_-]+/g, '-') : lat.toFixed(5) + '_' + lng.toFixed(5));
    var out = { id: id, retailer: retailer, name: String(b.name || (retailer && CHAIN_BY_ID[retailer] ? CHAIN_BY_ID[retailer].name : '') || 'Shop').trim(),
      address: String(b.address || ''), lat: r6(lat), lng: r6(lng), hours: String(b.hours || ''), source: src, ref: String(b.ref || '') };
    if (b.localName) out.localName = String(b.localName);
    if (b.type) out.type = String(b.type);
    if (b.osmRef) out.osmRef = String(b.osmRef);
    return out;
  }

  function brandKey(b) { return b.retailer ? 'c:' + b.retailer : 'n:' + U.key(b.name || ''); }
  function priorityOf(b) { return b.local ? PRIORITY.seller : b.copy ? PRIORITY.copy : (PRIORITY[b.source] !== undefined ? PRIORITY[b.source] : PRIORITY.retailer); }
  /** Two records of one shop: the better source wins (household > retailer list > OSM), missing details come from the other. */
  function absorb(keep, other) {
    var win = priorityOf(other) > priorityOf(keep) ? other : keep, lose = win === keep ? other : keep;
    var merged = Object.assign({}, win);
    ['hours', 'address', 'localName'].forEach(function (k) { if (!merged[k] && lose[k]) merged[k] = lose[k]; });
    if (!merged.osmRef && merged.source !== 'osm' && (lose.source === 'osm' || lose.osmRef)) merged.osmRef = lose.osmRef || lose.ref;
    if (lose.local && !merged.local) { merged.local = true; merged.sellerId = lose.sellerId; }
    Object.keys(keep).forEach(function (k) { delete keep[k]; });
    Object.assign(keep, merged);
  }
  /** One record per shop: the same brand (or, for single shops, the same name) closer than 80 m. Linear with a grid. */
  function dedupe(list) {
    var grid = {}, out = [];
    (list || []).forEach(function (b) {
      if (!b) return;
      var key = brandKey(b), cx = Math.floor(b.lat * 1000), cy = Math.floor(b.lng * 1000), hit = null;
      for (var dx = -1; dx <= 1 && !hit; dx++) {
        for (var dy = -1; dy <= 1 && !hit; dy++) {
          var cell = grid[key + '@' + (cx + dx) + ':' + (cy + dy)];
          if (!cell) continue;
          for (var i = 0; i < cell.length; i++) if (cell[i].id === b.id || metres(cell[i], b) < DUP_M) { hit = cell[i]; break; }
        }
      }
      if (hit) { absorb(hit, b); return; }
      var k = key + '@' + cx + ':' + cy;
      (grid[k] = grid[k] || []).push(b);
      out.push(b);
    });
    return out;
  }
  function sameShop(a, b) { return !!(a && b && (a.id === b.id || (brandKey(a) === brandKey(b) && metres(a, b) < DUP_M))); }
  function areaKey(p) { return Number(p.lat).toFixed(2) + ',' + Number(p.lng).toFixed(2); }
  function branchDoc(b, auto) {
    var d = { id: b.id, name: b.name, address: b.address || '', lat: b.lat, lng: b.lng, hours: b.hours || '', source: b.source || 'user', ref: b.ref || '', auto: !!auto, setAt: iso() };
    if (b.localName) d.localName = b.localName;
    return d;
  }

  // ---------- household data ----------
  function sellersAll() { var S = store(); return S ? S.all('sellers') : []; }
  /** The branch a chain shop uses (TS.trip.branchOf): the household's pick (branch), else the automatic one (autoBranch). */
  function chosenOf(s) { var T = trip(); return T && T.branchOf ? T.branchOf(s) : (s && s.branch) || null; }
  function homeNow() {
    var S = store(), T = trip();
    if (!S || !T) return null;
    return T.homeOf((S.household() || {}).transport || {});
  }
  function roadKm(a, b) {
    var T = trip(), d = T ? T.distanceKm(a, b) : null;
    if (d === null) return null;
    var t = T.settings(store() ? store().household() : {});
    return U.round(d * t.roadFactorCar, 1);
  }
  /** The household's seller for a chain (by id, else by name), or null. */
  function chainSeller(chain) {
    var S = store();
    if (!S || !chain) return null;
    return S.get('sellers', chain) || sellersAll().filter(function (s) { return chainOfSeller(s) === chain; })[0] || null;
  }
  /** The chain's seller, created with the chain's id when the household has none (Géant, say). */
  function ensureChainSeller(chain) {
    var S = store(), c = CHAIN_BY_ID[chain];
    if (!S || !c) return null;
    var s = chainSeller(chain) || sellersAll().filter(function (x) { return U.key(x.name) === U.key(c.name); })[0];
    if (s) return s;
    return S.put('sellers', { id: c.id, name: c.name, type: 'supermarket', zone: '', distanceKm: null, pluxee: false, deliveryFee: null, createdAt: Date.now() });
  }

  function cacheOf(source) { var S = store(); var c = S ? S.meta('branchCache.' + source, null) : null; return c && Array.isArray(c.list) ? c : null; }
  function osmCache() { var S = store(); var c = S ? S.meta('branchCache.osm', null) : null; return c && c.entries ? c : { entries: {} }; }
  function osmEntry(home) { var c = osmCache(); return home ? c.entries[areaKey(home)] || null : null; }

  /** A retailer's store list as cached (by TS.pricefeed, or here), in the one branch shape, its source the retailer. */
  function retailerList(src, c) {
    return c.list.map(function (b) { var n = normBranch(b, src); if (n) n.source = src; return n; }).filter(Boolean);
  }
  var memo = { key: null, sellers: null, list: [] };
  /** Every known branch and place, merged: the household's shops, the retailers' lists, OSM around the home, and copies of
      chosen and favourite branches (so they stay listed when a cache is gone). Memoised until a source or a seller changes. */
  function merged() {
    var home = homeNow(), ver = [], caches = [];
    RETAILER_SOURCES.forEach(function (src) { var c = cacheOf(src); if (c) { ver.push(src + ':' + c.fetchedAt + ':' + c.list.length); caches.push({ src: src, c: c }); } });
    var oe = osmEntry(home);
    if (oe) ver.push('osm:' + areaKey(home) + ':' + oe.fetchedAt);
    // (integration) the extract saved in the app, around the home, once read; with a search online of this area too, the
    // newer of the two comes first (the same shop keeps its newer record)
    var useB = !!(home && bundle.state === 'ready');
    if (useB) ver.push('bundle:' + bundle.date + ':' + home.lat + ',' + home.lng);
    var sl = sellersAll(), key = ver.join('|');
    if (memo.key === key && memo.sellers === sl) return memo.list;
    var parts = caches.map(function (x) { return retailerList(x.src, x.c); });
    if (useB && !(oe && oe.fetchedAt >= bundleMs())) parts.push(bundleAround(home));
    if (oe) parts.push(oe.list);
    if (useB && oe && oe.fetchedAt >= bundleMs()) parts.push(bundleAround(home));
    var own = [], copies = [];
    sl.forEach(function (s) {
      if (s.disabled || s.type === 'online') return;
      var chain = chainOfSeller(s);
      var g = s.geo && trip() && trip().pointFrom(s.geo);
      if (g && !chain) own.push({ id: 'seller_' + s.id, retailer: null, sellerId: s.id, name: s.name, address: s.geo.address || '', lat: g.lat, lng: g.lng, hours: '', source: s.geo.source || 'user', ref: s.geo.ref || '', local: true, type: s.type });
      var keep = function (b) { var n = normBranch(b, b && b.source); if (n) { if (!n.retailer && chain) n.retailer = chain; if (n.source === 'user') own.push(n); else { n.copy = true; copies.push(n); } } };
      var cb = chosenOf(s);
      if (cb) keep(cb);
      (s.favBranches || []).forEach(keep);
    });
    var all = [];
    [own].concat(parts).concat([copies]).forEach(function (p) { all = all.concat(p.map(function (b) { return Object.assign({}, b); })); });
    memo = { key: key, sellers: sl, list: dedupe(all) };
    return memo.list;
  }

  /** The household seller a branch belongs to (the chain's seller, or the single shop itself), and whether it must be created. */
  function sellerFor(b) {
    if (b.sellerId) return { id: b.sellerId, create: false };
    if (b.retailer) { var s = chainSeller(b.retailer); return { id: s ? s.id : b.retailer, create: !s }; }
    return { id: null, create: true };
  }

  /** Known branches and places, with distanceKm (straight line from `near`, else the home), favourite and chosen.
      opts: {retailer (chain id), sellerId (its chain, or a single shop: its own place plus nearby single shops of its type),
      near {lat, lng}, q (search text), type, limit (default 80; chosen and favourites always kept)}. */
  function list(opts) {
    opts = opts || {};
    var T = trip(), S = store();
    var near = (T && T.pointFrom(opts.near)) || homeNow();
    var q = U.norm(opts.q || '');
    var seller = opts.sellerId && S ? S.get('sellers', opts.sellerId) : null;
    var chain = opts.retailer || (seller ? chainOfSeller(seller) : null);
    var single = seller && !chain ? seller : null;
    var target = seller && chain ? seller : null; // the picker opened for this chain shop: its favourites and choice count
    var favs = {}, chosen = {};
    sellersAll().forEach(function (s) {
      var ch = chainOfSeller(s);
      var fix = function (b) { var n = normBranch(b, b && b.source); if (n && !n.retailer && ch) n.retailer = ch; if (n) n.auto = !!b.auto; return n; };
      favs[s.id] = (s.favBranches || []).map(fix).filter(Boolean);
      var cb = chosenOf(s);
      chosen[s.id] = cb ? fix(cb) : null;
    });
    var rows = merged().filter(function (b) {
      if (chain) return b.retailer === chain;
      if (single) return b.sellerId === single.id || (!b.retailer && !b.local && (!opts.type || b.type === opts.type));
      return true;
    });
    if (single && opts.type && !rows.some(function (b) { return !b.local; })) rows = merged().filter(function (b) { return b.sellerId === single.id || (!b.retailer && !b.local); });
    if (q) rows = rows.filter(function (b) { return U.norm([b.name, b.localName, b.address, b.retailer && CHAIN_BY_ID[b.retailer] ? CHAIN_BY_ID[b.retailer].name : ''].join(' ')).indexOf(q) !== -1; });
    rows = rows.map(function (b) {
      var r = Object.assign({}, b), who = target && b.retailer === chain ? { id: target.id, create: false } : sellerFor(b);
      r.sellerId = who.id; r.newSeller = who.create;
      r.distanceKm = near && T ? T.distanceKm(near, b) : null;
      r.favourite = !!(who.id && (favs[who.id] || []).some(function (f) { return sameShop(f, b) || f.id === b.id; }));
      var ch = who.id ? chosen[who.id] : null;
      r.chosen = !!(b.local || (ch && (ch.id === b.id || sameShop(ch, b))));
      r.auto = !!(r.chosen && ch && ch.auto);
      return r;
    });
    rows.sort(function (a, b) {
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm || String(a.name).localeCompare(String(b.name));
      if (a.distanceKm !== null || b.distanceKm !== null) return a.distanceKm !== null ? -1 : 1;
      if (a.favourite !== b.favourite) return a.favourite ? -1 : 1;
      return String(a.name).localeCompare(String(b.name));
    });
    var limit = U.num(opts.limit, 80);
    if (rows.length > limit) rows = rows.filter(function (r, i) { return i < limit || r.chosen || r.favourite; });
    return rows;
  }

  // ---------- network ----------
  function inNode() { return typeof process !== 'undefined' && !!(process.versions && process.versions.node) && !root.document; }
  function online() {
    var N = TS.net;
    if (N && typeof N.online === 'function') return !!N.online();
    if (inNode()) return false;
    return !(root.navigator && root.navigator.onLine === false) && typeof root.fetch === 'function';
  }
  function parseMaybe(body) { if (typeof body !== 'string') return body; try { return JSON.parse(body); } catch (e) { return undefined; } }
  /** {ok, status, data, error} from whatever TS.net answers (it never rejects; a bare object is taken as the data). */
  function fromNet(r) {
    if (!r) return { ok: false, error: 'no answer' };
    if (r.ok === false) return { ok: false, status: r.status, error: r.error || ('HTTP ' + r.status) };
    var data = r.data !== undefined ? r.data : r.json !== undefined ? r.json : r.body !== undefined ? parseMaybe(r.body) : (r.ok === undefined ? r : undefined);
    if (data === undefined || data === null) return { ok: false, status: r.status, error: 'bad answer' };
    return { ok: true, status: r.status, data: data };
  }
  /** A small fetch with a timeout, for when TS.net is not loaded (browser preview). */
  function fetchJson(url, opts) {
    if (inNode() || typeof root.fetch !== 'function') return Promise.resolve({ ok: false, error: 'unavailable' });
    return new Promise(function (resolve) {
      var done = false, ctrl = root.AbortController ? new root.AbortController() : null;
      function finish(r) { if (done) return; done = true; clearTimeout(timer); resolve(r); }
      var timer = setTimeout(function () { finish({ ok: false, error: 'timeout' }); if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } } }, opts.timeoutMs || TIMEOUT_MS);
      if (timer && timer.unref) timer.unref();
      var init = { method: opts.method || 'GET', headers: opts.headers || {}, credentials: 'omit' };
      if (opts.body) init.body = opts.body;
      if (ctrl) init.signal = ctrl.signal;
      root.fetch(url, init).then(function (res) {
        if (!res.ok) { finish({ ok: false, status: res.status, error: 'HTTP ' + res.status }); return; }
        return res.text().then(function (t) { var d = parseMaybe(t); finish(d === undefined ? { ok: false, status: res.status, error: 'bad answer' } : { ok: true, status: res.status, data: d }); });
      }).catch(function () { finish({ ok: false, error: 'network' }); });
    });
  }
  function overpassUrl() { var S = store(); var u = S ? S.meta('overpassUrl', null) : null; return typeof u === 'string' && /^https:\/\//.test(u) ? u : OVERPASS_URL; }
  function postOverpass(query) {
    var opts = { method: 'POST', body: 'data=' + encodeURIComponent(query), headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      timeoutMs: TIMEOUT_MS, timeout: TIMEOUT_MS, transport: 'cors', group: 'overpass', minIntervalMs: OSM_GAP_MS };
    var N = TS.net, url = overpassUrl();
    var call = N && typeof N.json === 'function' ? function () { return N.json(url, opts); } : N && typeof N.request === 'function' ? function () { return N.request(url, opts); } : null;
    if (!call) return fetchJson(url, opts);
    return Promise.resolve().then(call).then(fromNet, function (e) { return { ok: false, error: String(e && e.message || e || 'error') }; });
  }

  var inflight = {}, lastOsmAt = 0;
  /** (integration) Automatic (the picker opening, opts.auto): never a request. The extract saved in the app (read now, the
      first time), or the copy of an earlier search online of this area when it is newer. */
  function autoOsm(home, e) {
    return loadBundle().then(function (r) {
      var loaded = !!(r && r.loaded);
      if (e && (bundle.state !== 'ready' || e.fetchedAt >= bundleMs())) return { ok: true, source: 'osm', cached: true, n: e.list.length, fetchedAt: e.fetchedAt, changed: loaded };
      if (bundle.state !== 'ready') return { ok: false, source: 'osm', error: 'not-available' };
      return { ok: true, source: 'osm', bundled: true, n: bundleAround(home, true).length, asOf: bundle.date, changed: loaded };
    });
  }
  function refreshOsm(opts) {
    var S = store(), home = homeNow();
    if (!S || !home) return Promise.resolve({ ok: false, source: 'osm', error: 'no-home' });
    var key = areaKey(home), cache = osmCache(), e = cache.entries[key], age = e ? Date.now() - e.fetchedAt : Infinity;
    if (opts.auto) return autoOsm(home, e);
    if (e && (age < OSM_FORCE_MIN_MS || (!opts.force && age < OSM_TTL_MS))) return Promise.resolve({ ok: true, source: 'osm', cached: true, n: e.list.length, fetchedAt: e.fetchedAt });
    if (!online()) return Promise.resolve({ ok: false, source: 'osm', error: 'offline' });
    if (Date.now() - lastOsmAt < OSM_GAP_MS) return Promise.resolve({ ok: false, source: 'osm', error: 'too-soon' });
    lastOsmAt = Date.now();
    var c = key.split(',');
    return postOverpass(overpassQuery(Number(c[0]), Number(c[1]), RADIUS_M)).then(function (res) {
      if (!res.ok) return { ok: false, source: 'osm', error: res.error || 'error', status: res.status };
      if (!res.data || !Array.isArray(res.data.elements)) return { ok: false, source: 'osm', error: 'bad answer' };
      var found = parseOverpass(res.data), now = Date.now();
      var fresh = osmCache();
      fresh.entries[key] = { fetchedAt: now, list: found };
      var keys = Object.keys(fresh.entries).sort(function (a, b) { return fresh.entries[b].fetchedAt - fresh.entries[a].fetchedAt; });
      keys.slice(OSM_MAX_AREAS).forEach(function (k) { delete fresh.entries[k]; });
      S.setMeta('branchCache.osm', fresh);
      return { ok: true, source: 'osm', n: found.length, changed: true, fetchedAt: now };
    });
  }
  function refreshRetailer(source, opts) {
    var S = store(), PF = TS.pricefeed;
    if (!S || !PF || typeof PF.branchesFrom !== 'function') return Promise.resolve({ ok: false, source: source, error: 'not-available' });
    var c = cacheOf(source);
    if (c && !opts.force && Date.now() - c.fetchedAt < RETAILER_TTL_MS) return Promise.resolve({ ok: true, source: source, cached: true, n: c.list.length, fetchedAt: c.fetchedAt, asOf: c.asOf || null });
    var before = c ? c.fetchedAt : null;
    return Promise.resolve().then(function () { return PF.branchesFrom(source); }).then(function (arr) {
      if (!Array.isArray(arr)) return { ok: false, source: source, error: (arr && arr.error) || 'not-available' };
      var found = dedupe(arr.map(function (b) { var n = normBranch(b, source); if (n) n.source = source; return n; }).filter(Boolean));
      if (!found.length) return { ok: false, source: source, error: 'empty' }; // keep what was there
      // TS.pricefeed keeps its own copy under this same key, dated when it really read the list (and with the list's own
      // date, asOf): it is never overwritten here, or the copy would look fresh forever and never be read again. A copy
      // written here (by: 'branches', when the price connectors keep none) is replaced as before.
      var kept = cacheOf(source);
      if (kept && kept.list.length && kept.by !== 'branches') {
        return { ok: true, source: source, n: found.length, changed: kept.fetchedAt !== before, cached: kept.fetchedAt === before, fetchedAt: kept.fetchedAt, asOf: kept.asOf || null };
      }
      var now = Date.now();
      S.setMeta('branchCache.' + source, { fetchedAt: now, list: found, by: 'branches' });
      return { ok: true, source: source, n: found.length, changed: true, fetchedAt: now };
    }, function (e) { return { ok: false, source: source, error: String(e && e.message || e || 'error') }; });
  }
  /** Fetch a source again when its cache is old: 'aziza' | 'mg' | 'carrefour' (retailer lists, via TS.pricefeed) or 'osm'
      (Overpass around the home); no source = all of them. One request per source at a time; never rejects.
      opts.force: "Find shops" (OSM: again after 10 minutes at the earliest; retailers: now).
      opts.auto (integration): an automatic refresh (the picker opening) — OSM is then never asked online: the extract
      saved in the app is used ({ok, source:'osm', bundled:true, n, asOf}), or the copy of an earlier search. */
  function refresh(source, opts) {
    opts = opts || {};
    if (!source) {
      return Promise.all(RETAILER_SOURCES.concat(['osm']).map(function (s) { return refresh(s, opts); })).then(function (all) {
        return { ok: all.some(function (r) { return r.ok; }), results: all, n: U.sum(all, function (r) { return r.ok ? r.n || 0 : 0; }) };
      });
    }
    // (integration) The automatic OSM read (the saved extract, no request) has its own slot: a tap on "Find shops near home"
    // while it runs still searches online.
    var slot = source === 'osm' && opts.auto ? 'osm:auto' : source;
    if (inflight[slot]) return inflight[slot];
    var p = source === 'osm' ? refreshOsm(opts) : RETAILER_SOURCES.indexOf(source) !== -1 ? refreshRetailer(source, opts) : Promise.resolve({ ok: false, source: source, error: 'unknown source' });
    inflight[slot] = p.then(function (r) {
      delete inflight[slot];
      if (r && r.changed) { try { autoNearest(); } catch (e) { /* the list still shows */ } }
      return r;
    }, function (e) { delete inflight[slot]; return { ok: false, source: source, error: String(e && e.message || e) }; });
    return inflight[slot];
  }
  /** When each source was last read, for the "checked …" line: {aziza, mg, carrefour, osm} (ms or null). */
  function checkedAt() {
    var out = {}, oe = osmEntry(homeNow());
    RETAILER_SOURCES.forEach(function (s) { var c = cacheOf(s); out[s] = c ? c.fetchedAt : null; });
    out.osm = oe ? oe.fetchedAt : null;
    return out;
  }

  // ---------- writes ----------
  /** "Use": the branch used for distances (chains) or the shop's own place (single shops). Returns the seller. */
  function use(sellerId, branch) {
    var S = store();
    var b = normBranch(branch, branch && branch.source);
    if (!S || !b) return null;
    var s = sellerId ? S.get('sellers', sellerId) : null;
    if (!s && b.retailer) s = ensureChainSeller(b.retailer);
    if (!s) return null;
    var fields = {};
    if (chainOfSeller(s)) fields.branch = branchDoc(b, false);
    else fields.geo = { lat: b.lat, lng: b.lng, address: b.address || '', source: b.source === 'osm' ? 'osm' : 'user', ref: b.ref || '', setAt: iso() };
    var home = homeNow(), km = home ? roadKm(home, b) : null;
    if (km !== null) fields.distanceKm = km; // old phones and the radial model keep a sensible distance
    return S.patch('sellers', s.id, fields);
  }
  /** ★ a branch for its chain (up to 20). Returns true when it is now a favourite. */
  function toggleFav(sellerId, branch) {
    var S = store();
    var b = normBranch(branch, branch && branch.source);
    if (!S || !b) return false;
    var s = sellerId ? S.get('sellers', sellerId) : null;
    if (!s && b.retailer) s = ensureChainSeller(b.retailer);
    if (!s) return false;
    var favs = (s.favBranches || []).slice(), at = -1;
    favs.forEach(function (f, i) { if (at === -1 && (f.id === b.id || sameShop(normBranch(f, f.source) || {}, b))) at = i; });
    if (at !== -1) favs.splice(at, 1);
    else { var d = branchDoc(b, false); delete d.auto; favs.unshift(d); if (favs.length > MAX_FAVS) favs = favs.slice(0, MAX_FAVS); }
    S.patch('sellers', s.id, { favBranches: favs });
    return at === -1;
  }
  /** A shop missing from the lists, placed on the map: a new single shop (or the place of the one with that name; a chain's
      name pins that chain's branch). Returns the seller. */
  function addLocalShop(o) {
    var S = store(), A = TS.actions, T = trip();
    o = o || {};
    var name = String(o.name || '').trim(), p = T ? T.pointFrom(o) : null;
    if (!S || !name || !p) return null;
    var types = (TS.catalog && TS.catalog.SELLER_TYPES) || [];
    var type = types.some(function (t) { return t.key === o.type; }) && o.type !== 'online' ? o.type : 'local';
    var existing = sellersAll().filter(function (s) { return U.key(s.name) === U.key(name); })[0];
    var chain = existing ? chainOfSeller(existing) : chainOf(name);
    if (chain) return use(existing ? existing.id : null, { retailer: chain, name: name, lat: p.lat, lng: p.lng, address: o.address || '', source: 'user', id: 'user_' + Date.now().toString(36) });
    var s = existing || (A && A.addSeller ? A.addSeller({ name: name, type: type }) : S.put('sellers', { name: name, type: type, zone: '', distanceKm: null, pluxee: false, deliveryFee: null, createdAt: Date.now() }));
    if (!s) return null;
    var fields = { geo: { lat: r6(p.lat), lng: r6(p.lng), address: String(o.address || ''), source: o.source === 'osm' ? 'osm' : 'user', ref: String(o.ref || ''), setAt: iso() } };
    var home = homeNow(), km = home ? roadKm(home, p) : null;
    if (km !== null) fields.distanceKm = km;
    return S.patch('sellers', s.id, fields);
  }
  /** Where trips start (set on the map, or the phone's location after a tap). Rounded to about 10 m. Then the nearest known
      branch of each chain without a choice is taken for distances. Returns the saved home. */
  function setHome(o) {
    var S = store(), T = trip(), A = TS.actions;
    var p = T ? T.pointFrom(o) : null;
    if (!S || !p) return null;
    var cur = (S.household() || {}).transport || {};
    var home = { lat: U.round(p.lat, 4), lng: U.round(p.lng, 4), label: String((o && o.label) || 'Home').slice(0, 40), source: o && o.source === 'gps' ? 'gps' : 'map', setAt: iso() };
    var fields = { transport: Object.assign({}, cur, { home: home }) };
    if (A && A.updateHousehold) A.updateHousehold(fields); else S.patch('household', 'main', fields);
    autoNearest();
    return home;
  }
  /** "Forget my home": distances go back to the km typed for each shop; branches chosen automatically near it are dropped,
      and so are the shops cached around it (they show where the home was). */
  function clearHome() {
    var S = store(), A = TS.actions;
    if (!S) return false;
    var cur = (S.household() || {}).transport || {};
    var fields = { transport: Object.assign({}, cur, { home: null }) };
    if (A && A.updateHousehold) A.updateHousehold(fields); else S.patch('household', 'main', fields);
    // (B3: in autoBranch only — a branch the household picked, on this phone or another, is never touched)
    sellersAll().forEach(function (s) { var cb = chosenOf(s); if (cb && cb.auto) S.patch('sellers', s.id, { autoBranch: null }, { keepStamp: true }); });
    S.setMeta('branchCache.osm', { entries: {} });
    return true;
  }
  /** For each chain shop without the household's own choice (the shop standing for the whole chain, not one the household
      named after a branch): the nearest known branch within 15 km of home, marked auto (written with keepStamp; the
      household's pick wins as soon as there is one). Written in autoBranch, never in branch (B3): sync merges a record field
      by field, so an automatic choice made on this phone never replaces a branch picked on another one. Returns the number
      of shops changed. */
  function autoNearest() {
    var S = store(), T = trip(), home = homeNow();
    if (!S || !T || !home) return 0;
    var all = merged(), n = 0;
    sellersAll().forEach(function (s) {
      if (s.disabled || s.type === 'online') return;
      var chain = chainOfSeller(s);
      if (!chain || (s.branch && !s.branch.auto)) return;
      var cur = chosenOf(s);
      if (!genericChainSeller(s, chain)) { // one branch the household named itself: never placed automatically
        if (cur && cur.auto) { S.patch('sellers', s.id, { autoBranch: null }, { keepStamp: true }); n++; }
        return;
      }
      var best = null;
      all.forEach(function (b) {
        if (b.retailer !== chain || b.local) return;
        var d = T.distanceKm(home, b);
        if (d !== null && d <= AUTO_MAX_KM && (!best || d < best.d - 1e-9)) best = { b: b, d: d };
      });
      if (best) {
        if (cur && cur.auto && sameShop(cur, best.b) && cur.lat === best.b.lat && cur.lng === best.b.lng) return;
        S.patch('sellers', s.id, { autoBranch: branchDoc(best.b, true) }, { keepStamp: true }); n++;
      } else if (cur && cur.auto) { S.patch('sellers', s.id, { autoBranch: null }, { keepStamp: true }); n++; }
    });
    return n;
  }

  function chainName(id) { return CHAIN_BY_ID[id] ? CHAIN_BY_ID[id].name : ''; }
  /** A shop's place in words, for the shop sheet and Settings › Shops: {kind 'branch'|'place'|null, name, auto, km, text}
      (km: straight line from home, null without a home or a place). Online shops: kind null, empty text. */
  function describe(s) {
    if (!s || s.type === 'online') return { kind: null, name: '', auto: false, km: null, text: '' };
    var T = trip(), p = T ? T.pointOf(s) : null, home = homeNow(), chain = chainOfSeller(s);
    if (!p) return { kind: null, name: '', auto: false, km: null, text: chain ? 'branch not chosen' : 'not placed on the map' };
    var km = home ? T.distanceKm(home, p) : null, branch = p.kind === 'branch';
    var name = branch ? String((chosenOf(s) || {}).name || chainName(chain) || s.name) : '';
    var parts = [branch ? name + (p.auto ? ' (nearest)' : '') : 'placed on the map'];
    if (km !== null) parts.push(U.round(km, 1).toFixed(1) + ' km from home');
    return { kind: branch ? 'branch' : 'place', name: name, auto: !!p.auto, km: km, text: parts.join(' · ') };
  }

  TS.branches = {
    CHAINS: CHAINS, RETAILER_SOURCES: RETAILER_SOURCES, DUP_M: DUP_M, RADIUS_M: RADIUS_M, AUTO_MAX_KM: AUTO_MAX_KM, MAX_FAVS: MAX_FAVS, OVERPASS_URL: OVERPASS_URL,
    GROCERY_TAGS: GROCERY_TAGS, LOCAL_TAGS: LOCAL_TAGS, genericChainSeller: genericChainSeller,
    coord: coord, chainOf: chainOf, chainOfSeller: chainOfSeller, chainName: chainName, typeOf: typeOf, overpassQuery: overpassQuery, parseOverpass: parseOverpass,
    normBranch: normBranch, dedupe: dedupe, sameShop: sameShop, areaKey: areaKey, describe: describe,
    list: list, refresh: refresh, checkedAt: checkedAt, online: online, home: homeNow, chainSeller: chainSeller,
    use: use, toggleFav: toggleFav, addLocalShop: addLocalShop, setHome: setHome, clearHome: clearHome, autoNearest: autoNearest,
    BUNDLE_URL: BUNDLE_URL, BUNDLE_FORMAT: BUNDLE_FORMAT, loadBundle: loadBundle, useBundle: useBundle, bundleInfo: bundleInfo, bundleElements: bundleElements,
    /** Tests: how the extract is read (a function returning a promise of its JSON), instead of nothing in Node. */
    _setBundleFetch: function (fn) { bundleFetch = typeof fn === 'function' ? fn : null; },
    _reset: function () { inflight = {}; lastOsmAt = 0; memo = { key: null, sellers: null, list: [] }; bundle = { state: 'none', promise: null, rows: null, date: '', n: 0, attribution: '' }; }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
