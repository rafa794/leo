package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The OpenCV video analyses as native jobs (block 3 of docs/agents/native-inventory.md; sums in leocv.cpp): the camera
 * motion of the Estabilizador, and the box tracker of Seguimiento and «Seguir cámara». One pass of the hardware
 * decoder, only numbers come out. Same pipelines and result formats as src/ai/stabilize.worker.ts / tracking.ts.
 */
final class CvTrack {
    static final boolean LIB;
    static {
        boolean ok = false;
        try { System.loadLibrary("leocv"); ok = true; } catch (Throwable e) { android.util.Log.w("LeoCv", "no leocv: " + e); }
        LIB = ok;
    }

    private static native long stabOpen(int w, int h, int n, boolean gpu);
    private static native boolean stabOnGpu(long h);
    private static native void stabClose(long h);
    private static native void stabFrame(long h, int k, ByteBuffer y, ByteBuffer u, ByteBuffer v, int[] geo);
    private static native float[] stabEnd(long h);
    private static native long trackOpen(int w, int h);
    private static native void trackClose(long h);
    private static native void trackFrame(long h, ByteBuffer y, ByteBuffer u, ByteBuffer v, int[] geo, float[] m, int at, float[] crop, ByteBuffer rgba);
    private static native float[] trackRun(long h, int anchor, float[] box, boolean scale, AtomicBoolean cancel);

    /** cancel = stop now; hold = wait (the user is playing or dragging: the decoder is for the preview) */
    static final class Control {
        final AtomicBoolean cancel = new AtomicBoolean(), hold = new AtomicBoolean();
        void check() throws Exception {
            while (hold.get() && !cancel.get()) Thread.sleep(30);
            if (cancel.get()) throw new Exception("cancelled");
        }
    }

    interface Sink { void image(int k, Image im, int rot) throws Exception; }
    interface Progress { void at(double p); }

    /**
     * For each time (seconds, increasing), the picture SHOWN then: the last one that starts at or before it (what the page's
     * decoder gives; NativeVisionPlugin.decode takes the first one after it, which can be a frame off in phone videos, whose
     * frames aren't evenly spaced: a jump in the camera path).
     */
    static void decode(Context ctx, SmoothSlow.Probe pr, String uri, double[] times, Control c, Sink sink) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        MediaCodec dec = null;
        try {
            ex.setDataSource(ctx, Uri.parse(uri), null);
            ex.selectTrack(pr.track);
            ex.seekTo(us(times[0]), MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            MediaFormat f = ex.getTrackFormat(pr.track);
            f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            dec = MediaCodec.createDecoderByType(f.getString(MediaFormat.KEY_MIME));
            dec.configure(f, null, null, 0);
            dec.start();
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            final long lastUs = us(times[times.length - 1]);
            boolean inDone = false;
            int k = 0, held = -1;
            long moved = System.currentTimeMillis();
            while (k < times.length) {
                if (c.hold.get()) { c.check(); moved = System.currentTimeMillis(); }
                if (c.cancel.get()) throw new Exception("cancelled");
                // (as much as it takes: the decoder works ahead while the previous picture is looked at)
                for (int ii; !inDone && (ii = dec.dequeueInputBuffer(0)) >= 0; ) {
                    int n = ex.readSampleData(dec.getInputBuffer(ii), 0);
                    long pt = ex.getSampleTime();
                    if (n < 0 || pt > lastUs + 1_000_000) {
                        dec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                        inDone = true;
                    } else {
                        dec.queueInputBuffer(ii, 0, n, pt, 0);
                        ex.advance();
                    }
                }
                int oi = dec.dequeueOutputBuffer(info, 5000);
                if (oi < 0) {
                    if (System.currentTimeMillis() - moved > 15_000) throw new Exception("the decoder doesn't answer");
                    continue;
                }
                moved = System.currentTimeMillis();
                boolean eos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                if (info.size > 0) {
                    if (held >= 0) {
                        Image im = null;
                        while (k < times.length && info.presentationTimeUs > us(times[k])) {
                            if (im == null) im = image(dec, held);
                            sink.image(k++, im, pr.rot);
                        }
                        dec.releaseOutputBuffer(held, false);
                    }
                    held = oi;
                } else dec.releaseOutputBuffer(oi, false);
                if (eos) break;
            }
            if (k < times.length) {
                if (held < 0) throw new Exception("no pictures");
                Image im = image(dec, held);
                while (k < times.length) sink.image(k++, im, pr.rot);
            }
        } finally {
            if (dec != null) try { dec.stop(); } catch (Exception ignored) {} finally { dec.release(); }
            ex.release();
        }
    }

    private static Image image(MediaCodec dec, int i) throws Exception {
        Image im = dec.getOutputImage(i);
        if (im == null) throw new Exception("no readable picture");
        return im;
    }

    /** (1 ms of slack: times are sums of fractions) */
    private static long us(double t) { return Math.round(t * 1e6) + 1000; }

    private static int[] geo(Image im, int rot) {
        Image.Plane[] p = im.getPlanes();
        android.graphics.Rect c = im.getCropRect();
        return new int[] { p[0].getRowStride(), p[1].getRowStride(), p[0].getPixelStride(), p[1].getPixelStride(), c.left, c.top, c.width(), c.height(), rot };
    }

    static final class Stab { double dt, aspect; int n, w, h, missed; boolean gpu; float[] motion; }

    /** The camera motion between samples (at most 30 a second) from `from` to `to`, source seconds. NaN = not measured. */
    static Stab stabilize(Context ctx, String uri, double from, double to, boolean gpu, Control c, Progress pg) throws Exception {
        SmoothSlow.Probe pr = SmoothSlow.probe(ctx, uri);
        boolean turn = pr.rot == 90 || pr.rot == 270;
        int w = pr.fmt.getInteger(MediaFormat.KEY_WIDTH), h = pr.fmt.getInteger(MediaFormat.KEY_HEIGHT);
        int dw = turn ? h : w, dh = turn ? w : h;
        double fps = rate(ctx, uri, pr.track);
        Stab s = new Stab();
        s.dt = 1.0 / Math.max(1, Math.min(30, Math.round(fps)));
        s.aspect = dw / (double) dh;
        s.w = 640;
        s.h = Math.max(2, (int) Math.round(640.0 * dh / dw / 2) * 2);
        s.n = Math.max(2, (int) Math.floor((to - from) / s.dt) + 1);
        double[] times = new double[s.n];
        // (a quarter frame in, so rounding never lands on the previous frame)
        for (int k = 0; k < s.n; k++) times[k] = from + k * s.dt + 0.25 / fps;
        long st = stabOpen(s.w, s.h, s.n, gpu);
        try {
            decode(ctx, pr, uri, times, c, (k, im, rot) -> {
                Image.Plane[] p = im.getPlanes();
                stabFrame(st, k, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), geo(im, rot));
                pg.at((k + 1) / (double) s.n);
            });
            s.motion = stabEnd(st);
            s.gpu = stabOnGpu(st);
            for (int k = 0; k < s.n; k++) if (Float.isNaN(s.motion[k * 4])) s.missed++;
        } finally {
            stabClose(st);
        }
        return s;
    }

    /** Frames a second of the first 120 ones. */
    private static double rate(Context ctx, String uri, int track) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(ctx, Uri.parse(uri), null);
            ex.selectTrack(track);
            long a = Long.MAX_VALUE, b = Long.MIN_VALUE;
            int n = 0;
            for (; n < 120; n++) {
                long t = ex.getSampleTime();
                if (t < 0) break;
                a = Math.min(a, t);
                b = Math.max(b, t);
                if (!ex.advance()) { n++; break; }
            }
            return n > 1 && b > a ? (n - 1) * 1e6 / (b - a) : 30;
        } finally {
            ex.release();
        }
    }

    /** A stretch of one video: for its pictures `first`…, the source times, where each is drawn (6 numbers), its crop. */
    static final class Part { String uri; int first; double[] times; float[] m; float[] crop; }
    interface Look { void at(int k, Bitmap picture) throws Exception; }
    private static final class Seen { final int k; final Bitmap b; Seen(int k, Bitmap b) { this.k = k; this.b = b; } }

    /**
     * The box followed through the parts' pictures drawn at w × h → n × [cx, cy, w, h, confidence]. `look` (may be null): every
     * `every`th picture in colour, on the caller's thread, while another one decodes and follows.
     */
    static float[] track(Context ctx, Part[] parts, int n, int w, int h, int anchor, float[] box, boolean scale, int every, Look look, Control c, Progress pg) throws Exception {
        if (look == null) return follow(ctx, parts, n, w, h, anchor, box, scale, every, null, c, pg);
        final java.util.concurrent.LinkedBlockingQueue<Seen> q = new java.util.concurrent.LinkedBlockingQueue<>();
        final int all = (n + every - 1) / every;
        final int[] seen = { 0 };
        java.util.concurrent.FutureTask<float[]> job = new java.util.concurrent.FutureTask<>(() -> {
            try {
                // (the card shows the slower of the two: the detector)
                return follow(ctx, parts, n, w, h, anchor, box, scale, every, q, c, (p) -> {});
            } finally {
                q.add(new Seen(-1, null));
            }
        });
        Thread t = new Thread(job, "leo-cv");
        t.start();
        try {
            for (Seen s; (s = q.take()).k >= 0; ) {
                c.check();
                look.at(s.k, s.b);
                s.b.recycle();
                pg.at(0.98 * ++seen[0] / all);
            }
            return job.get();
        } catch (java.util.concurrent.ExecutionException e) {
            throw e.getCause() instanceof Exception ? (Exception) e.getCause() : e;
        } catch (Exception e) {
            c.cancel.set(true); // (the other half stops too)
            throw e;
        } finally {
            t.join();
        }
    }

    private static float[] follow(Context ctx, Part[] parts, int n, int w, int h, int anchor, float[] box, boolean scale, int every, java.util.Queue<Seen> seen, Control c, Progress pg) throws Exception {
        long t = trackOpen(w, h);
        ByteBuffer rgba = seen == null ? null : ByteBuffer.allocateDirect(w * h * 4);
        try {
            for (Part a : parts)
                decode(ctx, SmoothSlow.probe(ctx, a.uri), a.uri, a.times, c, (k, im, rot) -> {
                    Image.Plane[] p = im.getPlanes();
                    boolean see = seen != null && (a.first + k) % every == 0;
                    trackFrame(t, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), geo(im, rot), a.m, k * 6, a.crop, see ? rgba : null);
                    if (see) {
                        rgba.rewind();
                        Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                        b.copyPixelsFromBuffer(rgba);
                        seen.add(new Seen(a.first + k, b));
                    }
                    pg.at(0.9 * (a.first + k + 1) / n);
                });
            c.check();
            float[] r = trackRun(t, anchor, box, scale, c.cancel);
            if (r == null) throw new Exception("cancelled");
            return r;
        } finally {
            trackClose(t);
        }
    }
}
