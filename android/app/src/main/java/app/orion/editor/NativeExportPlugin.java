package app.orion.editor;

import android.graphics.Matrix;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaMuxer;
import android.media.MediaFormat;
import android.os.Environment;
import android.net.Uri;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.os.Looper;
import android.util.Log;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.audio.SpeedChangingAudioProcessor;
import androidx.media3.common.audio.SpeedProvider;
import androidx.media3.effect.DefaultVideoFrameProcessor;
import androidx.media3.effect.FrameDropEffect;
import androidx.media3.effect.RgbAdjustment;
import androidx.media3.effect.RgbMatrix;
import androidx.media3.common.VideoCompositorSettings;
import androidx.media3.effect.AlphaScale;
import androidx.media3.effect.BitmapOverlay;
import androidx.media3.effect.Crop;
import androidx.media3.effect.GaussianBlur;
import androidx.media3.effect.OverlayEffect;
import androidx.media3.effect.StaticOverlaySettings;
import androidx.media3.common.OverlaySettings;
import androidx.media3.effect.SingleColorLut;
import androidx.media3.effect.TextureOverlay;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import androidx.media3.effect.SpeedChangeEffect;
import androidx.media3.common.Effect;
import androidx.media3.effect.MatrixTransformation;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.common.util.Clock;
import androidx.media3.transformer.DefaultAssetLoaderFactory;
import androidx.media3.transformer.DefaultDecoderFactory;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.ProgressHolder;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.HashMap;
import java.util.Map;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.AbstractExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native video export with AndroidX Media3 (hardware decoder → GPU → hardware encoder, no copies through the
 * WebView). Step 1 of docs/agents/native-engine.md: a sequence of video pieces (the main track: trim, speed, mute)
 * read straight from their content:// uri. The web side (src/lib/nativeExport.ts) only calls this when the whole
 * project fits; anything else goes to the web exporter.
 */
@CapacitorPlugin(name = "NativeExport")
public class NativeExportPlugin extends Plugin {

    private static final String TAG = "LeoNative";
    private final Handler main = new Handler(Looper.getMainLooper());

    private static SpeedProvider constantSpeed(final float speed) {
        return new SpeedProvider() {
            @Override
            public float getSpeed(long timeUs) {
                return speed;
            }

            @Override
            public long getNextSpeedChangeTimeUs(long timeUs) {
                return C.TIME_UNSET;
            }
        };
    }

    /** Leo's transform in OpenGL's -1…1 coordinates (y up): scale, turn (in square pixels, clockwise), move. */
    static Matrix leoTransform(int w, int h, double x, double y, double scale, double rotation) {
        Matrix m = new Matrix();
        m.postScale((float) scale, (float) scale);
        if (rotation != 0) {
            m.postScale(w, h);
            m.postRotate((float) -rotation);
            m.postScale(1f / w, 1f / h);
        }
        m.postTranslate((float) (2 * x), (float) (-2 * y));
        return m;
    }

    /** A colour cube sent by Leo: {n, data: base64 RGBA bytes, red fastest then green then blue}. */
    static int[][][] cube(JSONObject o) throws Exception {
        int n = o.getInt("n");
        byte[] b = android.util.Base64.decode(o.getString("data"), android.util.Base64.DEFAULT);
        int[][][] c = new int[n][n][n];
        for (int bl = 0; bl < n; bl++) for (int g = 0; g < n; g++) for (int r = 0; r < n; r++) {
            int i = ((bl * n + g) * n + r) * 4;
            c[r][g][bl] = 0xff000000 | (b[i] & 0xff) << 16 | (b[i + 1] & 0xff) << 8 | (b[i + 2] & 0xff);
        }
        return c;
    }

    static boolean touches(List<Object[]> all, double from, double to) {
        for (Object[] o : all) if ((double) o[2] > from && (double) o[1] < to) return true;
        return false;
    }

    /** Leo's overlay pictures, sent while the video exports: all of them up to `until` (output seconds) are here. */
    static final class Ov {
        static final List<Object[]> list = new ArrayList<>();
        static volatile double until = Double.MAX_VALUE;
        static File dir;
        static void start(File cache, boolean coming) {
            synchronized (list) {
                list.clear();
                dir = cache;
                until = coming ? -1 : Double.MAX_VALUE;
            }
        }
        static void add(JSONArray items, double upTo) throws Exception {
            synchronized (list) {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject o = items.getJSONObject(i);
                    list.add(new Object[] { new File(dir, o.getString("file")).getPath(), o.getDouble("t0"), o.getDouble("t1"), o.optDouble("x", 0), o.optDouble("y", 0), o.optLong("off", -1), o.optInt("len", 0), anim(o), o.optInt("layer", 0), o.optInt("blend", 0) });
                }
                until = Math.max(until, upTo);
                list.notifyAll();
            }
        }
        /** {px, py, k: [alpha, sx, sy, deg, dx, dy] per frame, kf} → double[] {px, py, kf, k…}, or null */
        static double[] anim(JSONObject o) throws Exception {
            JSONArray k = o.optJSONArray("k");
            if (k == null || k.length() < 6) return null;
            double[] a = new double[3 + k.length()];
            a[0] = o.optDouble("px", 0);
            a[1] = o.optDouble("py", 0);
            a[2] = o.optDouble("kf", 30);
            for (int i = 0; i < k.length(); i++) a[3 + i] = k.getDouble(i);
            return a;
        }
        static void finish() {
            synchronized (list) {
                until = Double.MAX_VALUE;
                list.notifyAll();
            }
        }
        /** the picture shown at `at`, waiting (on the GL thread) until Leo has drawn that far */
        static Object[] at(double at, int[] from, int layer) {
            synchronized (list) {
                long give = System.currentTimeMillis() + 30000; // Leo stuck: go on without texts rather than hang
                while (at >= until && System.currentTimeMillis() < give) {
                    try { list.wait(50); } catch (InterruptedException e) { return null; }
                }
                // times only grow within a piece: start looking where the last one was
                int i = Math.min(from[0], list.size());
                if (i > 0 && (double) list.get(i - 1)[1] > at + 1e-6) i = 0; // went back in time (restart): look from the start
                for (; i < list.size(); i++) {
                    Object[] o = list.get(i);
                    if ((double) o[1] > at) break;
                    if ((int) o[8] == layer && at < (double) o[2]) { from[0] = i; return o; }
                }
                from[0] = i;
                return null;
            }
        }
    }

    static float clamp1(double v) { return (float) Math.max(-1, Math.min(1, v)); }

    /** Leo's overlay pictures over one piece of the output starting at `from`: picked by the frame's time, decoded when needed. */
    static TextureOverlay timedOverlay(final double from, final int W, final int H, final int layer) {
        return timedOverlay(from, W, H, layer, null);
    }

    /** …showing nothing while `mute` ([from, to) output seconds) says a picture-in-picture layer in front draws them. */
    static TextureOverlay timedOverlay(final double from, final int W, final int H, final int layer, final List<double[]> mute) {
        final Bitmap none = Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888);
        final int[] idx = { 0 };
        return new BitmapOverlay() {
            long base = Long.MIN_VALUE;
            String cur;
            Bitmap bmp = none;
            Object[] shown;
            OverlaySettings place = new StaticOverlaySettings.Builder().build();
            @Override
            public Bitmap getBitmap(long t) {
                if (base == Long.MIN_VALUE || t < base) base = t;
                double at = from + (t - base) / 1e6 + 1e-4;
                boolean muted = false;
                if (mute != null) for (double[] m : mute) if (at >= m[0] && at < m[1]) muted = true;
                Object[] e = muted ? null : Ov.at(at, idx, layer);
                if (e == null) { shown = null; place = new StaticOverlaySettings.Builder().build(); return none; }
                // one file per picture, or all of them in one file (off / len: where this one is)
                String f = e[0] + "#" + e[5];
                if (!f.equals(cur)) {
                    Bitmap b = null;
                    // straight alpha: Media3's overlay shader multiplies by alpha itself (premultiplied pictures had
                    // half-transparent pixels — text edges, shadows, effect decorations — come out too dark)
                    BitmapFactory.Options straight = new BitmapFactory.Options();
                    straight.inPremultiplied = false;
                    if ((long) e[5] < 0) b = BitmapFactory.decodeFile((String) e[0], straight);
                    else try (java.io.RandomAccessFile r = new java.io.RandomAccessFile((String) e[0], "r")) {
                        byte[] buf = new byte[(int) e[6]];
                        r.seek((long) e[5]);
                        r.readFully(buf);
                        b = BitmapFactory.decodeByteArray(buf, 0, buf.length, straight);
                    } catch (java.io.IOException x) {
                        Log.w(TAG, "overlay read " + x);
                    }
                    if (b != null) { bmp = b; cur = f; }
                }
                double[] k = (double[]) e[7];
                if (k != null) {
                    // whole-text animation: the picture's pivot (the text's centre) moved, scaled, turned and faded
                    double x = (double) e[3], y = (double) e[4];
                    int n = (k.length - 3) / 6;
                    int fi = Math.max(0, Math.min(n - 1, (int) Math.floor((at - (double) e[1]) * k[2] + 1e-3)));
                    int b = 3 + fi * 6;
                    place = new StaticOverlaySettings.Builder()
                        .setAlphaScale((float) Math.max(0, Math.min(1, k[b])))
                        .setScale((float) Math.max(1e-3, k[b + 1]), (float) Math.max(1e-3, k[b + 2]))
                        .setRotationDegrees((float) -k[b + 3])
                        .setOverlayFrameAnchor(clamp1(2 * (k[0] - x) / bmp.getWidth() - 1), clamp1(1 - 2 * (k[1] - y) / bmp.getHeight()))
                        .setBackgroundFrameAnchor((float) (2 * (k[0] + k[b + 4]) / W - 1), (float) (1 - 2 * (k[1] + k[b + 5]) / H))
                        .build();
                    shown = e;
                } else if (e != shown) {
                    shown = e;
                    // the picture keeps its pixel size; its top-left corner goes to (x, y) of the output frame
                    place = new StaticOverlaySettings.Builder()
                        .setOverlayFrameAnchor(-1f, 1f)
                        .setBackgroundFrameAnchor((float) (2 * (double) e[3] / W - 1), (float) (1 - 2 * (double) e[4] / H))
                        .build();
                }
                return bmp;
            }
            @Override
            public OverlaySettings getOverlaySettings(long t) {
                return place;
            }
        };
    }

    /**
     * Animated piece: Leo's samples, keyN values every 1/fps s of the piece's output — [x, y, scale, rotation] or
     * [x, y, scale, rotation, sx, sy, alpha, flash] — read by the frame's time since the piece's first frame
     * (timestamps the effects see may not start at 0) and interpolated linearly.
     */
    static final class Samples {
        final double[] k;
        final int stride, n;
        final double fps, off;
        long base = Long.MIN_VALUE;

        Samples(JSONArray keys, int stride, double fps, double off) throws Exception {
            k = new double[keys.length()];
            for (int i = 0; i < k.length; i++) k[i] = keys.getDouble(i);
            this.stride = stride;
            this.n = k.length / stride;
            this.fps = fps;
            this.off = off;
        }

        synchronized double[] at(long t) {
            if (base == Long.MIN_VALUE || t < base) base = t;
            double f = Math.max(0, ((t - base) / 1e6 + off) * fps); // off: where this part of a cut piece starts
            int i = Math.min(n - 2, (int) Math.floor(f));
            double a = Math.min(1, f - i);
            double[] v = new double[stride];
            for (int j = 0; j < stride; j++) v[j] = k[i * stride + j] + (k[(i + 1) * stride + j] - k[i * stride + j]) * a;
            return v;
        }
    }

    /** Chroma key + shape mask (+ the piece's colour cube) in one pass: see MaskKeyEffect and `maskKey` in nativeExport.ts. */
    static MaskKeyEffect maskKeyEffect(JSONObject s, JSONObject key, JSONObject mask, int[][][] cube, JSONObject crop) throws Exception {
        float l = 0, t = 0, w = 1, h = 1;
        if (crop != null) {
            l = (float) crop.optDouble("l"); t = (float) crop.optDouble("t");
            w = 1 - l - (float) crop.optDouble("r"); h = 1 - t - (float) crop.optDouble("b");
        }
        float[] col = null;
        if (key != null) {
            JSONArray c = key.getJSONArray("col");
            col = new float[] { (float) c.getDouble(0), (float) c.getDouble(1), (float) c.getDouble(2) };
        }
        double[] v = new double[MaskKeyEffect.N];
        JSONArray mk = s.optJSONArray("mk");
        if (mk != null && mk.length() >= 2 * MaskKeyEffect.N) {
            v = new double[mk.length()];
            for (int i = 0; i < v.length; i++) v[i] = mk.getDouble(i);
        } else {
            JSONArray mv = mask != null ? mask.getJSONArray("v") : null;
            for (int i = 0; i < 7; i++) v[i] = mv != null ? mv.getDouble(i) : 0;
            v[7] = key != null ? key.getDouble("sim") : 0;
            v[8] = key != null ? key.getDouble("soft") : 0;
        }
        float[] size = { 1, 1 };
        if (mask != null) size = new float[] { (float) mask.getJSONArray("size").getDouble(0), (float) mask.getJSONArray("size").getDouble(1) };
        return new MaskKeyEffect(cube, new float[] { l, t, w, h }, s.optBoolean("flipX"), s.optBoolean("flipY"), col,
            key != null ? (float) key.optDouble("expo", 0) : 0, mask != null ? mask.getInt("type") : 0, mask != null && mask.optBoolean("inv"),
            size, v, s.optDouble("mkFps", 30), s.optDouble("off", 0));
    }

    static MatrixTransformation animatedTransform(final int w, final int h, final Samples k) {
        return t -> {
            double[] v = k.at(t);
            Matrix m = leoTransform(w, h, v[0], v[1], Math.max(1e-4, v[2]), v[3]);
            // squeeze / flip-in / jelly…: the picture's own width / height, before it's turned (render.ts ctx.scale)
            if (k.stride >= 8 && (v[4] != 1 || v[5] != 1)) m.preScale((float) Math.max(1e-4, Math.abs(v[4])) * (v[4] < 0 ? -1 : 1), (float) Math.max(1e-4, Math.abs(v[5])) * (v[5] < 0 ? -1 : 1));
            return m;
        };
    }

    /**
     * Fades and «Destello» of animated pieces: the picture times alpha over Leo's black background (the encoder has no
     * alpha), then white at `flash` on top — c · alpha · (1 − flash) + flash. Media3 merges this with the matrices into
     * one pass, and only the picture's own quad is coloured (the rest stays black, like Leo's flash over the picture).
     */
    static RgbMatrix animatedColour(final Samples k) {
        return (t, hdr) -> {
            double[] v = k.at(t);
            float g = (float) (Math.max(0, Math.min(1, v[6])) * (1 - v[7])), f = (float) Math.max(0, Math.min(1, v[7]));
            // column-major 4×4 applied to (r, g, b, 1): last column = the white added
            return new float[] { g, 0, 0, 0, 0, g, 0, 0, 0, 0, g, 0, f, f, f, 1 };
        };
    }

    /**
     * Speed knobs, read from the system property debug.leo.tune ("rate=1,portrait=0,frames=0,prio=0") so they can be
     * compared on the phone with `adb shell setprop debug.leo.tune …` without rebuilding. Defaults = the fastest found.
     */
    private static String tune(String key, String def) {
        try {
            String all = (String) Class.forName("android.os.SystemProperties").getMethod("get", String.class).invoke(null, "debug.leo.tune");
            if (all != null) for (String kv : all.split(",")) {
                String[] p = kv.split("=");
                if (p.length == 2 && p[0].trim().equals(key)) return p[1].trim();
            }
        } catch (Throwable ignored) {}
        return def;
    }

    private static long ms(long t0) {
        return (System.nanoTime() - t0) / 1_000_000;
    }

    /** Logs the format of each source video (codec, size, fps, rotation), off the main thread. */
    private void logSources(final List<String> uris) {
        new Thread(() -> {
            for (String u : uris) {
                MediaExtractor ex = new MediaExtractor();
                try {
                    ex.setDataSource(getContext(), Uri.parse(u), null);
                    for (int i = 0; i < ex.getTrackCount(); i++) {
                        MediaFormat f = ex.getTrackFormat(i);
                        String mime = f.getString(MediaFormat.KEY_MIME);
                        if (mime == null || !mime.startsWith("video/")) continue;
                        Log.i(TAG, "source " + mime + " " + f.getInteger(MediaFormat.KEY_WIDTH) + "x" + f.getInteger(MediaFormat.KEY_HEIGHT)
                            + " fps " + (f.containsKey(MediaFormat.KEY_FRAME_RATE) ? f.getNumber(MediaFormat.KEY_FRAME_RATE) : "?")
                            + " rot " + (f.containsKey(MediaFormat.KEY_ROTATION) ? f.getInteger(MediaFormat.KEY_ROTATION) : 0)
                            + " bitrate " + (f.containsKey(MediaFormat.KEY_BIT_RATE) ? f.getInteger(MediaFormat.KEY_BIT_RATE) : -1)
                            + " " + u.substring(Math.max(0, u.length() - 40)));
                    }
                } catch (Throwable e) {
                    Log.w(TAG, "source format unknown: " + e);
                } finally {
                    ex.release();
                }
            }
        }).start();
    }

    /**
     * Moves the finished video to Documentos/Leo (as saveFile in src/lib/platform.ts does), natively: no round trip
     * of the whole file through the WebView as base64. Falls back to the app's own files (exports/) like saveFile.
     */
    /** Where a finished video goes: Documentos/Leo/name, or the app's own exports/ when Documents can't be written. */
    private Object[] destFor(String name) {
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "Leo");
        File dest = new File(dir, name);
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no Documents");
            new FileOutputStream(dest).close();
            return new Object[] { dest, "Documentos/Leo" };
        } catch (Throwable e) {
            Log.w(TAG, "Documents not writable, keeping it in the app: " + e);
            File d2 = new File(getContext().getFilesDir(), "exports");
            d2.mkdirs();
            return new Object[] { new File(d2, name), "la app (usa Compartir para guardarlo)" };
        }
    }

    interface Writer {
        void write(File dest) throws Exception;
    }

    private JSObject saveVideo(String name, Writer w) throws Exception {
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "Leo");
        String where = "Documentos/Leo";
        File dest = new File(dir, name);
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no Documents");
            w.write(dest);
        } catch (Throwable e) {
            Log.w(TAG, "Documents not writable, keeping it in the app: " + e);
            dest.delete();
            dir = new File(getContext().getFilesDir(), "exports");
            dir.mkdirs();
            dest = new File(dir, name);
            w.write(dest);
            where = "la app (usa Compartir para guardarlo)";
        }
        JSObject r = new JSObject();
        r.put("path", dest.getAbsolutePath());
        r.put("uri", Uri.fromFile(dest).toString());
        r.put("where", where);
        r.put("size", dest.length());
        return r;
    }

    private static void copy(File from, File to) throws Exception {
        try (InputStream in = new FileInputStream(from); OutputStream out = new FileOutputStream(to)) {
            byte[] buf = new byte[1 << 20];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        }
    }

    /** Wraps a piece's transform to log (once) when its first frame reaches the GPU. */
    private static MatrixTransformation logged(final MatrixTransformation inner, final int i, final long t0) {
        final boolean[] seen = { false };
        return t -> {
            if (!seen[0]) {
                seen[0] = true;
                Log.i(TAG, "piece " + i + " first frame at " + ms(t0) + " ms");
            }
            return inner.getMatrix(t);
        };
    }

    /** {segments:[{uri, startMs, endMs, speed, muted}], width, height, bitrate, name?, jsT?} → {path, ms, uri?, where?, size?} */
    /** Leo finished (or failed) mixing the sound it is writing while the video exports. */
    @PluginMethod
    public void audioReady(PluginCall call) {
        NativeAudio.wavOk = call.getBoolean("ok", true);
        NativeAudio.wavReady.countDown();
        call.resolve();
    }

    /** More of Leo's overlay pictures: {items:[{file, off, len, t0, t1, x, y}], until, done} */
    @PluginMethod
    public void overlaysMore(PluginCall call) {
        try {
            if (call.getBoolean("done", false)) Ov.finish();
            else Ov.add(call.getArray("items", new JSArray()), call.getDouble("until", 0.0));
            call.resolve();
        } catch (Exception e) {
            Ov.finish();
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void export(final PluginCall call) {
        main.post(() -> {
            try {
                run(call);
            } catch (Throwable e) {
                Log.e(TAG, "export failed to start", e);
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /**
     * Media3's GL thread as a Looper thread. Media3 creates the decoder's SurfaceTexture on its GL thread without a
     * Handler, so with its default (plain) executor every "frame available" callback goes through the app's MAIN
     * thread — in Leo that is the WebView's UI thread, busy drawing the export page — once per decoded frame.
     * Giving it a thread with a Looper keeps those callbacks on the GL thread itself.
     */
    static final class LooperExecutor extends AbstractExecutorService {
        private final HandlerThread thread;
        private final Handler handler;
        private volatile boolean shut = false;

        LooperExecutor(String name) {
            thread = new HandlerThread(name, Process.THREAD_PRIORITY_DISPLAY);
            thread.start();
            handler = new Handler(thread.getLooper());
        }

        @Override
        public void execute(Runnable r) {
            if (!shut) handler.post(r);
        }

        @Override
        public void shutdown() {
            shut = true;
            thread.quitSafely();
        }

        @Override
        public List<Runnable> shutdownNow() {
            shutdown();
            return new ArrayList<>();
        }

        @Override
        public boolean isShutdown() {
            return shut;
        }

        @Override
        public boolean isTerminated() {
            return shut && !thread.isAlive();
        }

        @Override
        public boolean awaitTermination(long t, TimeUnit u) throws InterruptedException {
            thread.join(u.toMillis(t));
            return !thread.isAlive();
        }
    }

    /** A job: one export split into parts that run at the same time (see run()). */
    private static final class Job {
        final List<Transformer> parts = new ArrayList<>();
        final List<LooperExecutor> gl = new ArrayList<>();
        /** what a cancel must clean up */
        PluginCall call;
        Runnable cleanup;

        void releaseThreads() {
            for (LooperExecutor e : gl) new Handler(Looper.getMainLooper()).postDelayed(e::shutdown, 3000);
        }
        boolean finished = false;
        /** parts that finished (they start a few at a time) */
        volatile boolean[] partDone = new boolean[0];
    }

    private Job job = null;

    private void run(final PluginCall call) throws Exception {
        final long t0 = System.nanoTime();
        long jsT = call.getLong("jsT", 0L);
        final int par = Integer.parseInt(tune("par", "2"));
        final boolean drop = tune("drop", "0").equals("1");
        Log.i(TAG, "start (" + (jsT > 0 ? (System.currentTimeMillis() - jsT) + " ms after the JS call" : "?") + ") tune rate=" + tune("rate", "1") + " portrait=" + tune("portrait", "0") + " prio=" + tune("prio", "0") + " par=" + par + " drop=" + drop + " hevc=" + tune("hevc", "0") + " loop=" + tune("loop", "1"));
        final String name = call.getString("name");
        JSArray segs = call.getArray("segments");
        final int width = call.getInt("width", 1080);
        final int height = call.getInt("height", 1920);
        final int bitrate = tune("br", "0").equals("0") ? call.getInt("bitrate", 12_000_000) : (int) (Double.parseDouble(tune("br", "0")) * 1e6); // br = Mbps, for tests
        final double outFps = call.getDouble("fps", 30.0);
        final List<EditedMediaItem> items = new ArrayList<>();
        final List<Double> cost = new ArrayList<>(); // rough seconds of work per piece (decoder start + frames)
        final List<Long> durUs = new ArrayList<>(); // each piece's length in the output
        boolean anyAudio = false;
        Map<String, Double> srcFps = new HashMap<>();
        Map<String, MediaExtractor> extractors = new HashMap<>();
        // the whole timeline's sound, mixed by Leo (volume, fades, music, voice effects…): replaces the clips' own audio
        final String audioPath = call.getString("audio");
        if (audioPath != null) {
            NativeAudio.wavOk = true;
            NativeAudio.wavReady = new java.util.concurrent.CountDownLatch(call.getBoolean("audioPending", false) ? 1 : 0);
        }
        final List<SingleColorLut> luts = new ArrayList<>();
        final List<int[][][]> cubes = new ArrayList<>();
        JSArray lutArr = call.getArray("luts", new JSArray());
        for (int i = 0; i < lutArr.length(); i++) {
            cubes.add(cube(lutArr.getJSONObject(i)));
            luts.add(SingleColorLut.createFromCube(cubes.get(i)));
        }
        // Leo's whole colour pass as a shader (effects, vignette, sharpen, grain…): see NativeShader
        final JSArray shaders = call.getArray("shaders", new JSArray());
        // texts / stickers drawn by Leo: transparent full-frame images, each shown between two timeline times
        // texts / stickers drawn by Leo: pictures cropped to what they cover, each with its place and time. They come
        // while the video exports (overlaysMore, in time order): ovSpans says only where something will be shown
        final List<Object[]> overlays = new ArrayList<>();
        JSArray spanArr = call.getArray("ovSpans", new JSArray());
        for (int i = 0; i < spanArr.length(); i++) {
            JSONArray sp = spanArr.getJSONArray(i);
            overlays.add(new Object[] { "", sp.getDouble(0), sp.getDouble(1) });
        }
        Ov.start(getContext().getCacheDir(), !overlays.isEmpty());
        final int ovLayers = Math.max(1, call.getInt("ovLayers", 1));
        final JSONObject bgJson = call.getObject("bg"); // project background, see NativeBackground
        // layers ovLayers… : stretches with a blended sticker (multiply, screen…), one layer per group, see BlendOverlay
        final int ovBlend = Math.max(0, call.getInt("ovBlend", 0));
        // pieces cut into `par` parts of about the same work (see plan())
        final List<JSONObject> subs = new ArrayList<>();
        final List<int[]> groups = plan(segs, Math.max(1, par), extractors, subs);
        // transitions (NativeTransition): their two sides are pieces too ("side": built like the others, exported
        // together in a part of their own)
        JSArray trArr = call.getArray("transitions", new JSArray());
        final int nTr = trArr.length();
        final int[][] trItems = new int[nTr][]; // pieces: outgoing, incoming, incoming's first frame held (or -1)
        final double[] trAt = new double[nTr], trDur = new double[nTr];
        final String[] trGlsl = new String[nTr];
        for (int t = 0; t < nTr; t++) {
            JSONObject o = trArr.getJSONObject(t);
            trAt[t] = o.getDouble("at");
            trDur[t] = o.getDouble("dur");
            trGlsl[t] = o.getString("glsl");
            JSONObject a = o.getJSONObject("a"), b = o.getJSONObject("b"), hold = o.optJSONObject("hold");
            a.put("side", true);
            b.put("side", true);
            trItems[t] = new int[] { subs.size(), subs.size() + 1, -1 };
            subs.add(a);
            subs.add(b);
            if (hold != null) {
                hold.put("side", true);
                trItems[t][2] = subs.size();
                subs.add(hold);
            }
        }
        // parts in output order: runs of pieces ({from, to}), each transition ({-1, t}) between the pieces around it
        final List<int[]> parts = new ArrayList<>();
        int nextTr = 0;
        for (int[] r : groups) {
            int from = r[0];
            for (int i = r[0]; i < r[1]; i++) {
                double st = subs.get(i).optDouble("at", 0) + subs.get(i).optDouble("off", 0);
                while (nextTr < nTr && trAt[nextTr] < st - 0.003) {
                    if (i > from) parts.add(new int[] { from, i });
                    from = i;
                    parts.add(new int[] { -1, nextTr++ });
                }
            }
            parts.add(new int[] { from, r[1] });
        }
        while (nextTr < nTr) parts.add(new int[] { -1, nextTr++ });
        // overlay video tracks (picture-in-picture): their pieces cut at the parts' edges, exported as extra sequences
        final double[] partAt = new double[parts.size() + 1];
        for (int g = 0; g < parts.size(); g++) {
            int[] r = parts.get(g);
            partAt[g + 1] = partAt[g];
            if (r[0] < 0) partAt[g + 1] += trDur[r[1]];
            else for (int i = r[0]; i < r[1]; i++) partAt[g + 1] += (subs.get(i).getLong("endMs") - subs.get(i).getLong("startMs")) / 1000.0 / subs.get(i).optDouble("speed", 1);
        }
        final List<JSONObject> ovSubs = overlayPieces(call.getArray("layers", new JSArray()), partAt);
        final List<JSONObject> all = new ArrayList<>(subs);
        all.addAll(ovSubs);
        final List<EditedMediaItem> ovItems = new ArrayList<>();
        final double[] ovCost = new double[parts.size()];
        double outAt = 0; // this piece's start in the output (s)
        for (int i = 0; i < all.size(); i++) {
            JSONObject s = all.get(i);
            final boolean isOv = i >= subs.size();
            if (s.has("at")) outAt = s.getDouble("at") + s.optDouble("off", 0);
            final boolean side = s.optBoolean("side");
            String uri = s.getString("uri");
            final boolean empty = uri.isEmpty(); // nothing on the main track (the project goes on with texts / overlay videos)
            if (!empty && !srcFps.containsKey(uri)) srcFps.put(uri, sourceFps(uri));
            long startMs = s.getLong("startMs"), endMs = s.getLong("endMs");
            MediaItem mi = new MediaItem.Builder()
                .setUri(Uri.parse(uri))
                .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(startMs).setEndPositionMs(endMs).build())
                .build();
            boolean muted = s.optBoolean("muted", false) || audioPath != null || isOv;
            anyAudio |= !muted;
            EditedMediaItem.Builder eb = empty ? clear(Math.max(1000, (endMs - startMs) * 1000), outFps) : new EditedMediaItem.Builder(mi).setRemoveAudio(muted);
            double speed = s.optDouble("speed", 1);
            boolean fast = Math.abs(speed - 1) > 1e-6;
            ImmutableList.Builder<Effect> video = ImmutableList.builder();
            // a sped-up 30 fps clip would hand the encoder 30 × speed frames a second: keep only what the output needs
            double fps = empty ? outFps : srcFps.get(uri);
            if (fast) video.add(new SpeedChangeEffect((float) speed));
            if (drop && fps > 0 && fps * speed > outFps * 1.02) video.add(FrameDropEffect.createDefaultFrameDropEffect((float) outFps));
            JSONArray keys = s.optJSONArray("keys");
            int keyN = s.optInt("keyN", 4);
            Samples smp = keys != null && keys.length() >= 2 * keyN ? new Samples(keys, keyN, s.optDouble("keyFps", 30), s.optDouble("off", 0)) : null;
            final boolean fades = smp != null && keyN >= 8;
            final double op = fades ? 1 : s.optDouble("opacity", 1); // animated: the samples already have it
            JSONObject keyJ = s.optJSONObject("key"), maskJ = s.optJSONObject("mask");
            final boolean maskKey = keyJ != null || maskJ != null;
            // (an overlay video keeps its transparency: the compositor blends it over what is behind)
            final NativeBackground bgFx = isOv ? null : NativeBackground.of(bgJson, width, height, s.optBoolean("bgBlur"), op, maskKey);
            if (bgFx != null && bgFx.capture() != null) video.add(bgFx.capture());
            // Leo's transform: the picture fitted in the canvas, then scaled, turned and moved (src/lib/render.ts drawMedia)
            JSONObject crop = s.optJSONObject("crop");
            int sh = s.optInt("shader", -1);
            JSONObject light = s.optJSONObject("light"); // «Iluminación», before the colour pass like render.ts
            if (sh >= 0 || light != null) {
                // like the preview: run on the whole source picture (before the crop) at the size it's shown, never above
                // the source (so 4K footage is processed at about export size)
                int[] wh = displaySize(extractors, uri);
                if (wh != null) {
                    double cw = wh[0], ch = wh[1];
                    if (crop != null) {
                        cw *= 1 - crop.optDouble("l") - crop.optDouble("r");
                        ch *= 1 - crop.optDouble("t") - crop.optDouble("b");
                    }
                    double k = Math.min(1, Math.min(width / cw, height / ch) * Math.max(0.05, s.optDouble("scale", 1)));
                    if (k < 0.98) video.add(Presentation.createForWidthAndHeight(Math.max(2, (int) Math.round(wh[0] * k) & ~1), Math.max(2, (int) Math.round(wh[1] * k) & ~1), Presentation.LAYOUT_SCALE_TO_FIT));
                }
                if (light != null) video.add(new NativeShader(light, 0, s.optDouble("off", 0)));
                if (sh >= 0) video.add(new NativeShader(shaders.getJSONObject(sh), s.optDouble("fxT0", 0) + s.optDouble("off", 0), 0));
            }
            if (crop != null) video.add(new Crop((float) (-1 + 2 * crop.optDouble("l")), (float) (1 - 2 * crop.optDouble("r")), (float) (-1 + 2 * crop.optDouble("b")), (float) (1 - 2 * crop.optDouble("t"))));
            final boolean fx = s.optBoolean("flipX"), fy = s.optBoolean("flipY");
            if (fx || fy) video.add((MatrixTransformation) t -> { Matrix m = new Matrix(); m.postScale(fx ? -1 : 1, fy ? -1 : 1); return m; });
            int lut = s.optInt("lut", -1);
            if (maskKey || (lut >= 0 && tune("lut", "1").equals("1"))) {
                // the LUT is a full pass of its own: run it on the picture already scaled down to the export size
                // (before, crop / flip rendered a 4K frame just for it); no black bars there, so they stay black
                int[] wh = displaySize(extractors, uri);
                if (wh != null && tune("lutsmall", "1").equals("1")) {
                    double pw0 = wh[0], ph0 = wh[1];
                    if (crop != null) {
                        pw0 *= 1 - crop.optDouble("l") - crop.optDouble("r");
                        ph0 *= 1 - crop.optDouble("t") - crop.optDouble("b");
                    }
                    double a = pw0 / ph0;
                    int pw = a > (double) width / height ? width : (int) Math.round(height * a);
                    int ph = a > (double) width / height ? (int) Math.round(width / a) : height;
                    video.add(Presentation.createForWidthAndHeight(Math.max(2, pw & ~1), Math.max(2, ph & ~1), Presentation.LAYOUT_SCALE_TO_FIT));
                }
                if (maskKey) video.add(maskKeyEffect(s, keyJ, maskJ, lut >= 0 ? cubes.get(lut) : null, crop));
                else video.add(luts.get(lut));
            }
            video.add(Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT));
            // (consecutive matrix effects are merged into one GPU pass by Media3, so the logging wrapper is free)
            if (smp != null) video.add(logged(animatedTransform(width, height, smp), i, t0));
            else {
                final Matrix m = leoTransform(width, height, s.optDouble("x", 0), s.optDouble("y", 0), s.optDouble("scale", 1), s.optDouble("rotation", 0));
                video.add(logged(t -> m, i, t0));
            }
            // over plain black a fade is just a darker picture (free: merged with the matrix pass); over anything else, real alpha
            if (fades) video.add(isOv || bgFx != null ? new AlphaFade(smp) : animatedColour(smp));
            double blur = s.optDouble("blur", 0);
            // «Desenfocar»: the canvas blur(px) of the preview, in output pixels (px given for 1920 wide)
            if (blur > 0) video.add(new GaussianBlur((float) (blur * width / 1920)));
            // background (colour / gradient / blurred) where the picture leaves alpha 0, and opacity as real transparency
            if (bgFx != null) video.add(bgFx.composite());
            double segDur = (endMs - startMs) / 1000.0 / speed;
            if (isOv) {
                // a picture-in-picture piece; the texts / stickers of the moments when it is the front-most layer shown
                // are drawn on it (in a transition part they are drawn at the end, over everything)
                final int g = s.optInt("ovG");
                if (op < 0.999) video.add(new AlphaScale((float) op));
                double at0 = partAt[g] + s.optDouble("ovT0");
                if (parts.get(g)[0] >= 0 && touches(overlays, at0, at0 + segDur) && tune("ov", "1").equals("1")) {
                    ImmutableList.Builder<TextureOverlay> layers = ImmutableList.builder();
                    List<double[]> front = ovSpans(ovSubs, partAt, s.optInt("ovL"));
                    for (int l = 0; l < ovLayers; l++) layers.add(timedOverlay(at0, width, height, l, front));
                    video.add(new OverlayEffect(layers.build()));
                }
                eb.setEffects(new Effects(ImmutableList.of(), video.build()));
                ovItems.add(eb.build());
                ovCost[g] += 0.3 + (endMs - keyBefore(extractors, uri, startMs)) / 1000.0 * 0.33;
                continue;
            }
            // (a full extra GPU pass per frame, ~1–1.5 s of this 22 s project on the S22: only on pieces that show one)
            if (!side && touches(overlays, outAt, outAt + segDur) && tune("ov", "1").equals("1")) {
                // layer 1: the jumping word of word-by-word captions, over the rest of the caption
                ImmutableList.Builder<TextureOverlay> layers = ImmutableList.builder();
                // (while a picture-in-picture layer shows, that layer draws them: they must be in front of it)
                List<double[]> pip = ovSpans(ovSubs, partAt, Integer.MAX_VALUE);
                for (int l = 0; l < ovLayers; l++) layers.add(timedOverlay(outAt, width, height, l, pip.isEmpty() ? null : pip));
                video.add(new OverlayEffect(layers.build()));
                for (int l = 0; l < ovBlend; l++) video.add(new BlendOverlay(outAt, ovLayers + l));
            }
            outAt += segDur;
            eb.setEffects(new Effects(fast ? ImmutableList.of(new SpeedChangingAudioProcessor(constantSpeed((float) speed))) : ImmutableList.of(), video.build()));
            items.add(eb.build());
            // the decoder starts at the key frame before the piece, so that's the work to balance (Leo's footage:
            // key frames ~1 s apart at 118 Mbps, ~20 % extra frames)
            double secs = (endMs - keyBefore(extractors, uri, startMs)) / 1000.0;
            cost.add(0.3 + secs * 0.33);
            durUs.add(Math.round((endMs - startMs) * 1000 / speed));
        }
        for (MediaExtractor ex : extractors.values()) ex.release();
        StringBuilder ps = new StringBuilder();
        for (int[] r : groups) ps.append(" [").append(r[0]).append('-').append(r[1] - 1).append(']');
        Log.i(TAG, "pieces ready at " + ms(t0) + " ms, " + subs.size() + " pieces from " + segs.length() + ", parts" + ps + ", cost " + cost);
        logSources(new ArrayList<>(srcFps.keySet()));

        // Media3 runs a sequence one piece after another, and each piece pays a decoder start + a seek to its key frame
        // (~0.5–1 s with big camera files). So the pieces are split into `par` runs of neighbours exported at the same
        // time, then joined without re-encoding (they share the same encoder settings).
        final Job j = new Job();
        job = j;
        final int nParts = parts.size();
        final File[] partFiles = new File[nParts];
        final double[] partCost = new double[nParts];
        final long[] partDur = new long[nParts];
        final int[] left = { nParts };
        final long stamp = System.currentTimeMillis();
        double total = 0;
        for (int g = 0; g < nParts; g++) {
            int[] r = parts.get(g);
            if (r[0] < 0) {
                // two decoders + the compositor for a short window
                partCost[g] = 0.6 + trDur[r[1]] * 2 * 0.33;
                partDur[g] = Math.round(trDur[r[1]] * 1000) * 1000;
            } else for (int i = r[0]; i < r[1]; i++) {
                partCost[g] += cost.get(i);
                partDur[g] += durUs.get(i);
            }
            partCost[g] += ovCost[g];
            total += partCost[g];
        }
        if (nTr > 0) Log.i(TAG, nTr + " transitions, " + nParts + " parts");
        final double totalCost = total;
        // parts written straight into the final file while they export (see NativeAssembler)
        NativeAssembler asm0 = null;
        Object[] dest0 = null;
        if (name != null && (nParts > 1 || audioPath != null) && tune("asm", "1").equals("1")) {
            dest0 = destFor(name);
            try {
                asm0 = new NativeAssembler(((File) dest0[0]).getAbsolutePath(), partDur, getContext().getCacheDir());
                if (audioPath != null) asm0.setAudio(new NativeAudio(new File(getContext().getCacheDir(), audioPath)));
            } catch (Throwable e) {
                Log.w(TAG, "assembler failed, joining at the end: " + e);
                if (audioPath != null) {
                    call.reject("native audio: " + e);
                    return;
                }
            }
        }
        final NativeAssembler asm = asm0;
        final Object[] dest = dest0;
        j.call = call;
        j.cleanup = () -> {
            for (File f : partFiles) if (f != null) f.delete();
            if (asm != null) {
                asm.abort();
                ((File) dest[0]).delete();
            }
        };
        // at most `run` parts at a time, the biggest first: as many encoders as before (par); without transitions
        // that's every part at once, as before. (run=3 made the emulator's software encoder fail to configure.)
        final int maxRun = Math.max(1, Integer.parseInt(tune("run", String.valueOf(par))));
        final Transformer[] started = new Transformer[nParts];
        final Runnable[] starters = new Runnable[nParts];
        final List<Integer> queue = new ArrayList<>();
        final Runnable startMore = () -> {
            synchronized (queue) {
                int running = 0;
                for (int g = 0; g < nParts; g++) if (started[g] != null && !j.partDone[g]) running++;
                while (running < maxRun && !queue.isEmpty() && !j.finished) {
                    starters[queue.remove(0)].run();
                    running++;
                }
            }
        };
        j.partDone = new boolean[nParts];
        final boolean anyAudioF = anyAudio;
        for (int g = 0; g < nParts; g++) {
            final int gi = g;
            int[] r = parts.get(g);
            Composition composition;
            if (r[0] < 0) {
                int t = r[1];
                int[] it = trItems[t];
                Log.i(TAG, "part " + g + ": transition " + t + " at " + trAt[t] + " s, " + trDur[t] + " s, pieces " + it[0] + " / " + it[1] + (it[2] >= 0 ? " (first frame held: " + it[2] + ")" : ""));
                EditedMediaItemSequence clock = new EditedMediaItemSequence.Builder(NativeTransition.clock(getContext(), Math.round(trDur[t] * 1000), outFps)).build();
                EditedMediaItemSequence from = new EditedMediaItemSequence.Builder(items.get(it[0])).build();
                EditedMediaItemSequence to = it[2] >= 0 ? new EditedMediaItemSequence.Builder(items.get(it[2]), items.get(it[1])).build() : new EditedMediaItemSequence.Builder(items.get(it[1])).build();
                ImmutableList.Builder<Effect> fx = ImmutableList.builder();
                final List<List<double[]>> shown = new ArrayList<>();
                List<EditedMediaItemSequence> seqs = new ArrayList<>(java.util.Arrays.asList(clock, from, to));
                seqs.addAll(overlaySequences(g, ovSubs, ovItems, trDur[t], outFps, shown));
                if (!shown.isEmpty()) Log.i(TAG, "part " + g + ": " + shown.size() + " overlay video layer(s)");
                fx.add(new NativeTransition.Mix(trGlsl[t], trDur[t], shown.size()));
                if (touches(overlays, trAt[t], trAt[t] + trDur[t]) && tune("ov", "1").equals("1")) {
                    ImmutableList.Builder<TextureOverlay> layers = ImmutableList.builder();
                    for (int l = 0; l < ovLayers; l++) layers.add(timedOverlay(trAt[t], width, height, l));
                    fx.add(new OverlayEffect(layers.build()));
                    for (int l = 0; l < ovBlend; l++) fx.add(new BlendOverlay(trAt[t], ovLayers + l));
                }
                composition = new Composition.Builder(seqs)
                    .setVideoCompositorSettings(NativeTransition.sideBySide(width, height, shown))
                    .setEffects(new Effects(ImmutableList.of(), fx.build()))
                    .build();
            } else {
                Log.i(TAG, "part " + g + ": pieces " + r[0] + "-" + (r[1] - 1));
                EditedMediaItemSequence seq = new EditedMediaItemSequence.Builder(items.subList(r[0], r[1]).toArray(new EditedMediaItem[0])).build();
                composition = layered(g, seq, ovSubs, ovItems, partAt, outFps);
                if (composition == null) composition = new Composition.Builder(seq).experimentalSetForceAudioTrack(anyAudioF && audioPath == null).build();
            }
            final File out = new File(getContext().getCacheDir(), "native-export-" + stamp + "-" + g + ".mp4");
            partFiles[g] = out;
            final Transformer t = buildTransformer(bitrate, j, asm == null ? null : asm.factory(g), new Transformer.Listener() {
                @Override
                public void onCompleted(Composition c, ExportResult res) {
                    Log.i(TAG, "part " + gi + " done at " + ms(t0) + " ms, " + res.videoFrameCount + " frames, encoder " + res.videoEncoderName);
                    j.partDone[gi] = true;
                    if (j.finished) return;
                    if (--left[0] > 0) {
                        startMore.run();
                        return;
                    }
                    j.finished = true;
                    j.releaseThreads();
                    if (job == j) job = null;
                    final long done = ms(t0);
                    new Thread(() -> {
                        File joined = null;
                        try {
                            JSObject res2;
                            if (asm != null) {
                                asm.await();
                                File f = (File) dest[0];
                                res2 = new JSObject();
                                res2.put("path", f.getAbsolutePath());
                                res2.put("uri", Uri.fromFile(f).toString());
                                res2.put("where", dest[1]);
                                res2.put("size", f.length());
                            } else if (name == null) {
                                // (no name: a file in the cache for the caller)
                                if (partFiles.length == 1) joined = partFiles[0];
                                else {
                                    joined = new File(getContext().getCacheDir(), "native-export-" + stamp + ".mp4");
                                    join(partFiles, partDur, joined);
                                }
                                res2 = new JSObject();
                                res2.put("path", joined.getAbsolutePath());
                            } else if (partFiles.length == 1) res2 = saveVideo(name, dest -> copy(partFiles[0], dest));
                            else res2 = saveVideo(name, dest -> join(partFiles, partDur, dest)); // joined straight into Documentos/Leo
                            if (partFiles.length > 1 || name != null) for (File f : partFiles) f.delete();
                            res2.put("ms", done);
                            Log.i(TAG, "DONE + saved at " + ms(t0) + " ms → " + res2.optString("path") + " " + res2.optLong("size"));
                            call.resolve(res2);
                        } catch (Throwable e) {
                            Log.e(TAG, "join / save failed", e);
                            for (File f : partFiles) f.delete();
                            if (asm != null) ((File) dest[0]).delete();
                            if (joined != null) joined.delete();
                            call.reject("No se pudo guardar: " + e.getMessage());
                        }
                    }).start();
                }

                @Override
                public void onError(Composition c, ExportResult res, ExportException e) {
                    Log.e(TAG, "part " + gi + " error", e);
                    if (j.finished) return;
                    j.finished = true;
                    if (job == j) job = null;
                    for (Transformer o : j.parts) o.cancel();
                    j.releaseThreads();
                    for (File f : partFiles) if (f != null) f.delete();
                    if (asm != null) {
                        asm.abort();
                        ((File) dest[0]).delete();
                    }
                    call.reject(e.getErrorCodeName() + ": " + e.getMessage());
                }
            });
            final Composition comp = composition;
            starters[g] = () -> {
                started[gi] = t;
                j.parts.add(t);
                t.start(comp, out.getAbsolutePath());
            };
            queue.add(g);
        }
        java.util.Collections.sort(queue, (x, y) -> Double.compare(partCost[y], partCost[x]));
        startMore.run();
        Log.i(TAG, "transformers started at " + ms(t0) + " ms");
        final ProgressHolder holder = new ProgressHolder();
        final boolean[] first = { false };
        main.postDelayed(
            new Runnable() {
                @Override
                public void run() {
                    if (j.finished) return;
                    double p = 0;
                    for (int g = 0; g < nParts; g++) {
                        if (started[g] == null) continue;
                        int st = started[g].getProgress(holder);
                        double pg = j.partDone[g] ? 1 : st == Transformer.PROGRESS_STATE_AVAILABLE ? holder.progress / 100.0 : 0;
                        p += pg * partCost[g] / totalCost;
                    }
                    if (!first[0] && p > 0) {
                        first[0] = true;
                        Log.i(TAG, "first progress " + Math.round(p * 100) + " % at " + ms(t0) + " ms");
                    }
                    JSObject o = new JSObject();
                    o.put("progress", p);
                    notifyListeners("progress", o);
                    main.postDelayed(this, 250);
                }
            },
            100
        );
    }

    private Transformer buildTransformer(int bitrate, Job j, androidx.media3.muxer.Muxer.Factory muxer, Transformer.Listener listener) {
        // Media3 leaves the decoders at their default (real-time) clock; ask for full speed like the encoder already does
        DefaultDecoderFactory decoders = new DefaultDecoderFactory.Builder(getContext()).setShouldConfigureOperatingRate(tune("rate", "1").equals("1")).build();
        VideoEncoderSettings.Builder enc = new VideoEncoderSettings.Builder().setBitrate(bitrate);
        if (tune("prio", "0").equals("1")) enc.setEncoderPerformanceParameters(Integer.MAX_VALUE, 0);
        Transformer.Builder b = new Transformer.Builder(getContext());
        if (muxer != null) b.setMuxerFactory(muxer);
        // a part may wait for Leo's text pictures (Ov.at gives up after 30 s on its own): no 25 s "stuck" abort
        b.setMaxDelayBetweenMuxerSamplesMs(90_000);
        if (tune("loop", "1").equals("1")) {
            LooperExecutor ex = new LooperExecutor("LeoNativeGL" + j.gl.size());
            j.gl.add(ex);
            b.setVideoFrameProcessorFactory(new DefaultVideoFrameProcessor.Factory.Builder().setExecutorService(ex).build());
        }
        return b
            .setAssetLoaderFactory(new DefaultAssetLoaderFactory(getContext(), decoders, Clock.DEFAULT, null))
            .setPortraitEncodingEnabled(tune("portrait", "0").equals("1"))
            .setVideoMimeType(tune("hevc", "0").equals("1") ? MimeTypes.VIDEO_H265 : MimeTypes.VIDEO_H264)
            .setAudioMimeType(MimeTypes.AUDIO_AAC)
            .setEncoderFactory(new DefaultEncoderFactory.Builder(getContext()).setRequestedVideoEncoderSettings(enc.build()).build())
            .addListener(listener)
            .build();
    }

    /**
     * Overlay video pieces (one list per Leo track, front-most first, each piece with t0 / t1 in output seconds) cut at
     * the parts' edges. Each copy gets ovL (layer), ovG (part), ovT0 / ovT1 (seconds from the part's start).
     */
    private static List<JSONObject> overlayPieces(JSArray layers, double[] partAt) throws Exception {
        List<JSONObject> out = new ArrayList<>();
        for (int L = 0; L < layers.length(); L++) {
            JSONArray layer = layers.getJSONArray(L);
            for (int k = 0; k < layer.length(); k++) {
                JSONObject s = layer.getJSONObject(k);
                double t0 = s.getDouble("t0"), t1 = s.getDouble("t1"), sp = s.optDouble("speed", 1);
                long st = s.getLong("startMs");
                for (int g = 0; g + 1 < partAt.length; g++) {
                    double a = Math.max(t0, partAt[g]), b = Math.min(t1, partAt[g + 1]);
                    if (b - a < 0.02) continue;
                    JSONObject p = sub(s, k, st + Math.round((a - t0) * sp * 1000), st + Math.round((b - t0) * sp * 1000), s.optDouble("off", 0) + a - t0);
                    p.put("ovL", L);
                    p.put("ovG", g);
                    p.put("ovT0", a - partAt[g]);
                    p.put("ovT1", b - partAt[g]);
                    out.add(p);
                }
            }
        }
        return out;
    }

    /**
     * Nothing shown on an overlay track for `secs`: a tiny transparent picture held at the output frame rate, hidden by
     * the compositor. (Media3's own addGap needs no file, but as the leading sequence it was the slow one.)
     */
    private void gap(EditedMediaItemSequence.Builder b, double secs, double fps) throws Exception {
        b.addItem(clear(Math.round(secs * 1e6), fps).build());
    }

    private EditedMediaItem.Builder clear(long us, double fps) throws Exception {
        File f = new File(getContext().getCacheDir(), "leo-clear.png");
        if (!f.exists()) {
            Bitmap bm = Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888);
            try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { bm.compress(Bitmap.CompressFormat.PNG, 100, o); }
        }
        MediaItem mi = new MediaItem.Builder().setUri(Uri.fromFile(f)).setImageDurationMs(Math.max(1, us / 1000)).build();
        return new EditedMediaItem.Builder(mi).setDurationUs(us).setFrameRate((int) Math.round(fps));
    }

    /** When the overlay layers in front of layer `below` show something: [from, to) in output seconds. */
    private static List<double[]> ovSpans(List<JSONObject> ov, double[] partAt, int below) {
        List<double[]> out = new ArrayList<>();
        for (JSONObject o : ov) {
            if (o.optInt("ovL") >= below) continue;
            double g0 = partAt[o.optInt("ovG")];
            out.add(new double[] { g0 + o.optDouble("ovT0"), g0 + o.optDouble("ovT1") });
        }
        return out;
    }

    /**
     * A part with overlay videos: one sequence per overlay track (gaps where it shows nothing) + the main track, mixed by
     * Media3's compositor, which draws the first sequence in front. Returns null when the part has none (the plain
     * single-sequence path is much cheaper). Texts / stickers are drawn by the front-most video shown at each moment (see
     * the pieces' OverlayEffect): on a leading picture or as the Composition's own effect, Media3 1.8 drew the main video
     * inside the overlay video's place.
     */
    private Composition layered(int g, EditedMediaItemSequence main, List<JSONObject> ovSubs, List<EditedMediaItem> ovItems, double[] partAt, double fps) throws Exception {
        final double len = partAt[g + 1] - partAt[g];
        final List<List<double[]>> shown = new ArrayList<>(); // when each overlay sequence shows something
        List<EditedMediaItemSequence> over = overlaySequences(g, ovSubs, ovItems, len, fps, shown);
        if (over.isEmpty()) return null;
        List<EditedMediaItemSequence> seqs = new ArrayList<>();
        // the first sequence leads the compositor (its frames set the output's), and one that switches between gaps and
        // videos made the export ~2× slower on the emulator: lead with an always-hidden transparent picture instead
        EditedMediaItemSequence.Builder d = new EditedMediaItemSequence.Builder(new ArrayList<>());
        gap(d, len, fps);
        seqs.add(d.experimentalSetForceVideoTrack(true).build());
        seqs.addAll(over);
        seqs.add(main);
        final OverlaySettings plain = new StaticOverlaySettings.Builder().build();
        final OverlaySettings hidden = new StaticOverlaySettings.Builder().setAlphaScale(0f).build();
        VideoCompositorSettings vcs = new VideoCompositorSettings() {
            @Override
            public androidx.media3.common.util.Size getOutputSize(List<androidx.media3.common.util.Size> sizes) {
                return sizes.get(sizes.size() - 1); // the main track's (Presentation made it the export size)
            }

            @Override
            public OverlaySettings getOverlaySettings(int input, long tUs) {
                if (input == 0) return hidden;
                if (input > shown.size()) return plain;
                double t = tUs / 1e6;
                for (double[] sp : shown.get(input - 1)) if (t >= sp[0] - 1e-4 && t < sp[1]) return plain;
                return hidden; // a gap
            }
        };
        Log.i(TAG, "part " + g + ": " + shown.size() + " overlay video layer(s)");
        return new Composition.Builder(seqs).setVideoCompositorSettings(vcs).build();
    }

    /** A part's overlay tracks (front-most first) as sequences with hidden gaps; `shown` gets each one's [t0, t1) in the part's seconds. */
    private List<EditedMediaItemSequence> overlaySequences(int g, List<JSONObject> ovSubs, List<EditedMediaItem> ovItems, double len, double fps, List<List<double[]>> shown) throws Exception {
        List<EditedMediaItemSequence> seqs = new ArrayList<>();
        int nL = 0;
        for (JSONObject o : ovSubs) if (o.optInt("ovG") == g) nL = Math.max(nL, o.optInt("ovL") + 1);
        for (int L = 0; L < nL; L++) {
            EditedMediaItemSequence.Builder b = null;
            List<double[]> spans = new ArrayList<>();
            double cur = 0;
            for (int i = 0; i < ovSubs.size(); i++) {
                JSONObject o = ovSubs.get(i);
                if (o.optInt("ovG") != g || o.optInt("ovL") != L) continue;
                double a = o.getDouble("ovT0"), e = o.getDouble("ovT1");
                if (b == null) b = new EditedMediaItemSequence.Builder(new ArrayList<>());
                if (a - cur > 0.001) gap(b, a - cur, fps);
                b.addItem(ovItems.get(i));
                spans.add(new double[] { a, e });
                cur = e;
            }
            if (b == null) continue;
            if (len - cur > 0.001) gap(b, len - cur, fps);
            seqs.add(b.experimentalSetForceVideoTrack(true).build());
            shown.add(spans);
        }
        return seqs;
    }

    /**
     * Cuts the timeline into k parts with about the same work (the parts export at the same time). Work of a piece =
     * a decoder start + the source seconds decoded from the key frame before it. A piece that straddles a part boundary
     * is cut at a key frame of its source, so the second half starts decoding right there: no extra frames. (13 Dec,
     * S22: whole pieces gave 480 vs 240 frames, 9.7 s vs 6.0 s.) Fills `out` with the pieces (copies of the segments
     * with their own startMs / endMs and `off`, the output seconds from the original piece's start); returns the parts
     * as [from, to) ranges of `out`.
     */
    private List<int[]> plan(JSArray segs, int k, Map<String, MediaExtractor> ex, List<JSONObject> out) throws Exception {
        final double START = 0.3, PER_MS = 0.33 / 1000;
        int n = segs.length();
        long[] kb = new long[n];
        double total = 0;
        for (int i = 0; i < n; i++) {
            JSONObject s = segs.getJSONObject(i);
            kb[i] = keyBefore(ex, s.getString("uri"), s.getLong("startMs"));
            total += START + (s.getLong("endMs") - kb[i]) * PER_MS;
        }
        List<int[]> groups = new ArrayList<>();
        int from = 0, g = 1;
        double acc = 0; // work before the current piece
        for (int i = 0; i < n; i++) {
            JSONObject s = segs.getJSONObject(i);
            String uri = s.getString("uri");
            long cur = s.getLong("startMs"), end = s.getLong("endMs"), key = kb[i];
            double speed = s.optDouble("speed", 1), off = 0;
            boolean closeAfter = false;
            while (g < k) {
                double b = total * g / k, c = START + (end - key) * PER_MS;
                if (b <= acc + 1e-9) { // boundary before this piece
                    if (out.size() > from) { groups.add(new int[] { from, out.size() }); from = out.size(); }
                    g++;
                    continue;
                }
                if (b >= acc + c) break; // not in this piece
                long sync = syncNear(ex, uri, key + Math.round(Math.max(0, b - acc - START) / PER_MS));
                if (sync - cur >= 700 && end - sync >= 700) {
                    out.add(sub(s, i, cur, sync, off));
                    off += (sync - cur) / 1000.0 / speed;
                    acc += START + (sync - key) * PER_MS;
                    groups.add(new int[] { from, out.size() });
                    from = out.size();
                    g++;
                    cur = key = sync;
                } else if (b - acc < acc + c - b) { // no key frame to cut at: the nearer edge of the piece
                    if (out.size() > from) { groups.add(new int[] { from, out.size() }); from = out.size(); }
                    g++;
                } else {
                    closeAfter = true;
                    break;
                }
            }
            out.add(sub(s, i, cur, end, off));
            acc += START + (end - key) * PER_MS;
            if (closeAfter) {
                groups.add(new int[] { from, out.size() });
                from = out.size();
                g++;
            }
        }
        if (from < out.size()) groups.add(new int[] { from, out.size() });
        return groups;
    }

    private static JSONObject sub(JSONObject s, int piece, long startMs, long endMs, double off) throws Exception {
        JSONObject t = new JSONObject(s.toString());
        t.put("startMs", startMs);
        t.put("endMs", endMs);
        t.put("off", off);
        t.put("piece", piece);
        return t;
    }

    /** The key frame of a source video nearest to `ms` (ms; `ms` itself if unknown). */
    private long syncNear(Map<String, MediaExtractor> open, String uri, long ms) {
        if (uri.isEmpty()) return ms;
        try {
            keyBefore(open, uri, ms); // opens the extractor on the video track
            MediaExtractor e = open.get(uri);
            e.seekTo(ms * 1000, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
            long t = e.getSampleTime();
            // rounded up: a cut a hair before the key frame would make the second half decode the whole GOP before it
            return t >= 0 ? (t + 999) / 1000 : ms;
        } catch (Throwable e) {
            return ms;
        }
    }

    /** A source video's picture size as shown (rotation applied), or null. */
    private int[] displaySize(Map<String, MediaExtractor> open, String uri) {
        try {
            keyBefore(open, uri, 0);
            MediaExtractor e = open.get(uri);
            for (int i = 0; i < e.getTrackCount(); i++) {
                MediaFormat f = e.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime == null || !mime.startsWith("video/")) continue;
                int w = f.getInteger(MediaFormat.KEY_WIDTH), h = f.getInteger(MediaFormat.KEY_HEIGHT);
                int rot = f.containsKey(MediaFormat.KEY_ROTATION) ? f.getInteger(MediaFormat.KEY_ROTATION) : 0;
                return rot % 180 != 0 ? new int[] { h, w } : new int[] { w, h };
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    /** The time (ms) of the key frame at or before `ms` in a source video: where its decoder has to start. */
    private long keyBefore(Map<String, MediaExtractor> open, String uri, long ms) {
        if (uri.isEmpty()) return ms;
        try {
            MediaExtractor ex = open.get(uri);
            if (ex == null) {
                ex = new MediaExtractor();
                open.put(uri, ex);
                ex.setDataSource(getContext(), Uri.parse(uri), null);
                for (int i = 0; i < ex.getTrackCount(); i++) {
                    String mime = ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith("video/")) {
                        ex.selectTrack(i);
                        break;
                    }
                }
            }
            ex.seekTo(ms * 1000, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            long t = ex.getSampleTime();
            return t >= 0 ? Math.min(ms, t / 1000) : ms;
        } catch (Throwable e) {
            return ms;
        }
    }

    /** The frame rate of a source video (0 if unknown). */
    private double sourceFps(String uri) {
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(getContext(), Uri.parse(uri), null);
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat f = ex.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("video/") && f.containsKey(MediaFormat.KEY_FRAME_RATE)) return f.getNumber(MediaFormat.KEY_FRAME_RATE).doubleValue();
            }
        } catch (Throwable ignored) {
        } finally {
            ex.release();
        }
        return 0;
    }

    /**
     * Joins MP4 parts made with the same encoder settings into one file without re-encoding: every sample of part k
     * is shifted by the length of the parts before it.
     */
    static void join(File[] parts, long[] durUs, File out) throws Exception {
        final long t0 = System.nanoTime();
        Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY);
        long readNs = 0, writeNs = 0;
        int samples = 0;
        MediaMuxer mux = new MediaMuxer(out.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        Map<String, Integer> track = new HashMap<>(); // "video" / "audio" → muxer track
        Map<String, Long> last = new HashMap<>();
        ByteBuffer buf = ByteBuffer.allocateDirect(8 << 20);
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        boolean started = false;
        long offset = 0;
        try {
            for (int k = 0; k < parts.length; k++) {
                MediaExtractor ex = new MediaExtractor();
                try {
                    ex.setDataSource(parts[k].getAbsolutePath());
                    String[] kind = new String[ex.getTrackCount()];
                    for (int i = 0; i < kind.length; i++) {
                        MediaFormat f = ex.getTrackFormat(i);
                        String mime = f.getString(MediaFormat.KEY_MIME);
                        kind[i] = mime == null ? "?" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "?";
                        if (kind[i].equals("?")) continue;
                        ex.selectTrack(i);
                        if (!started) {
                            track.put(kind[i], mux.addTrack(f));
                            if (kind[i].equals("video") && f.containsKey(MediaFormat.KEY_ROTATION)) mux.setOrientationHint(f.getInteger(MediaFormat.KEY_ROTATION));
                        } else if (!track.containsKey(kind[i])) throw new Exception("part " + k + " has a " + kind[i] + " track the first one lacks");
                    }
                    if (!started) {
                        mux.start();
                        started = true;
                    }
                    for (int n; ; ex.advance()) {
                        long r0 = System.nanoTime();
                        n = ex.readSampleData(buf, 0);
                        readNs += System.nanoTime() - r0;
                        if (n < 0) break;
                        String kd = kind[ex.getSampleTrackIndex()];
                        Integer to = track.get(kd);
                        if (to == null) continue;
                        long pts = ex.getSampleTime() + offset;
                        Long prev = last.get(kd);
                        if (prev != null && pts <= prev) pts = prev + 1; // AAC padding at a join can overlap by a few ms
                        last.put(kd, pts);
                        int flags = (ex.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                        info.set(0, n, pts, flags);
                        long w0 = System.nanoTime();
                        mux.writeSampleData(to, buf, info);
                        writeNs += System.nanoTime() - w0;
                        samples++;
                    }
                } finally {
                    ex.release();
                }
                offset += durUs[k];
            }
        } finally {
            long w = ms(t0);
            if (started) mux.stop();
            mux.release();
            Log.i(TAG, "join: " + samples + " samples in " + w + " ms (read " + readNs / 1_000_000 + ", write " + writeNs / 1_000_000 + "), file closed at " + ms(t0) + " ms");
        }
    }

    @PluginMethod
    public void cancel(final PluginCall call) {
        Ov.finish();
        NativeAudio.wavOk = false;
        NativeAudio.wavReady.countDown();
        main.post(() -> {
            Job j = job;
            job = null;
            if (j != null && !j.finished) {
                j.finished = true;
                for (Transformer t : j.parts) t.cancel();
                j.releaseThreads();
                if (j.cleanup != null) new Thread(j.cleanup).start();
                if (j.call != null) j.call.reject("Cancelado", "CANCELLED");
            }
            call.resolve();
        });
    }

    /** A video Leo made itself (slow motion, flattened compound…) copied to a file native can read: {key, data (base64), first, last} → {uri} */
    @PluginMethod
    public void stage(PluginCall call) {
        new Thread(() -> {
            try {
                File dir = new File(getContext().getFilesDir(), "staged");
                dir.mkdirs();
                String key = call.getString("key", "x").replaceAll("[^A-Za-z0-9_.-]", "_");
                File f = new File(dir, key + ".mp4");
                JSObject r = new JSObject();
                if (call.getBoolean("check", false)) {
                    r.put("uri", f.exists() ? Uri.fromFile(f).toString() : null);
                    call.resolve(r);
                    return;
                }
                File part = new File(dir, key + ".part");
                byte[] bytes = android.util.Base64.decode(call.getString("data", ""), android.util.Base64.DEFAULT);
                try (FileOutputStream out = new FileOutputStream(part, !call.getBoolean("first", false))) {
                    out.write(bytes);
                }
                if (call.getBoolean("last", false)) {
                    if (!part.renameTo(f)) throw new Exception("rename failed");
                    r.put("uri", Uri.fromFile(f).toString());
                }
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        }).start();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String path = call.getString("path");
        if (path != null && path.startsWith(getContext().getCacheDir().getAbsolutePath())) new File(path).delete();
        call.resolve();
    }
}
