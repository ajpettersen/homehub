package com.homehub.wall;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.IOException;
import java.text.DateFormat;
import java.util.Date;

/**
 * Pairs the Sonos relay: a parent makes a code in HomeHub (Settings → Music →
 * Sonos speakers → Sonos relay) and types it here once. The code is traded for this
 * tablet's relay token, kept in the app's private storage. Built in code, big
 * enough to use standing at the wall, and it fits a landscape tablet without
 * scrolling. Pairing again with a new code replaces the old token.
 */
public class PairActivity extends Activity {
    private TextView status;
    private EditText code;
    private Button pair;
    private TextView updateLine;
    private TextView batteryLine;
    private android.widget.SeekBar soundLevel;
    private Button update;
    private boolean updating;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override
        public void run() {
            showStatus();
            handler.postDelayed(this, 3000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.rgb(20, 28, 26));
        int pad = dp(16);
        root.setPadding(pad, pad, pad, pad);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(28), dp(22), dp(28), dp(22));
        GradientDrawable background = new GradientDrawable();
        background.setColor(Color.WHITE);
        background.setCornerRadius(dp(28));
        card.setBackground(background);
        root.addView(card, new LinearLayout.LayoutParams(Math.min(dp(680), getResources().getDisplayMetrics().widthPixels - 2 * pad), ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = text("Play music on your Sonos rooms", 28, true);
        card.addView(title);
        TextView help = text("In HomeHub on a phone or computer, open Settings → Music → Sonos speakers. Under \"Sonos relay\", tap \"Pair the wall screen app\". Type the code it shows:", 18, false);
        card.addView(help, spaced(12));

        code = new EditText(this);
        code.setTextSize(TypedValue.COMPLEX_UNIT_SP, 34);
        code.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        code.setLetterSpacing(0.15f);
        code.setHint("ABCD-2345");
        code.setGravity(Gravity.CENTER);
        code.setSingleLine(true);
        code.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        code.setFilters(new InputFilter[] {new InputFilter.LengthFilter(9), new InputFilter.AllCaps()});
        // Landscape keyboards otherwise cover the whole screen with their own text box.
        code.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_FULLSCREEN);
        // With the keyboard up on a landscape tablet there's room for the code, the status and the buttons:
        // the longer explanation steps aside while typing.
        code.setOnFocusChangeListener((view, focused) -> help.setVisibility(focused && isLandscape() ? android.view.View.GONE : android.view.View.VISIBLE));
        code.setOnEditorActionListener((view, action, event) -> {
            pair();
            return true;
        });
        card.addView(code, spaced(16));

        status = text("", 17, false);
        card.addView(status, spaced(8));

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.END);
        Button skip = button("Back to the wall screen", false);
        skip.setOnClickListener(view -> {
            ExitPin.forget();
            getSharedPreferences(RelayService.PREFS, MODE_PRIVATE).edit().putBoolean("skipped", true).apply();
            finish();
        });
        pair = button("Pair", true);
        pair.setOnClickListener(view -> pair());
        buttons.addView(skip);
        buttons.addView(pair);
        card.addView(buttons, spaced(18));

        // Updates: only here (hold volume-down), behind the wall screen's exit PIN when one is set.
        LinearLayout updates = new LinearLayout(this);
        updates.setOrientation(LinearLayout.HORIZONTAL);
        updates.setGravity(Gravity.CENTER_VERTICAL);
        updateLine = text("", 16, false);
        updates.addView(updateLine, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        update = button("Update", true);
        update.setOnClickListener(view -> startUpdate());
        updates.addView(update);
        card.addView(updates, spaced(14));

        // The tablet's own sound (chimes, timers, spoken answers: the page plays them as media). Never Spotify or Sonos.
        android.media.AudioManager audio = getSystemService(android.media.AudioManager.class);
        LinearLayout sound = new LinearLayout(this);
        sound.setOrientation(LinearLayout.HORIZONTAL);
        sound.setGravity(Gravity.CENTER_VERTICAL);
        sound.addView(text("Tablet sound", 16, false));
        android.widget.SeekBar level = new android.widget.SeekBar(this);
        level.setMax(audio.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC));
        level.setProgress(audio.getStreamVolume(android.media.AudioManager.STREAM_MUSIC));
        level.setMinimumHeight(dp(56));
        android.content.res.ColorStateList green = android.content.res.ColorStateList.valueOf(Color.rgb(46, 107, 94));
        level.setProgressTintList(green);
        level.setThumbTintList(green);
        level.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(Color.rgb(200, 210, 206)));
        level.setOnSeekBarChangeListener(new android.widget.SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(android.widget.SeekBar bar, int value, boolean fromUser) {
                if (fromUser) audio.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, value, 0);
            }

            @Override
            public void onStartTrackingTouch(android.widget.SeekBar bar) {}

            @Override
            public void onStopTrackingTouch(android.widget.SeekBar bar) {
                testSound();
            }
        });
        soundLevel = level;
        LinearLayout.LayoutParams levelParams = new LinearLayout.LayoutParams(0, dp(56), 1f);
        levelParams.setMarginStart(dp(12));
        sound.addView(level, levelParams);
        Button test = button("Test", false);
        test.setOnClickListener(view -> testSound());
        sound.addView(test);
        card.addView(sound, spaced(10));

        // The tablet charges all day inside a frame: how warm its battery is (refreshed with the rest, every 3 s).
        batteryLine = text("", 16, false);
        card.addView(batteryLine, spaced(10));

        // Without a power button: start the app over (the wall screen, the relay, everything).
        LinearLayout recovery = new LinearLayout(this);
        recovery.setOrientation(LinearLayout.HORIZONTAL);
        recovery.setGravity(Gravity.CENTER_VERTICAL);
        recovery.addView(text("Stuck or blank? Start the app over.", 16, false), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button restart = button("Restart app", false);
        restart.setOnClickListener(view -> {
            if (!RestartActivity.restart(this)) updateLine.setText("Unpin the screen first (hold Back and Recents together), then tap Restart app again.");
        });
        recovery.addView(restart);
        card.addView(recovery, spaced(10));
        // Never cut off: on an unusually short window the card can scroll instead of losing its buttons.
        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.rgb(20, 28, 26));
        scroll.addView(root, new android.widget.FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(scroll);
        Immersive.setUp(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        handler.post(refresh);
        Immersive.hide(this);
    }

    @Override
    protected void onStop() {
        // Left the status screen (back to the wall, or Android's own settings): the PIN is asked again next time.
        ExitPin.forget();
        super.onStop();
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(refresh);
        super.onPause();
    }

    /** A short chime at the level just chosen, on the same stream the wall screen's sounds use. */
    private void testSound() {
        try {
            android.media.ToneGenerator tone = new android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC, 100);
            tone.startTone(android.media.ToneGenerator.TONE_PROP_BEEP2, 300);
            handler.postDelayed(tone::release, 600);
        } catch (RuntimeException unavailable) {
            // No tone generator right now; the level is still set.
        }
    }

    private void showUpdate() {
        if (updating) return;
        String name = Updates.availableName(this);
        String message = Updates.prefs(this).getString(Updates.KEY_MESSAGE, "");
        String installed = "";
        try {
            installed = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (android.content.pm.PackageManager.NameNotFoundException ignored) {
            // Left out.
        }
        update.setVisibility(name != null ? android.view.View.VISIBLE : android.view.View.GONE);
        String line = name != null ? "Update available: " + name + " (this is " + installed + ")." : "App " + installed + ". Up to date as of the last check.";
        updateLine.setText(message.isEmpty() ? line : line + " " + message);
    }

    /** Pinned screen? PIN? Allowed to install? Then download, check and hand to Android's installer. */
    private void startUpdate() {
        android.app.ActivityManager activities = getSystemService(android.app.ActivityManager.class);
        if (activities.getLockTaskModeState() != android.app.ActivityManager.LOCK_TASK_MODE_NONE) {
            updateLine.setText("Unpin the screen first (hold Back and Recents together), then tap Update again.");
            return;
        }
        updating = true;
        update.setEnabled(false);
        updateLine.setText("Checking…");
        ExitPin.ask(this, "Updating the app needs the wall screen's exit PIN.", "Update", false, this::afterPin, this::finishUpdate);
    }

    private void afterPin() {
        if (!getPackageManager().canRequestPackageInstalls()) {
            // Once: Android's own switch for "allow this app to install updates". Back here afterwards.
            finishUpdate("Turn on \"Allow from this source\" for HomeHub, come back, and tap Update again.");
            startActivity(new android.content.Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    android.net.Uri.parse("package:" + getPackageName())));
            return;
        }
        updateLine.setText("Downloading the update…");
        new Thread(() -> {
            String problem = null;
            try {
                Updates.downloadAndInstall(this);
            } catch (Updates.UpdateException error) {
                problem = error.getMessage();
            } catch (IOException error) {
                problem = "The download didn't finish. Check the Wi-Fi and try again.";
            }
            final String shown = problem;
            runOnUiThread(() -> finishUpdate(shown == null ? "Android will ask you to approve the update." : shown));
        }).start();
    }

    private void finishUpdate(String message) {
        updating = false;
        update.setEnabled(true);
        Updates.prefs(this).edit().putString(Updates.KEY_MESSAGE, message).apply();
        showUpdate();
    }

    private void showStatus() {
        showUpdate();
        batteryLine.setText(MainActivity.batteryLine(this));
        if (soundLevel != null && !soundLevel.isPressed()) {
            soundLevel.setProgress(getSystemService(android.media.AudioManager.class).getStreamVolume(android.media.AudioManager.STREAM_MUSIC));
        }
        // No Unpair here: anyone can reach this screen at the wall. A parent removes the relay in HomeHub Settings.
        boolean paired = RelayService.token(this) != null;
        String state = RelayService.prefs(this).getString(RelayService.KEY_STATUS, "");
        String rooms = RelayService.prefs(this).getString(RelayService.KEY_ROOMS, "");
        if (!paired) {
            if (status.getText().length() == 0 || "unpaired".equals(state)) status.setText("Not paired yet.");
            return;
        }
        String when = "";
        int colon = state.indexOf(':');
        if (colon > 0) {
            try {
                when = DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(Long.parseLong(state.substring(colon + 1))));
            } catch (NumberFormatException ignored) {
                // Leave it out.
            }
        }
        String line = state.startsWith("connected") ? "Paired and connected" + (when.isEmpty() ? "." : " (" + when + ").")
                : "Paired. Can't reach HomeHub right now" + (when.isEmpty() ? "; it keeps trying." : " (since " + when + "); it keeps trying.");
        status.setText(line + (rooms.isEmpty() ? " No Sonos rooms found on this Wi-Fi yet." : " Sonos rooms: " + rooms + "."));
    }

    private void pair() {
        String typed = code.getText().toString().trim();
        if (typed.replace("-", "").length() != 8) {
            status.setText("The code has 8 letters and numbers.");
            return;
        }
        pair.setEnabled(false);
        status.setText("Pairing…");
        new Thread(() -> {
            String message;
            boolean ok = false;
            try {
                JSONObject body = new JSONObject();
                body.put("code", typed);
                JSONObject reply = RelayService.post("/api/relay/pair", body, null, 15_000);
                String token = reply.optString("token", "");
                if (token.startsWith("hhr_")) {
                    getSharedPreferences(RelayService.PREFS, MODE_PRIVATE).edit()
                            .putString(RelayService.KEY_TOKEN, token).putString(RelayService.KEY_STATUS, "").remove("skipped").apply();
                    RelayService.start(this);
                    ok = true;
                    message = "Paired. Looking for your Sonos rooms…";
                } else {
                    message = "That didn't work. Try again.";
                }
            } catch (RelayService.HttpError error) {
                message = error.getMessage();
            } catch (Exception error) {
                message = "Couldn't reach HomeHub. Check the Wi-Fi and try again.";
            }
            final String shown = message;
            final boolean paired = ok;
            runOnUiThread(() -> {
                pair.setEnabled(true);
                status.setText(shown);
                if (paired) {
                    code.setText("");
                    handler.postDelayed(this::finish, 4000);
                }
            });
        }).start();
    }

    private TextView text(String value, int sp, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextColor(Color.rgb(20, 28, 26));
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    private Button button(String label, boolean primary) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        button.setMinHeight(dp(56));
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(16));
        shape.setColor(primary ? Color.rgb(46, 107, 94) : Color.rgb(236, 240, 238));
        button.setBackground(shape);
        button.setTextColor(primary ? Color.WHITE : Color.rgb(20, 28, 26));
        button.setPadding(dp(20), 0, dp(20), 0);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(56));
        params.setMarginStart(dp(10));
        button.setLayoutParams(params);
        return button;
    }

    private LinearLayout.LayoutParams spaced(int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(topDp);
        return params;
    }

    /** The buttons are off here too: the slider above sets the tablet's sound. */
    @Override
    public boolean onKeyDown(int keyCode, android.view.KeyEvent event) {
        return MainActivity.isVolumeKey(keyCode) || super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, android.view.KeyEvent event) {
        return MainActivity.isVolumeKey(keyCode) || super.onKeyUp(keyCode, event);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) Immersive.hide(this);
    }

    private boolean isLandscape() {
        return getResources().getConfiguration().orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
