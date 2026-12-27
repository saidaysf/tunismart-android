/* TuniSmart engine — is this shop article the household's product? (pure; no DOM, no network)
   A product is a household need ("Lait"); a shop article is one exact item ("Lait demi-écrémé | DELICE | 1L").
   The rules are strict on purpose: a wrong match would put a wrong price on the household's product.
   - The article's head word (what it IS) must be one of the product's words: "Lait" never matches "Chocolat au lait"
     (a chocolate) nor "Pot à lait" (a jug); "Huile" never matches "Thon à l'huile" (a tuna).
   - The categories must agree once flavour complements are set aside ("Lait concentré sucré" is pantry, "Lait" dairy;
     "Jus d'orange" is still a juice).
   - Every word of the product's name must be in the article (French, English and Arabic through a small table).
   - "<head> de <something>" that is neither a flavour nor a type ("Lait de coco", "Eau de rose") is not the product.
   - (fix A2) A head that names several things (huile, crème, pâte, lait, eau, sucre, pain, café, sel) needs a first word
     the matcher knows ("Huile végétale", "Lait demi-écrémé"): "Huile kératine", "Crème dessert", "Café chicorée" are only
     possible matches. A fresh product is never a tin or a deli article ("Sardine à la tomate"). An article the shop sells
     as non-food is never a food staple, and the reverse (item.food, from the shop's own categories).
   The pure parts of IMG.score / brandIn / variantMarks / variantConflict / parseQty (images.js) are mirrored here so
   the engine tests can load them; images.js keeps its own copies. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util || (typeof require === 'function' ? require('../core/util.js') : null);
  var UNITS = TS.units || (typeof require === 'function' ? require('./units.js') : null);
  // Loaded before this file in the app and in load-engine.js; read at call time all the same.
  function CAT() { return TS.catalog || null; }
  function PREFS() { return TS.prefs || null; }

  /** score >= AUTO: the article is the product (a price may be attached without asking).
      POSSIBLE <= score < AUTO: shown as a possible match, never attached alone. */
  var AUTO = 0.8, POSSIBLE = 0.5;

  function list(s) { return s.split(' ').filter(Boolean); }
  function set(words, fn) { var o = {}; list(words).forEach(function (w) { o[fn ? fn(w) : w] = 1; }); return o; }

  // ---------- text ----------
  function latinDigits(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
      .replace(/[\u06f0-\u06f9]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); });
  }
  /** Lower case, accents removed, Arabic letter variants unified, punctuation collapsed to single spaces.
      Arabic presentation forms and Arabic-Indic digits become plain letters and digits. */
  function normalise(text) {
    var s = latinDigits(text);
    if (s.normalize) s = s.normalize('NFKC');
    s = s.replace(/[\u064b-\u065f\u0670\u0640]/g, '') // harakat, tatweel
      .replace(/[\u0622\u0623\u0625]/g, '\u0627').replace(/\u0649/g, '\u064a').replace(/\u0629/g, '\u0647');
    return U.norm(s);
  }
  /** One word's matching form: singular, Arabic article dropped, French feminine "-ée" folded ("écrémée" = "écrémé"). */
  function stemWord(w) {
    var t = U.stem(w);
    if (/^\u0627\u0644[\u0600-\u06ff]{2,}/.test(t)) t = t.slice(2);
    if (t.length > 4 && /ee$/.test(t)) t = t.slice(0, -1);
    return t;
  }

  var STOP = set('de du des la le les l d et a au aux en avec pour par sur un une and of with for in \u0648 \u0645\u0646 \u0641\u064a \u0645\u0639 \u0639\u0644\u0649 \u0627\u0648');
  var PREP = set('de du des d a au aux en of with avec');
  /** Packaging words: "Lot de 6 yaourts" is yaourts, "Boîte de thon" is thon — but "Pot à lait" is a pot. */
  var PACKAGING = set('lot pack paquet boite bouteille sachet pot bidon flacon tube barquette brique canette carton plateau tablette ' +
    'rouleau filet sac bocal coffret etui recharge dosette tray box bottle jar can bag packet tin tub', stemWord);
  /** Words placed before the noun that do not say what the article is ("Double concentré de tomate"). */
  var PRE = set('double triple petit petite grand grande mini maxi super extra gros grosse nouveau nouvelle vrai vraie bon bonne ' +
    'offre promo special edition format familial familiale eco', stemWord);
  /** Complements that keep the article what it is: flavours, media and types ("Thon à l'huile", "Huile d'olive",
      "Yaourt à la fraise", "Chocolat au lait", "Lait de vache"). Any other "de/à/au ..." is not the product. */
  var FLAVOUR = set('huile olive tomate fraise vanille chocolat cacao citron menthe lait sel ail harissa piment noisette amande caramel ' +
    'orange pomme peche abricot banane miel sucre beurre creme fromage poivre herbe epice cafe the nature tournesol mais soja ' +
    'colza arachide friture pepin raisin ble orge avoine riz semoule boeuf poulet dinde agneau veau legume volaille poisson ' +
    'sardine thon saumon crevette champignon oignon sauce vinaigre moutarde mayonnaise fruit rouge vert verte noir blanc ' +
    'blanche grain entier entiere morceau tranche fine gros moyen vache chevre brebis source table cuisson', stemWord);
  /** Articles that share a head word with a household staple but are something else. */
  var OTHER_THING = ['pate feuilletee', 'pate brisee', 'pate sablee', 'pate a pizza', 'pate a tartiner', 'pate d amande',
    'lait de coco', 'lait de toilette', 'lait corporel', 'lait demaquillant', 'lait pour le corps', 'lait solaire', 'lait de croissance',
    'eau de toilette', 'eau de parfum', 'eau de rose', 'eau de fleur', 'eau micellaire', 'eau oxygenee', 'eau de cologne',
    'huile de massage', 'huile pour cheveux', 'huile capillaire', 'huile moteur', 'huile de ricin', 'huile d argan', 'huile pour bebe',
    'creme hydratante', 'creme solaire', 'creme de jour', 'creme de nuit', 'sucre glace', 'sucre vanille', 'sucre vanillin',
    'cafetiere', 'theiere', 'pot a lait', 'boite a', 'porte', 'support', 'distributeur'];
  /** (fix A2) The same, only when the phrase starts at the article's head: "Crème dessert" is a dessert, "Pain au chocolat"
      a viennoiserie, but "Gaufrette crème caramel" is a gaufrette and "Savon au lait d'amande" a soap. */
  var OTHER_KIND = ['huile cheveux', 'huile keratine', 'sucre vanilline', 'pate speculoos', 'pate a glacer', 'cafe chicoree',
    'chocolat instantane', 'creme dessert', 'creme chantilly', 'creme patissiere', 'creme glacee', 'creme caramel',
    'creme anglaise', 'creme de marron', 'creme a tartiner', 'pain au chocolat', 'pain au lait', 'pain aux raisins',
    'pain d epice', 'riz au lait', 'lait d amande', 'lait de soja', 'lait d avoine', 'lait de riz', 'sel de bain'];
  /** Both lists in matching form, compared with a title in matching form: accents, plurals and "-ée" folded on both
      sides, so "Lot de 5 sucres vanillés" is "sucre vanille" and "Pâtes feuilletées" "pate feuillete". */
  var OTHER = OTHER_THING.map(function (ph) { return { text: ph, norm: words(ph).join(' '), atHead: '' }; })
    .concat(OTHER_KIND.map(function (ph) { var w = words(ph); return { text: ph, norm: w.join(' '), atHead: w[0] }; }));
  /** Head words that also name other things (see OTHER_THING): "Huile" is a cooking oil or a hair oil, "Crème" a cream, a
      dessert or a skin cream, "Pâte" pasta, a spread or a dough, "Café" coffee or chicory. After one of them, the first
      word must say which: a word the matcher knows (KIND, a type in FLAVOUR, a variant such as "demi écrémé" or "moulu"),
      or the product's own. Any other ("Huile kératine", "Crème dessert", "Café chicorée", "Lait fraise") makes it only
      a possible match: never written without asking. */
  var AMBIGUOUS = set('huile creme pate lait eau sucre pain cafe sel', stemWord);
  /** Words after such a head that keep the article what the household calls it: types and variants of oil, milk, cream,
      water, sugar, bread, coffee and salt, and pasta shapes ("Huile végétale", "Crème fraîche", "Pâtes farfalline"). */
  var KIND = set('vegetal vegetale vierge raffine pur pure ' +
    'demi ecreme entier entiere uht sterilise pasteurise frais fraiche cru crue epaisse leger legere liquide cuisine culinaire fleurette allege ' +
    'mineral minerale naturel naturelle plate blanc blanche roux rousse brun brune blond cristal cristallise cube canne semoule morceau ' +
    'complet complete integral integrale moulu moulue grain soluble instantane lyophilise agglomere arabica robusta expresso espresso ' +
    'decafeine turc torrefie fin fine gros iode marin sans alimentaire ' +
    'spaghetti spaghettini penne farfalle farfalline fusilli ressort coquillette macaroni tagliatelle lasagne vermicelle cannelloni linguine ' +
    'torsade papillon plume nouasser langue mhamsa orzo rigatoni conchiglie capellini coude', stemWord);
  /** Tastes: after such a head they make another product ("Lait fraise" is a milk drink, "Crème caramel" a dessert,
      "Pain au chocolat" a viennoiserie), although they are flavours elsewhere ("Yaourt à la fraise" is a yaourt). */
  var TASTE = set('fraise vanille chocolat cacao citron menthe noisette amande caramel orange pomme peche abricot banane miel cafe ' +
    'fromage ail herbe piment harissa fruit', stemWord);
  /** Label words that say nothing about what the article is ("bio", "classique", "goût …"): looked past. */
  var LABEL = set('bio organic original originale classic classique premium light lite maison home ' +
    'tunisie tunisien tunisienne mix plus fresh nouveau new gout saveur arome', stemWord);
  /** Fresh products (fruit and vegetables, meat, poultry, fish) are never a preserved or prepared article: "Sardine à la
      tomate", "Sardines huile végétale" and "Saumon fumé" are tins and deli, not the fishmonger's sardines or salmon. */
  var FRESH = { produce: 1, meat: 1, poultry: 1, fish: 1 };
  var PREPARED = set('huile tomate sauce saumure conserve marine fume pane roti cuit cuisine', stemWord);
  /** The household's categories a food article never is (cat food is sold among the food: not in this list). */
  var NOT_FOOD = { cleaning: 1, household: 1, personal: 1 };

  /** The same concept in French, English, Arabic and common Tunisian spellings. Values are concept keys; FR gives the
      French search word for a concept (shop sites are searched in French). */
  var SYN = {}, FR = {};
  [
    ['milk', 'lait', 'lait milk \u062d\u0644\u064a\u0628 halib'], ['oil', 'huile', 'huile oil \u0632\u064a\u062a zit'],
    ['egg', 'oeufs', 'oeuf egg \u0628\u064a\u0636 \u0639\u0638\u0645 adham'], ['coffee', 'cafe', 'cafe coffee \u0642\u0647\u0648\u0647 kahwa qahwa'],
    ['tea', 'the', 'the tea \u0634\u0627\u064a tay'], ['sugar', 'sucre', 'sucre sugar \u0633\u0643\u0631 sokkor'],
    ['rice', 'riz', 'riz rice \u0627\u0631\u0632 \u0631\u0648\u0632 rouz'], ['pasta', 'pates', 'pate pasta \u0645\u0642\u0631\u0648\u0646\u0647 makarouna'],
    ['flour', 'farine', 'farine flour \u0641\u0627\u0631\u064a\u0646\u0647 \u062f\u0642\u064a\u0642'], ['semolina', 'semoule', 'semoule semolina \u0633\u0645\u064a\u062f'],
    ['water', 'eau', 'eau water \u0645\u0627\u0621 \u0645\u0627'], ['juice', 'jus', 'jus juice \u0639\u0635\u064a\u0631'],
    ['butter', 'beurre', 'beurre butter \u0632\u0628\u062f\u0647'], ['cheese', 'fromage', 'fromage cheese \u062c\u0628\u0646 \u0641\u0631\u0645\u0627\u062c'],
    ['yogurt', 'yaourt', 'yaourt yogurt yoghurt yogourt yaghourt \u064a\u0627\u063a\u0648\u0631\u062a \u064a\u0627\u0648\u0648\u0631\u062a'],
    ['tuna', 'thon', 'thon tuna \u062a\u0646 ton'], ['salt', 'sel', 'sel salt \u0645\u0644\u062d'],
    ['tomato', 'tomate', 'tomate tomato \u0637\u0645\u0627\u0637\u0645 tmatem'], ['soap', 'savon', 'savon soap \u0635\u0627\u0628\u0648\u0646'],
    ['bleach', 'javel', 'javel bleach \u062c\u0627\u0641\u0627\u0644'], ['laundry', 'lessive', 'lessive laundry detergent'],
    ['toothpaste', 'dentifrice', 'dentifrice toothpaste'], ['shampoo', 'shampooing', 'shampooing shampoing shampoo \u0634\u0627\u0645\u0628\u0648'],
    ['chocolate', 'chocolat', 'chocolat chocolate \u0634\u0643\u0644\u0627\u0637\u0647 \u0634\u0648\u0643\u0648\u0644\u0627\u062a\u0647'], ['honey', 'miel', 'miel honey \u0639\u0633\u0644'],
    ['jam', 'confiture', 'confiture jam \u0645\u0631\u0628\u064a'], ['vinegar', 'vinaigre', 'vinaigre vinegar \u062e\u0644'],
    ['chicken', 'poulet', 'poulet chicken \u062f\u062c\u0627\u062c djej'], ['biscuit', 'biscuit', 'biscuit cookie \u0628\u0633\u0643\u0648\u064a\u062a'],
    ['bread', 'pain', 'pain bread \u062e\u0628\u0632 khobz'], ['tissue', 'mouchoir', 'mouchoir tissue'],
    ['yeast', 'levure', 'levure yeast \u062e\u0645\u064a\u0631\u0647'], ['lentil', 'lentille', 'lentille lentil \u0639\u062f\u0633'],
    ['harissa', 'harissa', 'harissa \u0647\u0631\u064a\u0633\u0647'], ['couscous', 'couscous', 'couscous \u0643\u0633\u0643\u0633\u064a'],
    ['sardine', 'sardine', 'sardine \u0633\u0631\u062f\u064a\u0646'], ['mayonnaise', 'mayonnaise', 'mayonnaise mayo'],
    ['mustard', 'moutarde', 'moutarde mustard'], ['cream', 'creme', 'creme cream'], ['softener', 'adoucissant', 'adoucissant softener'],
    ['date', 'dattes', 'datte \u062a\u0645\u0631 deglet'], ['olive', 'olive', 'olive \u0632\u064a\u062a\u0648\u0646'],
    ['white', 'blanc', 'blanc blanche white'], ['black', 'noir', 'noir noire black dark'], ['red', 'rouge', 'rouge red'],
    ['green', 'vert', 'vert verte green'], ['whole', 'entier', 'entier entiere whole full'], ['skimmed', 'ecreme', 'ecreme skimmed skim'],
    ['half', 'demi', 'demi semi half'], ['sparkling', 'gazeuse', 'gazeuse gazeux sparkling'], ['mineral', 'minerale', 'minerale mineral'],
    ['ground', 'moulu', 'moulu moulue ground'], ['instant', 'soluble', 'soluble instant'], ['sunflower', 'tournesol', 'tournesol sunflower'],
    ['corn', 'mais', 'mais corn maize'], ['strawberry', 'fraise', 'fraise strawberry'], ['vanilla', 'vanille', 'vanille vanilla']
  ].forEach(function (row) {
    FR[row[0]] = row[1];
    list(row[2]).forEach(function (w) { var k = stemWord(normalise(w)); if (k) SYN[k] = row[0]; });
  });
  /** Concepts of that table that are a variant, after an ambiguous head ("Lait ENTIER", "Café MOULU", "Eau MINERALE").
      Not "sparkling": a sparkling water is only a possible "Eau". */
  var VARIANT = set('white black red green whole skimmed half mineral ground instant sunflower corn');

  function isMeasureWord(t) {
    if (!t) return false;
    var c = UNITS.canon(t);
    return c === 'kg' || c === 'g' || c === 'l' || c === 'cl' || c === 'ml' || c === 'unit' || c === 'wash' || c === 'use' || c === 'dozen';
  }
  /** Words of a name in matching form (nothing dropped). */
  function words(text) {
    return list(normalise(String(text || '').replace(/\([^)]*\)/g, ' '))).map(stemWord);
  }
  function significant(w) {
    return !!w && w.length > 1 && !STOP[w] && !/^\d/.test(w) && !/^x\d+$/.test(w) && !isMeasureWord(w);
  }
  /** Significant words of a name: numbers, sizes ("100g", "x6"), measure units and stop words dropped. */
  function tokens(text) { return words(text).filter(significant); }
  function concept(t) { return SYN[t] || t; }
  function concepts(ws) { var out = {}; ws.forEach(function (t) { out[concept(t)] = 1; }); return out; }
  function known(t) { return !!(SYN[t] || PACKAGING[t] || FLAVOUR[t]); }
  /** Class words followed by the type they name, without a preposition: "Pâtes spaghetti" is spaghetti,
      "Fromage gruyère" is gruyère (but "Biscuits au chocolat" stays a biscuit). */
  var CLASS = set('pate fromage biscuit cereale epice legume fruit', stemWord);
  /** (fix A2) Is `next`, right after the class word `cls`, a kind of that class? Not a flavour or a use ("Biscuit
      chocolat" is a biscuit, "Epices poulet" spices for chicken), nor a word of another category ("Légumes couscous"). */
  function kindOf(cls, next) {
    if (!next || !significant(next) || FLAVOUR[next]) return false;
    var c = classify(next);
    return c === 'other' || c === classify(cls);
  }
  /** (fix A2) Is a product named in the matcher's own words only — a staple such as "Huile", "Lait demi-écrémé" or
      "Sunflower oil"? The shop's shelf (item.food) is used against such a product only: one the household named after an
      article ("Lait corporel", "Huile cheveux brillance") is judged by its words. */
  function staple(name) {
    var t = tokens(name);
    return t.length > 0 && t.every(function (w) { return SYN[w] || FLAVOUR[w] || KIND[w] || LABEL[w] || PACKAGING[w] || PRE[w]; });
  }
  /** After an ambiguous head (AMBIGUOUS), the first word that says which kind the article is, when the matcher does not
      know it ("Huile KERATINE", "Crème DESSERT", "Lait FRAISE"); '' when it knows it, when it is one of the product's
      own words (`own`, concepts too) or when nothing follows. Brand words (`skip`), sizes, packaging and labels are
      looked past ("Café bocal" says nothing more). */
  function unknownKind(text, head, own, skip) {
    if (!AMBIGUOUS[head]) return '';
    var w = words(text), i = w.indexOf(head);
    if (i === -1) return '';
    for (var j = i + 1; j < w.length; j++) {
      var t = w[j];
      if (!significant(t) || PACKAGING[t] || PRE[t] || LABEL[t] || skip[t]) continue;
      if (own[t] || own[concept(t)] || KIND[t] || VARIANT[concept(t)] || (FLAVOUR[t] && !TASTE[t])) return '';
      return t;
    }
    return '';
  }
  /** For a fresh product: the first word of the article saying it is preserved or prepared ("à la tomate", "fumé"), not
      one of the product's own words. */
  function preparedBy(text, own) {
    var w = words(text);
    for (var j = 0; j < w.length; j++) if (PREPARED[w[j]] && !own[w[j]] && !own[concept(w[j])]) return w[j];
    return '';
  }

  /** What the article is: its first word after packaging ("Lot de 6"), numbers, words placed before the noun and the
      brand words in `skip`. "Pot à lait" is a pot; "Pot de yaourt" is a yaourt. */
  function headOf(text, skip) {
    skip = skip || {};
    var w = words(text), i = 0;
    while (i < w.length) {
      var t = w[i], next = w[i + 1] || '';
      if (!t || STOP[t] || /^\d/.test(t) || /^x\d*$/.test(t) || isMeasureWord(t) || PRE[t] || skip[t]) { i++; continue; }
      if (PACKAGING[t] && (PREP[next] || /^\d/.test(next) || /^x\d*$/.test(next))) {
        if (next === 'a' || next === 'au' || next === 'aux') return t; // "pot à lait": a jug
        i += 2; continue;
      }
      return t;
    }
    return '';
  }
  /** Nouns after a preposition in a title ("Huile DE tournesol" → tournesol). */
  function complements(text) {
    var w = words(text), out = [];
    for (var j = 0; j < w.length; j++) {
      if (!PREP[w[j]] || !j) continue;
      var k = j + 1;
      while (k < w.length && STOP[w[k]]) k++;
      if (k < w.length && significant(w[k])) out.push(w[k]);
    }
    return out;
  }
  /** The title without its flavour complements ("Jus d'orange" → "Jus"), for the category check. */
  function coreTitle(text) {
    var w = words(text), out = [], i = 0;
    while (i < w.length) {
      if (PREP[w[i]] && out.length) {
        var k = i + 1;
        while (k < w.length && STOP[w[k]]) k++;
        if (k < w.length && FLAVOUR[w[k]]) { i = k + 1; continue; }
      }
      out.push(w[i]); i++;
    }
    return out.join(' ');
  }

  // ---------- sizes ----------
  var MEASURE_RE = '(kgs|kg|kilos?|grammes?|grs?|g|litres?|liters?|ltr|lt|l|cl|ml|\u0643\u063a|\u0643\u0644\u063a|\u0643\u064a\u0644\u0648|\u063a\u0631\u0627\u0645|\u063a|\u0644\u062a\u0631|\u0645\u0644)';
  var NUM_RE = '(\\d+(?:[.,]\\d+)?)';
  var COUNT_WORDS = {
    unit: ['pcs', 'pc', 'pieces', 'piece', 'unites', 'unite', 'units', 'unit', 'u', 'capsules', 'capsule', 'caps', 'cap',
      'oeufs', 'oeuf', 'eggs', 'egg', 'tranches', 'tranche', 'tr', 'sachets', 'sachet', 'rouleaux', 'rouleau', 'rolls', 'roll',
      'dosettes', 'dosette', 'lingettes', 'lingette', 'couches', 'couche', 'bags', 'bag', 'sticks', 'stick', 'pots', 'bouteilles',
      'canettes', 'boites', 'paquets', '\u062d\u0628\u0629', '\u062d\u0628\u0627\u062a', '\u062d\u0628\u0647'],
    use: ['portions', 'portion', 'servings', 'serving'],
    wash: ['lavages', 'lavage', 'doses', 'dose', 'washes', 'wash']
  };
  var COUNT_LOOKUP = {};
  Object.keys(COUNT_WORDS).forEach(function (k) { COUNT_WORDS[k].forEach(function (w) { COUNT_LOOKUP[w] = k; }); });
  var COUNT_RE = '(' + Object.keys(COUNT_LOOKUP).sort(function (a, b) { return b.length - a.length; }).join('|') + ')';
  // A Latin unit must not run into another letter ("190 GR" yes, "10 gratuit" no); Arabic units need no boundary.
  var END = '(?![a-z])';
  var RE_MULTI = new RegExp('(\\d+)\\s*x\\s*' + NUM_RE + '\\s*' + MEASURE_RE + END);
  var RE_MULTI_AFTER = new RegExp(NUM_RE + '\\s*' + MEASURE_RE + '\\s*x\\s*(\\d+)(?![\\d.,])');
  var RE_MULTI_COUNT = new RegExp('(\\d+)\\s*x\\s*(\\d+)\\s*' + COUNT_RE + END);
  var RE_FRACTION_MEASURE = new RegExp('(\\d+)\\s*/\\s*(\\d+)\\s*' + MEASURE_RE + END);
  var RE_COUNT = new RegExp('(\\d+)\\s*' + COUNT_RE + END);
  var RE_LOT = /\b(?:lot|pack|paquet|boite|coffret|plateau|tray|box)\s*(?:de|of)\s*(\d+)\b/;
  function num(s) { return Number(String(s).replace(',', '.')); }
  function unitOf(raw) {
    var u = String(raw).toLowerCase();
    if (/^(kgs?|kilos?|\u0643\u063a|\u0643\u0644\u063a|\u0643\u064a\u0644\u0648)$/.test(u)) return 'kg';
    if (/^(g|grs?|grammes?|\u063a|\u063a\u0631\u0627\u0645)$/.test(u)) return 'g';
    if (/^(l|lt|ltr|litres?|liters?|\u0644\u062a\u0631)$/.test(u)) return 'l';
    if (u === 'cl') return 'cl';
    if (/^(ml|\u0645\u0644)$/.test(u)) return 'ml';
    return null;
  }
  function prep(text) {
    var s = latinDigits(text);
    if (s.normalize) s = s.normalize('NFKC').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s.toLowerCase().replace(/[\u00d7*]/g, 'x').replace(/\s+/g, ' ');
  }
  /** Pack size from free text in French, Arabic or English: "6 X 100G" → 600 g in 6 packs; "16,5 G"; "2,4 L"; "1 KG";
      "190 GR"; "30 PCS" → 30 units; "10CAP"; "24 portions" → 24 uses; "40 lavages" → 40 washes; "150 G + 240 G" → 390 g;
      "1/2 kg" → 0.5 kg. A bare "1/2" (a can format) has no quantity: { packQty: null, packUnit: null, count: null,
      format: '1/2' }. Sizes like "23X23", "8M" or "XL" give null.
      Returns { packQty, packUnit (g, kg, ml, cl, l, unit, use or wash), count (number of packs or pieces), each } or null. */
  function parseSize(text) {
    var s = prep(text);
    if (!s.trim()) return null;
    var m;
    if ((m = RE_MULTI.exec(s))) {
      var n1 = Number(m[1]), q1 = num(m[2]), u1 = unitOf(m[3]);
      if (n1 > 0 && q1 > 0 && u1) return { packQty: U.round(n1 * q1, 3), packUnit: u1, count: n1, each: { qty: q1, unit: u1 } };
    }
    if ((m = RE_MULTI_AFTER.exec(s))) {
      var q2 = num(m[1]), u2 = unitOf(m[2]), n2 = Number(m[3]);
      if (n2 > 0 && q2 > 0 && u2) return { packQty: U.round(n2 * q2, 3), packUnit: u2, count: n2, each: { qty: q2, unit: u2 } };
    }
    if ((m = RE_MULTI_COUNT.exec(s))) {
      var n3 = Number(m[1]) * Number(m[2]);
      if (n3 > 0) return { packQty: n3, packUnit: COUNT_LOOKUP[m[3]], count: n3, each: null };
    }
    if ((m = RE_FRACTION_MEASURE.exec(s)) && Number(m[2]) > 0 && Number(m[1]) > 0) {
      return { packQty: U.round(Number(m[1]) / Number(m[2]), 3), packUnit: unitOf(m[3]), count: null, each: null };
    }
    // "150 g + 240 g" (the same unit throughout); "82gr+ sauce gratuite" keeps 82 g
    var all = [], reAll = new RegExp(NUM_RE + '\\s*' + MEASURE_RE + END, 'g'), x;
    while ((x = reAll.exec(s))) { var uu = unitOf(x[2]); if (uu && num(x[1]) > 0) all.push({ qty: num(x[1]), unit: uu, at: x.index, end: x.index + x[0].length }); }
    if (all.length) {
      var total = all[0].qty;
      for (var i = 1; i < all.length; i++) {
        if (/^\s*\+\s*$/.test(s.slice(all[i - 1].end, all[i].at)) && all[i].unit === all[0].unit) total += all[i].qty; else break;
      }
      var lot = RE_LOT.exec(s), out = { packQty: U.round(total, 3), packUnit: all[0].unit, count: lot ? Number(lot[1]) : null, each: null };
      var us = RE_COUNT.exec(s);
      if (us && Number(us[1]) > 0 && (COUNT_LOOKUP[us[2]] === 'wash' || COUNT_LOOKUP[us[2]] === 'use')) out.uses = { qty: Number(us[1]), kind: COUNT_LOOKUP[us[2]] };
      return out;
    }
    if ((m = RE_COUNT.exec(s)) && Number(m[1]) > 0) {
      return { packQty: Number(m[1]), packUnit: COUNT_LOOKUP[m[2]], count: Number(m[1]), each: null };
    }
    // "20 X 20" (cm) and "23X23" are dimensions; "10 + 2 GRT X 2" (free items) is too ambiguous to count
    if (/\d\s*x\s*\d/.test(s) || /\+|\bgrt\b|gratuit|offert|free/.test(s)) return null;
    if ((m = RE_LOT.exec(s)) || (m = /(?:^|\s)x\s?(\d+)(?![\d.,])/.exec(s)) || (m = /(?:^|\s)(\d+)\s?x(?:\s|$)/.exec(s))) {
      var c6 = Number(m[1]);
      if (c6 > 1) return { packQty: c6, packUnit: 'unit', count: c6, each: null };
    }
    if ((m = /(?:^|\s)(\d+)\s*\/\s*(\d+)(?:\s|$)/.exec(s))) return { packQty: null, packUnit: null, count: null, each: null, format: Number(m[1]) + '/' + Number(m[2]) };
    return null;
  }
  /** Base quantity of a parsed size ({ qty, base }) or null. */
  function sizeBase(size) {
    if (!size || !(size.packQty > 0) || !size.packUnit) return null;
    return UNITS.toBase(size.packQty, size.packUnit);
  }

  // ---------- mirrors of images.js (pure parts) ----------
  var GENERIC = {};
  list('bio organic nature naturel naturelle natural original originale classic classique premium extra light lite maison home tunisie tunisia ' +
    'tunisien tunisienne mix pack lot promo family familial familiale mini maxi super plus fresh frais fraiche nouveau new sans avec marque generique store ' +
    'd l demi ecreme ecremee entier entiere vierge basmati noir noire blanc blanche complet complete uht sale salee sucre sucree doux douce fort forte ' +
    'piquant piquante moulu moulue rouge vert verte fume fumee allege allegee concentre double triple fin fine gros grosse pur pure ' +
    'whole skimmed semi skim dark white black virgin red green sweet salted spicy mild ground smoked ' +
    'huile eau lait thon olive tomate sel miel chocolat cafe vanille fraise citron menthe beurre creme fromage yaourt riz pate farine semoule ' +
    'javel savon jus oil water milk tuna coffee sugar salt honey butter cheese rice pasta flour soap juice').forEach(function (w) { GENERIC[U.key(w)] = 1; });
  var IMG_STOP = { de: 1, du: 1, des: 1, la: 1, le: 1, les: 1, et: 1, and: 1, the: 1, of: 1, au: 1, aux: 1, en: 1, a: 1, vrac: 1, pcs: 1, pc: 1 };
  /** images.js parseQty: the first "<number> kg|g|l|cl|ml" of a text, in base units. */
  function parseQty(text) {
    var m = /(\d+(?:[.,]\d+)?)\s*(kg|g|l|cl|ml)\b/i.exec(String(text || ''));
    return m ? UNITS.toBase(m[1].replace(',', '.'), m[2]) : null;
  }
  /** images.js brandIn: `brand` named as whole word(s) in a name, and not as the word that says what it is. */
  function brandIn(text, brand, isKnown) {
    var b = U.key(brand), t = ' ' + U.key(String(text || '').replace(/\([^)]*\)/g, ' ')) + ' ';
    if (!b || b.length < (isKnown ? 2 : 3) || t.indexOf(' ' + b + ' ') === -1) return false;
    if (b.split(' ').every(function (w) { return GENERIC[w] || IMG_STOP[w] || /^\d/.test(w); })) return false;
    var rest = t.replace(' ' + b + ' ', ' ').trim();
    if (!rest) return false;
    var C = CAT();
    return !C || C.classify(rest).category === C.classify(t).category;
  }
  /** images.js variantMarks: percentages, fractions and other numbers that are not a quantity. Null when none. */
  function variantMarks(s) {
    var out = { pct: {}, frac: {}, num: {} }, n = 0;
    function numKey(x) { return String(Number(String(x).replace(',', '.'))); }
    var str = String(s || '').replace(/\([^)]*\)/g, ' ');
    str = str.replace(/(\d+(?:[.,]\d+)?)\s*%/g, function (m, x) { out.pct[numKey(x)] = 1; n++; return ' '; });
    str = str.replace(/(\d+)\s*\/\s*(\d+)/g, function (m, a, b) { out.frac[Number(a) + '/' + Number(b)] = 1; n++; return ' '; });
    str = str.replace(/(\d+(?:[.,]\d+)?)\s*(kg|g|gr|mg|l|cl|ml|x|pcs?|pieces?|sachets?|capsules?|rouleaux|rolls?|lavages?|washes|doses?)\b/gi, ' ');
    str.replace(/\d+(?:[.,]\d+)?/g, function (x) { out.num[numKey(x)] = 1; n++; return ' '; });
    return n ? out : null;
  }
  /** images.js variantConflict: the candidate names another variant (72 % vs 85 %); not mentioning it is no conflict. */
  function variantConflict(product, candName) {
    var mine = variantMarks(product.name + ' ' + ((product.pref || {}).variant || '')), theirs = variantMarks(candName);
    if (!mine || !theirs) return false;
    return ['pct', 'frac', 'num'].some(function (k) {
      var a = Object.keys(mine[k]), b = theirs[k];
      return a.length && Object.keys(b).length && !a.some(function (x) { return b[x]; });
    });
  }

  // ---------- scoring ----------
  function classify(text) { var C = CAT(); return C && text ? C.classify(text).category : 'other'; }
  function prefOf(product, overrides) {
    var P = PREFS();
    if (P && P.prefOf) return P.prefOf(product, overrides);
    var p = {};
    var own = (product && product.pref) || {};
    Object.keys(own).forEach(function (k) { p[k] = own[k]; });
    Object.keys(overrides || {}).forEach(function (k) { if (overrides[k] !== undefined && overrides[k] !== null && overrides[k] !== '') p[k] = overrides[k]; });
    return p;
  }
  function inBrands(brand, brands) {
    var k = U.key(brand);
    if (!k) return false;
    return (Array.isArray(brands) ? brands : String(brands || '').split(',')).some(function (b) { return U.key(b) === k; });
  }
  function hasPhrase(normText, phrase) { return (' ' + normText + ' ').indexOf(' ' + phrase + ' ') !== -1; }
  /** The first complement after the head ("lait DE COCO") that is neither a flavour or type nor one of `allowed`. */
  function foreignComplement(text, head, allowed) {
    var w = words(text), i = w.indexOf(head);
    if (i === -1) return '';
    for (var j = i + 1; j < w.length; j++) {
      var t = w[j];
      if (/^\d/.test(t) || isMeasureWord(t)) return '';
      if (!PREP[t]) continue;
      var k = j + 1;
      while (k < w.length && STOP[w[k]]) k++;
      var noun = w[k];
      if (!noun || /^\d/.test(noun) || isMeasureWord(noun)) return '';
      if (FLAVOUR[noun] || allowed[noun] || allowed[concept(noun)]) { j = k; continue; }
      return noun;
    }
    return '';
  }
  function digits(v) { return String(v || '').replace(/\D/g, ''); }

  /** How sure is it that shop article `item` ({ title, brand, sizeText, packQty, packUnit, barcode, category, food }) is
      the household's `product` under its preferences? prefOverrides: a list item's overrides (E.overridesFor(item)).
      item.food: true / false when the shop's own categories say it is food / not food (unknown: absent).
      Returns { score 0..1, brandMatched, variantConflict, sizeOk, reasons, categoryOk, headOk, size }.
      opts.barcodes: more barcodes known for the product (the product's own `barcode` is always used). */
  function score(product, prefOverrides, item, opts) {
    opts = opts || {};
    product = product || {};
    item = item || {};
    var reasons = [];
    var pref = prefOf(product, prefOverrides);
    var title = String(item.title || item.name || '');
    var size = item.packQty > 0 && item.packUnit ? { packQty: item.packQty, packUnit: item.packUnit, count: item.count || null, each: null } : (parseSize(item.sizeText) || parseSize(title));
    var out = { score: 0, brandMatched: false, variantConflict: false, sizeOk: true, reasons: reasons, categoryOk: null, headOk: false, size: size };

    // brand: the article's brand, or a brand of the household named in its title (shops without a brand field)
    var ib = U.key(item.brand);
    var houseBrands = [pref.exactBrand, pref.strictBrand, pref.preferredBrand, product.brand].concat(pref.acceptedBrands || []).filter(Boolean);
    if (!ib) houseBrands.concat(pref.excludedBrands || []).some(function (b) { if (brandIn(title, b, true)) { ib = U.key(b); return true; } return false; });
    if (ib && inBrands(ib, pref.excludedBrands)) { reasons.push('brand-excluded'); return out; }
    out.brandMatched = !!ib && houseBrands.some(function (b) { return U.key(b) === ib; });
    var constraint = U.key(pref.exactBrand || pref.strictBrand || '');

    // pack limits of the product
    var sb = sizeBase(size);
    var packMin = U.num(pref.packMin), packMax = U.num(pref.packMax);
    if (sb && (packMin || packMax) && (pref.limitBase || sb.base) === sb.base) {
      if (packMin && sb.qty < packMin - 1e-9) { out.sizeOk = false; reasons.push('pack-too-small'); }
      if (packMax && sb.qty > packMax + 1e-9) { out.sizeOk = false; reasons.push('pack-too-large'); }
    }
    if (!sb) reasons.push('size-unknown');

    // a barcode known for the product decides
    var codes = [product.barcode].concat(opts.barcodes || []).map(digits).filter(function (c) { return c.length >= 8; });
    var code = digits(item.barcode);
    if (code.length >= 8 && codes.indexOf(code) !== -1) {
      reasons.push('barcode');
      out.headOk = true; out.categoryOk = true;
      if (constraint && ib && ib !== constraint) { reasons.push('brand'); out.score = 0.5; }
      else out.score = out.sizeOk ? 1 : 0.6;
      return out;
    }

    // category, once flavour complements are set aside ("Jus d'orange" is a juice, "Chocolat au lait" a chocolate) —
    // on both sides: a product named "Jus d'orange" is a juice too, not an orange
    var pc = classify(coreTitle(product.name));
    if (pc === 'other') pc = classify(product.name);
    if (pc === 'other' && product.category) pc = product.category;
    var ic = classify(coreTitle(title));
    if (ic === 'other') ic = classify(title);
    if (ic === 'other' && item.category) ic = classify(item.category);
    if (pc !== 'other' && ic !== 'other' && pc !== ic) { out.categoryOk = false; reasons.push('other-category'); return out; }
    // (fix A2) the shop's own shelf, when the feed knows it (item.food): an article it sells as non-food (hygiene,
    // cleaning, household) is never a food staple ("Huile cheveux" is not cooking oil), a food article never a cleaning,
    // household or personal-care staple
    var C = CAT();
    if (C && C.isFood && pc !== 'other' && typeof item.food === 'boolean' && (item.food ? NOT_FOOD[pc] : C.isFood(pc)) && staple(product.name)) {
      out.categoryOk = false; reasons.push('shop-category'); return out;
    }
    out.categoryOk = pc !== 'other' && pc === ic ? true : null;

    var brandWords = {};
    tokens(item.brand).concat(tokens(ib)).concat(tokens(houseBrands.join(' '))).forEach(function (t) { brandWords[t] = 1; });
    var itemNorm = words(title).join(' '); // matching form: plurals and accents never hide an OTHER_THING phrase
    var itemWords = tokens(title);
    var have = concepts(itemWords);
    var head = headOf(title, brandWords);
    var headConcept = concept(head);

    var names = [product.name].concat(Array.isArray(product.aliases) ? product.aliases : []).filter(Boolean);
    var best = null;
    names.forEach(function (name) {
      var want = tokens(name).filter(function (t) { return !brandWords[t]; });
      if (!want.length) return;
      var wantC = concepts(want), keys = Object.keys(wantC);
      var coverage = keys.filter(function (k) { return have[k]; }).length / keys.length;
      var headOk = !!head && !!wantC[headConcept];
      if (!headOk && CLASS[head]) {
        var iw = words(title), at = iw.indexOf(head), nextW = at === -1 ? '' : iw[at + 1];
        if (nextW && kindOf(head, nextW) && concept(nextW) === concept(headOf(name))) headOk = true;
      }
      var allowed = {}, own = {};
      want.forEach(function (t) { allowed[t] = 1; allowed[concept(t)] = 1; own[t] = 1; own[concept(t)] = 1; });
      Object.keys(brandWords).forEach(function (t) { allowed[t] = 1; });
      var wantNorm = words(name).join(' '), other = '';
      OTHER.some(function (o) {
        if ((o.atHead && o.atHead !== head) || !hasPhrase(itemNorm, o.norm) || hasPhrase(wantNorm, o.norm)) return false;
        other = o.text;
        return true;
      });
      var comp = headOk && !other ? foreignComplement(title, head, allowed) : '';
      // (fix A2) "Huile kératine", "Crème dessert": a word the matcher does not know after a head that names several things
      var kind = headOk && !other ? unknownKind(title, head, own, brandWords) : '';
      // (fix A2) "Sardine à la tomate" is a tin, not the household's fresh sardines
      var prepared = headOk && !other && FRESH[pc] ? preparedBy(title, allowed) : '';
      var extras = itemWords.filter(function (t) { return !wantC[concept(t)] && !brandWords[t] && !PACKAGING[t] && !PRE[t]; }).length;
      var s = 0.5 * coverage + (headOk ? 0.3 : 0) + (out.categoryOk ? 0.1 : 0.05) + (out.brandMatched ? 0.1 : 0) - Math.min(0.1, 0.02 * extras);
      var raw = s, why = [];
      if (!headOk) {
        // the article is something else ("Pot à lait", "Thon à l'huile") — or its first word is unknown (a brand?)
        why.push(head ? 'head:' + head : 'no-head');
        s = Math.min(s, head && known(head) ? 0.4 : 0.6);
      }
      if (coverage < 1) {
        why.push('words-missing');
        // another variant in the same place ("Huile d'olive" vs "Huile de tournesol") is not the product
        var otherComp = complements(title).filter(function (t) { return !allowed[t] && !allowed[concept(t)]; })[0];
        if (otherComp) { why.push('other-variant:' + otherComp); s = Math.min(s, 0.45); }
      }
      if (other) { why.push('other-thing:' + other); s = Math.min(s, 0.45); }
      else if (comp) { why.push('complement:' + comp); s = Math.min(s, 0.75); }
      if (kind) { why.push('kind-unknown:' + kind); s = Math.min(s, 0.75); }
      if (prepared) { why.push('prepared:' + prepared); s = Math.min(s, 0.75); }
      if (!best || s > best.s) best = { s: s, capped: s < raw, headOk: headOk, why: why };
    });
    if (!best) { reasons.push('no-words'); return out; }
    var s = best.s;
    out.headOk = best.headOk;
    best.why.forEach(function (w) { reasons.push(w); });

    // the product's usual pack size — (fix A2) never above a limit set above: "Pain de mie 500 g" stays only possible
    // for a "Pain" bought in 500 g
    var pq = product.packQty && product.packUnit ? UNITS.toBase(product.packQty, product.packUnit) : null;
    if (sb && pq && sb.base === pq.base && Math.abs(sb.qty - pq.qty) < 1e-6) { s += 0.05; reasons.push('same-size'); }
    if (best.capped) s = Math.min(s, best.s);

    // a brand chosen for this purchase, or "exact product only"
    if (constraint) {
      if (!ib) { reasons.push('brand-unknown'); s = Math.min(s, 0.6); }
      else if (ib !== constraint) { reasons.push('brand'); s = Math.min(s, 0.5); }
    }
    // the variant chosen for the product
    var v = pref.variant || '';
    if (v) {
      var vw = tokens(v);
      if (vw.length && !vw.every(function (t) { return have[concept(t)]; })) { reasons.push('variant'); s = Math.min(s, 0.6); }
    }
    out.variantConflict = variantConflict({ name: product.name || '', pref: { variant: v } }, title);
    if (out.variantConflict) { reasons.push('variant-conflict'); s = Math.min(s, 0.6); }
    if (!out.sizeOk) s = Math.min(s, 0.6);
    out.score = U.round(Math.max(0, Math.min(1, s)), 3);
    return out;
  }

  /** Concept keys of a shop title's words, remembered (catalogue titles come back on every check; bounded). */
  var titleMemo = {}, titleMemoN = 0, TITLE_MEMO_MAX = 4000;
  function titleConcepts(title) {
    var k = '#' + title, c = titleMemo[k];
    if (c) return c;
    if (titleMemoN >= TITLE_MEMO_MAX) { titleMemo = {}; titleMemoN = 0; }
    c = concepts(tokens(title));
    titleMemo[k] = c; titleMemoN++;
    return c;
  }
  /** Can `item` reach `min` at all? An article sharing no word (concept) with the product's names, brand words
      included, has no head and no coverage: its score stays at or under 0.25 — so, above 0.3, it is not scored.
      A barcode known for the product always is. */
  var SURE_MISS = 0.3;
  function mayMatch(want, codes, item) {
    var code = digits(item.barcode);
    if (code.length >= 8 && codes.indexOf(code) !== -1) return true;
    var have = titleConcepts(String(item.title || item.name || ''));
    for (var k in want) if (Object.prototype.hasOwnProperty.call(want, k) && have[k] === 1) return true;
    return false;
  }
  /** Articles of `items` that may be the product, best first: [{ item, match }] with match.score >= POSSIBLE
      (opts.min to change it). */
  function candidates(product, prefOverrides, items, opts) {
    opts = opts || {};
    product = product || {};
    var min = opts.min === undefined ? POSSIBLE : opts.min;
    var want = null, codes = null;
    if (min > SURE_MISS) {
      want = {};
      [product.name].concat(Array.isArray(product.aliases) ? product.aliases : []).forEach(function (n) {
        if (n) tokens(n).forEach(function (t) { want[concept(t)] = 1; });
      });
      codes = [product.barcode].concat(opts.barcodes || []).map(digits).filter(function (c) { return c.length >= 8; });
    }
    var out = [];
    (items || []).forEach(function (it) {
      if (!it || (want && !mayMatch(want, codes, it))) return;
      var m = score(product, prefOverrides, it, opts);
      if (m.score >= min) out.push({ item: it, match: m });
    });
    return out.sort(function (a, b) { return b.match.score - a.match.score; });
  }

  /** (fix A2) Is shop article `item` surely the product (score >= AUTO), whatever the household chose for buying it?
      The product's name, aliases, category, barcode, usual brand and pack size count, and the brands it prefers or
      accepts; its limits (exact or excluded brands, variant, pack limits) do not: they say what to buy, not what the
      article is. For records written earlier (pricefeed's re-check) and for picks linked to a household product. */
  function sure(product, item, opts) {
    product = product || {};
    var pref = product.pref || {}, p = {};
    ['id', 'name', 'aliases', 'category', 'barcode', 'brand', 'packQty', 'packUnit'].forEach(function (k) { if (product[k] !== undefined) p[k] = product[k]; });
    p.pref = { preferredBrand: pref.preferredBrand || '', acceptedBrands: pref.acceptedBrands || [] };
    return score(p, null, item, opts).score >= AUTO;
  }

  /** French search words for a product name ("Milk" → "lait", "حليب" → "lait"), for shop sites searched in French. */
  function searchTerms(name) {
    var out = [], seen = {};
    tokens(name).forEach(function (t) {
      var w = FR[concept(t)] || (/^[\u0600-\u06ff]/.test(t) ? '' : t);
      if (w && !seen[w]) { seen[w] = 1; out.push(w); }
    });
    return out.slice(0, 4).join(' ');
  }

  var api = {
    AUTO: AUTO, POSSIBLE: POSSIBLE,
    /** Raised when the rules change, so that earlier automatic matches are checked again (pricefeed). */
    VERSION: 2,
    normalise: normalise, tokens: tokens, headOf: headOf, concept: concept, coreTitle: coreTitle,
    parseSize: parseSize, sizeBase: sizeBase, score: score, candidates: candidates, sure: sure, searchTerms: searchTerms,
    parseQty: parseQty, brandIn: brandIn, variantMarks: variantMarks, variantConflict: variantConflict
  };
  TS.match = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
