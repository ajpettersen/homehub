package com.homehub.wall;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.BeforeClass;
import org.junit.Test;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

/** The printer connection against a made-up printer on this machine: what's checked, what's sent, and when it stops. */
public class PrinterTest {
    private static FakePrinter.Shop shop;
    private static FakePrinter.Shop otherShop;
    private static final InetAddress HERE = InetAddress.getLoopbackAddress();

    @BeforeClass
    public static void makeCertificates() throws Exception {
        shop = new FakePrinter.Shop();
        otherShop = new FakePrinter.Shop();
    }

    // ── finding it ──

    private static final String NOTIFY = "NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nServer: UPnP/1.0\r\nLocation: 203.0.113.9\r\n"
            + "NT: urn:bambulab-com:device:3dprinter:1\r\nUSN: " + FakePrinter.SERIAL + "\r\nDevModel.bambu.com: C12\r\n\r\n";

    @Test
    public void readsOnlyBambuAnnouncements() {
        assertEquals(FakePrinter.SERIAL, PrinterFinder.serialFrom(NOTIFY));
        assertNull(PrinterFinder.serialFrom(NOTIFY.replace("bambulab-com", "other-com")));
        assertNull(PrinterFinder.serialFrom(NOTIFY.replace(FakePrinter.SERIAL, "../../x")));
        assertNull(PrinterFinder.serialFrom(""));
        assertNull(PrinterFinder.serialFrom(null));
    }

    @Test
    public void onlyHomeNetworkAddresses() {
        for (String good : new String[]{"192.168.1.40", "10.0.0.7", "172.16.3.4", "172.31.255.1"}) assertNotNull(good, PrinterFinder.privateAddress(good));
        for (String bad : new String[]{null, "", "8.8.8.8", "127.0.0.1", "169.254.1.1", "172.32.0.1", "192.168.1.256", "192.168.1.255", "192.168.1.0",
                "192.168.1", "printer.local", "192.168.1.40:80", "192.168.1.40.evil.example", "0300.0250.1.1", "::1"}) {
            assertNull(bad, PrinterFinder.privateAddress(bad));
        }
    }

    // ── the certificate ──

    @Test
    public void bundledAuthoritiesAreBambus() throws Exception {
        List<X509Certificate> anchors = PrinterTls.bundled();
        String[] expected = {
            "e98f19578b3f124ace6b8a247ffeda52dc99c89fd4e7d20c82829977b7f33502",
            "1f99d846718c8d333ac319cb8e70919ab63236090fbadde909ba4a6f0867a683",
            "030bca81cece18b7eff3cfd2b75d09d3efca893bc069609e37fa04257fe4d840",
            "6a854d546ed6e3ce7a2112657e53f455537441 3e6f5cb55f995d1ddd7c06dc69".replace(" ", ""),
        };
        assertEquals(expected.length, anchors.size());
        for (int i = 0; i < expected.length; i++) {
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(anchors.get(i).getEncoded())) hex.append(String.format("%02x", b & 0xff));
            assertEquals(expected[i], hex.toString());
            assertNull("an authority is not a printer", PrinterTls.serialOn(anchors.get(i)));
        }
        assertNotNull(PrinterTls.bambu());
    }

    private static PrinterTls trusting(FakePrinter.Shop maker) throws Exception {
        return new PrinterTls(Collections.singletonList(maker.authority));
    }

    private static void refused(PrinterTls tls, FakePrinter printer, String serial) throws Exception {
        try {
            PrinterTls.close(tls.connect(HERE, printer.port(), serial, 5_000, new AtomicReference<>()).socket);
            fail("connected");
        } catch (PrinterTls.Unrecognised expected) {
            // Refused before anything was said.
        }
        assertEquals("nothing was sent", 0, printer.received.size());
    }

    @Test
    public void onlyThisPrintersOwnCertificate() throws Exception {
        try (FakePrinter printer = new FakePrinter(shop.printer(FakePrinter.SERIAL), FakePrinter.SERIAL)) {
            PrinterTls.Link link = trusting(shop).connect(HERE, printer.port(), null, 5_000, new AtomicReference<>());
            assertEquals(FakePrinter.SERIAL, link.serial);
            assertEquals("TLSv1.2", link.socket.getSession().getProtocol());
            PrinterTls.close(link.socket);
            PrinterTls.close(trusting(shop).connect(HERE, printer.port(), FakePrinter.SERIAL, 5_000, new AtomicReference<>()).socket);
            refused(trusting(shop), printer, "01P00TEST000002");
            refused(trusting(otherShop), printer, FakePrinter.SERIAL);
            refused(PrinterTls.bambu(), printer, FakePrinter.SERIAL);
        }
        try (FakePrinter nameless = new FakePrinter(shop.printer("printer.example"), FakePrinter.SERIAL)) {
            refused(trusting(shop), nameless, null);
        }
    }

    @Test
    public void somethingThatNeverFinishesAnsweringIsGivenUpOn() throws Exception {
        try (ServerSocket drip = new ServerSocket(0, 5, HERE)) {
            Thread slow = new Thread(() -> {
                try (Socket socket = drip.accept()) {
                    // A TLS record that promises 16,000 bytes and sends one at a time, always inside the read timeout.
                    socket.getOutputStream().write(new byte[]{0x16, 3, 3, 0x3e, (byte) 0x80});
                    while (true) {
                        socket.getOutputStream().write(2);
                        Thread.sleep(50);
                    }
                } catch (IOException | InterruptedException gone) {
                    // Hung up on.
                }
            });
            slow.setDaemon(true);
            slow.start();
            long start = System.nanoTime();
            try {
                trusting(shop).connect(HERE, drip.getLocalPort(), null, 500, new AtomicReference<>());
                fail("connected");
            } catch (IOException expected) {
                assertTrue((System.nanoTime() - start) / 1_000_000 < 5_000);
            }
        }
    }

    // ── watching ──

    /** HomeHub, for one test: gives out the code like routes/printerRelayDevice.ts and keeps every report. */
    private static final class FakeHome implements PrinterWatch.Home {
        final List<JSONObject> reports = new CopyOnWriteArrayList<>();
        volatile String version = "version-one";
        volatile String code = FakePrinter.CODE;
        volatile String serial;
        volatile boolean down;

        @Override
        public JSONObject post(JSONObject body) throws IOException, JSONException {
            if (down) throw new IOException("offline");
            JSONObject status = body.optJSONObject("status");
            if (status != null) reports.add(new JSONObject(status.toString()));
            JSONObject reply = new JSONObject().put("everyMs", 50);
            if (version == null) return reply.put("version", JSONObject.NULL).put("printer", JSONObject.NULL);
            reply.put("version", version);
            if (!version.equals(body.optString("have"))) {
                reply.put("printer", new JSONObject().put("code", code).put("serial", serial == null ? JSONObject.NULL : serial).put("address", JSONObject.NULL));
            }
            return reply;
        }

        JSONObject last() {
            return reports.isEmpty() ? new JSONObject() : reports.get(reports.size() - 1);
        }
    }

    private static PrinterWatch.Pace quick() {
        PrinterWatch.Pace pace = new PrinterWatch.Pace();
        pace.homeSoon = 20;
        pace.homeRetryMax = 100;
        pace.homeMissing = 100;
        pace.read = 20;
        pace.retry = 50;
        pace.retryMax = 100;
        pace.noAnswer = 400;
        pace.ping = 100;
        return pace;
    }

    private PrinterWatch watch;

    private void start(FakeHome home, FakePrinter printer, PrinterWatch.Pace pace, Map<String, InetAddress> heard) throws Exception {
        watch = new PrinterWatch(home, (wanted, forMs) -> heard, trusting(shop), printer.port(), pace);
        Thread thread = new Thread(watch::run);
        thread.setDaemon(true);
        thread.start();
    }

    private void start(FakeHome home, FakePrinter printer, PrinterWatch.Pace pace) throws Exception {
        start(home, printer, pace, Collections.singletonMap(FakePrinter.SERIAL, HERE));
    }

    @After
    public void stop() {
        if (watch != null) watch.stop();
    }

    private static void until(String what, BooleanSupplier done) throws InterruptedException {
        long end = System.nanoTime() + 15_000_000_000L;
        while (!done.getAsBoolean()) {
            if (System.nanoTime() - end > 0) fail("never happened: " + what);
            Thread.sleep(10);
        }
    }

    private static FakePrinter printer() throws Exception {
        return new FakePrinter(shop.printer(FakePrinter.SERIAL), FakePrinter.SERIAL);
    }

    @Test
    public void onlyEverAsksForItsStatus() throws Exception {
        try (FakePrinter printer = printer()) {
            printer.full = "{\"print\":{\"gcode_state\":\"RUNNING\",\"mc_percent\":10,\"subtask_name\":\"boat\"}}";
            FakeHome home = new FakeHome();
            start(home, printer, quick());
            until("printing", () -> "printing".equals(home.last().optString("state")));
            assertEquals(FakePrinter.SERIAL, home.last().getString("serial"));
            printer.say("{\"print\":{\"mc_percent\":55}}");
            until("55%", () -> home.last().optInt("percent") == 55);
            printer.say("{\"print\":{\"gcode_state\":\"FINISH\"}}");
            until("finished", () -> "finished".equals(home.last().optString("state")));
            until("pings", () -> printer.received.stream().anyMatch(packet -> packet.type == 0xC0));
            watch.stop();
            until("goodbye", () -> printer.received.get(printer.received.size() - 1).type == 0xE0);
            int publishes = 0;
            for (FakePrinter.Received packet : printer.received) {
                switch (packet.type) {
                    case 0x10:
                        assertTrue(packet.text().contains("bblp") && packet.text().endsWith(FakePrinter.CODE));
                        break;
                    case 0x82:
                        assertEquals("device/" + FakePrinter.SERIAL + "/report", packet.text().substring(4, packet.text().length() - 1));
                        break;
                    case 0x30:
                        publishes++;
                        assertEquals("device/" + FakePrinter.SERIAL + "/request" + "{\"pushing\":{\"sequence_id\":\"0\",\"command\":\"pushall\",\"version\":1,\"push_target\":1}}",
                                packet.text().substring(2));
                        break;
                    case 0xC0:
                    case 0xE0:
                        break;
                    default:
                        fail("sent something else: " + packet.type);
                }
            }
            assertEquals("asked once", 1, publishes);
            assertFalse("the code never goes back to HomeHub", new JSONArray(home.reports).toString().contains(FakePrinter.CODE));
        }
    }

    @Test
    public void reconnectingNeverAsksAgainWithinFiveMinutes() throws Exception {
        assertEquals(5 * 60_000, new PrinterWatch.Pace().askGap);
        try (FakePrinter printer = printer()) {
            printer.full = "{\"print\":{\"gcode_state\":\"RUNNING\",\"mc_percent\":10}}";
            FakeHome home = new FakeHome();
            start(home, printer, quick());
            until("printing", () -> "printing".equals(home.last().optString("state")));
            printer.hangUp();
            until("back", () -> printer.connections.get() >= 2);
            until("not claimed", () -> "looking".equals(home.last().optString("link")) && !home.last().has("state"));
            // A new code is a new connection too, and still no second ask.
            home.version = "version-two";
            until("back again", () -> printer.connections.get() >= 3);
            Thread.sleep(300);
            assertEquals(1, printer.asks());
            printer.say("{\"print\":{\"gcode_state\":\"FINISH\"}}");
            until("what it says by itself counts", () -> "finished".equals(home.last().optString("state")));
        }
    }

    @Test
    public void aRefusedCodeIsNeverTriedAgain() throws Exception {
        try (FakePrinter printer = printer()) {
            printer.answer = 5;
            FakeHome home = new FakeHome();
            start(home, printer, quick());
            until("refused", () -> "code_refused".equals(home.last().optString("link")));
            Thread.sleep(500);
            assertEquals(1, printer.connections.get());
            printer.answer = 0;
            home.version = "version-two";
            until("a new code is tried", () -> "ok".equals(home.last().optString("link")));
            assertEquals(2, printer.connections.get());
        }
    }

    @Test
    public void busyIsNotARefusedCode() throws Exception {
        try (FakePrinter printer = printer()) {
            printer.answer = 3;
            FakeHome home = new FakeHome();
            start(home, printer, quick());
            until("unreachable", () -> "unreachable".equals(home.last().optString("link")));
            printer.answer = 0;
            until("ok", () -> "ok".equals(home.last().optString("link")));
        }
    }

    @Test
    public void aPrinterThatSharesNothingIsLeftAlone() throws Exception {
        for (boolean hangsUp : new boolean[]{false, true}) {
            try (FakePrinter printer = printer()) {
                printer.full = null;
                printer.hangUpAfterSignIn = hangsUp;
                FakeHome home = new FakeHome();
                start(home, printer, quick());
                until("no status", () -> "no_status".equals(home.last().optString("link")));
                int connections = printer.connections.get();
                assertEquals(hangsUp ? 3 : 1, connections);
                Thread.sleep(500);
                assertEquals("stops there", connections, printer.connections.get());
                watch.stop();
            }
        }
    }

    @Test
    public void severalPrintersOrAStrangerGetNothing() throws Exception {
        try (FakePrinter printer = printer()) {
            FakeHome home = new FakeHome();
            Map<String, InetAddress> two = new HashMap<>();
            two.put(FakePrinter.SERIAL, HERE);
            two.put("01P00TEST000002", HERE);
            start(home, printer, quick(), two);
            until("several", () -> "several".equals(home.last().optString("link")));
            assertEquals(0, printer.connections.get());
            watch.stop();

            // Announced as the household's printer, but its certificate says otherwise: the code is never sent.
            FakeHome second = new FakeHome();
            second.serial = "01P00TEST000002";
            start(second, printer, quick(), two);
            until("stranger", () -> "certificate".equals(second.last().optString("link")));
            assertEquals(0, printer.received.size());
        }
    }

    @Test
    public void lettingGoHangsUpAndHomeHubBeingAwayDoesNot() throws Exception {
        try (FakePrinter printer = printer()) {
            FakeHome home = new FakeHome();
            start(home, printer, quick());
            until("ok", () -> "ok".equals(home.last().optString("link")));
            home.down = true;
            Thread.sleep(300);
            assertEquals(1, printer.connections.get());
            home.down = false;
            home.version = null;
            until("goodbye", () -> printer.received.get(printer.received.size() - 1).type == 0xE0);
            Thread.sleep(200);
            assertEquals(1, printer.connections.get());
        }
    }
}
