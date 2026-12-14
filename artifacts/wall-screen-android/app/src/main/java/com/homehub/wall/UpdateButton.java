package com.homehub.wall;

import java.util.regex.Pattern;

/**
 * When the wall screen shows its "Update" button (top right, over the page), what it says, and when
 * the app checks for a newer version. Plain rules with no Android in them, so UpdateButtonTest can
 * run them on any computer.
 *
 * The button is there exactly while the last check said a newer version is published: it stays
 * through restarts and failed checks, and goes once that version is installed or a check finds
 * nothing newer.
 */
final class UpdateButton {
    private UpdateButton() {}

    /** The regular check: about every 6 hours while the wall screen is up. */
    static final long CHECK_EVERY_MS = 6L * 60 * 60 * 1000;
    /** On start and when the screen wakes: unless the last check was this recent. */
    static final long WAKE_GAP_MS = 10L * 60 * 1000;

    /** A release tag ("wall-app-v9") or its short form ("v9"). */
    private static final Pattern RELEASE = Pattern.compile("^(?:wall-app-)?(v\\d{1,4})$");

    /** "v9" from the version file's release ("wall-app-v9" or "v9"); "" for anything else. */
    static String release(String raw) {
        if (raw == null) return "";
        java.util.regex.Matcher match = RELEASE.matcher(raw.trim());
        return match.matches() ? match.group(1) : "";
    }

    /** The button's words, or null when there's nothing newer than what's installed (no button). */
    static String label(long availableCode, long installedCode, String release) {
        if (availableCode <= 0 || availableCode <= installedCode) return null;
        String version = release(release);
        return version.isEmpty() ? "Update app" : "Update to " + version;
    }

    /**
     * Whether to ask for the version file now. On start and when the screen wakes (woke), unless a
     * check ran in the last 10 minutes; otherwise every 6 hours. A clock that went backwards (the last
     * check looks like it's in the future) checks now rather than waiting for the clock to catch up.
     */
    static boolean due(long now, long checkedAt, boolean woke) {
        if (checkedAt <= 0 || checkedAt > now) return true;
        return now - checkedAt >= (woke ? WAKE_GAP_MS : CHECK_EVERY_MS);
    }
}
