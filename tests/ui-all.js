// Every browser check, one after another against the same BASE (one browser at a time): tests/ui-smoke.js (the whole app
// and the upgrade end to end), then the per-track checks ui-A1 (suggestions), ui-A2a (price feeds), ui-A2b (prices and
// sources), ui-B (branches, map, trips), ui-C (deals, ways to buy the list), ui-D (receipt and price-tag photos, with the
// phone's text recognition mocked) and ui-E (shop websites: the shop browser mocked, its saves reviewed). Prints each script's result and one total;
// exits 1 when any check failed, a script stopped early or a request reached a host no mock answers (the scripts print
// "UNMOCKED <url>" for it; ui-B and ui-C also fail their own "nothing else was contacted" checks). All of them run
// offline, on synthetic data.
// Usage: node tools/serve.js <port> & ; BASE=http://127.0.0.1:<port>/ PW_DIR=<dir containing node_modules/playwright> node tests/ui-all.js <screenshot dir>
// ONLY=smoke,B runs only the scripts whose names contain one of those words.
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const OUT = process.argv[2] || path.join(__dirname, 'shots-all');
const SCRIPTS = ['ui-smoke.js', 'ui-A1.js', 'ui-A2a.js', 'ui-A2b.js', 'ui-B.js', 'ui-C.js', 'ui-D.js', 'ui-E.js'];
const ONLY = String(process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const LIMIT_MS = 6 * 60 * 1000; // one script; the whole run stays within a few minutes

if (!process.env.BASE) console.log('BASE is not set: each script uses its own default address');

function run(script, dir) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    const child = spawn(process.execPath, [path.join(__dirname, script), dir], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const take = (chunk) => { const s = chunk.toString(); out += s; process.stdout.write(s); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => { out += '\nFAIL ' + script + ' did not finish within ' + LIMIT_MS / 60000 + ' min\n'; child.kill(); }, LIMIT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      const pass = (out.match(/^PASS /gm) || []).length, fail = (out.match(/^FAIL /gm) || []).length;
      const summary = /(\d+)\/(\d+) (checks )?passed/.exec(out);
      const unmocked = out.match(/^UNMOCKED .*$/gm) || [];
      resolve({ script, pass, fail, code, unmocked, finished: !!summary, seconds: Math.round((Date.now() - t0) / 1000) });
    });
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const rows = [];
  for (const script of SCRIPTS) {
    if (ONLY.length && !ONLY.some((w) => script.toLowerCase().indexOf(w.toLowerCase()) !== -1)) continue;
    const dir = path.join(OUT, script.replace(/\.js$/, ''));
    fs.mkdirSync(dir, { recursive: true });
    console.log('\n===== ' + script + ' =====');
    rows.push(await run(script, dir));
  }
  console.log('\n===== all browser checks =====');
  let pass = 0, fail = 0, broken = 0, leaks = 0;
  rows.forEach((r) => {
    pass += r.pass; fail += r.fail; leaks += r.unmocked.length;
    const stopped = !r.finished || (r.code !== 0 && r.fail === 0);
    if (stopped) broken++;
    console.log((r.fail || stopped || r.unmocked.length ? 'FAIL ' : 'ok   ') + r.script.padEnd(12) + ' ' + r.pass + '/' + (r.pass + r.fail) + ' passed' +
      (stopped ? ' — stopped early (exit ' + r.code + ')' : '') + (r.unmocked.length ? ' — ' + r.unmocked.length + ' request(s) to a host no mock answers' : '') + ' (' + r.seconds + ' s)');
    r.unmocked.slice(0, 5).forEach((l) => console.log('       ' + l));
  });
  console.log('\nTotal: ' + pass + '/' + (pass + fail) + ' checks passed in ' + rows.length + ' scripts' + (broken ? ', ' + broken + ' script(s) stopped early' : '') +
    (leaks ? ', ' + leaks + ' unmocked request(s)' : ''));
  process.exit(fail || broken || leaks ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
