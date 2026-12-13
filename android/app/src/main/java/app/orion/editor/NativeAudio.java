package app.orion.editor;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.util.Log;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;

/**
 * The timeline's sound, mixed by Leo into a 48 kHz stereo 16-bit WAV (volume, fades, music, voice effects…), encoded
 * to AAC on its own thread while the video parts export. NativeAssembler adds it as the final file's audio track:
 * the video parts are exported without sound, so Media3 never has to mix anything.
 */
final class NativeAudio {
    private static final String TAG = "LeoNative";
    final List<long[]> info = new ArrayList<>(); // pts, size, flags
    final List<byte[]> data = new ArrayList<>();
    private final CountDownLatch formatReady = new CountDownLatch(1), done = new CountDownLatch(1);
    private volatile Format format;
    private volatile Throwable error;

    /** Set when Leo has finished writing the WAV (it mixes while the video exports); false = mixing failed. */
    static volatile CountDownLatch wavReady = new CountDownLatch(0);
    static volatile boolean wavOk = true;

    /** AAC-LC, 48 kHz, stereo: known in advance (AudioSpecificConfig 0x11 0x90), so the track exists before mixing ends. */
    static final Format FORMAT = new Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setSampleRate(48000).setChannelCount(2)
        .setAverageBitrate(192_000).setInitializationData(ImmutableList.of(new byte[] { 0x11, (byte) 0x90 })).build();

    NativeAudio(final File wav) {
        format = FORMAT;
        formatReady.countDown();
        new Thread(() -> {
            MediaCodec enc = null;
            try {
                wavReady.await();
                if (!wavOk) throw new IllegalStateException("Leo could not mix the sound");
            } catch (Throwable e) {
                error = e;
                done.countDown();
                return;
            }
            long t0 = System.currentTimeMillis();
            try (InputStream in = new java.io.BufferedInputStream(new FileInputStream(wav), 256 * 1024)) {
                in.skip(44);
                MediaFormat f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 48000, 2);
                f.setInteger(MediaFormat.KEY_BIT_RATE, 192_000);
                f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
                f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 64 * 1024);
                enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
                enc.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                enc.start();
                byte[] buf = new byte[64 * 1024];
                long frames = 0;
                boolean eos = false;
                MediaCodec.BufferInfo bi = new MediaCodec.BufferInfo();
                // feed every free input buffer, then drain every ready output without waiting: the old one-in /
                // one-out loop with 5 ms waits took 6 s for 25 s of sound (each 16 KB input makes 4 AAC frames)
                boolean ended = false;
                while (!ended) {
                    boolean idle = true;
                    while (!eos) {
                        int ii = enc.dequeueInputBuffer(0);
                        if (ii < 0) break;
                        idle = false;
                        ByteBuffer ib = enc.getInputBuffer(ii);
                        int n = in.read(buf, 0, Math.min(buf.length, ib.remaining()) & ~3);
                        long pts = frames * 1_000_000L / 48000;
                        if (n <= 0) {
                            enc.queueInputBuffer(ii, 0, 0, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            eos = true;
                        } else {
                            ib.put(buf, 0, n);
                            enc.queueInputBuffer(ii, 0, n, pts, 0);
                            frames += n / 4;
                        }
                    }
                    int oi;
                    while ((oi = enc.dequeueOutputBuffer(bi, idle ? 2000 : 0)) >= 0) {
                        idle = false;
                        if ((bi.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && bi.size > 0) {
                            ByteBuffer ob = enc.getOutputBuffer(oi);
                            byte[] b = new byte[bi.size];
                            ob.position(bi.offset);
                            ob.get(b);
                            data.add(b);
                            info.add(new long[] { bi.presentationTimeUs, bi.size, bi.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME });
                        }
                        enc.releaseOutputBuffer(oi, false);
                        if ((bi.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            ended = true;
                            break;
                        }
                    }
                }
                Log.i(TAG, "audio encoded in " + (System.currentTimeMillis() - t0) + " ms, " + data.size() + " AAC frames");
            } catch (Throwable e) {
                error = e;
                Log.e(TAG, "audio encode failed", e);
            } finally {
                if (enc != null) try { enc.release(); } catch (Throwable ignored) {}
                formatReady.countDown();
                done.countDown();
            }
        }, "LeoAudio").start();
    }

    Format format() throws Throwable {
        formatReady.await();
        if (error != null) throw error;
        return format;
    }

    void await() throws Throwable {
        done.await();
        if (error != null) throw error;
    }
}
