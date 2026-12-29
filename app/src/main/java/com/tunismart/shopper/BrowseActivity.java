package com.tunismart.shopper;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.PorterDuff;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * The in-app shop browser: a plain WebView that the person drives on a shop's https website, with a Save price
 * button. It is a normal browser: the WebView's own user agent, no JavaScript interface, nothing loaded by itself.
 * Nothing is read from the page until Save is tapped, and then only the page shown (assets js/browse/extract.js).
 * Only https pages load; other addresses are ignored, never handed to another app. No downloads, files, camera,
 * microphone or location. Each save goes to BrowseSaves, where the web app takes it for review.
 */
public class BrowseActivity extends Activity {
    static final String EXTRA_URL = "com.tunismart.shopper.extra.URL", EXTRA_TITLE = "com.tunismart.shopper.extra.TITLE";
    static final int MAX_URL = 2000, MAX_TITLE = 80;
    /** Read once from the app's own assets, and run in the page only when the person taps Save. */
    static final String EXTRACT_ASSET = "js/browse/extract.js";
    /** A page that has not answered a Save by then is given up. */
    static final long SAVE_TIMEOUT_MS = 15000;
    static final String NOTHING_FOUND = "No price found on this page. Open a product's own page and tap Save again.";
    static final String READ_FAILED = "Couldn't read this page. Try again.";
    static final String STORE_FAILED = "Couldn't save the price. Try again.";
    /** (28/12) A page whose data has no price (a flyer is a picture): its picture is read instead. */
    static final String READING_PICTURE = "No price data on this page \u2014 reading what is on the screen\u2026";
    static final String PICTURE_FAILED = "Couldn't read what is on the screen. Try again.";
    static final String PICTURE_NONE = "No text was read on the screen. Zoom in on the prices and tap Save again.";
    static final long PICTURE_TIMEOUT_MS = 30000;
    private static final String PREFS = "tunismart";
    private static final String STATE_COUNT = "browseSavedCount";

    /** The Save script, built from EXTRACT_ASSET on the first Save (UI thread only). */
    private static String saveScript;

    private WebView webView;
    private LinearLayout root;
    private FrameLayout page;
    private TextView titleView, hostView;
    private Button saveButton;
    private ProgressBar progress;
    private boolean dark;
    private String startUrl;
    /** The title the app gave, shown until the first page's own title arrives. */
    private String givenTitle = "";
    private boolean pageTitled;
    /** A Save is running: its button is disabled, and a close waits for it so the save is never lost. */
    private boolean saving, closeWhenSaved;
    private int saveSeq, savedCount;
    private Runnable saveTimeout;
    /** Reads the text on the screen when a page's data has no price (made on the first such Save, closed on destroy). */
    private PhotoText photoText;

    // ------------------------------------------------------------------ opening (MainActivity's bridge thread)

    /**
     * "opened" or "bad_url". The browser starts on the UI thread. A second open while it is on top (a double tap)
     * goes to the same browser (FLAG_ACTIVITY_SINGLE_TOP) instead of stacking another one.
     */
    static String open(final Activity from, final String url, String title) {
        if (!allowedUrl(url)) return "bad_url";
        final String shown = BrowseSaves.text(title, MAX_TITLE);
        from.runOnUiThread(() -> {
            try {
                Intent i = new Intent(from, BrowseActivity.class);
                i.putExtra(EXTRA_URL, url);
                i.putExtra(EXTRA_TITLE, shown);
                i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                from.startActivity(i);
            } catch (RuntimeException ignored) {
                // the app is closing: nothing to open
            }
        });
        return "opened";
    }

    /** https, a host, at most 2000 characters, no spaces or control characters, no user name or password. */
    static boolean allowedUrl(String url) {
        if (url == null || url.length() <= 8 || url.length() > MAX_URL || !url.regionMatches(true, 0, "https://", 0, 8)) return false;
        for (int i = 0; i < url.length(); i++) {
            char c = url.charAt(i);
            if (c <= ' ' || c == 0x7f) return false;
        }
        Uri u = Uri.parse(url);
        String host = u.getHost();
        return host != null && !host.isEmpty() && u.getUserInfo() == null;
    }

    /**
     * true = not loaded. Only https loads, in the page and in its frames; any other address (intent:, market:,
     * tel:, mailto:, whatsapp:, http:, data:, blob:...) is ignored and never handed to another app.
     */
    static boolean blocked(Uri uri) {
        return uri == null || !"https".equalsIgnoreCase(uri.getScheme());
    }

    // ------------------------------------------------------------------ lifecycle (UI thread from here on)

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        String url = intent == null ? null : intent.getStringExtra(EXTRA_URL);
        if (!allowedUrl(url)) {
            finish();
            return;
        }
        startUrl = url;
        givenTitle = BrowseSaves.text(intent.getStringExtra(EXTRA_TITLE), MAX_TITLE);
        dark = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean("dark", false);
        if (savedInstanceState != null) savedCount = Math.max(0, savedInstanceState.getInt(STATE_COUNT, 0));

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        // Before Android 8 the navigation bar cannot use dark icons, so keep it opaque there.
        getWindow().setNavigationBarColor(Build.VERSION.SDK_INT >= 26 ? Color.TRANSPARENT : Color.BLACK);
        buildViews();
        setContentView(root);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        if (Build.VERSION.SDK_INT >= 26) bars.setAppearanceLightNavigationBars(!dark);
        // Android 15 draws apps edge to edge: the bar goes below the status bar, the page above the navigation bar
        // and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets sys = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            int bottom = sys.bottom;
            if (insets.isVisible(WindowInsetsCompat.Type.ime())) bottom = Math.max(bottom, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
            v.setPadding(sys.left, sys.top, sys.right, bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        setUpWebView();
        showAddress(url);
        updateSaveButton();
        // restoreState returns null when nothing usable was saved: start at the address given instead.
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) webView.loadUrl(url);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String url = intent == null ? null : intent.getStringExtra(EXTRA_URL);
        if (webView == null || !allowedUrl(url) || url.equals(startUrl)) return;   // the same shop again: stay
        setIntent(intent);
        startUrl = url;
        givenTitle = BrowseSaves.text(intent.getStringExtra(EXTRA_TITLE), MAX_TITLE);
        pageTitled = false;
        showAddress(url);
        webView.loadUrl(url);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) webView.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putInt(STATE_COUNT, savedCount);
        if (webView != null) webView.saveState(outState);
    }

    /** The system Back key: the page's own back while there is one, then close. */
    @Override
    public void onBackPressed() {
        goBackOrClose();
    }

    @Override
    protected void onDestroy() {
        saveSeq++;                                                 // an answer still on its way is dropped
        saving = false;
        closeWhenSaved = false;
        if (saveButton != null && saveTimeout != null) saveButton.removeCallbacks(saveTimeout);
        saveTimeout = null;
        PhotoText p = photoText;
        photoText = null;
        if (p != null) p.shutdown();                               // closes its text recognizer
        dropWebView();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ the page

    /** A page as in a phone's browser. Safe Browsing, cookies (third-party ones off) and the user agent keep the defaults. */
    @SuppressWarnings("deprecation")   // the two file-URL settings are deprecated since API 30, and still honoured
    private void setUpWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setGeolocationEnabled(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);                        // window.open and target=_blank load in this view
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);                            // pinch to zoom, without the +/- buttons
        s.setDisplayZoomControls(false);
        webView.setDownloadListener((u, agent, disposition, mime, length) -> {
            // downloads are ignored
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return blocked(request.getUrl());
            }

            /** Android 6 (API 23) only calls this older form. */
            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return blocked(url == null ? null : Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                pageTitled = false;
                showAddress(url);
            }

            /** Also for addresses a page changes without loading (history.pushState). */
            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                showAddress(url);
            }

            /** The renderer crashed or was stopped for memory (API 26+): this WebView is dead, so the browser closes. */
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view == webView) dropWebView();
                if (!isFinishing()) {
                    toast("The page stopped working, so the browser closed.");
                    finish();
                }
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                showProgress(newProgress);
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                showPageTitle(title);
            }

            /** No file from the phone is ever given to a shop's page from here. */
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (callback != null) callback.onReceiveValue(null);
                return true;
            }

            /** Camera, microphone and the rest: always refused. */
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (request != null) request.deny();
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (callback != null) callback.invoke(origin, false, false);
            }
        });
    }

    /** Takes the WebView out of the layout and destroys it. The shop's cookies and storage stay, as in a browser. */
    private void dropWebView() {
        WebView w = webView;
        webView = null;
        if (w == null) return;
        if (page != null) page.removeView(w);
        w.destroy();
    }

    private void goBackOrClose() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else close();
    }

    /** Closes the browser; while a Save runs, as soon as it ends. */
    private void close() {
        if (saving) {
            closeWhenSaved = true;
            return;
        }
        finish();
    }

    // ------------------------------------------------------------------ Save price

    /** Runs the extract script once in the page shown and stores what it found. The button waits meanwhile. */
    private void save() {
        if (saving || webView == null) return;
        final String pageUrl = webView.getUrl();
        if (pageUrl == null || !pageUrl.regionMatches(true, 0, "https://", 0, 8)) {
            toast(NOTHING_FOUND);
            return;
        }
        final String pageTitle = webView.getTitle();
        String script = saveScript();
        if (script == null) {
            toast(READ_FAILED);
            return;
        }
        saving = true;
        final int seq = ++saveSeq;
        updateSaveButton();
        saveTimeout = () -> saveDone(seq, null, false, pageUrl, pageTitle);
        saveButton.postDelayed(saveTimeout, SAVE_TIMEOUT_MS);
        try {
            webView.evaluateJavascript(script, value -> saveDone(seq, value, true, pageUrl, pageTitle));
        } catch (RuntimeException e) {
            saveDone(seq, null, false, pageUrl, pageTitle);
        }
    }

    /** The page's answer, or none in time. A late answer (after the timeout or the close) is dropped. */
    private void saveDone(int seq, String value, boolean answered, String pageUrl, String pageTitle) {
        if (seq != saveSeq || !saving) return;
        saving = false;
        if (saveButton != null && saveTimeout != null) saveButton.removeCallbacks(saveTimeout);
        saveTimeout = null;
        String message = answered ? store(value, pageUrl, pageTitle) : READ_FAILED;
        // (28/12) no price in the page's data (a flyer, a catalogue page): what is on the screen is read instead
        if (NOTHING_FOUND.equals(message) && readPicture(pageUrl, pageTitle)) return;
        updateSaveButton();
        toast(message);
        if (closeWhenSaved) {
            closeWhenSaved = false;
            finish();
        }
    }

    /** Checks and caps the page's answer, appends it to the saves (written with commit()) and says what was saved. */
    private String store(String value, String pageUrl, String pageTitle) {
        try {
            JSONObject result = BrowseSaves.cleanResult(value);
            JSONArray items = result.optJSONArray("items");
            int n = items == null ? 0 : items.length();
            if (n == 0) return NOTHING_FOUND;
            if (!BrowseSaves.append(this, BrowseSaves.entry(pageUrl, pageTitle, result))) return STORE_FAILED;
            savedCount++;
            if (n > 1) return "Saved " + n + " prices from this page";
            JSONObject item = items.optJSONObject(0);
            String name = item == null ? "" : item.optString("name", "");
            if (name.length() > 60) name = BrowseSaves.text(name, 59) + "\u2026";
            double price = item == null ? 0 : item.optDouble("price", 0);
            return "Saved: " + (name.isEmpty() ? "" : name + " \u00b7 ") + String.format(Locale.US, "%.3f", price) + " DT";
        } catch (Throwable t) {
            return STORE_FAILED;
        }
    }

    // ------------------------------------------------------------------ (28/12) Save on a page that is a picture

    /** The end of a copy of the screen: true when the bitmap holds the page. */
    interface ShotDone { void done(boolean ok); }

    /**
     * Reads the page as it is shown (its pixels, with the phone's text recognition, PhotoText) when its data has no price.
     * Only on a Save tap, and only what is on the screen. false when it cannot start (then the usual "No price found").
     */
    private boolean readPicture(final String pageUrl, final String pageTitle) {
        final WebView w = webView;
        if (w == null || saveButton == null || w.getWidth() <= 0 || w.getHeight() <= 0) return false;
        final Bitmap shot = newShot(w);
        if (shot == null) return false;
        if (photoText == null) photoText = new PhotoText(script -> {
            // answers for the app's own page only: none come here
        });
        saving = true;
        final int seq = ++saveSeq;
        updateSaveButton();
        toast(READING_PICTURE);
        saveTimeout = () -> pictureDone(seq, PICTURE_FAILED);
        saveButton.postDelayed(saveTimeout, PICTURE_TIMEOUT_MS);
        capture(w, shot, ok -> {
            if (seq != saveSeq || !saving || photoText == null || !ok) {
                shot.recycle();
                pictureDone(seq, NOTHING_FOUND);
                return;
            }
            String queued = photoText.submitBitmap(shot, (body, error) -> runOnUiThread(() -> {
                if (seq != saveSeq || !saving) return;              // closed, timed out, or another tap since
                pictureDone(seq, body == null ? PICTURE_FAILED : storePicture(body, pageUrl, pageTitle));
            }));
            if (!"queued".equals(queued)) {
                shot.recycle();
                pictureDone(seq, PICTURE_FAILED);
            }
        });
        return true;
    }

    /** A bitmap the size of the view, or null (no memory for it). */
    private static Bitmap newShot(View v) {
        try {
            return Bitmap.createBitmap(v.getWidth(), v.getHeight(), Bitmap.Config.ARGB_8888);
        } catch (OutOfMemoryError | RuntimeException e) {
            return null;
        }
    }

    /** Copies the WebView's pixels into shot: from the window on Android 8+ (what is really on the screen), else by drawing
        the view. done() runs on the UI thread. */
    private void capture(final WebView w, final Bitmap shot, final ShotDone done) {
        if (Build.VERSION.SDK_INT >= 26 && copyWindow(w, shot, done)) return;
        done.done(drawInto(w, shot));
    }

    /** Android 8+ only (the caller checks): PixelCopy of the WebView's part of the window. false when it cannot start. */
    private boolean copyWindow(final WebView w, final Bitmap shot, final ShotDone done) {
        try {
            int[] at = new int[2];
            w.getLocationInWindow(at);
            Rect src = new Rect(at[0], at[1], at[0] + shot.getWidth(), at[1] + shot.getHeight());
            if (Build.VERSION.SDK_INT >= 26) PixelCopy.request(getWindow(), src, shot, result -> done.done(result == PixelCopy.SUCCESS || drawInto(w, shot)), new Handler(Looper.getMainLooper()));
            else return false;
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** The view drawn into the bitmap (Android 6 and 7, or when the copy of the window failed). */
    private static boolean drawInto(View v, Bitmap shot) {
        try {
            v.draw(new Canvas(shot));
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** The end of a picture read: as saveDone ends (one answer per tap, a close waiting for it). */
    private void pictureDone(int seq, String message) {
        if (seq != saveSeq || !saving) return;
        saving = false;
        if (saveButton != null && saveTimeout != null) saveButton.removeCallbacks(saveTimeout);
        saveTimeout = null;
        updateSaveButton();
        toast(message);
        if (closeWhenSaved) {
            closeWhenSaved = false;
            finish();
        }
    }

    /** Stores the text read on the screen (BrowseSaves.pictureEntry, written with commit()) and says what was read. */
    private String storePicture(String body, String pageUrl, String pageTitle) {
        try {
            JSONObject pic = new JSONObject(body);
            JSONArray lines = pic.optJSONArray("lines");
            int n = lines == null ? 0 : lines.length();
            if (n == 0) return PICTURE_NONE;
            if (!BrowseSaves.append(this, BrowseSaves.pictureEntry(pageUrl, pageTitle, pic))) return STORE_FAILED;
            savedCount++;
            return "Read what is on the screen (" + n + " lines): check its prices in TuniSmart";
        } catch (Throwable t) {
            return STORE_FAILED;
        }
    }

    /**
     * The Save script: the asset wrapped so that it answers tsExtractPage's result and never throws. Read once from
     * the app's own assets (never from the page or the network), then kept.
     */
    private String saveScript() {
        if (saveScript == null) {
            String file = readAsset(EXTRACT_ASSET);
            if (file == null || file.isEmpty()) return null;
            saveScript = "(function(){try{" + file + "\nreturn tsExtractPage(document, location.href);}catch(e){return {v:1,error:String(e&&e.message||e),items:[]};}})()";
        }
        return saveScript;
    }

    private String readAsset(String path) {
        try (InputStream in = getAssets().open(path)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int n;
            while ((n = in.read(chunk)) != -1) out.write(chunk, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ the bar

    /** Back, the title and host, Save price with this visit's count, Close; a thin progress line over the page. */
    private void buildViews() {
        int surface = dark ? Color.rgb(35, 35, 39) : Color.WHITE;
        int ink = dark ? Color.rgb(242, 242, 243) : Color.rgb(28, 29, 31);
        int muted = dark ? Color.rgb(153, 155, 160) : Color.rgb(141, 144, 150);
        int line = dark ? Color.rgb(47, 48, 52) : Color.rgb(230, 231, 233);
        int green = dark ? Color.rgb(52, 199, 127) : Color.rgb(54, 193, 132);
        int onGreen = dark ? Color.rgb(14, 36, 25) : Color.WHITE;   // as the app's own green buttons

        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(surface);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(4), 0, dp(4), 0);

        ImageButton backButton = iconButton(R.drawable.ts_browse_back, "Back", ink);
        backButton.setOnClickListener(v -> goBackOrClose());
        bar.addView(backButton, new LinearLayout.LayoutParams(dp(48), dp(48)));

        LinearLayout names = new LinearLayout(this);
        names.setOrientation(LinearLayout.VERTICAL);
        titleView = label(15, ink, true);
        hostView = label(12, muted, false);
        names.addView(titleView);
        names.addView(hostView);
        LinearLayout.LayoutParams namesAt = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        namesAt.leftMargin = dp(4);
        namesAt.rightMargin = dp(8);
        bar.addView(names, namesAt);

        saveButton = new Button(this);
        GradientDrawable pill = new GradientDrawable();
        pill.setColor(green);
        pill.setCornerRadius(dp(13));
        saveButton.setBackground(new RippleDrawable(ColorStateList.valueOf(dark ? 0x33000000 : 0x40FFFFFF), pill, null));
        saveButton.setTextColor(onGreen);
        saveButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        saveButton.setTypeface(Typeface.DEFAULT_BOLD);
        saveButton.setAllCaps(false);
        saveButton.setSingleLine(true);
        saveButton.setStateListAnimator(null);
        saveButton.setMinHeight(0);
        saveButton.setMinimumHeight(0);
        saveButton.setMinWidth(0);
        saveButton.setMinimumWidth(0);
        saveButton.setPadding(dp(14), 0, dp(14), 0);
        saveButton.setOnClickListener(v -> save());
        bar.addView(saveButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)));

        ImageButton closeButton = iconButton(R.drawable.ts_browse_close, "Close", ink);
        closeButton.setOnClickListener(v -> close());
        bar.addView(closeButton, new LinearLayout.LayoutParams(dp(48), dp(48)));
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)));

        View divider = new View(this);
        divider.setBackgroundColor(line);
        root.addView(divider, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1))));

        page = new FrameLayout(this);
        webView = new WebView(this);
        page.addView(webView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(false);
        progress.setMax(100);
        progress.setProgressTintList(ColorStateList.valueOf(green));
        progress.setProgressBackgroundTintList(ColorStateList.valueOf(line));
        progress.setVisibility(View.INVISIBLE);
        page.addView(progress, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP));
        root.addView(page, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
    }

    private ImageButton iconButton(int icon, String label, int color) {
        ImageButton b = new ImageButton(this);
        b.setImageResource(icon);
        b.setColorFilter(color, PorterDuff.Mode.SRC_IN);
        b.setScaleType(ImageView.ScaleType.CENTER);
        b.setContentDescription(label);
        TypedValue ripple = new TypedValue();
        if (getTheme().resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, ripple, true) && ripple.resourceId != 0) {
            b.setBackgroundResource(ripple.resourceId);
        } else {
            b.setBackgroundColor(Color.TRANSPARENT);
        }
        b.setPadding(0, 0, 0, 0);
        return b;
    }

    private TextView label(int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setSingleLine(true);
        t.setEllipsize(TextUtils.TruncateAt.END);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private void updateSaveButton() {
        if (saveButton == null) return;
        saveButton.setText(savedCount == 0 ? "Save price" : "Save price (" + savedCount + ")");
        saveButton.setContentDescription(savedCount == 0 ? "Save price"
                : "Save price. " + savedCount + (savedCount == 1 ? " page" : " pages") + " saved on this visit");
        saveButton.setEnabled(!saving);
        saveButton.setAlpha(saving ? 0.5f : 1f);
    }

    /** The host under the title; until a page gives its own title, the app's title for the first page, else the host. */
    private void showAddress(String url) {
        if (titleView == null || hostView == null) return;
        String host = url == null ? null : Uri.parse(url).getHost();
        if (host == null) host = "";
        hostView.setText(host);
        if (!pageTitled) titleView.setText(givenTitle.isEmpty() ? host : givenTitle);
    }

    /** The page's own title. A page without one is reported by its address, which the host line already shows. */
    private void showPageTitle(String title) {
        String t = BrowseSaves.text(title, BrowseSaves.MAX_TEXT);
        String url = webView == null ? null : webView.getUrl();
        if (t.isEmpty() || titleView == null || (url != null && url.contains(t))) return;
        pageTitled = true;
        givenTitle = "";
        titleView.setText(t);
    }

    private void showProgress(int percent) {
        if (progress == null) return;
        progress.setProgress(percent);
        progress.setVisibility(percent >= 100 ? View.INVISIBLE : View.VISIBLE);
    }

    private void toast(String message) {
        Toast.makeText(getApplicationContext(), message, Toast.LENGTH_SHORT).show();
    }

    private int dp(float n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }
}
