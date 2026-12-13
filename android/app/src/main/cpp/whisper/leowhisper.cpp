// JNI for NativeWhisperPlugin.java: whisper.cpp speech-to-text (Vulkan GPU when asked and available, else CPU).
#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <cstring>
#include <string>
#include "whisper.h"
#include "ggml-backend.h"

#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, "LeoWhisper", __VA_ARGS__)

static std::atomic<bool> g_abort{false};

static void quiet_log(ggml_log_level level, const char *text, void *) {
    if (level >= GGML_LOG_LEVEL_WARN) __android_log_print(ANDROID_LOG_WARN, "LeoWhisper", "%s", text);
}

extern "C" {

/** name of the first GPU ggml can use ("" = none) */
JNIEXPORT jstring JNICALL Java_app_orion_editor_NativeWhisperPlugin_wGpu(JNIEnv *env, jclass) {
    whisper_log_set(quiet_log, nullptr);
    for (size_t i = 0; i < ggml_backend_dev_count(); i++) {
        ggml_backend_dev_t d = ggml_backend_dev_get(i);
        if (ggml_backend_dev_type(d) == GGML_BACKEND_DEVICE_TYPE_GPU || ggml_backend_dev_type(d) == GGML_BACKEND_DEVICE_TYPE_IGPU)
            return env->NewStringUTF(ggml_backend_dev_description(d));
    }
    return env->NewStringUTF("");
}

JNIEXPORT jlong JNICALL Java_app_orion_editor_NativeWhisperPlugin_wLoad(JNIEnv *env, jclass, jstring path, jboolean gpu) {
    whisper_log_set(quiet_log, nullptr);
    const char *p = env->GetStringUTFChars(path, nullptr);
    whisper_context_params cp = whisper_context_default_params();
    cp.use_gpu = gpu;
    whisper_context *ctx = whisper_init_from_file_with_params(p, cp);
    env->ReleaseStringUTFChars(path, p);
    return (jlong) ctx;
}

JNIEXPORT void JNICALL Java_app_orion_editor_NativeWhisperPlugin_wFree(JNIEnv *, jclass, jlong h) {
    if (h) whisper_free((whisper_context *) h);
}

JNIEXPORT void JNICALL Java_app_orion_editor_NativeWhisperPlugin_wAbort(JNIEnv *, jclass) { g_abort = true; }

struct Cb { JNIEnv *env; jobject self; jmethodID m; };

/**
 * pcm = 16 kHz mono; language = whisper name or code ("" = detect). Calls self.onWhisperProgress(int %) while it runs.
 * Returns {float[] t0/t1 pairs in seconds, byte[][] UTF-8 texts}, or null when it failed / was cancelled.
 */
JNIEXPORT jobjectArray JNICALL Java_app_orion_editor_NativeWhisperPlugin_wRun(JNIEnv *env, jobject self, jlong h, jfloatArray pcm,
                                                                             jstring language, jint threads) {
    auto *ctx = (whisper_context *) h;
    if (!ctx) return nullptr;
    g_abort = false;
    whisper_full_params wp = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    const char *lang = env->GetStringUTFChars(language, nullptr);
    std::string l = lang;
    env->ReleaseStringUTFChars(language, lang);
    wp.language = l.empty() ? "auto" : l.c_str();
    wp.n_threads = threads;
    wp.translate = false;
    wp.print_progress = wp.print_realtime = wp.print_timestamps = wp.print_special = false;
    Cb cb{env, self, env->GetMethodID(env->GetObjectClass(self), "onWhisperProgress", "(I)V")};
    wp.progress_callback = [](whisper_context *, whisper_state *, int progress, void *u) {
        auto *c = (Cb *) u;
        if (c->m) c->env->CallVoidMethod(c->self, c->m, (jint) progress);
    };
    wp.progress_callback_user_data = &cb;
    wp.abort_callback = [](void *) { return g_abort.load(); };
    wp.abort_callback_user_data = nullptr;

    jsize n = env->GetArrayLength(pcm);
    float *samples = env->GetFloatArrayElements(pcm, nullptr);
    int rc = whisper_full(ctx, wp, samples, n);
    env->ReleaseFloatArrayElements(pcm, samples, JNI_ABORT);
    if (rc != 0 || g_abort) {
        LOGW("whisper_full: %d abort %d", rc, (int) g_abort.load());
        return nullptr;
    }
    int segs = whisper_full_n_segments(ctx);
    jfloatArray times = env->NewFloatArray(segs * 2);
    // texts as UTF-8 bytes: a segment can end inside a multi-byte character, which NewStringUTF would reject
    jobjectArray texts = env->NewObjectArray(segs, env->FindClass("[B"), nullptr);
    for (int i = 0; i < segs; i++) {
        float t[2] = {whisper_full_get_segment_t0(ctx, i) / 100.0f, whisper_full_get_segment_t1(ctx, i) / 100.0f};
        env->SetFloatArrayRegion(times, i * 2, 2, t);
        const char *txt = whisper_full_get_segment_text(ctx, i);
        jsize len = (jsize) strlen(txt);
        jbyteArray s = env->NewByteArray(len);
        env->SetByteArrayRegion(s, 0, len, (const jbyte *) txt);
        env->SetObjectArrayElement(texts, i, s);
        env->DeleteLocalRef(s);
    }
    jobjectArray out = env->NewObjectArray(2, env->FindClass("java/lang/Object"), nullptr);
    env->SetObjectArrayElement(out, 0, times);
    env->SetObjectArrayElement(out, 1, texts);
    return out;
}

}
