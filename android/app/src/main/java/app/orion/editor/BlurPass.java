package app.orion.editor;

import android.content.Context;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/**
 * «Desenfocar» and the blurred Animaciones (Desenfoque, Zoom con desenfoque, Encoger): the canvas' `blur(px)` filter of
 * render.ts drawMedia, on the placed picture in output pixels (px given for 1920 wide; CSS blur px = Gaussian σ). Two
 * of these run one after the other (horizontal, then vertical). Like the canvas it blurs premultiplied colour, so the
 * picture's edges fade into what is behind; the second pass hands straight alpha on (Leo's passes expect it).
 * `sigma` fixed, or from Leo's samples per output frame ([blur, …] of `am` in nativeExport.ts) when `k` is set.
 */
final class BlurPass implements GlEffect {
    /** taps each side; beyond 3σ / TAPS px apart the taps are spread out (looks the same at these sizes) */
    private static final int TAPS = 24;
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uStep;\nuniform float uSigma;\nuniform float uIn;\nuniform float uOut;\nvarying vec2 vUv;\n"
        + "vec4 pm(vec4 c) { return uIn > 0.5 ? vec4(c.rgb * c.a, c.a) : c; }\n"
        + "void main() {\n"
        + "  vec4 s = vec4(0.0); float wt = 0.0;\n"
        + "  if (uSigma < 0.3) { s = pm(texture2D(uTex, vUv)); wt = 1.0; }\n"
        + "  else for (int i = -" + TAPS + "; i <= " + TAPS + "; i++) {\n"
        + "    float x = float(i) * max(1.0, 3.0 * uSigma / " + TAPS + ".0);\n"
        + "    float g = exp(-0.5 * x * x / (uSigma * uSigma));\n"
        + "    s += g * pm(texture2D(uTex, vUv + uStep * x)); wt += g;\n"
        + "  }\n"
        + "  s /= wt;\n"
        + "  gl_FragColor = uOut > 0.5 ? (s.a > 0.0 ? vec4(s.rgb / s.a, s.a) : vec4(0.0)) : s;\n"
        + "}\n";

    private final boolean vertical;
    private final double sigma1920;
    private final NativeExportPlugin.Samples k;

    /** @param sigma1920 fixed blur in px at 1920 wide (used when k is null) */
    BlurPass(boolean vertical, double sigma1920, NativeExportPlugin.Samples k) {
        this.vertical = vertical;
        this.sigma1920 = sigma1920;
        this.k = k;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new GpuPass(FS) {
            @Override
            void uniforms(double s, long t) {
                double px = k != null ? k.at(t)[0] : sigma1920;
                f("uSigma", (float) (Math.max(0, px) * w / 1920));
                f("uStep", vertical ? 0 : 1f / w, vertical ? 1f / h : 0);
                f("uIn", vertical ? 0 : 1); // premultiply going in, back to straight alpha coming out
                f("uOut", vertical ? 1 : 0);
            }
        };
    }
}

