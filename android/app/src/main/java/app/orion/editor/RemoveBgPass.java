package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import android.opengl.GLES20;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * «Quitar fondo» on a video clip, all on the phone's GPU (no frame crosses the WebView bridge): each frame is drawn
 * small (512 on its long side; the preview 320), read back (0.6 MB), run through RVM (leogpu.cpp, ncnn +
 * Vulkan, recurrent so the edge doesn't flicker), and the matte comes back as a texture that becomes the picture's
 * alpha. What is cut out stays transparent, so the background (or what is behind) shows, as in the preview.
 * With «Efectos IA» the same matte (one model run a frame) feeds {@link AiFx}, whose last shader replaces the cut.
 * Model files: rvm.ncnn.param / .bin in NativeAiPlugin's ncnn folder (release ai-gpu-1), downloaded before the export.
 */
final class RemoveBgPass implements GlEffect {
    private static final String TAG = "LeoRemoveBg";
    /** every model call runs here: ncnn hangs when a later run comes from a new thread (see leogpu.cpp) */
    static final ExecutorService RVM = Executors.newSingleThreadExecutor((r) -> {
        Thread t = new Thread(r, "leo-rvm");
        t.setDaemon(true);
        return t;
    });
    private final boolean preview;
    private final JSONObject aiFx;
    private final boolean cut;
    private final double off;
    /** «Animal u objeto»: its masks (ObjectTrack.java) instead of the model, the piece's first source second and its speed */
    private final ObjectTrack.Masks masks;
    private final double start, speed;

    /**
     * preview: a smaller picture for the model, so playing keeps up. aiFx: the clip's «Efecto IA» (see AiFx) or null;
     * cut: «Quitar fondo» is on; off: seconds of the piece already played where this part of it starts.
     */
    RemoveBgPass(boolean preview, @Nullable JSONObject aiFx, boolean cut, double off, @Nullable ObjectTrack.Masks masks, double start, double speed) {
        this.preview = preview;
        this.aiFx = aiFx;
        this.cut = cut;
        this.off = off;
        this.masks = masks;
        this.start = masks == null ? start : masks.firstFrom(start);
        this.speed = speed;
    }

    /** The matte of one picture on its own (the page's paused frame), at the export's size: w × h bytes; null = no model. */
    static byte[] still(Context ctx, Bitmap src, int[] wh) throws Exception {
        if (!ready(ctx)) return null;
        modelSize(src.getWidth(), src.getHeight(), 512, wh);
        final int w = wh[0], h = wh[1];
        Bitmap b = Bitmap.createScaledBitmap(src, w, h, true);
        ByteBuffer rgba = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder());
        ByteBuffer alpha = ByteBuffer.allocateDirect(w * h).order(ByteOrder.nativeOrder());
        b.copyPixelsToBuffer(rgba);
        boolean ok = RVM.submit(() -> {
            long state = rvmNew();
            try {
                boolean done = true;
                for (int k = 0; done && k < 3; k++) done = rvmRun(state, rgba, alpha, w, h, k == 0);
                return done;
            } finally {
                rvmFree(state);
            }
        }).get();
        if (!ok) return null;
        byte[] out = new byte[w * h];
        alpha.rewind();
        alpha.get(out);
        return out;
    }

    // dragging the playhead: one picture after another (only touched on the RVM thread)
    private static long dragState;
    private static String dragKey = "";
    private static int[] dragSeen;

    /**
     * The same for a picture seen while dragging: at the preview's size, one run that goes on from the picture before
     * (three from nothing when this one is of another clip or very different).
     */
    static byte[] drag(Context ctx, Bitmap src, String key, int[] wh) throws Exception {
        if (!ready(ctx)) return null;
        modelSize(src.getWidth(), src.getHeight(), 320, wh);
        final int w = wh[0], h = wh[1];
        Bitmap b = Bitmap.createScaledBitmap(src, w, h, true);
        int[] seen = new int[256];
        Bitmap.createScaledBitmap(b, 16, 16, true).getPixels(seen, 0, 16, 0, 0, 16, 16);
        ByteBuffer rgba = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder());
        ByteBuffer alpha = ByteBuffer.allocateDirect(w * h).order(ByteOrder.nativeOrder());
        b.copyPixelsToBuffer(rgba);
        boolean ok = RVM.submit(() -> {
            if (dragState == 0) dragState = rvmNew();
            long diff = 0;
            if (dragSeen != null) {
                for (int i = 0; i < 256; i++) diff += Math.abs((seen[i] >> 8 & 255) - (dragSeen[i] >> 8 & 255));
            }
            boolean fresh = dragSeen == null || !key.equals(dragKey) || diff > 256 * 30;
            boolean done = rvmRun(dragState, rgba, alpha, w, h, fresh);
            for (int k = 0; fresh && done && k < 2; k++) done = rvmRun(dragState, rgba, alpha, w, h, false);
            dragSeen = done ? seen : null;
            dragKey = key;
            return done;
        }).get();
        if (!ok) return null;
        byte[] out = new byte[w * h];
        alpha.rewind();
        alpha.get(out);
        return out;
    }

    /** The model's picture for a w × h one: its shape, sides in multiples of 32. */
    private static void modelSize(int w, int h, int side, int[] out) {
        double fit = side / (double) Math.max(w, h);
        out[0] = Math.max(96, (int) Math.round(w * fit / 32) * 32);
        out[1] = Math.max(96, (int) Math.round(h * fit / 32) * 32);
    }

    private static boolean lib;
    static {
        try {
            System.loadLibrary("leogpu");
            lib = true;
        } catch (Throwable e) {
            Log.w(TAG, "no gpu lib: " + e);
        }
    }
    private static native boolean rvmLoad(String param, String bin, String cache);
    private static native long rvmNew();
    private static native void rvmFree(long h);
    private static native boolean rvmRun(long h, ByteBuffer rgba, ByteBuffer alpha, int w, int ht, boolean fresh);

    private static final String FS_SMALL = "precision mediump float;\nuniform sampler2D uTex;\nvarying vec2 vUv;\n"
        + "void main() { gl_FragColor = vec4(texture2D(uTex, vUv).rgb, 1.0); }\n";
    // the frame with the matte as alpha (the matte's rows are top first)
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform sampler2D uMask;\nvarying vec2 vUv;\n"
        + "void main() {\n"
        + "  vec4 c = texture2D(uTex, vUv);\n"
        + "  gl_FragColor = vec4(c.rgb, c.a * texture2D(uMask, vec2(vUv.x, 1.0 - vUv.y)).r);\n"
        + "}\n";

    /** Loads RVM once for the app (false: no GPU / no files → the export must not use this pass). */
    static boolean ready(Context ctx) {
        if (!lib) return false;
        File dir = ctx.getExternalFilesDir("ncnn");
        if (dir == null) dir = new File(ctx.getFilesDir(), "ncnn");
        File p = new File(dir, "rvm.ncnn.param"), b = new File(dir, "rvm.ncnn.bin");
        if (!p.exists() || !b.exists()) return false;
        long t = System.currentTimeMillis();
        // (one file per phone system version: a driver update makes the old one useless)
        String cache = new File(ctx.getFilesDir(), "rvm-" + Integer.toHexString(android.os.Build.FINGERPRINT.hashCode()) + ".pipelines").getPath();
        boolean ok;
        try {
            ok = RVM.submit(() -> rvmLoad(p.getPath(), b.getPath(), cache)).get();
        } catch (Exception e) {
            ok = false;
        }
        Log.i(TAG, "rvm ready " + ok + " in " + (System.currentTimeMillis() - t) + " ms");
        return ok;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        if (masks == null && !ready(context)) throw new VideoFrameProcessingException("Quitar fondo: RVM not available on the GPU");
        final GlProgram small;
        final AiFx fx;
        try {
            small = GpuPass.program(FS_SMALL);
            fx = aiFx == null ? null : new AiFx(aiFx, off, cut);
        } catch (Exception e) {
            throw VideoFrameProcessingException.from(e);
        }
        return new GpuPass(fx == null ? FS : fx.fragment()) {
            final long state = masks == null ? rvmNew() : 0;
            double sec;
            int mw, mh;
            ByteBuffer rgba, alpha;
            byte[] row, row2;
            long last = Long.MIN_VALUE;
            final int[] fbo = new int[1], tex = new int[2];
            long frames, ms, since, runs, fxNs, fxN;

            @Override
            void uniforms(double s, long t) throws Exception {
                // (the preview's times are counted from the piece's start; loaded in the middle of a piece, the first picture
                // seen isn't its first. The export always starts at the start, at any time)
                sec = preview ? t / 1e6 : s;
                matte(t);
                if (fx != null) {
                    long t0 = System.nanoTime();
                    fx.draw(p, input, tex[1], alpha, mw, mh, runs, s, preview);
                    fxNs += System.nanoTime() - t0;
                    fxN++;
                    return;
                }
                p.use();
                texture("uTex", input, 0);
                texture("uMask", tex[1], 1);
            }

            /** tex[1] (and `alpha`) = this frame's matte */
            void matte(long t) throws Exception {
                if (fbo[0] == 0) {
                    int[] wh = new int[2];
                    modelSize(w, h, preview ? 320 : 512, wh);
                    mw = wh[0];
                    mh = wh[1];
                    rgba = ByteBuffer.allocateDirect(mw * mh * 4).order(ByteOrder.nativeOrder());
                    alpha = ByteBuffer.allocateDirect(mw * mh).order(ByteOrder.nativeOrder());
                    row = new byte[mw * 4];
                    row2 = new byte[mw * 4];
                    GLES20.glGenFramebuffers(1, fbo, 0);
                    GLES20.glGenTextures(2, tex, 0);
                    for (int k = 0; k < 2; k++) {
                        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[k]);
                        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
                        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
                        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
                        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
                    }
                    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[0]);
                    GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, mw, mh, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
                }
                if (masks != null) {
                    long t0 = System.nanoTime();
                    masks.alpha(start + sec * speed, alpha, mw, mh);
                    ms += (System.nanoTime() - t0) / 1_000_000;
                    final boolean jumped = last == Long.MIN_VALUE || Math.abs(t - last) > 200_000;
                    last = t;
                    frames++;
                    if (jumped) Log.i(TAG, "object masks, piece from " + Math.round(start * 1000) + ": pass time " + t / 1000 + " ms, source " + Math.round((start + sec * speed) * 1000) + " ms");
                    upload();
                    return;
                }
                // playing, the preview cuts every second frame or so (40 ms a run) with the matte of the one before
                if (preview && last != Long.MIN_VALUE && t >= last && t - last < 60_000) return;
                // 1. the small picture, read back
                int[] prevFbo = new int[1], vp = new int[4];
                GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, prevFbo, 0);
                GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, vp, 0);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
                GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, tex[0], 0);
                GLES20.glViewport(0, 0, mw, mh);
                small.use();
                small.setSamplerTexIdUniform("uTex", input, 0);
                GpuPass.draw(small);
                rgba.clear();
                GLES20.glReadPixels(0, 0, mw, mh, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, rgba);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, prevFbo[0]);
                GLES20.glViewport(vp[0], vp[1], vp[2], vp[3]);
                // GL rows come bottom first: flip them for the model (top first)
                flipRows(rgba);
                // 2. the model
                long t0 = System.nanoTime();
                rgba.rewind();
                alpha.clear();
                if (frames == 0) Log.i(TAG, "first run starts");
                // a first frame or a jump: the model has nothing to remember, so it sees the frame three times
                final boolean jump = last == Long.MIN_VALUE || t < last || t - last > 400_000;
                last = t;
                boolean ok = RVM.submit(() -> {
                    boolean done = rvmRun(state, rgba, alpha, mw, mh, jump);
                    for (int k = 0; jump && done && k < 2; k++) done = rvmRun(state, rgba, alpha, mw, mh, false);
                    return done;
                }).get();
                if (!ok) throw new Exception("RVM failed");
                if (jump) Log.i(TAG, mw + "x" + mh + " first picture at " + t / 1000 + " ms in " + (System.nanoTime() - t0) / 1_000_000 + " ms");
                ms += (System.nanoTime() - t0) / 1_000_000;
                if (++frames % 60 == 0) {
                    long now = System.nanoTime();
                    Log.i(TAG, frames + " frames, model " + ms / frames + " ms a frame, " + (since == 0 ? 0 : 60_000_000_000L / (now - since)) + " frames/s");
                    since = now;
                }
                // 3. the matte as a texture
                upload();
            }

            void upload() {
                alpha.rewind();
                GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE1);
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[1]);
                GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, mw, mh, 0, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, alpha);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
                runs++;
            }

            void flipRows(ByteBuffer b) {
                for (int y = 0; y < mh / 2; y++) {
                    int a = y * mw * 4, z = (mh - 1 - y) * mw * 4;
                    b.position(a); b.get(row);
                    b.position(z); b.get(row2);
                    b.position(a); b.put(row2);
                    b.position(z); b.put(row);
                }
                b.rewind();
            }

            @Override
            void free() throws androidx.media3.common.util.GlUtil.GlException {
                Log.i(TAG, "piece done: " + frames + " frames, model " + (frames > 0 ? ms / frames : 0) + " ms a frame"
                    + (fxN > 0 ? ", effect " + aiFx.optString("id") + " " + fxNs / fxN / 10_000 / 100.0 + " ms" : ""));
                small.delete();
                if (fx != null) fx.free();
                if (fbo[0] != 0) {
                    GLES20.glDeleteFramebuffers(1, fbo, 0);
                    GLES20.glDeleteTextures(2, tex, 0);
                }
                if (state != 0) RVM.execute(() -> rvmFree(state));
            }
        };
    }
}



