// TS.ocr (js/app/ocr.js): a photo made smaller, sent to the phone app's text recognition, its answer read, every failure
// in words (CONTRACTS.md §1, §3). Run with:  node --test tests/
// Self-contained: a fake phone bridge (globalThis.TuniSmartNative) answers like MainActivity.Bridge.recognizeText, and a
// fake canvas and createImageBitmap stand for the WebView's; nothing leaves this process, no timer is left running.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');

require(path.join(JS, 'core', 'util.js'));
require(path.join(JS, 'core', 'bridge.js'));
const exported = require(path.join(JS, 'app', 'ocr.js'));
const TS = globalThis.TS;
const O = TS.ocr;

const B64 = '/9j/4AAQSkZJRgABAQ';
const ANSWER = { w: 2000, h: 3000, lines: [{ text: 'LAIT DEMI ECREME 1L', k: 0, b: [10, 10, 200, 40], p: null, words: [] }, { text: '1,350', k: 1, b: null, p: null, words: [] }] };

/** A WebView as far as photos go: createImageBitmap of a w × h picture (or a failure), a canvas recording what is drawn. */
function webview(opts) {
  opts = opts || {};
  const seen = { canvases: [], closed: 0, drawn: [], urls: [] };
  globalThis.createImageBitmap = opts.noBitmap ? undefined : function (file, o) {
    seen.bitmapOpts = o;
    if (opts.badBitmap) return Promise.reject(new Error('cannot decode'));
    return Promise.resolve({ width: opts.w || 3000, height: opts.h || 1500, close() { seen.closed++; } });
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const c = {
        width: 0, height: 0,
        getContext() { return { fillRect() {}, drawImage(src, x, y, w, h) { if (opts.drawThrows) throw new Error('tainted'); seen.drawn.push({ w, h, cw: c.width, ch: c.height, closedBefore: seen.closed }); } }; },
        toDataURL(type, q) { seen.encoded = { type, q, closedBefore: seen.closed }; return opts.dataUrl !== undefined ? opts.dataUrl : 'data:image/jpeg;base64,' + B64; }
      };
      seen.canvases.push(c);
      return c;
    }
  };
  globalThis.Image = function () {
    const img = { naturalWidth: 0, naturalHeight: 0, removeAttribute() {} };
    Object.defineProperty(img, 'src', { set(u) { seen.urls.push(u); setImmediate(() => { if (opts.badImage) img.onerror(); else { img.naturalWidth = opts.w || 800; img.naturalHeight = opts.h || 600; img.onload(); } }); } });
    return img;
  };
  URL.createObjectURL = function () { return 'blob:test-1'; };
  URL.revokeObjectURL = function (u) { seen.revoked = u; };
  return seen;
}
/** The phone app: recognizeText answers at once with refusal (or 'queued'), then TS.bridge._done with meta and body. */
function phone(o) {
  o = o || {};
  const calls = [];
  globalThis.TuniSmartNative = {
    recognizeText(id, b64) {
      calls.push({ id, b64 });
      if (o.refusal) return o.refusal;
      setImmediate(() => TS.bridge._done(id, o.meta || { status: 200 }, o.body !== undefined ? o.body : JSON.stringify(ANSWER)));
      return 'queued';
    }
  };
  return calls;
}
function offPhone() { delete globalThis.TuniSmartNative; }
const FILE = { name: 'receipt.jpg', type: 'image/jpeg', size: 1000 };

test('OC1: loads in Node and in the page as TS.ocr, also as module.exports', () => {
  assert.equal(exported, O);
  ['available', 'readFile', 'message'].forEach((k) => assert.equal(typeof O[k], 'function', k));
  assert.equal(O.MAX_SIDE, 2400);
  assert.equal(O.QUALITY, 0.9);
  assert.equal(O.WAIT_MS, 60000);
});

test('OC2: available() only when the phone app has recognizeText (not in a browser, not in an older app)', () => {
  offPhone();
  assert.equal(O.available(), false);
  globalThis.TuniSmartNative = { fetchText() {} };
  assert.equal(O.available(), false);
  phone();
  assert.equal(O.available(), true);
  offPhone();
});

test('OC3: without the phone app, readFile says so in words, and nothing is drawn', async () => {
  offPhone();
  const seen = webview();
  const r = await O.readFile(FILE);
  assert.deepEqual(r, { ok: false, error: 'unavailable', message: 'Reading photos does not work on this phone — enter the amounts yourself' });
  assert.equal(seen.canvases.length, 0);
  const t = await O.readFile(FILE, { kind: 'tag' });
  assert.equal(t.message, 'Reading photos does not work on this phone — enter the price yourself');
});

test('OC4: a large photo goes as a JPEG of at most 2400 px (quality 0.9, base64 without its prefix), upright, and its answer is read', async () => {
  const seen = webview({ w: 3000, h: 1500 });
  const calls = phone();
  const waits = [];
  const call = TS.bridge.call;
  TS.bridge.call = function (start, ms, cancel) { waits.push(ms); return call(start, ms, cancel); };
  try {
    const r = await O.readFile(FILE);
    assert.equal(r.ok, true);
    assert.deepEqual(r.ocr, { w: 2000, h: 3000, lines: ANSWER.lines });
    assert.deepEqual(seen.bitmapOpts, { imageOrientation: 'from-image' });
    assert.deepEqual(seen.drawn, [{ w: 2400, h: 1200, cw: 2400, ch: 1200, closedBefore: 0 }]);
    assert.deepEqual(seen.encoded, { type: 'image/jpeg', q: 0.9, closedBefore: 1 }, 'the full-size picture is released before the JPEG is made');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].b64, B64);
    assert.match(calls[0].id, /^[A-Za-z0-9_-]{1,64}$/);
    assert.deepEqual(waits, [60000]);
    assert.equal(seen.canvases[0].width, 0, 'the canvas is emptied once encoded');
    assert.equal(seen.closed, 1);
    assert.equal(O._busy(), false);
  } finally { TS.bridge.call = call; offPhone(); }
});

test('OC5: a small photo keeps its size; a tall one is scaled by its height', async () => {
  let seen = webview({ w: 640, h: 480 });
  phone();
  try {
    assert.equal((await O.readFile(FILE)).ok, true);
    assert.deepEqual(seen.drawn.map((d) => [d.w, d.h]), [[640, 480]]);
    seen = webview({ w: 1800, h: 4800 });
    assert.equal((await O.readFile(FILE)).ok, true);
    assert.deepEqual(seen.drawn.map((d) => [d.w, d.h]), [[900, 2400]]);
  } finally { offPhone(); }
});

test('OC6: without createImageBitmap (or when it fails) the photo is decoded by an <img>, and its object URL revoked', async () => {
  let seen = webview({ noBitmap: true, w: 800, h: 600 });
  phone();
  try {
    assert.equal((await O.readFile(FILE)).ok, true);
    assert.deepEqual(seen.drawn.map((d) => [d.w, d.h]), [[800, 600]]);
    assert.equal(seen.revoked, 'blob:test-1');
    seen = webview({ badBitmap: true, badImage: true });
    const r = await O.readFile(FILE);
    assert.deepEqual(r, { ok: false, error: 'bad_image', message: 'This photo could not be opened — take it again or choose another one' });
    assert.equal(seen.revoked, 'blob:test-1');
  } finally { offPhone(); }
});

test('OC7: a photo that cannot be drawn or encoded is a bad image, and nothing is sent', async () => {
  const calls = phone();
  try {
    webview({ drawThrows: true });
    assert.equal((await O.readFile(FILE)).error, 'bad_image');
    const seen = webview({ dataUrl: 'data:,' });
    assert.equal((await O.readFile(FILE)).error, 'bad_image');
    assert.equal(seen.closed, 1, 'the decoded picture is released on every path');
    assert.equal((await O.readFile(null)).error, 'bad_image');
    assert.equal(calls.length, 0);
  } finally { offPhone(); }
});

test('OC8: every refusal and failure of the phone app becomes a short message', async () => {
  webview({ w: 100, h: 100 });
  const cases = [
    [{ refusal: 'busy' }, 'busy', 'Still reading the last photo — try again in a moment'],
    [{ refusal: 'too_large' }, 'too_large', 'This photo is too large to read — take it again or choose a smaller one'],
    [{ refusal: 'not_app_page' }, 'not_app_page', 'Photos can be read only in the TuniSmart app'],
    [{ refusal: 'bad_request' }, 'bad_request', 'Couldn’t read the text — try again with the whole receipt flat and well lit'],
    [{ refusal: 'error' }, 'error', 'Couldn’t read the text — try again with the whole receipt flat and well lit'],
    [{ meta: { status: 0, error: 'bad_image' }, body: null }, 'bad_image', 'This photo could not be opened — take it again or choose another one'],
    [{ meta: { status: 0, error: 'no_memory' }, body: null }, 'no_memory', 'Not enough memory on the phone to read this photo — close other apps and try again'],
    [{ meta: { status: 0, error: 'unavailable' }, body: null }, 'unavailable', 'Reading photos does not work on this phone — enter the amounts yourself'],
    [{ meta: { status: 0, error: 'ocr_failed' }, body: null }, 'ocr_failed', 'Couldn’t read the text — try again with the whole receipt flat and well lit'],
    [{ meta: { status: 0 }, body: null }, 'error', 'Couldn’t read the text — try again with the whole receipt flat and well lit']
  ];
  try {
    for (const [o, code, text] of cases) {
      phone(o);
      assert.deepEqual(await O.readFile(FILE), { ok: false, error: code, message: text }, code);
    }
    phone({ meta: { status: 0, error: 'ocr_failed' }, body: null });
    assert.equal((await O.readFile(FILE, { kind: 'tag' })).message, 'Couldn’t read the text — try again with the whole price tag in the photo, sharp and well lit');
    assert.equal(O.message('timeout'), 'Reading the photo took too long — try again with the whole receipt flat and well lit');
  } finally { offPhone(); }
});

test('OC9: an answer with no text, or one that is not the expected JSON, is not passed on', async () => {
  webview({ w: 100, h: 100 });
  try {
    phone({ body: JSON.stringify({ w: 1, h: 1, lines: [{ text: '   ' }] }) });
    assert.deepEqual(await O.readFile(FILE), { ok: false, error: 'no_text', message: 'No text found on this photo — try again with the whole receipt flat and well lit' });
    phone({ body: '{"w":1,' });
    assert.equal((await O.readFile(FILE)).error, 'error');
    phone({ body: JSON.stringify({ w: 1, h: 1 }) });
    assert.equal((await O.readFile(FILE)).error, 'error');
    phone({ body: ANSWER });                      // an object (not a JSON text) is read as well
    assert.equal((await O.readFile(FILE)).ok, true);
  } finally { offPhone(); }
});

test('OC10: one photo at a time: a second one while the first is read is refused, then the next one goes', async () => {
  webview({ w: 100, h: 100 });
  phone();
  try {
    const first = O.readFile(FILE);
    assert.equal(O._busy(), true);
    assert.deepEqual(await O.readFile(FILE), { ok: false, error: 'busy', message: 'Still reading the last photo — try again in a moment' });
    assert.equal((await first).ok, true);
    assert.equal(O._busy(), false);
    assert.equal((await O.readFile(FILE)).ok, true);
  } finally { offPhone(); }
});

test('OC11: the answer reader keeps text lines only, at most 1500', () => {
  const lines = [{ text: 'A' }, null, { text: 5 }, 'B', { text: 'C', b: [1, 2, 3, 4] }];
  assert.deepEqual(O._readBody({ w: '10', h: 20, lines }), { w: 10, h: 20, lines: [{ text: 'A' }, { text: 'C', b: [1, 2, 3, 4] }] });
  const many = { w: 1, h: 1, lines: Array.from({ length: 1600 }, (x, i) => ({ text: 'L' + i })) };
  assert.equal(O._readBody(JSON.stringify(many)).lines.length, 1500);
  assert.equal(O._readBody('not json'), null);
  assert.equal(O._readBody(null), null);
});
