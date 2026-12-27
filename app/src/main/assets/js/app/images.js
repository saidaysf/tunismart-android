/* TuniSmart — product photographs: Open Food Facts lookup, household photos, offline cache.
   A match is never called exact unless a household member confirmed it. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, S = TS.store, DB = TS.db, UNITS = TS.units;
  var urlCache = {};
  var notHere = {}; // own photos found with no copy on this phone (forgotten as soon as a copy is stored)
  var FRESH = { produce: 1, meat: 1, fish: 1 };
  var STOP = { de: 1, du: 1, des: 1, la: 1, le: 1, les: 1, et: 1, and: 1, the: 1, of: 1, au: 1, aux: 1, en: 1, a: 1, vrac: 1, pcs: 1, pc: 1 };
  // Words that are never a brand on their own, even when a database lists them as one ("Bio", "Nature"…): a variant's
  // description ("Demi-écrémé", "Vierge", "Noir") and the words that say what the product is ("Huile", "Eau").
  var GENERIC = {};
  ('bio organic nature naturel naturelle natural original originale classic classique premium extra light lite maison home tunisie tunisia ' +
    'tunisien tunisienne mix pack lot promo family familial familiale mini maxi super plus fresh frais fraiche nouveau new sans avec marque generique store ' +
    'd l demi ecreme ecremee entier entiere vierge basmati noir noire blanc blanche complet complete uht sale salee sucre sucree doux douce fort forte ' +
    'piquant piquante moulu moulue rouge vert verte fume fumee allege allegee concentre double triple fin fine gros grosse pur pure ' +
    'whole skimmed semi skim dark white black virgin red green sweet salted spicy mild ground smoked ' +
    'huile eau lait thon olive tomate sel miel chocolat cafe vanille fraise citron menthe beurre creme fromage yaourt riz pate farine semoule ' +
    'javel savon jus oil water milk tuna coffee sugar salt honey butter cheese rice pasta flour soap juice')
    .split(' ').forEach(function (w) { GENERIC[U.key(w)] = 1; });

  function tokens(s) {
    return U.key(String(s || '').replace(/\([^)]*\)/g, ' ')).split(' ').filter(function (t) { return t && !STOP[t] && !/^\d+([.,]\d+)?$/.test(t) && UNITS.canon(t) === null; });
  }
  function queryFor(product) {
    // The preferred variant's words (e.g. "light", "fraise") help the search; its numbers stay out (they cost recall).
    var t = tokens((product.brand ? product.brand + ' ' : '') + product.name + ' ' + ((product.pref || {}).variant || ''));
    var seen = {};
    return t.filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; }).slice(0, 6).join(' ');
  }
  function parseQty(text) {
    var m = /(\d+(?:[.,]\d+)?)\s*(kg|g|l|cl|ml)\b/i.exec(String(text || ''));
    return m ? UNITS.toBase(m[1].replace(',', '.'), m[2]) : null;
  }

  /** Does `brand` appear as whole word(s) in a typed name — and not as the word that says what the product is?
      "harissa Sicam" names Sicam; "Eau de Javel" does not name a brand "Javel"; "yaourt bio" does not name "Bio".
      `known` = a brand the household already recorded (short names such as "LU" are allowed then). */
  function brandIn(text, brand, known) {
    var b = U.key(brand), t = ' ' + U.key(String(text || '').replace(/\([^)]*\)/g, ' ')) + ' ';
    if (!b || b.length < (known ? 2 : 3) || t.indexOf(' ' + b + ' ') === -1) return false;
    if (b.split(' ').every(function (w) { return GENERIC[w] || STOP[w] || /^\d/.test(w); })) return false;
    var rest = t.replace(' ' + b + ' ', ' ').trim();
    if (!rest) return false; // only the brand was typed: which of its products is meant is unknown
    var CAT = TS.catalog;
    return !CAT || CAT.classify(rest).category === CAT.classify(t).category;
  }
  /** The longest of `brands` (brands the household recorded) named in a typed product name, or ''. */
  function knownBrandIn(name, brands) {
    var best = '';
    (brands || []).forEach(function (b) { if (b && U.key(b).length > U.key(best).length && brandIn(name, b, true)) best = String(b).trim(); });
    return best;
  }
  /** Variant markers of a name: percentages (72 %, 0 %), fractions (1/2) and other numbers that are not a quantity
      ("90 g", "1 L", pack sizes in brackets). Null when there are none. */
  function variantMarks(s) {
    var out = { pct: {}, frac: {}, num: {} }, n = 0;
    function numKey(x) { return String(Number(String(x).replace(',', '.'))); }
    var str = String(s || '').replace(/\([^)]*\)/g, ' ');
    str = str.replace(/(\d+(?:[.,]\d+)?)\s*%/g, function (m, x) { out.pct[numKey(x)] = 1; n++; return ' '; });
    str = str.replace(/(\d+)\s*\/\s*(\d+)/g, function (m, a, b) { out.frac[Number(a) + '/' + Number(b)] = 1; n++; return ' '; });
    str = str.replace(/(\d+(?:[.,]\d+)?)\s*(kg|g|gr|mg|l|cl|ml|x|pcs?|pieces?|sachets?|capsules?|rouleaux|rolls?|lavages?|washes|doses?)\b/gi, ' ');
    str.replace(/\d+(?:[.,]\d+)?/g, function (x) { out.num[numKey(x)] = 1; n++; return ' '; });
    return n ? out : null;
  }
  /** True when the candidate names another variant than the product (72 % vs 85 %): same kind of marker, none in common.
      A candidate that simply does not mention the marker is not a conflict. */
  function variantConflict(product, candName) {
    var mine = variantMarks(product.name + ' ' + ((product.pref || {}).variant || '')), theirs = variantMarks(candName);
    if (!mine || !theirs) return false;
    return ['pct', 'frac', 'num'].some(function (k) {
      var a = Object.keys(mine[k]), b = theirs[k];
      return a.length && Object.keys(b).length && !a.some(function (x) { return b[x]; });
    });
  }

  /** 0..1 confidence that an Open Food Facts product is the household's product. */
  function score(c, product) {
    var want = tokens(product.name);
    var brandList = Array.isArray(c.brands) ? c.brands : String(c.brands || '').split(',');
    var have = tokens((c.product_name || '') + ' ' + brandList.join(' ').replace(/xx:/g, ''));
    var inter = want.filter(function (t) { return have.indexOf(t) !== -1; }).length;
    var s = want.length ? 0.6 * inter / want.length : 0;
    var brands = brandList.map(function (b) { return U.key(String(b).replace(/^xx:/, '')); });
    var brandMatched = false;
    if (product.brand) { brandMatched = brands.indexOf(U.key(product.brand)) !== -1; s += brandMatched ? 0.3 : -0.25; }
    else if (brands.some(function (b) { return b && brandIn(product.name, b, false); })) { brandMatched = true; s += 0.3; } // "harissa Sicam" vs brand Sicam
    var q = parseQty(c.quantity), pq = product.packQty && product.packUnit ? UNITS.toBase(product.packQty, product.packUnit) : null;
    if (q && pq && q.base === pq.base) s += Math.abs(q.qty - pq.qty) < 1e-6 ? 0.1 : -0.1;
    s = Math.max(0, Math.min(1, s));
    // Another variant (85 % instead of 72 %) is at best a possible match: never attached automatically.
    var conflict = variantConflict(product, c.product_name || '');
    if (conflict) s = Math.min(s, 0.79);
    var label = s >= 0.8 ? 'Likely match' : s >= 0.5 ? 'Possible match' : 'Weak match';
    return { score: s, label: conflict ? label + ' — another variant' : label, brandMatched: brandMatched, variantConflict: conflict };
  }
  /** What a completed automatic search looked for: a new name, brand, variant or pack size is worth a new search. */
  function signature(p) {
    return [U.key(p.name), U.key(p.brand), U.key((p.pref || {}).variant), U.num(p.packQty, ''), p.packUnit || '', p.category || ''].join('|');
  }
  // Backup files carry photos as data URLs (old WebViews: FileReader; Node tests: arrayBuffer).
  function blobToDataUrl(blob) {
    if (root.FileReader) {
      return new Promise(function (resolve, reject) {
        var r = new root.FileReader();
        r.onload = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error || new Error('Could not read a photo')); };
        r.readAsDataURL(blob);
      });
    }
    return blob.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf), bin = '';
      for (var i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return 'data:' + (blob.type || 'image/jpeg') + ';base64,' + root.btoa(bin);
    });
  }
  function dataUrlToBlob(url) {
    var s = String(url || ''), comma = s.indexOf(','), head = comma > 0 ? s.slice(0, comma) : '';
    if (head.indexOf('data:') !== 0 || head.indexOf(';base64') === -1) return null;
    var bin = root.atob(s.slice(comma + 1)), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: head.slice(5, head.indexOf(';')) || 'image/jpeg' });
  }
  /** Brand an own photo shows, when it is known at capture: this purchase's brand, else a firm preferred brand,
      else the only brand ever recorded for the product. Unknown stays '' (no warning is better than a wrong one). */
  function captureBrand(productId) {
    var p = S.get('products', productId);
    if (!p) return '';
    var it = S.all('listItems').filter(function (i) { return i.productId === productId && !i.done && i.brandOverride; })[0];
    if (it) return it.brandOverride;
    var pref = p.pref || {};
    if (pref.preferredBrand && (pref.mode === 'strict' || pref.mode === 'preferred')) return pref.preferredBrand;
    var known = {};
    S.all('prices').forEach(function (r) { if (r.productId === productId && r.brand) known[U.key(r.brand)] = r.brand; });
    if (p.brand && !known[U.key(p.brand)]) known[U.key(p.brand)] = p.brand;
    var keys = Object.keys(known);
    return keys.length === 1 ? known[keys[0]] : '';
  }
  var auto = {}, autoChain = Promise.resolve(); // automatic searches: per product (this phone only, not synced), one at a time

  function fetchJSON(url, ms) {
    var ctrl = root.AbortController ? new AbortController() : null;
    var t = ctrl ? setTimeout(function () { ctrl.abort(); }, ms || 12000) : null;
    return fetch(url, { signal: ctrl ? ctrl.signal : undefined }).then(function (r) {
      if (t) clearTimeout(t);
      if (!r.ok) { var err = new Error('HTTP ' + r.status); err.status = r.status; throw err; }
      return r.json();
    });
  }

  var IMG = {
    // Outside a page (Node tests) nothing goes to the network unless a test says so.
    online: function () { return root.navigator && root.document ? navigator.onLine !== false : false; },
    /** Candidate pictures from Open Food Facts, best first. Goes through the phone's shared Open Food Facts limiter
        (TS.catsearch, at most 8 searches a minute with the Add Items suggestions): opts.background (the automatic search)
        waits for its turn; the photo finder waits up to 10 s, then fails like a network error. */
    search: function (product, text, opts) {
      var q = text || queryFor(product);
      if (!q) return Promise.resolve([]);
      var url = 'https://search.openfoodfacts.org/search?q=' + encodeURIComponent(q) + '&page_size=16&fields=code,product_name,brands,quantity,image_front_url,image_front_small_url';
      var lim = TS.catsearch && TS.catsearch.limiter, bg = !!(opts && opts.background);
      var turn = lim ? lim.acquire(bg ? 'auto' : 'photo', bg ? null : 10000) : Promise.resolve();
      return turn.then(function () { return fetchJSON(url); }).then(function (d) {
        return (d.hits || []).filter(function (h) { return h.image_front_url; }).map(function (h) {
          return { code: h.code, name: h.product_name || '', brands: (h.brands || []).map(function (b) { return String(b).replace(/^xx:/, ''); }), quantity: h.quantity || '',
            image: h.image_front_url, thumb: h.image_front_small_url || h.image_front_url, match: score(h, product) };
        }).sort(function (a, b) { return b.match.score - a.match.score; }).slice(0, 9);
      });
    },
    lookupBarcode: function (code) {
      var clean = String(code || '').replace(/\D/g, '');
      if (clean.length < 8) return Promise.reject(new Error('Barcode too short'));
      return fetchJSON('https://world.openfoodfacts.org/api/v2/product/' + clean + '?fields=code,product_name,brands,quantity,image_front_url,image_front_small_url').catch(function (e) {
        if (e && e.status === 404) return null; // unknown barcode: Open Food Facts answers 404 ("product not found", status 0)
        throw e;
      }).then(function (d) {
        if (!d || Number(d.status) !== 1 || !d.product || !d.product.image_front_url) return null;
        var p = d.product;
        return { code: clean, name: p.product_name || '', brands: String(p.brands || '').split(',').map(function (b) { return b.trim(); }).filter(Boolean),
          quantity: p.quantity || '', image: p.image_front_url, thumb: p.image_front_small_url || p.image_front_url, match: { score: 1, label: 'Barcode match', barcode: true } };
      });
    },
    /** Scan a barcode from a photo when the WebView supports the BarcodeDetector API. */
    detectBarcode: function (file) {
      if (!('BarcodeDetector' in root)) return Promise.resolve(null);
      return root.createImageBitmap(file).then(function (bmp) {
        return new root.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] }).detect(bmp);
      }).then(function (codes) { return codes && codes[0] ? codes[0].rawValue : null; }).catch(function () { return null; });
    },
    /** Attach a remote picture: download it into the offline cache (falls back to the URL if the download fails).
        `auto` = attached by an automatic search: not a household edit, the product keeps its change time. */
    attachRemote: function (productId, cand, confirmed, auto) {
      var id = U.uid('img');
      return fetch(cand.image).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
        .then(function (blob) { return DB.putBlob(id, blob).then(function () { return true; }); })
        .catch(function () { return false; })
        .then(function (cached) {
          var doc = S.put('images', {
            id: id, productId: productId, source: 'openfoodfacts', url: cand.image, code: cand.code || '', offName: cand.name, offBrands: cand.brands || [],
            brand: (cand.brands || [])[0] || '',
            match: confirmed ? 'confirmed' : 'suggested', matchLabel: cand.match ? cand.match.label : '', score: cand.match ? cand.match.score : null,
            confirmedBy: confirmed ? S.memberId() : null, cached: cached, createdAt: Date.now()
          });
          IMG.setProductImage(productId, doc.id, auto);
          if (TS.sync) TS.sync.queueImageUpload(doc.id);
          return doc;
        });
    },
    /** Attach the household's own photo (downscaled JPEG, stored offline). */
    attachFile: function (productId, file) {
      return IMG.downscale(file, 1280, 0.82).then(function (blob) {
        var id = U.uid('img');
        return DB.putBlob(id, blob).then(function () {
          var doc = S.put('images', { id: id, productId: productId, source: 'photo', brand: captureBrand(productId), match: 'confirmed', confirmedBy: S.memberId(), cached: true, bytes: blob.size, createdAt: Date.now() });
          IMG.setProductImage(productId, id);
          if (TS.sync) TS.sync.queueImageUpload(id);
          return doc;
        });
      });
    },
    setProductImage: function (productId, imageId, auto) {
      var p = S.get('products', productId);
      // An automatic suggestion keeps the product's change time: a restored backup's or the other phone's real edits stay newer.
      if (p) S.patch('products', productId, { imageId: imageId }, auto ? { keepStamp: true } : undefined);
    },
    confirm: function (imageId) { return S.patch('images', imageId, { match: 'confirmed', confirmedBy: S.memberId() }); },
    removeFromProduct: function (productId) { S.patch('products', productId, { imageId: null }); },
    downscale: function (file, max, quality) {
      function draw(src, w, h) {
        var scale = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas');
        c.width = Math.round(w * scale); c.height = Math.round(h * scale);
        c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
        return new Promise(function (resolve) { c.toBlob(function (b) { resolve(b || file); }, 'image/jpeg', quality); });
      }
      if (root.createImageBitmap) {
        return root.createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) { return draw(bmp, bmp.width, bmp.height); })
          .catch(function () { return IMG.downscaleViaImg(file, draw); });
      }
      return IMG.downscaleViaImg(file, draw);
    },
    downscaleViaImg: function (file, draw) {
      return new Promise(function (resolve, reject) {
        var img = new Image(), u = URL.createObjectURL(file);
        img.onload = function () { URL.revokeObjectURL(u); resolve(draw(img, img.naturalWidth, img.naturalHeight)); };
        img.onerror = function () { URL.revokeObjectURL(u); reject(new Error('Could not read the photo')); };
        img.src = u;
      });
    },
    /** Displayable URL for an image doc: offline blob first, then shared storage, then the original URL. */
    url: function (imageId) {
      if (!imageId) return Promise.resolve(null);
      if (urlCache[imageId]) return Promise.resolve(urlCache[imageId]);
      var doc = S.get('images', imageId);
      return DB.getBlob(imageId).then(function (blob) {
        // (A look-up by the list may have made this picture's address meanwhile: one address per picture.)
        if (blob) { delete notHere[imageId]; return urlCache[imageId] || (urlCache[imageId] = URL.createObjectURL(blob)); }
        if (IMG.onlyHere(doc)) notHere[imageId] = true;
        if (doc && doc.remotePath && TS.sync && TS.sync.ready()) {
          return TS.sync.downloadImage(doc).then(function (b) {
            if (!b) return doc.url || null;
            return DB.putBlob(imageId, b).then(function () { delete notHere[imageId]; return (urlCache[imageId] = URL.createObjectURL(b)); });
          }).catch(function () { return doc.url || null; });
        }
        if (doc && doc.url) {
          // A picture chosen on the other phone: keep a copy here too so it shows offline next time.
          return fetch(doc.url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
            .then(function (b) { return DB.putBlob(imageId, b).then(function () { return (urlCache[imageId] = URL.createObjectURL(b)); }); })
            .catch(function () { return doc.url; });
        }
        return null;
      });
    },
    cachedUrl: function (imageId) { return urlCache[imageId] || null; },
    /** An own photo that is not in the current household's storage: only a phone's own photo store can hold it. */
    onlyHere: function (img) {
      var hid = TS.sync && TS.sync.householdId ? TS.sync.householdId() : null;
      return !!(img && img.source === 'photo' && !(hid && String(img.remotePath || '').indexOf(hid + '/') === 0));
    },
    /** The copy of a picture on this phone, without any download (null when there is none: remembered until one is stored). */
    localUrl: function (imageId) {
      if (!imageId) return Promise.resolve(null);
      if (urlCache[imageId]) return Promise.resolve(urlCache[imageId]);
      return DB.getBlob(imageId).then(function (blob) {
        if (!blob) { notHere[imageId] = true; return null; }
        delete notHere[imageId];
        return urlCache[imageId] || (urlCache[imageId] = URL.createObjectURL(blob));
      }, function () { return null; });
    },
    /** True once a picture was looked for on this phone and was not there. */
    notHere: function (imageId) { return !!notHere[imageId]; },
    /** What to say when a picture cannot be shown on this phone (the item's sheet offers Camera and Find). */
    unavailableText: function (img) {
      var notes = IMG.photoNotes(img, '');
      if (IMG.onlyHere(img)) return notes.length ? 'Photo ' + notes[0] : 'Photo not on this phone — take it again or use Find';
      return IMG.online() ? 'Photo could not be downloaded — try again later' : 'Photo not downloaded yet — it shows when you are online';
    },
    /** True when the product's picture cannot be shown on this phone and nobody else can have it: an own photo with
        no copy here and none in household storage, on a phone without live sharing (a partner's phone may hold it). */
    photoMissing: function (imageId) {
      if (!imageId) return Promise.resolve(true);
      var doc = S.get('images', imageId);
      if (!doc) return Promise.resolve(true);
      if (doc.source !== 'photo' || doc.remotePath || (TS.sync && TS.sync.configured())) return Promise.resolve(false);
      return DB.getBlob(imageId).then(function (b) { return !b; }, function () { return false; });
    },
    signature: signature,
    /** A packaged product with no picture whose current name/brand/variant has not been searched yet. */
    needsSearch: function (p) { return !!(p && !p.imageId && !FRESH[p.category] && p.autoImageSig !== signature(p)); },
    /** Quietly look for a picture of a packaged product this phone just added or changed. Only a strong,
        brand-matched hit of the same variant is attached, as "suggested". A completed search is recorded as the
        product's signature (synced, so the other phone does not search too); a failed one is retried later with a
        growing pause (kept on this phone only). Searches run one at a time. */
    autoSuggest: function (product) {
      var p = product && product.id ? S.get('products', product.id) : null;
      if (!p || FRESH[p.category] || !IMG.online()) return Promise.resolve(null);
      var sig = signature(p);
      if (p.autoImageSig === sig) return Promise.resolve(null);
      var st = auto[p.id] || (auto[p.id] = { failures: 0, next: 0, busy: null });
      if (st.busy) return st.busy;
      if (st.next > Date.now()) return Promise.resolve(null);
      function run() {
        var cur = S.get('products', p.id);
        if (!cur || signature(cur) !== sig) return null; // changed meanwhile: the change asks again
        var had = cur.imageId || null;
        return IMG.photoMissing(had).then(function (missing) {
          if (!missing) return null;
          return IMG.search(cur, null, { background: true }).then(function (list) {
            st.failures = 0;
            var best = list[0], now = S.get('products', p.id);
            var attach = best && best.match.score >= 0.85 && best.match.brandMatched && now && (now.imageId || null) === had;
            return (attach ? IMG.attachRemote(p.id, best, false, true) : Promise.resolve(null)).then(function (doc) {
              if (S.get('products', p.id)) S.patch('products', p.id, { autoImageSig: sig }, { keepStamp: true });
              return doc;
            });
          }, function () {
            st.failures++;
            st.next = Date.now() + Math.min(3600000, 60000 * Math.pow(2, st.failures - 1));
            return null;
          });
        });
      }
      var job = autoChain.then(run, run).then(function (r) { st.busy = null; return r; }, function () { st.busy = null; return null; });
      autoChain = job;
      st.busy = job;
      return job;
    },
    /** The household's own photos (and the custom banner and this phone's picture of the partner) as data URLs for a
        backup file, read one at a time and newest first, up to `maxBytes` of pictures. Open Food Facts pictures are not
        needed: their address is kept. */
    backupPhotos: function (maxBytes) {
      var used = {}, out = { photos: {}, count: 0, skipped: 0, bytes: 0 };
      S.all('products').forEach(function (p) { if (p.imageId) used[p.imageId] = 1; });
      var mm = S.household().members || {};
      Object.keys(mm).forEach(function (k) { if (mm[k] && mm[k].photoImageId) used[mm[k].photoImageId] = 1; });
      var ids = S.all('images').filter(function (d) { return d.source === 'photo' && used[d.id]; })
        .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); }).map(function (d) { return d.id; });
      var partner = S.meta('partnerPhoto', null); // the picture of the partner set on this phone (Sharing sheet)
      if (partner && typeof partner === 'string') ids.unshift(partner);
      if (S.meta('bannerImage', null)) ids.unshift('banner');
      return ids.reduce(function (pr, id) {
        return pr.then(function () {
          return DB.getBlob(id).then(function (blob) {
            if (!blob) return; // not on this phone (e.g. a partner's photo never opened here)
            if (out.bytes + (blob.size || 0) > maxBytes) { out.skipped++; return; }
            return blobToDataUrl(blob).then(function (u) { out.photos[id] = u; out.bytes += blob.size || 0; if (id !== 'banner') out.count++; });
          });
        }).catch(function () { out.skipped++; });
      }, Promise.resolve()).then(function () { return out; });
    },
    /** Put the photos of a backup back into this phone's photo store (pictures already here are left as they are).
        Resolves how many were restored. */
    restorePhotos: function (photos) {
      var n = 0;
      return Object.keys(photos || {}).reduce(function (pr, id) {
        return pr.then(function () {
          return (id === 'banner' ? Promise.resolve(null) : DB.getBlob(id)).then(function (have) {
            var blob = have ? null : dataUrlToBlob(photos[id]);
            if (!blob) return;
            if (urlCache[id]) { try { URL.revokeObjectURL(urlCache[id]); } catch (e) { /* ignore */ } delete urlCache[id]; }
            return DB.putBlob(id, blob).then(function () { delete notHere[id]; if (id !== 'banner') n++; });
          });
        });
      }, Promise.resolve()).then(function () { return n; });
    },
    /** Short notes for the product sheet about a picture: not on both phones yet (own photo still to upload), or it
        shows another brand than the one to buy. */
    photoNotes: function (img, plannedBrand) {
      var notes = [];
      if (!img) return notes;
      var hid = TS.sync && TS.sync.ready() ? TS.sync.householdId() : null;
      // An own photo of this account (or with no household to get one from) found missing here: only a new photo or Find helps.
      var mine = !img.confirmedBy || img.confirmedBy === S.memberId() || img.confirmedBy === 'me';
      if (img.id && notHere[img.id] && IMG.onlyHere(img) && (mine || !hid)) notes.push('not on this phone — take it again or use Find');
      else if (img.source === 'photo' && hid && String(img.remotePath || '').indexOf(hid + '/') !== 0) notes.push('not on both phones yet — it is sent when the phone that took it is online');
      var shows = img.brand || (img.offBrands && img.offBrands[0]) || '';
      if (shows && plannedBrand && U.key(shows) !== U.key(plannedBrand)) notes.push('the photo shows ' + shows + ' — buy ' + plannedBrand);
      return notes;
    },
    score: score, queryFor: queryFor, brandIn: brandIn, knownBrandIn: knownBrandIn, variantMarks: variantMarks
  };
  TS.images = IMG;
})(typeof globalThis !== 'undefined' ? globalThis : this);
