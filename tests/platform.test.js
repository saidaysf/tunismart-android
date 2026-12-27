// Platform tests — static checks of the Android side, which only GitHub Actions compiles (no lint, no JDK here):
// Java traps that compile fine but crash on Android 6 (API 23), compile errors that are easy to miss, the
// manifest, Gradle and the workflow. Run with:  node --test tests/
// These read the files as text. They are a safety net for later edits, not a replacement for the CI build.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const JAVA = path.join(ROOT, 'app', 'src', 'main', 'java', 'com', 'tunismart', 'shopper');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const javaFiles = fs.readdirSync(JAVA).filter((f) => /\.java$/.test(f)).map((f) => ({ name: f, src: read(JAVA, f) }));
const main = read(JAVA, 'MainActivity.java');
const fetcher = read(JAVA, 'NativeFetcher.java');

/** Source with comments and string/char literals blanked out (same length, so positions still match). */
function codeOnly(src) {
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } }
    else if (c === '/' && n === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? src.length : end + 2; while (i < stop) { out += src[i] === '\n' ? '\n' : ' '; i++; } }
    else if (c === '"' || c === "'") {
      out += c; i++;
      while (i < src.length && src[i] !== c) { if (src[i] === '\\') { out += '  '; i += 2; } else { out += ' '; i++; } }
      out += c; i++;
    } else { out += c; i++; }
  }
  return out;
}
/** The body of the method declared at the first match of re (brace-matched on code without comments/strings). */
function methodBody(src, re) {
  const code = codeOnly(src);
  const m = re.exec(code);
  assert.ok(m, 'found ' + re);
  const open = code.indexOf('{', m.index + m[0].length - 1);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error('unbalanced ' + re);
}

test('PL1: no Java API above Android 6 (API 23) and no deprecated or unbuilt API in the Android sources', () => {
  const banned = [
    [/\.getOrDefault\(|\.putIfAbsent\(|\.computeIfAbsent\(|\.computeIfPresent\(|\.merge\(|\.forEach\(|\.removeIf\(|\.replaceAll\(\s*\(/, 'Java 8 collection defaults (API 24)'],
    [/\.stream\(\)|java\.util\.stream|java\.util\.function|\bOptional\b|java\.time\b/, 'streams, java.util.function, Optional, java.time (API 24/26)'],
    [/String\.join\(|java\.util\.Base64|getContentLengthLong\(|List\.of\(|Set\.of\(|Map\.of\(/, 'String.join, java.util.Base64, getContentLengthLong, List/Set/Map.of'],
    [/\bsetFollowRedirects\(/, 'process-wide setFollowRedirects (use setInstanceFollowRedirects)'],
    [/\bBuildConfig\b/, 'BuildConfig (not generated without buildFeatures.buildConfig)'],
    [/setGeolocationDatabasePath|requestSingleUpdate|new Handler\(\)|\bAsyncTask\b|getPackageInfo\(|new URL\(/, 'deprecated API'],
    [/\brecord\s+[A-Z]\w*\s*\(|\bsealed\b|\bpermits\b|"""|\bvar\s+[a-z]\w*\s*=|case\s+[^:\n]*->/, 'Java 14+ syntax (records, sealed, text blocks, var, switch arrows)'],
    [/\bLocationListener\b|\bLocationManager\b/, 'native location (AbstractMethodError on API < 30; WebView geolocation is used)'],
    [/com\.google\.mlkit|TextRecognition/, 'ML Kit (design D11: no receipt OCR in this round)']
  ];
  for (const f of javaFiles) {
    const code = codeOnly(f.src);
    for (const [re, what] of banned) {
      const m = code.match(re);
      assert.equal(m, null, f.name + ': ' + what + (m ? ' — ' + m[0] : ''));
    }
  }
});

test('PL2: no Unicode escape javac would turn into a line break or reject, anywhere (comments included)', () => {
  for (const f of javaFiles) {
    const re = /(\\+)u+([0-9A-Fa-f]{0,4})/g;
    let m;
    while ((m = re.exec(f.src))) {
      if (m[1].length % 2 === 0) continue;                  // an escaped backslash, e.g. "\\u2028" in a string
      assert.equal(m[2].length, 4, f.name + ': malformed Unicode escape at ' + m.index);
      assert.ok(!/^000[aAdD]$/.test(m[2]), f.name + ': \\u000a or \\u000d is a line break before compiling');
    }
  }
});

test('PL3: every import is used, and NativeFetcher stays plain (no Android UI types, no MainActivity fields)', () => {
  for (const f of javaFiles) {
    const code = codeOnly(f.src);
    const imports = [...f.src.matchAll(/^import\s+([\w.]+)\.(\w+);/gm)];
    for (const [, , name] of imports) {
      const uses = code.split(new RegExp('\\b' + name + '\\b')).length - 1;
      assert.ok(uses >= 2, f.name + ': import ' + name + ' is not used');   // the import line itself counts once
    }
  }
  const imports = [...fetcher.matchAll(/^import\s+([\w.]+);/gm)].map((m) => m[1]);
  for (const i of imports) assert.ok(/^(java\.|javax\.net\.ssl\.|org\.json\.|android\.os\.SystemClock$)/.test(i), 'NativeFetcher imports ' + i);
  assert.ok(!/MainActivity|webView|runOnUiThread/.test(codeOnly(fetcher)), 'NativeFetcher gets what it needs through its constructor');
});

test('PL4: every new bridge method catches Throwable (an escaped exception reaches the page as a JS error)', () => {
  for (const name of ['fetchText', 'cancelFetch', 'netPolicy', 'openMap', 'openAppSettings']) {
    const body = methodBody(main, new RegExp('@JavascriptInterface\\s+public\\s+\\w+\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{'));
    assert.match(body, /catch \(Throwable \w+\)/, name);
  }
  const fetch = methodBody(main, /public String fetchText\([^)]*\)\s*\{/);
  assert.match(fetch, /if \(!appPage\) return "not_app_page";/, 'fetchText first checks that the page is ours');
  const map = methodBody(main, /public boolean openMap\([^)]*\)\s*\{/);
  assert.match(map, /final String clean = /, 'the lambda captures a new final local, not the reassigned label');
  assert.match(map, /MainActivity\.this\.showOnMap\(/, 'calls the activity method by its own name, qualified');
});

test('PL5: inside Bridge, no unqualified call to an activity method that a Bridge method shadows', () => {
  const bridge = codeOnly(main.slice(main.indexOf('private class Bridge')));
  const bridgeMethods = [...bridge.matchAll(/public\s+[\w<>[\]]+\s+(\w+)\s*\(/g)].map((m) => m[1]);
  const outer = codeOnly(main.slice(0, main.indexOf('private class Bridge')));
  const outerMethods = new Set([...outer.matchAll(/(?:private|protected|public)\s+(?:static\s+)?[\w<>[\]]+\s+(\w+)\s*\([^)]*\)\s*(?:throws [\w, ]+)?\{/g)].map((m) => m[1]));
  for (const name of bridgeMethods.filter((n) => outerMethods.has(n))) {
    const calls = [...bridge.matchAll(new RegExp('(^|[^.\\w])' + name + '\\(', 'g'))].length;
    const declared = [...bridge.matchAll(new RegExp('public\\s+[\\w<>\\[\\]]+\\s+' + name + '\\(', 'g'))].length;
    assert.equal(calls, declared, name + ' is only called as MainActivity.this.' + name + ' inside Bridge');
  }
});

test('PL6: the catch ladders compile: narrow exceptions before IOException, and no related types in one multi-catch', () => {
  const code = codeOnly(fetcher);
  const order = ['SocketTimeoutException', 'UnknownHostException', 'ConnectException | NoRouteToHostException', 'SSLException', 'IOException', 'OutOfMemoryError', 'Throwable'];
  let at = code.indexOf('catch (SocketTimeoutException');
  assert.ok(at > 0);
  for (const name of order) {
    const i = code.indexOf('catch (' + name, at);
    assert.ok(i >= at, 'catch (' + name + ') comes in order');
    at = i;
  }
  // javac refuses a multi-catch whose alternatives are related by subclassing ("Alternatives in a multi-catch
  // statement cannot be related by subclassing"). Parents of the exception types these files use:
  const parent = { SocketTimeoutException: 'InterruptedIOException', InterruptedIOException: 'IOException', UnknownHostException: 'IOException',
    ConnectException: 'SocketException', NoRouteToHostException: 'SocketException', SocketException: 'IOException', SSLException: 'IOException',
    MalformedURLException: 'IOException', ProtocolException: 'IOException', IOException: 'Exception', URISyntaxException: 'Exception',
    JSONException: 'Exception', RuntimeException: 'Exception', IllegalArgumentException: 'RuntimeException', NumberFormatException: 'IllegalArgumentException',
    ActivityNotFoundException: 'RuntimeException', SecurityException: 'RuntimeException', RejectedExecutionException: 'RuntimeException',
    OutOfMemoryError: 'VirtualMachineError', VirtualMachineError: 'Error', Error: 'Throwable', Exception: 'Throwable' };
  const ancestors = (t) => { const out = []; for (let p = parent[t]; p; p = parent[p]) out.push(p); return out; };
  let multi = 0;
  for (const f of javaFiles) {
    for (const m of codeOnly(f.src).matchAll(/catch \(([\w.| ]+) \w+\)/g)) {
      const types = m[1].split('|').map((s) => s.trim());
      if (types.length < 2) continue;
      multi++;
      for (const a of types) {
        assert.ok(a in parent, f.name + ': add ' + a + ' to this table');
        for (const b of types) if (a !== b) assert.ok(!ancestors(a).includes(b), f.name + ': ' + a + ' and ' + b + ' in one multi-catch');
      }
    }
  }
  assert.ok(multi >= 2, 'the multi-catches were found');
});

test('PL7: location: WebView geolocation with a runtime permission asked on request, never remembered by the WebView', () => {
  const manifest = read(ROOT, 'app', 'src', 'main', 'AndroidManifest.xml');
  assert.match(manifest, /android\.permission\.ACCESS_COARSE_LOCATION/);
  assert.match(manifest, /android\.permission\.ACCESS_FINE_LOCATION/);
  assert.ok(!/ACCESS_BACKGROUND_LOCATION|android\.permission\.CAMERA/.test(manifest), 'no background location, no camera permission');
  assert.ok(!/<!--(?:(?!-->)[\s\S])*--(?!>)/.test(manifest), 'no "--" inside an XML comment');
  assert.match(main, /s\.setGeolocationEnabled\(true\);/);
  assert.match(main, /public void onGeolocationPermissionsShowPrompt\(String origin, GeolocationPermissions\.Callback callback\)/);
  assert.match(main, /public void onGeolocationPermissionsHidePrompt\(\)/);
  assert.match(main, /public void onRequestPermissionsResult\(int requestCode, String\[\] permissions, int\[\] grantResults\)/);
  const invokes = [...codeOnly(main).matchAll(/\.invoke\(([^;]*)\);/g)].map((m) => m[1]);
  assert.ok(invokes.length >= 4);
  for (const args of invokes) assert.match(args, /,\s*false\s*$/, 'retain is false: ' + args);
  const ask = methodBody(main, /private void askLocation\([^)]*\)\s*\{/);
  assert.match(ask, /ASSET_HOST\.equals\(o\.getHost\(\)\)/, 'only our own page may ask');
  assert.match(ask, /Manifest\.permission\.ACCESS_FINE_LOCATION, Manifest\.permission\.ACCESS_COARSE_LOCATION/);
});

test('PL8: maps and user agent: geo: link formatted with Locale.US, https fallback, UA token added before the page loads', () => {
  const show = methodBody(main, /private void showOnMap\([^)]*\)\s*\{/);
  assert.match(show, /String\.format\(Locale\.US, "%\.6f", lat\)/);
  assert.match(show, /Uri\.parse\("geo:" \+ ll \+ "\?q=" \+ ll/);
  assert.match(show, /openExternal\(Uri\.parse\("https:\/\/www\.openstreetmap\.org\/\?mlat="/);
  const create = methodBody(main, /protected void onCreate\(Bundle savedInstanceState\)\s*\{/);
  const ua = create.indexOf('setUserAgentString(agent + " TuniSmart/2.0")');
  assert.ok(ua > 0 && ua < create.indexOf('webView.loadUrl('), 'the token is set before loadUrl');
  assert.ok(create.indexOf('fetcher = new NativeFetcher(') < create.indexOf('addJavascriptInterface('), 'the fetcher exists before the page can call it');
  const destroy = methodBody(main, /protected void onDestroy\(\)\s*\{/);
  assert.ok(destroy.indexOf('f.shutdown()') > 0 && destroy.indexOf('f.shutdown()') < destroy.indexOf('webView.destroy()'), 'the fetcher stops before the WebView goes');
  assert.match(main, /public void onPageStarted\(WebView view, String url, Bitmap favicon\)/);
  assert.match(main, /appPage = url != null && url\.startsWith\(APP_PAGES\);/);
  assert.match(main, /private static final String APP_PAGES = "https:\/\/appassets\.androidplatform\.net\/assets\/";/);
});

test('PL9: no new Gradle dependency, same SDK levels (design D11: no ML Kit, no OkHttp)', () => {
  const gradle = read(ROOT, 'app', 'build.gradle');
  const deps = [...gradle.matchAll(/^\s*(implementation|api|testImplementation|androidTestImplementation)\s+'([^']+)'/gm)].map((m) => m[2]);
  assert.deepEqual(deps, ['androidx.webkit:webkit:1.12.1', 'androidx.core:core:1.13.1']);
  assert.match(gradle, /compileSdk 35/);
  assert.match(gradle, /minSdk 23/);
  assert.match(gradle, /targetSdk 35/);
  assert.match(read(ROOT, 'build.gradle'), /'com\.android\.application' version '8\.7\.3'/);
});

test('PL10: the workflow uses Node 24 versions of the actions and keeps every step (signing, artifact name, retention)', () => {
  const wf = read(ROOT, '.github', 'workflows', 'build-apk.yml');
  const uses = [...wf.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(uses, ['actions/checkout@v7', 'actions/setup-java@v6', 'gradle/actions/setup-gradle@v6', 'actions/upload-artifact@v7']);
  assert.match(wf, /distribution: temurin\n\s+java-version: '17'\n\s+problem-matcher: true/);
  assert.match(wf, /gradle-version: '8\.9'\n\s+cache-provider: basic/);
  assert.match(wf, /TS_KEYSTORE_B64: \$\{\{ secrets\.TS_KEYSTORE_B64 \}\}/);
  assert.match(wf, /base64 -d > "\$RUNNER_TEMP\/tunismart\.p12"/);
  assert.match(wf, /TS_KEYSTORE_PASSWORD: \$\{\{ secrets\.TS_KEYSTORE_PASSWORD \}\}/);
  assert.match(wf, /run: gradle --no-daemon assembleDebug --stacktrace --info/);
  assert.match(wf, /name: TuniSmart-debug-apk\n\s+path: app\/build\/outputs\/apk\/debug\/app-debug\.apk\n\s+if-no-files-found: error\n\s+retention-days: 14/);
  assert.match(wf, /permissions:\n\s+contents: read/);
  assert.equal(read(ROOT, 'build-apk.yml'), wf, 'the copy at the project root is the same file (GitHub runs only .github/workflows)');
});
