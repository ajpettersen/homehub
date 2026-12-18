package com.homehub.wall;

import android.content.Context;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.os.Handler;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Homie's voice on the tablet itself (app 12): Android's own text-to-speech, for the wall screen page, which
 * can't speak by itself (Android's WebView has no speechSynthesis). The only way in is the page's private
 * message channel (MainActivity.onPageMessage; the message rules are in TabletSpeech): nothing else in the app
 * speaks through it, and nothing is said while the wall screen isn't showing HomeHub.
 *
 * Google's engine when it's installed (else the tablet's default), with the best English voice that needs no
 * network, so the words stay on the tablet. One queue: a stop ends what's being said and drops whatever
 * waits. At most TabletSpeech.PER_MINUTE lines a minute and MAX_WAITING at once. It plays as media, so the
 * status screen's tablet-sound slider sets its loudness, like the page's own sound. All calls and events are
 * on the main thread; events go back through `events` (the page's current channel).
 */
final class TabletVoice {
    interface Events {
        void send(String message);
    }

    private static final String GOOGLE_ENGINE = "com.google.android.tts";

    private final Handler main;
    private final Events events;
    private TextToSpeech tts;
    /** Init finished (well or not). */
    private boolean initialized;
    /** An English voice that needs no network is set. */
    private boolean hasVoice;
    private String engine = "none";
    /** Lines handed to the engine and not yet done, stopped or failed. */
    private final LinkedHashSet<String> waiting = new LinkedHashSet<>();
    private final TabletSpeech.Window window = new TabletSpeech.Window(TabletSpeech.PER_MINUTE, 60_000);

    TabletVoice(Context context, Handler main, Events events) {
        this.main = main;
        this.events = events;
        // Init can call back at once (no engine at all), before the field is set: so it goes through the handler.
        // With the engine named and Google's not installed, Android falls back to the default engine.
        tts = new TextToSpeech(context.getApplicationContext(), status -> main.post(() -> onInit(status)), GOOGLE_ENGINE);
    }

    private void onInit(int status) {
        if (tts == null) return; // Shut down meanwhile.
        initialized = true;
        if (status != TextToSpeech.SUCCESS) {
            hasVoice = false;
            engine = "none";
            hello();
            return;
        }
        engine = engineInUse();
        tts.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build());
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String id) {
                main.post(() -> {
                    if (waiting.contains(id)) events.send(TabletSpeech.started(id));
                });
            }

            @Override
            public void onDone(String id) {
                main.post(() -> {
                    if (waiting.remove(id)) events.send(TabletSpeech.done(id));
                });
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onError(String id) {
                failed(id);
            }

            @Override
            public void onError(String id, int code) {
                failed(id);
            }

            @Override
            public void onStop(String id, boolean interrupted) {
                main.post(() -> {
                    if (waiting.remove(id)) events.send(TabletSpeech.error(id, "stopped"));
                });
            }
        });
        hasVoice = chooseVoice();
        hello();
    }

    private void failed(String id) {
        main.post(() -> {
            if (waiting.remove(id)) events.send(TabletSpeech.error(id, "engine"));
        });
    }

    /** Google's engine if it's there, else the tablet's default (TextToSpeech falls back to it). */
    private String engineInUse() {
        try {
            for (TextToSpeech.EngineInfo info : tts.getEngines()) {
                if (GOOGLE_ENGINE.equals(info.name)) return GOOGLE_ENGINE;
            }
            return tts.getDefaultEngine();
        } catch (RuntimeException unknown) {
            return "none";
        }
    }

    /** Sets the best English voice that needs no network (TabletSpeech.pick); false when there's none. */
    private boolean chooseVoice() {
        Set<Voice> all;
        try {
            all = tts.getVoices();
        } catch (RuntimeException engineGone) {
            return false;
        }
        if (all == null || all.isEmpty()) return false;
        List<Voice> voices = new ArrayList<>(all);
        List<TabletSpeech.VoiceInfo> infos = new ArrayList<>(voices.size());
        for (Voice voice : voices) {
            Locale locale = voice.getLocale();
            Set<String> features = voice.getFeatures();
            boolean installed = features == null || !features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED);
            infos.add(new TabletSpeech.VoiceInfo(voice.getName(), locale == null ? "" : locale.getLanguage(),
                    locale == null ? "" : locale.getCountry(), voice.getQuality(), voice.getLatency(),
                    voice.isNetworkConnectionRequired(), installed));
        }
        Locale device = Locale.getDefault();
        int at = TabletSpeech.pick(infos, device.getLanguage(), device.getCountry());
        if (at < 0) return false;
        try {
            return tts.setVoice(voices.get(at)) == TextToSpeech.SUCCESS;
        } catch (RuntimeException engineGone) {
            return false;
        }
    }

    /** Tells the page what's here (once init has finished; until then it says so itself when it does). */
    void hello() {
        if (initialized) events.send(TabletSpeech.ready(engine, hasVoice));
    }

    /** One line from the page, already checked by TabletSpeech.parse. */
    void speak(TabletSpeech.Command command) {
        if (tts == null || !initialized || !hasVoice) {
            events.send(TabletSpeech.error(command.id, "not_ready"));
            return;
        }
        if (waiting.size() >= TabletSpeech.MAX_WAITING || waiting.contains(command.id)) {
            events.send(TabletSpeech.error(command.id, "busy"));
            return;
        }
        if (!window.take(System.currentTimeMillis())) {
            events.send(TabletSpeech.error(command.id, "too_many"));
            return;
        }
        // Read when the line is queued, so each line keeps its own rate.
        tts.setSpeechRate(command.rate);
        tts.setPitch(1.0f);
        waiting.add(command.id);
        int result;
        try {
            result = tts.speak(command.text, TextToSpeech.QUEUE_ADD, new Bundle(), command.id);
        } catch (RuntimeException engineGone) {
            result = TextToSpeech.ERROR;
        }
        if (result != TextToSpeech.SUCCESS && waiting.remove(command.id)) {
            events.send(TabletSpeech.error(command.id, "engine"));
        }
    }

    /** Stops what's being said and drops whatever waits; each of those is told "stopped" once. */
    void stop() {
        if (waiting.isEmpty()) return;
        if (tts != null) {
            try {
                tts.stop();
            } catch (RuntimeException engineGone) {
                // Nothing more to stop.
            }
        }
        List<String> stopped = new ArrayList<>(waiting);
        waiting.clear();
        for (String id : stopped) events.send(TabletSpeech.error(id, "stopped"));
    }

    void shutdown() {
        stop();
        if (tts != null) {
            try {
                tts.shutdown();
            } catch (RuntimeException alreadyGone) {
                // Done either way.
            }
        }
        tts = null;
    }
}
