// Network requests of the price feeds (TS.net, platform.md §1.7): the phone app's native reader through TS.bridge, the
// fetch() path, one pace per retailer, back-off, size caps, timeouts, offline. Run with:  node --test tests/
// Self-contained: a fake phone app (TuniSmartNative, platform.md §1.11) and a fake fetch(); nothing leaves the process.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const TS = require('./load-engine.js');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
const fixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'feeds', f), 'utf8');

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function () { const t = realSetTimeout.apply(globalThis, arguments); if (t && t.unref) t.unref(); return t; };

// TS.bridge: the real one once track P has written it, else the code of platform.md §1.7.
require(path.join(JS, 'core/bridge.js'));
if (!TS.bridge || !TS.bridge.call) {
  const pending = {}; let seq = 0;
  const native = () => globalThis.TuniSmartNative || null;
  TS.bridge = {
    call(start, timeoutMs, cancel) {
      const N = native();
      if (!N) return Promise.resolve({ meta: { status: 0, error: 'unavailable' }, body: null });
      const id = 'b' + (++seq) + '_' + Date.now().toString(36);
      return new Promise((resolve) => {
        const entry = pending[id] = { resolve, timer: null };
        entry.timer = setTimeout(() => { if (pending[id] !== entry) return; delete pending[id]; if (cancel) { try { cancel(N, id); } catch (e) { /* ignore */ } } resolve({ meta: { status: 0, error: 'timeout' }, body: null }); }, timeoutMs);
        let r;
        try { r = start(N, id); } catch (e) { r = 'bridge_error'; }
        if (r !== 'queued') { clearTimeout(entry.timer); delete pending[id]; resolve({ meta: { status: 0, error: String(r || 'refused') }, body: null }); }
      });
    },
    _done(id, meta, body) { const e = pending[id]; if (!e) return false; delete pending[id]; clearTimeout(e.timer); e.resolve({ meta: meta || {}, body: body === undefined ? null : body }); return true; },
    has(name) { const N = native(); return !!(N && N[name]); }
  };
}
require(path.join(JS, 'app/net.js'));
const NET = TS.net;

// ---------- fakes ----------
const calls = [];
let fetchAnswer = null;
globalThis.fetch = function (url, init) {
  calls.push({ via: 'fetch', url: String(url), init: init || {}, t: clock.t });
  const r = fetchAnswer ? fetchAnswer(String(url), init || {}) : null;
  if (r === 'hang') return new Promise(() => {});
  if (!r) return Promise.reject(new TypeError('Failed to fetch'));
  const headers = r.headers || { 'content-type': 'application/json' };
  return Promise.resolve({ status: r.status, url: String(url), headers: { get: (k) => (k in headers ? headers[k] : null) }, text: () => Promise.resolve(r.body) });
};
const POLICY = { v: 1, maxBytes: 2097152, timeoutMs: 25000, hosts: { 'mg.tn': { group: 'mg', minIntervalMs: 3000 }, 'www.carrefour.tn': { group: 'carrefour', minIntervalMs: 2000 }, 'view.publitas.com': { group: 'publitas', minIntervalMs: 2000 } }, post: ['mg-search'], blockedUntil: {} };
/** The phone app of platform.md §1.11: answers asynchronously through TS.bridge._done. */
function phoneApp(opts) {
  opts = opts || {};
  const app = {
    cancelled: [],
    fetchText(id, url, optionsJson) {
      calls.push({ via: 'native', id, url, options: JSON.parse(optionsJson), t: clock.t });
      if (opts.refuse) return opts.refuse;
      if (opts.hang) return 'queued';
      Promise.resolve().then(() => {
        const meta = Object.assign({ status: 200, url, headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' }, error: null }, opts.meta || {});
        TS.bridge._done(id, meta, opts.body === undefined ? '{"a":1}' : opts.body);
        if (opts.twice) app.late = TS.bridge._done(id, meta, '{"a":2}');
      });
      return 'queued';
    },
    cancelFetch(id) { app.cancelled.push(id); },
    netPolicy() { return JSON.stringify(opts.policy || POLICY); }
  };
  return app;
}
const clock = { t: 1000000, sleeps: [] };
function fresh(advance) {
  calls.length = 0; fetchAnswer = null;
  delete globalThis.TuniSmartNative;
  NET._forceOnline = null;
  clock.t = 1000000; clock.sleeps = [];
  NET._reset({ now: () => clock.t, sleep: (ms) => { clock.sleeps.push(ms); if (advance !== false) clock.t += ms; return Promise.resolve(); } });
}
const ok = (body, headers) => () => ({ status: 200, body, headers });

// ---------- the native path ----------
test('Native: an allowlisted host goes through the phone app; only known headers come back', async () => {
  fresh();
  globalThis.TuniSmartNative = phoneApp();
  const r = await NET.request('https://mg.tn/recherche', { method: 'POST', source: 'mg-search', body: 's=huile&resultsPerPage=10&ajax=true', accept: 'json', timeoutMs: 5000, maxBytes: 4096 });
  assert.deepEqual([r.ok, r.status, r.via, r.body, r.error], [true, 200, 'native', '{"a":1}', null]);
  assert.deepEqual(r.headers, { 'content-type': 'application/json' }, 'set-cookie is never passed on');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options, { method: 'POST', accept: 'json', timeoutMs: 5000, maxBytes: 4096, source: 'mg-search', body: 's=huile&resultsPerPage=10&ajax=true' });
  // a GET sends no body
  await NET.request('https://www.carrefour.tn/graphql?query=x', { accept: 'json' });
  assert.deepEqual(Object.keys(calls[1].options).sort(), ['accept', 'maxBytes', 'method', 'timeoutMs']);
});

test('Native: an immediate refusal, a timeout (cancelFetch), a second answer ignored', async () => {
  fresh();
  globalThis.TuniSmartNative = phoneApp({ refuse: 'blocked_host' });
  const r = await NET.request('https://mg.tn/x');
  assert.deepEqual([r.ok, r.error, r.via, r.status], [false, 'blocked_host', 'native', 0]);
  // a timeout: net.js gives the bridge the request's timeout + 5 s and a cancel that calls cancelFetch
  fresh();
  const app = phoneApp({ hang: true });
  globalThis.TuniSmartNative = app;
  const realCall = TS.bridge.call;
  let seen = null;
  TS.bridge.call = function (start, timeoutMs, cancel) {
    seen = { timeoutMs };
    start(app, 'id_t1');
    cancel(app, 'id_t1');
    return Promise.resolve({ meta: { status: 0, error: 'timeout' }, body: null });
  };
  try {
    const t = await NET.request('https://mg.tn/x', { timeoutMs: 2000 });
    assert.deepEqual([t.ok, t.error, t.via], [false, 'timeout', 'native']);
    assert.equal(seen.timeoutMs, 7000);
    assert.deepEqual(app.cancelled, ['id_t1']);
  } finally { TS.bridge.call = realCall; }
  // a second (late) answer for the same id changes nothing
  fresh();
  const twice = phoneApp({ twice: true });
  globalThis.TuniSmartNative = twice;
  const r2 = await NET.request('https://mg.tn/x');
  assert.equal(r2.body, '{"a":1}');
  await Promise.resolve();
  assert.equal(twice.late, false);
});

test('Native: the phone app is looked up at call time; without it a native-only source sends nothing', async () => {
  fresh();
  const r = await NET.request('https://mg.tn/recherche', { method: 'POST', source: 'mg-search', body: 's=x' });
  assert.deepEqual([r.ok, r.error, r.via], [false, 'native-only', 'none']);
  const c = await NET.request('https://www.carrefour.tn/graphql?query=x');
  assert.equal(c.error, 'native-only');
  const t = await NET.request('https://btoc.azizacdn.com/x', { transport: 'native' });
  assert.equal(t.error, 'native-only');
  assert.equal(calls.length, 0, 'no fetch() tried around it');
  assert.deepEqual(NET.nativeHosts(), {});
  assert.equal(NET.canNative('mg.tn'), false);
  // the phone app appears later (the bridge is read when a request starts)
  globalThis.TuniSmartNative = phoneApp();
  const n = await NET.request('https://mg.tn/x');
  assert.deepEqual([n.ok, n.via], [true, 'native']);
  assert.equal(NET.canNative('mg.tn'), true);
  assert.equal(NET.canNative('btoc.azizacdn.com'), false, 'not in the app allowlist');
  assert.deepEqual(NET.nativeHosts()['mg.tn'], { group: 'mg', minIntervalMs: 3000 });
});

// ---------- the fetch path ----------
test('Fetch: CORS sources get only Accept and Accept-Language, no cookies, no referrer', async () => {
  fresh();
  fetchAnswer = ok('{"items":[]}', { 'content-type': 'application/json', 'set-cookie': 'x=y', etag: '"e1"' });
  const r = await NET.request('https://btoc.azizacdn.com/backend/public/api/aziza/Magasins', { accept: 'json' });
  assert.deepEqual([r.ok, r.status, r.via, r.body], [true, 200, 'fetch', '{"items":[]}']);
  assert.deepEqual(r.headers, { 'content-type': 'application/json', etag: '"e1"' });
  const init = calls[0].init;
  assert.equal(init.method, 'GET'); assert.equal(init.credentials, 'omit'); assert.equal(init.referrerPolicy, 'no-referrer');
  assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Accept-Language']);
  assert.equal(init.headers.Accept, 'application/json');
  assert.ok(init.signal, 'abortable');
  // the phone app present: a CORS host not in its allowlist still uses fetch()
  globalThis.TuniSmartNative = phoneApp();
  const r2 = await NET.request('https://prices.openfoodfacts.org/api/v1/prices?product_code=1');
  assert.equal(r2.via, 'fetch');
  // POST is never sent by fetch() — except a form POST to a host whose entry allows it (Overpass)
  const p = await NET.request('https://btoc.azizacdn.com/x', { method: 'POST', body: 'a=1' });
  assert.deepEqual([p.ok, p.error], [false, 'method']);
  calls.length = 0;
  const q = await NET.json('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=%5Bout%3Ajson%5D%3B', headers: { 'X-Custom': '1' }, transport: 'cors' });
  assert.deepEqual(q, { items: [] });
  const pi = calls[0].init;
  assert.deepEqual([pi.method, pi.body, pi.credentials], ['POST', 'data=%5Bout%3Ajson%5D%3B', 'omit']);
  assert.deepEqual(pi.headers, { 'Accept': 'application/json', 'Accept-Language': 'fr-TN,fr;q=0.9,ar-TN;q=0.8,en;q=0.6', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, 'no caller headers');
  const huge = await NET.request('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'x'.repeat(20000) });
  assert.equal(huge.error, 'too_large');
});

test('Fetch: network errors, timeouts and too large answers resolve, never reject', async () => {
  fresh();
  const e = await NET.request('https://btoc.azizacdn.com/x');
  assert.deepEqual([e.ok, e.error, e.via], [false, 'network', 'fetch']);
  fetchAnswer = ok('x'.repeat(5000));
  const big = await NET.request('https://btoc.azizacdn.com/x', { maxBytes: 2048 });
  assert.deepEqual([big.ok, big.error, big.body, big.bytes], [false, 'too_large', null, 5000]);
  fetchAnswer = () => 'hang';
  const t0 = Date.now();
  const slow = await NET.request('https://btoc.azizacdn.com/x', { timeoutMs: 1000 });
  assert.deepEqual([slow.ok, slow.error], [false, 'timeout']);
  assert.ok(Date.now() - t0 >= 900);
  assert.equal(calls[calls.length - 1].init.signal.aborted, true, 'the request is aborted');
  for (const bad of ['http://btoc.azizacdn.com/x', 'ftp://x', '', 'https://user@mg.tn/x', null]) {
    const r = await NET.request(bad);
    assert.equal(r.error, 'bad_url', String(bad));
  }
});

test('Offline: nothing is sent; online() is false in Node unless forced', async () => {
  fresh();
  fetchAnswer = ok('{}');
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true, writable: true });
  try {
    globalThis.TuniSmartNative = phoneApp();
    assert.equal((await NET.request('https://btoc.azizacdn.com/x')).error, 'offline');
    assert.equal((await NET.request('https://mg.tn/x')).error, 'offline');
    assert.equal(calls.length, 0);
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc); else delete globalThis.navigator;
  }
  assert.equal(NET.online(), false, 'Node: automatic checks never run');
  NET._forceOnline = true;
  assert.equal(NET.online(), true);
  NET._forceOnline = null;
});

// ---------- politeness ----------
test('Pacing: one pace per retailer group, the larger of the app\'s and the module\'s', async () => {
  fresh(false); // three requests at once: each books the next slot of the group
  fetchAnswer = ok('{}');
  await Promise.all([NET.request('https://btoc.azizacdn.com/a'), NET.request('https://btoc.azizacdn.com/b'), NET.request('https://btoc.azizacdn.com/c')]);
  assert.deepEqual(clock.sleeps, [0, 1000, 2000], 'Aziza: 1 s apart');
  fresh(); // one after the other, the clock moving: sent 1 s apart
  fetchAnswer = ok('{}');
  for (const x of ['a', 'b', 'c']) await NET.request('https://btoc.azizacdn.com/' + x);
  assert.deepEqual(calls.map((c) => c.t - calls[0].t), [0, 1000, 2000]);
  // another group does not wait behind Aziza
  clock.sleeps = [];
  await NET.request('https://prices.openfoodfacts.org/api/v1/prices?product_code=1');
  assert.deepEqual(clock.sleeps, [0]);
  // the phone app's interval wins when it is longer
  fresh();
  globalThis.TuniSmartNative = phoneApp({ policy: Object.assign({}, POLICY, { hosts: { 'mg.tn': { group: 'mg', minIntervalMs: 5000 } } }) });
  await NET.request('https://mg.tn/a'); await NET.request('https://mg.tn/b');
  assert.deepEqual(clock.sleeps, [0, 5000]);
  assert.equal(NET.groupOf('https://mg.tn/x'), 'mg');
  // a caller's interval is a floor; a host outside the registry may name its group
  fresh();
  fetchAnswer = ok('{}');
  await NET.request('https://overpass-api.de/a', { minIntervalMs: 15000 }); await NET.request('https://overpass-api.de/b');
  await NET.request('https://tile.example.org/1', { group: 'tiles', minIntervalMs: 700 }); await NET.request('https://tile.example.org/2', { group: 'tiles' });
  assert.deepEqual(clock.sleeps, [0, 15000, 0, 700]);
});

test('Pacing: a group booked a minute ahead answers "busy" instead of queueing', async () => {
  fresh(false); // waiting does not move the clock: every request books the next slot
  fetchAnswer = ok('{}');
  const all = [];
  for (let i = 0; i < 62; i++) all.push(NET.request('https://btoc.azizacdn.com/x' + i));
  const rs = await Promise.all(all);
  assert.equal(rs.filter((r) => r.ok).length, 61);
  assert.deepEqual([rs[61].ok, rs[61].error], [false, 'busy']);
  assert.equal(calls.length, 61);
});

test('Back-off: 429 and 503 pause the group (Retry-After, 30 s to 6 h); the app\'s back-off counts too', async () => {
  fresh();
  fetchAnswer = () => ({ status: 429, body: 'slow down', headers: { 'retry-after': '120' } });
  const r = await NET.request('https://btoc.azizacdn.com/x');
  assert.deepEqual([r.ok, r.status], [false, 429]);
  fetchAnswer = ok('{}');
  const n = calls.length;
  const again = await NET.request('https://btoc.azizacdn.com/y');
  assert.deepEqual([again.ok, again.error], [false, 'rate_limited']);
  assert.equal(calls.length, n, 'not sent');
  assert.equal(NET.blockedUntil('aziza'), clock.t + 120000);
  clock.t = NET.blockedUntil('aziza') + 1;
  assert.equal((await NET.request('https://btoc.azizacdn.com/z')).ok, true);
  // a Retry-After of 1 s still waits 30 s; 503 counts too
  fresh();
  fetchAnswer = () => ({ status: 503, body: '', headers: { 'retry-after': '1' } });
  await NET.request('https://btoc.azizacdn.com/x');
  assert.equal(NET.blockedUntil('aziza') - clock.t, 30000);
  // the phone app says MG is paused
  fresh();
  globalThis.TuniSmartNative = phoneApp({ policy: Object.assign({}, POLICY, { blockedUntil: { mg: clock.t + 60000 } }) });
  assert.equal((await NET.request('https://mg.tn/x')).error, 'rate_limited');
  assert.equal(calls.length, 0);
});

// ---------- answers ----------
test('json() and text(): a BOM is removed; failures carry a code', async () => {
  fresh();
  fetchAnswer = ok('\uFEFF{"a":1}');
  assert.deepEqual(await NET.json('https://btoc.azizacdn.com/x'), { a: 1 });
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  fetchAnswer = ok('\uFEFFhello', { 'content-type': 'text/plain' });
  assert.equal(await NET.text('https://btoc.azizacdn.com/t'), 'hello');
  const codeOf = (p) => p.then(() => 'resolved', (e) => [e.code, e.status, e.blocked]);
  fetchAnswer = ok('{"a": [');
  assert.deepEqual(await codeOf(NET.json('https://btoc.azizacdn.com/x')), ['bad_json', 200, null]);
  fetchAnswer = () => ({ status: 404, body: 'Not found', headers: {} });
  assert.deepEqual(await codeOf(NET.json('https://btoc.azizacdn.com/x')), ['http', 404, null]);
  fetchAnswer = () => ({ status: 403, body: fixture('carrefour-waf-403.html'), headers: { 'content-type': 'text/html' } });
  assert.deepEqual(await codeOf(NET.json('https://btoc.azizacdn.com/x')), ['blocked', 403, 'waf']);
  fresh(); // (fix C1) that challenge page backs Aziza's group off for 30 min: a new start for the next code
  fetchAnswer = null;
  assert.deepEqual(await codeOf(NET.json('https://btoc.azizacdn.com/x')), ['network', 0, null]);
  assert.deepEqual(await codeOf(NET.json('https://mg.tn/x')), ['native-only', 0, null]);
});

test('blockedBy: firewall, Cloudflare and captcha pages are recognised (and never retried around)', () => {
  assert.equal(NET.blockedBy({ status: 403, body: fixture('carrefour-waf-403.html') }), 'waf');
  assert.equal(NET.blockedBy({ status: 403, body: fixture('cloudflare-403.html') }), 'cloudflare');
  assert.equal(NET.blockedBy({ status: 503, body: '<div class="cf-turnstile"></div> captcha' }), 'captcha');
  assert.equal(NET.blockedBy({ status: 403, body: '' }), 'waf', 'a bare 403');
  assert.equal(NET.blockedBy({ status: 503, body: 'maintenance' }), null);
  assert.equal(NET.blockedBy({ status: 200, body: 'Just a moment' }), null);
  assert.equal(NET.blockedBy(null), null);
});

test('hosts(): the source registry the app allowlist and the CSP must agree with', () => {
  const h = NET.hosts();
  assert.deepEqual(h, {
    'btoc.azizacdn.com': { group: 'aziza', minIntervalMs: 1000, transport: 'cors' },
    'api.tiktak.space': { group: 'benyaghlane', minIntervalMs: 2000, transport: 'cors' },
    'prices.openfoodfacts.org': { group: 'openprices', minIntervalMs: 2000, transport: 'cors' },
    'mg.tn': { group: 'mg', minIntervalMs: 3000, transport: 'native' },
    'www.carrefour.tn': { group: 'carrefour', minIntervalMs: 2000, transport: 'native' },
    'overpass-api.de': { group: 'overpass', minIntervalMs: 5000, transport: 'cors', post: true },
    'nominatim.openstreetmap.org': { group: 'nominatim', minIntervalMs: 1100, transport: 'cors' }
  });
  h['mg.tn'].minIntervalMs = 1;
  assert.equal(NET.hosts()['mg.tn'].minIntervalMs, 3000, 'a copy');
  // the native sources are in POLICY (the app's list of platform.md §1.2) — a copy of what Java must hold
  Object.keys(h).filter((k) => h[k].transport === 'native').forEach((k) => assert.ok(POLICY.hosts[k], k));
  assert.equal(NET.hostOf('https://MG.tn:443/x?y'), 'mg.tn');
});
