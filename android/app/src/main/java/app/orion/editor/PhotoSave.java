package app.orion.editor;

import android.graphics.Bitmap;
import android.graphics.ColorSpace;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.webkit.WebView;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Retrato / Maquillaje: the full-size save (block 6 of docs/agents/native-inventory.md). The page works out what changes (colour,
 * makeup, light) on a small copy, as always; here the photo's own file is decoded, that change and the shape field go on
 * at full size in one GPU pass (cpp/photosave.cpp) and the JPEG is written. The page never holds the full-size result.
 * Pixels come from the page as binary messages (`window.leoBytes`: a 4-byte id + the bytes), not as text.
 */
@CapacitorPlugin(name = "PhotoSave")
public class PhotoSave extends Plugin {
    private static final String TAG = "LeoPhoto";
    private static native String compose(Bitmap b, Object[] layers, int[] sizes, float[] rects, ByteBuffer field, int gw, int gh, float cell);
    private static native long pngOpen(int w, int h, int band);
    private static native boolean pngBand(long png, int i, ByteBuffer rows);
    private static native boolean pngRows(long png, int i, Bitmap b);
    private static native boolean pngClose(long png, String path);
    private static native boolean putRows(Bitmap b, int y, int rows, ByteBuffer d);
    private static boolean lib;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    /** What the page sent and nobody has used yet. */
    private final Map<Integer, ByteBuffer> got = new HashMap<>();
    /** big bytes still arriving in parts, and how many of their bytes came */
    private final Map<Integer, ByteBuffer> parts = new HashMap<>();
    private final Map<Integer, Integer> partBytes = new HashMap<>();
    private Future<Bitmap> photo;
    private boolean channel;

    @Override
    public void load() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return;
        WebViewCompat.addWebMessageListener(getBridge().getWebView(), "leoBytes", Collections.singleton("https://localhost"),
            (WebView v, WebMessageCompat m, Uri from, boolean main, androidx.webkit.JavaScriptReplyProxy reply) -> {
                if (m.getType() != WebMessageCompat.TYPE_ARRAY_BUFFER) return;
                byte[] b = m.getArrayBuffer();
                if (b.length < 4) return;
                int id = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN).getInt();
                if (id < 0) {
                    // a part of big bytes (sendParts, nativePhotoSave.ts): [-id, total, offset, bytes…], joined under id
                    if (b.length < 12) return;
                    ByteBuffer h = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN);
                    int pid = -id, total = h.getInt(4), off = h.getInt(8);
                    synchronized (got) {
                        ByteBuffer all = parts.get(pid);
                        if (all == null) parts.put(pid, all = ByteBuffer.allocateDirect(total).order(ByteOrder.nativeOrder()));
                        all.position(off);
                        all.put(b, 12, b.length - 12);
                        int n = partBytes.getOrDefault(pid, 0) + b.length - 12;
                        if (n < total) partBytes.put(pid, n);
                        else {
                            parts.remove(pid);
                            partBytes.remove(pid);
                            all.rewind();
                            got.put(pid, all);
                            got.notifyAll();
                        }
                    }
                    return;
                }
                ByteBuffer d = ByteBuffer.allocateDirect(b.length - 4).order(ByteOrder.nativeOrder());
                d.put(b, 4, b.length - 4).rewind();
                synchronized (got) {
                    got.put(id, d);
                    got.notifyAll();
                }
            });
        channel = true;
        self = this;
    }

    /** Bytes the page sent by `sendBytes` (nativePhotoSave.ts), for other plugins (RetouchView). */
    static ByteBuffer takeBytes(int id) throws Exception {
        PhotoSave p = self;
        if (p == null) throw new Exception("no binary channel");
        return p.take(id);
    }
    private static PhotoSave self;

    private ByteBuffer take(int id) throws Exception {
        long end = System.currentTimeMillis() + 10000;
        synchronized (got) {
            while (!got.containsKey(id)) {
                long left = end - System.currentTimeMillis();
                if (left <= 0) throw new Exception("the page's bytes never came");
                got.wait(left);
            }
            return got.remove(id);
        }
    }

    /** {file: id of the photo's bytes} → decoding starts; the page goes on with its part meanwhile. */
    @PluginMethod
    public void open(PluginCall call) {
        if (!channel || Build.VERSION.SDK_INT < 28) {
            call.reject("needs Android 9 and a WebView with binary messages");
            return;
        }
        final int id = call.getInt("file", 0);
        drop();
        photo = worker.submit(() -> {
            long t = System.currentTimeMillis();
            ByteBuffer b = take(id);
            // (turned by its EXIF tag and in sRGB, as the page shows it)
            Bitmap bmp = ImageDecoder.decodeBitmap(ImageDecoder.createSource(b), (d, info, src) -> {
                d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                d.setMutableRequired(true);
                d.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB));
            });
            Log.i(TAG, "photo " + bmp.getWidth() + "x" + bmp.getHeight() + " open in " + (System.currentTimeMillis() - t) + " ms");
            return bmp;
        });
        call.resolve();
    }

    private void drop() {
        final Future<Bitmap> p = photo;
        photo = null;
        if (p != null) worker.execute(() -> { try { p.get().recycle(); } catch (Throwable ignored) {} });
    }

    /** Leaves everything (the page's part failed). */
    @PluginMethod
    public void cancel(PluginCall call) {
        drop();
        synchronized (got) { got.clear(); }
        call.resolve();
    }

    /**
     * {width, height: what the page thinks the photo is, layers: [{id, w, h, rect: [x, y, w, h]}] (signed shorts, RGB),
     * field?: {id, gw, gh, cell}, quality} → {path, ms: {wait, gpu, jpeg}}
     */
    @PluginMethod
    public void save(PluginCall call) {
        final Future<Bitmap> p = photo;
        photo = null;
        if (p == null) { call.reject("no photo open"); return; }
        worker.execute(() -> {
            Bitmap bmp = null;
            try {
                long t0 = System.currentTimeMillis();
                useLib();
                bmp = p.get();
                int W = call.getInt("width", 0), H = call.getInt("height", 0);
                if (bmp.getWidth() != W || bmp.getHeight() != H) throw new Exception("the photo is " + bmp.getWidth() + "x" + bmp.getHeight() + ", not " + W + "x" + H);
                JSArray ls = call.getArray("layers", new JSArray());
                Object[] layers = new Object[ls.length()];
                int[] sizes = new int[ls.length() * 2];
                float[] rects = new float[ls.length() * 4];
                for (int i = 0; i < layers.length; i++) {
                    org.json.JSONObject l = ls.getJSONObject(i);
                    layers[i] = take(l.getInt("id"));
                    sizes[i * 2] = l.getInt("w");
                    sizes[i * 2 + 1] = l.getInt("h");
                    for (int k = 0; k < 4; k++) rects[i * 4 + k] = (float) l.getJSONArray("rect").getDouble(k);
                }
                JSObject f = call.getObject("field");
                ByteBuffer fb = f == null ? null : take(f.getInt("id"));
                long t1 = System.currentTimeMillis();
                String err = compose(bmp, layers, sizes, rects, fb, f == null ? 0 : f.getInt("gw"), f == null ? 0 : f.getInt("gh"), f == null ? 0 : (float) f.getDouble("cell"));
                if (!err.isEmpty()) throw new Exception(err);
                long t2 = System.currentTimeMillis();
                final boolean asPng = call.getBoolean("png", false);
                File out = newFile(asPng ? ".png" : ".jpg");
                if (asPng) writePng(bmp, out);
                else
                try (BufferedOutputStream os = new BufferedOutputStream(new FileOutputStream(out), 1 << 16)) {
                    if (!bmp.compress(Bitmap.CompressFormat.JPEG, call.getInt("quality", 95), os)) throw new Exception("jpeg");
                }
                long t3 = System.currentTimeMillis();
                Log.i(TAG, "saved " + W + "x" + H + ": wait " + (t1 - t0) + ", gpu " + (t2 - t1) + ", jpeg " + (t3 - t2) + " ms");
                JSObject ms = new JSObject();
                ms.put("wait", t1 - t0);
                ms.put("gpu", t2 - t1);
                ms.put("jpeg", t3 - t2);
                JSObject o = new JSObject();
                o.put("path", out.getAbsolutePath());
                o.put("ms", ms);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "save failed", e);
                call.reject(String.valueOf(e));
            } finally {
                if (bmp != null) bmp.recycle();
            }
        });
    }

    private static synchronized void useLib() {
        if (!lib) System.loadLibrary("leophoto");
        lib = true;
    }

    private File newFile(String ext) {
        File dir = new File(getContext().getCacheDir(), "photosave");
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File o : old) if (System.currentTimeMillis() - o.lastModified() > 60000) o.delete(); // (the page has read it long ago)
        return new File(dir, System.currentTimeMillis() + ext);
    }

    /** The whole bitmap as PNG, each band on its own core. */
    private void writePng(Bitmap b, File out) throws Exception {
        final int band = 512, n = (b.getHeight() + band - 1) / band;
        final long png = pngOpen(b.getWidth(), b.getHeight(), band);
        java.util.List<Future<Boolean>> all = new java.util.ArrayList<>();
        for (int i = 0; i < n; i++) {
            final int k = i;
            all.add(cores.submit(() -> pngRows(png, k, b)));
        }
        boolean ok = true;
        for (Future<Boolean> f : all) try { ok &= f.get(); } catch (Exception e) { ok = false; }
        if (!pngClose(png, ok ? out.getAbsolutePath() : null)) throw new Exception("png");
    }

    // ── a picture the page has finished → file (cpp/photoencode.cpp): its rows come in bands, each compressed on its own core

    /** One picture being written. */
    private static final class Job {
        long png;
        Bitmap jpeg;
        int w, h, band, done;
        boolean failed;
    }
    private final ExecutorService cores = Executors.newFixedThreadPool(Math.max(2, Math.min(6, Runtime.getRuntime().availableProcessors() - 2)));
    private Job job;

    /** {width, height, band: rows per message, png} */
    @PluginMethod
    public synchronized void encodeOpen(PluginCall call) {
        if (!channel) { call.reject("needs a WebView with binary messages"); return; }
        try {
            useLib();
            closeJob(job, null);
            Job j = new Job();
            j.w = call.getInt("width", 0);
            j.h = call.getInt("height", 0);
            j.band = call.getInt("band", 512);
            if (call.getBoolean("png", false)) j.png = pngOpen(j.w, j.h, j.band);
            else j.jpeg = Bitmap.createBitmap(j.w, j.h, Bitmap.Config.ARGB_8888);
            job = j;
            call.resolve();
        } catch (Throwable e) {
            call.reject(String.valueOf(e));
        }
    }

    /** {i: band number, id?: its bytes (RGBA), none = empty}. Resolves when it is done: the page keeps only a few on the way. */
    @PluginMethod
    public void encodeBand(PluginCall call) {
        final Job j;
        synchronized (this) { j = job; }
        if (j == null) { call.reject("no picture open"); return; }
        cores.execute(() -> {
            boolean ok = false;
            try {
                int i = call.getInt("i", 0), id = call.getInt("id", 0);
                ByteBuffer b = id == 0 ? null : take(id);
                synchronized (j) { if (j.failed) throw new Exception("given up"); j.done++; }
                try {
                    if (j.jpeg == null) ok = pngBand(j.png, i, b);
                    else ok = b == null || putRows(j.jpeg, i * j.band, Math.min(j.band, j.h - i * j.band), b);
                } finally {
                    synchronized (j) { j.done--; j.notifyAll(); }
                }
                if (!ok) throw new Exception("band " + i);
                call.resolve();
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    /** {quality} (every band done) → {path, ms}. */
    @PluginMethod
    public void encodeEnd(PluginCall call) {
        final Job j;
        synchronized (this) { j = job; job = null; }
        if (j == null) { call.reject("no picture open"); return; }
        worker.execute(() -> {
            long t = System.currentTimeMillis();
            File out = newFile(j.jpeg == null ? ".png" : ".jpg");
            try {
                if (j.jpeg != null) {
                    try (BufferedOutputStream os = new BufferedOutputStream(new FileOutputStream(out), 1 << 16)) {
                        if (!j.jpeg.compress(Bitmap.CompressFormat.JPEG, call.getInt("quality", 95), os)) throw new Exception("jpeg");
                    }
                    closeJob(j, null);
                } else if (!closeJob(j, out.getAbsolutePath())) throw new Exception("png");
                JSObject o = new JSObject();
                o.put("path", out.getAbsolutePath());
                o.put("ms", System.currentTimeMillis() - t);
                call.resolve(o);
            } catch (Throwable e) {
                closeJob(j, null);
                call.reject(String.valueOf(e));
            }
        });
    }

    /** Frees a job once no core is on it; writes its PNG when there is a path. */
    private static boolean closeJob(Job j, String path) {
        if (j == null) return false;
        synchronized (j) {
            j.failed = true;
            while (j.done > 0) try { j.wait(); } catch (InterruptedException ignored) {}
            boolean ok = j.png != 0 && pngClose(j.png, path);
            j.png = 0;
            if (j.jpeg != null) j.jpeg.recycle();
            j.jpeg = null;
            return ok;
        }
    }
}
