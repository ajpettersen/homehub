package com.homehub.wall;

/**
 * The battery's temperature, for a tablet that sits on its charger all day inside a picture frame.
 * Android reports it in tenths of a degree Celsius (BatteryManager.EXTRA_TEMPERATURE); people here
 * read Fahrenheit. The warning turns on at 113 °F (45 °C) and goes away once it's back below 111 °F
 * (about 44 °C). The small margin is because it's a safety warning: a battery hovering at the
 * line doesn't make it blink on and off, but one that has cooled off isn't kept warned about. Plain Java, no
 * Android classes, so it can be tested on its own. A parent can move the warning (104–122 °F) in
 * HomeHub; the page hands it over through MainActivity's message channel, which also gives the page the reading.
 */
final class BatteryHeat {
    /** What Android's battery broadcast gives when it has no reading; pass this as the extra's default. */
    static final int UNKNOWN = Integer.MIN_VALUE;
    static final double HOT_F = 113.0;
    static final double COOL_F = 111.0;
    /** The warning a parent can pick in HomeHub (Settings → Wall screen → Tablet heat); it clears 2 °F under. */
    static final int MIN_WARN_F = 104;
    static final int MAX_WARN_F = 122;
    static final double CLEAR_GAP_F = HOT_F - COOL_F;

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
        return hot(hotNow, tenthsC, HOT_F);
    }

    /** The same, at a parent's warning temperature: on at warnF, off below warnF − 2. */
    static boolean hot(boolean hotNow, int tenthsC, double warnF) {
        if (!known(tenthsC)) return hotNow;
        double f = fahrenheit(tenthsC);
        if (hotNow) return f >= warnF - CLEAR_GAP_F;
        return f >= warnF;
    }

    /** A warning temperature from the page, if it's one HomeHub allows (a whole 104–122 °F); otherwise the usual 113. */
    static double warnOrDefault(double warnF) {
        if (Double.isNaN(warnF) || warnF != Math.rint(warnF) || warnF < MIN_WARN_F || warnF > MAX_WARN_F) return HOT_F;
        return warnF;
    }

    /**
     * Android's charging state as the word HomeHub's server takes: "charging", "full",
     * "not_charging" (plugged in but holding) or "on_battery"; empty when unknown. The numbers are
     * BatteryManager's BATTERY_STATUS_* values (plain constants, so this stays plain Java).
     */
    static String chargingCode(int status, int plugged) {
        switch (status) {
            case 2: return "charging";
            case 5: return "full";
            case 4: return "not_charging";
            case 3: return plugged != 0 ? "not_charging" : "on_battery";
            default: return "";
        }
    }

    /**
     * What the page reads through the bridge: {"temperatureF":97.0,"percent":100,"charging":"charging"},
     * or "" with no reading. Only these three, and only numbers and fixed words.
     */
    static String bridgeJson(int tenthsC, int percent, String charging) {
        if (!known(tenthsC)) return "";
        StringBuilder json = new StringBuilder("{\"temperatureF\":");
        json.append(String.format(java.util.Locale.US, "%.1f", fahrenheit(tenthsC)));
        if (percent >= 0 && percent <= 100) json.append(",\"percent\":").append(percent);
        if (charging.equals("charging") || charging.equals("full") || charging.equals("not_charging") || charging.equals("on_battery")) {
            json.append(",\"charging\":\"").append(charging).append('"');
        }
        return json.append('}').toString();
    }

    static String warning(int tenthsC) {
        return "Tablet is running hot (" + roundedFahrenheit(tenthsC) + " °F) — check airflow behind the frame";
    }

    /**
     * The status screen's line, e.g. "Battery 97 °F · 100% · charging (USB)". percent is -1 when
     * unknown; charging is a short phrase ("charging", "full", "not charging") or empty.
     */
    static String statusLine(int tenthsC, int percent, String charging) {
        return statusLine(tenthsC, percent, charging, HOT_F);
    }

    static String statusLine(int tenthsC, int percent, String charging, double warnF) {
        StringBuilder line = new StringBuilder("Battery ");
        line.append(known(tenthsC) ? roundedFahrenheit(tenthsC) + " °F" : "temperature unknown");
        if (percent >= 0) line.append(" · ").append(percent).append('%');
        if (charging != null && !charging.isEmpty()) line.append(" · ").append(charging);
        if (known(tenthsC) && fahrenheit(tenthsC) >= warnF) line.append(". Running hot: check airflow behind the frame.");
        return line.toString();
    }
}
