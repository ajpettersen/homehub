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
  /** For Settings: each room in one word, the likely cause in one sentence, and the steps that fix it. */
  diagnosis: SonosDiagnosis;
}

export type RoomReach = "ready" | "through_room" | "not_set_up";
export type SonosCause = "none" | "not_added" | "other_account" | "not_used" | "unknown";

export interface SonosDiagnosis {
  rooms: Array<{ room: string; reach: RoomReach; through: string | null }>;
  cause: SonosCause;
  /** One calm sentence, or null when every room is ready. */
  summary: string | null;
  /** The fix, step by step (empty when nothing needs fixing). */
  steps: string[];
}

/** The one-time fix, in the order a parent does it, for HomeHub's Spotify account. */
export function sonosFixSteps(account: string | null, room: string | null, cause: SonosCause): string[] {
  const who = account ? `${account} (HomeHub's Spotify account)` : "the Spotify account HomeHub uses";
  const where = room ?? "each Sonos room";
  const steps = [
    "On your phone, open the Sonos app.",
    "Tap Settings (the gear, or your account icon then Settings), then Services & Voice (or Manage → Services).",
    cause === "other_account"
      ? `Tap Spotify. If it's signed in as someone else, remove it, then Add a Service → Spotify and sign in as ${who}.`
      : `Under Music & Content, look for Spotify. If it isn't there, tap Add a Service → Spotify and sign in as ${who}. If it's there with another account, add ${who} as well.`,
    `Open the Spotify app on a phone signed in as ${who}, play anything, tap the speaker icon and pick ${where}.`,
    "Come back here and tap Check again.",
  ];
  return cause === "not_used" ? steps.slice(3) : steps;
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

  // Each room in one word, and the likely cause.
  const listed = (name: string) => matches.find(match => match.room === name)?.spotifyListsIt ?? false;
  const helper = state.rooms.find(room => listed(room.name) && rooms.find(item => item.name === room.name)?.playback === "idle")?.name ?? null;
  const reach = state.rooms.map(room => {
    if (listed(room.name)) return { room: room.name, reach: "ready" as const, through: null };
    const leader = state.rooms.find(item => item.id === state.groups.find(group => group.roomIds.includes(room.id))?.coordinatorId);
    const through = leader && leader.id !== room.id && listed(leader.name) ? leader.name : helper;
    return { room: room.name, reach: through ? "through_room" as const : "not_set_up" as const, through };
  });
  const missing = reach.filter(item => item.reach !== "ready");
  const spotifyThroughSonos = rooms.some(room => room.source && /spotify/i.test(room.source)) || (favorites?.items.some(item => /spotify/i.test(item.source ?? "")) ?? false);
  let cause: SonosCause = "none";
  if (missing.length && (!spotify || spotifyProblem)) cause = "unknown";
  else if (missing.length && matches.some(match => match.spotifyListsIt)) cause = "not_used";
  else if (missing.length && spotifyThroughSonos) cause = "other_account";
  else if (missing.length) cause = "not_added";
  const first = missing[0]?.room ?? null;
  const accountName = account ? `HomeHub's Spotify account (${account})` : "HomeHub's Spotify account";
  // No rooms at all: nothing below can say anything useful, and an empty list looked like "all fine".
  const noRooms = state.rooms.length === 0
    ? (state.error ? "HomeHub couldn't read your Sonos rooms just now. Try again in a minute."
      : "Sonos shows no rooms in the Sonos system HomeHub is connected to. If your speakers are in the Sonos app, disconnect Sonos here and connect again, signing in with the Sonos account those speakers are on.")
    : null;
  const summary = noRooms ? noRooms : cause === "none" ? null
    : cause === "not_used" ? `Spotify sees your other Sonos speakers but not ${missing.map(item => item.room).join(", ")} yet; HomeHub plays there through ${missing[0].through ?? "another room"} until it does.`
    : cause === "other_account" ? `Your Sonos plays Spotify with a different account than ${accountName}, so Spotify can't reach ${first} for HomeHub.`
    : cause === "not_added" ? `Spotify doesn't see any of your Sonos speakers, so Spotify probably isn't added in the Sonos app with ${accountName}.`
    : "HomeHub couldn't ask Spotify about your speakers just now. Try again in a minute.";
  const diagnosis: SonosDiagnosis = {
    rooms: reach,
    cause,
    summary,
    steps: cause === "none" || cause === "unknown" ? [] : sonosFixSteps(account, missing.length === 1 ? first : null, cause),
  };

  return {
    diagnosis,
    sonos: { rooms, favorites, playlists, problem: sonosProblem },
    spotify: { account, devices, playingOn, problem: spotifyProblem },
    rooms: matches,
    findings,
  };
}
