// Photos, the full-size save (PhotoSave.java): photo + small "what changed" layers (colour, makeup, light; worked out by the
// page on a small copy) + the face's shape field, in one GPU pass at full size, back into the same bitmap.
#include <android/bitmap.h>
#include <android/log.h>
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <jni.h>
#include <algorithm>
#include <cstring>
#include <vector>
#define LOG(...) __android_log_print(ANDROID_LOG_WARN, "LeoPhoto", __VA_ARGS__)

namespace {
struct Ctx {
    EGLDisplay d = EGL_NO_DISPLAY; EGLContext c = EGL_NO_CONTEXT; EGLSurface s = EGL_NO_SURFACE;
    bool open() {
        d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        if (!eglInitialize(d, nullptr, nullptr)) return false;
        const EGLint ca[] = {EGL_RENDERABLE_TYPE, 0x40, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE};
        EGLConfig cfg; EGLint n = 0;
        if (!eglChooseConfig(d, ca, &cfg, 1, &n) || !n) return false;
        const EGLint xa[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE}, pa[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
        c = eglCreateContext(d, cfg, EGL_NO_CONTEXT, xa);
        s = eglCreatePbufferSurface(d, cfg, pa);
        return c != EGL_NO_CONTEXT && eglMakeCurrent(d, s, s, c);
    }
    // (textures, programs… go with the context)
    ~Ctx() {
        if (d != EGL_NO_DISPLAY) eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        if (c != EGL_NO_CONTEXT) eglDestroyContext(d, c);
        if (s != EGL_NO_SURFACE) eglDestroySurface(d, s);
    }
};

const char *VS = "#version 300 es\nvoid main(){ gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }";
// the shape field is read as in src/lib/liquify.ts (FS): same cell, same bilinear; the layers hold change / 255, signed
const char *FS = R"(#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src, field, l0, l1;
uniform vec2 img;
uniform vec4 r0, r1; // where each layer lies: x, y, 1/w, 1/h (w = 0: no layer)
uniform float cell, rowY;
out vec4 o;
vec2 F(ivec2 i) { return texelFetch(field, i, 0).rg; }
vec3 layer(sampler2D l, vec4 r, vec2 p) {
  vec2 u = (p - r.xy) * r.zw;
  return r.z <= 0.0 || any(lessThan(u, vec2(0.0))) || any(greaterThan(u, vec2(1.0))) ? vec3(0.0) : texture(l, u).rgb;
}
void main() {
  vec2 p = gl_FragCoord.xy + vec2(0.0, rowY);
  if (cell > 0.0) {
    ivec2 G = textureSize(field, 0);
    vec2 g = clamp(p / cell, vec2(0.0), vec2(G - 1));
    ivec2 i0 = min(ivec2(floor(g)), max(G - 2, ivec2(0)));
    ivec2 i1 = min(i0 + 1, G - 1);
    vec2 t = g - vec2(i0);
    p += mix(mix(F(i0), F(ivec2(i1.x, i0.y)), t.x), mix(F(ivec2(i0.x, i1.y)), F(i1), t.x), t.y);
  }
  vec4 c = texture(src, p / img);
  o = vec4(clamp(c.rgb + (layer(l0, r0, p) + layer(l1, r1, p)) * c.a, 0.0, c.a), c.a);
})";

GLuint program() {
    GLuint pr = glCreateProgram();
    for (auto [type, code] : {std::pair<GLenum, const char *>{GL_VERTEX_SHADER, VS}, {GL_FRAGMENT_SHADER, FS}}) {
        GLuint s = glCreateShader(type);
        glShaderSource(s, 1, &code, nullptr);
        glCompileShader(s);
        GLint ok = 0; glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
        if (!ok) { char b[600] = ""; glGetShaderInfoLog(s, 600, nullptr, b); LOG("shader: %s", b); return 0; }
        glAttachShader(pr, s);
    }
    glLinkProgram(pr);
    GLint ok = 0; glGetProgramiv(pr, GL_LINK_STATUS, &ok);
    return ok ? pr : 0;
}
GLuint tex(int unit, GLenum filter) {
    GLuint t; glGenTextures(1, &t);
    glActiveTexture(GL_TEXTURE0 + unit);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, filter); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, filter);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    return t;
}
}

/**
 * layers[i]: w × h × 3 signed shorts (the change, −255…255) at `data + offs[i]`; `rects`: x, y, w, h in the photo of each;
 * `sizes`: w, h of each. field: gw × gh × 2 floats, or null. Works in place. "" = done, else the reason.
 */
extern "C" JNIEXPORT jstring JNICALL
Java_app_orion_editor_PhotoSave_compose(JNIEnv *env, jclass, jobject bmp, jobjectArray layers, jintArray sizesA, jfloatArray rectsA, jobject fieldBuf, jint gw, jint gh, jfloat cell) {
    auto fail = [&](const char *m) { return env->NewStringUTF(m); };
    AndroidBitmapInfo in;
    if (AndroidBitmap_getInfo(env, bmp, &in) || in.format != ANDROID_BITMAP_FORMAT_RGBA_8888) return fail("bitmap");
    const int W = in.width, H = in.height, n = std::min(2, (int) env->GetArrayLength(layers));
    jint sizes[4] = {}; jfloat rects[8] = {};
    env->GetIntArrayRegion(sizesA, 0, n * 2, sizes);
    env->GetFloatArrayRegion(rectsA, 0, n * 4, rects);
    Ctx gl;
    if (!gl.open()) return fail("no GLES 3 context");
    GLint max = 0; glGetIntegerv(GL_MAX_TEXTURE_SIZE, &max);
    if (std::max(W, H) > max) return fail("photo bigger than the GPU's textures");
    GLuint pr = program();
    if (!pr) return fail("shader");
    uint8_t *px = nullptr;
    if (AndroidBitmap_lockPixels(env, bmp, (void **) &px)) return fail("lock");
    struct Unlock { JNIEnv *e; jobject b; ~Unlock() { AndroidBitmap_unlockPixels(e, b); } } unlock{env, bmp};
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, in.stride / 4);
    tex(0, GL_LINEAR);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, W, H, 0, GL_RGBA, GL_UNSIGNED_BYTE, px);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    tex(1, GL_NEAREST);
    const bool warp = fieldBuf && cell > 0;
    if (warp) glTexImage2D(GL_TEXTURE_2D, 0, GL_RG32F, gw, gh, 0, GL_RG, GL_FLOAT, env->GetDirectBufferAddress(fieldBuf));
    for (int i = 0; i < n; i++) {
        jobject b = env->GetObjectArrayElement(layers, i);
        auto *s = (const int16_t *) env->GetDirectBufferAddress(b);
        const int w = sizes[i * 2], h = sizes[i * 2 + 1];
        if (!s || w > max || h > max || env->GetDirectBufferCapacity(b) < (jlong) w * h * 6) return fail("layer");
        tex(2 + i, GL_LINEAR);
        glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGB16F, w, h);
        const int band = 256;
        std::vector<float> f((size_t) w * band * 3);
        for (int y = 0; y < h; y += band) {
            const int bh = std::min(band, h - y);
            const int16_t *q = s + (size_t) y * w * 3;
            for (size_t k = 0, e = (size_t) w * bh * 3; k < e; k++) f[k] = q[k] * (1.f / 255.f);
            glTexSubImage2D(GL_TEXTURE_2D, 0, 0, y, w, bh, GL_RGB, GL_FLOAT, f.data());
        }
        env->DeleteLocalRef(b);
    }
    const int rows = std::min(1024, H);
    GLuint out = tex(4, GL_NEAREST), fb;
    glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, W, rows);
    glGenFramebuffers(1, &fb);
    glBindFramebuffer(GL_FRAMEBUFFER, fb);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, out, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE || glGetError() != GL_NO_ERROR) return fail("not enough GPU memory");
    glUseProgram(pr);
    auto u = [&](const char *k) { return glGetUniformLocation(pr, k); };
    glUniform1i(u("src"), 0); glUniform1i(u("field"), 1); glUniform1i(u("l0"), 2); glUniform1i(u("l1"), 3);
    glUniform2f(u("img"), (float) W, (float) H);
    glUniform1f(u("cell"), warp ? cell : 0.f);
    const char *names[2] = {"r0", "r1"};
    for (int i = 0; i < 2; i++) {
        const float *r = rects + i * 4;
        if (i < n) glUniform4f(u(names[i]), r[0], r[1], 1.f / r[2], 1.f / r[3]); else glUniform4f(u(names[i]), 0, 0, 0, 0);
    }
    glDisable(GL_DITHER);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glPixelStorei(GL_PACK_ROW_LENGTH, in.stride / 4);
    for (int y = 0; y < H; y += rows) {
        const int bh = std::min(rows, H - y);
        glViewport(0, 0, W, bh);
        glUniform1f(u("rowY"), (float) y);
        glDrawArrays(GL_TRIANGLES, 0, 3);
        glReadPixels(0, 0, W, bh, GL_RGBA, GL_UNSIGNED_BYTE, px + (size_t) y * in.stride);
    }
    if (GLenum e = glGetError()) { LOG("GL error %x", e); return fail("GL error"); }
    return fail("");
}
