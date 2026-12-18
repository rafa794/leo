package app.orion.editor;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.graphics.Shader;
import android.opengl.GLES20;
import android.opengl.GLUtils;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * «Efectos IA» on the GPU: src/lib/aiEffects.ts `drawAiFx` with the same steps and numbers. The person's matte comes
 * from {@link RemoveBgPass}; the effect is drawn on a small layer (≤ 960 px, premultiplied) and the last shader puts
 * frame + layer + person together at full size. Ornaments (hearts, flames, scribbles…) are drawn with android.graphics
 * on a bitmap, the same calls as the canvas version, from the points on the matte's outline.
 * Sizes are in the web version's own pixels (`ew` × `eh`, sent by nativeExport.ts), so preview and export look alike.
 */
final class AiFx {
    private final String id;
    private final boolean cutOut, bg, drawn;
    private final float[] col = new float[3];
    private final JSONArray ks;
    private final double ksFps, t0, off;
    private final double ew, eh;
    /** layer size in the web version's pixels, and its diagonal */
    private final double lw, lh, D;

    /** spec: {id, col: [r, g, b], k: [intensity 0…1 per output frame], fps, t0, ew, eh}; cutOut: «Quitar fondo» is on too */
    AiFx(JSONObject s, double off, boolean cutOut) throws org.json.JSONException {
        id = s.getString("id");
        this.cutOut = cutOut;
        for (int i = 0; i < 3; i++) col[i] = (float) s.getJSONArray("col").getDouble(i);
        ks = s.getJSONArray("k");
        ksFps = s.optDouble("fps", 30);
        t0 = s.optDouble("t0", 0);
        this.off = off;
        ew = s.getDouble("ew");
        eh = s.getDouble("eh");
        double f = Math.min(1, 960 / Math.max(ew, eh));
        lw = Math.max(1, Math.round(ew * f));
        lh = Math.max(1, Math.round(eh * f));
        D = Math.hypot(lw, lh);
        bg = id.startsWith("bg");
        drawn = DRAWN.contains(" " + id + " ");
    }

    private static final String DRAWN = " dots fire sparkle stars hearts bubbles confetti rays doodle ";

    // ---- shaders ----

    private static final String HEAD = "precision highp float;\nvarying vec2 vUv;\nuniform sampler2D uTex;\nuniform sampler2D uMask;\n";
    /** one direction of a Gaussian, 25 taps over ±3 sigma (premultiplied) */
    private static final String BLUR = "precision highp float;\nvarying vec2 vUv;\nuniform sampler2D uTex;\nuniform vec2 uStep;\nvoid main() {\n"
        + "  vec4 s = vec4(0.0); float n = 0.0;\n"
        + "  for (int i = -12; i <= 12; i++) { float x = float(i) / 4.0; float g = exp(-0.5 * x * x); s += texture2D(uTex, vUv + uStep * x) * g; n += g; }\n"
        + "  gl_FragColor = s / n;\n}\n";
    /** the frame small, each pixel the mean of what it covers; uCut = 1: the person only */
    private static final String SMALL = HEAD + "uniform vec2 uCell;\nuniform float uCut;\nvoid main() {\n"
        + "  vec4 s = vec4(0.0);\n"
        + "  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {\n"
        + "    vec2 u = vUv + (vec2(float(i), float(j)) - 1.5) * 0.25 * uCell; vec4 c = texture2D(uTex, u);\n"
        + "    float a = c.a * mix(1.0, texture2D(uMask, vec2(u.x, 1.0 - u.y)).r, uCut); s += vec4(c.rgb * a, a); }\n"
        + "  gl_FragColor = s / 16.0;\n}\n";

    /** q = the canvas pixel of the layer (y down); A = the silhouette there; P = the person there (premultiplied) */
    private static final String LAYER_HEAD = HEAD
        + "uniform sampler2D uBlur;\nuniform sampler2D uDraw;\nuniform vec2 uL;\nuniform vec3 uCol;\nuniform vec4 uE;\n"
        + "uniform float uR;\nuniform float uT;\nuniform float uK;\nuniform float uD;\nuniform float uJ;\n"
        + "float A(vec2 q) { vec2 u = q / uL; if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) return 0.0; return texture2D(uMask, u).r; }\n"
        + "float B(vec2 q) { vec2 u = q / uL; return texture2D(uBlur, clamp(u, 0.0, 1.0)).r; }\n"
        + "vec4 P(vec2 q) { float a = A(q); if (a <= 0.0) return vec4(0.0); vec4 c = texture2D(uTex, vec2(q.x / uL.x, 1.0 - q.y / uL.y)); a *= c.a; return vec4(c.rgb * a, a); }\n"
        + "vec4 over(vec4 s, vec4 d) { return s + d * (1.0 - s.a); }\n"
        + "float count(float r) { return r < 3.0 ? 8.0 : r < 8.0 ? 12.0 : 16.0; }\n"
        + "vec2 dir(int i, float n) { float a = float(i) / n * 6.2831853; return vec2(cos(a), sin(a)); }\n"
        // what stays uncovered after drawing the silhouette (opacity m) all around at distance r
        + "float clear(vec2 q, float r, float m) { float n = count(r), u = 1.0 - m * A(q);\n"
        + "  for (int i = 0; i < 16; i++) { if (float(i) >= n) break; vec2 o = dir(i, n) * r; u *= 1.0 - m * A(q - o); if (r > 4.0) u *= 1.0 - m * A(q - o * 0.5); }\n"
        + "  return u; }\n"
        + "float ring(vec2 q, float r) { return 1.0 - clear(q, r, 1.0); }\n";

    private static String layer(String id) {
        switch (id) {
            case "line": return "L = vec4(uCol, 1.0) * ring(q, uR);";
            case "double": return "L = vec4(uCol, 1.0) * ring(q, uR * 2.2) * clear(q, uR * 1.3, 1.0); L = over(vec4(ring(q, uR)), L);";
            case "neon": return "float r = uR * 0.9, n = count(r), u = (1.0 - A(q)) * (1.0 - B(q));\n"
                + "for (int i = 0; i < 16; i++) { if (float(i) >= n) break; vec2 o = dir(i, n) * r; u *= (1.0 - A(q - o)) * (1.0 - B(q - o)); if (r > 4.0) u *= (1.0 - A(q - o * 0.5)) * (1.0 - B(q - o * 0.5)); }\n"
                + "L = over(vec4(ring(q, uR * 0.35)), vec4(uCol, 1.0) * (1.0 - u));";
            case "dazzle": return "float d = uR * 1.2;\n"
                + "L = min(vec4(1.0), vec4(0.0, 0.898, 1.0, 1.0) * sum(q + vec2(d, 0.0), uR) + vec4(1.0, 0.169, 0.839, 1.0) * sum(q - vec2(d, 0.0), uR) + vec4(1.0, 0.898, 0.0, 1.0) * sum(q + vec2(0.0, d), uR));";
            case "rainbow": return "for (int i = 6; i >= 1; i--) L = over(vec4(hue(mod(floor(float(i) * 60.0 + uT * 120.0 + 0.5), 360.0)), 1.0) * ring(q, uR * float(i) / 1.8), L);";
            // (the shadow of each copy falls on the copies drawn before it, as on the canvas)
            case "sticker": return "float r = uR * 1.6, n = count(r); vec2 s = vec2(uR * 0.4, uR * 0.8);\n"
                + "for (int i = 0; i < 16; i++) { if (float(i) >= n) break; vec2 o = dir(i, n) * r; L = put(q - o, s, L); if (r > 4.0) L = put(q - o * 0.5, s, L); }\n"
                + "L = put(q, s, L);";
            case "glow": return "L = over(vec4(uCol, 1.0) * ring(q, uR * 0.6), vec4(uCol, 1.0) * B(q));";
            case "fire": return "L = over(vec4(1.0, 0.667, 0.157, 1.0) * (1.0 - clear(q, uR * 0.5, 0.9)), texture2D(uDraw, q / uL));";
            case "doodle": return "L = over(vec4(uCol, 1.0) * ring(q, max(1.0, uR * 0.35)), texture2D(uDraw, q / uL)) * clear(q, max(0.5, uR * 0.1), 1.0);";
            case "echo": return "float st = uD * (0.03 + 0.05 * uK);\n"
                + "for (int i = 3; i >= 1; i--) { float f = float(i), a = 0.55 * (4.0 - f) / 3.0; L = over(P(q + vec2(f * st, 0.0)) * a, L); L = over(P(q - vec2(f * st, 0.0)) * a, L); }";
            case "ghost": return "float st = uD * (0.03 + 0.05 * uK);\n"
                + "for (int i = 3; i >= 1; i--) { float f = float(i); L = over(P(q - vec2(sin(uT * 2.5 + f) * st * 0.6 - f * st, -f * st * 0.25)) * (0.55 * (4.0 - f) / 3.0), L); }";
            case "popclones": return "vec2 st = uD * (0.025 + 0.045 * uK) * vec2(1.0, -0.4);\n"
                + "L = vec4(1.0, 0.169, 0.839, 1.0) * A(q - st * 3.0); L = over(vec4(0.0, 0.898, 1.0, 1.0) * A(q - st * 2.0), L); L = over(vec4(1.0, 0.898, 0.0, 1.0) * A(q - st), L);";
            case "zoomecho": return "vec2 c = uE.xy * uL;\nfor (int i = 4; i >= 1; i--) { float f = float(i); L = over(P((q - c) / (1.0 + f * (0.04 + 0.08 * uK)) + c) * (0.18 + 0.12 * (4.0 - f)), L); }";
            case "fan": return "float g = radians(6.0 + 10.0 * uK);\nL = over(turn(q, -2.0 * g) * 0.3, L); L = over(turn(q, 2.0 * g) * 0.3, L); L = over(turn(q, -g) * 0.5, L); L = over(turn(q, g) * 0.5, L);";
            case "longshadow": return "float n = floor(10.5 + 30.0 * uK), st = max(1.0, uD * 0.0025), u = 1.0;\n"
                + "for (int i = 1; i <= 40; i++) { if (float(i) > n) break; u *= 1.0 - A(q - float(i) * st); }\nL = vec4(uCol, 1.0) * (1.0 - u);";
            case "glitch": return "vec2 d = vec2(uD * (0.006 + 0.02 * uK) * uJ, 0.0);\nL = min(vec4(1.0), vec4(1.0, 0.09, 0.267, 1.0) * A(q + d) + vec4(0.0, 0.898, 1.0, 1.0) * A(q - d));";
            case "twins": return "float z = 0.55 + 0.25 * (1.0 - uK), x = uE.x * uL.x, y = uE.z * uL.y, s = uL.x * (0.22 + 0.12 * uK);\n"
                + "L = P(vec2(-(q.x - x + s) / z + x, (q.y - y) / z + y)) * 0.95; L = over(P(vec2((q.x - x - s) / z + x, (q.y - y) / z + y)) * 0.95, L);";
            default: return "L = texture2D(uDraw, q / uL);";
        }
    }

    private static String helpers(String id) {
        switch (id) {
            case "dazzle": return "float sum(vec2 q, float r) { float n = count(r), u = A(q); for (int i = 0; i < 16; i++) { if (float(i) >= n) break; vec2 o = dir(i, n) * r; u += A(q - o); if (r > 4.0) u += A(q - o * 0.5); } return u; }\n";
            case "rainbow": return "vec3 hue(float h) { vec3 k = clamp(abs(mod(h / 60.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); return 0.58 + 0.84 * (k - 0.5); }\n";
            case "sticker": return "vec4 put(vec2 q, vec2 s, vec4 L) { L = over(vec4(0.0, 0.0, 0.0, 0.45 * B(q - s)), L); return over(vec4(uCol, 1.0) * A(q), L); }\n";
            case "fan": return "vec4 turn(vec2 q, float a) { vec2 p = vec2(uE.x, uE.z) * uL, v = q - p; return P(vec2(cos(a) * v.x + sin(a) * v.y, cos(a) * v.y - sin(a) * v.x) + p); }\n";
            default: return "";
        }
    }

    /** The last pass: `o` starts as the frame (or the person alone with «Quitar fondo»), the person goes on top. */
    String fragment() {
        String f = HEAD + "uniform sampler2D uLayer;\nuniform vec3 uCol;\nuniform vec3 uCol2;\nuniform vec4 uE;\nuniform vec2 uS;\nuniform float uK;\nuniform float uPulse;\n"
            + "vec4 over(vec4 s, vec4 d) { return s + d * (1.0 - s.a); }\n"
            + "vec4 st(vec4 c) { return vec4(c.a > 0.0 ? c.rgb / c.a : c.rgb, c.a); }\n"
            + "float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }\n"
            // a canvas blend: s = the new colour with opacity a, m = blend(what is there, s)
            + "vec4 blend(vec4 d, vec3 s, float a, vec3 m) { return vec4(a * (1.0 - d.a) * s + a * d.a * m + (1.0 - a) * d.rgb, a + d.a * (1.0 - a)); }\n"
            + "vec3 setLum(vec3 c, float l) { c += l - lum(c); float n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b));\n"
            + "  if (n < 0.0) c = l + (c - l) * l / (l - n); if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l); return c; }\n"
            + "vec4 grey(vec4 d, float a) { return blend(d, vec3(0.502), a, vec3(lum(st(d).rgb))); }\n"
            + "void main() {\n  vec4 c = texture2D(uTex, vUv);\n  float m = texture2D(uMask, vec2(vUv.x, 1.0 - vUv.y)).r * c.a;\n"
            + "  vec4 me = vec4(c.rgb * m, m), o = " + (cutOut ? "me" : "vec4(c.rgb * c.a, c.a)") + ";\n  vec2 q = vec2(vUv.x, 1.0 - vUv.y) * uS;\n";
        if (!bg) f += "  vec4 L = texture2D(uLayer, vUv);\n";
        switch (id) {
            case "neon": f += "  o = over(L, o); o = min(vec4(1.0), o + L * 0.35 * uPulse);\n"; break;
            case "glow": f += "  o = min(vec4(1.0), o + L * (0.6 + 0.4 * uK));\n"; break;
            case "ghost": f += "  o = over(L * 0.7, o);\n"; break;
            case "longshadow": f += "  o = over(L * 0.85, o);\n"; break;
            case "glitch": f += "  L *= 0.85; o = L + o - L * o;\n"; break;
            case "bgblur": f += "  o = texture2D(uLayer, vUv);\n"; break;
            case "bgmosaic": f += "  o = texture2D(uLayer, (floor(vUv * uE.xy) + 0.5) / uE.xy);\n"; break;
            case "bgbw": f += "  o = grey(o, uK);\n"; break;
            case "bgdark": f += "  o = over(vec4(0.0, 0.0, 0.0, 0.25 + 0.65 * uK), o);\n"
                + "  o = min(vec4(1.0), o + 0.18 * max(0.0, 1.0 - distance(q, uE.xy * uS) / (max(uS.x, uS.y) * 0.45)));\n"; break;
            case "bgcolor": f += "  o = over(vec4(uCol, 1.0) * uK, o);\n"; break;
            case "bggrad": f += "  o = over(vec4(mix(uCol, uCol2, dot(q, uS) / dot(uS, uS)), 1.0) * uK, o);\n"; break;
            case "bgduo": f += "  o = grey(o, 1.0); o = blend(o, uCol, uK, setLum(uCol, lum(st(o).rgb)));\n"; break;
            case "bgpop": f += "  vec4 s = o; o = grey(o, 1.0); vec3 b = st(o).rgb, v = st(s).rgb;\n"
                + "  o = blend(o, v, s.a, mix(2.0 * b * v, 1.0 - 2.0 * (1.0 - b) * (1.0 - v), step(0.5, b)));\n"
                + "  o = blend(o, uCol, uK, st(o).rgb * uCol);\n"; break;
            default: f += "  o = over(L, o);\n";
        }
        return f + "  o = over(me, o);\n  gl_FragColor = vec4(o.a > 0.0 ? o.rgb / o.a : o.rgb, o.a);\n}\n";
    }

    // ---- drawing ----

    private GlProgram layerP, blurP, smallP;
    private final int[] fbo = new int[1], tex = new int[4];
    private final int[][] dim = new int[4][2];
    private int bw, bh;
    private Bitmap bmp;
    private Canvas cv;
    private long outlineOf = -1;
    private double cell = -1;
    private final Outline outline = new Outline();

    private static void sampler(GlProgram p, String name, int t, int unit) {
        try {
            p.setSamplerTexIdUniform(name, t, unit);
        } catch (RuntimeException e) { /* this effect's shader doesn't read it */ }
    }

    /** Renders `p` into our texture k (w × h). */
    private void into(int k, int w, int h, GlProgram p) throws GlUtil.GlException {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE7);
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[k]);
        if (dim[k][0] != w || dim[k][1] != h) {
            GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, w, h, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
            dim[k][0] = w;
            dim[k][1] = h;
        }
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, 0);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, tex[k], 0);
        GLES20.glViewport(0, 0, w, h);
        GpuPass.draw(p);
    }

    /** Gaussian of `src` (w × h pixels on the target) into texture `to`, through `mid`; sigma in target pixels. */
    private void blur(int src, int mid, int to, int w, int h, double sigma) throws GlUtil.GlException {
        if (blurP == null) blurP = GpuPass.program(BLUR);
        for (int k = 0; k < 2; k++) {
            blurP.use();
            sampler(blurP, "uTex", k == 0 ? src : tex[mid], 0);
            blurP.setFloatsUniformIfPresent("uStep", new float[] { k == 0 ? (float) (sigma / w) : 0, k == 0 ? 0 : (float) (sigma / h) });
            into(k == 0 ? mid : to, w, h, blurP);
        }
    }

    /**
     * Draws the effect's layer for this frame and sets the last shader's uniforms. `mask` = the matte's texture (rows top
     * first) and `alpha` its bytes (mw × mh); `run` changes when the matte does; `s` = seconds since the piece's start.
     */
    void draw(GlProgram last, int frame, int mask, ByteBuffer alpha, int mw, int mh, long run, double s, boolean preview) throws Exception {
        double t = t0 + off + s;
        int i = (int) Math.round((s + off) * ksFps);
        double k = ks.getDouble(Math.max(0, Math.min(ks.length() - 1, i)));
        double r = D * (0.003 + 0.012 * k);
        double spacing = spacing(k);
        if (spacing > 0 && (outlineOf != run || cell != spacing)) {
            outline.find(alpha, mw, mh, lw, lh, spacing);
            outlineOf = run;
            cell = spacing;
        }
        float[] e = { (float) outline.cx, (float) outline.cy, (float) outline.bottom, 0 };
        double pulse = 0.85 + 0.15 * Math.sin(t * 5);
        if (fbo[0] == 0) {
            GLES20.glGenFramebuffers(1, fbo, 0);
            GLES20.glGenTextures(4, tex, 0);
            for (int j = 0; j < 4; j++) {
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[j]);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
            }
            double f = preview ? Math.min(1, 640 / Math.max(lw, lh)) : 1;
            bw = Math.max(1, (int) Math.round(lw * f));
            bh = Math.max(1, (int) Math.round(lh * f));
        }
        int[] prev = new int[1], vp = new int[4];
        GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, prev, 0);
        GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, vp, 0);
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
        if (id.equals("bgblur") || id.equals("bgmosaic")) {
            // small first (the mean colour of each spot), then blurred or cut into cells
            double f = Math.min(1, 256 / Math.max(ew, eh));
            small(frame, mask, 1, Math.max(1, (int) Math.round(ew * f)), Math.max(1, (int) Math.round(eh * f)), cutOut);
            if (id.equals("bgblur")) blur(tex[1], 2, 0, dim[1][0], dim[1][1], BLUR_SIGMA * (4 + 36 * k) * f);
            else {
                int cw = (int) Math.max(6, Math.round(90 - 80 * k)), ch = (int) Math.max(1, Math.round(cw * eh / ew));
                small(tex[1], mask, 0, cw, ch, false);
                e[0] = cw;
                e[1] = ch;
            }
        } else if (!bg) {
            // a soft copy of the silhouette (the canvas' shadowBlur b is a Gaussian of b / 2)
            double soft = id.equals("neon") ? r * 2 * pulse : id.equals("sticker") ? r * 0.75 : id.equals("glow") ? BLUR_SIGMA * (6 + 18 * k) : 0;
            if (soft > 0) blur(mask, 1, 2, mw, mh, soft * mw / lw);
            if (drawn) {
                ornaments(t, k, r);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE3);
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[3]);
                GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bmp, 0);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
            }
            if (layerP == null) layerP = GpuPass.program(LAYER_HEAD + helpers(id) + "void main() {\n  vec2 q = vec2(vUv.x, 1.0 - vUv.y) * uL;\n  vec4 L = vec4(0.0);\n" + layer(id) + "\n  gl_FragColor = L;\n}\n");
            layerP.use();
            sampler(layerP, "uTex", frame, 0);
            sampler(layerP, "uMask", mask, 1);
            sampler(layerP, "uBlur", tex[2], 2);
            sampler(layerP, "uDraw", tex[3], 3);
            layerP.setFloatsUniformIfPresent("uL", new float[] { (float) lw, (float) lh });
            layerP.setFloatsUniformIfPresent("uCol", col);
            layerP.setFloatsUniformIfPresent("uE", e);
            layerP.setFloatsUniformIfPresent("uR", new float[] { (float) r });
            // (a long clip's seconds × 120 still fit a float exactly enough)
            layerP.setFloatsUniformIfPresent("uT", new float[] { (float) t });
            layerP.setFloatsUniformIfPresent("uK", new float[] { (float) k });
            layerP.setFloatsUniformIfPresent("uD", new float[] { (float) D });
            layerP.setFloatsUniformIfPresent("uJ", new float[] { (float) (0.6 + rnd(Math.floor(t * 12)) * 0.8) });
            into(0, bw, bh, layerP);
        }
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, prev[0]);
        GLES20.glViewport(vp[0], vp[1], vp[2], vp[3]);
        last.use();
        sampler(last, "uTex", frame, 0);
        sampler(last, "uMask", mask, 1);
        sampler(last, "uLayer", tex[0], 2);
        last.setFloatsUniformIfPresent("uCol", col);
        // (bggrad's second colour)
        last.setFloatsUniformIfPresent("uCol2", new float[] { 1 - col[0] * 0.3f, Math.min(1, col[1] * 0.4f + 120 / 255f), Math.min(1, col[2] * 0.3f + 140 / 255f) });
        last.setFloatsUniformIfPresent("uE", e);
        last.setFloatsUniformIfPresent("uS", new float[] { (float) ew, (float) eh });
        last.setFloatsUniformIfPresent("uK", new float[] { (float) k });
        last.setFloatsUniformIfPresent("uPulse", new float[] { (float) pulse });
    }

    /** softBlur (shrink by f, stretch back) looks like a Gaussian of this × f */
    private static final double BLUR_SIGMA = 0.6;

    private void small(int src, int mask, int to, int w, int h, boolean cut) throws GlUtil.GlException {
        if (smallP == null) smallP = GpuPass.program(SMALL);
        smallP.use();
        sampler(smallP, "uTex", src, 0);
        sampler(smallP, "uMask", mask, 1);
        smallP.setFloatsUniformIfPresent("uCell", new float[] { 1f / w, 1f / h });
        smallP.setFloatsUniformIfPresent("uCut", new float[] { cut ? 1 : 0 });
        into(to, w, h, smallP);
    }

    void free() throws GlUtil.GlException {
        for (GlProgram p : new GlProgram[] { layerP, blurP, smallP }) if (p != null) p.delete();
        if (fbo[0] != 0) {
            GLES20.glDeleteFramebuffers(1, fbo, 0);
            GLES20.glDeleteTextures(4, tex, 0);
        }
        if (bmp != null) bmp.recycle();
    }

    // ---- the outline and what is drawn on it ----

    /** how far apart the outline's points are (aiEffects.ts edges(spacing)); 0 = this effect doesn't need them */
    private double spacing(double k) {
        switch (id) {
            case "dots": return 4 + 4 * (1 - k);
            case "fire": return 3;
            case "zoomecho": case "fan": case "twins": return 8;
            case "confetti": return 5;
            case "sparkle": case "stars": case "hearts": case "bubbles": return 7 + 6 * (1 - k);
            case "rays": return 5 + 5 * (1 - k);
            case "doodle": return 9 + 6 * (1 - k);
            case "bgdark": return 10;
            default: return 0;
        }
    }

    private static final class Outline {
        static final int EW = 120;
        /** x, y, nx, ny of each point (0…1, y down; n = outwards) */
        final List<double[]> pts = new ArrayList<>();
        double cx = 0.5, cy = 0.5, bottom;

        void find(ByteBuffer a, int mw, int mh, double lw, double lh, double spacing) {
            int eh = (int) Math.max(1, Math.round(EW * lh / lw));
            int[] v = new int[EW * eh];
            for (int j = 0; j < eh; j++) for (int i = 0; i < EW; i++) v[j * EW + i] = at(a, mw, mh, (i + 0.5) / EW * mw - 0.5, (j + 0.5) / eh * mh - 0.5);
            pts.clear();
            bottom = 0;
            double sx = 0, sy = 0;
            int n = 0, c = (int) Math.max(2, Math.round(spacing));
            HashSet<Integer> seen = new HashSet<>();
            for (int j = 0; j < eh; j++) for (int i = 0; i < EW; i++) {
                if (v[j * EW + i] <= 127) continue;
                sx += i;
                sy += j;
                n++;
                bottom = (double) j / eh;
                int l = i > 0 ? v[j * EW + i - 1] : 0, r = i < EW - 1 ? v[j * EW + i + 1] : 0, u = j > 0 ? v[(j - 1) * EW + i] : 0, d = j < eh - 1 ? v[(j + 1) * EW + i] : 0;
                if (l > 127 && r > 127 && u > 127 && d > 127) continue;
                if (!seen.add(i / c * 1000 + j / c)) continue;
                double gx = r - l, gy = d - u, len = Math.hypot(gx, gy);
                if (len == 0) len = 1;
                pts.add(new double[] { (i + 0.5) / EW, (j + 0.5) / eh, -gx / len, -gy / len });
            }
            cx = n > 0 ? sx / n / EW : 0.5;
            cy = n > 0 ? sy / n / eh : 0.5;
        }

        private static int at(ByteBuffer a, int w, int h, double x, double y) {
            x = Math.max(0, Math.min(w - 1, x));
            y = Math.max(0, Math.min(h - 1, y));
            int x0 = (int) x, y0 = (int) y, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
            double fx = x - x0, fy = y - y0;
            return (int) Math.round(((a.get(y0 * w + x0) & 255) * (1 - fx) + (a.get(y0 * w + x1) & 255) * fx) * (1 - fy)
                + ((a.get(y1 * w + x0) & 255) * (1 - fx) + (a.get(y1 * w + x1) & 255) * fx) * fy);
        }
    }

    private static double rnd(double n) {
        double x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
        return x - Math.floor(x);
    }

    private static Path star(double x, double y, double r, int points, double inner) {
        Path p = new Path();
        for (int i = 0; i < points * 2; i++) {
            double a = -Math.PI / 2 + i / (points * 2.0) * Math.PI * 2, rr = i % 2 == 1 ? r * inner : r;
            float px = (float) (x + Math.cos(a) * rr), py = (float) (y + Math.sin(a) * rr);
            if (i == 0) p.moveTo(px, py);
            else p.lineTo(px, py);
        }
        p.close();
        return p;
    }

    private static Path heart(float x, float y, float r) {
        Path p = new Path();
        p.moveTo(x, y + r * 0.9f);
        p.cubicTo(x - r * 1.4f, y, x - r * 0.8f, y - r * 1.1f, x, y - r * 0.35f);
        p.cubicTo(x + r * 0.8f, y - r * 1.1f, x + r * 1.4f, y, x, y + r * 0.9f);
        p.close();
        return p;
    }

    private static final int[] CONFETTI = { 0xffff4f7b, 0xffffd23f, 0xff3dffb4, 0xff00c2ff, 0xff7b5cff, 0xffff8a3d };

    private static int alpha(double a) {
        return (int) Math.round(255 * Math.max(0, Math.min(1, a)));
    }

    /** The same drawings as drawAiFx, in layer pixels. */
    private void ornaments(double t, double k, double ringR) {
        if (bmp == null) {
            bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888);
            cv = new Canvas(bmp);
            cv.scale((float) (bw / lw), (float) (bh / lh));
        }
        bmp.eraseColor(0);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        int c = Color.rgb(Math.round(col[0] * 255), Math.round(col[1] * 255), Math.round(col[2] * 255));
        p.setColor(c);
        p.setStrokeCap(Paint.Cap.ROUND);
        double base = D * (0.008 + 0.012 * k);
        for (int i = 0; i < outline.pts.size(); i++) {
            double[] e = outline.pts.get(i);
            double ex = e[0] * lw, ey = e[1] * lh, nx = e[2], ny = e[3];
            switch (id) {
                case "dots":
                    cv.drawCircle((float) ((e[0] + nx * 0.012) * lw), (float) ((e[1] + ny * 0.012) * lh), (float) Math.max(1.2, ringR * 0.7), p);
                    continue;
                case "fire": {
                    if (ny > 0.6) continue; // flames rise from the top and the sides
                    double len = D * (0.02 + 0.05 * k) * (0.6 + 0.4 * Math.sin(t * 9 + i * 1.7)) * (0.6 + rnd(i) * 0.8);
                    p.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.ADD));
                    p.setShader(new LinearGradient((float) ex, (float) ey, (float) ex, (float) (ey - len), new int[] { 0xe6ffc828, 0x99ff5a14, 0x00ff2800 }, null, Shader.TileMode.CLAMP));
                    double x = ex + Math.sin(t * 6 + i) * len * 0.1;
                    cv.drawOval(new RectF((float) (x - len * 0.22), (float) (ey - len), (float) (x + len * 0.22), (float) ey), p);
                    continue;
                }
                case "rays": {
                    if (ny > 0.3 || rnd(i * 5.3) > 0.55) continue;
                    double a = D * 0.012, b = a + D * (0.015 + 0.035 * k) * (0.6 + rnd(i) * 0.8);
                    p.setStrokeWidth((float) Math.max(1, D * 0.004));
                    cv.drawLine((float) (ex + nx * a), (float) (ey + ny * a), (float) (ex + nx * b), (float) (ey + ny * b), p);
                    continue;
                }
                case "doodle":
                    if (rnd(i * 2.9) <= 0.3 + 0.4 * k) scribble(p, i, t, k, ex, ey, nx, ny);
                    continue;
                default:
            }
            if (rnd(i * 3.1) > 0.35 + 0.5 * k) continue;
            double o = D * (0.01 + 0.04 * rnd(i * 7.7));
            double x = ex + nx * o, y = ey + ny * o;
            double tw = 0.5 + 0.5 * Math.sin(t * 4 + i * 2.3), sz = base * (0.5 + rnd(i * 1.3));
            p.setColor(c);
            switch (id) {
                case "sparkle":
                    p.setAlpha(alpha(0.35 + 0.65 * tw));
                    // (Android's radius r is a Gaussian of r × 0.577 + 0.5; the canvas' shadowBlur b one of b / 2)
                    p.setShadowLayer((float) Math.max(0.1, (sz * 0.75 - 0.5) / 0.577), 0, 0, c);
                    cv.drawPath(star(x, y, sz * (0.6 + 0.6 * tw), 4, 0.22), p);
                    break;
                case "stars":
                    p.setAlpha(alpha(0.5 + 0.5 * tw));
                    cv.drawPath(star(x, y, sz, 5, 0.45), p);
                    break;
                case "hearts":
                    p.setAlpha(alpha(0.6 + 0.4 * tw));
                    cv.drawPath(heart((float) x, (float) (y - (t * 0.6 + rnd(i)) % 1 * D * 0.03), (float) (sz * 0.8)), p);
                    break;
                case "bubbles":
                    y -= (t * 0.4 + rnd(i)) % 1 * D * 0.04;
                    p.setAlpha(alpha(0.7));
                    p.setStyle(Paint.Style.STROKE);
                    p.setStrokeWidth((float) Math.max(1, sz * 0.15));
                    cv.drawCircle((float) x, (float) y, (float) (sz * 0.8), p);
                    p.setStyle(Paint.Style.FILL);
                    p.setColor(0x6bffffff);
                    cv.drawCircle((float) (x - sz * 0.3), (float) (y - sz * 0.3), (float) (sz * 0.18), p);
                    break;
                default: // confetti
                    cv.save();
                    cv.translate((float) (x + Math.sin(t * 3 + i) * sz), (float) y);
                    cv.rotate((float) Math.toDegrees(rnd(i) * 6 + t * 3));
                    p.setColor(CONFETTI[i % CONFETTI.length]);
                    cv.drawRect((float) (-sz * 0.5), (float) (-sz * 0.25), (float) (sz * 0.5), (float) (sz * 0.25), p);
                    cv.restore();
            }
        }
    }

    private void scribble(Paint p, int i, double t, double k, double ex, double ey, double nx, double ny) {
        double o = D * (0.03 + 0.02 * rnd(i)), sz = D * (0.012 + 0.012 * k);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeJoin(Paint.Join.ROUND);
        p.setStrokeWidth((float) Math.max(1, D * 0.0035));
        cv.save();
        cv.translate((float) (ex + nx * o), (float) (ey + ny * o));
        cv.rotate((float) Math.toDegrees(rnd(i) * 6 + Math.sin(t * 3 + i) * 0.15));
        Path d = new Path();
        float z = (float) sz;
        switch (i % 4) {
            case 0: // spiral
                d.moveTo(0, 0);
                for (double a = 0.3; a < Math.PI * 4; a += 0.3) d.lineTo((float) (Math.cos(a) * (a / 12) * sz), (float) (Math.sin(a) * (a / 12) * sz));
                break;
            case 1: // zigzag
                d.moveTo(-z, z * 0.35f);
                for (int j = 1; j <= 4; j++) d.lineTo(-z + j / 2f * z, j % 2 == 1 ? -z * 0.35f : z * 0.35f);
                break;
            case 2: // little star
                d = star(0, 0, sz * 0.7, 5, 0.5);
                break;
            default: // swoosh
                d.moveTo(-z, z * 0.3f);
                d.quadTo(0, -z, z, z * 0.3f);
        }
        cv.drawPath(d, p);
        cv.restore();
    }
}
