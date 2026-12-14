package com.homehub.wall;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ColoringPrintTest {
    private static final String HOST = "homehub.example.com";
    private static final String ID = "0123456789abcdef0123456789abcdef";

    @Test
    public void onlyHomeHubPageIds() {
        assertTrue(ColoringPrint.validId(ID));
        assertFalse(ColoringPrint.validId(null));
        assertFalse(ColoringPrint.validId(""));
        assertFalse(ColoringPrint.validId(ID.toUpperCase()));
        assertFalse(ColoringPrint.validId(ID + "0"));
        assertFalse(ColoringPrint.validId("../../../../../etc/passwd/abcdef"));
        assertFalse(ColoringPrint.validId("https://evil.example/x.png?aaaaaa"));
    }

    @Test
    public void fetchesOnlyFromHomeHub() {
        assertEquals("https://homehub.example.com/api/kiosk/coloring/" + ID + ".png", ColoringPrint.pageUrl(HOST, ID));
    }

    @Test(expected = IllegalArgumentException.class)
    public void refusesABadIdForTheAddress() {
        ColoringPrint.pageUrl(HOST, "../x");
    }

    @Test
    public void knowsWhenTheScreenIsHomeHub() {
        assertTrue(ColoringPrint.isHomeHubUrl("https://homehub.example.com/kiosk?app=wall", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl("http://homehub.example.com/kiosk", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl("https://homehub.example.com.evil.io/kiosk", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl("https://evil.io/?homehub.example.com", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl("https://homehub.example.com:8443/kiosk", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl("https://x@homehub.example.com/kiosk", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl("about:blank", HOST));
        assertFalse(ColoringPrint.isHomeHubUrl(null, HOST));
    }

    @Test
    public void checksThePngSignature() {
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0};
        assertTrue(ColoringPrint.isPng(png, png.length));
        assertFalse(ColoringPrint.isPng("<html>hello</html>".getBytes(), 18));
        assertFalse(ColoringPrint.isPng(png, 8));
        assertFalse(ColoringPrint.isPng(null, 0));
    }

    @Test
    public void decodesOnlyPageSizedPictures() {
        assertTrue(ColoringPrint.sizeOk(1024, 1536));
        assertTrue(ColoringPrint.sizeOk(4096, 4096));
        assertFalse(ColoringPrint.sizeOk(4097, 100));
        assertFalse(ColoringPrint.sizeOk(100, 50000));
        assertFalse(ColoringPrint.sizeOk(-1, -1));
        assertFalse(ColoringPrint.sizeOk(0, 10));
    }

    @Test
    public void fitsThePictureWithoutStretching() {
        // 1024×1536 on a 540×720 area: height-limited at 0.46875, centered across.
        assertArrayEquals(new float[] {30f, 0f, 510f, 720f}, ColoringPrint.fit(1024, 1536, 0f, 0f, 540f, 720f), 0.01f);
        // A wide box: centered left to right.
        assertArrayEquals(new float[] {268f, 10f, 332f, 106f}, ColoringPrint.fit(2, 3, 0f, 10f, 600f, 96f), 0.01f);
        // Nonsense sizes draw nothing.
        assertArrayEquals(new float[] {5f, 5f, 5f, 5f}, ColoringPrint.fit(0, 3, 5f, 5f, 10f, 10f), 0f);
    }

    @Test
    public void limitsHowOftenItPrints() {
        ColoringPrint.Limiter limiter = new ColoringPrint.Limiter(2, 1000);
        assertTrue(limiter.take(0));
        assertTrue(limiter.take(10));
        assertFalse(limiter.take(500));
        assertTrue(limiter.take(1000));
        assertFalse(limiter.take(1009));
        assertTrue(limiter.take(1010));
    }
}
