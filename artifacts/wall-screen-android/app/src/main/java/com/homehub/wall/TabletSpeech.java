package com.homehub.wall;

import java.util.ArrayDeque;
import java.util.List;

/**
 * The rules for Homie's voice on the tablet itself (app 12; TabletVoice does the speaking). Android's WebView
 * has no speechSynthesis, so the wall screen page asks the app to speak over its private message channel
 * (MainActivity.offerChannel: posted to HomeHub's main frame only, and only to HomeHub's own address; the
 * page takes it only from a message with no source window). Plain Java, no Android classes, so
 * TabletSpeechTest runs it on the JVM.
 *
 * The page sends (home-hub-web lib/wallAppSpeech.ts has the other side):
 *   "tts:hello"                      answered with "ready"
 *   "tts:speak:ID:RATE:TEXT"         ID 1–24 of A–Z a–z 0–9 _ -; RATE 0.5–2 ("1.1"); TEXT plain words, 1–500
 *   "tts:stop"                       stops what's being said and drops anything waiting
 * and gets back:
 *   "tts:ready:ENGINE:1|0"           the engine's package name, and whether an English voice that needs no
 *                                    network is installed (0: the page keeps using HomeHub's OpenAI voice)
 *   "tts:start:ID", "tts:done:ID"    the first sound, and the last sound played
 *   "tts:error:ID:CODE"              not_ready, busy, too_many, engine or stopped
 */
final class TabletSpeech {
    private TabletSpeech() {}

    static final String PREFIX = "tts:";
    /** The longest line (the page clips its lines to 450 characters, as the server does). */
    static final int MAX_TEXT = 500;
    /** "tts:speak:" + id + ":" + rate + ":" + text, with room to spare. */
    static final int MAX_MESSAGE = 600;
    static final float MIN_RATE = 0.5f;
    static final float MAX_RATE = 2.0f;
    /** Lines a minute, whatever asks: a whole conversation is a few. */
    static final int PER_MINUTE = 30;
    /** Lines queued or being said at once (the page sends one at a time). */
    static final int MAX_WAITING = 3;

    enum Kind { HELLO, SPEAK, STOP }

    /** A page message, checked. */
    static final class Command {
        final Kind kind;
        final String id;
        final float rate;
        final String text;

        Command(Kind kind, String id, float rate, String text) {
            this.kind = kind;
            this.id = id;
            this.rate = rate;
            this.text = text;
        }
    }

    /** A page message about speech, checked; null for anything else or anything malformed. */
    static Command parse(String data) {
        if (data == null || data.length() > MAX_MESSAGE || !data.startsWith(PREFIX)) return null;
        String rest = data.substring(PREFIX.length());
        if (rest.equals("hello")) return new Command(Kind.HELLO, null, 0, null);
        if (rest.equals("stop")) return new Command(Kind.STOP, null, 0, null);
        if (!rest.startsWith("speak:")) return null;
        rest = rest.substring("speak:".length());
        int idEnd = rest.indexOf(':');
        if (idEnd < 0) return null;
        String id = rest.substring(0, idEnd);
        if (!validId(id)) return null;
        int rateEnd = rest.indexOf(':', idEnd + 1);
        if (rateEnd < 0) return null;
        float rate = parseRate(rest.substring(idEnd + 1, rateEnd));
        if (Float.isNaN(rate)) return null;
        String text = cleanText(rest.substring(rateEnd + 1));
        if (text == null) return null;
        return new Command(Kind.SPEAK, id, rate, text);
    }

    static boolean validId(String id) {
        if (id == null || id.isEmpty() || id.length() > 24) return false;
        for (int i = 0; i < id.length(); i++) {
            char c = id.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
            if (!ok) return false;
        }
        return true;
    }

    /** "1", "1.1" or "0.95", between 0.5 and 2; NaN for anything else. */
    static float parseRate(String raw) {
        if (raw == null || raw.isEmpty() || raw.length() > 4) return Float.NaN;
        if (raw.charAt(0) < '0' || raw.charAt(0) > '9') return Float.NaN;
        if (raw.length() > 1) {
            if (raw.charAt(1) != '.' || raw.length() < 3) return Float.NaN;
            for (int i = 2; i < raw.length(); i++) {
                if (raw.charAt(i) < '0' || raw.charAt(i) > '9') return Float.NaN;
            }
        }
        float rate = Float.parseFloat(raw);
        return rate < MIN_RATE || rate > MAX_RATE ? Float.NaN : rate;
    }

    /**
     * Plain words only: control characters and angle brackets (an engine could read markup as SSML) become
     * spaces, invisible format characters (zero-width and the like) are dropped, runs of space become one.
     * Null when there's nothing to say or it's too long.
     */
    static String cleanText(String raw) {
        if (raw == null || raw.length() > MAX_TEXT) return null;
        StringBuilder out = new StringBuilder(raw.length());
        boolean space = false;
        for (int i = 0; i < raw.length(); ) {
            int c = raw.codePointAt(i);
            i += Character.charCount(c);
            // Zero-width and other invisible format characters (Cf) are dropped, as the page and server do.
            if (Character.getType(c) == Character.FORMAT) continue;
            boolean blank = c < 0x20 || c == 0x7f || c == '<' || c == '>' || c == 0x2028 || c == 0x2029 || Character.isWhitespace(c);
            if (blank) {
                space = out.length() > 0;
                continue;
            }
            if (space) out.append(' ');
            space = false;
            out.appendCodePoint(c);
        }
        return out.length() == 0 ? null : out.toString();
    }

    /** An engine's package name for the page: letters, digits, dots, dashes and underscores, else "none". */
    static String engineName(String raw) {
        if (raw == null || raw.isEmpty() || raw.length() > 64) return "none";
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
            if (!ok) return "none";
        }
        return raw;
    }

    static String ready(String engine, boolean voice) {
        return PREFIX + "ready:" + engineName(engine) + ":" + (voice ? "1" : "0");
    }

    static String started(String id) {
        return PREFIX + "start:" + id;
    }

    static String done(String id) {
        return PREFIX + "done:" + id;
    }

    static String error(String id, String code) {
        return PREFIX + "error:" + id + ":" + code;
    }

    // --- Which installed voice ---

    /** What Android says about one voice (android.speech.tts.Voice), without the Android class. */
    static final class VoiceInfo {
        final String name;
        final String language;
        final String country;
        final int quality;
        final int latency;
        final boolean network;
        final boolean installed;

        VoiceInfo(String name, String language, String country, int quality, int latency, boolean network, boolean installed) {
            this.name = name == null ? "" : name;
            this.language = language == null ? "" : language;
            this.country = country == null ? "" : country;
            this.quality = quality;
            this.latency = latency;
            this.network = network;
            this.installed = installed;
        }
    }

    /**
     * The best English voice that is installed and needs no network (the words stay on the tablet, and it
     * works offline), or -1 when there's none. The tablet's own country first when its language is English,
     * else the US; then the best quality, the lowest latency, a "-local" name (Google's offline voices), and
     * the name, so the same voice is picked every time. ISO 639 "eng" counts as English too.
     */
    static int pick(List<VoiceInfo> voices, String deviceLanguage, String deviceCountry) {
        if (voices == null) return -1;
        boolean englishDevice = isEnglish(deviceLanguage);
        String country = englishDevice && deviceCountry != null && !deviceCountry.isEmpty() ? deviceCountry : "US";
        int best = -1;
        for (int i = 0; i < voices.size(); i++) {
            VoiceInfo voice = voices.get(i);
            if (voice == null || voice.network || !voice.installed || !isEnglish(voice.language)) continue;
            if (best < 0 || better(voice, voices.get(best), country)) best = i;
        }
        return best;
    }

    private static boolean isEnglish(String language) {
        return "en".equalsIgnoreCase(language) || "eng".equalsIgnoreCase(language);
    }

    private static boolean sameCountry(VoiceInfo voice, String country) {
        return voice.country.equalsIgnoreCase(country) || (country.equals("US") && voice.country.equalsIgnoreCase("USA"));
    }

    private static boolean better(VoiceInfo a, VoiceInfo b, String country) {
        boolean aHere = sameCountry(a, country);
        boolean bHere = sameCountry(b, country);
        if (aHere != bHere) return aHere;
        if (a.quality != b.quality) return a.quality > b.quality;
        if (a.latency != b.latency) return a.latency < b.latency;
        boolean aLocal = a.name.endsWith("-local");
        boolean bLocal = b.name.endsWith("-local");
        if (aLocal != bLocal) return aLocal;
        return a.name.compareTo(b.name) < 0;
    }

    // --- At most PER_MINUTE lines a minute ---

    static final class Window {
        private final int limit;
        private final long windowMs;
        private final ArrayDeque<Long> times = new ArrayDeque<>();

        Window(int limit, long windowMs) {
            this.limit = limit;
            this.windowMs = windowMs;
        }

        /** Counts one line now if it fits; false (and nothing counted) when the minute is full. */
        boolean take(long now) {
            while (!times.isEmpty() && now - times.peekFirst() >= windowMs) times.pollFirst();
            if (times.size() >= limit) return false;
            times.addLast(now);
            return true;
        }
    }
}
