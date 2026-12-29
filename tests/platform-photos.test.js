// Platform tests for photo reading and the shop browser: static checks of PhotoText.java, BrowseActivity.java,
// BrowseSaves.java, the new MainActivity bridge methods, the manifest and Gradle. Run with:  node --test tests/
// Nothing here compiles Java (only GitHub Actions does). PP10 to PP14 are a crude stand-in for javac on what is easy
// to get wrong without a compiler: imports and type names, API levels, @Override signatures, checked exceptions and
// lambda captures. They read the files as text, and are calibrated on NativeFetcher.java and the older parts of
// MainActivity.java, which are known to compile.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const JAVA_ROOT = path.join(ROOT, 'app', 'src', 'main', 'java');
const PKG_DIR = path.join(JAVA_ROOT, 'com', 'tunismart', 'shopper');
const ASSETS = path.join(ROOT, 'app', 'src', 'main', 'assets');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

function javaFilesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...javaFilesUnder(p));
    else if (/\.java$/.test(e.name)) out.push({ file: p, name: e.name, cls: e.name.slice(0, -5), src: fs.readFileSync(p, 'utf8') });
  }
  return out;
}
const ALL = javaFilesUnder(JAVA_ROOT);
const byName = (n) => { const f = ALL.find((x) => x.name === n); assert.ok(f, n + ' exists'); return f.src; };
const main = byName('MainActivity.java');
const photo = byName('PhotoText.java');
const browse = byName('BrowseActivity.java');
const saves = byName('BrowseSaves.java');
const manifest = read(ROOT, 'app', 'src', 'main', 'AndroidManifest.xml');
const gradle = read(ROOT, 'app', 'build.gradle');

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
/** From the first "{" at or after i to its matching "}" (in code-only text). */
function blockAt(code, i) {
  const open = code.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < code.length; j++) {
    if (code[j] === '{') depth++;
    else if (code[j] === '}' && --depth === 0) return { open, close: j };
  }
  throw new Error('unbalanced braces after ' + i);
}
/** The source of the block that follows the first match of re (re runs on code-only text). */
function methodBody(src, re) {
  const code = codeOnly(src);
  const m = re.exec(code);
  assert.ok(m, 'found ' + re);
  const b = blockAt(code, m.index + m[0].length - 1);
  return src.slice(b.open, b.close + 1);
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const returns = (body) => [...body.matchAll(/return "([^"\\]*)";/g)].map((m) => m[1]);
/** The value of a Java string literal's text (between the quotes). */
function javaString(lit) {
  const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '0': '\0' };
  return lit.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (m, e) => (e.length === 5 ? String.fromCharCode(parseInt(e.slice(1), 16)) : (e in simple ? simple[e] : e)));
}
/** A Java constant's string value: static final String NAME = "..." (also in a list of declarators). */
function javaConst(src, name) {
  const m = src.match(new RegExp('\\b' + name + ' = "((?:[^"\\\\]|\\\\.)*)"'));
  assert.ok(m, 'constant ' + name);
  return javaString(m[1]);
}
const javaInt = (src, name) => { const m = src.match(new RegExp('\\b' + name + ' = (\\d+)[,;]')); assert.ok(m, 'constant ' + name); return Number(m[1]); };

// ---------------------------------------------------------------- the contract (section 1)

test('PP1: recognizeText, openShopBrowser and takeBrowseSaves are bridge methods: exact signatures, appPage first, Throwable caught', () => {
  const bridge = main.slice(main.indexOf('private class Bridge'));
  const cases = [
    ['public String recognizeText(String requestId, String imageBase64)', 'if (!appPage) return "not_app_page";', 'error'],
    ['public String openShopBrowser(String url, String title)', 'if (!appPage) return "not_app_page";', 'error'],
    ['public String takeBrowseSaves()', 'if (!appPage) return "[]";', '[]']
  ];
  for (const [sig, gate, onError] of cases) {
    assert.ok(bridge.indexOf(sig) > 0, sig + ' is in MainActivity.Bridge');
    const body = methodBody(main, new RegExp('@JavascriptInterface\\s+' + esc(sig) + '\\s*\\{'));
    const inside = body.replace(/^\{\s*try\s*\{\s*/, '');
    assert.notEqual(inside, body, sig + ': the whole body is one try');
    assert.ok(inside.startsWith(gate), sig + ': the appPage check comes first');
    assert.match(body, new RegExp('\\}\\s*catch \\(Throwable t\\) \\{\\s*return "' + esc(onError) + '";\\s*\\}\\s*\\}$'), sig + ': every failure answers ' + onError);
  }
  const rec = methodBody(main, /public String recognizeText\([^)]*\)\s*\{/);
  assert.match(rec, /PhotoText p = photoText;\s*if \(p == null\) return "error";\s*return p\.submit\(requestId, imageBase64\);/);
  assert.match(methodBody(main, /public String openShopBrowser\([^)]*\)\s*\{/), /return BrowseActivity\.open\(MainActivity\.this, url, title\);/);
  assert.match(methodBody(main, /public String takeBrowseSaves\(\)\s*\{/), /return BrowseSaves\.take\(MainActivity\.this\);/);
});

test('PP2: the answers are exactly the contract codes, checked in the contract order', () => {
  const submit = methodBody(photo, /String submit\(String requestId, String imageBase64\)\s*\{/);
  const rec = returns(methodBody(main, /public String recognizeText\([^)]*\)\s*\{/)).concat(returns(submit));
  assert.deepEqual([...new Set(rec)].sort(), ['bad_request', 'busy', 'error', 'not_app_page', 'queued', 'too_large']);
  const order = ['return "bad_request"', 'return "too_large"', 'return "busy"', 'return "queued"'].map((s) => submit.indexOf(s));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'bad_request, then too_large, then busy');
  assert.match(submit, /if \(!validId\(requestId\)\) return "bad_request";/);
  assert.match(submit, /if \(imageBase64 == null \|\| imageBase64\.length\(\) > MAX_CHARS\) return "too_large";/);
  assert.equal(javaInt(photo, 'MAX_CHARS'), 12000000);
  assert.equal(javaInt(photo, 'MAX_ID'), 64);
  const valid = methodBody(photo, /static boolean validId\(String id\)\s*\{/);
  assert.match(valid, /if \(n < 1 \|\| n > MAX_ID\) return false;/);
  assert.match(valid, /\(c >= 'A' && c <= 'Z'\) \|\| \(c >= 'a' && c <= 'z'\) \|\| \(c >= '0' && c <= '9'\) \|\| c == '_' \|\| c == '-'/, '[A-Za-z0-9_-]');

  const open = methodBody(browse, /static String open\(final Activity from, final String url, String title\)\s*\{/);
  const shop = returns(methodBody(main, /public String openShopBrowser\([^)]*\)\s*\{/)).concat(returns(open));
  assert.deepEqual([...new Set(shop)].sort(), ['bad_url', 'error', 'not_app_page', 'opened']);
  assert.match(open, /if \(!allowedUrl\(url\)\) return "bad_url";/);
  assert.match(open, /BrowseSaves\.text\(title, MAX_TITLE\)/, 'the title is cut to 80 characters, on one line');
  assert.equal(javaInt(browse, 'MAX_URL'), 2000);
  assert.equal(javaInt(browse, 'MAX_TITLE'), 80);
  const allowed = methodBody(browse, /static boolean allowedUrl\(String url\)\s*\{/);
  assert.match(allowed, /url\.length\(\) > MAX_URL/);
  assert.match(allowed, /!url\.regionMatches\(true, 0, "https:\/\/", 0, 8\)\) return false;/);
  assert.match(allowed, /return host != null && !host\.isEmpty\(\) && u\.getUserInfo\(\) == null;/);

  const take = methodBody(saves, /static String take\(Context context\)\s*\{/);
  assert.deepEqual([...new Set(returns(take).concat(returns(methodBody(main, /public String takeBrowseSaves\(\)\s*\{/))))], ['[]']);
  assert.match(take, /return saves\.length\(\) == 0 \? "\[\]" : saves\.toString\(\);/);
});

test('PP3: PhotoText uses ML Kit as specified: bundled Latin model, one lazy recognizer closed at the end, the limits', () => {
  for (const imp of ['com.google.android.gms.tasks.Task', 'com.google.mlkit.vision.common.InputImage', 'com.google.mlkit.vision.text.Text',
    'com.google.mlkit.vision.text.TextRecognition', 'com.google.mlkit.vision.text.TextRecognizer', 'com.google.mlkit.vision.text.latin.TextRecognizerOptions']) {
    assert.ok(photo.indexOf('import ' + imp + ';') !== -1, imp);
  }
  for (const f of ALL) {
    if (f.name !== 'PhotoText.java') assert.ok(!/com\.google\.mlkit|com\.google\.android\.gms|TextRecognition/.test(codeOnly(f.src)), f.name + ': ML Kit only in PhotoText');
  }
  const code = codeOnly(photo);
  assert.ok(!/getAngle\(|getConfidence\(|getSymbols\(/.test(code), 'no getAngle / getConfidence / getSymbols');
  const lazy = methodBody(photo, /private synchronized TextRecognizer recognizer\(\)\s*\{/);
  assert.match(lazy, /if \(shut\) return null;\s*if \(recognizer == null\) recognizer = TextRecognition\.getClient\(TextRecognizerOptions\.DEFAULT_OPTIONS\);/);
  assert.equal((code.match(/TextRecognition\.getClient\(/g) || []).length, 1, 'one place makes it');
  assert.ok(methodBody(photo, /PhotoText\(Sink sink\)\s*\{/).indexOf('getClient') === -1, 'not made in the constructor (UI thread)');
  const shutdown = methodBody(photo, /void shutdown\(\)\s*\{/);
  assert.match(shutdown, /shut = true;\s*r = recognizer;\s*recognizer = null;/);
  assert.match(shutdown, /r\.close\(\);/);
  const destroy = methodBody(main, /protected void onDestroy\(\)\s*\{/);
  assert.ok(destroy.indexOf('p.shutdown()') > 0 && destroy.indexOf('p.shutdown()') < destroy.indexOf('webView.destroy()'), 'MainActivity.onDestroy closes the recognizer');
  assert.match(main, /photoText = new PhotoText\(this::deliverScript\);/);
  const create = methodBody(main, /protected void onCreate\(Bundle savedInstanceState\)\s*\{/);
  assert.ok(create.indexOf('photoText = new PhotoText(') < create.indexOf('addJavascriptInterface('), 'it exists before the page can call it');
  // Decoding: bounds first, then a power-of-two sample size within 4096 px and 16 MP.
  const decode = methodBody(photo, /private static Bitmap decode\(Photo photo\)\s*\{/);
  assert.ok(decode.indexOf('bounds.inJustDecodeBounds = true;') > 0 && decode.indexOf('bounds.inJustDecodeBounds = true;') < decode.indexOf('o.inSampleSize = sampleSize('));
  assert.match(decode, /photo\.data = null;/, 'the long text is let go once decoded');
  assert.equal(javaInt(photo, 'MAX_SIDE'), 4096);
  assert.equal(javaInt(photo, 'MAX_PIXELS'), 16000000);
  const sample = methodBody(photo, /static int sampleSize\(int width, int height\)\s*\{/);
  assert.match(sample, /if \(Math\.max\(w, h\) <= MAX_SIDE && w \* h <= MAX_PIXELS\) break;\s*s \*= 2;/);
  assert.match(photo, /if \(data\.startsWith\("data:"\)\) \{/, 'with or without a data: prefix');
  assert.match(photo, /Base64\.decode\(ascii, start, ascii\.length - start, Base64\.DEFAULT\)/);
  assert.match(photo, /r\.process\(InputImage\.fromBitmap\(bitmap, 0\)\)/, 'the page sends the photo upright: rotation 0');
  // Output: the contract's fields and limits, nulls as JSON null.
  assert.equal(javaInt(photo, 'MAX_LINES'), 1500);
  assert.equal(javaInt(photo, 'MAX_WORDS'), 60);
  assert.equal(javaInt(photo, 'MAX_TEXT'), 300);
  const body = methodBody(photo, /static String bodyJson\(int w, int h, Text text\) throws JSONException\s*\{/);
  const keys = [...body.matchAll(/\.put\("(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(keys)].sort(), ['b', 'h', 'k', 'lines', 'p', 'text', 'w', 'words']);
  assert.match(body, /l\.put\("k", k\);/, 'k is the block index');
  assert.match(body, /lines\.length\(\) < MAX_LINES/);
  assert.match(body, /words\.length\(\) < MAX_WORDS/);
  assert.match(body, /l\.put\("b", box\(line\.getBoundingBox\(\)\)\);/);
  assert.match(body, /l\.put\("p", corners\(line\.getCornerPoints\(\)\)\);/);
  assert.match(body, /word\.put\("b", box\(element\.getBoundingBox\(\)\)\);/);
  assert.match(methodBody(photo, /static Object box\(Rect r\)\s*\{/), /if \(r == null\) return JSONObject\.NULL;/);
  assert.match(methodBody(photo, /static Object corners\(Point\[\] points\)\s*\{/), /if \(points == null \|\| points\.length != 4\) return JSONObject\.NULL;/);
  assert.match(photo, /static final String OK_META = "\{\\"status\\":200\}";/);
  assert.match(methodBody(photo, /static String errorMeta\(String code\)\s*\{/), /return "\{\\"status\\":0,\\"error\\":\\"" \+ code \+ "\\"\}";/);
  assert.match(photo, /NativeFetcher\.buildScript\(photo\.id, /, 'delivered like fetchText answers (same escaping)');
  const codes = new Set();
  for (const re of [/private void read\(Photo photo\)\s*\{/, /private String recognize\(Photo photo, Bitmap bitmap\)\s*\{/, /static String failureCode\(Throwable e\)\s*\{/,
    /private void recognized\([^)]*\)\s*\{/, /private void answer\(Photo photo, String error, String body\)\s*\{/]) {
    for (const m of methodBody(photo, re).matchAll(/"([a-z_]+)"/g)) codes.add(m[1]);
  }
  assert.deepEqual([...codes].sort(), ['bad_image', 'no_memory', 'ocr_failed', 'unavailable'], 'the failure codes are the contract\'s');
});

test('PP4: one recognition at a time on one worker thread, and the busy ticket ends on every path', () => {
  assert.match(photo, /new ThreadPoolExecutor\(1, 1, 30, TimeUnit\.SECONDS, new LinkedBlockingQueue<Runnable>\(\), r -> \{/);
  assert.match(photo, /w\.allowCoreThreadTimeOut\(true\);/);
  const code = codeOnly(photo);
  assert.ok(!/worker\.shutdown|worker\.shutdownNow/.test(code), 'never shut down: ML Kit hands its result to it later');
  assert.equal((code.match(/\bread\(photo\)/g) || []).length, 1, 'decoding runs only on the worker');
  assert.match(photo, /worker\.execute\(\(\) -> read\(photo\)\);/);
  assert.equal((code.match(/\bdecode\(photo\)/g) || []).length, 1);
  const submit = methodBody(photo, /String submit\(String requestId, String imageBase64\)\s*\{/);
  assert.match(submit, /int ticket = begin\(\);\s*if \(ticket == 0\) return "busy";/);
  assert.match(submit, /catch \(Throwable t\) \{\s*end\(ticket\);\s*return "error";/);
  const run = methodBody(photo, /private void read\(Photo photo\)\s*\{/);
  assert.match(run, /if \(shut\) \{\s*end\(photo\.ticket\);\s*return;\s*\}/);
  assert.match(run, /if \(error == null\) return;\s*\/\/ ML Kit has it/);
  assert.match(run, /if \(bitmap != null && !photo\.handedOver\) bitmap\.recycle\(\);\s*\/\/[^\n]*\n\s*answer\(photo, error, null\);\s*\}$/);
  const recognize = methodBody(photo, /private String recognize\(Photo photo, Bitmap bitmap\)\s*\{/);
  assert.match(recognize, /photo\.handedOver = true;/);
  assert.match(recognize, /task\.addOnCompleteListener\(worker, done -> recognized\(photo, bitmap, w, h, done\)\);/, 'success, failure and cancellation all end');
  assert.equal(returns(recognize).filter((c) => !['no_memory', 'unavailable', 'ocr_failed'].includes(c)).length, 0);
  const done = methodBody(photo, /private void recognized\(Photo photo, Bitmap bitmap, int w, int h, Task<Text> done\)\s*\{/);
  assert.match(done, /\} finally \{\s*bitmap\.recycle\(\);\s*\}\s*answer\(photo, error, body\);\s*\}$/, 'recycled and answered on every path');
  assert.match(methodBody(photo, /private void answer\(Photo photo, String error, String body\)\s*\{/), /^\{\s*if \(!end\(photo\.ticket\) \|\| shut\) return;/);
  assert.match(methodBody(photo, /private synchronized int begin\(\)\s*\{/), /if \(running != 0 && now - runningSince < STUCK_MS\) return 0;/);
});

test('PP5: BrowseActivity\'s WebView: the contract settings, no JavaScript interface, the default user agent, nothing cleared', () => {
  const setup = methodBody(browse, /private void setUpWebView\(\)\s*\{/);
  for (const call of ['s.setJavaScriptEnabled(true);', 's.setDomStorageEnabled(true);', 's.setAllowFileAccess(false);', 's.setAllowContentAccess(false);',
    's.setAllowFileAccessFromFileURLs(false);', 's.setAllowUniversalAccessFromFileURLs(false);', 's.setGeolocationEnabled(false);',
    's.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);', 's.setSupportMultipleWindows(false);', 's.setJavaScriptCanOpenWindowsAutomatically(false);']) {
    assert.ok(setup.indexOf(call) !== -1, call);
  }
  const code = codeOnly(browse);
  const banned = ['addJavascriptInterface', 'proceed(', 'deleteAllData', 'deleteOrigin', 'setUserAgentString', 'setSafeBrowsingEnabled', 'clearCache(',
    'clearFormData', 'clearHistory', 'removeAllCookies', 'removeSessionCookies', 'CookieManager', 'WebStorage', 'setAcceptThirdPartyCookies',
    'onReceivedSslError', 'onReceivedHttpAuthRequest', 'onCreateWindow', 'setWebContentsDebuggingEnabled', 'loadDataWithBaseURL', 'ACTION_VIEW'];
  for (const b of banned) assert.equal(code.indexOf(b), -1, 'BrowseActivity never uses ' + b);
  for (const f of ALL) {
    const c = codeOnly(f.src);
    assert.ok(!/deleteAllData|deleteOrigin|\.proceed\(/.test(c), f.name + ': nothing clears the app\'s storage, no SSL proceed');
    assert.equal((c.match(/addJavascriptInterface\(/g) || []).length, f.name === 'MainActivity.java' ? 1 : 0, f.name + ': the one JavaScript interface is the app page\'s');
  }
  assert.equal((code.match(/startActivity\(/g) || []).length, 1, 'the only startActivity is open(): nothing is handed to another app');
  assert.ok(methodBody(browse, /static String open\([^)]*\)\s*\{/).indexOf('from.startActivity(i);') > 0);
  assert.match(methodBody(browse, /static String open\([^)]*\)\s*\{/), /i\.addFlags\(Intent\.FLAG_ACTIVITY_SINGLE_TOP\);/);
  assert.equal((code.match(/evaluateJavascript\(/g) || []).length, 1, 'the page is read in one place');
  assert.ok(methodBody(browse, /private void save\(\)\s*\{/).indexOf('webView.evaluateJavascript(script,') > 0, 'only when Save is tapped');
  assert.ok(!/postDelayed\(\s*(?:\(\)\s*->\s*save\(|this::save\b)|\bpost\(\s*(?:\(\)\s*->\s*save\(|this::save\b)/.test(code), 'no automatic save');
  assert.equal(methodBody(browse, /private void save\(\)\s*\{/).indexOf('postDelayed(saveTimeout,'), methodBody(browse, /private void save\(\)\s*\{/).lastIndexOf('postDelayed('), 'the only delayed task is the timeout');
  assert.ok(!/loadUrl\(\s*"javascript:/i.test(browse), 'no javascript: URL');
  assert.match(setup, /webView\.setDownloadListener\(\(u, agent, disposition, mime, length\) -> \{\s*\/\/ downloads are ignored\s*\}\);/);
});

test('PP6: navigation is https only, nothing else is opened; files, permissions and location are refused; a dead renderer closes the browser', () => {
  const blockedBody = methodBody(browse, /static boolean blocked\(Uri uri\)\s*\{/);
  assert.match(blockedBody, /^\{\s*return uri == null \|\| !"https"\.equalsIgnoreCase\(uri\.getScheme\(\)\);\s*\}$/,
    'only https loads, in the page and in its frames alike (CONTRACTS.md: "Only https: loads")');
  assert.match(browse, /public boolean shouldOverrideUrlLoading\(WebView view, WebResourceRequest request\) \{\s*return blocked\(request\.getUrl\(\)\);\s*\}/);
  assert.match(browse, /@SuppressWarnings\("deprecation"\)\s*@Override\s*public boolean shouldOverrideUrlLoading\(WebView view, String url\) \{\s*return blocked\(url == null \? null : Uri\.parse\(url\)\);\s*\}/,
    'Android 6 calls only the older form: the same rule');
  assert.equal((browse.match(/\bblocked\(/g) || []).length, 3, 'blocked() is declared once and called by the two forms only');
  assert.ok(!/isForMainFrame|"about"|"blob"|"data"/.test(browse), 'no exception for frames or for content schemes');
  const gone = methodBody(browse, /public boolean onRenderProcessGone\(WebView view, RenderProcessGoneDetail detail\)\s*\{/);
  assert.match(gone, /if \(view == webView\) dropWebView\(\);/);
  assert.match(gone, /finish\(\);/);
  assert.match(gone, /return true;\s*\}$/);
  const drop = methodBody(browse, /private void dropWebView\(\)\s*\{/);
  assert.ok(drop.indexOf('page.removeView(w);') > 0 && drop.indexOf('page.removeView(w);') < drop.indexOf('w.destroy();'), 'out of the layout, then destroyed');
  assert.match(browse, /public boolean onShowFileChooser\(WebView view, ValueCallback<Uri\[\]> callback, FileChooserParams params\) \{\s*if \(callback != null\) callback\.onReceiveValue\(null\);\s*return true;\s*\}/);
  assert.match(browse, /public void onPermissionRequest\(PermissionRequest request\) \{\s*if \(request != null\) request\.deny\(\);\s*\}/);
  assert.ok(!/\.grant\(/.test(codeOnly(browse)));
  assert.match(browse, /public void onGeolocationPermissionsShowPrompt\(String origin, GeolocationPermissions\.Callback callback\) \{\s*if \(callback != null\) callback\.invoke\(origin, false, false\);\s*\}/);
  // Back: page back while possible, then close (the bar's button and the system key).
  assert.match(methodBody(browse, /private void goBackOrClose\(\)\s*\{/), /if \(webView != null && webView\.canGoBack\(\)\) webView\.goBack\(\);\s*else close\(\);/);
  assert.match(methodBody(browse, /public void onBackPressed\(\)\s*\{/), /goBackOrClose\(\);/);
  // The shop page shares the app's renderer: MainActivity must not let Android close the app when it goes.
  const mainGone = methodBody(main, /public boolean onRenderProcessGone\(WebView view, RenderProcessGoneDetail detail\)\s*\{/);
  assert.match(mainGone, /if \(resumed && rendererLostAt != 0 && now - rendererLostAt < 60000\) return false;/);
  assert.match(mainGone, /root\.removeView\(view\);\s*view\.destroy\(\);\s*webView = null;/);
  assert.match(mainGone, /if \(resumed\) recreate\(\);\s*return true;/);
  assert.match(methodBody(main, /protected void onResume\(\)\s*\{/), /if \(webView == null\) \{\s*recreate\(\);\s*return;\s*\}/);
  assert.match(methodBody(main, /protected void onPause\(\)\s*\{/), /resumed = false;/);
});

test('PP7: Save evaluates the asset, wrapped exactly as in the contract, and the wrapper works on its own', () => {
  assert.equal(javaConst(browse, 'EXTRACT_ASSET'), 'js/browse/extract.js');
  const file = path.join(ASSETS, 'js', 'browse', 'extract.js');
  assert.ok(fs.existsSync(file), 'the asset exists');
  const extract = fs.readFileSync(file, 'utf8');
  assert.match(extract, /function tsExtractPage\(doc, href\)/);
  const m = browse.match(/saveScript = "((?:[^"\\]|\\.)*)" \+ file \+ "((?:[^"\\]|\\.)*)";/);
  assert.ok(m, 'the wrapper is built from the file');
  const prefix = javaString(m[1]), suffix = javaString(m[2]);
  assert.equal(prefix + '<file>' + suffix,
    '(function(){try{<file>\nreturn tsExtractPage(document, location.href);}catch(e){return {v:1,error:String(e&&e.message||e),items:[]};}})()');
  assert.match(methodBody(browse, /private String readAsset\(String path\)\s*\{/), /getAssets\(\)\.open\(path\)/, 'read from the app\'s assets');
  const run = (source, href) => JSON.parse(JSON.stringify(vm.runInNewContext(prefix + source + suffix, { document: {}, location: { href } }, { timeout: 2000 })));
  // The file shipped now (W replaces the placeholder): whatever it does with a bare document, it answers v:1 and an item list.
  const real = run(extract, 'https://shop.example/p/1');
  assert.equal(real.v, 1);
  assert.ok(Array.isArray(real.items));
  assert.deepEqual(run('function tsExtractPage(doc, href) { throw new Error("boom"); }', 'https://shop.example/'), { v: 1, error: 'boom', items: [] });
  assert.deepEqual(run('\'use strict\';\nfunction tsExtractPage(doc, href) { return { v: 1, url: href, items: [{ name: "Lait", price: 1.35 }] }; } // no newline at the end',
    'https://shop.example/lait'), { v: 1, url: 'https://shop.example/lait', items: [{ name: 'Lait', price: 1.35 }] });
  assert.deepEqual(run('var tsExtractPage = null;', 'https://shop.example/'), { v: 1, error: 'tsExtractPage is not a function', items: [] });
});

test('PP8: Save gives the contract\'s feedback, waits for the page, and is never lost by a quick close', () => {
  assert.equal(javaConst(browse, 'NOTHING_FOUND'), 'No price found on this page. Open a product\'s own page and tap Save again.');
  const store = methodBody(browse, /private String store\(String value, String pageUrl, String pageTitle\)\s*\{/);
  assert.match(store, /if \(n == 0\) return NOTHING_FOUND;/);
  assert.match(store, /if \(n > 1\) return "Saved " \+ n \+ " prices from this page";/);
  assert.match(store, /return "Saved: " \+ \(name\.isEmpty\(\) \? "" : name \+ " \\u00b7 "\) \+ String\.format\(Locale\.US, "%\.3f", price\) \+ " DT";/);
  assert.match(store, /if \(!BrowseSaves\.append\(this, BrowseSaves\.entry\(pageUrl, pageTitle, result\)\)\) return STORE_FAILED;/);
  assert.match(store, /JSONObject result = BrowseSaves\.cleanResult\(value\);/);
  assert.match(store, /catch \(Throwable t\) \{\s*return STORE_FAILED;/);
  const save = methodBody(browse, /private void save\(\)\s*\{/);
  assert.match(save, /^\{\s*if \(saving \|\| webView == null\) return;/);
  assert.ok(save.indexOf('saving = true;') < save.indexOf('updateSaveButton();') && save.indexOf('updateSaveButton();') < save.indexOf('evaluateJavascript('), 'disabled before the page is read');
  assert.match(save, /saveButton\.postDelayed\(saveTimeout, SAVE_TIMEOUT_MS\);/);
  assert.match(methodBody(browse, /private void updateSaveButton\(\)\s*\{/), /saveButton\.setEnabled\(!saving\);/);
  assert.match(methodBody(browse, /private void updateSaveButton\(\)\s*\{/), /"Save price \(" \+ savedCount \+ "\)"/, 'the counter of this visit');
  const doneBody = methodBody(browse, /private void saveDone\(int seq, String value, boolean answered, String pageUrl, String pageTitle\)\s*\{/);
  assert.match(doneBody, /^\{\s*if \(seq != saveSeq \|\| !saving\) return;\s*saving = false;/, 'one answer per tap; late answers dropped');
  assert.match(doneBody, /saveButton\.removeCallbacks\(saveTimeout\)/);
  assert.match(doneBody, /if \(closeWhenSaved\) \{\s*closeWhenSaved = false;\s*finish\(\);/);
  assert.match(methodBody(browse, /private void close\(\)\s*\{/), /if \(saving\) \{\s*closeWhenSaved = true;\s*return;\s*\}\s*finish\(\);/);
  assert.match(methodBody(browse, /protected void onDestroy\(\)\s*\{/), /saveSeq\+\+;/);
  assert.match(methodBody(browse, /private void toast\(String message\)\s*\{/), /Toast\.LENGTH_SHORT/);
});

test('PP9: BrowseSaves: one lock for both activities, commit() writes, and the contract\'s checks and caps', () => {
  const code = codeOnly(saves);
  assert.match(saves, /private static final Object LOCK = new Object\(\);/);
  assert.equal((code.match(/synchronized \(LOCK\)/g) || []).length, 2, 'append and take');
  assert.match(methodBody(saves, /static boolean append\(Context context, JSONObject save\)\s*\{/), /synchronized \(LOCK\)[\s\S]*\.commit\(\);/);
  assert.match(methodBody(saves, /static String take\(Context context\)\s*\{/), /synchronized \(LOCK\)[\s\S]*if \(!prefs\.edit\(\)\.remove\(KEY\)\.commit\(\)\) return "\[\]";/);
  assert.ok(!/\.apply\(\)/.test(code), 'never apply(): a save is on disk before the browser closes');
  assert.notEqual(javaConst(saves, 'PREFS'), 'tunismart', 'not in the file MainActivity reads at every start');
  assert.equal(javaInt(saves, 'MAX_SAVES'), 30);
  assert.equal(javaInt(saves, 'MAX_ITEMS'), 60);
  assert.equal(javaInt(saves, 'MAX_TEXT'), 300);
  assert.equal(javaInt(saves, 'MAX_NAME'), 160);
  assert.match(saves, /static final double MAX_PRICE = 100000;/);
  assert.match(methodBody(saves, /static boolean append\([^)]*\)\s*\{/), /kept\.size\(\) < MAX_SAVES - 1/, 'the 29 newest old ones and the new one');
  assert.match(methodBody(saves, /static JSONObject cleanResult\(String json\)\s*\{/), /items\.length\(\) < MAX_ITEMS/);
  const item = methodBody(saves, /static JSONObject cleanItem\(JSONObject in\) throws JSONException\s*\{/);
  assert.match(item, /double price = price\(in\.opt\("price"\)\);\s*if \(Double\.isNaN\(price\)\) return null;/, 'an item without a valid price is dropped');
  const puts = [...item.matchAll(/out\.put\("(\w+)", ([^;]+)\);/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual([...new Set(puts.map((p) => p[0]))].sort(), ['brand', 'currency', 'gtin', 'image', 'method', 'name', 'oldPrice', 'price', 'size', 'sku', 'url'].sort());
  for (const [k, v] of puts) {
    if (k === 'name') assert.equal(v, 'text(in.opt("name"), MAX_NAME)');
    else if (k === 'image' || k === 'url') assert.equal(v, 'https(in.opt("' + k + '"))', k + ' must be https or ""');
    else if (k === 'price') assert.equal(v, 'price');
    else if (k === 'oldPrice') assert.ok(v === 'old' || v === 'JSONObject.NULL', 'oldPrice: a valid price or null');
    else if (k === 'method') assert.equal(v, 'method(in.opt("method"))');
    else assert.equal(v, 'text(in.opt("' + k + '"), MAX_TEXT)', k);
  }
  assert.match(methodBody(saves, /static double price\(Object v\)\s*\{/), /if \(!\(v instanceof Number\)\) return Double\.NaN;[\s\S]*return d > 0 && d < MAX_PRICE \? d : Double\.NaN;/, 'finite, above 0, below 100000');
  const https = methodBody(saves, /static String https\(Object v\)\s*\{/);
  assert.match(https, /s\.length\(\) > MAX_TEXT \|\| !s\.regionMatches\(true, 0, "https:\/\/", 0, 8\)\) return "";/);
  const entry = methodBody(saves, /static JSONObject entry\(String pageUrl, String pageTitle, JSONObject result\) throws JSONException\s*\{/);
  assert.deepEqual([...entry.matchAll(/e\.put\("(\w+)", ([^;]+)\);/g)].map((m) => m[1] + '=' + m[2]),
    ['savedAt=isoNow()', 'pageUrl=https(pageUrl)', 'pageTitle=text(pageTitle, MAX_TEXT)', 'result=result']);
  assert.match(methodBody(saves, /static String isoNow\(\)\s*\{/), /new SimpleDateFormat\("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale\.US\);\s*f\.setTimeZone\(TimeZone\.getTimeZone\("UTC"\)\);/);
  assert.deepEqual(javaString(saves.match(/METHODS = \{([^}]*)\}/)[1]).split(',').map((s) => s.trim().replace(/"/g, '')), ['jsonld', 'microdata', 'meta', 'platform', 'text']);
});

test('PP10: theme, insets and bar: dark from the app\'s setting, padded by the system bars (edge to edge on Android 15)', () => {
  assert.equal(javaConst(browse, 'PREFS'), 'tunismart');
  assert.match(browse, /dark = getSharedPreferences\(PREFS, MODE_PRIVATE\)\.getBoolean\("dark", false\);/);
  const create = methodBody(browse, /protected void onCreate\(Bundle savedInstanceState\)\s*\{/);
  assert.match(create, /WindowCompat\.setDecorFitsSystemWindows\(getWindow\(\), false\);/);
  assert.match(create, /ViewCompat\.setOnApplyWindowInsetsListener\(root, \(v, insets\) -> \{/);
  assert.match(create, /WindowInsetsCompat\.Type\.systemBars\(\) \| WindowInsetsCompat\.Type\.displayCutout\(\)/);
  assert.match(create, /v\.setPadding\(sys\.left, sys\.top, sys\.right, bottom\);/);
  assert.match(create, /insets\.isVisible\(WindowInsetsCompat\.Type\.ime\(\)\)/, 'and the keyboard');
  assert.match(create, /if \(Build\.VERSION\.SDK_INT >= 26\) bars\.setAppearanceLightNavigationBars\(!dark\);/);
  const views = methodBody(browse, /private void buildViews\(\)\s*\{/);
  for (const part of ['"Back"', '"Close"', 'saveButton = new Button(this);', 'android.R.attr.progressBarStyleHorizontal', 'titleView = label(', 'hostView = label(']) {
    assert.ok(views.indexOf(part) !== -1, 'the bar has ' + part);
  }
  for (const [, name] of browse.matchAll(/R\.drawable\.(\w+)/g)) {
    const icon = path.join(ROOT, 'app', 'src', 'main', 'res', 'drawable', name + '.xml');
    assert.ok(fs.existsSync(icon), name + ' exists');
    assert.ok(!/<!--(?:(?!-->)[\s\S])*--(?!>)/.test(fs.readFileSync(icon, 'utf8')), name + ': no "--" inside an XML comment');
  }
});

test('PP11: manifest and Gradle: BrowseActivity private and like MainActivity, no new permission, ML Kit, ARM only, 2.1', () => {
  const act = (name) => { const m = manifest.match(new RegExp('<activity\\s+android:name="\\.' + name + '"([^>]*)>')); assert.ok(m, name + ' declared'); return m[1]; };
  const b = act('BrowseActivity'), m = act('MainActivity');
  assert.match(b, /android:exported="false"/);
  const attr = (s, a) => (s.match(new RegExp('android:' + a + '="([^"]*)"')) || [])[1];
  assert.equal(attr(b, 'configChanges'), attr(m, 'configChanges'));
  assert.equal(attr(b, 'windowSoftInputMode'), 'adjustResize');
  assert.ok(!/<intent-filter/.test(manifest.slice(manifest.indexOf('.BrowseActivity'), manifest.indexOf('<provider'))), 'no intent filter');
  const perms = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(perms, ['android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE', 'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION']);
  assert.match(gradle, /^\s*implementation 'com\.google\.mlkit:text-recognition:16\.0\.1'$/m);
  // ML Kit's dependency chain asks for the old kotlin-stdlib-jdk7/-jdk8 (1.6.21) while kotlin-stdlib 1.8.x already holds their classes: a duplicate-class build failure without these
  assert.match(gradle, /constraints \{[^}]*implementation\('org\.jetbrains\.kotlin:kotlin-stdlib-jdk7:1\.8\.0'\)[^]*implementation\('org\.jetbrains\.kotlin:kotlin-stdlib-jdk8:1\.8\.0'\)/, 'Kotlin stdlib jdk7/jdk8 constraints');
  const dc = gradle.slice(gradle.indexOf('defaultConfig {'), gradle.indexOf('if (tsKeystore)'));
  assert.match(dc, /ndk \{\s*abiFilters 'arm64-v8a', 'armeabi-v7a'\s*\}/, 'abiFilters in defaultConfig');
  assert.match(dc, /versionCode 3\n/);
  assert.match(dc, /versionName '2\.1'\n/);
  // The user agent tokens stay "TuniSmart/2.0"; the shop browser keeps the WebView's own user agent.
  assert.match(main, /FETCH_AGENT = "TuniSmart\/2\.0 \(Android " \+ Build\.VERSION\.RELEASE \+ "; household shopping list\)";/);
  assert.match(main, /s\.setUserAgentString\(agent \+ " TuniSmart\/2\.0"\);/);
});

// ---------------------------------------------------------------- a stand-in for javac
// Each checker returns its problems as text. The "planted" cases show that it finds the mistakes it is meant to
// find before it is trusted on the real files (which must give none).

/** java.lang: usable without an import. (Not Process: android.os.Process must be written in full.) */
const JAVA_LANG = new Set(['Object', 'String', 'StringBuilder', 'StringBuffer', 'Math', 'System', 'Thread', 'Runnable', 'Character', 'Integer', 'Long',
  'Double', 'Float', 'Boolean', 'Byte', 'Short', 'Number', 'CharSequence', 'Iterable', 'Comparable', 'Class', 'Void', 'Enum', 'AutoCloseable', 'Cloneable',
  'Override', 'SuppressWarnings', 'Deprecated', 'FunctionalInterface', 'SafeVarargs', 'Throwable', 'Exception', 'Error', 'RuntimeException',
  'OutOfMemoryError', 'StackOverflowError', 'VirtualMachineError', 'LinkageError', 'UnsatisfiedLinkError', 'NoClassDefFoundError',
  'ExceptionInInitializerError', 'AssertionError', 'IllegalArgumentException', 'IllegalStateException', 'NullPointerException', 'NumberFormatException',
  'ClassCastException', 'IndexOutOfBoundsException', 'ArrayIndexOutOfBoundsException', 'StringIndexOutOfBoundsException', 'UnsupportedOperationException',
  'SecurityException', 'InterruptedException', 'ArithmeticException', 'CloneNotSupportedException', 'ReflectiveOperationException', 'ClassNotFoundException']);
/**
 * Every class the Java files may import: the API level it appeared in (0 = from a library in app/build.gradle), then
 * the nested types the code names. Written from the Android SDK and the libraries' references. A new import is a
 * problem until it is added here, after checking that it exists and from which API level.
 */
const KNOWN = {
  'android.Manifest': [1], 'android.app.Activity': [1], 'android.content.ActivityNotFoundException': [1], 'android.content.ClipData': [11],
  'android.content.Context': [1], 'android.content.Intent': [1], 'android.content.SharedPreferences': [1, 'Editor'], 'android.content.pm.ApplicationInfo': [1],
  'android.content.pm.PackageManager': [1], 'android.content.res.ColorStateList': [1], 'android.graphics.Bitmap': [1, 'Config', 'CompressFormat'],
  'android.graphics.BitmapFactory': [1, 'Options'], 'android.graphics.Canvas': [1], 'android.graphics.Color': [1], 'android.graphics.Point': [1], 'android.graphics.PorterDuff': [1, 'Mode'],
  'android.graphics.Rect': [1], 'android.graphics.Typeface': [1], 'android.graphics.drawable.GradientDrawable': [1], 'android.graphics.drawable.RippleDrawable': [21],
  'android.net.Uri': [1], 'android.os.Build': [1], 'android.os.Bundle': [1], 'android.os.Handler': [1], 'android.os.Looper': [1], 'android.os.SystemClock': [1], 'android.provider.MediaStore': [1],
  'android.provider.Settings': [1], 'android.text.TextUtils': [1, 'TruncateAt'], 'android.util.Base64': [8], 'android.util.TypedValue': [1],
  'android.view.Gravity': [1], 'android.view.PixelCopy': [24, 'OnPixelCopyFinishedListener'], 'android.view.View': [1], 'android.view.ViewGroup': [1, 'LayoutParams'], 'android.webkit.GeolocationPermissions': [7, 'Callback'],
  'android.webkit.JavascriptInterface': [17], 'android.webkit.PermissionRequest': [21], 'android.webkit.RenderProcessGoneDetail': [26],
  'android.webkit.ValueCallback': [7], 'android.webkit.WebChromeClient': [1, 'FileChooserParams'], 'android.webkit.WebResourceRequest': [21],
  'android.webkit.WebResourceResponse': [11], 'android.webkit.WebSettings': [1], 'android.webkit.WebView': [1], 'android.webkit.WebViewClient': [1],
  'android.widget.Button': [1], 'android.widget.FrameLayout': [1, 'LayoutParams'], 'android.widget.ImageButton': [1], 'android.widget.ImageView': [1, 'ScaleType'],
  'android.widget.LinearLayout': [1, 'LayoutParams'], 'android.widget.ProgressBar': [1], 'android.widget.TextView': [1], 'android.widget.Toast': [1],
  'androidx.core.content.FileProvider': [0], 'androidx.core.graphics.Insets': [0], 'androidx.core.view.ViewCompat': [0], 'androidx.core.view.WindowCompat': [0],
  'androidx.core.view.WindowInsetsCompat': [0, 'Type'], 'androidx.core.view.WindowInsetsControllerCompat': [0],
  'androidx.webkit.WebViewAssetLoader': [0, 'Builder', 'AssetsPathHandler'],
  'com.google.android.gms.tasks.Task': [0], 'com.google.mlkit.vision.common.InputImage': [0], 'com.google.mlkit.vision.text.Text': [0, 'TextBlock', 'Line', 'Element'],
  'com.google.mlkit.vision.text.TextRecognition': [0], 'com.google.mlkit.vision.text.TextRecognizer': [0], 'com.google.mlkit.vision.text.latin.TextRecognizerOptions': [0],
  'org.json.JSONArray': [1], 'org.json.JSONException': [1], 'org.json.JSONObject': [1], 'org.json.JSONTokener': [1],
  'java.io.BufferedOutputStream': [1], 'java.io.ByteArrayOutputStream': [1], 'java.io.File': [1], 'java.io.FileOutputStream': [1], 'java.io.IOException': [1],
  'java.io.InputStream': [1], 'java.io.OutputStream': [1], 'java.io.OutputStreamWriter': [1], 'java.io.Writer': [1],
  'java.net.ConnectException': [1], 'java.net.HttpURLConnection': [1], 'java.net.NoRouteToHostException': [1], 'java.net.SocketTimeoutException': [1],
  'java.net.URI': [1], 'java.net.URISyntaxException': [1], 'java.net.UnknownHostException': [1], 'java.nio.charset.Charset': [1],
  'java.nio.charset.StandardCharsets': [19], 'java.text.SimpleDateFormat': [1], 'java.util.ArrayList': [1], 'java.util.Collections': [1], 'java.util.Date': [1],
  'java.util.HashMap': [1], 'java.util.List': [1], 'java.util.Locale': [1], 'java.util.Map': [1, 'Entry'], 'java.util.TimeZone': [1],
  'java.util.concurrent.ConcurrentHashMap': [1], 'java.util.concurrent.LinkedBlockingQueue': [1], 'java.util.concurrent.RejectedExecutionException': [1],
  'java.util.concurrent.ScheduledFuture': [1], 'java.util.concurrent.ScheduledThreadPoolExecutor': [1], 'java.util.concurrent.ThreadPoolExecutor': [1],
  'java.util.concurrent.TimeUnit': [1], 'javax.net.ssl.SSLException': [1]
};
/** Members of java.lang classes with type-like names that the code uses. */
const LANG_MEMBERS = { Double: ['NaN'], Float: ['NaN'] };
/** Nested types a subclass may name without its outer class: allowed when the file subclasses that class. */
const INHERITED = { FileChooserParams: 'WebChromeClient' };
/** Classes above minSdk 23, and the only place the code may name them. */
const ABOVE_MIN = { RenderProcessGoneDetail: /public boolean onRenderProcessGone\(WebView view, RenderProcessGoneDetail detail\)/g,
  // (28/12) the copy of the screen: only behind the API 26 check of copyWindow (PixelCopy.SUCCESS is a constant javac inlines)
  PixelCopy: /if \(Build\.VERSION\.SDK_INT >= 26\) PixelCopy\.request\(|PixelCopy\.SUCCESS/g };
/** Methods above API 23 that need a Build.VERSION.SDK_INT guard on the same line or the line before. */
const GUARDED = [['setSafeBrowsingEnabled', 26], ['getWebViewClient(', 26], ['getWebChromeClient(', 26], ['setRendererPriorityPolicy', 26],
  ['startSafeBrowsing', 27], ['setForceDark', 29], ['setAlgorithmicDarkeningAllowed', 33], ['setTooltipText', 26], ['setImportantForAutofill', 26],
  ['getWindow().getInsetsController(', 30], ['getWindow().setDecorFitsSystemWindows(', 30], ['Config.HARDWARE', 26], ['inPreferredColorSpace', 26],
  ['getOnBackInvokedDispatcher', 33], ['PixelCopy.request(', 26], ['setNavigationBarContrastEnforced', 29], ['setAppearanceLightNavigationBars', 26]];
/** Framework methods the code overrides (Android SDK, API 35): name(parameter types) to visibility and return type. */
const SIGS = {
  'onCreate(Bundle)': 'protected void', 'onNewIntent(Intent)': 'protected void', 'onPause()': 'protected void', 'onResume()': 'protected void',
  'onSaveInstanceState(Bundle)': 'protected void', 'onDestroy()': 'protected void', 'onBackPressed()': 'public void',
  'onRequestPermissionsResult(int,String[],int[])': 'public void', 'onActivityResult(int,int,Intent)': 'protected void',
  'shouldInterceptRequest(WebView,WebResourceRequest)': 'public WebResourceResponse', 'shouldOverrideUrlLoading(WebView,WebResourceRequest)': 'public boolean',
  'shouldOverrideUrlLoading(WebView,String)': 'public boolean', 'onPageStarted(WebView,String,Bitmap)': 'public void', 'onPageFinished(WebView,String)': 'public void',
  'doUpdateVisitedHistory(WebView,String,boolean)': 'public void', 'onRenderProcessGone(WebView,RenderProcessGoneDetail)': 'public boolean',
  'onProgressChanged(WebView,int)': 'public void', 'onReceivedTitle(WebView,String)': 'public void',
  'onShowFileChooser(WebView,ValueCallback<Uri[]>,FileChooserParams)': 'public boolean', 'onPermissionRequest(PermissionRequest)': 'public void',
  'onGeolocationPermissionsShowPrompt(String,GeolocationPermissions.Callback)': 'public void', 'onGeolocationPermissionsHidePrompt()': 'public void'
};

const declaredTypes = (code) => new Set([...code.matchAll(/\b(?:class|interface|enum)\s+([A-Z]\w*)/g)].map((m) => m[1]));
const lineOf = (code, pos) => code.slice(0, pos).split('\n').length;
const fake = (cls, lines) => ({ file: path.join(PKG_DIR, cls + '.java'), name: cls + '.java', cls, src: lines.join('\n') });
const has = (problems, re) => problems.some((p) => re.test(p));

/** Imports and type names, as javac resolves them. */
function typeProblems(files) {
  const problems = [];
  const pkgTypes = {};
  for (const f of ALL.concat(files)) if (path.dirname(f.file) === PKG_DIR) pkgTypes[f.cls] = declaredTypes(codeOnly(f.src));
  for (const f of files) {
    const code = codeOnly(f.src);
    const pkg = (f.src.match(/^package ([\w.]+);/m) || [])[1] || '';
    if (path.join(JAVA_ROOT, ...pkg.split('.')) !== path.dirname(f.file)) problems.push(f.name + ': package ' + pkg + ' does not match its folder');
    const imports = {};
    for (const [, fqn, simple] of f.src.matchAll(/^import\s+([\w.]+\.(\w+|\*));/gm)) {
      if (simple === '*') { problems.push(f.name + ': wildcard import ' + fqn); continue; }
      if (!(fqn in KNOWN)) problems.push(f.name + ': import ' + fqn + ' is not in the checked table');
      if (simple in imports) problems.push(f.name + ': ' + simple + ' imported twice');
      imports[simple] = fqn;
    }
    const own = declaredTypes(code);
    const body = code.replace(/^(?:package|import)\s[^;]*;/gm, '');
    for (const m of body.matchAll(/(?<![\w.$])([A-Z]\w*)/g)) {
      const t = m[1];
      if (!/[a-z]/.test(t)) continue;                                  // CONSTANTS, and R (generated in this package)
      const inherited = INHERITED[t] && new RegExp('new ' + INHERITED[t] + '\\(\\)\\s*\\{|extends ' + INHERITED[t] + '\\b').test(code);
      if (!(t in imports || JAVA_LANG.has(t) || own.has(t) || t in pkgTypes || inherited)) problems.push(f.name + ':' + lineOf(body, m.index) + ': ' + t + ' is not imported');
    }
    const nestedOf = (t) => {
      if (imports[t]) return KNOWN[imports[t]] ? KNOWN[imports[t]].slice(1) : [];
      if (own.has(t) || t === f.cls) return [...own];
      if (pkgTypes[t]) return [...pkgTypes[t]];
      return LANG_MEMBERS[t] || [];
    };
    for (const m of body.matchAll(/(?<![\w.$])([A-Z]\w*)\.([A-Z][a-z]\w*)/g)) {
      if (!nestedOf(m[1]).includes(m[2])) problems.push(f.name + ':' + lineOf(body, m.index) + ': ' + m[1] + '.' + m[2] + ' is not a known member type');
    }
    for (const [simple, fqn] of Object.entries(imports)) {
      const api = KNOWN[fqn] ? KNOWN[fqn][0] : 0;
      if (!new RegExp('\\b' + simple + '\\b').test(body)) problems.push(f.name + ': import ' + simple + ' is not used');
      if (api <= 23) continue;
      const uses = (body.match(new RegExp('\\b' + simple + '\\b', 'g')) || []).length;
      const allowed = ABOVE_MIN[simple] ? (body.match(ABOVE_MIN[simple]) || []).length : 0;
      if (uses !== allowed) problems.push(f.name + ': ' + simple + ' (API ' + api + ') is named outside the callback that only API ' + api + ' calls');
    }
    for (const m of body.matchAll(/(?<![\w.])R\.(\w+)\.(\w+)/g)) {
      if (m[1] !== 'drawable') problems.push(f.name + ': R.' + m[1] + ' (only drawables are used)');
      else if (!fs.existsSync(path.join(ROOT, 'app', 'src', 'main', 'res', 'drawable', m[2] + '.xml'))) problems.push(f.name + ': R.drawable.' + m[2] + ' has no file');
    }
  }
  return problems;
}

/** @Override methods against the framework's signatures; framework callbacks without @Override; API guards. */
function overrideProblems(files) {
  const problems = [];
  const callbackNames = new Set(Object.keys(SIGS).map((k) => k.slice(0, k.indexOf('('))));
  const header = /((?:@\w+(?:\([^)]*\))?\s+)*)(public|protected|private)?\s*((?:static\s+|final\s+|synchronized\s+)*)([\w<>[\].]+)\s+(\w+)\s*\(([^)]*)\)\s*(throws [\w., ]+)?\s*\{/g;
  const notMethods = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'new', 'else', 'throw']);
  let found = 0, marked = 0;
  for (const f of files) {
    const code = codeOnly(f.src);
    marked += (code.match(/@Override\b/g) || []).length;
    for (const m of code.matchAll(header)) {
      const [, annotations, vis = '', , ret, name, params, throwsClause] = m;
      if (notMethods.has(ret)) continue;
      if (!/@Override\b/.test(annotations)) {
        if (callbackNames.has(name)) problems.push(f.name + ':' + lineOf(code, m.index) + ': ' + name + ' has no @Override (a misspelt signature is never called)');
        continue;
      }
      found++;
      const types = params.trim() === '' ? [] : params.split(',').map((p) => p.trim().replace(/^final\s+/, '').replace(/\s+\w+$/, '').replace(/\s+/g, ''));
      const key = name + '(' + types.join(',') + ')';
      if (!(key in SIGS)) { problems.push(f.name + ':' + lineOf(code, m.index) + ': @Override ' + key + ' is not a known framework signature'); continue; }
      const [fvis, fret] = SIGS[key].split(' ');
      if (ret !== fret) problems.push(f.name + ': ' + key + ' must return ' + fret);
      if (!(vis === 'public' || (vis === 'protected' && fvis === 'protected'))) problems.push(f.name + ': ' + key + ' must be ' + fvis + ' or public');
      if (throwsClause) problems.push(f.name + ': ' + key + ' cannot add "' + throwsClause + '"');
    }
    const lines = code.split('\n');
    for (const [call, api] of GUARDED) {
      lines.forEach((line, i) => {
        if (line.indexOf(call) === -1) return;
        const g = ((lines[i - 1] || '') + line).match(/Build\.VERSION\.SDK_INT >= (\d+)/);
        if (!(g && Number(g[1]) >= api)) problems.push(f.name + ':' + (i + 1) + ': ' + call + ' needs Build.VERSION.SDK_INT >= ' + api);
      });
    }
  }
  if (found !== marked) problems.push('only ' + found + ' of the ' + marked + ' @Override methods were read');
  return { problems, found };
}

/** The end of an expression lambda's body that starts at i: the ")" or "," that closes it, or the ";". */
function expressionEnd(code, i) {
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (depth-- === 0) break; }
    else if ((c === ',' || c === ';') && depth === 0) break;
  }
  return i;
}
/** Blocks of code-only text and what opens them: method, try (with its catches), catch, lambda, anonymous class or other. */
function parseBlocks(code) {
  const all = [], stack = [];
  const lastTry = {};
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') {
      let j = i - 1;
      while (j >= 0 && ';{}'.indexOf(code[j]) === -1) j--;
      const head = code.slice(j + 1, i).replace(/\s+/g, ' ').trim();
      let kind = 'other';
      if (/->$/.test(head)) kind = 'lambda';
      else if (/(^|\s)try( ?\(.*\))?$/.test(head)) kind = 'try';
      else if (/^catch ?\(/.test(head)) kind = 'catch';
      else if (/\bnew [A-Z][\w.]*(<[^>]*>)? ?\(.*\)$/.test(head)) kind = 'anon';
      else if (/\b(class|interface|enum) \w+/.test(head)) kind = 'class';
      else if (/\b(\w+) ?\([^]*\)( throws [\w., ]+)?$/.test(head) && !/^(if|for|while|switch|synchronized|else if)\b/.test(head)) kind = 'method';
      const b = { open: i, close: -1, head, kind, depth: stack.length, catches: [], start: j + 1 };
      if (kind === 'catch' && lastTry[stack.length]) {
        lastTry[stack.length].catches.push(...head.slice(head.indexOf('(') + 1, head.lastIndexOf(')')).split('|').map((s) => s.trim().split(/\s+/)[0]));
      }
      if (kind === 'try') b.tryAt = code.lastIndexOf('try', i);
      stack.push(b);
      all.push(b);
    } else if (code[i] === '}') {
      const b = stack.pop();
      b.close = i;
      if (b.kind === 'try') lastTry[stack.length] = b;
      else if (b.kind !== 'catch') delete lastTry[stack.length];
    }
  }
  // Expression lambdas (no braces) are lambdas too, just inside the block that holds them.
  for (const m of code.matchAll(/->(?!\s*\{)\s*/g)) {
    const end = expressionEnd(code, m.index + m[0].length);
    const depth = all.filter((b) => b.open < m.index && m.index < b.close).length;
    all.push({ open: m.index, close: end, head: '->', kind: 'lambda', depth: depth + 0.5, catches: [], start: m.index });
  }
  return all;
}
const SUPERS = { JSONException: ['Exception', 'Throwable'], IOException: ['Exception', 'Throwable'], URISyntaxException: ['Exception', 'Throwable'] };
/** Is a checked exception thrown at pos caught or declared? Walks the enclosing blocks from the inside out. */
function covered(blocks, pos, ex) {
  const ok = (types) => types.some((t) => t === ex || SUPERS[ex].includes(t));
  const around = blocks.filter((b) => (b.open < pos && pos < b.close) || (b.kind === 'try' && b.tryAt <= pos && pos < b.open)).sort((a, b) => b.depth - a.depth);
  for (const b of around) {
    if (b.kind === 'try' && ok(b.catches)) return true;
    if (b.kind === 'lambda') return false;                               // Runnable, ValueCallback and the rest declare nothing
    if (b.kind === 'method') {
      const t = b.head.match(/ throws ([\w., ]+)$/);
      return !!t && ok(t[1].split(',').map((s) => s.trim()));
    }
  }
  return false;
}

/** Checked exceptions (JSONException, IOException, URISyntaxException): caught or declared at every throwing call. */
function exceptionProblems(files) {
  const problems = [];
  const declaring = { JSONException: new Set(), IOException: new Set() };
  for (const f of files) {
    for (const m of codeOnly(f.src).matchAll(/(\w+)\s*\([^()]*\)\s*throws ([\w., ]+)\s*\{/g)) {
      for (const ex of m[2].split(',').map((s) => s.trim())) if (declaring[ex]) declaring[ex].add(m[1]);
    }
  }
  let sites = 0;
  for (const f of files) {
    const code = codeOnly(f.src);
    const blocks = parseBlocks(code);
    const found = [];
    const add = (re, ex) => { for (const m of code.matchAll(re)) found.push([m.index, ex, m[0]]); };
    add(/\bnew JSON(?:Object|Array)\(\s*[^)\s]/g, 'JSONException');
    add(/\.nextValue\(/g, 'JSONException');
    add(/\bnew URI\(/g, 'URISyntaxException');
    add(/\.openConnection\(|\.getResponseCode\(|\.getOutputStream\(|\.getInputStream\(|\btoURL\(|getAssets\(\)\.open\(|File\.createTempFile\(|\bnew FileOutputStream\(|throw new IOException\(|\.setRequestMethod\(/g, 'IOException');
    for (const [ex, names] of Object.entries(declaring)) {
      for (const n of names) {
        for (const m of code.matchAll(new RegExp('(?<![\\w])' + n + '\\(', 'g'))) {
          const before = code.slice(Math.max(0, m.index - 80), m.index);
          if (!/(?:void|String|Object|JSONObject|boolean|int)\s+$/.test(before)) found.push([m.index, ex, n + '()']);   // a call, not the declaration
        }
      }
    }
    // Calls on variables by their declared type: JSONObject put and get*, stream read, write, close and flush.
    for (const b of blocks.filter((x) => x.kind === 'method')) {
      const text = code.slice(b.start, b.close);
      const vars = (type) => new Set([...text.matchAll(new RegExp('\\b(?:' + type + ')\\s+(\\w+)\\s*[=;,)]', 'g'))].map((m) => m[1]));
      for (const v of vars('JSONObject')) for (const m of text.matchAll(new RegExp('(?<![\\w.])' + v + '\\.(put|get\\w*)\\(', 'g'))) found.push([b.start + m.index, 'JSONException', v + '.' + m[1] + '()']);
      for (const v of vars('InputStream|OutputStream|Writer')) for (const m of text.matchAll(new RegExp('(?<![\\w.])' + v + '\\.(read|write|close|flush)\\(', 'g'))) found.push([b.start + m.index, 'IOException', v + '.' + m[1] + '()']);
    }
    // try-with-resources: closing an InputStream, OutputStream or Writer throws IOException.
    for (const b of blocks) if (b.kind === 'try' && /^try ?\((?:final )?(InputStream|OutputStream|Writer)\b/.test(b.head)) found.push([b.tryAt, 'IOException', 'closing the resource of "' + b.head + '"']);
    const seen = new Set();
    for (const [pos, ex, what] of found) {
      if (seen.has(pos + ex)) continue;
      seen.add(pos + ex);
      sites++;
      if (!covered(blocks, pos, ex)) problems.push(f.name + ':' + lineOf(code, pos) + ': ' + what + ' throws ' + ex + ', neither caught nor declared');
    }
  }
  return { problems, sites, declaring };
}

/** Lambdas and anonymous classes capture only effectively final locals and parameters. */
function captureProblems(files) {
  const problems = [];
  let lambdas = 0;
  for (const f of files) {
    const code = codeOnly(f.src);
    const blocks = parseBlocks(code);
    for (const lb of blocks.filter((b) => b.kind === 'lambda' || b.kind === 'anon')) {
      const from = lb.kind === 'lambda' ? lb.open : lb.start, to = lb.close;
      lambdas++;
      const method = blocks.filter((b) => b.kind === 'method' && b.open < from && to <= b.close).sort((a, b) => b.depth - a.depth)[0];
      if (!method) continue;
      const text = code.slice(method.start, method.close);
      const inner = code.slice(from, to);
      const own = new Set([...inner.matchAll(/\b(?:[A-Z][\w.]*(?:<[^;(){}]*>)?(?:\[\])*|int|long|double|float|boolean|char|byte|short)\s+(\w+)\s*[=;,):]/g)].map((x) => x[1]));
      const params = code.slice(Math.max(0, from - 80), from + 2).match(/\(([\w\s,]*)\)\s*->\s*$|(\w+)\s*->\s*$/);   // the lambda's own parameters
      if (params) for (const p of params.slice(1)) if (p) p.split(',').forEach((s) => own.add(s.trim().split(/\s+/).pop()));
      const decls = [...text.matchAll(/(?:^|[;{(,]\s*|\bfinal\s+)(?:final\s+)?(?:[A-Z][\w.]*(?:<[^;(){}]*>)?(?:\[\])*|int|long|double|float|boolean|char|byte|short)\s+(\w+)\s*(=|;|,|\)|:)/g)]
        .filter((d) => method.start + d.index < from).map((d) => [d[1], d[2] === '=']);
      for (const [name, init] of decls) {
        if (own.has(name) || !new RegExp('(?<![\\w.])' + name + '\\b(?!\\s*\\()').test(inner)) continue;
        const writes = (text.match(new RegExp('(?<![\\w.])' + name + '\\s*(?:[-+*/%&|^]|<<|>>>?)?=(?!=)|(?<![\\w.])' + name + '\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*' + name + '\\b', 'g')) || []).length - (init ? 1 : 0);
        if (writes > 0) problems.push(f.name + ':' + lineOf(code, from) + ': "' + name + '" is captured but assigned again');
      }
    }
  }
  return { problems, lambdas };
}

test('PP12: every type name resolves (imported, java.lang, this file or this package) and every import is a known class at a usable API level', () => {
  const planted = typeProblems([fake('PlantedTypes', ['package com.tunismart.shopper;', 'import android.os.Bundle;', 'import android.webkit.RenderProcessGoneDetails;',
    'import android.webkit.RenderProcessGoneDetail;', 'import com.google.mlkit.vision.text.Text;', 'final class PlantedTypes {', '    void f(Bundle b) {',
    '        Intent i = null;', '        Text.Block t = null;', '        RenderProcessGoneDetail d = null;', '        Process.setThreadPriority(0);',
    '        int x = R.layout.main;', '    }', '}'])]);
  for (const re of [/RenderProcessGoneDetails is not in the checked table/, /Intent is not imported/, /Text\.Block is not a known member type/,
    /RenderProcessGoneDetail \(API 26\) is named outside/, /Process is not imported/, /R\.layout/, /import RenderProcessGoneDetails is not used/]) {
    assert.ok(has(planted, re), 'the checker finds ' + re + ' in ' + JSON.stringify(planted));
  }
  assert.deepEqual(typeProblems([fake('PlantedFine', ['package com.tunismart.shopper;', 'import android.os.Bundle;', 'final class PlantedFine {',
    '    static final int MAX = 1;', '    Bundle f() { StringBuilder s = new StringBuilder(); return new Bundle(); }', '}'])]), []);
  assert.ok(ALL.length >= 5, 'the Java files were found');
  assert.deepEqual(typeProblems(ALL), []);
});

test('PP13: @Override methods match the framework\'s signatures, callbacks are never left without @Override, API guards hold', () => {
  const planted = overrideProblems([fake('PlantedOverrides', ['package com.tunismart.shopper;', 'class PlantedOverrides extends Activity {',
    '    @Override', '    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetails detail) { return true; }',
    '    @Override', '    public void shouldOverrideUrlLoading(WebView view, String url) { }', '    @Override', '    void onPause() { }',
    '    public void onReceivedTitle(WebView view, String title) { }', '    @Override', '    protected void onDestroy() throws Exception { }',
    '    void g() { getWindow().getInsetsController(); }', '}'])]).problems;
  for (const re of [/onRenderProcessGone\(WebView,RenderProcessGoneDetails\) is not a known framework signature/, /shouldOverrideUrlLoading\(WebView,String\) must return boolean/,
    /onPause\(\) must be protected/, /onReceivedTitle has no @Override/, /onDestroy\(\) cannot add/, /getInsetsController\( needs Build\.VERSION\.SDK_INT >= 30/]) {
    assert.ok(has(planted, re), 'the checker finds ' + re + ' in ' + JSON.stringify(planted));
  }
  const real = overrideProblems(ALL);
  assert.deepEqual(real.problems, []);
  assert.ok(real.found >= 34, 'the overrides were read (' + real.found + ')');
});

test('PP14: checked exceptions are caught or declared (JSONException, IOException, URISyntaxException), as javac requires', () => {
  const planted = exceptionProblems([fake('PlantedExceptions', ['package com.tunismart.shopper;', 'final class PlantedExceptions {',
    '    void a() { JSONObject o = new JSONObject(); o.put("a", 1); }',
    '    void b() { try { new JSONObject("{}"); } catch (RuntimeException e) { } }',
    '    void c() throws JSONException { Runnable r = () -> { JSONObject o = new JSONObject(); o.put("a", 1); }; }',
    '    void d() throws JSONException { JSONObject o = new JSONObject(); o.put("a", 1); }',
    '    String e() { try (InputStream in = open()) { return ""; } }',
    '    void g() { try { new URI("x"); } catch (URISyntaxException e) { } }',
    '    void h() { try { new URI("x"); } catch (IllegalArgumentException e) { } }',
    '    void i() throws JSONException { new Thread(() -> d()).start(); }',
    '    void j() { try { d(); } catch (Exception e) { } }', '}'])]);
  const lines = planted.problems.map((p) => Number(p.split(':')[1])).sort((x, y) => x - y);
  assert.deepEqual(lines, [3, 4, 5, 7, 9, 10], 'a, b, c, e, h and i are found, d, g and j are not: ' + JSON.stringify(planted.problems));
  const real = exceptionProblems(ALL);
  assert.deepEqual([...real.declaring.JSONException].sort(), ['bodyJson', 'cleanItem', 'entry', 'pictureEntry']);
  assert.deepEqual(real.problems, []);
  assert.ok(real.sites >= 60, 'the throwing calls were found (' + real.sites + ')');
});

test('PP15: lambdas and anonymous classes capture only effectively final locals', () => {
  const planted = captureProblems([fake('PlantedCaptures', ['package com.tunismart.shopper;', 'final class PlantedCaptures {',
    '    void a() { int n = 0; n++; Runnable r = () -> use(n); }',
    '    void b() { String s = "a"; s = "b"; Runnable r = () -> { use(s); }; }',
    '    void c() { final int n = 1; Runnable r = () -> use(n); }',
    '    void d() { int x = 1; x = 2; Object o = new Object() { public String toString() { return "" + x; } }; }',
    '    void e(String p) { p = p.trim(); Runnable r = () -> use(p); }',
    '    void f() { int k = 0; Runnable r = () -> { int k2 = 1; k2++; use(k2); }; }',
    '    void use(Object o) { }', '}'])]);
  const lines = planted.problems.map((p) => Number(p.split(':')[1])).sort((x, y) => x - y);
  assert.deepEqual(lines, [3, 4, 6, 7], 'a, b, d and e are found, c and f are not: ' + JSON.stringify(planted.problems));
  const real = captureProblems(ALL);
  assert.deepEqual(real.problems, []);
  assert.ok(real.lambdas >= 25, 'the lambdas were found (' + real.lambdas + ')');
});

test('PP16: WebView calls stay on the UI thread: the bridge touches it only through runOnUiThread; workers never do', () => {
  const code = codeOnly(main);
  const blocks = parseBlocks(code);
  const start = code.indexOf('private class Bridge');
  for (const m of code.slice(start).matchAll(/\bwebView\.(\w+)\(/g)) {
    const pos = start + m.index;
    const lambda = blocks.filter((b) => b.kind === 'lambda' && b.open < pos && pos < b.close);
    assert.ok(lambda.some((b) => /runOnUiThread\(\(\) ->$/.test(b.head)), 'MainActivity.Bridge: webView.' + m[1] + ' only inside runOnUiThread');
  }
  for (const f of ['PhotoText.java', 'BrowseSaves.java', 'NativeFetcher.java']) assert.ok(!/\bwebView\b|\bWebView\b|runOnUiThread/.test(codeOnly(byName(f))), f + ' never touches a WebView');
  for (const name of ['open', 'allowedUrl', 'blocked']) {
    assert.ok(!/webView|saveButton|titleView/.test(methodBody(browse, new RegExp('static \\w+ ' + name + '\\([^)]*\\)\\s*\\{'))), 'BrowseActivity.' + name + ' (bridge thread) uses no view');
  }
  assert.match(methodBody(browse, /static String open\([^)]*\)\s*\{/), /from\.runOnUiThread\(\(\) -> \{/);
  assert.match(main, /private void deliverScript\(final String script\) \{\s*runOnUiThread\(\(\) -> \{ if \(webView != null && appPage\) webView\.evaluateJavascript\(script, null\); \}\);/);
});
