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
    private static boolean lib;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    /** What the page sent and nobody has used yet. */
    private final Map<Integer, ByteBuffer> got = new HashMap<>();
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
                ByteBuffer d = ByteBuffer.allocateDirect(b.length - 4).order(ByteOrder.nativeOrder());
                d.put(b, 4, b.length - 4).rewind();
                synchronized (got) {
                    got.put(id, d);
                    got.notifyAll();
                }
            });
        channel = true;
    }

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
                if (!lib) System.loadLibrary("leophoto");
                lib = true;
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
                File dir = new File(getContext().getCacheDir(), "photosave");
                dir.mkdirs();
                File[] old = dir.listFiles();
                if (old != null) for (File o : old) o.delete(); // (the page has read it long ago)
                File out = new File(dir, System.currentTimeMillis() + ".jpg");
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
}
