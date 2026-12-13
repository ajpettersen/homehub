package com.homehub.wall;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Process;

/**
 * "Restart app" without a power button. Runs in its own small process
 * (":restart" in the manifest): it ends the app's main process, which holds the
 * wall screen and the Sonos relay, opens the wall screen again in a fresh
 * process, and ends itself. Pairing and settings are on disk and stay.
 * Not exported: only the status screen opens it.
 */
public class RestartActivity extends Activity {
    private static final String EXTRA_PID = "pid";

    /** False (and nothing happens) while the screen is pinned: ending the pinned app's process could unpin it. */
    static boolean restart(Activity from) {
        android.app.ActivityManager activities = from.getSystemService(android.app.ActivityManager.class);
        if (activities.getLockTaskModeState() != android.app.ActivityManager.LOCK_TASK_MODE_NONE) return false;
        Intent intent = new Intent(from, RestartActivity.class)
                .putExtra(EXTRA_PID, Process.myPid())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        from.startActivity(intent);
        from.overridePendingTransition(0, 0);
        return true;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int old = getIntent().getIntExtra(EXTRA_PID, -1);
        if (old > 0 && old != Process.myPid()) Process.killProcess(old);
        Context context = getApplicationContext();
        startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
        finish();
        overridePendingTransition(0, 0);
        Process.killProcess(Process.myPid());
    }
}
