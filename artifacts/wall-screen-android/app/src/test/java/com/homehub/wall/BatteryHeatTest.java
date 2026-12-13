package com.homehub.wall;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class BatteryHeatTest {
    @Test
    public void convertsTenthsOfCelsiusToFahrenheit() {
        assertEquals(32.0, BatteryHeat.fahrenheit(0), 1e-9);
        assertEquals(212.0, BatteryHeat.fahrenheit(1000), 1e-9);
        assertEquals(113.0, BatteryHeat.fahrenheit(450), 1e-9);
        assertEquals(97, BatteryHeat.roundedFahrenheit(361)); // 36.1 °C = 96.98 °F
        assertEquals(-40, BatteryHeat.roundedFahrenheit(-400));
    }

    @Test
    public void warnsAt113AndClearsOnlyBelow107() {
        assertFalse(BatteryHeat.hot(false, 449)); // 112.8 °F
        assertTrue(BatteryHeat.hot(false, 450)); // 113 °F
        // Hovering between the two lines keeps whatever is showing.
        assertTrue(BatteryHeat.hot(true, 430)); // 109.4 °F
        assertFalse(BatteryHeat.hot(false, 430));
        assertTrue(BatteryHeat.hot(true, 417)); // 107.06 °F
        assertFalse(BatteryHeat.hot(true, 416)); // 106.88 °F
    }

    @Test
    public void noReadingChangesNothing() {
        assertTrue(BatteryHeat.hot(true, BatteryHeat.UNKNOWN));
        assertFalse(BatteryHeat.hot(false, BatteryHeat.UNKNOWN));
        assertFalse(BatteryHeat.known(BatteryHeat.UNKNOWN));
    }

    @Test
    public void wordsForTheScreen() {
        assertEquals("Tablet is running hot (115 °F) — check airflow behind the frame", BatteryHeat.warning(461));
        assertEquals("Battery 97 °F · 100% · charging (USB)", BatteryHeat.statusLine(361, 100, "charging (USB)"));
        assertEquals("Battery temperature unknown", BatteryHeat.statusLine(BatteryHeat.UNKNOWN, -1, ""));
        assertEquals("Battery 113 °F · 80% · charging. Running hot: check airflow behind the frame.",
                BatteryHeat.statusLine(450, 80, "charging"));
    }
}
