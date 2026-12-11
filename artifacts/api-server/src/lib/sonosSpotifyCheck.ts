import { parseSonosFavorites, parseSonosPlaylists, sonosSession, type SonosAppConfig, type SonosTokenStore } from "./sonosClient";
import { getSonosState } from "./kioskSonos";
import { parseSpeakers, spotifySession, type SpotifyAppConfig, type SpotifyTokenStore } from "./spotifyClient";
import { getSpotifyConnectionInfo } from "./spotifyConnection";
import { spotifySpeakerForRoom } from "./musicPlaces";
import { rememberSpotifySpeakers, rememberedSpeakerFor } from "./spotifySpeakerMemory";

// What a parent sees at GET /api/sonos/check (signed in, household admin):
// how HomeHub sees the Sonos rooms next to what Spotify lists, so "Spotify
// can't reach the Sport Court" can be traced to its cause. Read-only: nothing
// plays, regroups or moves. Names appear only in this signed-in response.

export interface SonosSpotifyCheck {
  sonos: {
    rooms: Array<{ name: string; playback: string; playing: string | null; source: string | null; groupedWith: string[] }>;
    favorites: { sent: number; kept: number; items: Array<{ name: string; source: string | null }> } | null;
    playlists: { sent: number; kept: number } | null;
    problem: string | null;
  };
  spotify: {
    account: string | null;
    devices: Array<{ name: string; type: string; active: boolean }>;
    playingOn: string | null;
    problem: string | null;
  };
  rooms: Array<{ room: string; spotifyListsIt: boolean; spotifyName: string | null; rememberedId: boolean }>;
  /** Plain sentences: what looks wrong and what fixes it. */
  findings: string[];
}

const count = (body: unknown, key: string) => {
  const items = (body as Record<string, unknown> | null)?.[key];
  return Array.isArray(items) ? items.length : 0;
};

export async function checkSonosAndSpotify(
  householdId: number,
  sonos: { config: SonosAppConfig; store: SonosTokenStore },
  spotify: { config: SpotifyAppConfig; store: SpotifyTokenStore } | null,
): Promise<SonosSpotifyCheck> {
  const findings: string[] = [];
  const state = await getSonosState(householdId, sonos.config, sonos.store);
  const nameOf = (id: string) => state.rooms.find(room => room.id === id)?.name ?? id;
  const rooms = state.rooms.map(room => {
    const group = state.groups.find(item => item.roomIds.includes(room.id));
    return {
      name: room.name,
      playback: group?.playback ?? "unknown",
      playing: group?.nowPlaying?.title ?? null,
      source: group?.nowPlaying?.source ?? null,
      groupedWith: (group?.roomIds ?? []).filter(id => id !== room.id).map(nameOf),
    };
  });

  let favorites: SonosSpotifyCheck["sonos"]["favorites"] = null;
  let playlists: SonosSpotifyCheck["sonos"]["playlists"] = null;
  let sonosProblem: string | null = state.error?.problem ?? null;
  try {
    const session = sonosSession(householdId, sonos.config, sonos.store);
    const household = encodeURIComponent(await session.sonosHouseholdId());
    const rawFavorites = await session.request("GET", `/households/${household}/favorites`);
    const kept = parseSonosFavorites(rawFavorites);
    favorites = { sent: count(rawFavorites, "items"), kept: kept.length, items: kept.map(item => ({ name: item.name, source: item.source })) };
    const rawPlaylists = await session.request("GET", `/households/${household}/playlists`).catch(() => null);
    playlists = { sent: count(rawPlaylists, "playlists"), kept: parseSonosPlaylists(rawPlaylists).length };
  } catch (error) {
    sonosProblem ??= error instanceof Error ? error.name : "unavailable";
  }

  let devices: SonosSpotifyCheck["spotify"]["devices"] = [];
  let playingOn: string | null = null;
  let spotifyProblem: string | null = spotify ? null : "not_set_up";
  let speakers: ReturnType<typeof parseSpeakers> = [];
  const account = spotify ? (await getSpotifyConnectionInfo(householdId).catch(() => null))?.displayName ?? null : null;
  if (spotify) {
    try {
      const api = spotifySession(householdId, spotify.config, spotify.store);
      const player = await api.request("GET", "/me/player") as { is_playing?: boolean; device?: { name?: string } } | null;
      speakers = parseSpeakers(await api.request("GET", "/me/player/devices"));
      rememberSpotifySpeakers(householdId, speakers);
      devices = speakers.map(speaker => ({ name: speaker.name, type: speaker.type, active: speaker.isActive }));
      playingOn = player?.is_playing ? player.device?.name ?? "a device" : null;
    } catch (error) {
      spotifyProblem = error instanceof Error ? error.name : "unavailable";
    }
  }

  const matches = await Promise.all(state.rooms.map(async room => {
    const listed = spotifySpeakerForRoom(room.name, speakers);
    return { room: room.name, spotifyListsIt: !!listed, spotifyName: listed?.name ?? null, rememberedId: !!(await rememberedSpeakerFor(householdId, room.name)) };
  }));

  // What it means.
  if (favorites && favorites.sent === 0) findings.push("Sonos says this system has no Sonos Favorites, so HomeHub has nothing to wake a room with. That's fine once Spotify lists the rooms.");
  if (favorites && favorites.sent > favorites.kept) findings.push(`Sonos sent ${favorites.sent} favorites but HomeHub could read only ${favorites.kept}: that's a HomeHub bug to fix.`);
  const sonosSpeakers = speakers.filter(speaker => /speaker/i.test(speaker.type));
  if (spotify && !spotifyProblem && matches.length && matches.every(match => !match.spotifyListsIt)) {
    findings.push(sonosSpeakers.length
      ? `Spotify lists ${sonosSpeakers.map(speaker => speaker.name).join(", ")}, but none has a Sonos room's exact name. If one of those is a Sonos room, rename it in the Sonos app to match, or tell us the names.`
      : `Spotify lists no Sonos room right now. Open the Spotify app on a phone signed in as ${account ?? "HomeHub's Spotify account"}, tap the speaker icon: if the Sonos rooms aren't there either, the Sonos app's Spotify is probably a different account (Sonos app → Settings → Services & Voice → Spotify), or those speakers don't support Spotify Connect.`);
  }
  if (playingOn) findings.push(`Spotify is playing on ${playingOn} right now.`);
  for (const room of rooms) {
    if (room.playback === "playing" && !matches.find(match => match.room === room.name)?.spotifyListsIt) {
      findings.push(`${room.name} is playing ${room.playing ?? "something"}${room.source ? ` from ${room.source}` : ""} through the Sonos app, not through HomeHub's Spotify.`);
    }
  }

  return {
    sonos: { rooms, favorites, playlists, problem: sonosProblem },
    spotify: { account, devices, playingOn, problem: spotifyProblem },
    rooms: matches,
    findings,
  };
}
