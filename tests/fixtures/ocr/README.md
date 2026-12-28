Synthetic text-recognition results for tests/receipt.test.js (design D12).

They have the shape TuniSmartNative.recognizeText delivers (contract section 1): `{ w, h, lines: [{ text, k, b, p, words }] }`,
lines in ML Kit's block order, `b` = [left, top, right, bottom], `p` = corner points clockwise from the top-left.
Every shop, address, phone number, tax id and cashier is invented; chain names are real, product brands are invented
(except Délice and Vitalait, the contract's own examples). Nothing here was copied from a real receipt or label.

- build.js lays rows of text out as ML Kit would return them: boxes and corner points, a turned photo (skew), names and
  prices in separate blocks (columns), one line per printed row (merge), letters read for digits, jitter, and lines
  without boxes. `node tests/fixtures/ocr/build.js <name>` prints one fixture as JSON.
- receipts.js: 14 receipts (Monoprix, Carrefour Market and Express, Aziza, MG, Géant, Ben Yaghlane and a shop that is
  not a chain), each with what parseReceipt must read. tags.js: 12 shelf tags, each with what parseTag must read.
- receipt-sample.json (monoprix-basic) and tag-sample.json (tag-basic) are two clean fixtures written out, for browser
  checks that need a real recognition result; receipt.test.js checks they still match the builder.
