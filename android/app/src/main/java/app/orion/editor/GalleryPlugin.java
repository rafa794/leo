package app.orion.editor;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;

/**
 * Leo's own gallery (like other mobile editors): lists the phone's videos and photos, newest first, with small
 * thumbnails. Everything stays on the phone. When you tap "Añadir", the chosen items are handed to the editor
 * through the normal file input (see MainActivity), so it gets real files without copying them.
 */
@CapacitorPlugin(
    name = "Gallery",
    permissions = {
        @Permission(alias = "media", strings = { "android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO" }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
    }
)
public class GalleryPlugin extends Plugin {

    private static final int MAX_ITEMS = 3000;
    private static Uri[] pending = null;
    private final ExecutorService thumbs = Executors.newFixedThreadPool(4);

    /** The items picked in the gallery, for the next file input the editor opens (null = show the normal picker). */
    static synchronized Uri[] takePending() {
        Uri[] p = pending;
        pending = null;
        return p;
    }

    private String alias() {
        return Build.VERSION.SDK_INT >= 33 ? "media" : "storage";
    }

    /** Full access, or "only the photos I choose" (Android 14+). */
    private boolean canRead() {
        if (getPermissionState(alias()) == PermissionState.GRANTED) return true;
        return Build.VERSION.SDK_INT >= 34 &&
            ContextCompat.checkSelfPermission(getContext(), "android.permission.READ_MEDIA_VISUAL_USER_SELECTED") == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void list(PluginCall call) {
        if (canRead()) {
            query(call);
            return;
        }
        requestPermissionForAlias(alias(), call, "afterPermission");
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (canRead()) query(call);
        else {
            JSObject ret = new JSObject();
            ret.put("denied", true);
            ret.put("items", new JSArray());
            call.resolve(ret);
        }
    }

    private void query(PluginCall call) {
        ContentResolver cr = getContext().getContentResolver();
        Uri files = MediaStore.Files.getContentUri("external");
        String[] cols = {
            MediaStore.Files.FileColumns._ID,
            MediaStore.Files.FileColumns.MEDIA_TYPE,
            MediaStore.Files.FileColumns.DISPLAY_NAME,
            MediaStore.Files.FileColumns.DATE_ADDED,
            MediaStore.Files.FileColumns.SIZE,
            MediaStore.MediaColumns.DURATION,
            MediaStore.MediaColumns.BUCKET_DISPLAY_NAME,
            MediaStore.MediaColumns.WIDTH,
            MediaStore.MediaColumns.HEIGHT,
        };
        String where =
            MediaStore.Files.FileColumns.MEDIA_TYPE + " IN (" + MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE + "," +
            MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO + ") AND " + MediaStore.Files.FileColumns.SIZE + " > 0";
        JSArray items = new JSArray();
        try (Cursor c = cr.query(files, cols, where, null, MediaStore.Files.FileColumns.DATE_ADDED + " DESC")) {
            if (c != null) {
                int n = 0;
                while (c.moveToNext() && n++ < MAX_ITEMS) {
                    long id = c.getLong(0);
                    boolean video = c.getInt(1) == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO;
                    Uri base = video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                    JSObject o = new JSObject();
                    o.put("uri", ContentUris.withAppendedId(base, id).toString());
                    o.put("kind", video ? "video" : "image");
                    o.put("name", c.getString(2));
                    o.put("date", c.getLong(3));
                    o.put("size", c.getLong(4));
                    o.put("duration", video ? c.getLong(5) / 1000.0 : 0);
                    o.put("album", c.getString(6));
                    o.put("width", c.getInt(7));
                    o.put("height", c.getInt(8));
                    items.put(o);
                }
            }
        } catch (Exception e) {
            call.reject("No se pudo leer la galería", e);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("items", items);
        ret.put("limited", getPermissionState(alias()) != PermissionState.GRANTED);
        call.resolve(ret);
    }

    /** A small JPEG of a photo or video, as a data URL. */
    @PluginMethod
    public void thumb(PluginCall call) {
        String uri = call.getString("uri");
        int size = call.getInt("size", 256);
        if (uri == null) {
            call.reject("uri");
            return;
        }
        thumbs.execute(() -> {
            try {
                Uri u = Uri.parse(uri);
                Bitmap b;
                if (Build.VERSION.SDK_INT >= 29) {
                    b = getContext().getContentResolver().loadThumbnail(u, new Size(size, size), null);
                } else {
                    long id = ContentUris.parseId(u);
                    b = uri.contains("/video/")
                        ? MediaStore.Video.Thumbnails.getThumbnail(getContext().getContentResolver(), id, MediaStore.Video.Thumbnails.MINI_KIND, null)
                        : MediaStore.Images.Thumbnails.getThumbnail(getContext().getContentResolver(), id, MediaStore.Images.Thumbnails.MINI_KIND, null);
                }
                if (b == null) throw new Exception("no thumbnail");
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                b.compress(Bitmap.CompressFormat.JPEG, 75, out);
                JSObject ret = new JSObject();
                ret.put("src", "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("thumb", e);
            }
        });
    }

    /**
     * A photo for the long-press preview: the real file decoded at most `size` px on its long side (ImageDecoder: every
     * format the phone reads, HEIC too, turned upright). loadThumbnail gave MediaStore's ~512 px cache, blurry when
     * stretched to the screen (Rafa, 24 Dec 2026).
     */
    @PluginMethod
    public void preview(PluginCall call) {
        String uri = call.getString("uri");
        int size = call.getInt("size", 1600);
        if (uri == null) {
            call.reject("uri");
            return;
        }
        thumbs.execute(() -> {
            try {
                Bitmap b;
                Uri u = Uri.parse(uri);
                if (Build.VERSION.SDK_INT >= 28) {
                    ImageDecoder.Source src = ImageDecoder.createSource(getContext().getContentResolver(), u);
                    b = ImageDecoder.decodeBitmap(src, (dec, info, s) -> {
                        int w = info.getSize().getWidth(), h = info.getSize().getHeight();
                        float k = Math.min(1f, (float) size / Math.max(w, h));
                        dec.setTargetSize(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
                        dec.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    });
                } else {
                    b = getContext().getContentResolver().loadThumbnail(u, new Size(size, size), null);
                }
                // a file in the cache, not a base64 string through the bridge (that copy was most of the wait)
                java.io.File dir = new java.io.File(getContext().getCacheDir(), "gallery-preview");
                dir.mkdirs();
                java.io.File[] old = dir.listFiles();
                if (old != null && old.length > 40) for (java.io.File f : old) f.delete();
                java.io.File f = new java.io.File(dir, Integer.toHexString(uri.hashCode()) + "-" + size + ".jpg");
                try (java.io.FileOutputStream out = new java.io.FileOutputStream(f)) {
                    b.compress(Bitmap.CompressFormat.JPEG, 88, out);
                }
                b.recycle();
                JSObject ret = new JSObject();
                ret.put("path", f.getAbsolutePath());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("preview", e);
            }
        });
    }

    /** Remembers the chosen items; the editor then opens its file input and receives them (in this order). */
    @PluginMethod
    public void queue(PluginCall call) {
        JSArray arr = call.getArray("uris");
        List<Uri> uris = new ArrayList<>();
        try {
            JSONArray a = arr;
            for (int i = 0; i < a.length(); i++) uris.add(Uri.parse(a.getString(i)));
        } catch (Exception e) {
            call.reject("uris", e);
            return;
        }
        synchronized (GalleryPlugin.class) {
            // an empty list clears the queue (a recovery that didn't happen must not answer another file picker)
            pending = uris.isEmpty() ? null : uris.toArray(new Uri[0]);
        }
        call.resolve();
    }

    /** Android 14: "allow only some photos" → let the person choose more. */
    @PluginMethod
    public void chooseMore(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 34) requestPermissionForAlias(alias(), call, "afterPermission");
        else query(call);
    }

    /**
     * A HEIC / HEIF photo (phone cameras) as a JPEG file in the cache: the WebView can't decode HEIC. Reads a gallery
     * `uri`, or the bytes in `data` (base64). ImageDecoder applies the EXIF turn. Answers { path }.
     */
    @PluginMethod
    public void toJpeg(PluginCall call) {
        String uri = call.getString("uri");
        String data = call.getString("data");
        thumbs.execute(() -> {
            try {
                java.io.File dir = new java.io.File(getContext().getCacheDir(), "heic");
                dir.mkdirs();
                java.io.File[] old = dir.listFiles(); // earlier conversions: already copied into their projects
                if (old != null) for (java.io.File f : old) if (f.lastModified() < System.currentTimeMillis() - 600_000) f.delete();
                java.io.File src = null;
                Bitmap b;
                if (uri == null) {
                    src = java.io.File.createTempFile("source", ".heic", dir);
                    try (java.io.FileOutputStream o = new java.io.FileOutputStream(src)) {
                        o.write(Base64.decode(data, Base64.DEFAULT));
                    }
                }
                if (Build.VERSION.SDK_INT >= 28) {
                    android.graphics.ImageDecoder.Source s = uri != null
                        ? android.graphics.ImageDecoder.createSource(getContext().getContentResolver(), Uri.parse(uri))
                        : android.graphics.ImageDecoder.createSource(src);
                    b = android.graphics.ImageDecoder.decodeBitmap(s, (d, info, source) -> d.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE));
                } else {
                    b = uri != null
                        ? android.graphics.BitmapFactory.decodeStream(getContext().getContentResolver().openInputStream(Uri.parse(uri)))
                        : android.graphics.BitmapFactory.decodeFile(src.getAbsolutePath());
                }
                if (src != null) src.delete();
                if (b == null) throw new Exception("No se pudo leer la foto");
                java.io.File out = java.io.File.createTempFile("photo", ".jpg", dir);
                try (java.io.FileOutputStream o = new java.io.FileOutputStream(out)) {
                    b.compress(Bitmap.CompressFormat.JPEG, 92, o);
                }
                b.recycle();
                JSObject ret = new JSObject();
                ret.put("path", out.getAbsolutePath());
                call.resolve(ret);
            } catch (Throwable e) {
                call.reject("No se pudo leer la foto: " + e.getMessage());
            }
        });
    }
}
