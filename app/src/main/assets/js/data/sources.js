/* TuniSmart — what each retailer publishes online, as found by the audit of 26/12/2026 (upgrade/audit-sources.md).
   The honest capability table behind the "Online prices" settings card, the item sheet and the feed states:
   prices 'auto' (read automatically), 'indicative' (published but "for information only") or 'none';
   promos 'auto', 'flyer' (only a flyer to open) or 'none'; branches 'retailer' (the retailer's own list) or 'osm';
   reads: what the app asks of that source's website (Settings › Online prices: its switch governs all of it).
   Nothing here is fetched: it describes the connectors in js/app/feeds/. list() ends with the community source (Open
   Prices: community true, not a shop) so that the settings can show it and switch it off like a shop's feed. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};

  var RETAILERS = [
    {
      id: 'aziza', name: 'Aziza', feed: 'aziza', prices: 'auto', promos: 'auto', branches: 'retailer',
      note: 'Prices of Aziza’s weekly catalogue (about 400 products a week, the same in every store), read from Aziza’s website with their dates. Card prices and one-day offers are marked. Weekend and event flyers are pictures only.',
      flyer: 'https://www.aziza.tn/catalogues-pdf',
      reads: 'its weekly catalogue with its pictures, the barcodes of matched products and its store list'
    },
    {
      id: 'carrefour', name: 'Carrefour', feed: 'carrefour', prices: 'none', promos: 'flyer', branches: 'retailer',
      note: 'Carrefour’s terms forbid systematic extraction from its website, so the app does not read its prices — add a price you saw. Its current flyers can be opened.',
      blocked: true, reads: 'its flyer list (once a day) and its store list — never its prices'
    },
    {
      id: 'mg', name: 'MG', feed: 'mg', prices: 'indicative', promos: 'flyer', branches: 'retailer',
      note: 'MG’s website shows a small range (mostly MG’s own brands) with prices “for information only”: they are marked as not verified. Promotions are only in MG’s catalogue pictures. Store list from MG’s website (2023).',
      flyer: 'https://mgcatalogue.tn/',
      reads: 'its website search (when you add, pick or check an item) with its pictures, and its store list'
    },
    {
      id: 'monoprix', name: 'Monoprix', feed: null, prices: 'none', promos: 'none', branches: 'osm',
      note: 'Monoprix’s website blocks automated reading — add a price you saw',
      blocked: true
    },
    {
      id: 'benyaghlane', name: 'Ben Yaghlane', feed: 'benyaghlane', prices: 'indicative', promos: 'online', branches: 'osm',
      note: 'The promotions of Ben Yaghlane’s online shop (shop.benyaghlane.tn), read twice a day: its price, its discount and the price after it. The site gives no dates, and stores may have other prices: they are website prices, indicative. Its other prices are not read — add one you saw.',
      reads: 'the promotions of its online shop, with their pictures'
    },
    {
      id: 'geant', name: 'Géant', feed: null, prices: 'none', promos: 'none', branches: 'osm',
      note: 'The terms of Géant’s online shop forbid automated reading of its prices — add a price you saw.', starter: false
    }
  ];
  var COMMUNITY = {
    id: 'openprices', name: 'Open Prices', feed: 'openprices', prices: 'community', promos: 'none', branches: 'none', community: true,
    note: 'Prices shared by shoppers on Open Prices (Open Food Facts, ODbL), found by barcode, with their date and shop. Always shown as old prices.',
    attribution: 'Prix communautaires : Open Prices / Open Food Facts (ODbL)', url: 'https://prices.openfoodfacts.org/',
    reads: 'community prices, by the barcodes of your products'
  };
  /** Other sources looked at, and why the app does not read them. */
  var NOTES = [
    { id: 'elmazraa', name: 'El Mazraa', text: 'Branch list only, no prices online.' },
    { id: 'glovo', name: 'Glovo', text: 'Not used: its terms are behind an anti-bot check.' },
    { id: 'commerce', name: 'Ministry of Trade', text: 'Regulated prices published in 2021: too old to use as current prices.' },
    { id: 'sotumag', name: 'SOTUMAG', text: 'Wholesale market prices; its website asks robots not to read them.' },
    { id: 'social', name: 'Facebook, Jumia, Yassir', text: 'No price list the app may read.' }
  ];

  function copy(o) { var out = {}; Object.keys(o).forEach(function (k) { out[k] = o[k]; }); return out; }

  TS.sources = {
    /** One entry per retailer: { id (= chain seller id), name, feed|null, prices, promos, branches, note, ... }, then the
        community source ({ id 'openprices', community: true, prices 'community' }, not a seller). */
    list: function () { return RETAILERS.map(copy).concat([copy(COMMUNITY)]); },
    /** The retailers only (the chain sellers). */
    retailers: function () { return RETAILERS.map(copy); },
    get: function (id) { var r = RETAILERS.filter(function (x) { return x.id === id; })[0] || (id === COMMUNITY.id ? COMMUNITY : null); return r ? copy(r) : null; },
    /** The community source (not a retailer): Open Prices. */
    community: function () { return copy(COMMUNITY); },
    notes: function () { return NOTES.map(copy); },
    /** The retailer id a feed reads ('' for the community feed). */
    retailerOf: function (feed) { var r = RETAILERS.filter(function (x) { return x.feed === feed; })[0]; return r ? r.id : ''; }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
