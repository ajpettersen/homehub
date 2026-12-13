package com.homehub.wall;

/**
 * The battery's temperature, for a tablet that sits on its charger all day inside a picture frame.
 * Android reports it in tenths of a degree Celsius (BatteryManager.EXTRA_TEMPERATURE); people here
 * read Fahrenheit. The warning turns on at 113 °F (45 °C) and goes away once it's back below 111 °F
 * (about 44 °C). The small margin is because it's a safety warning: a battery hovering at the
 * line doesn't make it blink on and off, but one that has cooled off isn't kept warned about. Plain Java, no
 * Android classes, so it can be tested on its own. Nothing here leaves the tablet.
 */
final class BatteryHeat {
    /** What Android's battery broadcast gives when it has no reading; pass this as the extra's default. */
    static final int UNKNOWN = Integer.MIN_VALUE;
    static final double HOT_F = 113.0;
    static final double COOL_F = 111.0;

    private BatteryHeat() {}

    static boolean known(int tenthsC) {
        // Below absolute zero, or the default: no reading.
        return tenthsC != UNKNOWN && tenthsC > -2732;
    }

    static double fahrenheit(int tenthsC) {
        return tenthsC / 10.0 * 9.0 / 5.0 + 32.0;
    }

    /** Whole degrees, as shown ("97 °F"). */
    static long roundedFahrenheit(int tenthsC) {
        return Math.round(fahrenheit(tenthsC));
    }

    /**
     * Whether the warning should show after this reading, given whether it shows now. No reading
     * keeps things as they are: a missing number is not a reason to say it's cool again.
     */
    static boolean hot(boolean hotNow, int tenthsC) {
        if (!known(tenthsC)) return hotNow;
        double f = fahrenheit(tenthsC);
        if (hotNow) return f >= COOL_F;
        return f >= HOT_F;
    }

    static String warning(int tenthsC) {
        return "Tablet is running hot (" + roundedFahrenheit(tenthsC) + " °F) — check airflow behind the frame";
    }

    /**
     * The status screen's line, e.g. "Battery 97 °F · 100% · charging (USB)". percent is -1 when
     * unknown; charging is a short phrase ("charging", "full", "not charging") or empty.
     */
    static String statusLine(int tenthsC, int percent, String charging) {
        StringBuilder line = new StringBuilder("Battery ");
        line.append(known(tenthsC) ? roundedFahrenheit(tenthsC) + " °F" : "temperature unknown");
        if (percent >= 0) line.append(" · ").append(percent).append('%');
        if (charging != null && !charging.isEmpty()) line.append(" · ").append(charging);
        if (known(tenthsC) && fahrenheit(tenthsC) >= HOT_F) line.append(". Running hot: check airflow behind the frame.");
        return line.toString();
    }
}
