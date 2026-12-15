package app.orion.editor;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

/**
 * Keeps a native export going when Leo is in the background (phase 3 of the native plan): a foreground service with
 * a progress notification while it runs, and a "ready" / "failed" notification at the end when Leo isn't on screen.
 * The export itself still runs in NativeExportPlugin; this only keeps the process alive and tells the user. Texts
 * come from the page, already translated (`notify` in the export call).
 */
public class ExportService extends Service {
    private static final String TAG = "LeoNative";
    private static final String CHANNEL = "leo-export";
    private static final int ID = 4242, END_ID = 4243;
    private static String title = "Exportando tu vídeo", done = "Tu vídeo está listo", doneText = "", failed = "No se pudo exportar el vídeo", channel = "Exportaciones";
    private static int shownPct = -1;
    private static boolean running = false;

    /** Starts the service (called while Leo is on screen, when an export starts). */
    static void start(Context c, JSONObject texts) {
        if (texts != null) {
            title = texts.optString("title", title);
            done = texts.optString("done", done);
            doneText = texts.optString("doneText", doneText);
            failed = texts.optString("failed", failed);
            channel = texts.optString("channel", channel);
        }
        shownPct = -1;
        running = true;
        try {
            ContextCompat.startForegroundService(c, new Intent(c, ExportService.class));
        } catch (Throwable e) {
            // (Android refuses it in some states: the export still runs while Leo is open)
            Log.w(TAG, "export service not started", e);
        }
    }

    /** The export's progress (0–1): the notification's bar, updated on whole percents only. */
    static void progress(Context c, double p) {
        int pct = (int) Math.floor(Math.max(0, Math.min(1, p)) * 100);
        if (!running || pct == shownPct) return;
        shownPct = pct;
        nm(c).notify(ID, building(c, pct));
    }

    /** The export ended: ok = true saved, false failed, null cancelled (no notification). */
    static void end(Context c, Boolean ok) {
        if (!running) return;
        running = false;
        c.stopService(new Intent(c, ExportService.class));
        nm(c).cancel(ID);
        if (ok == null || MainActivity.visible) return;
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_export)
            .setContentTitle(ok ? done : failed)
            .setContentIntent(openLeo(c))
            .setAutoCancel(true);
        if (ok && !doneText.isEmpty()) b.setContentText(doneText);
        nm(c).notify(END_ID, b.build());
    }

    private static NotificationManager nm(Context c) {
        NotificationManager m = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && m.getNotificationChannel(CHANNEL) == null)
            m.createNotificationChannel(new NotificationChannel(CHANNEL, channel, NotificationManager.IMPORTANCE_LOW));
        return m;
    }

    private static PendingIntent openLeo(Context c) {
        Intent i = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static Notification building(Context c, int pct) {
        nm(c);
        return new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_export)
            .setContentTitle(title)
            .setContentText(pct >= 0 ? pct + " %" : null)
            .setProgress(100, Math.max(0, pct), pct < 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setContentIntent(openLeo(c))
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = building(this, shownPct);
        try {
            if (Build.VERSION.SDK_INT >= 35) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING);
            else if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(ID, n);
        } catch (Throwable e) {
            Log.w(TAG, "export service: no foreground", e);
            stopSelf();
        }
        // the export already ended (a very short one) before the service got here
        if (!running) stopSelf();
        return START_NOT_STICKY;
    }

    /** Android's time limit for media processing (6 h a day) ran out: let the export go on while Leo is open. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        stopSelf();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

