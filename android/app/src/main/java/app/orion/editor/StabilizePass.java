package app.orion.editor;

import android.content.Context;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/**
 * «Estabilizador»: the small move / turn / zoom of the picture inside its own frame, as render.ts drawMedia does it
 * (clip to the picture, translate(u·w, v·h), rotate(a), scale(k)). Leo's samples per output frame are [u, v, a, k]
 * (src/lib/stabilize.ts stabAt). Runs on the cropped picture, before the flip, like the preview; what the correction
 * uncovers stays transparent, so the background shows there as in the preview.
 */
final class StabilizePass implements GlEffect {
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uSize;\nuniform vec4 uS;\nvarying vec2 vUv;\n"
        // output pixel → centred pixels, y down (canvas space) → undo translate, rotate, scale → source uv
        + "void main() {\n"
        + "  vec2 q = vec2(vUv.x - 0.5, 0.5 - vUv.y) * uSize - uS.xy * uSize;\n"
        + "  float c = cos(uS.z), s = sin(uS.z);\n"
        + "  vec2 p = vec2(q.x * c + q.y * s, -q.x * s + q.y * c) / uS.w;\n"
        + "  vec2 uv = vec2(p.x / uSize.x + 0.5, 0.5 - p.y / uSize.y);\n"
        + "  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) gl_FragColor = vec4(0.0);\n"
        + "  else gl_FragColor = texture2D(uTex, uv);\n"
        + "}\n";

    private final NativeExportPlugin.Samples k;

    StabilizePass(NativeExportPlugin.Samples k) {
        this.k = k;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new GpuPass(FS) {
            @Override
            void uniforms(double s, long t) {
                double[] v = k.at(t);
                f("uSize", w, h);
                f("uS", (float) v[0], (float) v[1], (float) v[2], (float) Math.max(1e-3, v[3]));
            }
        };
    }
}

