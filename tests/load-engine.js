// Loads the browser engine files into Node (they attach to globalThis.TS).
const path = require('path');
const base = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'js');
['core/util.js', 'engine/units.js', 'engine/catalog.js', 'engine/parse.js', 'engine/prices.js', 'engine/preferences.js',
  'engine/inventory.js', 'engine/trip.js', 'engine/optimizer.js', 'engine/bulk.js', 'engine/meals.js', 'engine/budget.js', 'engine/engine.js',
  'engine/synonyms.js', 'engine/search.js', 'engine/match.js', 'engine/promos.js', 'engine/scenarios.js', 'engine/receipt.js']
  .forEach((f) => require(path.join(base, f)));
module.exports = globalThis.TS;
