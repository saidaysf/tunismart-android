package com.tunismart.shopper;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.ViewGroup;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * TuniSmart host activity: a full-screen WebView serving the bundled web app from a secure origin
 * (https://appassets.androidplatform.net), with camera/upload for product photos, edge-to-edge insets,
 * the system back button routed to the web app, a one-time migration of the previous version's data,
 * native reading of a few allowlisted retailer sources (NativeFetcher), location on request and map links,
 * on-device reading of the text on a photo (PhotoText) and the in-app shop browser with Save price (BrowseActivity).
 */
public class MainActivity extends Activity {
    private static final String APP_URL = "https://appassets.androidplatform.net/assets/index.html";
    private static final String APP_PAGES = "https://appassets.androidplatform.net/assets/";
    private static final String MIGRATE_URL = "file:///android_asset/migrate.html";
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final int REQ_CAMERA = 41, REQ_PICK = 42, REQ_LOCATION = 43;
    private static final String PREFS = "tunismart";
    /** Identifies the app to retailers it reads natively; an honest name, never a browser imitation. */
    private static final String FETCH_AGENT = "TuniSmart/2.0 (Android " + Build.VERSION.RELEASE + "; household shopping list)";

    private WebView webView;
    private FrameLayout root;
    private WebViewAssetLoader assetLoader;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private int insetTop, insetBottom;
    private boolean dark;
    /** True while the main frame shows our own page: set on the UI thread, read on the bridge thread. */
    private volatile boolean appPage;
    private volatile NativeFetcher fetcher;
    private volatile PhotoText photoText;
    /** In front (between onResume and onPause), and when the page's renderer was last lost (UI thread only). */
    private boolean resumed;
    private static long rendererLostAt;
    /** The page's location request waiting for the Android permission answer (UI thread only). */
    private String geoOrigin;
    private GeolocationPermissions.Callback geoCallback;
    private boolean geoAsking;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        dark = prefs.getBoolean("dark", false);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        // Before Android 8 the navigation bar cannot use dark icons, so keep it opaque there.
        getWindow().setNavigationBarColor(Build.VERSION.SDK_INT >= 26 ? Color.TRANSPARENT : Color.BLACK);

        root = new FrameLayout(this);
        root.setBackgroundColor(dark ? Color.rgb(27, 27, 30) : Color.rgb(243, 244, 245));
        webView = new WebView(this);
        webView.setBackgroundColor(Color.TRANSPARENT);
        root.addView(webView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        applyBarIcons(!dark, !dark);

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime());
            // Keyboard open: shrink the WebView above it. Otherwise let the page draw behind the bars and pad itself.
            v.setPadding(bars.left, 0, bars.right, imeVisible ? ime.bottom : 0);
            float d = getResources().getDisplayMetrics().density;
            insetTop = Math.round(bars.top / d);
            insetBottom = imeVisible ? 0 : Math.round(bars.bottom / d);
            sendInsets();
            return WindowInsetsCompat.CONSUMED;
        });

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(true);
        // navigator.geolocation, used only after a tap on "Use my location" (the default, made explicit).
        s.setGeolocationEnabled(true);
        // Map tiles and Open Food Facts ask apps to identify themselves; nothing in the page reads the user agent.
        String agent = s.getUserAgentString();
        if (agent != null && !agent.contains("TuniSmart/")) s.setUserAgentString(agent + " TuniSmart/2.0");

        fetcher = new NativeFetcher(this::deliverScript, FETCH_AGENT);
        photoText = new PhotoText(this::deliverScript);
        assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();
        webView.addJavascriptInterface(new Bridge(), "TuniSmartNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return keepOutside(request.getUrl());
            }

            /** Android 6 (API 23) only calls this older form. */
            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return keepOutside(Uri.parse(url));
            }

            /** The bridge serves retailer reads only to our own page (never migrate.html or anything else). */
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                appPage = url != null && url.startsWith(APP_PAGES);
            }

            @Override
            public void onPageFinished(WebView view, String url) { sendInsets(); }

            /**
             * The renderer is gone (API 26+: crashed, or stopped for memory). The shop browser's page shares it, so a
             * crash there lands here too: drop this WebView and rebuild the activity (now, or when it comes back to
             * the front) instead of letting Android close the app. A second loss within a minute in front is left
             * to Android, as before, so a page that keeps crashing never reloads in a loop.
             */
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                long now = SystemClock.elapsedRealtime();
                if (resumed && rendererLostAt != 0 && now - rendererLostAt < 60000) return false;
                rendererLostAt = now;
                appPage = false;
                if (view == webView) {
                    root.removeView(view);
                    view.destroy();
                    webView = null;
                }
                if (resumed) recreate();
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return showChooser(callback, params);
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                askLocation(origin, callback);
            }

            @Override
            public void onGeolocationPermissionsHidePrompt() {
                geoOrigin = null;
                geoCallback = null;
            }
        });

        // restoreState returns null when nothing usable was saved: start normally instead of leaving a blank WebView.
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(prefs.getBoolean("legacyChecked", false) ? APP_URL : MIGRATE_URL);
        }
    }

    private void sendInsets() {
        if (webView == null) return;
        webView.evaluateJavascript("window.TuniSmartApp&&TuniSmartApp.setInsets(" + insetTop + "," + insetBottom + ")", null);
    }

    private void applyBarIcons(boolean darkStatusIcons, boolean darkNavIcons) {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.setAppearanceLightStatusBars(darkStatusIcons);
        if (Build.VERSION.SDK_INT >= 26) c.setAppearanceLightNavigationBars(darkNavIcons);
    }

    /** The app's own pages stay in the WebView; any other link opens in the browser or mail app. */
    private boolean keepOutside(Uri uri) {
        if (ASSET_HOST.equals(uri.getHost())) return false;
        if ("file".equals(uri.getScheme()) && uri.toString().startsWith("file:///android_asset/")) return false;
        openExternal(uri);
        return true;
    }

    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme) && !"mailto".equals(scheme)) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (ActivityNotFoundException ignored) { }
    }

    /** A NativeFetcher or PhotoText answer (built on its worker thread) runs in the page; WebView methods need the UI thread. */
    private void deliverScript(final String script) {
        runOnUiThread(() -> { if (webView != null && appPage) webView.evaluateJavascript(script, null); });
    }

    // ---------------------------------------------------------------- maps & location
    /** A point in the phone's map app (geo: link with the label); an OpenStreetMap page when no map app answers. */
    private void showOnMap(double lat, double lng, String label) {
        // Locale.US: a French-locale phone would otherwise write 36,806500.
        String la = String.format(Locale.US, "%.6f", lat), lo = String.format(Locale.US, "%.6f", lng), ll = la + "," + lo;
        Uri geo = Uri.parse("geo:" + ll + "?q=" + ll + (label.isEmpty() ? "" : "(" + Uri.encode(label) + ")"));
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, geo));
        } catch (RuntimeException e) {
            // ActivityNotFoundException (no map app) or an app that refuses the link: the browser shows the point.
            openExternal(Uri.parse("https://www.openstreetmap.org/?mlat=" + la + "&mlon=" + lo + "#map=18/" + la + "/" + lo));
        }
    }

    /** The page asked for the position (after a tap on "Use my location"): answer from the Android permission. */
    private void askLocation(String origin, GeolocationPermissions.Callback callback) {
        if (callback == null) return;
        Uri o = origin == null ? null : Uri.parse(origin);
        if (o == null || !"https".equals(o.getScheme()) || !ASSET_HOST.equals(o.getHost())) {
            callback.invoke(origin, false, false);
            return;
        }
        // retain is always false: the WebView must not remember a grant the user may later revoke in Android settings.
        if (hasLocationPermission()) {
            callback.invoke(origin, true, false);
            return;
        }
        if (geoCallback != null) geoCallback.invoke(geoOrigin, false, false);
        geoOrigin = origin;
        geoCallback = callback;
        if (!geoAsking) {
            geoAsking = true;
            // FINE and COARSE together (Android 12+ lets the user grant only the approximate position).
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_LOCATION) return;
        geoAsking = false;
        GeolocationPermissions.Callback callback = geoCallback;
        String origin = geoOrigin;
        geoCallback = null;
        geoOrigin = null;
        if (callback == null) return;
        // Empty arrays mean the dialog was interrupted: denied.
        boolean granted = false;
        if (grantResults != null) for (int r : grantResults) if (r == PackageManager.PERMISSION_GRANTED) granted = true;
        callback.invoke(origin, granted, false);
    }

    // ---------------------------------------------------------------- photos & files
    private boolean showChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        fileCallback = callback;
        boolean images = false;
        for (String t : params.getAcceptTypes()) if (t != null && t.startsWith("image")) images = true;
        try {
            if (images && params.isCaptureEnabled()) {
                File dir = new File(getCacheDir(), "photos");
                if (!dir.exists() && !dir.mkdirs()) throw new IOException("no photo dir");
                File f = File.createTempFile("capture_", ".jpg", dir);
                cameraUri = FileProvider.getUriForFile(this, getPackageName() + ".files", f);
                Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivityForResult(cam, REQ_CAMERA);
            } else if (images) {
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("image/*");
                startActivityForResult(Intent.createChooser(pick, "Choose a photo"), REQ_PICK);
            } else {
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "text/plain", "application/octet-stream"});
                startActivityForResult(Intent.createChooser(pick, "Choose a backup file"), REQ_PICK);
            }
            return true;
        } catch (ActivityNotFoundException | IOException | IllegalArgumentException e) {
            fileCallback = null;
            callback.onReceiveValue(null);
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            if (requestCode == REQ_CAMERA && cameraUri != null) result = new Uri[]{cameraUri};
            else if (requestCode == REQ_PICK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    List<Uri> list = new ArrayList<>();
                    for (int i = 0; i < clip.getItemCount(); i++) list.add(clip.getItemAt(i).getUri());
                    result = list.toArray(new Uri[0]);
                } else if (data.getData() != null) result = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(result);
        fileCallback = null;
        cameraUri = null;
    }

    // ---------------------------------------------------------------- lifecycle & back
    @Override
    public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        webView.evaluateJavascript("(window.TuniSmartApp&&TuniSmartApp.handleBack())?'1':'0'", value -> {
            if (value == null || !value.contains("1")) finish();
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        // The renderer was lost while the app was not in front (onRenderProcessGone): start again with a fresh page.
        if (webView == null) {
            recreate();
            return;
        }
        webView.evaluateJavascript("window.TuniSmartApp&&TuniSmartApp.onResume()", null);
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        appPage = false;
        NativeFetcher f = fetcher;
        fetcher = null;
        if (f != null) f.shutdown();
        PhotoText p = photoText;
        photoText = null;
        if (p != null) p.shutdown();                               // closes the text recognizer
        geoCallback = null;
        geoOrigin = null;
        if (webView != null) { root.removeView(webView); webView.destroy(); webView = null; }
        super.onDestroy();
    }

    // ---------------------------------------------------------------- JavaScript bridge
    private class Bridge {
        @JavascriptInterface
        public void setTheme(boolean isDark, String bg) {
            runOnUiThread(() -> {
                dark = isDark;
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("dark", isDark).apply();
                // parseColor throws StringIndexOutOfBounds for "" (core.js sends bg || '') and NPE for null, not only IllegalArgument.
                try { root.setBackgroundColor(Color.parseColor(bg)); } catch (RuntimeException ignored) { }
                applyBarIcons(!isDark, !isDark);
            });
        }

        /** Status bar icons over the light banner photo must be dark, whatever the theme. */
        @JavascriptInterface
        public void setStatusIcons(boolean darkIcons) { runOnUiThread(() -> applyBarIcons(darkIcons, !dark)); }

        @JavascriptInterface
        public void share(String title, String text) {
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, title);
                send.putExtra(Intent.EXTRA_TEXT, text);
                try { startActivity(Intent.createChooser(send, title)); } catch (ActivityNotFoundException ignored) { }
            });
        }

        @JavascriptInterface
        public void openExternal(String url) { runOnUiThread(() -> MainActivity.this.openExternal(Uri.parse(url))); }

        /**
         * Write a backup into the app cache and offer it to Drive, Files, WhatsApp…
         * The file is written here, on the bridge thread, so the web app learns whether it worked:
         * true = written (the "save to" choice then opens), false = it could not be written (e.g. phone full).
         */
        @JavascriptInterface
        public boolean saveFile(String name, String content) {
            Uri uri;
            File f = null;
            try {
                File dir = new File(getCacheDir(), "exports");
                if (!dir.exists() && !dir.mkdirs()) return false;
                String safe = name == null ? "" : name.replaceAll("[^A-Za-z0-9._-]", "_");
                f = new File(dir, safe.isEmpty() ? "tunismart-backup.json" : safe);
                // Encoded through a small buffer: a 10+ MB backup is not copied into a second whole byte array.
                try (Writer out = new OutputStreamWriter(new BufferedOutputStream(new FileOutputStream(f)), StandardCharsets.UTF_8)) {
                    out.write(content == null ? "" : content);
                }
                uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", f);
            } catch (Throwable e) {
                // Phone full (IOException), a bad path (RuntimeException) or not enough memory for a very large backup
                // (OutOfMemoryError): the web app is told the file was not written, never left with half a file.
                if (f != null) f.delete();
                return false;
            }
            final Uri written = uri;
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("application/json");
                send.putExtra(Intent.EXTRA_STREAM, written);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try { startActivity(Intent.createChooser(send, "Save the TuniSmart backup")); } catch (ActivityNotFoundException ignored) { }
            });
            return true;
        }

        /** Data of the previous app version, captured once by migrate.html (null if none). */
        @JavascriptInterface
        public String getLegacyData() { return getSharedPreferences(PREFS, MODE_PRIVATE).getString("legacy", null); }

        @JavascriptInterface
        public void clearLegacyData() { getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("legacy").apply(); }

        /** Called by migrate.html (old file:// origin) with whatever the old versions stored, then the new app loads. */
        @JavascriptInterface
        public void legacyDone(String json) {
            SharedPreferences.Editor e = getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("legacyChecked", true);
            if (json != null && json.length() > 2) e.putString("legacy", json);
            e.apply();
            runOnUiThread(() -> { if (webView != null) webView.loadUrl(APP_URL); });
        }

        /**
         * Reads an allowlisted retailer address (NativeFetcher.HOSTS). Answers at once: "queued" (the result comes
         * later through TS.bridge._done) or a refusal code such as not_app_page, blocked_host or busy.
         */
        @JavascriptInterface
        public String fetchText(String requestId, String url, String optionsJson) {
            try {
                if (!appPage) return "not_app_page";
                NativeFetcher f = fetcher;
                if (f == null) return "shut_down";
                return f.submit(requestId, url, optionsJson);
            } catch (Throwable t) {
                return "error";
            }
        }

        /** Drops a request; nothing is delivered for it afterwards. */
        @JavascriptInterface
        public void cancelFetch(String requestId) {
            try {
                NativeFetcher f = fetcher;
                if (f != null) f.cancel(requestId);
            } catch (Throwable ignored) {
                // nothing to cancel
            }
        }

        /** JSON: the hosts this APK reads natively, the named POSTs and the back-offs in progress. */
        @JavascriptInterface
        public String netPolicy() {
            try {
                NativeFetcher f = fetcher;
                return f != null ? f.policyJson() : NativeFetcher.EMPTY_POLICY;
            } catch (Throwable t) {
                return NativeFetcher.EMPTY_POLICY;
            }
        }

        /** Opens a point in the phone's map app. false = not valid coordinates (nothing opened). */
        @JavascriptInterface
        public boolean openMap(double lat, double lng, String label) {
            try {
                if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return false;   // also false for NaN
                // Uri.encode leaves ( and ) as they are, and they delimit the label in a geo: link.
                String l = label == null ? "" : label.replaceAll("[()\\r\\n]", " ").trim();
                int end = Math.min(l.length(), 60);
                if (end > 0 && end < l.length() && Character.isHighSurrogate(l.charAt(end - 1))) end--;
                final String clean = l.substring(0, end).trim();
                runOnUiThread(() -> MainActivity.this.showOnMap(lat, lng, clean));
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        /** Android's settings page for this app, after "Don't ask again" for the location permission. */
        @JavascriptInterface
        public void openAppSettings() {
            try {
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)));
                    } catch (RuntimeException ignored) {
                        // no settings app answers
                    }
                });
            } catch (Throwable ignored) {
                // nothing more to do
            }
        }

        /**
         * Reads the text on a photo (JPEG or PNG as base64, upright) on the phone (PhotoText). Answers at once: "queued"
         * (the result comes later through TS.bridge._done) or not_app_page, bad_request, too_large, busy or error.
         */
        @JavascriptInterface
        public String recognizeText(String requestId, String imageBase64) {
            try {
                if (!appPage) return "not_app_page";
                PhotoText p = photoText;
                if (p == null) return "error";
                return p.submit(requestId, imageBase64);
            } catch (Throwable t) {
                return "error";
            }
        }

        /** Opens the in-app shop browser at an https address: "opened", "bad_url", "not_app_page" or "error". */
        @JavascriptInterface
        public String openShopBrowser(String url, String title) {
            try {
                if (!appPage) return "not_app_page";
                return BrowseActivity.open(MainActivity.this, url, title);
            } catch (Throwable t) {
                return "error";
            }
        }

        /** The pages saved in the shop browser since the last call, as a JSON array, then forgotten ("[]" when none). */
        @JavascriptInterface
        public String takeBrowseSaves() {
            try {
                if (!appPage) return "[]";
                return BrowseSaves.take(MainActivity.this);
            } catch (Throwable t) {
                return "[]";
            }
        }
    }
}
