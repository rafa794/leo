package app.orion.editor;

/** RNNoise (xiph, BSD-3) in C through JNI (`rnnoise_jni.c`): denoises 480-sample frames at 48 kHz, 16-bit scale. */
final class Rnnoise {
    static {
        System.loadLibrary("leornnoise");
    }

    /** Denoises `buf` in place, frame after frame (its length a multiple of 480; one state for the whole run). */
    static native void process(float[] buf);
}
