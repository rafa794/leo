package app.orion.editor;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Log;
import androidx.media3.common.OverlaySettings;
import androidx.media3.effect.BitmapOverlay;
import androidx.media3.effect.OverlayEffect;
import androidx.media3.effect.StaticOverlaySettings;
import androidx.media3.effect.TextureOverlay;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Everything drawn over the video (texts, captions, stickers, avatars, effect decorations): see nativeOverlays.ts. Each
 * clip is a layer of pictures with a place and a time; moving, scaling, turning and fading them is the GPU's job.
 * The pictures arrive while the video exports, so a frame that gets ahead waits for its own.
 */
final class Overlays {
    private Overlays() {}

    /** One picture of a layer: where it is in the pictures file, when it shows and where it goes. */
    static final class Pic {
        final String file;
        final long off;
        final int len, layer, blend;
        /** shown from t0 to t1 (output s); its top-left corner at (x, y) output px */
        final double t0, t1, x, y;
        /** animated: the pivot (output px) and, every 1/kf s from t0, [alpha, sx, sy, degrees, dx, dy]; or null */
        final double px, py, kf;
        final double[] k;

        Pic(File dir, JSONObject o) throws Exception {
            file = new File(dir, o.getString("file")).getPath();
            off = o.optLong("off", 0);
            len = o.optInt("len", 0);
            layer = o.optInt("layer", 0);
            blend = o.optInt("blend", 0);
            t0 = o.getDouble("t0");
            t1 = o.getDouble("t1");
            x = o.optDouble("x", 0);
            y = o.optDouble("y", 0);
            px = o.optDouble("px", 0);
            py = o.optDouble("py", 0);
            kf = o.optDouble("kf", 30);
            JSONArray a = o.optJSONArray("k");
            k = a == null || a.length() < 6 ? null : new double[a.length()];
            for (int i = 0; k != null && i < k.length; i++) k[i] = a.getDouble(i);
        }

        /** the same image (clips and repeated sticker frames share them) */
        boolean samePicture(Pic o) {
            return o != null && off == o.off && len == o.len && file.equals(o.file);
        }

        /** `premultiplied` false for Media3's overlay shader, which multiplies by alpha itself */
        Bitmap bitmap(boolean premultiplied) {
            try (RandomAccessFile r = new RandomAccessFile(file, "r")) {
                byte[] buf = new byte[len];
                r.seek(off);
                r.readFully(buf);
                BitmapFactory.Options o = new BitmapFactory.Options();
                o.inPremultiplied = premultiplied;
                return BitmapFactory.decodeByteArray(buf, 0, len, o);
            } catch (IOException e) {
                Log.w("LeoNative", "overlay read " + e);
                return null;
            }
        }
    }

    /** layer → its pictures in time order */
    private static final Map<Integer, List<Pic>> layers = new HashMap<>();
    /** [from, to, number of layers]: where something will be shown */
    private static final List<double[]> spans = new ArrayList<>();
    private static double until = Double.MAX_VALUE;
    private static File dir;
    private static long waited;

    /** `deco`: effect decorations (REC, VHS…) come too, on their own layer without a span: with nothing else the GPU
     *  didn't wait for them and the first seconds went out without (18 Dec) */
    static void start(File cache, JSONArray sp, boolean deco) throws Exception {
        synchronized (layers) {
            layers.clear();
            spans.clear();
            for (int i = 0; i < sp.length(); i++) {
                JSONArray s = sp.getJSONArray(i);
                spans.add(new double[] { s.getDouble(0), s.getDouble(1), s.optDouble(2, 1) });
            }
            dir = cache;
            waited = 0;
            until = spans.isEmpty() && !deco ? Double.MAX_VALUE : -1;
        }
    }

    /** More pictures: every one shown before `upTo` (output s) is here. */
    static void add(JSONArray items, double upTo) throws Exception {
        synchronized (layers) {
            for (int i = 0; i < items.length(); i++) {
                Pic p = new Pic(dir, items.getJSONObject(i));
                layers.computeIfAbsent(p.layer, (n) -> new ArrayList<>()).add(p);
            }
            until = Math.max(until, upTo);
            layers.notifyAll();
        }
    }

    static void finish() {
        synchronized (layers) {
            until = Double.MAX_VALUE;
            Log.i("LeoNative", "overlays: the GPU waited " + waited + " ms for pictures");
            layers.notifyAll();
        }
    }

    static boolean any(double from, double to) {
        for (double[] s : spans) if (s[1] > from && s[0] < to) return true;
        return false;
    }

    /** The picture of a layer shown at `at`, waiting (on the GL thread) until Leo has drawn that far; `from` = the caller's place in the list. */
    static Pic at(double at, int[] from, int layer) {
        synchronized (layers) {
            long start = System.currentTimeMillis();
            while (at >= until && System.currentTimeMillis() < start + 30000) { // Leo stuck: go on without them rather than hang
                try {
                    layers.wait(50);
                } catch (InterruptedException e) {
                    return null;
                }
            }
            waited += System.currentTimeMillis() - start;
            List<Pic> list = layers.get(layer);
            if (list == null) return null;
            // times only grow within a piece: start looking where the last one was
            int i = Math.min(from[0], list.size());
            if (i > 0 && list.get(i - 1).t0 > at + 1e-6) i = 0; // went back in time (restart)
            for (; i < list.size() && list.get(i).t0 <= at; i++)
                if (at < list.get(i).t1) {
                    from[0] = i;
                    return list.get(i);
                }
            from[0] = i;
            return null;
        }
    }

    /**
     * The layers shown between two output times as one GPU pass, or null when there are none. `mute`: stretches
     * ([from, to) output s) when a picture-in-picture video in front draws them instead.
     */
    static OverlayEffect effect(double from, double to, int W, int H, List<double[]> mute) {
        int n = 0;
        for (double[] s : spans) if (s[1] > from && s[0] < to) n = Math.max(n, (int) s[2]);
        if (n == 0) return null;
        ImmutableList.Builder<TextureOverlay> all = ImmutableList.builder();
        for (int l = 0; l < n; l++) all.add(new Layer(from, W, H, l, mute));
        return new OverlayEffect(all.build());
    }

    private static float clamp1(double v) {
        return (float) Math.max(-1, Math.min(1, v));
    }

    private static final class Layer extends BitmapOverlay {
        private static final OverlaySettings PLAIN = new StaticOverlaySettings.Builder().build();
        private final Bitmap none = Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888);
        private final double from;
        private final int W, H, layer;
        private final List<double[]> mute;
        private final int[] idx = { 0 };
        private long base = Long.MIN_VALUE;
        private Pic cur;
        private Bitmap bmp = none;
        private OverlaySettings place = PLAIN;

        Layer(double from, int W, int H, int layer, List<double[]> mute) {
            this.from = from;
            this.W = W;
            this.H = H;
            this.layer = layer;
            this.mute = mute;
        }

        @Override
        public Bitmap getBitmap(long t) {
            if (base == Long.MIN_VALUE || t < base) base = t;
            double at = from + (t - base) / 1e6 + 1e-4;
            place = PLAIN;
            for (double[] m : mute) if (at >= m[0] && at < m[1]) return none;
            Pic e = at(at, idx, layer);
            if (e == null) return none;
            if (!e.samePicture(cur)) {
                Bitmap b = e.bitmap(false);
                if (b == null) return none;
                bmp = b;
                cur = e;
            }
            if (e.k == null) {
                // it keeps its pixel size; its top-left corner goes to (x, y)
                place = new StaticOverlaySettings.Builder()
                    .setOverlayFrameAnchor(-1f, 1f)
                    .setBackgroundFrameAnchor(clamp1(2 * e.x / W - 1), clamp1(1 - 2 * e.y / H))
                    .build();
                return bmp;
            }
            // the pivot moved, scaled, turned and faded
            int f = Math.max(0, Math.min(e.k.length / 6 - 1, (int) Math.floor((at - e.t0) * e.kf + 1e-3))) * 6;
            place = new StaticOverlaySettings.Builder()
                .setAlphaScale((float) Math.max(0, Math.min(1, e.k[f])))
                .setScale((float) Math.max(1e-3, e.k[f + 1]), (float) Math.max(1e-3, e.k[f + 2]))
                .setRotationDegrees((float) -e.k[f + 3])
                .setOverlayFrameAnchor(clamp1(2 * (e.px - e.x) / bmp.getWidth() - 1), clamp1(1 - 2 * (e.py - e.y) / bmp.getHeight()))
                .setBackgroundFrameAnchor(clamp1(2 * (e.px + e.k[f + 4]) / W - 1), clamp1(1 - 2 * (e.py + e.k[f + 5]) / H))
                .build();
            return bmp;
        }

        @Override
        public OverlaySettings getOverlaySettings(long t) {
            return place;
        }
    }
}
