package com.homehub.wall;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;

import java.io.IOException;

/**
 * What tapping Update does, from the status screen or the wall screen's Update button: the same
 * steps either way, each reported to the screen that started it (Listener).
 *
 * 1. A pinned screen can't open Android's installer, so it says to unpin first (pinned).
 * 2. The wall screen's exit PIN, when a parent set one (ExitPin; when HomeHub can't say, it stops).
 * 3. The first time, Android's own "Allow from this source" switch for HomeHub (needsPermission; the
 *    screen offers openPermission, and calls afterPin again once it's on).
 * 4. Download, Updates.verify (SHA-256, this app, newer, same signing key), then Android's own
 *    install prompt. Nothing installs without the parent approving it there. What Android's installer
 *    says after that arrives through UpdateReceiver.
 */
final class UpdateFlow {
    private UpdateFlow() {}

    /** Everything is called on the main thread. */
    interface Listener {
        default void checking() {}
        default void downloading() {}
        /** The download passed every check and goes to Android's installer now. */
        default void installing() {}
        /** Android's installer has it: its own approval screen comes next. */
        default void handedToAndroid() {}
        void pinned();
        void needsPermission();
        /** A problem in plain words, or "" when the parent cancelled the PIN. */
        void stopped(String message);
    }

    static final String UNPIN = "Unpin the screen first (hold Back and Recents together), then tap Update again.";

    static boolean pinned(Activity activity) {
        android.app.ActivityManager activities = activity.getSystemService(android.app.ActivityManager.class);
        return activities.getLockTaskModeState() != android.app.ActivityManager.LOCK_TASK_MODE_NONE;
    }

    static void start(Activity activity, Listener listener) {
        if (pinned(activity)) {
            listener.pinned();
            return;
        }
        listener.checking();
        ExitPin.ask(activity, "Updating the app needs the wall screen's exit PIN.", "Update", false,
                () -> afterPin(activity, listener), listener::stopped);
    }

    /** After the right PIN (or with none set). Also once "Allow from this source" was turned on meanwhile. */
    static void afterPin(Activity activity, Listener listener) {
        if (pinned(activity)) {
            listener.pinned();
            return;
        }
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            listener.needsPermission();
            return;
        }
        listener.downloading();
        new Thread(() -> {
            String problem = null;
            try {
                Updates.downloadAndInstall(activity, () -> activity.runOnUiThread(listener::installing));
            } catch (Updates.UpdateException error) {
                problem = error.getMessage();
            } catch (IOException error) {
                problem = "The download didn't finish. Check the Wi-Fi and try again.";
            }
            final String shown = problem;
            activity.runOnUiThread(() -> {
                if (shown == null) listener.handedToAndroid();
                else listener.stopped(shown);
            });
        }, "update-download").start();
    }

    /** Android's own "Install unknown apps" page for HomeHub; back on the screen afterwards. */
    static void openPermission(Activity activity) {
        activity.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + activity.getPackageName())));
    }
}
