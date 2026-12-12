package com.homehub.wall;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * The wall screen, full screen: HomeHub's /kiosk page in a WebView that keeps
 * the screen on, hides the system bars, lets the page use the microphone (wake
 * name and Talk) and play sound without a tap. Only HomeHub's own address is
 * shown; any other link is ignored. Hold volume-down for 2 seconds to open the
 * Sonos relay screen.
 */
public class MainActivity extends Activity {
    private static final int MIC_REQUEST = 1;
    private WebView web;
    private PermissionRequest waitingForMic;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        // A shared wall tablet: Android shouldn't offer to save (or later fill in) a parent's HomeHub
        // password when they sign in once to pair the screen.
        web.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Stay on HomeHub; everything else is ignored (no browser to escape to from the wall).
                return !isHomeHub(request.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> answerPermission(request));
            }
        });
        setContentView(web);
        Immersive.setUp(this);
        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            web.loadUrl("https://" + BuildConfig.HOMEHUB_HOST + "/kiosk?app=wall");
        }

        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS}, MIC_REQUEST);
        }
        if (RelayService.token(this) == null && !getSharedPreferences(RelayService.PREFS, MODE_PRIVATE).getBoolean("skipped", false)) {
            startActivity(new Intent(this, PairActivity.class));
        }
        RelayService.start(this);
    }

    private boolean isHomeHub(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && BuildConfig.HOMEHUB_HOST.equals(uri.getHost());
    }

    /** Only HomeHub's page, and only the microphone. */
    private void answerPermission(PermissionRequest request) {
        boolean audioOnly = request.getResources().length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(request.getResources()[0]);
        if (!audioOnly || !isHomeHub(request.getOrigin())) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            waitingForMic = request;
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MIC_REQUEST);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (waitingForMic == null) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            waitingForMic.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            waitingForMic.deny();
        }
        waitingForMic = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        Immersive.hide(this);
        web.onResume();
        RelayService.start(this);
        handler.removeCallbacks(updateCheck);
        handler.post(updateCheck);
    }

    /** About once a day (the wall screen rarely leaves the front, so this runs on a timer, not just on resume). */
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable updateCheck = new Runnable() {
        @Override
        public void run() {
            Updates.checkSoon(MainActivity.this);
            handler.postDelayed(this, 60L * 60 * 1000);
        }
    };

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) Immersive.hide(this);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            event.startTracking();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyLongPress(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            startActivity(new Intent(this, PairActivity.class));
            return true;
        }
        return super.onKeyLongPress(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && !event.isCanceled() && (event.getFlags() & KeyEvent.FLAG_CANCELED_LONG_PRESS) == 0) {
            // A short press still turns the tablet's own volume down.
            android.media.AudioManager audio = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
            audio.adjustStreamVolume(android.media.AudioManager.STREAM_MUSIC, android.media.AudioManager.ADJUST_LOWER, android.media.AudioManager.FLAG_SHOW_UI);
            return true;
        }
        return super.onKeyUp(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        // A wall screen has nowhere to go back to; the page handles its own navigation.
        if (web.canGoBack()) web.goBack();
    }
}
