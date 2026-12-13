// «Cámara lenta fluida» done natively on Android (docs/agents/native-engine.md, "Cámara lenta fluida, all native").
// SmoothSlow.java decodes / encodes with MediaCodec; this file does the picture work of src/ai/interp.worker.ts:
// YUV → RGB (rotated to the displayed orientation), the small pictures for the model, the shot-cut check, RIFE on the
// GPU (ncnn + Vulkan, the fixed-size rife_l / rife_p box, black padding right / bottom), and the full-size detail pass
// (the real frames' detail put back where the picture doesn't move), then RGB → YUV into the encoder's buffer.
// Resizing is a separable Mitchell cubic (what Chrome's canvas uses for imageSmoothingQuality 'high'), wider when
// shrinking so it averages the pixels it covers.
#include <jni.h>
#include <net.h>
#include <gpu.h>
#include <command.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <thread>
#include <vector>

struct Model { ncnn::Net net; }; // same as leogpu.cpp

namespace {

template <class F> void par(int n, F f) {
    int T = std::max(1, std::min(4, n));
    if (T == 1) { for (int i = 0; i < n; i++) f(i); return; }
    std::vector<std::thread> ts;
    for (int k = 0; k < T; k++)
        ts.emplace_back([&, k] { for (int i = k * n / T; i < (k + 1) * n / T; i++) f(i); });
    for (auto &t : ts) t.join();
}

inline uint8_t u8(float v) { return (uint8_t) std::min(255.f, std::max(0.f, std::nearbyint(v))); }

float mitchell(float x) {
    x = std::fabs(x);
    const float B = 1.f / 3, C = 1.f / 3;
    if (x < 1) return ((12 - 9 * B - 6 * C) * x * x * x + (-18 + 12 * B + 6 * C) * x * x + (6 - 2 * B)) / 6;
    if (x < 2) return ((-B - 6 * C) * x * x * x + (6 * B + 30 * C) * x * x + (-12 * B - 48 * C) * x + (8 * B + 24 * C)) / 6;
    return 0;
}

/** weights of one axis: output i reads inputs first[i]… with w[i] */
struct Axis {
    std::vector<int> first, count;
    std::vector<float> w;
    int taps = 0;
    void make(int in, int out) {
        float scale = (float) in / out, sup = 2 * std::max(1.f, scale);
        taps = (int) std::ceil(sup) * 2 + 1;
        first.resize(out); count.resize(out); w.assign((size_t) out * taps, 0);
        for (int i = 0; i < out; i++) {
            float c = (i + 0.5f) * scale - 0.5f;
            int a = (int) std::floor(c - sup) + 1, b = (int) std::floor(c + sup);
            a = std::max(a, 0); b = std::min(b, in - 1);
            float sum = 0, f = std::max(1.f, scale);
            int n = 0;
            for (int j = a; j <= b && n < taps; j++, n++) sum += w[(size_t) i * taps + n] = mitchell((j - c) / f);
            for (int k = 0; k < n; k++) w[(size_t) i * taps + k] /= sum;
            first[i] = a; count[i] = n;
        }
    }
};

/** C-channel 8-bit picture iw×ih → ow×oh (copy when the size is the same) */
struct Resizer {
    int iw = 0, ih = 0, ow = 0, oh = 0;
    Axis x, y;
    std::vector<float> tmp;
    void make(int a, int b, int c, int d) { iw = a; ih = b; ow = c; oh = d; x.make(iw, ow); y.make(ih, oh); }
    void run(const uint8_t *src, uint8_t *dst, int C) {
        if (iw == ow && ih == oh) { std::copy(src, src + (size_t) iw * ih * C, dst); return; }
        tmp.resize((size_t) ow * ih * C);
        par(ih, [&](int r) {
            const uint8_t *s = src + (size_t) r * iw * C;
            float *t = tmp.data() + (size_t) r * ow * C;
            for (int i = 0; i < ow; i++) {
                const float *w = &x.w[(size_t) i * x.taps];
                const uint8_t *p = s + (size_t) x.first[i] * C;
                for (int c = 0; c < C; c++) {
                    float v = 0;
                    for (int k = 0; k < x.count[i]; k++) v += w[k] * p[k * C + c];
                    t[i * C + c] = v;
                }
            }
        });
        par(oh, [&](int r) {
            const float *w = &y.w[(size_t) r * y.taps];
            uint8_t *d = dst + (size_t) r * ow * C;
            int f = y.first[r], n = y.count[r];
            for (int i = 0; i < ow * C; i++) {
                float v = 0;
                for (int k = 0; k < n; k++) v += w[k] * tmp[(size_t) (f + k) * ow * C + i];
                d[i] = u8(v);
            }
        });
    }
};

struct Smooth {
    Model *m = nullptr;
    int W = 0, H = 0, w = 0, h = 0, mw = 0, mh = 0;
    bool small = false;
    int cur = 0;
    std::vector<uint8_t> full[2], lo[2]; // RGB, full display size / model size
    std::vector<uint8_t> upA, upB, still, upLo, out;
    std::vector<uint8_t> mask, loOut;
    ncnn::Mat input;
    // the model input stays on the GPU for all the frames of one pair (uploaded once, not once per frame)
    const ncnn::VulkanDevice *dev = nullptr;
    ncnn::VkAllocator *blob = nullptr, *staging = nullptr;
    ncnn::VkMat inGpu;
    bool onGpu = false;
    Resizer down, up, up1;
};

struct Planes { uint8_t *y, *u, *v; int yRow, uvRow, uvPix; };

Planes planes(JNIEnv *env, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix) {
    return { (uint8_t *) env->GetDirectBufferAddress(y), (uint8_t *) env->GetDirectBufferAddress(u),
             (uint8_t *) env->GetDirectBufferAddress(v), yRow, uvRow, uvPix };
}

} // namespace

extern "C" {

JNIEXPORT jlong JNICALL
Java_app_orion_editor_SmoothSlow_smOpen(JNIEnv *, jclass, jlong net, jint W, jint H, jint bw, jint bh) {
    auto *s = new Smooth();
    s->m = (Model *) net;
    s->W = W; s->H = H; s->mw = bw; s->mh = bh;
    double k = std::min(1.0, std::min((double) bw / W, (double) bh / H));
    s->w = std::max(2, (int) std::lround(W * k));
    s->h = std::max(2, (int) std::lround(H * k));
    s->small = k < 1;
    s->dev = s->m->net.vulkan_device();
    if (s->dev) { s->blob = s->dev->acquire_blob_allocator(); s->staging = s->dev->acquire_staging_allocator(); }
    for (int i = 0; i < 2; i++) { s->full[i].resize((size_t) W * H * 3); s->lo[i].resize((size_t) s->w * s->h * 3); }
    s->down.make(W, H, s->w, s->h);
    s->up.make(s->w, s->h, W, H);
    s->up1.make(s->w, s->h, W, H);
    s->out.resize((size_t) W * H * 3);
    if (s->small) {
        s->upA.resize((size_t) W * H * 3); s->upB.resize((size_t) W * H * 3); s->upLo.resize((size_t) W * H * 3);
        s->still.resize((size_t) W * H); s->mask.resize((size_t) s->w * s->h); s->loOut.resize((size_t) s->w * s->h * 3);
    }
    return (jlong) s;
}

/**
 * A decoded frame (YUV 4:2:0, any strides; coded cw×ch, crop at cx, cy; `rot` = degrees clockwise to display it) →
 * the next slot (`next` = keep the previous frame, else overwrite the current one).
 */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smPush(JNIEnv *env, jclass, jlong h, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix,
                                        jint cw, jint ch, jint cx, jint cy, jint rot, jboolean bt709, jboolean next) {
    auto *s = (Smooth *) h;
    Planes p = planes(env, y, u, v, yRow, uvRow, uvPix);
    if (next) s->cur ^= 1;
    uint8_t *dst = s->full[s->cur].data();
    const int W = s->W, H = s->H;
    // limited range; BT.709 for HD footage, BT.601 when the decoder says so
    const float kr = bt709 ? 1.793f : 1.596f, kgu = bt709 ? 0.213f : 0.392f, kgv = bt709 ? 0.533f : 0.813f, kb = bt709 ? 2.112f : 2.017f;
    par(H, [&](int dy) {
        uint8_t *o = dst + (size_t) dy * W * 3;
        for (int dx = 0; dx < W; dx++) {
            int x, yy;
            switch (rot) {
                case 90: x = dy; yy = ch - 1 - dx; break;
                case 180: x = cw - 1 - dx; yy = ch - 1 - dy; break;
                case 270: x = cw - 1 - dy; yy = dx; break;
                default: x = dx; yy = dy;
            }
            x = std::min(cw - 1, std::max(0, x)) + cx;
            yy = std::min(ch - 1, std::max(0, yy)) + cy;
            float Y = 1.164f * (p.y[(size_t) yy * p.yRow + x] - 16);
            size_t ci = (size_t) (yy >> 1) * p.uvRow + (size_t) (x >> 1) * p.uvPix;
            float U = p.u[ci] - 128.f, V = p.v[ci] - 128.f;
            o[dx * 3] = u8(Y + kr * V);
            o[dx * 3 + 1] = u8(Y - kgu * U - kgv * V);
            o[dx * 3 + 2] = u8(Y + kb * U);
        }
    });
    s->down.run(dst, s->lo[s->cur].data(), 3);
}

/** The previous frame → the current one: 1 = different shots (no frames invented), 0 = ready for smInterp. */
JNIEXPORT jint JNICALL
Java_app_orion_editor_SmoothSlow_smPrep(JNIEnv *, jclass, jlong h) {
    auto *s = (Smooth *) h;
    const uint8_t *pa = s->lo[s->cur ^ 1].data(), *pb = s->lo[s->cur].data();
    const int n = s->w * s->h;
    double diff = 0;
    for (int i = 0; i < n * 3; i++) diff += std::abs(pa[i] - pb[i]);
    if (diff / (n * 3 * 255.0) > 0.22) return 1;
    const int mw = s->mw, mh = s->mh, w = s->w;
    s->input.create(mw, mh, 6);
    s->input.fill(0.f);
    par(s->h, [&](int y) {
        for (int x = 0; x < w; x++) {
            int i = y * w + x, j = y * mw + x;
            for (int c = 0; c < 3; c++) {
                s->input.channel(c)[j] = pa[i * 3 + c] / 255.f;
                s->input.channel(3 + c)[j] = pb[i * 3 + c] / 255.f;
            }
        }
    });
    s->onGpu = false;
    if (s->dev) {
        ncnn::Option opt = s->m->net.opt;
        opt.blob_vkallocator = s->blob;
        opt.workspace_vkallocator = s->blob;
        opt.staging_vkallocator = s->staging;
        ncnn::VkCompute cmd(s->dev);
        cmd.record_upload(s->input, s->inGpu, opt);
        s->onGpu = cmd.submit_and_wait() == 0 && !s->inGpu.empty();
    }
    if (s->small) {
        s->up.run(pa, s->upA.data(), 3);
        s->up.run(pb, s->upB.data(), 3);
        for (int i = 0; i < n; i++) {
            int d = std::max({std::abs(pa[i * 3] - pb[i * 3]), std::abs(pa[i * 3 + 1] - pb[i * 3 + 1]), std::abs(pa[i * 3 + 2] - pb[i * 3 + 2])});
            s->mask[i] = (uint8_t) std::max(0, std::min(255, 255 - (d - 6) * 16)); // ≤ 6 levels: still; ≥ 22: moving
        }
        s->up1.run(s->mask.data(), s->still.data(), 1);
    }
    return 0;
}

/** The frame at `t` (0…1) between the previous and the current one → the output slot. 0 = ok. */
JNIEXPORT jint JNICALL
Java_app_orion_editor_SmoothSlow_smInterp(JNIEnv *, jclass, jlong h, jfloat t) {
    auto *s = (Smooth *) h;
    ncnn::Extractor ex = s->m->net.create_extractor();
    ncnn::Mat ts(1, 1, 1);
    ts[0] = t;
    if (s->onGpu) ex.set_blob_vkallocator(s->blob);
    if ((s->onGpu ? ex.input("in0", s->inGpu) : ex.input("in0", s->input)) != 0 || ex.input("in1", ts) != 0) return -1;
    ncnn::Mat o;
    if (ex.extract("out0", o) != 0 || o.empty() || o.c < 3) return -2;
    const int w = s->w, mw = o.w, W = s->W, H = s->H;
    uint8_t *lo = s->small ? s->loOut.data() : s->out.data();
    par(s->h, [&](int y) {
        for (int x = 0; x < w; x++) {
            int i = y * w + x, j = y * mw + x;
            for (int c = 0; c < 3; c++) lo[i * 3 + c] = u8(o.channel(c)[j] * 255.f); // rounded, as the bridge's bytes
        }
    });
    if (!s->small) return 0;
    s->up.run(lo, s->out.data(), 3);
    const float ta = 1 - t;
    uint8_t *px = s->out.data();
    const uint8_t *A = s->full[s->cur ^ 1].data(), *B = s->full[s->cur].data(), *uA = s->upA.data(), *uB = s->upB.data(), *st = s->still.data();
    par(H, [&](int y) {
        for (int x = 0; x < W; x++) {
            size_t p = (size_t) y * W + x;
            float k = st[p] / 255.f;
            if (k <= 0) continue;
            for (int c = 0; c < 3; c++) {
                size_t i = p * 3 + c;
                px[i] = u8(px[i] + k * (ta * (A[i] - uA[i]) + t * (B[i] - uB[i])));
            }
        }
    });
    return 0;
}

/** which: 0 = previous real frame, 1 = current real frame, 2 = invented frame → the encoder's YUV 4:2:0 (BT.709 limited) */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smWrite(JNIEnv *env, jclass, jlong h, jint which, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix) {
    auto *s = (Smooth *) h;
    Planes p = planes(env, y, u, v, yRow, uvRow, uvPix);
    const uint8_t *src = which == 2 ? s->out.data() : s->full[which == 0 ? s->cur ^ 1 : s->cur].data();
    const int W = s->W, H = s->H;
    par(H / 2, [&](int r) {
        for (int dy = 0; dy < 2; dy++) {
            const uint8_t *q = src + (size_t) (2 * r + dy) * W * 3;
            uint8_t *o = p.y + (size_t) (2 * r + dy) * p.yRow;
            for (int x = 0; x < W; x++) o[x] = u8(16 + 0.1826f * q[x * 3] + 0.6142f * q[x * 3 + 1] + 0.0620f * q[x * 3 + 2]);
        }
        const uint8_t *q0 = src + (size_t) (2 * r) * W * 3, *q1 = q0 + (size_t) W * 3;
        for (int x = 0; x < W / 2; x++) {
            float R = 0, G = 0, B = 0;
            for (int k = 0; k < 2; k++) {
                const uint8_t *a = q0 + (2 * x + k) * 3, *b = q1 + (2 * x + k) * 3;
                R += a[0] + b[0]; G += a[1] + b[1]; B += a[2] + b[2];
            }
            R /= 4; G /= 4; B /= 4;
            size_t ci = (size_t) r * p.uvRow + (size_t) x * p.uvPix;
            p.u[ci] = u8(128 - 0.1006f * R - 0.3386f * G + 0.4392f * B);
            p.v[ci] = u8(128 + 0.4392f * R - 0.3989f * G - 0.0403f * B);
        }
    });
}

JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smFree(JNIEnv *, jclass, jlong h) {
    auto *s = (Smooth *) h;
    s->inGpu.release();
    if (s->blob) s->dev->reclaim_blob_allocator(s->blob);
    if (s->staging) s->dev->reclaim_staging_allocator(s->staging);
    delete s;
}

}
