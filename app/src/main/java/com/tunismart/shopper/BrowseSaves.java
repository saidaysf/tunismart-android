package com.tunismart.shopper;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The pages saved in the shop browser (BrowseActivity), kept until the web app takes them
 * (TuniSmartNative.takeBrowseSaves) to show them for review. Both activities run in one process and use this
 * one lock, and every write is a commit(): a save is on disk before the browser can close.
 * Nothing here trusts the shop's page: what tsExtractPage returned is checked and capped field by field.
 */
final class BrowseSaves {
    /** Its own file: MainActivity reads "tunismart" at every start and should not load the saves with it. */
    static final String PREFS = "tunismart_browse";
    static final String KEY = "saves";
    static final int MAX_SAVES = 30, MAX_ITEMS = 60, MAX_TEXT = 300, MAX_NAME = 160, MAX_PICTURE_LINES = 600;
    /** Beyond this many characters the oldest saves go too (only pages that fill every field come near it). */
    static final int MAX_STORED_CHARS = 2000000;
    static final double MAX_PRICE = 100000;
    static final String[] METHODS = {"jsonld", "microdata", "meta", "platform", "text"};

    private static final Object LOCK = new Object();

    private BrowseSaves() { }

    // ------------------------------------------------------------------ the saves (any thread)

    /** Appends one save, newest last, keeping at most MAX_SAVES. false = not written (the page is told so). */
    static boolean append(Context context, JSONObject save) {
        String added = save.toString();
        synchronized (LOCK) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            JSONArray old = stored(prefs);
            ArrayList<String> kept = new ArrayList<>();
            int total = added.length() + 2;
            for (int i = old.length() - 1; i >= 0 && kept.size() < MAX_SAVES - 1; i--) {
                JSONObject o = old.optJSONObject(i);
                if (o == null) continue;
                String s = o.toString();
                if (total + s.length() + 1 > MAX_STORED_CHARS) break;
                kept.add(s);
                total += s.length() + 1;
            }
            StringBuilder out = new StringBuilder(total);
            out.append('[');
            for (int i = kept.size() - 1; i >= 0; i--) out.append(kept.get(i)).append(',');
            out.append(added).append(']');
            return prefs.edit().putString(KEY, out.toString()).commit();
        }
    }

    /** The saves since the last call as a JSON array, then forgotten; "[]" when there are none. */
    static String take(Context context) {
        synchronized (LOCK) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            if (!prefs.contains(KEY)) return "[]";
            JSONArray saves = stored(prefs);
            // Forgotten first: if that fails they stay for the next call rather than coming back twice.
            if (!prefs.edit().remove(KEY).commit()) return "[]";
            return saves.length() == 0 ? "[]" : saves.toString();
        }
    }

    private static JSONArray stored(SharedPreferences prefs) {
        String s;
        try {
            s = prefs.getString(KEY, null);
        } catch (ClassCastException e) {
            s = null;
        }
        if (s == null || s.isEmpty()) return new JSONArray();
        try {
            return new JSONArray(s);
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    // ------------------------------------------------------------------ checking what the page answered

    /** One save: {"savedAt","pageUrl","pageTitle","result"}. The address and title are the WebView's own. */
    static JSONObject entry(String pageUrl, String pageTitle, JSONObject result) throws JSONException {
        JSONObject e = new JSONObject();
        e.put("savedAt", isoNow());
        e.put("pageUrl", https(pageUrl));
        e.put("pageTitle", text(pageTitle, MAX_TEXT));
        e.put("result", result);
        return e;
    }

    /**
     * (28/12) A page read from its picture (a flyer): {"savedAt","pageUrl","pageTitle","picture":{"w","h","lines":[{"text",
     * "k","b","p"}]}} — the text the phone recognised on what was shown, line by line with its place (no words, at most
     * MAX_PICTURE_LINES lines, each text capped), for the app to read. body: the JSON PhotoText.bodyJson built.
     */
    static JSONObject pictureEntry(String pageUrl, String pageTitle, JSONObject body) throws JSONException {
        JSONObject e = new JSONObject();
        e.put("savedAt", isoNow());
        e.put("pageUrl", https(pageUrl));
        e.put("pageTitle", text(pageTitle, MAX_TEXT));
        JSONObject pic = new JSONObject();
        pic.put("w", body.optInt("w", 0));
        pic.put("h", body.optInt("h", 0));
        JSONArray out = new JSONArray();
        JSONArray in = body.optJSONArray("lines");
        for (int i = 0; in != null && i < in.length() && out.length() < MAX_PICTURE_LINES; i++) {
            JSONObject l = in.optJSONObject(i);
            if (l == null) continue;
            JSONObject o = new JSONObject();
            o.put("text", text(l.opt("text"), MAX_TEXT));
            o.put("k", l.optInt("k", 0));
            Object b = l.opt("b"), p = l.opt("p");
            o.put("b", b instanceof JSONArray ? b : JSONObject.NULL);
            o.put("p", p instanceof JSONArray ? p : JSONObject.NULL);
            out.put(o);
        }
        pic.put("lines", out);
        e.put("picture", pic);
        return e;
    }

    /**
     * The checked, capped copy of a tsExtractPage result, from the evaluateJavascript value (JSON text).
     * Never null: a value that is not an object gives no items and "error":"bad_result".
     */
    static JSONObject cleanResult(String json) {
        JSONObject r = null;
        String error = null;
        try {
            Object v = json == null ? null : new JSONTokener(json).nextValue();
            if (v instanceof JSONObject) r = (JSONObject) v;
        } catch (JSONException | RuntimeException e) {
            r = null;
        }
        if (r == null) {
            r = new JSONObject();
            error = "bad_result";
        }
        JSONObject out = new JSONObject();
        try {
            out.put("v", 1);
            out.put("url", https(r.opt("url")));
            out.put("host", text(r.opt("host"), MAX_TEXT));
            out.put("title", text(r.opt("title"), MAX_TEXT));
            out.put("listing", Boolean.TRUE.equals(r.opt("listing")));
            if (error == null) error = text(r.opt("error"), MAX_TEXT);
            if (!error.isEmpty()) out.put("error", error);
            JSONArray items = new JSONArray();
            JSONArray in = r.optJSONArray("items");
            for (int i = 0; in != null && i < in.length() && items.length() < MAX_ITEMS; i++) {
                JSONObject item = cleanItem(in.optJSONObject(i));
                if (item != null) items.put(item);
            }
            out.put("items", items);
            return out;
        } catch (JSONException | RuntimeException e) {
            return emptyResult();
        }
    }

    /** One item, or null when it has no valid price (a number above 0 and below 100000). */
    static JSONObject cleanItem(JSONObject in) throws JSONException {
        if (in == null) return null;
        double price = price(in.opt("price"));
        if (Double.isNaN(price)) return null;
        JSONObject out = new JSONObject();
        out.put("name", text(in.opt("name"), MAX_NAME));
        out.put("price", price);
        double old = price(in.opt("oldPrice"));
        if (Double.isNaN(old)) out.put("oldPrice", JSONObject.NULL);
        else out.put("oldPrice", old);
        out.put("currency", text(in.opt("currency"), MAX_TEXT));
        out.put("size", text(in.opt("size"), MAX_TEXT));
        out.put("brand", text(in.opt("brand"), MAX_TEXT));
        out.put("gtin", text(in.opt("gtin"), MAX_TEXT));
        out.put("sku", text(in.opt("sku"), MAX_TEXT));
        out.put("image", https(in.opt("image")));
        out.put("url", https(in.opt("url")));
        out.put("method", method(in.opt("method")));
        return out;
    }

    static JSONObject emptyResult() {
        JSONObject out = new JSONObject();
        try {
            out.put("v", 1);
            out.put("error", "bad_result");
            out.put("items", new JSONArray());
        } catch (JSONException ignored) {
            // cannot happen with these values
        }
        return out;
    }

    /** A finite number above 0 and below MAX_PRICE, else NaN. Text is not a price: the page must send a number. */
    static double price(Object v) {
        if (!(v instanceof Number)) return Double.NaN;
        double d = ((Number) v).doubleValue();
        return d > 0 && d < MAX_PRICE ? d : Double.NaN;            // NaN and the infinities fail one of the two
    }

    /** One line of text (control characters and runs of spaces become one space), at most max characters. */
    static String text(Object v, int max) {
        String s;
        if (v instanceof String) s = (String) v;
        else if (v instanceof Number || v instanceof Boolean) s = String.valueOf(v);
        else return "";
        StringBuilder b = new StringBuilder(Math.min(s.length(), max + 1));
        boolean space = false;
        for (int i = 0, n = s.length(); i < n && b.length() <= max; i++) {
            char c = s.charAt(i);
            if (c <= ' ' || (c >= 0x7f && c <= 0x9f) || c == 0x2028 || c == 0x2029) {
                space = b.length() > 0;
                continue;
            }
            if (space) b.append(' ');
            space = false;
            b.append(c);
        }
        int end = Math.min(b.length(), max);
        if (end > 0 && end < b.length() && Character.isHighSurrogate(b.charAt(end - 1))) end--;
        return b.substring(0, end);
    }

    /**
     * An https address of at most MAX_TEXT characters, else "". A longer one is dropped rather than cut,
     * since a cut address leads somewhere else.
     */
    static String https(Object v) {
        if (!(v instanceof String)) return "";
        String s = ((String) v).trim();
        if (s.length() <= 8 || s.length() > MAX_TEXT || !s.regionMatches(true, 0, "https://", 0, 8)) return "";
        if (s.charAt(8) == '/') return "";                         // no host
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c <= ' ' || c == 0x7f) return "";
        }
        return s;
    }

    /** One of the reading methods tsExtractPage names, else "". */
    static String method(Object v) {
        if (v instanceof String) {
            for (String m : METHODS) if (m.equals(v)) return m;
        }
        return "";
    }

    /** Now as 2026-12-27T18:42:05Z (no java.time below API 26). */
    static String isoNow() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date());
    }
}
