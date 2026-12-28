// Bridge tests — TS.bridge (js/core/bridge.js), the asynchronous calls to the phone app, and UI.native.openMap
// (js/ui/core.js). Run with:  node --test tests/
// Self-contained: a fake phone bridge (globalThis.TuniSmartNative) answers like MainActivity.Bridge does; nothing
// leaves this process. Fake answers are delivered with microtasks or real timers, never left running.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
const JAVA = path.join(__dirname, '..', 'app', 'src', 'main', 'java', 'com', 'tunismart', 'shopper');

// Every timer the bridge starts is tracked, so a test can check that none is left running.
const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
const live = new Set(), delays = [];
globalThis.setTimeout = function (fn, ms) {
  const t = realSetTimeout(function () { live.delete(t); fn(); }, ms);
  live.add(t); delays.push(ms);
  return t;
};
globalThis.clearTimeout = function (t) { live.delete(t); return realClearTimeout(t); };
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));

require(path.join(JS, 'core', 'util.js'));
const exported = require(path.join(JS, 'core', 'bridge.js'));
const TS = globalThis.TS;
const B = TS.bridge;

/** A phone bridge whose fetchText answers with answer(id, url, opts); every call is recorded. */
function phone(answer) {
  const calls = { fetch: [], cancel: [] };
  const N = {
    fetchText(id, url, opts) { calls.fetch.push({ id, url, opts }); return answer ? answer(id, url, opts) : 'queued'; },
    cancelFetch(id) { calls.cancel.push(id); },
    netPolicy() { return '{"v":1,"hosts":{"mg.tn":{"group":"mg","minIntervalMs":3000}},"post":[],"blockedUntil":{}}'; }
  };
  return { N, calls };
}
const fetchVia = (url) => (N, id) => N.fetchText(id, url, JSON.stringify({ accept: 'json' }));
const cancelVia = (N, id) => { if (N.cancelFetch) N.cancelFetch(id); };
function offPhone() { delete globalThis.TuniSmartNative; }

// The refusal codes MainActivity.Bridge.fetchText and NativeFetcher.submit answer at once (platform.md 1.3).
const REFUSALS = ['not_app_page', 'bad_id', 'bad_url', 'bad_options', 'https_only', 'bad_port', 'blocked_host', 'method',
  'post_rule', 'bad_header', 'busy', 'rate_limited', 'shut_down', 'error'];

test('BR1: the module loads in Node and in the page: TS.bridge with call, _done and has, also as module.exports', () => {
  assert.equal(exported, B);
  assert.equal(typeof B.call, 'function');
  assert.equal(typeof B._done, 'function');
  assert.equal(typeof B.has, 'function');
});

test('BR2: a queued request resolves with the meta and the body Java sends later, once', async () => {
  const { N, calls } = phone((id, url) => {
    Promise.resolve().then(() => B._done(id, { status: 200, url, headers: { 'content-type': 'application/json' } }, '{"a":1}'));
    return 'queued';
  });
  globalThis.TuniSmartNative = N;
  try {
    const r = await B.call(fetchVia('https://mg.tn/x'), 1000, cancelVia);
    assert.deepEqual(r, { meta: { status: 200, url: 'https://mg.tn/x', headers: { 'content-type': 'application/json' } }, body: '{"a":1}' });
    assert.equal(calls.fetch.length, 1);
    assert.deepEqual(JSON.parse(calls.fetch[0].opts), { accept: 'json' });
    assert.match(calls.fetch[0].id, /^[A-Za-z0-9_-]{1,40}$/, 'the id passes NativeFetcher.validId, so Java can put it in a script');
    assert.deepEqual(calls.cancel, [], 'an answered request is not cancelled');
    assert.equal(B._done(calls.fetch[0].id, { status: 200 }, 'again'), false, 'a second answer for the same id is ignored');
    assert.equal(live.size, 0, 'no timer left running');
  } finally { offPhone(); }
});

test('BR3: an answer given while the bridge method is still running (before it returns "queued") is kept', async () => {
  const { N } = phone((id) => { B._done(id, { status: 304 }, null); return 'queued'; });
  globalThis.TuniSmartNative = N;
  try {
    const r = await B.call(fetchVia('https://mg.tn/themes/warehouse/assets/js/mgall.json'), 1000, cancelVia);
    assert.deepEqual(r, { meta: { status: 304 }, body: null });
    assert.equal(live.size, 0);
  } finally { offPhone(); }
});

test('BR4: every refusal code resolves at once with that code, status 0, no body, nothing cancelled or left waiting', async () => {
  for (const code of REFUSALS) {
    const { N, calls } = phone(() => code);
    globalThis.TuniSmartNative = N;
    try {
      const t0 = Date.now();
      const r = await B.call(fetchVia('https://mg.tn/'), 60000, cancelVia);
      assert.deepEqual(r, { meta: { status: 0, error: code }, body: null }, code);
      assert.ok(Date.now() - t0 < 1000, code + ' resolved at once, not after the 60 s timeout');
      assert.equal(live.size, 0, code + ': its timer was cleared');
      assert.deepEqual(calls.cancel, [], code + ': a refused request is not cancelled');
      assert.equal(B._done(calls.fetch[0].id, { status: 200 }, 'late'), false, code + ': a late answer is ignored');
    } finally { offPhone(); }
  }
});

test('BR5: the refusal codes the tests know are the ones the Java code answers', () => {
  const java = fs.readFileSync(path.join(JAVA, 'NativeFetcher.java'), 'utf8') + fs.readFileSync(path.join(JAVA, 'MainActivity.java'), 'utf8');
  for (const code of REFUSALS) assert.ok(java.indexOf('return "' + code + '"') !== -1, 'Java answers ' + code);
  const answered = new Set((java.match(/return "([a-z_]+)";/g) || []).map((s) => s.slice(8, -2)));
  const known = new Set(REFUSALS.concat(['queued']));
  // Answers of the other helpers (acceptHeader, refusal used for redirects…) are not bridge answers: list only those.
  const others = new Set(['json', 'html', 'text']);
  for (const a of answered) if (!others.has(a)) assert.ok(known.has(a), 'a bridge answer the JS side should know: ' + a);
});

test('BR6: an empty or missing answer (older APK, odd bridge) counts as refused, never as queued', async () => {
  for (const answer of [undefined, null, '', 0, false]) {
    const { N } = phone(() => answer);
    globalThis.TuniSmartNative = N;
    try {
      const r = await B.call(fetchVia('https://mg.tn/'), 60000, cancelVia);
      assert.deepEqual(r, { meta: { status: 0, error: 'refused' }, body: null }, String(answer));
      assert.equal(live.size, 0);
    } finally { offPhone(); }
  }
});

test('BR7: a bridge method that throws ("Java exception was raised during method invocation") resolves bridge_error', async () => {
  const { N, calls } = phone(() => { throw new Error('Java exception was raised during method invocation'); });
  globalThis.TuniSmartNative = N;
  try {
    const r = await B.call(fetchVia('https://mg.tn/'), 60000, cancelVia);
    assert.deepEqual(r, { meta: { status: 0, error: 'bridge_error' }, body: null });
    assert.equal(calls.fetch.length, 1);
    assert.equal(live.size, 0);
    // A start function that cannot even reach the bridge (method missing on an older APK) gives the same answer.
    const r2 = await B.call((Nn, id) => Nn.recognizeText(id, 'x'), 60000);
    assert.deepEqual(r2, { meta: { status: 0, error: 'bridge_error' }, body: null });
  } finally { offPhone(); }
});

test('BR8: without the phone app (browser preview, Node) every call resolves "unavailable" without calling anything', async () => {
  offPhone();
  let started = 0;
  const r = await B.call(function () { started++; return 'queued'; }, 60000, cancelVia);
  assert.deepEqual(r, { meta: { status: 0, error: 'unavailable' }, body: null });
  assert.equal(started, 0);
  assert.equal(live.size, 0);
});

test('BR9: a request Java never answers times out, is cancelled with the same bridge and id, and a late answer is ignored', async () => {
  const { N, calls } = phone(() => 'queued');
  globalThis.TuniSmartNative = N;
  try {
    let cancelledWith = null;
    const t0 = Date.now();
    const r = await B.call(fetchVia('https://view.publitas.com/x/data.json'), 30, function (Nn, id) { cancelledWith = [Nn, id]; Nn.cancelFetch(id); });
    assert.deepEqual(r, { meta: { status: 0, error: 'timeout' }, body: null });
    assert.ok(Date.now() - t0 >= 25, 'waited for the timeout');
    assert.equal(cancelledWith[0], N);
    assert.equal(cancelledWith[1], calls.fetch[0].id);
    assert.deepEqual(calls.cancel, [calls.fetch[0].id]);
    assert.equal(B._done(calls.fetch[0].id, { status: 200 }, 'too late'), false, 'the answer after the timeout is dropped');
    assert.equal(live.size, 0);
  } finally { offPhone(); }
});

test('BR10: a timeout still resolves when cancel throws or when no cancel is given', async () => {
  const { N } = phone(() => 'queued');
  globalThis.TuniSmartNative = N;
  try {
    const r1 = await B.call(fetchVia('https://mg.tn/'), 20, function () { throw new Error('bridge gone'); });
    assert.deepEqual(r1, { meta: { status: 0, error: 'timeout' }, body: null });
    const r2 = await B.call(fetchVia('https://mg.tn/'), 20);
    assert.deepEqual(r2, { meta: { status: 0, error: 'timeout' }, body: null });
    assert.equal(live.size, 0);
  } finally { offPhone(); }
});

test('BR11: a missing or bad timeout waits 30 s (the longest Java deadline) instead of timing out at once', async () => {
  for (const bad of [undefined, NaN, 0, -5, '5000']) {
    const { N, calls } = phone(() => 'queued');
    globalThis.TuniSmartNative = N;
    try {
      delays.length = 0;
      const p = B.call(fetchVia('https://mg.tn/'), bad, cancelVia);
      assert.equal(delays[delays.length - 1], 30000, String(bad));
      await sleep(5);
      assert.equal(B._done(calls.fetch[0].id, { status: 200 }, 'ok'), true, String(bad) + ': still waiting for the answer');
      assert.deepEqual(await p, { meta: { status: 200 }, body: 'ok' });
      assert.equal(live.size, 0);
    } finally { offPhone(); }
  }
});

test('BR15: a very long or infinite timeout waits 10 minutes; it never fires at once (setTimeout overflow) nor cancels', async () => {
  for (const big of [Infinity, 1e10, 2147483648, 600001]) {
    const { N, calls } = phone(() => 'queued');
    globalThis.TuniSmartNative = N;
    try {
      delays.length = 0;
      const p = B.call(fetchVia('https://mg.tn/'), big, cancelVia);
      assert.equal(delays[delays.length - 1], 600000, String(big));
      await sleep(5);
      assert.deepEqual(calls.cancel, [], String(big) + ': not cancelled at once');
      assert.equal(B._done(calls.fetch[0].id, { status: 200 }, 'ok'), true, String(big) + ': still waiting for the answer');
      assert.deepEqual(await p, { meta: { status: 200 }, body: 'ok' });
      assert.equal(live.size, 0);
    } finally { offPhone(); }
  }
  // A normal wait is kept as it is.
  const { N, calls } = phone(() => 'queued');
  globalThis.TuniSmartNative = N;
  try {
    delays.length = 0;
    const p = B.call(fetchVia('https://mg.tn/'), 35000, cancelVia);
    assert.equal(delays[delays.length - 1], 35000);
    B._done(calls.fetch[0].id, { status: 200 }, 'ok');
    await p;
  } finally { offPhone(); }
});

test('BR12: answers arriving out of order go to the right request; ids are never reused', async () => {
  const { N, calls } = phone(() => 'queued');
  globalThis.TuniSmartNative = N;
  try {
    const p1 = B.call(fetchVia('https://mg.tn/a'), 1000, cancelVia);
    const p2 = B.call(fetchVia('https://mg.tn/b'), 1000, cancelVia);
    const [a, b] = calls.fetch.map((c) => c.id);
    assert.notEqual(a, b);
    realSetTimeout(() => B._done(b, { status: 200, url: 'https://mg.tn/b' }, 'B'), 5);
    realSetTimeout(() => B._done(a, { status: 404, url: 'https://mg.tn/a' }, ''), 10);
    assert.deepEqual(await p2, { meta: { status: 200, url: 'https://mg.tn/b' }, body: 'B' });
    assert.deepEqual(await p1, { meta: { status: 404, url: 'https://mg.tn/a' }, body: '' });
    const ids = new Set();
    for (let i = 0; i < 50; i++) { B.call((Nn, id) => { ids.add(id); return 'busy'; }, 1000); }
    assert.equal(ids.size, 50);
    assert.equal(live.size, 0);
  } finally { offPhone(); }
});

test('BR13: _done fills in a missing meta or body, and ignores ids it does not know (e.g. from before a reload)', async () => {
  const { N, calls } = phone(() => 'queued');
  globalThis.TuniSmartNative = N;
  try {
    const p = B.call(fetchVia('https://mg.tn/'), 1000, cancelVia);
    assert.equal(B._done('b999_old', { status: 200 }, 'x'), false);
    assert.equal(B._done(calls.fetch[0].id, null), true);
    assert.deepEqual(await p, { meta: {}, body: null });
    assert.equal(B._done(undefined), false);
  } finally { offPhone(); }
});

test('BR14: has() and call() read TuniSmartNative when they run, not when the file loaded', async () => {
  offPhone();
  assert.equal(B.has('fetchText'), false);
  const first = phone(() => 'busy'), second = phone(() => 'queued');
  globalThis.TuniSmartNative = first.N;
  assert.equal(B.has('fetchText'), true);
  assert.equal(B.has('netPolicy'), true);
  assert.equal(B.has('recognizeText'), false, 'this fake phone has no recognizeText, like an APK from before version 2.1');
  assert.deepEqual(await B.call(fetchVia('https://mg.tn/'), 1000), { meta: { status: 0, error: 'busy' }, body: null });
  globalThis.TuniSmartNative = second.N;
  const p = B.call(fetchVia('https://mg.tn/'), 1000);
  assert.equal(first.calls.fetch.length, 1);
  assert.equal(second.calls.fetch.length, 1, 'the second bridge got the call');
  B._done(second.calls.fetch[0].id, { status: 200 }, 'two');
  assert.deepEqual(await p, { meta: { status: 200 }, body: 'two' });
  globalThis.TuniSmartNative = { setTheme() {} };          // an older APK
  assert.equal(B.has('fetchText'), false);
  offPhone();
  assert.equal(B.has('fetchText'), false);
});

// ---------- UI.native.openMap (js/ui/core.js) ----------
let opened = [];
/** Loads ui/core.js on a minimal fake page with the given phone bridge (core.js reads TuniSmartNative when it loads). */
function coreWith(native) {
  const el = (id) => ({ id, style: {}, dataset: {}, attrs: {}, textContent: '', innerHTML: '', value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, removeEventListener() {},
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, removeAttribute(k) { delete this.attrs[k]; },
    appendChild() {}, removeChild() {}, querySelectorAll() { return []; }, querySelector() { return null; }, contains() { return false; },
    focus() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; } });
  const byId = {};
  globalThis.document = { addEventListener() {}, getElementById: (id) => byId[id] || (byId[id] = el(id)), querySelector: () => el('q'),
    querySelectorAll: () => [], createElement: (t) => el('new-' + t), documentElement: el('html'), body: el('body'), readyState: 'complete' };
  if (native) globalThis.TuniSmartNative = native; else delete globalThis.TuniSmartNative;
  globalThis.open = function (url, target, features) { opened.push([url, target, features]); };
  const file = path.join(JS, 'ui', 'core.js');
  delete require.cache[require.resolve(file)];
  require(file);
  return TS.ui.native;
}
function offCore() { delete globalThis.document; delete globalThis.TuniSmartNative; delete globalThis.open; opened = []; }
const OSM = (a, b) => 'https://www.openstreetmap.org/?mlat=' + a + '&mlon=' + b + '#map=17/' + a + '/' + b;

test('MAP1: in the app, openMap hands the point and label to the phone and returns true (nothing else opens)', () => {
  const got = [], ext = [];
  const UIN = coreWith({ openMap(lat, lng, label) { got.push([lat, lng, label]); return true; }, openExternal(u) { ext.push(u); } });
  try {
    assert.equal(UIN.openMap(36.8065, 10.1815, 'Carrefour La Marsa'), true);
    assert.equal(UIN.openMap('36.85', '10.32'), true, 'numeric text is accepted');
    assert.deepEqual(got, [[36.8065, 10.1815, 'Carrefour La Marsa'], [36.85, 10.32, '']]);
    assert.equal(typeof got[1][0], 'number', 'Java receives doubles');
    assert.deepEqual(ext, []);
    assert.deepEqual(opened, []);
  } finally { offCore(); }
});

test('MAP2: when the phone app does not handle it (refused, throws, older APK) the OpenStreetMap page opens through openExternal', () => {
  for (const native of [
    { openMap() { return false; } },
    { openMap() { throw new Error('Java exception was raised during method invocation'); } },
    {}
  ]) {
    const ext = [];
    native.openExternal = (u) => ext.push(u);
    const UIN = coreWith(native);
    try {
      assert.equal(UIN.openMap(36.8065, 10.1815, 'Aziza'), false);
      assert.deepEqual(ext, [OSM('36.806500', '10.181500')]);
      assert.deepEqual(opened, []);
    } finally { offCore(); }
  }
});

test('MAP3: in the browser preview openMap opens the OpenStreetMap page in a new tab and returns false', () => {
  const UIN = coreWith(null);
  try {
    assert.equal(UIN.openMap(-33.9, 18.4), false);
    assert.deepEqual(opened, [[OSM('-33.900000', '18.400000'), '_blank', 'noopener']]);
  } finally { offCore(); }
});

test('MAP5: "Open settings" (location refused for good) exists only in an APK that has it, and says whether it opened', () => {
  let opens = 0;
  let UIN = coreWith({ openAppSettings() { opens++; } });
  try {
    assert.equal(UIN.canOpenAppSettings(), true);
    assert.equal(UIN.openAppSettings(), true);
    assert.equal(opens, 1);
  } finally { offCore(); }
  for (const native of [null, { openMap() { return true; } }, { openAppSettings() { throw new Error('Java exception was raised during method invocation'); } }]) {
    UIN = coreWith(native);
    try {
      if (!native || !native.openAppSettings) assert.equal(UIN.canOpenAppSettings(), false, 'browser preview or older APK: no button');
      assert.equal(UIN.openAppSettings(), false);
    } finally { offCore(); }
  }
});

test('MAP4: coordinates that are not valid open nothing and never reach the phone', () => {
  let calls = 0;
  const ext = [];
  const UIN = coreWith({ openMap() { calls++; return true; }, openExternal(u) { ext.push(u); } });
  try {
    for (const [lat, lng] of [[NaN, 10], [91, 10], [36, 181], [-90.5, 0], [null, null], [undefined, 10], ['', '10'], ['abc', 10], [{}, 10]]) {
      assert.equal(UIN.openMap(lat, lng, 'x'), false, lat + ',' + lng);
    }
    assert.equal(calls, 0);
    assert.deepEqual(ext, []);
    assert.deepEqual(opened, []);
    assert.equal(UIN.openMap(0, 0, 'Null Island'), true, '0,0 is still a valid point');
  } finally { offCore(); }
});
