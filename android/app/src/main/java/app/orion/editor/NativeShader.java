package app.orion.editor;

import android.content.Context;
import android.opengl.GLES30;
import android.util.Log;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Leo's own colour pass (src/lib/gl.ts: adjustments, LUT, «Efectos», vignette, sharpen, grain…) run on the export's
 * GPU: the same GLSL, with the uniforms Leo recorded for this clip (`colorPass.nativeSpec`). Only `fxT` (the effect's
 * clock) and `size` change here. Media3 pictures are bottom-up, so the shader reads `tex` through a flipped `leoTex`.
 */
final class NativeShader implements GlEffect {
    private static final String TAG = "LeoNative";
    private final JSONObject spec;
    /** the clip's own time (s) at this piece's first frame */
    private final double t0;

    /** seconds of the piece already played where this part of it starts (for `dyn`, see lightSpec in nativeExport.ts) */
    private final double off;

    private final long[] origin;

    /** origin: see GpuPass.origin */
    NativeShader(JSONObject spec, double t0, double off, long[] origin) {
        this.origin = origin;
        this.spec = spec;
        this.t0 = t0;
        this.off = off;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        try {
            Program p = new Program(spec, t0, off);
            p.origin = origin;
            return p;
        } catch (JSONException e) {
            throw new VideoFrameProcessingException(e);
        }
    }

    private static final class Program extends BaseGlShaderProgram {
        private final int prog, vbo, lutTex, toneTex, uT, uSize, aP;
        private final double t0, speed;
        private long base = Long.MIN_VALUE;
        long[] origin;
        private int w, h;
        private static final int DYN = 30; // 4 faces × (fA 4 + fB 3) + nFaces + faceAmt
        private float[] dyn;
        private final double dynFps, off;

        Program(JSONObject spec, double t0, double off) throws JSONException, VideoFrameProcessingException {
            super(false, 1);
            this.off = off;
            // «Iluminación»: the faces of each output frame
            JSONArray dj = spec.optJSONArray("dyn");
            if (dj != null) {
                dyn = new float[dj.length()];
                for (int i = 0; i < dyn.length; i++) dyn[i] = (float) dj.getDouble(i);
            }
            dynFps = spec.optDouble("dynFps", 30);
            this.t0 = t0;
            this.speed = spec.optDouble("fxSpeed", 1);
            prog = GLES30.glCreateProgram();
            GLES30.glAttachShader(prog, shader(GLES30.GL_VERTEX_SHADER, spec.getString("vs")));
            GLES30.glAttachShader(prog, shader(GLES30.GL_FRAGMENT_SHADER, spec.getString("fs")));
            GLES30.glLinkProgram(prog);
            int[] ok = new int[1];
            GLES30.glGetProgramiv(prog, GLES30.GL_LINK_STATUS, ok, 0);
            if (ok[0] == 0) throw new VideoFrameProcessingException("link: " + GLES30.glGetProgramInfoLog(prog));
            GLES30.glUseProgram(prog);
            // the uniforms Leo set for this clip: [kind, name, …values]
            JSONArray calls = spec.getJSONArray("calls");
            for (int i = 0; i < calls.length(); i++) {
                JSONArray c = calls.getJSONArray(i);
                int loc = GLES30.glGetUniformLocation(prog, c.getString(1));
                if (loc < 0) continue;
                float[] v = new float[c.length() - 2];
                for (int j = 0; j < v.length; j++) v[j] = (float) c.getDouble(j + 2);
                switch (c.getString(0)) {
                    case "1i": GLES30.glUniform1i(loc, (int) v[0]); break;
                    case "1f": GLES30.glUniform1f(loc, v[0]); break;
                    case "2f": GLES30.glUniform2f(loc, v[0], v[1]); break;
                    case "3f": GLES30.glUniform3f(loc, v[0], v[1], v[2]); break;
                    case "4f": GLES30.glUniform4f(loc, v[0], v[1], v[2], v[3]); break;
                    case "3fv": GLES30.glUniform3fv(loc, v.length / 3, v, 0); break;
                    default: Log.w(TAG, "shader: unknown uniform kind " + c.getString(0));
                }
            }
            GLES30.glUniform1i(GLES30.glGetUniformLocation(prog, "tex"), 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(prog, "lut"), 1);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(prog, "tone"), 2);
            uT = GLES30.glGetUniformLocation(prog, "fxT");
            uSize = GLES30.glGetUniformLocation(prog, "size");
            aP = GLES30.glGetAttribLocation(prog, "p");
            int[] ids = new int[2];
            GLES30.glGenTextures(2, ids, 0);
            lutTex = ids[0];
            toneTex = ids[1];
            // the filter's LUT (RGBA bytes, red fastest) as a 3D texture; a black 1³ one when there is none
            JSONObject lut = spec.optJSONObject("lut");
            int n = lut != null ? lut.getInt("size") : 1;
            ByteBuffer lb = bytes(lut != null ? lut.getJSONArray("data") : new JSONArray().put(0).put(0).put(0).put(255));
            GLES30.glActiveTexture(GLES30.GL_TEXTURE1);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_3D, lutTex);
            linear(GLES30.GL_TEXTURE_3D);
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_3D, GLES30.GL_TEXTURE_WRAP_R, GLES30.GL_CLAMP_TO_EDGE);
            GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1);
            GLES30.glTexImage3D(GLES30.GL_TEXTURE_3D, 0, GLES30.GL_RGBA8, n, n, n, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, lb);
            // «Niveles» / «Curvas»: one 256-wide row per channel
            JSONArray tone = spec.optJSONArray("tone");
            GLES30.glActiveTexture(GLES30.GL_TEXTURE2);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, toneTex);
            linear(GLES30.GL_TEXTURE_2D);
            GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA, tone != null ? tone.length() / 4 : 1, 1, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE,
                bytes(tone != null ? tone : new JSONArray().put(0).put(0).put(0).put(255)));
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            int[] b = new int[1];
            GLES30.glGenBuffers(1, b, 0);
            vbo = b[0];
            FloatBuffer q = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder()).asFloatBuffer();
            q.put(new float[] { -1, -1, 1, -1, -1, 1, 1, 1 }).position(0);
            GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo);
            GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, 32, q, GLES30.GL_STATIC_DRAW);
            GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, 0);
            check("setup");
        }

        private static ByteBuffer bytes(JSONArray a) throws JSONException {
            ByteBuffer b = ByteBuffer.allocateDirect(a.length()).order(ByteOrder.nativeOrder());
            for (int i = 0; i < a.length(); i++) b.put((byte) a.getInt(i));
            b.position(0);
            return b;
        }

        private static void linear(int target) {
            GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR);
            GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR);
            GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE);
            GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE);
        }

        private static int shader(int type, String src) throws VideoFrameProcessingException {
            int s = GLES30.glCreateShader(type);
            GLES30.glShaderSource(s, src);
            GLES30.glCompileShader(s);
            int[] ok = new int[1];
            GLES30.glGetShaderiv(s, GLES30.GL_COMPILE_STATUS, ok, 0);
            if (ok[0] == 0) throw new VideoFrameProcessingException("shader: " + GLES30.glGetShaderInfoLog(s));
            return s;
        }

        private static void check(String where) throws VideoFrameProcessingException {
            int e = GLES30.glGetError();
            if (e != GLES30.GL_NO_ERROR) throw new VideoFrameProcessingException("gl error " + e + " at " + where);
        }

        @Override
        public Size configure(int inputWidth, int inputHeight) {
            w = inputWidth;
            h = inputHeight;
            return new Size(w, h);
        }

        @Override
        public void drawFrame(int inputTexId, long presentationTimeUs) throws VideoFrameProcessingException {
            if (base == Long.MIN_VALUE || presentationTimeUs < base) base = presentationTimeUs;
            if (origin != null) base = Math.min(origin[0], presentationTimeUs);
            GLES30.glUseProgram(prog);
            GLES30.glDisable(GLES30.GL_BLEND);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE1);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_3D, lutTex);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE2);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, toneTex);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, inputTexId);
            GLES30.glUniform1f(uT, (float) ((t0 + (presentationTimeUs - base) / 1e6) * speed));
            GLES30.glUniform2f(uSize, w, h);
            if (dyn != null && dyn.length >= DYN) {
                int i = (int) Math.round(((presentationTimeUs - base) / 1e6 + off) * dynFps);
                i = Math.max(0, Math.min(dyn.length / DYN - 1, i)) * DYN;
                GLES30.glUniform4fv(GLES30.glGetUniformLocation(prog, "fA"), 4, dyn, i);
                GLES30.glUniform3fv(GLES30.glGetUniformLocation(prog, "fB"), 4, dyn, i + 16);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(prog, "nFaces"), (int) dyn[i + 28]);
                GLES30.glUniform1f(GLES30.glGetUniformLocation(prog, "faceAmt"), dyn[i + 29]);
            }
            GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo);
            GLES30.glEnableVertexAttribArray(aP);
            GLES30.glVertexAttribPointer(aP, 2, GLES30.GL_FLOAT, false, 0, 0);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
            GLES30.glDisableVertexAttribArray(aP);
            GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, 0);
            check("draw");
        }

        @Override
        public void release() throws VideoFrameProcessingException {
            super.release();
            GLES30.glDeleteProgram(prog);
            GLES30.glDeleteTextures(2, new int[] { lutTex, toneTex }, 0);
            GLES30.glDeleteBuffers(1, new int[] { vbo }, 0);
        }
    }
}
