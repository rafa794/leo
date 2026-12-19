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
    private boolean facesGpu;
    private String facesModel;

    /** files/mediapipe/<name>, downloaded once from url (progress events "visionProgress" {name, p}). */
    private File model(String url) throws Exception {
        String name = url.substring(url.lastIndexOf('/') + 1).replaceAll("[^A-Za-z0-9_.-]", "_");
        // (pinned URLs carry their version in the path: keep it in the file name so a new version is a new file)
        String key = Integer.toHexString(url.hashCode()) + "-" + name;
        File dir = new File(getContext().getFilesDir(), "mediapipe");
        dir.mkdirs();
        File f = new File(dir, key);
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

    /** Lets go of the models (the page calls it when the photo tools close). */
    @PluginMethod
    public void release(PluginCall call) {
        worker.execute(() -> {
            if (faces != null) faces.close();
            faces = null;
            facesModel = null;
            call.resolve();
        });
    }
}

