// «Texto a voz» / dub: the sound half of a Piper voice on the GPU (Voice.java; voicesplit.h cuts the voice in two)
#include "voicesplit.h"
#include <jni.h>
#include <net.h>
#include <gpu.h>
#include <pipelinecache.h>
#include <android/log.h>
#include <algorithm>
#define JF(r, n) extern "C" JNIEXPORT r JNICALL Java_app_orion_editor_Voice_##n
struct Sound { ncnn::Net net; ncnn::PipelineCache *cache = nullptr; std::string file; bool saved = true; ~Sound() { net.clear(); delete cache; } };
static std::string str(JNIEnv *e, jstring s) { const char *c = e->GetStringUTFChars(s, nullptr); std::string r(c); e->ReleaseStringUTFChars(s, c); return r; }

JF(jobjectArray, split)(JNIEnv *e, jclass, jstring onnx, jstring dir) {
    try {
        std::string all; FILE *f = fopen(str(e, onnx).c_str(), "rb"); if (!f) return nullptr;
        fseek(f, 0, SEEK_END); all.resize(ftell(f)); fseek(f, 0, SEEK_SET); size_t n = fread(&all[0], 1, all.size(), f); fclose(f); if (n != all.size()) return nullptr;
        auto in = voicesplit::split(all, str(e, dir)); jobjectArray r = e->NewObjectArray((jsize) in.size(), e->FindClass("java/lang/String"), nullptr);
        for (size_t i = 0; i < in.size(); i++) e->SetObjectArrayElement(r, (jsize) i, e->NewStringUTF(in[i].c_str()));
        return r;
    } catch (std::exception &x) { __android_log_print(ANDROID_LOG_WARN, "LeoAI", "voice: %s", x.what()); return nullptr; }
}
/** half: numbers kept in 16 bits (the sums always in 32: in 16 a faint hiss, 37-44 dB under the voice) */
JF(jlong, load)(JNIEnv *e, jclass, jstring dir, jstring cache, jboolean gpu, jboolean half) {
    if (gpu && ncnn::get_gpu_count() == 0) return 0;
    auto *s = new Sound(); auto &o = s->net.opt; std::string d = str(e, dir);
    o.use_vulkan_compute = gpu; o.num_threads = 4; o.use_fp16_arithmetic = false; o.use_fp16_packed = o.use_fp16_storage = half;
    if (gpu) { s->file = str(e, cache); s->cache = new ncnn::PipelineCache(ncnn::get_gpu_device()); s->saved = s->cache->load_cache(s->file.c_str()) == 0; o.pipeline_cache = s->cache; }
    if (s->net.load_param((d + "/dec.param").c_str()) || s->net.load_model((d + "/dec.bin").c_str())) { delete s; return 0; }
    return (jlong) s;
}
JF(void, unload)(JNIEnv *, jclass, jlong h) { delete (Sound *) h; }
/** z: ch x n (how the voice moves, 256 samples each); who: the person, or null. → the sound, 16 bits; null = failed */
JF(jshortArray, sound)(JNIEnv *e, jclass, jlong h, jfloatArray z, jint ch, jint n, jfloatArray who) {
    auto *s = (Sound *) h; std::vector<float> a(e->GetArrayLength(z)); e->GetFloatArrayRegion(z, 0, (jsize) a.size(), a.data()); if (a.size() != (size_t) ch * n) return nullptr;
    ncnn::Mat g; if (who) { int c = e->GetArrayLength(who); std::vector<float> w(c); e->GetFloatArrayRegion(who, 0, c, w.data()); g.create(1, 1, c); for (int i = 0; i < c; i++) ((float *) g.channel(i))[0] = w[i]; }
    // long ones in parts (memory), each with a little of its neighbours, which is thrown away
    const int PART = 512, EDGE = 24; std::vector<short> out;
    for (int at = 0; at < n; at += PART) {
        const int to = std::min(n, at + PART), from = std::max(0, at - EDGE), end = std::min(n, to + EDGE), w = end - from; ncnn::Mat in(w, 1, ch), o;
        for (int c = 0; c < ch; c++) memcpy((float *) in.channel(c), &a[(size_t) c * n + from], w * 4);
        ncnn::Extractor x = s->net.create_extractor(); if (x.input("in0", in) || (who && x.input("in1", g)) || x.extract("out0", o) || o.empty()) return nullptr;
        const int hop = o.w / w; if (hop < 1 || o.w != hop * w) return nullptr; const float *p = o.channel(0);
        for (int i = (at - from) * hop; i < (to - from) * hop; i++) { if (!(p[i] >= -1.01f && p[i] <= 1.01f)) return nullptr; out.push_back((short) lrintf(std::max(-1.f, std::min(1.f, p[i])) * 32767)); }
    }
    if (!s->saved) { s->saved = true; std::string t = s->file + ".part"; if (s->cache->save_cache(t.c_str()) == 0) rename(t.c_str(), s->file.c_str()); else remove(t.c_str()); }
    jshortArray r = e->NewShortArray((jsize) out.size()); e->SetShortArrayRegion(r, 0, (jsize) out.size(), out.data()); return r;
}
