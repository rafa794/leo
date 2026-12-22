package app.orion.editor;

import ai.onnxruntime.NodeInfo;
import ai.onnxruntime.OnnxJavaType;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import ai.onnxruntime.TensorInfo;
import ai.onnxruntime.providers.NNAPIFlags;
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
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native AI (docs/agents/native-engine.md, phase 1a): runs the same .onnx models as the web tools with ONNX Runtime
 * Android, on NNAPI (GPU / NPU) or XNNPACK (fast CPU) instead of WebAssembly in the WebView. Generic: the web side
 * (src/lib/nativeAi.ts + src/ai/ortSession.ts) sends the model once (kept in filesDir/ort/), opens a session and runs
 * it with raw tensor bytes (base64). Any failure on the web side falls back to the WebAssembly path.
 */
@CapacitorPlugin(name = "NativeAi")
public class NativeAiPlugin extends Plugin {

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ExecutorService runner = Executors.newSingleThreadExecutor();
    private final Map<Integer, OrtSession> sessions = new HashMap<>();
    private final Map<Integer, String> eps = new HashMap<>();
    private int nextId = 1;

    // ---- GPU (ncnn + Vulkan, src/main/cpp/leogpu.cpp): any Vulkan GPU; falls back to the ONNX Runtime engines ----
    private static boolean gpuLib;
    static {
        try {
            System.loadLibrary("leogpu");
            gpuLib = true;
        } catch (Throwable e) {
            android.util.Log.w("LeoAI", "no gpu lib: " + e);
        }
    }
    private static native String gpuName();
    private static native long gpuLoad(String param, String bin, String cache, boolean fp16);
    private static native float[] gpuRun(long h, Object[] inputs, Object[] dims, int[] outDims);
    private static native void gpuFree(long h);
    private final Map<Integer, Long> gpuNets = new HashMap<>();
    private final Map<Integer, String> gpuOut = new HashMap<>();
    private final Map<Integer, String> gpuModelOf = new HashMap<>();
    /** models whose pre / post steps ncnn can't run (MI-GAN): those stay ONNX on the CPU around the GPU core */
    private static class Split { OrtSession pre, post; String coreIn, coreOut; }
    private final Map<Integer, Split> gpuSplit = new HashMap<>();

    /** ncnn model files: getExternalFilesDir("ncnn")/<file>, downloaded once from `url` + file */
    private File gpuFile(String name, String url) throws Exception {
        File dir = getContext().getExternalFilesDir("ncnn");
        if (dir == null) dir = new File(getContext().getFilesDir(), "ncnn");
        dir.mkdirs();
        File f = new File(dir, name.replaceAll("[^A-Za-z0-9_.-]", "_"));
        if (f.exists() && f.length() > 0) return f;
        if (url == null || url.isEmpty()) throw new Exception("no " + name);
        return fetch(f, url + name, name, null);
    }

    private interface Far { void at(float p); }
    /** url → the file f (a .gz one unpacked); "gpuFetch" {name, p} tells the page how far it is, or `far` */
    private File fetch(File f, String url, String name, Far far) throws Exception {
        File part = new File(f.getPath() + ".part");
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Accept-Encoding", "identity"); // the real size, nothing unpacked on the way
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        if (c.getResponseCode() != 200) throw new Exception("download " + name + ": " + c.getResponseCode());
        boolean gz = url.endsWith(".gz");
        final long[] read = new long[1];
        try (java.io.InputStream raw = new java.io.FilterInputStream(c.getInputStream()) {
                 @Override public int read(byte[] b, int o, int l) throws java.io.IOException { int n = super.read(b, o, l); if (n > 0) read[0] += n; return n; }
             };
             java.io.InputStream in = gz ? new java.util.zip.GZIPInputStream(raw, 1 << 16) : raw; FileOutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[1 << 16];
            long all = c.getContentLength(), got = 0, told = 0;
            for (int n; (n = in.read(buf)) > 0; ) {
                out.write(buf, 0, n);
                got = read[0];
                if (all > 1 << 20 && got - told > all / 100) { // how far the download is, for the page
                    told = got;
                    if (far != null) { far.at((float) got / all); continue; }
                    JSObject e = new JSObject();
                    e.put("name", name);
                    e.put("p", (double) got / all);
                    notifyListeners("gpuFetch", e);
                }
            }
        }
        if (!part.renameTo(f)) throw new Exception("rename failed");
        return f;
    }

    /**
     * RIFE (rife_l, 640×384) for another box: the network works at any size except its one fixed blob, the sampling
     * grid of GridSample (MemoryData 640×384×2: x and y from −1 to 1). Written once next to the original as
     * rife_box_<w>x<h>.ncnn.param / .bin with that grid rebuilt for w×h.
     */
    private static String fmt(double v) { return String.format(java.util.Locale.ROOT, "%.1f", v); }

    private static File[] boxModel(File param, File bin, int w, int h) throws Exception {
        File p2 = new File(param.getParentFile(), "rife_box2_" + w + "x" + h + ".ncnn.param");
        File b2 = new File(param.getParentFile(), "rife_box2_" + w + "x" + h + ".ncnn.bin");
        if (p2.exists() && b2.exists() && b2.length() > 0) return new File[] { p2, b2 };
        String ptxt = new String(java.nio.file.Files.readAllBytes(param.toPath()), java.nio.charset.StandardCharsets.UTF_8);
        String key = " 0=640 1=384 2=2";
        if (ptxt.indexOf(key) < 0 || ptxt.indexOf(key) != ptxt.lastIndexOf(key)) throw new Exception("rife grid not found");
        // the flow is turned into grid units by dividing by (w − 1) / 2 and (h − 1) / 2: 16 more constants of the size
        if (ptxt.split(" 2=319.5\n", -1).length != 9 || ptxt.split(" 2=191.5\n", -1).length != 9) throw new Exception("rife size constants not found");
        byte[] all = java.nio.file.Files.readAllBytes(bin.toPath());
        java.nio.FloatBuffer fb = ByteBuffer.wrap(all).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer();
        int n = fb.limit(), at = -1;
        float s1 = -1f + 2f / 639f;
        for (int i = 0; i + 640 * 384 * 2 <= n; i++)
            if (fb.get(i) == -1f && Math.abs(fb.get(i + 1) - s1) < 1e-6f && fb.get(i + 639) == 1f && fb.get(i + 640) == -1f
                    && fb.get(i + 640 * 384) == -1f && fb.get(i + 640 * 384 * 2 - 1) == 1f) { at = i; break; }
        if (at < 0) throw new Exception("rife grid data not found");
        ByteBuffer grid = ByteBuffer.allocate(w * h * 2 * 4).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) grid.putFloat(-1f + 2f * x / (w - 1));
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) grid.putFloat(-1f + 2f * y / (h - 1));
        File pt = new File(p2.getPath() + ".part"), bt = new File(b2.getPath() + ".part");
        try (FileOutputStream o = new FileOutputStream(bt)) {
            o.write(all, 0, at * 4);
            o.write(grid.array());
            int end = (at + 640 * 384 * 2) * 4;
            o.write(all, end, all.length - end);
        }
        java.nio.file.Files.write(pt.toPath(), ptxt.replace(key, " 0=" + w + " 1=" + h + " 2=2")
                .replace(" 2=319.5\n", " 2=@W\n").replace(" 2=191.5\n", " 2=@H\n")
                .replace("@W", fmt((w - 1) / 2.0)).replace("@H", fmt((h - 1) / 2.0)).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        if (!pt.renameTo(p2) || !bt.renameTo(b2)) throw new Exception("rename failed");
        return new File[] { p2, b2 };
    }

    /** {gpu: {model, url, input: [names], output: name}, fp16} → session on the GPU, or null (caller uses ORT) */
    private android.content.SharedPreferences gpuPrefs() {
        return getContext().getSharedPreferences("leo_gpu_v2", 0);
    }

    /**
     * Crash guard, per model: "busy" holds the model while the GPU loads / runs it. Still set at the next open = the
     * app died meanwhile (a driver crash, but also Android killing it for memory or the user closing it), one strike
     * for that model; two in a row = that model stays on the CPU for good. A finished run clears its strikes.
     * "busy" is "model@pid": set by this same process it's a load / run still going (two workers, or a slow first load
     * of an earlier session), not a death.
     */
    private boolean gpuBroken(String model) {
        android.content.SharedPreferences p = gpuPrefs();
        String mark = p.getString("busy", null);
        int at = mark == null ? -1 : mark.lastIndexOf('@');
        String busy = at < 0 ? mark : mark.substring(0, at);
        boolean dead = mark != null && (at < 0 || !mark.substring(at + 1).equals(String.valueOf(android.os.Process.myPid())));
        if (dead) {
            int n = p.getInt("strikes_" + busy, 0) + 1;
            p.edit().remove("busy").putInt("strikes_" + busy, n).commit();
            android.util.Log.w("LeoAI", "gpu died during " + busy + " (" + n + ")");
        }
        return p.getInt("strikes_" + model, 0) >= 2;
    }

    private void gpuBusy(String model) {
        if (model == null) gpuPrefs().edit().remove("busy").commit();
        else gpuPrefs().edit().putString("busy", model + "@" + android.os.Process.myPid()).commit();
    }

    private void gpuOk(String model) {
        gpuPrefs().edit().remove("busy").remove("strikes_" + model).commit();
    }

    /** {files: [names], url} → downloads the GPU model files that are missing (before the tool is first used) */
    @PluginMethod
    public void fetchGpu(PluginCall call) {
        io.execute(() -> {
            try {
                if (!gpuLib || gpuName() == null) throw new Exception("no gpu"); // (nothing to download them for)
                JSONArray f = call.getArray("files");
                for (int i = 0; i < f.length(); i++) gpuFile(f.getString(i), call.getString("url", ""));
                call.resolve();
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    /** Loads RVM («Quitar fondo» on video) off the players' GPU thread: {ok}. The first time on a phone takes seconds. */
    @PluginMethod
    public void loadCutout(PluginCall call) {
        new Thread(() -> {
            JSObject r = new JSObject();
            r.put("ok", RemoveBgPass.ready(getContext()));
            call.resolve(r);
        }, "leo-rvm-load").start();
    }

    /** {jpeg: base64} → {w, h, alpha: base64 bytes}: RVM's matte of one picture (the page's paused frame). */
    @PluginMethod
    public void cutoutStill(PluginCall call) {
        new Thread(() -> {
            try {
                byte[] j = Base64.decode(call.getString("jpeg", ""), Base64.DEFAULT);
                int[] wh = new int[2];
                android.graphics.Bitmap pic = android.graphics.BitmapFactory.decodeByteArray(j, 0, j.length);
                String drag = call.getString("drag"); // (the clip, while dragging the playhead)
                long t0 = System.nanoTime();
                byte[] a = drag == null ? RemoveBgPass.still(getContext(), pic, wh) : RemoveBgPass.drag(getContext(), pic, drag, wh);
                if (a == null) {
                    call.reject("no model");
                    return;
                }
                JSObject r = new JSObject();
                r.put("w", wh[0]);
                r.put("h", wh[1]);
                r.put("alpha", Base64.encodeToString(a, Base64.NO_WRAP));
                r.put("ms", (System.nanoTime() - t0) / 1_000_000);
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        }, "leo-rvm-still").start();
    }

    // ---- «Quitar fondo», Animal u objeto (ObjectTrack.java) ----
    private final java.util.concurrent.atomic.AtomicBoolean objCancel = new java.util.concurrent.atomic.AtomicBoolean(), objHold = new java.util.concurrent.atomic.AtomicBoolean();
    private final java.util.concurrent.ExecutorService objEx = java.util.concurrent.Executors.newSingleThreadExecutor();

    /**
     * {uri, key, from, to, t (source seconds), x, y (0…1 of the picture), part, url} → {data: the mask file, base64, gpu}. Before:
     * "objectMasks" {key, rev: 0 = the tapped picture, 1 = the first round, data} and "objectProgress" {p}. The files stay
     * as <key>.1 / <key>.2. cancelObject / holdObject {on}: while the user plays, the GPU is for the player.
     */
    @PluginMethod
    public void trackObject(PluginCall call) {
        objCancel.set(false);
        objEx.execute(() -> {
            boolean busy = false;
            try {
                String url = call.getString("url", ""), key = call.getString("key");
                File dir = null;
                for (String f : new String[] { "enc", "mem", "dec", "menc" })
                    for (String e : new String[] { ".gpu.param", ".cpu.param", ".bin" }) dir = gpuFile("etam_" + f + e, url).getParentFile();
                gpuFile("etam_prompt.bin", url);
                if (objCancel.get()) throw new Exception("cancelled");
                boolean gpu = gpuLib && !gpuBroken("etam") && gpuName() != null && !Boolean.TRUE.equals(call.getBoolean("cpu", false));
                if (!gpu) android.util.Log.w("LeoObject", "no usable GPU: the processor");
                byte[] f = null;
                for (int go = gpu ? 0 : 1; f == null; go++) {
                    gpu = go == 0;
                    if (gpu) { gpuBusy("etam"); busy = true; }
                    try {
                        f = ObjectTrack.run(getContext(), dir, gpu, call.getString("uri"), key, call.getDouble("from"), call.getDouble("to"), call.getDouble("t"),
                            call.getDouble("x").floatValue(), call.getDouble("y").floatValue(), Boolean.TRUE.equals(call.getBoolean("part", false)), objCancel, objHold, new ObjectTrack.Events() {
                                long last;
                                @Override public void masks(int rev, byte[] d) {
                                    JSObject o = new JSObject();
                                    o.put("key", key);
                                    o.put("rev", rev);
                                    o.put("data", Base64.encodeToString(d, Base64.NO_WRAP));
                                    notifyListeners("objectMasks", o);
                                }
                                @Override public void progress(double p) {
                                    if (System.currentTimeMillis() - last < 300) return;
                                    last = System.currentTimeMillis();
                                    JSObject o = new JSObject();
                                    o.put("p", p);
                                    notifyListeners("objectProgress", o);
                                }
                            });
                    } catch (Throwable e) {
                        if (go > 0 || objCancel.get()) throw e;
                        android.util.Log.w("LeoObject", "failed on the GPU, again on the processor: " + e);
                    }
                    if (busy) { if (f != null) gpuOk("etam"); else gpuBusy(null); busy = false; }
                }
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(f, Base64.NO_WRAP));
                r.put("gpu", gpu);
                call.resolve(r);
            } catch (Throwable e) {
                if (busy) gpuBusy(null);
                android.util.Log.w("LeoObject", "object track: " + e);
                call.reject(objCancel.get() ? "cancelled" : String.valueOf(e));
            }
        });
    }

    @PluginMethod
    public void cancelObject(PluginCall call) {
        objCancel.set(true);
        call.resolve();
    }

    @PluginMethod
    public void holdObject(PluginCall call) {
        objHold.set(Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    /** {id, data?: base64} → {ok}: is a clip's mask file on the phone (written first when `data` is given) */
    @PluginMethod
    public void objectFile(PluginCall call) {
        io.execute(() -> {
            try {
                String id = call.getString("id"), d = call.getString("data");
                if (d != null) ObjectTrack.save(getContext(), id, Base64.decode(d, Base64.DEFAULT));
                JSObject r = new JSObject();
                r.put("ok", ObjectTrack.file(getContext(), id).exists());
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    /** {files: [names]} → {ok}: every file of a GPU model is on the phone and the GPU isn't marked broken */
    @PluginMethod
    public void hasGpu(PluginCall call) {
        boolean ok = gpuLib;
        try {
            JSONArray f = call.getArray("files");
            String n0 = f.getString(0);
            ok = ok && !gpuBroken(n0.substring(0, n0.indexOf('.')));
            File dir = getContext().getExternalFilesDir("ncnn");
            for (int i = 0; ok && i < f.length(); i++) ok = dir != null && new File(dir, f.getString(i)).length() > 0;
        } catch (Throwable e) {
            ok = false;
        }
        JSObject r = new JSObject();
        r.put("ok", ok);
        call.resolve(r);
    }

    private JSObject openGpu(PluginCall call, boolean fp16) {
        try {
            JSObject g = call.getObject("gpu");
            if (!gpuLib || g == null) return null;
            String model = g.getString("model"), url = g.getString("url");
            if (gpuBroken(model)) return null;
            gpuBusy(model);
            String dev = gpuName();
            if (dev == null) {
                gpuBusy(null);
                return null;
            }
            long t0 = System.nanoTime();
            File param = gpuFile(model + ".ncnn.param", url), bin = gpuFile(model + ".ncnn.bin", url);
            long h = gpuLoad(param.getPath(), bin.getPath(), new File(getContext().getCacheDir(), model + ".cache").getPath(), fp16);
            gpuBusy(null);
            if (h == 0) return null;
            int sid = nextId++;
            if (g.has("pre")) {
                OrtEnvironment env = OrtEnvironment.getEnvironment();
                Split sp = new Split();
                sp.pre = make(env, gpuFile(g.getString("pre"), url).getPath(), "cpu");
                sp.post = make(env, gpuFile(g.getString("post"), url).getPath(), "cpu");
                sp.coreIn = g.getString("coreIn");
                sp.coreOut = g.getString("coreOut");
                gpuSplit.put(sid, sp);
            }
            gpuNets.put(sid, h);
            gpuModelOf.put(sid, model);
            String out = g.getString("output");
            gpuOut.put(sid, out);
            String ep = fp16 ? "gpu" : "gpu32";
            eps.put(sid, ep);
            JSObject r = new JSObject();
            r.put("sid", sid);
            r.put("ep", ep);
            r.put("device", dev);
            r.put("ms", (System.nanoTime() - t0) / 1e6);
            r.put("inputs", g.getJSONArray("input"));
            r.put("outputs", new JSArray(new Object[] { out }));
            return r;
        } catch (Throwable e) {
            android.util.Log.w("LeoAI", "gpu open failed: " + e);
            gpuBusy(null);
            return null;
        }
    }

    /**
     * A feed's bytes as the model takes them. Bridge (docs/agents/native-engine.md): q "u8" = a float32 picture sent as
     * one byte per value (n / 255), 4× less base64 than the floats.
     */
    private static ByteBuffer feedBuffer(JSONObject f) throws Exception {
        byte[] b = Base64.decode(f.getString("data"), Base64.DEFAULT);
        boolean u8 = "u8".equals(f.optString("q", ""));
        if ("u8n".equals(f.optString("q", ""))) {
            // a normalised planar picture as bytes: (b / 255 − mean[c]) / std[c] (ortSession.ts RunOpts.norm)
            JSONArray mean = f.getJSONArray("mean"), std = f.getJSONArray("std");
            int C = mean.length(), plane = b.length / C;
            float[] mu = new float[C], sd = new float[C];
            for (int c = 0; c < C; c++) { mu[c] = (float) mean.getDouble(c); sd[c] = (float) std.getDouble(c); }
            ByteBuffer nb = ByteBuffer.allocateDirect(b.length * 4).order(ByteOrder.nativeOrder());
            java.nio.FloatBuffer fb = nb.asFloatBuffer();
            for (int i = 0; i < b.length; i++) {
                int c = Math.min(C - 1, i / plane);
                fb.put(((b[i] & 255) / 255f - mu[c]) / sd[c]);
            }
            nb.rewind();
            return nb;
        }
        ByteBuffer buf = ByteBuffer.allocateDirect(u8 ? b.length * 4 : b.length).order(ByteOrder.nativeOrder());
        if (u8) {
            java.nio.FloatBuffer fb = buf.asFloatBuffer();
            for (byte x : b) fb.put((x & 255) / 255f);
        } else buf.put(b);
        buf.rewind();
        return buf;
    }

    /** An output for the page; u8 (the caller asked, `u8Out`) = float32 values to 1/255 sent as bytes, q "u8". */
    private static JSObject outFeed(String name, String type, Object[] dims, ByteBuffer bb, boolean u8) throws Exception {
        bb = bb.duplicate().order(ByteOrder.nativeOrder());
        JSObject o = new JSObject();
        o.put("name", name);
        o.put("type", type);
        o.put("dims", new JSArray(dims));
        byte[] b;
        if (u8 && "float32".equals(type)) {
            java.nio.FloatBuffer fb = bb.asFloatBuffer();
            b = new byte[fb.remaining()];
            for (int i = 0; i < b.length; i++) {
                float v = fb.get(i) * 255f + 0.5f;
                b[i] = (byte) (v <= 0 ? 0 : v >= 255 ? 255 : (int) v);
            }
            o.put("q", "u8");
        } else {
            b = new byte[bb.remaining()];
            bb.get(b);
        }
        o.put("data", Base64.encodeToString(b, Base64.NO_WRAP));
        return o;
    }

    private static Map<String, OnnxTensor> ortFeeds(JSONArray in) throws Exception {
        OrtEnvironment env = OrtEnvironment.getEnvironment();
        Map<String, OnnxTensor> feeds = new LinkedHashMap<>();
        for (int i = 0; i < in.length(); i++) {
            JSONObject f = in.getJSONObject(i);
            ByteBuffer buf = feedBuffer(f);
            JSONArray d = f.getJSONArray("dims");
            long[] dims = new long[d.length()];
            for (int k = 0; k < dims.length; k++) dims[k] = d.getLong(k);
            feeds.put(f.getString("name"), OnnxTensor.createTensor(env, buf, dims, typeOf(f.getString("type"))));
        }
        return feeds;
    }

    /** pre (ORT cpu) → core (ncnn GPU) → post (ORT cpu); same inputs / output as the whole ONNX model */
    private void runSplit(PluginCall call, long h, Split sp) throws Exception {
        OrtEnvironment env = OrtEnvironment.getEnvironment();
        Map<String, OnnxTensor> feeds = ortFeeds(call.getArray("feeds"));
        Map<String, OnnxTensor> postFeeds = new LinkedHashMap<>();
        java.util.List<AutoCloseable> trash = new java.util.ArrayList<>(feeds.values());
        long t0 = System.nanoTime();
        try (OrtSession.Result pre = sp.pre.run(feeds)) {
            OnnxTensor x = (OnnxTensor) pre.get(sp.coreIn).get();
            long[] xs = x.getInfo().getShape();
            float[] xa = new float[x.getFloatBuffer().remaining()];
            x.getFloatBuffer().get(xa);
            int[] od = new int[3];
            String mdl = gpuModelOf.get(call.getInt("sid", 0));
            gpuBusy(mdl);
            float[] out = gpuRun(h, new Object[] { xa }, new Object[] { new int[] { (int) xs[1], (int) xs[2], (int) xs[3] } }, od);
            if (out == null) {
                gpuBusy(null);
                throw new Exception("gpu run failed");
            }
            gpuOk(mdl);
            OnnxTensor core = OnnxTensor.createTensor(env, java.nio.FloatBuffer.wrap(out), new long[] { 1, od[0], od[1], od[2] });
            trash.add(core);
            for (String n : sp.post.getInputNames()) {
                if (n.equals(sp.coreOut)) postFeeds.put(n, core);
                else if (feeds.containsKey(n)) postFeeds.put(n, feeds.get(n));
                else postFeeds.put(n, (OnnxTensor) pre.get(n).get());
            }
            try (OrtSession.Result res = sp.post.run(postFeeds)) {
                double ms = (System.nanoTime() - t0) / 1e6;
                JSArray outs = new JSArray();
                for (Map.Entry<String, OnnxValue> e : res) {
                    OnnxTensor t = (OnnxTensor) e.getValue();
                    outs.put(outFeed(e.getKey(), nameOf(t.getInfo().type), toList(t.getInfo().getShape()), t.getByteBuffer(), call.getBoolean("u8Out", false)));
                }
                JSObject r = new JSObject();
                r.put("outputs", outs);
                r.put("ms", ms);
                call.resolve(r);
            }
        } finally {
            for (AutoCloseable c : trash) try { c.close(); } catch (Exception ignored) {}
        }
    }

    private void runGpu(PluginCall call, long h, String outName) throws Exception {
        JSONArray in = call.getArray("feeds");
        Object[] inputs = new Object[in.length()], dims = new Object[in.length()];
        for (int i = 0; i < in.length(); i++) {
            JSONObject f = in.getJSONObject(i);
            if (!"float32".equals(f.getString("type"))) throw new Exception("gpu: float32 only");
            java.nio.FloatBuffer fb = feedBuffer(f).asFloatBuffer();
            float[] a = new float[fb.remaining()];
            fb.get(a);
            JSONArray d = f.getJSONArray("dims");
            int n = d.length(); // (c, h, w) from the last three dims; missing ones (a scalar like RIFE's time step) are 1
            dims[i] = new int[] { n > 2 ? d.getInt(n - 3) : 1, n > 1 ? d.getInt(n - 2) : 1, n > 0 ? d.getInt(n - 1) : 1 };
            inputs[i] = a;
        }
        int[] od = new int[3];
        long t0 = System.nanoTime();
        String mdl = gpuModelOf.get(call.getInt("sid", 0));
        gpuBusy(mdl);
        float[] out = gpuRun(h, inputs, dims, od);
        if (out != null) gpuOk(mdl);
        else gpuBusy(null);
        double ms = (System.nanoTime() - t0) / 1e6;
        if (out == null) throw new Exception("gpu run failed");
        ByteBuffer bb = ByteBuffer.allocate(out.length * 4).order(ByteOrder.nativeOrder());
        bb.asFloatBuffer().put(out);
        JSArray outs = new JSArray();
        outs.put(outFeed(outName, "float32", new Object[] { 1, od[0], od[1], od[2] }, bb, call.getBoolean("u8Out", false)));
        JSObject r = new JSObject();
        r.put("outputs", outs);
        r.put("ms", ms);
        call.resolve(r);
    }

    private File modelFile(String key) {
        File dir = new File(getContext().getFilesDir(), "ort");
        dir.mkdirs();
        return new File(dir, key.replaceAll("[^A-Za-z0-9_.-]", "_") + ".onnx");
    }

    @PluginMethod
    public void has(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", modelFile(call.getString("key", "")).exists());
        call.resolve(r);
    }

    /** model upload in chunks: {key, data (base64), first, last} */
    @PluginMethod
    public void put(PluginCall call) {
        io.execute(() -> {
            try {
                File f = modelFile(call.getString("key", ""));
                File part = new File(f.getPath() + ".part");
                byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
                try (FileOutputStream out = new FileOutputStream(part, !call.getBoolean("first", false))) {
                    out.write(bytes);
                }
                if (call.getBoolean("last", false) && !part.renameTo(f)) throw new Exception("rename failed");
                call.resolve();
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    private OrtSession make(OrtEnvironment env, String path, String ep) throws Exception {
        OrtSession.SessionOptions o = new OrtSession.SessionOptions();
        o.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        int cores = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()));
        switch (ep) {
            case "nnapi16":
                o.addNnapi(EnumSet.of(NNAPIFlags.USE_FP16));
                break;
            case "nnapi":
                o.addNnapi();
                break;
            case "xnnpack": {
                Map<String, String> x = new HashMap<>();
                x.put("intra_op_num_threads", String.valueOf(cores));
                o.addXnnpack(x);
                o.setIntraOpNumThreads(1);
                break;
            }
            default:
                o.setIntraOpNumThreads(cores);
        }
        return env.createSession(path, o);
    }

    /** {key, ep: nnapi16 | nnapi | xnnpack | cpu} → {sid, ep, inputs, outputs}; a failing ep falls back to cpu */
    @PluginMethod
    public void open(PluginCall call) {
        runner.execute(() -> {
            try {
                OrtEnvironment env = OrtEnvironment.getEnvironment();
                String path = modelFile(call.getString("key", "")).getPath();
                String ep = call.getString("ep", "xnnpack");
                if (ep.startsWith("gpu")) {
                    JSObject g = openGpu(call, !ep.equals("gpu32"));
                    if (g != null) {
                        call.resolve(g);
                        return;
                    }
                    ep = "cpu"; // no Vulkan GPU, no ncnn model for this tool, or it failed to load
                }
                String url = call.getString("url"); // the model isn't in the page: downloaded here the first time
                if (url != null && !new File(path).exists()) fetch(new File(path), url, call.getString("key", ""), null);
                OrtSession s;
                long t0 = System.nanoTime();
                try {
                    s = make(env, path, ep);
                } catch (Throwable e) {
                    android.util.Log.w("LeoAI", "ep " + ep + " failed, cpu: " + e);
                    ep = "cpu";
                    s = make(env, path, ep);
                }
                int sid = nextId++;
                sessions.put(sid, s);
                eps.put(sid, ep);
                JSObject r = new JSObject();
                r.put("sid", sid);
                r.put("ep", ep);
                r.put("ms", (System.nanoTime() - t0) / 1e6);
                r.put("inputs", new JSArray(s.getInputNames().toArray()));
                r.put("outputs", new JSArray(s.getOutputNames().toArray()));
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    private static OnnxJavaType typeOf(String t) {
        switch (t) {
            case "float16": return OnnxJavaType.FLOAT16;
            case "uint8": return OnnxJavaType.UINT8;
            case "int8": return OnnxJavaType.INT8;
            case "int32": return OnnxJavaType.INT32;
            case "int64": return OnnxJavaType.INT64;
            case "bool": return OnnxJavaType.BOOL;
            default: return OnnxJavaType.FLOAT;
        }
    }

    private static String nameOf(OnnxJavaType t) {
        switch (t) {
            case FLOAT16: return "float16";
            case UINT8: return "uint8";
            case INT8: return "int8";
            case INT32: return "int32";
            case INT64: return "int64";
            case BOOL: return "bool";
            default: return "float32";
        }
    }

    /** {sid, feeds: [{name, type, dims, data}]} → {outputs: [{name, type, dims, data}], ms} */
    @PluginMethod
    public void run(PluginCall call) {
        runner.execute(() -> {
            Map<String, OnnxTensor> feeds = new LinkedHashMap<>();
            try {
                Long gh = gpuNets.get(call.getInt("sid", 0));
                if (gh != null) {
                    Split sp = gpuSplit.get(call.getInt("sid", 0));
                    if (sp != null) runSplit(call, gh, sp);
                    else runGpu(call, gh, gpuOut.get(call.getInt("sid", 0)));
                    return;
                }
                OrtSession s = sessions.get(call.getInt("sid", 0));
                if (s == null) throw new Exception("no session");
                feeds.putAll(ortFeeds(call.getArray("feeds")));
                long t0 = System.nanoTime();
                JSArray outs = new JSArray();
                double ms;
                try (OrtSession.Result res = s.run(feeds)) {
                    ms = (System.nanoTime() - t0) / 1e6;
                    for (Map.Entry<String, OnnxValue> e : res) {
                        OnnxTensor t = (OnnxTensor) e.getValue();
                        TensorInfo info = t.getInfo();
                        outs.put(outFeed(e.getKey(), nameOf(info.type), toList(info.getShape()), t.getByteBuffer(), call.getBoolean("u8Out", false)));
                    }
                }
                JSObject r = new JSObject();
                r.put("outputs", outs);
                r.put("ms", ms);
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            } finally {
                for (OnnxTensor t : feeds.values()) t.close();
            }
        });
    }

    private static Object[] toList(long[] a) {
        Object[] o = new Object[a.length];
        for (int i = 0; i < a.length; i++) o[i] = a[i];
        return o;
    }

    @PluginMethod
    public void close(PluginCall call) {
        runner.execute(() -> {
            Long gh = gpuNets.remove(call.getInt("sid", 0));
            if (gh != null) gpuFree(gh);
            gpuOut.remove(call.getInt("sid", 0));
            gpuModelOf.remove(call.getInt("sid", 0));
            Split sp = gpuSplit.remove(call.getInt("sid", 0));
            if (sp != null) try { sp.pre.close(); sp.post.close(); } catch (Throwable ignored) {}
            OrtSession s = sessions.remove(call.getInt("sid", 0));
            eps.remove(call.getInt("sid", 0));
            try {
                if (s != null) s.close();
            } catch (Throwable ignored) {}
            call.resolve();
        });
    }

    // ---- «Ampliar con IA» (photos) as one call: every 512 px window on the GPU, no bridge trip per window ----
    private final java.util.concurrent.atomic.AtomicBoolean expandCancel = new java.util.concurrent.atomic.AtomicBoolean();

    /**
     * {sid (LaMa open on the GPU), w, h, x, y, bw, bh, data (base64 RGBA w×h, the photo inside the box)} →
     * {data, ms, modelMs, runs}. Same windows, order, grown hole and paste-back as aiExpand.ts fillOutside +
     * objectRemoval.ts eraseOnCanvas with 512 px windows (there the crop is the window, so the model's pixels go back
     * as they are). Progress "expandProgress" {p}; cancelExpand stops it.
     */
    @PluginMethod
    public void expandFill(PluginCall call) {
        expandCancel.set(false);
        runner.execute(() -> {
            try {
                int sid = call.getInt("sid", 0);
                Long gh = gpuNets.get(sid);
                if (gh == null) throw new Exception("no gpu");
                final int T = 512, n = T * T;
                int W = call.getInt("w", 0), H = call.getInt("h", 0);
                int bx = call.getInt("x", 0), by = call.getInt("y", 0), bw = call.getInt("bw", 0), bh = call.getInt("bh", 0);
                if (W < T || H < T) throw new Exception("too small");
                byte[] px = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
                if (px.length != W * H * 4) throw new Exception("size");
                boolean[] known = new boolean[W * H];
                for (int y = by; y < by + bh; y++) for (int x = bx; x < bx + bw; x++) known[y * W + x] = true;
                int[][] wins = expandTiles(W, H, bx, by, bw, bh, T);
                byte[] m = new byte[n];
                float[] img = new float[3 * n], hole = new float[n];
                String mdl = gpuModelOf.get(sid);
                long t0 = System.nanoTime();
                double modelMs = 0;
                int runs = 0;
                for (int i = 0; i < wins.length; i++) {
                    if (expandCancel.get()) throw new Exception("cancelled");
                    int wx = wins[i][0], wy = wins[i][1];
                    int x0 = T, y0 = T, x1 = -1, y1 = -1;
                    for (int r = 0; r < T; r++)
                        for (int c = 0; c < T; c++) {
                            boolean u = !known[(wy + r) * W + wx + c];
                            m[r * T + c] = (byte) (u ? 1 : 0);
                            if (u) {
                                if (c < x0) x0 = c;
                                if (c > x1) x1 = c;
                                if (r < y0) y0 = r;
                                if (r > y1) y1 = r;
                            }
                        }
                    if (x1 < 0) continue;
                    int grow = Math.round(Math.min(36f, Math.max(4f, Math.max(x1 - x0, y1 - y0) * 0.04f)));
                    byte[] d = dilate(m, T, T, Math.max(1, Math.round(grow * 0.75f)));
                    for (int k = 0, r = 0; r < T; r++)
                        for (int c = 0; c < T; c++, k++) {
                            boolean h0 = d[k] != 0;
                            hole[k] = h0 ? 1f : 0f;
                            int j = ((wy + r) * W + wx + c) * 4;
                            // the hole goes in empty (the GPU model counts on it)
                            img[k] = h0 ? 0f : (px[j] & 255) / 255f;
                            img[n + k] = h0 ? 0f : (px[j + 1] & 255) / 255f;
                            img[2 * n + k] = h0 ? 0f : (px[j + 2] & 255) / 255f;
                        }
                    int[] od = new int[3];
                    gpuBusy(mdl);
                    long r0 = System.nanoTime();
                    float[] out = gpuRun(gh, new Object[] { img, hole }, new Object[] { new int[] { 3, T, T }, new int[] { 1, T, T } }, od);
                    modelMs += (System.nanoTime() - r0) / 1e6;
                    if (out == null || out.length < 3 * n) {
                        gpuBusy(null);
                        throw new Exception("gpu run failed");
                    }
                    gpuOk(mdl);
                    runs++;
                    float top = 0;
                    for (float v : out) if (v > top) top = v;
                    double K = top <= 2 ? 255.0 : 1.0;
                    // paste back only the pixels that were unknown (the real photo stays exactly as it was)
                    for (int k = 0, r = 0; r < T; r++)
                        for (int c = 0; c < T; c++, k++) {
                            if (m[k] == 0) continue;
                            int at = (wy + r) * W + wx + c, j = at * 4;
                            px[j] = u8(out[k] * K);
                            px[j + 1] = u8(out[n + k] * K);
                            px[j + 2] = u8(out[2 * n + k] * K);
                            px[j + 3] = (byte) 255;
                            known[at] = true;
                        }
                    JSObject p = new JSObject();
                    p.put("p", (i + 1) / (double) wins.length);
                    notifyListeners("expandProgress", p);
                }
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(px, Base64.NO_WRAP));
                r.put("ms", (System.nanoTime() - t0) / 1e6);
                r.put("modelMs", modelMs);
                r.put("runs", runs);
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    @PluginMethod
    public void cancelExpand(PluginCall call) {
        expandCancel.set(true);
        call.resolve();
    }

    /** like a Uint8ClampedArray store of a double (as the worker does): rounds half to even, clamps */
    private static byte u8(double v) {
        double r = Math.rint(v);
        return (byte) (r <= 0 ? 0 : r >= 255 ? 255 : (int) r);
    }

    /** aiExpand.ts expandTiles: T×T windows covering every unknown pixel, overlapping by a quarter, nearest to the box first */
    private static int[][] expandTiles(int W, int H, int bx, int by, int bw, int bh, int T) {
        int step = Math.max(1, (int) Math.floor(T * 0.75));
        int[] xs = tilePos(W, T, step), ys = tilePos(H, T, step);
        java.util.List<double[]> wins = new java.util.ArrayList<>();
        for (int y : ys)
            for (int x : xs) {
                if (x >= bx && y >= by && x + T <= bx + bw && y + T <= by + bh) continue;
                double cx = x + T / 2.0, cy = y + T / 2.0;
                double dx = Math.max(Math.max(bx - cx, 0), cx - (bx + bw));
                double dy = Math.max(Math.max(by - cy, 0), cy - (by + bh));
                wins.add(new double[] { x, y, Math.hypot(dx, dy) });
            }
        wins.sort((a, b) -> Double.compare(a[2], b[2])); // stable, like Array.sort
        int[][] out = new int[wins.size()][];
        for (int i = 0; i < out.length; i++) out[i] = new int[] { (int) wins.get(i)[0], (int) wins.get(i)[1] };
        return out;
    }

    private static int[] tilePos(int n, int T, int step) {
        java.util.LinkedHashSet<Integer> s = new java.util.LinkedHashSet<>();
        for (int p = 0; ; p += step) {
            if (p + T >= n) {
                s.add(Math.max(0, n - T));
                break;
            }
            s.add(p);
        }
        int[] a = new int[s.size()];
        int i = 0;
        for (int v : s) a[i++] = v;
        return a;
    }

    /** objectRemoval.ts dilateMask's square pass (radius `rad`) */
    private static byte[] dilate(byte[] src, int w, int h, int rad) {
        byte[] tmp = new byte[src.length], out = new byte[src.length];
        for (int y = 0; y < h; y++) {
            int row = y * w;
            int last = -1000000000;
            for (int x = 0; x < w; x++) {
                if (src[row + x] != 0) last = x;
                if (x - last <= rad) tmp[row + x] = 1;
            }
            last = 1000000000;
            for (int x = w - 1; x >= 0; x--) {
                if (src[row + x] != 0) last = x;
                if (last - x <= rad) tmp[row + x] = 1;
            }
        }
        for (int x = 0; x < w; x++) {
            int last = -1000000000;
            for (int y = 0; y < h; y++) {
                if (tmp[y * w + x] != 0) last = y;
                if (y - last <= rad) out[y * w + x] = 1;
            }
            last = 1000000000;
            for (int y = h - 1; y >= 0; y--) {
                if (tmp[y * w + x] != 0) last = y;
                if (last - y <= rad) out[y * w + x] = 1;
            }
        }
        return out;
    }

    // ---- «Cámara lenta fluida» as one native job (SmoothSlow.java + cpp/smooth.cpp) ----
    private final ExecutorService smoothEx = Executors.newSingleThreadExecutor();
    private final java.util.concurrent.atomic.AtomicBoolean smoothCancel = new java.util.concurrent.atomic.AtomicBoolean();

    /**
     * {uri, a, b, factor, url} → {path, ms, modelMs, real, invented}: a new MP4 of seconds a…b with `factor`× the
     * frames, made on the GPU. Rejects "nogpu" (no Vulkan / the RIFE model marked broken) and on any error: the web
     * side then runs the old path. Progress: "smoothProgress" {progress}.
     */
    /**
     * Smooth-motion models stay loaded between jobs ("cpu:<box>" / "gpu:<box>" → smLoad handle): the GPU one takes
     * 4–5 s to open on the S22. A GPU model still loading is shared: the next job waits for that same load.
     */
    private static final Map<String, java.util.concurrent.Future<Long>> smoothNets = new HashMap<>();
    private static final java.util.concurrent.ExecutorService smoothLoader = java.util.concurrent.Executors.newSingleThreadExecutor();

    private synchronized java.util.concurrent.Future<Long> smoothNet(String key, File param, File bin, int engine) {
        java.util.concurrent.Future<Long> f = smoothNets.get(key);
        if (f == null) {
            final boolean gpu = engine < 2;
            f = smoothLoader.submit(() -> SmoothSlow.smLoad(param.getPath(), bin.getPath(), engine));
            smoothNets.put(key, f);
        }
        return f;
    }

    /**
     * {uri, a, b, factor, box} → {path, ms, modelMs, real, invented}: a new MP4 of seconds a…b with `factor`× the
     * frames. RIFE runs at once on the CPU and, when the phone has a usable GPU, on the GPU too as soon as it has
     * loaded (the two share the pairs). Rejects on any error: the web side then runs the old path. Progress:
     * "smoothProgress" {progress}.
     */
    @PluginMethod
    public void smooth(PluginCall call) {
        smoothCancel.set(false);
        smoothEx.execute(() -> {
            File out = null;
            boolean busy = false;
            try {
                String uri = call.getString("uri");
                SmoothSlow.Probe pr = SmoothSlow.probe(getContext(), uri);
                boolean portrait = pr.H > pr.W;
                // the model's box: long side `box` (640 = the original file), short side 3/5 of it, both multiples of 64
                int box = Math.max(256, Math.min(640, call.getInt("box", 640) / 64 * 64));
                int bs = Math.max(128, (int) Math.round(box * 0.6 / 64) * 64);
                int bw = portrait ? bs : box, bh = portrait ? box : bs;
                String url = call.getString("url", "");
                File param = gpuFile("rife_l.ncnn.param", url), bin = gpuFile("rife_l.ncnn.bin", url);
                if (bw != 640 || bh != 384) { File[] pb = boxModel(param, bin, bw, bh); param = pb[0]; bin = pb[1]; }
                long l0 = System.nanoTime();
                long cpu = smoothNet("cpu:" + bw + "x" + bh, param, bin, 2).get();
                double loadMs = (System.nanoTime() - l0) / 1e6;
                if (cpu == 0) throw new Exception("model not loaded");
                boolean useGpu = gpuLib && !gpuBroken("rife_l") && gpuName() != null;
                // crash guard: a GPU driver crash while loading / running marks rife_l (twice = CPU only from then on)
                if (useGpu) { gpuBusy("rife_l"); busy = true; }
                java.util.concurrent.Future<Long> gf = useGpu ? smoothNet("gpu:" + bw + "x" + bh, param, bin, 1) : null;
                out = new File(getContext().getCacheDir(), "leo-smooth-" + System.currentTimeMillis() + ".mp4");
                SmoothSlow.Stats st = SmoothSlow.run(getContext(), uri, pr, cpu, gf == null ? null : gf::get, bw, bh,
                        call.getDouble("a"), call.getDouble("b"), call.getInt("factor", 2), out,
                        (p) -> { JSObject o = new JSObject(); o.put("progress", p); notifyListeners("smoothProgress", o); }, smoothCancel);
                if (busy) { gpuOk("rife_l"); busy = false; }
                android.util.Log.i("LeoSmooth", String.format(java.util.Locale.ROOT, "box %dx%d step %d gpu %b; push %.0f submit %.0f put %.0f ms",
                        bw, bh, pr.step, gf != null, st.pushMs, st.prepMs, st.putMs));
                android.util.Log.i("LeoSmooth", String.format(java.util.Locale.ROOT, "%dx%d rot %d, %d real + %d invented frames in %.0f ms (open %.0f ms)",
                        pr.W, pr.H, pr.rot, st.real, st.invented, st.totalMs, loadMs));
                JSObject r = new JSObject();
                r.put("path", out.getAbsolutePath());
                r.put("ms", st.totalMs);
                r.put("openMs", loadMs);
                r.put("modelMs", st.modelMs);
                r.put("real", st.real);
                r.put("invented", st.invented);
                call.resolve(r);
            } catch (Throwable e) {
                if (busy) gpuBusy(null);
                if (out != null) out.delete();
                android.util.Log.w("LeoSmooth", "smooth failed: " + e);
                call.reject(smoothCancel.get() ? "cancelled" : String.valueOf(e));
            }
        });
    }

    /**
     * {portrait, url}: loads the smooth-motion models (both boxes, CPU + GPU) in the background, so the GPU's slow first
     * open (4–5 s on the S22) happens while the user is still in the Velocidad sheet. Resolves at once.
     */
    @PluginMethod
    public void warmSmooth(PluginCall call) {
        boolean portrait = Boolean.TRUE.equals(call.getBoolean("portrait", false));
        String url = call.getString("url", "");
        call.resolve();
        smoothLoader.execute(() -> {
            try {
                File param = gpuFile("rife_l.ncnn.param", url), bin = gpuFile("rife_l.ncnn.bin", url);
                boolean useGpu = gpuLib && !gpuBroken("rife_l") && gpuName() != null;
                for (int box : new int[] { 320, 448 }) {
                    int bs = Math.max(128, (int) Math.round(box * 0.6 / 64) * 64);
                    int bw = portrait ? bs : box, bh = portrait ? box : bs;
                    File[] pb = boxModel(param, bin, bw, bh);
                    smoothNet("cpu:" + bw + "x" + bh, pb[0], pb[1], 2);
                    if (useGpu) smoothNet("gpu:" + bw + "x" + bh, pb[0], pb[1], 1);
                }
            } catch (Throwable e) {
                android.util.Log.w("LeoSmooth", "warm failed: " + e);
            }
        });
    }

    @PluginMethod
    public void cancelSmooth(PluginCall call) {
        smoothCancel.set(true);
        call.resolve();
    }

    // ---- «Texto a voz» and the dub (Voice.java): always this one thread; the voice goes from memory after a minute unused ----
    private final java.util.concurrent.ScheduledExecutorService voiceEx = Executors.newSingleThreadScheduledExecutor();
    private volatile java.util.concurrent.atomic.AtomicBoolean voiceStop = new java.util.concurrent.atomic.AtomicBoolean();
    private Voice voice;
    private String voiceKey = "";
    private long voiceUsed = 0;
    private File voiceDir(String key) { return new File(getContext().getFilesDir(), "voices/" + key.replaceAll("[^A-Za-z0-9_.-]", "_")); }
    private void dropVoice() { if (voice != null) voice.close(); voice = null; voiceKey = ""; }

    @PluginMethod
    public void hasVoice(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", Voice.here(voiceDir(call.getString("key", ""))));
        call.resolve(r);
    }

    /**
     * {key, url, lines: [{pieces: [[ids]], slot}], scales, speaker, speed, most, rate, cpu, half} → {path, samples: [per
     * line], gpu, ms, openMs, frontMs, soundMs}. "voiceProgress" {p, fetching}. Rejects when stopped.
     */
    @PluginMethod
    public void speak(PluginCall call) {
        final java.util.concurrent.atomic.AtomicBoolean stop = new java.util.concurrent.atomic.AtomicBoolean();
        voiceStop = stop;
        voiceEx.execute(() -> {
            File out = null;
            try {
                File dir = voiceDir(call.getString("key", ""));
                if (!Voice.here(dir)) {
                    dir.mkdirs();
                    File whole = new File(dir, "voice.onnx");
                    if (!whole.exists()) fetch(whole, call.getString("url", ""), "voice", (p) -> voiceAt(p, true));
                    if (stop.get()) throw new Exception("cancelled");
                    try { Voice.cut(whole, dir); } finally { whole.delete(); }
                }
                long t0 = System.nanoTime();
                boolean gpu = !call.getBoolean("cpu", false) && gpuLib && !gpuBroken("voice") && gpuName() != null, half = call.getBoolean("half", false);
                // without a GPU the page's way (the whole voice on ONNX Runtime) is much faster than ncnn on the processor
                if (!gpu && !call.getBoolean("cpu", false)) throw new Exception("no gpu");
                String key = dir.getName() + gpu + half;
                if (voice == null || !voiceKey.equals(key)) {
                    dropVoice();
                    if (gpu) gpuBusy("voice");
                    File cache = new File(getContext().getCacheDir(), "voice" + half + ".cache");
                    voice = new Voice(dir, cache, gpu, half);
                    voiceKey = key;
                }
                long t1 = System.nanoTime();
                JSONArray in = call.getArray("lines"), sc = call.getArray("scales");
                java.util.List<Voice.Line> lines = new java.util.ArrayList<>();
                for (int i = 0; i < in.length(); i++) {
                    JSONArray ps = in.getJSONObject(i).getJSONArray("pieces");
                    Voice.Line l = new Voice.Line();
                    l.slot = in.getJSONObject(i).optDouble("slot", 0);
                    l.pieces = new long[ps.length()][];
                    for (int k = 0; k < l.pieces.length; k++) {
                        JSONArray a = ps.getJSONArray(k);
                        l.pieces[k] = new long[a.length()];
                        for (int j = 0; j < a.length(); j++) l.pieces[k][j] = a.getLong(j);
                    }
                    lines.add(l);
                }
                float[] scales = new float[3];
                for (int i = 0; i < 3; i++) scales[i] = (float) sc.getDouble(i);
                out = File.createTempFile("voice", ".pcm", getContext().getCacheDir());
                if (voice.gpu) gpuBusy("voice");
                int[] n = voice.speak(lines, scales, call.getDouble("speed", 1.0), call.getDouble("most", 1.5), call.getInt("speaker", 0), call.getInt("rate", 22050), out, stop, (p) -> voiceAt((float) p, false));
                if (voice.gpu) gpuOk("voice");
                JSONArray samples = new JSONArray();
                for (int x : n) samples.put(x);
                JSObject r = new JSObject();
                r.put("path", out.getPath());
                r.put("samples", samples);
                r.put("gpu", voice.gpu);
                r.put("openMs", (t1 - t0) / 1e6);
                r.put("ms", (System.nanoTime() - t1) / 1e6);
                r.put("frontMs", voice.frontMs);
                r.put("soundMs", voice.soundMs);
                call.resolve(r);
            } catch (Throwable e) {
                gpuBusy(null);
                if (out != null) out.delete();
                call.reject(String.valueOf(e));
            }
            voiceUsed = System.nanoTime();
            voiceEx.schedule(() -> { if (System.nanoTime() - voiceUsed >= 59_000_000_000L) dropVoice(); }, 60, java.util.concurrent.TimeUnit.SECONDS);
        });
    }
    private void voiceAt(float p, boolean fetching) {
        JSObject e = new JSObject();
        e.put("p", p);
        e.put("fetching", fetching);
        notifyListeners("voiceProgress", e);
    }
    @PluginMethod
    public void stopSpeak(PluginCall call) { voiceStop.set(true); call.resolve(); }

    // ---- «Traducir vídeo» (Words.java) ----
    private final ExecutorService wordsEx = Executors.newSingleThreadExecutor();
    private volatile int wordsJob = 0;

    /**
     * {url, steps: [{model, vocab}] (paths after url, .gz), lines} → {lines, ms}: the lines through one model after the
     * other (other languages go through English). "wordsProgress" {p, fetching}. Rejects when stopped.
     */
    @PluginMethod
    public void translate(PluginCall call) {
        final int job = ++wordsJob;
        wordsEx.execute(() -> {
            try {
                JSONArray steps = call.getArray("steps"), in = call.getArray("lines");
                String[] lines = new String[in.length()];
                for (int i = 0; i < lines.length; i++) lines[i] = in.getString(i);
                File[][] f = new File[steps.length()][2];
                for (int i = 0; i < f.length; i++) for (int k = 0; k < 2; k++) {
                    String p = steps.getJSONObject(i).getString(k == 0 ? "model" : "vocab");
                    f[i][k] = new File(modelFile("words-" + p).getPath().replace(".gz.onnx", ""));
                    final float a = i / (float) f.length, part = 1f / f.length;
                    // (the list of words is 2 % of the model: not worth telling)
                    if (!f[i][k].exists()) fetch(f[i][k], call.getString("url", "") + p, p, k > 0 ? null : (q) -> wordsAt(a + part * q, true));
                    if (job != wordsJob) throw new Exception("cancelled");
                }
                long t0 = System.nanoTime();
                Words.halt(false);
                if (job != wordsJob) throw new Exception("cancelled"); // (stopped just before)
                for (int i = 0; i < f.length; i++) {
                    final float a = i / (float) f.length, part = 1f / f.length;
                    lines = Words.translate(f[i][0], f[i][1], lines, (q) -> wordsAt(a + part * q, false));
                }
                JSObject r = new JSObject();
                r.put("lines", new JSArray(lines));
                r.put("ms", (System.nanoTime() - t0) / 1e6);
                call.resolve(r);
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }
    private void wordsAt(float p, boolean fetching) {
        JSObject e = new JSObject();
        e.put("p", p);
        e.put("fetching", fetching);
        notifyListeners("wordsProgress", e);
    }

    /** Stops a translation under way and drops the model from memory. */
    @PluginMethod
    public void stopTranslate(PluginCall call) {
        wordsJob++;
        wordsEx.execute(() -> { try { Words.free(); } catch (Throwable ignored) {} });
        try { Words.halt(true); } catch (Throwable ignored) {}
        call.resolve();
    }

    // ---- «Borrar en vídeo» as one native job (EraseVideo.java + cpp/lama.cpp) ----
    private final ExecutorService eraseEx = Executors.newSingleThreadExecutor();
    private volatile CvTrack.Control erasing = new CvTrack.Control();
    private static final String ERASE = "lama_fft";

    /** The model in memory (2–5 s; the download the first time, 97 MB). → on the GPU? */
    private boolean eraseReady(String url, boolean cpu) throws Exception {
        File param = gpuFile(ERASE + ".ncnn.param", url), bin = gpuFile(ERASE + ".ncnn.bin", url);
        boolean gpu = !cpu && gpuLib && !gpuBroken(ERASE) && gpuName() != null;
        EraseVideo.ready(param, bin, new File(getContext().getCacheDir(), ERASE + ".cache"), gpu);
        return gpu;
    }

    /** {url}: loads the model while he paints. */
    @PluginMethod
    public void warmErase(PluginCall call) {
        eraseEx.execute(() -> {
            try {
                boolean gpu = gpuLib && !gpuBroken(ERASE);
                if (gpu) gpuBusy(ERASE);
                JSObject r = new JSObject();
                r.put("gpu", eraseReady(call.getString("url", ""), false));
                gpuBusy(null);
                call.resolve(r);
            } catch (Throwable e) {
                gpuBusy(null);
                call.reject(String.valueOf(e));
            }
        });
    }

    /** base64 of zlib data → `n` bytes */
    private static byte[] unzip(String s, int n) throws Exception {
        java.util.zip.Inflater z = new java.util.zip.Inflater();
        z.setInput(Base64.decode(s, Base64.DEFAULT));
        byte[] b = new byte[n];
        int at = 0;
        for (int k; at < n && (k = z.inflate(b, at, n - at)) > 0; ) at += k;
        z.end();
        if (at != n) throw new Exception("bad mask");
        return b;
    }
    private static int[] ints(JSONArray a) throws Exception {
        int[] r = new int[a.length()];
        for (int i = 0; i < r.length; i++) r[i] = a.getInt(i);
        return r;
    }
    private static EraseVideo.Plan erasePlan(JSONObject o) throws Exception {
        EraseVideo.Plan p = new EraseVideo.Plan();
        p.crop = ints(o.getJSONArray("crop"));
        int a = p.crop[2] * p.crop[3];
        p.small = unzip(o.getString("small"), p.crop[4] == 0 ? a : p.crop[4] * p.crop[4]);
        p.soft = unzip(o.getString("soft"), a);
        p.ring = unzip(o.getString("ring"), a);
        return p;
    }

    /**
     * {uri, url, w, h, a, b, box: [x, y, w, h], same, steady, moving: {crop: [x, y, w, h, side], small, soft, ring}, real: the same for the real background (its side 0, small = the hole at the crop's size), cpu} →
     * {path, ms, modelMs, filled, reused, side, gpu}: a new MP4 of seconds a…b with the painted area filled. The GPU, else the
     * processor. "eraseProgress" {p}; holdErase {on} while the user plays; cancelErase → rejects "cancelled".
     */
    @PluginMethod
    public void eraseVideo(PluginCall call) {
        final CvTrack.Control c = new CvTrack.Control();
        erasing = c;
        eraseEx.execute(() -> {
            File out = new File(getContext().getCacheDir(), "leo-erase-" + System.currentTimeMillis() + ".mp4");
            boolean gpu = !Boolean.TRUE.equals(call.getBoolean("cpu", false)) && gpuLib && !gpuBroken(ERASE);
            try {
                EraseVideo.Plan steady = erasePlan(call.getObject("steady")), moving = erasePlan(call.getObject("moving")), real = call.getObject("real") == null ? null : erasePlan(call.getObject("real"));
                EraseVideo.Stats st = null;
                while (st == null) {
                    try {
                        c.check();
                        if (gpu) gpuBusy(ERASE);
                        gpu = eraseReady(call.getString("url", ""), !gpu);
                        final long[] last = { 0 };
                        EraseVideo.gpuCv = !call.getBoolean("cvCpu", false);
                        st = EraseVideo.run(getContext(), call.getString("uri"), call.getInt("w"), call.getInt("h"), call.getDouble("a"), call.getDouble("b"),
                            ints(call.getArray("box")), call.getDouble("same").floatValue(), steady, moving, real, out, c, (p) -> {
                                if (System.currentTimeMillis() - last[0] < 200) return;
                                last[0] = System.currentTimeMillis();
                                JSObject o = new JSObject();
                                o.put("p", p);
                                notifyListeners("eraseProgress", o);
                            });
                        if (gpu) gpuOk(ERASE);
                    } catch (Throwable e) {
                        gpuBusy(null);
                        // (what the GPU can't do, maybe the processor; what isn't the model's fault, the page's way)
                        if (!gpu || c.cancel.get() || !String.valueOf(e).contains("model")) throw e;
                        android.util.Log.w("LeoErase", "failed on the GPU, again on the processor: " + e);
                        gpu = false;
                    }
                }
                android.util.Log.i("LeoErase", String.format(java.util.Locale.ROOT, "%d filled (%.0f ms each at %d), %d reused, real background %b, %.0f ms, gpu %b", st.filled, st.modelMs / Math.max(1, st.filled), st.side, st.reused, st.real, st.ms, gpu));
                JSObject r = new JSObject();
                r.put("path", out.getAbsolutePath());
                r.put("ms", st.ms);
                r.put("modelMs", st.modelMs);
                r.put("filled", st.filled);
                r.put("reused", st.reused);
                r.put("side", st.side);
                r.put("real", st.real);
                r.put("gpu", gpu);
                call.resolve(r);
            } catch (Throwable e) {
                out.delete();
                android.util.Log.w("LeoErase", "erase failed: " + e);
                call.reject(c.cancel.get() ? "cancelled" : String.valueOf(e));
            }
        });
    }

    @PluginMethod
    public void cancelErase(PluginCall call) {
        erasing.cancel.set(true);
        call.resolve();
    }

    @PluginMethod
    public void holdErase(PluginCall call) {
        erasing.hold.set(Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    /** No tool open any more: the model's memory back. */
    @PluginMethod
    public void freeErase(PluginCall call) {
        eraseEx.execute(EraseVideo::free);
        call.resolve();
    }

    @PluginMethod
    public void removeFile(PluginCall call) {
        String p = call.getString("path", "");
        if (p.startsWith(getContext().getCacheDir().getAbsolutePath())) new File(p).delete();
        call.resolve();
    }
}
