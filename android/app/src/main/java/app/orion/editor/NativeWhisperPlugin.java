package app.orion.editor;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Subtitles on the phone (docs/agents/effects-ai.md «Subtítulos en Android»): whisper.cpp (src/main/cpp/whisper) on
 * the GPU through Vulkan with large-v3-turbo, or on the CPU with small when the GPU can't (no Vulkan GPU, little
 * memory, or it crashed twice). Models come from the official whisper.cpp repository on Hugging Face, once.
 * JS side: src/lib/nativeWhisper.ts; any failure there falls back to the web worker (transformers.js).
 */
@CapacitorPlugin(name = "NativeWhisper")
public class NativeWhisperPlugin extends Plugin {

    private static boolean lib;
    static {
        try {
            System.loadLibrary("leowhisper");
            lib = true;
        } catch (Throwable e) {
            android.util.Log.w("LeoWhisper", "no whisper lib: " + e);
        }
    }
    private static native String wGpu();
    private static native long wLoad(String path, boolean gpu, String options);
    private static native void wFree(long h);
    private static native void wAbort();
    private native Object[] wRun(long h, float[] pcm, String language, int threads, String options);

    /** pinned revision of huggingface.co/ggerganov/whisper.cpp; file name + exact size */
    private static final String URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/";
    private static final String GPU_MODEL = "ggml-large-v3-turbo-q5_0.bin";
    private static final long GPU_SIZE = 574041195L;
    private static final String CPU_MODEL = "ggml-small-q8_0.bin";
    private static final long CPU_SIZE = 264464607L;

    private final ExecutorService runner = Executors.newSingleThreadExecutor();
    private long ctx;
    private String ctxModel;
    private float[] pcm;
    private String gpuName;
    private volatile boolean cancelled;
    private boolean warming;

    @Override
    public void load() {
        // crash guard: "busy" still set = the app died while the GPU ran (driver crash, memory kill or closed);
        // two in a row = the GPU is not used for subtitles any more
        SharedPreferences p = prefs();
        if (p.getBoolean("busy", false)) p.edit().remove("busy").putInt("strikes", p.getInt("strikes", 0) + 1).commit();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences("leo_whisper", 0);
    }

    private String gpu() {
        if (gpuName == null) gpuName = lib ? wGpu() : "";
        return gpuName;
    }

    private boolean useGpu() {
        if (!lib || gpu().isEmpty() || prefs().getInt("strikes", 0) >= 2) return false;
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        ((ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(mi);
        return mi.totalMem >= 5_500_000_000L; // the turbo model needs ~1.5 GB while it runs
    }

    private File modelFile(String name) {
        File dir = getContext().getExternalFilesDir("whisper");
        if (dir == null) dir = new File(getContext().getFilesDir(), "whisper");
        dir.mkdirs();
        return new File(dir, name);
    }

    private void event(String stage, double progress) {
        JSObject o = new JSObject();
        o.put("stage", stage);
        o.put("progress", progress);
        notifyListeners("whisper", o);
    }

    /** called from leowhisper.cpp while whisper_full runs */
    @SuppressWarnings("unused")
    private void onWhisperProgress(int p) {
        if (!warming) event("transcribe", p);
    }

    /** called from leowhisper.cpp each time a piece of the audio is done (not the last one): captions so far */
    @SuppressWarnings("unused")
    private void onWhisperPiece(float[] t, Object[] texts) {
        JSObject o = new JSObject();
        o.put("chunks", chunks(t, texts));
        notifyListeners("whisperPiece", o);
    }

    private static JSArray chunks(float[] t, Object[] texts) {
        JSArray chunks = new JSArray();
        for (int i = 0; i < texts.length; i++) {
            JSObject c = new JSObject();
            c.put("text", new String((byte[]) texts[i], StandardCharsets.UTF_8));
            JSArray ts = new JSArray();
            try {
                ts.put(t[i * 2]);
                ts.put(t[i * 2 + 1]);
            } catch (Exception ignored) {
            }
            c.put("timestamp", ts);
            chunks.put(c);
        }
        return chunks;
    }

    private File ensure(String name, long size) throws Exception {
        File f = modelFile(name);
        if (f.exists() && f.length() == size) return f;
        File part = new File(f.getPath() + ".part");
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(URL + name).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        if (c.getResponseCode() != 200) throw new Exception("download " + name + ": " + c.getResponseCode());
        long done = 0, shown = -1;
        try (java.io.InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) {
                if (cancelled) throw new Exception("cancelled");
                out.write(buf, 0, n);
                done += n;
                long pc = done * 100 / size;
                if (pc != shown) event("download", shown = pc);
            }
        } catch (Exception e) {
            part.delete();
            throw e;
        }
        if (part.length() != size || !part.renameTo(f)) {
            part.delete();
            throw new Exception("bad download " + name);
        }
        return f;
    }

    /** → {available, gpu (name or ""), useGpu, model, ready (model on the phone)} */
    @PluginMethod
    public void info(PluginCall call) {
        runner.execute(() -> {
            JSObject o = new JSObject();
            o.put("available", lib);
            boolean g = lib && useGpu();
            o.put("gpu", lib ? gpu() : "");
            o.put("useGpu", g);
            o.put("model", g ? GPU_MODEL : CPU_MODEL);
            o.put("ready", modelFile(g ? GPU_MODEL : CPU_MODEL).length() == (g ? GPU_SIZE : CPU_SIZE));
            call.resolve(o);
        });
    }

    /** {samples} → room for the audio (16 kHz mono) */
    @PluginMethod
    public void begin(PluginCall call) {
        pcm = new float[call.getInt("samples", 0)];
        cancelled = false;
        call.resolve();
    }

    /** {offset, data: base64 of 16-bit little-endian samples} */
    @PluginMethod
    public void put(PluginCall call) {
        try {
            int at = call.getInt("offset", 0);
            ShortBuffer s = ByteBuffer.wrap(Base64.decode(call.getString("data", ""), Base64.DEFAULT)).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer();
            for (int i = 0, n = s.remaining(); i < n && at + i < pcm.length; i++) pcm[at + i] = s.get(i) / 32768f;
            call.resolve();
        } catch (Throwable e) {
            call.reject(String.valueOf(e));
        }
    }

    /** {language} → {chunks: [{text, timestamp: [t0, t1]}], gpu, model} */
    @PluginMethod
    public void run(PluginCall call) {
        runner.execute(() -> {
            try {
                if (!lib) throw new Exception("no whisper lib");
                if (pcm == null) throw new Exception("no audio");
                Object[] out = null;
                boolean g = useGpu();
                String name = g ? GPU_MODEL : CPU_MODEL;
                File f = ensure(name, g ? GPU_SIZE : CPU_SIZE);
                if (cancelled) throw new Exception("cancelled");
                if (g) prefs().edit().putBoolean("busy", true).commit();
                String lo = call.getString("load", "");
                if (ctx == 0 || !(name + lo).equals(ctxModel)) {
                    if (ctx != 0) wFree(ctx);
                    event("load", 0);
                    ctx = wLoad(f.getPath(), g, lo);
                    ctxModel = ctx == 0 ? null : name + lo;
                }
                if (ctx != 0) {
                    long t0 = System.nanoTime();
                    out = wRun(ctx, pcm, call.getString("language", ""), call.getInt("threads", Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()))), call.getString("options", ""));
                    android.util.Log.w("LeoWhisper", "run " + pcm.length / 16000.0 + " s audio in " + (System.nanoTime() - t0) / 1e6 + " ms, opts " + call.getString("options", ""));
                }
                if (g) prefs().edit().remove("busy").commit();
                if (cancelled) throw new Exception("cancelled");
                if (out == null && g) {
                    // the GPU couldn't load / run it: CPU (small model) from now on
                    prefs().edit().putInt("strikes", 2).commit();
                    if (ctx != 0) wFree(ctx);
                    ctx = 0;
                    ctxModel = null;
                    throw new Exception("gpu failed");
                }
                if (out == null) throw new Exception("whisper failed");
                if (g) prefs().edit().remove("strikes").commit();
                JSArray chunks = chunks((float[]) out[0], (Object[]) out[1]);
                JSObject o = new JSObject();
                o.put("chunks", chunks);
                o.put("gpu", g);
                o.put("model", name);
                call.resolve(o);
            } catch (Throwable e) {
                if (prefs().getBoolean("busy", false)) prefs().edit().remove("busy").commit();
                call.reject(String.valueOf(e));
            }
        });
    }

    /**
     * Subtítulos sheet opened: load the model now and run it on one second of silence (the GPU builds its shaders
     * on the first run), so «Generar» doesn't wait for that. Never downloads; does nothing if the model is loaded.
     */
    @PluginMethod
    public void warm(PluginCall call) {
        call.resolve();
        runner.execute(() -> {
            try {
                if (!lib) return;
                boolean g = useGpu();
                String name = g ? GPU_MODEL : CPU_MODEL;
                File f = modelFile(name);
                if (f.length() != (g ? GPU_SIZE : CPU_SIZE) || (ctx != 0 && name.equals(ctxModel))) return;
                if (g) prefs().edit().putBoolean("busy", true).commit();
                if (ctx != 0) wFree(ctx);
                long t0 = System.nanoTime();
                ctx = wLoad(f.getPath(), g, "");
                ctxModel = ctx == 0 ? null : name;
                warming = true;
                if (ctx != 0) wRun(ctx, new float[16000], "es", 4, "warm=1");
                warming = false;
                if (g) prefs().edit().remove("busy").commit();
                android.util.Log.w("LeoWhisper", "warm " + name + " " + (System.nanoTime() - t0) / 1e6 + " ms");
            } catch (Throwable e) {
                if (prefs().getBoolean("busy", false)) prefs().edit().remove("busy").commit();
            }
            warming = false;
        });
    }

    /** stops a download or transcription at once */
    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        if (lib) wAbort();
        call.resolve();
    }

    /** frees the model and the audio (after the last 10-minute window) */
    @PluginMethod
    public void close(PluginCall call) {
        runner.execute(() -> {
            if (ctx != 0) wFree(ctx);
            ctx = 0;
            ctxModel = null;
            pcm = null;
            call.resolve();
        });
    }
}
