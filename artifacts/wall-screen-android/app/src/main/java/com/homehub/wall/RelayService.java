package com.homehub.wall;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The Sonos relay: keeps one outbound HTTPS long-poll open to HomeHub
 * (POST /api/relay/poll with this app's relay token), and runs the few
 * commands HomeHub sends on the Sonos rooms it found on this Wi-Fi.
 *
 * It accepts only play (Spotify links), pause, resume, next, previous and
 * volume, only for rooms it discovered itself. It never takes an address,
 * URL or raw request from the server. No ports are opened on the tablet.
 */
public class RelayService extends Service {
    static final String PREFS = "relay";
    static final String KEY_TOKEN = "token";
    static final String KEY_STATUS = "status";
    static final String KEY_ROOMS = "rooms";
    private static final String CHANNEL = "relay";
    private static final int MAX_LINKS = 100;

    private volatile boolean running;
    private Thread loop;
    private WifiManager.WifiLock wifiLock;
    private WifiManager.MulticastLock multicastLock;
    /** Bumped by each play, so a list still being added for an earlier play stops. */
    private final AtomicInteger playGeneration = new AtomicInteger();
    private final ExecutorService background = Executors.newSingleThreadExecutor();
    private volatile List<SonosLan.Room> rooms = new ArrayList<>();
    private volatile long roomsAt = 0;
    private final Object roomsLock = new Object();

    static void start(Context context) {
        if (token(context) == null) return;
        Intent intent = new Intent(context, RelayService.class);
        context.startForegroundService(intent);
    }

    static String token(Context context) {
        return context.getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_TOKEN, null);
    }

    static void setStatus(Context context, String status) {
        context.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_STATUS, status).apply();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Sonos relay", NotificationManager.IMPORTANCE_MIN));
        Notification notification = new Notification.Builder(this, CHANNEL)
                .setContentTitle("HomeHub")
                .setContentText("Ready to play music on your Sonos rooms")
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(1, notification);
        }
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "homehub:relay");
        wifiLock.setReferenceCounted(false);
        wifiLock.acquire();
        multicastLock = wifi.createMulticastLock("homehub:sonos");
        multicastLock.setReferenceCounted(false);
        multicastLock.acquire();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!running) {
            running = true;
            loop = new Thread(this::run, "sonos-relay");
            loop.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (loop != null) loop.interrupt();
        background.shutdownNow();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void run() {
        JSONArray results = new JSONArray();
        long backoff = 2000;
        while (running) {
            String token = token(this);
            if (token == null) break;
            try {
                refreshRooms(false);
                JSONObject body = new JSONObject();
                body.put("rooms", roomsJson());
                body.put("results", results);
                JSONObject reply = post("/api/relay/poll", body, token, 40_000);
                results = new JSONArray();
                backoff = 2000;
                setStatus(this, "connected:" + System.currentTimeMillis());
                JSONArray commands = reply.optJSONArray("commands");
                if (commands == null) continue;
                for (int i = 0; i < commands.length() && i < 10; i++) {
                    JSONObject item = commands.optJSONObject(i);
                    if (item == null) continue;
                    String id = item.optString("id", "");
                    JSONObject result = execute(item.optJSONObject("command"));
                    if (!id.isEmpty() && id.length() <= 32) {
                        result.put("id", id);
                        results.put(result);
                    }
                }
                // The results go back on the very next poll (that's when HomeHub says "Playing…"); the rooms are
                // looked at again meanwhile, from one speaker, not with a slow network-wide search.
                if (commands.length() > 0) refreshRoomsSoon();
            } catch (Unpaired unpaired) {
                // The token was revoked in Settings: forget it and stop.
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove(KEY_TOKEN).putString(KEY_STATUS, "unpaired").apply();
                break;
            } catch (Exception error) {
                setStatus(this, "offline:" + System.currentTimeMillis());
                try {
                    Thread.sleep(backoff);
                } catch (InterruptedException interrupted) {
                    break;
                }
                backoff = Math.min(backoff * 2, 60_000);
            }
        }
        running = false;
        stopSelf();
    }

    private void refreshRoomsSoon() {
        Thread thread = new Thread(() -> {
            synchronized (roomsLock) {
                try {
                    List<SonosLan.Room> found = rooms.isEmpty() ? SonosLan.discover() : SonosLan.zoneGroupState(rooms.get(0).ip);
                    if (!found.isEmpty()) {
                        rooms = found;
                        roomsAt = System.currentTimeMillis();
                    }
                } catch (IOException ignored) {
                    roomsAt = 0; // Look again (with a search, if need be) before the next poll.
                }
            }
        }, "rooms-refresh");
        thread.setDaemon(true);
        thread.start();
    }

    private void refreshRooms(boolean now) {
        if (!now && System.currentTimeMillis() - roomsAt < 60_000 && !rooms.isEmpty()) return;
        synchronized (roomsLock) {
            refreshRoomsLocked(now);
        }
    }

    private void refreshRoomsLocked(boolean now) {
        try {
            List<SonosLan.Room> found = rooms.isEmpty() || now ? SonosLan.discover() : SonosLan.zoneGroupState(rooms.get(0).ip);
            if (found.isEmpty() && !rooms.isEmpty()) found = SonosLan.discover();
            rooms = found;
            roomsAt = System.currentTimeMillis();
            StringBuilder names = new StringBuilder();
            for (SonosLan.Room room : found) names.append(names.length() > 0 ? ", " : "").append(room.name);
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_ROOMS, names.toString()).apply();
        } catch (IOException ignored) {
            // Keep the last rooms; try again next poll.
        }
    }

    private JSONArray roomsJson() throws JSONException {
        JSONArray list = new JSONArray();
        for (SonosLan.Room room : rooms) {
            JSONObject item = new JSONObject();
            item.put("uuid", room.uuid);
            item.put("name", room.name);
            list.put(item);
        }
        return list;
    }

    /** Runs one command after checking it against the allow-list. Never throws. */
    private JSONObject execute(JSONObject command) throws JSONException {
        JSONObject result = new JSONObject();
        result.put("ok", false);
        if (command == null) return result.put("problem", "refused");
        List<SonosLan.Room> known = rooms;
        String kind = command.optString("kind", "");
        try {
            switch (kind) {
                case "play": {
                    List<SonosLan.Room> targets = roomsFrom(command.optJSONArray("rooms"), known);
                    List<String> links = linksFrom(command.optJSONArray("links"));
                    if (targets == null) return result.put("problem", "unknown_room");
                    if (links == null) return result.put("problem", "refused");
                    final int generation = playGeneration.incrementAndGet();
                    SonosLan.playFirst(known, targets, links.get(0));
                    final String leadIp = targets.get(0).ip;
                    final List<String> rest = links.subList(1, links.size());
                    if (!rest.isEmpty()) {
                        background.execute(() -> {
                            for (String link : rest) {
                                if (playGeneration.get() != generation || !running) return;
                                try {
                                    SonosLan.addLink(leadIp, link);
                                } catch (IOException ignored) {
                                    // One song Spotify won't give is skipped.
                                }
                            }
                        });
                    }
                    break;
                }
                case "pause":
                case "resume":
                case "next":
                case "previous": {
                    SonosLan.Room room = SonosLan.find(known, command.optString("room", ""));
                    if (room == null) return result.put("problem", "unknown_room");
                    SonosLan.Room lead = SonosLan.find(known, room.coordinatorUuid);
                    SonosLan.transport(lead != null ? lead.ip : room.ip, kind);
                    break;
                }
                case "volume": {
                    List<SonosLan.Room> targets = roomsFrom(command.optJSONArray("rooms"), known);
                    int percent = command.optInt("percent", -1);
                    if (targets == null) return result.put("problem", "unknown_room");
                    if (percent < 0 || percent > 100) return result.put("problem", "refused");
                    if (targets.size() == 1 && targets.get(0).uuid.equals(targets.get(0).coordinatorUuid)) {
                        SonosLan.groupVolume(targets.get(0).ip, percent);
                    } else {
                        for (SonosLan.Room room : targets) SonosLan.roomVolume(room.ip, percent);
                    }
                    break;
                }
                default:
                    return result.put("problem", "refused");
            }
        } catch (SonosLan.UpnpException error) {
            return result.put("problem", error.code == 800 ? "spotify_not_added" : "failed");
        } catch (IOException error) {
            return result.put("problem", "speaker_unreachable");
        }
        return result.put("ok", true);
    }

    /** Rooms named by uuid, all of which this relay found itself; null if any isn't. */
    private static List<SonosLan.Room> roomsFrom(JSONArray uuids, List<SonosLan.Room> known) {
        if (uuids == null || uuids.length() == 0 || uuids.length() > 32) return null;
        List<SonosLan.Room> list = new ArrayList<>();
        for (int i = 0; i < uuids.length(); i++) {
            SonosLan.Room room = SonosLan.find(known, uuids.optString(i, ""));
            if (room == null) return null;
            if (!list.contains(room)) list.add(room);
        }
        return list;
    }

    /** Plain Spotify links only (track, album, playlist, episode, show); null if any isn't one. */
    private static List<String> linksFrom(JSONArray values) {
        if (values == null || values.length() == 0 || values.length() > MAX_LINKS) return null;
        List<String> list = new ArrayList<>();
        for (int i = 0; i < values.length(); i++) {
            String link = values.optString(i, "");
            if (!SonosLan.SPOTIFY_LINK.matcher(link).matches()) return null;
            list.add(link);
        }
        return list;
    }

    static final class Unpaired extends IOException {}

    /** One HTTPS POST to HomeHub, the only server this app talks to. */
    static JSONObject post(String path, JSONObject body, String token, int readTimeoutMs) throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection) new URL("https://" + BuildConfig.HOMEHUB_HOST + path).openConnection();
        try {
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(readTimeoutMs);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Content-Type", "application/json");
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int status = connection.getResponseCode();
            if (status == 401 && token != null) throw new Unpaired();
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (stream != null) {
                byte[] buffer = new byte[8192];
                int n;
                int total = 0;
                while ((n = stream.read(buffer)) > 0) {
                    total += n;
                    if (total > 1_000_000) throw new IOException("reply too big");
                    out.write(buffer, 0, n);
                }
                stream.close();
            }
            String text = out.toString("UTF-8");
            JSONObject reply = text.isEmpty() ? new JSONObject() : new JSONObject(text);
            if (status >= 400) throw new HttpError(status, reply.optString("error", "HomeHub said no (" + status + ")"));
            return reply;
        } finally {
            connection.disconnect();
        }
    }

    static final class HttpError extends IOException {
        final int status;

        HttpError(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, MODE_PRIVATE);
    }
}
