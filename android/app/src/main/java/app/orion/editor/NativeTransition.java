package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import android.net.Uri;
import android.opengl.GLES20;
import androidx.media3.common.MediaItem;
import androidx.media3.common.OverlaySettings;
import androidx.media3.common.VideoCompositorSettings;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import androidx.media3.effect.StaticOverlaySettings;
import androidx.media3.transformer.EditedMediaItem;
import java.io.File;
import java.io.FileOutputStream;
import java.util.List;

/**
 * Transitions between main-track clips (Leo's src/lib/nativeTransitions.ts). Each transition is its own short part:
 * three sequences — a black picture repeated at the output frame rate (the clock: Media3's compositor makes one output
 * frame per frame of its first input, and the other inputs hold their nearest frame, so a clip that runs out of
 * source holds its last one), the outgoing clip and the incoming clip — composited side by side into a (2 + layers)·W × H frame
 * ({@link #sideBySide}), then {@link Mix} turns that into the W × H transition with the shader Leo sends.
 */
final class NativeTransition {
    private NativeTransition() {}

    /**
     * Output = (2 + layers)·W × H: the outgoing clip, the incoming one, then each overlay video (front-most first, hidden
     * outside its `shown` spans); the clock is invisible.
     */
    static VideoCompositorSettings sideBySide(final int w, final int h, final List<List<double[]>> shown) {
        final int n = 2 + shown.size();
        final OverlaySettings hidden = new StaticOverlaySettings.Builder().setAlphaScale(0f).build();
        final OverlaySettings[] at = new OverlaySettings[n];
        for (int i = 0; i < n; i++) at[i] = new StaticOverlaySettings.Builder().setBackgroundFrameAnchor((2f * i + 1) / n - 1, 0f).build();
        return new VideoCompositorSettings() {
            @Override
            public Size getOutputSize(List<Size> sizes) {
                return new Size(n * w, h);
            }

            @Override
            public OverlaySettings getOverlaySettings(int input, long tUs) {
                if (input == 0) return hidden;
                if (input <= 2) return at[input - 1];
                double t = tUs / 1e6;
                for (double[] sp : shown.get(input - 3)) if (t >= sp[0] - 1e-4 && t < sp[1]) return at[input - 1];
                return hidden;
            }
        };
    }

    /** The clock: a small black picture shown for `ms` at `fps`. */
    static EditedMediaItem clock(Context ctx, long ms, double fps) throws Exception {
        File f = new File(ctx.getCacheDir(), "leo-clock.png");
        if (!f.exists()) {
            Bitmap bm = Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888);
            bm.eraseColor(0xFF000000);
            try (FileOutputStream o = new FileOutputStream(f)) {
                bm.compress(Bitmap.CompressFormat.PNG, 100, o);
            }
        }
        MediaItem mi = new MediaItem.Builder().setUri(Uri.fromFile(f)).setImageDurationMs(ms).build();
        return new EditedMediaItem.Builder(mi).setFrameRate((int) Math.max(1, Math.round(fps))).build();
    }

    private static final String VERT =
        "attribute vec4 aFramePosition;\nvarying vec2 vUv;\nvoid main() { gl_Position = aFramePosition; vUv = aFramePosition.xy * 0.5 + 0.5; }\n";

    private static String frag(String glsl, int layers) {
        StringBuilder over = new StringBuilder();
        for (int l = layers - 1; l >= 0; l--) over.append("  o = leoSide(vUv, ").append((2 + l) * 0.5).append("); c = c * (1.0 - o.a) + o.rgb;\n");
        return "precision highp float;\n"
            + "varying vec2 vUv;\n"
            + "uniform sampler2D leoTex;\n"
            + "uniform float progress;\n"
            + "uniform float leoP;\n"
            + "uniform float ratio;\n"
            + "uniform vec2 leoRes;\n"
            + "uniform float leoHalf;\n"
            + "uniform float leoN;\n"
            // one side (o = 0: outgoing, 0.5: incoming), clamped to its own half (like CLAMP_TO_EDGE in WebGL)
            + "vec4 leoSide(vec2 uv, float o) { uv = clamp(uv, 0.0, 1.0); return texture2D(leoTex, vec2((o * 2.0 + clamp(uv.x, leoHalf, 1.0 - leoHalf)) / leoN, uv.y)); }\n"
            + "vec4 getFromColor(vec2 uv) { return vec4(leoSide(uv, 0.0).rgb, 1.0); }\n"
            + "vec4 getToColor(vec2 uv) { return vec4(leoSide(uv, 0.5).rgb, 1.0); }\n"
            + glsl
            + "\nvoid main() { vec3 c = transition(vUv).rgb; vec4 o;\n" + over + "  gl_FragColor = vec4(c, 1.0); }\n";
    }

    /** Leo's ease (render.ts / transitions.ts `ease`) */
    static double ease(double p) {
        return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    }

    /** The composition effect: (2 + layers)·W × H (both sides) → W × H. Progress = the frame's time over the window. */
    static final class Mix implements GlEffect {
        final String glsl;
        final double durS;
        /** overlay videos drawn over the transition */
        final int layers;

        Mix(String glsl, double durS, int layers) {
            this.layers = layers;
            this.glsl = glsl;
            this.durS = durS;
        }

        @Override
        public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
            return new Program(this, useHdr);
        }
    }

    private static final class Program extends BaseGlShaderProgram {
        private final Mix mix;
        private final GlProgram gl;
        private int w = 1, h = 1;

        Program(Mix mix, boolean hdr) throws VideoFrameProcessingException {
            super(hdr, 1);
            this.mix = mix;
            try {
                gl = new GlProgram(VERT, frag(mix.glsl, mix.layers));
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
            gl.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE);
        }

        @Override
        public Size configure(int inputWidth, int inputHeight) {
            w = Math.max(1, inputWidth / (2 + mix.layers));
            h = inputHeight;
            return new Size(w, h);
        }

        @Override
        public void drawFrame(int inputTexId, long presentationTimeUs) throws VideoFrameProcessingException {
            double p = Math.max(0, Math.min(1, presentationTimeUs / 1e6 / mix.durS));
            try {
                gl.use();
                gl.setSamplerTexIdUniform("leoTex", inputTexId, 0);
                gl.setFloatsUniformIfPresent("progress", new float[] { (float) ease(p) });
                gl.setFloatsUniformIfPresent("leoP", new float[] { (float) p });
                gl.setFloatsUniformIfPresent("ratio", new float[] { (float) w / h });
                gl.setFloatsUniformIfPresent("leoRes", new float[] { w, h });
                gl.setFloatsUniformIfPresent("leoHalf", new float[] { 0.5f / w });
                gl.setFloatsUniformIfPresent("leoN", new float[] { 2 + mix.layers });
                gl.bindAttributesAndUniforms();
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            } catch (GlUtil.GlException e) {
                throw new VideoFrameProcessingException(e, presentationTimeUs);
            }
        }

        @Override
        public void release() throws VideoFrameProcessingException {
            super.release();
            try {
                gl.delete();
            } catch (GlUtil.GlException e) {
                throw new VideoFrameProcessingException(e);
            }
        }
    }
}
