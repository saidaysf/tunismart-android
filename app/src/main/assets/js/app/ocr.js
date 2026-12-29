/* TuniSmart — text recognition of a photo by the Android app (track U).
   TS.ocr.available(): the phone app can read the text on a photo (TuniSmartNative.recognizeText: Google ML Kit, on the phone,
   offline). A desktop browser, or an app too old to have it, cannot: the photo screens are then not shown at all.
   TS.ocr.readFile(file, opts) → Promise of { ok: true, ocr } or { ok: false, error, message }, never rejected.
     - The photo is drawn upright on a canvas (EXIF orientation applied), its longest side at most 2400 px, and sent as a
       JPEG (quality 0.9, base64) to the phone app, which answers later through TS.bridge._done (60 s at most).
     - ocr = the app's answer { w, h, lines: [{ text, k, b, p, words }] } (CONTRACTS.md §1); TS.receipt reads it.
     - Every refusal or failure becomes a short message in plain English; opts.kind 'tag' words it for a price tag.
   Fast on a low-end phone: the decoded picture is released as soon as it is drawn, the canvas emptied once encoded, and an
   object URL revoked at once; nothing is kept after the call. One photo at a time. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var MAX_SIDE = 2400, QUALITY = 0.9, WAIT_MS = 60000, MAX_CHARS = 12000000, MAX_LINES = 1500;
  var running = false;

  function available() { return !!(TS.bridge && typeof TS.bridge.has === 'function' && TS.bridge.has('recognizeText')); }

  var HOW = { receipt: 'the whole receipt flat and well lit', tag: 'the whole price tag in the photo, sharp and well lit', flyer: 'the flyer page filling the picture, its prices sharp' };
  /** The message for a refusal or error code (native codes of CONTRACTS.md §1, the bridge's timeout, and this file's own). */
  function message(code, kind) {
    var how = HOW[kind] || HOW.receipt;
    switch (String(code || '')) {
      case 'busy': return 'Still reading the last photo — try again in a moment';
      case 'timeout': return 'Reading the photo took too long — try again with ' + how;
      case 'bad_image': return 'This photo could not be opened — take it again or choose another one';
      case 'too_large': return 'This photo is too large to read — take it again or choose a smaller one';
      case 'no_memory': return 'Not enough memory on the phone to read this photo — close other apps and try again';
      case 'unavailable': return 'Reading photos does not work on this phone — enter the ' + (kind === 'tag' ? 'price' : 'amounts') + ' yourself';
      case 'not_app_page': return 'Photos can be read only in the TuniSmart app';
      case 'no_text': return 'No text found on this photo — try again with ' + how;
      default: return 'Couldn’t read the text — try again with ' + how;
    }
  }

  /** The picture, decoded upright: createImageBitmap with the EXIF orientation, else an <img> (which applies it too). */
  function decode(file) {
    if (typeof root.createImageBitmap === 'function') {
      return root.createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) {
        return { src: bmp, w: bmp.width, h: bmp.height, release: function () { if (bmp.close) bmp.close(); } };
      }, function () { return viaImg(file); });
    }
    return viaImg(file);
  }
  function viaImg(file) {
    return new Promise(function (resolve, reject) {
      var img = new root.Image(), url;
      try { url = root.URL.createObjectURL(file); } catch (e) { reject(e); return; }
      img.onload = function () {
        root.URL.revokeObjectURL(url);
        resolve({ src: img, w: img.naturalWidth, h: img.naturalHeight, release: function () { img.onload = img.onerror = null; img.removeAttribute('src'); } });
      };
      img.onerror = function () { root.URL.revokeObjectURL(url); reject(new Error('bad_image')); };
      img.src = url;
    });
  }
  /** The photo as the base64 of a JPEG (no data: prefix), longest side ≤ 2400 px; null when it cannot be drawn. */
  function toBase64(file) {
    return decode(file).then(function (pic) {
      var c = null;
      try {
        if (!(pic.w > 0 && pic.h > 0)) return null;
        var scale = Math.min(1, MAX_SIDE / Math.max(pic.w, pic.h));
        var w = Math.max(1, Math.round(pic.w * scale)), h = Math.max(1, Math.round(pic.h * scale));
        c = root.document.createElement('canvas');
        c.width = w; c.height = h;
        var g = c.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); // a transparent screenshot reads as dark text on white, not on black
        g.drawImage(pic.src, 0, 0, w, h);
        pic.release(); pic = null; // the full-size picture goes before the JPEG is made
        var url = String(c.toDataURL('image/jpeg', QUALITY) || ''), comma = url.indexOf(',');
        return /^data:image\/(jpeg|png);base64,/.test(url) && comma > 0 && url.length > comma + 1 ? url.slice(comma + 1) : null;
      } catch (e) {
        return null;
      } finally {
        if (pic) pic.release();
        if (c) { c.width = 0; c.height = 0; } // the canvas memory goes back at once
      }
    });
  }
  /** The app's answer as { w, h, lines }: a JSON text (as the bridge delivers it) or an object; null when unusable. */
  function readBody(body) {
    var o = body;
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { return null; } }
    if (!o || typeof o !== 'object' || !Array.isArray(o.lines)) return null;
    var lines = o.lines.filter(function (l) { return l && typeof l === 'object' && typeof l.text === 'string'; }).slice(0, MAX_LINES);
    return { w: Number(o.w) || 0, h: Number(o.h) || 0, lines: lines };
  }
  function hasText(l) { return /\S/.test(l.text); }

  function readFile(file, opts) {
    var kind = opts && opts.kind === 'tag' ? 'tag' : 'receipt';
    function fail(code) { return { ok: false, error: code, message: message(code, kind) }; }
    if (!available()) return Promise.resolve(fail('unavailable'));
    if (!file) return Promise.resolve(fail('bad_image'));
    if (running) return Promise.resolve(fail('busy'));
    running = true;
    return Promise.resolve().then(function () { return toBase64(file); }).then(function (b64) {
      if (!b64) return fail('bad_image');
      if (b64.length > MAX_CHARS) return fail('too_large');
      return TS.bridge.call(function (N, id) { return N.recognizeText(id, b64); }, WAIT_MS).then(function (r) {
        var meta = (r && r.meta) || {};
        if (Number(meta.status) !== 200) return fail(String(meta.error || 'error'));
        var ocr = readBody(r.body);
        if (!ocr) return fail('error');
        if (!ocr.lines.some(hasText)) return fail('no_text');
        return { ok: true, ocr: ocr };
      });
    }, function () { return fail('bad_image'); }).then(function (res) { running = false; return res; }, function () { running = false; return fail('error'); });
  }

  TS.ocr = { available: available, readFile: readFile, message: message, MAX_SIDE: MAX_SIDE, QUALITY: QUALITY, WAIT_MS: WAIT_MS,
    /** For tests: the answer reader and whether a photo is being read. */
    _readBody: readBody, _busy: function () { return running; } };
  if (typeof module === 'object' && module.exports) module.exports = TS.ocr;
})(typeof globalThis !== 'undefined' ? globalThis : this);
