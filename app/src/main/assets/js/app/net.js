/* TuniSmart — network requests for the price feeds (platform.md §1.7).
   Two paths: the phone app's native reader (TS.bridge → TuniSmartNative.fetchText) for allowlisted sources that send no
   CORS headers, and fetch() for sources that do (Aziza, Open Prices), the browser preview and the Node tests.
   Polite on both paths: one pace per retailer group, back-off when a site asks for it (429/503) or answers with a
   challenge page (30 min, as the phone app does; while it runs, requests answer rate_limited), size caps, timeouts,
   no cookies, no credentials, no headers beyond Accept and Accept-Language (and the form type of an allowed POST).
   request() never rejects. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};

  var DEFAULT_TIMEOUT = 25000, MAX_TIMEOUT = 30000, MAX_BYTES = 2097152, MAX_POST_BODY = 16384;
  var MAX_WAIT = 60000; // a group already booked this far ahead answers 'busy' (no backlog behind typing)
  var BACKOFF_MIN = 30000, BACKOFF_MAX = 6 * 3600000;
  var BLOCKED_MS = 30 * 60000; // after a challenge page read with fetch(): as long as the phone app waits (NativeFetcher.BLOCKED_MS)
  var ACCEPT = { json: 'application/json', html: 'text/html,application/xhtml+xml', text: 'text/plain,*/*;q=0.5' };
  var LANG = 'fr-TN,fr;q=0.9,ar-TN;q=0.8,en;q=0.6';
  var FORWARDED = ['content-type', 'content-language', 'date', 'last-modified', 'etag', 'cache-control', 'expires', 'age',
    'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining'];

  /** Hosts the feeds read: group (one pace per retailer), minimum interval and the path they need.
      'cors': the host sends CORS headers and is in the CSP connect-src; 'native': only the phone app can read it
      (the Java allowlist, platform.md §1.2, must hold the same host). netPolicy() from the app wins for the pace.
      post: a form POST may go through fetch() (Overpass takes its query that way; a CORS-safelisted type, no preflight). */
  var HOSTS = {
    'btoc.azizacdn.com': { group: 'aziza', minIntervalMs: 1000, transport: 'cors' },
    // Ben Yaghlane's online shop (TikTak): its own pages read this API; one request every 2 s
    'api.tiktak.space': { group: 'benyaghlane', minIntervalMs: 2000, transport: 'cors' },
    'prices.openfoodfacts.org': { group: 'openprices', minIntervalMs: 2000, transport: 'cors' },
    'mg.tn': { group: 'mg', minIntervalMs: 3000, transport: 'native' },
    'www.carrefour.tn': { group: 'carrefour', minIntervalMs: 2000, transport: 'native' },
    // shop places (js/app/branches.js): Overpass usage policy; Nominatim allows at most 1 request per second
    'overpass-api.de': { group: 'overpass', minIntervalMs: 5000, transport: 'cors', post: true },
    'nominatim.openstreetmap.org': { group: 'nominatim', minIntervalMs: 1100, transport: 'cors' }
  };

  var nextSlot = {}, blockedUntil = {}, policyCache = { raw: null, parsed: null };
  var why = {}; // group → 'blocked' (a challenge page) | 'slow' (429 / 503): the reason of its last back-off
  var clock = {
    now: function () { return Date.now(); },
    sleep: function (ms) { return ms > 0 ? new Promise(function (r) { setTimeout(r, ms); }) : Promise.resolve(); }
  };

  // Node, even when a test fakes `document` (app-map 4.0 point 8): online() stays false there
  function isNode() { return typeof process === 'object' && !!(process && process.versions && process.versions.node); }
  function navOffline() { return !!(root.navigator && root.navigator.onLine === false); }
  function hostOf(url) {
    var m = /^https:\/\/([^\/?#:@]+)(?::443)?(?:[\/?#]|$)/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() : '';
  }
  function bridge() { return TS.bridge && TS.bridge.call && TS.bridge.has ? TS.bridge : null; }

  /** The app's allowlist and back-offs (read at call time; {} outside the app or when the app is older). */
  function policy() {
    var B = bridge(), N = root.TuniSmartNative;
    if (!B || !B.has('netPolicy') || !N) return null;
    var raw;
    try { raw = N.netPolicy(); } catch (e) { return null; }
    if (raw === policyCache.raw) return policyCache.parsed;
    var parsed = null;
    try { parsed = JSON.parse(String(raw || '')); } catch (e2) { parsed = null; }
    if (!parsed || typeof parsed !== 'object') parsed = null;
    policyCache = { raw: raw, parsed: parsed };
    return parsed;
  }
  /** Hosts the phone app can read natively: { host: { group, minIntervalMs } } ({} in a browser or in Node). */
  function nativeHosts() {
    var p = policy(), out = {};
    if (!p || !p.hosts || typeof p.hosts !== 'object') return out;
    Object.keys(p.hosts).forEach(function (h) {
      var r = p.hosts[h] || {};
      out[String(h).toLowerCase()] = { group: String(r.group || h), minIntervalMs: Number(r.minIntervalMs) || 0 };
    });
    return out;
  }
  function canNative(host) {
    var B = bridge();
    return !!(B && B.has('fetchText') && host && nativeHosts()[host]);
  }
  /** The pace and path of a host: the app's allowlist, then this module's registry, then the caller's group and
      interval (a floor, at most 10 minutes) for other hosts. */
  function ruleFor(host, opts) {
    var own = HOSTS[host] || null, nat = nativeHosts()[host] || null;
    var asked = Math.min(600000, Math.max(0, Number(opts && opts.minIntervalMs) || 0));
    return {
      group: (nat && nat.group) || (own && own.group) || (opts && opts.group ? String(opts.group) : '') || host,
      minIntervalMs: Math.max(nat ? nat.minIntervalMs : 0, own ? own.minIntervalMs : 0, asked),
      transport: own ? own.transport : (nat ? 'native' : 'cors'),
      post: !!(own && own.post)
    };
  }

  /** Reserve the group's next slot: ms to wait, -1 when the group is booked too far ahead, -2 while it backs off. */
  function reserve(group, minIntervalMs) {
    var now = clock.now();
    var p = policy();
    var nativeUntil = p && p.blockedUntil && Number(p.blockedUntil[group]) || 0;
    if (Math.max(blockedUntil[group] || 0, nativeUntil) > now) return -2;
    var next = nextSlot[group] || 0;
    var start = next > now ? next : now;
    if (start - now > MAX_WAIT) return -1;
    nextSlot[group] = start + (minIntervalMs || 0);
    return start - now;
  }
  function retryAfterMs(v) {
    var s = String(v || '').trim();
    if (/^\d+$/.test(s)) return Number(s) * 1000;
    return s ? 120000 : 0; // a date counts as 2 minutes (platform.md §1.5)
  }
  /** Back off after an answer that asks for it: 429 / 503 for its Retry-After (30 s … 6 h); a site's challenge page read
      with fetch() for 30 minutes (C1: the phone app does the same for its own reads, so they are only noted here). */
  function noteStatus(group, r) {
    var status = r.status, until = 0;
    if (status === 429 || status === 503) {
      until = clock.now() + Math.min(BACKOFF_MAX, Math.max(BACKOFF_MIN, retryAfterMs(r.headers && r.headers['retry-after'])));
      why[group] = 'slow';
    }
    if (blockedBy(r)) {
      if (r.via === 'fetch') until = Math.max(until, clock.now() + BLOCKED_MS);
      why[group] = 'blocked';
    }
    if (until > (blockedUntil[group] || 0)) blockedUntil[group] = until;
  }

  function result(fields) {
    var r = { ok: false, status: 0, url: '', headers: {}, body: null, error: null, via: 'none', bytes: 0, ms: 0 };
    Object.keys(fields).forEach(function (k) { r[k] = fields[k]; });
    r.ok = !r.error && r.status >= 200 && r.status < 300;
    return r;
  }
  function pickHeaders(src) {
    var out = {};
    if (!src) return out;
    FORWARDED.forEach(function (k) {
      var v = null;
      try { v = typeof src.get === 'function' ? src.get(k) : src[k]; } catch (e) { v = null; }
      if (v !== null && v !== undefined && v !== '') out[k] = String(v);
    });
    return out;
  }

  function viaFetch(url, o, t0) {
    if (typeof root.fetch !== 'function') return Promise.resolve(result({ url: url, error: 'unavailable', via: 'fetch' }));
    var post = o.method === 'POST' && o.fetchPost;
    if (o.method !== 'GET' && !post) return Promise.resolve(result({ url: url, error: 'method', via: 'fetch' }));
    if (post && o.body.length > MAX_POST_BODY) return Promise.resolve(result({ url: url, error: 'too_large', via: 'fetch' }));
    return new Promise(function (resolve) {
      var settled = false;
      var ctrl = root.AbortController ? new root.AbortController() : null;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } }
        resolve(result({ url: url, error: 'timeout', via: 'fetch', ms: clock.now() - t0 }));
      }, o.timeoutMs);
      function finish(r) { if (settled) return; settled = true; clearTimeout(timer); resolve(r); }
      var headers = { 'Accept': ACCEPT[o.accept] || ACCEPT.text, 'Accept-Language': LANG };
      if (post) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      var init = { method: post ? 'POST' : 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', headers: headers };
      if (post) init.body = o.body;
      if (ctrl) init.signal = ctrl.signal;
      var p;
      try { p = root.fetch(url, init); } catch (e) { finish(result({ url: url, error: 'network', via: 'fetch', ms: clock.now() - t0 })); return; }
      Promise.resolve(p).then(function (r) {
        var status = Number(r && r.status) || 0, headers = pickHeaders(r && r.headers);
        return Promise.resolve(r && typeof r.text === 'function' ? r.text() : '').then(function (body) {
          body = body === null || body === undefined ? '' : String(body);
          var bytes = body.length;
          if (bytes > o.maxBytes) finish(result({ status: status, url: (r && r.url) || url, headers: headers, error: 'too_large', via: 'fetch', bytes: bytes, ms: clock.now() - t0 }));
          else finish(result({ status: status, url: (r && r.url) || url, headers: headers, body: body, via: 'fetch', bytes: bytes, ms: clock.now() - t0 }));
        });
      }).then(null, function (e) {
        var name = e && e.name;
        finish(result({ url: url, error: name === 'AbortError' ? 'timeout' : 'network', via: 'fetch', ms: clock.now() - t0 }));
      });
    });
  }

  function viaNative(url, o, t0) {
    var B = bridge();
    var opts = { method: o.method, accept: o.accept, timeoutMs: o.timeoutMs, maxBytes: o.maxBytes };
    if (o.source) opts.source = o.source;
    if (o.method === 'POST') opts.body = o.body;
    if (o.ifNoneMatch) opts.ifNoneMatch = o.ifNoneMatch;
    if (o.ifModifiedSince) opts.ifModifiedSince = o.ifModifiedSince;
    var json = JSON.stringify(opts);
    return B.call(function (N, id) { return N.fetchText(id, url, json); }, o.timeoutMs + 5000, function (N, id) { if (N.cancelFetch) N.cancelFetch(id); })
      .then(function (r) {
        var meta = (r && r.meta) || {}, body = r ? r.body : null;
        var status = Number(meta.status) || 0;
        var headers = {};
        var mh = meta.headers && typeof meta.headers === 'object' ? meta.headers : {};
        FORWARDED.forEach(function (k) { if (mh[k] !== undefined && mh[k] !== null) headers[k] = String(mh[k]); });
        return result({
          status: status, url: typeof meta.url === 'string' && meta.url ? meta.url : url, headers: headers,
          body: body === null || body === undefined ? null : String(body), error: meta.error ? String(meta.error) : null,
          via: 'native', bytes: Number(meta.bytes) || (body ? String(body).length : 0), ms: Number(meta.ms) || clock.now() - t0
        });
      }, function () { return result({ url: url, error: 'error', via: 'native', ms: clock.now() - t0 }); });
  }

  /** Read one address. opts: method 'GET'|'POST' (POST natively through a named rule `source`, or by fetch() to a host
      whose registry entry allows a form POST), body,
      accept 'json'|'html'|'text', timeoutMs (≤ 30 s), maxBytes (≤ 2 MiB), ifNoneMatch, ifModifiedSince,
      transport 'auto' (default)|'native'|'cors', group and minIntervalMs (for hosts outside the registry; the interval
      is a floor everywhere).
      Resolves { ok, status, url, headers, body, error, via: 'native'|'fetch'|'none', bytes, ms }; never rejects.
      Errors: offline, bad_url, native-only, busy, rate_limited, timeout, network, too_large, method, unavailable, and
      the phone app's refusal and transfer codes (platform.md §1.3, §1.5). */
  function request(url, opts) {
    opts = opts || {};
    var t0 = clock.now();
    url = String(url || '');
    try {
      var host = hostOf(url);
      if (!host) return Promise.resolve(result({ url: url, error: 'bad_url' }));
      if (navOffline()) return Promise.resolve(result({ url: url, error: 'offline' }));
      var o = {
        method: String(opts.method || 'GET').toUpperCase(), accept: ACCEPT[opts.accept] ? opts.accept : 'text', body: opts.body === undefined ? '' : String(opts.body),
        source: opts.source ? String(opts.source) : '', ifNoneMatch: opts.ifNoneMatch || '', ifModifiedSince: opts.ifModifiedSince || '',
        timeoutMs: Math.max(1000, Math.min(MAX_TIMEOUT, Number(opts.timeoutMs) || DEFAULT_TIMEOUT)),
        maxBytes: Math.max(1024, Math.min(MAX_BYTES, Number(opts.maxBytes) || MAX_BYTES))
      };
      var rule = ruleFor(host, opts), transport = opts.transport || 'auto', via;
      o.fetchPost = rule.post;
      var nat = canNative(host);
      if (transport === 'native') via = nat ? 'native' : null;
      else if (transport === 'cors') via = 'fetch';
      else via = nat ? 'native' : (rule.transport === 'native' ? null : 'fetch');
      if (!via) return Promise.resolve(result({ url: url, error: 'native-only' }));
      var wait = reserve(rule.group, rule.minIntervalMs);
      if (wait === -2) return Promise.resolve(result({ url: url, error: 'rate_limited', via: via }));
      if (wait === -1) return Promise.resolve(result({ url: url, error: 'busy', via: via }));
      return clock.sleep(wait).then(function () {
        if (navOffline()) return result({ url: url, error: 'offline', via: via });
        return (via === 'native' ? viaNative(url, o, clock.now()) : viaFetch(url, o, clock.now()));
      }).then(function (r) {
        noteStatus(rule.group, r);
        return r;
      }, function () { return result({ url: url, error: 'error', via: via }); });
    } catch (e) {
      return Promise.resolve(result({ url: url, error: 'error' }));
    }
  }

  /** 'waf' / 'cloudflare' / 'captcha' when the answer is a site's anti-bot page, else null. Never retried around. */
  function blockedBy(res) {
    if (!res || (res.status !== 403 && res.status !== 503 && res.status !== 429)) return null;
    var b = String(res.body || '').slice(0, 20000).toLowerCase();
    if (/captcha|hcaptcha|recaptcha|turnstile/.test(b)) return 'captcha';
    if (/cloudflare|cf-chl|just a moment|attention required|cf-ray/.test(b)) return 'cloudflare';
    if (/the request is blocked|azure front door|x-azure-ref|access denied|request rejected|web application firewall/.test(b)) return 'waf';
    return res.status === 403 ? 'waf' : null;
  }

  function failure(r) {
    var blocked = blockedBy(r);
    var e = new Error(r.error ? 'Request failed: ' + r.error : 'HTTP ' + r.status);
    e.status = r.status;
    e.code = r.error || (blocked ? 'blocked' : 'http');
    e.blocked = blocked;
    e.via = r.via;
    return e;
  }
  /** The JSON of an answer (a leading BOM removed); rejects with an Error carrying .status and .code
      (the request error, 'blocked', 'http' or 'bad_json') and .blocked. */
  function json(url, opts) {
    var o = {};
    Object.keys(opts || {}).forEach(function (k) { o[k] = opts[k]; });
    o.accept = 'json';
    return request(url, o).then(function (r) {
      if (!r.ok) throw failure(r);
      var text = String(r.body || '').replace(/^\uFEFF/, '');
      try { return JSON.parse(text); } catch (e) { var err = new Error('Not JSON'); err.status = r.status; err.code = 'bad_json'; err.blocked = null; err.via = r.via; throw err; }
    });
  }
  /** The text of an answer; rejects like json(). */
  function text(url, opts) {
    return request(url, opts).then(function (r) {
      if (!r.ok) throw failure(r);
      return String(r.body || '').replace(/^\uFEFF/, '');
    });
  }

  /** True when automatic checks may run: a real page (not Node), and the phone does not say it is offline. */
  function online() {
    if (api._forceOnline === true || api._forceOnline === false) return api._forceOnline;
    if (isNode() || !root.document) return false;
    return !navOffline();
  }
  /** When the group may be asked again (epoch ms; 0 = now). */
  function blockedUntilOf(group) {
    var p = policy();
    return Math.max(blockedUntil[group] || 0, (p && p.blockedUntil && Number(p.blockedUntil[group])) || 0);
  }
  /** A group's back-off while it runs: { until (epoch ms), why: 'blocked' (a challenge page; also when only the phone app
      knows why) | 'slow' (429 / 503) }, else null. */
  function backoffOf(group) {
    var until = blockedUntilOf(group);
    return until > clock.now() ? { until: until, why: why[group] || 'blocked' } : null;
  }

  var api = {
    request: request, json: json, text: text, online: online, nativeHosts: nativeHosts, canNative: canNative,
    blockedBy: blockedBy, blockedUntil: blockedUntilOf, backoff: backoffOf, hostOf: hostOf,
    /** The hosts this module knows ({ host: { group, minIntervalMs, transport } }): the source registry that the
        Java allowlist and the CSP connect-src must agree with. */
    hosts: function () {
      var o = {};
      Object.keys(HOSTS).forEach(function (h) {
        o[h] = { group: HOSTS[h].group, minIntervalMs: HOSTS[h].minIntervalMs, transport: HOSTS[h].transport };
        if (HOSTS[h].post) o[h].post = true;
      });
      return o;
    },
    /** Group of a host ('' when unknown). */
    groupOf: function (url) { var h = hostOf(url) || String(url || '').toLowerCase(); return h ? ruleFor(h, null).group : ''; },
    _forceOnline: null,
    /** Tests: forget paces, back-offs and the cached policy; optionally replace the clock { now, sleep }. */
    _reset: function (c) {
      nextSlot = {}; blockedUntil = {}; why = {}; policyCache = { raw: null, parsed: null };
      if (c) { if (c.now) clock.now = c.now; if (c.sleep) clock.sleep = c.sleep; }
    }
  };
  TS.net = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
