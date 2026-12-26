// Local mock of the Supabase subset TuniSmart uses (auth, PostgREST tables + RPCs, storage, realtime websocket),
// following supabase/schema.sql semantics. It also serves the web assets so page and API share one origin.
// For tests only: node tools/mock-supabase.js [port]   (no dependencies)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.argv[2] || process.env.MOCK_PORT || 18766);
const JOIN_DELAY = Number(process.env.MOCK_JOIN_DELAY_MS || 0);
const ROOT = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json' };

// ------------------------------------------------------------------ state
const users = new Map();          // email -> { id, email, password }
const tokens = new Map();         // access token -> user id
const refreshTokens = new Map();  // refresh token -> user id
const households = new Map();     // id -> { id, name, created_by }
const members = [];               // { household_id, user_id, display_name, role }
const invites = [];               // { code_hash, household_id, expires_at, used_by, used_at }
const records = new Map();        // hid|collection|id -> row
const objects = new Map();        // storage path -> { body, type }
const sockets = new Set();        // { sock, topics:Set, userId }
const stats = { pushes: 0, pulls: 0, writes: 0, realtimeSent: 0, joins: 0, refusedJoins: 0 };
let pullDelay = 0; // /__debug/slowpull?ms=N — answer records pages N ms late (rows are read when the request arrives)

let lastMicros = 0;
function nowTs() {
  let us = Date.now() * 1000;
  if (us <= lastMicros) us = lastMicros + 1;
  lastMicros = us;
  const d = new Date(Math.floor(us / 1000));
  return d.toISOString().replace(/\.\d{3}Z$/, '.' + String(us % 1000000).padStart(6, '0') + '+00:00');
}
/** Sortable key (microseconds since 1970, zero-padded) for any ISO timestamp, with 3 or 6 decimals, Z or +00:00. */
function tsKey(s) {
  const m = /^(.*?)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(String(s));
  if (!m) return String(s);
  const ms = Date.parse(m[1] + m[3]);
  const frac = ((m[2] || '') + '000000').slice(0, 6);
  return String(Math.floor(ms / 1000) * 1000000 + Number(frac)).padStart(20, '0');
}
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function issue(user) {
  const access = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ sub: user.id, role: 'authenticated', email: user.email, exp: Math.floor(Date.now() / 1000) + 3600, n: crypto.randomUUID() }) + '.mock';
  const refresh = crypto.randomBytes(16).toString('hex');
  tokens.set(access, user.id); refreshTokens.set(refresh, user.id);
  return { access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: user.id, email: user.email } };
}
const isMember = (hid, uid) => members.some((m) => m.household_id === hid && m.user_id === uid);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ------------------------------------------------------------------ helpers
function send(res, status, body, headers) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, Object.assign({ 'Content-Type': isBuf ? 'application/octet-stream' : 'application/json', 'Cache-Control': 'no-store' }, headers || {}));
  res.end(isBuf ? body : body === undefined ? '' : JSON.stringify(body));
}
const pgError = (res, status, message) => send(res, status, { code: 'P0001', message, details: null, hint: null });
function readBody(req) {
  return new Promise((resolve) => { const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks))); });
}
function authUser(req) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  return tokens.get(t) || null;
}
function eqFilter(q, col) { const v = q.get(col); return v && v.startsWith('eq.') ? v.slice(3) : null; }
function pick(row, select) {
  if (!select || select === '*') return row;
  const o = {}; select.split(',').forEach((c) => { o[c.trim()] = row[c.trim()]; }); return o;
}

// Realtime: every records change goes to every joined subscriber of the household (like Supabase postgres_changes,
// which also delivers the writer's own changes — the client must cope with the echo).
function broadcast(row) {
  const topic = 'realtime:tunismart-' + row.household_id;
  sockets.forEach((c) => {
    if (!c.topics.has(topic) || !isMember(row.household_id, c.userId)) return;
    wsSend(c.sock, { topic, event: 'postgres_changes', ref: null, payload: { ids: [1], data: { schema: 'public', table: 'records', commit_timestamp: row.updated_at, type: 'UPDATE', record: row, errors: null } } });
    stats.realtimeSent++;
  });
}

// ------------------------------------------------------------------ REST
async function handleApi(req, res, url) {
  const q = url.searchParams;
  const p = url.pathname;
  if (!req.headers.apikey) return send(res, 401, { message: 'No API key found in request' });

  // ---- auth
  if (p === '/auth/v1/signup' && req.method === 'POST') {
    const b = JSON.parse((await readBody(req)).toString() || '{}');
    if (!b.email || !b.password || b.password.length < 6) return send(res, 422, { msg: 'Password should be at least 6 characters' });
    if (users.has(b.email)) return send(res, 422, { msg: 'User already registered' });
    const u = { id: crypto.randomUUID(), email: b.email, password: b.password };
    users.set(b.email, u);
    return send(res, 200, issue(u));
  }
  if (p === '/auth/v1/token' && req.method === 'POST') {
    const b = JSON.parse((await readBody(req)).toString() || '{}');
    if (q.get('grant_type') === 'password') {
      const u = users.get(b.email);
      if (!u || u.password !== b.password) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
      return send(res, 200, issue(u));
    }
    if (q.get('grant_type') === 'refresh_token') {
      const uid = refreshTokens.get(b.refresh_token);
      if (!uid) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
      refreshTokens.delete(b.refresh_token);
      return send(res, 200, issue([...users.values()].find((u) => u.id === uid)));
    }
    return send(res, 400, { error: 'unsupported_grant_type' });
  }

  const uid = authUser(req);
  if (!uid) return send(res, 401, { message: 'JWT expired or missing' });

  // ---- tables
  if (p === '/rest/v1/household_members' && req.method === 'GET') {
    const byUser = eqFilter(q, 'user_id'), byHh = eqFilter(q, 'household_id');
    const rows = members.filter((m) => (m.user_id === uid || isMember(m.household_id, uid)) && (!byUser || m.user_id === byUser) && (!byHh || m.household_id === byHh));
    return send(res, 200, rows.map((r) => pick(r, q.get('select'))));
  }
  if (p === '/rest/v1/household_members' && req.method === 'DELETE') {
    // members_leave policy: a member may delete only their own membership (rows of others are silently left alone).
    const byUser = eqFilter(q, 'user_id'), byHh = eqFilter(q, 'household_id');
    const gone = members.filter((m) => m.user_id === uid && (!byUser || m.user_id === byUser) && (!byHh || m.household_id === byHh));
    gone.forEach((m) => members.splice(members.indexOf(m), 1));
    return /return=representation/.test(req.headers.prefer || '') ? send(res, 200, gone) : send(res, 204);
  }
  if (p === '/rest/v1/records' && req.method === 'GET') {
    stats.pulls++;
    const hid = eqFilter(q, 'household_id');
    // updated_at=gt.<ts> or gte.<ts>; like Postgres, compare the instants, whatever the format (…Z or …+00:00).
    const cmp = /^(gte?)\.(.+)$/.exec(q.get('updated_at') || '');
    const since = cmp ? tsKey(cmp[2]) : null;
    const after = (r) => !cmp || (cmp[1] === 'gt' ? tsKey(r.updated_at) > since : tsKey(r.updated_at) >= since);
    const limit = Number(q.get('limit') || 1000);
    const rows = [...records.values()].filter((r) => r.household_id === hid && isMember(hid, uid) && after(r))
      .sort((a, b) => (a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : 0)).slice(0, limit);
    if (pullDelay) return setTimeout(() => send(res, 200, rows), pullDelay);
    return send(res, 200, rows);
  }

  // ---- RPCs (same rules as supabase/schema.sql)
  if (p.startsWith('/rest/v1/rpc/') && req.method === 'POST') {
    const fn = p.slice('/rest/v1/rpc/'.length);
    const b = JSON.parse((await readBody(req)).toString() || '{}');
    if (fn === 'create_household') {
      const id = crypto.randomUUID();
      households.set(id, { id, name: b.p_name || 'Our home', created_by: uid });
      members.push({ household_id: id, user_id: uid, display_name: String(b.p_display_name || 'Member').slice(0, 60), role: 'owner', joined_at: nowTs() });
      return send(res, 200, id);
    }
    if (fn === 'create_invite') {
      if (!isMember(b.p_household, uid)) return pgError(res, 400, 'Not a member of this household');
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const bytes = crypto.randomBytes(8);
      let code = ''; for (let i = 0; i < 8; i++) code += alphabet[bytes[i] % 32];
      code = code.slice(0, 4) + '-' + code.slice(4);
      const expires = new Date(Date.now() + 7 * 864e5).toISOString();
      invites.push({ code_hash: sha(code), household_id: b.p_household, expires_at: expires, used_by: null, used_at: null });
      return send(res, 200, { code, expires_at: expires });
    }
    if (fn === 'accept_invite') {
      let norm = String(b.p_code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (norm.length !== 8) return pgError(res, 400, 'This invite code is not valid');
      norm = norm.slice(0, 4) + '-' + norm.slice(4);
      const inv = invites.find((i) => i.code_hash === sha(norm));
      if (!inv || inv.used_at || new Date(inv.expires_at) < new Date()) return pgError(res, 400, 'This invite code is not valid or has expired');
      inv.used_by = uid; inv.used_at = nowTs();
      const ex = members.find((m) => m.household_id === inv.household_id && m.user_id === uid);
      if (ex) ex.display_name = b.p_display_name || ex.display_name;
      else members.push({ household_id: inv.household_id, user_id: uid, display_name: String(b.p_display_name || 'Member').slice(0, 60), role: 'member', joined_at: nowTs() });
      return send(res, 200, inv.household_id);
    }
    if (fn === 'push_records') {
      stats.pushes++;
      const hid = b.p_household;
      if (!isMember(hid, uid)) return pgError(res, 400, 'Not a member of this household');
      if (!Array.isArray(b.p_records) || b.p_records.length > 500) return pgError(res, 400, 'Send between 1 and 500 records');
      const out = [];
      for (const r of b.p_records) {
        const key = hid + '|' + r.collection + '|' + r.id;
        const cur = records.get(key);
        let row;
        if (!cur) row = { household_id: hid, collection: r.collection, id: r.id, data: r.data || {}, deleted: !!r.deleted };
        else if (r.base && r.base >= cur.updated_at) row = Object.assign({}, cur, { data: r.data || cur.data, deleted: !!r.deleted });
        else { stats.patchMerges = (stats.patchMerges || 0) + 1; row = Object.assign({}, cur, { data: Object.assign({}, cur.data, r.patch || {}), deleted: r.patch && r.patch.deleted !== undefined ? !!r.patch.deleted : cur.deleted }); }
        row.updated_at = nowTs(); row.updated_by = uid;
        records.set(key, row);
        out.push(row);
      }
      stats.writes += out.length;
      out.forEach(broadcast);
      return send(res, 200, out);
    }
    return pgError(res, 404, 'Could not find the function ' + fn);
  }

  // ---- storage
  const up = p.match(/^\/storage\/v1\/object\/product-images\/(.+)$/);
  if (up && req.method === 'POST') {
    const hid = up[1].split('/')[0];
    if (!isMember(hid, uid)) return send(res, 403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
    objects.set(up[1], { body: await readBody(req), type: req.headers['content-type'] || 'application/octet-stream' });
    return send(res, 200, { Key: 'product-images/' + up[1] });
  }
  const down = p.match(/^\/storage\/v1\/object\/authenticated\/product-images\/(.+)$/);
  if (down && req.method === 'GET') {
    const hid = down[1].split('/')[0];
    const o = objects.get(down[1]);
    if (!isMember(hid, uid) || !o) return send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
    return send(res, 200, o.body, { 'Content-Type': o.type });
  }
  return send(res, 404, { message: 'Not found: ' + req.method + ' ' + p });
}

// ------------------------------------------------------------------ websocket (hand-rolled RFC 6455, enough for the test)
function wsSend(sock, obj) {
  if (sock.destroyed) return;
  const payload = Buffer.from(JSON.stringify(obj));
  let head;
  if (payload.length < 126) head = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(payload.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
  sock.write(Buffer.concat([head, payload]));
}
function wsControl(sock, opcode, data) { if (!sock.destroyed) sock.write(Buffer.concat([Buffer.from([0x80 | opcode, (data || Buffer.alloc(0)).length]), data || Buffer.alloc(0)])); }

let noHeartbeat = false; // /__debug/noheartbeat?on=1 — stop answering heartbeats (a dead connection whose socket looks open)
function onPhoenix(client, m) {
  if (m.topic === 'phoenix' && m.event === 'heartbeat') return noHeartbeat ? undefined : wsSend(client.sock, { topic: 'phoenix', event: 'phx_reply', ref: m.ref, payload: { status: 'ok', response: {} } });
  if (m.event === 'phx_join') {
    const hid = String(m.topic || '').replace(/^realtime:tunismart-/, '');
    const uid = tokens.get(m.payload && m.payload.access_token);
    const reply = (ok) => wsSend(client.sock, { topic: m.topic, event: 'phx_reply', ref: m.ref, join_ref: m.join_ref, payload: ok ? { status: 'ok', response: { postgres_changes: [{ id: 1, event: '*', schema: 'public', table: 'records', filter: 'household_id=eq.' + hid }] } } : { status: 'error', response: { reason: 'Unauthorized: not a member' } } });
    if (!uid || !isMember(hid, uid)) { stats.refusedJoins++; return reply(false); }
    setTimeout(() => { client.userId = uid; client.topics.add(m.topic); stats.joins++; reply(true); }, JOIN_DELAY);
    return;
  }
  if (m.event === 'access_token') { const uid = tokens.get(m.payload && m.payload.access_token); if (uid) client.userId = uid; return; }
  if (m.event === 'phx_leave') { client.topics.delete(m.topic); wsSend(client.sock, { topic: m.topic, event: 'phx_reply', ref: m.ref, payload: { status: 'ok', response: {} } }); }
}

function onUpgrade(req, sock) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/realtime/v1/websocket' || !url.searchParams.get('apikey')) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const client = { sock, topics: new Set(), userId: null };
  sockets.add(client);
  let buf = Buffer.alloc(0);
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let data = buf.slice(off + (masked ? 4 : 0), need);
      if (masked) { const mask = buf.slice(off, off + 4); data = Buffer.from(data.map((b, i) => b ^ mask[i % 4])); }
      buf = buf.slice(need);
      if (opcode === 0x8) { wsControl(sock, 0x8); sock.end(); sockets.delete(client); return; }
      if (opcode === 0x9) { wsControl(sock, 0xA, data); continue; }
      if (opcode === 0x1) { try { onPhoenix(client, JSON.parse(data.toString())); } catch (e) { /* ignore bad frame */ } }
    }
  });
  const drop = () => sockets.delete(client);
  sock.on('close', drop); sock.on('error', drop);
}

// ------------------------------------------------------------------ server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  try {
    if (url.pathname === '/__debug/state') return send(res, 200, { stats, members, records: [...records.values()], sockets: [...sockets].map((c) => ({ userId: c.userId, topics: [...c.topics] })) });
    // Simulate a dropped mobile connection for one user (the phone stops receiving realtime events).
    if (url.pathname === '/__debug/slowpull') { pullDelay = Math.max(0, Number(url.searchParams.get('ms')) || 0); return send(res, 200, { pullDelay }); }
    if (url.pathname === '/__debug/drop') { let n = 0; sockets.forEach((c) => { if (c.userId === url.searchParams.get('user')) { c.sock.destroy(); sockets.delete(c); n++; } }); return send(res, 200, { dropped: n }); }
    if (url.pathname === '/__debug/noheartbeat') { noHeartbeat = url.searchParams.get('on') === '1'; return send(res, 200, { noHeartbeat }); }
    // A push that committed late: the row carries a timestamp `age` seconds old and realtime never announced it.
    if (url.pathname === '/__debug/late') {
      const sp = url.searchParams, hid = sp.get('hid'), c = sp.get('c'), id = sp.get('id');
      const us = (Date.now() - Number(sp.get('age') || 20) * 1000) * 1000;
      const ts = new Date(Math.floor(us / 1000)).toISOString().replace(/\.\d{3}Z$/, '.' + String(us % 1000000).padStart(6, '0') + '+00:00');
      const row = { household_id: hid, collection: c, id, data: JSON.parse(sp.get('data') || '{}'), deleted: false, updated_at: ts, updated_by: null };
      records.set(hid + '|' + c + '|' + id, row);
      return send(res, 200, row);
    }
    if (/^\/(auth|rest|storage)\/v1\//.test(url.pathname)) return await handleApi(req, res, url);
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT)) return send(res, 403, { message: 'forbidden' });
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  } catch (e) { send(res, 500, { message: e.message }); }
});
server.on('upgrade', onUpgrade);
server.listen(PORT, '127.0.0.1', () => console.log('mock supabase + assets on http://127.0.0.1:' + PORT + (JOIN_DELAY ? ' (join delay ' + JOIN_DELAY + ' ms)' : '')));
