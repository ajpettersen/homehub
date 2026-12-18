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
 * A small amber banner warns when the battery runs hot (113 °F and over, or a parent's warning).
 * When a newer version of this app is published, an "Update to v9" button shows in the top-right
 * corner (UpdateButton); tapping it asks for the exit PIN and updates as the status screen does (UpdateFlow),
 * with every step and problem shown right there under the button.
 * The page has two ways to reach the app: Kids → Coloring's Print goes through ColoringPrinter, and the
 * battery reading and warning temperature go over a private message channel (offerChannel), as does Homie's
 * voice on the tablet itself (TabletVoice, app 12: Android's WebView can't speak by itself).
 */
public class MainActivity extends Activity {
    private static final int MIC_REQUEST = 1;
    private WebView web;
    private PermissionRequest waitingForMic;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        night.level = getSharedPreferences(NIGHT_PREFS, MODE_PRIVATE).getInt(KEY_NIGHT_LEVEL, NightDim.DEFAULT_LEVEL);
        // Android's own text-to-speech, spoken only for the page's private channel (onSpeechMessage).
        voice = new TabletVoice(this, handler, this::sendToPage);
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
        // Kids → Coloring's Print button: prints one of HomeHub's own coloring pages by its id (ColoringPrinter).
        web.addJavascriptInterface(new ColoringPrinter(this, web, BuildConfig.HOMEHUB_HOST), ColoringPrinter.JS_NAME);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Stay on HomeHub; everything else is ignored (no browser to escape to from the wall).
                return !isHomeHub(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // Each HomeHub page load gets a fresh private channel to the app (see offerChannel).
                if (!isHomeHub(Uri.parse(url))) return;
                // A new page: whatever the old one was saying stops with it.
                if (voice != null) voice.stop();
                offerChannel(view);
                // Again a little later: the page's listener may not exist yet when the load finishes (the
                // wall screen's code loads after the page itself), and then the first offer is lost.
                handler.removeCallbacks(offerAgain);
                reoffers = 0;
                handler.postDelayed(offerAgain, REOFFER_AFTER_MS[0]);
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
        // The wall screen, with the heat warning drawn on top of it (hidden unless the battery runs hot).
        android.widget.FrameLayout frame = new android.widget.FrameLayout(this);
        frame.addView(web, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        heatBanner = makeHeatBanner();
        frame.addView(heatBanner);
        updateCorner = makeUpdateCorner();
        frame.addView(updateCorner);
        heatBanner.addOnLayoutChangeListener((view, l, t, r, b, ol, ot, or, ob) -> placeHeatBanner());
        try {
            installedLine = UpdateButton.installedLine(BuildConfig.RELEASE, getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
        } catch (PackageManager.NameNotFoundException impossible) {
            installedLine = UpdateButton.installedLine(BuildConfig.RELEASE, "");
        }
        setContentView(frame);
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
        // Each time the screen comes back on (it rarely goes off; ScreenKeeper keeps it on), look for an update.
        registerReceiver(screenOn, new android.content.IntentFilter(Intent.ACTION_SCREEN_ON));
        Updates.prefs(this).registerOnSharedPreferenceChangeListener(updateSeen);
    }

    @Override
    protected void onDestroy() {
        if (voice != null) voice.shutdown();
        voice = null;
        unregisterReceiver(screenOn);
        Updates.prefs(this).unregisterOnSharedPreferenceChangeListener(updateSeen);
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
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
        // Android sends this whenever the battery's reading changes (and hands back the latest at once): no polling.
        onBattery(registerReceiver(batteryWatch, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED)));
        handler.removeCallbacks(nightTick);
        handler.post(nightTick);
        web.onResume();
        RelayService.start(this);
        resumeUpdate();
        showUpdateButton();
        // Opening (or coming back to) the wall screen checks for an update unless one was checked in the
        // last 10 minutes; then the timer checks about every 6 hours.
        Updates.checkSoon(this, true);
        handler.removeCallbacks(updateCheck);
        handler.postDelayed(updateCheck, 60L * 60 * 1000);
    }

    /** About every 6 hours (the wall screen rarely leaves the front, so this runs on a timer, not just on resume). */
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable updateCheck = new Runnable() {
        @Override
        public void run() {
            Updates.checkSoon(MainActivity.this);
            handler.postDelayed(this, 60L * 60 * 1000);
        }
    };

    private final android.content.BroadcastReceiver screenOn = new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(android.content.Context context, Intent intent) {
            Updates.checkSoon(MainActivity.this, true);
        }
    };

    // --- Updating, all in the top-right corner of the wall screen (never only on the status screen) ---

    /** The corner: the Update button, and under it a small card with what's happening and the installed version. */
    private android.widget.LinearLayout updateCorner;
    private android.widget.TextView updateButton;
    private android.widget.TextView updateInfo;
    private String installedLine = "";
    private UpdateButton.Phase updatePhase = UpdateButton.Phase.READY;
    private String updateProblem;
    private long permissionAskedAt;
    private long installingSince;
    private static final long PERMISSION_WAIT_MS = 10 * 60_000;
    private static final long INSTALLING_WAIT_MS = 3 * 60_000;

    /** A check finished, or Android's installer reported back (UpdateReceiver). Called on the main thread. */
    private final android.content.SharedPreferences.OnSharedPreferenceChangeListener updateSeen = (prefs, key) -> {
        if (Updates.KEY_MESSAGE.equals(key) && updatePhase == UpdateButton.Phase.INSTALLING) {
            String message = prefs.getString(Updates.KEY_MESSAGE, "");
            // "" is Android showing its approval screen; anything else is why it didn't install (cancelled, no room…).
            if (!message.isEmpty()) setUpdatePhase(UpdateButton.Phase.PROBLEM, message);
        }
        if (key == null || key.startsWith("update_")) showUpdateButton();
    };

    /** Each step of UpdateFlow, shown on the button and the card under it. */
    private final UpdateFlow.Listener wallUpdate = new UpdateFlow.Listener() {
        @Override
        public void checking() {
            setUpdatePhase(UpdateButton.Phase.CHECKING, null);
        }

        @Override
        public void downloading() {
            setUpdatePhase(UpdateButton.Phase.DOWNLOADING, null);
        }

        @Override
        public void installing() {
            startInstalling();
        }

        @Override
        public void handedToAndroid() {
            if (updatePhase != UpdateButton.Phase.INSTALLING) startInstalling();
        }

        @Override
        public void pinned() {
            setUpdatePhase(UpdateButton.Phase.PINNED, null);
        }

        @Override
        public void needsPermission() {
            permissionAskedAt = System.currentTimeMillis();
            setUpdatePhase(UpdateButton.Phase.PERMISSION, null);
        }

        @Override
        public void stopped(String message) {
            setUpdatePhase(message == null || message.isEmpty() ? UpdateButton.Phase.READY : UpdateButton.Phase.PROBLEM, message);
        }
    };

    private void startInstalling() {
        installingSince = System.currentTimeMillis();
        setUpdatePhase(UpdateButton.Phase.INSTALLING, null);
        handler.removeCallbacks(installingTimeout);
        handler.postDelayed(installingTimeout, INSTALLING_WAIT_MS);
    }

    /** Android's approval screen closed without a word back: the button is ready again. */
    private final Runnable installingTimeout = () -> {
        if (updatePhase == UpdateButton.Phase.INSTALLING) setUpdatePhase(UpdateButton.Phase.READY, null);
    };

    private void setUpdatePhase(UpdateButton.Phase phase, String problem) {
        updatePhase = phase;
        updateProblem = problem;
        showUpdateButton();
    }

    /** Back on the wall screen: carry on after Android's "Allow from this source", or forget a stale step. */
    private void resumeUpdate() {
        long now = System.currentTimeMillis();
        if (updatePhase == UpdateButton.Phase.PERMISSION) {
            if (now - permissionAskedAt > PERMISSION_WAIT_MS) {
                setUpdatePhase(UpdateButton.Phase.READY, null); // The PIN is asked again.
            } else if (getPackageManager().canRequestPackageInstalls()) {
                UpdateFlow.afterPin(this, wallUpdate); // The PIN was right a moment ago.
            }
        } else if (updatePhase == UpdateButton.Phase.INSTALLING && now - installingSince > INSTALLING_WAIT_MS) {
            setUpdatePhase(UpdateButton.Phase.READY, null);
        }
    }

    private void showUpdateButton() {
        if (updateCorner == null) return;
        UpdateButton.Panel panel = UpdateButton.panel(updatePhase, Updates.buttonLabel(this), updateProblem, UpdateFlow.pinned(this), installedLine);
        if (panel == null) {
            // Nothing newer (installed, or a check said so): the corner and any message go away.
            updatePhase = UpdateButton.Phase.READY;
            updateProblem = null;
            updateCorner.setVisibility(android.view.View.GONE);
            placeHeatBanner();
            return;
        }
        updateButton.setText(panel.button);
        updateButton.setEnabled(panel.enabled);
        updateButton.setAlpha(panel.enabled ? 1f : 0.85f);
        updateButton.setContentDescription(panel.button + ". Updates the wall screen app; asks for the exit PIN first.");
        android.text.SpannableStringBuilder info = new android.text.SpannableStringBuilder();
        if (panel.line != null) info.append(panel.line);
        if (!panel.version.isEmpty()) {
            if (info.length() > 0) info.append("\n");
            int from = info.length();
            info.append(panel.version);
            info.setSpan(new android.text.style.RelativeSizeSpan(0.85f), from, info.length(), 0);
            info.setSpan(new android.text.style.ForegroundColorSpan(android.graphics.Color.rgb(90, 96, 110)), from, info.length(), 0);
        }
        updateInfo.setText(info);
        updateInfo.setVisibility(info.length() > 0 ? android.view.View.VISIBLE : android.view.View.GONE);
        updateCorner.setVisibility(android.view.View.VISIBLE);
    }

    /** Tapped: start (or try again), or open Android's setting when that's what's missing. */
    private void tapUpdate() {
        switch (updatePhase) {
            case PERMISSION:
                UpdateFlow.openPermission(this);
                break;
            case READY:
            case PROBLEM:
            case PINNED:
                // Cleared first, so the same installer message twice in a row still reaches updateSeen.
                Updates.prefs(this).edit().putString(Updates.KEY_MESSAGE, "").apply();
                UpdateFlow.start(this, wallUpdate);
                break;
            default:
                break; // Under way: one at a time.
        }
    }

    /** While the heat banner and the corner both show (a hot tablet while an update waits), the banner goes under it. */
    /** Moves the Update corner (top and right in dp, already checked by UpdateButton.cornerSpot). */
    private void placeUpdateCorner(int topDp, int rightDp) {
        if (updateCorner == null) return;
        float density = getResources().getDisplayMetrics().density;
        android.widget.FrameLayout.LayoutParams params = (android.widget.FrameLayout.LayoutParams) updateCorner.getLayoutParams();
        int top = Math.round(topDp * density);
        int right = Math.round(rightDp * density);
        if (params.topMargin == top && params.rightMargin == right) return;
        params.topMargin = top;
        params.rightMargin = right;
        updateCorner.setLayoutParams(params);
    }

    private void placeHeatBanner() {
        if (heatBanner == null || updateCorner == null) return;
        float density = getResources().getDisplayMetrics().density;
        int usual = Math.round(12 * density);
        int gap = Math.round(8 * density);
        // Only when they'd overlap where the banner usually sits (the corner can be further down or to the side).
        boolean corner = updateCorner.getVisibility() == android.view.View.VISIBLE
                && heatBanner.getRight() > updateCorner.getLeft() - gap && heatBanner.getLeft() < updateCorner.getRight() + gap
                && usual + heatBanner.getHeight() > updateCorner.getTop() - gap && usual < updateCorner.getBottom() + gap;
        int top = corner ? updateCorner.getBottom() + gap : usual;
        android.widget.FrameLayout.LayoutParams banner = (android.widget.FrameLayout.LayoutParams) heatBanner.getLayoutParams();
        if (banner.topMargin != top) {
            banner.topMargin = top;
            heatBanner.setLayoutParams(banner);
        }
    }

    /**
     * Top right, just left of the corner that's held to open the status screen (so that still works): a plain
     * button, dark text on white with an amber edge so it reads on any background and at night's dimmest, and a
     * small white card under it. At most 340 dp wide, so it stays in the corner.
     */
    private android.widget.LinearLayout makeUpdateCorner() {
        float density = getResources().getDisplayMetrics().density;
        int ink = android.graphics.Color.rgb(20, 24, 33);
        android.widget.LinearLayout corner = new android.widget.LinearLayout(this);
        corner.setOrientation(android.widget.LinearLayout.VERTICAL);
        corner.setGravity(android.view.Gravity.END);

        android.widget.TextView button = new android.widget.TextView(this);
        button.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 18);
        button.setTypeface(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD);
        button.setTextColor(ink);
        button.setSingleLine(true);
        button.setGravity(android.view.Gravity.CENTER);
        button.setMinHeight(Math.round(48 * density));
        int padH = Math.round(20 * density);
        button.setPadding(padH, 0, padH, 0);
        button.setCompoundDrawablesRelativeWithIntrinsicBounds(android.R.drawable.stat_sys_download_done, 0, 0, 0);
        button.setCompoundDrawablePadding(Math.round(8 * density));
        button.setCompoundDrawableTintList(android.content.res.ColorStateList.valueOf(ink));
        android.graphics.drawable.GradientDrawable pill = new android.graphics.drawable.GradientDrawable();
        pill.setColor(android.graphics.Color.WHITE);
        pill.setCornerRadius(24 * density);
        pill.setStroke(Math.round(2 * density), android.graphics.Color.rgb(255, 184, 28));
        button.setBackground(pill);
        button.setElevation(8 * density);
        button.setClickable(true);
        button.setFocusable(true);
        button.setTag("update-button");
        button.setOnClickListener(view -> tapUpdate());
        corner.addView(button, new android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT));

        android.widget.TextView info = new android.widget.TextView(this);
        info.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 15);
        info.setTextColor(ink);
        info.setMaxWidth(Math.round(340 * density));
        info.setMaxLines(5);
        info.setEllipsize(android.text.TextUtils.TruncateAt.END);
        int pad = Math.round(12 * density);
        info.setPadding(pad, Math.round(8 * density), pad, Math.round(8 * density));
        android.graphics.drawable.GradientDrawable card = new android.graphics.drawable.GradientDrawable();
        card.setColor(android.graphics.Color.argb(242, 255, 255, 255));
        card.setCornerRadius(14 * density);
        info.setBackground(card);
        info.setElevation(6 * density);
        info.setTag("update-info");
        info.setVisibility(android.view.View.GONE);
        android.widget.LinearLayout.LayoutParams infoParams = new android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
        infoParams.topMargin = Math.round(6 * density);
        corner.addView(info, infoParams);

        updateButton = button;
        updateInfo = info;
        corner.setVisibility(android.view.View.GONE);
        corner.addOnLayoutChangeListener((view, l, t, r, b, ol, ot, or, ob) -> placeHeatBanner());
        android.widget.FrameLayout.LayoutParams params = new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.Gravity.TOP | android.view.Gravity.END);
        // Until the page says where (wallCornerSpot on the page, every 2 s), the top-right, left of the 64 dp
        // square at the very corner that's held for the status screen.
        params.topMargin = Math.round(UpdateButton.CORNER_DEFAULT[0] * density);
        params.rightMargin = Math.round(UpdateButton.CORNER_DEFAULT[1] * density);
        corner.setLayoutParams(params);
        return corner;
    }

    @Override
    protected void onPause() {
        resumed = false;
        try {
            unregisterReceiver(batteryWatch);
        } catch (IllegalArgumentException notRegistered) {
            // onResume returned early (restarting the page) before registering it.
        }
        handler.removeCallbacks(nightTick);
        // Re-offers of the page's channel stop while the wall screen isn't in front (onDestroy clears every callback).
        handler.removeCallbacks(offerAgain);
        stopCornerHold();
        // The wall screen left the front (the status screen, Android's settings): it stops talking.
        if (voice != null) voice.stop();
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

    // --- Battery heat: the tablet charges all day inside a frame ---

    private android.widget.TextView heatBanner;
    private boolean batteryHot;
    private final android.content.BroadcastReceiver batteryWatch = new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(android.content.Context context, Intent intent) {
            onBattery(intent);
        }
    };

    static final String HEAT_PREFS = "battery_heat";
    private static final String KEY_WARN_F = "warn_f";

    /** The warning temperature a parent picked in HomeHub (the page passes it on), else 113 °F. */
    static double warnF(android.content.Context context) {
        return BatteryHeat.warnOrDefault(context.getSharedPreferences(HEAT_PREFS, MODE_PRIVATE).getFloat(KEY_WARN_F, (float) BatteryHeat.HOT_F));
    }

    private static Intent stickyBattery(android.content.Context context) {
        return context.getApplicationContext().registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
    }

    private android.webkit.WebMessagePort channel;
    private TabletVoice voice;
    /** After each HomeHub load: offered at once, then again at 2, 10 and 30 s. The page keeps the newest. */
    private static final long[] REOFFER_AFTER_MS = {2_000, 10_000, 30_000};
    private int reoffers;
    private final Runnable offerAgain = new Runnable() {
        @Override
        public void run() {
            if (webGone || !isHomeHub(Uri.parse(String.valueOf(web.getUrl())))) return;
            offerChannel(web);
            reoffers++;
            if (reoffers < REOFFER_AFTER_MS.length) handler.postDelayed(this, REOFFER_AFTER_MS[reoffers] - REOFFER_AFTER_MS[reoffers - 1]);
        }
    };

    /**
     * What the wall screen page may ask the app. After each HomeHub page load the app hands the page one end
     * of a message channel, posted to the main frame only and only to HomeHub's own address (so an iframe
     * from anywhere else never gets it). On it the page can send "battery", answered with
     * "battery:{temperatureF, percent, charging}" and nothing else; the page sends that to HomeHub for
     * parents' heat alert and "how hot is the tablet?". It can also send "warn:N", the warning temperature
     * parents set (a whole 104–122 °F; anything else is ignored), and "tts:…" for Homie's voice on the tablet
     * (TabletSpeech has those messages; TabletVoice speaks).
     */
    private void offerChannel(WebView view) {
        if (channel != null) channel.close();
        android.webkit.WebMessagePort[] ends = view.createWebMessageChannel();
        channel = ends[0];
        channel.setWebMessageCallback(new android.webkit.WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(android.webkit.WebMessagePort port, android.webkit.WebMessage message) {
                onPageMessage(port, message.getData());
            }
        }, handler);
        view.postWebMessage(new android.webkit.WebMessage("homehub-wall", new android.webkit.WebMessagePort[] {ends[1]}),
                Uri.parse("https://" + BuildConfig.HOMEHUB_HOST));
        // Whether the tablet can speak, on the new channel (the page also asks with "tts:hello").
        if (voice != null) voice.hello();
    }

    /** A message for the page, on its current channel (speech events arrive after the channel they were asked on may be replaced). */
    private void sendToPage(String message) {
        if (channel == null) return;
        try {
            channel.postMessage(new android.webkit.WebMessage(message));
        } catch (IllegalStateException closed) {
            // The page went away; the next channel gets a fresh "ready".
        }
    }

    /**
     * Homie's voice on the tablet (TabletSpeech has the messages): only from this channel, and a line is said
     * only while the wall screen shows HomeHub itself.
     */
    private void onSpeechMessage(String data) {
        TabletSpeech.Command command = TabletSpeech.parse(data);
        if (command == null || voice == null) return;
        switch (command.kind) {
            case HELLO:
                voice.hello();
                break;
            case STOP:
                voice.stop();
                break;
            case SPEAK:
                if (webGone || !resumed || !isHomeHub(Uri.parse(String.valueOf(web.getUrl())))) {
                    sendToPage(TabletSpeech.error(command.id, "not_ready"));
                } else {
                    voice.speak(command);
                }
                break;
            default:
                break;
        }
    }

    private void onPageMessage(android.webkit.WebMessagePort port, String data) {
        if (data != null && data.startsWith(TabletSpeech.PREFIX)) {
            onSpeechMessage(data);
            return;
        }
        if (data == null || data.length() > 20) return;
        if (data.equals("battery")) {
            port.postMessage(new android.webkit.WebMessage("battery:" + batteryJson(this)));
        } else if (data.startsWith("warn:")) {
            int warnF;
            try {
                warnF = Integer.parseInt(data.substring(5));
            } catch (NumberFormatException notANumber) {
                return;
            }
            if (warnF < BatteryHeat.MIN_WARN_F || warnF > BatteryHeat.MAX_WARN_F || warnF(this) == warnF) return;
            getSharedPreferences(HEAT_PREFS, MODE_PRIVATE).edit().putFloat(KEY_WARN_F, warnF).apply();
            onBattery(stickyBattery(this));
        } else if (data.startsWith("night:")) {
            onNightMessage(data);
        } else if (data.startsWith("corner:")) {
            // Where the Update corner can sit without covering anything tappable on the page right now.
            int[] spot = UpdateButton.cornerSpot(data);
            if (spot != null) placeUpdateCorner(spot[0], spot[1]);
        }
    }

    /** The battery's temperature, charge and charging state for the page, or "" with no reading. */
    private static String batteryJson(android.content.Context context) {
        Intent battery = stickyBattery(context);
        if (battery == null) return "";
        int tenthsC = battery.getIntExtra(android.os.BatteryManager.EXTRA_TEMPERATURE, BatteryHeat.UNKNOWN);
        int level = battery.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1);
        int scale = battery.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, -1);
        int percent = level >= 0 && scale > 0 ? Math.round(level * 100f / scale) : -1;
        String charging = BatteryHeat.chargingCode(
                battery.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, android.os.BatteryManager.BATTERY_STATUS_UNKNOWN),
                battery.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0));
        return BatteryHeat.bridgeJson(tenthsC, percent, charging);
    }

    /**
     * Shows the warning at the warning temperature (113 °F unless a parent picked another) and over,
     * hides it again 2 °F under it (BatteryHeat).
     */
    private void onBattery(Intent intent) {
        if (intent == null || heatBanner == null) return;
        int tenthsC = intent.getIntExtra(android.os.BatteryManager.EXTRA_TEMPERATURE, BatteryHeat.UNKNOWN);
        batteryHot = BatteryHeat.hot(batteryHot, tenthsC, warnF(this));
        if (batteryHot && BatteryHeat.known(tenthsC)) heatBanner.setText(BatteryHeat.warning(tenthsC));
        heatBanner.setVisibility(batteryHot ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    /**
     * A small banner along the top middle, clear of the status-screen corner. Dark text on amber, bold, so it
     * still reads with the backlight dimmed at night. It takes no touches: taps under it reach the page.
     */
    private android.widget.TextView makeHeatBanner() {
        float density = getResources().getDisplayMetrics().density;
        android.widget.TextView banner = new android.widget.TextView(this);
        banner.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 18);
        banner.setTypeface(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD);
        banner.setTextColor(android.graphics.Color.rgb(28, 18, 0));
        banner.setSingleLine(true);
        banner.setEllipsize(android.text.TextUtils.TruncateAt.END);
        int padH = Math.round(18 * density);
        int padV = Math.round(8 * density);
        banner.setPadding(padH, padV, padH, padV);
        android.graphics.drawable.GradientDrawable shape = new android.graphics.drawable.GradientDrawable();
        shape.setColor(android.graphics.Color.rgb(255, 184, 28));
        shape.setCornerRadius(20 * density);
        banner.setBackground(shape);
        banner.setElevation(6 * density);
        banner.setClickable(false);
        banner.setFocusable(false);
        banner.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        banner.setVisibility(android.view.View.GONE);
        android.widget.FrameLayout.LayoutParams params = new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.Gravity.TOP | android.view.Gravity.CENTER_HORIZONTAL);
        params.topMargin = Math.round(12 * density);
        // Keep clear of both top corners (the right one opens the status screen).
        params.leftMargin = Math.round(96 * density);
        params.rightMargin = Math.round(96 * density);
        banner.setLayoutParams(params);
        return banner;
    }

    /** The status screen's battery line, read from Android's latest battery broadcast. */
    static String batteryLine(android.content.Context context) {
        Intent battery = stickyBattery(context);
        if (battery == null) return BatteryHeat.statusLine(BatteryHeat.UNKNOWN, -1, "");
        int tenthsC = battery.getIntExtra(android.os.BatteryManager.EXTRA_TEMPERATURE, BatteryHeat.UNKNOWN);
        int level = battery.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1);
        int scale = battery.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, -1);
        int percent = level >= 0 && scale > 0 ? Math.round(level * 100f / scale) : -1;
        int status = battery.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, android.os.BatteryManager.BATTERY_STATUS_UNKNOWN);
        int plugged = battery.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0);
        String source = plugged == android.os.BatteryManager.BATTERY_PLUGGED_AC ? "charger"
                : plugged == android.os.BatteryManager.BATTERY_PLUGGED_USB ? "USB"
                : plugged == android.os.BatteryManager.BATTERY_PLUGGED_WIRELESS ? "wireless" : "";
        String charging;
        switch (status) {
            case android.os.BatteryManager.BATTERY_STATUS_CHARGING:
                charging = "charging";
                break;
            case android.os.BatteryManager.BATTERY_STATUS_FULL:
                charging = "full";
                break;
            case android.os.BatteryManager.BATTERY_STATUS_NOT_CHARGING:
                // Plugged in but holding (many tablets stop at a set level to spare the battery).
                charging = "plugged in, not charging";
                break;
            case android.os.BatteryManager.BATTERY_STATUS_DISCHARGING:
                charging = plugged != 0 ? "plugged in, not charging" : "on battery";
                break;
            default:
                charging = "";
        }
        if (!source.isEmpty() && (status == android.os.BatteryManager.BATTERY_STATUS_CHARGING || status == android.os.BatteryManager.BATTERY_STATUS_FULL)) {
            charging += " (" + source + ")";
        }
        return BatteryHeat.statusLine(tenthsC, percent, charging, warnF(context));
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

    static final String NIGHT_PREFS = "night_dim";
    private static final String KEY_NIGHT_LEVEL = "level";

    /** What the page last said about the night clock, and the last touch (NightDim). */
    private final NightDim.State night = new NightDim.State();

    /**
     * The backlight goes down (never off) while the page shows its night clock, to the level set in Settings →
     * Wall screen → Dim at night; by the clock if the page goes quiet. Rechecked every 30 s and on every page
     * message and touch.
     */
    private final Runnable nightTick = new Runnable() {
        @Override
        public void run() {
            applyNight();
            handler.postDelayed(this, 30_000);
        }
    };

    private void applyNight() {
        int hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY);
        int level = NightDim.level(night, System.currentTimeMillis(), hour);
        setBrightness(level == NightDim.NONE ? android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE : level / 100f);
    }

    /** A page message about the night clock ("night:on:N" / "night:off:N", checked by NightDim.parse). */
    private void onNightMessage(String data) {
        NightDim.Said said = NightDim.parse(data);
        if (said == null) return;
        if (night.heard(said, System.currentTimeMillis())) {
            // Kept for when the page goes quiet (the clock fallback uses the household's level, or none).
            getSharedPreferences(NIGHT_PREFS, MODE_PRIVATE).edit().putInt(KEY_NIGHT_LEVEL, said.level).apply();
        }
        applyNight();
    }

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
                night.lastTouch = System.currentTimeMillis();
                // Bright at once; the page's own wake follows.
                if (getWindow().getAttributes().screenBrightness >= 0) setBrightness(android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE);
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
