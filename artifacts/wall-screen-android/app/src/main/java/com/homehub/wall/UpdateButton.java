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

    // --- What the corner shows while updating (MainActivity draws it; everything stays on the wall screen) ---

    /** Where an update started at the wall screen is. READY: nothing started (or the parent cancelled the PIN). */
    enum Phase { READY, CHECKING, DOWNLOADING, INSTALLING, PROBLEM, PINNED, PERMISSION }

    /** The corner: the button's words, whether it can be tapped, a short line under it, and the installed version. */
    static final class Panel {
        final String button;
        final boolean enabled;
        final String line;
        final String version;

        Panel(String button, boolean enabled, String line, String version) {
            this.button = button;
            this.enabled = enabled;
            this.line = line;
            this.version = version;
        }
    }

    static final String UNPIN = "Unpin the screen first: hold Back and Recents together. Android can't show its update screen while it's pinned.";
    static final String ALLOW = "Android needs your OK once: turn on \"Allow from this source\" for HomeHub, then come back here.";
    static final String APPROVE = "Tap Update on Android's screen to finish.";

    /** "This is v9" (a tagged release), else "This is 1.0.152", else "" (unknown). */
    static String installedLine(String installedRelease, String installedName) {
        String release = release(installedRelease);
        if (!release.isEmpty()) return "This is " + release;
        if (installedName != null && !installedName.trim().isEmpty()) return "This is " + installedName.trim();
        return "";
    }

    /**
     * What the corner shows, or null for nothing (no newer version and no update under way). label is
     * Updates.buttonLabel's ("Update to v9"); problem is the last failure in plain words; pinned is whether
     * the screen is pinned right now. Once a check finds nothing newer (or the newer version is installed:
     * the app restarts as it), it all goes away, messages included.
     */
    static Panel panel(Phase phase, String label, String problem, boolean pinned, String installed) {
        boolean underWay = phase == Phase.DOWNLOADING || phase == Phase.INSTALLING;
        if (label == null && !underWay) return null;
        String version = installed == null ? "" : installed;
        switch (phase) {
            case CHECKING:
                return new Panel("Checking…", false, null, version);
            case DOWNLOADING:
                return new Panel("Downloading…", false, null, version);
            case INSTALLING:
                return new Panel("Installing…", false, APPROVE, version);
            case PROBLEM:
                return new Panel("Try again", true, problem == null || problem.isEmpty() ? "That didn't work." : problem, version);
            case PINNED:
                return new Panel("Try again", true, UNPIN, version);
            case PERMISSION:
                return new Panel("Open setting", true, ALLOW, version);
            case READY:
            default:
                // Pinned with an update waiting: say so before anyone taps.
                return new Panel(label, true, pinned ? UNPIN : null, version);
        }
    }

    // --- Where the corner sits: the page says (home-hub-web lib/wallCornerSpot.ts) ---

    /** Top and right distances in dp when the page hasn't said: the top-right, left of the 64 dp corner hold. */
    static final int[] CORNER_DEFAULT = {12, 72};

    /**
     * The page's "corner:<top>,<right>" (dp; the WebView's CSS px), checked: whole numbers, top 0–400, right
     * 72–480 (never into the corner held for the status screen). Anything else is null (keep where it is).
     */
    static int[] cornerSpot(String data) {
        if (data == null || !data.startsWith("corner:") || data.length() > 20) return null;
        String[] parts = data.substring("corner:".length()).split(",", -1);
        if (parts.length != 2) return null;
        int top;
        int right;
        try {
            top = Integer.parseInt(parts[0]);
            right = Integer.parseInt(parts[1]);
        } catch (NumberFormatException notANumber) {
            return null;
        }
        if (top < 0 || top > 400 || right < 72 || right > 480) return null;
        return new int[] {top, right};
    }
}
