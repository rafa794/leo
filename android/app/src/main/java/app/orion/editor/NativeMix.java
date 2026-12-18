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
        int pcmRate;
        double pcmFrom;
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
        Source.trim(ctx, 600_000_000L);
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
            x.pcmRate = p.optInt("pcmRate", SR);
            x.pcmFrom = p.optDouble("pcmFrom", 0);
            x.t0 = p.getDouble("t0");
            x.t1 = p.getDouble("t1");
            x.src0 = p.getDouble("src0");
            x.rate = p.getDouble("rate");
            x.changePitch = p.optBoolean("changePitch", false);
            x.gain = MixGain.fromJson(p.getJSONArray("envelopes"));
            if (x.t1 > from && x.t0 < to) pieces.add(x);
        }
        // (a stretch of a file that is gone: a new one would be silence but for this stretch)
        if (!o.optBoolean("fresh", false) && !out.exists()) throw new java.io.FileNotFoundException(out.getName() + " is gone");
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
     * A piece's sound as 48 kHz stereo float at timeline speed, from source second `srcA` on: source PCM (Source,
     * cached on disk in 10 s blocks, or the page's rendered voice effect) through Sonic when the speed isn't 1 or the
     * source isn't 48 kHz (Sonic resamples too; pitch kept unless «Cambiar tono del audio»).
     */
    static final class Reader {
        private final Source src;
        private RandomAccessFile raw;
        private int rate = SR;
        private long pos; // next source frame
        private boolean srcDone, eosQueued;
        private SonicAudioProcessor sonic;
        private float[] ready = new float[0];
        private int readyN;

        Reader(Context ctx, Piece p, double srcA) throws Exception {
            if (p.pcm != null) {
                // the page's voice effect render: float32 stereo at pcmRate, its first frame = source second pcmFrom
                src = null;
                rate = p.pcmRate;
                raw = new RandomAccessFile(new File(ctx.getCacheDir(), p.pcm), "r");
                raw.seek(Math.max(0, Math.round((srcA - p.pcmFrom) * rate)) * 8);
            } else {
                src = new Source(ctx, p.uri);
                rate = src.rate;
                pos = Math.max(0, Math.round(srcA * rate));
                if (rate <= 0) srcDone = true;
            }
            if (Math.abs(p.rate - 1) > 1e-4 || rate != SR) {
                sonic = new SonicAudioProcessor();
                sonic.setSpeed((float) p.rate);
                sonic.setPitch(p.changePitch ? (float) p.rate : 1f);
                sonic.setOutputSampleRateHz(SR);
                sonic.configure(new AudioProcessor.AudioFormat(Math.max(rate, 1), 2, androidx.media3.common.C.ENCODING_PCM_16BIT));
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

        private void push(ByteBuffer o) {
            int fr = o.remaining() / 4;
            if (readyN + fr > ready.length / 2) ready = Arrays.copyOf(ready, Math.max(ready.length * 2, (readyN + fr) * 2));
            for (int i = 0; i < fr * 2; i++) ready[readyN * 2 + i] = o.getShort() / 32768f;
            readyN += fr;
        }

        private void pump() throws Exception {
            if (sonic != null) {
                ByteBuffer o = sonic.getOutput();
                if (o.hasRemaining()) { push(o.order(ByteOrder.LITTLE_ENDIAN)); return; }
                if (srcDone) { if (!eosQueued) { sonic.queueEndOfStream(); eosQueued = true; } return; }
            }
            ByteBuffer in = next();
            if (in == null) return;
            if (sonic == null) { push(in); return; }
            ByteBuffer d = ByteBuffer.allocateDirect(in.remaining()).order(ByteOrder.nativeOrder());
            d.asShortBuffer().put(in.asShortBuffer());
            while (d.hasRemaining()) {
                sonic.queueInput(d);
                ByteBuffer o = sonic.getOutput();
                if (o.hasRemaining()) push(o.order(ByteOrder.LITTLE_ENDIAN));
            }
        }

        /** The next stereo 16-bit frames at the source rate (little endian), or null at the end. */
        private ByteBuffer next() throws Exception {
            if (raw != null) {
                byte[] b = new byte[8192 * 8];
                int got = raw.read(b);
                if (got < 8) { srcDone = true; return null; }
                ByteBuffer f = ByteBuffer.wrap(b, 0, got - got % 8).order(ByteOrder.LITTLE_ENDIAN);
                ByteBuffer o = ByteBuffer.allocate(f.remaining() / 2).order(ByteOrder.LITTLE_ENDIAN);
                while (f.hasRemaining()) o.putShort((short) Math.round(Math.max(-1f, Math.min(1f, f.getFloat())) * 32767f));
                o.flip();
                return o;
            }
            int bi = (int) (pos / src.blockFrames());
            short[] blk = src.block(bi);
            int off = (int) (pos - (long) bi * src.blockFrames());
            if (off * 2 >= blk.length) { srcDone = true; return null; }
            ByteBuffer o = ByteBuffer.allocate(blk.length * 2 - off * 4).order(ByteOrder.LITTLE_ENDIAN);
            o.asShortBuffer().put(blk, off * 2, blk.length - off * 2);
            pos += (blk.length - off * 2) / 2;
            if (blk.length < src.blockFrames() * 2) srcDone = pos >= (long) bi * src.blockFrames() + blk.length / 2;
            return o;
        }

        void close() {
            if (src != null) src.close();
            try { if (raw != null) raw.close(); } catch (Exception ignored) { }
            if (sonic != null) sonic.reset();
        }
    }

    /**
     * A source file's sound as stereo 16-bit PCM at its own rate, in 10 s blocks kept in the cache
     * (`leo-np-<file>-<block>-<rate>.pcm`, ~1.9 MB each, oldest go past BUDGET), so a project mixed again doesn't
     * read its 4K files again. Samples are placed by their timestamps (a decoder that removed the AAC priming starts
     * a little later than 0: silence before).
     */
    static final class Source {
        static final int BLOCK_S = 10;
        private static final java.util.Map<String, int[]> RATES = new java.util.concurrent.ConcurrentHashMap<>();
        private final Context ctx;
        private final String uri;
        final int rate;
        private final String key;
        private MediaExtractor ex;
        private MediaCodec dec;
        private int ch = 2;
        private Boolean floatOut;
        private int decBlock = -1; // the block the decoder is positioned at
        private long anchor = Long.MIN_VALUE, count; // frame index of the decoder's next output frame
        private boolean inEos, outEos;
        private short[] carry = new short[0];
        private long carryAt;

        Source(Context ctx, String uri) throws Exception {
            this.ctx = ctx;
            this.uri = uri;
            int[] r = RATES.get(uri);
            if (r == null) {
                open();
                r = new int[] { rate0, (int) (size0 % Integer.MAX_VALUE) };
                RATES.put(uri, r);
            }
            rate = r[0];
            key = Integer.toHexString(uri.hashCode()) + "_" + Integer.toHexString(r[1]);
        }

        int blockFrames() { return rate * BLOCK_S; }

        /** names this source's cache files (uri + size) */
        String key() { return key; }

        private int rate0 = -1;
        private long size0;

        private void open() throws Exception {
            ex = new MediaExtractor();
            Uri u = Uri.parse(uri);
            if ("file".equals(u.getScheme())) {
                ex.setDataSource(u.getPath());
                size0 = new File(u.getPath()).length();
            } else {
                try (android.os.ParcelFileDescriptor fd = ctx.getContentResolver().openFileDescriptor(u, "r")) {
                    size0 = fd.getStatSize();
                    ex.setDataSource(fd.getFileDescriptor());
                } catch (Exception e) {
                    throw new java.io.IOException(e.getMessage() + " (" + uri + ")", e);
                }
            }
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat f = ex.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime == null || !mime.startsWith("audio/")) continue;
                ex.selectTrack(i);
                ch = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                rate0 = f.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                dec = MediaCodec.createDecoderByType(mime);
                dec.configure(f, null, null, 0);
                dec.start();
                return;
            }
        }

        short[] block(int b) throws Exception {
            File f = new File(ctx.getCacheDir(), "leo-np-" + key + "-" + b + "-" + rate + ".pcm");
            if (f.exists()) {
                byte[] bytes = new byte[(int) f.length()];
                try (RandomAccessFile r = new RandomAccessFile(f, "r")) { r.readFully(bytes); }
                f.setLastModified(System.currentTimeMillis());
                short[] s = new short[bytes.length / 2];
                ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(s);
                return s;
            }
            short[] s = decode(b);
            File tmp = new File(f.getPath() + ".tmp");
            try (RandomAccessFile w = new RandomAccessFile(tmp, "rw")) {
                ByteBuffer bb = ByteBuffer.allocate(s.length * 2).order(ByteOrder.LITTLE_ENDIAN);
                bb.asShortBuffer().put(s);
                w.setLength(0);
                w.write(bb.array());
            }
            tmp.renameTo(f);
            return s;
        }

        private short[] decode(int b) throws Exception {
            if (ex == null) open();
            if (dec == null) return new short[0];
            long b0 = (long) b * blockFrames(), b1 = b0 + blockFrames();
            if (decBlock != b) {
                ex.seekTo(b0 * 1000000L / rate, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                dec.flush();
                anchor = Long.MIN_VALUE;
                inEos = outEos = false;
                carry = new short[0];
            }
            short[] out = new short[blockFrames() * 2];
            long end = b0; // one past the last frame written
            if (carry.length > 0) {
                for (int i = 0; i < carry.length / 2; i++) {
                    long idx = carryAt + i;
                    if (idx >= b0 && idx < b1) { out[(int) (idx - b0) * 2] = carry[i * 2]; out[(int) (idx - b0) * 2 + 1] = carry[i * 2 + 1]; end = Math.max(end, idx + 1); }
                }
                carry = new short[0];
            }
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            while (!outEos && end < b1) {
                while (!inEos) {
                    int ib = dec.dequeueInputBuffer(0);
                    if (ib < 0) break;
                    int sz = ex.readSampleData(dec.getInputBuffer(ib), 0);
                    if (sz < 0) { dec.queueInputBuffer(ib, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEos = true; }
                    else { dec.queueInputBuffer(ib, 0, sz, ex.getSampleTime(), 0); ex.advance(); }
                }
                int ob = dec.dequeueOutputBuffer(info, 2000);
                if (ob == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = dec.getOutputFormat();
                    ch = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    floatOut = null;
                    continue;
                }
                if (ob < 0) continue;
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outEos = true;
                ByteBuffer o = dec.getOutputBuffer(ob);
                if (o != null && info.size > 0) {
                    if (floatOut == null) {
                        MediaFormat of = dec.getOutputFormat();
                        floatOut = of.containsKey(MediaFormat.KEY_PCM_ENCODING) && of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT;
                    }
                    boolean fl = floatOut;
                    o.position(info.offset).limit(info.offset + info.size);
                    o.order(ByteOrder.nativeOrder());
                    int frames = info.size / ((fl ? 4 : 2) * ch);
                    // placed by the first timestamp after a seek, then counted (one clock per decoding run)
                    if (anchor == Long.MIN_VALUE) { anchor = Math.round(info.presentationTimeUs * rate / 1e6); count = 0; }
                    short[] over = null;
                    long overAt = 0;
                    for (int i = 0; i < frames; i++) {
                        short l, r;
                        if (fl) { l = f2s(o.getFloat()); r = ch > 1 ? f2s(o.getFloat()) : l; for (int c = 2; c < ch; c++) o.getFloat(); }
                        else { l = o.getShort(); r = ch > 1 ? o.getShort() : l; for (int c = 2; c < ch; c++) o.getShort(); }
                        long idx = anchor + count++;
                        if (idx >= b0 && idx < b1) { out[(int) (idx - b0) * 2] = l; out[(int) (idx - b0) * 2 + 1] = r; end = Math.max(end, idx + 1); }
                        else if (idx >= b1) {
                            if (over == null) { over = new short[(frames - i) * 2]; overAt = idx; }
                            over[(int) (idx - overAt) * 2] = l;
                            over[(int) (idx - overAt) * 2 + 1] = r;
                        }
                    }
                    if (over != null) { carry = over; carryAt = overAt; }
                }
                dec.releaseOutputBuffer(ob, false);
            }
            decBlock = b + 1;
            // the last block is cut where the sound ends
            return outEos && end < b1 ? Arrays.copyOf(out, (int) (end - b0) * 2) : out;
        }

        private static short f2s(float v) { return (short) Math.round(Math.max(-1f, Math.min(1f, v)) * 32767f); }

        void close() {
            try { if (dec != null) { dec.stop(); dec.release(); } } catch (Exception e) { Log.w(TAG, "mix decoder", e); }
            if (ex != null) ex.release();
            dec = null;
            ex = null;
        }

        /** Oldest blocks go when they pass `budget` bytes. */
        static void trim(Context ctx, long budget) {
            File[] fs = ctx.getCacheDir().listFiles((d, n) -> n.startsWith("leo-np-"));
            if (fs == null) return;
            Arrays.sort(fs, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            long total = 0;
            for (File f : fs) if ((total += f.length()) > budget) f.delete();
        }
    }
}
