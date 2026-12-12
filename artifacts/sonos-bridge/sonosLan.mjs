// PROTOTYPE — Sonos control over the home network (UPnP on port 1400), for a
// small HomeHub bridge that lives in the house. Railway can't reach the LAN and a
// browser can't do UPnP, so this runs on a Pi / Mac / Home Assistant box and
// takes commands from HomeHub over one outbound connection (see README.md).
//
// It starts Spotify on an idle room with no Spotify Connect step: the speaker
// plays the Spotify link itself, as whichever Spotify account is added in the
// Sonos app (the same way SoCo's ShareLinkPlugin and Home Assistant do it).
// No dependencies; Node 24.

import { createSocket } from "node:dgram";

export const SPOTIFY_SID = 12; // Spotify's Sonos service id
/** Sonos service "type" = (service id << 8) + 7: 3079 for Spotify (sid 12), 2311 for the older region (sid 9). */
export const serviceType = sid => (sid << 8) + 7;

const KINDS = {
  // SoCo ShareLinkPlugin (soco/plugins/sharelink.py): prefix, item id key, UPnP class.
  track: { prefix: "", key: "00032020", cls: "object.item.audioItem.musicTrack" },
  episode: { prefix: "", key: "00032020", cls: "object.item.audioItem.musicTrack" },
  album: { prefix: "x-rincon-cpcontainer:1004206c", key: "00040000", cls: "object.container.album.musicAlbum" },
  playlist: { prefix: "x-rincon-cpcontainer:1006206c", key: "1006206c", cls: "object.container.playlistContainer" },
  show: { prefix: "x-rincon-cpcontainer:1006206c", key: "1006206c", cls: "object.container.playlistContainer" },
};

const xml = text => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** "spotify:playlist:abc" or an open.spotify.com link → { kind, id }; null for anything else. */
export function parseSpotifyLink(link) {
  const match = /^spotify:(track|album|playlist|episode|show|artist):([A-Za-z0-9]{10,40})$/.exec(link)
    ?? /^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{10,40})(?:\?.*)?$/.exec(link);
  return match ? { kind: match[1], id: match[2] } : null;
}

/**
 * What AddURIToQueue needs for a Spotify item: the URI and its DIDL-Lite metadata.
 * An artist has no queueable form here (SoCo doesn't support it either); HomeHub
 * would play the artist's top tracks as a list of track items instead.
 */
export function spotifyQueueItem(link, { type = serviceType(SPOTIFY_SID), title = "" } = {}) {
  const parsed = parseSpotifyLink(link);
  if (!parsed) throw new Error("not a Spotify link");
  const kind = KINDS[parsed.kind];
  if (!kind) throw new Error(`can't queue a Spotify ${parsed.kind} directly`);
  const encoded = encodeURIComponent(`spotify:${parsed.kind}:${parsed.id}`); // "spotify%3Atrack%3A<id>", ids keep their case
  const uri = `${kind.prefix}${encoded}`;
  const itemId = `${kind.key}${encoded}`;
  const didl = `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">`
    + `<item id="${xml(itemId)}" restricted="true"><dc:title>${xml(title)}</dc:title><upnp:class>${kind.cls}</upnp:class>`
    + `<desc id="cdudn" nameSpace="urn:schemas-rinconnetworks-com:metadata-1-0/">SA_RINCON${type}_X_#Svc${type}-0-Token</desc></item></DIDL-Lite>`;
  return { uri, didl, kind: parsed.kind };
}

/** One SOAP call to a speaker. Returns the response body; throws { upnpError } on a UPnP fault. */
export async function soap(ip, path, service, action, args = {}, { timeoutMs = 5000 } = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>`
    + `<u:${action} xmlns:u="urn:schemas-upnp-org:service:${service}:1">`
    + Object.entries(args).map(([name, value]) => `<${name}>${xml(value)}</${name}>`).join("")
    + `</u:${action}></s:Body></s:Envelope>`;
  const response = await fetch(`http://${ip}:1400${path}`, {
    method: "POST",
    headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPACTION: `"urn:schemas-upnp-org:service:${service}:1#${action}"` },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) {
    const code = /<errorCode>(\d+)<\/errorCode>/.exec(text)?.[1];
    throw Object.assign(new Error(`${action} failed (${response.status}${code ? `, UPnP ${code}` : ""})`), { upnpError: code ? Number(code) : null });
  }
  return text;
}

const AVT = ["/MediaRenderer/AVTransport/Control", "AVTransport"];
const RC = ["/MediaRenderer/RenderingControl/Control", "RenderingControl"];
const GRC = ["/MediaRenderer/GroupRenderingControl/Control", "GroupRenderingControl"];

export const sonos = {
  clearQueue: ip => soap(ip, ...AVT, "RemoveAllTracksFromQueue", { InstanceID: 0 }),
  addToQueue: (ip, item) => soap(ip, ...AVT, "AddURIToQueue", { InstanceID: 0, EnqueuedURI: item.uri, EnqueuedURIMetaData: item.didl, DesiredFirstTrackNumberEnqueued: 0, EnqueueAsNext: 0 }),
  /** Point the room at its own queue (x-rincon-queue:<RINCON id>#0), from the first track. */
  useQueue: (ip, uuid) => soap(ip, ...AVT, "SetAVTransportURI", { InstanceID: 0, CurrentURI: `x-rincon-queue:${uuid}#0`, CurrentURIMetaData: "" }),
  seekTrack: (ip, n) => soap(ip, ...AVT, "Seek", { InstanceID: 0, Unit: "TRACK_NR", Target: n }),
  play: ip => soap(ip, ...AVT, "Play", { InstanceID: 0, Speed: 1 }),
  pause: ip => soap(ip, ...AVT, "Pause", { InstanceID: 0 }),
  next: ip => soap(ip, ...AVT, "Next", { InstanceID: 0 }),
  /** Join a room to the group led by coordinatorUuid. */
  join: (ip, coordinatorUuid) => soap(ip, ...AVT, "SetAVTransportURI", { InstanceID: 0, CurrentURI: `x-rincon:${coordinatorUuid}`, CurrentURIMetaData: "" }),
  leave: ip => soap(ip, ...AVT, "BecomeCoordinatorOfStandaloneGroup", { InstanceID: 0 }),
  setVolume: (ip, percent) => soap(ip, ...RC, "SetVolume", { InstanceID: 0, Channel: "Master", DesiredVolume: Math.max(0, Math.min(100, Math.round(percent))) }),
  setGroupVolume: (ip, percent) => soap(ip, ...GRC, "SetGroupVolume", { InstanceID: 0, DesiredVolume: Math.max(0, Math.min(100, Math.round(percent))) }),
  transportState: async ip => /<CurrentTransportState>(\w+)</.exec(await soap(ip, ...AVT, "GetTransportInfo", { InstanceID: 0 }))?.[1] ?? null,
  queueLength: async ip => Number(/<TotalMatches>(\d+)/.exec(await soap(ip, "/MediaServer/ContentDirectory/Control", "ContentDirectory", "Browse",
    { ObjectID: "Q:0", BrowseFlag: "BrowseDirectChildren", Filter: "*", StartingIndex: 0, RequestedCount: 1, SortCriteria: "" }))?.[1] ?? 0),
  /** Which service types this household offers (3079 or 2311 for Spotify). Doesn't say whether an account is added. */
  serviceTypes: async ip => (/<AvailableServiceTypeList>([^<]*)</.exec(await soap(ip, "/MusicServices/Control", "MusicServices", "ListAvailableServices"))?.[1] ?? "").split(",").filter(Boolean).map(Number),
};

/**
 * Starts a Spotify link on a room from nothing (what HomeHub's "play X in the
 * Sport Court" would do): clear the coordinator's queue, add the item, point
 * the room at its queue, play. Tries the US-region type (3079), then 2311.
 * UPnP 800 means Spotify isn't added in the Sonos app (or needs signing in again).
 */
export async function playSpotifyOnRoom(room, link, { types = [3079, 2311], volume = null } = {}) {
  let lastError = null;
  for (const type of types) {
    const item = spotifyQueueItem(link, { type });
    try {
      await sonos.clearQueue(room.ip);
      await sonos.addToQueue(room.ip, item);
      await sonos.useQueue(room.ip, room.uuid);
      await sonos.seekTrack(room.ip, 1).catch(() => undefined);
      if (volume !== null) await sonos.setGroupVolume(room.ip, volume);
      await sonos.play(room.ip);
      return { ok: true, type };
    } catch (error) {
      lastError = error;
      if (error.upnpError !== 800 && error.upnpError !== 714) break;
    }
  }
  return { ok: false, problem: lastError?.upnpError === 800 ? "spotify_not_added_in_sonos" : "failed", detail: String(lastError?.message ?? lastError) };
}

/** Rooms on this network: SSDP search, then each speaker's zone group state (names, coordinators, pairs). */
export async function discoverRooms({ timeoutMs = 2500 } = {}) {
  const ips = await new Promise(resolve => {
    const found = new Set();
    const socket = createSocket("udp4");
    const message = Buffer.from(["M-SEARCH * HTTP/1.1", "HOST: 239.255.255.250:1900", 'MAN: "ssdp:discover"', "MX: 1", "ST: urn:schemas-upnp-org:device:ZonePlayer:1", "", ""].join("\r\n"));
    socket.on("message", (_data, info) => found.add(info.address));
    socket.bind(() => socket.send(message, 1900, "239.255.255.250"));
    setTimeout(() => { socket.close(); resolve([...found]); }, timeoutMs);
  });
  if (!ips.length) return [];
  const state = (await soap(ips[0], "/ZoneGroupTopology/Control", "ZoneGroupTopology", "GetZoneGroupState")).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const rooms = [];
  for (const group of state.matchAll(/<ZoneGroup Coordinator="([^"]+)"[^>]*>([\s\S]*?)<\/ZoneGroup>/g)) {
    for (const member of group[2].matchAll(/<ZoneGroupMember ([^>]*)/g)) {
      const attr = name => new RegExp(`${name}="([^"]*)"`).exec(member[1])?.[1] ?? null;
      if (attr("Invisible") === "1") continue; // the hidden half of a stereo pair
      rooms.push({ name: attr("ZoneName"), uuid: attr("UUID"), ip: /\/\/([\d.]+):1400/.exec(attr("Location") ?? "")?.[1] ?? null, coordinatorUuid: group[1] });
    }
  }
  return rooms;
}
