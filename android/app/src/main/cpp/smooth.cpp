// «Cámara lenta fluida» done natively on Android (docs/agents/native-engine.md, "Cámara lenta fluida, all native").
// SmoothSlow.java decodes / encodes with MediaCodec; this file does the picture work of src/ai/interp.worker.ts:
// the frames kept in the video's own YUV turned to the display orientation (real frames go to the encoder untouched),
// small RGB pictures for the model, the shot-cut check, RIFE (ncnn,
// a small box, black padding right / bottom) on worker threads — one on the GPU (Vulkan, fp16) and one on the CPU, so
// both work at once and the CPU starts while the GPU is still loading — and the full-size detail pass (the real frames'
// detail put back where the picture doesn't move), done plane by plane straight into the encoder's YUV buffer.
// Resizing is a separable Mitchell cubic (what Chrome's canvas uses for imageSmoothingQuality 'high'), wider when
// shrinking so it averages the pixels it covers.
#include <jni.h>
#include <net.h>
#include <gpu.h>
#include <command.h>
#include <cpu.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <condition_variable>
#include <map>
#include <memory>
#include <mutex>
#include <atomic>
#include <thread>
#include <vector>

struct Model { ncnn::Net net; };

// time spent in each step of one job (ms), logged when it ends
#include <android/log.h>
#include <chrono>
static double T_[8];
static double nowMs() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); } // same as leogpu.cpp

namespace {

/**
 * f(0…n−1) on all the cores. Rows are taken a few at a time from a shared counter, so the slow little cores and the
 * cores busy with the model on the CPU just do fewer of them (an even split waited for the slowest one).
 */
template <class F> void par(int n, F f) {
    static const int cores = std::max(2, std::min(8, (int) std::thread::hardware_concurrency()));
    int T = std::max(1, std::min(cores, n));
    if (T == 1) { for (int i = 0; i < n; i++) f(i); return; }
    const int chunk = std::max(1, n / (T * 8));
    std::atomic<int> next{0};
    auto run = [&] {
        for (int i; (i = next.fetch_add(chunk)) < n;)
            for (int k = i, e = std::min(n, i + chunk); k < e; k++) f(k);
    };
    std::vector<std::thread> ts;
    for (int k = 1; k < T; k++) ts.emplace_back(run);
    run();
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
    // big reductions (1080p → the model box is ÷5.6): a k×k average first, then the Mitchell pass on a picture
    // k² times smaller (the wide Mitchell kernel over the full picture cost ~50 ms a frame on the S22)
    int k = 1, bw = 0, bh = 0, fw = 0, fh = 0;
    std::vector<uint8_t> boxed;
    void make(int a, int b, int c, int d) {
        fw = a; fh = b;
        k = std::max(1, (int) std::floor(std::min((double) a / c, (double) b / d) / 1.25));
        bw = a / k; bh = b / k;
        iw = bw; ih = bh; ow = c; oh = d; x.make(iw, ow); y.make(ih, oh);
    }
    void run(const uint8_t *src0, uint8_t *dst, int C) {
        const uint8_t *src = src0;
        if (k > 1) {
            boxed.resize((size_t) bw * bh * C);
            const int kk = k, area = k * k, FW = fw;
            par(bh, [&](int r) {
                uint8_t *o = boxed.data() + (size_t) r * bw * C;
                for (int i = 0; i < bw; i++)
                    for (int c = 0; c < C; c++) {
                        int sum = 0;
                        for (int dy = 0; dy < kk; dy++) {
                            const uint8_t *row = src0 + ((size_t) (r * kk + dy) * FW + (size_t) i * kk) * C + c;
                            for (int dx = 0; dx < kk; dx++) sum += row[dx * C];
                        }
                        o[i * C + c] = (uint8_t) ((sum + area / 2) / area);
                    }
            });
            src = boxed.data();
        }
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


/** limited-range RGB → YUV with the source's own matrix (the real frames are copied untouched, so these must match) */
inline void rgbToYuv(float R, float G, float B, bool bt709, uint8_t &Y, uint8_t &U, uint8_t &V) {
    if (bt709) {
        Y = u8(16 + 0.1826f * R + 0.6142f * G + 0.0620f * B);
        U = u8(128 - 0.1006f * R - 0.3386f * G + 0.4392f * B);
        V = u8(128 + 0.4392f * R - 0.3989f * G - 0.0403f * B);
    } else {
        Y = u8(16 + 0.2568f * R + 0.5041f * G + 0.0979f * B);
        U = u8(128 - 0.1482f * R - 0.2910f * G + 0.4392f * B);
        V = u8(128 + 0.4392f * R - 0.3678f * G - 0.0714f * B);
    }
}

/** One pair of real frames (ring slots a → b) and the in-between moments to invent. */
struct Job {
    int a = 0, b = 0;
    std::vector<float> ts;
    std::vector<std::vector<uint8_t>> lo; // the model's picture per moment, model size: Y, U, V planes of w×h each
    std::vector<uint8_t> mask;            // 255 = still (detail of the real frames kept), 0 = moving
    int state = 0, err = 0;               // 0 waiting, 1 running, 2 done
};

struct Smooth;

/** A model on its own thread (the GPU one, or the CPU one): takes the next waiting pair. */
struct Worker {
    Model *m = nullptr;
    bool gpu = false;
    const ncnn::VulkanDevice *dev = nullptr;
    ncnn::VkAllocator *blob = nullptr, *staging = nullptr;
    ncnn::Mat input;
    ncnn::VkMat inGpu;
    std::thread th;
    int done = 0;
    double ms = 0;
};

struct Smooth {
    int W = 0, H = 0, w = 0, h = 0, mw = 0, mh = 0, R = 0;
    bool small = false;
    // ring of real frames, all in the video's own YUV (no RGB at full size): Y W×H + U, V (W/2)×(H/2); the small
    // pictures: RGB w×h for the model and Y, U, V planes of w×h each for the detail pass
    std::vector<std::vector<uint8_t>> fy_, fu, fv, lo, ly;
    bool bt709 = true;
    Resizer downY, downC;
    // bilinear lookup from the full size (and the chroma size) into the model-size pictures
    std::vector<int> x0, y0, cx0, cy0;
    std::vector<float> fx, fy, cfx, cfy;
    std::mutex mu;
    std::condition_variable cv;
    std::map<int, std::unique_ptr<Job>> jobs;
    std::vector<std::unique_ptr<Worker>> workers;
    int next = 0;
    bool stop = false;
};

struct Planes { uint8_t *y, *u, *v; int yRow, uvRow, uvPix; };

Planes planes(JNIEnv *env, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix) {
    return { (uint8_t *) env->GetDirectBufferAddress(y), (uint8_t *) env->GetDirectBufferAddress(u),
             (uint8_t *) env->GetDirectBufferAddress(v), yRow, uvRow, uvPix };
}

/** the model for one job, on this worker's engine (no lock held: reads only ring slots the Java side keeps) */
int runJob(Smooth *s, Worker *wk, Job *j) {
    const uint8_t *pa = s->lo[j->a].data(), *pb = s->lo[j->b].data();
    const int mw = s->mw, mh = s->mh, w = s->w, n = s->w * s->h;
    wk->input.create(mw, mh, 6);
    wk->input.fill(0.f);
    for (int y = 0; y < s->h; y++)
        for (int x = 0; x < w; x++) {
            int i = y * w + x, k = y * mw + x;
            for (int c = 0; c < 3; c++) {
                wk->input.channel(c)[k] = pa[i * 3 + c] / 255.f;
                wk->input.channel(3 + c)[k] = pb[i * 3 + c] / 255.f;
            }
        }
    j->mask.resize(n);
    for (int i = 0; i < n; i++) {
        int d = std::max({std::abs(pa[i * 3] - pb[i * 3]), std::abs(pa[i * 3 + 1] - pb[i * 3 + 1]), std::abs(pa[i * 3 + 2] - pb[i * 3 + 2])});
        j->mask[i] = (uint8_t) std::max(0, std::min(255, 255 - (d - 6) * 16)); // ≤ 6 levels: still; ≥ 22: moving
    }
    bool onGpu = false;
    if (wk->gpu && wk->dev) {
        // the model input goes to the GPU once for all the moments of the pair
        ncnn::Option opt = wk->m->net.opt;
        opt.blob_vkallocator = wk->blob;
        opt.workspace_vkallocator = wk->blob;
        opt.staging_vkallocator = wk->staging;
        ncnn::VkCompute cmd(wk->dev);
        cmd.record_upload(wk->input, wk->inGpu, opt);
        onGpu = cmd.submit_and_wait() == 0 && !wk->inGpu.empty();
    }
    j->lo.assign(j->ts.size(), {});
    for (size_t p = 0; p < j->ts.size(); p++) {
        ncnn::Extractor ex = wk->m->net.create_extractor();
        ncnn::Mat ts(1, 1, 1);
        ts[0] = j->ts[p];
        if (onGpu) ex.set_blob_vkallocator(wk->blob);
        if ((onGpu ? ex.input("in0", wk->inGpu) : ex.input("in0", wk->input)) != 0 || ex.input("in1", ts) != 0) return -1;
        ncnn::Mat o;
        if (ex.extract("out0", o) != 0 || o.empty() || o.c < 3) return -2;
        auto &lo = j->lo[p];
        lo.resize((size_t) n * 3);
        const int ow = o.w;
        for (int y = 0; y < s->h; y++)
            for (int x = 0; x < w; x++) {
                int i = y * w + x, k = y * ow + x;
                float R = u8(o.channel(0)[k] * 255.f), G = u8(o.channel(1)[k] * 255.f), B = u8(o.channel(2)[k] * 255.f);
                rgbToYuv(R, G, B, s->bt709, lo[i], lo[n + i], lo[2 * n + i]);
            }
    }
    return 0;
}

void workLoop(Smooth *s, Worker *wk) {
    for (;;) {
        Job *j = nullptr;
        {
            std::unique_lock<std::mutex> l(s->mu);
            // with the GPU there, the CPU model only helps when pairs pile up (otherwise it just slows the main thread)
            s->cv.wait(l, [&] {
                if (s->stop) return true;
                int waiting = 0;
                for (auto &e : s->jobs) if (e.second->state == 0) waiting++;
                bool gpuThere = false;
                for (auto &w : s->workers) gpuThere |= w->gpu;
                return waiting > (wk->gpu || !gpuThere ? 0 : 2);
            });
            if (s->stop) return;
            for (auto &e : s->jobs) if (e.second->state == 0) { j = e.second.get(); break; } // oldest first
            j->state = 1;
        }
        double t0 = nowMs();
        int r = runJob(s, wk, j);
        {
            std::lock_guard<std::mutex> l(s->mu);
            wk->ms += nowMs() - t0;
            wk->done++;
            j->err = r;
            j->state = 2;
        }
        s->cv.notify_all();
    }
}

} // namespace

extern "C" {

/** RIFE for this job: engine 0 = GPU fp32, 1 = GPU fp16, 2 = CPU (big cores, fp16 arithmetic where the CPU has it). */
JNIEXPORT jlong JNICALL
Java_app_orion_editor_SmoothSlow_smLoad(JNIEnv *env, jclass, jstring param, jstring bin, jint engine) {
    if (engine < 2 && ncnn::get_gpu_count() == 0) return 0;
    auto *m = new Model();
    const bool gpu = engine < 2, half = engine >= 1;
    m->net.opt.use_vulkan_compute = gpu;
    m->net.opt.use_fp16_packed = half;
    m->net.opt.use_fp16_storage = half;
    m->net.opt.use_fp16_arithmetic = half;
    if (!gpu) m->net.opt.num_threads = std::max(1, std::min(4, ncnn::get_big_cpu_count()));
    const char *p = env->GetStringUTFChars(param, nullptr);
    const char *b = env->GetStringUTFChars(bin, nullptr);
    int ok = m->net.load_param(p) == 0 && m->net.load_model(b) == 0;
    env->ReleaseStringUTFChars(param, p);
    env->ReleaseStringUTFChars(bin, b);
    if (!ok) { delete m; return 0; }
    return (jlong) m;
}

/** A job: full display size W×H (even), model box bw×bh, `ring` real frames kept. */
JNIEXPORT jlong JNICALL
Java_app_orion_editor_SmoothSlow_smOpen(JNIEnv *, jclass, jint W, jint H, jint bw, jint bh, jint ring) {
    auto *s = new Smooth();
    s->W = W; s->H = H; s->mw = bw; s->mh = bh; s->R = ring;
    double k = std::min(1.0, std::min((double) bw / W, (double) bh / H));
    s->w = std::max(2, (int) std::lround(W * k));
    s->h = std::max(2, (int) std::lround(H * k));
    s->small = k < 1;
    const size_t n = (size_t) s->w * s->h;
    s->fy_.resize(ring); s->fu.resize(ring); s->fv.resize(ring); s->lo.resize(ring); s->ly.resize(ring);
    for (int i = 0; i < ring; i++) {
        s->fy_[i].resize((size_t) W * H); s->fu[i].resize((size_t) W * H / 4); s->fv[i].resize((size_t) W * H / 4);
        s->lo[i].resize(n * 3); s->ly[i].resize(n * 3);
    }
    s->downY.make(W, H, s->w, s->h);
    s->downC.make(W / 2, H / 2, s->w, s->h);
    auto lut = [](int nn, int m, std::vector<int> &i0, std::vector<float> &f) {
        i0.resize(nn); f.resize(nn);
        for (int i = 0; i < nn; i++) {
            float c = std::min((float) m - 1, std::max(0.f, (i + 0.5f) * m / nn - 0.5f));
            i0[i] = std::min(m - 2, (int) c);
            f[i] = c - i0[i];
        }
    };
    lut(W, s->w, s->x0, s->fx);
    lut(H, s->h, s->y0, s->fy);
    lut(W / 2, s->w, s->cx0, s->cfx);
    lut(H / 2, s->h, s->cy0, s->cfy);
    return (jlong) s;
}

/** Adds a model (smLoad) as one more worker; can come while the job is already running (the GPU loads slowly). */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smAddNet(JNIEnv *, jclass, jlong h, jlong net) {
    auto *s = (Smooth *) h;
    auto wk = std::make_unique<Worker>();
    wk->m = (Model *) net;
    wk->dev = wk->m->net.vulkan_device();
    wk->gpu = wk->m->net.opt.use_vulkan_compute && wk->dev;
    if (wk->gpu) { wk->blob = wk->dev->acquire_blob_allocator(); wk->staging = wk->dev->acquire_staging_allocator(); }
    Worker *w = wk.get();
    std::lock_guard<std::mutex> l(s->mu);
    s->workers.push_back(std::move(wk));
    w->th = std::thread(workLoop, s, w);
}

/**
 * A decoded frame (YUV 4:2:0, any strides; coded cw×ch, crop at cx, cy; `rot` = degrees clockwise to display it;
 * `step` 2 = half size, 2×2 luma averaged) → ring slot `slot`, kept as YUV turned to the display orientation.
 */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smPush(JNIEnv *env, jclass, jlong h, jint slot, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix,
                                        jint cw, jint ch, jint cx, jint cy, jint rot, jint step, jboolean bt709) {
    auto *s = (Smooth *) h;
    double t0 = nowMs();
    Planes p = planes(env, y, u, v, yRow, uvRow, uvPix);
    s->bt709 = bt709;
    const int W = s->W, H = s->H;
    // display (fx, fy) at full source scale → source pixel
    auto src = [&](int fx, int fy, int &x, int &yy) {
        switch (rot) {
            case 90: x = fy; yy = ch - 1 - fx; break;
            case 180: x = cw - 1 - fx; yy = ch - 1 - fy; break;
            case 270: x = cw - 1 - fy; yy = fx; break;
            default: x = fx; yy = fy;
        }
        x = std::min(cw - 1, std::max(0, x)) + cx;
        yy = std::min(ch - 1, std::max(0, yy)) + cy;
    };
    uint8_t *Y = s->fy_[slot].data(), *U = s->fu[slot].data(), *V = s->fv[slot].data();
    par(H / 2, [&](int r) {
        int x, yy;
        for (int dy = 2 * r; dy < 2 * r + 2; dy++) {
            uint8_t *o = Y + (size_t) dy * W;
            if (rot == 0 && step == 1) { std::copy(p.y + (size_t) (dy + cy) * p.yRow + cx, p.y + (size_t) (dy + cy) * p.yRow + cx + W, o); continue; }
            for (int dx = 0; dx < W; dx++) {
                int sum = 0;
                for (int sy = 0; sy < step; sy++)
                    for (int sx = 0; sx < step; sx++) { src(dx * step + sx, dy * step + sy, x, yy); sum += p.y[(size_t) yy * p.yRow + x]; }
                o[dx] = (uint8_t) ((sum + step * step / 2) / (step * step));
            }
        }
        // chroma: one sample per 2×2 display pixels (the source's 4:2:0 sample under them)
        uint8_t *ou = U + (size_t) r * (W / 2), *ov = V + (size_t) r * (W / 2);
        for (int c = 0; c < W / 2; c++) {
            src(2 * c * step + step / 2, 2 * r * step + step / 2, x, yy);
            size_t ci = (size_t) (yy >> 1) * p.uvRow + (size_t) (x >> 1) * p.uvPix;
            ou[c] = p.u[ci]; ov[c] = p.v[ci];
        }
    });
    T_[0] += nowMs() - t0;
    double t1 = nowMs();
    // the small pictures: Y, U, V shrunk (Mitchell, averaging), and RGB from them for the model
    const int n = s->w * s->h;
    uint8_t *ly = s->ly[slot].data(), *lo = s->lo[slot].data();
    s->downY.run(Y, ly, 1);
    s->downC.run(U, ly + n, 1);
    s->downC.run(V, ly + 2 * n, 1);
    const float kr = bt709 ? 1.793f : 1.596f, kgu = bt709 ? 0.213f : 0.392f, kgv = bt709 ? 0.533f : 0.813f, kb = bt709 ? 2.112f : 2.017f;
    for (int i = 0; i < n; i++) {
        float L = 1.164f * (ly[i] - 16), Cu = ly[n + i] - 128.f, Cv = ly[2 * n + i] - 128.f;
        lo[i * 3] = u8(L + kr * Cv);
        lo[i * 3 + 1] = u8(L - kgu * Cu - kgv * Cv);
        lo[i * 3 + 2] = u8(L + kb * Cu);
    }
    T_[1] += nowMs() - t1;
}

/** Pair slot a → slot b, moments ts (0…1): job id, or −1 = different shots (no frames invented). */
JNIEXPORT jint JNICALL
Java_app_orion_editor_SmoothSlow_smSubmit(JNIEnv *env, jclass, jlong h, jint a, jint b, jfloatArray tsArr) {
    auto *s = (Smooth *) h;
    const uint8_t *pa = s->lo[a].data(), *pb = s->lo[b].data();
    const int n = s->w * s->h * 3;
    double diff = 0;
    for (int i = 0; i < n; i++) diff += std::abs(pa[i] - pb[i]);
    if (diff / (n * 255.0) > 0.22) return -1;
    auto j = std::make_unique<Job>();
    j->a = a; j->b = b;
    j->ts.resize(env->GetArrayLength(tsArr));
    env->GetFloatArrayRegion(tsArr, 0, (jsize) j->ts.size(), j->ts.data());
    int id;
    {
        std::lock_guard<std::mutex> l(s->mu);
        id = s->next++;
        s->jobs[id] = std::move(j);
    }
    s->cv.notify_all();
    return id;
}

/** Ring slot → the encoder's YUV 4:2:0, copied as it is. */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smWriteReal(JNIEnv *env, jclass, jlong h, jint slot, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix) {
    auto *s = (Smooth *) h;
    double t5 = nowMs();
    Planes p = planes(env, y, u, v, yRow, uvRow, uvPix);
    const int W = s->W, H = s->H;
    const uint8_t *Y = s->fy_[slot].data(), *U = s->fu[slot].data(), *V = s->fv[slot].data();
    par(H / 2, [&](int r) {
        for (int dy = 2 * r; dy < 2 * r + 2; dy++) std::copy(Y + (size_t) dy * W, Y + (size_t) (dy + 1) * W, p.y + (size_t) dy * p.yRow);
        uint8_t *ou = p.u + (size_t) r * p.uvRow, *ov = p.v + (size_t) r * p.uvRow;
        const uint8_t *iu = U + (size_t) r * (W / 2), *iv = V + (size_t) r * (W / 2);
        if (p.uvPix == 1) { std::copy(iu, iu + W / 2, ou); std::copy(iv, iv + W / 2, ov); }
        else for (int c = 0; c < W / 2; c++) { ou[c * p.uvPix] = iu[c]; ov[c * p.uvPix] = iv[c]; }
    });
    T_[5] += nowMs() - t5;
}

/**
 * One plane of an invented frame, written straight into the encoder: the model's small plane enlarged (bilinear) +
 * the real frames' detail (each real plane minus its own enlarged small plane) where the picture doesn't move (the
 * mask, enlarged the same way).
 */
static void invPlane(int PW, int PH, const int *X0, const float *FX, const int *Y0, const float *FY, int lw, float t,
              const uint8_t *LO, const uint8_t *LA, const uint8_t *LB, const uint8_t *M, const uint8_t *A, const uint8_t *B,
              uint8_t *dst, int row, int pix) {
    const float ta = 1 - t;
    par(PH, [&](int yy) {
        const int r0 = Y0[yy] * lw, r1 = r0 + lw;
        const float gy = FY[yy];
        uint8_t *o = dst + (size_t) yy * row;
        const uint8_t *a = A + (size_t) yy * PW, *b = B + (size_t) yy * PW;
        for (int x = 0; x < PW; x++) {
            const int i00 = r0 + X0[x], i10 = r1 + X0[x];
            const float gx = FX[x];
            const float w00 = (1 - gx) * (1 - gy), w01 = gx * (1 - gy), w10 = (1 - gx) * gy, w11 = gx * gy;
            float val = w00 * LO[i00] + w01 * LO[i00 + 1] + w10 * LO[i10] + w11 * LO[i10 + 1];
            const float kk = (w00 * M[i00] + w01 * M[i00 + 1] + w10 * M[i10] + w11 * M[i10 + 1]) * (1.f / 255.f);
            if (kk > 0.004f) {
                float la = w00 * LA[i00] + w01 * LA[i00 + 1] + w10 * LA[i10] + w11 * LA[i10 + 1];
                float lb = w00 * LB[i00] + w01 * LB[i00 + 1] + w10 * LB[i10] + w11 * LB[i10 + 1];
                val += kk * (ta * (a[x] - la) + t * (b[x] - lb));
            }
            o[x * pix] = u8(val);
        }
    });
}

/** Moment `k` of job `id` (waits for it) → the encoder's YUV. 0 = ok, else the model's error. */
JNIEXPORT jint JNICALL
Java_app_orion_editor_SmoothSlow_smWriteInv(JNIEnv *env, jclass, jlong h, jint id, jint k, jobject y, jobject u, jobject v, jint yRow, jint uvRow, jint uvPix) {
    auto *s = (Smooth *) h;
    Job *j;
    {
        double tw = nowMs();
        std::unique_lock<std::mutex> l(s->mu);
        j = s->jobs[id].get();
        s->cv.wait(l, [&] { return j->state == 2; });
        T_[2] += nowMs() - tw; // waiting for the model
    }
    if (j->err) return j->err;
    double t4 = nowMs();
    Planes p = planes(env, y, u, v, yRow, uvRow, uvPix);
    const int W = s->W, H = s->H, lw = s->w, n = s->w * s->h;
    const uint8_t *LO = j->lo[k].data(), *LA = s->ly[j->a].data(), *LB = s->ly[j->b].data(), *M = j->mask.data();
    invPlane(W, H, s->x0.data(), s->fx.data(), s->y0.data(), s->fy.data(), lw, j->ts[k], LO, LA, LB, M,
             s->fy_[j->a].data(), s->fy_[j->b].data(), p.y, p.yRow, 1);
    invPlane(W / 2, H / 2, s->cx0.data(), s->cfx.data(), s->cy0.data(), s->cfy.data(), lw, j->ts[k], LO + n, LA + n, LB + n, M,
             s->fu[j->a].data(), s->fu[j->b].data(), p.u, p.uvRow, p.uvPix);
    invPlane(W / 2, H / 2, s->cx0.data(), s->cfx.data(), s->cy0.data(), s->cfy.data(), lw, j->ts[k], LO + 2 * n, LA + 2 * n, LB + 2 * n, M,
             s->fv[j->a].data(), s->fv[j->b].data(), p.v, p.uvRow, p.uvPix);
    T_[4] += nowMs() - t4;
    return 0;
}

/** Job `id` is written: forget it (its ring slots may be reused). */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smDone(JNIEnv *, jclass, jlong h, jint id) {
    auto *s = (Smooth *) h;
    std::lock_guard<std::mutex> l(s->mu);
    s->jobs.erase(id);
}

/** Stops the workers; the models stay loaded (the caller frees them). */
JNIEXPORT void JNICALL
Java_app_orion_editor_SmoothSlow_smFree(JNIEnv *, jclass, jlong h) {
    auto *s = (Smooth *) h;
    {
        std::lock_guard<std::mutex> l(s->mu);
        s->stop = true;
    }
    s->cv.notify_all();
    for (auto &w : s->workers) w->th.join(); // a worker finishes the pair it's on (a fraction of a second)
    for (auto &w : s->workers) {
        __android_log_print(ANDROID_LOG_INFO, "LeoSmooth", "worker %s: %d pairs, %.0f ms", w->gpu ? "gpu" : "cpu", w->done, w->ms);
        w->inGpu.release();
        if (w->blob) w->dev->reclaim_blob_allocator(w->blob);
        if (w->staging) w->dev->reclaim_staging_allocator(w->staging);
    }
    __android_log_print(ANDROID_LOG_INFO, "LeoSmooth", "yuv %.0f down %.0f wait-model %.0f detail %.0f write %.0f ms", T_[0], T_[1], T_[2], T_[4], T_[5]);
    for (double &t : T_) t = 0;
    delete s;
}

} // extern "C"
