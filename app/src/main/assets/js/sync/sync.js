/* TuniSmart — optional live household sharing through Supabase (REST + Realtime websocket, no SDK).
   Offline-first: every change is saved locally and queued; the queue is pushed when online.
   Conflicts: if two people edit the same item, the server applies only the fields each person changed
   (field-level merge, see supabase/schema.sql push_records). Status is reported honestly — "live" only
   after the realtime channel confirmed the subscription. Never accepts a service-role key. */
(function (root) {
  'use strict';
  var TS = root.TS = root.TS || {};
  var U = TS.util, S = TS.store, DB = TS.db;

  var listeners = [], outbox = null, flushTimer = null, ws = null, hbTimer = null, reconnectTimer = null, ref = 0, joinRef = null;
  var status = { state: 'local', detail: 'Live sharing is not set up — this phone works on its own.' };

  function cfg() { return S.meta('syncConfig', null); }
  function session() { return S.meta('session', null); }
  function syncState() { return S.meta('syncState', {}) || {}; }
  function setSyncState(f) { S.setMeta('syncState', Object.assign({}, syncState(), f)); }
  function setStatus(state, detail) {
    status = { state: state, detail: detail || '', pending: outbox ? Object.keys(outbox).length : 0, photos: unsentPhotos() };
    listeners.forEach(function (fn) { try { fn(status); } catch (e) { /* ignore */ } });
  }
  /** Is this own photo already in the current household's storage? (A path of another household does not count.) */
  function uploaded(d, hid) { return !!(d.remotePath && hid && String(d.remotePath).indexOf(hid + '/') === 0); }
  /** Own photos on this phone not in household storage yet, from local state only. Only this account's photos count:
      a partner's photo record arrives before its picture (taken by them; one with no taker, e.g. an older avatar,
      counts only if it never came from the household), and the uploader's check marks pictures not on this phone. */
  function unsentPhotos() {
    var hid = cfg() ? syncState().householdId : null;
    if (!hid) return 0;
    var tries = S.meta('photoUploads', {}) || {}, me = S.memberId();
    return S.all('images').filter(function (d) {
      var mine = d.confirmedBy ? d.confirmedBy === me || d.confirmedBy === 'me' : !d._rev; // 'me': taken before signing in
      return d.source === 'photo' && d.cached && mine && !uploaded(d, hid) && !(tries[d.id] && tries[d.id].noBlob);
    }).length;
  }
  /** "Me" / "Member" are not names: the server then stores its default and the app shows the partner's name from Settings. */
  function displayName(n) { n = String(n || '').trim(); return /^(me|member)$/i.test(n) ? '' : n; }
  function loadOutbox() { if (!outbox) outbox = S.meta('outbox', {}) || {}; return outbox; }
  function saveOutbox() { S.setMeta('outbox', outbox); }

  function decodeJwt(t) {
    try { var p = String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); while (p.length % 4) p += '='; return JSON.parse(decodeURIComponent(escape(root.atob(p)))); }
    catch (e) { return null; }
  }

  function headers(useUser) {
    var c = cfg(), s = session();
    var h = { apikey: c.anonKey, 'Content-Type': 'application/json' };
    // Legacy anon keys are JWTs and may be sent as a bearer token; new sb_publishable_ keys must only go in `apikey`.
    if (useUser && s) h.Authorization = 'Bearer ' + s.access_token;
    else if (String(c.anonKey).split('.').length === 3) h.Authorization = 'Bearer ' + c.anonKey;
    return h;
  }
  function api(path, opts) {
    opts = opts || {};
    var c = cfg();
    if (!c) return Promise.reject(new Error('Live sharing is not configured'));
    var go = function () {
      // opts.timeout (photo transfers): abort a stalled request; without AbortController (old WebViews) stop waiting for it.
      var ctrl = opts.timeout && root.AbortController ? new root.AbortController() : null, timer = null, late = null;
      var init = { method: opts.method || 'GET', headers: Object.assign(headers(opts.auth !== false), opts.headers || {}), body: opts.body === undefined ? undefined : (opts.raw ? opts.body : JSON.stringify(opts.body)) };
      if (ctrl) init.signal = ctrl.signal;
      var req = fetch(c.url.replace(/\/$/, '') + path, init)
        .then(function (r) {
          if (opts.blob && r.ok) return r.blob();
          return r.text().then(function (t) {
            var data = null; try { data = t ? JSON.parse(t) : null; } catch (e) { data = t; }
            if (!r.ok) { var err = new Error((data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + r.status)); err.status = r.status; throw err; }
            return data;
          });
        });
      if (!opts.timeout) return req;
      if (!ctrl) late = new Promise(function (resolve, reject) { timer = setTimeout(function () { reject(new Error('Timed out')); }, opts.timeout); });
      else timer = setTimeout(function () { ctrl.abort(); }, opts.timeout);
      var done = (late ? Promise.race([req, late]) : req);
      return done.then(function (x) { clearTimeout(timer); return x; }, function (e) { clearTimeout(timer); throw e; });
    };
    return (opts.auth === false ? Promise.resolve() : ensureToken()).then(go);
  }
  var refreshing = null;
  /** One token refresh at a time: API calls and the realtime heartbeat can both ask, and refresh tokens are single use. */
  function refreshSession() {
    if (!refreshing) {
      var s = session();
      refreshing = api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: s.refresh_token } })
        .then(storeSession)
        .then(function (x) { refreshing = null; return x; }, function (e) { refreshing = null; throw e; });
    }
    return refreshing;
  }
  function ensureToken() {
    var s = session();
    if (!s) return Promise.reject(new Error('Not signed in'));
    if (s.expires_at && s.expires_at * 1000 - Date.now() > 60000) return Promise.resolve(s);
    return refreshSession();
  }
  function storeSession(d) {
    if (!d || !d.access_token) throw new Error('No session returned');
    var s = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600), user: d.user ? { id: d.user.id, email: d.user.email } : (session() || {}).user };
    S.setMeta('session', s);
    if (s.user && s.user.id) TS.actions.setProfile({ memberId: s.user.id });
    if (ws && ws.readyState === 1 && joinRef) send({ topic: topic(), event: 'access_token', payload: { access_token: s.access_token }, ref: String(++ref) });
    return s;
  }

  function topic() { return 'realtime:tunismart-' + syncState().householdId; }
  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  /** Apply a server row locally, keeping this phone's unsent edits on top. */
  function applyRow(row) {
    if (!row || S.SYNCED.indexOf(row.collection) === -1) return;
    var local = S.raw(row.collection, row.id);
    if (local && local._rev && String(row.updated_at) <= String(local._rev)) return;
    var doc = Object.assign({}, row.data || {}, { id: row.id, _rev: row.updated_at, deleted: !!row.deleted });
    var pend = loadOutbox()[row.collection + ':' + row.id];
    if (pend) { Object.assign(doc, pend.patch); pend.base = row.updated_at; }
    S.put(row.collection, doc, { remote: true });
  }

  /** Download changed rows, 500 at a time. Only pull() moves the cursor, to the last row of each page:
      a page of rows this phone already has cannot stall it, and a realtime row cannot make it skip rows not pulled yet.
      Each pull starts a minute before the cursor: a push that committed just after a later one carries the earlier
      timestamp, and realtime may have missed it while this phone was away. Rows already here are skipped by applyRow. */
  var PULL_OVERLAP_MS = 60000;
  function pull(since, strict) {
    var st = syncState();
    if (!st.householdId) return Promise.resolve(0);
    if (since === undefined) {
      var t = st.cursor ? Date.parse(st.cursor) : NaN;
      since = st.cursor ? (isNaN(t) ? String(st.cursor) : new Date(t - PULL_OVERLAP_MS).toISOString()) : null;
    }
    var q = '/rest/v1/records?household_id=eq.' + st.householdId + '&order=updated_at.asc&limit=500' +
      (since ? '&updated_at=' + (strict ? 'gt.' : 'gte.') + encodeURIComponent(since) : '');
    return api(q).then(function (rows) {
      rows = rows || [];
      rows.forEach(applyRow);
      var last = rows.length ? String(rows[rows.length - 1].updated_at) : null, cur = syncState().cursor;
      setSyncState(last && (!cur || last > String(cur)) ? { lastPullAt: Date.now(), cursor: last } : { lastPullAt: Date.now() });
      if (rows.length < 500) return rows.length;
      // Next page from the last timestamp, inclusive so rows sharing it are not skipped (exclusive only if a whole page shares it).
      return pull(last, String(rows[0].updated_at) === last);
    });
  }

  // One push chain at a time. The join reply, the "online" event, the timer and "Sync now" can ask together, and
  // overlapping chains pushed the same batch twice (the copy can overwrite a newer edit from the other phone).
  var flushing = null, flushAgain = false;
  function flush() {
    flushTimer = null;
    if (flushing) { flushAgain = true; return flushing; }
    flushing = flushOnce().then(function () {
      flushing = null;
      if (flushAgain) { flushAgain = false; return flush(); }
    }, function (e) { flushing = null; throw e; });
    return flushing;
  }
  function flushOnce() {
    var st = syncState();
    loadOutbox();
    var keys = Object.keys(outbox);
    if (!keys.length || !st.householdId || !session()) { setStatus(status.state, status.detail); return Promise.resolve(); }
    if (root.navigator && navigator.onLine === false) { setStatus('offline', keys.length + ' change(s) will sync when you are back online.'); return Promise.resolve(); }
    var batch = keys.slice(0, 100).map(function (k) { var e = outbox[k]; e.v = (e.v || 0); return { k: k, v: e.v, e: e }; });
    var payload = batch.map(function (b) {
      var doc = S.raw(b.e.c, b.e.id) || { id: b.e.id, deleted: true };
      var data = U.clone(doc); delete data._rev;
      return { collection: b.e.c, id: b.e.id, base: b.e.base || null, patch: b.e.patch, data: data, deleted: !!doc.deleted };
    });
    return api('/rest/v1/rpc/push_records', { method: 'POST', body: { p_household: st.householdId, p_records: payload } }).then(function (rows) {
      batch.forEach(function (b) { if (outbox[b.k] && (outbox[b.k].v || 0) === b.v) delete outbox[b.k]; });
      saveOutbox();
      (rows || []).forEach(function (row) {
        var local = S.raw(row.collection, row.id);
        var merged = Object.assign({}, row.data || {}, { id: row.id, _rev: row.updated_at, deleted: !!row.deleted });
        var pend = outbox[row.collection + ':' + row.id];
        if (pend) { Object.assign(merged, pend.patch); pend.base = row.updated_at; }
        if (!local || JSON.stringify(Object.assign({}, local, { _rev: null, updatedAt: null, updatedBy: null })) !== JSON.stringify(Object.assign({}, merged, { _rev: null, updatedAt: null, updatedBy: null }))) S.put(row.collection, merged, { remote: true });
        else { local._rev = row.updated_at; S.put(row.collection, local, { remote: true }); }
      });
      if (Object.keys(outbox).length) return flushOnce();
      if (status.state !== 'live') setStatus(status.state === 'offline' ? 'connecting' : status.state, status.detail);
      else setStatus('live', 'Changes appear on both phones automatically.');
      uploadImages(); // own chain: a slow photo upload must not hold back the next list change
    }).catch(function (e) {
      if (e && e.status !== 401 && /not a member of this household/i.test(String(e.message))) {
        // This account was removed from the household (or left it on another phone): stop pushing to it every 15 s.
        detachHousehold();
        setStatus('no-household', 'This account is no longer a member of that household. Your data stays on this phone — join with a new invite code or create a household.');
        return;
      }
      setStatus(e.status === 401 ? 'signed-out' : 'offline', e.status === 401 ? 'Please sign in again.' : 'Will retry: ' + e.message);
      scheduleFlush(15000);
    });
  }
  function scheduleFlush(ms) { if (flushTimer) clearTimeout(flushTimer); flushTimer = setTimeout(flush, ms || 400); }

  // ---------- realtime ----------
  var HB_MS = 25000, hbPending = null, reconnectMs = 5000;
  function connect() {
    var c = cfg(), st = syncState(), s = session();
    if (!c || !st.householdId || !s) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    if (root.navigator && navigator.onLine === false) { setStatus('offline', 'Offline — changes are saved on this phone and will sync later.'); return; }
    setStatus('connecting', 'Connecting to your household…');
    ensureToken().then(function (sess) {
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) return; // another connect() got there first
      if (!session() || !syncState().householdId) return;             // signed out meanwhile
      var url = c.url.replace(/^http/, 'ws').replace(/\/$/, '') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(c.anonKey) + '&vsn=1.0.0';
      var sock = ws = new root.WebSocket(url);
      sock.onopen = function () {
        joinRef = String(++ref);
        send({ topic: topic(), event: 'phx_join', ref: joinRef, join_ref: joinRef, payload: {
          config: { broadcast: { self: false }, presence: { key: '' }, postgres_changes: [{ event: '*', schema: 'public', table: 'records', filter: 'household_id=eq.' + syncState().householdId }] },
          access_token: sess.access_token } });
        hbPending = null;
        if (hbTimer) clearInterval(hbTimer);
        hbTimer = setInterval(heartbeat, HB_MS);
      };
      sock.onmessage = function (ev) {
        var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.topic === 'phoenix' && m.event === 'phx_reply') { if (m.ref === hbPending) hbPending = null; return; }
        if (m.event === 'phx_reply' && m.ref === joinRef) {
          if (m.payload && m.payload.status === 'ok') { reconnectMs = 5000; pull().then(function () { setStatus('live', 'Changes appear on both phones automatically.'); flush(); }).catch(function () { setStatus('live', 'Connected.'); }); }
          else setStatus('error', 'The household channel refused the connection: ' + JSON.stringify((m.payload && m.payload.response) || {}));
        } else if (m.event === 'postgres_changes' && m.payload && m.payload.data) {
          var d = m.payload.data;
          if (d.record) applyRow(d.record);
        } else if (m.event === 'system' && m.payload && m.payload.status === 'error') {
          // e.g. an expired token: say so, then rejoin with a fresh token after a pause.
          setStatus('error', m.payload.message || 'Realtime error');
          dropSocket();
        } else if (m.event === 'phx_error' || m.event === 'phx_close') {
          dropSocket();
        }
      };
      sock.onclose = function () { if (ws === sock) closed(); };
      sock.onerror = function () { /* onclose follows */ };
    }).catch(function (e) { setStatus('signed-out', 'Please sign in again (' + e.message + ').'); });
  }
  function heartbeat() {
    // The last heartbeat was never answered: the connection is dead even if the socket still looks open (common
    // after the phone sleeps). Drop it and reconnect rather than keep showing "Live" while nothing arrives.
    if (hbPending) { dropSocket(); return; }
    hbPending = String(++ref);
    send({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: hbPending });
    // Renew the token a few minutes early, or the server closes the channel when it expires.
    var s = session();
    if (s && s.expires_at && s.expires_at * 1000 - Date.now() < 300000) refreshSession().catch(function () { /* retried next beat */ });
  }
  function closed() {
    if (hbTimer) clearInterval(hbTimer);
    hbTimer = null; ws = null; joinRef = null; hbPending = null;
    if (status.state === 'live' || status.state === 'connecting') setStatus('offline', 'Reconnecting…');
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, reconnectMs);
    reconnectMs = Math.min(reconnectMs * 2, 60000); // back off while it keeps failing; reset by a good join
  }
  function dropSocket() {
    var sock = ws;
    if (!sock) return;
    sock.onclose = null; sock.onmessage = null;
    try { sock.close(); } catch (e) { /* ignore */ }
    closed();
  }
  function disconnect() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (hbTimer) clearInterval(hbTimer);
    reconnectTimer = null; hbTimer = null; hbPending = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch (e) { /* ignore */ } }
    ws = null; joinRef = null;
  }

  /** After joining a household: drop this phone's untouched starter data (the household already has its own),
      point duplicates (same product / shop name) at the household's records, and queue everything else for upload. */
  function mergeLocalIntoHousehold() {
    var seededAt = U.num(S.meta('seededAt', 0), 0);
    loadOutbox();
    var dump = S.dump(false);
    var remap = { products: {}, sellers: {} };
    ['products', 'sellers'].forEach(function (c) {
      var shared = {};
      dump[c].forEach(function (d) { if (d._rev && !d.deleted) shared[U.key(d.name)] = d.id; });
      dump[c].forEach(function (d) { if (!d._rev && !d.deleted && shared[U.key(d.name)]) remap[c][d.id] = shared[U.key(d.name)]; });
    });
    function drop(c, d) { S.put(c, Object.assign({}, d, { deleted: true }), { remote: true }); delete outbox[c + ':' + d.id]; }
    function fix(d) {
      var nd = d, changed = false;
      if (d.productId && remap.products[d.productId]) { nd = Object.assign({}, nd, { productId: remap.products[d.productId] }); changed = true; }
      if (d.sellerId && remap.sellers[d.sellerId]) { nd = Object.assign({}, nd, { sellerId: remap.sellers[d.sellerId] }); changed = true; }
      if (Array.isArray(d.lines)) {
        nd = Object.assign({}, nd, { lines: d.lines.map(function (l) {
          var o = Object.assign({}, l);
          if (o.productId && remap.products[o.productId]) { o.productId = remap.products[o.productId]; changed = true; }
          if (o.sellerId && remap.sellers[o.sellerId]) { o.sellerId = remap.sellers[o.sellerId]; changed = true; }
          return o;
        }) });
      }
      return { doc: nd, changed: changed };
    }
    S.SYNCED.forEach(function (c) {
      dump[c].forEach(function (d) {
        if (d._rev || d.deleted) return;
        var untouched = c !== 'household' && seededAt && U.num(d.updatedAt, 0) <= seededAt + 1500;
        if (untouched || remap[c] && remap[c][d.id]) { drop(c, d); return; }
        var f = fix(d);
        if (c === 'listItems' && S.all('listItems').some(function (x) { return x._rev && x.id !== d.id && x.listId === f.doc.listId && x.productId === f.doc.productId && !x.done; })) { drop(c, d); return; }
        if (f.changed) S.put(c, f.doc, { remote: true });
        outbox[c + ':' + d.id] = { c: c, id: d.id, base: null, patch: U.clone(f.doc), v: 0 };
      });
    });
    saveOutbox();
  }

  /** This phone stops syncing with its household (left it, was removed, or starts another one): forget the queue, the
      cursor and the server version on every document — the next household's rows would be compared with the old one's,
      and this phone's data would not be merged into it. The documents themselves stay on the phone, as its own; the
      other members of the old household are dropped from this phone's copy (the next household brings its own). */
  function detachHousehold() {
    disconnect();
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    outbox = {}; saveOutbox();
    setSyncState({ householdId: null, cursor: null });
    S.setMeta('photoUploads', {});
    S.setMeta('revsOf', null);
    var dump = S.dump(false), me = S.memberId();
    S.SYNCED.forEach(function (c) {
      dump[c].forEach(function (d) {
        var mm = c === 'household' && d.members ? d.members : null;
        if (!d._rev && !mm) return;
        var nd = Object.assign({}, d);
        delete nd._rev;
        if (mm) { nd.members = {}; if (mm[me]) { nd.members[me] = Object.assign({}, mm[me]); delete nd.members[me].left; } }
        S.put(c, nd, { remote: true });
      });
    });
  }
  /** The household whose server versions (_rev) this phone's documents carry. Kept by sign-out and "Disconnect", so a
      later sign-in can tell another household apart; 'unknown' for versions from before this was recorded, null when
      the documents carry none. */
  function versionsOf() {
    var v = S.meta('revsOf', null) || syncState().householdId || null;
    if (v) return v;
    var dump = S.dump(false);
    return S.SYNCED.some(function (c) { return dump[c].some(function (d) { return !!d._rev; }); }) ? 'unknown' : null;
  }
  /** Start syncing with household `hid` (sign-in, create, join). The versions and queue of another household are dropped
      first: its newer versions would hide hid's rows, a base taken from it would let a push replace hid's record whole,
      and this phone's data would not be merged into hid. The same household keeps them (only newer rows are applied). */
  function enterHousehold(hid) {
    var v = versionsOf(), same = syncState().householdId === hid;
    if (v && v !== hid) { detachHousehold(); same = false; }
    S.setMeta('revsOf', hid);
    setSyncState(same ? { householdId: hid } : { householdId: hid, cursor: null });
  }
  /** Mark (on) or unmark a member as gone in the household record's members map, which both phones share: the other
      phone never reads the membership table, so this is how it stops showing "Shared with …" after a leave. */
  function markLeft(uid, on) {
    var hh = S.get('household', 'main');
    if (!hh) return;
    var mm = Object.assign({}, hh.members || {}), m = mm[uid];
    if (on) mm[uid] = Object.assign({}, m, { left: true });
    else if (m && m.left) { m = Object.assign({}, m); delete m.left; if (Object.keys(m).length) mm[uid] = m; else delete mm[uid]; }
    else return;
    S.patch('household', 'main', { members: mm });
  }

  // ---------- images ----------
  // Own photos go to household storage in their own chain, one at a time and with a time limit, so a slow upload never
  // holds back list changes. Runs at start, back online, on "Sync now", after each push and after a new photo.
  // A failed upload waits longer before the next try; tries are kept on this phone only (never on the synced record).
  var uploading = null, uploadAgain = false, uploadTimer = null;
  function uploadImages() {
    if (uploading) { uploadAgain = true; return uploading; }
    var st = syncState(), hid = st.householdId;
    if (!hid || !session() || (root.navigator && navigator.onLine === false)) return Promise.resolve();
    var tries = Object.assign({}, S.meta('photoUploads', {}) || {}), now = Date.now();
    function save() { S.setMeta('photoUploads', tries); }
    var todo = S.all('images').filter(function (d) { return d.source === 'photo' && d.cached && !uploaded(d, hid) && !(tries[d.id] && tries[d.id].next > now); });
    uploading = todo.reduce(function (p, doc) {
      return p.then(function () {
        return DB.getBlob(doc.id).then(function (blob) {
          if (!blob) { if (!(tries[doc.id] && tries[doc.id].noBlob)) { tries[doc.id] = { noBlob: true }; save(); } return; } // the phone that took it sends it
          var path = hid + '/' + doc.id + '.jpg';
          return api('/storage/v1/object/product-images/' + path, { method: 'POST', raw: true, body: blob, timeout: 60000, headers: { 'Content-Type': blob.type || 'image/jpeg', 'x-upsert': 'true' } })
            .then(function () {
              if (tries[doc.id]) { delete tries[doc.id]; save(); }
              if (S.get('images', doc.id) && syncState().householdId === hid) S.patch('images', doc.id, { remotePath: path });
            }, function () {
              var n = ((tries[doc.id] && tries[doc.id].tries) || 0) + 1;
              tries[doc.id] = { tries: n, next: Date.now() + Math.min(3600000, 30000 * Math.pow(2, n - 1)) };
              save();
            });
        });
      });
    }, Promise.resolve()).then(finished, finished);
    function finished() {
      uploading = null;
      setStatus(status.state, status.detail); // the photo count may have changed
      if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
      var t = S.meta('photoUploads', {}) || {}, next = null;
      Object.keys(t).forEach(function (id) { if (t[id].next && (next === null || t[id].next < next)) next = t[id].next; });
      if (next !== null) uploadTimer = setTimeout(function () { uploadTimer = null; uploadImages(); }, Math.max(1000, next - Date.now()));
      if (uploadAgain) { uploadAgain = false; return uploadImages(); }
    }
    return uploading;
  }

  var Sync = {
    status: function () { return status; },
    onStatus: function (fn) { listeners.push(fn); fn(status); },
    configured: function () { return !!cfg(); },
    ready: function () { return !!(cfg() && session() && syncState().householdId); },
    session: session, householdId: function () { return syncState().householdId || null; },
    /** Save project URL + anon key. Refuses service-role keys. */
    configure: function (url, anonKey) {
      url = String(url || '').trim(); anonKey = String(anonKey || '').trim();
      // https only — except a local development Supabase (`supabase start`) on this device.
      if (!/^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?\/?$/i.test(url)) throw new Error('Enter the project URL, e.g. https://abcd1234.supabase.co');
      var claims = decodeJwt(anonKey);
      if (claims && claims.role === 'service_role') throw new Error('That is the secret service-role key. Use the public anon key — the service-role key must never be on a phone.');
      if (!claims && !/^sb_publishable_/.test(anonKey)) throw new Error('That does not look like a Supabase anon/publishable key.');
      S.setMeta('syncConfig', { url: url.replace(/\/$/, ''), anonKey: anonKey });
      setStatus('signed-out', 'Sign in to share with your household.');
    },
    forget: function () {
      disconnect();
      if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
      // The documents keep their server versions: remember whose they are (signing in to another household drops them).
      var hid = syncState().householdId;
      if (hid && !S.meta('revsOf', null)) S.setMeta('revsOf', hid);
      S.setMeta('syncConfig', null); S.setMeta('session', null); S.setMeta('syncState', {}); S.setMeta('outbox', {}); S.setMeta('photoUploads', {}); outbox = {};
      setStatus('local', 'Live sharing is not set up — this phone works on its own.');
    },
    signUp: function (email, password) {
      return api('/auth/v1/signup', { method: 'POST', auth: false, body: { email: email, password: password } }).then(function (d) {
        if (d && d.access_token) { storeSession(d); return { signedIn: true }; }
        return { signedIn: false, confirm: true };
      });
    },
    signIn: function (email, password) {
      return api('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email: email, password: password } }).then(function (d) { storeSession(d); return Sync.afterSignIn(); });
    },
    afterSignIn: function () {
      return api('/rest/v1/household_members?select=household_id,display_name,user_id&user_id=eq.' + session().user.id).then(function (rows) {
        var st = syncState();
        if (rows && rows.length) {
          // Several memberships: stay with the household this phone already syncs with (or whose versions it holds).
          var known = st.householdId || S.meta('revsOf', null);
          var hid = rows.some(function (r) { return r.household_id === known; }) ? known : rows[0].household_id;
          // Another household than the one this phone last synced with: its queue and versions go, download from the start.
          enterHousehold(hid);
          return Sync.start().then(function () { return { household: hid }; });
        }
        // This account has no household yet: stop syncing with the one a previous account used on this phone. Its versions
        // and queue stay marked as that household's: creating or joining another one drops them, the same one keeps them.
        if (st.householdId) {
          if (!S.meta('revsOf', null)) S.setMeta('revsOf', st.householdId);
          disconnect(); setSyncState({ householdId: null, cursor: null });
        }
        setStatus('no-household', 'Signed in. Create your household or join with an invite code.');
        return { household: null };
      });
    },
    signOut: function () { disconnect(); S.setMeta('session', null); setStatus('signed-out', 'Signed out — changes stay on this phone.'); },
    /** Create the household and upload everything on this phone. */
    createHousehold: function (name, memberName) {
      return api('/rest/v1/rpc/create_household', { method: 'POST', body: { p_name: name || 'Our home', p_display_name: displayName(memberName) } }).then(function (hid) {
        enterHousehold(hid);
        Sync.queueAll();
        return Sync.start().then(function () { return hid; });
      });
    },
    createInvite: function () { return api('/rest/v1/rpc/create_invite', { method: 'POST', body: { p_household: syncState().householdId } }); },
    /** Join with an invite code: download the household, then merge this phone's own data into it. */
    joinHousehold: function (code, memberName) {
      return api('/rest/v1/rpc/accept_invite', { method: 'POST', body: { p_code: String(code || '').trim(), p_display_name: displayName(memberName) } }).then(function (hid) {
        enterHousehold(hid);
        setSyncState({ cursor: null });
        return pull().then(function () { mergeLocalIntoHousehold(); return Sync.start(); }).then(function () { return hid; });
      });
    },
    /** Members of the household. The server keeps the name sent when joining; a name set later in the app (synced in
        the household record) wins over it, so a renamed partner does not go back to the old or default name. */
    members: function () {
      if (!Sync.ready()) return Promise.resolve([]);
      return api('/rest/v1/household_members?select=user_id,display_name,role&household_id=eq.' + syncState().householdId).then(function (rows) {
        var mm = S.household().members || {};
        return (rows || []).map(function (r) {
          var local = mm[r.user_id] && displayName(mm[r.user_id].name);
          return local && local !== r.display_name ? Object.assign({}, r, { display_name: local }) : r;
        });
      });
    },
    /** Leave the household with this phone's account (members may remove themselves). Unsent changes are pushed
        first; this phone keeps its data as its own and can then create or join a household. */
    leaveHousehold: function () {
      var st = syncState(), s = session();
      if (!st.householdId || !s || !s.user) return Promise.reject(new Error('This phone is not in a household'));
      var hid = st.householdId, me = s.user.id;
      var mine = '/rest/v1/household_members?household_id=eq.' + encodeURIComponent(hid) + '&user_id=eq.' + encodeURIComponent(me);
      // Sent with the pending changes, so the other phone stops showing this member as its partner; undone if leaving fails.
      markLeft(me, true);
      return flush().then(function () {
        return api(mine, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      }).then(function () {
        // A database set up before the "members_leave" rule deletes nothing without an error: check before saying it worked.
        return api(mine + '&select=user_id');
      }).then(function (rows) {
        if (rows && rows.length) throw new Error('The server did not let this account leave — run supabase/schema.sql again in Supabase, then retry.');
        detachHousehold();
        setStatus('no-household', 'You left the household. Your data stays on this phone — create a household or join one with an invite code.');
        return true;
      }).catch(function (e) {
        if (syncState().householdId === hid) markLeft(me, false); // still a member: this phone is not gone
        throw e;
      });
    },
    queueAll: function () {
      loadOutbox();
      var dump = S.dump(false);
      Object.keys(dump).forEach(function (c) { dump[c].forEach(function (d) { outbox[c + ':' + d.id] = { c: c, id: d.id, base: d._rev || null, patch: U.clone(d), v: 0 }; }); });
      saveOutbox();
    },
    /** Store hook: queue a local change. */
    onLocalChange: function (c, doc, patch, prev) {
      if (!cfg()) return;
      loadOutbox();
      var k = c + ':' + doc.id;
      var e = outbox[k] || { c: c, id: doc.id, base: prev && prev._rev || doc._rev || null, patch: {}, v: 0 };
      Object.assign(e.patch, patch);
      if (doc.deleted) e.patch.deleted = true;
      e.v = (e.v || 0) + 1;
      outbox[k] = e;
      saveOutbox();
      if (Sync.ready()) scheduleFlush(400);
      else setStatus(status.state, status.detail);
    },
    /** A new own photo: send it soon (its record is pushed by the normal queue). */
    queueImageUpload: function () { if (Sync.ready()) setTimeout(function () { uploadImages(); }, 300); },
    uploadPhotos: function () { return uploadImages(); },
    downloadImage: function (doc) { return api('/storage/v1/object/authenticated/product-images/' + doc.remotePath, { blob: true, timeout: 30000 }); },
    start: function () {
      if (!cfg()) { setStatus('local', 'Live sharing is not set up — this phone works on its own.'); return Promise.resolve(); }
      if (!session()) { setStatus('signed-out', 'Sign in to share with your household.'); return Promise.resolve(); }
      if (!syncState().householdId) { setStatus('no-household', 'Create your household or join with an invite code.'); return Promise.resolve(); }
      uploadImages(); // photos not sent yet (own chain, runs beside the record push)
      // Already live (e.g. the app is back in the foreground): catch up on anything realtime may have missed.
      if (ws && ws.readyState === 1 && status.state === 'live') return pull().then(function () { return flush(); }, function () { return flush(); });
      connect();
      return flush();
    },
    pullNow: function () { return pull().then(flush).then(function (x) { uploadImages(); return x; }); },
    _applyRow: applyRow, _decodeJwt: decodeJwt,
    /** Tests only: heartbeat interval in ms (takes effect immediately). */
    _heartbeatMs: function (ms) { HB_MS = ms; if (hbTimer) { clearInterval(hbTimer); hbTimer = setInterval(heartbeat, HB_MS); } }
  };

  if (root.addEventListener) {
    root.addEventListener('online', function () { if (Sync.ready()) { connect(); scheduleFlush(300); setTimeout(function () { uploadImages(); }, 1500); } });
    root.addEventListener('offline', function () { if (Sync.ready()) setStatus('offline', 'Offline — changes are saved on this phone and will sync later.'); });
  }
  S.hooks.onLocalChange = function (c, doc, patch, prev) { Sync.onLocalChange(c, doc, patch, prev); };
  TS.sync = Sync;
})(typeof globalThis !== 'undefined' ? globalThis : this);
