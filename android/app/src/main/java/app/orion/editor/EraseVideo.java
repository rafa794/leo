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
import java.util.concurrent.Future;

/**
 * «Borrar en vídeo» as one native job (block 4 of docs/agents/native-inventory.md): the same as eraseInVideo in
 * src/lib/objectRemoval.ts with no picture crossing the bridge. MediaCodec decodes seconds a…b, LaMa (lama.cpp, on the GPU)
 * fills the painted area in the pictures where it changed, MediaCodec encodes, the sound is copied as it is. The next pictures
 * are read while the GPU fills one; pictures and their order: `Shot` waits in a line until its fill is ready.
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
    private static native void put(long j, int k, int fill, ByteBuffer y, ByteBuffer u, ByteBuffer v, int[] geo);

    /** Where the model looks (x, y, w, h, its side) and the masks, made by the page (erasePlan in objectRemoval.ts). */
    static final class Plan { int[] crop; byte[] small, soft, ring; }
    static final class Stats { int filled, reused, side; double ms, modelMs; }

    /** Pictures waiting for their fill, and fills alive at once. */
    private static final int LINE = 6;
    /** More fills than this = the camera (or what's behind) moves: the quick plan. */
    private static final int STEADY_FILLS = 10;

    private static final class Shot { int k, fill; double t; Future<Integer> job; }
    private interface Sink { boolean picture(Image im, double t) throws Exception; }

    /** model 0 = not loaded, 1 = processor, 2 = GPU. Only touched on RemoveBgPass.RVM's thread. */
    private static int model = 0;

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

    static Stats run(Context ctx, String uri, int w, int h, double a, double b, int[] box, float same, Plan steady, Plan moving,
                     File out, CvTrack.Control c, CvTrack.Progress pg) throws Exception {
        long t0 = System.nanoTime();
        Stats st = new Stats();
        SmoothSlow.Probe pr = SmoothSlow.probe(ctx, uri);
        boolean turn = pr.rot == 90 || pr.rot == 270;
        final long aUs = Math.round(a * 1e6), bUs = Math.round(b * 1e6);
        final long[] job = { 0 };
        final int[] size = new int[2];
        final MediaFormat[] look = { null };
        final ArrayDeque<Shot> line = new ArrayDeque<>();
        MediaExtractor aex = new MediaExtractor();
        MediaCodec enc = null;
        MediaMuxer mux = null;
        try {
            // how many pictures need a fill? (stops as soon as it's clearly a moving one)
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
            if (job[0] == 0) throw new Exception("no pictures");
            final long j = job[0];
            final boolean quick = n[0] > STEADY_FILLS;
            Plan p = quick ? moving : steady;
            st.side = p.crop[4];
            if (!plan(j, p.crop, p.small, p.soft, p.ring)) throw new Exception("bad plan");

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
            aex.setDataSource(ctx, Uri.parse(uri), null);
            for (int i = 0; i < aex.getTrackCount(); i++)
                if (aex.getTrackFormat(i).getString(MediaFormat.KEY_MIME, "").startsWith("audio/")) { atrack = i; break; }
            mux = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            mux.setOrientationHint(pr.rot);
            SmoothSlow.Enc e = new SmoothSlow.Enc(enc, mux, W, H, aex, atrack, aUs, bUs, c.cancel);

            final int[] at = { 0, -1 }; // next picture's place, the last fill
            final ArrayDeque<Future<Integer>> jobs = new ArrayDeque<>();
            frames(ctx, uri, pr, aUs, bUs, c, look, (im, t) -> {
                if (line.size() == LINE) write(j, e, line.poll(), st);
                Shot s = new Shot();
                s.k = at[0]++ % (LINE + 1);
                s.t = t;
                take(j, s.k, im);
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
            });
            while (!line.isEmpty()) write(j, e, line.poll(), st);
            e.finish();
            if (e.soundLost) throw new Exception("the sound can't be copied");
            mux.stop();
            st.ms = (System.nanoTime() - t0) / 1e6;
            return st;
        } finally {
            // (nothing may still be working on the pictures when they go)
            final long j = job[0];
            if (j != 0) RemoveBgPass.RVM.submit(() -> close(j)).get();
            if (enc != null) try { enc.stop(); } catch (Throwable ignored) {} finally { enc.release(); }
            if (mux != null) try { mux.release(); } catch (Throwable ignored) {}
            aex.release();
        }
    }

    private static void write(long j, SmoothSlow.Enc e, Shot s, Stats st) throws Exception {
        if (s.job != null) wait(s.job);
        e.put(s.t, (im) -> {
            Image.Plane[] p = im.getPlanes();
            put(j, s.k, s.fill, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), new int[] { p[0].getRowStride(), p[1].getRowStride(), p[1].getPixelStride() });
        });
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
            int tr = look[0].containsKey(MediaFormat.KEY_COLOR_TRANSFER) ? look[0].getInteger(MediaFormat.KEY_COLOR_TRANSFER) : 0;
            if (tr == MediaFormat.COLOR_TRANSFER_HLG || tr == MediaFormat.COLOR_TRANSFER_ST2084) throw new Exception("HDR video");
        }
        Image im = dec.getOutputImage(i);
        if (im == null || im.getFormat() != ImageFormat.YUV_420_888) throw new Exception("decoder picture format " + (im == null ? "none" : im.getFormat()));
        boolean go = sink.picture(im, Math.max(0, (at - aUs) / 1e6));
        dec.releaseOutputBuffer(i, false);
        return go;
    }
}
