package com.homehub.wall;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.Test;

public class TabletSpeechTest {
    private static final int VERY_HIGH = 500;
    private static final int HIGH = 400;
    private static final int NORMAL = 300;
    private static final int LOW_LATENCY = 200;
    private static final int NORMAL_LATENCY = 300;

    @Test
    public void readsHelloStopAndSpeak() {
        assertEquals(TabletSpeech.Kind.HELLO, TabletSpeech.parse("tts:hello").kind);
        assertEquals(TabletSpeech.Kind.STOP, TabletSpeech.parse("tts:stop").kind);
        TabletSpeech.Command speak = TabletSpeech.parse("tts:speak:a1:1.1:Timer set for 10 minutes.");
        assertNotNull(speak);
        assertEquals(TabletSpeech.Kind.SPEAK, speak.kind);
        assertEquals("a1", speak.id);
        assertEquals(1.1f, speak.rate, 1e-6);
        assertEquals("Timer set for 10 minutes.", speak.text);
    }

    @Test
    public void textMayHoldColons() {
        TabletSpeech.Command speak = TabletSpeech.parse("tts:speak:x_9-Z:0.95:It's 5:30 PM: time to go.");
        assertNotNull(speak);
        assertEquals("It's 5:30 PM: time to go.", speak.text);
        assertEquals(0.95f, speak.rate, 1e-6);
    }

    @Test
    public void refusesAnythingMalformed() {
        String longId = "abcdefghijklmnopqrstuvwxy"; // 25
        for (String bad : new String[] {
                null, "", "tts", "tts:", "tts:helloo", "tts:Hello", "tts:speak", "tts:speak:", "tts:speak:a1",
                "tts:speak:a1:1.1", "tts:speak::1.1:Hi", "tts:speak:a b:1.1:Hi", "tts:speak:a.1:1.1:Hi",
                "tts:speak:" + longId + ":1:Hi", "tts:speak:a1:fast:Hi", "tts:speak:a1:3:Hi", "tts:speak:a1:0.4:Hi",
                "tts:speak:a1:1.:Hi", "tts:speak:a1:10:Hi", "tts:speak:a1:-1:Hi", "tts:speak:a1:1.105:Hi",
                "tts:speak:a1:1e0:Hi", "tts:speak:a1:1.1:", "tts:speak:a1:1.1:   ", "tts:speak:a1:1.1:<>",
                "battery", "night:on:8", "speak:a1:1:Hi", " tts:stop"}) {
            assertNull(String.valueOf(bad), TabletSpeech.parse(bad));
        }
    }

    @Test
    public void textIsPlainAndAtMost500() {
        StringBuilder five = new StringBuilder();
        for (int i = 0; i < 500; i++) five.append('a');
        assertNotNull(TabletSpeech.parse("tts:speak:a:1:" + five));
        assertNull("501 characters", TabletSpeech.parse("tts:speak:a:1:" + five + "a"));
        // Markup can't reach the engine (some read SSML), nor control characters.
        assertEquals("speak Hi /speak", TabletSpeech.cleanText("<speak>Hi</speak>"));
        assertEquals("one two three", TabletSpeech.cleanText("  one\n\ttwo\u0000\u2028three  "));
        assertNull(TabletSpeech.cleanText("\n \u0007 "));
        assertNull(TabletSpeech.cleanText(null));
        // Zero-width and other invisible format characters are dropped, so they can't split a word.
        assertEquals("flag this", TabletSpeech.cleanText("fl\u200Bag\u00AD th\u2060is\uFEFF"));
        assertEquals("abc", TabletSpeech.cleanText("a\u202Eb\u200Dc"));
        assertEquals("ok", TabletSpeech.cleanText("o\uDB40\uDC41k"));
        assertNull(TabletSpeech.cleanText("\u200B\u200C"));
        assertEquals("smile \uD83D\uDE00", TabletSpeech.cleanText("smile \uD83D\uDE00"));
        assertEquals("Homie's café — 72°F, ½ cup.", TabletSpeech.cleanText("Homie's café — 72°F, ½ cup."));
    }

    @Test
    public void ratesAreSmallDecimals() {
        assertEquals(1f, TabletSpeech.parseRate("1"), 1e-6);
        assertEquals(0.5f, TabletSpeech.parseRate("0.5"), 1e-6);
        assertEquals(2f, TabletSpeech.parseRate("2.0"), 1e-6);
        assertTrue(Float.isNaN(TabletSpeech.parseRate("2.01")));
        assertTrue(Float.isNaN(TabletSpeech.parseRate(".5")));
        assertTrue(Float.isNaN(TabletSpeech.parseRate("NaN")));
        assertTrue(Float.isNaN(TabletSpeech.parseRate("")));
    }

    @Test
    public void eventsForThePage() {
        assertEquals("tts:ready:com.google.android.tts:1", TabletSpeech.ready("com.google.android.tts", true));
        assertEquals("tts:ready:none:0", TabletSpeech.ready(null, false));
        assertEquals("tts:ready:none:0", TabletSpeech.ready("evil:engine", false));
        assertEquals("tts:start:a1", TabletSpeech.started("a1"));
        assertEquals("tts:done:a1", TabletSpeech.done("a1"));
        assertEquals("tts:error:a1:busy", TabletSpeech.error("a1", "busy"));
    }

    private static TabletSpeech.VoiceInfo voice(String name, String language, String country, int quality, int latency, boolean network, boolean installed) {
        return new TabletSpeech.VoiceInfo(name, language, country, quality, latency, network, installed);
    }

    @Test
    public void picksTheBestOfflineEnglishVoice() {
        List<TabletSpeech.VoiceInfo> voices = Arrays.asList(
                voice("en-us-x-iom-network", "en", "US", VERY_HIGH, NORMAL_LATENCY, true, true),
                voice("en-us-x-tpd-local", "en", "US", HIGH, NORMAL_LATENCY, false, true),
                voice("en-us-x-iol-local", "en", "US", VERY_HIGH, NORMAL_LATENCY, false, false), // not downloaded
                voice("en-us-x-tpf-local", "en", "US", VERY_HIGH, NORMAL_LATENCY, false, true),
                voice("en-gb-x-gba-local", "en", "GB", VERY_HIGH, LOW_LATENCY, false, true),
                voice("fr-fr-x-frc-local", "fr", "FR", VERY_HIGH, LOW_LATENCY, false, true));
        assertEquals(3, TabletSpeech.pick(voices, "en", "US"));
        // A tablet set to British English gets the British voice.
        assertEquals(4, TabletSpeech.pick(voices, "en", "GB"));
        // A tablet in another language still speaks English (HomeHub's lines are English), US first.
        assertEquals(3, TabletSpeech.pick(voices, "fr", "FR"));
    }

    @Test
    public void neverPicksANetworkVoice() {
        List<TabletSpeech.VoiceInfo> voices = Arrays.asList(
                voice("en-us-x-iom-network", "en", "US", VERY_HIGH, LOW_LATENCY, true, true),
                voice("en-us-x-iob-local", "en", "US", NORMAL, NORMAL_LATENCY, false, false),
                voice("es-us-x-esd-local", "es", "US", VERY_HIGH, LOW_LATENCY, false, true));
        assertEquals(-1, TabletSpeech.pick(voices, "en", "US"));
        assertEquals(-1, TabletSpeech.pick(new ArrayList<>(), "en", "US"));
        assertEquals(-1, TabletSpeech.pick(null, "en", "US"));
    }

    @Test
    public void tiesGoToLowLatencyThenLocalNamesThenTheName() {
        List<TabletSpeech.VoiceInfo> voices = Arrays.asList(
                voice("en-US-language", "en", "US", HIGH, NORMAL_LATENCY, false, true),
                voice("en-us-x-sfg-local", "en", "US", HIGH, NORMAL_LATENCY, false, true),
                voice("en-us-x-aaa-local", "en", "US", HIGH, NORMAL_LATENCY, false, true));
        assertEquals(2, TabletSpeech.pick(voices, "en", "US"));
        List<TabletSpeech.VoiceInfo> faster = new ArrayList<>(voices);
        faster.add(voice("en-US-fast", "eng", "USA", HIGH, LOW_LATENCY, false, true));
        assertEquals(3, TabletSpeech.pick(faster, "en", "US"));
    }

    @Test
    public void atMostThirtyLinesAMinute() {
        TabletSpeech.Window window = new TabletSpeech.Window(TabletSpeech.PER_MINUTE, 60_000);
        long t = 1_000_000L;
        for (int i = 0; i < TabletSpeech.PER_MINUTE; i++) assertTrue(window.take(t + i));
        assertFalse(window.take(t + 1_000));
        assertFalse("a refused line isn't counted", window.take(t + 59_999));
        assertTrue("the first slot frees after a minute", window.take(t + 60_000));
        assertFalse(window.take(t + 60_000));
    }
}
