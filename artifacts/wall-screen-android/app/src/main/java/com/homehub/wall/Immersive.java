package com.homehub.wall;

import android.app.Activity;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;

/**
 * Full screen for the wall: no status bar (time, battery) and no navigation
 * bar, drawn edge to edge including beside a camera cutout. A swipe from an
 * edge shows the bars for a moment ("sticky"); they hide again by themselves,
 * and every time a screen comes back into focus (after a dialog, the keyboard,
 * the pinning notice or the app switcher).
 */
final class Immersive {
    private Immersive() {}

    /** Once, in onCreate: edge to edge, into the cutout, screen kept on. */
    static void setUp(Activity activity) {
        Window window = activity.getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowManager.LayoutParams attributes = window.getAttributes();
        attributes.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        window.setAttributes(attributes);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            // If the bars do come back (a swipe), they're hidden again once they've been shown.
            window.getDecorView().setOnApplyWindowInsetsListener((view, insets) -> {
                // Edge to edge, Android no longer shrinks the window for the keyboard: make room for it here,
                // so the Music search box and the pairing code stay visible (and the page's keyboard-up layouts work).
                View content = activity.findViewById(android.R.id.content);
                int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
                if (content != null && content.getPaddingBottom() != keyboard) content.setPadding(0, 0, 0, keyboard);
                if (insets.isVisible(WindowInsets.Type.statusBars()) || insets.isVisible(WindowInsets.Type.navigationBars())) {
                    view.postDelayed(() -> hide(activity), 2500);
                }
                return view.onApplyWindowInsets(insets);
            });
        }
        hide(activity);
    }

    /** Hides both bars; called from onResume and whenever the screen gets focus back. */
    @SuppressWarnings("deprecation")
    static void hide(Activity activity) {
        Window window = activity.getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            }
        } else {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN);
        }
    }
}
