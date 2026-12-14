package app.orion.editor;

import android.content.Context;
import android.opengl.GLES20;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/** Fade / «Destello» of an animated piece as real transparency (colour matrices can't change the alpha). */
final class AlphaFade implements GlEffect {
    private final NativeExportPlugin.Samples k;

    AlphaFade(NativeExportPlugin.Samples k) {
        this.k = k;
    }

    private static final String VS = "attribute vec4 aFramePosition;\nvarying vec2 vUv;\n"
        + "void main() { gl_Position = aFramePosition; vUv = aFramePosition.xy * 0.5 + 0.5; }\n";
    private static final String FS = "precision highp float;\nuniform sampler2D uTex;\nuniform float uA;\nuniform float uF;\nvarying vec2 vUv;\n"
        + "void main() { vec4 c = texture2D(uTex, vUv); gl_FragColor = vec4(mix(c.rgb, vec3(1.0), uF), c.a * mix(uA, 1.0, uF)); }\n";

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new Program(useHdr);
    }

    private final class Program extends BaseGlShaderProgram {
        private final GlProgram p;

        Program(boolean hdr) throws VideoFrameProcessingException {
            super(hdr, 1);
            try {
                p = new GlProgram(VS, FS);
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
            p.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE);
        }

        @Override
        public Size configure(int w, int h) {
            return new Size(w, h);
        }

        @Override
        public void drawFrame(int tex, long t) throws VideoFrameProcessingException {
            double[] v = k.at(t);
            try {
                p.use();
                p.setSamplerTexIdUniform("uTex", tex, 0);
                p.setFloatUniform("uA", (float) Math.max(0, Math.min(1, v[6])));
                p.setFloatUniform("uF", (float) Math.max(0, Math.min(1, v[7])));
                p.bindAttributesAndUniforms();
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e, t);
            }
        }

        @Override
        public void release() throws VideoFrameProcessingException {
            super.release();
            try {
                p.delete();
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
        }
    }
}
