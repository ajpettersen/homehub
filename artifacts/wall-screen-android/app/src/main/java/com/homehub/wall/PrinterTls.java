package com.homehub.wall;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/**
 * The encrypted connection to the 3D printer, and the check that it really is
 * one before the access code is sent.
 *
 * A Bambu Lab printer's own certificate is signed by Bambu Lab and names its
 * serial number, not its address. So: only Bambu Lab's certificate authorities
 * are trusted (resources/printer/bambu-ca.pem; never the public ones, never
 * "anything"), the name on it must be a serial number, and once HomeHub knows
 * this household's printer it must be that very one. Anything else is refused
 * and there is no way to continue anyway.
 */
final class PrinterTls {
    static final Pattern SERIAL = Pattern.compile("^[0-9A-Z]{10,24}$");
    private static final Pattern COMMON_NAME = Pattern.compile("(?:^|(?<!\\\\)[,+])CN=([^,+]*)");

    /** The certificate isn't one HomeHub recognises, or isn't this household's printer. */
    static final class Unrecognised extends IOException {
        Unrecognised() {
            super("unrecognised printer certificate");
        }
    }

    private final X509TrustManager authorities;

    PrinterTls(List<X509Certificate> anchors) throws GeneralSecurityException, IOException {
        if (anchors.isEmpty()) throw new CertificateException("no certificate authorities");
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null, null);
        for (int i = 0; i < anchors.size(); i++) store.setCertificateEntry("ca" + i, anchors.get(i));
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(store);
        X509TrustManager found = null;
        for (TrustManager manager : factory.getTrustManagers()) {
            if (manager instanceof X509TrustManager) found = (X509TrustManager) manager;
        }
        if (found == null) throw new CertificateException("no trust manager");
        authorities = found;
    }

    static PrinterTls bambu() throws GeneralSecurityException, IOException {
        return new PrinterTls(bundled());
    }

    static List<X509Certificate> bundled() throws GeneralSecurityException, IOException {
        try (InputStream in = PrinterTls.class.getResourceAsStream("/printer/bambu-ca.pem")) {
            if (in == null) throw new IOException("certificate authorities missing");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int n;
            while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
            return fromPem(new String(out.toByteArray(), StandardCharsets.US_ASCII));
        }
    }

    static List<X509Certificate> fromPem(String pem) throws GeneralSecurityException {
        CertificateFactory factory = CertificateFactory.getInstance("X.509");
        List<X509Certificate> list = new ArrayList<>();
        Matcher blocks = Pattern.compile("-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\\s]+-----END CERTIFICATE-----").matcher(pem);
        while (blocks.find()) {
            list.add((X509Certificate) factory.generateCertificate(new ByteArrayInputStream(blocks.group().getBytes(StandardCharsets.US_ASCII))));
        }
        return list;
    }

    /** The serial number a printer's certificate names, or null when it names anything else. */
    static String serialOn(X509Certificate certificate) {
        Matcher names = COMMON_NAME.matcher(certificate.getSubjectX500Principal().getName("RFC2253"));
        if (!names.find()) return null;
        String name = names.group(1);
        return !names.find() && SERIAL.matcher(name).matches() ? name : null;
    }

    /** An open, checked connection and whose it is. */
    static final class Link {
        final SSLSocket socket;
        final String serial;

        Link(SSLSocket socket, String serial) {
            this.socket = socket;
            this.serial = serial;
        }
    }

    /**
     * Connects and checks the certificate. `serial` is this household's printer
     * once known (or what the printer announced itself as), else null.
     * Nothing of HomeHub's is sent before this returns. It gives up after
     * twice `timeoutMs` in all, however slowly the other end answers; `opening`
     * holds the socket meanwhile, so closing that stops it at once.
     */
    Link connect(InetAddress address, int port, String serial, int timeoutMs, AtomicReference<Socket> opening) throws IOException {
        final String[] named = {null};
        final boolean[] refused = {false};
        X509TrustManager check = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("not a server");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                try {
                    authorities.checkServerTrusted(chain, authType);
                    String found = serialOn(chain[0]);
                    if (found == null || (serial != null && !serial.equals(found))) throw new CertificateException("not this printer");
                    named[0] = found;
                } catch (CertificateException | RuntimeException error) {
                    refused[0] = true;
                    throw new CertificateException("unrecognised printer");
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
        Socket plain = new Socket();
        opening.set(plain);
        Thread deadline = new Thread(() -> {
            try {
                Thread.sleep(2L * timeoutMs);
                close(plain);
            } catch (InterruptedException inTime) {
                // It answered.
            }
        }, "printer-deadline");
        deadline.setDaemon(true);
        deadline.start();
        try {
            plain.connect(new InetSocketAddress(address, port), timeoutMs);
            plain.setSoTimeout(timeoutMs);
            SSLContext context = SSLContext.getInstance("TLSv1.2");
            context.init(null, new TrustManager[]{check}, null);
            SSLSocket socket = (SSLSocket) context.getSocketFactory().createSocket(plain, address.getHostAddress(), port, true);
            // Some printers (P2S, 01.02) never answer a TLS 1.3 greeting.
            socket.setEnabledProtocols(new String[]{"TLSv1.2"});
            if (serial != null) {
                SSLParameters parameters = socket.getSSLParameters();
                parameters.setServerNames(Collections.singletonList(new SNIHostName(serial)));
                socket.setSSLParameters(parameters);
            }
            socket.startHandshake();
            // Never go on without this connection's own check having passed.
            if (refused[0] || named[0] == null) throw new Unrecognised();
            return new Link(socket, named[0]);
        } catch (IOException | RuntimeException error) {
            close(plain);
            if (refused[0]) throw new Unrecognised();
            throw error instanceof IOException ? (IOException) error : new IOException("connection failed");
        } catch (GeneralSecurityException error) {
            close(plain);
            throw new IOException("connection failed");
        } finally {
            deadline.interrupt();
            opening.set(null);
        }
    }

    static void close(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // Already gone.
        }
    }
}
