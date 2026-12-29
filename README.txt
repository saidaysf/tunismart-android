TuniSmart — household shopping & savings (Android)
==================================================

A shared shopping list for two adults and two cats that learns where each product is cheapest, plans
the cheapest realistic trip (including travel), tracks the 750 DT monthly budget, stock at home,
meals and savings. Where a shop publishes its prices online (Aziza's weekly catalogue; MG's website,
in the Android app), the app reads them and says where each price comes from and how far it can be
trusted. In the Android app it can also read a shop receipt or a shelf price tag from a photo, and
open a shop's website inside the app so that you can save a price you find there; you check what was
read before anything is saved. Everything works offline on the phone; online prices and live sharing
between both phones are optional.


1. BUILD AND INSTALL THE APK (no Android Studio needed)
-------------------------------------------------------
1. Push this folder to the GitHub repository (keep the hidden .github folder).
2. GitHub → Actions → "Build TuniSmart Android APK" → wait for the green check
   (or "Run workflow" to build again).
3. Open the run → Artifacts → download "TuniSmart-debug-apk" → unzip → app-debug.apk.
4. Copy app-debug.apk to the phone, open it, allow installation.

The APK runs on ARM phones only (arm64-v8a and armeabi-v7a — what Android phones use). The text
recognition built into the app comes with native code for each kind of processor, and only the two ARM
kinds are kept, so the APK stays smaller; an x86 emulator without ARM translation refuses to install it.

IMPORTANT — UPDATING WITHOUT LOSING DATA
Android installs a new APK over the old one only if both are signed with the same key. Out of the box
GitHub signs every build with a new throw-away key, so Android refuses the update ("App not installed")
and uninstalling deletes the app's data.
Fix it once with your own stable key: a keystore and its password, kept OUTSIDE this project and never
in the repository (it is public). On GitHub: Settings → Secrets and variables → Actions → add
   TS_KEYSTORE_B64        the keystore as base64 text
   TS_KEYSTORE_PASSWORD   its password
The workflow then signs every build with that key (its log says "Signing with the household's stable
key") and updates install over each other, keeping everything. Keep a copy of the key somewhere safe:
if it is lost, the next update needs an uninstall again.
Making a key without Android Studio (Git Bash, Linux or macOS with OpenSSL 3), in a folder OUTSIDE this project:
   export MSYS_NO_PATHCONV=1 TSPW="$(openssl rand -hex 24)"; printf %s "$TSPW" > TS_KEYSTORE_PASSWORD.txt
   openssl req -x509 -newkey rsa:2048 -sha256 -days 10950 -noenc -subj "/CN=TuniSmart household" \
     -keyout - | openssl pkcs12 -export -name tunismart -passout env:TSPW -out tunismart-release.p12
   base64 -w0 tunismart-release.p12 > TS_KEYSTORE_B64.txt
Without a stable key, and once when switching to it (the installed app has the old key), update like this:
   Savings tab → ⚙ Settings → Your data → "Save a backup" (send it to Drive, e-mail or WhatsApp)
then uninstall, install the new APK, and use "Restore / import". With live sharing set up, simply sign
in again — the household's data comes back from the server.

Coming from the first version (TuniSmart AI): that version could not export its data. On first start
the new app recreates its December list and prices, marked "Estimate — please verify". A list or backup
from the single-file v2 page can be imported: List options (sliders icon) → "Bring in a list" for a
TUNISMART1: share code, or Settings → "Restore / import" for a v2 backup file.


2. USING IT
-----------
Lists (the main screen)
- Type in "Add Items": several at once, separated by commas or new lines, e.g.
  "tomatoes 2 kg, lait x3, javel, 500 g viande hachée". Quantities and units in English, French or
  Arabic digits are understood. Duplicates are merged; items already at home are flagged.
  A brand you have already recorded can be typed with the item ("lait Délice"): it goes on the
  existing product, with that brand for this purchase, instead of creating a new product.
- Suggestions appear under the field while you type: your own products and history first, then
  "Shops & catalogues" — articles from the shops' catalogues read online (name, brand, size, unit
  price, price, shop and the price's status) and Open Food Facts products (names, sizes and photos,
  never prices). Tap one to add exactly that article, with its brand and size; its prices are then
  checked at once and a message says what was found ("See" opens the item) — with every source
  switched off in Settings → Online prices nothing is checked and it only says "Added …". The last
  row adds the text as typed; Enter still adds every line.
- (+)/(−) change the quantity. Tap an item for its photo, prices, preferences and stock.
- The item's "Prices and sources": one row per shop with the price, the price per kg/L, its status
  and date (official price, website price, community price, your own, not active yet, old price) and
  a link to the shop's page when it was read online. A price only with a shop's card says so
  ("Official price · with the Aziza card") and is neither a promotion nor the best price until you
  tick "We qualify" on it; a normal price the app works out from a published percentage reads
  "≈ normal price". A shop with no price online says why, and no price is made up for it; in the
  Android app, a shop whose website can be opened in the app offers "Open <shop> in the app" there
  (see Shop websites below). "Check prices now" asks every source again, "Add a price you saw"
  records a shelf price, "Watch promotions" shows this product's promotions on the Plan even when it
  is not on the list.
- ‹ switches lists, the clock shows past trips, the sliders open list options and settings,
  + next to "Share with Hubby" opens sharing.
Plan (cart icon)
- "Promotions this week" (on the Plan and in At home): every promotion the app reads — Aziza's
  weekly catalogue and Ben Yaghlane's online shop — with those for your list first, then those for
  things running low at home, then things you bought in the last six months, then all the others by
  shop, with a search and a shop filter. Each one says its price, the shop's own "was" price (or the
  one worked out from its discount), its dates or when it was checked, and how far to trust it.
  "Add to list" adds the product, or the shop's article as a new one. Running low at home also says
  "on promotion at …" next to the product.
- "Deals for your list" comes first: current promotions on what you need, each checked against your
  own prices (and, marked "low at home" with Add to list, promotions on what is running low at home and
  not on the list), ranked by money saved, weighed by the discount, essentials, your list, other deals at
  the same shop, expiry and how sure the saving is (so a smaller saving can come first). Fake "was"
  prices, multi-buys beyond your need, card prices you have not confirmed and promotions that have
  not started are listed with the reason but not counted. For each shop it says whether the trip
  pays: "5.100 DT saved − 0.501 DT fuel = 4.599 DT net: worth the trip", or "Saves 1.600 DT but the
  extra fuel costs 10.668 DT: not worth the trip"; where the plan below, which weighs the whole list,
  decides otherwise, it says so ("The plan below stops there anyway, for 2 items", "The plan below
  does not stop there: it buys that item at Carrefour"). "Choose the branch" picks the branch the
  trip is measured to.
- The cheapest realistic way to buy the list: which shop for which item, travel cost, and the saving
  compared with buying everything at your usual shop (Carrefour). An extra shop is only added when it
  saves at least the amount set in Trip settings (0.50, 1 or 3 DT; new households start at 1 DT)
  after travel.
- "Ways to buy this list" (in the summary) compares whole baskets with the same items: everything at
  the usual shop, the plan's own shops (marked "the plan above"; when another way has the same shops,
  that way is marked instead), the usual shop plus the best other one, the usual shop plus the shops
  with useful deals, everything at one other shop. Each shows its "Goods" (the items only — the
  "Estimated total" above adds the travel), its saving and how much of it is on verified prices, and
  the extra km, minutes, fuel and net compared with your usual trip. One is marked best, with the
  reason, by the plan's own rule (each extra stop must save the amount set in Trip settings); a way
  that needs more stops than Trip settings allow, or has items not priced at its shops, is shown but
  never advised. Totals and savings that include estimates are marked ≈.
- Tick items while shopping, then "Finish trip": correct the amounts from the receipt. This records
  spending, Pluxee/card/cash, receipt prices, stock at home and savings. In the Android app, "Scan
  receipt" can fill in the amounts from a photo of the receipt (see Receipts and price tags below).
- Trip settings (Plan → route icon): On foot, By car, Taxi or Louage / bus. By car, the fuel cost per
  km is your car's L/100 km × the fuel price (the official price, 2.525 DT/L unleaded since 24 Nov
  2022, is filled in with its date; edit it if you pay another). On foot nothing is charged, but a
  walk that adds more than 3 km is avoided. Only the detour compared with your usual trip is counted.
Shops, branches and the map
- Put your home on the map once (Trip settings → "Set home", or a shop's "Branch / location"): tap
  the map, or "Use my location". Distances are straight lines from the home (a trip counts about 30%
  more by road).
- A chain shop's sheet → "Branch / location" lists its branches by distance, with opening hours when
  known. The nearest one is used until you choose another ("Use"); ★ keeps favourites; "Maps" opens
  the branch in the phone's maps app. Tap the map where a missing shop is to add it.
- The branches come from the shops' own store lists (Aziza; MG and Carrefour in the Android app),
  from the copy of OpenStreetMap saved in the app, and from your own pins. "Find shops near home"
  looks online for newer shops (see Privacy).
Settings → Online prices
- One switch per website the app reads, on this phone: Aziza, MG, Carrefour and Open Prices can each
  be turned off. A switch governs every request to that website — prices, flyer list, store list:
  with a shop switched off its branch list uses the copy read earlier or the OpenStreetMap copy saved
  in the app, and with every source switched off no price check runs. The card says what each shop
  gives (prices, flyers or nothing) and why, and what this phone reads there ("Read on this phone:
  …"); "How TuniSmart decides" names the shops whose prices are read online.
Receipts and price tags (Android app)
- Finish trip → "Scan receipt" (one for each shop, and one for the other items): take or choose a
  photo of that shop's receipt. The amounts of this trip's items found on it are filled in, with
  their quantity or weight when the receipt prints one (a line with no printed quantity keeps the
  trip's own quantity), and marked "from receipt". A summary says how many lines were read,
  whether they add up to the receipt's total (counting stamp duty, a discount on the whole receipt
  or a return), which matches to check, the lines that are not on this trip ("Save their prices…"
  saves only their prices) and the items not found on it. A new photo replaces what the last one
  filled in; "Undo the amounts" puts back what was there. Nothing is saved until you tap Save trip,
  and "All amounts match my receipt" is never ticked for you.
- "Scan a receipt" (History — the clock — and List options → "Prices from a receipt") saves the
  prices on a receipt without recording any spending. The review shows the shop and the date (read
  from the receipt when it shows them) and each line with a price: its product (a match, a possible
  match to check, or none), its price each or per kg, its quantity and any discount printed under it.
  A line with no weight on it, for something you buy by weight, starts unticked: its price per kg is
  not on the receipt. Only the ticked lines are saved, as your own prices "on a receipt", with Undo.
- The price form → "Read the price tag" (for a new price): a photo of the shelf tag fills in the
  price, the pack size or the price per kg / L, a "was" price as a discount with its regular price,
  and a brand the product already has. The fields filled in are marked, and it says when the tag
  looks like another of your products. Nothing is saved until you tap Save price; the price is then
  "Seen on the shelf / label".
- The text is read on the phone, also offline (see Privacy). It reads Latin letters and digits, not
  Arabic script. Take the whole receipt or tag, flat and well lit, and check what was read.
Shop websites (Android app)
- Settings → Online prices → "Shop websites", "Look it up online" in an item's sheet or price form,
  or a shop's "no price online" line: "Open <shop> in the app" opens the website of Monoprix,
  Carrefour, Géant Drive, MG, Aziza or Ben Yaghlane in a browser inside the app, and "Another
  website…" an https address you type. You browse the site yourself.
- On a page with the price you want, tap "Save price": the app reads that page, only then. Back in
  the app, "Prices saved from websites" lists the prices found, each with the product it matches (or
  none), the shop, the size and any "was" price, shown as the shop's claim. Check or correct them,
  then Save or Discard all (both can be undone). Saves not reviewed yet wait for you ("Review …
  saved price" in Settings → Online prices).
- Flyers and catalogues: "Shop catalogues" in Promotions opens each shop's current catalogue in the app
  (Carrefour's flyers with their dates, Aziza's and MG's catalogues, the other shops' websites). A
  catalogue page is a picture, so when a page has no price data "Save price" reads what is on the screen
  with the phone's text recognition. In the review each line read from the picture shows its price and
  "was" price as fields to check and correct, with the flyer's dates and conditions; tick the ones to
  keep. A PDF catalogue does not open in the app: take a screenshot and use "Read a flyer page"
  (Promotions → Shop catalogues), which also reads a photo of a paper flyer. These prices are saved as
  "Website price · indicative", as the flyer's promotion until its last day.
Nothing read from a photo or a shop's page is saved until you confirm it.
Home — stock by place (pantry, fridge, freezer, cleaning, household, personal care, cats), items to use
soon, things running low, a weekly meal plan built from what you have and what is in season, cat costs.
Savings — money left this month, weekly/daily averages, projection, Pluxee, spending by category, month
by month, price changes and trips.

Prices — honest by design
- Every price shows where it came from (seen on the shelf, receipt, memory, estimate, or read online)
  and how old it is. Old prices are flagged, never presented as current; an estimate never reads as
  a verified price. Nothing is invented. Online search links open the browser; record what you find
  there as "Estimate" unless you saw it in the shop.
- Prices read from photos and saved from shop websites say so too, and only once you have checked
  them: a receipt gives your own receipt prices ("Receipt"), a shelf tag a price "seen on the shelf /
  label". A price saved from a shop's website reads "Website price · indicative", with the website
  and when it was checked: never an official or current price, and a "was" price on the page is the
  shop's own claim.
- Where the prices come from, and how far to trust them:
    Aziza            official retailer data: the weekly catalogue (about 400 products, the same in
                     every store) read from Aziza's own website, with its dates. "Official price" or
                     "Verified promotion" only while those dates are valid; next week's prices read
                     "Not active yet" and count for nothing; afterwards "Old price". A price only with
                     the Aziza card reads "Official price · with the Aziza card" and counts only once
                     you tick "We qualify" on it. Aziza publishes a price and its percentage, never the
                     normal price itself: the normal price the app works out from them is marked "≈",
                     and the one behind a card price you have not confirmed is an estimate ("≈ Normal
                     price · worked out from the −18.5% Aziza card price"). Like a "was" price on a
                     tag, it is the shop's own claim: a deal compared only with it is shown ("worked
                     out from the shop's −30%") but its saving is not counted; with a price of your
                     own or another shop's to compare with, the deal is judged against that.
    MG               indicative website prices (MG says "for information only"), read in the Android
                     app only: "Website price · indicative", never verified; old after 60 days
                     (21 for fresh food). Promotions are only in MG's catalogue pictures.
    Open Prices      community data: prices shoppers shared (Open Food Facts' Open Prices), found by
                     barcode, with their own date and shop. Always shown as "Community price" with
                     that date, never as a current or verified price; kept only for your shops and
                     left out when far from your other prices.
    Open Food Facts  product search only (names, brands, sizes, photos): no prices.
    Carrefour        store list and flyers only. Its terms forbid systematic extraction, so product
                     prices are left off (pending the household's decision): add the prices you see.
    Ben Yaghlane     the promotions of its online shop (shop.benyaghlane.tn), read from the TikTak API
                     its own pages use, twice a day: the price, the discount and the price after it.
                     The site gives no dates and the stores may have other prices, so they are
                     "Website price · indicative" with the time they were checked; the normal price is
                     the shop's own claim (counted only against another price you have). Its other
                     prices are not read.
    Monoprix, Géant  not available online: Monoprix's website blocks automated reading, Géant's
                     terms forbid it.
                     The app says so and uses only the prices you add.
                     For these shops and Carrefour, the Android app can open the shop's website for you
                     to browse; a price you save there yourself, one page at a time, is a "Website
                     price · indicative" (see Shop websites).
    Local shops      souk, butcher, greengrocer, attar…: only the prices you enter by hand.
- A website that refuses automated checks (a challenge or firewall page) is not asked again for 30
  minutes, and one that asks the app to slow down (too many requests) for as long as it asks; that
  lookup stops there. The messages and the item's sheet say so, with the time of the next try ("MG
  refused automated checks (next try after 10:31)", "MG asked us to slow down until 10:31").
- Promotions are checked against your own price history: inflated "was" prices, multi-buys that force
  extra purchases, bigger packs that cost more per kg, and conditional offers are called out.
- Preferences per product (preferred / accepted / excluded brands, quality, shops, ingredients, pack
  size, max price, substitutions, bulk) always win over the cheapest price.
- Savings are counted once per item. "Measured" = price paid confirmed and a shelf/receipt price at the
  usual shop to compare with; everything else is shown separately as "Estimated".

Photos — take one (Camera), pick one (Upload), or "Find" one on Open Food Facts (open database).
Found pictures stay "suggested" (dashed border) until you confirm them; a scanned/typed barcode gives
the exact product. Tap a thumbnail for full screen; pinch or double-tap to zoom.
Photo of Hubby — + next to "Share with Hubby" → tap the round picture under your own. It stays on this
phone (never synced; saved in backups) and Hubby's own photo replaces it once they add one.

Banner photo — the photo from the design mock-up was not available as a file (the image embedded in
the v2 page is a crop of the mock-up itself), so a free CC0 food photo is bundled
(rawpixel "Free fresh ingredients cooking image", CC0, via Openverse). Replace it any time:
Settings → Appearance → "Change banner photo", or replace app/src/main/assets/img/banner.jpg before
building.

Font — Nunito Sans, Copyright 2016 The Nunito Sans Project Authors, SIL Open Font License 1.1
(app/src/main/assets/fonts/OFL.txt, also packed in the APK).


3. LIVE SHARING BETWEEN BOTH PHONES (optional, free)
----------------------------------------------------
Without it, each phone keeps its own data and the list can be sent as a message (Plan → share icon).
The status pill next to "Share with Hubby" always says the truth: Local only / Sign in / Connecting /
Live / Offline · n to sync.

One-time setup (about 10 minutes, Supabase Free plan):
1. https://supabase.com → New project (any name, region close to Tunisia, e.g. Frankfurt or Paris).
2. SQL Editor → New query → paste the whole of supabase/schema.sql → Run.
3. Project Settings → API: copy the Project URL and the PUBLIC "anon" (or "publishable") key.
   NEVER use the "service_role"/secret key — the app refuses it, it must never be on a phone.
4. On phone 1: + next to "Share with Hubby" → paste URL and key → Connect → enter e-mail and password →
   "Create account" (confirm the e-mail if Supabase asks, then "Sign in") → "Create our household".
   Everything on this phone is uploaded.
5. Still on phone 1: "Invite Hubby" → "Send it" (code valid 7 days, single use).
6. On phone 2: same as step 4 with a second account, then enter the invite code → "Join our household".
   That phone's untouched starter list is dropped; anything already added on it is merged in.

How it behaves: changes are saved on the phone first and sent when online; the other phone receives
them within seconds while the app is open. If both of you change the same item at the same time, each
change is kept field by field (e.g. one changes the quantity, the other the note). Photos are uploaded
to a private storage bucket that only household members can read.


4. PRIVACY
----------
Data stays on the phone unless live sharing is set up (then: your own Supabase project, protected per
household by row-level security). No ads, no account anywhere else, and no analytics of the app's
own — but the text recognition built into the Android app sends Google usage statistics (see below).
The app's own requests for prices and store lists carry no cookies; the Android app reads MG and
Carrefour under its own name (TuniSmart/2.0, household shopping list), never pretending to be a
browser. Each outside service and exactly what it receives:
  search.openfoodfacts.org     what you type in "Add Items" (3 letters or more, after a short pause,
                               limited to products sold in Tunisia); the product name and brand for
                               photo search (automatic for list items without a photo, and "Find")
  world.openfoodfacts.org      a barcode you type or scan
  images.openfoodfacts.org     requests for the product pictures shown
  btoc.azizacdn.com            requests for Aziza's weekly catalogue, the same for everyone (its list
                               at most every 6 hours, its articles once per catalogue; looked at when
                               the app starts, comes back to the screen or back online), for the
                               details of the articles matched to your products (by Aziza's article
                               code) and for Aziza's store list; its article pictures (and
                               int01.azizacdn.com's) when shown
  api.tiktak.space             requests for the promotions of Ben Yaghlane's online shop, the same for
                               everyone (at most twice a day, its category list once a week; looked at
                               when the app starts, comes back to the screen or back online); the
                               article pictures from cloudtiktak.com when shown
  mg.tn (Android app only)     a product's name as search words, when you add, pick or check a
                               product; the request for MG's store list; MG's article pictures
  www.carrefour.tn (Android)   requests for its current flyers and its store list; no product names
  prices.openfoodfacts.org     a product's barcode (when one is known), when you add, pick or check a
                               product
  tile.openstreetmap.org       the map tiles of the area shown, only when a map is open
  overpass-api.de              your home's area (its position rounded to about 1 km), only when you
                               tap "Find shops near home"; otherwise the shops come from the copy of
                               OpenStreetMap saved in the app and nothing is sent
  Google (ML Kit, Android)     statistics on how the text recognition performs and is used, sent by
                               Google's ML Kit library built into the app; never the photos or the
                               text read from them
Nothing else is sent to them: not your list as such, your prices, your spending or who you are.
Aziza, MG, Carrefour and Open Prices can each be turned off in Settings → Online prices: nothing is
then asked of that website (prices, flyer list, store list); its branch list then uses the copy read
earlier or the OpenStreetMap copy saved in the app.
Photos of receipts and price tags (Android app): the text is read on the phone by Google ML Kit,
built into the app, so it works offline; the app never sends the photos or their text anywhere. ML
Kit itself sends Google performance and usage statistics about the text recognition, not the photos
(see the list above).
The shop browser (Android app) is a browser that you drive. It connects the phone directly to the
shop's website, like any browser: the site sees your connection (the phone's internet address) and
the phone's usual browser identity (its Android WebView, which shows that the page is open inside an
app), and the cookies it sets stay in the app (cookies of other sites are off); Android's Safe
Browsing check against dangerous sites stays on, as in the phone's browser. The app reads a page only
when you tap Save price, and only that page (on a page with no price data, the picture of what is on the
screen, read on the phone like a photo); what it finds goes to the review on this phone. It never
gets around a site's checks or refusals: if a site shows a check, you pass it yourself as you would
in any browser; if it refuses, the app does not try to get around it.
Location: the phone's location is read only when you tap "Use my location" (Android may ask whether
to allow approximate or precise location). The home is saved on the phone, rounded to about 10 m; it
leaves the phone only as stated above (rounded to about 1 km, on that tap), in backups you save, and
— with live sharing — in your household's own Supabase project. Links ("Open ↗", flyers, "Maps")
open in your browser or maps app, which then receives the address or the branch's position.


5. CREDITS AND LICENCES
-----------------------
- OpenStreetMap: shop data © OpenStreetMap contributors, Open Database License (ODbL) 1.0. The app
  ships a copy of the food shops and markets of Tunisia mapped in OpenStreetMap (bundled extract of
  27 Dec 2026, app/src/main/assets/data/osm-shops-tn.json, made with tools/osm-extract.js); shops
  found by "Find shops near home" come from the same database.
- Map tiles © OpenStreetMap (tile.openstreetmap.org, under its tile usage policy).
- Open Food Facts (product names, brands, sizes) and Open Prices (community prices): Open Database
  License (ODbL); product photos under CC BY-SA.
- Leaflet 1.9.4 (the map), BSD-2-Clause: app/src/main/assets/vendor/leaflet/LICENSE.
- Google ML Kit text recognition (built into the Android app), under Google's ML Kit terms.
- Nunito Sans (SIL Open Font License 1.1) and the CC0 banner photo: see section 2.


6. FOR DEVELOPERS
-----------------
app/src/main/assets/          the web app (no build step, no dependencies)
  js/engine/                  pure decision engine: units, parsing, prices & promotions, preferences,
                              inventory, basket optimiser, bulk, meals, budget, search and synonyms,
                              article matching, deals (promos.js), whole baskets (scenarios.js),
                              trips (trip.js), receipts and price tags read from their text
                              (receipt.js) (testable in Node)
  js/data/  js/app/           IndexedDB store, seed data, sources of prices, household actions,
                              photos, suggestions, online price feeds (net.js, pricefeed.js,
                              feeds/aziza, mg, carrefour, openprices), branches and places, location,
                              text read from photos by the phone app (ocr.js), prices saved from
                              shop websites (webprices.js)
  js/sync/                    Supabase sync (REST + realtime websocket, no SDK)
  js/ui/                      screens and sheets, suggestions, map, branch picker, deals and ways,
                              receipt and tag photos (scan.js), shop websites (webprices.js)
  js/browse/extract.js        what Save price reads in a shop's page (run in the shop browser only)
  data/osm-shops-tn.json      the copy of OpenStreetMap shops (tools/osm-extract.js turns an Overpass
                              answer of tools/osm-shops-tn.overpassql into it)
  vendor/leaflet/             Leaflet 1.9.4, loaded the first time a map is shown
app/src/main/java/…/MainActivity.java   WebView host: secure asset origin, camera/upload, insets,
                              back button, share, backup export, one-time migration (assets/migrate.html),
                              the bridge to the Java parts below
  NativeFetcher.java          the Android app's requests to MG and Carrefour (under its own name)
  PhotoText.java              text recognition of a photo on the phone (Google ML Kit, built in)
  BrowseActivity.java         the shop browser with its Save price button
  BrowseSaves.java            what Save price kept, until the web app takes it for review
supabase/schema.sql           tables, row-level security, invite codes, merge function, storage policies
legacy/index-v1.html          the first version, kept for reference (not bundled)

Tests (Node 18+, run from the project folder; the browser tests need Playwright with Chromium)
  node --test --test-concurrency=1             every tests/*.test.js file, no browser and no network:
                                               engine calculations, prices and promotions, preferences and
                                               the shop plan, stock, meals and cats, budget and savings,
                                               backup and photo sync, suggestions, price feeds (synthetic
                                               answers in tests/fixtures/feeds), deals, trips and branches,
                                               receipts and tags (synthetic text recognition answers in
                                               tests/fixtures/ocr), saves from the shop browser, and the
                                               phone app's Java code, read as text
  ES5 check                                    the assets are plain ES5 scripts for older WebViews: run
                                               es5-check.js (a review tool kept outside this repository) on
                                               app/src/main/assets; it must report 0 with ES5 syntax errors
                                               (no let/const, arrow functions, classes, template literals,
                                               destructuring, default parameters, spread; no includes,
                                               Object.values/entries, padStart, Promise finally, flat)
  node tools/serve.js 18765                    static server for the browser checks, then:
  BASE=http://127.0.0.1:18765/ PW_DIR=<folder with node_modules/playwright> node tests/ui-all.js <screenshot folder>
                                               runs ui-smoke.js and the seven feature checks (ui-A1 suggestions,
                                               ui-A2a price feeds, ui-A2b prices and sources, ui-B branches,
                                               map and trips, ui-C deals and ways, ui-D receipt and tag photos,
                                               ui-E shop websites), one browser at a time,
                                               and prints one total. Each can also run alone (same BASE and
                                               PW_DIR; ONLY=smoke,B runs only those). Fully offline: every outside
                                               host gets a synthetic answer (tests/fixtures/ui-mocks.js) and
                                               any other request fails the run with its address.
  ui-smoke.js alone                            every screen, button and form at 360 and 320 px, light and dark,
                                               restart persistence, offline, and the new features end to end
  PW_DIR=<folder with node_modules/playwright> node tests/sync-two-phones.js
                                               two phones live-syncing through a local Supabase mock
                                               (tools/mock-supabase.js, started and stopped by the test on port
                                               18766): join, realtime, offline edits, field merge, photos,
                                               paging, late commits, dead connections
