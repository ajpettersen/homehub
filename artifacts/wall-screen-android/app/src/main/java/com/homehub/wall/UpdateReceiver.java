package com.homehub.wall;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/**
 * What Android's installer says about an update (not exported: only the
 * installer, through this app's own PendingIntent, reaches it). It first asks
 * for the parent's approval: that screen is shown here. A failure is kept for
 * the status screen to explain.
 */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent approve = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
            if (approve != null) {
                approve.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    context.startActivity(approve);
                    note(context, "");
                } catch (RuntimeException blocked) {
                    note(context, "Android didn't show its update screen. If the screen is pinned, unpin it first (hold Back and Recents), then tap Update again.");
                }
            }
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) {
            note(context, "");
            return;
        }
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            note(context, "The update was cancelled.");
            return;
        }
        note(context, status == PackageInstaller.STATUS_FAILURE_STORAGE ? "There isn't enough room on the tablet for the update."
                : status == PackageInstaller.STATUS_FAILURE_CONFLICT || status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ? "Android refused the update for this tablet."
                : "Android couldn't install the update. Try again later.");
    }

    private static void note(Context context, String message) {
        Updates.prefs(context).edit().putString(Updates.KEY_MESSAGE, message).apply();
    }
}
