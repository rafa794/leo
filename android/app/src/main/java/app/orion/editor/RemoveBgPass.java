package app.orion.editor;

import android.content.Context;
import android.opengl.GLES20;
import android.util.Log;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * «Quitar fondo» on a video clip, all on the phone's GPU (no frame crosses the WebView bridge): each frame is drawn
 * small (288×512, landscape pictures turned for the model), read back (0.6 MB), run through RVM (leogpu.cpp, ncnn +
 * Vulkan, recurrent so the edge doesn't flicker), and the matte comes back as a texture that becomes the picture's
 * alpha. What is cut out stays transparent, so the background (or what is behind) shows, as in the preview.
 * Model files: rvm.ncnn.param / .bin in NativeAiPlugin's ncnn folder (release ai-gpu-1), downloaded before the export.
 */
final class RemoveBgPass implements GlEffect {
    private static final String TAG = "LeoRemoveBg";
    static final int MW = 288, MH = 512;
    private static boolean lib;
    static {
        try {
            System.loadLibrary("leogpu");
            lib = true;
        } catch (Throwable e) {
            Log.w(TAG, "no gpu lib: " + e);
        }
    }
    private static native boolean rvmLoad(String param, String bin);
    private static native long rvmNew();
    private static native void rvmFree(long h);
    private static native boolean rvmRun(long h, ByteBuffer rgba, ByteBuffer alpha);

    // small picture for the model: s = small uv; landscape: u = (s.y, 1 - s.x)
    private static final String FS_SMALL = "precision mediump float;\nuniform sampler2D uTex;\nuniform float uTurn;\nvarying vec2 vUv;\n"
        + "void main() { vec2 u = uTurn > 0.5 ? vec2(vUv.y, 1.0 - vUv.x) : vUv; gl_FragColor = vec4(texture2D(uTex, u).rgb, 1.0); }\n";
    // the frame with the matte as alpha; mask uv for frame uv u: landscape s = (1 - u.y, u.x)
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform sampler2D uMask;\nuniform float uTurn;\nvarying vec2 vUv;\n"
        + "void main() {\n"
        + "  vec4 c = texture2D(uTex, vUv);\n"
        + "  vec2 s = uTurn > 0.5 ? vec2(1.0 - vUv.y, vUv.x) : vUv;\n"
        + "  float m = texture2D(uMask, vec2(s.x, 1.0 - s.y)).r;\n" // the matte's rows are top first
        + "  gl_FragColor = vec4(c.rgb, c.a * m);\n"
        + "}\n";

    /** Loads RVM once for the app (false: no GPU / no files → the export must not use this pass). */
    static boolean ready(Context ctx) {
        if (!lib) return false;
        File dir = ctx.getExternalFilesDir("ncnn");
        if (dir == null) dir = new File(ctx.getFilesDir(), "ncnn");
        File p = new File(dir, "rvm.ncnn.param"), b = new File(dir, "rvm.ncnn.bin");
        if (!p.exists() || !b.exists()) return false;
        long t = System.currentTimeMillis();
        boolean ok = rvmLoad(p.getPath(), b.getPath());
        Log.i(TAG, "rvm ready " + ok + " in " + (System.currentTimeMillis() - t) + " ms");
        return ok;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        if (!ready(context)) throw new VideoFrameProcessingException("Quitar fondo: RVM not available on the GPU");
        final GlProgram small;
        try {
            small = GpuPass.program(FS_SMALL);
        } catch (Exception e) {
            throw VideoFrameProcessingException.from(e);
        }
        return new GpuPass(FS) {
            final long state = rvmNew();
            final ByteBuffer rgba = ByteBuffer.allocateDirect(MW * MH * 4).order(ByteOrder.nativeOrder());
            final ByteBuffer alpha = ByteBuffer.allocateDirect(MW * MH).order(ByteOrder.nativeOrder());
            final int[] fbo = new int[1], tex = new int[2];
            long frames, ms;

            @Override
            void uniforms(double s, long t) throws Exception {
                boolean turn = w > h;
                if (fbo[0] == 0) {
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
                    GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, MW, MH, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
                }
                // 1. the small picture, read back
                int[] prevFbo = new int[1], vp = new int[4];
                GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, prevFbo, 0);
                GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, vp, 0);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
                GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, tex[0], 0);
                GLES20.glViewport(0, 0, MW, MH);
                small.use();
                small.setSamplerTexIdUniform("uTex", input, 0);
                small.setFloatsUniformIfPresent("uTurn", new float[] { turn ? 1 : 0 });
                GpuPass.draw(small);
                rgba.clear();
                GLES20.glReadPixels(0, 0, MW, MH, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, rgba);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, prevFbo[0]);
                GLES20.glViewport(vp[0], vp[1], vp[2], vp[3]);
                // GL rows come bottom first: flip them for the model (top first)
                flipRows(rgba);
                // 2. the model
                long t0 = System.nanoTime();
                rgba.rewind();
                alpha.clear();
                if (!rvmRun(state, rgba, alpha)) throw new Exception("RVM failed");
                ms += (System.nanoTime() - t0) / 1_000_000;
                if (++frames % 60 == 0) Log.i(TAG, frames + " frames, model " + ms / frames + " ms a frame");
                // 3. the matte as a texture
                alpha.rewind();
                GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE1);
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[1]);
                GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, MW, MH, 0, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, alpha);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
                p.use();
                texture("uTex", input, 0);
                texture("uMask", tex[1], 1);
                f("uTurn", turn ? 1 : 0);
            }

            final byte[] row = new byte[MW * 4], row2 = new byte[MW * 4];

            void flipRows(ByteBuffer b) {
                for (int y = 0; y < MH / 2; y++) {
                    int a = y * MW * 4, z = (MH - 1 - y) * MW * 4;
                    b.position(a); b.get(row);
                    b.position(z); b.get(row2);
                    b.position(a); b.put(row2);
                    b.position(z); b.put(row);
                }
                b.rewind();
            }

            @Override
            void free() throws androidx.media3.common.util.GlUtil.GlException {
                Log.i(TAG, "piece done: " + frames + " frames, model " + (frames > 0 ? ms / frames : 0) + " ms a frame");
                small.delete();
                if (fbo[0] != 0) {
                    GLES20.glDeleteFramebuffers(1, fbo, 0);
                    GLES20.glDeleteTextures(2, tex, 0);
                }
                rvmFree(state);
            }
        };
    }
}



