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
    public void warnsAt113AndClearsBelow111() {
        assertFalse(BatteryHeat.hot(false, 449)); // 112.8 °F
        assertTrue(BatteryHeat.hot(false, 450)); // 113 °F
        // Hovering between the two lines keeps whatever is showing.
        assertTrue(BatteryHeat.hot(true, 440)); // 111.2 °F
        assertFalse(BatteryHeat.hot(false, 440));
        // Back below 111 °F: it goes away (it used to wait for 107 °F).
        assertFalse(BatteryHeat.hot(true, 438)); // 110.84 °F
        assertFalse(BatteryHeat.hot(true, 430)); // 109.4 °F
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

    @Test
    public void followsAParentsWarningTemperature() {
        assertFalse(BatteryHeat.hot(false, 411, 106)); // 105.98 °F
        assertTrue(BatteryHeat.hot(false, 412, 106)); // 106.16 °F
        assertTrue(BatteryHeat.hot(true, 400, 106)); // 104 °F: not below 104
        assertFalse(BatteryHeat.hot(true, 399, 106)); // 103.82 °F
        assertEquals(113.0, BatteryHeat.warnOrDefault(113), 0);
        assertEquals(104.0, BatteryHeat.warnOrDefault(104), 0);
        assertEquals(113.0, BatteryHeat.warnOrDefault(103), 0);
        assertEquals(113.0, BatteryHeat.warnOrDefault(123), 0);
        assertEquals(113.0, BatteryHeat.warnOrDefault(110.5), 0);
        assertEquals(113.0, BatteryHeat.warnOrDefault(Double.NaN), 0);
        assertEquals("Battery 106 °F · 80% · charging. Running hot: check airflow behind the frame.",
                BatteryHeat.statusLine(412, 80, "charging", 106));
    }

    @Test
    public void whatThePageReads() {
        assertEquals("{\"temperatureF\":97.0,\"percent\":100,\"charging\":\"charging\"}", BatteryHeat.bridgeJson(361, 100, "charging"));
        assertEquals("{\"temperatureF\":113.0}", BatteryHeat.bridgeJson(450, -1, ""));
        assertEquals("{\"temperatureF\":113.0}", BatteryHeat.bridgeJson(450, 101, "\"},\"x\":\""));
        assertEquals("", BatteryHeat.bridgeJson(BatteryHeat.UNKNOWN, 50, "charging"));
        assertEquals("charging", BatteryHeat.chargingCode(2, 1));
        assertEquals("full", BatteryHeat.chargingCode(5, 1));
        assertEquals("not_charging", BatteryHeat.chargingCode(4, 1));
        assertEquals("not_charging", BatteryHeat.chargingCode(3, 1));
        assertEquals("on_battery", BatteryHeat.chargingCode(3, 0));
        assertEquals("", BatteryHeat.chargingCode(1, 0));
    }
}
