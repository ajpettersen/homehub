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

    private static UpdateButton.Panel panel(UpdateButton.Phase phase, String label, String problem, boolean pinned) {
        return UpdateButton.panel(phase, label, problem, pinned, "This is v8");
    }

    @Test
    public void theButtonSaysWhatsHappening() {
        assertEquals("Update to v9", panel(UpdateButton.Phase.READY, "Update to v9", null, false).button);
        assertTrue(panel(UpdateButton.Phase.READY, "Update to v9", null, false).enabled);
        assertNull(panel(UpdateButton.Phase.READY, "Update to v9", null, false).line);
        assertEquals("Checking…", panel(UpdateButton.Phase.CHECKING, "Update to v9", null, false).button);
        assertEquals("Downloading…", panel(UpdateButton.Phase.DOWNLOADING, "Update to v9", null, false).button);
        assertFalse(panel(UpdateButton.Phase.DOWNLOADING, "Update to v9", null, false).enabled);
        UpdateButton.Panel installing = panel(UpdateButton.Phase.INSTALLING, "Update to v9", null, false);
        assertEquals("Installing…", installing.button);
        assertEquals(UpdateButton.APPROVE, installing.line);
        assertEquals("This is v8", installing.version);
    }

    @Test
    public void failuresShowInPlainWordsWithTryAgain() {
        UpdateButton.Panel failed = panel(UpdateButton.Phase.PROBLEM, "Update to v9", "The download isn't signed with this app's key. Nothing was installed.", false);
        assertEquals("Try again", failed.button);
        assertTrue(failed.enabled);
        assertEquals("The download isn't signed with this app's key. Nothing was installed.", failed.line);
        assertEquals("That didn't work.", panel(UpdateButton.Phase.PROBLEM, "Update to v9", "", false).line);
    }

    @Test
    public void pinnedSaysToUnpinBeforeAndAfterATap() {
        assertEquals(UpdateButton.UNPIN, panel(UpdateButton.Phase.READY, "Update to v9", null, true).line);
        assertEquals("Update to v9", panel(UpdateButton.Phase.READY, "Update to v9", null, true).button);
        UpdateButton.Panel tapped = panel(UpdateButton.Phase.PINNED, "Update to v9", null, true);
        assertEquals("Try again", tapped.button);
        assertEquals(UpdateButton.UNPIN, tapped.line);
    }

    @Test
    public void installPermissionGetsItsOwnButton() {
        UpdateButton.Panel allow = panel(UpdateButton.Phase.PERMISSION, "Update to v9", null, false);
        assertEquals("Open setting", allow.button);
        assertEquals(UpdateButton.ALLOW, allow.line);
    }

    @Test
    public void everythingGoesOnceNothingIsNewer() {
        // Installed, or a check found nothing newer: no button, no message, even after a failure.
        assertNull(panel(UpdateButton.Phase.READY, null, null, false));
        assertNull(panel(UpdateButton.Phase.PROBLEM, null, "The update was cancelled.", false));
        assertNull(panel(UpdateButton.Phase.PERMISSION, null, null, false));
        // Mid-download the check behind it may already say so; the button stays until the outcome.
        assertEquals("Downloading…", panel(UpdateButton.Phase.DOWNLOADING, null, null, false).button);
    }

    @Test
    public void installedVersionAtAGlance() {
        assertEquals("This is v9", UpdateButton.installedLine("v9", "1.0.160"));
        assertEquals("This is 1.0.160", UpdateButton.installedLine("", "1.0.160"));
        assertEquals("This is 1.0.160", UpdateButton.installedLine("not a release", "1.0.160"));
        assertEquals("", UpdateButton.installedLine("", null));
    }

    @Test
    public void cornerSpotFromThePage() {
        org.junit.Assert.assertArrayEquals(new int[] {60, 168}, UpdateButton.cornerSpot("corner:60,168"));
        org.junit.Assert.assertArrayEquals(new int[] {12, 72}, UpdateButton.cornerSpot("corner:12,72"));
        // Never into the corner held for the status screen, never far from the top-right, only whole numbers.
        assertNull(UpdateButton.cornerSpot("corner:12,40"));
        assertNull(UpdateButton.cornerSpot("corner:900,100"));
        assertNull(UpdateButton.cornerSpot("corner:-1,100"));
        assertNull(UpdateButton.cornerSpot("corner:12.5,100"));
        assertNull(UpdateButton.cornerSpot("corner:12,100,3"));
        assertNull(UpdateButton.cornerSpot("corner:,"));
        assertNull(UpdateButton.cornerSpot("warn:113"));
        assertNull(UpdateButton.cornerSpot(null));
    }
}
