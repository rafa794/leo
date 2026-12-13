// GPU AI (docs/agents/native-engine.md, "GPU AI"): runs ncnn models on any Vulkan GPU, used by NativeAiPlugin.
// Tensors are float32 NCHW with N = 1; inputs are blobs in0, in1…, the output is out0 (pnnx naming).
#include <jni.h>
#include <net.h>
#include <gpu.h>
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
    m->net.opt.use_fp16_arithmetic = fp16;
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
