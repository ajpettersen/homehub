package com.homehub.wall;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;

/**
 * A made-up Bambu printer on this machine: TLS with its own certificate (made
 * for the test with the JDK's keytool, never stored) and just enough MQTT to
 * sign a client in and send it status messages. It keeps everything it was
 * ever sent, so a test can prove nothing else was.
 */
final class FakePrinter implements AutoCloseable {
    static final String SERIAL = "01P00TEST000001";
    static final String CODE = "testcode";

    /** A certificate authority and printer certificates signed by it. */
    static final class Shop {
        final Path dir;
        final X509Certificate authority;

        Shop() throws Exception {
            dir = Files.createTempDirectory("fake-printer");
            keytool("-genkeypair", "-alias", "ca", "-keyalg", "RSA", "-keysize", "2048", "-dname", "CN=Test CA,O=Test", "-ext", "bc:c", "-validity", "3650", "-keystore", store("ca"));
            keytool("-exportcert", "-rfc", "-alias", "ca", "-keystore", store("ca"), "-file", dir.resolve("ca.pem").toString());
            authority = PrinterTls.fromPem(new String(Files.readAllBytes(dir.resolve("ca.pem")), StandardCharsets.US_ASCII)).get(0);
        }

        String store(String name) {
            return dir.resolve(name + ".p12").toString();
        }

        /** A certificate naming `name`, signed by this authority. */
        SSLContext printer(String name) throws Exception {
            String alias = "p" + Math.abs(name.hashCode());
            if (!Files.exists(dir.resolve(alias + ".p12"))) {
                keytool("-genkeypair", "-alias", alias, "-keyalg", "RSA", "-keysize", "2048", "-dname", "CN=" + name, "-validity", "3650", "-keystore", store(alias));
                keytool("-certreq", "-alias", alias, "-keystore", store(alias), "-file", dir.resolve(alias + ".csr").toString());
                keytool("-gencert", "-rfc", "-alias", "ca", "-keystore", store("ca"), "-infile", dir.resolve(alias + ".csr").toString(), "-outfile", dir.resolve(alias + ".pem").toString(), "-validity", "3650");
                keytool("-importcert", "-noprompt", "-alias", "ca", "-keystore", store(alias), "-file", dir.resolve("ca.pem").toString());
                keytool("-importcert", "-noprompt", "-alias", alias, "-keystore", store(alias), "-file", dir.resolve(alias + ".pem").toString());
            }
            KeyStore keys = KeyStore.getInstance("PKCS12");
            try (InputStream in = Files.newInputStream(dir.resolve(alias + ".p12"))) {
                keys.load(in, "changeit".toCharArray());
            }
            KeyManagerFactory managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
            managers.init(keys, "changeit".toCharArray());
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(managers.getKeyManagers(), null, null);
            return context;
        }

        private static void keytool(String... args) throws Exception {
            List<String> command = new ArrayList<>();
            command.add(System.getProperty("java.home") + File.separator + "bin" + File.separator + "keytool");
            Collections.addAll(command, args);
            Collections.addAll(command, "-storetype", "PKCS12", "-storepass", "changeit");
            Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
            process.getInputStream().readAllBytes();
            if (process.waitFor() != 0) throw new IOException("keytool failed: " + args[0]);
        }
    }

    static final class Received {
        final int type;
        final byte[] body;

        Received(int type, byte[] body) {
            this.type = type;
            this.body = body;
        }

        /** A CONNECT, SUBSCRIBE or PUBLISH body's text, for looking things up in. */
        String text() {
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    /** Everything ever sent to it, over every connection. */
    final List<Received> received = new CopyOnWriteArrayList<>();
    final AtomicInteger connections = new AtomicInteger();
    /** Its answer to signing in: 0 yes, 5 the code is wrong. */
    volatile int answer = 0;
    /** What it sends back when asked for its full status; null = nothing. */
    volatile String full = "{\"print\":{\"command\":\"push_status\",\"gcode_state\":\"IDLE\"}}";
    volatile boolean hangUpAfterSignIn;
    private final String serial;
    private final SSLServerSocket server;
    private final List<SSLSocket> open = new CopyOnWriteArrayList<>();

    FakePrinter(SSLContext context, String serial) throws IOException {
        this.serial = serial;
        server = (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0, 10, InetAddress.getLoopbackAddress());
        Thread thread = new Thread(() -> {
            while (!server.isClosed()) {
                try {
                    SSLSocket socket = (SSLSocket) server.accept();
                    Thread client = new Thread(() -> serve(socket));
                    client.setDaemon(true);
                    client.start();
                } catch (IOException closed) {
                    return;
                }
            }
        });
        thread.setDaemon(true);
        thread.start();
    }

    int port() {
        return server.getLocalPort();
    }

    private void serve(SSLSocket socket) {
        try (SSLSocket closing = socket) {
            socket.startHandshake();
            connections.incrementAndGet();
            open.add(socket);
            DataInputStream in = new DataInputStream(socket.getInputStream());
            while (true) {
                int type = in.readUnsignedByte();
                int length = 0;
                int shift = 0;
                int part;
                do {
                    part = in.readUnsignedByte();
                    length |= (part & 0x7f) << shift;
                    shift += 7;
                } while ((part & 0x80) != 0);
                byte[] body = new byte[length];
                in.readFully(body);
                received.add(new Received(type, body));
                switch (type & 0xf0) {
                    case 0x10:
                        send(socket, new byte[]{0x20, 2, 0, (byte) answer});
                        if (answer != 0 || hangUpAfterSignIn) return;
                        break;
                    case 0x80:
                        send(socket, new byte[]{(byte) 0x90, 3, body[0], body[1], 0});
                        break;
                    case 0x30:
                        if (full != null) say(full);
                        break;
                    case 0xC0:
                        send(socket, new byte[]{(byte) 0xD0, 0});
                        break;
                    default:
                        return;
                }
            }
        } catch (IOException gone) {
            // The client left.
        } finally {
            open.remove(socket);
        }
    }

    /** Sends a status message to whoever is connected. */
    void say(String json) throws IOException {
        byte[] topic = ("device/" + serial + "/report").getBytes(StandardCharsets.UTF_8);
        byte[] text = json.getBytes(StandardCharsets.UTF_8);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(0x30);
        int length = 2 + topic.length + text.length;
        do {
            int part = length & 0x7f;
            length >>= 7;
            out.write(length > 0 ? part | 0x80 : part);
        } while (length > 0);
        out.write(topic.length >> 8);
        out.write(topic.length & 0xff);
        out.write(topic);
        out.write(text);
        for (SSLSocket socket : open) send(socket, out.toByteArray());
    }

    private static void send(SSLSocket socket, byte[] bytes) throws IOException {
        OutputStream out = socket.getOutputStream();
        synchronized (socket) {
            out.write(bytes);
            out.flush();
        }
    }

    void hangUp() {
        for (SSLSocket socket : open) PrinterTls.close(socket);
    }

    int asks() {
        int count = 0;
        for (Received packet : received) if ((packet.type & 0xf0) == 0x30) count++;
        return count;
    }

    @Override
    public void close() throws IOException {
        server.close();
        hangUp();
    }
}
