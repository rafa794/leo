package app.orion.editor;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mediapipe.framework.image.BitmapImageBuilder;
import com.google.mediapipe.framework.image.MPImage;
import com.google.mediapipe.tasks.components.containers.NormalizedLandmark;
import com.google.mediapipe.tasks.core.BaseOptions;
import com.google.mediapipe.tasks.core.Delegate;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker;
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarkerResult;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * MediaPipe Tasks on the phone (block 1 of docs/agents/native-inventory.md): the same models and options as the web
 * package (src/lib/faceRetouch.ts …), GPU delegate first, CPU when the GPU one can't start or run. The page keeps its
 * own logic around each call (tiling, pixels, sorting), so what the tools get is the same; only the model runs here.
 * Models are downloaded once from the URL the page gives, into files/mediapipe/. Usage logging to Google is cut out
 * (com.google.android.datatransport stand-ins).
 */
@CapacitorPlugin(name = "NativeVision")
public class NativeVisionPlugin extends Plugin {
    private static final String TAG = "LeoVision";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private FaceLandmarker faces;
    /** the plugin, for FaceFx (export / preview passes) */
    static volatile NativeVisionPlugin self;

    @Override
    public void load() {
        self = this;
    }

    /**
     * «Efectos IA › Cara» (FaceFx.java): a face landmarker of its own in VIDEO mode (follows the face from frame to
     * frame instead of searching the whole picture each time), same model and delegate as warmFaces opened. Must be
     * made and used on one thread of the caller's (MediaPipe's GL context stays off Media3's). null = no model yet.
     */
    static FaceLandmarker videoFaces() {
        NativeVisionPlugin p = self;
        if (p == null || p.facesModel == null) return null;
        FaceLandmarker.FaceLandmarkerOptions o = FaceLandmarker.FaceLandmarkerOptions.builder()
            .setBaseOptions(BaseOptions.builder().setModelAssetPath(p.modelFile(p.facesModel).getAbsolutePath()).setDelegate(Delegate.CPU).build()) // (on the GPU it waits for Media3: ~75 ms a frame vs CPU, S22 24 Dec)
            .setRunningMode(RunningMode.VIDEO)
            .setNumFaces(5)
            .setMinFaceDetectionConfidence(0.4f)
            .setMinFacePresenceConfidence(0.4f)
            .setMinTrackingConfidence(0.4f)
            .build();
        return FaceLandmarker.createFromOptions(p.getContext(), o);
    }

    /** normalised (x, y per landmark) of each face found */
    static java.util.List<float[]> points(FaceLandmarkerResult r) {
        java.util.List<float[]> l = new java.util.ArrayList<>();
        for (List<NormalizedLandmark> face : r.faceLandmarks()) {
            if (face.size() < 468) continue;
            float[] o = new float[face.size() * 2];
            for (int i = 0; i < face.size(); i++) {
                o[i * 2] = face.get(i).x();
                o[i * 2 + 1] = face.get(i).y();
            }
            l.add(o);
        }
        return l;
    }
    private boolean facesGpu;
    private String facesModel;

    private static String modelName(String url) { return url.substring(url.lastIndexOf('/') + 1).replaceAll("[^A-Za-z0-9_.-]", "_"); }
    /** (pinned URLs carry their version in the path: it is in the file name so a new version is a new file) */
    private File modelFile(String url) {
        return new File(new File(getContext().getFilesDir(), "mediapipe"), Integer.toHexString(url.hashCode()) + "-" + modelName(url));
    }

    /** files/mediapipe/<name>, downloaded once from url (progress events "visionProgress" {name, p}). */
    private File model(String url) throws Exception {
        String name = modelName(url);
        File f = modelFile(url);
        f.getParentFile().mkdirs();
        if (f.exists() && f.length() > 0) return f;
        File part = new File(f.getPath() + ".part");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        long total = c.getContentLengthLong(), got = 0, lastAt = 0;
        try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) {
                out.write(buf, 0, n);
                got += n;
                long now = System.currentTimeMillis();
                if (total > 0 && now - lastAt > 150) {
                    lastAt = now;
                    JSObject o = new JSObject();
                    o.put("name", name);
                    o.put("loaded", got);
                    o.put("total", total);
                    notifyListeners("visionProgress", o);
                }
            }
        } finally {
            c.disconnect();
        }
        if (!part.renameTo(f)) throw new Exception("could not save " + name);
        return f;
    }

    private FaceLandmarker makeFaces(File m, Delegate d) {
        FaceLandmarker.FaceLandmarkerOptions o = FaceLandmarker.FaceLandmarkerOptions.builder()
            .setBaseOptions(BaseOptions.builder().setModelAssetPath(m.getAbsolutePath()).setDelegate(d).build())
            .setRunningMode(RunningMode.IMAGE)
            .setNumFaces(5)
            .setMinFaceDetectionConfidence(0.4f)
            .setMinFacePresenceConfidence(0.4f)
            .build();
        return FaceLandmarker.createFromOptions(getContext(), o);
    }

    private void ensureFaces(String url) throws Exception {
        if (faces != null && url.equals(facesModel)) return;
        if (faces != null) faces.close();
        File m = model(url);
        long t = System.currentTimeMillis();
        try {
            faces = makeFaces(m, Delegate.GPU);
            facesGpu = true;
        } catch (Throwable e) {
            Log.w(TAG, "face landmarker: no GPU (" + e + "), CPU");
            faces = makeFaces(m, Delegate.CPU);
            facesGpu = false;
        }
        facesModel = url;
        Log.i(TAG, "face landmarker ready, gpu " + facesGpu + ", " + (System.currentTimeMillis() - t) + " ms");
    }

    /**
     * {image: base64 JPEG / PNG, url: the .task model} → {faces: [[x, y, z, x, y, z, …] per face] normalised as
     * the web's faceLandmarks, gpu, ms}. Model download progress comes as "visionProgress" events.
     */
    @PluginMethod
    public void faceLandmarks(PluginCall call) {
        final String img = call.getString("image", ""), url = call.getString("url", "");
        worker.execute(() -> {
            try {
                ensureFaces(url);
                byte[] b = Base64.decode(img, Base64.DEFAULT);
                Bitmap bmp = BitmapFactory.decodeByteArray(b, 0, b.length);
                if (bmp == null) throw new Exception("bad picture");
                if (bmp.getConfig() != Bitmap.Config.ARGB_8888) bmp = bmp.copy(Bitmap.Config.ARGB_8888, false);
                MPImage mp = new BitmapImageBuilder(bmp).build();
                long t = System.currentTimeMillis();
                FaceLandmarkerResult r;
                try {
                    r = faces.detect(mp);
                } catch (Throwable e) {
                    // (the GPU delegate started but can't run here: CPU from now on, like the page)
                    if (!facesGpu) throw e;
                    Log.w(TAG, "face landmarker GPU run failed (" + e + "), CPU");
                    faces.close();
                    faces = makeFaces(model(url), Delegate.CPU);
                    facesGpu = false;
                    r = faces.detect(mp);
                }
                long ms = System.currentTimeMillis() - t;
                JSArray out = new JSArray();
                for (List<NormalizedLandmark> face : r.faceLandmarks()) {
                    JSArray pts = new JSArray();
                    for (NormalizedLandmark p : face) {
                        pts.put((double) p.x());
                        pts.put((double) p.y());
                        pts.put((double) p.z());
                    }
                    out.put(pts);
                }
                JSObject o = new JSObject();
                o.put("faces", out);
                o.put("gpu", facesGpu);
                o.put("ms", ms);
                Log.i(TAG, "faces " + r.faceLandmarks().size() + " in " + bmp.getWidth() + "x" + bmp.getHeight() + ", " + ms + " ms, gpu " + facesGpu);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "faceLandmarks failed", e);
                call.reject(String.valueOf(e));
            }
        });
    }

    private volatile boolean trackCancelled;

    interface FrameSink { void frame(int k, Bitmap bmp) throws Exception; }

    /**
     * Decodes `uri` going forward with the hardware decoder (like SmoothSlow) and hands, for each time of `times`
     * (seconds, increasing), the first frame at or after it as a small w × h picture, turned as shown: only those frames
     * are converted (nearest pixel straight from the YUV planes, never a full-size bitmap). MediaMetadataRetriever was
     * ~500 ms a picture on the S22.
     */
    private void sampleFrames(String uri, double[] times, int w, int h, FrameSink sink) throws Exception {
        final int[] px = new int[w * h];
        final android.media.Image[] last = new android.media.Image[1];
        final Bitmap[] bmp = new Bitmap[1];
        decode(getContext(), uri, times, 16_000, () -> trackCancelled, (k, im, rot) -> {
            if (im == null || im != last[0]) bmp[0] = im == null ? null : small(im, rot, w, h, px);
            last[0] = im;
            sink.frame(k, bmp[0]);
        });
    }

    interface ImageSink { void image(int k, android.media.Image im, int rot) throws Exception; }

    /** The decoder of sampleFrames: the frame of each time (at most `early` µs before it) as it comes; null past the end. */
    static void decode(android.content.Context ctx, String uri, double[] times, long early, java.util.function.BooleanSupplier cancelled, ImageSink sink) throws Exception {
        SmoothSlow.Probe pr = SmoothSlow.probe(ctx, uri);
        android.media.MediaExtractor ex = new android.media.MediaExtractor();
        android.media.MediaCodec dec = null;
        try {
            ex.setDataSource(ctx, android.net.Uri.parse(uri), null);
            ex.selectTrack(pr.track);
            ex.seekTo(Math.round(times[0] * 1e6), android.media.MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            android.media.MediaFormat df = pr.fmt;
            df.setInteger(android.media.MediaFormat.KEY_COLOR_FORMAT, android.media.MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            dec = android.media.MediaCodec.createDecoderByType(df.getString(android.media.MediaFormat.KEY_MIME));
            dec.configure(df, null, null, 0);
            dec.start();
            android.media.MediaCodec.BufferInfo info = new android.media.MediaCodec.BufferInfo();
            long lastUs = Math.round(times[times.length - 1] * 1e6);
            boolean inDone = false;
            int k = 0;
            while (k < times.length) {
                if (cancelled.getAsBoolean()) throw new Exception("cancelled");
                if (!inDone) {
                    int ii = dec.dequeueInputBuffer(5000);
                    if (ii >= 0) {
                        int n = ex.readSampleData(dec.getInputBuffer(ii), 0);
                        long pt = ex.getSampleTime();
                        if (n < 0 || pt > lastUs + 1_000_000) {
                            dec.queueInputBuffer(ii, 0, 0, 0, android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inDone = true;
                        } else {
                            dec.queueInputBuffer(ii, 0, n, pt, 0);
                            ex.advance();
                        }
                    }
                }
                int oi = dec.dequeueOutputBuffer(info, 5000);
                if (oi < 0) continue;
                boolean eos = (info.flags & android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                // (half a frame early counts: the frame shown at that time)
                if (info.size > 0 && info.presentationTimeUs >= Math.round(times[k] * 1e6) - early) {
                    android.media.Image im = dec.getOutputImage(oi);
                    while (k < times.length && info.presentationTimeUs >= Math.round(times[k] * 1e6) - early) sink.image(k++, im, pr.rot);
                }
                dec.releaseOutputBuffer(oi, false);
                if (eos) break;
            }
            while (k < times.length) sink.image(k++, null, 0);
        } finally {
            if (dec != null) try { dec.stop(); dec.release(); } catch (Exception ignored) {}
            ex.release();
        }
    }

    /** A YUV_420_888 frame → w × h ARGB, turned by `rot`, nearest pixel (BT.709 for HD, 601 below). */
    private static Bitmap small(android.media.Image im, int rot, int w, int h, int[] px) {
        android.media.Image.Plane[] p = im.getPlanes();
        android.graphics.Rect cr = im.getCropRect();
        java.nio.ByteBuffer Y = p[0].getBuffer(), U = p[1].getBuffer(), V = p[2].getBuffer();
        int ys = p[0].getRowStride(), us = p[1].getRowStride(), up = p[1].getPixelStride();
        int sw = cr.width(), sh = cr.height();
        boolean hd = Math.max(sw, sh) >= 1280;
        double rv = hd ? 1.5748 : 1.402, gu = hd ? 0.1873 : 0.344, gv = hd ? 0.4681 : 0.714, bu = hd ? 1.8556 : 1.772;
        for (int oy = 0; oy < h; oy++) {
            for (int ox = 0; ox < w; ox++) {
                // output pixel → shown picture (0…1) → source pixel, undoing the rotation
                double u = (ox + 0.5) / w, v = (oy + 0.5) / h, sx, sy;
                switch (rot) {
                    case 90: sx = v; sy = 1 - u; break;
                    case 180: sx = 1 - u; sy = 1 - v; break;
                    case 270: sx = 1 - v; sy = u; break;
                    default: sx = u; sy = v;
                }
                int x = cr.left + Math.min(sw - 1, (int) (sx * sw)), y = cr.top + Math.min(sh - 1, (int) (sy * sh));
                double Yv = (Y.get(y * ys + x) & 0xff) - 16;
                int ci = (y / 2) * us + (x / 2) * up;
                double Uv = (U.get(ci) & 0xff) - 128, Vv = (V.get(ci) & 0xff) - 128;
                double yy = 1.164 * Yv;
                int r = (int) (yy + rv * Vv), g = (int) (yy - gu * Uv - gv * Vv), b = (int) (yy + bu * Uv);
                r = r < 0 ? 0 : Math.min(255, r);
                g = g < 0 ? 0 : Math.min(255, g);
                b = b < 0 ? 0 : Math.min(255, b);
                px[oy * w + ox] = 0xff000000 | (r << 16) | (g << 8) | b;
            }
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
    }

    /**
     * One native job for a video analysis (Iluminación): {uri, from, to, fps, width, height, url} → decodes the source
     * at those times (MediaMetadataRetriever, picture turned as shown, width × height) and runs the face mesh on each,
     * nothing over the bridge but the result: {samples: [[[x, y, x, y, …] per face] per time], ms, gpu}. Progress as
     * "faceTrackProgress" {p}; cancelFaceTrack stops it (rejects "cancelled").
     */
    @PluginMethod
    public void faceTrack(PluginCall call) {
        final String uri = call.getString("uri", ""), url = call.getString("url", "");
        final double from = call.getDouble("from", 0.0), to = call.getDouble("to", 0.0), fps = call.getDouble("fps", 6.0);
        final int w = call.getInt("width", 480), h = call.getInt("height", 270);
        trackCancelled = false;
        worker.execute(() -> {
            try {
                ensureFaces(url);
                long t0 = System.currentTimeMillis();
                final long[] modelMs = { 0 };
                int n = Math.max(2, (int) Math.floor((to - from) * fps) + 1);
                double[] times = new double[n];
                for (int k = 0; k < n; k++) times[k] = Math.min(to, from + k / fps);
                final JSArray[] found = new JSArray[n];
                sampleFrames(uri, times, w, h, (k, bmp) -> {
                    JSArray f = new JSArray();
                    if (bmp != null) {
                        long a = System.currentTimeMillis();
                        FaceLandmarkerResult r = faces.detect(new BitmapImageBuilder(bmp).build());
                        modelMs[0] += System.currentTimeMillis() - a;
                        for (List<NormalizedLandmark> face : r.faceLandmarks()) {
                            if (face.size() < 468) continue;
                            JSArray pts = new JSArray();
                            for (NormalizedLandmark q : face) {
                                pts.put(Math.round(q.x() * 1e5) / 1e5);
                                pts.put(Math.round(q.y() * 1e5) / 1e5);
                            }
                            f.put(pts);
                        }
                    }
                    found[k] = f;
                    if (k % 3 == 0 || k == n - 1) {
                        JSObject o = new JSObject();
                        o.put("p", (k + 1) / (double) n);
                        notifyListeners("faceTrackProgress", o);
                    }
                });
                JSArray samples = new JSArray();
                for (JSArray f : found) samples.put(f == null ? new JSArray() : f);
                long ms = System.currentTimeMillis() - t0;
                Log.i(TAG, "face track " + n + " frames " + w + "x" + h + " in " + ms + " ms (model " + modelMs[0] + "), gpu " + facesGpu);
                JSObject o = new JSObject();
                o.put("samples", samples);
                o.put("ms", ms);
                o.put("gpu", facesGpu);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "face track failed: " + e);
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void cancelFaceTrack(PluginCall call) {
        trackCancelled = true;
        call.resolve();
    }

    private com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector objects;
    private com.google.mediapipe.tasks.vision.facedetector.FaceDetector faceBoxes;

    private void ensureDetector(String kind, String url) throws Exception {
        File m = model(url);
        if (kind.equals("faces") && faceBoxes == null) {
            try {
                faceBoxes = makeFaceBoxes(m, Delegate.GPU);
            } catch (Throwable e) {
                Log.w(TAG, "face detector: no GPU (" + e + "), CPU");
                faceBoxes = makeFaceBoxes(m, Delegate.CPU);
            }
        }
        if (kind.equals("objects") && objects == null) {
            try {
                objects = makeObjects(m, Delegate.GPU);
            } catch (Throwable e) {
                Log.w(TAG, "object detector: no GPU (" + e + "), CPU");
                objects = makeObjects(m, Delegate.CPU);
            }
        }
    }

    // the web's options (src/ai/detector.ts)
    private com.google.mediapipe.tasks.vision.facedetector.FaceDetector makeFaceBoxes(File m, Delegate d) {
        return com.google.mediapipe.tasks.vision.facedetector.FaceDetector.createFromOptions(getContext(),
            com.google.mediapipe.tasks.vision.facedetector.FaceDetector.FaceDetectorOptions.builder()
                .setBaseOptions(BaseOptions.builder().setModelAssetPath(m.getAbsolutePath()).setDelegate(d).build())
                .setRunningMode(RunningMode.IMAGE).setMinDetectionConfidence(0.45f).build());
    }

    private com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector makeObjects(File m, Delegate d) {
        return com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector.createFromOptions(getContext(),
            com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector.ObjectDetectorOptions.builder()
                .setBaseOptions(BaseOptions.builder().setModelAssetPath(m.getAbsolutePath()).setDelegate(d).build())
                .setRunningMode(RunningMode.IMAGE).setScoreThreshold(0.3f).setMaxResults(12).build());
    }

    /**
     * One native job for «Seguir cámara» / «Reencuadre»: {uri, times (source seconds, increasing), width, height,
     * kind: 'objects' | 'faces', url} → {dets: [[cat, score, cx, cy, w, h, …] per time] (pixels of width × height, like
     * src/ai/detector.ts), ms}. Same decoder as faceTrack; progress "faceTrackProgress", cancel cancelFaceTrack.
     */
    @PluginMethod
    public void detectTrack(PluginCall call) {
        final String uri = call.getString("uri", ""), url = call.getString("url", ""), kind = call.getString("kind", "objects");
        final int w = call.getInt("width", 320), h = call.getInt("height", 180);
        final JSArray tj = call.getArray("times");
        trackCancelled = false;
        worker.execute(() -> {
            try {
                ensureDetector(kind, url);
                double[] times = new double[tj.length()];
                for (int i = 0; i < times.length; i++) times[i] = tj.getDouble(i);
                long t0 = System.currentTimeMillis();
                final long[] modelMs = { 0 };
                final JSArray[] out = new JSArray[times.length];
                final int n = times.length;
                sampleFrames(uri, times, w, h, (k, bmp) -> {
                    JSArray d = new JSArray();
                    if (bmp != null) {
                        MPImage img = new BitmapImageBuilder(bmp).build();
                        long a = System.currentTimeMillis();
                        List<com.google.mediapipe.tasks.components.containers.Detection> found = kind.equals("faces") ? faceBoxes.detect(img).detections() : objects.detect(img).detections();
                        modelMs[0] += System.currentTimeMillis() - a;
                        putDetections(found, kind.equals("faces"), d);
                    }
                    out[k] = d;
                    if (k % 3 == 0 || k == n - 1) {
                        JSObject o = new JSObject();
                        o.put("p", (k + 1) / (double) n);
                        notifyListeners("faceTrackProgress", o);
                    }
                });
                JSArray dets = new JSArray();
                for (JSArray d : out) dets.put(d == null ? new JSArray() : d);
                long ms = System.currentTimeMillis() - t0;
                Log.i(TAG, "detect " + kind + " " + n + " frames " + w + "x" + h + " in " + ms + " ms (model " + modelMs[0] + ")");
                JSObject o = new JSObject();
                o.put("dets", dets);
                o.put("ms", ms);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "detect track failed: " + e);
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /** [cat, score, cx, cy, w, h, …] (pixels), like src/ai/detector.ts */
    private static void putDetections(List<com.google.mediapipe.tasks.components.containers.Detection> found, boolean isFace, JSArray d) throws org.json.JSONException {
        for (com.google.mediapipe.tasks.components.containers.Detection x : found) {
            android.graphics.RectF b = x.boundingBox();
            if (b == null) continue;
            String cat = isFace ? "face" : x.categories().isEmpty() ? "" : x.categories().get(0).categoryName();
            if (cat.isEmpty()) continue;
            d.put(cat);
            d.put((double) (x.categories().isEmpty() ? 1f : x.categories().get(0).score()));
            d.put((double) b.centerX());
            d.put((double) b.centerY());
            d.put((double) b.width());
            d.put((double) b.height());
        }
    }

    private final java.util.concurrent.ConcurrentHashMap<Integer, CvTrack.Control> cvJobs = new java.util.concurrent.ConcurrentHashMap<>();
    private final ExecutorService cvWorker = Executors.newSingleThreadExecutor();

    private CvTrack.Progress cvProgress(int id) {
        final long[] last = { 0 };
        return (p) -> {
            long now = System.currentTimeMillis();
            if (now - last[0] < 200) return;
            last[0] = now;
            JSObject o = new JSObject();
            o.put("id", id);
            o.put("p", p);
            notifyListeners("cvProgress", o);
        };
    }

    private static String b64(float[] f) {
        java.nio.ByteBuffer b = java.nio.ByteBuffer.allocate(f.length * 4).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        b.asFloatBuffer().put(f);
        return Base64.encodeToString(b.array(), Base64.NO_WRAP);
    }

    private static float[] floats(String s) {
        java.nio.FloatBuffer b = java.nio.ByteBuffer.wrap(Base64.decode(s, Base64.DEFAULT)).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer();
        float[] f = new float[b.remaining()];
        b.get(f);
        return f;
    }

    /** Estabilizador: {id, uri, from, to, cpu?} → {dt, n, aspect, motion: base64 floats (n × dx, dy, turn, log zoom; NaN = not measured), ms} */
    @PluginMethod
    public void cvStabilize(PluginCall call) {
        final int id = call.getInt("id", 0);
        final CvTrack.Control c = new CvTrack.Control();
        cvJobs.put(id, c);
        cvWorker.execute(() -> {
            try {
                if (!CvTrack.LIB) throw new Exception("no OpenCV library");
                c.check();
                long t0 = System.currentTimeMillis();
                CvTrack.Stab s = CvTrack.stabilize(getContext(), call.getString("uri", ""), call.getDouble("from", 0.0), call.getDouble("to", 0.0), !Boolean.TRUE.equals(call.getBoolean("cpu", false)), c, cvProgress(id));
                long ms = System.currentTimeMillis() - t0;
                Log.i(TAG, "stabilize " + s.n + " frames " + s.w + "x" + s.h + " in " + ms + " ms, gpu " + s.gpu + ", not measured " + s.missed);
                JSObject o = new JSObject();
                o.put("dt", s.dt);
                o.put("n", s.n);
                o.put("aspect", s.aspect);
                o.put("motion", b64(s.motion));
                o.put("gpu", s.gpu);
                o.put("ms", ms);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "stabilize failed: " + e);
                call.reject(c.cancel.get() ? "cancelled" : String.valueOf(e));
            } finally {
                cvJobs.remove(id);
            }
        });
    }

    /**
     * Seguimiento / «Seguir cámara» Recuadro: {id, w, h, n, anchor, box: [cx, cy, w, h] (pixels), scale, every, url?, parts:
     * [{uri, first, times: [source seconds], m: base64 floats (6 a picture: shown picture 0…1 → pixels), crop: [l, t, r, b]}]}
     * → {boxes: base64 floats (n × cx, cy, w, h, confidence), dets?: {picture: [cat, score, cx, cy, w, h, …]}, ms}. With `url` (the object
     * detector) every `every`th picture is also looked at for people and things. cvCancel / cvHold {id}.
     */
    @PluginMethod
    public void cvTrack(PluginCall call) {
        final int id = call.getInt("id", 0);
        final CvTrack.Control c = new CvTrack.Control();
        cvJobs.put(id, c);
        // (with the detector: on the detectors' own thread)
        final String url = call.getString("url", "");
        (url.isEmpty() ? cvWorker : worker).execute(() -> {
            try {
                if (!CvTrack.LIB) throw new Exception("no OpenCV library");
                c.check();
                long t0 = System.currentTimeMillis();
                boolean ai = !url.isEmpty();
                if (ai) try { ensureDetector("objects", url); } catch (Throwable e) { Log.w(TAG, "track without the detector: " + e); ai = false; }
                final int n = call.getInt("n", 0), w = call.getInt("w", 320), h = call.getInt("h", 180);
                JSArray pj = call.getArray("parts"), bj = call.getArray("box");
                CvTrack.Part[] parts = new CvTrack.Part[pj.length()];
                for (int i = 0; i < parts.length; i++) {
                    org.json.JSONObject o = pj.getJSONObject(i);
                    CvTrack.Part p = parts[i] = new CvTrack.Part();
                    p.uri = o.getString("uri");
                    p.first = o.getInt("first");
                    org.json.JSONArray tj = o.getJSONArray("times"), cj = o.getJSONArray("crop");
                    p.times = new double[tj.length()];
                    for (int k = 0; k < p.times.length; k++) p.times[k] = tj.getDouble(k);
                    p.m = floats(o.getString("m"));
                    p.crop = new float[4];
                    for (int k = 0; k < 4; k++) p.crop[k] = (float) cj.getDouble(k);
                }
                float[] box = new float[4];
                for (int k = 0; k < 4; k++) box[k] = (float) bj.getDouble(k);
                final JSObject dets = new JSObject();
                final long[] aiMs = { 0 };
                float[] r = CvTrack.track(getContext(), parts, n, w, h, call.getInt("anchor", 0), box, Boolean.TRUE.equals(call.getBoolean("scale", false)), call.getInt("every", 3),
                    !ai ? null : (k, bmp) -> {
                        long a = System.currentTimeMillis();
                        JSArray d = new JSArray();
                        putDetections(objects.detect(new BitmapImageBuilder(bmp).build()).detections(), false, d);
                        dets.put(String.valueOf(k), d);
                        aiMs[0] += System.currentTimeMillis() - a;
                    }, c, cvProgress(id));
                long ms = System.currentTimeMillis() - t0;
                Log.i(TAG, "track " + n + " frames " + w + "x" + h + ", " + parts.length + " parts, in " + ms + " ms (detector " + aiMs[0] + ")");
                JSObject o = new JSObject();
                o.put("boxes", b64(r));
                if (ai) o.put("dets", dets);
                o.put("ms", ms);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "track failed: " + e);
                call.reject(c.cancel.get() ? "cancelled" : String.valueOf(e));
            } finally {
                cvJobs.remove(id);
            }
        });
    }

    @PluginMethod
    public void cvCancel(PluginCall call) {
        CvTrack.Control c = cvJobs.get(call.getInt("id", 0));
        if (c != null) c.cancel.set(true);
        call.resolve();
    }

    @PluginMethod
    public void cvHold(PluginCall call) {
        CvTrack.Control c = cvJobs.get(call.getInt("id", 0));
        if (c != null) c.hold.set(Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    /**
     * {url} → loads the face model and runs it once on a blank picture: the GPU delegate compiles its programs on the
     * first run (~3 s on the S22), so the Iluminación panel calls this when it opens, before a style is picked.
     */
    @PluginMethod
    public void warmFaces(PluginCall call) {
        final String url = call.getString("url", "");
        worker.execute(() -> {
            try {
                long t = System.currentTimeMillis();
                ensureFaces(url);
                faces.detect(new BitmapImageBuilder(Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888)).build());
                Log.i(TAG, "face model warm in " + (System.currentTimeMillis() - t) + " ms");
                call.resolve();
            } catch (Throwable e) {
                call.reject(String.valueOf(e));
            }
        });
    }

    // ---- photos: «Tocar objeto» (MagicTouch) and the hair / person maps of Luz and Maquillaje ----
    // On the processor on purpose (S22, MediaPipe 1.2.3): on the GPU the selfie model doesn't load ("Batch size mismatch",
    // its windowed attention) and MagicTouch's mask can't be read back ("Expected buffer size 313344 got: 626688", half
    // floats). 100–250 ms, once per tap / photo.
    private com.google.mediapipe.tasks.vision.interactivesegmenterlegacy.InteractiveSegmenterLegacy tap;
    private com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenter maps;

    private void ensureTap(String url) throws Exception {
        if (tap != null) return;
        tap = com.google.mediapipe.tasks.vision.interactivesegmenterlegacy.InteractiveSegmenterLegacy.createFromOptions(getContext(),
            com.google.mediapipe.tasks.vision.interactivesegmenterlegacy.InteractiveSegmenterLegacy.InteractiveSegmenterLegacyOptions.builder()
                .setBaseOptions(BaseOptions.builder().setModelAssetPath(model(url).getAbsolutePath()).setDelegate(Delegate.CPU).build())
                .setOutputConfidenceMasks(true).setOutputCategoryMask(false).build());
    }

    private void ensureMaps(String url) throws Exception {
        if (maps != null) return;
        maps = com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenter.createFromOptions(getContext(),
            com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenter.ImageSegmenterOptions.builder()
                .setBaseOptions(BaseOptions.builder().setModelAssetPath(model(url).getAbsolutePath()).setDelegate(Delegate.CPU).build())
                .setRunningMode(RunningMode.IMAGE)
                .setOutputConfidenceMasks(true).setOutputCategoryMask(false).build());
    }

    /** The confidence masks of one picture: the object under (x, y), or every class of the selfie model. */
    private List<MPImage> masksOf(Bitmap bmp, String kind, String url, float x, float y) throws Exception {
        MPImage mp = new BitmapImageBuilder(bmp).build();
        if (kind.equals("tap")) {
            ensureTap(url);
            return tap.segment(mp, com.google.mediapipe.tasks.vision.interactivesegmenterlegacy.InteractiveSegmenterLegacy.RegionOfInterest.create(
                com.google.mediapipe.tasks.components.containers.NormalizedKeypoint.create(x, y))).confidenceMasks().get();
        }
        ensureMaps(url);
        return maps.segment(mp).confidenceMasks().get();
    }

    /** One mask as bytes (0…255). */
    private static byte[] bytesOf(MPImage m) {
        java.nio.FloatBuffer f = com.google.mediapipe.framework.image.ByteBufferExtractor.extract(m, MPImage.IMAGE_FORMAT_VEC32F1)
            .order(java.nio.ByteOrder.nativeOrder()).asFloatBuffer();
        byte[] b = new byte[m.getWidth() * m.getHeight()];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Math.round(Math.max(0, Math.min(1, f.get(i))) * 255);
        return b;
    }

    /**
     * {image: base64 JPEG (small), url, kind: "tap" | "maps", x, y (fractions, "tap")} → {w, h, masks: base64 bytes[], ms}.
     * "tap": one mask, the object. "maps": background, hair (the first two classes of selfie_multiclass).
     */
    @PluginMethod
    public void photoMasks(PluginCall call) {
        final String img = call.getString("image", ""), url = call.getString("url", ""), kind = call.getString("kind", "tap");
        final boolean here = Boolean.TRUE.equals(call.getBoolean("here", false));
        final float x = call.getDouble("x", 0.5).floatValue(), y = call.getDouble("y", 0.5).floatValue();
        worker.execute(() -> {
            try {
                // (getting ready while a tool opens: never a download nobody asked for)
                if (here && !modelFile(url).exists()) { call.resolve(new JSObject()); return; }
                byte[] b = Base64.decode(img, Base64.DEFAULT);
                Bitmap bmp = BitmapFactory.decodeByteArray(b, 0, b.length);
                if (bmp == null) throw new Exception("bad picture");
                if (bmp.getConfig() != Bitmap.Config.ARGB_8888) bmp = bmp.copy(Bitmap.Config.ARGB_8888, false);
                long t = System.currentTimeMillis();
                int n = kind.equals("tap") ? 1 : 2, w = 0, h = 0;
                List<MPImage> ms = masksOf(bmp, kind, url, x, y);
                JSArray out = new JSArray();
                for (int i = 0; i < n; i++) {
                    w = ms.get(i).getWidth();
                    h = ms.get(i).getHeight();
                    out.put(Base64.encodeToString(bytesOf(ms.get(i)), Base64.NO_WRAP));
                }
                long took = System.currentTimeMillis() - t;
                Log.i(TAG, "photo masks " + kind + " " + w + "x" + h + " in " + took + " ms");
                JSObject o = new JSObject();
                o.put("w", w);
                o.put("h", h);
                o.put("masks", out);
                o.put("ms", took);
                call.resolve(o);
            } catch (Throwable e) {
                Log.w(TAG, "photoMasks failed", e);
                call.reject(String.valueOf(e));
            }
        });
    }

    /** Lets go of the models (the page calls it when the photo tools close). */
    @PluginMethod
    public void release(PluginCall call) {
        worker.execute(() -> {
            if (faces != null) faces.close();
            faces = null;
            facesModel = null;
            if (tap != null) tap.close();
            tap = null;
            if (maps != null) maps.close();
            maps = null;
            call.resolve();
        });
    }
}

