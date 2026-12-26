/* TuniSmart — persistent local database. IndexedDB (documents + image blobs) with a localStorage fallback. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var DB_NAME = 'tunismart', DB_VERSION = 1, LS_KEY = 'tunismart_v3_docs';
  var idb = null, mode = 'none', memoryBlobs = {};

  function req2p(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function openIDB() {
    return new Promise(function (resolve, reject) {
      if (!root.indexedDB) return reject(new Error('IndexedDB unavailable'));
      var r = root.indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'k' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
      r.onblocked = function () { reject(new Error('IndexedDB blocked')); };
    });
  }

  var DB = {
    mode: function () { return mode; },
    open: function () {
      return openIDB().then(function (db) { idb = db; mode = 'indexeddb'; })
        .catch(function () {
          try { root.localStorage.setItem('__ts_probe', '1'); root.localStorage.removeItem('__ts_probe'); mode = 'localstorage'; }
          catch (e) { mode = 'memory'; }
        });
    },
    /** All documents as [{ c, id, doc }]. */
    loadAll: function () {
      if (mode === 'indexeddb') {
        var tx = idb.transaction('docs', 'readonly');
        return req2p(tx.objectStore('docs').getAll());
      }
      if (mode === 'localstorage') {
        try { var o = JSON.parse(root.localStorage.getItem(LS_KEY) || '{}'); return Promise.resolve(Object.keys(o).map(function (k) { return o[k]; })); }
        catch (e) { return Promise.resolve([]); }
      }
      return Promise.resolve([]);
    },
    /** Write a batch: [{ c, id, doc }] — doc null deletes the row. */
    writeBatch: function (rows) {
      if (!rows.length) return Promise.resolve();
      if (mode === 'indexeddb') {
        return new Promise(function (resolve, reject) {
          var tx = idb.transaction('docs', 'readwrite');
          var st = tx.objectStore('docs');
          rows.forEach(function (r) {
            var k = r.c + ':' + r.id;
            if (r.doc === null) st.delete(k); else st.put({ k: k, c: r.c, id: r.id, doc: r.doc });
          });
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
          tx.onabort = function () { reject(tx.error || new Error('aborted')); };
        });
      }
      if (mode === 'localstorage') {
        try {
          var o = JSON.parse(root.localStorage.getItem(LS_KEY) || '{}');
          rows.forEach(function (r) { var k = r.c + ':' + r.id; if (r.doc === null) delete o[k]; else o[k] = { k: k, c: r.c, id: r.id, doc: r.doc }; });
          root.localStorage.setItem(LS_KEY, JSON.stringify(o));
        } catch (e) { return Promise.reject(e); }
      }
      return Promise.resolve();
    },
    putBlob: function (id, blob) {
      if (mode === 'indexeddb') {
        return new Promise(function (resolve, reject) {
          var tx = idb.transaction('blobs', 'readwrite');
          tx.objectStore('blobs').put(blob, id);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      }
      memoryBlobs[id] = blob;
      return Promise.resolve();
    },
    getBlob: function (id) {
      if (mode === 'indexeddb') return req2p(idb.transaction('blobs', 'readonly').objectStore('blobs').get(id)).then(function (b) { return b || null; });
      return Promise.resolve(memoryBlobs[id] || null);
    },
    deleteBlob: function (id) {
      if (mode === 'indexeddb') return req2p(idb.transaction('blobs', 'readwrite').objectStore('blobs').delete(id));
      delete memoryBlobs[id];
      return Promise.resolve();
    },
    clearAll: function () {
      if (mode === 'indexeddb') {
        return new Promise(function (resolve, reject) {
          var tx = idb.transaction(['docs', 'blobs'], 'readwrite');
          tx.objectStore('docs').clear(); tx.objectStore('blobs').clear();
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      }
      try { root.localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
      memoryBlobs = {};
      return Promise.resolve();
    },
    /** Ask the browser not to evict our data under storage pressure. */
    persist: function () {
      try { if (root.navigator && navigator.storage && navigator.storage.persist) return navigator.storage.persist(); } catch (e) { /* ignore */ }
      return Promise.resolve(false);
    }
  };
  TS.db = DB;
})(typeof globalThis !== 'undefined' ? globalThis : this);
