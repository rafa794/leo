package app.orion.editor;

import android.content.Context;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/** Fade / «Destello» of an animated piece as real transparency (colour matrices can't change the alpha). */
final class AlphaFade implements GlEffect {
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform float uA;\nuniform float uF;\nvarying vec2 vUv;\n"
        + "void main() { vec4 c = texture2D(uTex, vUv); gl_FragColor = vec4(mix(c.rgb, vec3(1.0), uF), c.a * mix(uA, 1.0, uF)); }\n";

    private final NativeExportPlugin.Samples k;

    AlphaFade(NativeExportPlugin.Samples k) {
        this.k = k;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new GpuPass(FS) {
            @Override
            void uniforms(double s, long t) {
                double[] v = k.at(t);
                f("uA", (float) Math.max(0, Math.min(1, v[6])));
                f("uF", (float) Math.max(0, Math.min(1, v[7])));
            }
        };
    }
}
