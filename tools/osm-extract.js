#!/usr/bin/env node
/* TuniSmart — turns a raw Overpass answer (OpenStreetMap shops of Tunisia, the query in tools/osm-shops-tn.overpassql)
   into the small extract the app ships in app/src/main/assets/data/osm-shops-tn.json (read by js/app/branches.js only
   when the branch picker opens; never at start, never sent anywhere).

     node tools/osm-extract.js <raw-overpass.json> <out.json> [--max-kb 400]

   Kept per shop: the OSM element (type letter + id), its place (5 decimals, about 1 m), its name (and the Arabic name
   when it differs, and a Latin name when the main name is not in Latin letters), its brand, its kind (shop=* or
   marketplace), a short address and its opening hours when present. Nothing else (no phone, e-mail, website, operator
   or contributor data). Shops without any name or brand are left out, as the app leaves them out of its lists.
   The data date is the answer's osm3s.timestamp_osm_base. Data © OpenStreetMap contributors, ODbL 1.0. */
'use strict';
const fs = require('fs');

const FORMAT = 'tunismart-osm-shops/1';
const FIELDS = ['ref', 'lat', 'lng', 'name', 'ar', 'alt', 'brand', 'kind', 'addr', 'hours'];
const ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
const POULTRY = /poultry|chicken|volaille|poulet|دجاج/i;

// Spaces collapsed; zero-width spaces, word joiners and stray BOMs (seen in OSM names: "Magasin\u200b Général") removed.
function text(v) { return v === undefined || v === null ? '' : String(v).replace(/[\u200b\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim(); }
function firstOf(tags, keys) { for (const k of keys) { const v = text(tags[k]); if (v) return v; } return ''; }
function round5(x) { return Math.round(x * 1e5) / 1e5; }
function latin(s) { return /[A-Za-z\u00c0-\u024f]/.test(s); }

/** The short address the app shows: "12 Rue X, City" (house number and street, then suburb, city or place). */
function addressOf(tags) {
  const street = [text(tags['addr:housenumber']), text(tags['addr:street'])].filter(Boolean).join(' ');
  return [street, text(tags['addr:suburb']) || text(tags['addr:city']) || text(tags['addr:place'])].filter(Boolean).join(', ');
}

/** One Overpass element → a row (array in FIELDS order, trailing empty fields cut), or null when it is left out. */
function rowOf(el) {
  if (!el || !el.tags || !/^(node|way|relation)$/.test(el.type) || !(Number(el.id) > 0)) return null;
  const tags = el.tags;
  const lat = Number(el.lat !== undefined ? el.lat : el.center && el.center.lat);
  const lng = Number(el.lon !== undefined ? el.lon : el.center && el.center.lon);
  if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const name = firstOf(tags, ['name', 'name:fr', 'name:en', 'name:ar']);
  const brand = firstOf(tags, ['brand', 'brand:fr', 'brand:en', 'brand:ar']);
  if (!name && !brand) return null;
  const ar = text(tags['name:ar']) && text(tags['name:ar']) !== name ? text(tags['name:ar']) : '';
  // A main name with no Latin letters (Arabic): its French or English name too, for the search and the chain check.
  const lat2 = firstOf(tags, ['name:fr', 'name:en']);
  const alt = name && !latin(name) && lat2 && lat2 !== name ? lat2 : '';
  // A market first (a fish market is tagged amenity=marketplace and shop=seafood): the app files it as a souk.
  let kind = text(tags.amenity) === 'marketplace' ? 'marketplace' : text(tags.shop) || text(tags.amenity);
  if (kind === 'butcher' && POULTRY.test(text(tags.butcher))) kind = 'poultry';
  const row = [el.type[0] + el.id, round5(lat), round5(lng), name, ar, alt, brand, kind, addressOf(tags), text(tags.opening_hours)];
  while (row.length > 3 && row[row.length - 1] === '') row.pop();
  return row;
}

/** raw: an Overpass JSON answer. opts.date overrides the data date. Returns the extract object (see FORMAT). */
function extract(raw, opts) {
  opts = opts || {};
  const els = raw && Array.isArray(raw.elements) ? raw.elements : null;
  if (!els) throw new Error('not an Overpass JSON answer (no elements)');
  const date = text(opts.date) || text(raw.osm3s && raw.osm3s.timestamp_osm_base);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(date)) throw new Error('no data date (osm3s.timestamp_osm_base) — pass --date YYYY-MM-DDTHH:MM:SSZ');
  const seen = new Set();
  const rows = [];
  let left = 0;
  els.forEach((el) => {
    const r = rowOf(el);
    if (!r || seen.has(r[0])) { left++; return; }
    seen.add(r[0]);
    rows.push(r);
  });
  const order = { n: 0, w: 1, r: 2 };
  rows.sort((a, b) => order[a[0][0]] - order[b[0][0]] || Number(a[0].slice(1)) - Number(b[0].slice(1)));
  return {
    format: FORMAT, date: date, attribution: ATTRIBUTION, license: 'ODbL-1.0', licenseUrl: 'https://www.openstreetmap.org/copyright',
    source: 'OpenStreetMap, through the Overpass API (query: tools/osm-shops-tn.overpassql)',
    fields: FIELDS, count: rows.length, leftOut: left, rows: rows
  };
}

/** The file's text: one row per line (readable diffs), UTF-8. */
function toText(x) {
  const head = Object.assign({}, x);
  delete head.rows;
  const h = JSON.stringify(head);
  return h.slice(0, -1) + ',"rows":[\n' + x.rows.map((r) => JSON.stringify(r)).join(',\n') + '\n]}\n';
}

function main(argv) {
  const args = argv.slice(2), pos = [];
  let maxKb = 400, date = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max-kb') maxKb = Number(args[++i]);
    else if (args[i] === '--date') date = args[++i];
    else pos.push(args[i]);
  }
  if (pos.length !== 2) {
    process.stderr.write('usage: node tools/osm-extract.js <raw-overpass.json> <out.json> [--max-kb 400] [--date ISO]\n');
    return 2;
  }
  const raw = JSON.parse(fs.readFileSync(pos[0], 'utf8').replace(/^\uFEFF/, ''));
  const x = extract(raw, { date: date });
  const out = toText(x);
  const bytes = Buffer.byteLength(out, 'utf8');
  if (maxKb > 0 && bytes > maxKb * 1024) {
    process.stderr.write('extract is ' + Math.round(bytes / 1024) + ' KB, over the ' + maxKb + ' KB limit — not written\n');
    return 1;
  }
  fs.writeFileSync(pos[1], out, 'utf8');
  process.stdout.write(x.count + ' shops kept, ' + x.leftOut + ' left out (no name, no place or repeated), ' + Math.round(bytes / 1024) + ' KB, data of ' + x.date + '\n');
  return 0;
}

module.exports = { extract: extract, toText: toText, rowOf: rowOf, addressOf: addressOf, FIELDS: FIELDS, FORMAT: FORMAT, ATTRIBUTION: ATTRIBUTION };
if (require.main === module) process.exitCode = main(process.argv);
