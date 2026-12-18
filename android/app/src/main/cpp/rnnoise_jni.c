// RNNoise (https://gitlab.xiph.org/xiph/rnnoise, BSD-3-Clause, sources in rnnoise/) for VoiceFx.java.
#include <jni.h>
#include <rnnoise.h>

JNIEXPORT void JNICALL Java_app_orion_editor_Rnnoise_process(JNIEnv *env, jclass cls, jfloatArray buf) {
  (void)cls;
  jsize n = (*env)->GetArrayLength(env, buf);
  float *x = (*env)->GetFloatArrayElements(env, buf, NULL);
  if (!x) return;
  DenoiseState *st = rnnoise_create(NULL);
  const int N = rnnoise_get_frame_size(); /* 480 */
  for (jsize i = 0; i + N <= n; i += N) rnnoise_process_frame(st, x + i, x + i);
  rnnoise_destroy(st);
  (*env)->ReleaseFloatArrayElements(env, buf, x, 0);
}
