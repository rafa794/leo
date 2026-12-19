package app.orion.editor;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaMuxer;
import android.net.Uri;
import java.io.File;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * «Cámara lenta fluida» as one native job (docs/agents/native-engine.md, "Cámara lenta fluida, all native"): the same
 * result as src/lib/smoothSlow.ts + src/ai/interp.worker.ts, with no frame crossing the web ↔ Java bridge.
 * MediaCodec decodes seconds a…b of the clip's video, smooth.cpp invents `factor - 1` frames between each pair of
 * real frames (RIFE on the GPU) and MediaCodec encodes them (H.264); the sound of a…b is copied as it is.
 */
final class SmoothSlow {
    static native long smLoad(String param, String bin, int engine);
    static native long smOpen(int W, int H, int boxW, int boxH, int ring);
    static native void smAddNet(long s, long net);
    static native void smPush(long s, int slot, ByteBuffer y, ByteBuffer u, ByteBuffer v, int yRow, int uvRow, int uvPix, int cw, int ch, int cx, int cy, int rot, int step, boolean bt709);
    static native int smSubmit(long s, int a, int b, float[] ts);
    static native void smWriteReal(long s, int slot, ByteBuffer y, ByteBuffer u, ByteBuffer v, int yRow, int uvRow, int uvPix);
    static native int smWriteInv(long s, int job, int k, ByteBuffer y, ByteBuffer u, ByteBuffer v, int yRow, int uvRow, int uvPix);
    static native void smDone(long s, int job);
    static native void smFree(long s);

    /** No frames are invented across gaps longer than this (seconds), as MAX_GAP in smoothSlow.ts. */
    private static final double MAX_GAP = 0.5;

    interface Progress { void on(double p); }

    /** Size of the picture as shown (rotation applied), the rotation, and the video track. */
    static final class Probe { int W, H, rot, track, step = 1; MediaFormat fmt; }

    static Probe probe(Context ctx, String uri) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(ctx, Uri.parse(uri), null);
            Probe p = new Probe();
            p.track = -1;
            for (int i = 0; i < ex.getTrackCount(); i++)
                if (ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME, "").startsWith("video/")) { p.track = i; break; }
            if (p.track < 0) throw new Exception("no video");
            p.fmt = ex.getTrackFormat(p.track);
            p.rot = p.fmt.containsKey("rotation-degrees") ? p.fmt.getInteger("rotation-degrees") : -1;
            if (p.rot < 0) {
                MediaMetadataRetriever r = new MediaMetadataRetriever();
                try {
                    r.setDataSource(ctx, Uri.parse(uri));
                    String s = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
                    p.rot = s == null ? 0 : Integer.parseInt(s);
                } finally {
                    r.release();
                }
            }
            p.rot = ((p.rot % 360) + 360) % 360;
            int w = p.fmt.getInteger(MediaFormat.KEY_WIDTH), h = p.fmt.getInteger(MediaFormat.KEY_HEIGHT);
            boolean turn = p.rot == 90 || p.rot == 270;
            // 4K and bigger: worked on (and saved) at half size, 2×2 pixels averaged. The model sees a small box anyway, and
            // full-size 4K made every other step (colour, detail pass, encoder) four times slower (S22: 30 s for 1.5 s).
            p.step = Math.min(w, h) > 1440 ? 2 : 1;
            p.W = ((turn ? h : w) / p.step) & ~1; // the encoder needs even sizes
            p.H = ((turn ? w : h) / p.step) & ~1;
            return p;
        } finally {
            ex.release();
        }
    }

    /** Stats of the last job, for the log / the measuring. */
    static final class Stats { int real, invented; double modelMs, totalMs, pushMs, prepMs, putMs; }

    /** Frames kept in memory (real frames of the pairs still being invented, ~6 MB each at 1080p). */
    private static final int RING = 6;

    /** A pair of real frames waiting to be written: ring index of its first frame, its time, the job (−1 cut, −2 none). */
    private static final class Pend { int n, job; double t, gap; }

    /**
     * `cpuNet` (smLoad engine 2) starts at once; `gpuNet` (may be null) loads on its own thread and joins when ready
     * (opening the GPU takes 4–5 s on the S22, longer than the whole job used to wait for nothing).
     */
    static Stats run(Context ctx, String uri, Probe pr, long cpuNet, java.util.concurrent.Callable<Long> gpuNet, int boxW, int boxH,
                     double a, double b, int factor, File out, Progress progress, AtomicBoolean cancel) throws Exception {
        long t0 = System.nanoTime();
        Stats st = new Stats();
        final long aUs = Math.round(a * 1e6), bUs = Math.round(b * 1e6);
        final int W = pr.W, H = pr.H;
        final long sm = smOpen(W, H, boxW, boxH, RING);
        final Object lock = new Object();
        final boolean[] closed = { false };
        if (cpuNet != 0) smAddNet(sm, cpuNet);
        if (gpuNet != null) {
            Thread gt = new Thread(() -> {
                try {
                    long g = gpuNet.call();
                    synchronized (lock) { if (g != 0 && !closed[0]) smAddNet(sm, g); }
                } catch (Throwable t) {
                    android.util.Log.w("LeoSmooth", "gpu not used: " + t);
                }
            }, "LeoSmoothGpu");
            gt.start();
        }
        MediaExtractor vex = new MediaExtractor(), aex = null;
        MediaCodec dec = null, enc = null;
        MediaMuxer mux = null;
        try {
            vex.setDataSource(ctx, Uri.parse(uri), null);
            vex.selectTrack(pr.track);
            vex.seekTo(aUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            String mime = pr.fmt.getString(MediaFormat.KEY_MIME);
            MediaFormat df = pr.fmt;
            df.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            dec = MediaCodec.createDecoderByType(mime);
            dec.configure(df, null, null, 0);
            dec.start();

            // source frame rate (as the web job: packets a second, at most 120) → the new file's rate
            double fps = pr.fmt.containsKey(MediaFormat.KEY_FRAME_RATE) ? pr.fmt.getNumber(MediaFormat.KEY_FRAME_RATE).doubleValue() : 30;
            fps = Math.max(1, Math.min(120, fps));
            int outFps = (int) Math.min(240, Math.round(fps * factor));
            MediaFormat ef = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, W, H);
            ef.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            // high quality, as QUALITY_HIGH on the web (≈ 0.1 bit a pixel at up to 60 fps)
            ef.setInteger(MediaFormat.KEY_BIT_RATE, (int) Math.min(80_000_000L, (long) W * H * Math.min(60, outFps) / 10));
            ef.setInteger(MediaFormat.KEY_FRAME_RATE, outFps);
            ef.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
            ef.setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709);
            ef.setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED);
            ef.setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO);
            enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            enc.configure(ef, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            enc.start();

            // sound: the same piece, copied without re-encoding
            int atrack = -1;
            aex = new MediaExtractor();
            aex.setDataSource(ctx, Uri.parse(uri), null);
            for (int i = 0; i < aex.getTrackCount(); i++)
                if (aex.getTrackFormat(i).getString(MediaFormat.KEY_MIME, "").startsWith("audio/")) { atrack = i; break; }
            mux = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);

            Enc e = new Enc(enc, mux, W, H, aex, atrack, aUs, bUs, cancel);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inDone = false, outDone = false, havePrev = false, started = false;
            double prevT = 0, span = b - a, lastP = -1;
            Boolean bt709 = null;
            int idx = -1;
            java.util.ArrayDeque<Pend> pend = new java.util.ArrayDeque<>();
            while (!outDone) {
                if (cancel.get()) throw new InterruptedException("cancelled");
                if (!inDone) {
                    int ii = dec.dequeueInputBuffer(5000);
                    if (ii >= 0) {
                        ByteBuffer buf = dec.getInputBuffer(ii);
                        int n = vex.readSampleData(buf, 0);
                        long pt = vex.getSampleTime();
                        // a little past b: with B-frames, frames shown before b can come later in the file
                        if (n < 0 || pt > bUs + 1_000_000) {
                            dec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inDone = true;
                        } else {
                            dec.queueInputBuffer(ii, 0, n, pt, 0);
                            vex.advance();
                        }
                    }
                }
                int oi = dec.dequeueOutputBuffer(info, 5000);
                if (oi < 0) continue;
                boolean eos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                long pts = info.presentationTimeUs;
                if (info.size > 0 && pts < bUs) {
                    Image im = dec.getOutputImage(oi);
                    if (im == null || im.getFormat() != ImageFormat.YUV_420_888) throw new Exception("decoder picture format " + (im == null ? "none" : im.getFormat()));
                    if (bt709 == null) {
                        MediaFormat of = dec.getOutputFormat();
                        int cs = of.containsKey(MediaFormat.KEY_COLOR_STANDARD) ? of.getInteger(MediaFormat.KEY_COLOR_STANDARD) : 0;
                        bt709 = cs != MediaFormat.COLOR_STANDARD_BT601_NTSC && cs != MediaFormat.COLOR_STANDARD_BT601_PAL
                                && !(cs == 0 && Math.max(W, H) < 1280); // untagged: SD = BT.601, HD = BT.709
                    }
                    double t = Math.max(0, (pts - aUs) / 1e6);
                    // frames before a: only the last one (the frame shown at a) is kept
                    boolean before = pts <= aUs;
                    if (!havePrev || (before && !started) || t > prevT) {
                        Image.Plane[] p = im.getPlanes();
                        Rect cr = im.getCropRect();
                        boolean next = havePrev && !(before && !started);
                        if (next) idx++;
                        else if (idx < 0) idx = 0;
                        // the ring slot is free once the pair that used it is written
                        while (!pend.isEmpty() && idx - pend.peek().n >= RING) emit(e, sm, pend.poll(), factor, st);
                        long q0 = System.nanoTime();
                        smPush(sm, idx % RING, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), p[0].getRowStride(), p[1].getRowStride(), p[1].getPixelStride(),
                                cr.width(), cr.height(), cr.left, cr.top, pr.rot, pr.step, bt709);
                        st.pushMs += (System.nanoTime() - q0) / 1e6;
                        if (next) {
                            // the pair prev → this frame goes to the model workers now; it's written later, in order
                            Pend pd = new Pend();
                            pd.n = idx - 1;
                            pd.t = prevT;
                            pd.gap = t - prevT;
                            pd.job = -2;
                            if (factor > 1 && pd.gap <= MAX_GAP) {
                                float[] ts = new float[factor - 1];
                                for (int i = 1; i < factor; i++) ts[i - 1] = (float) i / factor;
                                long q1 = System.nanoTime();
                                pd.job = smSubmit(sm, (idx - 1) % RING, idx % RING, ts);
                                st.prepMs += (System.nanoTime() - q1) / 1e6;
                            }
                            pend.add(pd);
                            double pg = Math.min(1, t / span);
                            if (pg - lastP > 0.005) { progress.on(pg * 0.9); lastP = pg; }
                        }
                        if (!before) started = true;
                        havePrev = true;
                        prevT = t;
                    }
                } else if (info.size > 0 && pts >= bUs) eos = true;
                dec.releaseOutputBuffer(oi, false);
                if (eos) outDone = true;
            }
            while (!pend.isEmpty()) emit(e, sm, pend.poll(), factor, st);
            if (havePrev) { real(e, sm, idx % RING, prevT, st); st.real++; } // the last real frame
            e.finish();
            mux.stop();
            st.totalMs = (System.nanoTime() - t0) / 1e6;
            return st;
        } finally {
            if (dec != null) try { dec.stop(); } catch (Throwable ignored) {} finally { dec.release(); }
            if (enc != null) try { enc.stop(); } catch (Throwable ignored) {} finally { enc.release(); }
            if (mux != null) try { mux.release(); } catch (Throwable ignored) {}
            vex.release();
            if (aex != null) aex.release();
            synchronized (lock) { closed[0] = true; smFree(sm); }
        }
    }

    /** A pair, in order: its first real frame, then the invented ones (a cut: the nearer real frame instead). */
    private static void emit(Enc e, long sm, Pend p, int factor, Stats st) throws Exception {
        final int A = p.n % RING, B = (p.n + 1) % RING;
        real(e, sm, A, p.t, st);
        st.real++;
        if (p.job == -2) return;
        for (int i = 1; i < factor; i++) {
            double tt = p.t + i * p.gap / factor;
            if (p.job < 0) real(e, sm, (float) i / factor < 0.5 ? A : B, tt, st);
            else {
                final int k = i - 1;
                long q0 = System.nanoTime();
                e.put(tt, (im) -> {
                    Image.Plane[] q = im.getPlanes();
                    int r = smWriteInv(sm, p.job, k, q[0].getBuffer(), q[1].getBuffer(), q[2].getBuffer(), q[0].getRowStride(), q[1].getRowStride(), q[1].getPixelStride());
                    if (r != 0) throw new Exception("model run " + r);
                });
                st.putMs += (System.nanoTime() - q0) / 1e6;
                st.invented++;
            }
        }
        if (p.job >= 0) smDone(sm, p.job);
    }

    /** A real frame (ring `slot`) at t. */
    private static void real(Enc e, long sm, int slot, double t, Stats st) throws Exception {
        long q0 = System.nanoTime();
        e.put(t, (im) -> {
            Image.Plane[] p = im.getPlanes();
            smWriteReal(sm, slot, p[0].getBuffer(), p[1].getBuffer(), p[2].getBuffer(), p[0].getRowStride(), p[1].getRowStride(), p[1].getPixelStride());
        });
        st.putMs += (System.nanoTime() - q0) / 1e6;
    }

    /** Puts a picture's pixels into the encoder's buffer. */
    interface Picture { void into(Image im) throws Exception; }

    /** The encoder + muxer, with the sound of a…b copied as it is (also for EraseVideo.java). Times in seconds from a. */
    static final class Enc {
        final MediaCodec enc;
        final MediaMuxer mux;
        final long aUs, bUs;
        final int W, H, atrack;
        final MediaExtractor aex;
        final AtomicBoolean cancel;
        final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        int vt = -1;
        boolean soundLost;
        long last = -1;

        Enc(MediaCodec enc, MediaMuxer mux, int W, int H, MediaExtractor aex, int atrack, long aUs, long bUs, AtomicBoolean cancel) {
            this.enc = enc; this.mux = mux; this.W = W; this.H = H; this.aex = aex; this.atrack = atrack;
            this.aUs = aUs; this.bUs = bUs; this.cancel = cancel;
        }

        void put(double t, Picture pic) throws Exception {
            long pts = Math.round(t * 1e6);
            if (pts <= last) return; // never two frames at the same moment
            int ii;
            while ((ii = enc.dequeueInputBuffer(5000)) < 0) {
                drain(false);
                if (cancel.get()) throw new InterruptedException("cancelled");
            }
            Image im = enc.getInputImage(ii);
            if (im == null) throw new Exception("encoder has no picture input");
            pic.into(im);
            enc.queueInputBuffer(ii, 0, W * H * 3 / 2, pts, 0);
            last = pts;
            drain(false);
        }

        void finish() throws Exception {
            int ii;
            while ((ii = enc.dequeueInputBuffer(5000)) < 0) drain(false);
            enc.queueInputBuffer(ii, 0, 0, Math.max(0, last + 1), MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            drain(true);
        }

        void drain(boolean end) throws Exception {
            while (true) {
                int oi = enc.dequeueOutputBuffer(info, end ? 10000 : 0);
                if (oi == MediaCodec.INFO_TRY_AGAIN_LATER) { if (!end) return; if (cancel.get()) throw new InterruptedException("cancelled"); continue; }
                if (oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { start(enc.getOutputFormat()); continue; }
                if (oi < 0) continue;
                ByteBuffer buf = enc.getOutputBuffer(oi);
                if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && info.size > 0 && vt >= 0) mux.writeSampleData(vt, buf, info);
                boolean eos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                enc.releaseOutputBuffer(oi, false);
                if (eos) return;
            }
        }

        /** Tracks known: start the file and copy the sound of a…b into it. */
        private void start(MediaFormat vf) {
            vt = mux.addTrack(vf);
            int at = -1;
            if (atrack >= 0) {
                try {
                    at = mux.addTrack(aex.getTrackFormat(atrack));
                } catch (Throwable e) {
                    android.util.Log.w("LeoSmooth", "sound not copied: " + e);
                    soundLost = true;
                }
            }
            mux.start();
            if (at < 0) return;
            aex.selectTrack(atrack);
            aex.seekTo(aUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            ByteBuffer buf = ByteBuffer.allocate(1 << 20);
            MediaCodec.BufferInfo ai = new MediaCodec.BufferInfo();
            for (int n; (n = aex.readSampleData(buf, 0)) >= 0; aex.advance()) {
                long pt = aex.getSampleTime();
                if (pt >= bUs) break;
                if (pt < aUs) continue;
                ai.set(0, n, pt - aUs, (aex.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
                mux.writeSampleData(at, buf, ai);
            }
        }
    }
}
