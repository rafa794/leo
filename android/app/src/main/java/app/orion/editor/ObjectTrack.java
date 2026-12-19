package app.orion.editor;

import android.content.Context;
import android.media.Image;
import android.media.MediaExtractor;
import android.net.Uri;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/**
 * «Quitar fondo», Animal u objeto: follows what was tapped through a clip's part of its video (EfficientTAM, etam.h) and
 * keeps its masks in a file, which the preview and the export (RemoveBgPass) and the page (src/lib/objectMask.ts) read.
 * First round: every 2nd picture, forwards and backwards from the tap; its masks can be used at once. Second round: the
 * pictures in between, each looking at both its neighbours (97 % like following every picture, averaging masks 83 %).
 *
 * File (gzip, little endian): "LMK1", int n, double dt (a source frame), a, b (seconds covered), n × double times
 * (source seconds), n × 128 × 128 signed bytes (logits × 127 / 8).
 */
final class ObjectTrack {
    private static final String TAG = "LeoObject";
    static final int L = 128, S = 512;

    static native boolean load(String dir, boolean gpu, String cache);
    static native void unload();
    static native long open(String memFile, boolean part);
    static native void close(long h);
    static native void rewind(long h);
    static native float step(long h, ByteBuffer rgba, int at, int a, int b, float x, float y, ByteBuffer out);
    static native void picture(ByteBuffer y, ByteBuffer u, ByteBuffer v, int ys, int us, int up, int left, int top, int w, int h, int rot, ByteBuffer out);

    interface Events {
        /** the tapped picture's mask, then the first round's */
        void masks(int rev, byte[] file);
        void progress(double p);
    }

    /** (a cache: the page keeps the masks with the project and writes them again, NativeAiPlugin.objectFile) */
    static File file(Context c, String id) {
        File d = new File(c.getCacheDir(), "masks");
        d.mkdirs();
        return new File(d, id.replaceAll("[^A-Za-z0-9_.-]", "_"));
    }

    /** Runs on its own thread; only the model's steps go to RemoveBgPass.RVM. → the finished file. */
    static byte[] run(Context ctx, File models, boolean gpu, String uri, String key, double from, double to, double tapT, float tapX, float tapY, boolean part,
                      AtomicBoolean cancel, AtomicBoolean hold, Events ev) throws Exception {
        long t0 = System.currentTimeMillis();
        List<Double> kept = new ArrayList<>();
        double dt = times(ctx, uri, from, to, tapT, kept);
        final int n = kept.size();
        final double[] t = new double[n];
        int c0 = 0;
        for (int i = 0; i < n; i++) if ((t[i] = kept.get(i)) <= tapT + 0.002) c0 = i;
        final int c = c0;
        String cache = new File(ctx.getFilesDir(), "etam-" + Integer.toHexString(android.os.Build.FINGERPRINT.hashCode()) + ".pipelines").getPath();
        if (!RemoveBgPass.RVM.submit(() -> load(models.getPath(), gpu, cache)).get()) throw new Exception("object model not loaded");
        long t1 = System.currentTimeMillis();
        File mem = new File(ctx.getCacheDir(), "etam-mem.bin");
        final long h = RemoveBgPass.RVM.submit(() -> open(mem.getPath(), part)).get();
        try {
            if (h == 0) throw new Exception("object memory file");
            final byte[][] masks = new byte[n][];
            final int[] done = { 0 };
            ByteBuffer pic = ByteBuffer.allocateDirect(S * S * 4), out = ByteBuffer.allocateDirect(L * L);
            final long[] model = { 0 };
            class Run {
                void one(ByteBuffer rgba, int i, int a, int b, boolean tap) throws Exception {
                    while (hold.get() && !cancel.get()) Thread.sleep(50);
                    if (cancel.get()) throw new Exception("cancelled");
                    long q = System.nanoTime();
                    float s = RemoveBgPass.RVM.submit(() -> step(h, rgba, a < 0 ? i : -1, a, b, tap ? tapX : -1, tap ? tapY : -1, out)).get();
                    if (Float.isNaN(s)) throw new Exception("object model failed");
                    model[0] += System.nanoTime() - q;
                    masks[i] = new byte[L * L];
                    out.rewind();
                    out.get(masks[i]);
                    ev.progress(++done[0] / (n + 1.0));
                }
            }
            final Run r = new Run();
            // 1. forwards from the tap
            final int[] fw = every2nd(c, n - 1, 1);
            decode(ctx, uri, pick(t, fw), cancel, pic, (k) -> {
                r.one(pic, fw[k], -1, -1, k == 0);
                if (k == 0) ev.masks(0, pack(new double[] { t[c] }, new byte[][] { masks[c] }, dt, t[c], t[c]));
            });
            // … then backwards, a handful of pictures at a time (a decoder only goes forwards)
            int[] bw = every2nd(c, 0, -1);
            if (bw.length > 1) {
                RemoveBgPass.RVM.submit(() -> rewind(h)).get();
                final int CH = 20;
                ByteBuffer[] hold20 = new ByteBuffer[Math.min(CH, bw.length - 1)];
                for (int i = 0; i < hold20.length; i++) hold20[i] = ByteBuffer.allocateDirect(S * S * 4);
                for (int o = 1; o < bw.length; o += CH) {
                    int m = Math.min(CH, bw.length - o);
                    int[] some = new int[m]; // increasing times
                    for (int i = 0; i < m; i++) some[i] = bw[o + m - 1 - i];
                    decode(ctx, uri, pick(t, some), cancel, pic, (k) -> {
                        pic.rewind();
                        hold20[k].rewind();
                        hold20[k].put(pic);
                        pic.rewind();
                    });
                    for (int i = m - 1; i >= 0; i--) r.one(hold20[i], some[i], -1, -1, false);
                }
            }
            long t2 = System.currentTimeMillis();
            List<Integer> have = new ArrayList<>(), rest = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                if (masks[i] != null) have.add(i);
                if (masks[i] == null || (i == c && n > 1)) rest.add(i); // (the tapped one was seen alone: again, with its neighbours)
            }
            if (!rest.isEmpty()) {
                int[] hv = ints(have);
                byte[][] hm = new byte[hv.length][];
                for (int i = 0; i < hv.length; i++) hm[i] = masks[hv[i]];
                byte[] f = pack(pick(t, hv), hm, dt, from, to);
                save(ctx, key + ".1", f);
                ev.masks(1, f);
                // 2. the ones in between
                final int[] rs = ints(rest);
                decode(ctx, uri, pick(t, rs), cancel, pic, (k) -> {
                    int a = -1, b = -1;
                    for (int x : hv) if (x < rs[k]) a = x; else if (x > rs[k] && b < 0) b = x;
                    r.one(pic, rs[k], a < 0 ? b : a, b < 0 ? a : b, false);
                });
            }
            byte[] f = pack(t, masks, dt, from, to);
            save(ctx, key + ".2", f);
            Log.i(TAG, n + " pictures, gpu " + gpu + ": load " + (t1 - t0) + " ms, first round " + (t2 - t1) + ", second " + (System.currentTimeMillis() - t2)
                + " ms, model " + model[0] / 1_000_000 / Math.max(1, n) + " ms a picture, file " + f.length / 1024 + " KB");
            return f;
        } finally {
            RemoveBgPass.RVM.submit(() -> { if (h != 0) close(h); unload(); }).get();
            mem.delete();
        }
    }

    /** from, from ± 2, … and always the last one (`to`) */
    private static int[] every2nd(int from, int to, int dir) {
        List<Integer> l = new ArrayList<>();
        for (int i = from; dir > 0 ? i <= to : i >= to; i += 2 * dir) l.add(i);
        if (l.get(l.size() - 1) != to) l.add(to);
        return ints(l);
    }

    private static int[] ints(List<Integer> l) {
        int[] o = new int[l.size()];
        for (int i = 0; i < o.length; i++) o[i] = l.get(i);
        return o;
    }

    private static double[] pick(double[] t, int[] at) {
        double[] o = new double[at.length];
        for (int i = 0; i < o.length; i++) o[i] = t[at[i]];
        return o;
    }

    /** The real times of the frames between from and to (about 30 a second at most, the tapped one among them); → a frame's length. */
    private static double times(Context ctx, String uri, double from, double to, double tap, List<Double> out) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        List<Double> all = new ArrayList<>();
        try {
            ex.setDataSource(ctx, Uri.parse(uri), null);
            ex.selectTrack(SmoothSlow.probe(ctx, uri).track);
            ex.seekTo(Math.round(from * 1e6), MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            for (long p; (p = ex.getSampleTime()) >= 0 && p <= to * 1e6 + 1_000_000; ) {
                all.add(p / 1e6);
                if (!ex.advance()) break;
            }
        } finally {
            ex.release();
        }
        if (all.isEmpty()) throw new Exception("no pictures");
        all.sort(null);
        double[] d = new double[Math.max(1, all.size() - 1)];
        d[0] = 1 / 30.0;
        for (int i = 0; i + 1 < all.size(); i++) d[i] = all.get(i + 1) - all.get(i);
        Arrays.sort(d);
        double dt = Math.max(0.001, d[d.length / 2]);
        int a = 0, b = 0, c = 0;
        for (int i = 0; i < all.size(); i++) {
            if (all.get(i) <= from + 0.001) a = i;
            if (all.get(i) <= to + 0.001) b = i;
            if (all.get(i) <= tap + 0.002) c = i;
        }
        c = Math.max(a, Math.min(b, c));
        int every = Math.max(1, (int) Math.round(1 / 30.0 / dt));
        for (int i = a + (c - a) % every; i <= b; i += every) out.add(all.get(i));
        return dt;
    }

    private interface Got { void pic(int k) throws Exception; }

    private static void decode(Context ctx, String uri, double[] t, AtomicBoolean cancel, ByteBuffer pic, Got got) throws Exception {
        NativeVisionPlugin.decode(ctx, uri, t, 100, cancel::get, (k, im, rot) -> {
            if (im != null) { // (null = past the end: the picture before stays)
                Image.Plane[] p = im.getPlanes();
                android.graphics.Rect r = im.getCropRect();
                picture(p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), p[0].getRowStride(), p[1].getRowStride(), p[1].getPixelStride(), r.left, r.top, r.width(), r.height(), rot, pic);
            }
            got.pic(k);
        });
    }

    private static byte[] pack(double[] t, byte[][] m, double dt, double a, double b) throws Exception {
        ByteBuffer o = ByteBuffer.allocate(32 + t.length * (8 + L * L)).order(ByteOrder.LITTLE_ENDIAN);
        o.put("LMK1".getBytes()).putInt(t.length).putDouble(dt).putDouble(a).putDouble(b);
        for (double x : t) o.putDouble(x);
        for (byte[] x : m) o.put(x);
        ByteArrayOutputStream z = new ByteArrayOutputStream();
        try (GZIPOutputStream g = new GZIPOutputStream(z)) { g.write(o.array()); }
        return z.toByteArray();
    }

    static void save(Context ctx, String id, byte[] f) throws Exception {
        File to = file(ctx, id), part = new File(to.getPath() + ".part");
        try (FileOutputStream o = new FileOutputStream(part)) { o.write(f); }
        if (!part.renameTo(to)) throw new Exception("mask not saved");
    }

    /** A clip's masks, read whole; the same look-up and edge as src/lib/objectMask.ts (keep the two alike). */
    static final class Masks {
        final double[] t;
        final double dt;
        private final byte[] m;
        private final int off;

        Masks(File f) throws Exception {
            try (InputStream in = new GZIPInputStream(new FileInputStream(f), 1 << 16)) {
                ByteArrayOutputStream o = new ByteArrayOutputStream(1 << 20);
                byte[] buf = new byte[1 << 16];
                for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
                m = o.toByteArray();
            }
            ByteBuffer b = ByteBuffer.wrap(m).order(ByteOrder.LITTLE_ENDIAN);
            if (b.getInt() != 0x314b4d4c) throw new Exception("not a mask file");
            int n = b.getInt();
            dt = b.getDouble();
            t = new double[n];
            for (int i = 0; i < n; i++) t[i] = b.getDouble(32 + i * 8);
            off = 32 + n * 8;
        }

        /** The time of the first source frame at or after `s`: what a piece that starts at `s` shows first. */
        double firstFrom(double s) {
            for (double x : t) if (x >= s - 0.0005) return x - Math.floor((x - s + 0.0005) / dt) * dt;
            return s;
        }

        /** The object's alpha at source time s, w × h bytes. */
        void alpha(double s, ByteBuffer out, int w, int h) {
            int i = Arrays.binarySearch(t, s + 0.002);
            if (i < 0) i = Math.max(0, -i - 2);
            float f = 0;
            if (i + 1 < t.length) {
                double gap = t[i + 1] - t[i];
                if (gap > 1.5 * dt) f = (float) Math.max(0, Math.min(1, Math.floor((s - t[i]) / dt + 0.1) * dt / gap));
            }
            int a = off + i * L * L, b = f > 0 ? a + L * L : a;
            int[] x0 = new int[w];
            float[] xf = new float[w];
            for (int x = 0; x < w; x++) {
                float q = Math.max(0, Math.min(L - 1.001f, (x + 0.5f) / w * L - 0.5f));
                x0[x] = (int) q;
                xf[x] = q - x0[x];
            }
            float[] line = new float[L];
            byte[] row = new byte[w];
            out.clear();
            for (int y = 0; y < h; y++) {
                float q = Math.max(0, Math.min(L - 1.001f, (y + 0.5f) / h * L - 0.5f));
                int y0 = (int) q * L;
                float yf = q - (int) q;
                for (int x = 0; x < L; x++) {
                    float u = m[a + y0 + x] * (1 - yf) + m[a + y0 + L + x] * yf;
                    if (f > 0) u = u * (1 - f) + (m[b + y0 + x] * (1 - yf) + m[b + y0 + L + x] * yf) * f;
                    line[x] = u * (8 / 127f);
                }
                for (int x = 0; x < w; x++) {
                    float v = line[x0[x]] * (1 - xf[x]) + line[x0[x] + 1] * xf[x];
                    v = Math.max(0, Math.min(1, v / 2 + 0.5f));
                    row[x] = (byte) (v * v * (3 - 2 * v) * 255 + 0.5f);
                }
                out.put(row);
            }
            out.rewind();
        }
    }
}
