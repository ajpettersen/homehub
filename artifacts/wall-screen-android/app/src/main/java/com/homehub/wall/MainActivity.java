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
 * shown; any other link is ignored. Short presses of the volume buttons do
 * nothing here. The status screen (Sonos relay, updates,
 * tablet sound, restart) opens by holding volume-down for 2 seconds, or, with no
 * buttons in reach (the tablet is framed), by holding the top-right corner of
 * the screen still for 5 seconds; that asks for the exit PIN when one is set.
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

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                // The page's renderer crashed or Android ended it for memory. Unhandled, that closes the whole
                // app; instead the wall screen is built again in place (now, or as soon as it's back in front).
                // In place, not a new process, so a pinned screen stays pinned.
                webGone = true;
                ((android.view.ViewGroup) view.getParent()).removeView(view);
                view.destroy();
                if (resumed) recreate();
                else restartWhenBack = true;
                return true;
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
        // No power button in reach: show over the lock screen and turn the screen on when the wall screen opens.
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        ScreenKeeper.start(this);
        cornerPx = 64 * getResources().getDisplayMetrics().density;
        slopPx = 24 * getResources().getDisplayMetrics().density;
        if (savedInstanceState != null && savedInstanceState.containsKey("web")) {
            web.restoreState(savedInstanceState.getBundle("web"));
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
        resumed = true;
        if (restartWhenBack) {
            restartWhenBack = false;
            recreate();
            return;
        }
        Immersive.hide(this);
        handler.removeCallbacks(nightTick);
        handler.post(nightTick);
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
        resumed = false;
        handler.removeCallbacks(nightTick);
        stopCornerHold();
        if (!webGone) web.onPause();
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
        if (webGone) return; // A crashed page has nothing worth keeping: the wall screen loads fresh.
        Bundle state = new Bundle();
        web.saveState(state);
        outState.putBundle("web", state);
    }

    // --- No buttons: the corner hold, and the screen dimmed (never off) at night ---

    private boolean resumed;
    private boolean restartWhenBack;
    private boolean webGone;
    private boolean askingPin;
    private float cornerPx;
    private float slopPx;
    private float downX;
    private float downY;
    private boolean cornerHeld;
    private boolean swallowing;
    private long lastTouch;

    /** The same hours as the page's night clock (Kiosk.tsx): 10 pm to 6 am. */
    static boolean isNight(int hour) {
        return hour >= 22 || hour < 6;
    }

    private static final long NIGHT_PEEK_MS = 2 * 60_000;
    private static final float NIGHT_BRIGHTNESS = 0.12f;

    /** At night the backlight goes down (not off) until someone touches the screen, for 2 minutes. */
    private final Runnable nightTick = new Runnable() {
        @Override
        public void run() {
            int hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY);
            boolean dim = isNight(hour) && System.currentTimeMillis() - lastTouch > NIGHT_PEEK_MS;
            setBrightness(dim ? NIGHT_BRIGHTNESS : android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE);
            handler.postDelayed(this, 30_000);
        }
    };

    private void setBrightness(float value) {
        android.view.WindowManager.LayoutParams attributes = getWindow().getAttributes();
        if (attributes.screenBrightness == value) return;
        attributes.screenBrightness = value;
        getWindow().setAttributes(attributes);
    }

    /** After 0.6 s in the corner, the page stops seeing this touch (no long-press, no selection). */
    private final Runnable cornerQuiet = () -> {
        if (!cornerHeld) return;
        swallowing = true;
        long now = android.os.SystemClock.uptimeMillis();
        android.view.MotionEvent cancel = android.view.MotionEvent.obtain(now, now, android.view.MotionEvent.ACTION_CANCEL, downX, downY, 0);
        super.dispatchTouchEvent(cancel);
        cancel.recycle();
    };

    private final Runnable cornerDone = () -> {
        if (!cornerHeld) return;
        cornerHeld = false;
        openStatusScreen();
    };

    private void stopCornerHold() {
        cornerHeld = false;
        handler.removeCallbacks(cornerQuiet);
        handler.removeCallbacks(cornerDone);
    }

    @Override
    public boolean dispatchTouchEvent(android.view.MotionEvent event) {
        switch (event.getActionMasked()) {
            case android.view.MotionEvent.ACTION_DOWN:
                lastTouch = System.currentTimeMillis();
                if (getWindow().getAttributes().screenBrightness == NIGHT_BRIGHTNESS) setBrightness(android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE);
                swallowing = false;
                int width = getWindow().getDecorView().getWidth();
                if (event.getX() > width - cornerPx && event.getY() < cornerPx) {
                    cornerHeld = true;
                    downX = event.getX();
                    downY = event.getY();
                    handler.postDelayed(cornerQuiet, 600);
                    handler.postDelayed(cornerDone, 5_000);
                }
                break;
            case android.view.MotionEvent.ACTION_POINTER_DOWN:
                stopCornerHold();
                break;
            case android.view.MotionEvent.ACTION_MOVE:
                if (cornerHeld && Math.hypot(event.getX() - downX, event.getY() - downY) > slopPx) stopCornerHold();
                break;
            case android.view.MotionEvent.ACTION_UP:
            case android.view.MotionEvent.ACTION_CANCEL:
                stopCornerHold();
                if (swallowing) {
                    swallowing = false;
                    return true;
                }
                break;
            default:
                break;
        }
        if (swallowing) return true;
        return super.dispatchTouchEvent(event);
    }

    /** Like holding volume-down, but asks for the exit PIN first when one is set. */
    private void openStatusScreen() {
        if (askingPin) return; // One question at a time, however often the corner is held.
        askingPin = true;
        ExitPin.ask(this, "Opening the status screen needs the wall screen's exit PIN.", "Open", true,
                () -> {
                    askingPin = false;
                    startActivity(new Intent(this, PairActivity.class));
                },
                problem -> {
                    askingPin = false;
                    if (!problem.isEmpty()) android.widget.Toast.makeText(this, problem, android.widget.Toast.LENGTH_LONG).show();
                });
    }

    /**
     * The tablet's buttons are off while the wall screen is in front (it hangs in a frame; the
     * tablet's sound is on the status screen instead). Short presses of volume up, down or mute do
     * nothing: no change, no volume panel. Holding volume-down for 2 seconds still opens the status
     * screen, as a hidden backup to the corner hold.
     */
    static boolean isVolumeKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE;
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            event.startTracking();
            return true;
        }
        if (isVolumeKey(keyCode)) return true;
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
        if (isVolumeKey(keyCode)) return true;
        return super.onKeyUp(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        // A wall screen has nowhere to go back to; the page handles its own navigation.
        if (web.canGoBack()) web.goBack();
    }
}
