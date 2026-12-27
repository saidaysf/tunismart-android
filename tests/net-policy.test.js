// Net policy tests — the hosts the phone app reads natively (NativeFetcher.java, which only GitHub Actions can
// compile) checked against the design and the audit, plus the page's CSP. Run with:  node --test tests/
// The Java file is read as text: these tests keep the allowlist, the named POSTs and their fixed headers in step
// with design.md 4.1 and platform.md 1.1 (a host is listed only when the audit showed no CORS header, data from a
// plain request, and terms/robots that allow personal, user-triggered reading).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const JAVA = path.join(ROOT, 'app', 'src', 'main', 'java', 'com', 'tunismart', 'shopper');
const fetcherSrc = fs.readFileSync(path.join(JAVA, 'NativeFetcher.java'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');

/** Java string-literal arguments of a call, in order (the literals in these lines have no escaped quotes). */
function literals(args) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\d+)/g;
  let m;
  while ((m = re.exec(args))) out.push(m[1] !== undefined ? m[1] : Number(m[2]));
  return out;
}
/** host -> {group, minIntervalMs, headers{}} from the h.put("host", new Rule(...)) lines of the static block. */
function javaHosts() {
  const out = {};
  const re = /h\.put\(\s*"([^"]+)"\s*,\s*new Rule\(([^;]*)\)\s*\);/g;
  let m;
  while ((m = re.exec(fetcherSrc))) {
    const a = literals(m[2]);
    const headers = {};
    for (let i = 2; i + 1 < a.length; i += 2) headers[a[i]] = a[i + 1];
    out[m[1]] = { group: a[0], minIntervalMs: a[1], headers };
  }
  return out;
}
/** source -> {url, contentType, maxBodyBytes, headers{}} from the p.put("source", new PostRule(...)) lines. */
function javaPosts() {
  const out = {};
  const re = /p\.put\(\s*"([^"]+)"\s*,\s*new PostRule\(([\s\S]*?)\)\s*\);/g;
  let m;
  while ((m = re.exec(fetcherSrc))) {
    const a = literals(m[2]);
    const headers = {};
    for (let i = 3; i + 1 < a.length; i += 2) headers[a[i]] = a[i + 1];
    out[m[1]] = { url: a[0], contentType: a[1], maxBodyBytes: a[2], headers };
  }
  return out;
}
function csp(directive) {
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(m, 'index.html has a CSP');
  const d = m[1].split(';').map((s) => s.trim()).find((s) => s.indexOf(directive + ' ') === 0);
  return d ? d.split(/\s+/).slice(1) : [];
}

test('NP1: the Java allowlist is exactly the design list: MG, Carrefour (GraphQL) and the Publitas flyer viewer', () => {
  assert.deepEqual(javaHosts(), {
    'mg.tn': { group: 'mg', minIntervalMs: 3000, headers: {} },
    'www.carrefour.tn': { group: 'carrefour', minIntervalMs: 2000, headers: { Store: 'default' } },
    'view.publitas.com': { group: 'publitas', minIntervalMs: 2000, headers: {} }
  });
});

test('NP2: the only POST is MG\'s own search (fixed URL, form content type, small body, the site\'s XHR headers)', () => {
  assert.deepEqual(javaPosts(), {
    'mg-search': {
      url: 'https://mg.tn/recherche',
      contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
      maxBodyBytes: 512,
      headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/javascript, */*; q=0.01' }
    }
  });
});

test('NP3: hosts are exact lower-case names (no scheme, port, path or wildcard) and every POST goes to a listed host', () => {
  const hosts = javaHosts();
  for (const h of Object.keys(hosts)) {
    assert.match(h, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, h);
    assert.ok(hosts[h].minIntervalMs >= 1000, h + ' is paced at least 1 s apart');
    assert.match(hosts[h].group, /^[a-z0-9-]+$/);
  }
  for (const [name, p] of Object.entries(javaPosts())) {
    const u = new URL(p.url);
    assert.equal(u.protocol, 'https:', name);
    assert.ok(hosts[u.hostname], name + ' posts to an allowlisted host');
    assert.equal(u.search + u.hash, '', name + ': the URL is compared exactly, with no query');
  }
});

test('NP4: sources that block automated reading are never on the list (design D8: Monoprix Cloudflare, no workaround)', () => {
  const hosts = Object.keys(javaHosts());
  for (const h of hosts) assert.ok(!/monoprix/.test(h), h);
  assert.ok(!hosts.some((h) => /^back\.carrefour\.tn$/.test(h)), 'not the Carrefour back end the audit says must not be used');
  assert.ok(!hosts.includes('www.mg.tn'), 'www.mg.tn has a certificate for another name: mg.tn only');
});

test('NP5: fixed headers are set by Java only: the web app can send If-None-Match / If-Modified-Since and nothing else', () => {
  const submit = fetcherSrc.slice(fetcherSrc.indexOf('String submit('), fetcherSrc.indexOf('void cancel('));
  const keys = (submit.match(/option\(o, "([A-Za-z]+)"\)/g) || []).map((s) => s.slice(11, -2)).sort();
  assert.deepEqual(keys, ['accept', 'ifModifiedSince', 'ifNoneMatch', 'method', 'source']);
  const fetch = fetcherSrc.slice(fetcherSrc.indexOf('private void fetch('), fetcherSrc.indexOf('private void readAnswer('));
  const set = (fetch.match(/setRequestProperty\("([^"]+)"/g) || []).map((s) => s.slice(20, -1)).sort();
  assert.deepEqual(set, ['Accept', 'Accept-Language', 'Content-Type', 'If-Modified-Since', 'If-None-Match', 'User-Agent']);
  assert.ok(!/Accept-Encoding|Cookie|Authorization|Referer|Origin/.test(fetch.replace(/\/\/.*$/gm, '')), 'no such header is set');
});

test('NP6: native hosts need no CSP entry, and the CSP never opens connect-src to them by mistake', () => {
  const connect = csp('connect-src');
  for (const h of Object.keys(javaHosts())) {
    assert.ok(!connect.includes('https://' + h), h + ' is read natively, not by the WebView');
  }
  assert.ok(connect.includes('https://btoc.azizacdn.com'), 'Aziza sends CORS *: read by the WebView, so it is in connect-src');
  assert.ok(!Object.keys(javaHosts()).some((h) => /azizacdn/.test(h)), 'and needs no Java');
});

test('NP8: pacing and time budget: queue wait counts in timeoutMs, so the page (timeoutMs + 5 s) never gives up first', () => {
  const submit = fetcherSrc.slice(fetcherSrc.indexOf('String submit('), fetcherSrc.indexOf('void cancel('));
  assert.match(submit, /reserve\(rule\.group, rule\.minIntervalMs, Math\.max\(0, Math\.min\(MAX_WAIT_MS, timeoutMs - MIN_RUN_MS\)\)\)/);
  assert.match(submit, /SystemClock\.elapsedRealtime\(\) \+ timeoutMs\);/);
  assert.match(fetcherSrc, /if \(!job\.cancelled\) fetch\(job, job\.deadlineAt, res\);/);
  assert.match(fetcherSrc, /MAX_WAIT_MS = 20000;/);
  assert.match(fetcherSrc, /MIN_RUN_MS = 5000;/);
  assert.match(fetcherSrc, /DEFAULT_DEADLINE_MS = 25000, MAX_DEADLINE_MS = 30000;/);
  assert.match(fetcherSrc, /THREADS = 2, MAX_PENDING = 12/);
  // The bridge's own fallback wait (bridge.js) is the longest Java budget plus nothing: 30 s (long waits capped, BR15).
  assert.match(fs.readFileSync(path.join(ROOT, 'app', 'src', 'main', 'assets', 'js', 'core', 'bridge.js'), 'utf8'), /timeoutMs > 0 \? Math\.min\(timeoutMs, MAX_WAIT_MS\) : 30000/);
});

test('NP10: a redirect target is parsed again from its own text, so the host checked is the host connected to', () => {
  // java.net.URI.resolve against a base with an empty path ("https://mg.tn") keeps the base host field but writes the
  // relative path straight after it: "x.example/y" gives the text "https://mg.tnx.example/y", which toURL() would
  // connect to while getHost() still says "mg.tn". Re-parsing the text makes refusal() see the real host.
  const fetch = fetcherSrc.slice(fetcherSrc.indexOf('private void fetch('), fetcherSrc.indexOf('private void readAnswer('));
  const reparse = fetch.indexOf('next = new URI(current.resolve(location.trim()).toString());');
  assert.ok(reparse > 0, 'the resolved Location is parsed again from its text');
  assert.match(fetch, /catch \(IllegalArgumentException \| URISyntaxException e\) \{\s*res\.error = "redirect_blocked";/);
  const check = fetch.indexOf('if (refusal(next) != null || !next.getHost().equalsIgnoreCase(current.getHost())');
  const use = fetch.indexOf('current = next;');
  assert.ok(reparse < check && check < use, 'parse, then check, then use the same object');
  assert.ok(fetch.indexOf('current.toURL().openConnection()') > 0, 'each hop connects with the checked URI');
  assert.equal((fetch.match(/\.resolve\(/g) || []).length, 1, 'no other resolve() result is used unchecked');
});

test('NP7: the netPolicy() JSON the web app reads has the documented keys (built by policyJson)', () => {
  const body = fetcherSrc.slice(fetcherSrc.indexOf('String policyJson()'), fetcherSrc.indexOf('void shutdown()'));
  for (const key of ['v', 'maxBytes', 'maxUrl', 'timeoutMs', 'hosts', 'group', 'minIntervalMs', 'post', 'source', 'url', 'maxBodyBytes', 'blockedUntil']) {
    assert.ok(body.indexOf('put("' + key + '"') !== -1, 'netPolicy has ' + key);
  }
  const empty = JSON.parse(fetcherSrc.match(/EMPTY_POLICY = "((?:[^"\\]|\\.)*)"/)[1].replace(/\\"/g, '"'));
  assert.deepEqual(empty, { v: 1, maxBytes: 0, maxUrl: 0, timeoutMs: 0, hosts: {}, post: [], blockedUntil: {} });
});

test('NP9: URL limit: Carrefour\'s own batch price GET (2,899 characters for 9 EANs, second audit) fits; JS reads maxUrl', () => {
  assert.match(fetcherSrc, /MAX_URL = 4096,/);
  const submit = fetcherSrc.slice(fetcherSrc.indexOf('String submit('), fetcherSrc.indexOf('void cancel('));
  assert.match(submit, /url\.length\(\) > MAX_URL\) return "bad_url";/);
  assert.match(fetcherSrc, /root\.put\("maxUrl", MAX_URL\);/);
  // Synthetic batch of the audited shape: a 2,704-character base plus 22 characters per extra EAN.
  const base = 2704, perEan = 22, limit = 4096;
  assert.ok(base + perEan * 8 + 19 <= limit, '9 EANs fit');
  assert.ok(base + perEan * 49 + 19 <= limit, '50 EANs fit');
  assert.ok(base + perEan * 99 + 19 > limit, '100 EANs must be split by the web app');
});
