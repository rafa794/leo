package app.orion.editor;

import java.nio.ByteBuffer;

/** «Borrar en vídeo», moving camera: the real background taken from other pictures (realbg.cpp, with OpenCV). Used by EraseVideo. */
final class RealBackground {
    static native long open(int w, int h, int step, byte[] hole, byte[] soft, boolean gpu);
    static native void close(long h);
    static native void prep(long h, int t, ByteBuffer rgb);
    static native void link(long h, int t);
    static native void linkEnd(long h, boolean finish);
    static native boolean linkGpu(long h);
    static native int keys(long h);
    static native void real(long h, int key);
    static native float rest(long h, int key, ByteBuffer rgb, ByteBuffer hole);
    static native void drawn(long h, int key, ByteBuffer rgb);
    static native boolean frame(long h, int t, ByteBuffer rgb);
}
