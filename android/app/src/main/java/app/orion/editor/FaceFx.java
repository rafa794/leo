package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BlendMode;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.opengl.GLES20;
import android.opengl.GLUtils;
import android.os.Build;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.GlEffect;
import androidx.media3.effect.GlShaderProgram;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * «Efectos IA › Cara / Adornos de cara» on Android (the page's src/lib/faceFx.ts drawFaceFx, same look): the faces and
 * the warp items of every output frame come worked out by nativeExport.ts (aiFxOf: faces found before by
 * NativeVisionPlugin.faceTrack, faceFxGeom.ts maths), in pixels of the effect size ew × eh, which is this pass' output
 * (render.ts draws the effect at that size too). Warps = one shader (faceFx.ts FS). Eyes, face filters and stickers =
 * the frame read back once, drawn with android.graphics (Skia, like the page's canvas) and uploaded again; frames
 * without a face skip that.
 */
final class FaceFx implements GlEffect {
    private static final int MAX_WARPS = 10;
    private static final List<String> WARP_IDS = Arrays.asList("bighead", "bigmouth", "bigeyes", "tinyface", "stretch", "squash", "wavy");
    private static final List<String> EYE_IDS = Arrays.asList("eyeglow", "laser", "lightning", "eyeglitch", "hearteyes", "spiral");
    private static final List<String> FILTER_IDS = Arrays.asList("pixel", "blurface", "invert", "alien", "thermal", "multiface");

    static boolean is(String id) {
        return WARP_IDS.contains(id) || EYE_IDS.contains(id) || FILTER_IDS.contains(id)
            || Arrays.asList("horns", "halo", "facehearts", "dizzy", "angry", "confused", "laugh", "tears", "flowers", "music").contains(id);
    }

    private static String fs() {
        StringBuilder b = new StringBuilder("precision highp float;\nvarying vec2 vUv;\nuniform sampler2D uTex;\nuniform sampler2D uDrawn;\n"
            + "uniform float uUse;\nuniform float uFlip;\nuniform float uN;\nuniform vec2 uRes;\nuniform float uT;\n");
        for (int i = 0; i < MAX_WARPS; i++) b.append("uniform vec4 uA").append(i).append(";\nuniform vec4 uB").append(i).append(";\n");
        b.append("vec2 warp(vec2 p, vec2 q, vec4 A, vec4 B) {\n"
            + "  vec2 d = (p - A.xy) / A.zw; float r2 = dot(d, d);\n"
            + "  if (r2 >= 1.0) return q;\n"
            + "  float w = (1.0 - r2) * (1.0 - r2);\n"
            + "  vec2 s = B.xy * w;\n"
            + "  q -= (p - A.xy) * s / (1.0 + s);\n"
            + "  q.x += B.z * w * A.z * 0.12 * sin(p.y / A.w * 12.0 + uT * 5.0);\n"
            + "  return q;\n}\n"
            + "void main() {\n"
            + "  if (uUse > 0.5) { gl_FragColor = texture2D(uDrawn, vec2(vUv.x, 1.0 - vUv.y)); return; }\n"
            // (pixels counted from the top, like the page's canvas)
            + "  vec2 p = vec2(vUv.x, uFlip > 0.5 ? vUv.y : 1.0 - vUv.y) * uRes, q = p;\n");
        for (int i = 0; i < MAX_WARPS; i++) b.append("  if (uN > ").append(i).append(".5) q = warp(p, q, uA").append(i).append(", uB").append(i).append(");\n");
        b.append("  q = clamp(q / uRes, vec2(0.0), vec2(1.0));\n  gl_FragColor = texture2D(uTex, vec2(q.x, 1.0 - q.y));\n}\n");
        return b.toString();
    }

    private final JSONObject fx;
    private final double off;
    private final boolean preview;
    long[] origin;

    FaceFx(JSONObject fx, double off, boolean preview) {
        this.fx = fx;
        this.off = off;
        this.preview = preview;
    }

    @Override
    public GlShaderProgram toGlShaderProgram(Context context, boolean useHdr) throws VideoFrameProcessingException {
        Pass p = new Pass(fx, off, preview);
        p.origin = origin;
        return p;
    }

    /** one face, as nativeExport.ts packFace writes it */
    private static final class Face {
        float cx, cy, w, h, angle, size, topX, topY, chinX, chinY, upX, upY, leX, leY, reX, reY, eyeR, mouthX, mouthY, mouthW, mouthOpen;
        float[] oval;
    }

    private static final class Pass extends GpuPass {
        private final String id;
        private final int color;
        private final double[] ks;
        private final double fps, t0, off;
        private final int ew, eh;
        private final boolean preview;
        private final int[] fbo = new int[1], tex = new int[3];
        private int dw, dh, frameN;
        private ByteBuffer small;
        private Bitmap smallBmp;
        private List<Face> found = new ArrayList<>();
        /** this pass' own landmarker (VIDEO mode) and its thread */
        private final java.util.concurrent.ExecutorService finder = java.util.concurrent.Executors.newSingleThreadExecutor();
        private com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker marks;
        private long lastMs = -1;
        private ByteBuffer pixels;
        private Bitmap out, tmp, tmp2;
        private Canvas c;
        private final Paint pt = new Paint(Paint.ANTI_ALIAS_FLAG);
        private long drawNs, drawN, readNs, findNs, findN;

        Pass(JSONObject fx, double off, boolean preview) throws VideoFrameProcessingException {
            super(fs());
            id = fx.optString("id");
            JSONArray col = fx.optJSONArray("col");
            color = col == null ? 0xffffffff : 0xff000000 | (Math.round((float) col.optDouble(0, 1) * 255) << 16) | (Math.round((float) col.optDouble(1, 1) * 255) << 8) | Math.round((float) col.optDouble(2, 1) * 255);
            JSONArray k = fx.optJSONArray("k");
            ks = new double[k == null ? 1 : Math.max(1, k.length())];
            for (int i = 0; k != null && i < k.length(); i++) ks[i] = k.optDouble(i, 1);
            if (k == null || k.length() == 0) ks[0] = 1;
            fps = fx.optDouble("fps", 30);
            t0 = fx.optDouble("t0", 0);
            this.off = off;
            ew = Math.max(1, fx.optInt("ew", 1));
            eh = Math.max(1, fx.optInt("eh", 1));
            this.preview = preview;
        }

        @Override
        Size size(int inW, int inH) {
            return new Size(ew, eh);
        }

        private static final int[] FACE_OVAL = { 10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
            172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109 };
        private static final int[] RIGHT_EYE = { 33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7 };
        private static final int[] LEFT_EYE = { 362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382 };
        private static final int[] LIPS_OUTER = { 61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146 };

        private static float[] avg(float[] p, int[] idx, int w, int h) {
            double x = 0, y = 0;
            for (int i : idx) {
                x += p[i * 2];
                y += p[i * 2 + 1];
            }
            return new float[] { (float) (x / idx.length * w), (float) (y / idx.length * h) };
        }

        private static double d(float[] p, int a, int b, int w, int h) {
            return Math.hypot((p[a * 2] - p[b * 2]) * w, (p[a * 2 + 1] - p[b * 2 + 1]) * h);
        }

        /** faceFxGeom.ts faceInfo: normalised landmarks → a face in pixels of w × h */
        private static Face faceInfo(float[] p, int w, int h) {
            Face f = new Face();
            float[] le = avg(p, RIGHT_EYE, w, h), re = avg(p, LEFT_EYE, w, h);
            if (le[0] > re[0]) {
                float[] x = le;
                le = re;
                re = x;
            }
            f.topX = p[10 * 2] * w; f.topY = p[10 * 2 + 1] * h;
            f.chinX = p[152 * 2] * w; f.chinY = p[152 * 2 + 1] * h;
            f.size = (float) Math.max(1, Math.hypot(f.topX - f.chinX, f.topY - f.chinY));
            f.oval = new float[FACE_OVAL.length * 2];
            float x0 = Float.MAX_VALUE, y0 = Float.MAX_VALUE, x1 = -Float.MAX_VALUE, y1 = -Float.MAX_VALUE, sx = 0, sy = 0;
            for (int i = 0; i < FACE_OVAL.length; i++) {
                float x = p[FACE_OVAL[i] * 2] * w, y = p[FACE_OVAL[i] * 2 + 1] * h;
                f.oval[i * 2] = x;
                f.oval[i * 2 + 1] = y;
                x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
                sx += x;
                sy += y;
            }
            f.cx = sx / FACE_OVAL.length;
            f.cy = sy / FACE_OVAL.length;
            f.w = x1 - x0;
            f.h = y1 - y0;
            f.angle = (float) Math.atan2(re[1] - le[1], re[0] - le[0]);
            f.upX = (f.topX - f.chinX) / f.size;
            f.upY = (f.topY - f.chinY) / f.size;
            f.leX = le[0]; f.leY = le[1]; f.reX = re[0]; f.reY = re[1];
            f.eyeR = (float) Math.max(1, (d(p, 33, 133, w, h) + d(p, 362, 263, w, h)) / 4);
            float[] m = avg(p, LIPS_OUTER, w, h);
            f.mouthX = m[0]; f.mouthY = m[1];
            f.mouthW = (float) d(p, 61, 291, w, h);
            f.mouthOpen = (float) d(p, 13, 14, w, h);
            return f;
        }

        /** faceFxGeom.ts warpItems: [cx, cy, rx, ry, sx, sy, wave] per item */
        private static List<double[]> warpItems(String id, List<Face> faces, double k) {
            List<double[]> out = new ArrayList<>();
            for (Face f : faces) {
                double R = Math.max(f.w, f.h);
                double cx = f.cx + f.upX * f.size * 0.08, cy = f.cy + f.upY * f.size * 0.08;
                switch (id) {
                    case "bighead": out.add(new double[] { cx, cy, R * 1.05, R * 1.15, 0.55 * k, 0.55 * k, 0 }); break;
                    case "tinyface": out.add(new double[] { cx, cy, R * 1.0, R * 1.1, -0.5 * k, -0.5 * k, 0 }); break;
                    case "stretch": out.add(new double[] { f.cx, f.cy, R * 0.9, R * 1.2, -0.15 * k, 0.6 * k, 0 }); break;
                    case "squash": out.add(new double[] { f.cx, f.cy, R * 1.0, R * 1.0, 0.4 * k, -0.4 * k, 0 }); break;
                    case "wavy": out.add(new double[] { f.cx, f.cy, R * 0.95, R * 1.05, 0, 0, k }); break;
                    case "bigmouth": out.add(new double[] { f.mouthX, f.mouthY, f.mouthW * 1.1, f.mouthW * 0.9, 0.75 * k, 0.75 * k, 0 }); break;
                    case "bigeyes":
                        out.add(new double[] { f.leX, f.leY, f.eyeR * 3.2, f.eyeR * 3.2, 0.7 * k, 0.7 * k, 0 });
                        out.add(new double[] { f.reX, f.reY, f.eyeR * 3.2, f.eyeR * 3.2, 0.7 * k, 0.7 * k, 0 });
                        break;
                }
            }
            return out.size() > MAX_WARPS ? out.subList(0, MAX_WARPS) : out;
        }

        private void textures() {
            if (fbo[0] != 0) return;
            GLES20.glGenFramebuffers(1, fbo, 0);
            GLES20.glGenTextures(3, tex, 0);
            for (int j = 0; j < 3; j++) {
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[j]);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
                GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
            }
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[0]);
            GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, w, h, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
            double q = Math.min(1, 480.0 / Math.max(w, h)); // (the size the page's faceFx.ts looks at)
            dw = Math.max(2, (int) Math.round(w * q));
            dh = Math.max(2, (int) Math.round(h * q));
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[2]);
            GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, dw, dh, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
            small = ByteBuffer.allocateDirect(dw * dh * 4).order(ByteOrder.nativeOrder());
            smallBmp = Bitmap.createBitmap(dw, dh, Bitmap.Config.ARGB_8888);
            pixels = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder());
            out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            c = new Canvas(out);
        }

        /** the frame drawn plain (top row first) into texture `t` of tw × th, read back into `buf` */
        private void readBack(int t, int tw, int th, ByteBuffer buf) throws Exception {
            int[] prev = new int[1], vp = new int[4];
            GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, prev, 0);
            GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, vp, 0);
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
            GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, t, 0);
            GLES20.glViewport(0, 0, tw, th);
            f("uN", 0);
            f("uUse", 0);
            f("uFlip", 1);
            draw(p);
            buf.rewind();
            GLES20.glReadPixels(0, 0, tw, th, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, buf);
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, prev[0]);
            GLES20.glViewport(vp[0], vp[1], vp[2], vp[3]);
            buf.rewind();
            f("uFlip", 0);
        }

        @Override
        void uniforms(double s, long timeUs) throws Exception {
            int i = (int) Math.round((s + off) * fps);
            double k = ks[Math.max(0, Math.min(ks.length - 1, i))];
            double t = t0 + off + s;
            f("uRes", w, h);
            f("uT", (float) t);
            f("uUse", 0);
            f("uFlip", 0);
            texture("uDrawn", input, 1); // (Media3 wants every sampler set)
            textures();
            long a0 = System.nanoTime();
            // the faces: every 2nd frame (preview every 3rd), the last ones in between — ~45 ms a search on the S22's
            // processor (its GPU delegate waits for Media3: ~75 ms), so fluidity first (24 Dec)
            if (frameN++ % (preview ? 3 : 2) == 0) {
                long r0 = System.nanoTime();
                readBack(tex[2], dw, dh, small);
                readNs += System.nanoTime() - r0;
                smallBmp.copyPixelsFromBuffer(small);
                long ms = timeUs / 1000;
                List<float[]> l = finder.submit(() -> {
                    // (VIDEO mode wants rising times: a jump back — the preview seeking — starts a fresh one)
                    if (marks != null && ms <= lastMs) {
                        marks.close();
                        marks = null;
                    }
                    if (marks == null) marks = NativeVisionPlugin.videoFaces();
                    if (marks == null) return null;
                    lastMs = ms;
                    return NativeVisionPlugin.points(marks.detectForVideo(new com.google.mediapipe.framework.image.BitmapImageBuilder(smallBmp).build(), ms));
                }).get();
                findNs += System.nanoTime() - r0;
                findN++;
                found = new ArrayList<>();
                if (l != null) for (float[] q : l) found.add(faceInfo(q, w, h));
            }
            List<Face> fs = found;
            p.use();
            texture("uTex", input, 0);
            texture("uDrawn", input, 1);
            if (WARP_IDS.contains(id)) {
                List<double[]> it = warpItems(id, fs, k);
                f("uN", it.size());
                for (int j = 0; j < it.size(); j++) {
                    double[] a = it.get(j);
                    f("uA" + j, (float) a[0], (float) a[1], (float) Math.max(1, a[2]), (float) Math.max(1, a[3]));
                    f("uB" + j, (float) a[4], (float) a[5], (float) a[6], 0);
                }
                note(a0);
                return;
            }
            f("uN", 0);
            if (fs.isEmpty()) {
                note(a0);
                return;
            }
            // 1. the frame, read back
            readBack(tex[0], w, h, pixels);
            out.copyPixelsFromBuffer(pixels);
            // 2. drawn like faceFx.ts drawFaceFx
            for (Face fc : fs) {
                if (EYE_IDS.contains(id)) eyes(id, fc, k, t);
                else if (FILTER_IDS.contains(id)) filterFace(id, fc, k, t);
                else sticker(id, fc, k, t);
            }
            // 3. back to the GPU
            GLES20.glActiveTexture(GLES20.GL_TEXTURE1);
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[1]);
            GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, out, 0);
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
            p.use();
            texture("uTex", input, 0);
            texture("uDrawn", tex[1], 1);
            f("uFlip", 0);
            f("uUse", 1);
            note(a0);
        }

        private void note(long a0) {
            drawNs += System.nanoTime() - a0;
            if (++drawN % 60 == 0) android.util.Log.i("LeoNative", "face fx " + id + " " + w + "x" + h + ": " + drawNs / drawN / 10_000 / 100.0 + " ms a frame (faces + drawing); small read " + readNs / Math.max(1, findN) / 10_000 / 100.0 + " ms, read + find " + findNs / Math.max(1, findN) / 10_000 / 100.0 + " ms");
        }

        @Override
        void free() throws GlUtil.GlException {
            if (fbo[0] != 0) {
                GLES20.glDeleteFramebuffers(1, fbo, 0);
                GLES20.glDeleteTextures(3, tex, 0);
            }
            finder.execute(() -> {
                if (marks != null) marks.close();
                marks = null;
            });
            finder.shutdown();
            for (Bitmap b : new Bitmap[] { out, tmp, tmp2 }) if (b != null) b.recycle();
        }

        // ---------- the page's canvas, in android.graphics ----------

        private static double rnd(double i, double seed) {
            double x = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
            return x - Math.floor(x);
        }

        private static float deg(double rad) {
            return (float) Math.toDegrees(rad);
        }

        private static int withAlpha(int col, double a) {
            int al = (int) Math.round(Math.max(0, Math.min(1, a)) * ((col >>> 24) & 0xff));
            return (col & 0xffffff) | (al << 24);
        }

        /** the canvas' globalCompositeOperation (source-over when null) */
        private static void mode(Paint p, String op) {
            p.setXfermode(null);
            if (Build.VERSION.SDK_INT >= 29) p.setBlendMode(null);
            if (op == null) return;
            if (Build.VERSION.SDK_INT >= 29) {
                BlendMode m = op.equals("lighter") ? BlendMode.PLUS : op.equals("screen") ? BlendMode.SCREEN : op.equals("multiply") ? BlendMode.MULTIPLY
                    : op.equals("difference") ? BlendMode.DIFFERENCE : op.equals("color") ? BlendMode.COLOR : op.equals("overlay") ? BlendMode.OVERLAY : BlendMode.DST_IN;
                p.setBlendMode(m);
                return;
            }
            PorterDuff.Mode m = op.equals("lighter") ? PorterDuff.Mode.ADD : op.equals("screen") ? PorterDuff.Mode.SCREEN : op.equals("multiply") ? PorterDuff.Mode.MULTIPLY
                : op.equals("difference") ? PorterDuff.Mode.SCREEN : op.equals("color") || op.equals("overlay") ? PorterDuff.Mode.OVERLAY : PorterDuff.Mode.DST_IN;
            p.setXfermode(new PorterDuffXfermode(m));
        }

        private Paint fill(int col, double alpha, String op) {
            pt.reset();
            pt.setAntiAlias(true);
            pt.setStyle(Paint.Style.FILL);
            pt.setColor(withAlpha(col, alpha));
            mode(pt, op);
            return pt;
        }

        private Paint stroke(int col, double width, double alpha, boolean round, String op) {
            fill(col, alpha, op);
            pt.setStyle(Paint.Style.STROKE);
            pt.setStrokeWidth((float) width);
            if (round) {
                pt.setStrokeCap(Paint.Cap.ROUND);
                pt.setStrokeJoin(Paint.Join.ROUND);
            }
            return pt;
        }

        /** a path where the first lineTo moves (as the canvas' after beginPath) */
        private static final class P extends Path {
            boolean started;

            P to(double x, double y) {
                if (started) lineTo((float) x, (float) y);
                else moveTo((float) x, (float) y);
                started = true;
                return this;
            }

            P mv(double x, double y) {
                moveTo((float) x, (float) y);
                started = true;
                return this;
            }

            P quad(double a, double b, double x, double y) {
                quadTo((float) a, (float) b, (float) x, (float) y);
                return this;
            }

            P ellipse(double x, double y, double rx, double ry, double rot) {
                Path e = new Path();
                e.addOval(new RectF((float) -rx, (float) -ry, (float) rx, (float) ry), Path.Direction.CW);
                Matrix m = new Matrix();
                m.postRotate(deg(rot));
                m.postTranslate((float) x, (float) y);
                e.transform(m);
                addPath(e);
                return this;
            }

            /** the canvas' arc(x, y, r, 0, 2π): a line to its start if something was drawn before */
            P circle(double x, double y, double r) {
                to(x + r, y);
                RectF o = new RectF((float) (x - r), (float) (y - r), (float) (x + r), (float) (y + r));
                arcTo(o, 0, 180, false);
                arcTo(o, 180, 180, false);
                return this;
            }
        }

        private static P ovalPath(Face f, double grow) {
            P p = new P();
            for (int i = 0; i < f.oval.length / 2; i++) p.to(f.cx + (f.oval[i * 2] - f.cx) * grow, f.cy + (f.oval[i * 2 + 1] - f.cy) * grow);
            p.close();
            return p;
        }

        private static P heartPath(double x, double y, double r) {
            P p = new P();
            p.mv(x, y + r * 0.9);
            p.cubicTo((float) (x - r * 1.4), (float) y, (float) (x - r * 0.8), (float) (y - r * 1.1), (float) x, (float) (y - r * 0.35));
            p.cubicTo((float) (x + r * 0.8), (float) (y - r * 1.1), (float) (x + r * 1.4), (float) y, (float) x, (float) (y + r * 0.9));
            p.close();
            return p;
        }

        private static P starPath(double x, double y, double r, double rot) {
            P p = new P();
            for (int i = 0; i < 10; i++) {
                double a = rot - Math.PI / 2 + i * Math.PI / 5, rr = i % 2 == 1 ? r * 0.45 : r;
                p.to(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
            }
            p.close();
            return p;
        }

        private interface Draw {
            void on(double S);
        }

        /** the head's own frame: origin above the forehead, x along the eyes, −y up, 1 unit = the face's size */
        private void onHead(Face f, double k, double lift, Draw d) {
            double S = f.size * (0.75 + 0.5 * k);
            c.save();
            c.translate((float) (f.topX + f.upX * f.size * lift), (float) (f.topY + f.upY * f.size * lift));
            c.rotate(deg(f.angle));
            c.scale((float) S, (float) S);
            d.on(S);
            c.restore();
        }

        private static Typeface heavy;

        private void headText(double S, String s, double x, double y, double px, int fillCol, double rot) {
            c.save();
            c.scale((float) (1 / S), (float) (1 / S));
            c.translate((float) (x * S), (float) (y * S));
            c.rotate(deg(rot));
            if (heavy == null) heavy = Build.VERSION.SDK_INT >= 28 ? Typeface.create(Typeface.DEFAULT, 900, false) : Typeface.DEFAULT_BOLD;
            Paint p = stroke(0xff1b1b2f, Math.max(2, px * S * 0.14), 1, true, null);
            p.setTypeface(heavy);
            p.setTextSize((float) Math.max(6, px * S));
            p.setTextAlign(Paint.Align.CENTER);
            Paint.FontMetrics m = p.getFontMetrics();
            float by = -(m.ascent + m.descent) / 2; // (textBaseline middle)
            c.drawText(s, 0, by, p);
            p.setStyle(Paint.Style.FILL);
            p.setColor(fillCol);
            c.drawText(s, 0, by, p);
            c.restore();
        }

        /** a path stroked 3 times (wide faint → white core): the glow */
        private void glowStroke(Path path, int col, double width) {
            double[][] l = { { 4, 0.18 }, { 2, 0.45 }, { 0.7, 1 } };
            for (int i = 0; i < 3; i++) c.drawPath(path, stroke(i == 2 ? 0xffffffff : col, width * l[i][0], l[i][1], true, "lighter"));
        }

        private Bitmap sized(Bitmap b, int bw, int bh) {
            if (b != null && b.getWidth() == bw && b.getHeight() == bh) {
                b.eraseColor(0);
                return b;
            }
            if (b != null) b.recycle();
            return Bitmap.createBitmap(Math.max(1, bw), Math.max(1, bh), Bitmap.Config.ARGB_8888);
        }

        /** the face cut out (its outline) of the picture drawn so far, in tmp; {bx, by, bw, bh} */
        private int[] faceCrop(Face f, double grow) {
            int bw = Math.max(1, (int) Math.ceil(f.w * grow * 1.1)), bh = Math.max(1, (int) Math.ceil(f.h * grow * 1.1));
            int bx = (int) Math.round(f.cx - bw / 2.0), by = (int) Math.round(f.cy - bh / 2.0);
            tmp = sized(tmp, bw, bh);
            Canvas t = new Canvas(tmp);
            t.drawBitmap(out, -bx, -by, null);
            t.translate(-bx, -by);
            t.drawPath(ovalPath(f, grow), fill(0xff000000, 1, "dst-in"));
            return new int[] { bx, by, bw, bh };
        }

        private void clipFace(Face f, double grow, Runnable d) {
            c.save();
            c.clipPath(ovalPath(f, grow));
            d.run();
            c.restore();
        }

        private void rect(double x, double y, double w, double h, Paint p) {
            c.drawRect((float) x, (float) y, (float) (x + w), (float) (y + h), p);
        }

        private void eyes(String id, Face f, double k, double t) {
            double L = Math.hypot(w, h);
            double ax = Math.cos(f.angle), ay = Math.sin(f.angle);
            float[][] side = { { f.leX, f.leY, -1 }, { f.reX, f.reY, 1 } };
            switch (id) {
                case "eyeglow":
                    for (float[] e : side) {
                        double r = f.eyeR * (2 + 5 * k) * (1 + 0.12 * Math.sin(t * 6));
                        if (r <= 0) continue;
                        Paint p = fill(0xffffffff, 1, "lighter");
                        p.setShader(new RadialGradient(e[0], e[1], (float) r, new int[] { 0xffffffff, color, 0 }, new float[] { 0, 0.22f, 1 }, Shader.TileMode.CLAMP));
                        rect(e[0] - r, e[1] - r, r * 2, r * 2, p);
                    }
                    break;
                case "laser":
                    for (float[] e : side) {
                        double s = e[2];
                        double a = Math.atan2(ay * s, ax * s) + s * 0.22;
                        P p = new P().mv(e[0], e[1]).to(e[0] + Math.cos(a) * L, e[1] + Math.sin(a) * L);
                        glowStroke(p, color, f.eyeR * (0.35 + 0.9 * k) * (0.85 + 0.15 * Math.sin(t * 40 + s)));
                    }
                    eyes("eyeglow", f, k * 0.6, t);
                    break;
                case "lightning": {
                    double seed = Math.floor(t * 8);
                    for (float[] e : side) {
                        double s = e[2];
                        for (int b = 0; b < 3; b++) {
                            double a = Math.atan2(ay * s, ax * s) + (b - 1) * 0.55 + (rnd(b + s * 7, seed) - 0.5) * 0.4;
                            double len = f.size * (0.6 + 0.9 * k) * (0.6 + 0.4 * rnd(b, seed + 3));
                            P p = new P().mv(e[0], e[1]);
                            int n = 7;
                            for (int i = 1; i <= n; i++) {
                                double d = len * i / n, j = (rnd(i + b * 13 + s * 31, seed) - 0.5) * f.eyeR * 2.4;
                                p.to(e[0] + Math.cos(a) * d - Math.sin(a) * j, e[1] + Math.sin(a) * d + Math.cos(a) * j);
                            }
                            glowStroke(p, color, f.eyeR * 0.28);
                        }
                    }
                    eyes("eyeglow", f, k * 0.5, t);
                    break;
                }
                case "eyeglitch": {
                    double seed = Math.floor(t * 12);
                    for (float[] e : side) {
                        double s = e[2];
                        int ew = Math.max(1, (int) Math.ceil(f.eyeR * 4)), eh = Math.max(1, (int) Math.ceil(f.eyeR * 2.6));
                        int x0 = (int) Math.round(e[0] - ew / 2.0), y0 = (int) Math.round(e[1] - eh / 2.0);
                        tmp2 = sized(tmp2, ew, eh);
                        new Canvas(tmp2).drawBitmap(out, -x0, -y0, null);
                        int n = 5;
                        for (int i = 0; i < n; i++) {
                            double dx = (rnd(i + s * 5, seed) - 0.5) * f.eyeR * 3 * k;
                            Rect src = new Rect(0, (int) Math.round(eh * i / (double) n), ew, (int) Math.round(eh * (i + 1) / (double) n));
                            RectF dst = new RectF((float) (x0 + dx), (float) (y0 + eh * i / (double) n), (float) (x0 + dx + ew), (float) (y0 + eh * (i + 1) / (double) n));
                            c.drawBitmap(tmp2, src, dst, fill(0xffffffff, 1, null));
                        }
                        int[] cols = { 0xffff2a55, 0xff21e6ff };
                        for (int q = 0; q < 2; q++) {
                            double dx = q == 0 ? -1 : 1;
                            rect(x0 + dx * f.eyeR * 0.6 * k + (rnd(dx, seed) - 0.5) * f.eyeR, y0 + eh * rnd(dx + 9, seed) * 0.7, ew, eh * 0.25, fill(cols[q], 0.55 + 0.3 * k, "screen"));
                        }
                    }
                    break;
                }
                case "hearteyes":
                    for (float[] e : side) {
                        double r = f.eyeR * (1.6 + 1.4 * k) * (1 + 0.1 * Math.sin(t * 8 + e[2]));
                        P hp = heartPath(e[0], e[1], r);
                        c.drawPath(hp, fill(color, 1, null));
                        c.drawPath(hp, stroke(0xffffffff, r * 0.12, 1, false, null));
                        c.drawPath(new P().ellipse(e[0] - r * 0.35, e[1] - r * 0.3, r * 0.18, r * 0.12, -0.6), fill(0xffffffff, 0.85, null));
                    }
                    break;
                case "spiral":
                    for (float[] e : side) {
                        double R = f.eyeR * (1.3 + 1.2 * k);
                        c.drawCircle(e[0], e[1], (float) R, fill(0xffffffff, 1, null));
                        P p = new P();
                        double turns = 3.5, rot = t * 6 * e[2];
                        for (int i = 0; i <= 120; i++) {
                            double u = i / 120.0, a = rot + u * turns * Math.PI * 2;
                            p.to(e[0] + Math.cos(a) * R * u, e[1] + Math.sin(a) * R * u);
                        }
                        c.drawPath(p, stroke(0xff1b1b2f, R * 0.12, 1, false, null));
                    }
                    break;
            }
        }

        private void filterFace(String id, Face f, double k, double t) {
            switch (id) {
                case "pixel":
                case "blurface": {
                    int[] b = faceCrop(f, 1.08);
                    double block = id.equals("pixel") ? Math.max(3, f.w * (0.03 + 0.08 * k)) : Math.max(2, f.w * (0.02 + 0.07 * k));
                    int sw = Math.max(1, (int) Math.round(b[2] / block)), sh = Math.max(1, (int) Math.round(b[3] / block));
                    tmp2 = sized(tmp2, sw, sh);
                    Paint sm = fill(0xffffffff, 1, null);
                    sm.setFilterBitmap(true);
                    new Canvas(tmp2).drawBitmap(out, new Rect(b[0], b[1], b[0] + b[2], b[1] + b[3]), new RectF(0, 0, sw, sh), sm);
                    clipFace(f, 1.08, () -> {
                        Paint p = fill(0xffffffff, 1, null);
                        p.setFilterBitmap(!id.equals("pixel"));
                        if (id.equals("pixel")) p.setAntiAlias(false);
                        c.drawBitmap(tmp2, null, new RectF(b[0], b[1], b[0] + b[2], b[1] + b[3]), p);
                    });
                    break;
                }
                case "invert":
                    clipFace(f, 1.05, () -> rect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2, fill(0xffffffff, 0.35 + 0.65 * k, "difference")));
                    break;
                case "alien":
                    clipFace(f, 1.05, () -> {
                        rect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2, fill(color, 0.5 + 0.45 * k, "color"));
                        rect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2, fill(color, 0.25, "multiply"));
                    });
                    for (int q = 0; q < 2; q++) {
                        double s = q == 0 ? -1 : 1;
                        double r = f.eyeR * (1.4 + 1.2 * k);
                        c.save();
                        c.translate(q == 0 ? f.leX : f.reX, q == 0 ? f.leY : f.reY);
                        c.rotate(deg(f.angle + s * 0.45));
                        c.drawPath(new P().ellipse(0, 0, r * 1.25, r * 0.75, 0), fill(0xff0d0d14, 1, null));
                        c.drawPath(new P().ellipse(-r * 0.4 * s, -r * 0.25, r * 0.28, r * 0.16, 0), fill(0xffffffff, 0.8, null));
                        c.restore();
                    }
                    break;
                case "thermal":
                    clipFace(f, 1.1, () -> {
                        float R = (float) Math.max(1, Math.max(f.w, f.h) * 0.6);
                        Shader g = new RadialGradient(f.cx, f.cy, R, new int[] { 0xfffff23a, 0xffff3b1f, 0xffc4199b, 0xff2a2bff }, new float[] { 0, 0.35f, 0.7f, 1 }, Shader.TileMode.CLAMP);
                        Paint p = fill(0xffffffff, 0.55 + 0.4 * k, "color");
                        p.setShader(g);
                        rect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2, p);
                        p = fill(0xffffffff, 0.35, "overlay");
                        p.setShader(g);
                        rect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2, p);
                    });
                    break;
                case "multiface": {
                    int[] b = faceCrop(f, 1.02);
                    int n = 4 + (int) Math.round(k * 4);
                    double R = f.size * 1.05;
                    Paint p = fill(0xffffffff, 1, null);
                    p.setFilterBitmap(true);
                    for (int i = 0; i < n; i++) {
                        double a = (double) i / n * Math.PI * 2 + t * 0.5;
                        double x = f.cx + Math.cos(a) * R, y = f.cy + Math.sin(a) * R * 0.85, s = 0.55;
                        c.drawBitmap(tmp, null, new RectF((float) (x - b[2] * s / 2), (float) (y - b[3] * s / 2), (float) (x + b[2] * s / 2), (float) (y + b[3] * s / 2)), p);
                    }
                    break;
                }
            }
        }

        private static final int[] FLOWER_COLS = { 0xffff7eb6, 0xffffd23f, 0xffffffff, 0xffb58cff, 0xffff8a3d };

        private void sticker(String id, Face f, double k, double t) {
            switch (id) {
                case "horns":
                    onHead(f, k, -0.04, (S) -> {
                        for (int s = -1; s <= 1; s += 2) {
                            P p = new P().mv(s * 0.2, 0.04).quad(s * 0.24, -0.2, s * 0.42, -0.36).quad(s * 0.38, -0.12, s * 0.36, 0.02);
                            p.close();
                            Paint q = fill(0xffffffff, 1, null);
                            q.setShader(new LinearGradient(0, 0.04f, 0, -0.36f, 0xff8e0b16, 0xffff3b30, Shader.TileMode.CLAMP));
                            c.drawPath(p, q);
                            c.drawPath(p, stroke(0xff4a0008, 0.014, 1, false, null));
                        }
                    });
                    break;
                case "halo":
                    onHead(f, k, 0.06, (S) -> glowStroke(new P().ellipse(0, -0.12 + Math.sin(t * 2) * 0.03, 0.36, 0.085, 0), color, 0.03));
                    break;
                case "facehearts":
                case "dizzy": {
                    final boolean hearts = id.equals("facehearts");
                    final int n = hearts ? 7 : 5;
                    onHead(f, k, 0, (S) -> {
                        double[][] items = new double[n][];
                        for (int i = 0; i < n; i++) {
                            double a = (double) i / n * Math.PI * 2 + t * (hearts ? 1.2 : 2.2);
                            items[i] = new double[] { a, Math.cos(a) * 0.55, -0.12 + Math.sin(a) * 0.14, Math.sin(a) };
                        }
                        Arrays.sort(items, (p, q) -> Double.compare(p[3], q[3]));
                        for (double[] it : items) {
                            double r = 0.07 * (0.75 + 0.35 * (it[3] + 1) * 0.5);
                            P p = hearts ? heartPath(it[1], it[2], r) : starPath(it[1], it[2], r * 1.2, it[0]);
                            c.drawPath(p, fill(hearts ? color : 0xffffd23f, 1, null));
                            c.drawPath(p, stroke(hearts ? 0xffffffff : 0xff8a5a00, 0.012, 1, false, null));
                        }
                        if (!hearts)
                            for (int b = 0; b < 2; b++) {
                                double a = t * 2.2 + b * Math.PI + 0.6, x = Math.cos(a) * 0.62, y = -0.2 + Math.sin(a) * 0.1;
                                double flap = Math.sin(t * 14 + b) * 0.025;
                                P p = new P().mv(x - 0.06, y - flap).quad(x - 0.03, y - 0.04, x, y).quad(x + 0.03, y - 0.04, x + 0.06, y - flap);
                                Paint q = stroke(0xff3a6cff, 0.016, 1, false, null);
                                q.setStrokeCap(Paint.Cap.ROUND);
                                c.drawPath(p, q);
                            }
                    });
                    break;
                }
                case "angry":
                    clipFace(f, 1, () -> rect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2, fill(0xffff4a3a, 0.15 + 0.3 * k, "multiply")));
                    onHead(f, k, -0.02, (S) -> {
                        for (int i = 0; i < 7; i++) {
                            double x = -0.36 + i * 0.12, hgt = (0.22 + 0.18 * (1 - Math.abs(x) / 0.4)) * (0.8 + 0.25 * Math.sin(t * 11 + i * 1.7));
                            double sway = Math.sin(t * 7 + i) * 0.03;
                            P p = new P().mv(x - 0.08, 0.02).quad(x - 0.08, -hgt * 0.5, x + sway, -hgt).quad(x + 0.08, -hgt * 0.5, x + 0.08, 0.02);
                            p.close();
                            Paint q = fill(0xffffffff, 0.92, null);
                            q.setShader(new LinearGradient(0, 0.02f, 0, (float) -hgt, new int[] { 0xffff2d1a, 0xffff8a1a, 0xffffe14a }, new float[] { 0, 0.5f, 1 }, Shader.TileMode.CLAMP));
                            c.drawPath(p, q);
                        }
                        c.save();
                        c.translate(0.36f, 0.12f);
                        for (int i = 0; i < 4; i++) {
                            c.rotate(90);
                            Paint q = stroke(0xffe0151f, 0.022, 1, false, null);
                            q.setStrokeCap(Paint.Cap.ROUND);
                            c.drawPath(new P().mv(0.02, -0.05).quad(0.02, -0.02, 0.05, -0.02), q);
                        }
                        c.restore();
                    });
                    break;
                case "confused":
                    onHead(f, k, 0, (S) -> {
                        double[][] l = { { -0.34, -0.12, 0.2 }, { 0, -0.3, 0.27 }, { 0.34, -0.1, 0.18 } };
                        int[] cols = { 0xffffd23f, 0xffffffff, 0xff7bdcff };
                        for (int i = 0; i < 3; i++) headText(S, "?", l[i][0], l[i][1] + Math.sin(t * 3 + i * 2) * 0.03, l[i][2], cols[i], Math.sin(t * 2 + i) * 0.25);
                    });
                    break;
                case "laugh":
                    onHead(f, k, 0, (S) -> {
                        double[][] l = { { -0.5, 0.05, 0.16, -0.3 }, { 0.5, 0.0, 0.18, 0.3 }, { 0, -0.22, 0.2, 0 } };
                        int[] cols = { 0xffffd23f, 0xffff7eb6, 0xff7bdcff };
                        for (int i = 0; i < 3; i++) headText(S, "JAJA", l[i][0], l[i][1] - Math.abs(Math.sin(t * 6 + i * 1.3)) * 0.05, l[i][2], cols[i], l[i][3]);
                    });
                    tears(f, k, t, true);
                    break;
                case "tears":
                    tears(f, k, t, false);
                    break;
                case "flowers":
                    onHead(f, k, -0.06, (S) -> {
                        int n = 7;
                        for (int i = 0; i < n; i++) {
                            double u = (double) i / (n - 1) - 0.5, x = u * 0.95, y = 0.12 - 0.22 * (1 - 4 * u * u);
                            double r = 0.07 * (1 + 0.15 * (i % 2)), rot = Math.sin(t * 1.5 + i) * 0.2;
                            c.drawPath(new P().ellipse(x + 0.06, y + 0.03, 0.05, 0.022, 0.5), fill(0xff3fae5a, 1, null));
                            for (int q = 0; q < 5; q++) {
                                double a = rot + q / 5.0 * Math.PI * 2;
                                c.drawPath(new P().ellipse(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6, r * 0.55, r * 0.33, a), fill(FLOWER_COLS[i % FLOWER_COLS.length], 1, null));
                            }
                            c.drawCircle((float) x, (float) y, (float) (r * 0.32), fill(i % 5 == 1 ? 0xffff8a3d : 0xffffd23f, 1, null));
                        }
                    });
                    break;
                case "music":
                    onHead(f, k, 0, (S) -> {
                        int[] cols = { 0xffff7eb6, 0xff7bdcff, 0xffffd23f, 0xffb58cff, 0xff3dffb4 };
                        int n = 5;
                        for (int i = 0; i < n; i++) {
                            double u = (t * 0.35 + (double) i / n) % 1;
                            double x = (i % 2 == 1 ? 1 : -1) * (0.35 + 0.12 * Math.sin(t * 2 + i)) + Math.sin(u * 6 + i) * 0.06;
                            double y = 0.25 - u * 0.75;
                            double al = Math.min(1, Math.min((1 - u) * 2.5, u * 6));
                            c.drawPath(new P().ellipse(x, y, 0.05, 0.035, -0.4), fill(cols[i], al, null));
                            c.drawPath(new P().mv(x + 0.045, y).to(x + 0.045, y - 0.16).quad(x + 0.1, y - 0.12, x + 0.1, y - 0.07), stroke(cols[i], 0.014, al, false, null));
                        }
                    });
                    break;
            }
        }

        /** drops running down from the eyes; joy = thrown out to the sides (laughing) */
        private void tears(Face f, double k, double t, boolean joy) {
            int n = 5;
            double dnx = -f.upX, dny = -f.upY, sx = Math.cos(f.angle), sy = Math.sin(f.angle);
            float[][] side = { { f.leX, f.leY, -1 }, { f.reX, f.reY, 1 } };
            for (float[] e : side) {
                double s = e[2];
                if (!joy) {
                    Paint q = stroke(0xff8cd2ff, f.eyeR * 0.5 * (0.6 + 0.6 * k), 0.5, false, null);
                    q.setStrokeCap(Paint.Cap.ROUND);
                    c.drawPath(new P().mv(e[0], e[1] + f.eyeR * 0.5).to(e[0] + dnx * f.size * 0.45, e[1] + dny * f.size * 0.45), q);
                }
                for (int i = 0; i < n; i++) {
                    double u = (t * (joy ? 1.4 : 0.9) + (double) i / n) % 1;
                    double r = f.eyeR * (0.35 + 0.35 * k) * (1 - u * 0.3);
                    double x, y;
                    if (joy) {
                        double d = u * f.size * 0.6;
                        x = e[0] + sx * s * d - f.upX * (d * d) / f.size * 1.2 + f.upX * d * 0.6;
                        y = e[1] + sy * s * d - f.upY * (d * d) / f.size * 1.2 + f.upY * d * 0.6;
                    } else {
                        double d = u * f.size * 0.75;
                        x = e[0] + dnx * d;
                        y = e[1] + f.eyeR + dny * d;
                    }
                    double al = Math.min(1, (1 - u) * 3);
                    c.drawPath(new P().mv(x - dnx * r * 1.8, y - dny * r * 1.8).circle(x, y, r), fill(0xff7fd0ff, al, null));
                    c.drawCircle((float) (x - r * 0.3), (float) (y - r * 0.3), (float) (r * 0.3), fill(0xffffffff, al, null));
                }
            }
        }
    }
}
