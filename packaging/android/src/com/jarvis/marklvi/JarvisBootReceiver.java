package com.jarvis.marklvi;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class JarvisBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (JarvisPrefs.isBackgroundEnabled(context)) {
            JarvisForegroundService.startCore(context);
        }
    }
}
