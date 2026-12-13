package com.homehub.wall;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.SystemClock;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.EditText;

import org.json.JSONObject;

import java.io.IOException;
import java.util.function.Consumer;

/**
 * The wall screen's exit PIN (set by a parent in HomeHub Settings → Wall screen),
 * asked by the app before anything that a child shouldn't do at the wall:
 * updating the app, and opening the status screen with the corner hold. It is
 * checked by HomeHub (POST /api/kiosk/exit-pin, which locks after 5 misses),
 * with the screen's own pairing cookie. A right PIN is remembered in memory
 * while the parent stays on the status screen (at most 5 minutes), so Update
 * doesn't ask again; leaving the status screen forgets it.
 */
final class ExitPin {
    private ExitPin() {}

    private static final long REMEMBER_MS = 5 * 60_000;
    private static volatile long rightAt = 0;

    /** When the parent leaves the status screen: the next visit asks again. */
    static void forget() {
        rightAt = 0;
    }

    static boolean recentlyRight() {
        return rightAt != 0 && SystemClock.elapsedRealtime() - rightAt < REMEMBER_MS;
    }

    /**
     * Runs onRight when there's no PIN, or after the right one is typed. Otherwise onStop gets
     * the reason ("" when the parent cancelled). When HomeHub can't say whether a PIN is set
     * (offline, or the screen's pairing was lost), whenUnsure decides: false stops, true goes on.
     */
    static void ask(Activity activity, String why, String okLabel, boolean whenUnsure, Runnable onRight, Consumer<String> onStop) {
        if (recentlyRight()) {
            onRight.run();
            return;
        }
        new Thread(() -> {
            Boolean set;
            try {
                set = isSet();
            } catch (IOException error) {
                set = null;
            }
            final Boolean answer = set;
            activity.runOnUiThread(() -> {
                if (activity.isFinishing() || activity.isDestroyed()) return;
                if (answer == null) {
                    if (whenUnsure) onRight.run();
                    else onStop.accept("Couldn't check the exit PIN with HomeHub. Check the Wi-Fi and that the wall screen is paired, then try again.");
                } else if (answer) {
                    showDialog(activity, why, okLabel, onRight, onStop);
                } else {
                    onRight.run();
                }
            });
        }).start();
    }

    private static void showDialog(Activity activity, String why, String okLabel, Runnable onRight, Consumer<String> onStop) {
        EditText pin = new EditText(activity);
        pin.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        pin.setFilters(new InputFilter[] {new InputFilter.LengthFilter(8)});
        pin.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        pin.setGravity(Gravity.CENTER);
        pin.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO);
        new AlertDialog.Builder(activity)
                .setTitle("Exit PIN")
                .setMessage(why)
                .setView(pin)
                .setNegativeButton("Cancel", (dialog, which) -> onStop.accept(""))
                .setOnCancelListener(dialog -> onStop.accept(""))
                .setPositiveButton(okLabel, (dialog, which) -> {
                    String typed = pin.getText().toString();
                    new Thread(() -> {
                        String problem;
                        try {
                            JSONObject body = new JSONObject();
                            body.put("pin", typed);
                            kiosk("POST", "/api/kiosk/exit-pin", body);
                            rightAt = SystemClock.elapsedRealtime();
                            problem = null;
                        } catch (RelayService.HttpError error) {
                            problem = error.getMessage();
                        } catch (Exception error) {
                            problem = "Couldn't reach HomeHub to check the PIN. Try again.";
                        }
                        final String shown = problem;
                        activity.runOnUiThread(() -> {
                            if (activity.isFinishing() || activity.isDestroyed()) return;
                            if (shown == null) onRight.run();
                            else onStop.accept(shown);
                        });
                    }).start();
                })
                .show();
    }

    /** Whether the household set a wall screen exit PIN (from the wall screen's own summary). */
    static boolean isSet() throws IOException {
        try {
            // Only a clear "no PIN" skips it. A screen whose pairing was lost (401) can't check, so it can't update:
            // pair the wall screen again first.
            JSONObject summary = kiosk("GET", "/api/kiosk/summary", null);
            if (!summary.has("exitPinSet")) throw new IOException("no answer about the PIN");
            return summary.getBoolean("exitPinSet");
        } catch (org.json.JSONException error) {
            throw new IOException(error);
        }
    }

    /** A wall screen request with the screen's own pairing cookie (the page's, from the app's WebView). */
    static JSONObject kiosk(String method, String path, JSONObject body) throws IOException, org.json.JSONException {
        String url = "https://" + BuildConfig.HOMEHUB_HOST + path;
        java.net.HttpURLConnection connection = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        try {
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(20_000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod(method);
            String cookie = android.webkit.CookieManager.getInstance().getCookie(url);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                try (java.io.OutputStream out = connection.getOutputStream()) {
                    out.write(body.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                }
            }
            int code = connection.getResponseCode();
            java.io.InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            if (stream != null) {
                byte[] buffer = new byte[8192];
                int n;
                int total = 0;
                while ((n = stream.read(buffer)) > 0) {
                    total += n;
                    if (total > 4_000_000) throw new IOException("reply too big");
                    out.write(buffer, 0, n);
                }
                stream.close();
            }
            String text = out.toString("UTF-8");
            JSONObject reply;
            try {
                reply = text.isEmpty() ? new JSONObject() : new JSONObject(text);
            } catch (org.json.JSONException notJson) {
                reply = new JSONObject();
            }
            if (code >= 400) throw new RelayService.HttpError(code, reply.optString("error", "HomeHub said no (" + code + ")"));
            return reply;
        } finally {
            connection.disconnect();
        }
    }
}
