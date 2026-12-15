package app.orion.editor;

import android.content.Context;
import android.opengl.GLES20;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import java.util.ArrayDeque;

/**
 * «Desenfoque de movimiento» (frame echo), as src/lib/frameEcho.ts does it: the piece's own coloured frames are kept
 * (here: copies in GPU textures, at most the export size) and the frame shown is the one `base` seconds ago, blended
 * with the frames at fixed times back (`echoes`: [seconds back, weight against the picture] from `echoPlan`) as a
 * running weighted average. Frames are picked by time, nearest within 0.045 s, so the look doesn't depend on the fps.
 * History starts empty at each piece (like the web one at a clip's first frame, or after a jump).
 */
final class EchoPass implements GlEffect {
    private static final int MAX = 8; // echoes per frame («Ambas» with 4 times)
    private static final double TOL = 0.045, MAX_SPAN = 0.2, MAX_STEP = 0.25;
    private static final int MAX_FRAMES = 14;
    private static final String FS_COPY = "precision mediump float;\nuniform sampler2D uTex;\nvarying vec2 vUv;\nvoid main() { gl_FragColor = texture2D(uTex, vUv); }\n";
    private static final String FS;

    static {
        StringBuilder b = new StringBuilder("precision mediump float;\nuniform sampler2D uTex;\nuniform sampler2D uBase;\nuniform float uLate;\nvarying vec2 vUv;\n");
        for (int i = 0; i < MAX; i++) b.append("uniform sampler2D uE").append(i).append(";\nuniform float uA").append(i).append(";\n");
        // the main picture: this frame (uTex) or an older one (uBase)
        b.append("void main() {\n  vec4 c = mix(texture2D(uTex, vUv), texture2D(uBase, vUv), uLate);\n");
        // (each alpha = w / running total, like the canvas' globalAlpha source-over in frameEcho)
        for (int i = 0; i < MAX; i++) b.append("  c = mix(c, texture2D(uE").append(i).append(", vUv), uA").append(i).append(");\n");
        FS = b.append("  gl_FragColor = c;\n}\n").toString();
    }

    private final double base;
    private final double[] at, wt;

    /** @param base seconds back of the main picture; @param echoes [at, w] pairs */
    EchoPass(double base, double[] echoes) {
        this.base = base;
        int n = Math.min(MAX, echoes.length / 2);
        at = new double[n];
        wt = new double[n];
        for (int i = 0; i < n; i++) {
            at[i] = echoes[2 * i];
            wt[i] = echoes[2 * i + 1];
        }
    }

    private static final class Frame {
        double t;
        int tex, fbo;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        final GlProgram copy;
        try {
            copy = GpuPass.program(FS_COPY);
        } catch (GlUtil.GlException e) {
            throw VideoFrameProcessingException.from(e);
        }
        return new GpuPass(FS) {
            final ArrayDeque<Frame> frames = new ArrayDeque<>(), spare = new ArrayDeque<>();
            double last = -1e9;

            Frame nearest(double t) {
                Frame best = null;
                double bd = TOL;
                for (Frame f : frames) {
                    double d = Math.abs(f.t - t);
                    if (d <= bd) { bd = d; best = f; }
                }
                return best;
            }

            @Override
            void uniforms(double s, long timeUs) throws Exception {
                double dt = s - last;
                if (dt < -1e-4 || dt > MAX_STEP) { spare.addAll(frames); frames.clear(); }
                last = s;
                // (read Media3's output framebuffer first: making a framebuffer binds it)
                int[] fb = new int[1], vp = new int[4];
                GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, fb, 0);
                GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, vp, 0);
                // keep this frame: copy it into a texture of our own (the output framebuffer is put back after)
                Frame fr = spare.isEmpty() ? new Frame() : spare.pop();
                if (fr.tex == 0) {
                    fr.tex = GlUtil.createTexture(w, h, false);
                    fr.fbo = GlUtil.createFboForTexture(fr.tex);
                }
                fr.t = s;
                frames.addLast(fr);
                GlUtil.focusFramebufferUsingCurrentContext(fr.fbo, w, h);
                copy.use();
                copy.setSamplerTexIdUniform("uTex", input, 0);
                draw(copy);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fb[0]);
                GLES20.glViewport(vp[0], vp[1], vp[2], vp[3]);
                while (frames.size() > MAX_FRAMES || (frames.size() > 1 && s - frames.peekFirst().t > MAX_SPAN + 0.06)) spare.addLast(frames.pollFirst());
                // the main picture: `base` ago; not there yet → the oldest kept (it catches up as it plays)
                Frame b = nearest(s - base);
                if (b == null) b = base > 0 ? frames.peekFirst() : fr;
                p.use();
                texture("uBase", b.tex, 1);
                f("uLate", b == fr ? 0 : 1);
                double total = 1;
                for (int i = 0; i < MAX; i++) {
                    Frame e = i < at.length && frames.size() > 1 ? nearest(s - at[i]) : null;
                    if (e == b) e = null;
                    if (e != null) total += wt[i];
                    f("uA" + i, e != null ? (float) (wt[i] / total) : 0);
                    texture("uE" + i, e != null ? e.tex : b.tex, 2 + i);
                }
            }

            @Override
            void free() throws GlUtil.GlException {
                copy.delete();
                frames.addAll(spare);
                for (Frame f : frames) {
                    GlUtil.deleteFbo(f.fbo);
                    GlUtil.deleteTexture(f.tex);
                }
            }
        };
    }
}

