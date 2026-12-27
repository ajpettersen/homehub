package com.homehub.wall;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

/**
 * Watching the household's 3D printer for HomeHub (POST /api/relay/printer).
 *
 * HomeHub gives this tablet the printer's access code with the relay token; it
 * stays in memory, never in storage or a log, and goes only to a printer on
 * this Wi-Fi whose certificate PrinterTls accepts. The printer is only ever
 * asked for its status (PrinterMqtt), at most every 5 minutes; the rest it
 * sends by itself. HomeHub hears a few checked words of it every half minute,
 * sooner when the print starts, stops or needs help.
 *
 * When the printer says no, this stops: a refused code isn't tried again until
 * a parent enters a new one, and a printer that signs in but shares nothing is
 * looked at again only once an hour.
 */
final class PrinterWatch {
    /** HomeHub's side: one POST. Tests stand in for it. */
    interface Home {
        JSONObject post(JSONObject body) throws IOException, JSONException;
    }

    /** Hearing printers announce themselves. Tests stand in for it. */
    interface Ears {
        Map<String, InetAddress> listen(String wanted, long forMs) throws IOException;
    }

    /** The waits, so tests don't take minutes. All in milliseconds. */
    static class Pace {
        /** Bambu's own limit for P1 printers: asking more often slows them down. */
        long askGap = 5 * 60_000;
        /** Ask again now and then, in case a change was missed. */
        long askAgain = 30 * 60_000;
        /** Asked, and nothing useful came back in this long. */
        long noAnswer = 60_000;
        long ping = 15_000;
        /** Not even an answer to a ping. */
        long dead = 90_000;
        long listen = 20_000;
        /** Gone this soon after signing in counts as hanging up. */
        long hungUp = 10_000;
        int connect = 8_000;
        int read = 1_000;
        long retry = 15_000;
        long retryMax = 5 * 60_000;
        long retryRefused = 60 * 60_000;
        long homeSoon = 10_000;
        long homeRetryMax = 5 * 60_000;
        long homeMissing = 10 * 60_000;
    }

    private static final Pattern VERSION = Pattern.compile("^[A-Za-z0-9_-]{6,32}$");
    private static final Pattern CODE = Pattern.compile("^[A-Za-z0-9]{6,16}$");
    /** Signed in and hung up on this many times before a word: it isn't sharing its status. */
    private static final int HUNG_UP = 3;

    /** What to watch, as HomeHub gave it. Memory only. */
    private static final class Target {
        final String version;
        final String code;
        final InetAddress address;
        volatile String serial;
        volatile boolean over;
        /** A connection still being made, so letting go can stop it. */
        final AtomicReference<Socket> opening = new AtomicReference<>();

        Target(String version, String code, String serial, InetAddress address) {
            this.version = version;
            this.code = code;
            this.serial = serial;
            this.address = address;
        }
    }

    private final Home home;
    private final Ears ears;
    private final PrinterTls tls;
    private final int port;
    private final Pace pace;
    private final Object lock = new Object();
    private volatile boolean running = true;
    private volatile Target target;
    private Thread reader;
    /** Guarded by lock. */
    private String link = "looking";
    private PrinterState state = new PrinterState();
    private boolean fresh;
    /** Steady time of the last full-status request, kept across connections. Long.MIN_VALUE = never. */
    private long askedAt = Long.MIN_VALUE;

    PrinterWatch(Home home, Ears ears, PrinterTls tls, int port, Pace pace) {
        this.home = home;
        this.ears = ears;
        this.tls = tls;
        this.port = port;
        this.pace = pace;
    }

    static PrinterWatch create(Home home) throws Exception {
        return new PrinterWatch(home, PrinterFinder::listen, PrinterTls.bambu(), 8883, new Pace());
    }

    private static long now() {
        return System.nanoTime() / 1_000_000;
    }

    void stop() {
        running = false;
        drop();
        synchronized (lock) {
            lock.notifyAll();
        }
    }

    // ── HomeHub ──

    /** Talks to HomeHub until stopped. Never throws. */
    void run() {
        long backoff = pace.homeSoon;
        while (running) {
            long wait;
            String sent = "";
            try {
                JSONObject body = new JSONObject();
                Target current = target;
                if (current != null) {
                    JSONObject status = status(current);
                    sent = shape(status);
                    body.put("have", current.version);
                    body.put("status", status);
                }
                wait = Math.max(pace.homeSoon, Math.min(5 * 60_000, take(home.post(body))));
                backoff = pace.homeSoon;
            } catch (RelayService.Unpaired unpaired) {
                // Taken off in Settings (RelayService stops itself), or a HomeHub from before this: nothing to watch.
                drop();
                wait = pace.homeMissing;
            } catch (Exception offline) {
                wait = backoff;
                backoff = Math.min(backoff * 2, pace.homeRetryMax);
            }
            if (!rest(wait, sent)) break;
        }
        running = false;
        drop();
    }

    /** Waits for the next report; a change (not just the percent) cuts it short, but never under homeSoon. */
    private boolean rest(long wait, String sent) {
        long start = now();
        while (running) {
            long gone = now() - start;
            if (gone >= wait) return true;
            Target current = target;
            if (gone >= pace.homeSoon && current != null) {
                try {
                    if (!shape(status(current)).equals(sent)) return true;
                } catch (JSONException impossible) {
                    return true;
                }
            }
            synchronized (lock) {
                try {
                    // Looked at again every second at least: a wait inside PrinterState can end by itself.
                    lock.wait(Math.max(1, Math.min(1_000, wait - gone)));
                } catch (InterruptedException interrupted) {
                    return false;
                }
            }
        }
        return false;
    }

    /** HomeHub's answer: what to watch (or nothing), and when to come back. */
    private long take(JSONObject reply) {
        String version = reply.optString("version", "");
        long every = reply.optLong("everyMs", 60_000);
        Target current = target;
        if (!VERSION.matcher(version).matches()) {
            if (current != null) drop();
            return every;
        }
        if (current != null && current.version.equals(version)) return every;
        drop();
        JSONObject given = reply.optJSONObject("printer");
        if (given == null) return every;
        String code = given.optString("code", "");
        String serial = given.isNull("serial") ? null : given.optString("serial", "");
        String typed = given.isNull("address") ? null : given.optString("address", "");
        if (serial != null && !PrinterTls.SERIAL.matcher(serial).matches()) serial = null;
        InetAddress address = typed == null ? null : PrinterFinder.privateAddress(typed);
        if (!CODE.matcher(code).matches() || (typed != null && address == null)) return every;
        watch(new Target(version, code, serial, address));
        return every;
    }

    private void watch(Target next) {
        synchronized (lock) {
            link = "looking";
            state = new PrinterState();
            fresh = false;
        }
        target = next;
        reader = new Thread(() -> read(next), "printer");
        reader.setDaemon(true);
        reader.start();
    }

    /** Forgets the printer and its code, and hangs up. */
    private void drop() {
        Target old = target;
        target = null;
        if (old != null) {
            old.over = true;
            Socket opening = old.opening.get();
            if (opening != null) PrinterTls.close(opening);
        }
        Thread thread = reader;
        if (thread != null) thread.interrupt();
        reader = null;
    }

    private JSONObject status(Target current) throws JSONException {
        synchronized (lock) {
            JSONObject out = new JSONObject();
            String serial = current.serial;
            if ("ok".equals(link) && fresh && serial != null) {
                out = state.report(serial, now());
                out.put("serial", serial);
            }
            // Connected but not told everything yet reads as still looking.
            out.put("link", "ok".equals(link) && !fresh ? "looking" : link);
            return out;
        }
    }

    /** The parts worth telling HomeHub about at once. */
    private static String shape(JSONObject status) {
        return status.optString("link") + "|" + status.optString("state") + "|" + status.optString("problem") + "|" + status.optString("job");
    }

    private void say(Target mine, String word) {
        synchronized (lock) {
            if (mine.over || word.equals(link)) return;
            link = word;
            lock.notifyAll();
        }
    }

    // ── the printer ──

    /** Finds, connects and listens until told to stop, or until the printer says no. */
    private void read(Target mine) {
        long backoff = pace.retry;
        int hungUp = 0;
        InetAddress last = mine.address;
        String heard = null;
        while (!mine.over) {
            long wait;
            try {
                if (last == null) {
                    Map<String, InetAddress> found = ears.listen(mine.serial, pace.listen);
                    if (mine.serial != null) {
                        heard = mine.serial;
                        last = found.get(mine.serial);
                    } else if (found.size() == 1) {
                        heard = found.keySet().iterator().next();
                        last = found.get(heard);
                    } else if (found.size() > 1) {
                        say(mine, "several");
                        if (!pause(mine, pace.retryMax)) return;
                        continue;
                    }
                    if (last == null) throw new IOException("not found");
                }
                String expected = mine.serial != null ? mine.serial : heard;
                PrinterTls.Link open = tls.connect(last, port, expected, pace.connect, mine.opening);
                Ended ended;
                try {
                    // Disconnected or changed in Settings meanwhile: this code isn't used again.
                    if (mine.over) return;
                    mine.serial = open.serial;
                    ended = listen(mine, open);
                } finally {
                    PrinterTls.close(open.socket);
                }
                if (ended == Ended.SPOKE) {
                    hungUp = 0;
                    backoff = pace.retry;
                } else if (ended == Ended.HUNG_UP) {
                    hungUp++;
                }
                if (hungUp >= HUNG_UP) throw new PrinterMqtt.NoStatus();
                wait = backoff;
            } catch (PrinterMqtt.CodeRefused refused) {
                // Never tried again: HomeHub stops giving this code out, and a parent enters a new one.
                say(mine, "code_refused");
                return;
            } catch (PrinterMqtt.NoStatus silent) {
                hungUp = 0;
                say(mine, "no_status");
                wait = pace.retryRefused;
            } catch (PrinterTls.Unrecognised stranger) {
                say(mine, "certificate");
                last = mine.address;
                heard = null;
                wait = pace.retryMax;
            } catch (IOException | RuntimeException away) {
                say(mine, "unreachable");
                // It may have a new address: listen for it again, unless a parent typed one and it was never seen.
                last = last == null || mine.serial == null ? mine.address : null;
                wait = backoff;
                backoff = Math.min(backoff * 2, pace.retryMax);
            }
            if (!pause(mine, wait)) return;
        }
    }

    private boolean pause(Target mine, long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException stopped) {
            return false;
        }
        return !mine.over;
    }

    /** How a connection went: it shared its status; it hung up at once, or after being asked; or it dropped while waiting to ask. */
    private enum Ended { SPOKE, HUNG_UP, DROPPED }

    /** One connection. Throws CodeRefused or NoStatus when that's the printer's answer. */
    private Ended listen(Target mine, PrinterTls.Link open) throws IOException {
        unsure(mine);
        open.socket.setSoTimeout(pace.read);
        PrinterMqtt mqtt = new PrinterMqtt(open.socket.getInputStream(), open.socket.getOutputStream(), open.serial);
        mqtt.signIn(mine.code, "homehub-" + UUID.randomUUID().toString().substring(0, 8), pace.connect);
        connecting(mine);
        long opened = now();
        boolean asked = false;
        long lastWord = opened;
        long lastPing = opened;
        long waitingSince = -1;
        boolean spoke = false;
        try {
            mqtt.subscribe();
            while (!mine.over) {
                PrinterMqtt.Packet packet = mqtt.next();
                long at = now();
                if (packet != null) {
                    lastWord = at;
                    JSONObject message = mqtt.message(packet);
                    if (message != null && take(mine, message, at)) {
                        spoke = true;
                        waitingSince = -1;
                        say(mine, "ok");
                    }
                }
                if (mayAsk(at, asked)) {
                    asked = true;
                    mqtt.askForStatus();
                    if (!spoke) waitingSince = at;
                }
                if (waitingSince >= 0 && at - waitingSince > pace.noAnswer) throw new PrinterMqtt.NoStatus();
                if (at - lastPing > pace.ping) {
                    lastPing = at;
                    mqtt.ping();
                }
                if (at - lastWord > pace.dead) break;
            }
            mqtt.goodbye();
        } catch (PrinterMqtt.NoStatus silent) {
            throw silent;
        } catch (IOException dropped) {
            // Hung up. Its status is asked for afresh next time.
        }
        unsure(mine);
        if (spoke) return Ended.SPOKE;
        return asked || now() - opened < pace.hungUp ? Ended.HUNG_UP : Ended.DROPPED;
    }

    /** Until this connection has heard from the printer, nothing is claimed about the print. */
    private void unsure(Target mine) {
        synchronized (lock) {
            if (mine.over) return;
            fresh = false;
            lock.notifyAll();
        }
    }

    /** The printer took the code: it's no longer "not reached", but hasn't said anything yet. */
    private void connecting(Target mine) {
        synchronized (lock) {
            if (!mine.over && ("unreachable".equals(link) || "certificate".equals(link) || "several".equals(link))) link = "looking";
        }
    }

    /**
     * Whether to ask for the full status now, and if so notes it: once on each
     * connection, then every half hour; never twice within 5 minutes, whatever
     * happened in between (a dropped connection, a new code).
     */
    private boolean mayAsk(long at, boolean asked) {
        synchronized (lock) {
            if (askedAt != Long.MIN_VALUE && at - askedAt < (asked ? pace.askAgain : pace.askGap)) return false;
            askedAt = at;
            return true;
        }
    }

    private boolean take(Target mine, JSONObject message, long at) {
        synchronized (lock) {
            if (mine.over) return false;
            boolean told = state.take(message, at);
            if (told) fresh = true;
            lock.notifyAll();
            return told;
        }
    }
}
