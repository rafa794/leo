package app.orion.editor;

import android.content.Context;
import android.graphics.Matrix;
import android.opengl.GLES20;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import androidx.media3.effect.MatrixTransformation;

/**
 * «Nitidez al ampliar» (src/lib/upscale.ts, render.ts enlargeSharp): places the picture in the W × H export frame
 * itself (what Presentation + Leo's matrix do otherwise) and, on frames where it is shown more than UPSCALE_FROM times
 * bigger than its own pixels, enlarges it with AMD FSR 1 (MIT): EASU (edge-adaptive 12-tap upscaling, read straight
 * from the picture through the inverse placement, so only what is on screen is computed) then RCAS (light sharpening).
 * Below the threshold it samples bilinearly like Media3. Premultiplied inside, straight alpha out.
 */
final class FsrPass implements GlEffect {
    static final double UPSCALE_FROM = 1.15;
    private static final double SHARP_STOPS = 0.25;

    private static final String COMMON = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uIn;\nvarying vec2 vUv;\n"
        // one texel (clamped), premultiplied; the input is sampled at texel centres so its linear filter changes nothing
        + "vec4 T(vec2 q) { vec4 c = texture2D(uTex, (clamp(q, vec2(0.0), uIn - 1.0) + 0.5) / uIn); return vec4(c.rgb * c.a, c.a); }\n"
        + "float L(vec3 c) { return c.g + 0.5 * (c.r + c.b); }\n";

    // a port of the EASU of upscale.ts (texelFetch → T, GLSL ES 1.0), with the placement in front
    private static final String EASU = COMMON
        + "uniform mat3 uInv;\nuniform float uOn;\n"
        + "void setF(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {\n"
        + "  float lenX = max(abs(lD - lC), abs(lC - lB)); float dirX = lD - lB; dir.x += dirX * w;\n"
        + "  lenX = clamp(abs(dirX) / max(lenX, 1e-5), 0.0, 1.0); len += lenX * lenX * w;\n"
        + "  float lenY = max(abs(lE - lC), abs(lC - lA)); float dirY = lE - lA; dir.y += dirY * w;\n"
        + "  lenY = clamp(abs(dirY) / max(lenY, 1e-5), 0.0, 1.0); len += lenY * lenY * w;\n}\n"
        + "void tap(inout vec4 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec4 c) {\n"
        + "  vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * len;\n"
        + "  float d2 = min(dot(v, v), clp); float wB = 0.4 * d2 - 1.0; float wA = lob * d2 - 1.0;\n"
        + "  wB *= wB; wA *= wA; wB = 1.5625 * wB - 0.5625; float w = wB * wA; aC += c * w; aW += w;\n}\n"
        + "void main() {\n"
        + "  vec3 u = uInv * vec3(vUv * 2.0 - 1.0, 1.0);\n" // export NDC → picture uv (0…1, y up)
        + "  if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) { gl_FragColor = vec4(0.0); return; }\n"
        + "  if (uOn < 0.5) { vec4 c = texture2D(uTex, u.xy); gl_FragColor = vec4(c.rgb * c.a, c.a); return; }\n"
        + "  vec2 pp = u.xy * uIn - 0.5; vec2 f0 = floor(pp); pp -= f0;\n"
        + "  vec4 bC = T(f0 + vec2(0.0, -1.0)), cC = T(f0 + vec2(1.0, -1.0));\n"
        + "  vec4 eC = T(f0 + vec2(-1.0, 0.0)), fC = T(f0), gC = T(f0 + vec2(1.0, 0.0)), hC = T(f0 + vec2(2.0, 0.0));\n"
        + "  vec4 iC = T(f0 + vec2(-1.0, 1.0)), jC = T(f0 + vec2(0.0, 1.0)), kC = T(f0 + vec2(1.0, 1.0)), lC = T(f0 + vec2(2.0, 1.0));\n"
        + "  vec4 nC = T(f0 + vec2(0.0, 2.0)), oC = T(f0 + vec2(1.0, 2.0));\n"
        + "  float bL = L(bC.rgb), cL = L(cC.rgb), eL = L(eC.rgb), fL = L(fC.rgb), gL = L(gC.rgb), hL = L(hC.rgb);\n"
        + "  float iL = L(iC.rgb), jL = L(jC.rgb), kL = L(kC.rgb), lL = L(lC.rgb), nL = L(nC.rgb), oL = L(oC.rgb);\n"
        + "  vec2 dir = vec2(0.0); float len = 0.0;\n"
        + "  setF(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);\n"
        + "  setF(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);\n"
        + "  setF(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);\n"
        + "  setF(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);\n"
        + "  vec2 dir2 = dir * dir; float dirR = dir2.x + dir2.y; bool zro = dirR < (1.0 / 32768.0);\n"
        + "  dirR = zro ? 1.0 : inversesqrt(dirR); dir.x = zro ? 1.0 : dir.x; dir *= dirR;\n"
        + "  len = len * 0.5; len *= len;\n"
        + "  float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));\n"
        + "  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);\n"
        + "  float lob = 0.5 - 0.29 * len; float clp = 1.0 / lob;\n"
        + "  vec4 mn4 = min(min(fC, gC), min(jC, kC)); vec4 mx4 = max(max(fC, gC), max(jC, kC));\n"
        + "  vec4 aC = vec4(0.0); float aW = 0.0;\n"
        + "  tap(aC, aW, vec2(0.0, -1.0) - pp, dir, len2, lob, clp, bC);\n"
        + "  tap(aC, aW, vec2(1.0, -1.0) - pp, dir, len2, lob, clp, cC);\n"
        + "  tap(aC, aW, vec2(-1.0, 1.0) - pp, dir, len2, lob, clp, iC);\n"
        + "  tap(aC, aW, vec2(0.0, 1.0) - pp, dir, len2, lob, clp, jC);\n"
        + "  tap(aC, aW, vec2(0.0, 0.0) - pp, dir, len2, lob, clp, fC);\n"
        + "  tap(aC, aW, vec2(-1.0, 0.0) - pp, dir, len2, lob, clp, eC);\n"
        + "  tap(aC, aW, vec2(1.0, 1.0) - pp, dir, len2, lob, clp, kC);\n"
        + "  tap(aC, aW, vec2(2.0, 1.0) - pp, dir, len2, lob, clp, lC);\n"
        + "  tap(aC, aW, vec2(2.0, 0.0) - pp, dir, len2, lob, clp, hC);\n"
        + "  tap(aC, aW, vec2(1.0, 0.0) - pp, dir, len2, lob, clp, gC);\n"
        + "  tap(aC, aW, vec2(1.0, 2.0) - pp, dir, len2, lob, clp, oC);\n"
        + "  tap(aC, aW, vec2(0.0, 2.0) - pp, dir, len2, lob, clp, nC);\n"
        + "  gl_FragColor = min(mx4, max(mn4, aC / aW));\n"
        + "}\n";

    // RCAS of upscale.ts on the placed, premultiplied picture; uSharp 0 = pass through
    private static final String RCAS = "precision highp float;\nuniform sampler2D uTex;\nuniform vec2 uOut;\nuniform float uSharp;\nvarying vec2 vUv;\n"
        + "vec4 T(vec2 d) { return texture2D(uTex, vUv + d / uOut); }\n"
        + "float L(vec3 c) { return c.g + 0.5 * (c.r + c.b); }\n"
        + "void main() {\n"
        + "  vec4 e4 = T(vec2(0.0)); vec3 e = e4.rgb; vec3 c = e;\n"
        + "  if (uSharp > 0.0) {\n"
        + "    vec3 b = T(vec2(0.0, 1.0)).rgb, d = T(vec2(-1.0, 0.0)).rgb, f = T(vec2(1.0, 0.0)).rgb, h = T(vec2(0.0, -1.0)).rgb;\n"
        + "    float bL = L(b), dL = L(d), eL = L(e), fL = L(f), hL = L(h);\n"
        + "    float nz = 0.25 * (bL + dL + fL + hL) - eL;\n"
        + "    float rng = max(max(max(bL, dL), max(fL, hL)), eL) - min(min(min(bL, dL), min(fL, hL)), eL);\n"
        + "    nz = clamp(abs(nz) / max(rng, 1e-5), 0.0, 1.0); nz = -0.5 * nz + 1.0;\n"
        + "    vec3 mn4 = min(min(b, d), min(f, h)); vec3 mx4 = max(max(b, d), max(f, h));\n"
        + "    float a = max(e4.a, 1e-5);\n"
        + "    vec3 hitMin = mn4 / (4.0 * mx4 + 1e-5); vec3 hitMax = (a - mx4) / (4.0 * mn4 - 4.0 * a - 1e-5);\n"
        + "    vec3 lobeRGB = max(-hitMin, hitMax);\n"
        + "    float lobe = max(-0.1875, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * uSharp * nz;\n"
        + "    c = clamp((lobe * (b + d + h + f) + e) / (4.0 * lobe + 1.0), 0.0, e4.a);\n"
        + "  }\n"
        + "  gl_FragColor = e4.a > 0.0 ? vec4(c / e4.a, e4.a) : vec4(0.0);\n"
        + "}\n";

    private final int W, H;
    private final MatrixTransformation place;

    /** @param place Leo's matrix for the picture already fitted in W × H (leoTransform / animatedTransform) */
    FsrPass(int W, int H, MatrixTransformation place) {
        this.W = W;
        this.H = H;
        this.place = place;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        final GlProgram easu;
        try {
            easu = GpuPass.program(EASU);
        } catch (GlUtil.GlException e) {
            throw VideoFrameProcessingException.from(e);
        }
        return new GpuPass(RCAS) {
            int inW = 1, inH = 1, mid, midFbo;

            @Override
            Size size(int iw, int ih) {
                inW = iw;
                inH = ih;
                return new Size(W, H);
            }

            @Override
            void uniforms(double s, long t) throws Exception {
                // picture uv (y up) → export NDC: fitted like Presentation SCALE_TO_FIT, then Leo's matrix
                double a = (double) inW / inH;
                float hx = a > (double) W / H ? 1f : (float) (H * a / W), hy = a > (double) W / H ? (float) (W / a / H) : 1f;
                Matrix m = new Matrix();
                m.setScale(2 * hx, 2 * hy);
                m.postTranslate(-hx, -hy);
                m.postConcat(place.getMatrix(t));
                Matrix inv = new Matrix();
                if (!m.invert(inv)) inv.setScale(0, 0);
                float[] v = new float[9];
                inv.getValues(v); // row-major → GLSL column-major
                float[] mat = { v[0], v[3], v[6], v[1], v[4], v[7], v[2], v[5], v[8] };
                // export pixels per picture pixel (the matrix's area change in pixels)
                double det = Math.abs(v[0] * v[4] - v[1] * v[3]) * ((double) inW * inH) * 4 / ((double) W * H);
                boolean on = det > 0 && 1 / Math.sqrt(det) >= UPSCALE_FROM;
                int[] fb = new int[1], vp = new int[4];
                GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, fb, 0);
                GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, vp, 0);
                if (mid == 0) {
                    mid = GlUtil.createTexture(W, H, false);
                    midFbo = GlUtil.createFboForTexture(mid);
                }
                GlUtil.focusFramebufferUsingCurrentContext(midFbo, W, H);
                easu.use();
                easu.setSamplerTexIdUniform("uTex", input, 0);
                easu.setFloatsUniformIfPresent("uIn", new float[] { inW, inH });
                easu.setFloatsUniformIfPresent("uInv", mat);
                easu.setFloatsUniformIfPresent("uOn", new float[] { on ? 1 : 0 });
                draw(easu);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fb[0]);
                GLES20.glViewport(vp[0], vp[1], vp[2], vp[3]);
                p.use();
                texture("uTex", mid, 0);
                f("uOut", W, H);
                f("uSharp", on ? (float) Math.pow(2, -SHARP_STOPS) : 0);
            }

            @Override
            void free() throws GlUtil.GlException {
                easu.delete();
                if (mid != 0) {
                    GlUtil.deleteFbo(midFbo);
                    GlUtil.deleteTexture(mid);
                }
            }
        };
    }
}




