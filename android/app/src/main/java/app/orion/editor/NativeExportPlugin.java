package app.orion.editor;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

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
import androidx.media3.common.Player;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.audio.SpeedProvider;
import androidx.media3.effect.DefaultVideoFrameProcessor;
import androidx.media3.effect.FrameDropEffect;
import androidx.media3.effect.RgbAdjustment;
import androidx.media3.effect.RgbMatrix;
import androidx.media3.common.VideoCompositorSettings;
import androidx.media3.effect.AlphaScale;
import androidx.media3.effect.Crop;
import androidx.media3.effect.OverlayEffect;
import androidx.media3.effect.StaticOverlaySettings;
import androidx.media3.common.OverlaySettings;
import androidx.media3.effect.SingleColorLut;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import androidx.media3.common.Effect;
import androidx.media3.effect.MatrixTransformation;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.CompositionPlayer;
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
import com.google.common.collect.ImmutableSet;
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
        /** see GpuPass.origin */
        long[] origin;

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
            if (origin != null) base = Math.min(origin[0], t);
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

    /** A picture of display size `wh` (cropped by `crop`) fitted inside W × H, as a Presentation (even sizes, no bars). */
    static Presentation fitted(int[] wh, JSONObject crop, int W, int H) {
        double pw0 = wh[0], ph0 = wh[1];
        if (crop != null) {
            pw0 *= 1 - crop.optDouble("l") - crop.optDouble("r");
            ph0 *= 1 - crop.optDouble("t") - crop.optDouble("b");
        }
        double a = pw0 / ph0;
        int pw = a > (double) W / H ? W : (int) Math.round(H * a);
        int ph = a > (double) W / H ? (int) Math.round(W / a) : H;
        return Presentation.createForWidthAndHeight(Math.max(2, pw & ~1), Math.max(2, ph & ~1), Presentation.LAYOUT_SCALE_TO_FIT);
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
    static String tuneStatic(String key, String def) {
        return tune(key, def);
    }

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

    private static boolean overlaps(double[][] spans, double from, double to) {
        for (double[] s : spans) if (s[1] > from && s[0] < to) return true;
        return false;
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
     * Moves the finished video to DCIM/Leo (as saveFile in src/lib/platform.ts does), natively: no round trip
     * of the whole file through the WebView as base64. Falls back to the app's own files (exports/) like saveFile.
     */
    /**
     * name.mp4, or «name (2).mp4»… when there is one: a project exported again wrote over the earlier video, and
     * cancelling (or failing) then deleted it (18 Dec).
     */
    private static File free(File dir, String name) {
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        File f = new File(dir, name);
        for (int n = 2; f.exists(); n++) f = new File(dir, base + " (" + n + ")" + ext);
        return f;
    }

    /** DCIM/Leo: an album «Leo» in every gallery, no permission needed (Samsung's gallery doesn't look in Documents). */
    private static File galleryDir() {
        return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM), "Leo");
    }

    /** Tells the gallery about a finished video now (its length and thumbnail, not only its name). */
    private void toGallery(File f) {
        android.media.MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, null, null);
    }

    /** Where a finished video goes: DCIM/Leo/name, or the app's own exports/ when that can't be written. */
    private Object[] destFor(String name) {
        File dir = galleryDir();
        File dest = free(dir, name);
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no DCIM");
            new FileOutputStream(dest).close();
            return new Object[] { dest, "la galería (DCIM/Leo)" };
        } catch (Throwable e) {
            Log.w(TAG, "DCIM not writable, keeping it in the app: " + e);
            File d2 = new File(getContext().getFilesDir(), "exports");
            d2.mkdirs();
            return new Object[] { free(d2, name), "la app (usa Compartir para guardarlo)" };
        }
    }

    interface Writer {
        void write(File dest) throws Exception;
    }

    private JSObject saveVideo(String name, Writer w) throws Exception {
        File dir = galleryDir();
        String where = "la galería (DCIM/Leo)";
        File dest = free(dir, name);
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no DCIM");
            w.write(dest);
        } catch (Throwable e) {
            Log.w(TAG, "DCIM not writable, keeping it in the app: " + e);
            dest.delete();
            dir = new File(getContext().getFilesDir(), "exports");
            dir.mkdirs();
            dest = free(dir, name);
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
            if (call.getBoolean("done", false)) Overlays.finish();
            else Overlays.add(call.getArray("items", new JSArray()), call.getDouble("until", 0.0));
            call.resolve();
        } catch (Exception e) {
            Overlays.finish();
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    /** The preview's surface is SDR: HDR camera footage (S22) tone-mapped on the GPU (else its input shader fails). */
    private static Composition sdr(Composition c) {
        return new Composition.Builder(c.sequences)
            .setEffects(c.effects)
            .setVideoCompositorSettings(c.videoCompositorSettings)
            .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
            .build();
    }

    /** for NativePreview: events to the page */
    void emit(String event, JSObject data) {
        notifyListeners(event, data);
    }

    /* ---- native preview (NativePreview): the same description as export(), played under the WebView ---- */

    @PluginMethod
    public void previewLoad(final PluginCall call) {
        main.post(() -> {
            try {
                run(call, true);
            } catch (Throwable e) {
                Log.e(TAG, "preview failed to build", e);
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void previewPlace(final PluginCall call) {
        main.post(() -> {
            NativePreview.get(this).place(call.getDouble("x", 0.0), call.getDouble("y", 0.0), call.getDouble("w", 2.0), call.getDouble("h", 2.0), call.getString("bg"));
            call.resolve();
        });
    }

    /**
     * The preview mix file, patched in place: {path, bytes, fresh} sizes it to a 48 kHz stereo 16-bit WAV of `bytes`
     * of sound (new space is silence; `fresh` empties it first); {path, offset, data} writes base64 PCM at `offset`
     * bytes into the sound. Only the 5 s chunks an edit changed are written (nativeExport.ts writeChunkedMix).
     */
    @PluginMethod
    public void mixFile(PluginCall call) {
        // (`from`: the previous mix, copied first — a player must never see its file change under it: the picture
        // froze when the same file was patched in place, S22 17 Dec)
        String from = call.getString("from");
        if (from != null) {
            File src = new File(getContext().getCacheDir(), from);
            try {
                copy(src, new File(getContext().getCacheDir(), call.getString("path")));
            } catch (Exception e) {
                // (the page must know: it counts on what the previous file holds)
                Log.w(TAG, "mix copy failed", e);
                call.reject("mix copy failed: " + e);
                return;
            }
        }
        try (java.io.RandomAccessFile f = new java.io.RandomAccessFile(new File(getContext().getCacheDir(), call.getString("path")), "rw")) {
            long bytes = Math.round(call.getData().optDouble("bytes", 0));
            if (Boolean.TRUE.equals(call.getBoolean("fresh", false))) f.setLength(0);
            f.setLength(44 + bytes);
            java.nio.ByteBuffer h = java.nio.ByteBuffer.allocate(44).order(java.nio.ByteOrder.LITTLE_ENDIAN);
            h.put("RIFF".getBytes()).putInt((int) (36 + bytes)).put("WAVEfmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 2)
                .putInt(48000).putInt(48000 * 4).putShort((short) 4).putShort((short) 16).put("data".getBytes()).putInt((int) bytes);
            f.seek(0);
            f.write(h.array());
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e));
        }
    }

    /** Deletes the preview's old mixes: all but `keep` (the page's) and those the preview plays or waits for. */
    @PluginMethod
    public void mixClean(PluginCall call) {
        // (the page thread can be busy making players: files made after the call aren't in its list, they stay)
        final long asked = System.currentTimeMillis();
        main.post(() -> {
            java.util.Set<String> keep = new java.util.HashSet<>(NativePreview.get(this).mixesInUse());
            JSArray k = call.getArray("keep", new JSArray());
            for (int i = 0; i < k.length(); i++) keep.add(k.optString(i));
            File[] fs = getContext().getCacheDir().listFiles();
            if (fs != null) for (File f : fs) if (f.getName().startsWith("leo-pmix-") && !keep.contains(f.getName()) && f.lastModified() < asked - 1000) f.delete();
            call.resolve();
        });
    }

    /** How far the preview's light copies are (NativeCopies.status): {total, done (s of video), busy}. */
    @PluginMethod
    public void copiesStatus(PluginCall call) {
        main.post(() -> {
            double[] st = copies().status();
            JSObject r = new JSObject();
            r.put("total", st[0]);
            r.put("done", st[1]);
            r.put("busy", st[2] > 0);
            call.resolve(r);
        });
    }

    /** The timeline's sound mixed natively into a WAV in the cache (NativeMix; args there). Resolves {ms}. */
    @PluginMethod
    public void mixNative(PluginCall call) {
        new Thread(() -> {
            try {
                long ms = NativeMix.run(getContext(), call.getData());
                JSObject r = new JSObject();
                r.put("ms", ms);
                call.resolve(r);
            } catch (Throwable e) {
                Log.w(TAG, "native mix failed", e);
                call.reject(String.valueOf(e));
            }
        }, "leo-mix").start();
    }

    /** voice effects run one at a time (whole files in memory) */
    private static final java.util.concurrent.ExecutorService VOICE = java.util.concurrent.Executors.newSingleThreadExecutor();

    /**
     * Voice effect of a source range, all native (VoiceFx): {uri, mode: isolate | remove-voice | enhance | enhance-pro,
     * from, to (source s), ep?: cpu | xnnpack | nnapi | nnapi16 (GTCRN)} → {pcm (cache file name: float32 stereo 48 kHz,
     * its first frame = source second `from`), ms}. Emits `voiceProgress` {uri, mode, p}.
     */
    @PluginMethod
    public void voiceFx(PluginCall call) {
        VOICE.execute(() -> {
            long t0 = System.nanoTime();
            try {
                String uri = call.getString("uri"), mode = call.getString("mode", "enhance");
                String pcm = VoiceFx.run(getContext(), uri, mode, call.getDouble("from", 0.0), call.getDouble("to", 0.0), call.getString("ep", "cpu"), p -> {
                    JSObject e = new JSObject();
                    e.put("uri", uri);
                    e.put("mode", mode);
                    e.put("p", p);
                    notifyListeners("voiceProgress", e);
                });
                JSObject r = new JSObject();
                r.put("pcm", pcm);
                r.put("ms", (System.nanoTime() - t0) / 1000000);
                call.resolve(r);
            } catch (Throwable e) {
                Log.w(TAG, "voice effect failed", e);
                call.reject(String.valueOf(e));
            }
        });
    }

    @PluginMethod
    public void mixWrite(PluginCall call) {
        try (java.io.RandomAccessFile f = new java.io.RandomAccessFile(new File(getContext().getCacheDir(), call.getString("path")), "rw")) {
            f.seek(44 + Math.round(call.getData().optDouble("offset", 0)));
            f.write(android.util.Base64.decode(call.getString("data"), android.util.Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e));
        }
    }

    /** Debug only: {uri, gop (s, 0 = every frame a key frame), bitrate} → a 540 p copy in the cache, {path, ms, keys, frames, kb}. */
    @PluginMethod
    public void exoProxy(final PluginCall call) {
        main.post(() -> {
            try {
                final long t0 = System.currentTimeMillis();
                String uri = call.getString("uri");
                // (optDouble: PluginCall.getDouble gives its default for whole numbers sent by JS)
                final float gop = (float) call.getData().optDouble("gop", 0.1);
                final int bitrate = (int) Math.round(call.getData().optDouble("bitrate", 4_000_000));
                final File out = new File(getContext().getCacheDir(), "exo-px-" + Integer.toHexString(uri.hashCode()) + "-" + gop + "-" + bitrate + ".mp4");
                final Runnable done = () -> {
                    try {
                        long[] n = new long[1];
                        List<Long> keys = keyTimes(Uri.fromFile(out), n);
                        JSObject o = new JSObject();
                        o.put("path", Uri.fromFile(out).toString());
                        o.put("ms", System.currentTimeMillis() - t0);
                        o.put("keys", keys.size());
                        o.put("frames", n[0]);
                        o.put("kb", out.length() / 1024);
                        call.resolve(o);
                    } catch (Exception e) {
                        call.reject(String.valueOf(e));
                    }
                };
                if (out.exists()) { done.run(); return; }
                final File tmp = new File(out.getPath() + ".part");
                EditedMediaItem item = new EditedMediaItem.Builder(MediaItem.fromUri(Uri.parse(uri))).setRemoveAudio(true)
                    .setEffects(new Effects(ImmutableList.of(), ImmutableList.of(Presentation.createForShortSide(540)))).build();
                new Transformer.Builder(getContext())
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setEncoderFactory(new DefaultEncoderFactory.Builder(getContext())
                        .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setiFrameIntervalSeconds(gop).setBitrate(bitrate).build())
                        .setEnableFallback(true).build())
                    .addListener(new Transformer.Listener() {
                        @Override
                        public void onCompleted(Composition c, ExportResult r) {
                            tmp.renameTo(out);
                            done.run();
                        }

                        @Override
                        public void onError(Composition c, ExportResult r, ExportException e) {
                            tmp.delete();
                            call.reject(String.valueOf(e));
                        }
                    })
                    .build().start(item, tmp.getPath());
            } catch (Exception e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    /** Debug only: times (µs) of a file's video key frames; n[0] = how many frames it has. */
    private List<Long> keyTimes(Uri uri, long[] n) throws Exception {
        List<Long> out = new ArrayList<>();
        android.media.MediaExtractor x = new android.media.MediaExtractor();
        try {
            x.setDataSource(getContext(), uri, null);
            for (int i = 0; i < x.getTrackCount(); i++) if (String.valueOf(x.getTrackFormat(i).getString(android.media.MediaFormat.KEY_MIME)).startsWith("video/")) { x.selectTrack(i); break; }
            while (x.getSampleTime() >= 0) {
                n[0]++;
                if ((x.getSampleFlags() & android.media.MediaExtractor.SAMPLE_FLAG_SYNC) != 0) out.add(x.getSampleTime());
                if (!x.advance()) break;
            }
        } finally {
            x.release();
        }
        return out;
    }

    /**
     * Debug only (17 Dec 2026): plays {pieces:[{uri,startMs,endMs}]} back to back into an offscreen surface and returns
     * every released frame as [wall ms, item or composition time ms, due on screen ms]. `engine` exo | comp, `prewarm`, `key` = each start
     * moved to the nearest key frame and declared one (setStartsAtKeyFrame), `fx` none | shared | each (one effect list
     * for all pieces, or one per piece as the preview does).
     */
    @PluginMethod
    public void exoTest(final PluginCall call) {
        main.post(() -> {
            try {
                final org.json.JSONArray ps = call.getArray("pieces");
                final boolean prewarm = Boolean.TRUE.equals(call.getBoolean("prewarm", true)), key = Boolean.TRUE.equals(call.getBoolean("key", false));
                final boolean comp = "comp".equals(call.getString("engine", "exo"));
                final String fx = call.getString("fx", "none");
                java.util.Map<String, List<Long>> keys = new java.util.HashMap<>();
                long totalUs = 0;
                int moved = 0;
                List<MediaItem> items = new ArrayList<>();
                final org.json.JSONArray cuts = new org.json.JSONArray();
                java.util.Map<String, Long> durs = new java.util.HashMap<>();
                for (int i = 0; i < ps.length(); i++) {
                    JSONObject s = ps.getJSONObject(i);
                    String uri = s.getString("uri");
                    long a = s.getLong("startMs") * 1000, len = s.getLong("endMs") * 1000 - a;
                    if (key) {
                        if (!keys.containsKey(uri)) keys.put(uri, keyTimes(Uri.parse(uri), new long[1]));
                        long best = a;
                        long d = Long.MAX_VALUE;
                        for (long k : keys.get(uri)) if (Math.abs(k - a) < d) { d = Math.abs(k - a); best = k; }
                        moved = (int) Math.max(moved, d / 1000);
                        a = best;
                    }
                    if (!durs.containsKey(uri)) try (android.media.MediaMetadataRetriever mr = new android.media.MediaMetadataRetriever()) {
                        mr.setDataSource(getContext(), Uri.parse(uri));
                        durs.put(uri, Long.parseLong(mr.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)) * 1000);
                    }
                    len = Math.min(len, durs.get(uri) - a); // (a moved start must not push the end past the file)
                    totalUs += len;
                    cuts.put(totalUs / 1000.0);
                    items.add(new MediaItem.Builder().setUri(Uri.parse(uri))
                        .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setStartPositionUs(a).setEndPositionUs(a + len).setStartsAtKeyFrame(key).build()).build());
                }
                final org.json.JSONArray frames = new org.json.JSONArray();
                final androidx.media3.exoplayer.video.VideoFrameMetadataListener fl = (pts, rel, fmt, mf) -> {
                    org.json.JSONArray f = new org.json.JSONArray();
                    f.put(System.nanoTime() / 1_000_000);
                    f.put(pts / 1000);
                    f.put(rel / 1_000_000); // (when it is due on screen)
                    synchronized (frames) { frames.put(f); }
                };
                final android.os.HandlerThread irThread = new android.os.HandlerThread("LeoExoTest");
                irThread.start();
                final android.media.ImageReader ir = android.media.ImageReader.newInstance(540, 960, comp ? android.graphics.PixelFormat.RGBA_8888 : android.graphics.ImageFormat.PRIVATE, 4);
                ir.setOnImageAvailableListener(r -> { android.media.Image im = r.acquireLatestImage(); if (im != null) im.close(); }, new android.os.Handler(irThread.getLooper()));
                final Player p;
                if (comp) {
                    CompositionPlayer.Builder b = new CompositionPlayer.Builder(getContext()).setPerStreamMediaProgressionEnabled(true);
                    // (package-private in Media3: by reflection for this test only)
                    java.lang.reflect.Method m = CompositionPlayer.Builder.class.getDeclaredMethod("setVideoPrewarmingEnabled", boolean.class);
                    m.setAccessible(true);
                    m.invoke(b, prewarm);
                    CompositionPlayer cp = b.build();
                    Effects shared = new Effects(ImmutableList.of(), ImmutableList.of(Presentation.createForShortSide(540)));
                    List<EditedMediaItem> es = new ArrayList<>();
                    for (MediaItem mi : items) {
                        long us = durs.get(mi.localConfiguration.uri.toString());
                        EditedMediaItem.Builder eb = new EditedMediaItem.Builder(mi).setRemoveAudio(true).setDurationUs(us);
                        if (fx.equals("shared")) eb.setEffects(shared);
                        if (fx.equals("each")) eb.setEffects(new Effects(ImmutableList.of(), ImmutableList.of(Presentation.createForShortSide(540))));
                        es.add(eb.build());
                    }
                    cp.setVideoFrameMetadataListener(fl);
                    cp.setVideoSurface(ir.getSurface(), new androidx.media3.common.util.Size(540, 960));
                    List<EditedMediaItemSequence> seqs = new ArrayList<>();
                    seqs.add(new EditedMediaItemSequence.Builder(ImmutableSet.of(C.TRACK_TYPE_VIDEO)).addItems(es).build());
                    if (Boolean.TRUE.equals(call.getBoolean("mix", false))) {
                        // the newest preview mix in the cache, as the preview plays it
                        File w = null;
                        for (File f : getContext().getCacheDir().listFiles()) if (f.getName().startsWith("leo-pmix") && (w == null || f.lastModified() > w.lastModified())) w = f;
                        long wus = (w.length() - 44) * 1_000_000 / (48000 * 4);
                        seqs.add(new EditedMediaItemSequence.Builder(ImmutableSet.of(C.TRACK_TYPE_AUDIO)).addItem(new EditedMediaItem.Builder(new MediaItem.Builder().setUri(Uri.fromFile(w))
                            .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setEndPositionUs(Math.min(wus, totalUs)).build()).build()).setRemoveVideo(true).setDurationUs(wus).build()).build());
                        cp.setVolume(0f);
                    }
                    cp.setComposition(new Composition.Builder(seqs).build());
                    p = cp;
                } else {
                    androidx.media3.exoplayer.DefaultRenderersFactory rf = new androidx.media3.exoplayer.DefaultRenderersFactory(getContext());
                    if (prewarm) rf.experimentalSetEnableMediaCodecVideoRendererPrewarming(true);
                    androidx.media3.exoplayer.ExoPlayer ep = new androidx.media3.exoplayer.ExoPlayer.Builder(getContext(), rf).build();
                    ep.setVolume(0f);
                    ep.setVideoFrameMetadataListener(fl);
                    ep.setVideoSurface(ir.getSurface());
                    ep.setMediaItems(items);
                    p = ep;
                }
                final String[] err = { null };
                final int mv = moved;
                final boolean[] over = { false };
                final long[] t = { 0, 0 };
                final Runnable end = () -> {
                    if (over[0]) return;
                    over[0] = true;
                    JSObject o = new JSObject();
                    synchronized (frames) { o.put("frames", frames); }
                    o.put("cuts", cuts);
                    o.put("moved", mv);
                    o.put("error", err[0]);
                    o.put("playedMs", t[1] - t[0]);
                    p.release();
                    ir.close();
                    irThread.quitSafely();
                    call.resolve(o);
                };
                final long wait = totalUs / 1000 * 2 + 4000;
                p.addListener(new Player.Listener() {
                    @Override
                    public void onPlaybackStateChanged(int st) {
                        if (st == Player.STATE_READY && t[0] == 0) {
                            t[0] = System.currentTimeMillis();
                            p.play();
                        }
                        if (st == Player.STATE_ENDED) {
                            t[1] = System.currentTimeMillis();
                            main.postDelayed(end, 200);
                        }
                    }

                    @Override
                    public void onPlayerError(androidx.media3.common.PlaybackException e) {
                        err[0] = e + " / " + e.getCause();
                        main.post(end);
                    }
                });
                main.postDelayed(() -> { if (!over[0]) { err[0] = "did not end (hang)"; end.run(); } }, wait);
                p.prepare();
            } catch (Exception e) {
                Log.e(TAG, "exoTest", e);
                call.reject(String.valueOf(e));
            }
        });
    }

    // ---- Render cache (17 Dec 2026, his choice). Every change of item in a Media3 player costs ~120-160 ms on the S22
    // (CompositionPlayer or ExoPlayer, whatever the key frames: measured), so a timeline of short pieces stalls at each
    // cut. After each preview load the main track's units are rendered in the background (preview size, a key frame
    // every 0.5 s), an unchanged unit keeps its file (key = its pieces' JSON without their place on the timeline), and
    // they are joined without re-encoding into ONE file that the preview then plays (no item changes = no stalls).
    // Files: cacheDir/render; Configuración › Espacio shows and clears them.

    private int renderGen = 0;
    private Transformer rendering = null;
    /** the main track's videos as light copies whose cuts cost nothing (see NativeCopies) */
    private NativeCopies copies = null;
    /** the preview being built again because its copies are ready or were deleted (not a new load from the page) */
    private boolean rebuilding = false;

    NativeCopies copies() {
        if (copies == null) {
            copies = new NativeCopies(getContext(), renderDir());
            copies.playing = () -> NativePreview.get(this).isPlaying();
        }
        return copies;
    }

    /** The same preview again, now from the copies (or the originals): when paused, so nothing is seen. */
    private void rebuildPreview(PluginCall call) {
        NativePreview.get(this).whenPaused(() -> {
            if (!NativePreview.get(this).isShown()) return;
            rebuilding = true;
            try {
                run(call, true);
            } catch (Throwable e) {
                Log.w(TAG, "preview not rebuilt, it goes on as it was", e);
            } finally {
                rebuilding = false;
            }
        });
    }

    private PluginCall lastPreview = null;

    private File renderDir() {
        File d = new File(getContext().getCacheDir(), "render");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    /** A piece as the render sees it: its JSON without where it sits on the timeline. */
    private static String renderKey(JSONObject s) {
        try {
            JSONObject c = new JSONObject(s.toString());
            c.remove("at");
            return c.toString();
        } catch (Exception e) {
            return s.toString();
        }
    }

    /** Short side (px) a piece's copy needs for the preview at w x h: 540, or 720 when it is shown larger (a landscape
     *  video filling a portrait project), never above the source. */
    private static int copySide(JSONObject s, int[] wh, int w, int h) {
        if (wh == null) return 540;
        JSONObject c = s.optJSONObject("crop");
        double cw = wh[0] * (c == null ? 1 : 1 - c.optDouble("l") - c.optDouble("r")), ch = wh[1] * (c == null ? 1 : 1 - c.optDouble("t") - c.optDouble("b"));
        double zoom = Math.abs(s.optDouble("scale", 1));
        JSONArray k = s.optJSONArray("keys");
        int n = s.optInt("keyN", 4);
        if (k != null) for (int q = 2; q < k.length(); q += n) zoom = Math.max(zoom, Math.abs(k.optDouble(q, 1)));
        int src = Math.min(wh[0], wh[1]);
        double shown = src * Math.min(w / cw, h / ch) * zoom;
        return Math.max(2, Math.min(shown > 600 ? 720 : 540, src) & ~1);
    }

    private void renderMain(List<Composition> units, List<double[]> spans, List<String> keys, int width, int height, double total) {
        final int gen = ++renderGen;
        if (rendering != null) rendering.cancel();
        rendering = null;
        if (!"1".equals(tune("render", "0"))) return; // (off while the key-frame copies are tried: `setprop debug.leo.tune render=1` turns it on)
        // (the units must tile the timeline: else play the live path)
        double at = 0;
        for (double[] sp : spans) {
            if (Math.abs(sp[0] - at) > 0.02) { Log.i("LeoRender", "not rendered: units leave a gap at " + at + " s"); return; }
            at = sp[1];
        }
        if (Math.abs(at - total) > 0.05) { Log.i("LeoRender", "not rendered: units end at " + at + " of " + total + " s"); return; }
        final File dir = renderDir();
        final File[] files = new File[units.size()];
        final long[] durUs = new long[units.size()];
        final List<Integer> todo = new ArrayList<>();
        for (int i = 0; i < units.size(); i++) {
            String k = keys.get(i);
            files[i] = new File(dir, "u-" + Integer.toHexString(k.hashCode()) + "-" + k.length() + ".mp4");
            durUs[i] = Math.round((spans.get(i)[1] - spans.get(i)[0]) * 1e6);
            if (!files[i].exists() || files[i].length() == 0) todo.add(i);
        }
        final long t0 = System.currentTimeMillis();
        final int bitrate = Math.max(1_000_000, Math.round(width * height * 30 * 0.12f));
        Log.i("LeoRender", "gen " + gen + ": " + units.size() + " unit(s), " + todo.size() + " to render");
        final Runnable[] next = new Runnable[1];
        next[0] = () -> {
            if (gen != renderGen) return;
            if (todo.isEmpty()) {
                new Thread(() -> {
                    try {
                        File out = new File(dir, "main-" + Integer.toHexString(String.join("/", keys).hashCode()) + ".mp4");
                        if (!out.exists() || out.length() == 0) {
                            File tmp = new File(out.getPath() + ".part");
                            if (files.length == 1) copy(files[0], tmp);
                            else join(files, durUs, tmp);
                            tmp.renameTo(out);
                        }
                        String info = "";
                        try (android.media.MediaMetadataRetriever mr = new android.media.MediaMetadataRetriever()) {
                            mr.setDataSource(out.getPath());
                            info = ", " + mr.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION) + " ms, " + mr.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT) + " frames";
                        } catch (Exception ignored) {
                        }
                        Log.i("LeoRender", "gen " + gen + ": ready in " + (System.currentTimeMillis() - t0) + " ms → " + out.getName() + " (" + out.length() / 1024 + " KB" + info + ", timeline " + total + " s)");
                        // (older joined files go; unit files stay for undo / similar edits until cleared)
                        File[] olds = dir.listFiles();
                        if (olds != null) for (File f : olds) if (f.getName().startsWith("main-") && !f.equals(out) && System.currentTimeMillis() - f.lastModified() > 60_000) f.delete();
                        main.post(() -> { if (gen == renderGen) NativePreview.get(this).useRendered(out, total); });
                    } catch (Throwable e) {
                        Log.w("LeoRender", "join failed", e);
                    }
                }).start();
                return;
            }
            final int i = todo.remove(0);
            final File tmp = new File(files[i].getPath() + ".part");
            final Job j = new Job();
            j.maxSide = Math.max(width, height);
            Transformer t = buildTransformer(bitrate, j, null, new Transformer.Listener() {
                @Override
                public void onCompleted(Composition c, ExportResult r) {
                    j.releaseThreads();
                    tmp.renameTo(files[i]);
                    next[0].run();
                }

                @Override
                public void onError(Composition c, ExportResult r, ExportException e) {
                    j.releaseThreads();
                    tmp.delete();
                    Log.w("LeoRender", "unit " + i + " failed: " + e);
                }
            }, 0.5f);
            rendering = t;
            t.start(units.get(i), tmp.getPath());
        };
        // (a moment after the load: the live players get going first)
        main.postDelayed(next[0], 500);
    }

    /** {bytes} of the render cache (Configuración › Espacio). */
    @PluginMethod
    public void renderSize(PluginCall call) {
        long n = 0;
        File[] fs = renderDir().listFiles();
        if (fs != null) for (File f : fs) n += f.length();
        JSObject o = new JSObject();
        o.put("bytes", n);
        call.resolve(o);
    }

    /** Deletes the render cache (the preview goes back to the live players until the next render). */
    @PluginMethod
    public void renderClear(PluginCall call) {
        main.post(() -> {
            renderGen++;
            if (rendering != null) rendering.cancel();
            rendering = null;
            NativePreview.get(this).dropRendered();
            copies().clear();
            File[] fs = renderDir().listFiles();
            if (fs != null) for (File f : fs) f.delete();
            if (lastPreview != null && NativePreview.get(this).isShown()) rebuildPreview(lastPreview);
            call.resolve();
        });
    }

    /** The preview's sound: Leo's mix of the whole timeline (a WAV in the cache, as the export's), {path, dur}. */
    @PluginMethod
    public void previewAudio(final PluginCall call) {
        main.post(() -> {
            String p = call.getString("path");
            NativePreview.get(this).setAudio(p == null ? null : new File(getContext().getCacheDir(), p), Math.round(call.getData().optDouble("dur", 0) * 1e6), call.getData().optDouble("from", 0), call.getData().optDouble("until", Double.MAX_VALUE));
            call.resolve();
        });
    }

    @PluginMethod
    public void previewPlay(final PluginCall call) {
        main.post(() -> {
            NativePreview.get(this).play(call.getDouble("at", 0.0));
            call.resolve();
        });
    }

    @PluginMethod
    public void previewPause(final PluginCall call) {
        main.post(() -> {
            NativePreview np = NativePreview.get(this);
            np.pause();
            // (the time of the frame left on screen: the page draws the paused frame there, no jump)
            JSObject r = new JSObject();
            r.put("t", np.shownTime());
            call.resolve(r);
        });
    }

    @PluginMethod
    public void previewSeek(final PluginCall call) {
        main.post(() -> {
            NativePreview.get(this).seek(call.getDouble("at", 0.0));
            call.resolve();
        });
    }

    @PluginMethod
    public void previewPark(final PluginCall call) {
        main.post(() -> {
            NativePreview.get(this).park(call.getDouble("at", 0.0));
            call.resolve();
        });
    }

    @PluginMethod
    public void previewStop(final PluginCall call) {
        main.post(() -> {
            NativePreview.get(this).stop();
            call.resolve();
        });
    }

    @PluginMethod
    public void export(final PluginCall call) {
        // goes on in the background (phase 3): foreground service + progress notification; asks once for
        // notifications on Android 13+ (without them the export still goes on, just silently)
        ExportService.start(getContext(), call.getObject("notify"));
        if (Build.VERSION.SDK_INT >= 33 && getActivity() != null
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4242);
        main.post(() -> {
            try {
                run(call, false);
            } catch (Throwable e) {
                Log.e(TAG, "export failed to start", e);
                ExportService.end(getContext(), false);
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
        /** the export's longer side: photos are decoded at most about twice that (PhotoLoader) */
        int maxSide = 1920;

        void releaseThreads() {
            for (LooperExecutor e : gl) new Handler(Looper.getMainLooper()).postDelayed(e::shutdown, 3000);
        }
        boolean finished = false;
        /** parts that finished (they start a few at a time) */
        volatile boolean[] partDone = new boolean[0];
    }

    private Job job = null;

    /**
     * Builds the export's Media3 compositions from Leo's description (segments, layers, transitions…), then exports them
     * (preview = false) or hands them to the native preview (preview = true: no texts / stickers, which the page draws
     * over the preview, no sound, which the page plays; nothing written).
     */
    void run(final PluginCall call, final boolean preview) throws Exception {
        final long t0 = System.nanoTime();
        final boolean ovOn = !preview && tune("ov", "1").equals("1");
        long jsT = call.getLong("jsT", 0L);
        // (the preview plays one part after another: no point splitting the timeline for parallel encoders)
        final int par = preview ? 1 : Integer.parseInt(tune("par", "2"));
        final boolean drop = tune("drop", "0").equals("1");
        Log.i(TAG, "start (" + (jsT > 0 ? (System.currentTimeMillis() - jsT) + " ms after the JS call" : "?") + ") tune rate=" + tune("rate", "1") + " portrait=" + tune("portrait", "0") + " prio=" + tune("prio", "0") + " par=" + par + " drop=" + drop + " hevc=" + tune("hevc", "0") + " loop=" + tune("loop", "1"));
        final String name = call.getString("name");
        JSArray segs = call.getArray("segments");
        if (!preview) copies().stop(); // (the encoder is for the export)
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
        final String audioPath = preview ? null : call.getString("audio");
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
        JSArray spanArr = call.getArray("ovSpans", new JSArray());
        if (!preview) Overlays.start(getContext().getCacheDir(), spanArr, call.getArray("decoSpans", new JSArray()).length() > 0);
        final JSONObject bgJson = call.getObject("bg"); // project background, see NativeBackground
        final int blendBase = call.getInt("blendBase", 0);
        // layers blendBase… : stretches with a blended sticker (multiply, screen…), one layer per group, see BlendOverlay
        final int ovBlend = Math.max(0, call.getInt("ovBlend", 0));
        // main-track effect decorations (REC, VHS…): their own layer, drawn onto the main pieces before the texts, so
        // overlay videos stay in front of them (decoSpans: where there are some)
        final int decoLayer = call.getInt("decoLayer", -1);
        final JSArray decoArr = call.getArray("decoSpans", new JSArray());
        final double[][] decoSpans = new double[decoArr.length()][];
        for (int q = 0; q < decoSpans.length; q++) decoSpans[q] = new double[] { decoArr.getJSONArray(q).getDouble(0), decoArr.getJSONArray(q).getDouble(1) };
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
            JSONObject a = o.getJSONObject("a"), b = o.getJSONObject("b"), hold = o.optJSONObject("hold"), aTail = o.optJSONObject("aTail");
            a.put("side", true);
            b.put("side", true);
            trItems[t] = new int[] { subs.size(), subs.size() + 1, -1, -1 };
            subs.add(a);
            subs.add(b);
            if (hold != null) {
                hold.put("side", true);
                trItems[t][2] = subs.size();
                subs.add(hold);
            }
            if (aTail != null) {
                aTail.put("side", true);
                trItems[t][3] = subs.size();
                subs.add(aTail);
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
        // (debug: `setprop debug.leo.tune pvov=0` plays the preview without overlay videos)
        final List<JSONObject> ovSubs = preview && tune("pvov", "1").equals("0") ? new ArrayList<>() : overlayPieces(call.getArray("layers", new JSArray()), partAt);
        final List<JSONObject> all = new ArrayList<>(subs);
        all.addAll(ovSubs);
        final List<EditedMediaItem> ovItems = new ArrayList<>();
        // (native preview: where each main piece plays in the output, s)
        // (native preview: where each piece starts in its own player's times, µs; known once the units are made, below)
        final long[][] origins = preview ? new long[all.size()][1] : null;
        final double[] pT0 = new double[subs.size()], pDur = new double[subs.size()];
        final double[] ovCost = new double[parts.size()];
        // the preview's videos (main track, transitions, overlay tracks) from their light copies, when all of them are ready (`debug.leo.tune copies=0`: never)
        final List<NativeCopies.Need> needs = new ArrayList<>();
        final Map<Integer, NativeCopies.Pick> picks = new HashMap<>();
        final Map<String, Long> needDur = new HashMap<>();
        if (preview && tune("copies", "1").equals("1")) {
            List<Integer> at = new ArrayList<>();
            for (int i = 0; i < all.size(); i++) {
                JSONObject s = all.get(i);
                String u = s.getString("uri");
                if (u.isEmpty() || !s.optString("image", "").isEmpty()) continue;
                if (!needDur.containsKey(u)) needDur.put(u, sourceDurUs(extractors, u));
                needs.add(new NativeCopies.Need(u, s.getLong("startMs") * 1000, s.getLong("endMs") * 1000, copySide(s, displaySize(extractors, u), width, height)));
                at.add(i);
            }
            List<NativeCopies.Pick> got = needs.isEmpty() ? null : copies().pick(needs);
            if (got != null) for (int q = 0; q < got.size(); q++) picks.put(at.get(q), got.get(q));
            if (!needs.isEmpty()) Log.i(TAG, "preview: " + needs.size() + " video pieces from " + (got != null ? "their copies" : "the originals"));
        }
        double outAt = 0; // this piece's start in the output (s)
        for (int i = 0; i < all.size(); i++) {
            JSONObject s = all.get(i);
            final boolean isOv = i >= subs.size();
            if (s.has("at")) outAt = s.getDouble("at") + s.optDouble("off", 0);
            final boolean side = s.optBoolean("side");
            final long[] origin = preview ? origins[i] : null;
            String uri = s.getString("uri");
            final boolean empty = uri.isEmpty(); // nothing on the main track (the project goes on with texts / overlay videos)
            // a photo: shown for the piece's length, repeated at the output frame rate (no decoder, no source fps)
            final String imageMime = s.optString("image", "");
            final boolean image = !imageMime.isEmpty();
            // the preview: a file that's gone (deleted from the gallery) is refused now, so the web plays at once
            // (else the player failed ~4 s later, with the music waiting for a picture that never moved)
            if (preview && !empty && !srcFps.containsKey(uri)) {
                try (android.os.ParcelFileDescriptor fd = getContext().getContentResolver().openFileDescriptor(Uri.parse(uri), "r")) {
                    if (fd == null) throw new java.io.FileNotFoundException(uri);
                } catch (Exception e) {
                    throw new Exception("source missing: " + uri);
                }
            }
            if (!empty && !image && !srcFps.containsKey(uri)) srcFps.put(uri, sourceFps(uri));
            long startMs = s.getLong("startMs"), endMs = s.getLong("endMs");
            MediaItem mi = new MediaItem.Builder()
                .setUri(Uri.parse(uri))
                .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(startMs).setEndPositionMs(endMs).build())
                .build();
            final NativeCopies.Pick pick = picks.get(i);
            if (pick != null) mi = new MediaItem.Builder()
                .setUri(Uri.fromFile(pick.file))
                .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setStartPositionUs(pick.start).setEndPositionUs(pick.end).setStartsAtKeyFrame(true).build())
                .build();
            boolean muted = preview || s.optBoolean("muted", false) || audioPath != null || isOv || image;
            anyAudio |= !muted;
            long pieceUs = Math.max(1000, (endMs - startMs) * 1000);
            EditedMediaItem.Builder eb = empty ? clear(pieceUs, outFps) : image ? still(Uri.parse(uri), imageMime, pieceUs, outFps) : new EditedMediaItem.Builder(mi).setRemoveAudio(muted);
            // (the native preview's CompositionPlayer needs every video's whole length; the export finds it itself)
            if (preview && !empty && !image) {
                // (some files don't say their length: the end of what is used is all the player needs then)
                long whole = pick != null ? pick.dur : Math.max(sourceDurUs(extractors, uri), endMs * 1000);
                eb.setDurationUs(whole);
            }
            double speed = s.optDouble("speed", 1);
            boolean fast = Math.abs(speed - 1) > 1e-6;
            ImmutableList.Builder<Effect> video = ImmutableList.builder();
            if (image) video.add(new PhotoColour());
            // a sped-up 30 fps clip would hand the encoder 30 × speed frames a second: keep only what the output needs
            double fps = empty || image ? outFps : srcFps.get(uri);
            // (speed: EditedMediaItem.setSpeed since Media3 1.9 — picture and sound together; CompositionPlayer 1.11
            // refuses the old SpeedChangeEffect + SpeedChangingAudioProcessor pair)
            if (fast) eb.setSpeed(constantSpeed((float) speed));
            if (drop && fps > 0 && fps * speed > outFps * 1.02) video.add(FrameDropEffect.createDefaultFrameDropEffect((float) outFps));
            JSONArray keys = s.optJSONArray("keys");
            int keyN = s.optInt("keyN", 4);
            Samples smp = keys != null && keys.length() >= 2 * keyN ? new Samples(keys, keyN, s.optDouble("keyFps", 30), s.optDouble("off", 0)) : null;
            if (smp != null) smp.origin = origin;
            final boolean fades = smp != null && keyN >= 8;
            final double op = fades ? 1 : s.optDouble("opacity", 1); // animated: the samples already have it
            JSONObject keyJ = s.optJSONObject("key"), maskJ = s.optJSONObject("mask");
            final boolean maskKey = keyJ != null || maskJ != null;
            // «Estabilizador»: [u, v, a, k] per output frame (stabAt in src/lib/stabilize.ts)
            JSONArray stabJ = s.optJSONArray("stab");
            Samples stab = stabJ != null && stabJ.length() >= 8 ? new Samples(stabJ, 4, s.optDouble("stabFps", 30), s.optDouble("off", 0)) : null;
            if (stab != null) stab.origin = origin;
            // blurred / wipe / iris Animaciones: [blur, l, t, r, b, iris] per output frame (`am` in nativeExport.ts)
            JSONArray amJ = s.optJSONArray("am");
            Samples am = amJ != null && amJ.length() >= 12 ? new Samples(amJ, 6, s.optDouble("keyFps", 30), s.optDouble("off", 0)) : null;
            if (am != null) am.origin = origin;
            double blur = s.optDouble("blur", 0);
            // (an overlay video keeps its transparency: the compositor blends it over what is behind; holes and blurred
            // edges need the background pass, which also turns the alpha into the picture over black)
            final boolean removeBg = s.optBoolean("removeBg");
            final NativeBackground bgFx = isOv ? null : NativeBackground.of(bgJson, width, height, s.optBoolean("bgBlur"), op, maskKey || stab != null || am != null || blur > 0 || removeBg);
            if (bgFx != null && bgFx.capture() != null) video.add(bgFx.capture());
            // «Quitar fondo»: RVM on the GPU, on the whole source picture before anything else (render.ts drawMedia cuts
            // src.image before the crop and the colour)
            // («Efectos IA» use the same matte, one model run for both)
            JSONObject aiFx = s.optJSONObject("aiFx");
            if (aiFx != null && FaceFx.is(aiFx.optString("id"))) {
                // «Efectos IA › Cara»: FaceFx finds the faces itself, no person matte
                Log.i(TAG, "piece " + i + ": face effect " + aiFx.optString("id"));
                FaceFx ff = new FaceFx(aiFx, s.optDouble("off", 0), preview);
                ff.origin = origin;
                video.add(ff);
                aiFx = null;
            }
            if (removeBg || aiFx != null) {
                Log.i(TAG, "piece " + i + ":" + (removeBg ? " Quitar fondo" : "") + (aiFx != null ? " Efecto IA " + aiFx.optString("id") : "") + (s.has("obj") ? " (object masks)" : " (RVM, GPU)"));
                // «Animal u objeto»: masks made before (ObjectTrack.java), of source times
                final ObjectTrack.Masks obj = s.has("obj") ? new ObjectTrack.Masks(ObjectTrack.file(getContext(), s.getString("obj"))) : null;
                RemoveBgPass rb = new RemoveBgPass(preview, aiFx, removeBg, s.optDouble("off", 0), obj, startMs / 1000.0, speed);
                rb.origin = origin;
                video.add(rb);
            }
            // Leo's transform: the picture fitted in the canvas, then scaled, turned and moved (src/lib/render.ts drawMedia)
            JSONObject crop = s.optJSONObject("crop");
            int sh = s.optInt("shader", -1);
            JSONObject light = s.optJSONObject("light"); // «Iluminación», before the colour pass like render.ts
            if (sh >= 0 || light != null) {
                // like the preview: run on the whole source picture (before the crop) at the size it's shown, never above
                // the source (so 4K footage is processed at about export size)
                int[] wh = image ? new int[] { s.optInt("srcW", 1), s.optInt("srcH", 1) } : displaySize(extractors, uri);
                if (wh != null) {
                    double cw = wh[0], ch = wh[1];
                    if (crop != null) {
                        cw *= 1 - crop.optDouble("l") - crop.optDouble("r");
                        ch *= 1 - crop.optDouble("t") - crop.optDouble("b");
                    }
                    double k = Math.min(1, Math.min(width / cw, height / ch) * Math.max(0.05, s.optDouble("scale", 1)));
                    if (k < 0.98) video.add(Presentation.createForWidthAndHeight(Math.max(2, (int) Math.round(wh[0] * k) & ~1), Math.max(2, (int) Math.round(wh[1] * k) & ~1), Presentation.LAYOUT_SCALE_TO_FIT));
                }
                if (light != null) video.add(new NativeShader(light, 0, s.optDouble("off", 0), origin));
                if (sh >= 0) video.add(new NativeShader(shaders.getJSONObject(sh), s.optDouble("fxT0", 0) + s.optDouble("off", 0), 0, origin));
            }
            if (crop != null) video.add(new Crop((float) (-1 + 2 * crop.optDouble("l")), (float) (1 - 2 * crop.optDouble("r")), (float) (-1 + 2 * crop.optDouble("b")), (float) (1 - 2 * crop.optDouble("t"))));
            if (stab != null) {
                Log.i(TAG, "piece " + i + ": stabilizer, " + stab.n + " samples");
                video.add(new StabilizePass(stab));
            }
            if (am != null) video.add(new AnimMaskPass(am));
            final boolean fx = s.optBoolean("flipX"), fy = s.optBoolean("flipY");
            if (fx || fy) video.add((MatrixTransformation) t -> { Matrix m = new Matrix(); m.postScale(fx ? -1 : 1, fy ? -1 : 1); return m; });
            int lut = s.optInt("lut", -1);
            JSONObject echo = s.optJSONObject("echo");
            // the picture scaled down to its size in the export (no bars, so borders stay black): full passes of our own
            // (LUT, echo) run on that instead of the source frame (before, crop / flip rendered a 4K frame just for them)
            int[] wh0 = image ? new int[] { s.optInt("srcW", 1), s.optInt("srcH", 1) } : displaySize(extractors, uri);
            // «Nitidez al ampliar»: FSR places the picture when it is ever shown > UPSCALE_FROM times its own pixels
            double fit = wh0 == null ? 1 : Math.min(width / (wh0[0] * (crop == null ? 1 : 1 - crop.optDouble("l") - crop.optDouble("r"))),
                height / (wh0[1] * (crop == null ? 1 : 1 - crop.optDouble("t") - crop.optDouble("b"))));
            double zoom = Math.abs(s.optDouble("scale", 1));
            if (smp != null) {
                zoom = 0;
                for (int q = 0; q < smp.n; q++) {
                    double z = Math.abs(smp.k[q * smp.stride + 2]);
                    if (smp.stride >= 8) z *= Math.max(Math.abs(smp.k[q * smp.stride + 4]), Math.abs(smp.k[q * smp.stride + 5]));
                    zoom = Math.max(zoom, z);
                }
            }
            final boolean fsr = s.optBoolean("sharp") && wh0 != null && fit * zoom >= FsrPass.UPSCALE_FROM && tune("fsr", "1").equals("1");
            // (with FSR the picture must keep its own pixels: never enlarged before it)
            Presentation small = wh0 != null && tune("lutsmall", "1").equals("1") && !(fsr && fit > 1) ? fitted(wh0, crop, width, height) : null;
            boolean isSmall = false;
            if (maskKey || (lut >= 0 && tune("lut", "1").equals("1"))) {
                if (small != null) { video.add(small); isSmall = true; }
                if (maskKey) {
                    MaskKeyEffect mk = maskKeyEffect(s, keyJ, maskJ, lut >= 0 ? cubes.get(lut) : null, crop);
                    mk.origin = origin;
                    video.add(mk);
                }
                else video.add(luts.get(lut));
            }
            // «Desenfoque de movimiento»: blended with this piece's earlier frames, coloured, before it is placed (frameEcho.ts)
            if (echo != null) {
                if (small != null && !isSmall) video.add(small);
                JSONArray ej = echo.getJSONArray("echoes");
                double[] ev = new double[ej.length()];
                for (int q = 0; q < ev.length; q++) ev[q] = ej.getDouble(q);
                video.add(new EchoPass(echo.getDouble("base"), ev));
            }
            final MatrixTransformation place;
            if (smp != null) place = animatedTransform(width, height, smp);
            else {
                final Matrix m = leoTransform(width, height, s.optDouble("x", 0), s.optDouble("y", 0), s.optDouble("scale", 1), s.optDouble("rotation", 0));
                place = t -> m;
            }
            if (fsr) {
                Log.i(TAG, "piece " + i + ": FSR, zoom up to " + Math.round(fit * zoom * 100) / 100.0);
                video.add(new FsrPass(width, height, place));
            } else {
                video.add(Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT));
                // (consecutive matrix effects are merged into one GPU pass by Media3, so the logging wrapper is free)
                video.add(logged(place, i, t0));
            }
            // over plain black a fade is just a darker picture (free: merged with the matrix pass); over anything else, real alpha
            if (fades) video.add(isOv || bgFx != null ? new AlphaFade(smp) : animatedColour(smp));
            // «Desenfocar» + blurred Animaciones: the canvas blur(px) of the preview, in output pixels (px given for 1920 wide)
            if (blur > 0 || am != null) {
                video.add(new BlurPass(false, blur, am));
                video.add(new BlurPass(true, blur, am));
            }
            // background (colour / gradient / blurred) where the picture leaves alpha 0, and opacity as real transparency
            if (bgFx != null) video.add(bgFx.composite());
            double segDur = (endMs - startMs) / 1000.0 / speed;
            if (isOv) {
                // a picture-in-picture piece; the texts / stickers of the moments when it is the front-most layer shown
                // are drawn on it (in a transition part they are drawn at the end, over everything)
                final int g = s.optInt("ovG");
                if (op < 0.999) video.add(new AlphaScale((float) op));
                double at0 = partAt[g] + s.optDouble("ovT0");
                if (parts.get(g)[0] >= 0 && ovOn) {
                    OverlayEffect texts = Overlays.effect(at0, at0 + segDur, width, height, ovSpans(ovSubs, partAt, s.optInt("ovL")));
                    if (texts != null) video.add(texts);
                }
                eb.setEffects(new Effects(ImmutableList.of(), video.build()));
                ovItems.add(eb.build());
                ovCost[g] += 0.3 + (endMs - keyBefore(extractors, uri, startMs)) / 1000.0 * 0.33;
                continue;
            }
            // (a full extra GPU pass per frame, ~1–1.5 s of this 22 s project on the S22: only on pieces that show one)
            if (!side && ovOn) {
                if (decoLayer >= 0 && overlaps(decoSpans, outAt, outAt + segDur)) video.add(new BlendOverlay(outAt, decoLayer));
                // (while a picture-in-picture layer shows, that layer draws them: they must be in front of it)
                OverlayEffect texts = Overlays.effect(outAt, outAt + segDur, width, height, ovSpans(ovSubs, partAt, Integer.MAX_VALUE));
                if (texts != null) video.add(texts);
                if (Overlays.any(outAt, outAt + segDur)) for (int l = 0; l < ovBlend; l++) video.add(new BlendOverlay(outAt, blendBase + l));
            }
            if (i < subs.size()) {
                pT0[i] = outAt;
                pDur[i] = segDur;
            }
            outAt += segDur;
            eb.setEffects(new Effects(ImmutableList.of(), video.build()));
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
        // the compositions, one per part (shared by the export and the native preview)
        final boolean anyAudioF = anyAudio;
        final Composition[] comps = new Composition[parts.size()];
        for (int g = 0; g < parts.size(); g++) {
            int[] r = parts.get(g);
            Composition composition;
            if (r[0] < 0) {
                int t = r[1];
                int[] it = trItems[t];
                Log.i(TAG, "part " + g + ": transition " + t + " at " + trAt[t] + " s, " + trDur[t] + " s, pieces " + it[0] + " / " + it[1] + (it[2] >= 0 ? " (before: " + it[2] + ")" : "") + (it[3] >= 0 ? " (after: " + it[3] + ")" : ""));
                EditedMediaItemSequence clock = new EditedMediaItemSequence.Builder(NativeTransition.clock(getContext(), Math.round(trDur[t] * 1000), outFps)).build();
                EditedMediaItemSequence from = it[3] >= 0 ? new EditedMediaItemSequence.Builder(items.get(it[0]), items.get(it[3])).build() : new EditedMediaItemSequence.Builder(items.get(it[0])).build();
                EditedMediaItemSequence to = it[2] >= 0 ? new EditedMediaItemSequence.Builder(items.get(it[2]), items.get(it[1])).build() : new EditedMediaItemSequence.Builder(items.get(it[1])).build();
                ImmutableList.Builder<Effect> fx = ImmutableList.builder();
                final List<List<double[]>> shown = new ArrayList<>();
                // (preview: no clock — a still picture leading CompositionPlayer's sequences slowed its output to a few
                // frames a second on the S22; the outgoing side leads instead)
                List<EditedMediaItemSequence> seqs = new ArrayList<>(preview ? java.util.Arrays.asList(from, to) : java.util.Arrays.asList(clock, from, to));
                if (!preview) seqs.addAll(overlaySequences(g, ovSubs, ovItems, trDur[t], outFps, new int[] { width, height }, shown));
                if (!shown.isEmpty()) Log.i(TAG, "part " + g + ": " + shown.size() + " overlay video layer(s)");
                fx.add(new NativeTransition.Mix(trGlsl[t], trDur[t], shown.size()));
                if (ovOn) {
                    if (decoLayer >= 0 && overlaps(decoSpans, trAt[t], trAt[t] + trDur[t])) fx.add(new BlendOverlay(trAt[t], decoLayer));
                    OverlayEffect texts = Overlays.effect(trAt[t], trAt[t] + trDur[t], width, height, new ArrayList<>());
                    if (texts != null) fx.add(texts);
                    if (Overlays.any(trAt[t], trAt[t] + trDur[t])) for (int l = 0; l < ovBlend; l++) fx.add(new BlendOverlay(trAt[t], blendBase + l));
                }
                composition = new Composition.Builder(seqs)
                    .setVideoCompositorSettings(preview ? NativeTransition.sideBySideNoClock(width, height) : NativeTransition.sideBySide(width, height, shown))
                    .setEffects(new Effects(ImmutableList.of(), fx.build()))
                    .build();
            } else {
                Log.i(TAG, "part " + g + ": pieces " + r[0] + "-" + (r[1] - 1));
                EditedMediaItemSequence seq = new EditedMediaItemSequence.Builder(items.subList(r[0], r[1]).toArray(new EditedMediaItem[0])).build();
                composition = layered(g, seq, ovSubs, ovItems, partAt, outFps, new int[] { width, height }, preview);
                // (sound passed through: the sequence says it has sound, pieces without it get silence. Media3 1.11's
                // Composition-level experimentalSetForceAudioTrack throws with the old sequence builder: since 17 Dec every
                // project with its sound untouched went to the web exporter, 18 Dec)
                if (composition == null) composition = new Composition.Builder(anyAudioF && audioPath == null
                    ? new EditedMediaItemSequence.Builder(ImmutableSet.of(C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_VIDEO)).addItems(items.subList(r[0], r[1])).build()
                    : seq).build();
            }
            comps[g] = composition;
        }
        if (preview) {
            // The native preview plays the main track one unit at a time (a piece, or a transition's part) on two
            // alternating players, and each overlay video track as its own sequence over the whole timeline: no
            // multi-input graph (with one, CompositionPlayer stopped putting out frames on the S22), cuts without the
            // ~200 ms a sequence needs to get its next decoder going.
            final List<Composition> units = new ArrayList<>();
            final List<double[]> spans = new ArrayList<>();
            // what each unit looks like (render cache: an unchanged unit keeps its rendered file)
            final List<String> keys = new ArrayList<>();
            int nPieces = 0;
            for (int g = 0; g < parts.size(); g++) {
                int[] r = parts.get(g);
                if (r[0] < 0) {
                    units.add(sdr(comps[g]));
                    spans.add(new double[] { partAt[g], partAt[g + 1] });
                    int[] it = trItems[r[1]];
                    StringBuilder k = new StringBuilder("tr|" + trGlsl[r[1]].hashCode() + "|" + trDur[r[1]]);
                    for (int q : it) if (q >= 0) k.append('|').append(renderKey(subs.get(q)));
                    // (the piece before / after the transition's: second in its sequence)
                    for (int[] q : new int[][] { { it[0], it[3] }, { it[2], it[1] } })
                        if (q[0] >= 0 && q[1] >= 0) origins[q[1]][0] = Math.round((subs.get(q[0]).getLong("endMs") - subs.get(q[0]).getLong("startMs")) * 1000 / subs.get(q[0]).optDouble("speed", 1));
                    keys.add(k.toString());
                    nPieces += 2;
                } else {
                    // Which pieces share one player (one sequence): measured on the S22 with Media3 1.11 (17 Dec),
                    // a sequence still stalls 100-400 ms at a cut between two VIDEOS (it starts the next decoder
                    // only then), worse than the two alternating players (50-180 ms); between PHOTOS (no decoder)
                    // it is seamless, while the players' swap cost 100-125 ms. So: runs of photos are one unit,
                    // each video its own. (`setprop debug.leo.tune pvunits=seq`: the whole run in one sequence,
                    // `pvunits=piece`: every piece its own unit — for comparing)
                    // With Media3 built with the cut-stall fix (PR #3476, 17 Dec) one sequence is better on most
                    // projects (S22: 13 dic 08:53 34-62 ms vs 109-125, 14 dic 21:30 120-138 vs 201-421), so it is
                    // the default there.
                    String mode = tune("pvunits", getContext().getResources().getBoolean(R.bool.media3_patched) ? "seq" : "photos");
                    List<EditedMediaItem> run = new ArrayList<>();
                    StringBuilder runKey = new StringBuilder("run");
                    double a = -1, b = 0;
                    boolean runPhotos = false;
                    double runSpeed = 1;
                    for (int i = r[0]; i <= r[1]; i++) {
                        boolean end = i == r[1];
                        boolean photo = !end && !subs.get(i).optString("image", "").isEmpty();
                        if (!end && pDur[i] < 0.005) continue;
                        // (a change of speed inside one sequence stalled 440-470 ms on the S22 — «11 dic 21:10», 0.44× → 1×,
                        // 18 Dec: the speed change reconfigures its pipeline — so a new speed starts a new unit, and the
                        // two alternating players take that cut)
                        double sp = end ? 1 : subs.get(i).optDouble("speed", 1);
                        boolean joins = !end && !run.isEmpty() && (mode.equals("seq") && Math.abs(sp - runSpeed) < 1e-6 || (mode.equals("photos") && photo && runPhotos));
                        if (!joins && !run.isEmpty()) {
                            units.add(sdr(new Composition.Builder(new EditedMediaItemSequence.Builder(run).build()).build()));
                            spans.add(new double[] { a, b });
                            keys.add(runKey.toString());
                            runKey = new StringBuilder("run");
                            run = new ArrayList<>();
                            a = -1;
                        }
                        if (end) break;
                        if (a < 0) a = pT0[i];
                        run.add(items.get(i));
                        origins[i][0] = Math.round((pT0[i] - a) * 1e6);
                        runKey.append('|').append(renderKey(subs.get(i)));
                        nPieces++;
                        b = pT0[i] + pDur[i];
                        runPhotos = photo;
                        runSpeed = sp;
                    }
                }
            }
            final List<Composition> tracks = new ArrayList<>();
            int nL = 0;
            for (JSONObject o : ovSubs) nL = Math.max(nL, o.optInt("ovL") + 1);
            final double total = partAt[partAt.length - 1];
            for (int L = 0; L < nL; L++) {
                EditedMediaItemSequence.Builder sb = new EditedMediaItemSequence.Builder(new ArrayList<>());
                double cur = 0;
                boolean any = false;
                for (int k = 0; k < ovSubs.size(); k++) {
                    JSONObject o = ovSubs.get(k);
                    if (o.optInt("ovL") != L) continue;
                    double a0 = partAt[o.optInt("ovG")] + o.getDouble("ovT0"), a1 = partAt[o.optInt("ovG")] + o.getDouble("ovT1");
                    if (a0 - cur > 0.001) gap(sb, a0 - cur, outFps, new int[] { width, height });
                    sb.addItem(ovItems.get(k));
                    origins[subs.size() + k][0] = Math.round(a0 * 1e6);
                    cur = a1;
                    any = true;
                }
                if (!any) continue;
                if (total - cur > 0.001) gap(sb, total - cur, outFps, new int[] { width, height });
                tracks.add(sdr(new Composition.Builder(sb.experimentalSetForceVideoTrack(true).build()).build()));
            }
            if (rebuilding) {
                NativePreview.get(this).swap(units, spans, tracks);
                return;
            }
            lastPreview = call;
            NativePreview.get(this).load(units, spans, tracks, total, width, height, call);
            if (picks.isEmpty() && !needs.isEmpty()) copies().want(needs, needDur, () -> { if (lastPreview == call) rebuildPreview(call); });
            else copies().stop();
            // looks shared by every unit (colour cubes, shaders, background): part of each unit's key
            String look = width + "x" + height + "|" + String.valueOf(call.getData().opt("luts")).hashCode() + "|" + String.valueOf(call.getData().opt("shaders")).hashCode() + "|" + String.valueOf(call.getData().opt("bg")).hashCode();
            List<String> full = new ArrayList<>();
            for (String k : keys) full.add(look + "|" + k);
            if (nPieces > 1) renderMain(units, spans, full, width, height, total);
            return;
        }

        final Job j = new Job();
        j.maxSide = Math.max(width, height);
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
                    ExportService.end(getContext(), false);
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
        // at most `run` parts at a time: as many encoders as before (par); without transitions
        // that's every part at once, as before. (run=3 made the emulator's software encoder fail to configure.)
        final int maxRun = Math.max(1, Integer.parseInt(tune("run", String.valueOf(par))));
        final Transformer[] started = new Transformer[nParts];
        final Runnable[] starters = new Runnable[nParts];
        final List<Integer> queue = new ArrayList<>();
        final int[] lane = { -1 };
        final Runnable startMore = () -> {
            synchronized (queue) {
                int running = 0;
                for (int g = 0; g < nParts; g++) if (started[g] != null && !j.partDone[g]) running++;
                while (running < maxRun && !queue.isEmpty() && !j.finished) {
                    // one lane goes through the output in order (written straight into the final file, its pictures are the
                    // first Leo draws), the other takes the biggest part left
                    int pick = 0;
                    if (lane[0] >= 0 && !j.partDone[lane[0]]) {
                        for (int q = 1; q < queue.size(); q++) if (partCost[queue.get(q)] > partCost[queue.get(pick)]) pick = q;
                    } else lane[0] = queue.get(0);
                    starters[queue.remove(pick)].run();
                    running++;
                }
            }
        };
        j.partDone = new boolean[nParts];
        for (int g = 0; g < nParts; g++) {
            final int gi = g;
            int[] r = parts.get(g);
            final Composition composition = comps[g];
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
                            if (res2.has("path")) toGallery(new File(res2.optString("path")));
                            Log.i(TAG, "DONE + saved at " + ms(t0) + " ms → " + res2.optString("path") + " " + res2.optLong("size"));
                            ExportService.end(getContext(), true);
                            call.resolve(res2);
                        } catch (Throwable e) {
                            Log.e(TAG, "join / save failed", e);
                            for (File f : partFiles) f.delete();
                            if (asm != null) ((File) dest[0]).delete();
                            if (joined != null) joined.delete();
                            ExportService.end(getContext(), false);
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
                    ExportService.end(getContext(), false);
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
                    ExportService.progress(getContext(), p);
                    main.postDelayed(this, 250);
                }
            },
            100
        );
    }

    private Transformer buildTransformer(int bitrate, Job j, androidx.media3.muxer.Muxer.Factory muxer, Transformer.Listener listener) {
        return buildTransformer(bitrate, j, muxer, listener, 0f);
    }

    /** (`gop` > 0: a key frame every `gop` s — the preview's render cache, quick to seek in) */
    private Transformer buildTransformer(int bitrate, Job j, androidx.media3.muxer.Muxer.Factory muxer, Transformer.Listener listener, float gop) {
        // Media3 leaves the decoders at their default (real-time) clock; ask for full speed like the encoder already does
        DefaultDecoderFactory decoders = new DefaultDecoderFactory.Builder(getContext()).setShouldConfigureOperatingRate(tune("rate", "1").equals("1")).build();
        VideoEncoderSettings.Builder enc = new VideoEncoderSettings.Builder().setBitrate(bitrate);
        if (gop > 0) enc.setiFrameIntervalSeconds(gop);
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
            .setAssetLoaderFactory(new DefaultAssetLoaderFactory(getContext(), decoders, Clock.DEFAULT, null, new PhotoLoader(getContext(), j.maxSide * 2)))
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
                    p.put("ovEnd", b - partAt[g] - (b < partAt[g + 1] - 0.001 ? LAST : 0)); // (it goes on in the next part: no early end)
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
    // `size`: between overlay videos it must be as big as they are. When a sequence changes size Media3 throws its textures
    // away, with the video's last frame still on its way to the compositor: one black frame.
    private void gap(EditedMediaItemSequence.Builder b, double secs, double fps, int[] size) throws Exception {
        EditedMediaItem.Builder e = clear(Math.round(secs * 1e6), fps);
        if (size != null) e.setEffects(new Effects(ImmutableList.of(), ImmutableList.of(Presentation.createForWidthAndHeight(size[0], size[1], Presentation.LAYOUT_STRETCH_TO_FIT))));
        b.addItem(e.build());
    }

    private EditedMediaItem.Builder clear(long us, double fps) throws Exception {
        File f = new File(getContext().getCacheDir(), "leo-clear.png");
        if (!f.exists()) {
            Bitmap bm = Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888);
            try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { bm.compress(Bitmap.CompressFormat.PNG, 100, o); }
        }
        return still(Uri.fromFile(f), "image/png", us, fps);
    }

    /** A picture shown for `us` (a photo on the main track, or the clear frame of a gap): Media3 repeats it at `fps`. */
    private static EditedMediaItem.Builder still(Uri uri, String mime, long us, double fps) {
        MediaItem mi = new MediaItem.Builder().setUri(uri).setMimeType(mime).setImageDurationMs(Math.max(1, us / 1000)).build();
        return new EditedMediaItem.Builder(mi).setDurationUs(us).setFrameRate((int) Math.round(fps));
    }

    /**
     * An overlay video is hidden (and the texts go back to the layer behind) one frame before its end: the compositor
     * takes each layer's frame nearest in time, which on the last one can already be the gap after it, without the texts.
     */
    private static final double LAST = 1 / 30.0;

    /** When the overlay layers in front of layer `below` show something: [from, to) in output seconds. */
    private static List<double[]> ovSpans(List<JSONObject> ov, double[] partAt, int below) {
        List<double[]> out = new ArrayList<>();
        for (JSONObject o : ov) {
            if (o.optInt("ovL") >= below) continue;
            double g0 = partAt[o.optInt("ovG")];
            out.add(new double[] { g0 + o.optDouble("ovT0"), g0 + o.optDouble("ovEnd") });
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
    private Composition layered(int g, EditedMediaItemSequence main, List<JSONObject> ovSubs, List<EditedMediaItem> ovItems, double[] partAt, double fps, int[] size, boolean preview) throws Exception {
        final double len = partAt[g + 1] - partAt[g];
        final List<List<double[]>> shown = new ArrayList<>(); // when each overlay sequence shows something
        List<EditedMediaItemSequence> over = overlaySequences(g, ovSubs, ovItems, len, fps, size, shown);
        if (over.isEmpty()) return null;
        List<EditedMediaItemSequence> seqs = new ArrayList<>();
        // the first sequence leads the compositor (its frames set the output's), and one that switches between gaps and
        // videos made the export ~2× slower on the emulator: lead with an always-hidden transparent picture instead
        // (not in the preview: CompositionPlayer's first sequence drives the others, and an image there froze the main
        // track's video on its first frame on the S22)
        final int lead = preview ? 0 : 1;
        if (!preview) {
            EditedMediaItemSequence.Builder d = new EditedMediaItemSequence.Builder(new ArrayList<>());
            gap(d, len, fps, null);
            seqs.add(d.experimentalSetForceVideoTrack(true).build());
        }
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
                if (input < lead) return hidden;
                int k = input - lead;
                if (k >= shown.size()) return plain;
                double t = tUs / 1e6;
                for (double[] sp : shown.get(k)) if (t >= sp[0] - 1e-4 && t < sp[1]) return plain;
                return hidden; // a gap
            }
        };
        Log.i(TAG, "part " + g + ": " + shown.size() + " overlay video layer(s)");
        return new Composition.Builder(seqs).setVideoCompositorSettings(vcs).build();
    }

    /** A part's overlay tracks (front-most first) as sequences with hidden gaps; `shown` gets each one's [t0, t1) in the part's seconds. */
    private List<EditedMediaItemSequence> overlaySequences(int g, List<JSONObject> ovSubs, List<EditedMediaItem> ovItems, double len, double fps, int[] size, List<List<double[]>> shown) throws Exception {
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
                if (a - cur > 0.001) gap(b, a - cur, fps, size);
                b.addItem(ovItems.get(i));
                spans.add(new double[] { a, o.getDouble("ovEnd") });
                cur = e;
            }
            if (b == null) continue;
            if (len - cur > 0.001) gap(b, len - cur, fps, size);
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
                    // the second half shows from its first frame at or after `sync` (the key frame itself is a hair
                    // before it, rounded up): `off` must be that frame's time, or its samples run one frame late
                    off += (firstFrameFrom(ex, uri, sync) / 1000.0 - cur) / 1000.0 / speed;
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
    /** Time (µs) of a source's first video frame at or after `ms`: the key frame before it and a few frames after it
     *  are read (decode order isn't display order), the smallest time not before `ms` wins. */
    private long firstFrameFrom(Map<String, MediaExtractor> open, String uri, long ms) {
        long want = ms * 1000, best = Long.MAX_VALUE;
        try {
            keyBefore(open, uri, ms);
            MediaExtractor e = open.get(uri);
            e.seekTo(want, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            for (int n = 0; n < 24; n++) {
                long t = e.getSampleTime();
                if (t < 0) break;
                if (t >= want && t < best) best = t;
                if (!e.advance()) break;
            }
        } catch (Throwable ignored) {
            // fall back to the cut itself
        }
        return best == Long.MAX_VALUE ? want : best;
    }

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

    /** A source video's whole length (µs), or 0 when unknown. */
    private long sourceDurUs(Map<String, MediaExtractor> open, String uri) {
        try {
            keyBefore(open, uri, 0);
            MediaExtractor e = open.get(uri);
            long d = 0;
            for (int i = 0; i < e.getTrackCount(); i++) {
                MediaFormat f = e.getTrackFormat(i);
                if (f.containsKey(MediaFormat.KEY_DURATION)) d = Math.max(d, f.getLong(MediaFormat.KEY_DURATION));
            }
            return d;
        } catch (Throwable ignored) {
            return 0;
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
        Overlays.finish();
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
            ExportService.end(getContext(), null);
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
