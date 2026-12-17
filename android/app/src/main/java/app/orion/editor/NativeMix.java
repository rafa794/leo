package app.orion.editor;

import android.content.Context;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.util.Log;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.SonicAudioProcessor;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The timeline's sound mixed natively (phase 5, docs/agents/native-inventory.md): every audible piece is decoded with
 * MediaCodec, sped up / slowed down with Sonic (pitch kept, or pitch = speed with «Cambiar tono del audio»), multiplied
 * by its volume (MixGain: volume, keys, fades, of the clip and every compound clip around it) and summed into a
 * 48 kHz stereo 16-bit WAV — the same file the JS mix (src/lib/audioMix.ts) wrote. Voice effects / «Mejorar voz» are
 * rendered by the page first (pieces with `pcm`: a raw float file in the cache instead of `uri`).
 * Works in 10 s windows with one streaming reader per piece, so memory stays small for long projects.
 */
final class NativeMix {
    private static final String TAG = "LeoNative";
    static final int SR = 48000;
    private static final int WIN = SR * 10;

    static final class Piece {
        String uri, pcm;
        double t0, t1, src0, rate;
        boolean changePitch;
        MixGain gain;
        Reader reader;
    }

    /**
     * {path, bytes (WAV data size), from, to (seconds of the timeline written, at `from`'s byte offset), fresh, pieces}
     * Returns the time taken. Silence outside the pieces.
     */
    static long run(Context ctx, JSONObject o) throws Exception {
        long t = System.nanoTime();
        File out = new File(ctx.getCacheDir(), o.getString("path"));
        long bytes = Math.round(o.getDouble("bytes"));
        double from = o.optDouble("from", 0), to = o.getDouble("to");
        long f0 = Math.round(from * SR), f1 = Math.min(bytes / 4, Math.round(to * SR));
        List<Piece> pieces = new ArrayList<>();
        JSONArray a = o.getJSONArray("pieces");
        for (int i = 0; i < a.length(); i++) {
            JSONObject p = a.getJSONObject(i);
            Piece x = new Piece();
            x.uri = p.optString("uri", null);
            x.pcm = p.optString("pcm", null);
            x.t0 = p.getDouble("t0");
            x.t1 = p.getDouble("t1");
            x.src0 = p.getDouble("src0");
            x.rate = p.getDouble("rate");
            x.changePitch = p.optBoolean("changePitch", false);
            x.gain = MixGain.fromJson(p.getJSONArray("envelopes"));
            if (x.t1 > from && x.t0 < to) pieces.add(x);
        }
        try (RandomAccessFile f = new RandomAccessFile(out, "rw")) {
            if (o.optBoolean("fresh", false)) f.setLength(0);
            if (f.length() < 44 + bytes) f.setLength(44 + bytes);
            ByteBuffer h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
            h.put("RIFF".getBytes()).putInt((int) (36 + bytes)).put("WAVEfmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 2)
                .putInt(SR).putInt(SR * 4).putShort((short) 4).putShort((short) 16).put("data".getBytes()).putInt((int) bytes);
            f.seek(0);
            f.write(h.array());
            float[] mix = new float[WIN * 2];
            ByteBuffer pcm = ByteBuffer.allocate(WIN * 4).order(ByteOrder.LITTLE_ENDIAN);
            for (long w0 = f0; w0 < f1; w0 += WIN) {
                int n = (int) Math.min(WIN, f1 - w0);
                Arrays.fill(mix, 0, n * 2, 0f);
                for (Piece p : pieces) mixPiece(ctx, p, w0, n, mix);
                pcm.clear();
                for (int i = 0; i < n * 2; i++) pcm.putShort((short) Math.round(Math.max(-1f, Math.min(1f, mix[i])) * 0x7fff));
                f.seek(44 + w0 * 4);
                f.write(pcm.array(), 0, n * 4);
            }
        } finally {
            for (Piece p : pieces) if (p.reader != null) p.reader.close();
        }
        return (System.nanoTime() - t) / 1000000;
    }

    /** Adds the piece's part of the window [w0, w0 + n) frames into mix. */
    private static void mixPiece(Context ctx, Piece p, long w0, int n, float[] mix) throws Exception {
        long p0 = Math.round(p.t0 * SR), p1 = Math.round(p.t1 * SR);
        long a = Math.max(p0, w0), b = Math.min(p1, w0 + n);
        if (b <= a) {
            if (p.reader != null && p1 <= w0) { p.reader.close(); p.reader = null; }
            return;
        }
        if (p.reader == null) {
            // the source moment at frame a (a piece starting before the written range is read from its middle)
            double srcA = p.src0 + ((double) a / SR - p.t0) * p.rate;
            p.reader = new Reader(ctx, p, srcA);
        }
        int len = (int) (b - a);
        float[] buf = p.reader.read(len);
        boolean constant = p.gain.constant();
        double g = constant ? p.gain.at((double) a / SR) : 0;
        int off = (int) (a - w0) * 2;
        for (int i = 0; i < len; i++) {
            if (!constant) g = p.gain.at((double) (a + i) / SR);
            mix[off + i * 2] += buf[i * 2] * g;
            mix[off + i * 2 + 1] += buf[i * 2 + 1] * g;
        }
        if (b >= p1) { p.reader.close(); p.reader = null; }
    }

    /**
     * A piece's sound as 48 kHz stereo float at timeline speed: decoded from `srcA` on, resampled to 48 kHz and
     * through Sonic when the speed isn't 1 (or the source isn't 48 kHz: Sonic resamples too).
     */
    static final class Reader {
        private MediaExtractor ex;
        private MediaCodec dec;
        private RandomAccessFile raw;
        private boolean inEos, srcDone, eosQueued;
        private int ch = 2, rate = SR;
        private final long startUs;
        private long dropFrames = -1;
        private Boolean floatOut;
        private long waits, waitNs, bufs;
        private SonicAudioProcessor sonic;
        private final Piece p;
        /** stereo float frames ready to hand out */
        private float[] ready = new float[0];
        private int readyN;

        Reader(Context ctx, Piece p, double srcA) throws Exception {
            this.p = p;
            startUs = Math.round(srcA * 1e6);
            if (p.pcm != null) {
                // already rendered by the page (voice effects): raw float32 stereo, 48 kHz, starting at source time 0
                raw = new RandomAccessFile(new File(ctx.getCacheDir(), p.pcm), "r");
                raw.seek(Math.max(0, Math.round(srcA * SR)) * 8);
            } else {
                ex = new MediaExtractor();
                Uri u = Uri.parse(p.uri);
                try {
                    if ("file".equals(u.getScheme())) ex.setDataSource(u.getPath());
                    else ex.setDataSource(ctx, u, null);
                } catch (java.io.IOException e) {
                    // (some gallery videos only open through a file descriptor)
                    try (android.os.ParcelFileDescriptor fd = ctx.getContentResolver().openFileDescriptor(u, "r")) {
                        ex.release();
                        ex = new MediaExtractor();
                        ex.setDataSource(fd.getFileDescriptor());
                    } catch (Exception e2) {
                        throw new java.io.IOException(e.getMessage() + " (" + p.uri + ")", e);
                    }
                }
                int track = -1;
                for (int i = 0; i < ex.getTrackCount(); i++) {
                    String mime = ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith("audio/")) { track = i; break; }
                }
                if (track < 0) { srcDone = true; return; }
                ex.selectTrack(track);
                MediaFormat fmt = ex.getTrackFormat(track);
                ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                ex.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                dec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
                dec.configure(fmt, null, null, 0);
                dec.start();
            }
            if (Math.abs(p.rate - 1) > 1e-4 || rate != SR) {
                sonic = new SonicAudioProcessor();
                // sped up: same pitch unless «Cambiar tono del audio» (then pitch follows the speed)
                sonic.setSpeed((float) p.rate);
                sonic.setPitch(p.changePitch ? (float) p.rate : 1f);
                sonic.setOutputSampleRateHz(SR);
                sonic.configure(new AudioProcessor.AudioFormat(rate, 2, androidx.media3.common.C.ENCODING_PCM_16BIT));
                sonic.flush(AudioProcessor.StreamMetadata.DEFAULT);
            }
        }

        /** The next `n` stereo frames (silence past the end of the source). */
        float[] read(int n) throws Exception {
            while (readyN < n && !(srcDone && (sonic == null || sonic.isEnded()))) pump();
            float[] out = new float[n * 2];
            int k = Math.min(n, readyN);
            System.arraycopy(ready, 0, out, 0, k * 2);
            System.arraycopy(ready, k * 2, ready, 0, (readyN - k) * 2);
            readyN -= k;
            return out;
        }

        private void push(float[] st, int frames) {
            if (readyN + frames > ready.length / 2) ready = Arrays.copyOf(ready, Math.max(ready.length * 2, (readyN + frames) * 2));
            System.arraycopy(st, 0, ready, readyN * 2, frames * 2);
            readyN += frames;
        }

        /** One step: some decoded stereo frames, at the source rate, go to Sonic (or straight to `ready`). */
        private void pump() throws Exception {
            if (sonic != null) {
                ByteBuffer o = sonic.getOutput();
                if (o.hasRemaining()) {
                    o.order(ByteOrder.LITTLE_ENDIAN);
                    int fr = o.remaining() / 4;
                    float[] st = new float[fr * 2];
                    for (int i = 0; i < fr * 2; i++) st[i] = o.getShort() / 32768f;
                    push(st, fr);
                    return;
                }
                if (srcDone) { if (!eosQueued) { sonic.queueEndOfStream(); eosQueued = true; } return; }
            }
            float[] st = decodeSome();
            if (st == null) return;
            int fr = st.length / 2;
            if (sonic == null) { push(st, fr); return; }
            ByteBuffer in = ByteBuffer.allocateDirect(fr * 4).order(ByteOrder.nativeOrder());
            for (int i = 0; i < fr * 2; i++) in.putShort((short) Math.round(Math.max(-1f, Math.min(1f, st[i])) * 32767f));
            in.flip();
            while (in.hasRemaining()) {
                sonic.queueInput(in);
                ByteBuffer o = sonic.getOutput();
                if (o.hasRemaining()) {
                    o.order(ByteOrder.LITTLE_ENDIAN);
                    int n = o.remaining() / 4;
                    float[] s2 = new float[n * 2];
                    for (int i = 0; i < n * 2; i++) s2[i] = o.getShort() / 32768f;
                    push(s2, n);
                }
            }
        }

        /** Decoded stereo float frames from startUs on, or null when nothing came out this time. */
        private float[] decodeSome() throws Exception {
            if (raw != null) {
                byte[] b = new byte[8192 * 8];
                int got = raw.read(b);
                if (got <= 0) { srcDone = true; return null; }
                ByteBuffer bb = ByteBuffer.wrap(b, 0, got - got % 8).order(ByteOrder.LITTLE_ENDIAN);
                float[] st = new float[bb.remaining() / 4];
                for (int i = 0; i < st.length; i++) st[i] = bb.getFloat();
                return st;
            }
            if (srcDone) return null;
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            while (!inEos) {
                int ib = dec.dequeueInputBuffer(0);
                if (ib < 0) break;
                int sz = ex.readSampleData(dec.getInputBuffer(ib), 0);
                if (sz < 0) { dec.queueInputBuffer(ib, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEos = true; }
                else { dec.queueInputBuffer(ib, 0, sz, ex.getSampleTime(), 0); ex.advance(); }
            }
            int ob = dec.dequeueOutputBuffer(info, 0);
            if (ob == MediaCodec.INFO_TRY_AGAIN_LATER) { waits++; long w = System.nanoTime(); ob = dec.dequeueOutputBuffer(info, 2000); waitNs += System.nanoTime() - w; }
            if (ob == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                MediaFormat f = dec.getOutputFormat();
                ch = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                floatOut = null;
                if (f.containsKey(MediaFormat.KEY_SAMPLE_RATE) && f.getInteger(MediaFormat.KEY_SAMPLE_RATE) != rate)
                    throw new IllegalStateException("decoder sample rate changed");
                return null;
            }
            if (ob < 0) return null;
            bufs++;
            if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) srcDone = true;
            ByteBuffer o = dec.getOutputBuffer(ob);
            float[] st = null;
            if (o != null && info.size > 0) {
                o.position(info.offset).limit(info.offset + info.size);
                o.order(ByteOrder.nativeOrder());
                if (floatOut == null) {
                    MediaFormat of = dec.getOutputFormat();
                    floatOut = of.containsKey(MediaFormat.KEY_PCM_ENCODING) && of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT;
                }
                boolean fl = floatOut;
                int frames = info.size / ((fl ? 4 : 2) * ch);
                // frames before startUs (the decoder starts at the sync sample before it) are dropped
                int skip = 0;
                int pad = 0;
                if (dropFrames < 0) {
                    // placed by its timestamp: a decoder that already removed the AAC priming starts later than
                    // asked (41 ms, 201 ms… on the S22): silence until then
                    long d = Math.round((startUs - info.presentationTimeUs) * rate / 1e6);
                    dropFrames = Math.max(0, d);
                    pad = (int) Math.max(0, -d);
                    MediaFormat tf = ex.getTrackFormat(ex.getSampleTrackIndex() >= 0 ? ex.getSampleTrackIndex() : 0);
                    Log.i(TAG, "mix piece: start " + startUs + " us, first out " + info.presentationTimeUs + " us, " + frames + " frames, drop " + dropFrames
                        + ", encoder-delay " + (tf.containsKey("encoder-delay") ? tf.getInteger("encoder-delay") : -1)
                        + ", out " + dec.getOutputFormat());
                }
                if (dropFrames > 0) { skip = (int) Math.min(frames, dropFrames); dropFrames -= skip; }
                st = new float[(pad + frames - skip) * 2];
                for (int i = 0; i < frames; i++) {
                    float l, r;
                    if (fl) { l = o.getFloat(); r = ch > 1 ? o.getFloat() : l; for (int c = 2; c < ch; c++) o.getFloat(); }
                    else { l = o.getShort() / 32768f; r = ch > 1 ? o.getShort() / 32768f : l; for (int c = 2; c < ch; c++) o.getShort(); }
                    if (i >= skip) { st[(pad + i - skip) * 2] = l; st[(pad + i - skip) * 2 + 1] = r; }
                }
            }
            dec.releaseOutputBuffer(ob, false);
            return st;
        }

        void close() {
            if (dec != null) Log.i(TAG, "mix piece done: " + bufs + " buffers, " + waits + " waits, " + waitNs / 1000000 + " ms waiting");
            try { if (dec != null) { dec.stop(); dec.release(); } } catch (Exception e) { Log.w(TAG, "mix decoder", e); }
            if (ex != null) ex.release();
            try { if (raw != null) raw.close(); } catch (Exception ignored) { }
            if (sonic != null) sonic.reset();
        }
    }
}
