package app.orion.editor;

import android.app.Activity;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.media3.common.Player;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.CompositionPlayer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

/**
 * Native preview (phase 4 of the native plan): the same compositions the native export builds (NativeExportPlugin.run
 * with preview = true: no texts / stickers, no sound) played with Media3's CompositionPlayer on a SurfaceView under
 * the WebView. The page turns its viewer transparent and draws the texts / stickers / selection on top, and plays the
 * sound; it follows this player's clock ("previewTime" events). One player per part (the export splits at
 * transitions); the next part's player is prepared shortly before the current one ends.
 */
final class NativePreview {
    private static final String TAG = "LeoPreview";
    private static NativePreview instance;

    static NativePreview get(NativeExportPlugin plugin) {
        if (instance == null) instance = new NativePreview(plugin);
        return instance;
    }

    private final NativeExportPlugin plugin;
    private final Handler main = new Handler(Looper.getMainLooper());
    private SurfaceView surface;
    private Composition[] comps = new Composition[0];
    private double[] partAt = new double[] { 0 };
    private CompositionPlayer player, next;
    private int part = -1, nextPart = -1;
    private boolean playing = false;
    private int ticks = 0;
    /** a seek still on its way: the newest one waits (dragging the playhead sends many) */
    private boolean seeking = false;
    private double pendingSeek = -1;

    private NativePreview(NativeExportPlugin plugin) {
        this.plugin = plugin;
    }

    /** New compositions for the project (after an edit): kept at the current time, paused. */
    void load(Composition[] comps, double[] partAt, int width, int height, double fps, PluginCall call) {
        double at = call.getDouble("at", 0.0);
        releasePlayers();
        this.comps = comps;
        this.partAt = partAt;
        ensureSurface();
        open(partOf(at), at, false);
        Log.i(TAG, "loaded " + comps.length + " part(s), " + width + "x" + height + ", at " + at);
        JSObject r = new JSObject();
        r.put("duration", partAt[partAt.length - 1]);
        call.resolve(r);
    }

    /** Where the preview is on the page (CSS px of the WebView) and the colour around it (the app's background). */
    void place(double x, double y, double w, double h, String bg) {
        ensureSurface();
        WebView wv = plugin.getBridge().getWebView();
        float k = wv.getResources().getDisplayMetrics().density;
        // CSS px → view px: the WebView's own scale (devicePixelRatio = density on Android)
        ViewGroup.LayoutParams lp = surface.getLayoutParams();
        lp.width = Math.max(2, (int) Math.round(w * k));
        lp.height = Math.max(2, (int) Math.round(h * k));
        surface.setLayoutParams(lp);
        surface.setX((float) (wv.getX() + x * k));
        surface.setY((float) (wv.getY() + y * k));
        try {
            if (bg != null) plugin.getActivity().getWindow().getDecorView().setBackgroundColor(Color.parseColor(bg));
        } catch (IllegalArgumentException e) {
            /* not a colour Android reads: keep the window's */
        }
    }

    void play(double at) {
        Log.i(TAG, "play at " + at + " (part " + part + ", now " + timeNow() + ")");
        playing = true;
        if (part < 0 || Math.abs(timeNow() - at) > 0.08) open(partOf(at), at, true);
        else if (player != null) player.play();
        tick.run();
    }

    void pause() {
        playing = false;
        if (player != null) player.pause();
        main.removeCallbacks(tick);
    }

    /** Shows the frame at `at` (seconds); while one seek runs, only the newest one waits. */
    void seek(double at) {
        if (playing) {
            open(partOf(at), at, true);
            return;
        }
        if (seeking) {
            pendingSeek = at;
            return;
        }
        int g = partOf(at);
        if (g != part) open(g, at, false);
        else if (player != null) {
            seeking = true;
            player.seekTo(Math.max(0, Math.round((at - partAt[g]) * 1000)));
        }
    }

    /** Leaves the native preview: players released, surface removed, the WebView opaque again. */
    void stop() {
        pause();
        releasePlayers();
        if (surface != null) {
            ((ViewGroup) surface.getParent()).removeView(surface);
            surface = null;
        }
        // (the WebView stays transparent: the page paints its own background everywhere outside the viewer)
    }

    private int partOf(double at) {
        for (int g = 0; g + 1 < partAt.length; g++) if (at < partAt[g + 1]) return g;
        return Math.max(0, comps.length - 1);
    }

    private double timeNow() {
        if (player == null || part < 0) return 0;
        return partAt[part] + player.getCurrentPosition() / 1000.0;
    }

    private void ensureSurface() {
        if (surface != null) return;
        Activity a = plugin.getActivity();
        WebView wv = plugin.getBridge().getWebView();
        ViewGroup parent = (ViewGroup) wv.getParent();
        surface = new SurfaceView(a);
        // under the WebView (index 0), which turns transparent where the viewer is
        parent.addView(surface, 0, new ViewGroup.LayoutParams(2, 2));
        wv.setBackgroundColor(Color.TRANSPARENT);
    }

    private CompositionPlayer build(int g) {
        CompositionPlayer.Builder pb = new CompositionPlayer.Builder(plugin.getContext());
        // overlay videos / transitions are several sequences mixed by the compositor: the multi-input graph
        if (comps[g].sequences.size() > 1) pb.setVideoGraphFactory(new androidx.media3.effect.MultipleInputVideoGraph.Factory());
        CompositionPlayer p = pb.build();
        p.setComposition(comps[g]);
        p.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (p != player) return;
                if (state == Player.STATE_READY && seeking) {
                    seeking = false;
                    sendTime();
                    if (pendingSeek >= 0) {
                        double s = pendingSeek;
                        pendingSeek = -1;
                        seek(s);
                    }
                }
                if (state == Player.STATE_ENDED && playing) {
                    if (part + 1 < comps.length) swapToNext();
                    else {
                        playing = false;
                        sendTime();
                        JSObject o = new JSObject();
                        plugin.emit("previewEnded", o);
                    }
                }
            }

            @Override
            public void onPlayerError(androidx.media3.common.PlaybackException e) {
                Log.e(TAG, "part " + g + " failed", e);
                JSObject o = new JSObject();
                o.put("error", String.valueOf(e.getMessage()));
                plugin.emit("previewError", o);
            }
        });
        p.prepare();
        return p;
    }

    /** Part g from `at` (output seconds), playing or paused on that frame. */
    private void open(int g, double at, boolean play) {
        if (comps.length == 0) return;
        if (g != part) {
            if (player != null) player.release();
            if (next != null && nextPart == g) {
                player = next;
                next = null;
                nextPart = -1;
            } else {
                try {
                    player = build(g);
                } catch (Throwable e) {
                    Log.e(TAG, "part " + g + " failed to build", e);
                    player = null;
                    part = -1;
                    JSObject o = new JSObject();
                    o.put("error", String.valueOf(e.getMessage()));
                    plugin.emit("previewError", o);
                    return;
                }
            }
            part = g;
            player.setVideoSurfaceView(surface);
        }
        seeking = true;
        player.seekTo(Math.max(0, Math.round((at - partAt[g]) * 1000)));
        if (play) player.play();
        else player.pause();
    }

    private void swapToNext() {
        int g = part + 1;
        open(g, partAt[g], true);
    }

    private void releasePlayers() {
        if (player != null) player.release();
        if (next != null) next.release();
        player = next = null;
        part = nextPart = -1;
        seeking = false;
        pendingSeek = -1;
    }

    private void sendTime() {
        JSObject o = new JSObject();
        o.put("t", timeNow());
        o.put("playing", playing);
        plugin.emit("previewTime", o);
    }

    /** While playing: the clock for the page (texts, sound) every ~16 ms, and the next part prepared ahead. */
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!playing) return;
            // a part ends at its own length, not when its player says so (an overlay layer can run past it)
            if (player != null && part + 1 < comps.length && timeNow() >= partAt[part + 1] - 0.005) {
                swapToNext();
                main.postDelayed(this, 16);
                return;
            }
            if (player != null && part == comps.length - 1 && timeNow() >= partAt[partAt.length - 1] - 0.005) {
                playing = false;
                player.pause();
                sendTime();
                plugin.emit("previewEnded", new JSObject());
                return;
            }
            sendTime();
            if (++ticks % 60 == 0 && player != null)
                Log.i(TAG, "part " + part + " state " + player.getPlaybackState() + " playWhenReady " + player.getPlayWhenReady() + " isPlaying " + player.isPlaying() + " pos " + player.getCurrentPosition() + " ms");
            if (player != null && part + 1 < comps.length && next == null) {
                double left = partAt[part + 1] - timeNow();
                if (left < 1.5) {
                    nextPart = part + 1;
                    try {
                        next = build(nextPart);
                    } catch (Throwable e) {
                        // (built again when it is needed; a failure then goes to the page as previewError)
                        Log.e(TAG, "part " + nextPart + " not prepared", e);
                        nextPart = -1;
                    }
                }
            }
            main.postDelayed(this, 16);
        }
    };
}


