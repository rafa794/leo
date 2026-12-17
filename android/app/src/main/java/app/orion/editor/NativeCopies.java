package app.orion.editor;

import android.content.Context;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import com.google.common.collect.ImmutableList;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Light copies of the main track's videos for the native preview: 540 / 720 p, no sound, EVERY frame a key frame. A
 * piece cut from one starts exactly on a key frame, so (declared with setStartsAtKeyFrame, pre-warming off) the decoder
 * goes on across the cut instead of starting again: measured on the S22, a cut then costs nothing
 * (docs/agents/native-inventory.md, "Measured on the S22 (17 Dec)"). Made in the background after a preview load, only
 * for projects with cuts; the originals play until every one is ready. Never used by the export.
 * Files: cacheDir/render/k-*.mp4 + .idx (its frame times). All calls on the main thread.
 */
final class NativeCopies {
    private static final String TAG = "LeoCopies";
    /** sources up to this long are copied whole; of longer ones, only what the project uses */
    private static final long WHOLE_US = 30_000_000L;
    private static final long PAD_US = 2_000_000L, JOIN_US = 10_000_000L;
    /** a project that uses more than this plays the originals (time, heat and ~1 MB per second) */
    private static final long MAX_US = 600_000_000L;
    private static final long CAP_BYTES = 1_500_000_000L, FREE_BYTES = 1_500_000_000L;

    /** What a piece needs: source `uri` from a to b (µs), shown at `side` px of short side. */
    static final class Need {
        final String uri;
        final long a, b;
        final int side;

        Need(String uri, long a, long b, int side) {
            this.uri = uri;
            this.a = a;
            this.b = b;
            this.side = side;
        }
    }

    /** Where a piece plays in its copy (µs). */
    static final class Pick {
        final File file;
        final long start, end, dur;

        Pick(File file, long start, long end, long dur) {
            this.file = file;
            this.start = start;
            this.end = end;
            this.dur = dur;
        }
    }

    private static final class Copy {
        File file;
        long from, to;
        int side;
        /** source time = copy time + off */
        long off, dur;
        long[] times;
    }

    private static final class Todo {
        String uri, name;
        long from, to, srcDur;
        int side;
    }

    private final Context ctx;
    private final File dir;
    private final Handler main = new Handler(Looper.getMainLooper());
    /** copies on disk, per source key */
    private Map<String, List<Copy>> have = null;
    private final Set<String> failed = new HashSet<>();
    private final Set<File> used = new HashSet<>();
    private final Map<String, String> srcKeys = new HashMap<>();
    private List<Todo> todo = new ArrayList<>();
    private Runnable whenReady = null;
    private Transformer running = null;
    private String runningName = null;
    private long t0 = 0;

    NativeCopies(Context ctx, File dir) {
        this.ctx = ctx;
        this.dir = dir;
    }

    /** A source's identity: its address and size (a gallery id can be given again to another video). */
    private String srcKey(String uri) {
        String k = srcKeys.get(uri);
        if (k != null) return k;
        long size = 0;
        try (android.content.res.AssetFileDescriptor fd = ctx.getContentResolver().openAssetFileDescriptor(Uri.parse(uri), "r")) {
            if (fd != null) size = fd.getLength();
        } catch (Exception ignored) {
        }
        k = Integer.toHexString(uri.hashCode()) + "-" + size;
        srcKeys.put(uri, k);
        return k;
    }

    private void scan() {
        if (have != null) return;
        have = new HashMap<>();
        File[] fs = dir.listFiles();
        if (fs == null) return;
        for (File f : fs) {
            String n = f.getName();
            if (!n.startsWith("k-")) continue;
            if (n.endsWith(".part")) f.delete(); // (left by a session that was closed half way)
            if (!n.endsWith(".mp4")) continue;
            Copy c = read(f);
            if (c == null) f.delete();
            else add(c);
        }
    }

    private static String keyOf(File f) {
        String[] p = f.getName().split("-");
        return p[1] + "-" + p[2];
    }

    private void add(Copy c) {
        have.computeIfAbsent(keyOf(c.file), k -> new ArrayList<>()).add(c);
    }

    private static File idx(File f) {
        return new File(f.getPath() + ".idx");
    }

    private static Copy read(File f) {
        try (BufferedReader r = new BufferedReader(new FileReader(idx(f)))) {
            String[] h = r.readLine().split(" ");
            Copy c = new Copy();
            c.file = f;
            c.from = Long.parseLong(h[0]);
            c.to = Long.parseLong(h[1]);
            c.side = Integer.parseInt(h[2]);
            c.off = Long.parseLong(h[3]);
            c.dur = Long.parseLong(h[4]);
            String[] t = r.readLine().split(" ");
            c.times = new long[t.length];
            for (int i = 0; i < t.length; i++) c.times[i] = Long.parseLong(t[i]);
            return c;
        } catch (Exception e) {
            return null;
        }
    }

    private Copy covering(Need n) {
        List<Copy> l = have.get(srcKey(n.uri));
        Copy best = null;
        if (l != null) for (Copy c : l) {
            if (c.from > n.a || c.to < n.b || c.side < n.side || (best != null && best.side <= c.side)) continue;
            if (c.file.exists()) best = c; // (Android can empty the cache by itself)
        }
        return best;
    }

    /** Every piece's place in its copy, or null while any is missing (copies and originals are not mixed: the originals
     *  need the pre-warming that the copies must not have). */
    List<Pick> pick(List<Need> needs) {
        scan();
        List<Pick> out = new ArrayList<>();
        Set<File> now = new HashSet<>();
        for (Need n : needs) {
            Copy c = covering(n);
            if (c == null) return null;
            long want = n.a - c.off, len = n.b - n.a;
            int i = Arrays.binarySearch(c.times, want);
            if (i < 0) {
                i = Math.min(-i - 1, c.times.length - 1);
                if (i > 0 && want - c.times[i - 1] < c.times[i] - want) i--;
            }
            // (the piece keeps its length: a start moved later must not push its end past the file)
            while (i > 0 && c.times[i] + len > c.dur) i--;
            out.add(new Pick(c.file, c.times[i], c.times[i] + len, Math.max(c.dur, c.times[i] + len)));
            now.add(c.file);
        }
        used.clear();
        used.addAll(now);
        for (File f : now) f.setLastModified(System.currentTimeMillis());
        return out;
    }

    /** Makes the missing copies in the background, then calls `ready` (replaces what was asked before). */
    void want(List<Need> needs, Map<String, Long> srcDur, Runnable ready) {
        scan();
        Map<String, List<Need>> by = new java.util.LinkedHashMap<>();
        for (Need n : needs) if (covering(n) == null) by.computeIfAbsent(n.uri, k -> new ArrayList<>()).add(n);
        List<Todo> list = new ArrayList<>();
        long sum = 0;
        for (Map.Entry<String, List<Need>> e : by.entrySet()) {
            long dur = srcDur.getOrDefault(e.getKey(), 0L);
            int side = 0;
            for (Need n : e.getValue()) side = Math.max(side, n.side);
            List<long[]> spans = new ArrayList<>();
            if (dur > 0 && dur <= WHOLE_US) spans.add(new long[] { 0, Long.MAX_VALUE });
            else {
                List<Need> l = e.getValue();
                l.sort((x, y) -> Long.compare(x.a, y.a));
                for (Need n : l) {
                    long a = Math.max(0, n.a - PAD_US), b = n.b + PAD_US;
                    if (dur > 0 && b >= dur) b = Long.MAX_VALUE;
                    long[] last = spans.isEmpty() ? null : spans.get(spans.size() - 1);
                    if (last != null && (last[1] == Long.MAX_VALUE || a - last[1] < JOIN_US)) last[1] = Math.max(last[1], b);
                    else spans.add(new long[] { a, b });
                }
            }
            for (long[] s : spans) {
                Todo t = new Todo();
                t.uri = e.getKey();
                t.from = s[0] / 1000 * 1000; // (whole ms: how the clip is cut below)
                t.to = s[1] == Long.MAX_VALUE ? s[1] : s[1] / 1000 * 1000;
                t.side = side;
                t.srcDur = dur;
                t.name = "k-" + srcKey(t.uri) + "-" + t.from / 1000 + "-" + (t.to == Long.MAX_VALUE ? "end" : t.to / 1000) + "-" + side + ".mp4";
                if (failed.contains(t.name)) {
                    Log.i(TAG, "a copy failed before: the originals play");
                    stop();
                    return;
                }
                sum += (t.to == Long.MAX_VALUE ? Math.max(dur, t.from) : t.to) - t.from;
                list.add(t);
            }
        }
        if (sum > MAX_US || (!list.isEmpty() && dir.getUsableSpace() < FREE_BYTES)) {
            Log.i(TAG, "not copied: " + sum / 1_000_000 + " s of video, " + dir.getUsableSpace() / 1_000_000 + " MB free");
            stop();
            return;
        }
        boolean goesOn = false;
        for (Todo t : list) goesOn |= t.name.equals(runningName);
        if (!goesOn) stop();
        if (list.isEmpty()) return;
        Log.i(TAG, list.size() + " to make, " + sum / 1_000_000 + " s of video");
        todo = list;
        whenReady = ready;
        totalUs = sum;
        doneUs = 0;
        t0 = System.currentTimeMillis();
        // (a moment after the load: the players get going first)
        main.removeCallbacks(step);
        main.postDelayed(step, 500);
    }

    private long totalUs, doneUs;
    private long runningUs;

    /**
     * For the «Preparando tus clips» screen: {seconds of video to copy, seconds done (the running copy's progress
     * included), still working}. Main thread.
     */
    double[] status() {
        double run = 0;
        if (running != null) {
            androidx.media3.transformer.ProgressHolder h = new androidx.media3.transformer.ProgressHolder();
            if (running.getProgress(h) == Transformer.PROGRESS_STATE_AVAILABLE) run = runningUs * h.progress / 100.0;
        }
        boolean busy = !todo.isEmpty() && whenReady != null;
        return new double[] { totalUs / 1e6, Math.min(totalUs, doneUs + run) / 1e6, busy ? 1 : 0 };
    }

    /** Stops what is being made (an export needs the encoder; another project). */
    void stop() {
        todo = new ArrayList<>();
        whenReady = null;
        main.removeCallbacks(step);
        if (running != null) running.cancel();
        if (runningName != null) new File(dir, runningName + ".part").delete();
        running = null;
        runningName = null;
    }

    /** Playing starts: the decoders and the encoder are for it. The copy being made starts again when it stops; one put
     *  off twice goes on to its end (else someone who plays every few seconds would never get it). */
    void yield() {
        if (running == null || putOff.merge(runningName, 1, Integer::sum) > 2) return;
        Log.i(TAG, "put off while playing: " + runningName);
        running.cancel();
        new File(dir, runningName + ".part").delete();
        running = null;
        runningName = null;
    }

    private final Map<String, Integer> putOff = new HashMap<>();

    /** Playing stopped: on with the copies that waited. */
    void kick() {
        if (todo.isEmpty() || running != null) return;
        main.removeCallbacks(step);
        main.postDelayed(step, 300);
    }

    /** Deletes every copy. */
    void clear() {
        stop();
        have = null;
        failed.clear();
        used.clear();
    }

    /** set by the preview: no new copy starts while it plays */
    java.util.function.BooleanSupplier playing = () -> false;

    private final Runnable step = this::next;

    private void next() {
        if (runningName != null || whenReady == null) return;
        if (todo.isEmpty()) {
            Runnable r = whenReady;
            whenReady = null;
            Log.i(TAG, "all ready in " + (System.currentTimeMillis() - t0) + " ms");
            trim();
            r.run();
            return;
        }
        if (playing.getAsBoolean()) return; // (kick() comes back)
        final Todo t = todo.get(0);
        runningUs = (t.to == Long.MAX_VALUE ? Math.max(t.srcDur, t.from) : t.to) - t.from;
        final File out = new File(dir, t.name), tmp = new File(out.getPath() + ".part");
        final long s0 = System.currentTimeMillis();
        MediaItem.ClippingConfiguration.Builder cut = new MediaItem.ClippingConfiguration.Builder().setStartPositionUs(t.from);
        if (t.to != Long.MAX_VALUE) cut.setEndPositionUs(t.to);
        EditedMediaItem item = new EditedMediaItem.Builder(new MediaItem.Builder().setUri(Uri.parse(t.uri)).setClippingConfiguration(cut.build()).build())
            .setRemoveAudio(true)
            .setEffects(new Effects(ImmutableList.of(), ImmutableList.of(Presentation.createForShortSide(t.side))))
            .build();
        runningName = t.name;
        running = new Transformer.Builder(ctx)
            .setVideoMimeType(MimeTypes.VIDEO_H264)
            .setEncoderFactory(new DefaultEncoderFactory.Builder(ctx)
                // (0 = every frame a key frame)
                .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setiFrameIntervalSeconds(0).setBitrate(t.side > 540 ? 12_000_000 : 8_000_000).build())
                .setEnableFallback(true).build())
            .addListener(new Transformer.Listener() {
                @Override
                public void onCompleted(Composition c, ExportResult r) {
                    if (!t.name.equals(runningName)) return;
                    running = null;
                    new Thread(() -> {
                        final Copy k = index(t, tmp, out);
                        main.post(() -> {
                            if (!t.name.equals(runningName)) {
                                out.delete();
                                idx(out).delete();
                                return;
                            }
                            runningName = null;
                            if (k == null) {
                                fail(t, tmp, "not every frame is a key frame, or unreadable");
                                return;
                            }
                            add(k);
                            Log.i(TAG, out.getName() + ": " + k.times.length + " frames, " + out.length() / 1024 + " KB, " + (System.currentTimeMillis() - s0) + " ms, offset " + k.off / 1000.0 + " ms");
                            todo.removeIf(x -> x.name.equals(t.name));
                            doneUs += runningUs;
                            next();
                        });
                    }).start();
                }

                @Override
                public void onError(Composition c, ExportResult r, ExportException e) {
                    if (!t.name.equals(runningName)) return;
                    runningName = null;
                    running = null;
                    fail(t, tmp, String.valueOf(e));
                }
            })
            .build();
        // (HDR camera footage: the preview is SDR, like NativeExportPlugin.sdr)
        running.start(new Composition.Builder(new EditedMediaItemSequence.Builder(item).build())
            .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL).build(), tmp.getPath());
    }

    private void fail(Todo t, File tmp, String why) {
        Log.w(TAG, t.name + " failed, the originals go on playing: " + why);
        tmp.delete();
        failed.add(t.name);
        todo = new ArrayList<>();
        whenReady = null;
    }

    private Copy index(Todo t, File tmp, File out) {
        try {
            Copy c = new Copy();
            c.file = out;
            c.from = t.from;
            c.to = t.to;
            c.side = t.side;
            List<Long> times = new ArrayList<>();
            MediaExtractor x = new MediaExtractor();
            try {
                x.setDataSource(tmp.getPath());
                MediaFormat f = video(x);
                if (f.containsKey(MediaFormat.KEY_DURATION)) c.dur = f.getLong(MediaFormat.KEY_DURATION);
                while (x.getSampleTime() >= 0) {
                    if ((x.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0) return null;
                    times.add(x.getSampleTime());
                    if (!x.advance()) break;
                }
            } finally {
                x.release();
            }
            if (times.isEmpty()) return null;
            c.times = new long[times.size()];
            for (int i = 0; i < c.times.length; i++) c.times[i] = times.get(i);
            Arrays.sort(c.times);
            c.dur = Math.max(c.dur, c.times[c.times.length - 1] + 1);
            // the same first frame in both files gives the copy's place in the source
            long first = Long.MAX_VALUE;
            x = new MediaExtractor();
            try {
                x.setDataSource(ctx, Uri.parse(t.uri), null);
                video(x);
                x.seekTo(t.from, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                // (decode order isn't display order: a few frames past the first one found)
                for (int after = 0; after < 8 && x.getSampleTime() >= 0; ) {
                    long s = x.getSampleTime();
                    if (s >= t.from) {
                        first = Math.min(first, s);
                        after++;
                    }
                    if (!x.advance()) break;
                }
            } finally {
                x.release();
            }
            c.off = first == Long.MAX_VALUE ? t.from : first - c.times[0];
            try (PrintWriter w = new PrintWriter(idx(out))) {
                w.println(c.from + " " + c.to + " " + c.side + " " + c.off + " " + c.dur);
                StringBuilder b = new StringBuilder();
                for (long s : c.times) b.append(s).append(' ');
                w.println(b.toString().trim());
            }
            return tmp.renameTo(out) ? c : null;
        } catch (Exception e) {
            Log.w(TAG, "index", e);
            return null;
        }
    }

    private static MediaFormat video(MediaExtractor x) throws Exception {
        for (int i = 0; i < x.getTrackCount(); i++) {
            MediaFormat f = x.getTrackFormat(i);
            if (String.valueOf(f.getString(MediaFormat.KEY_MIME)).startsWith("video/")) {
                x.selectTrack(i);
                return f;
            }
        }
        throw new Exception("no video track");
    }

    /** Oldest copies out past the limit (never those in use). */
    private void trim() {
        List<Copy> all = new ArrayList<>();
        long sum = 0;
        for (List<Copy> l : have.values()) for (Copy c : l) {
            all.add(c);
            sum += c.file.length();
        }
        all.sort((a, b) -> Long.compare(a.file.lastModified(), b.file.lastModified()));
        for (Copy c : all) {
            if (sum <= CAP_BYTES) break;
            if (used.contains(c.file) || System.currentTimeMillis() - c.file.lastModified() < 600_000) continue;
            sum -= c.file.length();
            c.file.delete();
            idx(c.file).delete();
            have.get(keyOf(c.file)).remove(c);
        }
    }
}
