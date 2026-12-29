Synthetic fixtures for tests/feeds.test.js and tests/net.test.js (design D12).
They are shaped like the answers recorded by the audit of 26/12/2026 (field names, types, nesting), but every
name, brand, price, code, address and coordinate is invented. Never copy retailer pages, catalogues or store lists here.
Dates: the current Aziza week is Wednesday 23 to Tuesday 29 December 2026; the tests run on Saturday 26 December 2026.

mock-routes.js turns these fixtures into Playwright route answers for the two hosts a page can reach
(btoc.azizacdn.com, prices.openfoodfacts.org), with the week moved to the week of the run: tests/ui-A2a.js uses it, and
tests/ui-smoke.js needs the same two lines at integration (`const a = FEEDS.answer(u, Date.now()); if (a) return route.fulfill(a);`).
Integration: it also answers the article pictures of btoc/int01.azizacdn.com with a tiny PNG (a missing picture is a
console error in the browser checks). tests/fixtures/ui-mocks.js uses it for every browser check, with the other hosts
the app can reach (Open Food Facts, map tiles, Overpass, the saved copy of OpenStreetMap shops).

Ben Yaghlane (28/12): benyaghlane-categories.json and benyaghlane-promos-p1/p2.json are shaped like the TikTak API answers
of its online shop (api.tiktak.space categories-read / products-read); every article, price and code is invented.
mock-routes.js answers them, and the article pictures of cloudtiktak.com with the tiny PNG.
