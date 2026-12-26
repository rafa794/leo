package app.orion.editor;

import android.graphics.PixelFormat;
import android.opengl.GLES30;
import android.opengl.GLSurfaceView;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.JSArray;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Iterator;
import java.util.concurrent.atomic.AtomicReference;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * The native picture of Retrato / Maquillaje while a slider moves (src/lib/nativeRetouch.ts, step 1): a GL view over
 * the photo on the page. It keeps the photo after the skin pass (`base`) and the look's makeup maps (`pass`, same
 * textures as makeupGL.ts); a frame (`draw`) only brings the uniforms. Drawn into a photo-size texture (the base, then the
 * makeup shader over the face region), then shown scaled where the page's canvas is, clipped to its frame.
 * Hidden = moved off screen (the GL context and the textures stay for the next drag).
 */
@CapacitorPlugin(name = "RetouchView")
public class RetouchView extends Plugin {
    private GLSurfaceView view;
    private String fs, bilFs, finFs;
    /** work for the GL thread (uploads, frames), run in order there */
    private final AtomicReference<Runnable> frame = new AtomicReference<>();
    // GL state (GL thread only)
    private int pMakeup, pCopy, pShow, pBil, pFin, fbo, fboTex, baseTex, W, H;
    // the skin / colour pass (faceRetouch.ts colourGL, run as it is): photo with mipmaps, masks, small copy, result
    private int mATex, mBTex, smallTex, fboSmall, colTex, fboCol, smallW, smallH;
    private boolean hasMasks;
    // brows (faceArt.ts browPixel): prepared covers by id {covTex, litTex, x, y, w, h}; a copy of the picture to read from
    private int pBrow, pPlain, fboTex2, fbo2;
    private final java.util.LinkedHashMap<Integer, int[]> browTex = new java.util.LinkedHashMap<>(16, 0.75f, true);
    private static final String PLAIN = "#version 300 es\nprecision highp float;\nuniform sampler2D uBase;\nout vec4 o;\nvoid main() { o = texelFetch(uBase, ivec2(gl_FragCoord.xy), 0); }";

    /** browPixel as a shader, with makeupGL's own lum / ss / setLum / pigment */
    private static String fns(String fs) {
        int a = fs.indexOf("float lum("), b = fs.indexOf("vec3 lipstick(");
        return a >= 0 && b > a ? fs.substring(a, b) : "";
    }

    /** a prepared face art stage (faceArt.ts ArtStage): textures aux1 (shade, vol, around, lit), aux2 (spec, low), one per layer */
    private static final class Art { int[] tex; int[] ch; int x, y, w, h; float skinL; }
    private final java.util.LinkedHashMap<Integer, Art> arts = new java.util.LinkedHashMap<>(16, 0.75f, true);
    private int pArt;

    /** liner / lashes (makeup.ts drawEyeVectors): {tex, x, y, w, h} by id */
    private static final class Move { int tex, X, Y, BW, BH, gw, gh; float g; }
    private final java.util.HashMap<Integer, Move[]> browMoves = new java.util.HashMap<>();
    private int pMove;
    // «Maquillar a mano» / lip pencil (makeup.ts applyMakeupSteps' end): the frame's lightness in the strokes' box blurred like
    // faceArt boxBlur (two box passes each way = a triangle of radius 2r, clamped to the box), then pigment() per pixel;
    // the eraser puts the pre-makeup picture (colTex) back under its mask
    private int pLumH, pLumV, pPaint, pErase, blurA, blurB, fboA, fboB, blurW, blurH;
    private static final String LUM = "#version 300 es\nprecision highp float;\nuniform sampler2D uPic;\nuniform ivec4 uBox;\nuniform int uR, uDir;\nout vec4 o;\n"
        + "void main() {\n"
        + "  ivec2 l = ivec2(gl_FragCoord.xy);\n"
        + "  float s = 0.0; int R = 2 * uR, n = 2 * uR + 1;\n"
        + "  for (int k = -R; k <= R; k++) {\n"
        + "    float w = float(n - abs(k));\n"
        + "    ivec2 q = uDir == 0 ? ivec2(clamp(l.x + k, 0, uBox.z - 1), l.y) : ivec2(l.x, clamp(l.y + k, 0, uBox.w - 1));\n"
        + "    float v;\n"
        + "    if (uDir == 0) { vec3 c = texelFetch(uPic, uBox.xy + q, 0).rgb; v = dot(c, vec3(0.3, 0.59, 0.11)); } else v = texelFetch(uPic, q, 0).r;\n"
        + "    s += w * v;\n"
        + "  }\n"
        + "  o = vec4(s / float(n * n), 0.0, 0.0, 1.0);\n"
        + "}";
    // Luz (portraitLightGL.ts's shader as it is, reading / writing top-down rows here): maps hair, person, soft, low, mean
    private int pLight;
    private String lightFs;
    private final int[] lightTex = new int[5];
    // liquify.ts warpPixels (the face shape changes): output pixel centre p → the picture at p + d(p), d bilinear on the
    // grid (nodes every uCell px, clamped), the picture bilinear and clamped to its edges
    private int pWarp, fieldTex, fieldW, fieldH;
    private float fieldCell;
    private boolean hasField;
    private static final String WARP = "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uD;\nuniform ivec2 uGN, uSize;\nuniform float uCell;\nout vec4 o;\n"
        + "vec2 dAt(int i, int j) { return texelFetch(uD, ivec2(i, j), 0).rg; }\n"
        + "vec4 at(int x, int y) { return texelFetch(uPic, ivec2(x, y), 0); }\n"
        + "void main() {\n"
        + "  vec2 p = gl_FragCoord.xy;\n"
        + "  float gx = clamp(p.x / uCell, 0.0, float(uGN.x - 1)), gy = clamp(p.y / uCell, 0.0, float(uGN.y - 1));\n"
        + "  int i = min(uGN.x - 2, int(floor(gx))), j = min(uGN.y - 2, int(floor(gy)));\n"
        + "  vec2 d;\n"
        + "  if (i < 0 || j < 0) d = dAt(max(0, i), max(0, j));\n"
        + "  else { float tx = gx - float(i), ty = gy - float(j); d = mix(mix(dAt(i, j), dAt(i + 1, j), tx), mix(dAt(i, j + 1), dAt(i + 1, j + 1), tx), ty); }\n"
        + "  vec2 s = clamp(p + d - 0.5, vec2(0.0), vec2(uSize - 1));\n"
        + "  int x0 = int(floor(s.x)), y0 = int(floor(s.y)), x1 = min(uSize.x - 1, x0 + 1), y1 = min(uSize.y - 1, y0 + 1);\n"
        + "  vec2 t = s - vec2(x0, y0);\n"
        + "  o = mix(mix(at(x0, y0), at(x1, y0), t.x), mix(at(x0, y1), at(x1, y1), t.x), t.y);\n"
        + "}";
    // faceArt.ts moveBrow: the box's pixels resampled through a displacement grid (one value every g px, bilinear)
    private static final String MOVE = "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uD;\nuniform ivec4 uM;\nuniform ivec2 uGN;\nuniform float uG;\nout vec4 o;\n"
        + "vec2 dAt(int i, int j) { return texelFetch(uD, ivec2(i, j), 0).rg; }\n"
        + "vec3 at(int x, int y) { return texelFetch(uPic, ivec2(uM.x + x, uM.y + y), 0).rgb; }\n"
        + "void main() {\n"
        + "  ivec2 q = ivec2(gl_FragCoord.xy), l = q - uM.xy;\n"
        + "  vec4 px = texelFetch(uPic, q, 0);\n"
        + "  float gy = float(l.y) / uG, gx = float(l.x) / uG;\n"
        + "  int j0 = min(uGN.y - 2, int(floor(gy))), i0 = min(uGN.x - 2, int(floor(gx)));\n"
        + "  float ty = uGN.y > 1 ? gy - float(j0) : 0.0, tx = uGN.x > 1 ? gx - float(i0) : 0.0;\n"
        + "  vec2 d = mix(mix(dAt(i0, j0), dAt(i0 + 1, j0), tx), mix(dAt(i0, j0 + 1), dAt(i0 + 1, j0 + 1), tx), ty);\n"
        + "  if (abs(d.x) + abs(d.y) < 0.02) { o = px; return; }\n"
        + "  vec2 s = vec2(l) + d;\n"
        + "  int ix = clamp(int(floor(s.x)), 0, uM.z - 2), iy = clamp(int(floor(s.y)), 0, uM.w - 2);\n"
        + "  float fx = clamp(s.x - float(ix), 0.0, 1.0), fy = clamp(s.y - float(iy), 0.0, 1.0);\n"
        + "  vec3 c = mix(mix(at(ix, iy), at(ix + 1, iy), fx), mix(at(ix, iy + 1), at(ix + 1, iy + 1), fx), fy);\n"
        + "  o = vec4(c, px.a);\n"
        + "}";
    private final java.util.LinkedHashMap<Integer, int[]> eyeTex = new java.util.LinkedHashMap<>(16, 0.75f, true);
    private int pEye;
    // kind 0 liner: each shape's coverage (one per channel) laid over in its colour at strength uAmt·uK; kind 1 lashes: the
    // picture × the white-and-hairs layer at strength uAmt (its logarithms × uAmt)
    // kind 5 (makeup.ts lipstickLayer): the drawn lips as lipstick over their own relief, finish uK.y (0 satin, 1 matte, 2 gloss),
    // the relief = lightness / its mean within uK.x px
    private static String eyeShader(String fs) {
        return EYE_HEAD + fns(fs)
        + "vec3 lipK(vec3 col, float shade, vec3 C, float amt, int fin) {\n"
        + "  vec3 orig = col; float dark = 1.0 - ss(0.04, 0.2, lum(C));\n"
        + "  float s = clamp(1.0 + (shade - 1.0) * (1.0 - 0.7 * dark), 0.35, 1.9);\n"
        + "  col = pigment(col, s, C, amt * (0.94 + 0.05 * dark), fin == 1 ? 0.55 : fin == 2 ? 0.95 : 0.8);\n"
        + "  if (fin == 0) col += (orig - col) * (0.4 * ss(1.12, 1.6, s) * amt);\n"
        + "  else if (fin == 2) col += (1.0 - col) * (0.75 * ss(1.04, 1.4, s) * amt);\n"
        + "  else { float l = lum(col), k = 0.5 * ss(1.1, 1.5, s) * amt; col += (l * 0.97 - col) * k * 0.3; }\n"
        + "  return col;\n}\n" + EYE_MAIN;
    }
    private static final String EYE_HEAD = "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uT;\nuniform ivec2 uBox;\nuniform int uKind;\nuniform float uAmt;\nuniform vec3 uC;\nuniform vec4 uK;\nout vec4 o;\n";
    private static final String EYE_MAIN = ""
        + "void main() {\n"
        + "  ivec2 q = ivec2(gl_FragCoord.xy);\n"
        + "  vec4 px = texelFetch(uPic, q, 0), t = texelFetch(uT, q - uBox, 0);\n"
        + "  vec3 col = px.rgb;\n"
        + "  if (uKind == 1) col *= exp(t.rgb * uAmt);\n"
        + "  else if (uKind == 2) col = mix(col, t.rgb, clamp(uAmt * t.a, 0.0, 1.0));\n"
        + "  else if (uKind == 5) { float a = clamp(uAmt * t.a, 0.0, 1.0); if (a > 0.004) {\n"
        + "    ivec2 hi = textureSize(uPic, 0) - 1; float lo = lum(col), n = 1.0;\n"
        + "    for (int i = 0; i < 12; i++) { float an = float(i) * 0.5236; for (int j = 1; j <= 2; j++) {\n"
        + "      ivec2 qq = clamp(q + ivec2(vec2(cos(an), sin(an)) * uK.x * float(j) * 0.5), ivec2(0), hi); lo += lum(texelFetch(uPic, qq, 0).rgb); n += 1.0; } }\n"
        + "    col = lipK(col, lum(col) / max(0.03, lo / n), t.rgb, a, int(uK.y + 0.5)); } }\n"
        + "  else { col = mix(col, uC, clamp(uAmt * uK.x * t.r, 0.0, 1.0)); col = mix(col, uC, clamp(uAmt * uK.y * t.g, 0.0, 1.0));\n"
        + "    col = mix(col, uC, clamp(uAmt * uK.z * t.b, 0.0, 1.0)); col = mix(col, uC, clamp(uAmt * uK.w * t.a, 0.0, 1.0)); }\n"
        + "  o = vec4(clamp(col, 0.0, 1.0), px.a);\n"
        + "}";

    /** faceArt.ts productPixel as a shader, one layer per pass (channel uCh, strength scale uScale as mixStage) */
    private static String artShader(String fs) {
        return "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uA1, uA2, uL;\nuniform ivec2 uBox;\nuniform int uCh;\nuniform float uScale, uSkinL;\nuniform vec3 uLight;\nout vec4 o;\n" + fns(fs)
            + "vec3 found(vec3 col, vec3 low, vec3 F, float skinL, float amt, float shape) {\n"
            + "  if (amt <= 0.0) return col;\n"
            + "  float r0 = lum(F) / max(0.05, skinL) - 1.0;\n"
            + "  float k = 1.0 + sign(r0) * max(0.0, abs(r0) - 0.12) * 0.75;\n"
            + "  float tl = clamp((shape + (lum(low) - shape) * 0.3) * k, 0.0, 1.0);\n"
            + "  vec3 t = setLum(F, tl);\n"
            + "  float ratio = min(1.2, tl / max(0.05, lum(low)));\n"
            + "  vec3 det = clamp((col - low) * 0.8 * ratio, -0.07, 0.05);\n"
            + "  return col + (t + det - col) * amt * 0.9;\n"
            + "}\n"
            + "void main() {\n"
            + "  ivec2 q = ivec2(gl_FragCoord.xy), b = q - uBox;\n"
            + "  vec4 px = texelFetch(uPic, q, 0), L = texelFetch(uL, b, 0);\n"
            + "  float a = uScale == 1.0 ? L.a : 1.0 - pow(1.0 - min(0.996, L.a), uScale);\n"
            + "  if (a < 0.004) { o = px; return; }\n"
            + "  vec4 a1 = texelFetch(uA1, b, 0), a2 = texelFetch(uA2, b, 0);\n"
            + "  float shade = a1.x, vol = a1.y, around = a1.z, lit = a1.w, spec = a2.x; vec3 low = a2.yzw;\n"
            + "  float own = (uCh == 0 || uCh == 3 || uCh == 6) ? 1.0 : pow(lit, 0.6);\n"
            + "  vec3 C = clamp(L.rgb * uLight * own, 0.0, 1.0), col = px.rgb;\n"
            + "  if (uCh == 0) { col = found(col, low, C, uSkinL, min(1.0, a * 1.1), around * vol * pow(lit, 0.7)); col += (1.0 - col) * spec * a * 0.06; }\n"
            + "  else if (uCh == 1) { float l = lum(col); float k = clamp(0.55 + 0.4 * (lum(C) / max(0.05, uSkinL)), 0.55, 0.93); vec3 t = setLum(col + (C - col) * 0.55, l * k); col += (t - col) * min(1.0, a * (0.8 + 0.4 * (1.0 - ss(0.85, 1.15, vol)))); }\n"
            + "  else if (uCh == 2) { float l = lum(col); vec3 t = setLum(col + (C - col) * 0.75, l * 0.97); col += (t - col) * min(1.0, a * 1.15); }\n"
            + "  else if (uCh == 3) { float sheen = max(ss(0.98, 1.2, shade) * (0.6 + 0.4 * ss(0.98, 1.12, vol)), spec); col += (1.0 - col) * C * a * (0.3 + 0.35 * lit + 0.5 * spec); col += (C - col) * a * 0.3 * sheen; }\n"
            + "  else if (uCh == 4) col = pigment(col, shade, C, min(1.0, a * 0.95), 0.8);\n"
            + "  else if (uCh == 5) { float k = clamp(1.0 + (shade - 1.0) * 0.5, 0.75, 1.25); col += (clamp(C * k, 0.0, 1.0) - col) * min(1.0, a); }\n"
            + "  else if (uCh == 6) col += (C - col) * a;\n"
            + "  else { float hair = 1.0 - ss(0.62, 0.9, lum(col) / max(0.05, around)); col = pigment(col, shade, C, min(1.0, a * 0.9) * (1.0 - hair * 0.6), 0.45);\n"
            + "    if (hair > 0.01) { vec3 t = setLum(C, clamp(lum(C) * (0.55 + 0.45 * min(1.6, shade)), 0.0, 1.0)); col += (t - col) * min(1.0, a * 1.3) * hair; } }\n"
            + "  o = vec4(clamp(col, 0.0, 1.0), px.a);\n"
            + "}";
    }

    private static String browShader(String fs) {
        String fns = fns(fs);
        return "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uCov, uLit;\nuniform ivec2 uBox;\nuniform float uAmt;\nuniform vec3 uC;\nout vec4 o;\n" + fns
            + "void main() {\n"
            + "  ivec2 q = ivec2(gl_FragCoord.xy);\n"
            + "  vec4 px = texelFetch(uPic, q, 0), cv = texelFetch(uCov, q - uBox, 0);\n"
            + "  float a = 1.0 - (1.0 - min(1.0, cv.x * uAmt)) * exp(-cv.y * uAmt);\n"
            + "  if (a < 0.004) { o = px; return; }\n"
            + "  vec3 C = clamp(uC * texelFetch(uLit, q - uBox, 0).r, 0.0, 1.0), col = px.rgb;\n"
            + "  float hair = 1.0 - ss(0.62, 0.9, lum(col) / max(0.05, cv.w));\n"
            + "  col = pigment(col, cv.z, C, min(1.0, a * 0.9) * (1.0 - hair * 0.6), 0.45);\n"
            + "  if (hair > 0.01) { vec3 t = setLum(C, clamp(lum(C) * (0.55 + 0.45 * min(1.6, cv.z)), 0.0, 1.0)); col += (t - col) * min(1.0, a * 1.3) * hair; }\n"
            + "  o = vec4(clamp(col, 0.0, 1.0), px.a);\n"
            + "}";
    }
    /** each face's makeup pass textures (units 1-5, 7), by face index */
    private final java.util.HashMap<Integer, int[]> passTex = new java.util.HashMap<>();
    // where the picture is, in px of the view (set on the UI thread, read on the GL thread)
    private volatile int vx, vy, vw, vh, viewH;

    private static ByteBuffer buf(String b64) {
        byte[] b;
        if (b64 != null && b64.startsWith("#")) {
            // "#<id>": the bytes came as a binary message (nativeRetouch.ts wire → PhotoSave.takeBytes), no base64
            try {
                return PhotoSave.takeBytes(Integer.parseInt(b64.substring(1)));
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        }
        if (b64 != null && b64.startsWith("z:")) {
            // deflated by the page (zlib, nativeRetouch.ts pack): masks are mostly empty, 10–50× less over the bridge
            byte[] z = Base64.decode(b64.substring(2), Base64.DEFAULT);
            try (java.util.zip.InflaterInputStream in = new java.util.zip.InflaterInputStream(new java.io.ByteArrayInputStream(z), new java.util.zip.Inflater(), 1 << 16);
                 java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream(z.length * 8)) {
                byte[] chunk = new byte[1 << 16];
                for (int n; (n = in.read(chunk)) > 0; ) out.write(chunk, 0, n);
                b = out.toByteArray();
            } catch (java.io.IOException e) {
                throw new RuntimeException(e);
            }
        } else b = Base64.decode(b64, Base64.DEFAULT);
        ByteBuffer bb = ByteBuffer.allocateDirect(b.length).order(ByteOrder.nativeOrder());
        bb.put(b).position(0);
        return bb;
    }

    private static int shader(int type, String code) {
        int s = GLES30.glCreateShader(type);
        GLES30.glShaderSource(s, code);
        GLES30.glCompileShader(s);
        int[] ok = new int[1];
        GLES30.glGetShaderiv(s, GLES30.GL_COMPILE_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException(GLES30.glGetShaderInfoLog(s));
        return s;
    }

    private static final String VS = "#version 300 es\nin vec2 p;\nout vec2 uv;\nvoid main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }";
    // the colour pass's result is upright (GL rows bottom-up = image bottom first): flipped into the top-down photo texture, straight alpha
    private static final String COPY = "#version 300 es\nprecision highp float;\nuniform sampler2D uBase;\nuniform int uH;\nout vec4 o;\nvoid main() { ivec2 q = ivec2(gl_FragCoord.xy); vec4 c = texelFetch(uBase, ivec2(q.x, uH - 1 - q.y), 0); o = vec4(c.a > 0.0 ? c.rgb / c.a : vec3(0.0), c.a); }";
    // photo rows are top-down in the texture: flipped for the screen; premultiplied for the window compositor
    private static final String SHOW = "#version 300 es\nprecision highp float;\nin vec2 uv;\nuniform sampler2D uPic;\nout vec4 o;\nvoid main() { vec4 c = texture(uPic, vec2(uv.x, 1.0 - uv.y)); o = vec4(c.rgb * c.a, c.a); }";
    private static final String PLAIN_VS = "#version 300 es\nin vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }";

    /** makeupGL's shader reading its picture from the native colour pass (whole photo, upright, premultiplied) instead of a region upload */
    private static String makeupFrom(String fs) {
        String fn = "uniform ivec2 uImgI;\nuniform int uPicH;\nvec4 upx(ivec2 q) { vec4 c = texelFetch(uPix, ivec2(q.x + uImgI.x, uPicH - 1 - (q.y + uImgI.y)), 0); return vec4(c.a > 0.0 ? c.rgb / c.a : vec3(0.0), c.a); }\n";
        return fs.replace("texelFetch(uPix, q, 0)", "upx(q)").replaceFirst("out vec4 o;\n", "out vec4 o;\n" + fn);
    }

    private static int program(String vs, String fs) {
        int p = GLES30.glCreateProgram();
        GLES30.glAttachShader(p, shader(GLES30.GL_VERTEX_SHADER, vs));
        GLES30.glAttachShader(p, shader(GLES30.GL_FRAGMENT_SHADER, fs));
        GLES30.glBindAttribLocation(p, 0, "p");
        GLES30.glLinkProgram(p);
        int[] ok = new int[1];
        GLES30.glGetProgramiv(p, GLES30.GL_LINK_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException(GLES30.glGetProgramInfoLog(p));
        return p;
    }

    private static void upload(int t, int unit, int w, int h, int ifmt, int fmt, int type, ByteBuffer px, boolean linear) {
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + unit);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, t);
        int f = linear ? GLES30.GL_LINEAR : GLES30.GL_NEAREST;
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, f);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, f);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE);
        GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1);
        GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, px);
    }

    private void setupGL() {
        pMakeup = program(PLAIN_VS, makeupFrom(fs));
        pBil = program(PLAIN_VS, bilFs);
        pFin = program(PLAIN_VS, finFs);
        pCopy = program(VS, COPY);
        pShow = program(VS, SHOW);
        pBrow = program(PLAIN_VS, browShader(fs));
        pArt = program(PLAIN_VS, artShader(fs));
        pEye = program(PLAIN_VS, eyeShader(fs));
        pMove = program(PLAIN_VS, MOVE);
        pLumH = program(PLAIN_VS, LUM);
        pLumV = pLumH;
        pPaint = program(PLAIN_VS, "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uT, uLr;\nuniform ivec4 uBox;\nuniform float uAmt;\nuniform vec3 uC;\nout vec4 o;\n" + fns(fs)
            + "void main() {\n  ivec2 q = ivec2(gl_FragCoord.xy), l = q - uBox.xy;\n  vec4 px = texelFetch(uPic, q, 0), t = texelFetch(uT, l, 0);\n"
            + "  float a = t.a * uAmt;\n  if (a < 0.004) { o = px; return; }\n"
            + "  vec3 C = clamp(t.rgb * uC, 0.0, 1.0), col = px.rgb;\n  float lr = texelFetch(uLr, l, 0).r;\n"
            + "  col = pigment(col, lum(col) / max(0.03, lr), C, a, 0.7);\n  o = vec4(clamp(col, 0.0, 1.0), px.a);\n}");
        pErase = program(PLAIN_VS, "#version 300 es\nprecision highp float;\nuniform sampler2D uPic, uT, uCol;\nuniform ivec4 uBox;\nuniform int uH;\nuniform float uAmt;\nout vec4 o;\n"
            + "void main() {\n  ivec2 q = ivec2(gl_FragCoord.xy);\n  vec4 px = texelFetch(uPic, q, 0);\n  float a = min(1.0, texelFetch(uT, q - uBox.xy, 0).a * uAmt);\n"
            + "  vec4 b = texelFetch(uCol, ivec2(q.x, uH - 1 - q.y), 0);\n  vec3 before = b.a > 0.0 ? b.rgb / b.a : vec3(0.0);\n"
            + "  o = vec4(px.rgb + (before - px.rgb) * a, px.a);\n}");
        int[] bt = new int[2], bf = new int[2];
        GLES30.glGenTextures(2, bt, 0);
        GLES30.glGenFramebuffers(2, bf, 0);
        blurA = bt[0];
        blurB = bt[1];
        fboA = bf[0];
        fboB = bf[1];
        blurW = blurH = 0;
        pWarp = program(PLAIN_VS, WARP);
        pLight = lightFs == null ? 0 : program(PLAIN_VS, lightFs.replace("int(size.y) - 1 - int(gl_FragCoord.y)", "int(gl_FragCoord.y)"));
        GLES30.glGenTextures(5, lightTex, 0);
        for (int k = 0; k < 5; k++) upload(lightTex[k], 6, 1, 1, GLES30.GL_R8, GLES30.GL_RED, GLES30.GL_UNSIGNED_BYTE, ByteBuffer.allocateDirect(1), false);
        int[] ft = new int[1];
        GLES30.glGenTextures(1, ft, 0);
        fieldTex = ft[0];
        hasField = false;
        browMoves.clear();
        eyeTex.clear();
        arts.clear();
        pPlain = program(PLAIN_VS, PLAIN);
        pPack = program(PLAIN_VS, PACK);
        int[] fp = new int[1];
        GLES30.glGenFramebuffers(1, fp, 0);
        fboPack = fp[0];
        mapTex.clear(); // (a new GL context: the page sends the maps again, see nativeRetouch.ts)
        int[] t2 = new int[1], f2 = new int[1];
        GLES30.glGenTextures(1, t2, 0);
        GLES30.glGenFramebuffers(1, f2, 0);
        fboTex2 = t2[0];
        fbo2 = f2[0];
        browTex.clear();
        ByteBuffer quad = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder());
        quad.asFloatBuffer().put(new float[]{-1, -1, 1, -1, -1, 1, 1, 1});
        int[] b = new int[1];
        GLES30.glGenBuffers(1, b, 0);
        GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, b[0]);
        GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, 32, quad, GLES30.GL_STATIC_DRAW);
        GLES30.glEnableVertexAttribArray(0);
        GLES30.glVertexAttribPointer(0, 2, GLES30.GL_FLOAT, false, 0, 0);
        passTex.clear(); // (each face's set is made when its pass first comes)
        int[] t = new int[6];
        GLES30.glGenTextures(6, t, 0);
        baseTex = t[0];
        fboTex = t[1];
        mATex = t[2];
        mBTex = t[3];
        smallTex = t[4];
        colTex = t[5];
        int[] f = new int[3];
        GLES30.glGenFramebuffers(3, f, 0);
        fbo = f[0];
        fboSmall = f[1];
        fboCol = f[2];
        smallW = smallH = 0;
        hasMasks = false;
        GLES30.glUseProgram(pMakeup);
        String[] names = {"uPix", "uLow", "uM1", "uM2", "uM3", "uHash"};
        for (int i = 0; i < names.length; i++) GLES30.glUniform1i(GLES30.glGetUniformLocation(pMakeup, names[i]), i);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(pMakeup, "uLash"), 7);
        passTex.clear();
        W = H = 0;
    }

    private static void attach(int fb, int t) {
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fb);
        GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, t, 0);
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
    }

    /** the photo (premultiplied, top-down) with its mipmaps: the colour pass's `src` */
    private void setBase(int w, int h, ByteBuffer px) {
        upload(baseTex, 6, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, px, true);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR_MIPMAP_LINEAR);
        GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D);
        if (w != W || h != H) {
            upload(fboTex, 6, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null, true);
            attach(fbo, fboTex);
            upload(colTex, 6, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null, false);
            attach(fboCol, colTex);
            upload(fboTex2, 6, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null, false);
            attach(fbo2, fboTex2);
            W = w;
            H = h;
        }
        passTex.clear();
    }

    private void setMasks(int w, int h, ByteBuffer a, ByteBuffer b) {
        upload(mATex, 6, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, a, true);
        upload(mBTex, 6, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, b, true);
        hasMasks = true;
    }

    private static void floats(int p, JSONObject fl) throws Exception {
        for (Iterator<String> it = fl.keys(); it.hasNext(); ) {
            String n = it.next();
            JSONArray a = fl.getJSONArray(n);
            int l = GLES30.glGetUniformLocation(p, n);
            if (a.length() == 1) GLES30.glUniform1f(l, (float) a.getDouble(0));
            else if (a.length() == 2) GLES30.glUniform2f(l, (float) a.getDouble(0), (float) a.getDouble(1));
            else if (a.length() == 3) GLES30.glUniform3f(l, (float) a.getDouble(0), (float) a.getDouble(1), (float) a.getDouble(2));
            else GLES30.glUniform4f(l, (float) a.getDouble(0), (float) a.getDouble(1), (float) a.getDouble(2), (float) a.getDouble(3));
        }
    }

    /** faceRetouch.ts colourGL: the bilateral pass on a small copy, then the full-size pass into colTex (upright, premultiplied) */
    private void colourPass(JSONObject uni, int sw, int sh) throws Exception {
        if (sw != smallW || sh != smallH) {
            upload(smallTex, 6, sw, sh, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null, true);
            attach(fboSmall, smallTex);
            smallW = sw;
            smallH = sh;
        }
        int[][] units = {{0, baseTex}, {1, mATex}, {2, mBTex}};
        for (int[] u : units) {
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + u[0]);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, u[1]);
        }
        GLES30.glActiveTexture(GLES30.GL_TEXTURE3);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, 0);
        for (int pass = 0; pass < 2; pass++) {
            int p = pass == 0 ? pBil : pFin, ow = pass == 0 ? sw : W, oh = pass == 0 ? sh : H;
            if (pass == 1) {
                GLES30.glActiveTexture(GLES30.GL_TEXTURE3);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, smallTex);
            }
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, pass == 0 ? fboSmall : fboCol);
            GLES30.glUseProgram(p);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "src"), 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "mA"), 1);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "mB"), 2);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "base"), 3);
            GLES30.glUniform2f(GLES30.glGetUniformLocation(p, "outS"), ow, oh);
            floats(p, uni);
            GLES30.glViewport(0, 0, ow, oh);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        }
    }

    // ---- the makeup maps by id (22 Dec): each a one-channel texture made once; a look's pass only names them ----
    private final java.util.HashMap<Integer, Integer> mapTex = new java.util.HashMap<>();
    private int pPack, fboPack;
    private static final String PACK = "#version 300 es\nprecision highp float;\nuniform sampler2D uA, uB, uC, uD;\nuniform vec4 uOn;\nout vec4 o;\n"
        + "void main() { ivec2 q = ivec2(gl_FragCoord.xy);\n"
        + "  o = vec4(uOn.x > 0.5 ? texelFetch(uA, q, 0).r : 0.0, uOn.y > 0.5 ? texelFetch(uB, q, 0).r : 0.0, uOn.z > 0.5 ? texelFetch(uC, q, 0).r : 0.0, uOn.w > 0.5 ? texelFetch(uD, q, 0).r : 0.0); }";

    /** up to 4 cached maps (0 = none: zeros) into the channels of `target` (mw × mh, already sized) */
    private void packMaps(int target, int mw, int mh, int[] ids) {
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fboPack);
        GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, target, 0);
        GLES30.glViewport(0, 0, mw, mh);
        GLES30.glUseProgram(pPack);
        float[] on = new float[4];
        String[] names = { "uA", "uB", "uC", "uD" };
        for (int c = 0; c < 4; c++) {
            Integer t = ids[c] == 0 ? null : mapTex.get(ids[c]);
            on[c] = t == null ? 0 : 1;
            GLES30.glActiveTexture(GLES30.GL_TEXTURE8 + c);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, t == null ? 0 : t);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pPack, names[c]), 8 + c);
        }
        GLES30.glUniform4f(GLES30.glGetUniformLocation(pPack, "uOn"), on[0], on[1], on[2], on[3]);
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
    }

    private Boolean floatTargets;

    /** {id, w, h, f (1 = float, else bytes 0…255 = 0…1), data}: one makeup map, kept here by id until close */
    @PluginMethod
    public void map(PluginCall call) {
        JSObject d = call.getData();
        ByteBuffer data;
        try {
            data = bytesOf(call, "data"); // (binary message or base64, taken before the GL thread)
        } catch (Exception e) {
            call.reject(String.valueOf(e));
            return;
        }
        onGL(call, () -> {
            if (floatTargets == null) {
                String ex = GLES30.glGetString(GLES30.GL_EXTENSIONS);
                floatTargets = ex != null && ex.contains("GL_EXT_color_buffer_float");
            }
            if (!floatTargets) throw new Exception("nofloat");
            int id = d.getInt("id"), w = d.getInt("w"), h = d.getInt("h");
            boolean fl = d.optInt("f", 0) == 1;
            Integer t = mapTex.get(id);
            if (t == null) {
                int[] g = new int[1];
                GLES30.glGenTextures(1, g, 0);
                t = g[0];
                mapTex.put(id, t);
            }
            upload(t, 8, w, h, fl ? GLES30.GL_R32F : GLES30.GL_R8, GLES30.GL_RED, fl ? GLES30.GL_FLOAT : GLES30.GL_UNSIGNED_BYTE, data, false);
            return false;
        });
    }

    private void setPass(JSObject d) throws Exception {
        int mw = d.getInt("mw"), mh = d.getInt("mh"), idx = d.optInt("idx", 0);
        int[] tex = passTex.get(idx);
        if (tex == null) {
            tex = new int[8];
            GLES30.glGenTextures(8, tex, 0);
            passTex.put(idx, tex);
        }
        // the maps by id (cached here, see map()): the 4 textures the makeup shader reads are put together on the GPU,
        // nothing but 14 numbers crossed the bridge for them
        JSONArray ids = d.optJSONArray("ids");
        if (ids != null && ids.length() == 14) {
            int[] f = { GLES30.GL_RGBA32F, GLES30.GL_RGBA32F, GLES30.GL_RGBA32F, GLES30.GL_RG32F };
            int[] fm = { GLES30.GL_RGBA, GLES30.GL_RGBA, GLES30.GL_RGBA, GLES30.GL_RG };
            for (int k = 0; k < 4; k++) {
                upload(tex[k + 1], k + 1, mw, mh, f[k], fm[k], GLES30.GL_FLOAT, null, false);
                int n = k < 3 ? 4 : 2;
                int[] in = new int[4];
                for (int c = 0; c < n; c++) in[c] = ids.getInt(k * 4 + c);
                packMaps(tex[k + 1], mw, mh, in);
            }
        } else {
        // "=" = the same as last time for this face (the page only sends what changed: a new look mostly changes colours)
        String t1 = d.getString("t1"), t2 = d.getString("t2"), t3 = d.getString("t3"), t4 = d.getString("t4");
        if (!"=".equals(t1)) upload(tex[1], 1, mw, mh, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, buf(t1), false);
        // t2 / t3 (the region maps, 0…1) may come as bytes ("u8"): 4× less to carry; the shader reads them 0…1 either way
        boolean u2 = "u8".equals(d.optString("q2", "")), u3 = "u8".equals(d.optString("q3", ""));
        if (!"=".equals(t2)) upload(tex[2], 2, mw, mh, u2 ? GLES30.GL_RGBA8 : GLES30.GL_RGBA32F, GLES30.GL_RGBA, u2 ? GLES30.GL_UNSIGNED_BYTE : GLES30.GL_FLOAT, buf(t2), false);
        if (!"=".equals(t3)) upload(tex[3], 3, mw, mh, u3 ? GLES30.GL_RGBA8 : GLES30.GL_RGBA32F, GLES30.GL_RGBA, u3 ? GLES30.GL_UNSIGNED_BYTE : GLES30.GL_FLOAT, buf(t3), false);
        if (!"=".equals(t4)) upload(tex[4], 4, mw, mh, GLES30.GL_RG32F, GLES30.GL_RG, GLES30.GL_FLOAT, buf(t4), false);
        }
        String hs = d.getString("hash");
        if (!"=".equals(hs)) upload(tex[5], 5, d.getInt("hw"), d.getInt("hh"), GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, buf(hs), false);
        String lash = d.getString("lash");
        if ("=".equals(lash)) return;
        if (lash != null && !lash.isEmpty()) upload(tex[7], 7, d.getInt("lw"), d.getInt("lh"), GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, buf(lash), false);
        else upload(tex[7], 7, 1, 1, GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, ByteBuffer.allocateDirect(4).order(ByteOrder.nativeOrder()), false);
    }

    private void uniforms(JSONObject ints, JSONObject floats, int imgX, int imgY) throws Exception {
        int p = pMakeup;
        for (Iterator<String> it = ints.keys(); it.hasNext(); ) {
            String n = it.next();
            JSONArray a = ints.getJSONArray(n);
            int l = GLES30.glGetUniformLocation(p, n);
            // into the photo-size texture: gl_FragCoord is in photo pixels, the region's textures start at its corner
            if (n.equals("uOff")) GLES30.glUniform2i(l, -imgX, -imgY);
            else if (a.length() == 1) GLES30.glUniform1i(l, a.getInt(0));
            else if (a.length() == 2) GLES30.glUniform2i(l, a.getInt(0), a.getInt(1));
            else GLES30.glUniform4i(l, a.getInt(0), a.getInt(1), a.getInt(2), a.getInt(3));
        }
        for (Iterator<String> it = floats.keys(); it.hasNext(); ) {
            String n = it.next();
            JSONArray a = floats.getJSONArray(n);
            int l = GLES30.glGetUniformLocation(p, n);
            if (a.length() == 1) GLES30.glUniform1f(l, (float) a.getDouble(0));
            else if (a.length() == 2) GLES30.glUniform2f(l, (float) a.getDouble(0), (float) a.getDouble(1));
            else if (a.length() == 3) GLES30.glUniform3f(l, (float) a.getDouble(0), (float) a.getDouble(1), (float) a.getDouble(2));
            else GLES30.glUniform4f(l, (float) a.getDouble(0), (float) a.getDouble(1), (float) a.getDouble(2), (float) a.getDouble(3));
        }
    }

    private void render(JSObject d) throws Exception {
        render(d, true);
    }

    /** the whole picture into fboTex; `toScreen`: then shown in the view (false: look tiles, see tiles()) */
    private void render(JSObject d, boolean toScreen) throws Exception {
        if (W == 0 || !hasMasks) return;
        colourPass(d.getJSONObject("colour"), d.getInt("sw"), d.getInt("sh"));
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
        GLES30.glViewport(0, 0, W, H);
        GLES30.glUseProgram(pCopy);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE6);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, colTex);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(pCopy, "uBase"), 6);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(pCopy, "uH"), H);
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        JSONArray ps = d.optJSONArray("passes");
        for (int pi = 0; ps != null && pi < ps.length(); pi++) {
            JSONObject pp = ps.getJSONObject(pi);
            int[] tex = passTex.get(pp.getInt("idx"));
            JSONArray rect = pp.getJSONArray("rect"), img = pp.getJSONArray("img");
            int x0 = rect.getInt(0), y0 = rect.getInt(1), x1 = rect.getInt(2), y1 = rect.getInt(3), ix = img.getInt(0), iy = img.getInt(1);
            if (tex != null && x1 > x0 && y1 > y0) {
                GLES30.glUseProgram(pMakeup);
                for (int i : new int[]{0, 1, 2, 3, 4, 5, 7}) {
                    GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + i);
                    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, i == 0 ? colTex : tex[i]);
                }
                uniforms(pp.getJSONObject("ints"), pp.getJSONObject("floats"), ix, iy);
                GLES30.glUniform2i(GLES30.glGetUniformLocation(pMakeup, "uImgI"), ix, iy);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pMakeup, "uPicH"), H);
                GLES30.glViewport(ix + x0, iy + y0, x1 - x0, y1 - y0);
                GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
            }
        }
        JSONArray bl = d.optJSONArray("brows");
        for (int i = 0; bl != null && i < bl.length(); i++) {
            JSONObject b = bl.getJSONObject(i);
            int[] t = browTex.get(b.getInt("id"));
            if (t == null) continue;
            Move[] mv = browMoves.get(b.getInt("id"));
            for (int m = 0; mv != null && m < mv.length; m++) {
                Move M = mv[m];
                snapshot();
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
                GLES30.glUseProgram(pMove);
                GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex2);
                GLES30.glActiveTexture(GLES30.GL_TEXTURE1);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, M.tex);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pMove, "uPic"), 0);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pMove, "uD"), 1);
                GLES30.glUniform4i(GLES30.glGetUniformLocation(pMove, "uM"), M.X, M.Y, M.BW, M.BH);
                GLES30.glUniform2i(GLES30.glGetUniformLocation(pMove, "uGN"), M.gw, M.gh);
                GLES30.glUniform1f(GLES30.glGetUniformLocation(pMove, "uG"), M.g);
                GLES30.glViewport(M.X, M.Y, M.BW, M.BH);
                GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
            }
            // read from a copy of the picture as it is now, write the brow box back
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo2);
            GLES30.glViewport(0, 0, W, H);
            GLES30.glUseProgram(pPlain);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pPlain, "uBase"), 0);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
            GLES30.glUseProgram(pBrow);
            int[][] units = {{0, fboTex2}, {1, t[0]}, {2, t[1]}};
            for (int[] u : units) {
                GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + u[0]);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, u[1]);
            }
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pBrow, "uPic"), 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pBrow, "uCov"), 1);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pBrow, "uLit"), 2);
            GLES30.glUniform2i(GLES30.glGetUniformLocation(pBrow, "uBox"), t[2], t[3]);
            GLES30.glUniform1f(GLES30.glGetUniformLocation(pBrow, "uAmt"), (float) b.getDouble("amt"));
            JSONArray C = b.getJSONArray("C");
            GLES30.glUniform3f(GLES30.glGetUniformLocation(pBrow, "uC"), (float) C.getDouble(0), (float) C.getDouble(1), (float) C.getDouble(2));
            GLES30.glViewport(t[2], t[3], t[4], t[5]);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        }
        JSONArray al = d.optJSONArray("arts"), lt = d.optJSONArray("light");
        for (int i = 0; al != null && i < al.length(); i++) {
            JSONObject a = al.getJSONObject(i);
            Art s = arts.get(a.getInt("id"));
            if (s == null) continue;
            for (int k = 0; k < s.ch.length; k++) {
                snapshot();
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
                GLES30.glUseProgram(pArt);
                int[][] units = {{0, fboTex2}, {1, s.tex[0]}, {2, s.tex[1]}, {3, s.tex[2 + k]}};
                for (int[] u : units) {
                    GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + u[0]);
                    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, u[1]);
                }
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pArt, "uPic"), 0);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pArt, "uA1"), 1);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pArt, "uA2"), 2);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pArt, "uL"), 3);
                GLES30.glUniform2i(GLES30.glGetUniformLocation(pArt, "uBox"), s.x, s.y);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pArt, "uCh"), s.ch[k]);
                GLES30.glUniform1f(GLES30.glGetUniformLocation(pArt, "uScale"), (float) a.getDouble("scale"));
                GLES30.glUniform1f(GLES30.glGetUniformLocation(pArt, "uSkinL"), s.skinL);
                GLES30.glUniform3f(GLES30.glGetUniformLocation(pArt, "uLight"), lt == null ? 1f : (float) lt.getDouble(0), lt == null ? 1f : (float) lt.getDouble(1), lt == null ? 1f : (float) lt.getDouble(2));
                GLES30.glViewport(s.x, s.y, s.w, s.h);
                GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
            }
        }
        JSONArray el = d.optJSONArray("eyes");
        for (int i = 0; el != null && i < el.length(); i++) {
            JSONObject e = el.getJSONObject(i);
            int[] t = eyeTex.get(e.getInt("id"));
            if (t == null) continue;
            int kind = e.getInt("kind");
            if (kind == 3 || kind == 4) {
                paintPass(kind, t, (float) e.getDouble("amt"), e.getJSONArray("C"), e.getJSONArray("ks"));
                continue;
            }
            snapshot();
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
            GLES30.glUseProgram(pEye);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex2);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE1);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, t[0]);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pEye, "uPic"), 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pEye, "uT"), 1);
            GLES30.glUniform2i(GLES30.glGetUniformLocation(pEye, "uBox"), t[1], t[2]);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pEye, "uKind"), e.getInt("kind"));
            GLES30.glUniform1f(GLES30.glGetUniformLocation(pEye, "uAmt"), (float) e.getDouble("amt"));
            JSONArray C = e.getJSONArray("C"), K = e.getJSONArray("ks");
            GLES30.glUniform3f(GLES30.glGetUniformLocation(pEye, "uC"), (float) C.getDouble(0), (float) C.getDouble(1), (float) C.getDouble(2));
            float[] k = new float[4];
            for (int j = 0; j < 4 && j < K.length(); j++) k[j] = (float) K.getDouble(j);
            GLES30.glUniform4f(GLES30.glGetUniformLocation(pEye, "uK"), k[0], k[1], k[2], k[3]);
            GLES30.glViewport(t[1], t[2], t[3], t[4]);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        }
        // the face shape changes last, over everything (as renderRetouchSteps: makeup, then the warp)
        if (hasField && d.optBoolean("warp", false)) {
            snapshot();
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
            GLES30.glViewport(0, 0, W, H);
            GLES30.glUseProgram(pWarp);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex2);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE1);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fieldTex);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pWarp, "uPic"), 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(pWarp, "uD"), 1);
            GLES30.glUniform2i(GLES30.glGetUniformLocation(pWarp, "uGN"), fieldW, fieldH);
            GLES30.glUniform2i(GLES30.glGetUniformLocation(pWarp, "uSize"), W, H);
            GLES30.glUniform1f(GLES30.glGetUniformLocation(pWarp, "uCell"), fieldCell);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        }
        // Luz last, over everything (the page's paint lights what renderRetouch made)
        JSONObject lx = d.optJSONObject("lux");
        if (lx != null && pLight != 0) {
            snapshot();
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
            GLES30.glViewport(0, 0, W, H);
            int p = pLight;
            GLES30.glUseProgram(p);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex2);
            String[] names = {"src", "hairT", "personT", "softT", "lowT", "meanT"};
            for (int k = 0; k < 5; k++) {
                GLES30.glActiveTexture(GLES30.GL_TEXTURE1 + k);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, lightTex[k]);
            }
            for (int k = 0; k < 6; k++) GLES30.glUniform1i(GLES30.glGetUniformLocation(p, names[k]), k);
            GLES30.glUniform2f(GLES30.glGetUniformLocation(p, "size"), W, H);
            GLES30.glUniform1f(GLES30.glGetUniformLocation(p, "flash"), (float) lx.optDouble("flash", 0));
            GLES30.glUniform1f(GLES30.glGetUniformLocation(p, "back"), (float) lx.optDouble("back", 0));
            GLES30.glUniform1f(GLES30.glGetUniformLocation(p, "glow"), (float) lx.optDouble("glow", 0));
            int n = lx.optInt("n", 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "nFaces"), n);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "hasHair"), lx.optBoolean("hair") ? 1 : 0);
            GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "hasPerson"), lx.optBoolean("person") ? 1 : 0);
            float[] A = new float[16], B = new float[16], C = new float[12];
            JSONArray ja = lx.optJSONArray("A"), jb = lx.optJSONArray("B"), jc = lx.optJSONArray("C");
            for (int k = 0; ja != null && k < Math.min(16, ja.length()); k++) A[k] = (float) ja.getDouble(k);
            for (int k = 0; jb != null && k < Math.min(16, jb.length()); k++) B[k] = (float) jb.getDouble(k);
            for (int k = 0; jc != null && k < Math.min(12, jc.length()); k++) C[k] = (float) jc.getDouble(k);
            GLES30.glUniform4fv(GLES30.glGetUniformLocation(p, "fA"), 4, A, 0);
            GLES30.glUniform4fv(GLES30.glGetUniformLocation(p, "fB"), 4, B, 0);
            GLES30.glUniform3fv(GLES30.glGetUniformLocation(p, "fC"), 4, C, 0);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
        }
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
        if (!toScreen) return;
        // the stage's own colour round the photo: this view is BEHIND the page now, seen through its hole
        GLES30.glClearColor(bgR, bgG, bgB, 1);
        GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT);
        GLES30.glUseProgram(pShow);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE6);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(pShow, "uPic"), 6);
        // GL's origin is the view's bottom left
        GLES30.glViewport(vx, viewH - vy - vh, vw, vh);
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
    }

    /** Runs `work` on the GL thread with the next frame; the call answers after it. */
    private void onGL(PluginCall call, GLWork work) {
        if (view == null) {
            call.reject("not open");
            return;
        }
        view.queueEvent(() -> {
            try {
                long a = System.nanoTime();
                boolean shows = work.run();
                if (shows) {
                    // answered once this frame is drawn (then the next can come: one frame in flight)
                    frame.set(() -> {
                        JSObject r = new JSObject();
                        r.put("ms", (System.nanoTime() - a) / 1e6);
                        call.resolve(r);
                    });
                    view.requestRender();
                } else call.resolve();
            } catch (Exception e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    interface GLWork {
        boolean run() throws Exception;
    }

    private JSObject last;

    @PluginMethod
    public void open(PluginCall call) {
        fs = call.getString("fs");
        bilFs = call.getString("bil");
        finFs = call.getString("fin");
        lightFs = call.getString("light");
        getActivity().runOnUiThread(() -> {
            if (view != null) {
                call.resolve();
                return;
            }
            view = new GLSurfaceView(getContext());
            view.setEGLContextClientVersion(3);
            view.setEGLConfigChooser(8, 8, 8, 8, 0, 0);
            view.getHolder().setFormat(PixelFormat.TRANSLUCENT);
            // BEHIND the page (22 Dec): the page shows it through a transparent hole where the photo is, so its panels,
            // guides and buttons always stay on top (on top of everything it landed over the panels when misplaced)
            view.setZOrderOnTop(false);
            view.setZOrderMediaOverlay(false);
            view.setPreserveEGLContextOnPause(true);
            view.setRenderer(new GLSurfaceView.Renderer() {
                public void onSurfaceCreated(GL10 g, EGLConfig c) {
                    try {
                        setupGL();
                    } catch (Exception e) {
                        android.util.Log.w("RetouchView", "setup", e);
                    }
                }

                public void onSurfaceChanged(GL10 g, int w, int h) {
                    viewH = h;
                }

                public void onDrawFrame(GL10 g) {
                    long t0 = System.nanoTime();
                    try {
                        if (last != null) render(last);
                    } catch (Exception e) {
                        android.util.Log.w("RetouchView", "render", e);
                    }
                    lastMs = (System.nanoTime() - t0) / 1e6;
                    drawn++;
                    GLES30.glFinish();
                    Runnable r = frame.getAndSet(null);
                    if (r != null) r.run();
                }
            });
            view.setRenderMode(GLSurfaceView.RENDERMODE_WHEN_DIRTY);
            ViewGroup parent = (ViewGroup) bridge.getWebView().getParent();
            parent.addView(view, 0, new ViewGroup.LayoutParams(2, 2));
            // the page must let it through where its hole is (elsewhere the page paints its own background)
            bridge.getWebView().setBackgroundColor(android.graphics.Color.TRANSPARENT);
            view.setX(-10000);
            call.resolve();
        });
    }

    /** Where the photo is (x, y, w, h) and the frame clipping it (cx, cy, cw, ch), in CSS px of the page; bg = the stage's colour 0…1. */
    @PluginMethod
    public void place(PluginCall call) {
        double x = call.getDouble("x"), y = call.getDouble("y"), w = call.getDouble("w"), h = call.getDouble("h");
        double cx = call.getDouble("cx"), cy = call.getDouble("cy"), cw = call.getDouble("cw"), ch = call.getDouble("ch");
        try {
            org.json.JSONArray bg = call.getArray("bg");
            if (bg != null && bg.length() == 3) {
                bgR = (float) bg.getDouble(0);
                bgG = (float) bg.getDouble(1);
                bgB = (float) bg.getDouble(2);
            }
        } catch (Exception ignored) {}
        getActivity().runOnUiThread(() -> {
            if (view == null) {
                call.reject("not open");
                return;
            }
            WebView wv = bridge.getWebView();
            float k = wv.getResources().getDisplayMetrics().density;
            ViewGroup.LayoutParams lp = view.getLayoutParams();
            lp.width = Math.max(2, (int) Math.round(cw * k));
            lp.height = Math.max(2, (int) Math.round(ch * k));
            view.setLayoutParams(lp);
            view.setX((float) (wv.getX() + cx * k));
            view.setY((float) (wv.getY() + cy * k));
            vx = (int) Math.round((x - cx) * k);
            vy = (int) Math.round((y - cy) * k);
            vw = (int) Math.round(w * k);
            vh = (int) Math.round(h * k);
            viewH = lp.height;
            // moved / zoomed with the same size: draw again where the photo now is
            view.requestRender();
            call.resolve();
        });
    }

    @PluginMethod
    public void base(PluginCall call) {
        int w = call.getInt("w"), h = call.getInt("h");
        ByteBuffer px;
        try {
            // the photo as a binary message (id) when the page could: 5 MB of base64 text took ~1–1.6 s on the S22
            Integer id = call.getInt("id");
            px = id != null ? PhotoSave.takeBytes(id) : buf(call.getString("pix"));
        } catch (Exception e) {
            call.reject(String.valueOf(e));
            return;
        }
        onGL(call, () -> {
            setBase(w, h, px);
            return false;
        });
    }

    /** a brush / lip pencil layer (kind 3) or the eraser (kind 4) over its box t = {tex, x, y, w, h} */
    private void paintPass(int kind, int[] t, float amt, JSONArray C, JSONArray ks) throws Exception {
        int bx = t[1], by = t[2], bw = t[3], bh = t[4];
        snapshot();
        if (kind == 3) {
            if (bw != blurW || bh != blurH) {
                upload(blurA, 6, bw, bh, GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, null, false);
                attach(fboA, blurA);
                upload(blurB, 6, bw, bh, GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, null, false);
                attach(fboB, blurB);
                blurW = bw;
                blurH = bh;
            }
            int R = ks.length() > 0 ? ks.getInt(0) : 1;
            for (int dir = 0; dir < 2; dir++) {
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, dir == 0 ? fboA : fboB);
                GLES30.glViewport(0, 0, bw, bh);
                GLES30.glUseProgram(pLumH);
                GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, dir == 0 ? fboTex2 : blurA);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pLumH, "uPic"), 0);
                GLES30.glUniform4i(GLES30.glGetUniformLocation(pLumH, "uBox"), bx, by, bw, bh);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pLumH, "uR"), R);
                GLES30.glUniform1i(GLES30.glGetUniformLocation(pLumH, "uDir"), dir);
                GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
            }
        }
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
        int p = kind == 3 ? pPaint : pErase;
        GLES30.glUseProgram(p);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex2);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE1);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, t[0]);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE2);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, kind == 3 ? blurB : colTex);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "uPic"), 0);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "uT"), 1);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(p, kind == 3 ? "uLr" : "uCol"), 2);
        GLES30.glUniform4i(GLES30.glGetUniformLocation(p, "uBox"), bx, by, bw, bh);
        GLES30.glUniform1f(GLES30.glGetUniformLocation(p, "uAmt"), amt);
        if (kind == 3) GLES30.glUniform3f(GLES30.glGetUniformLocation(p, "uC"), (float) C.getDouble(0), (float) C.getDouble(1), (float) C.getDouble(2));
        else GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "uH"), H);
        GLES30.glViewport(bx, by, bw, bh);
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
    }

    /** the picture as it is now, copied to fboTex2 (a pass reads it while writing its box back) */
    private void snapshot() {
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo2);
        GLES30.glViewport(0, 0, W, H);
        GLES30.glUseProgram(pPlain);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(pPlain, "uBase"), 0);
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
    }

    /** Test: the last frame's picture (photo size, top-down, straight alpha) as base64 RGBA. */
    @PluginMethod
    public void read(PluginCall call) {
        if (view == null) {
            call.reject("not open");
            return;
        }
        view.queueEvent(() -> {
            ByteBuffer b = ByteBuffer.allocateDirect(W * H * 4).order(ByteOrder.nativeOrder());
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
            GLES30.glPixelStorei(GLES30.GL_PACK_ALIGNMENT, 1);
            GLES30.glReadPixels(0, 0, W, H, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, b);
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
            byte[] a = new byte[W * H * 4];
            b.get(a);
            JSObject r = new JSObject();
            r.put("w", W);
            r.put("h", H);
            r.put("px", Base64.encodeToString(a, Base64.NO_WRAP));
            call.resolve(r);
        });
    }

    @PluginMethod
    public void lightMap(PluginCall call) {
        int k = call.getInt("k"), w = call.getInt("w"), h = call.getInt("h");
        String px = call.getString("px");
        ByteBuffer b = px == null || px.isEmpty() ? ByteBuffer.allocateDirect(1) : buf(px);
        onGL(call, () -> {
            if (w < 1) upload(lightTex[k], 6, 1, 1, GLES30.GL_R8, GLES30.GL_RED, GLES30.GL_UNSIGNED_BYTE, ByteBuffer.allocateDirect(1), false);
            else upload(lightTex[k], 6, w, h, GLES30.GL_R8, GLES30.GL_RED, GLES30.GL_UNSIGNED_BYTE, b, false);
            return false;
        });
    }

    @PluginMethod
    public void field(PluginCall call) {
        int gw = call.getInt("gw"), gh = call.getInt("gh"), x = call.getInt("x"), y = call.getInt("y"), w = call.getInt("w"), h = call.getInt("h");
        float cell = call.getFloat("cell", 1f);
        boolean fresh = call.getBoolean("fresh", true);
        ByteBuffer dd = buf(call.getString("d"));
        onGL(call, () -> {
            // a new grid: all zero first; then only the box of nodes that move (or moved) is written
            if (fresh || gw != fieldW || gh != fieldH) upload(fieldTex, 6, gw, gh, GLES30.GL_RG32F, GLES30.GL_RG, GLES30.GL_FLOAT, ByteBuffer.allocateDirect(gw * gh * 8).order(ByteOrder.nativeOrder()), false);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE6);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fieldTex);
            GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1);
            GLES30.glTexSubImage2D(GLES30.GL_TEXTURE_2D, 0, x, y, w, h, GLES30.GL_RG, GLES30.GL_FLOAT, dd);
            fieldW = gw;
            fieldH = gh;
            fieldCell = cell;
            hasField = true;
            return false;
        });
    }

    @PluginMethod
    public void eye(PluginCall call) {
        int id = call.getInt("id"), x = call.getInt("x"), y = call.getInt("y"), w = call.getInt("w"), h = call.getInt("h");
        ByteBuffer data = buf(call.getString("data"));
        onGL(call, () -> {
            int[] t = new int[1];
            GLES30.glGenTextures(1, t, 0);
            upload(t[0], 6, w, h, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, data, false);
            eyeTex.put(id, new int[]{t[0], x, y, w, h});
            while (eyeTex.size() > 24) {
                java.util.Map.Entry<Integer, int[]> e = eyeTex.entrySet().iterator().next();
                GLES30.glDeleteTextures(1, e.getValue(), 0);
                eyeTex.remove(e.getKey());
            }
            return false;
        });
    }

    @PluginMethod
    public void art(PluginCall call) {
        int id = call.getInt("id");
        Art s = new Art();
        s.x = call.getInt("x");
        s.y = call.getInt("y");
        s.w = call.getInt("w");
        s.h = call.getInt("h");
        s.skinL = call.getFloat("skinL", 0.5f);
        ByteBuffer a1 = buf(call.getString("aux1")), a2 = buf(call.getString("aux2"));
        JSONArray ls = call.getArray("layers");
        int n = ls.length();
        ByteBuffer[] px = new ByteBuffer[n];
        s.ch = new int[n];
        try {
            for (int k = 0; k < n; k++) {
                JSONObject l = ls.getJSONObject(k);
                s.ch[k] = l.getInt("ch");
                px[k] = buf(l.getString("px"));
            }
        } catch (Exception e) {
            call.reject(String.valueOf(e));
            return;
        }
        onGL(call, () -> {
            s.tex = new int[2 + n];
            GLES30.glGenTextures(2 + n, s.tex, 0);
            upload(s.tex[0], 6, s.w, s.h, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, a1, false);
            upload(s.tex[1], 6, s.w, s.h, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, a2, false);
            for (int k = 0; k < n; k++) upload(s.tex[2 + k], 6, s.w, s.h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, px[k], false);
            arts.put(id, s);
            while (arts.size() > 8) {
                java.util.Map.Entry<Integer, Art> e = arts.entrySet().iterator().next();
                GLES30.glDeleteTextures(e.getValue().tex.length, e.getValue().tex, 0);
                arts.remove(e.getKey());
            }
            return false;
        });
    }

    @PluginMethod
    public void brow(PluginCall call) {
        int id = call.getInt("id"), x = call.getInt("x"), y = call.getInt("y"), w = call.getInt("w"), h = call.getInt("h");
        ByteBuffer cov = buf(call.getString("cov")), lit = buf(call.getString("lit"));
        JSONArray ms = call.getArray("moves");
        int nm = ms == null ? 0 : ms.length();
        Move[] mv = new Move[nm];
        ByteBuffer[] md = new ByteBuffer[nm];
        try {
            for (int k = 0; k < nm; k++) {
                JSONObject o = ms.getJSONObject(k);
                Move M = new Move();
                M.X = o.getInt("X");
                M.Y = o.getInt("Y");
                M.BW = o.getInt("BW");
                M.BH = o.getInt("BH");
                M.gw = o.getInt("gw");
                M.gh = o.getInt("gh");
                M.g = (float) o.getDouble("g");
                mv[k] = M;
                md[k] = buf(o.getString("d"));
            }
        } catch (Exception e) {
            call.reject(String.valueOf(e));
            return;
        }
        onGL(call, () -> {
            for (int k = 0; k < nm; k++) {
                int[] mt = new int[1];
                GLES30.glGenTextures(1, mt, 0);
                upload(mt[0], 6, mv[k].gw, mv[k].gh, GLES30.GL_RG32F, GLES30.GL_RG, GLES30.GL_FLOAT, md[k], false);
                mv[k].tex = mt[0];
            }
            browMoves.put(id, mv);
            int[] t = new int[2];
            GLES30.glGenTextures(2, t, 0);
            upload(t[0], 6, w, h, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, cov, false);
            upload(t[1], 6, w, h, GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, lit, false);
            browTex.put(id, new int[]{t[0], t[1], x, y, w, h});
            // a style's shape steps come and go: keep the last few
            while (browTex.size() > 24) {
                java.util.Map.Entry<Integer, int[]> e = browTex.entrySet().iterator().next();
                GLES30.glDeleteTextures(2, e.getValue(), 0);
                Move[] old = browMoves.remove(e.getKey());
                if (old != null) for (Move M : old) GLES30.glDeleteTextures(1, new int[]{M.tex}, 0);
                browTex.remove(e.getKey());
            }
            return false;
        });
    }

    @PluginMethod
    public void masks(PluginCall call) {
        int w = call.getInt("w"), h = call.getInt("h");
        ByteBuffer a, b;
        try {
            a = bytesOf(call, "a");
            b = bytesOf(call, "b");
        } catch (Exception e) {
            call.reject(String.valueOf(e));
            return;
        }
        onGL(call, () -> {
            setMasks(w, h, a, b);
            return false;
        });
    }

    /** `<key>Id` = bytes sent as a binary message (PhotoSave.takeBytes), else `<key>` = base64 text (buf) */
    private static ByteBuffer bytesOf(PluginCall call, String key) throws Exception {
        Integer id = call.getInt(key + "Id");
        return id != null ? PhotoSave.takeBytes(id) : buf(call.getString(key));
    }

    @PluginMethod
    public void pass(PluginCall call) {
        JSObject d = call.getData();
        onGL(call, () -> {
            setPass(d);
            return false;
        });
    }

    // ---- look tiles on the GPU (22 Dec): each look drawn off-screen, its face crop shrunk to a tile, JPEG back ----
    private int tileTex, tileFbo;

    /**
     * {looks: [{passes: [setPass data with ids], draw: draw data}], crop: [x, y, side] in picture px, size} →
     * {tiles: [data URL…], ms}. The maps / layers / masks were sent before (prewarm); a look costs one GPU frame.
     */
    @PluginMethod
    public void tiles(PluginCall call) {
        JSObject d = call.getData();
        if (view == null) {
            call.reject("not open");
            return;
        }
        view.queueEvent(() -> {
            try {
                long t0 = System.nanoTime();
                JSONArray looks = d.getJSONArray("looks"), crop = d.getJSONArray("crop");
                int T = d.optInt("size", 160);
                double cx = crop.getDouble(0), cy = crop.getDouble(1), side = crop.getDouble(2);
                if (tileTex == 0) {
                    int[] t = new int[1], f = new int[1];
                    GLES30.glGenTextures(1, t, 0);
                    GLES30.glGenFramebuffers(1, f, 0);
                    tileTex = t[0];
                    tileFbo = f[0];
                }
                upload(tileTex, 6, T, T, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null, true);
                attach(tileFbo, tileTex);
                ByteBuffer px = ByteBuffer.allocateDirect(T * T * 4).order(ByteOrder.nativeOrder());
                byte[] a = new byte[T * T * 4], flip = new byte[T * T * 4];
                double k = T / side;
                JSArray out = new JSArray();
                for (int i = 0; i < looks.length(); i++) {
                    JSONObject L = looks.getJSONObject(i);
                    JSONArray ps = L.optJSONArray("passes");
                    for (int j = 0; ps != null && j < ps.length(); j++) setPass(new JSObject(ps.getJSONObject(j).toString()));
                    render(new JSObject(L.getJSONObject("draw").toString()), false);
                    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, tileFbo);
                    GLES30.glClearColor(bgR, bgG, bgB, 1);
                    GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT);
                    GLES30.glUseProgram(pShow);
                    GLES30.glActiveTexture(GLES30.GL_TEXTURE6);
                    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, fboTex);
                    GLES30.glUniform1i(GLES30.glGetUniformLocation(pShow, "uPic"), 6);
                    // the whole picture scaled so the crop fills the tile (as the view shows it: origin bottom left)
                    int vw = (int) Math.round(W * k), vh = (int) Math.round(H * k), vx = (int) Math.round(-cx * k), vy = (int) Math.round(-cy * k);
                    GLES30.glViewport(vx, T - vy - vh, vw, vh);
                    GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
                    px.clear();
                    GLES30.glReadPixels(0, 0, T, T, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, px);
                    px.get(a);
                    for (int r = 0; r < T; r++) System.arraycopy(a, r * T * 4, flip, (T - 1 - r) * T * 4, T * 4);
                    android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(T, T, android.graphics.Bitmap.Config.ARGB_8888);
                    bm.copyPixelsFromBuffer(ByteBuffer.wrap(flip));
                    java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(T * T / 2);
                    bm.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, bo);
                    bm.recycle();
                    out.put("data:image/jpeg;base64," + Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP));
                }
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
                JSObject r = new JSObject();
                r.put("tiles", out);
                r.put("ms", (System.nanoTime() - t0) / 1e6);
                call.resolve(r);
            } catch (Exception e) {
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
                call.reject(String.valueOf(e));
            }
        });
    }

    /**
     * The newest frame (the values last sent by draw) as a JPEG / PNG data URL, at the picture's size: Retrato's closing
     * picture without the page drawing it all again on the web (its shaders, ~0.12 s on the S22). {png: boolean}
     */
    @PluginMethod
    public void snap(PluginCall call) {
        if (view == null) {
            call.reject("not open");
            return;
        }
        boolean png = Boolean.TRUE.equals(call.getBoolean("png", false));
        view.queueEvent(() -> {
            try {
                if (last == null || W == 0) throw new Exception("no frame");
                render(last, false);
                ByteBuffer px = ByteBuffer.allocateDirect(W * H * 4).order(ByteOrder.nativeOrder());
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo);
                GLES30.glPixelStorei(GLES30.GL_PACK_ALIGNMENT, 1);
                GLES30.glReadPixels(0, 0, W, H, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, px);
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
                int w = W, h = H;
                // (encoded off the GL thread)
                new Thread(() -> {
                    try {
                        android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888);
                        px.rewind();
                        bm.copyPixelsFromBuffer(px);
                        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(w * h / 3);
                        bm.compress(png ? android.graphics.Bitmap.CompressFormat.PNG : android.graphics.Bitmap.CompressFormat.JPEG, 92, bo);
                        bm.recycle();
                        JSObject r = new JSObject();
                        r.put("data", (png ? "data:image/png;base64," : "data:image/jpeg;base64,") + Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP));
                        call.resolve(r);
                    } catch (Exception e) {
                        call.reject(String.valueOf(e));
                    }
                }).start();
            } catch (Exception e) {
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
                call.reject(String.valueOf(e));
            }
        });
    }

    @PluginMethod
    public void draw(PluginCall call) {
        // no waiting for the screen: the newest values replace what the next frame draws (one bridge trip a frame was
        // the limit, ~34/s on the S22); the call answers at once
        JSObject d = call.getData();
        if (view == null) {
            call.reject("not open");
            return;
        }
        view.queueEvent(() -> last = d);
        view.requestRender();
        JSObject r = new JSObject();
        r.put("ms", lastMs);
        r.put("drawn", drawn);
        call.resolve(r);
    }

    private volatile double lastMs;
    private volatile int drawn;
    /** the page's stage colour round the photo (place) */
    private volatile float bgR = 14 / 255f, bgG = 14 / 255f, bgB = 16 / 255f;

    @PluginMethod
    public void hide(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (view != null) view.setX(-10000);
            call.resolve();
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (view != null) ((ViewGroup) view.getParent()).removeView(view);
            view = null;
            last = null;
            bridge.getWebView().setBackgroundColor(0xFF0E0E10);
            call.resolve();
        });
    }
}

