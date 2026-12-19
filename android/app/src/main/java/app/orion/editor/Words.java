package app.orion.editor;

import java.io.File;
import java.nio.charset.StandardCharsets;

/** «Traducir vídeo»: the Firefox Translations models on the processor (cpp/words.h). One model in memory at a time. */
final class Words {
    interface On { void at(float p); }
    static { System.loadLibrary("leowords"); }
    private static native long open(byte[] model, byte[] vocab);
    private static native void close(long h);
    static native void halt(boolean on);
    private static native byte[][] run(long h, byte[][] lines, int threads, On on);

    private static long model = 0;
    private static String here = "";

    static void free() { if (model != 0) close(model); model = 0; here = ""; }

    static String[] translate(File file, File vocab, String[] lines, On on) throws Exception {
        if (!here.equals(file.getPath())) {
            free();
            model = open(file.getPath().getBytes(StandardCharsets.UTF_8), vocab.getPath().getBytes(StandardCharsets.UTF_8));
            if (model == 0) throw new Exception("bad model");
            here = file.getPath();
        }
        byte[][] in = new byte[lines.length][];
        for (int i = 0; i < in.length; i++) in[i] = lines[i].getBytes(StandardCharsets.UTF_8);
        // the fast cores only (S22: 1 + 3): the small ones would keep the rest waiting
        byte[][] out = run(model, in, Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors() / 2)), on);
        if (out == null) throw new Exception("cancelled");
        String[] r = new String[out.length];
        for (int i = 0; i < r.length; i++) r[i] = new String(out[i], StandardCharsets.UTF_8);
        return r;
    }
}
