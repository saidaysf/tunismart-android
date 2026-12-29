package com.tunismart.shopper;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.SystemClock;
import android.util.Base64;

import com.google.android.gms.tasks.Task;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Reads the text on a photo (a receipt, a shelf price tag) with Google ML Kit's on-device text recognition:
 * the bundled Latin model, which works offline and needs no Play services. The photo never leaves the phone.
 * The web app calls TuniSmartNative.recognizeText(id, base64) and gets "queued" or a refusal code at once;
 * the answer arrives later as window.TS.bridge._done(id, meta, body), built here on the worker thread.
 * The body is the JSON text of {"w","h","lines"}, delivered as a string like every fetchText body.
 */
final class PhotoText {
    /** Called on the worker thread; MainActivity moves the script to the UI thread. */
    interface Sink { void deliver(String script); }

    static final int MAX_CHARS = 12000000, MAX_SIDE = 4096, MAX_PIXELS = 16000000, MAX_ID = 64;
    static final int MAX_LINES = 1500, MAX_WORDS = 60, MAX_TEXT = 300;
    /** A recognition that has not ended after this long is taken as lost, so "busy" cannot last for ever. */
    static final long STUCK_MS = 120000;
    static final String OK_META = "{\"status\":200}";

    private final Sink sink;
    /** One thread, started when a photo comes and stopped after 30 s without work. Never shut down: see shutdown(). */
    private final ThreadPoolExecutor worker;
    private volatile boolean shut;
    private TextRecognizer recognizer;     // made on first use; guarded by this
    private int running;                   // ticket of the recognition in progress, 0 = none; guarded by this
    private int lastTicket;                // guarded by this
    private long runningSince;             // elapsedRealtime; guarded by this

    PhotoText(Sink sink) {
        this.sink = sink;
        ThreadPoolExecutor w = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, new LinkedBlockingQueue<Runnable>(), r -> {
            Thread t = new Thread(r, "ts-ocr");
            t.setDaemon(true);
            return t;
        });
        w.allowCoreThreadTimeOut(true);
        worker = w;
    }

    // ------------------------------------------------------------------ bridge thread

    /** Checks and hands the photo to the worker, never blocks: "queued", or bad_request, too_large, busy or error. */
    String submit(String requestId, String imageBase64) {
        if (shut) return "error";
        if (!validId(requestId)) return "bad_request";
        if (imageBase64 == null || imageBase64.length() > MAX_CHARS) return "too_large";
        int ticket = begin();
        if (ticket == 0) return "busy";
        final Photo photo = new Photo(ticket, requestId, imageBase64);
        try {
            worker.execute(() -> read(photo));
        } catch (Throwable t) {
            end(ticket);
            return "error";
        }
        return "queued";
    }

    /**
     * From onDestroy (UI thread): closes the recognizer; answers still on their way are dropped. The worker is not
     * shut down: ML Kit hands its result to it later, and a refused hand-over would throw on ML Kit's own thread.
     * It stops by itself after 30 s without work.
     */
    void shutdown() {
        TextRecognizer r;
        synchronized (this) {
            shut = true;
            r = recognizer;
            recognizer = null;
        }
        if (r != null) {
            try {
                r.close();
            } catch (Throwable ignored) {
                // already closed
            }
        }
    }

    /** Where the text of a picture goes when it is not for the app's page (the shop browser): the body, or null and a code. */
    interface PageSink { void done(String body, String error); }

    /**
     * (28/12) Reads the text on a bitmap the caller made (the shop browser's page as it is shown), on the worker, with the
     * same recognizer and the same one-at-a-time rule: "queued" (then sink.done is called once, on the worker thread),
     * or "busy" / "error" (it is not called, and the bitmap is still the caller's). Once queued, the bitmap is recycled here.
     */
    String submitBitmap(final Bitmap bitmap, final PageSink sink) {
        if (shut || bitmap == null || sink == null) return "error";
        final int ticket = begin();
        if (ticket == 0) return "busy";
        try {
            worker.execute(() -> readShown(ticket, bitmap, sink));
        } catch (Throwable t) {
            end(ticket);
            return "error";
        }
        return "queued";
    }

    // ------------------------------------------------------------------ worker thread

    /** A page as shown (submitBitmap): to ML Kit; the bitmap is freed and the sink told on every path. */
    private void readShown(final int ticket, final Bitmap bitmap, final PageSink sink) {
        Task<Text> task = null;
        String error = null;
        try {
            TextRecognizer r = shut ? null : recognizer();
            if (r == null) error = "unavailable";
            else task = r.process(InputImage.fromBitmap(bitmap, 0));
        } catch (OutOfMemoryError e) {
            error = "no_memory";
        } catch (LinkageError e) {
            error = "unavailable";
        } catch (Throwable t) {
            error = "ocr_failed";
        }
        if (task == null) {
            bitmap.recycle();
            end(ticket);
            sink.done(null, error == null ? "ocr_failed" : error);
            return;
        }
        final int w = bitmap.getWidth(), h = bitmap.getHeight();
        try {
            task.addOnCompleteListener(worker, done -> {
                String body = null, failure = null;
                try {
                    if (done.isSuccessful()) body = bodyJson(w, h, done.getResult());
                    else failure = failureCode(done.getException());
                } catch (Throwable t) {
                    body = null;
                    failure = "ocr_failed";
                } finally {
                    bitmap.recycle();
                }
                end(ticket);
                sink.done(body, failure);
            });
        } catch (Throwable t) {
            end(ticket);                                            // the bitmap stays with ML Kit, which may still read it
            sink.done(null, "ocr_failed");
        }
    }

    /** Decodes the photo, then hands the bitmap to ML Kit; any failure before ML Kit has it is answered here. */
    private void read(Photo photo) {
        try {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        } catch (RuntimeException ignored) {
            // keep the default priority
        }
        if (shut) {
            end(photo.ticket);
            return;
        }
        Bitmap bitmap = null;
        String error;
        try {
            bitmap = decode(photo);
            error = bitmap == null ? "bad_image" : recognize(photo, bitmap);
        } catch (OutOfMemoryError e) {
            error = "no_memory";
        } catch (Throwable t) {
            error = photo.handedOver ? "ocr_failed" : "bad_image";
        }
        if (error == null) return;                                 // ML Kit has it: recognized() answers
        if (bitmap != null && !photo.handedOver) bitmap.recycle();  // never while ML Kit may still read it
        answer(photo, error, null);
    }

    /** null when ML Kit took the bitmap (its listener then answers), else the error code. */
    private String recognize(Photo photo, Bitmap bitmap) {
        TextRecognizer r;
        try {
            r = recognizer();
        } catch (OutOfMemoryError e) {
            return "no_memory";
        } catch (Throwable t) {
            // No native library for this phone (UnsatisfiedLinkError), a class missing from the APK (NoClassDefFoundError)...
            return "unavailable";
        }
        if (r == null) return "unavailable";                       // shut down meanwhile
        final int w = bitmap.getWidth(), h = bitmap.getHeight();
        Task<Text> task;
        try {
            task = r.process(InputImage.fromBitmap(bitmap, 0));    // the page sends the photo upright
        } catch (OutOfMemoryError e) {
            return "no_memory";
        } catch (LinkageError e) {
            return "unavailable";
        } catch (Throwable t) {
            return "ocr_failed";
        }
        photo.handedOver = true;
        try {
            // One listener for success, failure and cancellation alike, so the ticket always ends.
            task.addOnCompleteListener(worker, done -> recognized(photo, bitmap, w, h, done));
        } catch (Throwable t) {
            return "ocr_failed";
        }
        return null;
    }

    /** Worker thread, once ML Kit is done: the lines as JSON, or the error. The bitmap is freed on every path. */
    private void recognized(Photo photo, Bitmap bitmap, int w, int h, Task<Text> done) {
        String body = null, error = null;
        try {
            if (done.isSuccessful()) body = bodyJson(w, h, done.getResult());
            else error = failureCode(done.getException());
        } catch (OutOfMemoryError e) {
            body = null;
            error = "no_memory";
        } catch (Throwable t) {
            body = null;
            error = "ocr_failed";
        } finally {
            bitmap.recycle();
        }
        answer(photo, error, body);
    }

    /** Ends the ticket and delivers TS.bridge._done(id, meta, body); nothing after shutdown or for a lost ticket. */
    private void answer(Photo photo, String error, String body) {
        if (!end(photo.ticket) || shut) return;
        String script;
        try {
            script = NativeFetcher.buildScript(photo.id, error == null ? OK_META : errorMeta(error), error == null ? body : null);
        } catch (OutOfMemoryError e) {
            script = NativeFetcher.buildScript(photo.id, errorMeta("no_memory"), null);
        }
        try {
            sink.deliver(script);
        } catch (Throwable ignored) {
            // the activity is gone
        }
    }

    /** The one recognizer, made on first use; null after shutdown. */
    private synchronized TextRecognizer recognizer() {
        if (shut) return null;
        if (recognizer == null) recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        return recognizer;
    }

    /** A ticket for a new recognition, or 0 while another one runs. */
    private synchronized int begin() {
        long now = SystemClock.elapsedRealtime();
        if (running != 0 && now - runningSince < STUCK_MS) return 0;
        lastTicket = lastTicket == Integer.MAX_VALUE ? 1 : lastTicket + 1;
        running = lastTicket;
        runningSince = now;
        return running;
    }

    /** Ends a recognition: false when it had been given up as stuck, and its answer is then dropped. */
    private synchronized boolean end(int ticket) {
        if (running != ticket) return false;
        running = 0;
        return true;
    }

    // ------------------------------------------------------------------ pure helpers

    /** The photo as a bitmap within MAX_SIDE and MAX_PIXELS, or null when it is not an image Android can decode. */
    private static Bitmap decode(Photo photo) {
        String data = photo.data;
        photo.data = null;                                         // the long text can go as soon as it is decoded
        byte[] bytes = data == null ? null : base64(data);
        data = null;
        if (bytes == null || bytes.length == 0) return null;
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight);
        o.inPreferredConfig = Bitmap.Config.ARGB_8888;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, o);
    }

    /** The bytes of a base64 text, with or without a data:image/...;base64, prefix; null when it is not base64. */
    static byte[] base64(String data) {
        int start = 0;
        if (data.startsWith("data:")) {
            int comma = data.indexOf(',');
            if (comma < 0 || comma > 200) return null;
            start = comma + 1;
        }
        byte[] ascii = data.getBytes(StandardCharsets.US_ASCII);
        try {
            return Base64.decode(ascii, start, ascii.length - start, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            return null;                                           // "bad base-64"
        }
    }

    /** The power of two that brings the photo within MAX_SIDE on its longest side and MAX_PIXELS in all. */
    static int sampleSize(int width, int height) {
        int s = 1;
        while (s < 4096) {
            long w = ((long) width + s - 1) / s, h = ((long) height + s - 1) / s;   // the decoder may round up
            if (Math.max(w, h) <= MAX_SIDE && w * h <= MAX_PIXELS) break;
            s *= 2;
        }
        return s;
    }

    /** Letters, digits, '_' and '-', 1 to 64 characters: the id then goes into a script without escaping. */
    static boolean validId(String id) {
        if (id == null) return false;
        int n = id.length();
        if (n < 1 || n > MAX_ID) return false;
        for (int i = 0; i < n; i++) {
            char c = id.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
            if (!ok) return false;
        }
        return true;
    }

    /** ML Kit could not load (a LinkageError somewhere in the causes), else the recognition itself failed. */
    static String failureCode(Throwable e) {
        Throwable c = e;
        for (int i = 0; c != null && i < 10; i++, c = c.getCause()) {
            if (c instanceof LinkageError) return "unavailable";
        }
        return "ocr_failed";
    }

    static String errorMeta(String code) {
        return "{\"status\":0,\"error\":\"" + code + "\"}";      // codes are fixed lower-case words
    }

    /** {"w","h","lines":[{"text","k","b","p","words":[{"text","b"}]}]}: ML Kit's order, block after block, capped. */
    static String bodyJson(int w, int h, Text text) throws JSONException {
        JSONObject root = new JSONObject();
        root.put("w", w);
        root.put("h", h);
        JSONArray lines = new JSONArray();
        List<Text.TextBlock> blocks = text.getTextBlocks();
        for (int k = 0; k < blocks.size() && lines.length() < MAX_LINES; k++) {
            List<Text.Line> blockLines = blocks.get(k).getLines();
            for (int i = 0; i < blockLines.size() && lines.length() < MAX_LINES; i++) {
                Text.Line line = blockLines.get(i);
                JSONObject l = new JSONObject();
                l.put("text", clip(line.getText()));
                l.put("k", k);
                l.put("b", box(line.getBoundingBox()));
                l.put("p", corners(line.getCornerPoints()));
                JSONArray words = new JSONArray();
                List<Text.Element> elements = line.getElements();
                for (int j = 0; j < elements.size() && words.length() < MAX_WORDS; j++) {
                    Text.Element element = elements.get(j);
                    JSONObject word = new JSONObject();
                    word.put("text", clip(element.getText()));
                    word.put("b", box(element.getBoundingBox()));
                    words.put(word);
                }
                l.put("words", words);
                lines.put(l);
            }
        }
        root.put("lines", lines);
        return root.toString();
    }

    /** [left, top, right, bottom], or JSON null (put(name, null) would drop the key instead). */
    static Object box(Rect r) {
        if (r == null) return JSONObject.NULL;
        return new JSONArray().put(r.left).put(r.top).put(r.right).put(r.bottom);
    }

    /** [x0,y0, x1,y1, x2,y2, x3,y3] clockwise from the top-left, or JSON null. */
    static Object corners(Point[] points) {
        if (points == null || points.length != 4) return JSONObject.NULL;
        JSONArray a = new JSONArray();
        for (Point p : points) {
            if (p == null) return JSONObject.NULL;
            a.put(p.x).put(p.y);
        }
        return a;
    }

    /** At most MAX_TEXT characters, never half of a surrogate pair. */
    static String clip(String s) {
        if (s == null) return "";
        if (s.length() <= MAX_TEXT) return s;
        int end = MAX_TEXT;
        if (Character.isHighSurrogate(s.charAt(end - 1))) end--;
        return s.substring(0, end);
    }

    /** One photo on its way: the text is dropped once decoded. Worker thread only after submit(). */
    private static final class Photo {
        final int ticket;
        final String id;
        String data;
        boolean handedOver;

        Photo(int ticket, String id, String data) {
            this.ticket = ticket;
            this.id = id;
            this.data = data;
        }
    }
}
