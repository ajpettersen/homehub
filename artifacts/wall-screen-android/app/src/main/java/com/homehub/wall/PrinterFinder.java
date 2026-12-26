package com.homehub.wall;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finding the 3D printer on this Wi-Fi: Bambu Lab printers announce themselves
 * every few seconds (SSDP-style, to UDP ports 2021 and 1990). This only
 * listens; it sends nothing. An announcement is just a hint of where to look:
 * PrinterTls checks what's there before the access code is used.
 */
final class PrinterFinder {
    private static final int[] PORTS = {2021, 1990};
    private static final Pattern KIND = Pattern.compile("(?im)^(?:NT|ST)\\s*:\\s*urn:bambulab-com:device:3dprinter:\\d+\\s*$");
    private static final Pattern USN = Pattern.compile("(?im)^USN\\s*:\\s*([0-9A-Z]{10,24})\\s*$");
    private static final Pattern PRIVATE_IP = Pattern.compile("^(10\\.\\d{1,3}|192\\.168|172\\.(1[6-9]|2\\d|3[01]))\\.\\d{1,3}\\.\\d{1,3}$");

    private PrinterFinder() {}

    /** The announcing printer's serial number, or null when it isn't a Bambu Lab printer's announcement. */
    static String serialFrom(String text) {
        if (text == null || !KIND.matcher(text).find()) return null;
        Matcher usn = USN.matcher(text);
        return usn.find() ? usn.group(1) : null;
    }

    /** A home-network IPv4 address written as numbers, else null. Never looks a name up. */
    static InetAddress privateAddress(String text) {
        if (text == null || !PRIVATE_IP.matcher(text).matches()) return null;
        String[] parts = text.split("\\.");
        byte[] bytes = new byte[4];
        for (int i = 0; i < 4; i++) {
            int part = Integer.parseInt(parts[i]);
            if (part > 255) return null;
            bytes[i] = (byte) part;
        }
        if (bytes[3] == 0 || bytes[3] == (byte) 255) return null;
        try {
            return InetAddress.getByAddress(bytes);
        } catch (IOException impossible) {
            return null;
        }
    }

    /**
     * Printers heard within `forMs` (serial number → address), from the
     * packet's own sender, never an address written in it. Stops early once
     * `wanted` is heard.
     */
    static Map<String, InetAddress> listen(String wanted, long forMs) throws IOException {
        Map<String, InetAddress> found = new LinkedHashMap<>();
        List<DatagramSocket> sockets = new ArrayList<>();
        try {
            IOException refused = null;
            for (int port : PORTS) {
                DatagramSocket socket = new DatagramSocket(null);
                try {
                    socket.setReuseAddress(true);
                    socket.setSoTimeout(400);
                    socket.bind(new InetSocketAddress(port));
                    sockets.add(socket);
                } catch (IOException error) {
                    socket.close();
                    refused = error;
                }
            }
            if (sockets.isEmpty()) throw refused == null ? new IOException("can't listen") : refused;
            long end = System.nanoTime() + forMs * 1_000_000;
            byte[] buffer = new byte[2048];
            while (System.nanoTime() - end < 0 && !Thread.currentThread().isInterrupted()) {
                for (DatagramSocket socket : sockets) {
                    DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                    try {
                        socket.receive(packet);
                    } catch (SocketTimeoutException quiet) {
                        continue;
                    }
                    String serial = serialFrom(new String(packet.getData(), 0, packet.getLength(), StandardCharsets.US_ASCII));
                    InetAddress from = privateAddress(packet.getAddress().getHostAddress());
                    if (serial == null || from == null || (found.size() >= 16 && !serial.equals(wanted))) continue;
                    found.put(serial, from);
                    if (serial.equals(wanted)) return found;
                }
            }
            return found;
        } finally {
            for (DatagramSocket socket : sockets) socket.close();
        }
    }
}
