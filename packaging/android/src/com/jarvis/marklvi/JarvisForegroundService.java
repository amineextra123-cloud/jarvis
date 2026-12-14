package com.jarvis.marklvi;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;

public class JarvisForegroundService extends Service {
    public static final String CHANNEL_ID = "jarvis_background_core";
    public static final int NOTIFICATION_ID = 1056;
    public static final String ACTION_START = "com.jarvis.marklvi.action.START_BG";
    public static final String ACTION_STOP = "com.jarvis.marklvi.action.STOP_BG";

    private static volatile boolean running = false;
    private PowerManager.WakeLock wakeLock;

    public static boolean isRunning() {
        return running;
    }

    public static void startCore(Context ctx) {
        Intent intent = new Intent(ctx, JarvisForegroundService.class);
        intent.setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                Method m = Context.class.getMethod("startForegroundService", Intent.class);
                m.invoke(ctx, intent);
                return;
            } catch (Throwable ignored) {
            }
        }
        ctx.startService(intent);
    }

    public static void stopCore(Context ctx) {
        Intent intent = new Intent(ctx, JarvisForegroundService.class);
        intent.setAction(ACTION_STOP);
        ctx.stopService(intent);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureNotificationChannel();
        acquireWakeLock();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            JarvisPrefs.setBackgroundEnabled(this, false);
            running = false;
            releaseWakeLock();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        JarvisPrefs.setBackgroundEnabled(this, true);
        Notification notification = buildNotification();
        startForegroundCompat(notification);
        running = true;
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        releaseWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void acquireWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JarvisMarkLvi::BackgroundCore");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            Class<?> chClass = Class.forName("android.app.NotificationChannel");
            Constructor<?> ctor = chClass.getConstructor(String.class, CharSequence.class, int.class);
            // IMPORTANCE_LOW = 2 (persistent silent status notification)
            Object channel = ctor.newInstance(CHANNEL_ID, "JARVIS Background Core", 2);
            chClass.getMethod("setDescription", String.class)
                    .invoke(channel, "Keeps JARVIS voice, notifications, and floating orb active in background.");
            NotificationManager.class.getMethod("createNotificationChannel", chClass).invoke(nm, channel);
        } catch (Throwable ignored) {
        }
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? 0x04000000 : 0);
        PendingIntent contentPi = PendingIntent.getActivity(this, 10, openIntent, pendingFlags);

        Intent stopIntent = new Intent(this, JarvisForegroundService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 11, stopIntent, pendingFlags);

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                Constructor<Notification.Builder> ctor =
                        Notification.Builder.class.getConstructor(Context.class, String.class);
                builder = ctor.newInstance(this, CHANNEL_ID);
            } catch (Throwable ignored) {
                builder = new Notification.Builder(this);
            }
        } else {
            builder = new Notification.Builder(this);
        }

        builder.setContentTitle("J.A.R.V.I.S MARK LVI Active")
                .setContentText("Background voice core, notification bridge & system access online")
                .setSmallIcon(R.drawable.ic_launcher)
                .setContentIntent(contentPi)
                .setOngoing(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Core", stopPi);

        return builder.build();
    }

    private void startForegroundCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                // DATA_SYNC(1) | MEDIA_PLAYBACK(2) | CONNECTED_DEVICE(16) | MICROPHONE(128)
                int fgTypes = 1 | 2 | 16 | 128;
                Method m = Service.class.getMethod("startForeground", int.class, Notification.class, int.class);
                m.invoke(this, NOTIFICATION_ID, notification, fgTypes);
                return;
            } catch (Throwable ignored) {
            }
        }
        startForeground(NOTIFICATION_ID, notification);
    }
}
