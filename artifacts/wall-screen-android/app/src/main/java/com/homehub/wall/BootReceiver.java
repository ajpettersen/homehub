package com.homehub.wall;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * After the tablet restarts (or the app is updated), the Sonos relay starts
 * again. The wall screen itself opens because the app is the tablet's Home
 * app (see README.md); Android doesn't let a receiver open a screen by itself.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            RelayService.start(context);
        }
    }
}
