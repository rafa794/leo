package app.orion.editor;

import android.opengl.GLES20;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;

/**
 * The base of every GPU pass Leo writes itself (native export, later the native preview): a fragment shader over the
 * whole frame. A pass only says what is its own: its shader and, per frame, its uniforms ({@link #uniforms}). Compiling,
 * the quad, the frame as `uTex`, `vUv` (0…1, y up), the time since the piece started, error checks and cleaning up are
 * here, once. Alpha is straight (not premultiplied) between passes, as Media3's compositor expects.
 */
abstract class GpuPass extends BaseGlShaderProgram {
    static final String VS = "attribute vec4 aFramePosition;\nvarying vec2 vUv;\n"
        + "void main() { gl_Position = aFramePosition; vUv = aFramePosition.xy * 0.5 + 0.5; }\n";

    protected final GlProgram p;
    protected int w = 1, h = 1;
    /** the frame being drawn */
    protected int input;
    private long base = Long.MIN_VALUE;

    GpuPass(String fragment) throws VideoFrameProcessingException {
        super(false, 1);
        try {
            p = program(fragment);
        } catch (GlUtil.GlException e) {
            throw VideoFrameProcessingException.from(e);
        }
    }

    /** Sets this frame's uniforms. `s` = seconds since the piece's first frame (effects may not see times from 0). */
    abstract void uniforms(double s, long timeUs) throws Exception;

    /**
     * The native preview: where this piece starts (µs) in the times it gets, which count from the start of its unit or
     * overlay track. The first frame seen can be a later one (a project opened with the playhead mid-clip), so "first
     * seen = start" shifted everything keyframed. null = the export: first seen (it always starts at the start).
     * Filled in by NativeExportPlugin once the units are put together.
     */
    long[] origin;

    /** The output size for an input size (same by default). */
    Size size(int inW, int inH) {
        return new Size(inW, inH);
    }

    /** Textures and other things a pass made itself. */
    void free() throws GlUtil.GlException {}

    final void f(String name, float... v) {
        p.setFloatsUniformIfPresent(name, v);
    }

    final void texture(String name, int tex, int unit) {
        p.setSamplerTexIdUniform(name, tex, unit);
    }

    @Override
    public final Size configure(int inW, int inH) {
        Size s = size(inW, inH);
        w = s.getWidth();
        h = s.getHeight();
        return s;
    }

    @Override
    public final void drawFrame(int tex, long t) throws VideoFrameProcessingException {
        try {
            if (base == Long.MIN_VALUE || t < base) base = t;
            input = tex;
            p.use();
            texture("uTex", tex, 0);
            uniforms(origin != null ? Math.max(0, t - origin[0]) / 1e6 : (t - base) / 1e6, t);
            draw(p);
        } catch (Exception e) {
            throw VideoFrameProcessingException.from(e, t);
        }
    }

    @Override
    public final void release() throws VideoFrameProcessingException {
        super.release();
        try {
            p.delete();
            free();
        } catch (GlUtil.GlException e) {
            throw VideoFrameProcessingException.from(e);
        }
    }

    /** A full-frame program (also for passes that draw on the side, see NativeBackground). */
    static GlProgram program(String fragment) throws GlUtil.GlException {
        GlProgram p = new GlProgram(VS, fragment);
        p.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE);
        return p;
    }

    static void draw(GlProgram p) throws GlUtil.GlException {
        p.bindAttributesAndUniforms();
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GlUtil.checkGlError();
    }
}
