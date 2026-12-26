// Two-phone live-sync test against the local Supabase mock (tools/mock-supabase.js), one browser, two contexts.
// Usage: PW_DIR=<dir containing node_modules/playwright> node tests/sync-two-phones.js
// Starts the mock itself (port 18766, realtime join reply delayed 1.2 s) and stops it at the end.
// SYNC_JS=<file> (optional) runs the checks against another copy of js/sync/sync.js.
'use strict';
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const pw = require(process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules', 'playwright') : 'playwright');

const PORT = 18766, ORIGIN = 'http://127.0.0.1:' + PORT, BASE = ORIGIN + '/';
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const ANON = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ iss: 'supabase', ref: 'mock', role: 'anon' }) + '.sig';
const SERVICE = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ iss: 'supabase', ref: 'mock', role: 'service_role' }) + '.sig';
const NETWORK_NOISE = /ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_CONNECTION|WebSocket connection|Failed to load resource/;

const results = [];
function ok(name, cond, extra) { results.push({ name, pass: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined && extra !== '' ? ' — ' + extra : '')); }
async function check(name, fn) {
  const t0 = Date.now();
  try { const extra = await fn(); ok(name, true, extra !== undefined ? extra : (Date.now() - t0) + ' ms'); } catch (e) { ok(name, false, String(e.message || e).split('\n')[0]); }
}
function getJson(p) {
  return new Promise((resolve, reject) => http.get(ORIGIN + p, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }).on('error', reject));
}
async function waitForServer() {
  for (let i = 0; i < 50; i++) { try { await getJson('/__debug/state'); return; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error('mock server did not start');
}

async function phone(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await ctx.route('**/*', (route) => (route.request().url().startsWith(ORIGIN) ? route.continue() : route.abort()));
  // Optional SYNC_JS=<file>: serve that file as js/sync/sync.js, to check that these checks catch a regression.
  if (process.env.SYNC_JS) await ctx.route('**/js/sync/sync.js', (route) => route.fulfill({ path: process.env.SYNC_JS, contentType: 'text/javascript' }));
  const page = await ctx.newPage();
  const P = { name, ctx, page, errors: [], noise: 0 };
  page.on('pageerror', (e) => P.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() !== 'error') return; if (NETWORK_NOISE.test(m.text())) P.noise++; else P.errors.push('console: ' + m.text()); });
  await page.goto(BASE);
  await page.waitForSelector('#items li.item', { timeout: 15000 });
  return P;
}
const outboxEmpty = (P, ms) => P.page.waitForFunction(() => Object.keys(TS.store.meta('outbox', {}) || {}).length === 0, null, { timeout: ms || 10000 });
const listOf = (P) => P.page.evaluate(() => {
  const id = TS.actions.activeListId();
  return TS.store.all('listItems').filter((i) => i.listId === id && !i.purchased).map((i) => i.id + '|' + i.name + '|' + i.qty + '|' + (i.done ? 1 : 0)).sort();
});

(async () => {
  const mock = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'mock-supabase.js'), String(PORT)], { env: Object.assign({}, process.env, { MOCK_JOIN_DELAY_MS: '1200' }), stdio: 'ignore' });
  const stopMock = () => { try { mock.kill(); } catch (e) { /* already gone */ } };
  process.on('exit', stopMock);
  let browser;
  try {
    await waitForServer();
    browser = await pw.chromium.launch({ headless: true });
    const A = await phone(browser, 'A');
    const B = await phone(browser, 'B');

    // g) the secret key is refused and nothing is stored
    const svc = await A.page.evaluate((k) => { try { TS.sync.configure('http://127.0.0.1:18766', k); return 'accepted'; } catch (e) { return e.message; } }, SERVICE);
    ok('service_role key is refused', /service-role/i.test(svc) && !(await A.page.evaluate(() => TS.sync.configured())), svc);

    for (const P of [A, B]) await P.page.evaluate((k) => TS.sync.configure('http://127.0.0.1:18766', k), ANON);
    await A.page.evaluate(() => TS.actions.setProfile({ name: 'Amira' }));
    await B.page.evaluate(() => TS.actions.setProfile({ name: 'Karim' }));
    const sa = await A.page.evaluate(() => TS.sync.signUp('amira@test.local', 'secret123').then((r) => TS.sync.afterSignIn().then((h) => ({ r, h, st: TS.sync.status().state }))));
    const sb = await B.page.evaluate(() => TS.sync.signUp('karim@test.local', 'secret123').then((r) => TS.sync.afterSignIn().then((h) => ({ r, h, st: TS.sync.status().state }))));
    ok('both signed up, no household yet', sa.r.signedIn && sb.r.signedIn && sa.h.household === null && sa.st === 'no-household' && sb.st === 'no-household', sa.st + '/' + sb.st);

    // A creates the household (uploads its data), status honest until the realtime join is confirmed
    await A.page.evaluate(() => TS.sync.createHousehold('Our home', 'Amira'));
    const pillA = await A.page.textContent('#syncPill');
    ok('e) A: pill is not "Live" before the join reply', !/^Live$/.test(pillA.trim()), JSON.stringify(pillA));
    await check('e) A: pill turns "Live" after the join reply', async () => {
      await A.page.waitForFunction(() => TS.sync.status().state === 'live' && document.querySelector('#syncPill').textContent === 'Live', null, { timeout: 8000 });
    });
    await outboxEmpty(A);
    const st0 = await getJson('/__debug/state');
    ok('A uploaded its data', st0.records.length > 50, st0.records.length + ' records on the server');

    const inv = await A.page.evaluate(() => TS.sync.createInvite());
    ok('invite code looks right', /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(inv.code), inv.code);

    await B.page.evaluate((code) => TS.sync.joinHousehold(code, 'Karim'), inv.code);
    const pillB = await B.page.textContent('#syncPill');
    ok('e) B: pill is not "Live" before the join reply', !/^Live$/.test(pillB.trim()), JSON.stringify(pillB));
    await check('e) B: pill turns "Live" after the join reply', async () => {
      await B.page.waitForFunction(() => TS.sync.status().state === 'live' && document.querySelector('#syncPill').textContent === 'Live', null, { timeout: 8000 });
    });
    await outboxEmpty(B);
    const reuse = await B.page.evaluate((code) => TS.sync.joinHousehold(code, 'Karim').then(() => 'accepted', (e) => e.message), inv.code);
    ok('invite code is single use', /not valid/i.test(reuse), reuse);

    // a) same list, no duplicated starter data
    await A.page.waitForTimeout(500);
    const la = await listOf(A), lb = await listOf(B);
    ok('a) B has exactly A\'s list items', la.length > 0 && JSON.stringify(la) === JSON.stringify(lb), la.length + ' vs ' + lb.length);
    const namesB = lb.map((x) => x.split('|')[1]);
    ok('a) no duplicates on B', new Set(namesB).size === namesB.length);
    const counts = async (P) => P.page.evaluate(() => ['products', 'sellers', 'prices', 'recipes', 'lists'].map((c) => TS.store.all(c).length).join('/'));
    const ca = await counts(A), cb = await counts(B);
    ok('a) same products/sellers/prices/recipes/lists on both', ca === cb, ca + ' vs ' + cb);
    ok('a) same rows on screen', (await A.page.locator('#items li.item').count()) === (await B.page.locator('#items li.item').count()));

    // b) realtime add
    await A.page.fill('#addInput', 'harissa Sicam');
    await A.page.press('#addInput', 'Enter');
    await check('b) B shows A\'s new item within 3 s, no reload', async () => {
      const t0 = Date.now();
      await B.page.waitForFunction(() => [...document.querySelectorAll('#items .item-name')].some((e) => /harissa/i.test(e.textContent)), null, { timeout: 3000 });
      return (Date.now() - t0) + ' ms';
    });

    // c) B ticks it in the plan, A sees it done
    const hId = await B.page.evaluate(() => (TS.store.all('listItems').find((i) => /harissa/i.test(i.name)) || {}).id);
    await B.page.click('.tab[data-tab="cart"]');
    await B.page.click('#view-cart [data-action="toggle-done"][data-id="' + hId + '"]');
    await check('c) A sees B\'s tick', async () => {
      await A.page.waitForFunction((id) => { const it = TS.store.get('listItems', id); return it && it.done; }, hId, { timeout: 4000 });
      await A.page.waitForFunction(() => [...document.querySelectorAll('#items li.item.done .item-name')].some((e) => /harissa/i.test(e.textContent)), null, { timeout: 2000 });
    });
    await B.page.click('.tab[data-tab="lists"]');

    // d) offline edit on B + concurrent edit on A → both fields survive
    const X = la.find((x) => x.split('|')[3] === '0').split('|')[0];
    const uidB = await B.page.evaluate(() => TS.sync.session().user.id);
    const merges0 = (await getJson('/__debug/state')).stats.patchMerges || 0;
    await B.ctx.setOffline(true);
    await getJson('/__debug/drop?user=' + uidB); // the phone also stops receiving realtime
    await B.page.evaluate((id) => TS.actions.updateItem(id, { qty: 7 }), X);
    await check('e) B: pill shows "Offline · 1 to sync"', async () => {
      await B.page.waitForFunction(() => /^Offline · 1 to sync$/.test(document.querySelector('#syncPill').textContent), null, { timeout: 6000 });
      return await B.page.textContent('#syncPill');
    });
    await A.page.evaluate((id) => TS.actions.updateItem(id, { note: 'ripe ones please' }), X);
    await outboxEmpty(A);
    await B.page.waitForTimeout(300);
    await B.ctx.setOffline(false);
    await check('d) B ends with B\'s qty and A\'s note', async () => {
      await B.page.waitForFunction((id) => { const it = TS.store.get('listItems', id); return it && Number(it.qty) === 7 && it.note === 'ripe ones please'; }, X, { timeout: 12000 });
    });
    await check('d) A ends with B\'s qty and A\'s note', async () => {
      await A.page.waitForFunction((id) => { const it = TS.store.get('listItems', id); return it && Number(it.qty) === 7 && it.note === 'ripe ones please'; }, X, { timeout: 12000 });
    });
    const st1 = await getJson('/__debug/state');
    const rowX = st1.records.find((r) => r.collection === 'listItems' && r.id === X);
    ok('d) server row has both fields', rowX && Number(rowX.data.qty) === 7 && rowX.data.note === 'ripe ones please');
    ok('d) the server-side field merge was used', (st1.stats.patchMerges || 0) > merges0, 'patch merges ' + merges0 + ' → ' + (st1.stats.patchMerges || 0));
    await check('e) B: back to "Live" after reconnecting', async () => {
      await B.page.waitForFunction(() => document.querySelector('#syncPill').textContent === 'Live', null, { timeout: 10000 });
    });

    // f) a photo taken on A appears on B
    const pid = await A.page.evaluate(() => TS.store.all('listItems').find((i) => /harissa/i.test(i.name)).productId);
    const imgId = await A.page.evaluate(async (productId) => {
      const c = document.createElement('canvas'); c.width = 64; c.height = 48;
      const g = c.getContext('2d'); g.fillStyle = '#36c184'; g.fillRect(0, 0, 64, 48); g.fillStyle = '#fff'; g.fillRect(8, 8, 20, 20);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      const doc = await TS.images.attachFile(productId, new File([blob], 'photo.jpg', { type: 'image/jpeg' }));
      return doc.id;
    }, pid);
    await check('f) A uploads the photo to household storage', async () => {
      await A.page.waitForFunction((id) => { const d = TS.store.get('images', id); return d && d.remotePath; }, imgId, { timeout: 8000 });
    });
    await check('f) B receives the photo record and can display it', async () => {
      await B.page.waitForFunction((id) => { const d = TS.store.get('images', id); return d && d.remotePath; }, imgId, { timeout: 8000 });
      const u = await B.page.evaluate((id) => TS.images.url(id), imgId);
      if (!/^blob:/.test(u || '')) throw new Error('url() gave ' + u);
      const prod = await B.page.evaluate((p) => TS.store.get('products', p).imageId, pid);
      if (prod !== imgId) throw new Error('product on B points at ' + prod);
      await B.page.waitForFunction((id) => { const im = document.querySelector('#items img.thumb[data-img="' + id + '"]'); return im && im.complete && im.naturalWidth > 0; }, imgId, { timeout: 4000 });
      return 'thumbnail rendered';
    });

    // Bulk changes (more than one 500-row page). Bulk rows are price records of a test product, removed again in j).
    const bulk = (P, n) => P.page.evaluate((count) => { for (let i = 0; i < count; i++) TS.store.put('prices', { productId: 'p_bulktest', sellerId: 'carrefour', price: 1 + i / 1000, packQty: 1, packUnit: 'unit', date: '2026-12-01', source: 'user' }); }, n);
    const bulkCount = (P) => P.page.evaluate(() => TS.store.all('prices').filter((r) => r.productId === 'p_bulktest').length);

    // k) B misses 520 changes while offline; while its paged catch-up is in flight, A changes one more thing
    await B.ctx.setOffline(true);
    await getJson('/__debug/drop?user=' + uidB);
    await bulk(A, 520);
    await outboxEmpty(A, 20000);
    await getJson('/__debug/slowpull?ms=2500');
    await B.ctx.setOffline(false);
    let subscribed = false;
    for (let i = 0; i < 100 && !subscribed; i++) {
      subscribed = (await getJson('/__debug/state')).sockets.some((c) => c.userId === uidB && c.topics.length > 0);
      if (!subscribed) await new Promise((r) => setTimeout(r, 100));
    }
    await bulk(A, 1); // reaches B by realtime while B's first page is still on its way
    await check('k) a realtime change during B\'s paged catch-up does not make B skip rows', async () => {
      if (!subscribed) throw new Error('B did not resubscribe');
      await B.page.waitForFunction(() => document.querySelector('#syncPill').textContent === 'Live', null, { timeout: 20000 });
      const n = await bulkCount(B);
      if (n !== 521) throw new Error('B has ' + n + ' of 521 new rows');
      return '521/521 rows after reconnecting';
    });
    await getJson('/__debug/slowpull?ms=0');

    // i) a full page (500) of rows the phone already has must not make pull() loop forever
    const pulls0 = (await getJson('/__debug/state')).stats.pulls;
    const pullRes = await A.page.evaluate(() => {
      TS.store.setMeta('syncState', Object.assign({}, TS.store.meta('syncState', {}), { cursor: null }));
      return Promise.race([TS.sync.pullNow().then(() => 'done'), new Promise((r) => setTimeout(() => r('still pulling after 6 s'), 6000))]);
    });
    const pulls1 = (await getJson('/__debug/state')).stats.pulls;
    ok('i) pull() over ≥ 500 already-known rows finishes', pullRes === 'done' && pulls1 - pulls0 <= 3, pullRes + ', ' + (pulls1 - pulls0) + ' page request(s)');

    // j) several sync triggers at once (join reply + "online" + Sync now) push each change exactly once
    const sj0 = (await getJson('/__debug/state')).stats;
    await A.page.evaluate(() => {
      TS.store.all('prices').filter((r) => r.productId === 'p_bulktest').forEach((r) => TS.store.remove('prices', r.id));
      TS.sync.pullNow(); TS.sync.pullNow(); TS.sync.pullNow();
    });
    await outboxEmpty(A, 20000);
    await A.page.waitForTimeout(1500); // let any overlapping push chain finish
    const sj1 = (await getJson('/__debug/state')).stats;
    const dupes = (sj1.patchMerges || 0) - (sj0.patchMerges || 0);
    ok('j) overlapping sync triggers push each change once', sj1.writes - sj0.writes === 521 && dupes === 0, (sj1.writes - sj0.writes) + ' server writes for 521 deletions, ' + dupes + ' re-push merge(s)');
    await check('j) B receives all 521 deletions', async () => {
      await B.page.waitForFunction(() => TS.store.all('prices').filter((r) => r.productId === 'p_bulktest').length === 0, null, { timeout: 10000 });
    });

    // l) a push that committed late (its timestamp is older than rows B already pulled) and that realtime never
    //    announced must still reach B on the next pull.
    await A.page.evaluate((id) => TS.actions.updateItem(id, { note: 'fresh row so B pulls a recent cursor' }), X);
    await outboxEmpty(A);
    await B.page.evaluate(() => TS.sync.pullNow());
    const hid = await A.page.evaluate(() => TS.sync.householdId());
    const lateId = 'pr_late_commit_test';
    const lateDoc = { id: lateId, productId: 'p_bulktest', sellerId: 'carrefour', price: 9.99, packQty: 1, packUnit: 'unit', date: '2026-12-01', source: 'user' };
    await getJson('/__debug/late?hid=' + hid + '&c=prices&id=' + lateId + '&age=20&data=' + encodeURIComponent(JSON.stringify(lateDoc)));
    await check('l) a late-committed row missed by realtime still arrives on the next pull', async () => {
      const cursor = await B.page.evaluate(() => TS.store.meta('syncState', {}).cursor);
      await B.page.evaluate(() => TS.sync.pullNow());
      const got = await B.page.evaluate((id) => !!TS.store.get('prices', id), lateId);
      if (!got) throw new Error('B never got the row (B cursor ' + cursor + ')');
      return 'arrived although older than B\'s cursor';
    });
    await A.page.evaluate((id) => TS.store.remove('prices', id), lateId);
    await outboxEmpty(A);

    // m) a connection that stops answering heartbeats (socket still looks open) is rebuilt, instead of saying "Live"
    await B.page.evaluate(() => TS.sync._heartbeatMs(400));
    await getJson('/__debug/noheartbeat?on=1');
    await check('m) B stops saying "Live" when heartbeats go unanswered', async () => {
      await B.page.waitForFunction(() => TS.sync.status().state !== 'live', null, { timeout: 4000 });
      return JSON.stringify(await B.page.textContent('#syncPill'));
    });
    await getJson('/__debug/noheartbeat?on=0');
    await check('m) B reconnects by itself and is "Live" again', async () => {
      await B.page.waitForFunction(() => TS.sync.status().state === 'live' && document.querySelector('#syncPill').textContent === 'Live', null, { timeout: 15000 });
    });
    await B.page.evaluate(() => TS.sync._heartbeatMs(25000));
    await A.page.fill('#addInput', 'semoule fine');
    await A.page.press('#addInput', 'Enter');
    await check('m) realtime works again after the reconnect', async () => {
      await B.page.waitForFunction(() => [...document.querySelectorAll('#items .item-name')].some((e) => /semoule/i.test(e.textContent)), null, { timeout: 4000 });
    });

    // h) errors
    const errs = A.errors.concat(B.errors);
    ok('h) no page or console errors', errs.length === 0, errs.length ? errs.slice(0, 4).join(' | ') : '(ignored ' + (A.noise + B.noise) + ' expected network messages from the offline phase / blocked hosts)');
    const st2 = await getJson('/__debug/state');
    console.log('mock stats:', JSON.stringify(st2.stats));
  } catch (e) {
    ok('test ran to completion', false, e.message.split('\n')[0]);
  } finally {
    if (browser) await browser.close();
    stopMock();
  }
  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
})();
