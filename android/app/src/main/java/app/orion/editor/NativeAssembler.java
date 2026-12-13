package app.orion.editor;

import android.util.Log;
import androidx.media3.common.Format;
import androidx.media3.common.Metadata;
import androidx.media3.common.MimeTypes;
import androidx.media3.muxer.BufferInfo;
import androidx.media3.muxer.Muxer;
import androidx.media3.muxer.MuxerException;
import androidx.media3.transformer.DefaultMuxer;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;

/**
 * One MP4 written by several Transformers at once (NativeExportPlugin runs the pieces of a video in parallel).
 * Each part gets a muxer from {@link #factory(int)}: the first part not finished yet ("live") writes straight into
 * the final file; the parts after it keep their encoded samples in a spill file in the cache and are copied into the
 * final file as soon as every part before them is done — while the export goes on. Part k's timestamps are shifted by
 * the length of the parts before it. All parts use the same encoder settings, so their formats match.
 */
final class NativeAssembler {
    private static final String TAG = "LeoNative";

    private final Muxer out;
    private final long[] offsetUs;
    private final Part[] parts;
    private final Map<String, Integer> track = new HashMap<>(); // "video" / "audio" → final track
    private final Map<String, Long> last = new HashMap<>();
    private volatile int live = 0; // index of the part that writes straight into the final file
    private final CountDownLatch finished = new CountDownLatch(1);
    private volatile Throwable error = null;
    private final File spillDir;
    private boolean closed = false;

    private NativeAudio audio;
    private int audioTrack = -1;

    /** Leo's mixed sound: its track is added now (before the video starts writing), its samples when the video is done. */
    void setAudio(NativeAudio a) throws Throwable {
        audio = a;
        audioTrack = out.addTrack(a.format());
        track.put("audio", -1); // parts have no sound of their own
    }

    private void writeAudio() throws Throwable {
        if (audio == null) return;
        audio.await();
        for (int i = 0; i < audio.data.size(); i++) {
            long[] f = audio.info.get(i);
            out.writeSampleData(audioTrack, ByteBuffer.wrap(audio.data.get(i)), new BufferInfo(f[0], (int) f[1], (int) f[2]));
        }
    }

    NativeAssembler(String path, long[] durUs, File spillDir) throws MuxerException {
        long total = 0;
        offsetUs = new long[durUs.length];
        for (int i = 0; i < durUs.length; i++) {
            offsetUs[i] = total;
            total += durUs[i];
        }
        out = new DefaultMuxer.Factory().setVideoDurationUs(total).create(path);
        parts = new Part[durUs.length];
        this.spillDir = spillDir;
        for (int i = 0; i < parts.length; i++) parts[i] = new Part(i);
    }

    Muxer.Factory factory(final int k) {
        final DefaultMuxer.Factory types = new DefaultMuxer.Factory();
        return new Muxer.Factory() {
            @Override
            public Muxer create(String ignoredPath) {
                return parts[k];
            }

            @Override
            public ImmutableList<String> getSupportedSampleMimeTypes(int trackType) {
                return types.getSupportedSampleMimeTypes(trackType);
            }
        };
    }

    /** Waits until every part is in the final file and it is closed. */
    void await() throws Throwable {
        finished.await();
        if (error != null) throw error;
    }

    /** Stops everything (an error or a cancel): the final file is left incomplete for the caller to delete. */
    synchronized void abort() {
        for (Part p : parts) p.dropSpill();
        if (!closed) {
            closed = true;
            try {
                out.close();
            } catch (Throwable ignored) {
            }
        }
        finished.countDown();
    }

    private static String kind(Format f) {
        return MimeTypes.isVideo(f.sampleMimeType) ? "video" : MimeTypes.isAudio(f.sampleMimeType) ? "audio" : "other";
    }

    /** Only the live part's thread (or its flusher) calls this, under that part's lock: one writer at a time. */
    private void writeFinal(String kd, long ptsUs, ByteBuffer data, int size, int flags) throws MuxerException {
        Integer to = track.get(kd);
        if (to == null || to < 0) return;
        Long prev = last.get(kd);
        if (prev != null && ptsUs <= prev) ptsUs = prev + 1; // AAC padding at a join can overlap by a few ms
        last.put(kd, ptsUs);
        out.writeSampleData(to, data, new BufferInfo(ptsUs, size, flags));
    }

    private final class Part implements Muxer {
        final int k;
        final List<String> kinds = new ArrayList<>();
        // spilled samples: kind index, pts (already shifted), size, flags, offset in the spill file
        final List<long[]> index = new ArrayList<>();
        RandomAccessFile spill = null;
        long spillLen = 0;
        int flushed = 0;
        boolean done = false;

        Part(int k) {
            this.k = k;
        }

        @Override
        public int addTrack(Format format) throws MuxerException {
            synchronized (NativeAssembler.this) {
                String kd = kind(format);
                if (!track.containsKey(kd) && !kd.equals("other")) track.put(kd, out.addTrack(format));
                kinds.add(kd);
                return kinds.size() - 1;
            }
        }

        @Override
        public void writeSampleData(int trackId, ByteBuffer data, BufferInfo info) throws MuxerException {
            String kd = kinds.get(trackId);
            long pts = info.presentationTimeUs + offsetUs[k];
            synchronized (this) {
                if (closed) return;
                if (live == k && flushed == index.size()) {
                    writeFinal(kd, pts, data, info.size, info.flags);
                    return;
                }
                // not our turn yet (or our spilled samples are still being copied): keep it in the spill file
                try {
                    if (spill == null) spill = new RandomAccessFile(new File(spillDir, "native-part-" + System.nanoTime() + "-" + k), "rw");
                    FileChannel ch = spill.getChannel();
                    ByteBuffer d = data.duplicate();
                    d.limit(d.position() + info.size);
                    long at = spillLen;
                    while (d.hasRemaining()) spillLen += ch.write(d, spillLen);
                    index.add(new long[] { trackId, pts, info.size, info.flags, at });
                } catch (Exception e) {
                    throw new MuxerException("spill", e);
                }
            }
        }

        /**
         * Copies this part's spilled samples into the final file, one sample per lock so the part's own thread can
         * keep spilling meanwhile; returns when it has caught up (from then on the part writes straight through).
         */
        void flushSpill() throws MuxerException {
            ByteBuffer buf = null;
            try {
                for (;;) {
                    synchronized (this) {
                        if (closed || flushed >= index.size()) return;
                        long[] s = index.get(flushed);
                        int size = (int) s[2];
                        if (buf == null || buf.capacity() < size) buf = ByteBuffer.allocateDirect(Math.max(size, 1 << 20));
                        buf.clear();
                        buf.limit(size);
                        FileChannel ch = spill.getChannel();
                        long pos = s[4];
                        while (buf.hasRemaining()) {
                            int n = ch.read(buf, pos);
                            if (n < 0) throw new Exception("spill too short");
                            pos += n;
                        }
                        buf.flip();
                        writeFinal(kinds.get((int) s[0]), s[1], buf, size, (int) s[3]);
                        flushed++;
                    }
                }
            } catch (MuxerException e) {
                throw e;
            } catch (Exception e) {
                throw new MuxerException("spill read", e);
            }
        }

        void dropSpill() {
            synchronized (this) {
                if (spill != null) {
                    try {
                        spill.close();
                    } catch (Exception ignored) {
                    }
                    spill = null;
                }
            }
            File[] left = spillDir.listFiles((d, n) -> n.startsWith("native-part-") && n.endsWith("-" + k));
            if (left != null) for (File f : left) f.delete();
        }

        @Override
        public void addMetadataEntry(Metadata.Entry entry) {
            synchronized (NativeAssembler.this) {
                if (k == 0 && !closed) out.addMetadataEntry(entry);
            }
        }

        @Override
        public void close() throws MuxerException {
            final long t0 = System.nanoTime();
            Part next = null;
            synchronized (NativeAssembler.this) {
                done = true;
                if (closed || live != k) {
                    Log.i(TAG, "part " + k + " finished (waits for the parts before it)");
                    return;
                }
                // the final file passes to the next parts: whole ones that are already finished, then the first one
                // still running (its spilled samples are copied below, outside the lock, while it keeps going)
                try {
                    flushSpill();
                    dropSpill();
                    live++;
                    while (live < parts.length && parts[live].done) {
                        parts[live].flushSpill();
                        parts[live].dropSpill();
                        live++;
                    }
                    if (live == parts.length) {
                        writeAudio();
                        closed = true;
                        out.close();
                        finished.countDown();
                    } else next = parts[live];
                } catch (Throwable e) {
                    error = e;
                    abort();
                    throw e instanceof MuxerException ? (MuxerException) e : new MuxerException("assemble", e);
                }
            }
            Log.i(TAG, "part " + k + " closed, finished parts copied in " + (System.nanoTime() - t0) / 1_000_000 + " ms");
            if (next != null) {
                final Part n = next;
                new Thread(() -> {
                    long t1 = System.nanoTime();
                    try {
                        n.flushSpill();
                    } catch (Throwable e) {
                        error = e;
                        abort();
                    }
                    Log.i(TAG, "part " + n.k + " caught up (spill copied in " + (System.nanoTime() - t1) / 1_000_000 + " ms)");
                }, "LeoNativeFlush").start();
            }
        }
    }
}
