TuniSmart — household shopping & savings (Android)
==================================================

A shared shopping list for two adults and two cats that learns where each product is cheapest, plans
the cheapest realistic trip (including travel), tracks the 750 DT monthly budget, stock at home,
meals and savings. Everything works offline on the phone; live sharing between both phones is optional.


1. BUILD AND INSTALL THE APK (no Android Studio needed)
-------------------------------------------------------
1. Push this folder to the GitHub repository (keep the hidden .github folder).
2. GitHub → Actions → "Build TuniSmart Android APK" → wait for the green check
   (or "Run workflow" to build again).
3. Open the run → Artifacts → download "TuniSmart-debug-apk" → unzip → app-debug.apk.
4. Copy app-debug.apk to the phone, open it, allow installation.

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
- (+)/(−) change the quantity. Tap an item for its photo, prices, preferences and stock.
- ‹ switches lists, the clock shows past trips, the sliders open list options and settings,
  + next to "Share with Hubby" opens sharing.
Plan (cart icon)
- The cheapest realistic way to buy the list: which shop for which item, travel cost, and the saving
  compared with buying everything at your usual shop (Carrefour). An extra shop is only added when it
  saves at least the amount set in trip settings (default 3 DT) after travel.
- Tick items while shopping, then "Finish trip": correct the amounts from the receipt. This records
  spending, Pluxee/card/cash, receipt prices, stock at home and savings.
Home — stock by place (pantry, fridge, freezer, cleaning, household, personal care, cats), items to use
soon, things running low, a weekly meal plan built from what you have and what is in season, cat costs.
Savings — money left this month, weekly/daily averages, projection, Pluxee, spending by category, month
by month, price changes and trips.

Prices — honest by design
- Every price shows where it came from (seen on the shelf, receipt, memory, estimate) and how old it
  is. Old prices are flagged, never presented as current. Nothing is invented and there is no live
  connection to any shop's catalogue. Online search links open the browser; record what you find
  there as "Estimate" unless you saw it in the shop.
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
household by row-level security). Photo search sends the product name/brand to Open Food Facts.
No analytics, no ads, no other servers.


5. FOR DEVELOPERS
-----------------
app/src/main/assets/          the web app (no build step, no dependencies)
  js/engine/                  pure decision engine: units, parsing, prices & promotions, preferences,
                              inventory, basket optimiser, bulk, meals, budget (testable in Node)
  js/data/  js/app/           IndexedDB store, seed data, household actions, photos
  js/sync/                    Supabase sync (REST + realtime websocket, no SDK)
  js/ui/                      screens and sheets
app/src/main/java/…/MainActivity.java   WebView host: secure asset origin, camera/upload, insets,
                              back button, share, backup export, one-time migration (assets/migrate.html)
supabase/schema.sql           tables, row-level security, invite codes, merge function, storage policies
legacy/index-v1.html          the first version, kept for reference (not bundled)

Tests (Node 18+, run from the project folder; the two browser tests need Playwright with Chromium)
  node --test                                  every tests/*.test.js file, no browser: engine calculations,
                                               prices and promotions, preferences and the shop plan, stock,
                                               meals and cats, budget and savings, backup and photo sync
  node tools/serve.js 18765                    static server for the screen test, then:
  BASE=http://127.0.0.1:18765/ PW_DIR=<folder with node_modules/playwright> node tests/ui-smoke.js <screenshot folder>
                                               every screen, button and form at 360 and 320 px, light and dark,
                                               restart persistence, offline
  PW_DIR=<folder with node_modules/playwright> node tests/sync-two-phones.js
                                               two phones live-syncing through a local Supabase mock
                                               (tools/mock-supabase.js, started and stopped by the test on port
                                               18766): join, realtime, offline edits, field merge, photos,
                                               paging, late commits, dead connections
