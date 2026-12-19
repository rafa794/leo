package app.orion.editor;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

/**
 * «Texto a voz» and the dub of «Traducir vídeo»: a Piper voice in two halves (cpp/voicesplit.h). Text → how the voice
 * moves: processor; that → sound, 60–90 % of the work: GPU. While one line sounds, the next ones are being prepared. The length is known
 * after the first half, so a line too long for its place is prepared again faster and only sounds once.
 * Everything on the one thread of its caller (the GPU wants always the same), but the first half.
 */
final class Voice implements AutoCloseable {
    static final class Line { long[][] pieces; double slot; } // slot: seconds it has, 0 = any
    interface On { void at(double p); }
    private static final int HOP = 256;
    static { System.loadLibrary("leogpu"); }
    private static native String[] split(String onnx, String dir);
    private static native long load(String dir, String cache, boolean gpu, boolean half);
    private static native void unload(long h);
    private static native short[] sound(long h, float[] z, int ch, int n, float[] who);

    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final ExecutorService first = Executors.newFixedThreadPool(2); // two lines at once, two threads each
    private final OrtSession front;
    private final long net;
    final boolean gpu;
    /** ms of each half in the last run */
    double frontMs, soundMs;

    static boolean here(File dir) { return new File(dir, "dec.param").exists(); } // (written last)
    static void cut(File onnx, File dir) throws Exception { if (split(onnx.getPath(), dir.getPath()) == null) throw new Exception("not a voice I know"); }

    Voice(File dir, File cache, boolean gpu, boolean half) throws Exception {
        net = load(dir.getPath(), cache.getPath(), gpu, half);
        if (net == 0) throw new Exception("voice not loaded");
        this.gpu = gpu;
        OrtSession.SessionOptions o = new OrtSession.SessionOptions();
        o.setIntraOpNumThreads(2);
        try { front = env.createSession(new File(dir, "front.onnx").getPath(), o); } catch (Throwable e) { unload(net); throw e; }
    }
    @Override public void close() { first.shutdown(); try { first.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS); front.close(); } catch (Throwable ignored) {} unload(net); }

    private static final class Moves { float[] z, who; int ch, n; }
    private Moves moves(long[] ids, float[] scales, int speaker) throws Exception {
        long t = System.nanoTime();
        Map<String, OnnxTensor> f = new HashMap<>();
        try {
            f.put("input", OnnxTensor.createTensor(env, LongBuffer.wrap(ids), new long[] { 1, ids.length }));
            f.put("input_lengths", OnnxTensor.createTensor(env, LongBuffer.wrap(new long[] { ids.length }), new long[] { 1 }));
            f.put("scales", OnnxTensor.createTensor(env, FloatBuffer.wrap(scales), new long[] { 3 }));
            if (front.getInputNames().contains("sid")) f.put("sid", OnnxTensor.createTensor(env, LongBuffer.wrap(new long[] { speaker }), new long[] { 1 }));
            try (OrtSession.Result r = front.run(f)) {
                Moves m = new Moves();
                OnnxTensor z = (OnnxTensor) r.get(0);
                long[] s = z.getInfo().getShape();
                m.ch = (int) s[1]; m.n = (int) s[2];
                FloatBuffer b = z.getFloatBuffer();
                b.get(m.z = new float[b.remaining()]);
                if (r.size() > 1) { b = ((OnnxTensor) r.get(1)).getFloatBuffer(); b.get(m.who = new float[b.remaining()]); }
                return m;
            }
        } finally {
            for (OnnxTensor x : f.values()) x.close();
            synchronized (this) { frontMs += (System.nanoTime() - t) / 1e6; }
        }
    }

    /** every line's sound, 16 bits, one after the other in `out`; → how many samples each has. scales: noise, length, noise of the lengths */
    int[] speak(List<Line> lines, float[] scales, double speed, double most, int speaker, int rate, File out, AtomicBoolean stop, On on) throws Exception {
        frontMs = soundMs = 0;
        final int gap = (int) Math.round(rate * 0.18); // silence after each piece, as in ai/tts.worker.ts
        List<Future<List<Moves>>> next = new ArrayList<>();
        for (Line l : lines) next.add(first.submit(() -> {
            List<Moves> m = new ArrayList<>();
            double by = speed;
            for (int go = 0; go < 2; go++) {
                m.clear();
                long n = 0;
                for (long[] p : l.pieces) { if (stop.get()) throw new Exception("cancelled"); Moves x = moves(p, new float[] { scales[0], (float) (scales[1] / by), scales[2] }, speaker); m.add(x); n += (long) x.n * HOP + gap; }
                double s = n / (double) rate;
                if (go > 0 || l.slot <= 0 || s <= l.slot || m.isEmpty()) break;
                by = speed * Math.min(most, s / l.slot); // dubSpeed (ai/translateRoute.ts)
            }
            return m;
        }));
        int[] len = new int[lines.size()];
        try (FileOutputStream o = new FileOutputStream(out)) {
            for (int i = 0; i < len.length; i++) {
                for (Moves m : next.get(i).get()) {
                    if (stop.get()) throw new Exception("cancelled");
                    long t = System.nanoTime();
                    short[] s = sound(net, m.z, m.ch, m.n, m.who);
                    if (s == null) throw new Exception("no sound");
                    soundMs += (System.nanoTime() - t) / 1e6;
                    ByteBuffer b = ByteBuffer.allocate((s.length + gap) * 2).order(ByteOrder.LITTLE_ENDIAN);
                    b.asShortBuffer().put(s);
                    o.write(b.array());
                    len[i] += s.length + gap;
                }
                on.at((i + 1) / (double) len.length);
            }
        } catch (Throwable e) {
            for (Future<?> f : next) f.cancel(false);
            throw e;
        }
        return len;
    }
}
