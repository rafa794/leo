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

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Leo's chroma key and shape mask (src/lib/gl.ts, same maths), plus the piece's colour cube in the same pass, so the
 * key sees the colour before the cube like Leo. Runs on the cropped / flipped picture (crop + flip map it back to the
 * source picture, where Leo's mask lives). Output is premultiplied (rgb × alpha, alpha): over Leo's black background
 * that is the final picture, and the alpha is there for whatever composites this piece later.
 */
final class MaskKeyEffect implements GlEffect {
    // [x, y, w, h, rotation, feather 0..1, round 0..1, keySim, keySoft]
    static final int N = 9;
    final int[][][] cube; // c[r][g][b] = ARGB, or null
    final float[] crop; // l, t, w, h (fractions of the source picture)
    final boolean flipX, flipY;
    final float[] keyCol; // null = no chroma key
    final float expo;
    final int maskType; // gl.ts MASK_TYPES, 0 = none
    final boolean inv;
    final float[] size;
    final double[] v; // N values, or N per sample when keyframed
    final double fps, off;

    MaskKeyEffect(int[][][] cube, float[] crop, boolean flipX, boolean flipY, float[] keyCol, float expo, int maskType, boolean inv, float[] size, double[] v, double fps, double off) {
        this.cube = cube; this.crop = crop; this.flipX = flipX; this.flipY = flipY; this.keyCol = keyCol; this.expo = expo;
        this.maskType = maskType; this.inv = inv; this.size = size; this.v = v; this.fps = fps; this.off = off;
    }

    private static final String VS = "#version 100\n"
        + "attribute vec4 aFramePosition; varying vec2 uv;\n"
        + "void main() { gl_Position = aFramePosition; uv = vec2(aFramePosition.x * 0.5 + 0.5, 0.5 - aFramePosition.y * 0.5); }\n";

    // uv: Leo's convention (y down), in the cropped / flipped picture. Everything below is gl.ts's shader.
    private static final String FS = "#version 100\nprecision highp float;\n"
        + "uniform sampler2D uTex; uniform sampler2D uLut; uniform float lutN;\n"
        + "uniform vec4 crop; uniform vec2 flip;\n"
        + "uniform float keyOn; uniform vec3 keyCol; uniform float keySim, keySoft, expo;\n"
        + "uniform float maskType; uniform vec2 mC, mS, size; uniform float mRot, mFeather, mRound, mInv;\n"
        + "varying vec2 uv;\n"
        + "const vec3 W = vec3(0.2126, 0.7152, 0.0722);\n"
        + "vec2 cbcr(vec3 c) { return vec2(-0.1146 * c.r - 0.3854 * c.g + 0.5 * c.b, 0.5 * c.r - 0.4542 * c.g - 0.0458 * c.b); }\n"
        + "float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }\n"
        + "float sdStar(vec2 p, float r) {\n"
        + "  vec2 k1 = vec2(0.809016994375, -0.587785252292); vec2 k2 = vec2(-k1.x, k1.y); float rf = 0.45;\n"
        + "  p.x = abs(p.x); p -= 2.0 * max(dot(k1, p), 0.0) * k1; p -= 2.0 * max(dot(k2, p), 0.0) * k2; p.x = abs(p.x); p.y -= r;\n"
        + "  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0, 1); float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);\n"
        + "  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);\n}\n"
        + "float dot2(vec2 v) { return dot(v, v); }\n"
        + "float sdHeart(vec2 p) { p.x = abs(p.x);\n"
        + "  if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;\n"
        + "  return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y); }\n"
        + "float maskAlpha(vec2 suv) {\n"
        + "  vec2 q = (suv - 0.5 - mC) * size; float a = radians(mRot); q = mat2(cos(a), sin(a), -sin(a), cos(a)) * q;\n"
        + "  vec2 hs = max(mS * size * 0.5, vec2(1.0)); float d;\n"
        + "  if (maskType < 1.5) d = -q.y;\n"
        + "  else if (maskType < 2.5) d = hs.y - abs(q.y);\n"
        + "  else if (maskType < 3.5) { vec2 n = q / hs; d = (1.0 - length(n)) * min(hs.x, hs.y); }\n"
        + "  else if (maskType < 4.5) d = -sdBox(q, hs, mRound * min(hs.x, hs.y));\n"
        + "  else if (maskType < 5.5) { vec2 n = vec2(q.x, -q.y) / hs; d = -sdStar(n, 1.0) * min(hs.x, hs.y); }\n"
        + "  else { vec2 n = vec2(q.x / hs.x * 0.604, (1.0 - q.y / hs.y) * 0.552); d = -sdHeart(n) * min(hs.x, hs.y) / 0.58; }\n"
        + "  float f = max(1.0, mFeather * length(size) * 0.25); float m = smoothstep(-f, f, d);\n"
        + "  return mInv > 0.5 ? 1.0 - m : m;\n}\n"
        + "vec3 lut(vec3 c) {\n"
        + "  vec3 s = clamp(c, 0.0, 1.0) * (lutN - 1.0); float b0 = floor(s.b); float b1 = min(b0 + 1.0, lutN - 1.0);\n"
        + "  float x = (s.r + 0.5) / lutN; float nn = lutN * lutN;\n"
        + "  return mix(texture2D(uLut, vec2(x, (b0 * lutN + s.g + 0.5) / nn)).rgb, texture2D(uLut, vec2(x, (b1 * lutN + s.g + 0.5) / nn)).rgb, s.b - b0);\n}\n"
        + "void main() {\n"
        + "  vec3 c = texture2D(uTex, vec2(uv.x, 1.0 - uv.y)).rgb; float a = 1.0;\n"
        + "  if (keyOn > 0.5) {\n"
        + "    float d = distance(cbcr(c * exp2(expo * 2.0)), cbcr(keyCol));\n"
        + "    a *= smoothstep(keySim, keySim + keySoft + 0.001, d);\n"
        + "    float spill = 1.0 - smoothstep(keySim, keySim + keySoft + 0.08, d);\n"
        + "    c = mix(c, vec3(dot(c, W)), spill * 0.8);\n  }\n"
        + "  if (lutN > 0.5) c = lut(c);\n"
        + "  if (maskType > 0.5) { vec2 p = mix(uv, 1.0 - uv, flip); a *= maskAlpha(crop.xy + p * crop.zw); }\n"
        + "  gl_FragColor = vec4(c, a);\n}\n";

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        return new Program(useHdr);
    }

    private final class Program extends BaseGlShaderProgram {
        private final GlProgram p;
        private int lutTex = 0;
        private long base = Long.MIN_VALUE;

        Program(boolean hdr) throws VideoFrameProcessingException {
            super(hdr, 1);
            try {
                p = new GlProgram(VS, FS);
                p.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE);
                {
                    // no cube: a 1×1 texture all the same (the sampler must be bound; lutN = 0 skips it)
                    int n = cube != null ? cube.length : 1;
                    ByteBuffer b = ByteBuffer.allocateDirect(n * n * n * 4).order(ByteOrder.nativeOrder());
                    for (int bl = 0; bl < n; bl++) for (int g = 0; g < n; g++) for (int r = 0; r < n; r++) {
                        int c = cube != null ? cube[r][g][bl] : 0;
                        b.put((byte) (c >> 16)).put((byte) (c >> 8)).put((byte) c).put((byte) 0xff);
                    }
                    b.flip();
                    int[] t = new int[1];
                    GLES20.glGenTextures(1, t, 0);
                    lutTex = t[0];
                    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, lutTex);
                    GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1);
                    GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, n, n * n, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, b);
                    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
                    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
                    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
                    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
                    GlUtil.checkGlError();
                }
            } catch (Exception e) {
                throw VideoFrameProcessingException.from(e);
            }
        }

        @Override
        public Size configure(int w, int h) {
            return new Size(w, h);
        }

        private void f(String name, float... x) {
            p.setFloatsUniformIfPresent(name, x);
        }

        @Override
        public void drawFrame(int tex, long t) throws VideoFrameProcessingException {
            try {
                // keyframed values: sampled every 1/fps s of the piece's output (like animatedTransform)
                double[] s = new double[N];
                int samples = v.length / N;
                if (samples <= 1) System.arraycopy(v, 0, s, 0, N);
                else {
                    if (base == Long.MIN_VALUE || t < base) base = t;
                    double fr = Math.max(0, ((t - base) / 1e6 + off) * fps);
                    int i = Math.min(samples - 2, (int) Math.floor(fr));
                    double a = Math.min(1, fr - i);
                    for (int j = 0; j < N; j++) s[j] = v[i * N + j] + (v[(i + 1) * N + j] - v[i * N + j]) * a;
                }
                p.use();
                p.setSamplerTexIdUniform("uTex", tex, 0);
                p.setSamplerTexIdUniform("uLut", lutTex, 1);
                f("lutN", cube != null ? cube.length : 0);
                f("crop", crop);
                f("flip", flipX ? 1 : 0, flipY ? 1 : 0);
                f("keyOn", keyCol != null ? 1 : 0);
                f("keyCol", keyCol != null ? keyCol : new float[3]);
                f("keySim", (float) s[7]);
                f("keySoft", (float) s[8]);
                f("expo", expo);
                f("maskType", maskType);
                f("mC", (float) s[0], (float) s[1]);
                f("mS", (float) s[2], (float) s[3]);
                f("mRot", (float) s[4]);
                f("mFeather", (float) s[5]);
                f("mRound", (float) s[6]);
                f("mInv", inv ? 1 : 0);
                f("size", size);
                p.bindAttributesAndUniforms();
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
                GlUtil.checkGlError();
            } catch (Exception e) {
                throw VideoFrameProcessingException.from(e, t);
            }
        }

        @Override
        public void release() throws VideoFrameProcessingException {
            super.release();
            try {
                p.delete();
                if (lutTex != 0) GLES20.glDeleteTextures(1, new int[] { lutTex }, 0);
            } catch (Exception e) {
                throw VideoFrameProcessingException.from(e);
            }
        }
    }
}
