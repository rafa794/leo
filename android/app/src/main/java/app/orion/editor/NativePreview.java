package app.orion.editor;

import android.graphics.Color;
import android.graphics.SurfaceTexture;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Surface;
import android.view.TextureView;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.Size;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.CompositionPlayer;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.google.common.collect.ImmutableSet;
import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Native preview (phase 4 of the native plan). The main track is played one unit at a time (a piece = one clip, or a
 * transition) on two players that take turns on two TextureViews: while one shows its unit, the other has the next
 * one ready and paused on its first frame, so a cut is a swap of views (no ~200 ms decoder start, measured on the
 * S22 with one sequence). Each overlay video track is its own single-sequence player on a transparent TextureView
 * stacked above (a multi-input CompositionPlayer stopped putting out frames on the S22). All of it sits under the
 * WebView, which turns transparent over the viewer and draws the texts / stickers / selection, and plays the sound;
 * it follows this clock ("previewTime" events). Same compositions as the native export (NativeExportPlugin.run,
 * preview = true).
 */
final class NativePreview {
    private static final String TAG = "LeoPreview";
    private static NativePreview instance;

    static NativePreview get(NativeExportPlugin plugin) {
        if (instance == null) instance = new NativePreview(plugin);
        return instance;
    }

    /** A player on its own view. */
    private final class Lane {
        final TextureView view;
        Surface surface;
        Size size = new Size(2, 2);
        CompositionPlayer player;
        /** main lanes: the unit loaded (-1 none) */
        int unit = -1;
        boolean seeking = false;
        double pendingSeek = -1;
        /** play() was called (read from the player's thread in the frame listener) */
        volatile boolean started = false;
        /** how far this unit's player had run ahead when it came on screen (it starts LEAD early): taken off the
         *  clock, so the timeline doesn't jump forward at every cut (the sound following it sped up) */
        double skew = 0;

        Lane(boolean opaque) {
            view = new TextureView(plugin.getActivity());
            view.setOpaque(opaque);
            view.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
                @Override
                public void onSurfaceTextureAvailable(SurfaceTexture st, int w, int h) {
                    surface = new Surface(st);
                    size = new Size(w, h);
                    if (player != null) player.setVideoSurface(surface, size);
                }

                @Override
                public void onSurfaceTextureSizeChanged(SurfaceTexture st, int w, int h) {
                    size = new Size(w, h);
                    if (player != null && surface != null) player.setVideoSurface(surface, size);
                }

                @Override
                public boolean onSurfaceTextureDestroyed(SurfaceTexture st) {
                    if (player != null && surface != null) player.clearVideoSurface(surface);
                    surface = null;
                    return true;
                }

                @Override
                public void onSurfaceTextureUpdated(SurfaceTexture st) {}
            });
        }

        void load(Composition c, int unit) {
            release();
            this.unit = unit;
            skew = 0;
            CompositionPlayer.Builder pb = new CompositionPlayer.Builder(plugin.getContext());
            // (Media3 team: safe to turn on, becoming the default; fixes stalls at cuts at 2x, androidx/media #3453.
            // `setprop debug.leo.tune pvpsmp=0` turns it off for comparing)
            if (!"0".equals(NativeExportPlugin.tuneStatic("pvpsmp", "1"))) pb.setPerStreamMediaProgressionEnabled(true);
            // a transition's two sides are mixed by the compositor: the multi-input graph (only there)
            if (c.sequences.size() > 1) pb.setVideoGraphFactory(new androidx.media3.effect.MultipleInputVideoGraph.Factory());
            // main lanes: the project's sound (Leo's mix) for this unit's span plays in the same player
            Composition withSound = view.isOpaque() ? withMix(c, unit) : c;
            CompositionPlayer p = pb.build();
            try {
                p.setComposition(withSound);
            } catch (RuntimeException e) {
                // (never the app down for the sound: this unit plays without it)
                Log.e(TAG, "unit " + unit + " refused with its sound, playing it without", e);
                p.setComposition(c);
            }
            p.addListener(new Player.Listener() {
                @Override
                public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_READY && seeking) {
                        seeking = false;
                        if (pendingSeek >= 0) {
                            double s = pendingSeek;
                            pendingSeek = -1;
                            seekLocal(s);
                        }
                    }
                }

                @Override
                public void onRenderedFirstFrame() {
                    // a seek's frame is on screen: the newest position asked meanwhile goes next
                    if (seeking) {
                        seeking = false;
                        if (pendingSeek >= 0) {
                            double s = pendingSeek;
                            pendingSeek = -1;
                            seekLocal(s);
                        }
                    }
                }

                @Override
                public void onPlayerError(androidx.media3.common.PlaybackException e) {
                    Log.e(TAG, "player failed (unit " + Lane.this.unit + ")", e);
                    if (player != p) return; // (an old player of this lane: already replaced)
                    JSObject o = new JSObject();
                    o.put("error", String.valueOf(e.getMessage()));
                    plugin.emit("previewError", o);
                }
            });
            if (surface != null) p.setVideoSurface(surface, size);
            if (scrubbing) p.setScrubbingModeEnabled(true);
            // frames really sent to the screen by the main lanes (logged once a second: fps + longest gap)
            if (view.isOpaque()) p.setVideoFrameMetadataListener((pts, releaseNs, fmt, mf) -> {
                synchronized (shown) {
                    if (Lane.this == cur) {
                        shown.add(releaseNs);
                        lastPts = pts;
                        lastRelease = releaseNs;
                    }
                    // starting: the 2nd frame shown after play (the 1st may be the seek's still frame) starts the clock
                    // at its own time and position (a player's position right after a seek is still the old one)
                    if (Lane.this == cur && !clockRunning && playing && releaseNs > playAt && startNs < 0) {
                        if (++startFrames >= 2) {
                            startLocal = pts / 1e6;
                            startNs = releaseNs;
                        }
                    }
                    if (Lane.this == other && cutAt > 0 && started) {
                        Log.i(TAG, "next unit " + unit + ": first frame " + Math.round((releaseNs - cutAt) / 1e6) + " ms after its early start, state before " + stateAtCut);
                        cutAt = 0;
                    }
                    if (Lane.this == cur && cutAt > 0) {
                        Log.i(TAG, "cut to unit " + unit + ": first frame " + Math.round((releaseNs - cutAt) / 1e6) + " ms after play(), state before " + stateAtCut);
                        cutAt = 0;
                    }
                }
            });
            p.prepare();
            player = p;
        }

        /** Seeks to `s` seconds of its own composition; while a seek runs only the newest waits. */
        void seekLocal(double s) {
            if (player == null) return;
            skew = 0;
            // dragging the playhead: Media3's scrubbing mode takes every position (it drops the ones it is too late
            // for) and shows the frames it can; waiting for READY there left every seek waiting
            if (scrubbing) {
                player.seekTo(Math.max(0, Math.round(s * 1000)));
                return;
            }
            if (seeking) {
                pendingSeek = s;
                return;
            }
            seeking = true;
            player.seekTo(Math.max(0, Math.round(s * 1000)));
        }

        double local() {
            return player == null ? 0 : player.getCurrentPosition() / 1000.0;
        }

        void release() {
            started = false;
            // (marked replaced first: a release that times out reports it as an error of this player)
            CompositionPlayer old = player;
            player = null;
            if (old != null) old.release();
            unit = -1;
            seeking = false;
            pendingSeek = -1;
        }

        void show(boolean on) {
            view.setAlpha(on ? 1f : 0f);
        }
    }

    private final NativeExportPlugin plugin;
    private final Handler main = new Handler(Looper.getMainLooper());
    private List<Composition> units = new ArrayList<>();
    private List<double[]> spans = new ArrayList<>();
    private List<Composition> tracks = new ArrayList<>();
    private double total = 0;
    private Lane laneA, laneB;
    /** the main lane on screen, and the other one (the next unit waits there) */
    private Lane cur, other;
    private final List<Lane> overlays = new ArrayList<>();
    private boolean playing = false;
    private int ticks = 0;
    /** the next unit is still to be got ready (put off while starting, see showAt) */
    private boolean nextPending = false;
    /** this play already started again from scratch once (see tick) */
    private boolean retried = false;
    private double[] rect = { 0, 0, 2, 2 };
    private boolean scrubbing = false;
    /** release times (ns) of the frames shown by the main lane on screen, for the log */
    private final List<Long> shown = new ArrayList<>();
    private volatile long cutAt = 0;
    private int seeks = 0;
    private long scrubLogAt = 0;
    /** how long before its cut the next unit starts playing, hidden (s) */
    private static final double LEAD = 0.12;
    private volatile int stateAtCut = 0;
    /** the project's sound (Leo's mix, see setAudio) and its whole length (µs); null = the page plays the sound */
    private File mix = null;
    private long mixUs = 0;
    /** the main lane's last frame on screen (its own time, µs) and when it was released (ns), for the sound offset */
    private volatile long lastPts = -1, lastRelease = 0;
    /** sound vs picture (s, + = the picture ahead) measured while playing, the last one and those of the last ~1 s */
    private double av = Double.NaN;
    private final List<Double> avs = new ArrayList<>();

    private NativePreview(NativeExportPlugin plugin) {
        this.plugin = plugin;
    }

    /** The preview's sound: Leo's mix of the whole timeline (the export's), played in each main unit's player for its
     *  span, so picture and sound share one clock (the sound's). The loaded players are made again with it. */
    void setAudio(File f, long durUs) {
        mix = f != null && f.exists() ? f : null;
        mixUs = durUs;
        Log.i(TAG, "sound: " + (mix == null ? "none (the page plays it)" : mix.getName() + ", " + Math.round(durUs / 1000.0) + " ms"));
        if (laneA == null || units.isEmpty()) return;
        double at = timeNow();
        boolean was = playing;
        pause();
        for (Lane l : new Lane[] { laneA, laneB }) l.release();
        showAt(at, false);
        // (the whole mix arriving while the quick first one plays: on from where it is)
        if (was) play(at);
    }

    /** `c` (unit `unit`) with the mix's piece for its span as one more, audio-only, sequence. */
    private Composition withMix(Composition c, int unit) {
        if (mix == null || unit < 0 || unit >= spans.size()) return c;
        double[] sp = spans.get(unit);
        // (inside the file: the timeline's spans can end a few µs past the mix)
        long endMs = Math.min(Math.round(sp[1] * 1000), mixUs / 1000), startMs = Math.min(Math.round(sp[0] * 1000), endMs - 1);
        if (startMs < 0) return c;
        MediaItem mi = new MediaItem.Builder()
            .setUri(Uri.fromFile(mix))
            .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(startMs).setEndPositionMs(endMs).build())
            .build();
        // (CompositionPlayer needs the whole file's length)
        EditedMediaItem it = new EditedMediaItem.Builder(mi).setRemoveVideo(true).setDurationUs(mixUs).build();
        List<EditedMediaItemSequence> seqs = new ArrayList<>(c.sequences);
        seqs.add(new EditedMediaItemSequence.Builder(ImmutableSet.of(C.TRACK_TYPE_AUDIO)).addItem(it).build());
        return new Composition.Builder(seqs)
            .setEffects(c.effects)
            .setVideoCompositorSettings(c.videoCompositorSettings)
            .setHdrMode(c.hdrMode)
            .build();
    }

    /** New compositions for the project (after an edit): kept at the current time, paused. */
    void load(List<Composition> units, List<double[]> spans, List<Composition> tracks, double total, int width, int height, PluginCall call) {
        double at = call.getDouble("at", 0.0);
        pause();
        mix = null; // (the page sends this project's sound next: an older mix doesn't fit these spans)
        this.units = units;
        this.spans = spans;
        this.tracks = tracks;
        this.total = total;
        ensureViews(tracks.size());
        place(rect[0], rect[1], rect[2], rect[3], null);
        for (Lane l : new Lane[] { laneA, laneB }) l.release();
        for (int k = 0; k < overlays.size(); k++) {
            Lane o = overlays.get(k);
            o.release();
            // a view keeps showing its last frame after its player is gone: the ones this project doesn't use (left
            // over from a project with more overlay tracks) are hidden, or another project's video shows on top
            boolean used = k < tracks.size();
            o.show(used);
            if (used) o.load(tracks.get(k), k);
        }
        showAt(at, false);
        Log.i(TAG, "loaded " + units.size() + " unit(s), " + tracks.size() + " overlay track(s), " + width + "x" + height + ", at " + at);
        JSObject r = new JSObject();
        r.put("duration", total);
        call.resolve(r);
    }

    /** Where the preview is on the page (CSS px of the WebView) and the colour around it (the app's background). */
    void place(double x, double y, double w, double h, String bg) {
        rect = new double[] { x, y, w, h };
        if (laneA == null) return;
        WebView wv = plugin.getBridge().getWebView();
        float k = wv.getResources().getDisplayMetrics().density;
        for (Lane l : allLanes()) {
            ViewGroup.LayoutParams lp = l.view.getLayoutParams();
            lp.width = Math.max(2, (int) Math.round(w * k));
            lp.height = Math.max(2, (int) Math.round(h * k));
            l.view.setLayoutParams(lp);
            l.view.setX((float) (wv.getX() + x * k));
            l.view.setY((float) (wv.getY() + y * k));
        }
        try {
            if (bg != null) plugin.getActivity().getWindow().getDecorView().setBackgroundColor(Color.parseColor(bg));
        } catch (IllegalArgumentException e) {
            /* not a colour Android reads: keep the window's */
        }
    }

    void play(double at) {
        Log.i(TAG, "play at " + at);
        scrub(false);
        if (cur == null || cur.player == null || Math.abs(timeNow() - at) > 0.08) showAt(at, true);
        else {
            cur.player.play();
            for (Lane o : overlays) if (o.player != null) o.player.play();
        }
        playing = true;
        retried = false;
        playAt = System.nanoTime();
        holdClock(at);
        main.removeCallbacks(tick);
        tick.run();
    }

    void pause() {
        playing = false;
        main.removeCallbacks(tick);
        for (Lane l : allLanes()) if (l.player != null) l.player.pause();
        // (paused, the web shows the picture with its own decoders: the next unit lets go of its own; it is got
        // ready again once playing moves)
        if (other != null && other != cur && other.player != null) other.release();
        nextPending = true;
    }

    /** Shows the frame at `at` (seconds), paused (dragging the playhead: scrubbing mode, newest seek wins). */
    void seek(double at) {
        if (playing) {
            showAt(at, true);
            holdClock(at);
            return;
        }
        scrub(true);
        seeks++;
        long now = System.nanoTime();
        if (now - scrubLogAt > 1_000_000_000L) {
            int n;
            double maxGap = 0;
            synchronized (shown) {
                n = shown.size();
                for (int q = 1; q < n; q++) maxGap = Math.max(maxGap, (shown.get(q) - shown.get(q - 1)) / 1e6);
                shown.clear();
            }
            if (scrubLogAt > 0) Log.i(TAG, "scrub: " + seeks + " positions asked, " + n + " frames shown in the last ~1 s, longest gap " + Math.round(maxGap) + " ms");
            scrubLogAt = now;
            seeks = 0;
        }
        int u = unitAt(at);
        if (cur != null && cur.unit == u) cur.seekLocal(at - spans.get(u)[0]);
        else showAt(at, false);
        for (Lane o : overlays) o.seekLocal(at);
    }

    /** Leaves the native preview: players released, views removed. */
    void stop() {
        pause();
        for (Lane l : allLanes()) {
            l.release();
            ViewGroup p = (ViewGroup) l.view.getParent();
            if (p != null) p.removeView(l.view);
        }
        laneA = laneB = cur = other = null;
        overlays.clear();
    }

    private List<Lane> allLanes() {
        List<Lane> all = new ArrayList<>();
        if (laneA != null) all.add(laneA);
        if (laneB != null) all.add(laneB);
        all.addAll(overlays);
        return all;
    }

    private void scrub(boolean on) {
        if (scrubbing == on) return;
        scrubbing = on;
        // dragging the playhead: Media3's scrubbing mode (1.11) takes every position and shows what it can decode in
        // time, dropping the ones it is late for
        for (Lane l : allLanes()) if (l.player != null) l.player.setScrubbingModeEnabled(on);
    }

    private int unitAt(double at) {
        for (int u = 0; u < spans.size(); u++) if (at < spans.get(u)[1] - 1e-4) return u;
        return Math.max(0, spans.size() - 1);
    }

    /** Where the picture on screen is (timeline seconds), from its player's position. */
    private double picTime() {
        if (cur == null || cur.unit < 0) return 0;
        return spans.get(cur.unit)[0] + cur.local() - cur.skew;
    }

    /** While playing the clock runs on real time from the last play / seek (a player's position right after its
     *  early start at a cut is unreliable: following it made the timeline jump 30-170 ms at every cut and the sound
     *  following it speed up / slow down); it is moved to the picture only when they really part (a stall). */
    private double clockBase = 0;
    private long clockAt = 0;
    /** false from play / seek until the picture really moves (its first unit takes ~0.5 s to start): the clock waits
     *  there, so the sound (which waits for it, "playing" false in the reports) starts with the picture */
    private boolean clockRunning = false;
    private long playAt = 0;
    /** set by the main lane's frame listener while starting (see there); -1 = not yet */
    private volatile long startNs = -1;
    private volatile double startLocal = 0;
    private int startFrames = 0;

    private void setClock(double at) {
        clockBase = at;
        clockAt = System.nanoTime();
    }

    private void holdClock(double at) {
        clockBase = at;
        clockRunning = false;
        clockAt = System.nanoTime();
        synchronized (shown) {
            startNs = -1;
            startFrames = 0;
        }
    }

    private double timeNow() {
        if (!playing) return picTime();
        if (!clockRunning) return clockBase;
        // with its sound the player's position is the sound's clock: that is the time (one clock)
        if (mix != null && cur != null && cur.player != null) return picTime();
        return clockBase + (System.nanoTime() - clockAt) / 1e9;
    }

    /** Puts the unit at `at` on screen from `at`, playing or paused, and the next one ready behind. */
    private void showAt(double at, boolean play) {
        if (units.isEmpty() || laneA == null) return;
        int u = unitAt(at);
        Lane l = other != null && other.unit == u ? other : (cur != null ? cur : laneA);
        if (l.unit != u) l.load(units.get(u), u);
        l.seeking = false;
        l.seekLocal(Math.max(0, at - spans.get(u)[0]));
        Lane o = l == laneA ? laneB : laneA;
        cur = l;
        other = o;
        cur.show(true);
        other.show(false);
        cur.player.setVolume(1f);
        if (play) cur.player.play();
        else cur.player.pause();
        if (play) {
            // starting: the phone's few video decoders go to the picture that has to move now; the next unit is
            // got ready once it does (tick), with time to spare before its cut
            if (other.player != null) other.release();
            nextPending = true;
        } else {
            // (paused / loaded ahead: the web shows the picture with its own decoders, keep the next unit's free)
            if (other.player != null) other.release();
            nextPending = true;
        }
        for (Lane ov : overlays) {
            if (ov.player == null) continue;
            ov.seeking = false;
            ov.seekLocal(at);
            if (play) ov.player.play();
            else ov.player.pause();
        }
    }

    /** The next unit, loaded on the other lane and paused on its first frame (hidden until its cut). */
    private void prepareNext() {
        int n = cur.unit + 1;
        if (n >= units.size() || other.unit == n) return;
        other.load(units.get(n), n);
        other.seekLocal(0);
        other.player.pause();
        // (silent until its cut: it starts a little early, hidden, while the one on screen still sounds)
        other.player.setVolume(0f);
    }

    /** The cut: the other lane (ready on its first frame) starts and comes on screen; this one goes behind. */
    private void cut() {
        Lane next = other;
        if (next.unit != cur.unit + 1) {
            showAt(spans.get(cur.unit)[1], true);
            return;
        }
        if (!next.player.getPlayWhenReady()) {
            stateAtCut = next.player.getPlaybackState() * 10 + (next.seeking ? 1 : 0);
            cutAt = System.nanoTime();
            next.started = true;
            next.player.play();
        }
        // the clock goes on from where it was (the cut), not from where the early-started player already is
        double before = timeNow();
        next.skew = Math.max(0, Math.min(LEAD + 0.05, next.local() - Math.max(0, before - spans.get(next.unit)[0])));
        next.player.setVolume(1f);
        next.show(true);
        cur.show(false);
        cur.player.pause();
        other = cur;
        cur = next;
        lastPts = -1; // (the frame seen last was the other lane's)
        prepareNext();
    }

    private void sendTime() {
        JSObject o = new JSObject();
        o.put("t", timeNow());
        o.put("playing", playing && clockRunning);
        if (!Double.isNaN(av)) o.put("av", av);
        plugin.emit("previewTime", o);
    }

    /** Sound vs picture now: where the frame on screen is (its time + how long it has been shown) minus the player's
     *  position (the sound's clock when it has the mix). */
    private void measureAv() {
        av = Double.NaN;
        if (mix == null || !clockRunning || cur == null || cur.player == null || !cur.player.isPlaying()) return;
        long pts = lastPts, rel = lastRelease;
        if (pts < 0) return;
        double age = (System.nanoTime() - rel) / 1e9;
        if (age < -0.05 || age > 0.1) return; // (no fresh frame: a photo, or a stall)
        av = pts / 1e6 + age - cur.local();
        avs.add(av);
    }

    private String avReport() {
        if (avs.isEmpty()) return "";
        List<Double> a = new ArrayList<>();
        for (double v : avs) a.add(Math.abs(v));
        Collections.sort(a);
        double sum = 0;
        for (double v : avs) sum += v;
        String r = ", sound-picture mean " + Math.round(sum / avs.size() * 1000) + " ms, |p95| " + Math.round(a.get((int) Math.floor(a.size() * 0.95)) * 1000) + " ms";
        avs.clear();
        return r;
    }

    private void ensureViews(int nOverlays) {
        WebView wv = plugin.getBridge().getWebView();
        ViewGroup parent = (ViewGroup) wv.getParent();
        if (laneA == null) {
            laneA = new Lane(true);
            laneB = new Lane(true);
            parent.addView(laneA.view, 0, new ViewGroup.LayoutParams(2, 2));
            parent.addView(laneB.view, 1, new ViewGroup.LayoutParams(2, 2));
            wv.setBackgroundColor(Color.TRANSPARENT);
        }
        while (overlays.size() < nOverlays) {
            Lane o = new Lane(false);
            // above the main lanes, under the WebView; tracks[0] is the front-most
            parent.addView(o.view, 2, new ViewGroup.LayoutParams(2, 2));
            overlays.add(o); // (each new one goes in under the ones before: overlays.get(0) stays on top)
        }
        place(rect[0], rect[1], rect[2], rect[3], null);
    }

    /** While playing: the clock for the page every ~16 ms, the cuts, overlay tracks kept in step. */
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!playing || cur == null) return;
            double t = timeNow();
            double pic = picTime();
            if (!clockRunning) {
                // the picture moves (two frames really shown since play): the clock (and the sound, which waits for
                // it) starts from that frame's time and position. It never runs without the picture; if nothing
                // moves within 2 s every player is let go and it starts again from scratch (the phone ran out of video
                // decoders: a 1080p one was made and dropped in a loop); if that doesn't move within 2 s more either,
                // the page goes back to the web preview (so play always plays)
                if (startNs > 0) {
                    clockBase = spans.get(cur.unit)[0] + startLocal - cur.skew;
                    clockAt = startNs;
                    clockRunning = true;
                    t = timeNow();
                    Log.i(TAG, "started: picture moving " + Math.round((startNs - playAt) / 1e6) + " ms after play, at " + Math.round(clockBase * 1000) + " ms" + (retried ? " (after starting again)" : ""));
                } else if (cur.player != null && cur.player.isPlaying() && pic > clockBase + 0.05) {
                    // a photo shows no new frames, but its player runs: that is moving too («15 dic 16:34», only
                    // photos, went to the web preview every time)
                    clockBase = pic;
                    clockAt = System.nanoTime();
                    clockRunning = true;
                    t = timeNow();
                    Log.i(TAG, "started: player running " + Math.round((clockAt - playAt) / 1e6) + " ms after play (no new frames: a photo), at " + Math.round(pic * 1000) + " ms");
                } else if (!retried && System.nanoTime() - playAt > 2_000_000_000L) {
                    Log.w(TAG, "picture not moving 2 s after play (state " + (cur.player == null ? -1 : cur.player.getPlaybackState()) + "): all players again");
                    retried = true;
                    double at = clockBase;
                    for (Lane l : allLanes()) l.release();
                    for (int k = 0; k < overlays.size() && k < tracks.size(); k++) overlays.get(k).load(tracks.get(k), k);
                    showAt(at, true);
                    playAt = System.nanoTime();
                    holdClock(at);
                } else if (retried && System.nanoTime() - playAt > 2_000_000_000L) {
                    Log.w(TAG, "picture not moving 2 s after starting again (state " + (cur.player == null ? -1 : cur.player.getPlaybackState()) + "): web preview");
                    pause();
                    JSObject o = new JSObject();
                    o.put("error", "picture not moving after play");
                    plugin.emit("previewError", o);
                    return;
                }
            } else if (Math.abs(t - pic) > 0.25 && cur.player != null && cur.player.isPlaying()) {
                // the picture stalled (or ran on) for real: the clock goes to it
                setClock(pic);
                t = pic;
            }
            // the next unit, put off while starting: now, a moment after the picture moves (or at once if its cut is near)
            if (clockRunning && nextPending && (System.nanoTime() - clockAt > 250_000_000L || t > spans.get(cur.unit)[1] - 1.0)) {
                nextPending = false;
                prepareNext();
            }
            if (t >= total - 0.005) {
                pause();
                sendTime();
                plugin.emit("previewEnded", new JSObject());
                return;
            }
            if (other != null && other.unit == cur.unit + 1 && other.player != null && !other.player.getPlayWhenReady()
                && (t >= spans.get(cur.unit)[1] - LEAD || (cur.player != null && cur.player.getDuration() > 0 && cur.local() >= cur.player.getDuration() / 1000.0 - LEAD))) {
                stateAtCut = other.player.getPlaybackState() * 10 + (other.seeking ? 1 : 0);
                cutAt = System.nanoTime();
                other.started = true;
                other.player.setVolume(0f);
                other.player.play();
            }
            // (a unit's player can end a little before its span: its leading sequence is shorter, e.g. a transition's
            // outgoing side; then it is the cut)
            boolean ended = cur.player != null && cur.player.getPlaybackState() == Player.STATE_ENDED;
            if (ended && cur.unit + 1 >= units.size()) {
                pause();
                sendTime();
                plugin.emit("previewEnded", new JSObject());
                return;
            }
            if ((ended || t >= spans.get(cur.unit)[1] - 0.005) && cur.unit + 1 < units.size()) {
                cut();
                t = timeNow();
            }
            measureAv();
            if (++ticks % 30 == 0) {
                for (Lane o : overlays) {
                    // overlay tracks run on their own clocks: pulled back in step when they drift
                    if (o.player != null && Math.abs(o.local() - t) > 0.08) o.seekLocal(t);
                }
                if (ticks % 60 == 0) {
                    int n;
                    double maxGap = 0;
                    synchronized (shown) {
                        n = shown.size();
                        for (int q = 1; q < n; q++) maxGap = Math.max(maxGap, (shown.get(q) - shown.get(q - 1)) / 1e6);
                        shown.clear();
                    }
                    Log.i(TAG, "t " + Math.round(t * 1000) + " ms, unit " + cur.unit + "/" + units.size() + ": " + n + " frames in the last ~1 s, longest gap " + Math.round(maxGap) + " ms, state " + cur.player.getPlaybackState() + " playing " + cur.player.isPlaying() + " seeking " + cur.seeking + " surface " + (cur.surface != null) + " " + cur.view.getWidth() + "x" + cur.view.getHeight() + avReport());
                }
            }
            sendTime();
            main.postDelayed(this, 16);
        }
    };
}

