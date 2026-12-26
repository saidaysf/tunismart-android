/* TuniSmart engine — reference knowledge: categories, seller types, seasons, recipes.
   Contains NO prices. Prices only ever come from records the household enters or verifies. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);

  var CATEGORIES = [
    { key: 'produce', label: 'Fruit & vegetables', storage: 'fridge', food: true, unit: 'kg', shelfLifeDays: 7 },
    { key: 'meat', label: 'Meat', storage: 'fridge', food: true, unit: 'kg', shelfLifeDays: 3 },
    { key: 'poultry', label: 'Poultry & eggs', storage: 'fridge', food: true, unit: 'kg', shelfLifeDays: 3 },
    { key: 'fish', label: 'Fish', storage: 'fridge', food: true, unit: 'kg', shelfLifeDays: 2 },
    { key: 'dairy', label: 'Dairy', storage: 'fridge', food: true, unit: 'unit', shelfLifeDays: 10 },
    { key: 'bakery', label: 'Bread & bakery', storage: 'pantry', food: true, unit: 'unit', shelfLifeDays: 3 },
    { key: 'pantry', label: 'Pantry', storage: 'pantry', food: true, unit: 'unit', shelfLifeDays: 365 },
    { key: 'frozen', label: 'Frozen', storage: 'freezer', food: true, unit: 'unit', shelfLifeDays: 120 },
    { key: 'drinks', label: 'Drinks', storage: 'pantry', food: true, unit: 'unit', shelfLifeDays: 180 },
    { key: 'cleaning', label: 'Cleaning', storage: 'cleaning', food: false, unit: 'unit', shelfLifeDays: 730 },
    { key: 'household', label: 'Household', storage: 'household', food: false, unit: 'unit', shelfLifeDays: 1500 },
    { key: 'personal', label: 'Personal care', storage: 'personal', food: false, unit: 'unit', shelfLifeDays: 730 },
    { key: 'cat', label: 'Cat supplies', storage: 'cat', food: false, unit: 'unit', shelfLifeDays: 180 },
    { key: 'other', label: 'Other', storage: 'pantry', food: false, unit: 'unit', shelfLifeDays: 365 }
  ];
  var CAT = {};
  CATEGORIES.forEach(function (c) { CAT[c.key] = c; });

  var LOCATIONS = [
    { key: 'pantry', label: 'Pantry' }, { key: 'fridge', label: 'Refrigerator' }, { key: 'freezer', label: 'Freezer' },
    { key: 'cleaning', label: 'Cleaning supplies' }, { key: 'household', label: 'Household supplies' },
    { key: 'personal', label: 'Personal care' }, { key: 'cat', label: 'Cat supplies' }
  ];

  var SELLER_TYPES = [
    { key: 'supermarket', label: 'Supermarket' }, { key: 'souk', label: 'Souk / weekly market' },
    { key: 'produce', label: 'Fruit & veg shop' }, { key: 'droguerie', label: 'Droguerie (cleaning)' },
    { key: 'butcher', label: 'Butcher' }, { key: 'poultry', label: 'Poultry shop' }, { key: 'fish', label: 'Fishmonger' },
    { key: 'bulk', label: 'Bulk / attar' }, { key: 'wholesale', label: 'Wholesaler' }, { key: 'local', label: 'Local shop' },
    { key: 'online', label: 'Online retailer' }
  ];

  /** Starting sellers. Distances are unknown until the household sets them. */
  var DEFAULT_SELLERS = [
    { id: 'carrefour', name: 'Carrefour', type: 'supermarket', pluxee: true, convenient: true },
    { id: 'aziza', name: 'Aziza', type: 'supermarket', pluxee: true },
    { id: 'mg', name: 'MG', type: 'supermarket', pluxee: true },
    { id: 'monoprix', name: 'Monoprix', type: 'supermarket', pluxee: true },
    { id: 'benyaghlane', name: 'Ben Yaghlane', type: 'supermarket', pluxee: false },
    { id: 'souk', name: 'Weekly souk', type: 'souk', pluxee: false },
    { id: 'produce', name: 'Fruit & veg shop', type: 'produce', pluxee: false },
    { id: 'droguerie', name: 'Droguerie', type: 'droguerie', pluxee: false },
    { id: 'butcher', name: 'Butcher', type: 'butcher', pluxee: false },
    { id: 'poultry', name: 'Poultry shop', type: 'poultry', pluxee: false },
    { id: 'fish', name: 'Fishmonger', type: 'fish', pluxee: false },
    { id: 'attar', name: 'Attar (spices & bulk)', type: 'bulk', pluxee: false },
    { id: 'cremerie', name: 'Crèmerie', type: 'local', pluxee: false }
  ];

  /* Keyword -> category. Order matters: first match wins (cat food before "food", cleaning vinegar before vinegar...). */
  var KEYWORDS = [
    ['cat', 'litter', ['litiere', 'litter', 'cat litter', 'sable chat', 'سيليكا']],
    ['cat', 'treats', ['friandise chat', 'cat treat', 'cat treats', 'dreamies', 'catisfactions']],
    ['cat', 'wet', ['pate chat', 'patee chat', 'wet cat food', 'sachet chat', 'cat pouch', 'felix', 'gourmet gold', 'sheba']],
    ['cat', 'dry', ['croquette', 'croquettes', 'dry cat food', 'cat food', 'nourriture chat', 'whiskas', 'friskies', 'purina', 'royal canin', 'kitekat', 'cat chow', 'pro plan']],
    ['cat', 'hygiene', ['shampoing chat', 'anti puce', 'antipuce', 'flea', 'vermifuge', 'dewormer', 'cat shampoo']],
    ['cleaning', 'laundry', ['lessive', 'laundry', 'detergent', 'ariel', 'omo', 'dixan', 'persil lessive', 'skip', 'tide', 'adoucissant', 'softener', 'lenor', 'soupline']],
    ['cleaning', 'dish', ['liquide vaisselle', 'dishwashing', 'dish soap', 'washing up', 'pril', 'fairy', 'judy', 'vaisselle']],
    ['cleaning', 'bleach', ['javel', 'eau de javel', 'bleach', 'chlore', 'جافال']],
    ['cleaning', 'floor', ['nettoyant sol', 'floor cleaner', 'serpilliere', 'mop', 'raclette', 'squeegee', 'balai', 'broom', 'pelle', 'dustpan', 'seau']],
    ['cleaning', 'surface', ['nettoyant', 'cleaner', 'ajax', 'mr propre', 'degraissant', 'degreaser', 'multi surface', 'vitre', 'glass cleaner', 'desinfectant', 'disinfectant', 'detartrant', 'vinaigre blanc', 'white vinegar', 'harpic', 'wc']],
    ['cleaning', 'tools', ['eponge', 'sponge', 'gant menage', 'gloves', 'microfibre', 'microfiber', 'lavette', 'chiffon', 'cloth', 'brosse menage', 'scrub brush']],
    ['household', '', ['sac poubelle', 'sacs poubelle', 'bin bag', 'bin bags', 'garbage bag', 'trash bag', 'papier toilette', 'toilet paper', 'papier hygienique',
      'essuie tout', 'paper towel', 'kitchen roll', 'mouchoir', 'mouchoirs', 'tissue', 'tissues', 'lilas', 'aluminium', 'foil', 'film alimentaire', 'cling film',
      'bougie', 'candle', 'piles', 'battery', 'batteries', 'allumette', 'allumettes', 'briquet', 'ampoule', 'light bulb', 'serviette de table', 'napkin']],
    ['personal', '', ['shampoo', 'shampooing', 'savon', 'soap', 'gel douche', 'shower gel', 'dentifrice', 'toothpaste', 'brosse a dent', 'toothbrush',
      'deodorant', 'rasoir', 'razor', 'serviette hygienique', 'sanitary', 'tampon', 'coton', 'cotton', 'creme hydratante', 'moisturiser', 'moisturizer',
      'body lotion', 'couche', 'diaper', 'apres shampoing', 'conditioner']],
    ['poultry', 'eggs', ['oeuf', 'oeufs', 'egg', 'eggs', 'بيض']],
    ['poultry', '', ['poulet', 'chicken', 'dinde', 'turkey', 'escalope', 'blanc de poulet', 'cuisse', 'pilon', 'drumstick', 'دجاج']],
    ['fish', '', ['poisson', 'fish', 'sardine', 'sardines', 'dorade', 'loup', 'pageot', 'crevette', 'shrimp', 'prawn', 'calamar', 'squid', 'poulpe', 'octopus',
      'merlan', 'maquereau', 'mackerel', 'saumon', 'salmon', 'rouget', 'thon frais', 'سمك']],
    ['meat', '', ['viande', 'meat', 'beef', 'boeuf', 'agneau', 'lamb', 'mouton', 'mutton', 'veau', 'veal', 'merguez', 'kefta', 'hachee', 'minced', 'mince',
      'steak', 'kaddid', 'foie', 'liver', 'لحم']],
    ['dairy', '', ['lait', 'milk', 'yaourt', 'yogurt', 'yoghurt', 'fromage', 'cheese', 'ricotta', 'beurre', 'butter', 'creme fraiche', 'cream', 'lben', 'leben',
      'rayeb', 'jben', 'mozzarella', 'gruyere', 'emmental', 'feta', 'parmesan', 'vitalait', 'delice', 'soy milk', 'حليب', 'ياغرت']],
    ['bakery', '', ['pain', 'bread', 'baguette', 'tabouna', 'mlewi', 'malsouka', 'brick', 'feuille de brick', 'croissant', 'tortilla', 'wrap', 'wraps', 'pita',
      'biscotte', 'brioche', 'khobz', 'fonds de tarte', 'fond de tarte', 'barquette', 'خبز']],
    ['frozen', '', ['surgele', 'surgeles', 'frozen', 'glace', 'ice cream', 'congele']],
    ['drinks', '', ['eau minerale', 'water', 'jus', 'juice', 'soda', 'coca', 'boga', 'limonade', 'safia', 'sabrine', 'marwa', 'cafe', 'coffee', 'nescafe',
      'the vert', 'the noir', 'tea', 'ceylon', 'tisane', 'hot chocolate', 'chocolat chaud', 'cacao', 'eau']],
    ['produce', '', ['tomate', 'tomato', 'pomme de terre', 'potato', 'oignon', 'onion', 'ail', 'garlic', 'carotte', 'carrot', 'poivron', 'bell pepper', 'piment',
      'chili', 'courgette', 'zucchini', 'aubergine', 'eggplant', 'concombre', 'cucumber', 'salade', 'lettuce', 'laitue', 'epinard', 'spinach', 'blette', 'chard',
      'chou', 'cabbage', 'chou fleur', 'cauliflower', 'brocoli', 'broccoli', 'fenouil', 'fennel', 'celeri', 'celery', 'persil', 'parsley', 'coriandre', 'coriander',
      'menthe', 'mint', 'citron', 'lemon', 'lime', 'orange', 'maltaise', 'clementine', 'mandarine', 'pomme', 'apple', 'poire', 'pear', 'banane', 'banana',
      'raisin', 'grape', 'fraise', 'strawberry', 'pasteque', 'watermelon', 'melon', 'peche', 'peach', 'nectarine', 'abricot', 'apricot', 'prune', 'plum',
      'figue', 'fig', 'datte', 'date', 'deglet', 'grenade', 'pomegranate', 'kaki', 'persimmon', 'coing', 'quince', 'citrouille', 'courge', 'pumpkin', 'potiron',
      'navet', 'turnip', 'betterave', 'beet', 'beetroot', 'artichaut', 'artichoke', 'petit pois', 'peas', 'feve', 'broad bean', 'haricot vert', 'green bean',
      'gnaouia', 'gombo', 'okra', 'patate douce', 'sweet potato', 'avocat', 'avocado', 'nefle', 'loquat', 'figue de barbarie', 'prickly pear', 'hindi', 'cerise', 'cherry',
      'radis', 'radish', 'poireau', 'leek', 'champignon', 'mushroom', 'pepper', 'peppers', 'green pepper', 'red pepper', 'طماطم', 'بطاطا', 'بصل', 'فلفل', 'برتقال', 'تفاح']],
    ['pantry', '', ['riz', 'rice', 'pate', 'pates', 'pasta', 'spaghetti', 'macaroni', 'couscous', 'frik', 'farine', 'flour', 'semoule', 'semolina', 'sucre', 'sugar',
      'sel', 'salt', 'huile', 'oil', 'olive', 'vinaigre', 'vinegar', 'concentre', 'tomato paste', 'harissa', 'epice', 'spice', 'cumin', 'carvi', 'caraway', 'paprika',
      'curcuma', 'turmeric', 'poivre noir', 'black pepper', 'tabel', 'lentille', 'lentil', 'pois chiche', 'chickpea', 'haricot blanc', 'white bean', 'loubia',
      'thon', 'tuna', 'conserve', 'canned', 'miel', 'honey', 'confiture', 'jam', 'chocolat', 'chocolate', 'maestro', 'avoine', 'oat', 'oats', 'cereale', 'cereal',
      'flocon', 'noix', 'nut', 'nuts', 'amande', 'almond', 'cacahuete', 'peanut', 'graine', 'seed', 'levure', 'yeast', 'biscuit', 'chips', 'halva', 'chamia',
      'bsissa', 'zgougou', 'sirop', 'syrup', 'maple', 'ketchup', 'mayonnaise', 'moutarde', 'mustard', 'bouillon', 'cube', 'زيت', 'سكر', 'ارز', 'كسكسي', 'هريسة',
      'poivre', 'poivre blanc', 'white pepper', 'cayenne', 'cayenne pepper', 'peppercorn', 'stock cube', 'chicken stock', 'beef stock', 'vegetable stock',
      'bouillon cube', 'cube bouillon', 'maggi']]
  ];
  var KEYWORD_INDEX = KEYWORDS.map(function (row) {
    return { cat: row[0], sub: row[1], keys: row[2].map(function (k) { return U.key(k); }) };
  });

  /** Guess category/subtype from a product name. The longest matching keyword wins
      ("tomato paste" beats "tomato", "eau de javel" beats "eau"). */
  function classify(name) {
    var k = ' ' + U.key(name) + ' ';
    var best = null;
    for (var i = 0; i < KEYWORD_INDEX.length; i++) {
      var row = KEYWORD_INDEX[i];
      for (var j = 0; j < row.keys.length; j++) {
        var kw = row.keys[j];
        if (kw && k.indexOf(' ' + kw + ' ') !== -1 && (!best || kw.length > best.len)) best = { len: kw.length, category: row.cat, subtype: row.sub };
      }
    }
    return best ? { category: best.category, subtype: best.subtype } : { category: 'other', subtype: '' };
  }

  /** Typical Tunisian season (guidance, not prices). Month 1-12 -> produce keys. */
  var SEASONS = {
    1: ['orange', 'clementine', 'mandarine', 'citron', 'datte', 'pomme', 'fenouil', 'chou fleur', 'chou', 'carotte', 'navet', 'epinard', 'blette', 'laitue', 'celeri', 'poireau', 'betterave', 'pomme de terre', 'oignon', 'courge'],
    2: ['orange', 'maltaise', 'citron', 'fraise', 'artichaut', 'petit pois', 'feve', 'fenouil', 'chou fleur', 'carotte', 'epinard', 'blette', 'laitue', 'navet', 'poireau', 'pomme de terre', 'oignon'],
    3: ['maltaise', 'orange', 'citron', 'fraise', 'artichaut', 'petit pois', 'feve', 'fenouil', 'carotte', 'laitue', 'epinard', 'blette', 'pomme de terre', 'oignon'],
    4: ['maltaise', 'fraise', 'nefle', 'artichaut', 'petit pois', 'feve', 'pomme de terre', 'courgette', 'laitue', 'carotte', 'oignon'],
    5: ['fraise', 'nefle', 'cerise', 'abricot', 'courgette', 'concombre', 'tomate', 'haricot vert', 'pomme de terre', 'poivron', 'oignon'],
    6: ['abricot', 'peche', 'prune', 'melon', 'pasteque', 'tomate', 'poivron', 'courgette', 'concombre', 'aubergine', 'haricot vert', 'pomme de terre', 'oignon'],
    7: ['pasteque', 'melon', 'peche', 'nectarine', 'figue', 'raisin', 'figue de barbarie', 'tomate', 'poivron', 'aubergine', 'courgette', 'gnaouia', 'concombre'],
    8: ['figue', 'raisin', 'figue de barbarie', 'melon', 'pasteque', 'peche', 'poire', 'tomate', 'poivron', 'aubergine', 'gnaouia'],
    9: ['raisin', 'figue', 'grenade', 'poire', 'pomme', 'datte', 'tomate', 'poivron', 'aubergine', 'gnaouia', 'courge'],
    10: ['datte', 'grenade', 'pomme', 'coing', 'kaki', 'courge', 'patate douce', 'chou fleur', 'fenouil', 'epinard', 'poivron', 'pomme de terre'],
    11: ['datte', 'orange', 'clementine', 'grenade', 'kaki', 'coing', 'chou fleur', 'chou', 'fenouil', 'carotte', 'navet', 'epinard', 'blette', 'courge'],
    12: ['orange', 'clementine', 'mandarine', 'datte', 'kaki', 'citron', 'chou fleur', 'chou', 'fenouil', 'carotte', 'navet', 'epinard', 'blette', 'celeri', 'courge', 'pomme de terre']
  };
  /* English / alternative names -> season keys. */
  var SEASON_SYNONYMS = {
    tomato: 'tomate', potato: 'pomme de terre', onion: 'oignon', carrot: 'carotte', 'bell pepper': 'poivron', pepper: 'poivron', peppers: 'poivron',
    zucchini: 'courgette', eggplant: 'aubergine', cucumber: 'concombre', lettuce: 'laitue', spinach: 'epinard', chard: 'blette', cabbage: 'chou',
    cauliflower: 'chou fleur', fennel: 'fenouil', celery: 'celeri', lemon: 'citron', clementines: 'clementine', apple: 'pomme', pear: 'poire',
    grapes: 'raisin', grape: 'raisin', strawberry: 'fraise', watermelon: 'pasteque', peach: 'peche', apricot: 'abricot', plum: 'prune', fig: 'figue',
    dates: 'datte', date: 'datte', pomegranate: 'grenade', persimmon: 'kaki', quince: 'coing', pumpkin: 'courge', citrouille: 'courge', potiron: 'courge',
    turnip: 'navet', beetroot: 'betterave', beet: 'betterave', artichoke: 'artichaut', peas: 'petit pois', 'broad bean': 'feve', 'green bean': 'haricot vert',
    okra: 'gnaouia', gombo: 'gnaouia', 'sweet potato': 'patate douce', loquat: 'nefle', 'prickly pear': 'figue de barbarie', hindi: 'figue de barbarie',
    cherry: 'cerise', leek: 'poireau', mandarin: 'mandarine', orange: 'orange', maltaise: 'maltaise', nectarine: 'nectarine', melon: 'melon'
  };
  var SEASON_LABELS = {
    orange: 'Oranges', clementine: 'Clementines', mandarine: 'Mandarins', citron: 'Lemons', datte: 'Dates', pomme: 'Apples', fenouil: 'Fennel',
    'chou fleur': 'Cauliflower', chou: 'Cabbage', carotte: 'Carrots', navet: 'Turnips', epinard: 'Spinach', blette: 'Chard', laitue: 'Lettuce',
    celeri: 'Celery', poireau: 'Leeks', betterave: 'Beetroot', 'pomme de terre': 'Potatoes', oignon: 'Onions', courge: 'Pumpkin', maltaise: 'Maltaise oranges',
    fraise: 'Strawberries', artichaut: 'Artichokes', 'petit pois': 'Peas', feve: 'Broad beans', nefle: 'Loquats', courgette: 'Courgettes', cerise: 'Cherries',
    abricot: 'Apricots', concombre: 'Cucumbers', tomate: 'Tomatoes', 'haricot vert': 'Green beans', poivron: 'Peppers', peche: 'Peaches', prune: 'Plums',
    melon: 'Melon', pasteque: 'Watermelon', aubergine: 'Aubergines', nectarine: 'Nectarines', figue: 'Figs', raisin: 'Grapes',
    'figue de barbarie': 'Prickly pears', gnaouia: 'Okra', poire: 'Pears', grenade: 'Pomegranates', coing: 'Quinces', kaki: 'Persimmons', 'patate douce': 'Sweet potatoes'
  };

  /* Season keys that are fruit (the rest are vegetables). */
  var FRUITS = { orange: 1, clementine: 1, mandarine: 1, citron: 1, datte: 1, pomme: 1, maltaise: 1, fraise: 1, raisin: 1, figue: 1, pasteque: 1, melon: 1,
    peche: 1, abricot: 1, grenade: 1, kaki: 1, poire: 1, banane: 1, cerise: 1, nefle: 1, prune: 1, coing: 1, nectarine: 1, 'figue de barbarie': 1 };
  /* Produce worth keeping when it is cheap: freezing needs a freezer, sauce / jam / preserved lemons do not. */
  var PRESERVE = {
    tomate: { kind: 'sauce', text: 'make tomato sauce' }, poivron: { kind: 'freeze', text: 'grill and freeze some' },
    'petit pois': { kind: 'freeze', text: 'shell and freeze some' }, feve: { kind: 'freeze', text: 'shell and freeze some' },
    artichaut: { kind: 'freeze', text: 'freeze the hearts' }, 'haricot vert': { kind: 'freeze', text: 'blanch and freeze some' },
    fraise: { kind: 'jam', text: 'make jam' }, abricot: { kind: 'jam', text: 'make jam' }, figue: { kind: 'jam', text: 'make jam' },
    coing: { kind: 'jam', text: 'make quince paste' }, prune: { kind: 'jam', text: 'make jam' }, citron: { kind: 'preserve', text: 'preserve lemons in salt' }
  };

  function seasonKey(name) {
    var k = U.key(name);
    var keys = Object.keys(SEASON_LABELS).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < keys.length; i++) if ((' ' + k + ' ').indexOf(' ' + U.key(keys[i]) + ' ') !== -1) return keys[i];
    var syn = Object.keys(SEASON_SYNONYMS).sort(function (a, b) { return b.length - a.length; });
    for (var j = 0; j < syn.length; j++) if ((' ' + k + ' ').indexOf(' ' + U.key(syn[j]) + ' ') !== -1) return SEASON_SYNONYMS[syn[j]];
    return null;
  }
  function inSeason(name, month) {
    var key = seasonKey(name);
    if (!key) return null; // unknown
    return (SEASONS[month] || []).indexOf(key) !== -1;
  }

  /* Economical starter recipes for 2 adults. Quantities per recipe (2 servings unless stated). */
  var STARTER_RECIPES = [
    { id: 'r_ojja', name: 'Ojja (eggs, tomato & pepper)', servings: 2, protein: 'eggs', tags: ['tunisian', 'veg'],
      ingredients: [['Eggs', 4, 'unit'], ['Tomatoes', 0.4, 'kg'], ['Peppers', 0.2, 'kg'], ['Garlic', 0.02, 'kg'], ['Harissa', 0.02, 'kg'], ['Olive oil', 0.03, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_lablabi', name: 'Lablabi', servings: 2, protein: 'legumes', tags: ['tunisian'],
      ingredients: [['Chickpeas', 0.25, 'kg'], ['Garlic', 0.02, 'kg'], ['Cumin', 0.01, 'kg'], ['Olive oil', 0.04, 'l'], ['Bread', 1, 'unit'], ['Eggs', 2, 'unit'], ['Harissa', 0.02, 'kg']] },
    { id: 'r_loubia', name: 'Loubia (white bean stew)', servings: 2, protein: 'legumes', tags: ['tunisian'],
      ingredients: [['White beans', 0.25, 'kg'], ['Double concentré de tomate', 0.06, 'kg'], ['Onions', 0.15, 'kg'], ['Garlic', 0.02, 'kg'], ['Olive oil', 0.03, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_adas', name: 'Lentil stew (adas)', servings: 2, protein: 'legumes', tags: ['tunisian', 'veg'],
      ingredients: [['Lentils', 0.25, 'kg'], ['Onions', 0.15, 'kg'], ['Carrots', 0.2, 'kg'], ['Double concentré de tomate', 0.04, 'kg'], ['Cumin', 0.005, 'kg'], ['Olive oil', 0.03, 'l']] },
    { id: 'r_couscous', name: 'Chicken couscous with vegetables', servings: 2, protein: 'poultry', tags: ['tunisian', 'veg'],
      ingredients: [['Couscous', 0.3, 'kg'], ['Chicken', 0.4, 'kg'], ['Carrots', 0.25, 'kg'], ['Pumpkin', 0.3, 'kg'], ['Turnips', 0.2, 'kg'], ['Chickpeas', 0.08, 'kg'], ['Onions', 0.1, 'kg'], ['Double concentré de tomate', 0.04, 'kg'], ['Olive oil', 0.03, 'l']] },
    { id: 'r_chorba', name: 'Chorba frik', servings: 2, protein: 'poultry', tags: ['tunisian'],
      ingredients: [['Chicken', 0.25, 'kg'], ['Frik', 0.1, 'kg'], ['Onions', 0.1, 'kg'], ['Double concentré de tomate', 0.04, 'kg'], ['Celery', 0.05, 'kg'], ['Olive oil', 0.03, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_makarouna', name: 'Makarouna bel salsa with chicken', servings: 2, protein: 'poultry', tags: ['tunisian'],
      ingredients: [['Pasta', 0.3, 'kg'], ['Chicken', 0.3, 'kg'], ['Double concentré de tomate', 0.05, 'kg'], ['Onions', 0.1, 'kg'], ['Garlic', 0.02, 'kg'], ['Harissa', 0.02, 'kg'], ['Olive oil', 0.03, 'l']] },
    { id: 'r_kafteji', name: 'Kafteji', servings: 2, protein: 'eggs', tags: ['tunisian', 'veg'],
      ingredients: [['Potatoes', 0.4, 'kg'], ['Peppers', 0.25, 'kg'], ['Pumpkin', 0.25, 'kg'], ['Eggs', 3, 'unit'], ['Tomatoes', 0.2, 'kg'], ['Sunflower oil', 0.1, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_mechouia', name: 'Salade mechouia with tuna & eggs', servings: 2, protein: 'fish', tags: ['tunisian', 'veg'],
      ingredients: [['Peppers', 0.4, 'kg'], ['Tomatoes', 0.3, 'kg'], ['Onions', 0.1, 'kg'], ['Garlic', 0.01, 'kg'], ['Tuna', 0.16, 'kg'], ['Eggs', 2, 'unit'], ['Olive oil', 0.03, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_sardines', name: 'Grilled sardines with salad', servings: 2, protein: 'fish', tags: ['veg'],
      ingredients: [['Sardines', 0.6, 'kg'], ['Lemons', 0.15, 'kg'], ['Tomatoes', 0.3, 'kg'], ['Cucumbers', 0.2, 'kg'], ['Onions', 0.1, 'kg'], ['Olive oil', 0.02, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_riz_djerbien', name: 'Riz djerbien', servings: 2, protein: 'poultry', tags: ['tunisian', 'veg'],
      ingredients: [['Rice', 0.3, 'kg'], ['Chicken', 0.3, 'kg'], ['Chard', 0.25, 'kg'], ['Chickpeas', 0.08, 'kg'], ['Onions', 0.1, 'kg'], ['Double concentré de tomate', 0.04, 'kg'], ['Olive oil', 0.03, 'l']] },
    { id: 'r_omelette', name: 'Potato & parsley omelette', servings: 2, protein: 'eggs', tags: ['veg'],
      ingredients: [['Eggs', 5, 'unit'], ['Potatoes', 0.3, 'kg'], ['Onions', 0.1, 'kg'], ['Parsley', 0.03, 'kg'], ['Fresh ricotta', 0.1, 'kg'], ['Olive oil', 0.03, 'l']] },
    { id: 'r_tbikha', name: 'Vegetable & chickpea tbikha', servings: 2, protein: 'legumes', tags: ['tunisian', 'veg'],
      ingredients: [['Courgettes', 0.3, 'kg'], ['Peppers', 0.2, 'kg'], ['Tomatoes', 0.3, 'kg'], ['Chickpeas', 0.15, 'kg'], ['Onions', 0.1, 'kg'], ['Olive oil', 0.03, 'l'], ['Bread', 1, 'unit']] },
    { id: 'r_roast', name: 'Roast chicken legs with potatoes & carrots', servings: 2, protein: 'poultry', tags: ['veg'],
      ingredients: [['Chicken', 0.6, 'kg'], ['Potatoes', 0.5, 'kg'], ['Carrots', 0.3, 'kg'], ['Onions', 0.1, 'kg'], ['Olive oil', 0.03, 'l']] },
    { id: 'r_fish_stew', name: 'Fish & potato stew (marka)', servings: 2, protein: 'fish', tags: ['tunisian'],
      ingredients: [['Fish', 0.5, 'kg'], ['Potatoes', 0.4, 'kg'], ['Double concentré de tomate', 0.04, 'kg'], ['Garlic', 0.02, 'kg'], ['Peppers', 0.1, 'kg'], ['Olive oil', 0.03, 'l']] }
  ];

  var api = {
    CATEGORIES: CATEGORIES, CAT: CAT, LOCATIONS: LOCATIONS, SELLER_TYPES: SELLER_TYPES, DEFAULT_SELLERS: DEFAULT_SELLERS,
    SEASONS: SEASONS, SEASON_LABELS: SEASON_LABELS, STARTER_RECIPES: STARTER_RECIPES, FRUITS: FRUITS, PRESERVE: PRESERVE,
    classify: classify, seasonKey: seasonKey, inSeason: inSeason,
    isFruit: function (seasonKeyName) { return !!FRUITS[seasonKeyName]; },
    category: function (key) { return CAT[key] || CAT.other; },
    isFood: function (key) { return !!(CAT[key] || CAT.other).food; },
    /** Essential items are never suggested as cuts (cat food, litter, hygiene…). */
    isEssential: function (product) {
      if (!product) return false;
      if (product.essential === true || product.essential === false) return product.essential;
      if (product.category === 'cat') return product.subtype !== 'treats';
      return true;
    },
    seasonalNow: function (month) {
      return (SEASONS[month] || []).map(function (k) { return { key: k, label: SEASON_LABELS[k] || k }; });
    }
  };
  TS.catalog = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
