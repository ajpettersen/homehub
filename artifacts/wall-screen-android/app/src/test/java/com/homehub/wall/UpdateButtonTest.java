package com.homehub.wall;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class UpdateButtonTest {
    private static final long HOUR = 60L * 60 * 1000;
    private static final long MINUTE = 60L * 1000;
    private static final long NOW = 1_800_000_000_000L;

    @Test
    public void showsOnlyWhileSomethingNewerIsPublished() {
        assertEquals("Update to v9", UpdateButton.label(160, 150, "wall-app-v9"));
        // Installed (the app restarts as the newer version): gone.
        assertNull(UpdateButton.label(160, 160, "wall-app-v9"));
        // A check that found the same or an older version: gone.
        assertNull(UpdateButton.label(150, 160, "wall-app-v8"));
        // Never checked yet.
        assertNull(UpdateButton.label(0, 160, ""));
    }

    @Test
    public void saysWhichReleaseWhenTheVersionFileDoes() {
        assertEquals("Update to v12", UpdateButton.label(200, 150, "v12"));
        // Version files from before the release name was added (v8 and older): plain words.
        assertEquals("Update app", UpdateButton.label(160, 150, ""));
        assertEquals("Update app", UpdateButton.label(160, 150, null));
    }

    @Test
    public void releaseNamesAreShortAndPlain() {
        assertEquals("v9", UpdateButton.release("wall-app-v9"));
        assertEquals("v9", UpdateButton.release(" v9 "));
        assertEquals("", UpdateButton.release("wall-app-v9-beta"));
        assertEquals("", UpdateButton.release("v12345"));
        assertEquals("", UpdateButton.release("Update now! Tap here"));
        assertEquals("", UpdateButton.release("main"));
        assertEquals("", UpdateButton.release(null));
    }

    @Test
    public void checksAboutEverySixHours() {
        assertFalse(UpdateButton.due(NOW, NOW - 5 * HOUR, false));
        assertTrue(UpdateButton.due(NOW, NOW - 6 * HOUR, false));
        assertTrue(UpdateButton.due(NOW, NOW - 30 * HOUR, false));
        // Never checked.
        assertTrue(UpdateButton.due(NOW, 0, false));
    }

    @Test
    public void startAndWakeCheckUnlessOneJustRan() {
        assertTrue(UpdateButton.due(NOW, NOW - 2 * HOUR, true));
        assertTrue(UpdateButton.due(NOW, NOW - 10 * MINUTE, true));
        assertFalse(UpdateButton.due(NOW, NOW - 3 * MINUTE, true));
    }

    @Test
    public void aClockThatWentBackChecksNow() {
        assertTrue(UpdateButton.due(NOW, NOW + 3 * HOUR, false));
        assertTrue(UpdateButton.due(NOW, NOW + 3 * HOUR, true));
    }
}
