package app.orion.editor;

import android.content.Context;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/**
 * Wipe and iris animations (Animaciones «Cortina …» / «Iris»), as render.ts drawMedia clips the picture: a rectangle
 * that leaves out the fractions l, t, r, b of the picture's sides, and a circle of radius hypot(w, h) / 2 · iris around
 * its centre. Runs on the cropped, stabilised picture before the flip (the canvas clips in the flipped space, so the
 * sides swap with the flip there too). Leo's samples per output frame: [blur, l, t, r, b, iris] (`am` in nativeExport.ts);
 * what is clipped becomes transparent (the background shows there, as in the preview).
 */
final class AnimMaskPass implements GlEffect {
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uSize;\nuniform vec4 uR;\nuniform float uIris;\nvarying vec2 vUv;\n"
        + "void main() {\n"
        + "  vec2 p = vec2(vUv.x, 1.0 - vUv.y) * uSize;\n" // pixels from the top-left, y down (canvas space)
        // distance inside the kept rectangle / circle, in pixels, with a one-pixel soft edge like the canvas' antialiased clip
        + "  vec2 lo = uR.xy * uSize, hi = (1.0 - uR.zw) * uSize;\n"
        + "  float d = min(min(p.x - lo.x, hi.x - p.x), min(p.y - lo.y, hi.y - p.y));\n"
        + "  if (uIris < 1.0) d = min(d, length(uSize) * 0.5 * uIris - length(p - uSize * 0.5));\n"
        + "  vec4 c = texture2D(uTex, vUv);\n"
        + "  gl_FragColor = vec4(c.rgb, c.a * clamp(d + 0.5, 0.0, 1.0));\n"
        + "}\n";

    private final NativeExportPlugin.Samples k;

    AnimMaskPass(NativeExportPlugin.Samples k) {
        this.k = k;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new GpuPass(FS) {
            @Override
            void uniforms(double s, long t) {
                double[] v = k.at(t);
                f("uSize", w, h);
                f("uR", (float) v[1], (float) v[2], (float) v[3], (float) v[4]);
                f("uIris", (float) Math.max(0, v[5]));
            }
        };
    }
}

