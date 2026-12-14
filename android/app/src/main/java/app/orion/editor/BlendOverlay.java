package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.opengl.GLES20;
import android.util.Log;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;

/**
 * One layer of Leo's overlay pictures blended onto the frame with a blend mode (multiply, screen, overlay…), with the
 * formulas of the canvas `globalCompositeOperation` Leo's preview uses (W3C Compositing and Blending). The frame below
 * is opaque, so result = (1 − αs)·Cb + αs·B(Cb, Cs). Pictures carry their own top-left place (x, y), no animation.
 * Mode 0 = normal (source-over), so a layer can hold the plain stickers / texts drawn above a blended one.
 */
final class BlendOverlay implements GlEffect {
    /** Leo's BlendMode names in the order of the `blend` numbers JS sends (nativeExport.ts BLENDS). */
    static final String[] MODES = { "source-over", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "luminosity" };

    private static final String VERT =
        "attribute vec4 aFramePosition;\n"
        + "varying vec2 vUv;\n"
        + "void main() { gl_Position = aFramePosition; vUv = aFramePosition.xy * 0.5 + 0.5; }\n";

    private static final String FRAG =
        "precision highp float;\n"
        + "uniform sampler2D uTexSampler;\n"
        + "uniform sampler2D uOv;\n"
        + "uniform vec4 uBox;\n" // picture's x, y, w, h in output pixels (top-left origin)
        + "uniform vec2 uSize;\n"
        + "uniform int uMode;\n"
        + "varying vec2 vUv;\n"
        + "float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }\n"
        + "vec3 clipColor(vec3 c) {\n"
        + "  float l = lum(c), n = min(min(c.r, c.g), c.b), x = max(max(c.r, c.g), c.b);\n"
        + "  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-6);\n"
        + "  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-6);\n"
        + "  return c;\n"
        + "}\n"
        + "float dodge(float b, float s) { return b <= 0.0 ? 0.0 : (s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s))); }\n"
        + "float burn(float b, float s) { return b >= 1.0 ? 1.0 : (s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s)); }\n"
        + "float hard(float b, float s) { return s <= 0.5 ? b * 2.0 * s : b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0); }\n"
        + "float soft(float b, float s) {\n"
        + "  if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);\n"
        + "  float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);\n"
        + "  return b + (2.0 * s - 1.0) * (d - b);\n"
        + "}\n"
        + "vec3 mixb(vec3 b, vec3 s) {\n"
        + "  if (uMode == 1) return b * s;\n"
        + "  if (uMode == 2) return b + s - b * s;\n"
        + "  if (uMode == 3) return vec3(hard(s.r, b.r), hard(s.g, b.g), hard(s.b, b.b));\n" // overlay = hard-light swapped
        + "  if (uMode == 4) return min(b, s);\n"
        + "  if (uMode == 5) return max(b, s);\n"
        + "  if (uMode == 6) return vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b));\n"
        + "  if (uMode == 7) return vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b));\n"
        + "  if (uMode == 8) return vec3(hard(b.r, s.r), hard(b.g, s.g), hard(b.b, s.b));\n"
        + "  if (uMode == 9) return vec3(soft(b.r, s.r), soft(b.g, s.g), soft(b.b, s.b));\n"
        + "  if (uMode == 10) return abs(b - s);\n"
        + "  if (uMode == 11) return b + s - 2.0 * b * s;\n"
        + "  if (uMode == 12) return clipColor(b + (lum(s) - lum(b)));\n"
        + "  return s;\n"
        + "}\n"
        + "void main() {\n"
        + "  vec4 f = texture2D(uTexSampler, vUv);\n"
        + "  vec2 p = (vec2(vUv.x, 1.0 - vUv.y) * uSize - uBox.xy) / uBox.zw;\n" // the picture's top row is its t = 0
        + "  if (uBox.z <= 0.0 || p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) { gl_FragColor = f; return; }\n"
        + "  vec4 o = texture2D(uOv, p);\n" // premultiplied
        + "  if (o.a <= 0.0) { gl_FragColor = f; return; }\n"
        + "  vec3 s = clamp(o.rgb / o.a, 0.0, 1.0);\n"
        + "  gl_FragColor = vec4(mix(f.rgb, clamp(mixb(f.rgb, s), 0.0, 1.0), o.a), f.a);\n"
        + "}\n";

    private final double from;
    private final int layer;

    /** the pictures of `layer` over one piece of the output that starts at `from` (s) */
    BlendOverlay(double from, int layer) {
        this.from = from;
        this.layer = layer;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new Program(from, layer, useHdr);
    }

    private static final class Program extends BaseGlShaderProgram {
        private final GlProgram gl;
        private final double from;
        private final int layer;
        private final int[] idx = { 0 };
        private long base = Long.MIN_VALUE;
        private int w, h, bw, bh, tex = -1;
        private String cur;
        private Object[] shown;

        Program(double from, int layer, boolean hdr) throws VideoFrameProcessingException {
            super(hdr, 1);
            this.from = from;
            this.layer = layer;
            try {
                gl = new GlProgram(VERT, FRAG);
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
            gl.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE);
        }

        @Override
        public Size configure(int inputWidth, int inputHeight) {
            w = inputWidth;
            h = inputHeight;
            return new Size(w, h);
        }

        /** the picture of this layer shown at `at` as a texture (decoded once), or null */
        private Object[] picture(double at) throws GlUtil.GlException {
            Object[] e = NativeExportPlugin.Ov.at(at, idx, layer);
            if (e == null) return null;
            String f = e[0] + "#" + e[5];
            if (f.equals(cur)) return e;
            Bitmap b = null;
            if ((long) e[5] < 0) b = BitmapFactory.decodeFile((String) e[0]);
            else try (java.io.RandomAccessFile r = new java.io.RandomAccessFile((String) e[0], "r")) {
                byte[] buf = new byte[(int) e[6]];
                r.seek((long) e[5]);
                r.readFully(buf);
                b = BitmapFactory.decodeByteArray(buf, 0, buf.length);
            } catch (java.io.IOException x) {
                Log.w("LeoNative", "blend overlay read " + x);
            }
            if (b == null) return shown;
            if (tex < 0) tex = GlUtil.createTexture(b);
            else GlUtil.setTexture(tex, b);
            bw = b.getWidth();
            bh = b.getHeight();
            b.recycle();
            cur = f;
            return e;
        }

        @Override
        public void drawFrame(int inputTexId, long t) throws VideoFrameProcessingException {
            try {
                if (base == Long.MIN_VALUE || t < base) base = t;
                double at = from + (t - base) / 1e6 + 1e-4;
                Object[] e = picture(at);
                shown = e;
                gl.use();
                gl.setSamplerTexIdUniform("uTexSampler", inputTexId, 0);
                gl.setSamplerTexIdUniform("uOv", tex < 0 ? inputTexId : tex, 1);
                gl.setFloatsUniform("uSize", new float[] { w, h });
                if (e != null && cur != null) {
                    gl.setFloatsUniform("uBox", new float[] { (float) (double) e[3], (float) (double) e[4], bw, bh });
                    gl.setIntUniform("uMode", e.length > 9 ? (int) e[9] : 0);
                } else {
                    gl.setFloatsUniform("uBox", new float[] { 0, 0, 0, 0 });
                    gl.setIntUniform("uMode", 0);
                }
                gl.bindAttributesAndUniforms();
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
                GlUtil.checkGlError();
            } catch (GlUtil.GlException x) {
                throw VideoFrameProcessingException.from(x, t);
            }
        }

        @Override
        public void release() throws VideoFrameProcessingException {
            super.release();
            try {
                gl.delete();
                if (tex >= 0) GlUtil.deleteTexture(tex);
            } catch (GlUtil.GlException x) {
                throw VideoFrameProcessingException.from(x);
            }
        }
    }

}
