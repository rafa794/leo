// GPU AI (docs/agents/native-engine.md, "GPU AI"): runs ncnn models on any Vulkan GPU, used by NativeAiPlugin.
// Tensors are float32 NCHW with N = 1; inputs are blobs in0, in1…, the output is out0 (pnnx naming).
#include <jni.h>
#include <net.h>
#include <gpu.h>
#include <cstring>
#include <cmath>
#include <vector>

// The ncnn prebuilt was made with a newer NDK whose libc++ has this hash helper (used by unordered_map); ours lacks
// it, so provide one (FNV-1a: any consistent hash is fine, everything that calls it is linked into this library).
namespace std { inline namespace __ndk1 {
[[gnu::weak]] size_t __hash_memory(const void *p, size_t n) noexcept {
    size_t h = 14695981039346656037ull;
    for (size_t i = 0; i < n; i++) h = (h ^ ((const unsigned char *) p)[i]) * 1099511628211ull;
    return h;
}
}}

// The Android emulator on a Mac runs Vulkan on Metal (MoltenVK), which has no half-float tanh / atan2: the shaders don't
// compile and the whole emulator dies. There half floats are only used to store. Still slow (RVM 1.2 s a frame, S22
// 70 ms; the emulator's processor is no faster): good to check pictures, not times.
static bool halfMath() { return !strstr(ncnn::get_gpu_info(ncnn::get_default_gpu_index()).device_name(), "Apple"); }

#include "leofft.h"
#include <string>
#include <pipelinecache.h>
// cache: the compiled shaders, kept in a file (compiling them is most of a model's first load); saved after the first run
// blob / staging: the model's own working memory. ncnn's shared pool never gives anything back, so after a model was closed
// its buffers stayed (S22, LaMa: hundreds of MB). One run at a time per model (NativeAiPlugin's runner).
struct Model {
    ncnn::Net net;
    ncnn::PipelineCache *cache = nullptr;
    ncnn::VkAllocator *blob = nullptr, *staging = nullptr;
    std::string file;
    bool saved = true;
    ~Model() { net.clear(); delete cache; delete blob; delete staging; }
};

extern "C" JNIEXPORT jstring JNICALL
Java_app_orion_editor_NativeAiPlugin_gpuName(JNIEnv *env, jclass) {
    if (ncnn::get_gpu_count() == 0) return nullptr;
    return env->NewStringUTF(ncnn::get_gpu_info(ncnn::get_default_gpu_index()).device_name());
}

extern "C" JNIEXPORT jlong JNICALL
Java_app_orion_editor_NativeAiPlugin_gpuLoad(JNIEnv *env, jclass, jstring param, jstring bin, jstring cache, jboolean fp16) {
    if (ncnn::get_gpu_count() == 0) return 0;
    auto *m = new Model();
    m->net.opt.use_vulkan_compute = true;
    m->net.opt.use_fp16_packed = fp16;
    m->net.opt.use_fp16_storage = fp16;
    m->net.opt.use_fp16_arithmetic = fp16 && halfMath();
    const char *p = env->GetStringUTFChars(param, nullptr);
    const char *b = env->GetStringUTFChars(bin, nullptr);
    const char *c = env->GetStringUTFChars(cache, nullptr);
    m->file = c;
    env->ReleaseStringUTFChars(cache, c);
    m->cache = new ncnn::PipelineCache(ncnn::get_gpu_device());
    m->saved = m->cache->load_cache(m->file.c_str()) == 0;
    m->net.opt.pipeline_cache = m->cache;
    m->blob = new ncnn::VkBlobAllocator(ncnn::get_gpu_device());
    m->staging = new ncnn::VkStagingAllocator(ncnn::get_gpu_device());
    m->net.opt.blob_vkallocator = m->net.opt.workspace_vkallocator = m->blob;
    m->net.opt.staging_vkallocator = m->staging;
    if (strstr(p, "lama_fft")) { // as in lama.cpp: half sums are 3x further from the original, one winograd is enough
        m->net.opt.use_fp16_arithmetic = false;
        m->net.opt.use_winograd23_convolution = m->net.opt.use_winograd63_convolution = false;
        leo::addFft(m->net);
    }
    int ok = m->net.load_param(p) == 0 && m->net.load_model(b) == 0;
    env->ReleaseStringUTFChars(param, p);
    env->ReleaseStringUTFChars(bin, b);
    if (!ok) { delete m; return 0; }
    return (jlong) m;
}

/** inputs: float[] per input, dims: int[3] (c, h, w) per input; outDims gets (c, h, w). null on error. */
extern "C" JNIEXPORT jfloatArray JNICALL
Java_app_orion_editor_NativeAiPlugin_gpuRun(JNIEnv *env, jclass, jlong h, jobjectArray inputs, jobjectArray dims, jintArray outDims) {
    auto *m = (Model *) h;
    if (!m) return nullptr;
    ncnn::Extractor ex = m->net.create_extractor();
    int n = env->GetArrayLength(inputs);
    std::vector<ncnn::Mat> keep;
    for (int i = 0; i < n; i++) {
        auto a = (jfloatArray) env->GetObjectArrayElement(inputs, i);
        auto d = (jintArray) env->GetObjectArrayElement(dims, i);
        jint dd[3];
        env->GetIntArrayRegion(d, 0, 3, dd);
        ncnn::Mat mat(dd[2], dd[1], dd[0]);
        if (mat.empty()) return nullptr;
        for (int c = 0; c < dd[0]; c++)
            env->GetFloatArrayRegion(a, c * dd[1] * dd[2], dd[1] * dd[2], mat.channel(c));
        keep.push_back(mat);
        char name[8];
        snprintf(name, sizeof name, "in%d", i);
        if (ex.input(name, keep.back()) != 0) return nullptr;
    }
    ncnn::Mat out;
    if (ex.extract("out0", out) != 0 || out.empty()) return nullptr;
    if (!m->saved) {
        m->saved = true;
        std::string t = m->file + ".part";
        if (m->cache->save_cache(t.c_str()) == 0) rename(t.c_str(), m->file.c_str()); else remove(t.c_str());
    }
    int size = out.w * out.h * out.c;
    jfloatArray r = env->NewFloatArray(size);
    for (int c = 0; c < out.c; c++) env->SetFloatArrayRegion(r, c * out.w * out.h, out.w * out.h, out.channel(c));
    jint od[3] = {out.c, out.h, out.w};
    env->SetIntArrayRegion(outDims, 0, 3, od);
    return r;
}

extern "C" JNIEXPORT void JNICALL
Java_app_orion_editor_NativeAiPlugin_gpuFree(JNIEnv *, jclass, jlong h) { delete (Model *) h; }

// ---- «Quitar fondo» in video (RemoveBgPass.java): RVM (Robust Video Matting, GPL-3.0), recurrent, people ----
// One net for the whole app; each clip piece keeps its own memory (r1…r4), so pieces exporting in parallel don't mix.
// Any size with sides that are multiples of 32 (the net is fully convolutional). in0 = RGB 0…1, in1…in4 = states;
// out1 = alpha, out2…out5 = next states. The compiled Vulkan pipelines are kept in `cache` (compiling them is most of
// the first load). ALWAYS called from RemoveBgPass's one long-lived thread: a run from a new thread after the thread of
// an earlier run had ended never came back (S22, 18 Dec 2026: every second export of a session hung).
#include <mutex>
static std::mutex rvmLock;
static ncnn::Net *rvmNet = nullptr;
static ncnn::PipelineCache *rvmCache = nullptr;
struct RvmState { ncnn::Mat r[4]; int w = 0, h = 0; };

extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_RemoveBgPass_rvmLoad(JNIEnv *env, jclass, jstring param, jstring bin, jstring cache) {
    std::lock_guard<std::mutex> g(rvmLock);
    if (rvmNet) return true;
    if (ncnn::get_gpu_count() == 0) return false;
    const char *cs = env->GetStringUTFChars(cache, nullptr);
    std::string cp(cs);
    env->ReleaseStringUTFChars(cache, cs);
    rvmCache = new ncnn::PipelineCache(ncnn::get_gpu_device());
    bool cached = rvmCache->load_cache(cp.c_str()) == 0;
    auto *n = new ncnn::Net();
    n->opt.use_vulkan_compute = true;
    n->opt.use_fp16_packed = n->opt.use_fp16_storage = n->opt.use_fp16_arithmetic = true;
    n->opt.use_fp16_arithmetic = halfMath();
    n->opt.pipeline_cache = rvmCache;
    const char *p = env->GetStringUTFChars(param, nullptr);
    const char *b = env->GetStringUTFChars(bin, nullptr);
    bool ok = n->load_param(p) == 0 && n->load_model(b) == 0;
    env->ReleaseStringUTFChars(param, p);
    env->ReleaseStringUTFChars(bin, b);
    if (!ok) { delete n; delete rvmCache; rvmCache = nullptr; return false; }
    if (!cached) {
        std::string tmp = cp + ".part";
        if (rvmCache->save_cache(tmp.c_str()) == 0) rename(tmp.c_str(), cp.c_str());
        else remove(tmp.c_str());
    }
    rvmNet = n;
    return true;
}

extern "C" JNIEXPORT jlong JNICALL
Java_app_orion_editor_RemoveBgPass_rvmNew(JNIEnv *, jclass) { return (jlong) new RvmState(); }

extern "C" JNIEXPORT void JNICALL
Java_app_orion_editor_RemoveBgPass_rvmFree(JNIEnv *, jclass, jlong h) { delete (RvmState *) h; }

/** rgba: direct buffer w×h×4 (rows top first); alpha: direct buffer w×h bytes; fresh = forget the frames before. false on error. */
extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_RemoveBgPass_rvmRun(JNIEnv *env, jclass, jlong h, jobject rgba, jobject alpha, jint w, jint ht, jboolean fresh) {
    auto *s = (RvmState *) h;
    auto *src = (const unsigned char *) env->GetDirectBufferAddress(rgba);
    auto *dst = (unsigned char *) env->GetDirectBufferAddress(alpha);
    if (!s || !src || !dst) return false;
    std::lock_guard<std::mutex> g(rvmLock);
    if (!rvmNet) return false;
    if (fresh || s->w != w || s->h != ht) {
        const int ch[4] = {16, 20, 40, 64};
        for (int i = 0; i < 4; i++) { s->r[i].create(w >> (i + 1), ht >> (i + 1), ch[i]); s->r[i].fill(0.f); }
        s->w = w;
        s->h = ht;
    }
    ncnn::Mat in = ncnn::Mat::from_pixels(src, ncnn::Mat::PIXEL_RGBA2RGB, w, ht);
    const float norm[3] = {1 / 255.f, 1 / 255.f, 1 / 255.f};
    in.substract_mean_normalize(nullptr, norm);
    ncnn::Extractor ex = rvmNet->create_extractor();
    ex.input("in0", in);
    for (int i = 0; i < 4; i++) { char n[8]; snprintf(n, sizeof n, "in%d", i + 1); ex.input(n, s->r[i]); }
    ncnn::Mat a;
    if (ex.extract("out1", a) != 0 || a.w * a.h != w * ht) return false;
    for (int i = 0; i < 4; i++) {
        char n[8]; snprintf(n, sizeof n, "out%d", i + 2);
        ncnn::Mat r;
        if (ex.extract(n, r) != 0) return false;
        s->r[i] = r.clone();
    }
    const float *p = a.channel(0);
    for (int i = 0; i < w * ht; i++) {
        float v = p[i] * 255.f + 0.5f;
        dst[i] = (unsigned char) (v < 0 ? 0 : v > 255 ? 255 : v);
    }
    return true;
}

// ---- «Quitar fondo», Animal u objeto (ObjectTrack.java): EfficientTAM (etam.h) ----
// Same rule as RVM: only called from RemoveBgPass's one thread. One model and one clip at a time; what is remembered of
// the followed pictures waits in a file (256 KB each) for the second round, which fills in the pictures between them.
#include "etam.h"
static Etam *etam = nullptr;
struct ObjTrack { EtamTrack t; FILE *mem; explicit ObjTrack(Etam &e) : t(e), mem(nullptr) {} ~ObjTrack() { if (mem) fclose(mem); } };
static constexpr size_t MEM_M = Etam::T * Etam::M * 4, MEM_P = 4 * Etam::M * 4;

extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_ObjectTrack_load(JNIEnv *env, jclass, jstring dir, jboolean gpu, jstring cache) {
    if (gpu && ncnn::get_gpu_count() == 0) return false;
    delete etam;
    etam = new Etam();
    const char *d = env->GetStringUTFChars(dir, nullptr), *c = env->GetStringUTFChars(cache, nullptr);
    bool ok = etam->load(d, gpu, c);
    env->ReleaseStringUTFChars(dir, d);
    env->ReleaseStringUTFChars(cache, c);
    if (!ok) { delete etam; etam = nullptr; }
    return ok;
}
extern "C" JNIEXPORT void JNICALL Java_app_orion_editor_ObjectTrack_unload(JNIEnv *, jclass) { delete etam; etam = nullptr; }
/** mem: a file to write the memories to */
extern "C" JNIEXPORT jlong JNICALL
Java_app_orion_editor_ObjectTrack_open(JNIEnv *env, jclass, jstring mem, jboolean part) {
    if (!etam) return 0;
    auto *t = new ObjTrack(*etam);
    t->t.part = part;
    const char *m = env->GetStringUTFChars(mem, nullptr);
    t->mem = fopen(m, "w+b");
    env->ReleaseStringUTFChars(mem, m);
    if (!t->mem) { delete t; return 0; }
    return (jlong) t;
}
extern "C" JNIEXPORT void JNICALL Java_app_orion_editor_ObjectTrack_close(JNIEnv *, jclass, jlong h) { delete (ObjTrack *) h; }
/** Forget all but the first picture (going backwards from the tap after going forwards). */
extern "C" JNIEXPORT void JNICALL Java_app_orion_editor_ObjectTrack_rewind(JNIEnv *, jclass, jlong h) { ((ObjTrack *) h)->t.last.clear(); }

static bool memAt(ObjTrack *t, int i, EtamMem &m) {
    m.m.create(Etam::M, Etam::T); m.p.create(Etam::M, 4);
    return fseeko(t->mem, (off_t) i * (MEM_M + MEM_P), SEEK_SET) == 0 && fread(m.m.data, 1, MEM_M, t->mem) == MEM_M && fread(m.p.data, 1, MEM_P, t->mem) == MEM_P;
}
/**
 * rgba: direct 512x512x4. at: this picture's place in the memory file, or -1 = between the pictures a and b of it.
 * x, y: the tap (0…1), x < 0 = none. out: direct, 128x128 signed bytes, logits × 127 / 8. → the score, NaN on error.
 */
extern "C" JNIEXPORT jfloat JNICALL
Java_app_orion_editor_ObjectTrack_step(JNIEnv *env, jclass, jlong h, jobject rgba, jint at, jint a, jint b, jfloat x, jfloat y, jobject out) {
    auto *t = (ObjTrack *) h;
    auto *src = (const unsigned char *) env->GetDirectBufferAddress(rgba);
    auto *dst = (signed char *) env->GetDirectBufferAddress(out);
    std::vector<float> m(Etam::L * Etam::L);
    float score = 0, p[2] = {x, y};
    if (at >= 0) {
        EtamMem now;
        if (!t->t.step(src, x < 0 ? nullptr : p, m.data(), score, &now)) return NAN;
        if (fseeko(t->mem, (off_t) at * (MEM_M + MEM_P), SEEK_SET) || fwrite(now.m.data, 1, MEM_M, t->mem) != MEM_M || fwrite(now.p.data, 1, MEM_P, t->mem) != MEM_P) return NAN;
    } else {
        EtamMem ma, mb;
        if (!memAt(t, a, ma) || !memAt(t, b, mb) || !t->t.between(src, ma, mb, m.data(), score)) return NAN;
    }
    for (size_t i = 0; i < m.size(); i++) { float v = m[i] * (127 / 8.f); dst[i] = (signed char) lrintf(v < -127 ? -127 : v > 127 ? 127 : v); }
    return score;
}

/** A decoded YUV 4:2:0 picture → 512x512 RGBA turned as shown, each pixel the mean of up to 4x4 of the source. */
extern "C" JNIEXPORT void JNICALL
Java_app_orion_editor_ObjectTrack_picture(JNIEnv *env, jclass, jobject yb, jobject ub, jobject vb, jint ys, jint us, jint up, jint left, jint top, jint sw, jint sh, jint rot, jobject out) {
    auto *Y = (const unsigned char *) env->GetDirectBufferAddress(yb), *U = (const unsigned char *) env->GetDirectBufferAddress(ub), *V = (const unsigned char *) env->GetDirectBufferAddress(vb);
    auto *o = (unsigned char *) env->GetDirectBufferAddress(out);
    const int S = Etam::S;
    const bool turn = rot == 90 || rot == 270, hd = std::max(sw, sh) >= 1280;
    const float rv = hd ? 1.793f : 1.596f, gu = hd ? .213f : .392f, gv = hd ? .533f : .813f, bu = hd ? 2.112f : 2.017f;
    const int nu = std::min(4, std::max(1, (turn ? sh : sw) / S)), nv = std::min(4, std::max(1, (turn ? sw : sh) / S));
    #pragma omp parallel for
    for (int oy = 0; oy < S; oy++) for (int ox = 0; ox < S; ox++) {
        int y1 = 0, u1 = 0, v1 = 0;
        for (int j = 0; j < nv; j++) for (int i = 0; i < nu; i++) {
            float u = (ox + (i + .5f) / nu) / S, v = (oy + (j + .5f) / nv) / S, sx, sy;
            switch (rot) { case 90: sx = v; sy = 1 - u; break; case 180: sx = 1 - u; sy = 1 - v; break; case 270: sx = 1 - v; sy = u; break; default: sx = u; sy = v; }
            int px = left + std::min(sw - 1, (int) (sx * sw)), py = top + std::min(sh - 1, (int) (sy * sh)), c = (py / 2) * us + (px / 2) * up;
            y1 += Y[py * ys + px]; u1 += U[c]; v1 += V[c];
        }
        const float n = 1.f / (nu * nv), yy = 1.164f * (y1 * n - 16), uu = u1 * n - 128, vv = v1 * n - 128;
        auto cl = [](float q) { return (unsigned char) (q < 0 ? 0 : q > 255 ? 255 : q); };
        unsigned char *d = o + (oy * S + ox) * 4;
        d[0] = cl(yy + rv * vv); d[1] = cl(yy - gu * uu - gv * vv); d[2] = cl(yy + bu * uu); d[3] = 255;
    }
}
