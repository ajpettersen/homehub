package com.homehub.wall;

import java.net.URI;
import java.util.ArrayDeque;

/**
 * The plain rules behind printing a coloring page (ColoringPrinter), kept free
 * of Android so they're unit tested: which ids are accepted, the only address
 * a page is fetched from, what counts as a PNG, how the picture fits the
 * paper, and how often the page may ask to print.
 */
final class ColoringPrint {
    /** A real page is a few hundred KB. */
    static final int MAX_BYTES = 4 * 1024 * 1024;
    /** Prints the page may start in WINDOW_MS. */
    static final int MAX_PRINTS = 10;
    static final long WINDOW_MS = 10 * 60_000L;
    /** A print that never reported back stops blocking the next one after this. */
    static final long STUCK_MS = 5 * 60_000L;

    private ColoringPrint() {}

    /** HomeHub's own page ids: 32 lowercase hex characters, nothing else. */
    static boolean validId(String id) {
        if (id == null || id.length() != 32) return false;
        for (int i = 0; i < id.length(); i++) {
            char c = id.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
        return true;
    }

    /** The only address a page is ever fetched from: HomeHub's own, built here from a checked id. */
    static String pageUrl(String host, String id) {
        if (!validId(id)) throw new IllegalArgumentException("Not a coloring page id");
        return "https://" + host + "/api/kiosk/coloring/" + id + ".png";
    }

    /** Whether the WebView is showing HomeHub itself (https, exactly the app's host). */
    static boolean isHomeHubUrl(String url, String host) {
        if (url == null) return false;
        try {
            URI uri = new URI(url);
            return "https".equals(uri.getScheme()) && host.equals(uri.getHost()) && uri.getPort() == -1 && uri.getUserInfo() == null;
        } catch (Exception e) {
            return false;
        }
    }

    /** Largest side of a picture the app will decode (a page is 1024×1536). */
    static final int MAX_SIDE = 4096;

    static boolean sizeOk(int width, int height) {
        return width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE;
    }

    static boolean isPng(byte[] bytes, int length) {
        byte[] magic = {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
        if (bytes == null || length < magic.length + 1) return false;
        for (int i = 0; i < magic.length; i++) if (bytes[i] != magic[i]) return false;
        return true;
    }

    /**
     * Where a picture of width × height goes inside a box, as large as it
     * fits without stretching, centered: {left, top, right, bottom}.
     */
    static float[] fit(int width, int height, float left, float top, float boxWidth, float boxHeight) {
        if (width <= 0 || height <= 0 || boxWidth <= 0 || boxHeight <= 0) return new float[] {left, top, left, top};
        float scale = Math.min(boxWidth / width, boxHeight / height);
        float w = width * scale;
        float h = height * scale;
        float x = left + (boxWidth - w) / 2f;
        float y = top + (boxHeight - h) / 2f;
        return new float[] {x, y, x + w, y + h};
    }

    /** At most `limit` in any `windowMs`. Not thread-safe: callers synchronize. */
    static final class Limiter {
        private final int limit;
        private final long windowMs;
        private final ArrayDeque<Long> times = new ArrayDeque<>();

        Limiter(int limit, long windowMs) {
            this.limit = limit;
            this.windowMs = windowMs;
        }

        boolean take(long now) {
            while (!times.isEmpty() && now - times.peekFirst() >= windowMs) times.pollFirst();
            if (times.size() >= limit) return false;
            times.addLast(now);
            return true;
        }
    }
}
