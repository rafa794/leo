// JNI for NativeWhisperPlugin.java: whisper.cpp speech-to-text (Vulkan GPU when asked and available, else CPU).
#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <cstring>
#include <string>
#include <cstdlib>
#include <vector>
#include <algorithm>
#include "whisper.h"
#include "ggml-backend.h"

#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, "LeoWhisper", __VA_ARGS__)

static std::atomic<bool> g_abort{false};
static bool g_verbose = false;

static void quiet_log(ggml_log_level level, const char *text, void *) {
    if (level >= GGML_LOG_LEVEL_WARN || g_verbose) __android_log_print(ANDROID_LOG_WARN, "LeoWhisper", "%s", text);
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

JNIEXPORT jlong JNICALL Java_app_orion_editor_NativeWhisperPlugin_wLoad(JNIEnv *env, jclass, jstring path, jboolean gpu, jstring options) {
    whisper_log_set(quiet_log, nullptr);
    const char *o = env->GetStringUTFChars(options, nullptr);
    std::string opts = std::string(o) + ";";
    env->ReleaseStringUTFChars(options, o);
    // flash attention off: the Xclipse 920 (S22) encodes a 30 s window in 7 s instead of 8.6 s; fa=1 turns it on
    bool fa = opts.find("fa=1;") != std::string::npos;
    g_verbose = opts.find("log=1;") != std::string::npos;
    const char *p = env->GetStringUTFChars(path, nullptr);
    whisper_context_params cp = whisper_context_default_params();
    cp.use_gpu = gpu;
    cp.flash_attn = fa;
    whisper_context *ctx = whisper_init_from_file_with_params(p, cp);
    env->ReleaseStringUTFChars(path, p);
    g_verbose = false;
    return (jlong) ctx;
}

JNIEXPORT void JNICALL Java_app_orion_editor_NativeWhisperPlugin_wFree(JNIEnv *, jclass, jlong h) {
    if (h) whisper_free((whisper_context *) h);
}

JNIEXPORT void JNICALL Java_app_orion_editor_NativeWhisperPlugin_wAbort(JNIEnv *, jclass) { g_abort = true; }

// texts as UTF-8 bytes: a segment can end inside a multi-byte character, which NewStringUTF would reject
static jobjectArray make_texts(JNIEnv *env, const std::vector<std::string> &texts, size_t from) {
    jobjectArray a = env->NewObjectArray((jsize) (texts.size() - from), env->FindClass("[B"), nullptr);
    for (size_t i = from; i < texts.size(); i++) {
        jbyteArray s = env->NewByteArray((jsize) texts[i].size());
        env->SetByteArrayRegion(s, 0, (jsize) texts[i].size(), (const jbyte *) texts[i].data());
        env->SetObjectArrayElement(a, (jsize) (i - from), s);
        env->DeleteLocalRef(s);
    }
    return a;
}

struct Cb { JNIEnv *env; jobject self; jmethodID m; int at, len, n; };

/**
 * pcm = 16 kHz mono; language = whisper name or code ("" = detect). Calls self.onWhisperProgress(int %) while it runs.
 * Returns {float[] t0/t1 pairs in seconds, byte[][] UTF-8 texts}, or null when it failed / was cancelled.
 */
JNIEXPORT jobjectArray JNICALL Java_app_orion_editor_NativeWhisperPlugin_wRun(JNIEnv *env, jobject self, jlong h, jfloatArray pcm,
                                                                             jstring language, jint threads, jstring options) {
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
    // options "key=value;…" (tuning / measuring): ac audio_ctx, nf no temperature fallback, nt no timestamps,
    // vad=path Silero VAD model, log = whisper's own timings in logcat
    const char *o = env->GetStringUTFChars(options, nullptr);
    std::string opts = o;
    env->ReleaseStringUTFChars(options, o);
    auto opt = [&](const char *k) -> std::string {
        std::string key = std::string(k) + "=";
        size_t i = (";" + opts).find(";" + key);
        if (i == std::string::npos) return "";
        size_t e = opts.find(';', i);
        return opts.substr(i + key.size(), e == std::string::npos ? std::string::npos : e - i - key.size());
    };
    std::string vad = opt("vad");
    if (!opt("ac").empty()) wp.audio_ctx = std::stoi(opt("ac"));
    if (opt("nf") == "1") wp.temperature_inc = 0.0f;
    if (opt("nt") == "1") wp.no_timestamps = true;
    if (opt("warm") == "1") { // warm-up: one encoder pass and one token, no retries (silence made it decode for 27 s)
        wp.max_tokens = 1;
        wp.single_segment = true;
        wp.temperature_inc = 0.0f;
        wp.no_timestamps = true;
    }
    if (!vad.empty()) {
        wp.vad = true;
        wp.vad_model_path = vad.c_str();
    }
    g_verbose = opt("log") == "1";
    whisper_reset_timings(ctx);
    wp.print_progress = wp.print_realtime = wp.print_timestamps = wp.print_special = false;
    Cb cb{env, self, env->GetMethodID(env->GetObjectClass(self), "onWhisperProgress", "(I)V"), 0, 0, 1};
    wp.progress_callback = [](whisper_context *, whisper_state *, int progress, void *u) {
        auto *c = (Cb *) u;
        if (c->m) c->env->CallVoidMethod(c->self, c->m, (jint) ((c->at + (double) c->len * progress / 100) * 100 / c->n));
    };
    wp.progress_callback_user_data = &cb;
    wp.abort_callback = [](void *) { return g_abort.load(); };
    wp.abort_callback_user_data = nullptr;

    jsize n = env->GetArrayLength(pcm);
    float *samples = env->GetFloatArrayElements(pcm, nullptr);
    // pieces of at most `chunk` seconds cut at the quietest 20 ms in their last 4 s; each piece is encoded only as
    // long as it is (audio_ctx) instead of a padded 30 s window, and its captions go to Java as soon as it is done
    const int SR = 16000;
    float chunk = opt("chunk").empty() ? 28.0f : std::stof(opt("chunk"));
    bool fit = opt("fit") != "0";
    std::vector<float> times;
    std::vector<std::string> texts;
    jmethodID onPiece = env->GetMethodID(env->GetObjectClass(self), "onWhisperPiece", "([F[Ljava/lang/Object;)V");
    int rc = 0;
    for (int at = 0; at < n && rc == 0 && !g_abort;) {
        int end = n;
        if (n - at > (int) (chunk * SR)) {
            end = at + (int) (chunk * SR);
            int best = end;
            double low = 1e30;
            for (int f = end - 4 * SR; f + 320 <= end; f += 160) {
                double e = 0;
                for (int i = 0; i < 320; i++) e += samples[f + i] * samples[f + i];
                if (e < low) low = e, best = f + 160;
            }
            end = best;
        }
        int len = end - at;
        whisper_full_params p = wp;
        // audio_ctx: 50 encoder frames a second, a little room; short pieces need ≥ 1 s of context or whisper repeats
        if (fit && wp.audio_ctx == 0) p.audio_ctx = std::min(1500, std::max(64, (int) ((len / (float) SR) * 50) + 16));
        cb.at = at, cb.len = len, cb.n = n;
        rc = whisper_full(ctx, p, samples + at, std::max(len, SR)); // ≥ 1 s (whisper ignores shorter input)
        if (rc != 0 || g_abort) break;
        int segs = whisper_full_n_segments(ctx);
        size_t first = texts.size();
        for (int i = 0; i < segs; i++) {
            float off = at / (float) SR;
            times.push_back(off + whisper_full_get_segment_t0(ctx, i) / 100.0f);
            times.push_back(std::min(end / (float) SR, off + whisper_full_get_segment_t1(ctx, i) / 100.0f));
            texts.emplace_back(whisper_full_get_segment_text(ctx, i));
        }
        if (onPiece && end < n) {
            jobjectArray o = make_texts(env, texts, first);
            jfloatArray t = env->NewFloatArray((jsize) (times.size() - first * 2));
            env->SetFloatArrayRegion(t, 0, (jsize) (times.size() - first * 2), times.data() + first * 2);
            env->CallVoidMethod(self, onPiece, t, o);
            env->DeleteLocalRef(t);
            env->DeleteLocalRef(o);
        }
        at = end;
    }
    env->ReleaseFloatArrayElements(pcm, samples, JNI_ABORT);
    if (g_verbose) whisper_print_timings(ctx);
    g_verbose = false;
    if (rc != 0 || g_abort) {
        LOGW("whisper_full: %d abort %d", rc, (int) g_abort.load());
        return nullptr;
    }
    jfloatArray jt = env->NewFloatArray((jsize) times.size());
    env->SetFloatArrayRegion(jt, 0, (jsize) times.size(), times.data());
    jobjectArray out = env->NewObjectArray(2, env->FindClass("java/lang/Object"), nullptr);
    env->SetObjectArrayElement(out, 0, jt);
    env->SetObjectArrayElement(out, 1, make_texts(env, texts, 0));
    return out;
}

}
