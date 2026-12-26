package com.tunismart.shopper;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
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

/**
 * TuniSmart host activity: a full-screen WebView serving the bundled web app from a secure origin
 * (https://appassets.androidplatform.net), with camera/upload for product photos, edge-to-edge insets,
 * the system back button routed to the web app, and a one-time migration of the previous version's data.
 */
public class MainActivity extends Activity {
    private static final String APP_URL = "https://appassets.androidplatform.net/assets/index.html";
    private static final String MIGRATE_URL = "file:///android_asset/migrate.html";
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final int REQ_CAMERA = 41, REQ_PICK = 42;
    private static final String PREFS = "tunismart";

    private WebView webView;
    private FrameLayout root;
    private WebViewAssetLoader assetLoader;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private int insetTop, insetBottom;
    private boolean dark;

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

            @Override
            public void onPageFinished(WebView view, String url) { sendInsets(); }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return showChooser(callback, params);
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
        if (webView != null) webView.evaluateJavascript("window.TuniSmartApp&&TuniSmartApp.onResume()", null);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onDestroy() {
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
    }
}
