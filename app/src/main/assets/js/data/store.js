/* TuniSmart — local-first document store.
   Every change is applied in memory, written to IndexedDB (batched) and, when live sharing is configured,
   queued for synchronisation with field-level change tracking. Deletes are tombstones so they can sync. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, DB = TS.db;

  var SYNCED = ['household', 'products', 'sellers', 'prices', 'lists', 'listItems', 'inventory', 'purchases', 'events', 'recipes', 'images'];
  var ALL = SYNCED.concat(['meta']);
  var state = {}, arrays = {}, pending = {}, timer = null, listeners = [], emitScheduled = false, changedSet = {}, emitSaveError = false;
  var failStreak = 0, loadError = null;
  // One batch on its way at a time: with two, a failed older copy was put back over a newer one the other batch had
  // already taken, and written after it. `generation` changes on reset(): a batch of erased data is never put back.
  var writing = null, writeAgain = false, generation = 0;
  ALL.forEach(function (c) { state[c] = {}; });

  function scheduleWrite(ms) {
    if (timer) return;
    timer = setTimeout(flush, ms || 60);
  }
  /** Write what is queued. Asked while a batch is on its way, the next batch follows it, and the promise returned
      covers both: once it resolves, everything queued before the call has been written (or kept for a retry). */
  function flush() {
    timer = null;
    if (writing) { writeAgain = true; return writing; }
    var rows = Object.keys(pending).map(function (k) { return pending[k]; }), gen = generation;
    pending = {};
    writing = DB.writeBatch(rows).then(function () {
      if (failStreak) { failStreak = 0; Store.lastError = null; emit({ collections: { meta: true } }); }
      return false;
    }, function (e) {
      if (root.console) console.warn('TuniSmart: save failed', e);
      if (gen !== generation) return false; // the store was reset meanwhile (Restore › Replace, Erase): these rows are gone on purpose
      Store.lastError = e;
      // Keep the rows (a newer copy queued meanwhile wins — no other batch can hold one) and try again later,
      // backing off: a full disk keeps failing.
      rows.forEach(function (r) { var k = r.c + ':' + r.id; if (!pending[k]) pending[k] = r; });
      failStreak++;
      emit({ saveError: failStreak === 1, collections: { meta: true } }); // one toast per problem; the share row keeps the warning
      scheduleWrite(Math.min(60000, 2000 * Math.pow(2, failStreak - 1)));
      return true;
    }).then(function (retryLater) {
      writing = null;
      var again = writeAgain;
      writeAgain = false;
      // After a failure the timed retry writes everything queued; otherwise the batch asked for meanwhile goes now.
      if (again && !retryLater) { if (timer) { clearTimeout(timer); timer = null; } return flush(); }
    });
    return writing;
  }
  function emit(info) {
    Object.assign(changedSet, info && info.collections ? info.collections : {});
    if (info && info.saveError) emitSaveError = true;
    if (emitScheduled) return;
    emitScheduled = true;
    Promise.resolve().then(function () {
      emitScheduled = false;
      var cs = changedSet, se = emitSaveError; changedSet = {}; emitSaveError = false;
      listeners.slice().forEach(function (fn) { try { fn({ collections: cs, saveError: se }); } catch (e) { if (root.console) console.error(e); } });
    });
  }
  function touch(c) { arrays[c] = null; var o = {}; o[c] = true; emit({ collections: o }); }

  function diff(prev, next) {
    var out = {};
    Object.keys(next).forEach(function (k) {
      if (k === 'updatedAt' || k === 'updatedBy' || k === '_rev') return;
      if (!prev || JSON.stringify(prev[k]) !== JSON.stringify(next[k])) out[k] = next[k];
    });
    return out;
  }

  var Store = {
    SYNCED: SYNCED,
    hooks: { onLocalChange: null },
    init: function () {
      loadError = null;
      return DB.open().then(function () { return DB.loadAll(); }).then(function (rows) {
        (rows || []).forEach(function (r) { if (state[r.c]) state[r.c][r.id] = r.doc; });
        ALL.forEach(function (c) { arrays[c] = null; });
        DB.persist();
      }, function (e) { loadError = e || new Error('Could not read the saved data'); throw loadError; });
    },
    /** Why changes may not be kept on this phone, or null when storage works: saved data could not be read,
        IndexedDB is unavailable (temporary fallback store), or the last saves keep failing (e.g. storage full). */
    storageProblem: function () {
      var mode = DB.mode ? DB.mode() : 'indexeddb';
      if (loadError) return { kind: 'load', reload: true, text: 'Could not read the data saved on this phone. Nothing was changed — try again.' };
      if (mode === 'memory') return { kind: 'memory', reload: true, text: 'This phone’s storage could not be opened — changes made now are lost when the app closes.' };
      if (mode !== 'indexeddb') return { kind: 'fallback', reload: true, text: 'This phone’s storage could not be opened — a temporary copy is used and changes may not be kept.' };
      if (failStreak) return { kind: 'save', reload: false, text: 'Could not save the latest changes (storage may be full) — still trying.' };
      return null;
    },
    isEmpty: function () { return !Object.keys(state.household).length; },
    get: function (c, id) { var d = state[c] && state[c][id]; return d && !d.deleted ? d : null; },
    raw: function (c, id) { return state[c] && state[c][id] || null; },
    all: function (c) {
      if (!arrays[c]) arrays[c] = U.values(state[c]).filter(function (d) { return d && !d.deleted; });
      return arrays[c];
    },
    /** Insert or replace a document. opts.remote = applied from sync (not queued again).
        opts.keepStamp = a restored backup: keep the document's own change time (newer-wins stays right), still queued for sync. */
    put: function (c, doc, opts) {
      opts = opts || {};
      if (!doc.id) doc.id = U.uid(c.slice(0, 3));
      var prev = state[c][doc.id] || null;
      if (!opts.remote) {
        if (!opts.keepStamp || !doc.updatedAt) { doc.updatedAt = Date.now(); doc.updatedBy = Store.memberId(); }
        if (prev && prev._rev && !doc._rev) doc._rev = prev._rev;
      }
      state[c][doc.id] = doc;
      pending[c + ':' + doc.id] = { c: c, id: doc.id, doc: doc };
      scheduleWrite();
      touch(c);
      if (!opts.remote && SYNCED.indexOf(c) !== -1 && Store.hooks.onLocalChange) Store.hooks.onLocalChange(c, doc, diff(prev, doc), prev);
      return doc;
    },
    patch: function (c, id, fields, opts) {
      var cur = state[c][id];
      if (!cur) return null;
      return Store.put(c, Object.assign({}, cur, fields), opts);
    },
    remove: function (c, id) { return Store.patch(c, id, { deleted: true }); },
    putMany: function (c, docs, opts) { docs.forEach(function (d) { Store.put(c, d, opts); }); },
    meta: function (key, fallback) { var d = state.meta[key]; return d ? d.value : fallback; },
    setMeta: function (key, value) { state.meta[key] = { id: key, value: value }; pending['meta:' + key] = { c: 'meta', id: key, doc: state.meta[key] }; scheduleWrite(); touch('meta'); },
    household: function () { return Store.get('household', 'main') || {}; },
    memberId: function () { var p = state.meta.profile; return p && p.value && p.value.memberId || 'me'; },
    profile: function () { return Store.meta('profile', { memberId: 'me', name: 'Me' }); },
    /** Plain snapshot for the engine (arrays are cached until their collection changes). */
    snapshot: function () {
      return {
        household: Store.household(), products: Store.all('products'), sellers: Store.all('sellers'), prices: Store.all('prices'),
        lists: Store.all('lists'), listItems: Store.all('listItems'), inventory: Store.all('inventory'), purchases: Store.all('purchases'),
        events: Store.all('events'), recipes: Store.all('recipes'), images: Store.all('images'),
        snapshots: (Store.household().stockSnapshots) || {}
      };
    },
    /** Everything including tombstones (for backups and initial sync uploads). */
    dump: function (includeMeta) {
      var out = {};
      (includeMeta ? ALL : SYNCED).forEach(function (c) { out[c] = U.values(state[c]); });
      return out;
    },
    on: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; },
    flush: function () { if (timer) { clearTimeout(timer); } return flush(); },
    reset: function () {
      ALL.forEach(function (c) { state[c] = {}; arrays[c] = null; });
      pending = {}; failStreak = 0; loadError = null; generation++;
      if (timer) { clearTimeout(timer); timer = null; }
      return DB.clearAll().then(function () { emit({ collections: { all: true } }); });
    }
  };

  if (root.document) {
    root.document.addEventListener('visibilitychange', function () { if (root.document.visibilityState === 'hidden') Store.flush(); });
    root.addEventListener('pagehide', function () { Store.flush(); });
  }
  TS.store = Store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
