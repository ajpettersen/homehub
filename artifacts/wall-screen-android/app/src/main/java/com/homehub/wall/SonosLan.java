package com.homehub.wall;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Sonos control over the home network (UPnP SOAP on port 1400), the same way
 * SoCo's ShareLinkPlugin and Home Assistant start Spotify on a speaker: the
 * speaker plays a Spotify link itself, as the Spotify account added in the
 * Sonos app, so an idle room needs no Spotify Connect step.
 *
 * Only addresses found by SSDP on this network are ever contacted.
 */
final class SonosLan {
    static final class Room {
        final String uuid;
        final String name;
        final String ip;
        final String coordinatorUuid;

        Room(String uuid, String name, String ip, String coordinatorUuid) {
            this.uuid = uuid;
            this.name = name;
            this.ip = ip;
            this.coordinatorUuid = coordinatorUuid;
        }
    }

    /** A UPnP fault from a speaker, e.g. 800 = Spotify isn't added in the Sonos app. */
    static final class UpnpException extends IOException {
        final int code;

        UpnpException(String action, int status, int code) {
            super(action + " failed (" + status + (code > 0 ? ", UPnP " + code : "") + ")");
            this.code = code;
        }
    }

    static final Pattern ROOM_UUID = Pattern.compile("^RINCON_[A-Za-z0-9]{10,40}$");
    static final Pattern SPOTIFY_LINK = Pattern.compile("^spotify:(track|album|playlist|episode|show):([A-Za-z0-9]{10,40})$");
    private static final Pattern PRIVATE_IP = Pattern.compile("^(10\\.\\d{1,3}|192\\.168|172\\.(1[6-9]|2\\d|3[01]))\\.\\d{1,3}\\.\\d{1,3}$");
    /** Spotify's Sonos service type: (service id 12 << 8) + 7, or 2311 in the older region. */
    private static final int[] SPOTIFY_TYPES = {3079, 2311};
    private static volatile int workingType = 0;

    private SonosLan() {}

    // ── discovery ──

    /** Rooms on this network: an SSDP search, then one speaker's zone group state. */
    static List<Room> discover() throws IOException {
        Set<String> ips = new LinkedHashSet<>();
        String search = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\n"
                + "ST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n";
        byte[] bytes = search.getBytes(StandardCharsets.US_ASCII);
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setSoTimeout(800);
            InetAddress group = InetAddress.getByName("239.255.255.250");
            for (int attempt = 0; attempt < 2; attempt++) {
                socket.send(new DatagramPacket(bytes, bytes.length, group, 1900));
            }
            long end = System.currentTimeMillis() + 2500;
            byte[] buffer = new byte[2048];
            while (System.currentTimeMillis() < end) {
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException timeout) {
                    continue;
                }
                String address = packet.getAddress().getHostAddress();
                String reply = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.US_ASCII);
                if (PRIVATE_IP.matcher(address).matches() && reply.contains("ZonePlayer")) ips.add(address);
            }
        }
        // One speaker describes its whole Sonos system, but a home can have more than one system (a sport
        // court or garage set up on its own): ask each speaker no system found so far covers, and merge.
        List<Room> rooms = new ArrayList<>();
        Set<String> covered = new LinkedHashSet<>();
        for (String ip : ips) {
            if (covered.contains(ip)) continue;
            try {
                for (Room room : zoneGroupState(ip)) {
                    covered.add(room.ip);
                    if (rooms.size() < 32 && !contains(rooms, room.uuid)) rooms.add(room);
                }
                covered.add(ip);
            } catch (IOException ignored) {
                // Try the next speaker.
            }
        }
        return rooms;
    }


    /** The rooms (not the hidden half of a stereo pair), with each room's group leader. */
    static List<Room> zoneGroupState(String ip) throws IOException {
        String state = unescape(soap(ip, "/ZoneGroupTopology/Control", "ZoneGroupTopology", "GetZoneGroupState", new String[0]));
        List<Room> rooms = new ArrayList<>();
        Matcher groups = Pattern.compile("<ZoneGroup Coordinator=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</ZoneGroup>").matcher(state);
        while (groups.find()) {
            Matcher members = Pattern.compile("<ZoneGroupMember ([^>]*)").matcher(groups.group(2));
            while (members.find()) {
                String attributes = members.group(1);
                if ("1".equals(attr(attributes, "Invisible"))) continue;
                String uuid = attr(attributes, "UUID");
                String name = attr(attributes, "ZoneName");
                String location = attr(attributes, "Location");
                Matcher host = Pattern.compile("//([\\d.]+):1400/").matcher(location == null ? "" : location);
                if (uuid == null || name == null || !ROOM_UUID.matcher(uuid).matches() || !host.find() || !PRIVATE_IP.matcher(host.group(1)).matches()) continue;
                if (rooms.size() >= 32) break;
                rooms.add(new Room(uuid, name, host.group(1), groups.group(1)));
            }
        }
        return rooms;
    }

    // ── commands ──

    /**
     * Plays Spotify links on rooms: the first room leads, the others join it,
     * rooms that were with it but weren't asked for leave, then its queue gets
     * the first link and plays. Returns how many links are still to be added
     * (the caller adds them after the music has started).
     */
    static void playFirst(List<Room> all, List<Room> targets, String firstLink) throws IOException {
        Room lead = targets.get(0);
        if (!lead.uuid.equals(lead.coordinatorUuid)) avt(lead.ip, "BecomeCoordinatorOfStandaloneGroup", new String[] {"InstanceID", "0"});
        for (Room room : all) {
            boolean wanted = contains(targets, room.uuid);
            if (!wanted && room.coordinatorUuid.equals(lead.uuid) && !room.uuid.equals(lead.uuid)) {
                avt(room.ip, "BecomeCoordinatorOfStandaloneGroup", new String[] {"InstanceID", "0"});
            }
        }
        for (Room room : targets) {
            if (room == lead || room.coordinatorUuid.equals(lead.uuid)) continue;
            avt(room.ip, "SetAVTransportURI", new String[] {"InstanceID", "0", "CurrentURI", "x-rincon:" + lead.uuid, "CurrentURIMetaData", ""});
        }
        avt(lead.ip, "RemoveAllTracksFromQueue", new String[] {"InstanceID", "0"});
        addLink(lead.ip, firstLink);
        avt(lead.ip, "SetAVTransportURI", new String[] {"InstanceID", "0", "CurrentURI", "x-rincon-queue:" + lead.uuid + "#0", "CurrentURIMetaData", ""});
        try {
            avt(lead.ip, "Seek", new String[] {"InstanceID", "0", "Unit", "TRACK_NR", "Target", "1"});
        } catch (UpnpException ignored) {
            // Already at the first track.
        }
        avt(lead.ip, "Play", new String[] {"InstanceID", "0", "Speed", "1"});
    }

    /** Adds one Spotify link to a room's queue, trying Spotify's two service types. */
    static void addLink(String ip, String link) throws IOException {
        UpnpException last = null;
        int[] order = workingType != 0 ? new int[] {workingType} : SPOTIFY_TYPES;
        for (int type : order) {
            String[] item = queueItem(link, type);
            try {
                avt(ip, "AddURIToQueue", new String[] {"InstanceID", "0", "EnqueuedURI", item[0], "EnqueuedURIMetaData", item[1],
                        "DesiredFirstTrackNumberEnqueued", "0", "EnqueueAsNext", "0"});
                workingType = type;
                return;
            } catch (UpnpException error) {
                last = error;
                if (error.code != 800 && error.code != 714) throw error;
            }
        }
        if (workingType != 0) {
            workingType = 0; // Spotify may have been re-added with another region: try both next time.
        }
        throw last;
    }

    static void transport(String ip, String kind) throws IOException {
        switch (kind) {
            case "pause": avt(ip, "Pause", new String[] {"InstanceID", "0"}); break;
            case "resume": avt(ip, "Play", new String[] {"InstanceID", "0", "Speed", "1"}); break;
            case "next": avt(ip, "Next", new String[] {"InstanceID", "0"}); break;
            case "previous": avt(ip, "Previous", new String[] {"InstanceID", "0"}); break;
            default: throw new IOException("unknown");
        }
    }

    /** Shuffle and repeat for a group (run on its leader): NORMAL, SHUFFLE_NOREPEAT, REPEAT_ALL… */
    static void playMode(String ip, String mode) throws IOException {
        if (!PLAY_MODE.matcher(mode).matches()) throw new IOException("unknown play mode");
        avt(ip, "SetPlayMode", new String[] {"InstanceID", "0", "NewPlayMode", mode});
    }

    /** What a group leader is playing, read from the speaker for HomeHub's player. Plain values only. */
    static final class State {
        String transport = "";
        String trackUri = "";
        String title = "";
        String artist = "";
        String album = "";
        long positionMs = -1;
        long durationMs = -1;
        String playMode = "";
    }

    static State state(String ip) throws IOException {
        State state = new State();
        state.transport = tag(avt(ip, "GetTransportInfo", new String[] {"InstanceID", "0"}), "CurrentTransportState");
        String position = avt(ip, "GetPositionInfo", new String[] {"InstanceID", "0"});
        state.trackUri = unescape(tag(position, "TrackURI"));
        state.positionMs = clock(tag(position, "RelTime"));
        state.durationMs = clock(tag(position, "TrackDuration"));
        // TrackMetaData is DIDL-Lite, escaped inside the SOAP reply.
        String didl = unescape(tag(position, "TrackMetaData"));
        state.title = unescape(tag(didl, "dc:title"));
        state.artist = unescape(tag(didl, "dc:creator"));
        state.album = unescape(tag(didl, "upnp:album"));
        try {
            state.playMode = tag(avt(ip, "GetTransportSettings", new String[] {"InstanceID", "0"}), "PlayMode");
        } catch (UpnpException ignored) {
            // Some sources (a line-in) don't say.
        }
        return state;
    }

    private static final Pattern PLAY_MODE = Pattern.compile("^(NORMAL|REPEAT_ALL|REPEAT_ONE|SHUFFLE_NOREPEAT|SHUFFLE|SHUFFLE_REPEAT_ONE)$");

    /** The text of the first <name>…</name>, cut to 2,000 characters; empty if missing. */
    private static String tag(String text, String name) {
        Matcher match = Pattern.compile("<" + Pattern.quote(name) + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + Pattern.quote(name) + ">").matcher(text);
        if (!match.find()) return "";
        String value = match.group(1).trim();
        return value.length() > 2000 ? value.substring(0, 2000) : value;
    }

    /** "0:03:25" → ms; -1 when it isn't a time (NOT_IMPLEMENTED for radio). */
    private static long clock(String text) {
        Matcher match = Pattern.compile("^(\\d{1,2}):(\\d{2}):(\\d{2})").matcher(text);
        if (!match.find()) return -1;
        return ((Long.parseLong(match.group(1)) * 60 + Long.parseLong(match.group(2))) * 60 + Long.parseLong(match.group(3))) * 1000;
    }

    static void groupVolume(String ip, int percent) throws IOException {
        soap(ip, "/MediaRenderer/GroupRenderingControl/Control", "GroupRenderingControl", "SetGroupVolume",
                new String[] {"InstanceID", "0", "DesiredVolume", Integer.toString(percent)});
    }

    static void roomVolume(String ip, int percent) throws IOException {
        soap(ip, "/MediaRenderer/RenderingControl/Control", "RenderingControl", "SetVolume",
                new String[] {"InstanceID", "0", "Channel", "Master", "DesiredVolume", Integer.toString(percent)});
    }

    // ── Spotify links ──

    /** URI and DIDL metadata for a Spotify link, as SoCo's ShareLinkPlugin builds them. */
    static String[] queueItem(String link, int type) throws IOException {
        Matcher match = SPOTIFY_LINK.matcher(link);
        if (!match.matches()) throw new IOException("not a Spotify link");
        String kind = match.group(1);
        String encoded = URLEncoder.encode("spotify:" + kind + ":" + match.group(2), "UTF-8"); // spotify%3Atrack%3A<id>
        String prefix;
        String key;
        String upnpClass;
        switch (kind) {
            case "album":
                prefix = "x-rincon-cpcontainer:1004206c"; key = "00040000"; upnpClass = "object.container.album.musicAlbum"; break;
            case "playlist":
            case "show":
                prefix = "x-rincon-cpcontainer:1006206c"; key = "1006206c"; upnpClass = "object.container.playlistContainer"; break;
            default:
                prefix = ""; key = "00032020"; upnpClass = "object.item.audioItem.musicTrack"; break;
        }
        String didl = "<DIDL-Lite xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\" "
                + "xmlns:r=\"urn:schemas-rinconnetworks-com:metadata-1-0/\" xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\">"
                + "<item id=\"" + key + encoded + "\" restricted=\"true\"><dc:title></dc:title><upnp:class>" + upnpClass + "</upnp:class>"
                + "<desc id=\"cdudn\" nameSpace=\"urn:schemas-rinconnetworks-com:metadata-1-0/\">SA_RINCON" + type + "_X_#Svc" + type + "-0-Token</desc>"
                + "</item></DIDL-Lite>";
        return new String[] {prefix + encoded, didl};
    }

    // ── SOAP ──

    private static String avt(String ip, String action, String[] args) throws IOException {
        return soap(ip, "/MediaRenderer/AVTransport/Control", "AVTransport", action, args);
    }

    static String soap(String ip, String path, String service, String action, String[] args) throws IOException {
        if (!PRIVATE_IP.matcher(ip).matches()) throw new IOException("not a local address");
        StringBuilder body = new StringBuilder("<?xml version=\"1.0\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" "
                + "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:" + action
                + " xmlns:u=\"urn:schemas-upnp-org:service:" + service + ":1\">");
        for (int i = 0; i + 1 < args.length; i += 2) {
            body.append('<').append(args[i]).append('>').append(xml(args[i + 1])).append("</").append(args[i]).append('>');
        }
        body.append("</u:").append(action).append("></s:Body></s:Envelope>");
        HttpURLConnection connection = (HttpURLConnection) new URL("http://" + ip + ":1400" + path).openConnection();
        try {
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(6000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
            connection.setRequestProperty("SOAPACTION", "\"urn:schemas-upnp-org:service:" + service + ":1#" + action + "\"");
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(bytes);
            }
            int status = connection.getResponseCode();
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String text = stream == null ? "" : read(stream);
            if (status >= 400) {
                Matcher code = Pattern.compile("<errorCode>(\\d+)</errorCode>").matcher(text);
                throw new UpnpException(action, status, code.find() ? Integer.parseInt(code.group(1)) : 0);
            }
            return text;
        } finally {
            connection.disconnect();
        }
    }

    private static String read(InputStream stream) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int total = 0;
        int n;
        while ((n = stream.read(buffer)) > 0) {
            total += n;
            if (total > 2_000_000) throw new IOException("reply too big");
            out.write(buffer, 0, n);
        }
        stream.close();
        return out.toString("UTF-8");
    }

    private static String xml(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    private static String unescape(String text) {
        return text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&");
    }

    private static String attr(String attributes, String name) {
        Matcher match = Pattern.compile("(?:^|\\s)" + name + "=\"([^\"]*)\"").matcher(attributes);
        return match.find() ? match.group(1) : null;
    }

    static boolean contains(List<Room> rooms, String uuid) {
        for (Room room : rooms) if (room.uuid.equals(uuid)) return true;
        return false;
    }

    static Room find(List<Room> rooms, String uuid) {
        for (Room room : rooms) if (room.uuid.equals(uuid)) return room;
        return null;
    }
}
