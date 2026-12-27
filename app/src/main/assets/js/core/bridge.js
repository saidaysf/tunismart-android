/* TuniSmart — asynchronous calls to the phone app; Java answers later with TS.bridge._done(id, meta, body). */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var pending = {}, seq = 0;
  // setTimeout fires at once past 2^31 - 1 ms and for Infinity: longer waits are capped at 10 minutes
  var MAX_WAIT_MS = 600000;
  // read at call time: tests swap the fake, core.js keeps its own load-time copy
  function native() { return root.TuniSmartNative || null; }
  /** start(N, id) calls one bridge method and returns its immediate answer ('queued' or a refusal code).
      Resolves { meta, body }, never rejects. A missing or bad timeoutMs waits 30 s (Java's longest deadline);
      a very long or infinite one waits 10 minutes. */
  function call(start, timeoutMs, cancel) {
    var N = native();
    if (!N) return Promise.resolve({ meta: { status: 0, error: 'unavailable' }, body: null });
    var id = 'b' + (++seq) + '_' + Date.now().toString(36);
    var wait = typeof timeoutMs === 'number' && timeoutMs > 0 ? Math.min(timeoutMs, MAX_WAIT_MS) : 30000;
    return new Promise(function (resolve) {
      var entry = pending[id] = { resolve: resolve, timer: null };
      entry.timer = setTimeout(function () {
        if (pending[id] !== entry) return;
        delete pending[id];
        if (cancel) { try { cancel(N, id); } catch (e) { /* ignore */ } }
        resolve({ meta: { status: 0, error: 'timeout' }, body: null });
      }, wait);
      var r;
      try { r = start(N, id); } catch (e) { r = 'bridge_error'; }
      if (r !== 'queued') {
        clearTimeout(entry.timer);
        if (pending[id] === entry) delete pending[id];
        resolve({ meta: { status: 0, error: String(r || 'refused') }, body: null });
      }
    });
  }
  function done(id, meta, body) {
    var entry = pending[id];
    if (!entry) return false;                 // timed out, cancelled, or from before a reload
    delete pending[id]; clearTimeout(entry.timer);
    entry.resolve({ meta: meta || {}, body: body === undefined ? null : body });
    return true;
  }
  TS.bridge = { call: call, _done: done, has: function (name) { var N = native(); return !!(N && N[name]); } };
  if (typeof module !== 'undefined' && module.exports) module.exports = TS.bridge;
})(typeof globalThis !== 'undefined' ? globalThis : this);
