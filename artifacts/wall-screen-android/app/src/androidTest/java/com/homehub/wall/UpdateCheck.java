package com.homehub.wall;

import android.app.Instrumentation;
import android.content.Context;
import android.os.Bundle;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * The emulator check for updates (.github/workflows/wall-screen-android-update-check.yml):
 * the checks Updates.verify makes on real Android, against APKs the workflow
 * built and pushed to /data/local/tmp. With "install" set, it then hands the
 * newer APK to Android's installer (the workflow taps Android's own Update).
 * Not part of the app people install.
 */
public class UpdateCheck extends Instrumentation {
    private Bundle args;

    @Override
    public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        args = arguments;
        start();
    }

    @Override
    public void onStart() {
        Bundle results = new Bundle();
        Context app = getTargetContext();
        int failures = 0;
        try {
            File newer = copy(app, "/data/local/tmp/newer.apk");
            File stranger = copy(app, "/data/local/tmp/other-key.apk");
            File same = copy(app, "/data/local/tmp/same.apk");
            failures += expect(app, "newer, same key, right hash: accepted", newer, sha256(newer), null);
            failures += expect(app, "newer, same key, wrong hash: refused", newer, new String(new char[64]).replace((char) 0, (char) 48), "didn't match");
            failures += expect(app, "newer, other key: refused", stranger, sha256(stranger), "isn't signed");
            failures += expect(app, "same version: refused", same, sha256(same), "newest");
            failures += expect(app, "not an APK: refused", write(app, "junk.apk", "not an apk"), sha256(write(app, "junk2.apk", "not an apk")), "isn't the HomeHub");
            log("hosts: github.com " + Updates.allowedHost("github.com") + ", evil.com " + Updates.allowedHost("evil.com")
                    + ", github.com.evil.com " + Updates.allowedHost("github.com.evil.com"));
            if (!Updates.allowedHost("github.com") || Updates.allowedHost("evil.com") || Updates.allowedHost("github.com.evil.com")) failures++;
            log("RESULT failures=" + failures);
            results.putInt("failures", failures);
            if ("true".equals(args.getString("show"))) {
                // The status screen as a parent sees it with an update waiting (for a screenshot; nothing is tapped).
                Updates.prefs(app).edit().putLong(Updates.KEY_AVAILABLE_CODE, 999).putString(Updates.KEY_AVAILABLE_NAME, "1.0.999").commit();
                Updates.notifyIfAvailable(app);
                app.startActivity(new android.content.Intent(app, PairActivity.class).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK));
                Thread.sleep(15_000);
                Updates.prefs(app).edit().remove(Updates.KEY_AVAILABLE_CODE).remove(Updates.KEY_AVAILABLE_NAME).commit();
            }
            if ("true".equals(args.getString("button"))) {
                // The wall screen with an update waiting: the Update button, then gone once nothing is newer.
                int buttonFailures = checkUpdateButton(app);
                log("BUTTON RESULT failures=" + buttonFailures);
                results.putInt("buttonFailures", buttonFailures);
            }
            if (failures == 0 && "true".equals(args.getString("install"))) {
                // A marker in the relay's own settings file, to see the app's data survive the update.
                // (Not a fake token: the relay would send it to HomeHub, which would refuse it and clear it.)
                RelayService.prefs(app).edit().putString("update_check_marker", "survives_update_check").commit();
                Updates.install(app, newer);
                log("INSTALL handed to Android");
                Thread.sleep(60_000); // The update replaces this process when it's approved.
            }
        } catch (Throwable error) {
            log("RESULT error " + error);
            results.putString("error", String.valueOf(error));
        }
        finish(0, results);
    }

    private int checkUpdateButton(Context app) throws InterruptedException {
        android.content.SharedPreferences prefs = Updates.prefs(app);
        // "skipped" keeps the pairing screen from opening over the wall screen; checked_at now keeps a real
        // check from replacing the made-up version while this runs.
        prefs.edit().putBoolean("skipped", true).putLong(Updates.KEY_CHECKED_AT, System.currentTimeMillis())
                .putLong(Updates.KEY_AVAILABLE_CODE, 999).putString(Updates.KEY_AVAILABLE_NAME, "1.0.999")
                .putString(Updates.KEY_AVAILABLE_RELEASE, "v999").commit();
        int failures = 0;
        Instrumentation.ActivityMonitor monitor = addMonitor(MainActivity.class.getName(), null, false);
        app.startActivity(new android.content.Intent(app, MainActivity.class).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK));
        android.app.Activity wall = monitor.waitForActivityWithTimeout(30_000);
        if (wall == null) {
            log("BUTTON FAIL the wall screen didn't open");
            return 1;
        }
        waitForIdleSync();
        Thread.sleep(3_000);
        String[] seen = new String[3];
        Runnable look = () -> {
            android.view.View view = wall.getWindow().getDecorView().findViewWithTag("update-button");
            android.view.View info = wall.getWindow().getDecorView().findViewWithTag("update-info");
            seen[0] = view == null ? "missing" : view.isShown() ? "visible" : "hidden";
            seen[1] = view instanceof android.widget.TextView ? String.valueOf(((android.widget.TextView) view).getText()) : "";
            seen[2] = info instanceof android.widget.TextView && info.isShown() ? String.valueOf(((android.widget.TextView) info).getText()).replace('\n', '|') : "";
        };
        runOnMainSync(look);
        // Version 100 is a debug build, not a tagged release: its version name shows under the button.
        boolean shown = "visible".equals(seen[0]) && "Update to v999".equals(seen[1]) && seen[2].contains("This is 1.0.100");
        log((shown ? "BUTTON PASS" : "BUTTON FAIL") + " shown with an update waiting: " + seen[0] + " \"" + seen[1] + "\" / \"" + seen[2] + "\"");
        if (!shown) failures++;
        Thread.sleep(8_000); // The workflow takes its screenshot now.
        // Tapped on a screen that isn't paired: HomeHub can't say whether there's an exit PIN, so it stops, and
        // the reason shows right there in the corner with "Try again" (never only on the status screen).
        runOnMainSync(() -> wall.getWindow().getDecorView().findViewWithTag("update-button").performClick());
        for (int i = 0; i < 40; i++) {
            Thread.sleep(500);
            runOnMainSync(look);
            if ("Try again".equals(seen[1])) break;
        }
        boolean problem = "visible".equals(seen[0]) && "Try again".equals(seen[1]) && seen[2].length() > "This is 1.0.100".length();
        log((problem ? "BUTTON PASS" : "BUTTON FAIL") + " a problem shows in the corner: \"" + seen[1] + "\" / \"" + seen[2] + "\"");
        if (!problem) failures++;
        Thread.sleep(6_000); // The workflow's second screenshot.
        // A check that finds nothing newer than what's installed: the button and its message go.
        prefs.edit().putLong(Updates.KEY_AVAILABLE_CODE, 1).putString(Updates.KEY_AVAILABLE_RELEASE, "v1").commit();
        Thread.sleep(1_000);
        waitForIdleSync();
        runOnMainSync(look);
        boolean hidden = "hidden".equals(seen[0]) && seen[2].isEmpty();
        log((hidden ? "BUTTON PASS" : "BUTTON FAIL") + " gone once up to date: " + seen[0]);
        if (!hidden) failures++;
        prefs.edit().remove("skipped").remove(Updates.KEY_AVAILABLE_CODE).remove(Updates.KEY_AVAILABLE_NAME)
                .remove(Updates.KEY_AVAILABLE_RELEASE).remove(Updates.KEY_CHECKED_AT).commit();
        wall.finish();
        return failures;
    }

    private int expect(Context app, String label, File apk, String sha, String refusal) {
        try {
            Updates.verify(app, apk, sha);
            boolean ok = refusal == null;
            log((ok ? "PASS " : "FAIL ") + label + " (accepted)");
            return ok ? 0 : 1;
        } catch (Exception error) {
            boolean ok = refusal != null && String.valueOf(error.getMessage()).contains(refusal);
            log((ok ? "PASS " : "FAIL ") + label + " (" + error.getMessage() + ")");
            return ok ? 0 : 1;
        }
    }

    private static File copy(Context app, String from) throws Exception {
        File to = new File(app.getCacheDir(), new File(from).getName());
        try (InputStream in = new FileInputStream(from); java.io.OutputStream out = new java.io.FileOutputStream(to)) {
            byte[] buffer = new byte[65536];
            int n;
            while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
        }
        return to;
    }

    private static File write(Context app, String name, String text) throws Exception {
        File file = new File(app.getCacheDir(), name);
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(file)) {
            out.write(text.getBytes("UTF-8"));
        }
        return file;
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[65536];
            int n;
            while ((n = in.read(buffer)) > 0) digest.update(buffer, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : digest.digest()) hex.append(String.format(Locale.ROOT, "%02x", b));
        return hex.toString();
    }

    private static void log(String line) {
        Log.i("UpdateCheck", line);
    }
}
