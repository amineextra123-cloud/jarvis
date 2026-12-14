package com.jarvis.marklvi;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.lang.ref.WeakReference;

public class JarvisNotificationListenerService extends NotificationListenerService {
    private static volatile WeakReference<NotificationEventSink> activeSink = new WeakReference<>(null);

    public interface NotificationEventSink {
        void onPhoneNotification(String pkg, String title, String text, long timestamp);
    }

    public static void setEventSink(NotificationEventSink sink) {
        activeSink = new WeakReference<>(sink);
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        if (getPackageName().equals(pkg)) return;

        Notification notif = sbn.getNotification();
        if (notif == null || notif.extras == null) return;
        Bundle extras = notif.extras;

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_TEXT);
        if (textCs == null) {
            textCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        }

        String title = titleCs != null ? titleCs.toString() : "";
        String text = textCs != null ? textCs.toString() : "";
        if (title.isEmpty() && text.isEmpty()) return;

        long ts = sbn.getPostTime() > 0 ? sbn.getPostTime() : System.currentTimeMillis();
        JarvisPrefs.appendNotification(this, pkg, title, text, ts);

        NotificationEventSink sink = activeSink.get();
        if (sink != null) {
            sink.onPhoneNotification(pkg, title, text, ts);
        }
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        // Notification ring buffer keeps recent history available for JARVIS queries.
    }
}
