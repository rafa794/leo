package app.orion.editor;

import ai.onnxruntime.NodeInfo;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import ai.onnxruntime.providers.NNAPIFlags;
import android.content.Context;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Map;

/**
 * Voice effects on Android, all native (F5, his choice 18 Dec): «Aislar voz», «Quitar voz», «Mejorar voz» Normal /
 * Potente. Same steps as the page's `ai/voice.worker.ts` + `lib/voiceEnhance.ts` + `ai/gtcrn.ts` (kept there for the
 * computer / web, and as the fallback): the source's sound decoded by {@link NativeMix.Source}, at 48 kHz, RNNoise in C
 * ({@link Rnnoise}, JNI), GTCRN on ONNX Runtime (one frame at a time with its caches), then the studio chain. The
 * result is written as float32 stereo 48 kHz to `leo-vfx-*.f32` in the cache, which {@link NativeMix} reads like the
 * page's voice-effect renders; the same range asked again is read from there.
 */
final class VoiceFx {
    private static final String TAG = "LeoVoice";
    static final int SR = 48000;
    /** RNNoise output lags its input by this many samples (measured, as in voice.worker.ts) */
    static int RNNOISE_DELAY = 960;

    interface Progress { void at(double p); }

    /** {uri, mode, from, to, ep?} → the cache file (from the cache when it is there) */
    static String run(Context ctx, String uri, String mode, double from, double to, String ep, Progress tick) throws Exception {
        NativeMix.Source src = new NativeMix.Source(ctx, uri);
        String name = "leo-vfx-" + src.key() + "-" + mode + "-" + Math.round(from * 1000) + "-" + Math.round(to * 1000) + ".f32";
        File out = new File(ctx.getCacheDir(), name);
        if (out.exists() && out.length() > 0) {
            out.setLastModified(System.currentTimeMillis());
            return name;
        }
        long t0 = System.nanoTime();
        float[][] ch = decode(src, from, to);
        long t1 = System.nanoTime();
        tick.at(0.1);
        float[][] res = process(ctx, ch, mode, ep, p -> tick.at(0.1 + p * 0.85));
        long t2 = System.nanoTime();
        File tmp = new File(out.getPath() + ".tmp");
        int n = res[0].length;
        try (RandomAccessFile w = new RandomAccessFile(tmp, "rw")) {
            w.setLength(0);
            ByteBuffer bb = ByteBuffer.allocate(Math.min(n, 1 << 16) * 8).order(ByteOrder.LITTLE_ENDIAN);
            for (int i = 0; i < n; ) {
                bb.clear();
                int m = Math.min(n - i, 1 << 16);
                for (int k = 0; k < m; k++, i++) bb.putFloat(res[0][i]).putFloat(res[res.length > 1 ? 1 : 0][i]);
                w.write(bb.array(), 0, m * 8);
            }
        }
        if (!tmp.renameTo(out)) throw new java.io.IOException("could not write " + name);
        trim(ctx, 400_000_000L, out);
        Log.i(TAG, mode + " " + String.format("%.1f", n / (double) SR) + " s: decode " + (t1 - t0) / 1000000 + " ms, process " + (t2 - t1) / 1000000 + " ms (" + ep + ")");
        tick.at(1);
        return name;
    }

    /** Keeps the voice renders under `budget` bytes: the least recently used go first (never `keep`). */
    static void trim(Context ctx, long budget, File keep) {
        File[] fs = ctx.getCacheDir().listFiles((d, n) -> n.startsWith("leo-vfx-") && n.endsWith(".f32"));
        if (fs == null) return;
        java.util.Arrays.sort(fs, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        long sum = 0;
        for (File f : fs) {
            sum += f.length();
            if (sum > budget && !f.equals(keep)) f.delete();
        }
    }

    /** [from, to) of the source at 48 kHz, one array per channel (one only when both are the same). */
    static float[][] decode(NativeMix.Source src, double from, double to) throws Exception {
        int rate = src.rate;
        long f0 = Math.max(0, Math.round(from * rate)), f1 = Math.max(f0 + 1, Math.round(to * rate));
        int n = (int) (f1 - f0);
        float[] L = new float[n], R = new float[n];
        int bf = src.blockFrames();
        boolean same = true;
        for (long b = f0 / bf; b * bf < f1; b++) {
            short[] s = src.block((int) b);
            long base = b * bf;
            for (int i = 0; i < s.length / 2; i++) {
                long idx = base + i;
                if (idx < f0 || idx >= f1) continue;
                int j = (int) (idx - f0);
                L[j] = s[i * 2] / 32768f;
                R[j] = s[i * 2 + 1] / 32768f;
                if (same && s[i * 2] != s[i * 2 + 1]) same = false;
            }
        }
        float[][] ch = same ? new float[][] { L } : new float[][] { L, R };
        if (rate != SR) for (int c = 0; c < ch.length; c++) ch[c] = resample(ch[c], rate, SR);
        return ch;
    }

    /** Windowed-sinc resampler (any ratio, 32 taps a side, cut below the lower Nyquist), kernel tabled in 1/PH steps. */
    static float[] resample(float[] x, int from, int to) {
        int n = (int) Math.ceil(x.length * (double) to / from);
        float[] y = new float[n];
        double step = (double) from / to, fc = Math.min(1.0, (double) to / from) * 0.95;
        final int half = 32, PH = 512, W = 2 * half;
        float[] tab = new float[(PH + 1) * W];
        for (int ph = 0; ph <= PH; ph++) {
            double frac = ph / (double) PH, sum = 0;
            for (int k = 0; k < W; k++) {
                double t = frac + half - 1 - k; // (pos - j) for j = c - half + 1 + k
                double sinc = t == 0 ? fc : Math.sin(Math.PI * fc * t) / (Math.PI * t);
                double w = 0.5 + 0.5 * Math.cos(Math.PI * t / half);
                tab[ph * W + k] = (float) (sinc * w);
                sum += sinc * w;
            }
            for (int k = 0; k < W; k++) tab[ph * W + k] /= sum;
        }
        for (int i = 0; i < n; i++) {
            double pos = i * step;
            int c = (int) Math.floor(pos);
            int ph = (int) Math.round((pos - c) * PH), o = ph * W, j0 = c - half + 1;
            double s = 0;
            if (j0 >= 0 && j0 + W <= x.length) for (int k = 0; k < W; k++) s += x[j0 + k] * tab[o + k];
            else for (int k = 0; k < W; k++) { int j = j0 + k; if (j >= 0 && j < x.length) s += x[j] * tab[o + k]; }
            y[i] = (float) s;
        }
        return y;
    }

    static float[][] process(Context ctx, float[][] ch, String mode, String ep, Progress tick) throws Exception {
        int n = ch[0].length;
        boolean enhance = mode.startsWith("enhance"), pro = mode.equals("enhance-pro");
        // the channels' RNNoise and «Potente»'s GTCRN don't depend on each other: they run side by side
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(ch.length + 1);
        try {
            long r0 = System.nanoTime();
            java.util.concurrent.Future<float[]> gtcrn = null;
            if (pro) {
                gtcrn = pool.submit(() -> {
                    // 2) «Potente»: the GTCRN model on the 16 kHz mono mix
                    float[] mono = new float[n];
                    for (float[] c : ch) for (int i = 0; i < n; i++) mono[i] += c[i] / ch.length;
                    long g0 = System.nanoTime();
                    float[] e16 = Gtcrn.get(ctx, ep).enhance(down3(mono), p -> tick.at(p * 0.8));
                    long g1 = System.nanoTime();
                    float[] enh = up3(e16, n);
                    Log.i(TAG, "GTCRN: model + down3 " + (g1 - g0) / 1000000 + " ms, up3 " + (System.nanoTime() - g1) / 1000000 + " ms");
                    return enh;
                });
            }
            java.util.List<java.util.concurrent.Future<float[]>> parts = new java.util.ArrayList<>();
            for (int c0 = 0; c0 < ch.length; c0++) {
                final int c = c0;
                parts.add(pool.submit(() -> {
                    float[] v = denoise(ch[c]);
                    if (!enhance) {
                        if (mode.equals("remove-voice")) for (int i = 0; i < n; i++) v[i] = ch[c][i] - v[i];
                        return v;
                    }
                    // 1) light denoise: mostly the RNNoise voice, a touch of the original so it doesn't sound "underwater"
                    if (!pro) for (int i = 0; i < n; i++) v[i] = v[i] * 0.85f + ch[c][i] * 0.15f;
                    // («Potente»: the RNNoise air above 7.5 kHz goes on top of GTCRN's voice)
                    return pro ? highBand(v) : v;
                }));
            }
            float[][] voice = new float[ch.length][];
            for (int c = 0; c < ch.length; c++) voice[c] = parts.get(c).get();
            Log.i(TAG, "RNNoise " + ch.length + " ch " + (System.nanoTime() - r0) / 1000000 + " ms");
            if (!enhance) return voice;
            if (gtcrn != null) {
                float[] enh = gtcrn.get();
                for (float[] v : voice) for (int i = 0; i < n; i++) v[i] += enh[i];
            }
            tick.at(0.8);
            // 3) studio chain
            long c0 = System.nanoTime();
            float[][] r = enhanceChain(voice, p -> tick.at(0.8 + p * 0.2));
            Log.i(TAG, "studio chain " + (System.nanoTime() - c0) / 1000000 + " ms");
            return r;
        } finally {
            pool.shutdownNow();
        }
    }

    /** RNNoise over one channel, delay compensated (input scaled to 16-bit as RNNoise expects). */
    static float[] denoise(float[] in) {
        int N = 480, total = in.length + RNNOISE_DELAY;
        float[] buf = new float[(total + N - 1) / N * N];
        for (int i = 0; i < in.length; i++) buf[i] = in[i] * 32768f;
        Rnnoise.process(buf);
        float[] out = new float[in.length];
        for (int o = 0; o < out.length; o++) out[o] = buf[o + RNNOISE_DELAY] / 32768f;
        return out;
    }

    /* ---------- GTCRN (ai/gtcrn.ts): 16 kHz mono, STFT 512 / hop 256, sqrt-Hann, one frame per run ---------- */

    static final class Gtcrn {
        private static Gtcrn one;
        private static String oneEp;
        final OrtSession s;
        final String ep;
        static final int N = 512, HOP = 256, BINS = 257;
        static final float[] WIN = new float[N];
        static {
            for (int i = 0; i < N; i++) WIN[i] = (float) Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
        }
        static final String[] CACHES = { "conv_cache", "tra_cache", "inter_cache" };
        static final long[][] SHAPES = { { 2, 1, 16, 16, 33 }, { 2, 3, 1, 1, 16 }, { 2, 1, 33, 16 } };

        static synchronized Gtcrn get(Context ctx, String ep) throws Exception {
            if (ep == null) ep = "cpu";
            if (one == null || !ep.equals(oneEp)) {
                if (one != null) one.s.close();
                one = new Gtcrn(ctx, ep);
                oneEp = ep;
            }
            return one;
        }

        private Gtcrn(Context ctx, String ep) throws Exception {
            byte[] model;
            try (InputStream in = ctx.getAssets().open("public/models/gtcrn/gtcrn_simple.onnx")) {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] tmp = new byte[1 << 16];
                for (int r; (r = in.read(tmp)) > 0; ) b.write(tmp, 0, r);
                model = b.toByteArray();
            }
            OrtSession.SessionOptions o = new OrtSession.SessionOptions();
            o.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            String used = ep;
            switch (ep) {
                case "nnapi": o.addNnapi(); break;
                case "nnapi16": o.addNnapi(EnumSet.of(NNAPIFlags.USE_FP16)); break;
                case "xnnpack": {
                    Map<String, String> x = new HashMap<>();
                    x.put("intra_op_num_threads", "1");
                    o.addXnnpack(x);
                    o.setIntraOpNumThreads(1);
                    break;
                }
                default:
                    used = "cpu";
                    o.setIntraOpNumThreads(1); // (one small frame at a time: more threads only add overhead)
            }
            s = OrtEnvironment.getEnvironment().createSession(model, o);
            this.ep = used;
        }

        // (tried: long sounds in 4 stretches at once, each warmed up 2 s earlier — only 6 → 4 s for 77 s on the S22 and
        // the joins no longer matched the page's single run (p95 0.59 dB): one run, as the page does)
        float[] enhance(float[] x, Progress tick) throws Exception {
            OrtEnvironment env = OrtEnvironment.getEnvironment();
            float[] out = new float[x.length];
            Map<String, NodeInfo> ins = s.getInputInfo();
            // tensors made once over direct buffers (ORT reads them in place): each frame only fills them
            FloatBuffer mixB = direct(BINS * 2);
            FloatBuffer[] cacheB = new FloatBuffer[CACHES.length];
            Map<String, OnnxTensor> feeds = new HashMap<>();
            try {
                feeds.put("mix", OnnxTensor.createTensor(env, mixB, new long[] { 1, BINS, 1, 2 }));
                for (int k = 0; k < CACHES.length; k++) {
                    long sz = 1;
                    for (long d : SHAPES[k]) sz *= d;
                    cacheB[k] = direct((int) sz);
                    if (ins.containsKey(CACHES[k])) feeds.put(CACHES[k], OnnxTensor.createTensor(env, cacheB[k], SHAPES[k]));
                }
                double[] re = new double[N], im = new double[N];
                int frames = (int) Math.ceil(x.length / (double) HOP) + 1;
                for (int f = 0; f < frames; f++) {
                    if (f % 200 == 0) tick.at(f / (double) frames);
                    int start = f * HOP - HOP;
                    for (int i = 0; i < N; i++) {
                        int j = start + i;
                        re[i] = j >= 0 && j < x.length ? x[j] * WIN[i] : 0;
                        im[i] = 0;
                    }
                    Fft.fft(re, im, false);
                    for (int k = 0; k < BINS; k++) { mixB.put(k * 2, (float) re[k]); mixB.put(k * 2 + 1, (float) im[k]); }
                    try (OrtSession.Result r = s.run(feeds)) {
                        for (int k = 0; k < CACHES.length; k++) {
                            java.util.Optional<OnnxValue> v = r.get(CACHES[k] + "_out");
                            if (v.isPresent()) {
                                FloatBuffer src = ((OnnxTensor) v.get()).getFloatBuffer();
                                cacheB[k].rewind();
                                cacheB[k].put(src);
                                cacheB[k].rewind();
                            }
                        }
                        FloatBuffer e = ((OnnxTensor) r.get("enh").get()).getFloatBuffer();
                        for (int k = 0; k < BINS; k++) { re[k] = e.get(k * 2); im[k] = e.get(k * 2 + 1); }
                    }
                    for (int k = 1; k < N / 2; k++) { re[N - k] = re[k]; im[N - k] = -im[k]; }
                    Fft.fft(re, im, true);
                    for (int i = 0; i < N; i++) {
                        int j = start + i;
                        if (j >= 0 && j < out.length) out[j] += (float) (re[i] * WIN[i]);
                    }
                }
            } finally {
                for (OnnxTensor t : feeds.values()) t.close();
            }
            tick.at(1);
            return out;
        }

        private static FloatBuffer direct(int n) {
            return ByteBuffer.allocateDirect(n * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        }
    }

    /** Small in-place radix-2 FFT of size 512 (as in gtcrn.ts). */
    static final class Fft {
        static final int N = 512;
        static final int[] REV = new int[N];
        static final double[] COS = new double[N / 2], SIN = new double[N / 2];
        static {
            for (int i = 0, j = 0; i < N; i++) {
                REV[i] = j;
                int bit = N >> 1;
                while ((j & bit) != 0) { j ^= bit; bit >>= 1; }
                j |= bit;
            }
            for (int k = 0; k < N / 2; k++) { COS[k] = Math.cos(2 * Math.PI * k / N); SIN[k] = Math.sin(2 * Math.PI * k / N); }
        }

        static void fft(double[] re, double[] im, boolean inverse) {
            for (int i = 0; i < N; i++) {
                int j = REV[i];
                if (j > i) {
                    double t = re[i]; re[i] = re[j]; re[j] = t;
                    t = im[i]; im[i] = im[j]; im[j] = t;
                }
            }
            for (int size = 2; size <= N; size <<= 1) {
                int stride = N / size;
                for (int s = 0; s < N; s += size)
                    for (int k = 0; k < size / 2; k++) {
                        double wr = COS[k * stride], wi = inverse ? SIN[k * stride] : -SIN[k * stride];
                        int a = s + k, b = a + size / 2;
                        double tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
                        re[b] = re[a] - tr; im[b] = im[a] - ti;
                        re[a] += tr; im[a] += ti;
                    }
            }
            if (inverse) for (int i = 0; i < N; i++) { re[i] /= N; im[i] /= N; }
        }
    }

    /* ---------- the studio chain (lib/voiceEnhance.ts, same numbers) ---------- */

    static final double TARGET_LUFS = -14;
    static final double CEILING = Math.pow(10, -1 / 20.0);

    /** b0 b1 b2 a1 a2 (normalised) */
    static double[] biquad(String type, double f, double q, double gainDb) {
        double w = 2 * Math.PI * f / SR, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q), A = Math.pow(10, gainDb / 40);
        double b0, b1, b2, a0, a1, a2;
        switch (type) {
            case "hp": b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
            case "lp": b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
            case "peak": b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A; break;
            default: {
                double s = 2 * Math.sqrt(A) * alpha;
                b0 = A * (A + 1 + (A - 1) * cos + s); b1 = -2 * A * (A - 1 + (A + 1) * cos); b2 = A * (A + 1 + (A - 1) * cos - s);
                a0 = A + 1 - (A - 1) * cos + s; a1 = 2 * (A - 1 - (A + 1) * cos); a2 = A + 1 - (A - 1) * cos - s;
            }
        }
        return new double[] { b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0 };
    }

    static float[] filter(float[] x, double[] c) {
        float[] y = new float[x.length];
        double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (int i = 0; i < x.length; i++) {
            double v = x[i];
            double o = c[0] * v + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2;
            x2 = x1; x1 = v; y2 = y1; y1 = o;
            y[i] = (float) o;
        }
        return y;
    }

    static double coef(double ms) { return Math.exp(-1 / (ms / 1000 * SR)); }
    static double db(double v) { return 20 * Math.log10(Math.max(v, 1e-9)); }

    static float[] detector(float[][] chs) {
        float[] d = new float[chs[0].length];
        for (float[] c : chs) for (int i = 0; i < d.length; i++) d[i] = Math.max(d[i], Math.abs(c[i]));
        return d;
    }

    static float[] envelope(float[] abs, double attackMs, double releaseMs) {
        double a = coef(attackMs), r = coef(releaseMs), v = 0;
        float[] e = new float[abs.length];
        for (int i = 0; i < abs.length; i++) {
            double x = abs[i];
            v = x > v ? a * v + (1 - a) * x : r * v + (1 - r) * x;
            e[i] = (float) v;
        }
        return e;
    }

    static float[][] expander(float[][] chs, double range) {
        float[] env = envelope(detector(chs), 2, 80);
        int B = SR / 20;
        int nb = env.length / B;
        if (nb < 4) return chs;
        double[] blocks = new double[nb];
        for (int b = 0; b < nb; b++) {
            double s = 0;
            for (int k = b * B; k < b * B + B; k++) s += env[k];
            blocks[b] = s / B;
        }
        java.util.Arrays.sort(blocks);
        double floorDb = db(blocks[(int) Math.floor(nb * 0.15)]);
        double thr = Math.min(floorDb + 10, db(blocks[nb - 1]) - 20);
        double ga = coef(5), gr = coef(60);
        float[][] out = new float[chs.length][];
        for (int ci = 0; ci < chs.length; ci++) {
            float[] c = chs[ci], o = new float[c.length];
            double g = 1;
            for (int i = 0; i < c.length; i++) {
                double l = db(env[i]);
                double red = l < thr ? Math.max(-range, l - thr) : 0;
                double target = Math.pow(10, red / 20);
                g = target < g ? ga * g + (1 - ga) * target : gr * g + (1 - gr) * target;
                o[i] = (float) (c[i] * g);
            }
            out[ci] = o;
        }
        return out;
    }

    static float[] voiceEq(float[] x) {
        float[] y = filter(x, biquad("peak", 300, 1, -2.5));
        y = filter(y, biquad("peak", 3500, 0.9, 3));
        return filter(y, biquad("highshelf", 10000, 0.7, 2));
    }

    static float[][] deEss(float[][] chs) {
        double[] hpc = biquad("hp", 5000, 0.7, 0);
        float[][] highs = new float[chs.length][];
        for (int c = 0; c < chs.length; c++) highs[c] = filter(chs[c], hpc);
        float[] hiEnv = envelope(detector(highs), 1, 40), fullEnv = envelope(detector(chs), 1, 40);
        int n = chs[0].length;
        float[] gain = new float[n];
        double ga = coef(1), gr = coef(50), g = 1, floor = Math.pow(10, -8 / 20.0);
        for (int i = 0; i < n; i++) {
            double ratio = hiEnv[i] / Math.max(fullEnv[i], 1e-9);
            double target = 1;
            if (ratio > 0.45 && hiEnv[i] > 0.01) target = Math.max(floor, 0.45 / ratio);
            g = target < g ? ga * g + (1 - ga) * target : gr * g + (1 - gr) * target;
            gain[i] = (float) g;
        }
        float[][] out = new float[chs.length][];
        for (int c = 0; c < chs.length; c++) {
            float[] o = new float[n], h = highs[c], x = chs[c];
            for (int i = 0; i < n; i++) o[i] = x[i] + (gain[i] - 1) * h[i];
            out[c] = o;
        }
        return out;
    }

    static float[][] compress(float[][] chs, double thrDb, double ratio) {
        float[] env = envelope(detector(chs), 10, 120);
        double knee = 6;
        float[][] out = new float[chs.length][];
        for (int ci = 0; ci < chs.length; ci++) {
            float[] c = chs[ci], o = new float[c.length];
            for (int i = 0; i < c.length; i++) {
                double over = db(env[i]) - thrDb, red = 0;
                if (over > knee / 2) red = over * (1 / ratio - 1);
                else if (over > -knee / 2) red = (1 / ratio - 1) * Math.pow(over + knee / 2, 2) / (2 * knee);
                o[i] = (float) (c[i] * Math.pow(10, red / 20));
            }
            out[ci] = o;
        }
        return out;
    }

    static double loudness(float[][] chs) {
        double[] shelf = { 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585 };
        double[] hp = { 1, -2, 1, -1.99004745483398, 0.99007225036621 };
        float[][] k = new float[chs.length][];
        for (int c = 0; c < chs.length; c++) k[c] = filter(filter(chs[c], shelf), hp);
        int B = (int) Math.round(0.4 * SR), step = B / 4;
        java.util.ArrayList<Double> z = new java.util.ArrayList<>();
        for (int i = 0; i + B <= k[0].length; i += step) {
            double s = 0;
            for (float[] c : k) for (int j = i; j < i + B; j++) s += (double) c[j] * c[j];
            z.add(s / B);
        }
        if (z.isEmpty()) return Double.NEGATIVE_INFINITY;
        double absSum = 0; int absN = 0;
        for (double p : z) if (lufs(p) > -70) { absSum += p; absN++; }
        if (absN == 0) return Double.NEGATIVE_INFINITY;
        double rel = lufs(absSum / absN) - 10, gSum = 0; int gN = 0;
        for (double p : z) if (lufs(p) > -70 && lufs(p) > rel) { gSum += p; gN++; }
        return lufs(gSum / gN);
    }

    static double lufs(double p) { return -0.691 + 10 * Math.log10(Math.max(p, 1e-12)); }

    static float[][] limit(float[][] chs, double ceiling) {
        float[] d = detector(chs);
        int n = d.length;
        float[] g = new float[n];
        for (int i = 0; i < n; i++) g[i] = d[i] > ceiling ? (float) (ceiling / d[i]) : 1;
        double ramp = 1 / (0.005 * SR);
        for (int i = n - 2; i >= 0; i--) g[i] = (float) Math.min(g[i], g[i + 1] + ramp);
        double r = coef(60);
        for (int i = 1; i < n; i++) g[i] = (float) Math.min(g[i], r * g[i - 1] + (1 - r));
        float[][] out = new float[chs.length][];
        for (int c = 0; c < chs.length; c++) {
            float[] o = new float[n], x = chs[c];
            for (int i = 0; i < n; i++) o[i] = x[i] * g[i];
            out[c] = o;
        }
        return out;
    }

    static float[][] enhanceChain(float[][] input, Progress tick) {
        if (input.length == 0 || input[0].length == 0) return input;
        double[] hpc = biquad("hp", 80, 0.707, 0);
        float[][] chs = new float[input.length][];
        for (int c = 0; c < input.length; c++) chs[c] = filter(filter(input[c], hpc), hpc);
        tick.at(0.15);
        chs = expander(chs, 12);
        tick.at(0.3);
        for (int c = 0; c < chs.length; c++) chs[c] = voiceEq(chs[c]);
        tick.at(0.45);
        chs = deEss(chs);
        tick.at(0.6);
        chs = compress(chs, -20, 3);
        tick.at(0.75);
        double L = loudness(chs);
        if (!Double.isInfinite(L) && !Double.isNaN(L)) {
            float gain = (float) Math.pow(10, Math.min(24, TARGET_LUFS - L) / 20);
            for (float[] c : chs) for (int i = 0; i < c.length; i++) c[i] *= gain;
        }
        tick.at(0.9);
        chs = limit(chs, CEILING);
        tick.at(1);
        return chs;
    }

    /* ---------- 48 kHz ↔ 16 kHz (exact factor 3) for GTCRN ---------- */

    static final float[] TAPS;
    static final double HALF;
    static {
        int len = 96;
        double fc = 7600.0 / SR, m = (len - 1) / 2.0, sum = 0;
        double[] h = new double[len];
        for (int i = 0; i < len; i++) {
            double t = i - m;
            double s = t == 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
            h[i] = s * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (len - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (len - 1)));
            h[i] = (float) h[i];
            sum += h[i];
        }
        TAPS = new float[len];
        for (int i = 0; i < len; i++) TAPS[i] = (float) (h[i] / sum);
        HALF = (len - 1) / 2.0;
    }

    static double lowpassAt(float[] x, int i) {
        double s = 0;
        int start = (int) Math.ceil(i - HALF);
        for (int j = start; j <= i + HALF; j++) if (j >= 0 && j < x.length) s += x[j] * TAPS[(int) Math.round(j - i + HALF)];
        return s;
    }

    static float[] down3(float[] x) {
        float[] out = new float[(x.length + 2) / 3];
        for (int i = 0; i < out.length; i++) out[i] = (float) lowpassAt(x, i * 3);
        return out;
    }

    static float[] up3(float[] x, int length) {
        float[] z = new float[length];
        for (int i = 0; i < x.length && i * 3 < length; i++) z[i * 3] = x[i] * 3;
        float[] out = new float[length];
        for (int i = 0; i < length; i++) out[i] = (float) lowpassAt(z, i);
        return out;
    }

    static float[] highBand(float[] x) {
        float[] out = new float[x.length];
        for (int i = 0; i < x.length; i++) out[i] = (float) (x[i] - lowpassAt(x, i));
        return out;
    }
}
