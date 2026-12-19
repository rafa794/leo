// «Borrar en vídeo» (EraseVideo.java): LaMa on the GPU (leofft.h) and the sums on the pictures. The pictures stay as the
// decoder gives them (YUV 4:2:0, not turned); only the pixels under the soft edge of the painted area are ever changed.
// The steps are those of eraseOnCanvas / addGrain in src/lib/objectRemoval.ts, which also makes the masks: keep them alike.
#include "leofft.h"
#include <jni.h>
#include <gpu.h>
#include <pipelinecache.h>
#include <string>
#include <vector>
#include <algorithm>
#include <cstdio>

namespace {
typedef unsigned char u8;
struct Lama { ncnn::Net net; ncnn::PipelineCache *cache = nullptr; std::string file; bool saved = true; ~Lama() { net.clear(); delete cache; } };
Lama *lama = nullptr;

inline u8 cl(float v) { return (u8) (v <= 0 ? 0 : v >= 255 ? 255 : v + 0.5f); }

struct Frame { std::vector<u8> y, uv; }; // w x h, then w/2 x h/2 pairs
struct Fill { std::vector<u8> y, u, v; };  // the crop's size

struct Job {
    int W, H, rot, dw, dh;            // as decoded; as shown
    float kr, kb, y0, ys, cs;         // colours: matrix and range
    int bx, by, bw, bh;               // the area whose changes count (as shown)
    std::vector<u8> last, now;        // its samples: last filled picture, this one
    int cx = 0, cy = 0, cw = 0, ch = 0, n = 0; // crop and the model's side
    std::vector<u8> small, soft, ring;
    int sx0 = 0, sx1 = 0, sy0 = 0, sy1 = 0; // where soft is not 0 (…1: just past it)
    void softBox() {
        sx0 = cw; sy0 = ch; sx1 = sy1 = 0;
        for (int y = 0, p = 0; y < ch; y++) for (int x = 0; x < cw; x++, p++) if (soft[p]) { sx0 = std::min(sx0, x); sx1 = std::max(sx1, x + 1); sy0 = std::min(sy0, y); sy1 = y + 1; }
    }
    std::vector<Frame> f; std::vector<Fill> fill;

    // shown pixel -> decoded pixel
    inline void at(int x, int y, int &a, int &b) const {
        switch (rot) { case 90: a = y; b = H - 1 - x; break; case 180: a = W - 1 - x; b = H - 1 - y; break; case 270: a = W - 1 - y; b = x; break; default: a = x; b = y; }
    }
    inline void rgb(const Frame &p, int x, int y, float *o) const {
        int a, b; at(x, y, a, b);
        const u8 *c = &p.uv[(b / 2) * W + (a & ~1)];
        float Y = (p.y[b * W + a] - y0) * ys, U = (c[0] - 128) * cs, V = (c[1] - 128) * cs, g = 1 - kr - kb;
        o[0] = std::min(255.f, std::max(0.f, Y + 2 * (1 - kr) * V)); o[2] = std::min(255.f, std::max(0.f, Y + 2 * (1 - kb) * U));
        o[1] = std::min(255.f, std::max(0.f, Y - (2 * kr * (1 - kr) * V + 2 * kb * (1 - kb) * U) / g));
    }
    void yuv(const float *c, u8 &y, u8 &u, u8 &v) const {
        float Y = kr * c[0] + (1 - kr - kb) * c[1] + kb * c[2];
        y = cl(Y / ys + y0); u = cl((c[2] - Y) / (2 * (1 - kb)) / cs + 128); v = cl((c[0] - Y) / (2 * (1 - kr)) / cs + 128);
    }
};
std::string str(JNIEnv *e, jstring s) { const char *c = e->GetStringUTFChars(s, nullptr); std::string r(c); e->ReleaseStringUTFChars(s, c); return r; }
std::vector<u8> bytes(JNIEnv *e, jbyteArray a) { std::vector<u8> v(e->GetArrayLength(a)); e->GetByteArrayRegion(a, 0, (jsize) v.size(), (jbyte *) v.data()); return v; }

/** how much of which source pixels each of n results takes: plain areas going down, Catmull-Rom going up */
struct Taps { std::vector<int> from; std::vector<float> w; int k; };
Taps taps(int src, int n) {
    Taps t; double s = (double) src / n; t.from.resize(n);
    if (s >= 1) {
        t.k = (int) ceil(s) + 1; t.w.assign(n * t.k, 0.f);
        for (int i = 0; i < n; i++) {
            double a = i * s, b = a + s; int f = (int) a; t.from[i] = f;
            for (int j = 0; j < t.k; j++) t.w[i * t.k + j] = (float) (std::max(0.0, std::min(b, f + j + 1.0) - std::max(a, (double) f + j)) / s);
        }
    } else {
        t.k = 4; t.w.resize(n * 4);
        for (int i = 0; i < n; i++) {
            double c = (i + 0.5) * s - 0.5, f = floor(c); float x = (float) (c - f); t.from[i] = (int) f - 1;
            float *w = &t.w[i * 4];
            w[0] = -0.5f * x + x * x - 0.5f * x * x * x; w[1] = 1 - 2.5f * x * x + 1.5f * x * x * x; w[2] = 0.5f * x + 2 * x * x - 1.5f * x * x * x; w[3] = -0.5f * x * x + 0.5f * x * x * x;
        }
    }
    return t;
}
/** one channel w x h -> W x H; mid: H x w to work in */
void resize(const float *s, int w, int h, float *d, int W, int H, const Taps &tx, const Taps &ty) {
    std::vector<float> m((size_t) w * H, 0.f);
    for (int y = 0; y < H; y++) for (int j = 0; j < ty.k; j++) {
        float k = ty.w[y * ty.k + j]; if (k == 0) continue;
        const float *r = s + (size_t) std::min(h - 1, std::max(0, ty.from[y] + j)) * w; float *o = &m[(size_t) y * w];
        for (int x = 0; x < w; x++) o[x] += r[x] * k;
    }
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
        float v = 0; const float *r = &m[(size_t) y * w];
        for (int j = 0; j < tx.k; j++) v += r[std::min(w - 1, std::max(0, tx.from[x] + j))] * tx.w[x * tx.k + j];
        d[(size_t) y * W + x] = v;
    }
}
}

#define JF(r, n) extern "C" JNIEXPORT r JNICALL Java_app_orion_editor_EraseVideo_##n

/** The model (1 x on RemoveBgPass.RVM's thread, as everything that touches it). cache: file of compiled shaders. */
JF(jboolean, load)(JNIEnv *env, jclass, jstring param, jstring bin, jstring cache, jboolean gpu) {
    if (gpu && ncnn::get_gpu_count() == 0) return false;
    delete lama; lama = new Lama();
    ncnn::Option &o = lama->net.opt;
    o.use_vulkan_compute = gpu; o.num_threads = 4;
    if (gpu) {
        lama->file = str(env, cache); lama->cache = new ncnn::PipelineCache(ncnn::get_gpu_device());
        lama->saved = lama->cache->load_cache(lama->file.c_str()) == 0;
        o.pipeline_cache = lama->cache;
        // sums at half precision: 3x further from the original picture, no faster on the S22
        o.use_fp16_arithmetic = false;
        // ncnn gets three kinds ready and uses this one: 5 s less to load, same speed
        o.use_winograd23_convolution = o.use_winograd63_convolution = false;
    }
    leo::addFft(lama->net);
    if (lama->net.load_param(str(env, param).c_str()) || lama->net.load_model(str(env, bin).c_str())) { delete lama; lama = nullptr; return false; }
    return true;
}
JF(void, unload)(JNIEnv *, jclass) { delete lama; lama = nullptr; }

JF(jlong, open)(JNIEnv *env, jclass, jint w, jint h, jint rot, jboolean bt709, jboolean full, jintArray box, jint frames, jint fills) {
    auto *j = new Job(); jint b[4]; env->GetIntArrayRegion(box, 0, 4, b);
    j->W = w; j->H = h; j->rot = rot; bool t = rot == 90 || rot == 270; j->dw = t ? h : w; j->dh = t ? w : h;
    j->kr = bt709 ? 0.2126f : 0.299f; j->kb = bt709 ? 0.0722f : 0.114f;
    j->y0 = full ? 0 : 16; j->ys = full ? 1 : 255 / 219.f; j->cs = full ? 1 : 255 / 224.f;
    j->bx = std::max(0, b[0]); j->by = std::max(0, b[1]); j->bw = std::min(j->dw - j->bx, b[2]); j->bh = std::min(j->dh - j->by, b[3]);
    j->f.resize(frames); j->fill.resize(fills);
    for (auto &f : j->f) { f.y.resize((size_t) w * h); f.uv.resize((size_t) w * (h / 2)); }
    return (jlong) j;
}
JF(void, close)(JNIEnv *, jclass, jlong h) { delete (Job *) h; }

/** crop: x, y, w, h, n. small: n x n, 255 = hole. soft, ring: the crop's size (how much of the fill; where the grain is measured) */
JF(jboolean, plan)(JNIEnv *env, jclass, jlong h, jintArray crop, jbyteArray small, jbyteArray soft, jbyteArray ring) {
    auto *j = (Job *) h; jint c[5]; env->GetIntArrayRegion(crop, 0, 5, c);
    j->cx = c[0]; j->cy = c[1]; j->cw = c[2]; j->ch = c[3]; j->n = c[4];
    j->small = bytes(env, small); j->soft = bytes(env, soft); j->ring = bytes(env, ring);
    size_t a = (size_t) j->cw * j->ch;
    const bool ok = c[0] >= 0 && c[1] >= 0 && c[0] + c[2] <= j->dw && c[1] + c[3] <= j->dh && j->n % 8 == 0 && j->small.size() == (size_t) j->n * j->n && j->soft.size() == a && j->ring.size() == a;
    if (ok) j->softBox();
    return ok;
}

/** geo: y row, uv row, uv pixel, left, top. → copied to place k */
JF(void, take)(JNIEnv *env, jclass, jlong h, jint k, jobject y, jobject u, jobject v, jintArray geo) {
    auto *j = (Job *) h; Frame &f = j->f[k]; jint g[5]; env->GetIntArrayRegion(geo, 0, 5, g);
    auto *Y = (const u8 *) env->GetDirectBufferAddress(y), *U = (const u8 *) env->GetDirectBufferAddress(u), *V = (const u8 *) env->GetDirectBufferAddress(v);
    for (int r = 0; r < j->H; r++) memcpy(&f.y[(size_t) r * j->W], Y + (size_t) (r + g[4]) * g[0] + g[3], j->W);
    for (int r = 0; r < j->H / 2; r++) {
        size_t o = (size_t) (r + g[4] / 2) * g[1] + (size_t) (g[3] / 2) * g[2]; u8 *d = &f.uv[(size_t) r * j->W];
        if (g[2] == 2 && V == U + 1) memcpy(d, U + o, (size_t) j->W - 1), d[j->W - 1] = V[o + j->W - 2];
        else for (int x = 0; x < j->W / 2; x++) { d[2 * x] = U[o + x * g[2]]; d[2 * x + 1] = V[o + x * g[2]]; }
    }
}

/** How much the area changed since the last picture said to be filled (regionChange in videoErase.ts; every 3rd pixel). < 0: none yet */
JF(jfloat, change)(JNIEnv *, jclass, jlong h, jint k) {
    auto *j = (Job *) h; j->now.clear();
    for (int i = 0; i < j->bw * j->bh; i += 3) { float c[3]; j->rgb(j->f[k], j->bx + i % j->bw, j->by + i / j->bw, c); for (float x : c) j->now.push_back(cl(x)); }
    if (j->last.size() != j->now.size()) return -1;
    long s = 0; for (size_t i = 0; i < j->now.size(); i++) s += abs(j->now[i] - j->last[i]);
    return (float) s / std::max<size_t>(1, j->now.size());
}
JF(void, filled)(JNIEnv *, jclass, jlong h) { auto *j = (Job *) h; std::swap(j->last, j->now); }

/** LaMa on a picture of w x h (planar RGB 0…255, src) with the hole small (n x n) → all of it redrawn, its size (big). 0 = fine */
static int paint(const std::vector<float> &src, int w, int hh, const std::vector<u8> &small, int n, std::vector<float> &big) {
    if (!lama) return -1;
    const size_t a = (size_t) w * hh; big.resize(a * 3);
    ncnn::Mat in(n, n, 3), hole(n, n, 1), out; Taps dx = taps(w, n), dy = taps(hh, n), ux = taps(n, w), uy = taps(n, hh);
    for (int q = 0; q < 3; q++) { float *d = in.channel(q); resize(&src[q * a], w, hh, d, n, n, dx, dy); for (int p = 0; p < n * n; p++) d[p] = small[p] ? 0.f : d[p] / 255; }
    for (int p = 0; p < n * n; p++) ((float *) hole.channel(0))[p] = small[p] ? 1.f : 0.f;
    { ncnn::Extractor e = lama->net.create_extractor(); if (e.input("in0", in) || e.input("in1", hole)) return -2; int r = e.extract("out0", out); if (r || out.w != n || out.h != n || out.c != 3) return r ? r : -3; }
    if (!lama->saved && lama->cache) { std::string t = lama->file + ".tmp"; if (lama->cache->save_cache(t.c_str()) == 0) rename(t.c_str(), lama->file.c_str()); lama->saved = true; }
    for (int q = 0; q < 3; q++) {
        float *o = out.channel(q);
        for (int p = 0; p < n * n; p++) { if (!(o[p] >= -1 && o[p] <= 2)) return -4; if (!small[p]) o[p] = ((const float *) in.channel(q))[p]; o[p] *= 255; }
        resize(o, n, n, &big[q * a], w, hh, ux, uy);
    }
    return 0;
}
/** The picture's own fine grain, measured round the hole (ring), for a fill made on a smaller copy; 0 = none to speak of */
static float grain(const std::vector<float> &src, int w, int hh, const std::vector<u8> &ring) {
    const size_t a = (size_t) w * hh; double s = 0, s2 = 0; int c = 0; auto L = [&](int p) { return src[p] * 0.299f + src[a + p] * 0.587f + src[2 * a + p] * 0.114f; };
    for (int y = 1; y < hh - 1; y++) for (int x = 1; x < w - 1; x++) { int p = y * w + x; if (!ring[p]) continue; float v = L(p) - (L(p - 1) + L(p + 1) + L(p - w) + L(p + w)) / 4; s += v; s2 += v * v; c++; }
    float sd = c < 50 ? 0 : (float) std::min(14.0, sqrt(std::max(0.0, s2 / c - (s / c) * (s / c))));
    return sd < 0.6f ? 0 : sd;
}
struct Noise { unsigned seed = 12345; float one() { return (float) ((seed = (seed * 1103515245u + 12345u) & 0x7fffffff) / 2147483647.0); } float operator()(float sd) { return sd ? (one() + one() + one() - 1.5f) * sd * 0.9f : 0; } };

/** LaMa on picture k → fill i. 0 = fine */
JF(jint, run)(JNIEnv *, jclass, jlong h, jint k, jint i) {
    auto *j = (Job *) h;
    const int w = j->cw, hh = j->ch; const size_t a = (size_t) w * hh; const Frame &f = j->f[k];
    std::vector<float> src(a * 3), big;
    for (int y = 0; y < hh; y++) for (int x = 0; x < w; x++) { float c[3]; j->rgb(f, j->cx + x, j->cy + y, c); for (int q = 0; q < 3; q++) src[q * a + y * w + x] = c[q]; }
    if (int r = paint(src, w, hh, j->small, j->n, big)) return r;
    const float sd = w / (float) j->n > 1.3f ? grain(src, w, hh, j->ring) : 0; Noise noise;
    Fill &o = j->fill[i]; o.y.resize(a); o.u.resize(a); o.v.resize(a);
    for (size_t p = 0; p < a; p++) {
        if (!j->soft[p]) continue;
        float g = noise(sd), c[3] = {big[p] + g, big[a + p] + g, big[2 * a + p] + g};
        for (float &v : c) v = std::min(255.f, std::max(0.f, v));
        j->yuv(c, o.y[p], o.u[p], o.v[p]);
    }
    return 0;
}

// ---- for RealBackground (realbg.cpp, another library): the crop as plain RGB in buffers ----
/** the crop of the real-background way: soft only */
JF(void, region)(JNIEnv *env, jclass, jlong h, jintArray crop, jbyteArray soft) {
    auto *j = (Job *) h; jint c[4]; env->GetIntArrayRegion(crop, 0, 4, c); j->cx = c[0]; j->cy = c[1]; j->cw = c[2]; j->ch = c[3]; j->soft = bytes(env, soft); j->softBox();
}
JF(void, regionOut)(JNIEnv *env, jclass, jlong h, jint k, jobject rgb) {
    auto *j = (Job *) h; auto *d = (u8 *) env->GetDirectBufferAddress(rgb);
    for (int y = 0; y < j->ch; y++) for (int x = 0; x < j->cw; x++, d += 3) { float c[3]; j->rgb(j->f[k], j->cx + x, j->cy + y, c); d[0] = cl(c[0]); d[1] = cl(c[1]); d[2] = cl(c[2]); }
}
JF(void, regionIn)(JNIEnv *env, jclass, jlong h, jint i, jobject rgb) {
    auto *j = (Job *) h; auto *d = (const u8 *) env->GetDirectBufferAddress(rgb); size_t a = (size_t) j->cw * j->ch; Fill &o = j->fill[i]; o.y.resize(a); o.u.resize(a); o.v.resize(a);
    for (size_t p = 0; p < a; p++, d += 3) if (j->soft[p]) { float c[3] = {(float) d[0], (float) d[1], (float) d[2]}; j->yuv(c, o.y[p], o.u[p], o.v[p]); }
}
// ---- and when it works on the GPU (bggpu.h): where picture k is, how its colours are, and the filled box back ----
JF(void, planes)(JNIEnv *env, jclass, jlong h, jint k, jlongArray o) { auto &f = ((Job *) h)->f[k]; jlong a[2] = {(jlong) f.y.data(), (jlong) f.uv.data()}; env->SetLongArrayRegion(o, 0, 2, a); }
JF(void, colours)(JNIEnv *env, jclass, jlong h, jfloatArray o) { auto *j = (Job *) h; jfloat a[5] = {j->kr, j->kb, j->y0, j->ys, j->cs}; env->SetFloatArrayRegion(o, 0, 5, a); }
/** yuv: 4 bytes a pixel of box (x, y, w, h in the crop) */
JF(void, boxIn)(JNIEnv *env, jclass, jlong h, jint i, jobject yuv, jintArray box) {
    auto *j = (Job *) h; auto *d = (const u8 *) env->GetDirectBufferAddress(yuv); jint b[4]; env->GetIntArrayRegion(box, 0, 4, b); size_t a = (size_t) j->cw * j->ch; Fill &o = j->fill[i]; o.y.resize(a); o.u.resize(a); o.v.resize(a);
    for (int y = 0; y < b[3]; y++) { size_t p = (size_t) (b[1] + y) * j->cw + b[0]; for (int x = 0; x < b[2]; x++, p++, d += 4) { o.y[p] = d[0]; o.u[p] = d[1]; o.v[p] = d[2]; } }
}
/** LaMa draws the hole (255) of an RGB picture w x h in place, looking at what's close round it, at side n */
JF(jint, draw)(JNIEnv *env, jclass, jobject rgb, jobject hole, jint w, jint h, jint n) {
    auto *d = (u8 *) env->GetDirectBufferAddress(rgb); auto *m = (const u8 *) env->GetDirectBufferAddress(hole);
    int x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) if (m[y * w + x]) { x0 = std::min(x0, x); x1 = std::max(x1, x); y0 = std::min(y0, y); y1 = std::max(y1, y); }
    if (x1 < 0) return 0;
    const int side = std::max(512, (int) (1.8 * std::max(x1 - x0 + 1, y1 - y0 + 1))), cw = std::min<int>(w, side), ch = std::min<int>(h, side);
    const int cx = std::max(0, std::min(w - cw, (x0 + x1 + 1 - cw) / 2)), cy = std::max(0, std::min(h - ch, (y0 + y1 + 1 - ch) / 2)); const size_t a = (size_t) cw * ch;
    std::vector<float> src(a * 3), big; std::vector<u8> small(n * n, 0), near(a, 0), part(a);
    for (int y = 0; y < ch; y++) for (int x = 0; x < cw; x++) {
        size_t p = (size_t) y * cw + x, q = (size_t) (cy + y) * w + cx + x; for (int c = 0; c < 3; c++) src[c * a + p] = d[q * 3 + c];
        if (m[q]) { part[p] = 255; small[(size_t) (y * n / ch) * n + x * n / cw] = 255; }
    }
    if (cw < n || ch < n) for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) if (part[(size_t) (y * ch / n) * cw + x * cw / n]) small[y * n + x] = 255; // (going up: no gaps)
    for (int y = 0; y < ch; y++) for (int x = 0; x < cw; x++) if (part[(size_t) y * cw + x]) for (int v : {-10, 0, 10}) for (int u : {-10, 0, 10}) { int X = x + u, Y = y + v; if (X >= 0 && Y >= 0 && X < cw && Y < ch && !part[(size_t) Y * cw + X]) near[(size_t) Y * cw + X] = 1; }
    if (int r = paint(src, cw, ch, small, n, big)) return r;
    const float sd = cw / (float) n > 1.3f ? grain(src, cw, ch, near) : 0; Noise noise;
    for (size_t p = 0; p < a; p++) if (part[p]) { float g = noise(sd); size_t q = (cy + p / cw) * w + cx + p % cw; for (int c = 0; c < 3; c++) d[q * 3 + c] = cl(big[c * a + p] + g); }
    return 0;
}

/** Picture k with fill i over it (i < 0: as it is) → the encoder's picture. geo: y row, uv row, uv pixel */
JF(void, put)(JNIEnv *env, jclass, jlong h, jint k, jint i, jobject y, jobject u, jobject v, jintArray geo) {
    auto *j = (Job *) h; Frame &f = j->f[k]; jint g[3]; env->GetIntArrayRegion(geo, 0, 3, g); const int W = j->W;
    if (i >= 0) {
        const Fill &o = j->fill[i];
        // chroma: the mean of the four pixels that share it
        std::vector<float> acc; int x0 = W, y0 = j->H, x1 = -1, y1 = -1;
        for (int q = j->sy0; q < j->sy1; q++) for (int x = j->sx0, p = q * j->cw + x; x < j->sx1; x++, p++) if (j->soft[p]) { int a, b; j->at(j->cx + x, j->cy + q, a, b); x0 = std::min(x0, a); x1 = std::max(x1, a); y0 = std::min(y0, b); y1 = std::max(y1, b); }
        x0 /= 2; y0 /= 2; x1 /= 2; y1 /= 2; const int cw = x1 - x0 + 1, ch = y1 - y0 + 1;
        if (cw > 0 && ch > 0) {
            acc.assign((size_t) cw * ch * 3, 0.f);
            for (int q = j->sy0; q < j->sy1; q++) for (int x = j->sx0, p = q * j->cw + x; x < j->sx1; x++, p++) {
                if (!j->soft[p]) continue;
                int a, b; j->at(j->cx + x, j->cy + q, a, b); float s = j->soft[p] / 255.f;
                u8 &Y = f.y[(size_t) b * W + a]; Y = cl(Y + (o.y[p] - Y) * s);
                if (b / 2 >= j->H / 2 || a / 2 >= W / 2) continue;
                float *c = &acc[((size_t) (b / 2 - y0) * cw + a / 2 - x0) * 3]; c[0] += s / 4; c[1] += o.u[p] * s / 4; c[2] += o.v[p] * s / 4;
            }
            for (int b = 0; b < ch; b++) for (int a = 0; a < cw; a++) {
                const float *c = &acc[((size_t) b * cw + a) * 3]; if (c[0] == 0) continue;
                u8 *d = &f.uv[(size_t) (b + y0) * W + 2 * (a + x0)]; d[0] = cl(d[0] * (1 - c[0]) + c[1]); d[1] = cl(d[1] * (1 - c[0]) + c[2]);
            }
        }
    }
    auto *Y = (u8 *) env->GetDirectBufferAddress(y), *U = (u8 *) env->GetDirectBufferAddress(u), *V = (u8 *) env->GetDirectBufferAddress(v);
    for (int r = 0; r < j->H; r++) memcpy(Y + (size_t) r * g[0], &f.y[(size_t) r * W], W);
    // (NV12, what the phones' encoders take: whole rows at once)
    if (g[2] == 2 && V == U + 1) { for (int r = 0; r < j->H / 2; r++) { const u8 *s = &f.uv[(size_t) r * W]; memcpy(U + (size_t) r * g[1], s, W - 1); V[(size_t) r * g[1] + W - 2] = s[W - 1]; } return; }
    for (int r = 0; r < j->H / 2; r++) { const u8 *s = &f.uv[(size_t) r * W]; u8 *a = U + (size_t) r * g[1], *b = V + (size_t) r * g[1]; for (int x = 0; x < W / 2; x++) { a[x * g[2]] = s[2 * x]; b[x * g[2]] = s[2 * x + 1]; } }
}
