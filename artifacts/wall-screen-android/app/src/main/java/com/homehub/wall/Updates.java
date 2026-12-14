package com.homehub.wall;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Updates for this app, without the Play Store:
 *
 * 1. Now and then (when the wall screen opens or the screen wakes, then about
 *    every 6 hours; UpdateButton.due) the app reads a small version file
 *    published with each release: its version number, release name ("v9") and
 *    the APK's SHA-256. Fixed address; no GitHub API, no token.
 * 2. When it's newer, the wall screen shows an "Update to v9" button in its
 *    top-right corner, the status screen shows "Update available" and the
 *    relay's notification says so. Nothing downloads until a parent taps Update
 *    (after the wall screen's exit PIN, if one is set; UpdateFlow).
 * 3. The APK only ever comes from the fixed release address, over https, with
 *    redirects only to GitHub's own download hosts. Nothing from the version
 *    file or the web page can change where it comes from.
 * 4. Before Android sees it, the file must match the version file's SHA-256, be
 *    this app (same package name), be newer, and be signed by exactly the same
 *    certificate as the installed app. Otherwise it's deleted and the screen
 *    says why.
 * 5. Android's own installer then asks the parent to approve it. Nothing installs silently.
 */
final class Updates {
    private Updates() {}

    static final String RELEASE = "https://github.com/ajpettersen/homehub/releases/latest/download/";
    static final String VERSION_URL = RELEASE + "homehub-wall-screen.json";
    static final String APK_URL = RELEASE + "homehub-wall-screen.apk";
    static final long CHECK_EVERY_MS = UpdateButton.CHECK_EVERY_MS;
    private static final long MAX_APK_BYTES = 60L * 1024 * 1024;
    private static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");

    static final String KEY_CHECKED_AT = "update_checked_at";
    static final String KEY_AVAILABLE_CODE = "update_code";
    static final String KEY_AVAILABLE_NAME = "update_name";
    static final String KEY_AVAILABLE_SHA = "update_sha256";
    static final String KEY_AVAILABLE_RELEASE = "update_release";
    static final String KEY_MESSAGE = "update_message";

    static final class UpdateException extends IOException {
        UpdateException(String message) {
            super(message);
        }
    }

    static SharedPreferences prefs(Context context) {
        return RelayService.prefs(context);
    }

    static long installedCode(Context context) {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).getLongVersionCode();
        } catch (PackageManager.NameNotFoundException impossible) {
            return Long.MAX_VALUE;
        }
    }

    /** The newer version waiting, or null. */
    static String availableName(Context context) {
        SharedPreferences prefs = prefs(context);
        long code = prefs.getLong(KEY_AVAILABLE_CODE, 0);
        if (code <= installedCode(context)) return null;
        return prefs.getString(KEY_AVAILABLE_NAME, "a newer version");
    }

    private static final java.util.concurrent.atomic.AtomicBoolean checking = new java.util.concurrent.atomic.AtomicBoolean();
    private static final String CHANNEL = "updates";

    /** The wall screen's Update button words ("Update to v9"), or null when nothing newer is published. */
    static String buttonLabel(Context context) {
        SharedPreferences prefs = prefs(context);
        return UpdateButton.label(prefs.getLong(KEY_AVAILABLE_CODE, 0), installedCode(context), prefs.getString(KEY_AVAILABLE_RELEASE, ""));
    }

    /** Checks in the background when 6 hours have passed since the last check; tells the parent quietly if there's news. */
    static void checkSoon(Context context) {
        checkSoon(context, false);
    }

    /** woke: the wall screen just opened or the screen just woke (checks unless one ran in the last 10 minutes). */
    static void checkSoon(Context context, boolean woke) {
        Context app = context.getApplicationContext();
        if (!due(app, woke) || !checking.compareAndSet(false, true)) return;
        Thread thread = new Thread(() -> {
            try {
                check(app);
            } catch (UpdateException refused) {
                if (refused.getMessage().startsWith("There's no published")) {
                    // Releases before the version file existed: nothing to say.
                    prefs(app).edit().putLong(KEY_CHECKED_AT, System.currentTimeMillis()).apply();
                    return;
                }
                // Something specific (an unexpected host, an unreadable file): shown on the status screen.
                prefs(app).edit().putString(KEY_MESSAGE, refused.getMessage()).putLong(KEY_CHECKED_AT, System.currentTimeMillis() - CHECK_EVERY_MS + 60L * 60 * 1000).apply();
            } catch (IOException ignored) {
                // Offline or no release yet: try again on the next round, not straight away.
                prefs(app).edit().putLong(KEY_CHECKED_AT, System.currentTimeMillis() - CHECK_EVERY_MS + 60L * 60 * 1000).apply();
            } finally {
                checking.set(false);
            }
            notifyIfAvailable(app);
        }, "update-check");
        thread.setDaemon(true);
        thread.start();
    }

    /** One quiet notification; tapping it opens the status screen, where the PIN is asked before anything happens. */
    static void notifyIfAvailable(Context context) {
        android.app.NotificationManager manager = context.getSystemService(android.app.NotificationManager.class);
        String name = availableName(context);
        if (name == null) {
            manager.cancel(2);
            return;
        }
        manager.createNotificationChannel(new android.app.NotificationChannel(CHANNEL, "App updates", android.app.NotificationManager.IMPORTANCE_LOW));
        Intent open = new Intent(context, PairActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent tap = PendingIntent.getActivity(context, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        manager.notify(2, new android.app.Notification.Builder(context, CHANNEL)
                .setContentTitle("HomeHub update available")
                .setContentText("Tap Update at the top right of the wall screen.")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build());
    }

    static boolean due(Context context) {
        return due(context, false);
    }

    static boolean due(Context context, boolean woke) {
        return UpdateButton.due(System.currentTimeMillis(), prefs(context).getLong(KEY_CHECKED_AT, 0), woke);
    }

    /** Reads the version file and remembers what it says. Never downloads the APK. Network thread only. */
    static void check(Context context) throws IOException {
        byte[] bytes = fetch(VERSION_URL, 64 * 1024, null);
        long code;
        String name;
        String sha;
        String release;
        try {
            JSONObject version = new JSONObject(new String(bytes, java.nio.charset.StandardCharsets.UTF_8));
            code = version.getLong("versionCode");
            name = version.optString("versionName", "").replaceAll("[^0-9A-Za-z.\\-]", "");
            sha = version.getString("sha256").toLowerCase(Locale.ROOT);
            release = UpdateButton.release(version.optString("release", ""));
        } catch (JSONException error) {
            throw new UpdateException("The version file couldn't be read.");
        }
        if (code <= 0 || !SHA256.matcher(sha).matches()) throw new UpdateException("The version file couldn't be read.");
        prefs(context).edit()
                .putLong(KEY_CHECKED_AT, System.currentTimeMillis())
                .putLong(KEY_AVAILABLE_CODE, code)
                .putString(KEY_AVAILABLE_NAME, name.isEmpty() ? "version " + code : name.length() > 20 ? name.substring(0, 20) : name)
                .putString(KEY_AVAILABLE_SHA, sha)
                .putString(KEY_AVAILABLE_RELEASE, release)
                .apply();
    }

    /**
     * Downloads the APK from the fixed release address, checks it, and hands it
     * to Android's installer, which asks the parent to approve. Network thread only.
     */
    static void downloadAndInstall(Context context) throws IOException {
        downloadAndInstall(context, null);
    }

    /** beforeInstall runs (on this thread) once the download passed every check, just before Android's installer gets it. */
    static void downloadAndInstall(Context context, Runnable beforeInstall) throws IOException {
        // The latest version file first, so the hash matches the APK being served now.
        check(context);
        if (availableName(context) == null) throw new UpdateException("This is already the newest version.");
        String expectedSha = prefs(context).getString(KEY_AVAILABLE_SHA, "");

        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new UpdateException("There's no room to download the update.");
        File apk = new File(dir, "update.apk");
        try {
            fetch(APK_URL, MAX_APK_BYTES, apk);
            verify(context, apk, expectedSha);
            if (beforeInstall != null) beforeInstall.run();
            install(context, apk);
        } finally {
            if (!apk.delete()) apk.deleteOnExit();
        }
    }

    /** The checks before Android ever sees the file. */
    static void verify(Context context, File apk, String expectedSha) throws IOException {
        if (!sha256(apk).equals(expectedSha)) throw new UpdateException("The download didn't match the release. Nothing was installed; try again later.");
        PackageManager manager = context.getPackageManager();
        PackageInfo update = manager.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNING_CERTIFICATES);
        if (update == null || !context.getPackageName().equals(update.packageName)) {
            throw new UpdateException("The download isn't the HomeHub wall screen app. Nothing was installed.");
        }
        if (update.getLongVersionCode() <= installedCode(context)) throw new UpdateException("This is already the newest version.");
        PackageInfo installed;
        try {
            installed = manager.getPackageInfo(context.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
        } catch (PackageManager.NameNotFoundException impossible) {
            throw new UpdateException("Couldn't check this app's own signature.");
        }
        if (update.signingInfo == null || installed.signingInfo == null
                || update.signingInfo.hasMultipleSigners() != installed.signingInfo.hasMultipleSigners()
                || !certificates(update.signingInfo.getApkContentsSigners()).equals(certificates(installed.signingInfo.getApkContentsSigners()))) {
            throw new UpdateException("The download isn't signed with this app's key. Nothing was installed.");
        }
    }

    private static Set<String> certificates(Signature[] signatures) throws IOException {
        Set<String> found = new HashSet<>();
        if (signatures == null) return found;
        for (Signature signature : signatures) found.add(hex(digest().digest(signature.toByteArray())));
        return found;
    }

    /** Android's installer, through a session: it shows its own "Do you want to update this app?" screen. */
    static void install(Context context, File apk) throws IOException {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        params.setSize(apk.length());
        // Always Android's own "Do you want to update this app?", never left to a default.
        if (android.os.Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("homehub-wall-screen.apk", 0, apk.length())) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
                session.fsync(out);
            }
            Intent done = new Intent(context, UpdateReceiver.class).setPackage(context.getPackageName());
            // Mutable: the installer adds the status (and its own approval screen) to this intent.
            PendingIntent callback = PendingIntent.getBroadcast(context, id, done, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            session.commit(callback.getIntentSender());
        } catch (IOException | RuntimeException error) {
            installer.abandonSession(id);
            throw error instanceof IOException ? (IOException) error : new UpdateException("Android couldn't start the update.");
        }
    }

    /**
     * GET over https from GitHub only, following at most 5 redirects to GitHub's
     * own download hosts. Into `file` when given (then returns null), else into memory.
     */
    private static byte[] fetch(String address, long maxBytes, File file) throws IOException {
        String next = address;
        for (int hop = 0; hop < 6; hop++) {
            URL url = new URL(next);
            if (!"https".equals(url.getProtocol()) || !allowedHost(url.getHost())) throw new UpdateException("The update came from an unexpected place. Nothing was installed.");
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            try {
                connection.setConnectTimeout(15_000);
                connection.setReadTimeout(30_000);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Accept", "application/octet-stream");
                int status = connection.getResponseCode();
                if (status >= 300 && status < 400) {
                    String location = connection.getHeaderField("Location");
                    if (location == null) throw new UpdateException("The release couldn't be reached.");
                    next = new URL(url, location).toString();
                    continue;
                }
                if (status == 404) throw new UpdateException("There's no published update yet.");
                if (status != 200) throw new UpdateException("The release couldn't be reached (" + status + ").");
                long length = connection.getContentLengthLong();
                if (length > maxBytes) throw new UpdateException("The download is too big.");
                try (InputStream in = connection.getInputStream(); OutputStream out = file != null ? new FileOutputStream(file) : new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[64 * 1024];
                    long total = 0;
                    int n;
                    while ((n = in.read(buffer)) > 0) {
                        total += n;
                        if (total > maxBytes) throw new UpdateException("The download is too big.");
                        out.write(buffer, 0, n);
                    }
                    return file != null ? null : ((ByteArrayOutputStream) out).toByteArray();
                }
            } finally {
                connection.disconnect();
            }
        }
        throw new UpdateException("The release couldn't be reached.");
    }

    /** github.com for the release address, and GitHub's own hosts for the files it redirects to. */
    static boolean allowedHost(String host) {
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("github.com") || h.equals("objects.githubusercontent.com") || h.equals("release-assets.githubusercontent.com");
    }

    private static String sha256(File file) throws IOException {
        MessageDigest digest = digest();
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int n;
            while ((n = in.read(buffer)) > 0) digest.update(buffer, 0, n);
        }
        return hex(digest.digest());
    }

    private static MessageDigest digest() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IOException(impossible);
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b));
        return out.toString();
    }
}
