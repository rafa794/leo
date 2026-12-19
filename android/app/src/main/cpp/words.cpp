// JNI of words.h for Words.java («Traducir vídeo»)
#include "words.h"
#include <jni.h>
#include <android/log.h>
static std::atomic<bool> stop{false};
// text as UTF-8 bytes both ways (JNI's own strings can't carry emoji)
static std::string bytes(JNIEnv *e, jbyteArray a) { std::string s(e->GetArrayLength(a), 0); e->GetByteArrayRegion(a, 0, (jsize) s.size(), (jbyte *) &s[0]); return s; }
extern "C" JNIEXPORT jlong JNICALL Java_app_orion_editor_Words_open(JNIEnv *e, jclass, jbyteArray model, jbyteArray vocab) {
    try { return (jlong) new words::Model(bytes(e, model), bytes(e, vocab)); }
    catch (std::exception &x) { __android_log_print(ANDROID_LOG_WARN, "LeoAI", "words: %s", x.what()); return 0; }
}
extern "C" JNIEXPORT void JNICALL Java_app_orion_editor_Words_close(JNIEnv *, jclass, jlong h) { delete (words::Model *) h; }
extern "C" JNIEXPORT void JNICALL Java_app_orion_editor_Words_halt(JNIEnv *, jclass, jboolean on) { stop = on; }
extern "C" JNIEXPORT jobjectArray JNICALL Java_app_orion_editor_Words_run(JNIEnv *e, jclass, jlong h, jobjectArray lines, jint threads, jobject on) {
    std::vector<std::string> in; int n = e->GetArrayLength(lines);
    for (int i = 0; i < n; i++) { auto a = (jbyteArray) e->GetObjectArrayElement(lines, i); in.push_back(bytes(e, a)); e->DeleteLocalRef(a); }
    jmethodID at = e->GetMethodID(e->GetObjectClass(on), "at", "(F)V");
    auto out = ((words::Model *) h)->lines(in, threads, stop, [&](float p) { e->CallVoidMethod(on, at, p); });
    if (stop) return nullptr;
    jobjectArray r = e->NewObjectArray(n, e->FindClass("[B"), nullptr);
    for (int i = 0; i < n; i++) { jbyteArray a = e->NewByteArray((jsize) out[i].size()); e->SetByteArrayRegion(a, 0, (jsize) out[i].size(), (const jbyte *) out[i].data()); e->SetObjectArrayElement(r, i, a); e->DeleteLocalRef(a); }
    return r;
}
