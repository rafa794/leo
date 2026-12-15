package app.orion.editor;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import androidx.media3.common.util.BitmapLoader;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.common.util.concurrent.ListeningExecutorService;
import com.google.common.util.concurrent.MoreExecutors;
import java.io.InputStream;
import java.util.concurrent.Executors;

/**
 * Photos for the native export, instead of Media3's own loader: that one took ~30 s on a phone photo with an EXIF
 * turn (emulator, 1080p JPEG). Here: decoded smaller when it is far bigger than the export (never under `maxSide`),
 * turned / mirrored by its EXIF orientation like the browser shows it.
 */
final class PhotoLoader implements BitmapLoader {
    private static final ListeningExecutorService IO = MoreExecutors.listeningDecorator(Executors.newFixedThreadPool(2));
    private final Context ctx;
    private final int maxSide;

    PhotoLoader(Context ctx, int maxSide) {
        this.ctx = ctx.getApplicationContext();
        this.maxSide = Math.max(256, maxSide);
    }

    @Override
    public boolean supportsMimeType(String mimeType) {
        return mimeType != null && mimeType.startsWith("image/");
    }

    @Override
    public ListenableFuture<Bitmap> decodeBitmap(byte[] data) {
        return IO.submit(() -> BitmapFactory.decodeByteArray(data, 0, data.length));
    }

    @Override
    public ListenableFuture<Bitmap> loadBitmap(Uri uri) {
        return IO.submit(() -> load(uri));
    }

    private Bitmap load(Uri uri) throws Exception {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        try (InputStream in = ctx.getContentResolver().openInputStream(uri)) { BitmapFactory.decodeStream(in, null, o); }
        int s = 1;
        while (Math.max(o.outWidth, o.outHeight) / (s * 2) >= maxSide) s *= 2;
        o = new BitmapFactory.Options();
        o.inSampleSize = s;
        Bitmap bm;
        try (InputStream in = ctx.getContentResolver().openInputStream(uri)) { bm = BitmapFactory.decodeStream(in, null, o); }
        if (bm == null) throw new IllegalStateException("can't decode " + uri);
        int or;
        try (InputStream in = ctx.getContentResolver().openInputStream(uri)) {
            or = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (Throwable e) {
            or = ExifInterface.ORIENTATION_NORMAL;
        }
        Matrix m = new Matrix();
        switch (or) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: m.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_180: m.postRotate(180); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: m.postScale(1, -1); break;
            case ExifInterface.ORIENTATION_TRANSPOSE: m.postRotate(90); m.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_90: m.postRotate(90); break;
            case ExifInterface.ORIENTATION_TRANSVERSE: m.postRotate(-90); m.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_270: m.postRotate(270); break;
            default: return bm;
        }
        Bitmap r = Bitmap.createBitmap(bm, 0, 0, bm.getWidth(), bm.getHeight(), m, true);
        if (r != bm) bm.recycle();
        return r;
    }
}

