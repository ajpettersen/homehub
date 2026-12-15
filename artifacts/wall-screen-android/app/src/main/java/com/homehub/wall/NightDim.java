package com.homehub.wall;

/**
 * Dimming the backlight at night (never off: the wake word, timers and alarms keep working). Pure rules, so
 * NightDimTest runs them on the JVM.
 *
 * The page says what it shows over its private channel (home-hub-web lib/wallAppNight.ts), at least once a
 * minute: "night:on:N" while the night clock is up (dim to N percent) and "night:off:N" otherwise, where N is
 * Settings → Wall screen → Dim at night's level and 0 means dimming is switched off. A timer, a ringing
 * alarm, a reminder or Talk take the night clock down, so they get full brightness from the page itself.
 *
 * If the page goes quiet (an older page, a crash, the pairing screen of an older build), the app falls back
 * to the clock: the night clock's hours, the last level the page asked for, and 2 minutes bright after a touch.
 */
final class NightDim {
    private NightDim() {}

    static final int MIN_LEVEL = 1;
    static final int MAX_LEVEL = 30;
    /** Settings' default, used until the page has said anything. */
    static final int DEFAULT_LEVEL = 8;
    /** How long a page message counts; past it the app goes by the clock. */
    static final long PAGE_QUIET_MS = 3 * 60_000;
    /** After a touch, bright this long (the page's own tap-to-wake lasts the same). */
    static final long PEEK_MS = 2 * 60_000;
    /** No dimming: Android's own brightness. */
    static final int NONE = 0;

    /** The night clock's hours (home-hub-web lib/kioskFrame.ts NIGHT_CLOCK, the one place the page keeps them): 10 pm to 6 am. */
    static boolean isNight(int hour) {
        return hour >= 22 || hour < 6;
    }

    /** A page message, checked. */
    static final class Said {
        final boolean on;
        /** 0: dimming switched off in Settings. */
        final int level;

        Said(boolean on, int level) {
            this.on = on;
            this.level = level;
        }
    }

    /** "night:on:N" (N 1–30) or "night:off:N" (N 0–30), else null. */
    static Said parse(String data) {
        if (data == null || data.length() > 14 || !data.startsWith("night:")) return null;
        String[] parts = data.split(":", -1);
        if (parts.length != 3) return null;
        boolean on;
        if (parts[1].equals("on")) on = true;
        else if (parts[1].equals("off")) on = false;
        else return null;
        if (parts[2].isEmpty() || parts[2].length() > 2) return null;
        for (int i = 0; i < parts[2].length(); i++) {
            if (parts[2].charAt(i) < '0' || parts[2].charAt(i) > '9') return null;
        }
        int level = Integer.parseInt(parts[2]);
        if (level > MAX_LEVEL || (on && level < MIN_LEVEL)) return null;
        return new Said(on, level);
    }

    /** What the app knows, all times from System.currentTimeMillis(); 0 for never. */
    static final class State {
        /** The last page message. */
        long heardAt;
        boolean pageOn;
        /** When the page last went from off to on (the night clock came up). */
        long onSince;
        /** The household's level, 0 when switched off; the default until the page says. */
        int level = DEFAULT_LEVEL;
        long lastTouch;

        /** Takes a page message. Returns true when the level or switch changed (worth saving). */
        boolean heard(Said said, long now) {
            if (said.on && !pageOn) onSince = now;
            pageOn = said.on;
            heardAt = now;
            boolean changed = level != said.level;
            level = said.level;
            return changed;
        }
    }

    /** The backlight percent to use now, or NONE. */
    static int level(State state, long now, int hour) {
        if (state.level < MIN_LEVEL) return NONE;
        boolean touchedLately = state.lastTouch > 0 && now - state.lastTouch < PEEK_MS;
        if (state.heardAt > 0 && now - state.heardAt <= PAGE_QUIET_MS) {
            if (!state.pageOn) return NONE;
            // Touched since the night clock came up: bright (the page usually says "off" a moment later).
            if (touchedLately && state.lastTouch >= state.onSince) return NONE;
            return Math.min(state.level, MAX_LEVEL);
        }
        return isNight(hour) && !touchedLately ? Math.min(state.level, MAX_LEVEL) : NONE;
    }
}
