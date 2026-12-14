package com.jarvis.marklvi;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.File;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity implements JarvisNotificationListenerService.NotificationEventSink {
    private static final int REQ_RUNTIME_PERMS = 4056;
    private static final int REQ_FILE_CHOOSER = 4057;
    private static final String SHELL_ASSET_URL = "file:///android_asset/jarvis_mobile_shell.html";

    private WebView webView;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private ValueCallback<Uri[]> pendingFileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        tts = new TextToSpeech(getApplicationContext(), new TextToSpeech.OnInitListener() {
            @Override
            public void onInit(int status) {
                ttsReady = (status == TextToSpeech.SUCCESS);
                if (ttsReady) {
                    try {
                        tts.setLanguage(Locale.UK);
                    } catch (Throwable ignored) {
                    }
                }
            }
        });

        JarvisNotificationListenerService.setEventSink(this);
        if (JarvisPrefs.isBackgroundEnabled(this)) {
            JarvisForegroundService.startCore(this);
        }

        webView = new WebView(this);
        configureWebView(webView);
        setContentView(webView);

        String savedUrl = JarvisPrefs.getServerUrl(this);
        if (!savedUrl.isEmpty() && (savedUrl.startsWith("http://") || savedUrl.startsWith("https://"))) {
            webView.loadUrl(savedUrl);
        } else {
            webView.loadUrl(SHELL_ASSET_URL);
        }
    }

    private void configureWebView(WebView wv) {
        WebSettings settings = wv.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        if (Build.VERSION.SDK_INT >= 21) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }

        wv.addJavascriptInterface(new JarvisBridge(), "JarvisAndroid");

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false;
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (failingUrl != null && !failingUrl.startsWith("file:///android_asset/")) {
                    view.loadUrl(SHELL_ASSET_URL);
                }
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            request.grant(request.getResources());
                        } catch (Throwable ignored) {
                        }
                    }
                });
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, true, false);
            }

            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                }
                pendingFileCallback = filePathCallback;
                try {
                    Intent chooser = fileChooserParams.createIntent();
                    startActivityForResult(chooser, REQ_FILE_CHOOSER);
                    return true;
                } catch (Throwable e) {
                    pendingFileCallback = null;
                    return false;
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (pendingFileCallback != null) {
                Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                pendingFileCallback.onReceiveValue(results);
                pendingFileCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onDestroy() {
        JarvisNotificationListenerService.setEventSink(null);
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Throwable ignored) {
            }
        }
        super.onDestroy();
    }

    @Override
    public void onPhoneNotification(final String pkg, final String title, final String text, final long timestamp) {
        if (webView == null) return;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("package", pkg);
                    obj.put("title", title);
                    obj.put("text", text);
                    obj.put("timestamp", timestamp);
                    String js = "if (window.__jarvisOnPhoneNotification) { window.__jarvisOnPhoneNotification("
                            + obj.toString() + "); }";
                    webView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private boolean hasPerm(String perm) {
        if (Build.VERSION.SDK_INT < 23) return true;
        return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasAllFilesAccess() {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                Method m = Environment.class.getMethod("isExternalStorageManager");
                Object res = m.invoke(null);
                return Boolean.TRUE.equals(res);
            } catch (Throwable ignored) {
            }
        }
        return hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE);
    }

    private boolean hasNotificationListener() {
        try {
            String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
            if (flat == null) return false;
            String self = new ComponentName(this, JarvisNotificationListenerService.class).flattenToString();
            return flat.contains(self) || flat.contains(getPackageName());
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean isBatteryUnrestricted() {
        if (Build.VERSION.SDK_INT < 23) return true;
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        } catch (Throwable ignored) {
            return false;
        }
    }

    private final class JarvisBridge {
        @JavascriptInterface
        public String getServerUrl() {
            return JarvisPrefs.getServerUrl(MainActivity.this);
        }

        @JavascriptInterface
        public void setServerUrl(String url) {
            JarvisPrefs.setServerUrl(MainActivity.this, url);
        }

        @JavascriptInterface
        public void openMobileShell() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) webView.loadUrl(SHELL_ASSET_URL);
                }
            });
        }

        @JavascriptInterface
        public String getPermissionsStatus() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("microphone", hasPerm(Manifest.permission.RECORD_AUDIO));
                obj.put("camera", hasPerm(Manifest.permission.CAMERA));
                obj.put("notifications", Build.VERSION.SDK_INT < 33 || hasPerm("android.permission.POST_NOTIFICATIONS"));
                obj.put("notificationListener", hasNotificationListener());
                obj.put("allFilesAccess", hasAllFilesAccess());
                obj.put("overlayOrb", Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(MainActivity.this));
                obj.put("batteryUnrestricted", isBatteryUnrestricted());
                obj.put("foregroundServiceRunning", JarvisForegroundService.isRunning());
                obj.put("floatingOrbActive", JarvisFloatingOrbService.isOverlayActive());
                obj.put("location", hasPerm(Manifest.permission.ACCESS_FINE_LOCATION));
                obj.put("contacts", hasPerm(Manifest.permission.READ_CONTACTS));
            } catch (Throwable ignored) {
            }
            return obj.toString();
        }

        @JavascriptInterface
        public void requestFullPermissions() {
            if (Build.VERSION.SDK_INT < 23) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    List<String> req = new ArrayList<>();
                    req.add(Manifest.permission.RECORD_AUDIO);
                    req.add(Manifest.permission.CAMERA);
                    req.add(Manifest.permission.ACCESS_FINE_LOCATION);
                    req.add(Manifest.permission.READ_CONTACTS);
                    req.add(Manifest.permission.CALL_PHONE);
                    if (Build.VERSION.SDK_INT >= 33) {
                        req.add("android.permission.POST_NOTIFICATIONS");
                        req.add("android.permission.READ_MEDIA_IMAGES");
                        req.add("android.permission.READ_MEDIA_VIDEO");
                        req.add("android.permission.READ_MEDIA_AUDIO");
                    } else {
                        req.add(Manifest.permission.READ_EXTERNAL_STORAGE);
                        req.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
                    }
                    if (Build.VERSION.SDK_INT >= 31) {
                        req.add("android.permission.BLUETOOTH_CONNECT");
                    }
                    requestPermissions(req.toArray(new String[0]), REQ_RUNTIME_PERMS);
                }
            });
        }

        @JavascriptInterface
        public void openNotificationListenerAccess() {
            startActivity(new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }

        @JavascriptInterface
        public void openAllFilesAccess() {
            if (Build.VERSION.SDK_INT >= 30) {
                try {
                    Intent i = new Intent("android.settings.MANAGE_APP_ALL_FILES_ACCESS_PERMISSION");
                    i.setData(Uri.parse("package:" + getPackageName()));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                    return;
                } catch (Throwable ignored) {
                }
            }
            requestFullPermissions();
        }

        @JavascriptInterface
        public void openOverlayAccess() {
            if (Build.VERSION.SDK_INT >= 23) {
                Intent i = new Intent(
                        "android.settings.action.MANAGE_OVERLAY_PERMISSION",
                        Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            }
        }

        @JavascriptInterface
        public void openBatteryExemption() {
            if (Build.VERSION.SDK_INT >= 23) {
                try {
                    Intent i = new Intent("android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS");
                    i.setData(Uri.parse("package:" + getPackageName()));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Throwable e) {
                    startActivity(new Intent("android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS")
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                }
            }
        }

        @JavascriptInterface
        public void startBackgroundCore() {
            JarvisForegroundService.startCore(MainActivity.this);
        }

        @JavascriptInterface
        public void stopBackgroundCore() {
            JarvisForegroundService.stopCore(MainActivity.this);
        }

        @JavascriptInterface
        public boolean toggleFloatingOrb(boolean show) {
            if (show) {
                return JarvisFloatingOrbService.showOrb(MainActivity.this);
            }
            JarvisFloatingOrbService.hideOrb(MainActivity.this);
            return true;
        }

        @JavascriptInterface
        public String getPhoneNotificationsJson() {
            return JarvisPrefs.getNotificationsJson(MainActivity.this);
        }

        @JavascriptInterface
        public String listSharedFiles(String subpath) {
            JSONArray arr = new JSONArray();
            try {
                File root = Environment.getExternalStorageDirectory();
                File target = (subpath == null || subpath.trim().isEmpty())
                        ? root
                        : new File(root, subpath.trim());
                if (target.exists() && target.isDirectory()) {
                    File[] files = target.listFiles();
                    if (files != null) {
                        for (int i = 0; i < files.length && arr.length() < 40; i++) {
                            JSONObject item = new JSONObject();
                            item.put("name", files[i].getName());
                            item.put("dir", files[i].isDirectory());
                            item.put("size", files[i].length());
                            arr.put(item);
                        }
                    }
                }
            } catch (Throwable ignored) {
            }
            return arr.toString();
        }

        @JavascriptInterface
        public boolean speak(String text, float rate, float pitch, String lang) {
            if (!ttsReady || tts == null || text == null || text.trim().isEmpty()) {
                return false;
            }
            try {
                Locale loc = "fr".equals(lang) ? Locale.FRENCH : "es".equals(lang) ? new Locale("es") : Locale.UK;
                tts.setLanguage(loc);
                tts.setSpeechRate(Math.max(0.6f, Math.min(1.6f, rate)));
                tts.setPitch(Math.max(0.6f, Math.min(1.5f, pitch)));
                if (Build.VERSION.SDK_INT >= 21) {
                    tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "jarvis_" + System.currentTimeMillis());
                } else {
                    tts.speak(text, TextToSpeech.QUEUE_FLUSH, null);
                }
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void stopSpeech() {
            try {
                if (tts != null) tts.stop();
            } catch (Throwable ignored) {
            }
        }
    }
}
