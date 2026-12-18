// GPU AI (docs/agents/native-engine.md, "GPU AI"): runs ncnn models on any Vulkan GPU, used by NativeAiPlugin.
// Tensors are float32 NCHW with N = 1; inputs are blobs in0, in1…, the output is out0 (pnnx naming).
#include <jni.h>
#include <net.h>
#include <gpu.h>
#include <cstring>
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

struct Model { ncnn::Net net; };

extern "C" JNIEXPORT jstring JNICALL
Java_app_orion_editor_NativeAiPlugin_gpuName(JNIEnv *env, jclass) {
    if (ncnn::get_gpu_count() == 0) return nullptr;
    return env->NewStringUTF(ncnn::get_gpu_info(ncnn::get_default_gpu_index()).device_name());
}

extern "C" JNIEXPORT jlong JNICALL
Java_app_orion_editor_NativeAiPlugin_gpuLoad(JNIEnv *env, jclass, jstring param, jstring bin, jboolean fp16) {
    if (ncnn::get_gpu_count() == 0) return 0;
    auto *m = new Model();
    m->net.opt.use_vulkan_compute = true;
    m->net.opt.use_fp16_packed = fp16;
    m->net.opt.use_fp16_storage = fp16;
    m->net.opt.use_fp16_arithmetic = fp16 && halfMath();
    const char *p = env->GetStringUTFChars(param, nullptr);
    const char *b = env->GetStringUTFChars(bin, nullptr);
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
#include <string>
#include <pipelinecache.h>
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
