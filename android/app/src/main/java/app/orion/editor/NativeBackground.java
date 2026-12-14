package app.orion.editor;

import android.content.Context;
import android.opengl.GLES20;
import androidx.media3.common.GlObjectsProvider;
import androidx.media3.common.GlTextureInfo;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Leo's project background ("Fondo": colour, gradient, Desenfocado) and clip opacity in the native export.
 *
 * The canvas-sized Presentation / transform pass leaves alpha 0 outside the picture (Media3 clears to 0,0,0,0), so
 * the last pass before the texts ({@link #composite()}) paints the background there: mix(bg, picture, alpha × opacity).
 * For Desenfocado, a pass-through first effect ({@link #capture()}, no copy of the frame) keeps a blurred ⅛-size copy
 * of the raw frame (before crop / flip / colour, like drawBlurredBackground in src/lib/render.ts), keyed by its time.
 */
final class NativeBackground {
    private final int W, H;
    private final boolean blur;
    private final float[] top, bottom;
    private final float amount, opacity;
    // blurred copies waiting for the composite pass (same frame time on both ends: only matrix / LUT passes between)
    private final Map<Long, Integer> ready = new HashMap<>();
    private final ArrayDeque<Long> order = new ArrayDeque<>();
    private final ArrayDeque<Integer> free = new ArrayDeque<>();
    private final Map<Integer, Integer> fbos = new HashMap<>();
    private int last = -1;
    private final int sw, sh;

    /** bg = {top: [r,g,b] 0…1, bottom: [r,g,b], blur: 0…1 (absent = no blur)}; null when nothing is needed. */
    static NativeBackground of(JSONObject bg, int W, int H, boolean blurHere, double opacity, boolean force) {
        boolean blur = bg != null && bg.has("blur") && blurHere;
        float[] t = rgb(bg, "top"), b = rgb(bg, "bottom");
        boolean black = t[0] + t[1] + t[2] + b[0] + b[1] + b[2] == 0;
        if (!force && !blur && black && opacity >= 0.999) return null; // (force: the picture has holes, a mask / key)
        return new NativeBackground(W, H, blur, t, b, bg != null ? (float) bg.optDouble("blur", 0.5) : 0.5f, (float) opacity);
    }

    private static float[] rgb(JSONObject bg, String k) {
        JSONArray a = bg == null ? null : bg.optJSONArray(k);
        return a == null ? new float[3] : new float[] { (float) a.optDouble(0), (float) a.optDouble(1), (float) a.optDouble(2) };
    }

    private NativeBackground(int W, int H, boolean blur, float[] top, float[] bottom, float amount, float opacity) {
        this.W = W;
        this.H = H;
        this.blur = blur;
        this.top = top;
        this.bottom = bottom;
        this.amount = amount;
        this.opacity = opacity;
        sw = Math.max(8, Math.round(W / 8f));
        sh = Math.max(8, Math.round(H / 8f));
    }

    /** First effect of the piece (after speed / frame drop): records the blurred copy; null without Desenfocado. */
    GlEffect capture() {
        return blur ? (GlEffect) (context, hdr) -> new Capture() : null;
    }

    /** Last effect before the texts: background under the picture, opacity as real transparency. */
    GlEffect composite() {
        return (context, hdr) -> new Composite();
    }

    private static final String VS = "attribute vec4 aFramePosition;\nvarying vec2 vUv;\n"
        + "void main() { gl_Position = aFramePosition; vUv = aFramePosition.xy * 0.5 + 0.5; }\n";
    // the frame "cover"-scaled ×1.08 into the small texture, 4×4 taps per pixel (no shimmer from skipped pixels)
    private static final String FS_COVER = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uScale;\nuniform vec2 uStep;\nvarying vec2 vUv;\n"
        + "void main() { vec2 c = 0.5 + (vUv - 0.5) * uScale; vec3 s = vec3(0.0);\n"
        + "  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) s += texture2D(uTex, c + (vec2(float(i), float(j)) - 1.5) * uStep).rgb;\n"
        + "  gl_FragColor = vec4(s / 16.0, 1.0); }\n";
    // one direction of a Gaussian (CSS blur(σ px)), × uMul (brightness)
    private static final String FS_BLUR = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uDir;\nuniform float uSigma;\nuniform float uMul;\nvarying vec2 vUv;\n"
        + "void main() { float r = ceil(uSigma * 3.0); vec3 s = vec3(0.0); float ws = 0.0;\n"
        + "  for (int i = -128; i <= 128; i++) { float f = float(i); if (abs(f) > r) continue;\n"
        + "    float w = exp(-f * f / (2.0 * uSigma * uSigma)); s += w * texture2D(uTex, vUv + uDir * f).rgb; ws += w; }\n"
        + "  gl_FragColor = vec4(s / ws * uMul, 1.0); }\n";
    private static final String FS_MIX = "precision highp float;\nuniform sampler2D uTex;\nuniform sampler2D uBg;\nuniform float uBlur;\n"
        + "uniform vec3 uTop;\nuniform vec3 uBot;\nuniform float uOp;\nvarying vec2 vUv;\n"
        + "void main() { vec4 c = texture2D(uTex, vUv);\n"
        + "  vec3 bg = uBlur > 0.5 ? texture2D(uBg, vUv).rgb : mix(uBot, uTop, vUv.y);\n"
        + "  gl_FragColor = vec4(mix(bg, c.rgb, c.a * uOp), 1.0); }\n";

    private static GlProgram program(String fs) throws GlUtil.GlException {
        GlProgram p = new GlProgram(VS, fs);
        p.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE);
        return p;
    }

    private static void draw(GlProgram p) throws GlUtil.GlException {
        p.bindAttributesAndUniforms();
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GlUtil.checkGlError();
    }

    /** Pass-through: hands the same texture on (no copy), drawing the small blurred copy on the side. */
    private final class Capture implements GlShaderProgram {
        private InputListener in = new InputListener() {};
        private OutputListener out = new OutputListener() {};
        private ErrorListener err = e -> {};
        private Executor errEx = Runnable::run;
        private GlProgram cover, blurP;
        private int t1 = -1, f1, t2, f2;

        @Override public void setInputListener(InputListener l) {
            in = l;
            l.onReadyToAcceptInputFrame();
        }
        @Override public void setOutputListener(OutputListener l) { out = l; }
        @Override public void setErrorListener(Executor ex, ErrorListener l) { errEx = ex; err = l; }

        @Override public void queueInputFrame(GlObjectsProvider gp, GlTextureInfo tex, long pts) {
            try {
                if (t1 < 0) {
                    cover = program(FS_COVER);
                    blurP = program(FS_BLUR);
                    t1 = GlUtil.createTexture(sw, sh, false);
                    f1 = GlUtil.createFboForTexture(t1);
                    t2 = GlUtil.createTexture(sw, sh, false);
                    f2 = GlUtil.createFboForTexture(t2);
                }
                int dst = take(pts);
                // drawBlurredBackground: k = max(W / w, H / h) × 1.08, centred
                double k = Math.max((double) W / tex.width, (double) H / tex.height) * 1.08;
                float ux = (float) (W / (tex.width * k)), uy = (float) (H / (tex.height * k));
                GlUtil.focusFramebufferUsingCurrentContext(f1, sw, sh);
                cover.use();
                cover.setSamplerTexIdUniform("uTex", tex.texId, 0);
                cover.setFloatsUniform("uScale", new float[] { ux, uy });
                cover.setFloatsUniform("uStep", new float[] { ux / sw / 4, uy / sh / 4 });
                draw(cover);
                // CSS blur(σ) on the ⅛ copy, σ = max(W, H) × (0.01 + 0.05 × amount) / 8, then brightness(0.85)
                float sigma = Math.max(1, Math.round(Math.max(W, H) * (0.01f + 0.05f * amount) / 8f));
                GlUtil.focusFramebufferUsingCurrentContext(f2, sw, sh);
                blurP.use();
                blurP.setSamplerTexIdUniform("uTex", t1, 0);
                blurP.setFloatsUniform("uDir", new float[] { 1f / sw, 0 });
                blurP.setFloatUniform("uSigma", sigma);
                blurP.setFloatUniform("uMul", 1);
                draw(blurP);
                GlUtil.focusFramebufferUsingCurrentContext(fbos.get(dst), sw, sh);
                blurP.setSamplerTexIdUniform("uTex", t2, 0);
                blurP.setFloatsUniform("uDir", new float[] { 0, 1f / sh });
                blurP.setFloatUniform("uMul", 0.85f);
                draw(blurP);
            } catch (Exception e) {
                errEx.execute(() -> err.onError(VideoFrameProcessingException.from(e)));
            }
            out.onOutputFrameAvailable(tex, pts);
            in.onReadyToAcceptInputFrame();
        }

        @Override public void releaseOutputFrame(GlTextureInfo tex) { in.onInputFrameProcessed(tex); }
        @Override public void signalEndOfCurrentInputStream() { out.onCurrentOutputStreamEnded(); }
        @Override public void flush() {
            in.onFlush();
            in.onReadyToAcceptInputFrame();
        }
        @Override public void release() throws VideoFrameProcessingException {
            try {
                if (t1 >= 0) {
                    cover.delete();
                    blurP.delete();
                    GlUtil.deleteFbo(f1);
                    GlUtil.deleteTexture(t1);
                    GlUtil.deleteFbo(f2);
                    GlUtil.deleteTexture(t2);
                    t1 = -1;
                }
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
        }
    }

    /** A small texture for the frame at pts (reuses the oldest waiting one past 8). */
    private int take(long pts) throws GlUtil.GlException {
        int t;
        if (!free.isEmpty()) t = free.poll();
        else if (fbos.size() < 8) {
            t = GlUtil.createTexture(sw, sh, false);
            fbos.put(t, GlUtil.createFboForTexture(t));
        } else {
            Long old = order.poll();
            Integer o = old == null ? null : ready.remove(old);
            t = o != null ? o : last;
        }
        ready.put(pts, t);
        order.add(pts);
        return t;
    }

    private final class Composite extends BaseGlShaderProgram {
        private GlProgram p;

        Composite() {
            super(false, 1);
        }

        @Override public Size configure(int w, int h) throws VideoFrameProcessingException {
            try {
                if (p == null) p = program(FS_MIX);
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
            return new Size(w, h);
        }

        @Override public void drawFrame(int texId, long pts) throws VideoFrameProcessingException {
            try {
                int bgTex = -1;
                if (blur) {
                    Integer t = ready.remove(pts);
                    order.remove(pts);
                    if (t != null) {
                        if (last >= 0 && last != t) free.add(last);
                        last = t;
                    }
                    bgTex = last;
                }
                p.use();
                p.setSamplerTexIdUniform("uTex", texId, 0);
                p.setSamplerTexIdUniform("uBg", bgTex >= 0 ? bgTex : texId, 1);
                p.setFloatUniform("uBlur", bgTex >= 0 ? 1 : 0);
                p.setFloatsUniform("uTop", top);
                p.setFloatsUniform("uBot", bottom);
                p.setFloatUniform("uOp", opacity);
                draw(p);
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
        }

        @Override public void release() throws VideoFrameProcessingException {
            super.release();
            try {
                if (p != null) p.delete();
                for (Map.Entry<Integer, Integer> e : fbos.entrySet()) {
                    GlUtil.deleteFbo(e.getValue());
                    GlUtil.deleteTexture(e.getKey());
                }
                fbos.clear();
                free.clear();
                ready.clear();
                order.clear();
                last = -1;
            } catch (GlUtil.GlException e) {
                throw VideoFrameProcessingException.from(e);
            }
        }
    }
}
