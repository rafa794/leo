package app.orion.editor;

import android.content.Context;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/**
 * Media3 reads a photo as sRGB and turns it into BT.709 video values on the way in (a darker picture: mid grey 126 →
 * 113). Leo's preview and web export draw the photo's values as they are, so this first pass undoes that: BT.709
 * values → linear → sRGB. Only for photos on the main track; videos come in untouched.
 */
final class PhotoColour implements GlEffect {
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nvarying vec2 vUv;\n"
        + "vec3 lin709(vec3 v) { return mix(v / 4.5, pow((v + 0.099) / 1.099, vec3(1.0 / 0.45)), step(0.081, v)); }\n"
        + "vec3 srgb(vec3 l) { return mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); }\n"
        + "void main() { vec4 c = texture2D(uTex, vUv); gl_FragColor = vec4(srgb(clamp(lin709(c.rgb), 0.0, 1.0)), c.a); }\n";

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new GpuPass(FS) {
            @Override
            void uniforms(double s, long t) {}
        };
    }
}

