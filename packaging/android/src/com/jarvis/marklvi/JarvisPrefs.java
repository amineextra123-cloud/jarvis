package com.jarvis.marklvi;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

public final class JarvisPrefs {
    private static final String PREFS_NAME = "jarvis_mark_lvi_prefs";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_BG_ENABLED = "background_enabled";
    private static final String KEY_NOTIFICATIONS = "recent_notifications";
    private static final int MAX_NOTIFICATIONS = 30;

    private JarvisPrefs() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static String getServerUrl(Context ctx) {
        return prefs(ctx).getString(KEY_SERVER_URL, "");
    }

    public static void setServerUrl(Context ctx, String url) {
        String clean = url == null ? "" : url.trim();
        prefs(ctx).edit().putString(KEY_SERVER_URL, clean).apply();
    }

    public static boolean isBackgroundEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_BG_ENABLED, true);
    }

    public static void setBackgroundEnabled(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(KEY_BG_ENABLED, enabled).apply();
    }

    public static synchronized void appendNotification(
            Context ctx, String pkg, String title, String text, long timestampMs) {
        try {
            String raw = prefs(ctx).getString(KEY_NOTIFICATIONS, "[]");
            JSONArray arr = new JSONArray(raw);
            JSONArray next = new JSONArray();

            JSONObject entry = new JSONObject();
            entry.put("package", pkg == null ? "" : pkg);
            entry.put("title", title == null ? "" : title);
            entry.put("text", text == null ? "" : text);
            entry.put("timestamp", timestampMs);
            next.put(entry);

            for (int i = 0; i < arr.length() && next.length() < MAX_NOTIFICATIONS; i++) {
                next.put(arr.get(i));
            }
            prefs(ctx).edit().putString(KEY_NOTIFICATIONS, next.toString()).apply();
        } catch (Throwable ignored) {
        }
    }

    public static synchronized String getNotificationsJson(Context ctx) {
        return prefs(ctx).getString(KEY_NOTIFICATIONS, "[]");
    }
}
