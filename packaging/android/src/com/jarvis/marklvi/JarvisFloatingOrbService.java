package com.jarvis.marklvi;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;

public class JarvisFloatingOrbService extends Service {
    private static volatile boolean overlayActive = false;
    private WindowManager windowManager;
    private View orbView;
    private WindowManager.LayoutParams layoutParams;

    public static boolean isOverlayActive() {
        return overlayActive;
    }

    public static boolean showOrb(Context ctx) {
        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(ctx)) {
            return false;
        }
        ctx.startService(new Intent(ctx, JarvisFloatingOrbService.class));
        return true;
    }

    public static void hideOrb(Context ctx) {
        ctx.stopService(new Intent(ctx, JarvisFloatingOrbService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) {
            stopSelf();
            return;
        }
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (windowManager == null) {
            stopSelf();
            return;
        }

        int sizePx = (int) TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 52, getResources().getDisplayMetrics());

        TextView orb = new TextView(this);
        orb.setText("J");
        orb.setTextColor(Color.WHITE);
        orb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        orb.setGravity(Gravity.CENTER);

        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.argb(235, 10, 10, 14));
        circle.setStroke(3, Color.WHITE);
        orb.setBackground(circle);
        orb.setElevation(12f);

        int overlayType = Build.VERSION.SDK_INT >= 26
                ? 2038 // WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;

        layoutParams = new WindowManager.LayoutParams(
                sizePx,
                sizePx,
                overlayType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT);
        layoutParams.gravity = Gravity.TOP | Gravity.START;
        layoutParams.x = 24;
        layoutParams.y = 260;

        orb.setOnTouchListener(new View.OnTouchListener() {
            private int startX, startY;
            private float touchX, touchY;
            private boolean moved;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                switch (event.getAction()) {
                    case MotionEvent.ACTION_DOWN:
                        startX = layoutParams.x;
                        startY = layoutParams.y;
                        touchX = event.getRawX();
                        touchY = event.getRawY();
                        moved = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(event.getRawX() - touchX);
                        int dy = Math.round(event.getRawY() - touchY);
                        if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
                            moved = true;
                        }
                        layoutParams.x = startX + dx;
                        layoutParams.y = startY + dy;
                        try {
                            windowManager.updateViewLayout(orbView, layoutParams);
                        } catch (Throwable ignored) {
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (!moved) {
                            Intent launch = new Intent(JarvisFloatingOrbService.this, MainActivity.class);
                            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                            startActivity(launch);
                        }
                        return true;
                }
                return false;
            }
        });

        orbView = orb;
        windowManager.addView(orbView, layoutParams);
        overlayActive = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        overlayActive = false;
        if (windowManager != null && orbView != null) {
            try {
                windowManager.removeView(orbView);
            } catch (Throwable ignored) {
            }
        }
        orbView = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
