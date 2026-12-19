package app.orion.editor;

import java.nio.ByteBuffer;

/** «Borrar en vídeo», moving camera: the real background taken from other pictures (realbg.cpp, with OpenCV). Used by EraseVideo. */
final class RealBackground {
    static native long open(int w, int h, int step, byte[] hole, byte[] soft);
    static native void close(long h);
    static native void prep(long h, int t, ByteBuffer rgb);
    static native void link(long h, int t);
    static native int keys(long h);
    static native void real(long h, int key);
    static native float rest(long h, int key, ByteBuffer rgb, ByteBuffer hole);
    static native void drawn(long h, int key, ByteBuffer rgb);
    static native boolean frame(long h, int t, ByteBuffer rgb);
    // the GPU's way (bggpu.h), all on one thread: gpuOpen, gpuLink…, gpuLinkEnd, gpuReal, rest / drawn, gpuFrame / gpuRead, gpuClose
    static native int[] gpuOpen(long h, int[] look, float[] colours);
    static native void gpuLink(long h, int t, long y, long uv);
    static native void gpuLinkEnd(long h);
    static native int gpuReal(long h);
    static native void gpuFrame(long h, int t, long y, long uv);
    static native boolean gpuRead(long h, int t, ByteBuffer yuv);
    static native void gpuClose(long h);
}
