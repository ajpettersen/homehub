package com.homehub.wall;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class NightDimTest {
    private static final long T = 1_000_000_000L;
    private static final int NIGHT = 23;
    private static final int DAY = 14;

    @Test
    public void parsesOnlyWellFormedMessages() {
        NightDim.Said on = NightDim.parse("night:on:8");
        assertNotNull(on);
        assertTrue(on.on);
        assertEquals(8, on.level);
        NightDim.Said off = NightDim.parse("night:off:0");
        assertNotNull(off);
        assertFalse(off.on);
        assertEquals(0, off.level);
        assertEquals(30, NightDim.parse("night:on:30").level);
        for (String bad : new String[] {null, "", "night", "night:on", "night:on:0", "night:on:31", "night:off:31",
                "night:on:-1", "night:on:8:9", "night:dim:8", "night:on: 8", "night:on:8.5", "night:on:008", "battery", "corner:12,72"}) {
            assertNull(bad, NightDim.parse(bad));
        }
    }

    @Test
    public void followsThePage() {
        NightDim.State state = new NightDim.State();
        state.heard(NightDim.parse("night:on:5"), T);
        assertEquals(5, NightDim.level(state, T, NIGHT));
        // The page decides, not the clock: a night clock that comes up at 6:30 (say, an early setting) still dims.
        assertEquals(5, NightDim.level(state, T + 1000, DAY));
        // A timer or alarm takes the night clock down: the page says off and the screen is bright.
        state.heard(NightDim.parse("night:off:5"), T + 2000);
        assertEquals(NightDim.NONE, NightDim.level(state, T + 2000, NIGHT));
    }

    @Test
    public void aTouchBrightensUntilTheNightClockComesBack() {
        NightDim.State state = new NightDim.State();
        state.heard(NightDim.parse("night:on:8"), T);
        state.lastTouch = T + 10_000;
        assertEquals(NightDim.NONE, NightDim.level(state, T + 10_000, NIGHT));
        // Still the same night clock, repeated each minute, but touched lately: bright.
        state.heard(NightDim.parse("night:on:8"), T + 60_000);
        assertEquals(NightDim.NONE, NightDim.level(state, T + 60_000, NIGHT));
        // The page woke (off), then the night clock came back: dim again at once.
        state.heard(NightDim.parse("night:off:8"), T + 11_000);
        state.heard(NightDim.parse("night:on:8"), T + 70_000);
        assertEquals(8, NightDim.level(state, T + 70_000, NIGHT));
        // A touch the page never woke for (the corner hold) brightens for 2 minutes at most.
        NightDim.State held = new NightDim.State();
        held.heard(NightDim.parse("night:on:8"), T);
        held.lastTouch = T + 1000;
        held.heard(NightDim.parse("night:on:8"), T + NightDim.PEEK_MS);
        assertEquals(NightDim.NONE, NightDim.level(held, T + NightDim.PEEK_MS, NIGHT));
        held.heard(NightDim.parse("night:on:8"), T + NightDim.PEEK_MS + 2000);
        assertEquals(8, NightDim.level(held, T + NightDim.PEEK_MS + 2000, NIGHT));
    }

    @Test
    public void switchedOffInSettingsNeverDims() {
        NightDim.State state = new NightDim.State();
        state.heard(NightDim.parse("night:off:0"), T);
        assertEquals(NightDim.NONE, NightDim.level(state, T, NIGHT));
        // Not by the clock either, once the page goes quiet.
        assertEquals(NightDim.NONE, NightDim.level(state, T + NightDim.PAGE_QUIET_MS + 1, NIGHT));
    }

    @Test
    public void aQuietPageFallsBackToTheClock() {
        NightDim.State state = new NightDim.State();
        // Nothing heard yet (an older page): the night clock's hours at the default level.
        assertEquals(NightDim.DEFAULT_LEVEL, NightDim.level(state, T, NIGHT));
        assertEquals(NightDim.NONE, NightDim.level(state, T, DAY));
        assertEquals(NightDim.NONE, NightDim.level(state, T, 6));
        assertEquals(NightDim.DEFAULT_LEVEL, NightDim.level(state, T, 22));
        assertEquals(NightDim.DEFAULT_LEVEL, NightDim.level(state, T, 5));
        // The page said off (daytime view) and then went quiet: by the clock, with its level.
        state.heard(NightDim.parse("night:off:15"), T);
        assertEquals(NightDim.NONE, NightDim.level(state, T + NightDim.PAGE_QUIET_MS, NIGHT));
        assertEquals(15, NightDim.level(state, T + NightDim.PAGE_QUIET_MS + 1, NIGHT));
        // A touch brightens for 2 minutes.
        state.lastTouch = T + NightDim.PAGE_QUIET_MS + 5000;
        assertEquals(NightDim.NONE, NightDim.level(state, state.lastTouch + NightDim.PEEK_MS - 1, NIGHT));
        assertEquals(15, NightDim.level(state, state.lastTouch + NightDim.PEEK_MS, NIGHT));
    }

    @Test
    public void tellsWhenTheSettingChanged() {
        NightDim.State state = new NightDim.State();
        assertFalse(state.heard(NightDim.parse("night:off:8"), T));
        assertTrue(state.heard(NightDim.parse("night:off:0"), T + 1));
        assertTrue(state.heard(NightDim.parse("night:on:3"), T + 2));
        assertFalse(state.heard(NightDim.parse("night:on:3"), T + 3));
    }

    @Test
    public void nightHoursMatchThePage() {
        for (int hour = 0; hour < 24; hour++) assertEquals("hour " + hour, hour >= 22 || hour < 6, NightDim.isNight(hour));
    }
}
