package com.homehub.wall;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;

import java.io.IOException;
import java.util.function.Consumer;

/**
 * What tapping Update does, from the status screen or the wall screen's Update button: the same
 * steps either way.
 *
 * 1. A pinned screen can't open Android's installer, so it says to unpin first.
 * 2. The wall screen's exit PIN, when a parent set one (ExitPin; when HomeHub can't say, it stops).
 * 3. The first time, Android's own "Allow from this source" switch for HomeHub.
 * 4. Download, Updates.verify (SHA-256, this app, newer, same signing key), then Android's own
 *    install prompt. Nothing installs without the parent approving it there.
 *
 * progress gets short lines while it works; done gets the outcome ("" when the parent cancelled the PIN).
 */
final class UpdateFlow {
    private UpdateFlow() {}

    static void start(Activity activity, Consumer<String> progress, Consumer<String> done) {
        android.app.ActivityManager activities = activity.getSystemService(android.app.ActivityManager.class);
        if (activities.getLockTaskModeState() != android.app.ActivityManager.LOCK_TASK_MODE_NONE) {
            done.accept("Unpin the screen first (hold Back and Recents together), then tap Update again.");
            return;
        }
        progress.accept("Checking…");
        ExitPin.ask(activity, "Updating the app needs the wall screen's exit PIN.", "Update", false,
                () -> afterPin(activity, progress, done), done);
    }

    private static void afterPin(Activity activity, Consumer<String> progress, Consumer<String> done) {
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            // Once: Android's own switch for "allow this app to install updates". Back here afterwards.
            done.accept("Turn on \"Allow from this source\" for HomeHub, come back, and tap Update again.");
            activity.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())));
            return;
        }
        progress.accept("Downloading the update…");
        new Thread(() -> {
            String problem = null;
            try {
                Updates.downloadAndInstall(activity);
            } catch (Updates.UpdateException error) {
                problem = error.getMessage();
            } catch (IOException error) {
                problem = "The download didn't finish. Check the Wi-Fi and try again.";
            }
            final String shown = problem;
            activity.runOnUiThread(() -> done.accept(shown == null ? "Android will ask you to approve the update." : shown));
        }, "update-download").start();
    }
}
