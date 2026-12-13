package com.homehub.wall;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;

/**
 * The tablet sits in a frame with its power button covered, so the screen must
 * never stay off. The wall screen already keeps it on while it's in front; this
 * covers the rest: if the screen goes off anyway (Android's screen timeout while
 * another screen is open, a battery saver, a press of the hidden power button),
 * it is turned back on after 15 seconds. Lives as long as the app's process
 * (the Sonos relay keeps that running).
 */
final class ScreenKeeper {
    private ScreenKeeper() {}

    static final long WAKE_AFTER_MS = 15_000;
    private static boolean registered;
    private static final Handler handler = new Handler(Looper.getMainLooper());

    static synchronized void start(Context context) {
        if (registered) return;
        registered = true;
        Context app = context.getApplicationContext();
        Runnable wake = () -> wake(app);
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_SCREEN_ON);
        app.registerReceiver(new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                handler.removeCallbacks(wake);
                if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) handler.postDelayed(wake, WAKE_AFTER_MS);
            }
        }, filter, Context.RECEIVER_NOT_EXPORTED);
    }

    @SuppressWarnings("deprecation")
    private static void wake(Context app) {
        PowerManager power = app.getSystemService(PowerManager.class);
        if (power == null || power.isInteractive()) return;
        // The only way an ordinary app can turn the screen on. Held for a moment: then the wall screen's
        // own keep-screen-on takes over, or Android's normal timeout (and this again) if something else is in front.
        PowerManager.WakeLock lock = power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "homehub:wake-screen");
        lock.acquire(5_000);
    }
}
