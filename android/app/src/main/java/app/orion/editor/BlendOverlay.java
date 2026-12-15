package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlUtil;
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

    private static final String FRAG =
        "precision highp float;\n"
        + "uniform sampler2D uTex;\n"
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
        + "  vec4 f = texture2D(uTex, vUv);\n"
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
        return new Program(from, layer);
    }

    private static final class Program extends GpuPass {
        private final double from;
        private final int layer;
        private final int[] idx = { 0 };
        private int bw, bh, tex = -1;
        private Overlays.Pic cur;

        Program(double from, int layer) throws VideoFrameProcessingException {
            super(FRAG);
            this.from = from;
            this.layer = layer;
        }

        @Override
        void uniforms(double s, long t) throws Exception {
            Overlays.Pic e = Overlays.at(from + s + 1e-4, idx, layer);
            if (e != null && !e.samePicture(cur)) {
                Bitmap b = e.bitmap(true);
                if (b != null) {
                    if (tex < 0) tex = GlUtil.createTexture(b);
                    else GlUtil.setTexture(tex, b);
                    bw = b.getWidth();
                    bh = b.getHeight();
                    b.recycle();
                    cur = e;
                }
            }
            boolean on = e != null && cur != null;
            texture("uOv", tex < 0 ? input : tex, 1);
            f("uSize", w, h);
            f("uBox", on ? (float) e.x : 0, on ? (float) e.y : 0, on ? bw : 0, on ? bh : 0);
            p.setIntUniform("uMode", on ? e.blend : 0);
        }

        @Override
        void free() throws GlUtil.GlException {
            if (tex >= 0) GlUtil.deleteTexture(tex);
        }
    }
}
