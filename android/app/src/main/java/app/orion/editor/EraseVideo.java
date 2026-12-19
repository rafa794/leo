package app.orion.editor;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import java.io.File;
import java.nio.ByteBuffer;
import java.util.ArrayDeque;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * «Borrar en vídeo» as one native job (block 4 of docs/agents/native-inventory.md): the same as eraseInVideo in
 * src/lib/objectRemoval.ts with no picture crossing the bridge. MediaCodec decodes seconds a…b, LaMa (lama.cpp, on the GPU)
 * fills the painted area in the pictures where it changed, MediaCodec encodes, the sound is copied as it is. The next pictures
 * are read while the GPU fills one. With a moving camera the hole takes the real background seen in other pictures and LaMa
 * only draws what is never seen (RealBackground / realbg.cpp): three passes; pictures and their order: `Shot` waits in a line until its fill is ready.
 */
final class EraseVideo {
    static native boolean load(String param, String bin, String cache, boolean gpu);
    static native void unload();
    private static native long open(int w, int h, int rot, boolean bt709, boolean full, int[] box, int frames, int fills);
    private static native void close(long j);
    private static native boolean plan(long j, int[] crop, byte[] small, byte[] soft, byte[] ring);
    private static native void take(long j, int k, ByteBuffer y, ByteBuffer u, ByteBuffer v, int[] geo);
    private static native float change(long j, int k);
    private static native void filled(long j);
    private static native int run(long j, int k, int fill);
    private static native void region(long j, int[] crop, byte[] soft);
    private static native void regionOut(long j, int k, ByteBuffer rgb);
    private static native void regionIn(long j, int fill, ByteBuffer rgb);
    private static native void planes(long j, int k, long[] yuv);
    private static native void colours(long j, float[] c);
    private static native void boxIn(long j, int fill, ByteBuffer yuv, int[] box);
    private static native int draw(ByteBuffer rgb, ByteBuffer hole, int w, int h, int side);
    private static native void put(long j, int k, int fill, ByteBuffer y, ByteBuffer u, ByteBuffer v, int[] geo);

    /** Where the model looks (x, y, w, h, its side) and the masks, made by the page (erasePlan in objectRemoval.ts). */
    static final class Plan { int[] crop; byte[] small, soft, ring; }
    static final class Stats { int filled, reused, side; boolean real; double ms, modelMs; }

    /** Pictures waiting for their fill, and fills alive at once. */
    private static final int LINE = 8;
    /** first pass of the real background: pictures on the way at once (≤ the job's LINE + 1 slots, ≤ realbg's RING - 2) */
    private static final int FLY = 6;
    private static final int STILL = 512;
    /** More fills than this = the camera (or what's behind) moves: the quick plan. */
    private static final int STEADY_FILLS = 10;

    private static final class Shot { int k, fill; double t; Future<Integer> job; }
    private interface Sink { boolean picture(Image im, double t) throws Exception; }

    /** model 0 = not loaded, 1 = processor, 2 = GPU. Only touched on RemoveBgPass.RVM's thread. */
    private static int model = 0;
    /** the real background's picture work on the GPU (false: `orion.cvCpu`, like the stabiliser) */
    static volatile boolean gpuCv = true;
    /** (timings for the log, ns) */
    private static final java.util.concurrent.atomic.AtomicLongArray NS = new java.util.concurrent.atomic.AtomicLongArray(9);
    private static long ns() { return System.nanoTime(); }

    static void ready(File param, File bin, File cache, boolean gpu) throws Exception {
        final int want = gpu ? 2 : 1;
        boolean ok = RemoveBgPass.RVM.submit(() -> {
            if (model == want) return true;
            long t = System.nanoTime();
            model = load(param.getPath(), bin.getPath(), cache.getPath(), gpu) ? want : 0;
            android.util.Log.i("LeoErase", "model on the " + (gpu ? "GPU" : "processor") + ": " + (System.nanoTime() - t) / 1000000 + " ms");
            return model == want;
        }).get();
        if (!ok) throw new Exception("model not loaded");
    }
    static void free() { RemoveBgPass.RVM.execute(() -> { if (model != 0) unload(); model = 0; }); }

    static Stats run(Context ctx, String uri, int w, int h, double a, double b, int[] box, float same, Plan steady, Plan moving, Plan real,
                     File out, CvTrack.Control c, CvTrack.Progress pg) throws Exception {
        SmoothSlow.Probe p0 = SmoothSlow.probe(ctx, uri);
        if (!deep(p0.fmt)) return job(ctx, uri, p0, uri, a, b, w, h, a, b, box, same, steady, moving, real, out, c, pg);
        // HDR / 10 bit (camera clips with HDR10+ on): the pictures become ordinary first, as the export does (Media3's
        // OpenGL tone map), so the result looks like the exported video; the job reads that copy from 0, the sound from the clip
        File sdr = new File(out.getPath() + ".sdr.mp4");
        try {
            long q = System.nanoTime();
            toSdr(ctx, uri, Math.round(a * 1e6), Math.round(b * 1e6), sdr, c, (p) -> pg.at(0.15 * p));
            android.util.Log.i("LeoErase", String.format(java.util.Locale.ROOT, "HDR made ordinary: %d ms, %d KB", (System.nanoTime() - q) / 1000000, sdr.length() / 1024));
            String u = Uri.fromFile(sdr).toString();
            return job(ctx, u, SmoothSlow.probe(ctx, u), uri, a, b, w, h, 0, b - a, box, same, steady, moving, real, out, c, (p) -> pg.at(0.15 + 0.85 * p));
        } finally {
            sdr.delete();
        }
    }

    /** the job on `uri` (a…b, its probe pr); the sound from src (sa…sb). The GPU failing in the real background → all of it on the processor */
    private static Stats job(Context ctx, String uri, SmoothSlow.Probe pr, String src, double sa, double sb, int w, int h, double a, double b, int[] box, float same,
                             Plan steady, Plan moving, Plan real, File out, CvTrack.Control c, CvTrack.Progress pg) throws Exception {
        if (gpuCv && real != null) try { return job(ctx, uri, pr, src, sa, sb, w, h, a, b, box, same, steady, moving, real, out, c, pg, true); } catch (Exception x) {
            if (c.cancel.get() || !"gpu".equals(x.getMessage())) throw x;
            android.util.Log.w("LeoErase", "real background: the GPU failed, again on the processor");
        }
        return job(ctx, uri, pr, src, sa, sb, w, h, a, b, box, same, steady, moving, real, out, c, pg, false);
    }
    private static Stats job(Context ctx, String uri, SmoothSlow.Probe pr, String src, double sa, double sb, int w, int h, double a, double b, int[] box, float same,
                             Plan steady, Plan moving, Plan real, File out, CvTrack.Control c, CvTrack.Progress pg, final boolean gpu) throws Exception {
        long t0 = System.nanoTime();
        Stats st = new Stats();
        final long saUs = Math.round(sa * 1e6), sbUs = Math.round(sb * 1e6);
        boolean turn = pr.rot == 90 || pr.rot == 270;
        final long aUs = Math.round(a * 1e6), bUs = Math.round(b * 1e6);
        final long[] job = { 0 };
        final int[] size = new int[2];
        final MediaFormat[] look = { null };
        final ArrayDeque<Shot> line = new ArrayDeque<>();
        final long[] bg = { 0 };
        final ExecutorService pool = Executors.newFixedThreadPool(6), gl = Executors.newSingleThreadExecutor(); // (gl: the real background's GPU context)
        final int[] hb = new int[4]; // the box of the region it gives back
        MediaExtractor aex = new MediaExtractor();
        MediaCodec enc = null;
        MediaMuxer mux = null;
        try {
            // how many pictures need a fill? (stops as soon as it's clearly a moving one)
            for (int i = 0; i < 9; i++) NS.set(i, 0);
            final long tp = ns();
            final int[] n = { 0 };
            frames(ctx, uri, pr, aUs, bUs, c, look, (im, t) -> {
                if (job[0] == 0) {
                    Rect r = im.getCropRect();
                    size[0] = r.width() & ~1;
                    size[1] = r.height() & ~1;
                    if ((turn ? r.height() : r.width()) != w || (turn ? r.width() : r.height()) != h) throw new Exception("size " + r + " turned " + pr.rot + ", the page says " + w + "x" + h);
                    job[0] = open(size[0], size[1], pr.rot, bt709(look[0], w, h), full(look[0]), box, LINE + 1, LINE + 2);
                }
                take(job[0], 0, im);
                float d = change(job[0], 0);
                if (d < 0 || d >= same) { filled(job[0]); n[0]++; }
                return n[0] <= STEADY_FILLS;
            });
            NS.set(0, ns() - tp);
            if (job[0] == 0) throw new Exception("no pictures");
            final long j = job[0];
            final boolean quick = n[0] > STEADY_FILLS;
            Plan p = quick ? moving : steady;
            st.side = p.crop[4];
            if (quick && real != null && CvTrack.LIB) {
                try {
                    background(ctx, uri, pr, aUs, bUs, c, look, j, real, bg, gpu ? null : pool, gl, hb, size, st, pg);
                    st.real = true;
                } catch (Exception x) {
                    if (c.cancel.get() || "gpu".equals(x.getMessage())) throw x;
                    android.util.Log.w("LeoErase", "no real background, every picture drawn: " + x);
                    st.filled = 0;
                }
            }
            final double p0 = st.real ? 0.5 : 0;
            if (!st.real && !plan(j, p.crop, p.small, p.soft, p.ring)) throw new Exception("bad plan");

            final int W = size[0], H = size[1];
            double fps = pr.fmt.containsKey(MediaFormat.KEY_FRAME_RATE) ? pr.fmt.getNumber(MediaFormat.KEY_FRAME_RATE).doubleValue() : 30;
            fps = Math.max(1, Math.min(240, fps));
            MediaFormat ef = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, W, H);
            ef.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            ef.setInteger(MediaFormat.KEY_BIT_RATE, (int) Math.max(8_000_000L, Math.min(80_000_000L, Math.round((double) W * H * Math.min(60, fps) * 0.35))));
            ef.setInteger(MediaFormat.KEY_FRAME_RATE, (int) Math.round(fps));
            ef.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
            for (String k : new String[] { MediaFormat.KEY_COLOR_STANDARD, MediaFormat.KEY_COLOR_RANGE, MediaFormat.KEY_COLOR_TRANSFER })
                if (look[0].containsKey(k) && look[0].getInteger(k) > 0) ef.setInteger(k, look[0].getInteger(k));
            enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            enc.configure(ef, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            enc.start();
            int atrack = -1;
            aex.setDataSource(ctx, Uri.parse(src), null);
            for (int i = 0; i < aex.getTrackCount(); i++)
                if (aex.getTrackFormat(i).getString(MediaFormat.KEY_MIME, "").startsWith("audio/")) { atrack = i; break; }
            mux = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            mux.setOrientationHint(pr.rot);
            SmoothSlow.Enc e = new SmoothSlow.Enc(enc, mux, W, H, aex, atrack, saUs, sbUs, c.cancel);

            final int rw = st.real ? real.crop[2] : 1, rh = st.real ? real.crop[3] : 1;
            final ArrayDeque<ByteBuffer> spare = new ArrayDeque<>();
            final ByteBuffer whole = ByteBuffer.allocateDirect(rw * rh);
            if (st.real) whole.put(real.small);
            final int[] at = { 0, -1 }; // next picture's place, the last fill
            final ArrayDeque<Future<Integer>> jobs = new ArrayDeque<>();
            final ArrayDeque<Runnable> reads = new ArrayDeque<>(); // (GPU: pictures started, read two later; only on gl)
            final long tf = ns();
            frames(ctx, uri, pr, aUs, bUs, c, look, (im, t) -> {
                final long q0 = ns();
                try {
                if (line.size() == LINE) write(j, e, line.poll(), st);
                Shot s = new Shot();
                s.k = at[0]++ % (LINE + 1);
                s.t = t;
                take(j, s.k, im);
                if (st.real) {
                    final int n1 = at[0] - 1;
                    s.fill = n1 % (LINE + 2);
                    if (gpu) {
                        final java.util.concurrent.CompletableFuture<Integer> got = new java.util.concurrent.CompletableFuture<>();
                        s.job = got;
                        gl.execute(() -> {
                            try {
                                long z = ns();
                                long[] yuv = new long[2];
                                planes(j, s.k, yuv);
                                RealBackground.gpuFrame(bg[0], n1, yuv[0], yuv[1]);
                                NS.addAndGet(7, ns() - z);
                            } catch (Throwable x) { got.completeExceptionally(x); return; }
                            reads.add(() -> {
                                try {
                                    long z = ns();
                                    ByteBuffer o = spare.isEmpty() ? ByteBuffer.allocateDirect(hb[2] * hb[3] * 4) : spare.poll();
                                    boolean fits = RealBackground.gpuRead(bg[0], n1, o);
                                    NS.addAndGet(7, ns() - z);
                                    z = ns();
                                    if (fits) boxIn(j, s.fill, o, hb);
                                    NS.addAndGet(8, ns() - z);
                                    spare.add(o);
                                    if (fits) { got.complete(0); return; }
                                    pool.execute(() -> {
                                        try {
                                            ByteBuffer rgb = ByteBuffer.allocateDirect(rw * rh * 3);
                                            regionOut(j, s.k, rgb);
                                            wait(drawing(rgb, whole, rw, rh, 256, c, st));
                                            regionIn(j, s.fill, rgb);
                                            got.complete(0);
                                        } catch (Throwable x) { got.completeExceptionally(x); }
                                    });
                                } catch (Throwable x) { got.completeExceptionally(x); }
                            });
                            if (reads.size() > 2) reads.poll().run();
                        });
                        line.add(s);
                        pg.at(Math.min(0.97, p0 + (1 - p0) * t / (b - a)));
                        return true;
                    }
                    s.job = pool.submit(() -> {
                        ByteBuffer buf;
                        synchronized (spare) { buf = spare.poll(); }
                        if (buf == null) buf = ByteBuffer.allocateDirect(rw * rh * 3);
                        final ByteBuffer rgb = buf;
                        long z = ns();
                        regionOut(j, s.k, rgb);
                        NS.addAndGet(8, ns() - z);
                        int e1 = 0;
                        z = ns();
                        boolean got = RealBackground.frame(bg[0], n1, rgb);
                        NS.addAndGet(7, ns() - z);
                        if (!got) e1 = wait1(drawing(rgb, whole, rw, rh, 256, c, st));
                        z = ns();
                        regionIn(j, s.fill, rgb);
                        NS.addAndGet(8, ns() - z);
                        synchronized (spare) { spare.add(rgb); }
                        return e1;
                    });
                    line.add(s);
                    pg.at(Math.min(0.97, p0 + (1 - p0) * t / (b - a)));
                    return true;
                }
                // (the pre-pass left its own last picture: the first one is always filled)
                float d = change(j, s.k);
                if (at[0] == 1) d = -1;
                if (d < 0 || d >= same) {
                    filled(j);
                    s.fill = at[1] = (at[1] + 1) % (LINE + 2);
                    final int k = s.k, f = s.fill;
                    // (no more than two ahead: when he plays, the GPU is soon free for the preview)
                    while (jobs.size() > 1) wait(jobs.poll());
                    s.job = RemoveBgPass.RVM.submit(() -> {
                        if (c.cancel.get()) throw new Exception("cancelled");
                        long q = System.nanoTime();
                        int r = run(j, k, f);
                        st.modelMs += (System.nanoTime() - q) / 1e6;
                        return r;
                    });
                    jobs.add(s.job);
                    st.filled++;
                } else {
                    s.fill = at[1];
                    st.reused++;
                }
                line.add(s);
                pg.at(Math.min(0.97, t / (b - a)));
                return true;
                } finally { NS.addAndGet(4, ns() - q0); }
            });
            gl.execute(() -> { while (!reads.isEmpty()) reads.poll().run(); });
            while (!line.isEmpty()) write(j, e, line.poll(), st);
            e.finish();
            NS.set(3, ns() - tf);
            android.util.Log.i("LeoErase", String.format(java.util.Locale.ROOT, "times ms: first look %d; camera pass: sink %d, add %d; last pass %d: sink %d, write %d (put %d), frame() %d, region io %d",
                    NS.get(0) / 1000000, NS.get(1) / 1000000, NS.get(2) / 1000000, NS.get(3) / 1000000, NS.get(4) / 1000000, NS.get(5) / 1000000, NS.get(6) / 1000000, NS.get(7) / 1000000, NS.get(8) / 1000000));
            if (e.soundLost) throw new Exception("the sound can't be copied");
            mux.stop();
            if (st.real) st.reused = at[0] - st.filled;
            st.ms = (System.nanoTime() - t0) / 1e6;
            return st;
        } finally {
            // (nothing may still be working on the pictures when they go)
            final long j = job[0];
            gl.execute(() -> { if (bg[0] != 0) RealBackground.gpuClose(bg[0]); });
            gl.shutdown();
            gl.awaitTermination(60, java.util.concurrent.TimeUnit.SECONDS);
            pool.shutdown();
            pool.awaitTermination(60, java.util.concurrent.TimeUnit.SECONDS);
            if (bg[0] != 0) RealBackground.close(bg[0]);
            if (j != 0) RemoveBgPass.RVM.submit(() -> close(j)).get();
            if (enc != null) try { enc.stop(); } catch (Throwable ignored) {} finally { enc.release(); }
            if (mux != null) try { mux.release(); } catch (Throwable ignored) {}
            aex.release();
        }
    }

    /** LaMa on one RGB picture, on the model's thread. */
    private static Future<Integer> drawing(ByteBuffer rgb, ByteBuffer hole, int w, int h, int side, CvTrack.Control c, Stats st) {
        return RemoveBgPass.RVM.submit(() -> {
            if (c.cancel.get()) throw new Exception("cancelled");
            long q = System.nanoTime();
            int r = draw(rgb, hole, w, h, side);
            st.modelMs += (System.nanoTime() - q) / 1e6;
            st.filled++;
            return r;
        });
    }
    private static int wait1(Future<Integer> f) throws Exception { wait(f); return 0; }

    /** The camera's way through the clip, and the keys with their holes filled: from the others where seen, by LaMa the rest.
     *  pool null = the GPU's way (realbg.cpp's gpu… functions, all on gl; box: the part of the region it gives back); otherwise the processor's */
    private static void background(Context ctx, String uri, SmoothSlow.Probe pr, long aUs, long bUs, CvTrack.Control c, MediaFormat[] look, long j, Plan p, long[] bg,
                                   ExecutorService pool, ExecutorService gl, int[] box, int[] size, Stats st, CvTrack.Progress pg) throws Exception {
        final boolean gpu = pool == null;
        final int w = p.crop[2], h = p.crop[3];
        double fps = pr.fmt.containsKey(MediaFormat.KEY_FRAME_RATE) ? pr.fmt.getNumber(MediaFormat.KEY_FRAME_RATE).doubleValue() : 30, span = (bUs - aUs) / 1e6;
        // (two copies of the region a key: at most ~250 MB)
        final int step = Math.max(8, (int) Math.ceil(span * fps * w * h * 6 / 250e6));
        region(j, p.crop, p.soft);
        long t0 = System.nanoTime();
        bg[0] = RealBackground.open(w, h, step, p.small, p.soft);
        if (gpu) {
            float[] col = new float[5];
            colours(j, col);
            int[] b = on(gl, () -> RealBackground.gpuOpen(bg[0], new int[] { size[0], size[1], pr.rot, p.crop[0], p.crop[1] }, col));
            System.arraycopy(b, 0, box, 0, 4);
        }
        // processor: each picture's corners on the pool (several at once), the camera's moves in order on gl
        final ArrayDeque<Future<?>> todo = new ArrayDeque<>();
        final ByteBuffer[] buf = new ByteBuffer[FLY];
        final int[] n = { 0 };
        try {
            frames(ctx, uri, pr, aUs, bUs, c, look, (im, t) -> {
                final long q0 = ns();
                if (todo.size() == FLY) wait0(todo.poll());
                final int i = n[0]++, k = i % FLY;
                take(j, k, im);
                if (gpu) {
                    todo.add(gl.submit(() -> {
                        long z = ns();
                        long[] yuv = new long[2];
                        planes(j, k, yuv);
                        RealBackground.gpuLink(bg[0], i, yuv[0], yuv[1]);
                        NS.addAndGet(2, ns() - z);
                    }));
                } else {
                    if (buf[k] == null) buf[k] = ByteBuffer.allocateDirect(w * h * 3);
                    final Future<?> ready = pool.submit(() -> {
                        long z = ns();
                        regionOut(j, k, buf[k]);
                        RealBackground.prep(bg[0], i, buf[k]);
                        NS.addAndGet(2, ns() - z);
                    });
                    todo.add(gl.submit(() -> { ready.get(); RealBackground.link(bg[0], i); return null; }));
                }
                pg.at(0.25 * t / span);
                NS.addAndGet(1, ns() - q0);
                return true;
            });
            while (!todo.isEmpty()) wait0(todo.poll());
        } finally {
            while (!todo.isEmpty()) try { todo.poll().get(); } catch (Exception ignored) {}
        }
        if (gpu) on(gl, () -> { RealBackground.gpuLinkEnd(bg[0]); return 0; });
        long t1 = System.nanoTime();
        final int keys;
        if (gpu) keys = on(gl, () -> RealBackground.gpuReal(bg[0]));
        else {
            keys = RealBackground.keys(bg[0]);
            java.util.List<Future<?>> all = new java.util.ArrayList<>();
            for (int i = 0; i < keys; i++) { final int k = i; all.add(pool.submit(() -> { if (!c.cancel.get()) RealBackground.real(bg[0], k); })); }
            for (int i = 0; i < keys; i++) { all.get(i).get(); pg.at(0.25 + 0.15 * (i + 1) / keys); }
        }
        pg.at(0.4);
        long t2 = System.nanoTime();
        ByteBuffer rgb = ByteBuffer.allocateDirect(w * h * 3), hole = ByteBuffer.allocateDirect(w * h);
        StringBuilder left = new StringBuilder();
        for (int i = 0; i < keys; i++) {
            c.check();
            final int k = i;
            float r = on(gl, () -> RealBackground.rest(bg[0], k, rgb, hole));
            left.append(' ').append(Math.round(r * 100));
            if (r > 0) {
                wait(drawing(rgb, hole, w, h, STILL, c, st));
                on(gl, () -> { RealBackground.drawn(bg[0], k, rgb); return 0; });
            }
            pg.at(0.4 + 0.1 * (i + 1) / keys);
        }
        st.side = STILL;
        android.util.Log.i("LeoErase", String.format(java.util.Locale.ROOT, "real background (%s): %dx%d, a key every %d; camera %d ms, keys %d ms, drawn %d ms; %% never seen:%s", gpu ? "GPU" : "processor", w, h, step, (t1 - t0) / 1000000, (t2 - t1) / 1000000, (System.nanoTime() - t2) / 1000000, left));
    }
    private static <T> T on(ExecutorService x, java.util.concurrent.Callable<T> f) throws Exception {
        try { return x.submit(f).get(); } catch (java.util.concurrent.ExecutionException e) { throw e.getCause() instanceof Exception ? (Exception) e.getCause() : e; }
    }

    private static void write(long j, SmoothSlow.Enc e, Shot s, Stats st) throws Exception {
        final long z = ns();
        if (s.job != null) wait(s.job);
        final long z1 = ns();
        try {
        e.put(s.t, (im) -> {
            Image.Plane[] p = im.getPlanes();
            put(j, s.k, s.fill, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), new int[] { p[0].getRowStride(), p[1].getRowStride(), p[1].getPixelStride() });
        });
        } finally { NS.addAndGet(6, ns() - z1); NS.addAndGet(5, ns() - z); }
    }

    /** f's own exception, not ExecutionException */
    private static void wait0(Future<?> f) throws Exception {
        try { f.get(); } catch (java.util.concurrent.ExecutionException x) { throw x.getCause() instanceof Exception ? (Exception) x.getCause() : x; }
    }

    private static void wait(Future<Integer> f) throws Exception {
        int r;
        try { r = f.get(); } catch (java.util.concurrent.ExecutionException x) { throw x.getCause() instanceof Exception ? (Exception) x.getCause() : x; }
        if (r != 0) throw new Exception("model run " + r);
    }

    private static void take(long j, int k, Image im) {
        Image.Plane[] p = im.getPlanes();
        Rect r = im.getCropRect();
        take(j, k, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), new int[] { p[0].getRowStride(), p[1].getRowStride(), p[1].getPixelStride(), r.left, r.top });
    }

    /** (untagged: small = BT.601, HD = BT.709, as SmoothSlow) */
    private static boolean bt709(MediaFormat f, int w, int h) {
        int s = f.containsKey(MediaFormat.KEY_COLOR_STANDARD) ? f.getInteger(MediaFormat.KEY_COLOR_STANDARD) : 0;
        return s != MediaFormat.COLOR_STANDARD_BT601_NTSC && s != MediaFormat.COLOR_STANDARD_BT601_PAL && !(s == 0 && Math.max(w, h) < 1280);
    }
    /** a…b of an HDR video as an ordinary (SDR) H.264 file, full size, with Media3 like the export; no sound. Blocks. */
    private static void toSdr(Context ctx, String uri, long aUs, long bUs, File out, CvTrack.Control c, CvTrack.Progress pg) throws Exception {
        final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
        final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
        final Exception[] err = { null };
        final androidx.media3.transformer.Transformer[] tr = { null };
        main.post(() -> {
            try {
                androidx.media3.common.MediaItem.ClippingConfiguration cut = new androidx.media3.common.MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionUs(aUs).setEndPositionUs(bUs).build();
                androidx.media3.transformer.EditedMediaItem item = new androidx.media3.transformer.EditedMediaItem.Builder(
                    new androidx.media3.common.MediaItem.Builder().setUri(Uri.parse(uri)).setClippingConfiguration(cut).build()).setRemoveAudio(true).build();
                tr[0] = new androidx.media3.transformer.Transformer.Builder(ctx)
                    .setVideoMimeType(androidx.media3.common.MimeTypes.VIDEO_H264)
                    .setEncoderFactory(new androidx.media3.transformer.DefaultEncoderFactory.Builder(ctx)
                        // (high: this copy is encoded once more by the job)
                        .setRequestedVideoEncoderSettings(new androidx.media3.transformer.VideoEncoderSettings.Builder().setBitrate(40_000_000).build())
                        .setEnableFallback(true).build())
                    .addListener(new androidx.media3.transformer.Transformer.Listener() {
                        @Override public void onCompleted(androidx.media3.transformer.Composition x, androidx.media3.transformer.ExportResult r) { done.countDown(); }
                        @Override public void onError(androidx.media3.transformer.Composition x, androidx.media3.transformer.ExportResult r, androidx.media3.transformer.ExportException e) { err[0] = e; done.countDown(); }
                    })
                    .build();
                tr[0].start(new androidx.media3.transformer.Composition.Builder(new androidx.media3.transformer.EditedMediaItemSequence.Builder(item).build())
                    .setHdrMode(androidx.media3.transformer.Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL).build(), out.getPath());
            } catch (Exception x) { err[0] = x; done.countDown(); }
        });
        final androidx.media3.transformer.ProgressHolder ph = new androidx.media3.transformer.ProgressHolder();
        while (!done.await(200, java.util.concurrent.TimeUnit.MILLISECONDS)) {
            if (c.cancel.get()) { main.post(() -> { if (tr[0] != null) tr[0].cancel(); }); throw new Exception("cancelled"); }
            main.post(() -> { if (tr[0] != null && tr[0].getProgress(ph) == androidx.media3.transformer.Transformer.PROGRESS_STATE_AVAILABLE) pg.at(ph.progress / 100.0); });
        }
        if (err[0] != null) throw err[0];
    }

    private static boolean deep(MediaFormat f) {
        int t = f.containsKey(MediaFormat.KEY_COLOR_TRANSFER) ? f.getInteger(MediaFormat.KEY_COLOR_TRANSFER) : 0, p = f.containsKey(MediaFormat.KEY_PROFILE) ? f.getInteger(MediaFormat.KEY_PROFILE) : 0;
        return t == MediaFormat.COLOR_TRANSFER_HLG || t == MediaFormat.COLOR_TRANSFER_ST2084 || (MediaFormat.MIMETYPE_VIDEO_HEVC.equals(f.getString(MediaFormat.KEY_MIME))
                && (p == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10 || p == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10 || p == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10Plus));
    }
    private static boolean full(MediaFormat f) { return f.containsKey(MediaFormat.KEY_COLOR_RANGE) && f.getInteger(MediaFormat.KEY_COLOR_RANGE) == MediaFormat.COLOR_RANGE_FULL; }

    /** Every picture shown in a…b with its time from a (the first: the one already there at a), until the sink says no. */
    private static void frames(Context ctx, String uri, SmoothSlow.Probe pr, long aUs, long bUs, CvTrack.Control c, MediaFormat[] look, Sink sink) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        MediaCodec dec = null;
        try {
            ex.setDataSource(ctx, Uri.parse(uri), null);
            ex.selectTrack(pr.track);
            ex.seekTo(aUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            MediaFormat f = ex.getTrackFormat(pr.track);
            f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            // (asking the decoder for ordinary colours, KEY_COLOR_TRANSFER_REQUEST, gave rubbish on the S22, and H.264 videos stopped)
            if (deep(f)) throw new Exception("HDR or 10 bit video");
            dec = MediaCodec.createDecoderByType(f.getString(MediaFormat.KEY_MIME));
            dec.configure(f, null, null, 0);
            dec.start();
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inDone = false;
            int held = -1;
            long heldAt = 0, moved = System.currentTimeMillis();
            while (true) {
                if (c.hold.get()) moved = Long.MAX_VALUE;
                c.check();
                if (moved == Long.MAX_VALUE) moved = System.currentTimeMillis();
                for (int ii; !inDone && (ii = dec.dequeueInputBuffer(0)) >= 0; ) {
                    int n = ex.readSampleData(dec.getInputBuffer(ii), 0);
                    long pt = ex.getSampleTime();
                    // a little past b: with B-frames, pictures shown before b can come later in the file
                    if (n < 0 || pt > bUs + 1_000_000) {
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
                boolean end = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0 || (info.size > 0 && info.presentationTimeUs >= bUs);
                boolean good = info.size > 0 && info.presentationTimeUs < bUs;
                if (held >= 0 && (end || (good && info.presentationTimeUs > aUs))) {
                    if (!give(dec, held, heldAt, aUs, look, sink)) return;
                    held = -1;
                    moved = System.currentTimeMillis();
                }
                if (good) {
                    if (held >= 0) dec.releaseOutputBuffer(held, false);
                    held = oi;
                    heldAt = info.presentationTimeUs;
                } else dec.releaseOutputBuffer(oi, false);
                if (end) {
                    if (held >= 0) give(dec, held, heldAt, aUs, look, sink);
                    return;
                }
            }
        } finally {
            if (dec != null) try { dec.stop(); } catch (Exception ignored) {} finally { dec.release(); }
            ex.release();
        }
    }

    private static boolean give(MediaCodec dec, int i, long at, long aUs, MediaFormat[] look, Sink sink) throws Exception {
        if (look[0] == null) {
            look[0] = dec.getOutputFormat();
            if (deep(look[0])) throw new Exception("HDR or 10 bit video");
        }
        Image im = dec.getOutputImage(i);
        if (im == null || im.getFormat() != ImageFormat.YUV_420_888) throw new Exception("decoder picture format " + (im == null ? "none" : im.getFormat()));
        boolean go = sink.picture(im, Math.max(0, (at - aUs) / 1e6));
        dec.releaseOutputBuffer(i, false);
        return go;
    }
}
