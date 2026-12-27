package com.tunismart.shopper;

import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.NoRouteToHostException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLException;

/**
 * Reads allowlisted retailer addresses for the web app: sources that send no CORS headers, which the WebView
 * therefore cannot read itself. https only, no cookies, no HTTP cache, hosts fixed in this file.
 * The web app calls TuniSmartNative.fetchText(id, url, optionsJson) and gets "queued" or a refusal code at once;
 * the answer arrives later as window.TS.bridge._done(id, meta, body), built here on a worker thread.
 */
final class NativeFetcher {
    /** Called on a worker thread; MainActivity moves the script to the UI thread. */
    interface Sink { void deliver(String script); }

    /** One allowlisted host. Hosts of one retailer share a group, so they share one pace and one back-off. */
    static final class Rule {
        final String group;
        final long minIntervalMs;
        /** Fixed request headers for this host, as name, value pairs. Set here, never by the web app. */
        final String[] headers;

        Rule(String group, long minIntervalMs, String... headers) {
            this.group = group;
            this.minIntervalMs = minIntervalMs;
            this.headers = headers;
        }
    }

    /** The only way to POST: a named source with a fixed URL, content type, body limit and fixed headers. */
    static final class PostRule {
        final String url;
        final String contentType;
        final int maxBodyBytes;
        /** Name, value pairs sent with this POST only. */
        final String[] headers;

        PostRule(String url, String contentType, int maxBodyBytes, String... headers) {
            this.url = url;
            this.contentType = contentType;
            this.maxBodyBytes = maxBodyBytes;
            this.headers = headers;
        }
    }

    /**
     * Exact lower-case host to rule. A host is listed only when the retailer audit showed that a plain request
     * returns the data, that no CORS header is sent, and that the site's terms and robots.txt allow a personal,
     * user-triggered, low-volume reading (platform.md 1.1). Keep tests/net-policy.test.js in step.
     */
    static final Map<String, Rule> HOSTS;
    /** Source name to POST rule. */
    static final Map<String, PostRule> POSTS;

    static {
        HashMap<String, Rule> h = new HashMap<>();
        // MG (audit 2026-12-26): store list mgall.json and the site search. Only mg.tn: www.mg.tn has a certificate for mg.tn.
        h.put("mg.tn", new Rule("mg", 3000));
        // Carrefour Tunisia: GraphQL GET in the site's own single-line format (the web app reads the store list and the
        // flyer list, no product prices). The site's own client sends this header; "default" is its main online store view.
        h.put("www.carrefour.tn", new Rule("carrefour", 2000, "Store", "default"));
        // Carrefour's official flyers on the Publitas viewer: data.json, spreads.json, hotspots_data.json.
        h.put("view.publitas.com", new Rule("publitas", 2000));
        HOSTS = Collections.unmodifiableMap(h);

        HashMap<String, PostRule> p = new HashMap<>();
        // MG's own search autocomplete (theme.js): body s=<words>&resultsPerPage=10&ajax=true, answered in JSON.
        p.put("mg-search", new PostRule("https://mg.tn/recherche", "application/x-www-form-urlencoded; charset=UTF-8", 512,
                "X-Requested-With", "XMLHttpRequest", "Accept", "application/json, text/javascript, */*; q=0.01"));
        POSTS = Collections.unmodifiableMap(p);
    }

    /**
     * MAX_URL: Carrefour's own batch price query (getProductDetail) is a GET of 2,899 characters for 9 EANs
     * (second Carrefour audit), so 2048 would refuse it. 4096 fits about 60 EANs per request and stays a short,
     * bounded URL. netPolicy() reports the limit as maxUrl.
     */
    static final int MAX_BYTES = 2 * 1024 * 1024, MAX_URL = 4096, MAX_OPTIONS = 8192, MAX_REDIRECTS = 5;
    static final int CONNECT_MS = 10000, READ_MS = 15000, DEFAULT_DEADLINE_MS = 25000, MAX_DEADLINE_MS = 30000;
    static final int THREADS = 2, MAX_PENDING = 12, MAX_HEADER = 200, MAX_HEADER_FORWARDED = 1000;
    static final long MAX_WAIT_MS = 20000;
    /** A request waits in its group's queue only while at least this much of its time budget is left to run it. */
    static final long MIN_RUN_MS = 5000;
    /** Back-off after a challenge or firewall page, so a blocked source is never retried in a loop. */
    static final long BLOCKED_MS = 30L * 60 * 1000;
    static final String ACCEPT_LANGUAGE = "fr-TN,fr;q=0.9,ar-TN;q=0.8,en;q=0.6";
    /** Response headers passed to the web app (lower-case names). */
    static final String[] FORWARDED = {"content-type", "content-language", "date", "last-modified", "etag", "cache-control",
            "expires", "age", "retry-after", "x-ratelimit-limit", "x-ratelimit-remaining"};
    /** What netPolicy() answers when the fetcher is gone. */
    static final String EMPTY_POLICY = "{\"v\":1,\"maxBytes\":0,\"maxUrl\":0,\"timeoutMs\":0,\"hosts\":{},\"post\":[],\"blockedUntil\":{}}";

    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private final Sink sink;
    private final String userAgent;
    private final ScheduledThreadPoolExecutor pool;
    private final ConcurrentHashMap<String, Job> jobs = new ConcurrentHashMap<>();
    private final HashMap<String, Long> nextSlot = new HashMap<>();      // group to elapsedRealtime; guarded by this
    private final HashMap<String, Long> blockedUntil = new HashMap<>();  // group to elapsedRealtime; guarded by this
    private volatile boolean shut;

    NativeFetcher(Sink sink, String userAgent) {
        this.sink = sink;
        this.userAgent = printable(userAgent);
        ScheduledThreadPoolExecutor p = new ScheduledThreadPoolExecutor(THREADS, r -> {
            Thread t = new Thread(r, "ts-net");
            t.setDaemon(true);
            return t;
        });
        p.setRemoveOnCancelPolicy(true);
        pool = p;
    }

    // ------------------------------------------------------------------ bridge thread

    /** Checks and schedules, never blocks: "queued", or a refusal code. */
    String submit(String requestId, String url, String optionsJson) {
        if (shut) return "shut_down";
        if (!validId(requestId)) return "bad_id";
        if (url == null || url.isEmpty() || url.length() > MAX_URL) return "bad_url";
        if (optionsJson != null && optionsJson.length() > MAX_OPTIONS) return "bad_options";
        JSONObject o;
        try {
            o = optionsJson == null || optionsJson.trim().isEmpty() ? new JSONObject() : new JSONObject(optionsJson);
        } catch (JSONException e) {
            return "bad_options";
        }
        URI u;
        try {
            u = new URI(url);
        } catch (URISyntaxException e) {
            return "bad_url";
        }
        String refused = refusal(u);
        if (refused != null) return refused;
        Rule rule = HOSTS.get(u.getHost().toLowerCase(Locale.ROOT));
        if (rule == null) return "blocked_host";

        String method = option(o, "method");
        method = method == null ? "GET" : method.toUpperCase(Locale.ROOT);
        PostRule post = null;
        byte[] body = null;
        if ("POST".equals(method)) {
            String source = option(o, "source");
            post = source == null ? null : POSTS.get(source);
            if (post == null || !post.url.equals(u.toString())) return "post_rule";
            body = (o.isNull("body") ? "" : o.optString("body", "")).getBytes(StandardCharsets.UTF_8);
            if (body.length > post.maxBodyBytes) return "post_rule";
        } else if (!"GET".equals(method)) {
            return "method";
        }

        String accept = acceptHeader(option(o, "accept"));
        if (accept == null) return "bad_options";
        String ifNoneMatch = option(o, "ifNoneMatch"), ifModifiedSince = option(o, "ifModifiedSince");
        if (ifNoneMatch != null && !validHeaderValue(ifNoneMatch)) return "bad_header";
        if (ifModifiedSince != null && !validHeaderValue(ifModifiedSince)) return "bad_header";
        long timeoutMs = o.optLong("timeoutMs", DEFAULT_DEADLINE_MS);
        if (timeoutMs <= 0) timeoutMs = DEFAULT_DEADLINE_MS;
        timeoutMs = Math.max(1000, Math.min(timeoutMs, MAX_DEADLINE_MS));
        long maxBytes = o.optLong("maxBytes", MAX_BYTES);
        if (maxBytes <= 0 || maxBytes > MAX_BYTES) maxBytes = MAX_BYTES;

        if (jobs.containsKey(requestId)) return "bad_id";
        if (isBlocked(rule.group)) return "rate_limited";
        if (jobs.size() >= MAX_PENDING) return "busy";
        // The time budget counts from now, queue wait included, so the page's own timeout (timeoutMs + 5 s) comes later.
        long delay = reserve(rule.group, rule.minIntervalMs, Math.max(0, Math.min(MAX_WAIT_MS, timeoutMs - MIN_RUN_MS)));
        if (delay == -2) return "rate_limited";
        if (delay < 0) return "busy";

        final Job job = new Job(requestId, u, rule, post, body, accept, ifNoneMatch, ifModifiedSince, (int) maxBytes,
                SystemClock.elapsedRealtime() + timeoutMs);
        jobs.put(requestId, job);
        try {
            job.future = pool.schedule(() -> execute(job), delay, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException e) {
            jobs.remove(requestId);
            return "shut_down";
        }
        return "queued";
    }

    /** Drops a request: a waiting one never starts, a running one is aborted, and nothing is delivered for it. */
    void cancel(String requestId) {
        if (requestId == null) return;
        Job job = jobs.remove(requestId);
        if (job == null) return;
        job.cancelled = true;
        ScheduledFuture<?> f = job.future;
        if (f != null) f.cancel(false);
        HttpURLConnection c = job.conn;
        if (c != null) {
            try { c.disconnect(); } catch (Throwable ignored) { /* already closed */ }
        }
    }

    /** Which hosts this APK reads, the named POSTs, and when a back-off ends (epoch ms). */
    String policyJson() {
        try {
            JSONObject root = new JSONObject();
            root.put("v", 1);
            root.put("maxBytes", MAX_BYTES);
            root.put("maxUrl", MAX_URL);
            root.put("timeoutMs", DEFAULT_DEADLINE_MS);
            JSONObject hosts = new JSONObject();
            for (Map.Entry<String, Rule> e : HOSTS.entrySet()) {
                JSONObject r = new JSONObject();
                r.put("group", e.getValue().group);
                r.put("minIntervalMs", e.getValue().minIntervalMs);
                hosts.put(e.getKey(), r);
            }
            root.put("hosts", hosts);
            JSONArray posts = new JSONArray();
            for (Map.Entry<String, PostRule> e : POSTS.entrySet()) {
                JSONObject r = new JSONObject();
                r.put("source", e.getKey());
                r.put("url", e.getValue().url);
                r.put("maxBodyBytes", e.getValue().maxBodyBytes);
                posts.put(r);
            }
            root.put("post", posts);
            JSONObject blocked = new JSONObject();
            synchronized (this) {
                long now = SystemClock.elapsedRealtime(), wall = System.currentTimeMillis();
                for (Map.Entry<String, Long> e : blockedUntil.entrySet()) {
                    long until = e.getValue();
                    if (until > now) blocked.put(e.getKey(), wall + (until - now));
                }
            }
            root.put("blockedUntil", blocked);
            return root.toString();
        } catch (JSONException e) {
            return EMPTY_POLICY;
        }
    }

    /** From onDestroy (UI thread): stops the workers; answers arriving afterwards are dropped. */
    void shutdown() {
        shut = true;
        pool.shutdownNow();
        final ArrayList<HttpURLConnection> open = new ArrayList<>();
        for (Job j : jobs.values()) {
            j.cancelled = true;
            HttpURLConnection c = j.conn;
            if (c != null) open.add(c);
        }
        jobs.clear();
        if (open.isEmpty()) return;
        // Closing a connection may touch the network: never on the UI thread.
        Thread closer = new Thread(() -> {
            for (HttpURLConnection c : open) {
                try { c.disconnect(); } catch (Throwable ignored) { /* already closed */ }
            }
        }, "ts-net-close");
        closer.setDaemon(true);
        closer.start();
    }

    private synchronized boolean isBlocked(String group) {
        Long until = blockedUntil.get(group);
        return until != null && until > SystemClock.elapsedRealtime();
    }

    /** How long to wait before this group's next slot: -2 = backing off, -1 = a longer wait than maxWaitMs (busy). */
    private synchronized long reserve(String group, long minIntervalMs, long maxWaitMs) {
        long now = SystemClock.elapsedRealtime();
        Long until = blockedUntil.get(group);
        if (until != null && until > now) return -2;
        Long next = nextSlot.get(group);                           // no getOrDefault: API 24
        long start = next == null || next < now ? now : next;
        if (start - now > maxWaitMs) return -1;                    // no backlog piles up behind typing
        nextSlot.put(group, start + minIntervalMs);
        return start - now;
    }

    /** Puts a group in back-off for ms (never shortens one already running). Returns its end in epoch ms. */
    private synchronized long block(String group, long ms) {
        long now = SystemClock.elapsedRealtime();
        long until = now + ms;
        Long old = blockedUntil.get(group);
        if (old != null && old > until) until = old;
        blockedUntil.put(group, until);
        return System.currentTimeMillis() + (until - now);
    }

    // ------------------------------------------------------------------ worker thread

    private void execute(Job job) {
        try {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        } catch (RuntimeException ignored) {
            // keep the default priority
        }
        long started = SystemClock.elapsedRealtime();
        Result res = new Result();
        res.url = job.uri;
        try {
            if (!job.cancelled) fetch(job, job.deadlineAt, res);
        } catch (SocketTimeoutException e) {
            res.error = "timeout";
        } catch (UnknownHostException e) {
            res.error = "offline";
        } catch (ConnectException | NoRouteToHostException e) {
            res.error = "connect";
        } catch (SSLException e) {
            res.error = "tls";
        } catch (IOException e) {
            res.error = "io";
        } catch (OutOfMemoryError e) {
            res.body = null;
            res.error = "memory";
        } catch (Throwable t) {
            res.error = "error";
        } finally {
            HttpURLConnection c = job.conn;
            job.conn = null;
            if (c != null) {
                try { c.disconnect(); } catch (Throwable ignored) { /* already closed */ }
            }
            jobs.remove(job.id, job);
        }
        if (res.error != null) res.body = null;                    // never a cut-off body that looks complete
        if (res.backoffMs > 0) res.blockedUntil = block(job.rule.group, res.backoffMs);
        if (job.cancelled || shut) return;
        long ms = SystemClock.elapsedRealtime() - started;
        String script;
        try {
            String body = res.body;
            res.body = null;
            script = buildScript(job.id, metaJson(res, ms), body);
        } catch (OutOfMemoryError e) {
            res.error = "memory";
            script = buildScript(job.id, metaJson(res, ms), null);
        }
        sink.deliver(script);
    }

    /** The request and its redirects; fills res. Each hop is checked again like the first URL. */
    private void fetch(Job job, long deadline, Result res) throws IOException {
        URI current = job.uri;
        boolean post = job.post != null;
        while (true) {
            if (job.cancelled) return;
            long left = deadline - SystemClock.elapsedRealtime();
            if (left <= 0) {
                res.error = "timeout";
                return;
            }
            HttpURLConnection c = (HttpURLConnection) current.toURL().openConnection();
            job.conn = c;
            if (job.cancelled) return;                             // cancel() ran before conn was published
            c.setInstanceFollowRedirects(false);                   // never the process-wide setFollowRedirects
            c.setUseCaches(false);
            c.setConnectTimeout((int) Math.min(CONNECT_MS, left));
            c.setReadTimeout((int) Math.min(READ_MS, left));
            c.setRequestProperty("User-Agent", userAgent);
            c.setRequestProperty("Accept", job.accept);
            c.setRequestProperty("Accept-Language", ACCEPT_LANGUAGE);
            // No Accept-Encoding: Android asks for gzip and unzips by itself only when the header is not set by hand.
            setHeaders(c, job.rule.headers);
            if (job.ifNoneMatch != null) c.setRequestProperty("If-None-Match", job.ifNoneMatch);
            if (job.ifModifiedSince != null) c.setRequestProperty("If-Modified-Since", job.ifModifiedSince);
            if (post) {
                setHeaders(c, job.post.headers);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", job.post.contentType);
                byte[] b = job.postBody;
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream out = c.getOutputStream()) {
                    out.write(b);
                }
            }
            int code = c.getResponseCode();
            if (job.cancelled) return;
            res.status = code;
            res.url = current;
            String location = isRedirect(code) ? c.getHeaderField("Location") : null;
            if (location != null) {
                if (res.redirects >= MAX_REDIRECTS) {
                    res.error = "too_many_redirects";
                    return;
                }
                URI next;
                try {
                    // Parsed again from its own text: URI.resolve can keep the old host while its text, which toURL()
                    // connects to, names another one ("https://mg.tn" + "x.example/y" gives "https://mg.tnx.example/y").
                    // The checks below then read the host that is really used.
                    next = new URI(current.resolve(location.trim()).toString());
                } catch (IllegalArgumentException | URISyntaxException e) {
                    res.error = "redirect_blocked";
                    return;
                }
                // Another host, http, another port or user info: stop. A POST is never re-sent elsewhere (307/308).
                if (refusal(next) != null || !next.getHost().equalsIgnoreCase(current.getHost()) || (post && (code == 307 || code == 308))) {
                    res.error = "redirect_blocked";
                    res.redirectHost = next.getHost();
                    return;
                }
                post = false;                                      // 301/302/303 after a POST continue as GET, no body
                c.disconnect();
                job.conn = null;
                res.redirects++;
                current = next;
                continue;
            }
            if (code == -1) {                                      // not an HTTP answer
                res.error = "io";
                return;
            }
            readAnswer(job, c, deadline, res);
            return;
        }
    }

    /** Headers, back-off, size limits, then the body read in chunks against the deadline and decoded. */
    private void readAnswer(Job job, HttpURLConnection c, long deadline, Result res) throws IOException {
        int code = res.status;
        res.headers = forwarded(c);
        if (code == 429 || code == 503) res.backoffMs = retryAfterMs(c.getHeaderField("Retry-After"));
        if (code == 304) return;                                   // not modified: no body
        long length = -1;
        String contentLength = c.getHeaderField("Content-Length"); // getContentLengthLong needs API 24
        if (contentLength != null) {
            try { length = Long.parseLong(contentLength.trim()); } catch (NumberFormatException ignored) { /* unknown */ }
        }
        if (length > job.maxBytes) {
            res.error = "too_large";
            res.bytes = length;
            return;
        }
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        String decoded = "";
        if (in != null) {
            Buffer buf = new Buffer((int) Math.min(length > 0 ? length : 16384, 65536));
            byte[] chunk = new byte[16384];
            try {
                int n;
                while ((n = in.read(chunk)) != -1) {
                    if (job.cancelled) return;
                    if ((long) buf.size() + n > job.maxBytes) {
                        res.error = "too_large";
                        res.bytes = (long) buf.size() + n;
                        return;
                    }
                    buf.write(chunk, 0, n);
                    if (SystemClock.elapsedRealtime() > deadline) {
                        res.error = "timeout";
                        return;
                    }
                }
            } finally {
                try { in.close(); } catch (IOException ignored) { /* nothing more to read */ }
            }
            res.bytes = buf.size();
            decoded = buf.text(charsetOf(c.getContentType()));
        }
        boolean challenge = c.getHeaderField("cf-mitigated") != null || looksBlocked(decoded);
        if (challenge && (code == 403 || code == 429 || code == 503)) {
            res.blocked = true;                                    // "blocked by the site": never retried in a loop
            res.backoffMs = Math.max(res.backoffMs, BLOCKED_MS);
        }
        res.body = decoded;
    }

    // ------------------------------------------------------------------ pure helpers (java.* types only)

    /** null = allowed, else a refusal code. Used for the first URL and again for every redirect. */
    static String refusal(URI uri) {
        if (uri == null || !uri.isAbsolute() || uri.isOpaque()) return "bad_url";
        if (!"https".equalsIgnoreCase(uri.getScheme())) return "https_only";
        if (uri.getRawUserInfo() != null) return "bad_url";
        String host = uri.getHost();                               // null for hosts with '_' or non-ASCII letters
        if (host == null || host.isEmpty()) return "bad_url";
        int port = uri.getPort();
        if (port != -1 && port != 443) return "bad_port";
        if (!HOSTS.containsKey(host.toLowerCase(Locale.ROOT))) return "blocked_host";
        return null;
    }

    /** Letters, digits, '_' and '-', 1 to 40 characters: the id then goes into a script without escaping. */
    static boolean validId(String id) {
        if (id == null) return false;
        int n = id.length();
        if (n < 1 || n > 40) return false;
        for (int i = 0; i < n; i++) {
            char c = id.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
            if (!ok) return false;
        }
        return true;
    }

    /** Printable ASCII, at most 200 characters (so no CR or LF). */
    static boolean validHeaderValue(String v) {
        if (v == null || v.length() > MAX_HEADER) return false;
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            if (c < 0x20 || c > 0x7e) return false;
        }
        return true;
    }

    /** The Accept header for the "accept" option (json, html or text); absent = any type; null = not a known value. */
    static String acceptHeader(String kind) {
        if (kind == null) return "*/*";
        switch (kind.toLowerCase(Locale.ROOT)) {
            case "json":
                return "application/json";
            case "html":
                return "text/html,application/xhtml+xml";
            case "text":
                return "text/plain,*/*;q=0.5";
            default:
                return null;
        }
    }

    /** Retry-After in ms, clamped to 30 s .. 6 h. Missing, a date or anything else counts as 120 s. */
    static long retryAfterMs(String header) {
        long ms = 120000;
        String h = header == null ? "" : header.trim();
        if (!h.isEmpty() && h.length() <= 9) {
            boolean digits = true;
            for (int i = 0; i < h.length(); i++) if (h.charAt(i) < '0' || h.charAt(i) > '9') digits = false;
            if (digits) ms = Long.parseLong(h) * 1000L;
        }
        return Math.max(30000L, Math.min(ms, 6L * 3600 * 1000));
    }

    /** The charset named in a Content-Type header, else UTF-8. */
    static Charset charsetOf(String contentType) {
        if (contentType != null) {
            String lower = contentType.toLowerCase(Locale.ROOT);
            int i = lower.indexOf("charset=");
            if (i >= 0) {
                String name = lower.substring(i + 8).trim();
                int end = name.indexOf(';');
                if (end >= 0) name = name.substring(0, end).trim();
                if (name.length() >= 2 && name.charAt(0) == '"' && name.charAt(name.length() - 1) == '"') {
                    name = name.substring(1, name.length() - 1);
                }
                try {
                    if (!name.isEmpty()) return Charset.forName(name);
                } catch (IllegalArgumentException e) {
                    // IllegalCharsetNameException, UnsupportedCharsetException: fall back to UTF-8
                }
            }
        }
        return StandardCharsets.UTF_8;
    }

    /**
     * A double-quoted JS string literal. JSON allows raw U+2028 and U+2029, JS before ES2019 does not, and
     * org.json's JSONObject.quote() does not escape them. The less-than sign is escaped so no closing script
     * tag can ever appear in the generated code.
     */
    static void appendJsString(StringBuilder out, String s) {
        out.append('"');
        for (int i = 0, n = s.length(); i < n; i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': out.append("\\\""); break;
                case '\\': out.append("\\\\"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                case '<': out.append("\\u003c"); break;
                case (char) 0x2028: out.append("\\u2028"); break;
                case (char) 0x2029: out.append("\\u2029"); break;
                default:
                    if (c < 0x20) out.append("\\u00").append(HEX[c >> 4]).append(HEX[c & 0xF]);
                    else out.append(c);
            }
        }
        out.append('"');
    }

    /** The call delivered to the page. The id passed validId(); metaJson is a small org.json object. */
    static String buildScript(String id, String metaJson, String body) {
        StringBuilder sb = new StringBuilder((body == null ? 0 : body.length() + body.length() / 8) + metaJson.length() + 64);
        sb.append("window.TS&&TS.bridge&&TS.bridge._done(\"").append(id).append("\",");
        for (int i = 0, n = metaJson.length(); i < n; i++) {     // JSON is a JS expression once U+2028/U+2029 are escaped
            char c = metaJson.charAt(i);
            if (c == (char) 0x2028) sb.append("\\u2028");
            else if (c == (char) 0x2029) sb.append("\\u2029");
            else sb.append(c);
        }
        sb.append(',');
        if (body == null) sb.append("null");
        else appendJsString(sb, body);
        sb.append(')');
        return sb.toString();
    }

    /** {"status","url","redirects","headers","bytes","ms","error"} plus "blocked", "blockedUntil", "redirectHost" when set. */
    static String metaJson(Result r, long ms) {
        try {
            JSONObject m = new JSONObject();
            m.put("status", r.status);
            m.put("url", r.url == null ? JSONObject.NULL : r.url.toASCIIString());
            m.put("redirects", r.redirects);
            JSONObject h = new JSONObject();
            if (r.headers != null) {
                for (Map.Entry<String, String> e : r.headers.entrySet()) h.put(e.getKey(), e.getValue());
            }
            m.put("headers", h);
            m.put("bytes", r.bytes);
            m.put("ms", ms);
            m.put("error", r.error == null ? JSONObject.NULL : r.error);
            if (r.blocked) m.put("blocked", true);
            if (r.blockedUntil > 0) m.put("blockedUntil", r.blockedUntil);
            if (r.redirectHost != null) m.put("redirectHost", r.redirectHost);
            return m.toString();
        } catch (JSONException e) {
            return "{\"status\":0,\"error\":\"error\"}";
        }
    }

    /** A challenge or firewall page (Cloudflare, CAPTCHA, Azure Front Door "The request is blocked."). */
    static boolean looksBlocked(String body) {
        if (body == null || body.isEmpty()) return false;
        String head = (body.length() > 8192 ? body.substring(0, 8192) : body).toLowerCase(Locale.ROOT);
        return head.contains("captcha") || head.contains("challenge-platform") || head.contains("cf-chl")
                || head.contains("the request is blocked") || head.contains("attention required");
    }

    private static boolean isRedirect(int code) {
        return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
    }

    private static void setHeaders(HttpURLConnection c, String[] pairs) {
        if (pairs == null) return;
        for (int i = 0; i + 1 < pairs.length; i += 2) c.setRequestProperty(pairs[i], pairs[i + 1]);
    }

    private static HashMap<String, String> forwarded(HttpURLConnection c) {
        HashMap<String, String> out = new HashMap<>();
        for (String name : FORWARDED) {
            String v = c.getHeaderField(name);
            if (v != null) out.put(name, v.length() > MAX_HEADER_FORWARDED ? v.substring(0, MAX_HEADER_FORWARDED) : v);
        }
        return out;
    }

    /** A string option: null when missing, JSON null or empty. */
    private static String option(JSONObject o, String key) {
        if (o.isNull(key)) return null;
        String s = o.optString(key, "");
        return s.isEmpty() ? null : s;
    }

    /** Header-safe copy: anything but printable ASCII becomes '?'. */
    private static String printable(String s) {
        if (s == null || s.isEmpty()) return "TuniSmart/2.0";
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            b.append(c >= 0x20 && c <= 0x7e ? c : '?');
        }
        return b.toString();
    }

    /** One request. */
    private static final class Job {
        final String id, accept, ifNoneMatch, ifModifiedSince;
        final URI uri;
        final Rule rule;
        final PostRule post;
        final byte[] postBody;
        final int maxBytes;
        /** elapsedRealtime when the time budget ends (from fetchText, queue wait included). */
        final long deadlineAt;
        volatile boolean cancelled;
        volatile HttpURLConnection conn;
        volatile ScheduledFuture<?> future;

        Job(String id, URI uri, Rule rule, PostRule post, byte[] postBody, String accept, String ifNoneMatch,
            String ifModifiedSince, int maxBytes, long deadlineAt) {
            this.id = id;
            this.uri = uri;
            this.rule = rule;
            this.post = post;
            this.postBody = postBody;
            this.accept = accept;
            this.ifNoneMatch = ifNoneMatch;
            this.ifModifiedSince = ifModifiedSince;
            this.maxBytes = maxBytes;
            this.deadlineAt = deadlineAt;
        }
    }

    /** What one request produced, filled on its worker thread. */
    static final class Result {
        int status;
        URI url;
        int redirects;
        HashMap<String, String> headers;
        long bytes;
        String body;
        String error;
        boolean blocked;
        long backoffMs;
        long blockedUntil;
        String redirectHost;
    }

    /** Decodes in place: no extra copy of the bytes as toByteArray() would make. */
    private static final class Buffer extends ByteArrayOutputStream {
        Buffer(int size) {
            super(size);
        }

        String text(Charset cs) {
            return new String(buf, 0, count, cs);
        }
    }
}
