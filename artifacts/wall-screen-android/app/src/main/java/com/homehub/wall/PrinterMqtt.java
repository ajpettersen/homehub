package com.homehub.wall;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Reading the 3D printer's status over its own MQTT connection. WATCHING ONLY.
 *
 * This is the whole of what HomeHub can send a printer: sign in, subscribe to
 * its status, ask for the full status (ASK, a fixed message), "still here",
 * and goodbye. There is no way to pass in another message or topic, and
 * nothing here may ever be added that starts, pauses, stops or changes
 * anything (the owner's rule; api-server test:printer-watch-only and
 * PrinterMqttTest fail if it is).
 */
final class PrinterMqtt {
    /** "Tell me everything once." P1 printers send only changes otherwise. */
    static final String ASK = "{\"pushing\":{\"sequence_id\":\"0\",\"command\":\"pushall\",\"version\":1,\"push_target\":1}}";
    private static final int MAX_MESSAGE = 512 * 1024;
    private static final int KEEP_ALIVE_S = 30;

    /** The printer didn't accept the access code. */
    static final class CodeRefused extends IOException {
        CodeRefused() {
            super("access code refused");
        }
    }

    /** Signed in, but it won't share its status. */
    static final class NoStatus extends IOException {
        NoStatus() {
            super("no status shared");
        }
    }

    private final InputStream in;
    private final OutputStream out;
    private final String report;
    private final String request;
    private byte[] held = new byte[8192];
    private int have = 0;

    /** `in` must have a read timeout, so waiting for the printer never blocks the pings. */
    PrinterMqtt(InputStream in, OutputStream out, String serial) {
        this.in = in;
        this.out = out;
        this.report = "device/" + serial + "/report";
        this.request = "device/" + serial + "/request";
    }

    /** Signs in with the access code. */
    void signIn(String code, String clientId, long timeoutMs) throws IOException {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        string(body, "MQTT");
        body.write(4); // MQTT 3.1.1
        body.write(0xC2); // user name, password, clean session
        body.write(KEEP_ALIVE_S >> 8);
        body.write(KEEP_ALIVE_S & 0xff);
        string(body, clientId);
        string(body, "bblp");
        string(body, code);
        send(0x10, body.toByteArray());
        byte[] answer = await(0x20, timeoutMs);
        if (answer.length < 2) throw new IOException("bad answer");
        int said = answer[1] & 0xff;
        // 4 and 5 are about the code; anything else (busy, not ready) isn't.
        if (said == 4 || said == 5) throw new CodeRefused();
        if (said != 0) throw new IOException("not ready");
    }

    /** Asks to hear the printer's status, and nothing else. */
    void subscribe() throws IOException {
        ByteArrayOutputStream subscribe = new ByteArrayOutputStream();
        subscribe.write(0);
        subscribe.write(1);
        string(subscribe, report);
        subscribe.write(0);
        send(0x82, subscribe.toByteArray());
    }

    /** The one message HomeHub ever publishes. The caller keeps to PrinterWatch's limit. */
    void askForStatus() throws IOException {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        string(body, request);
        body.write(ASK.getBytes(StandardCharsets.UTF_8));
        send(0x30, body.toByteArray());
    }

    void ping() throws IOException {
        send(0xC0, new byte[0]);
    }

    void goodbye() {
        try {
            send(0xE0, new byte[0]);
        } catch (IOException ignored) {
            // It's closing anyway.
        }
    }

    /** One packet from the printer. */
    static final class Packet {
        final int type;
        final byte[] body;

        Packet(int type, byte[] body) {
            this.type = type;
            this.body = body;
        }
    }

    /** The next packet, or null when nothing whole arrived within the read timeout. */
    Packet next() throws IOException {
        Packet ready = held();
        if (ready != null) return ready;
        try {
            if (have == held.length) held = Arrays.copyOf(held, held.length * 2);
            int n = in.read(held, have, held.length - have);
            if (n < 0) throw new IOException("closed");
            have += n;
        } catch (SocketTimeoutException quiet) {
            return null;
        }
        return held();
    }

    private Packet held() throws IOException {
        if (have < 2) return null;
        int length = 0;
        int at = 1;
        for (int shift = 0; ; shift += 7, at++) {
            if (shift > 21) throw new IOException("bad length");
            if (at >= have) return null;
            length |= (held[at] & 0x7f) << shift;
            if ((held[at] & 0x80) == 0) break;
        }
        at++;
        if (length > MAX_MESSAGE) throw new IOException("message too big");
        if (have < at + length) return null;
        Packet packet = new Packet(held[0] & 0xff, Arrays.copyOfRange(held, at, at + length));
        System.arraycopy(held, at + length, held, 0, have - at - length);
        have -= at + length;
        return packet;
    }

    /** The status message in a packet, or null when it's anything else. */
    JSONObject message(Packet packet) throws IOException {
        if ((packet.type & 0xf0) == 0x90) {
            // The subscription's answer: refused means it doesn't share its status.
            if (packet.body.length >= 3 && (packet.body[2] & 0x80) != 0) throw new NoStatus();
            return null;
        }
        if ((packet.type & 0xf0) != 0x30 || packet.body.length < 2) return null;
        int topicLength = ((packet.body[0] & 0xff) << 8) | (packet.body[1] & 0xff);
        int start = 2 + topicLength + ((packet.type & 0x06) != 0 ? 2 : 0);
        if (start > packet.body.length) return null;
        if (!report.equals(new String(packet.body, 2, topicLength, StandardCharsets.UTF_8))) return null;
        try {
            return new JSONObject(new String(packet.body, start, packet.body.length - start, StandardCharsets.UTF_8));
        } catch (JSONException | StackOverflowError odd) {
            return null;
        }
    }

    private byte[] await(int type, long timeoutMs) throws IOException {
        long end = System.nanoTime() + timeoutMs * 1_000_000;
        while (System.nanoTime() - end < 0) {
            Packet packet = next();
            if (packet != null && (packet.type & 0xf0) == type) return packet.body;
        }
        throw new IOException("no answer");
    }

    private void send(int type, byte[] body) throws IOException {
        ByteArrayOutputStream packet = new ByteArrayOutputStream();
        packet.write(type);
        int length = body.length;
        do {
            int part = length & 0x7f;
            length >>= 7;
            packet.write(length > 0 ? part | 0x80 : part);
        } while (length > 0);
        packet.write(body);
        out.write(packet.toByteArray());
        out.flush();
    }

    private static void string(ByteArrayOutputStream to, String text) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        to.write(bytes.length >> 8);
        to.write(bytes.length & 0xff);
        to.write(bytes);
    }
}
