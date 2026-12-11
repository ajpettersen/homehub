import type { Request } from "express";
import { SpotifyError, problemMessage, type SpotifyAppConfig } from "./spotifyClient";
import { spotifyTokenStore } from "./spotifyConnection";
import { precheckMusicCommand, type MusicCommand } from "./kioskMusic";
import { getAllowExplicit } from "./kioskMusicSettings";
import { SonosError, sonosConfig, sonosProblemMessage } from "./sonosClient";
import { sonosTokenStore } from "./sonosConnection";
import { getSonosState, readyRoomsForSpotify } from "./kioskSonos";
import { roomNotInSpotifyReply } from "./musicPlaces";

// Playing on Sonos rooms (a "place") from the signed-in app's Music page,
// the same way the wall screen's /api/kiosk/music/:action does: check that
// the play can happen, then group the rooms and start Spotify on them, and
// point the command at that speaker. Only play and play-item take rooms.

export type RoomPrep = { ok: true } | { ok: false; problem: string; error: string };

export async function prepareRoomsForPlay(
  householdId: number,
  command: Extract<MusicCommand, { kind: "play" | "play_item" }>,
  roomIds: string[],
  config: SpotifyAppConfig,
  log: Request["log"],
): Promise<RoomPrep> {
  const sonos = sonosConfig();
  if (!sonos) return { ok: false, problem: "not_set_up", error: "Sonos isn't set up for HomeHub yet." };
  // Everything that could refuse the play is checked before the speakers are regrouped.
  try {
    await precheckMusicCommand(householdId, command, config, spotifyTokenStore, await getAllowExplicit(householdId));
  } catch (err) {
    const known = err instanceof SpotifyError ? err.problem : "unavailable";
    if (known === "unavailable") log.warn({ err: err instanceof Error ? err.message : err }, "Spotify command check failed");
    return { ok: false, problem: known, error: problemMessage(known) };
  }
  try {
    const ready = await readyRoomsForSpotify(householdId, roomIds, sonos, sonosTokenStore, { config, store: spotifyTokenStore });
    command.deviceId = ready.deviceId;
    return { ok: true };
  } catch (err) {
    const known = err instanceof SonosError ? err.problem : "unavailable";
    if (known === "unavailable") log.warn({ err: err instanceof Error ? err.message : err }, "Sonos couldn't get rooms ready for Spotify");
    let error = sonosProblemMessage(known);
    if (known === "spotify_not_found") {
      const state = await getSonosState(householdId, sonos, sonosTokenStore).catch(() => null);
      const names = roomIds.map(id => state?.rooms.find(room => room.id === id)?.name).filter((name): name is string => !!name);
      if (names.length) error = roomNotInSpotifyReply(names);
    }
    return { ok: false, problem: known, error };
  }
}

/** The household's Sonos rooms for the place list: names and ids only. */
export async function listPlaceRooms(householdId: number, log: Request["log"]): Promise<Array<{ id: string; name: string }>> {
  const sonos = sonosConfig();
  if (!sonos) return [];
  const { error, rooms } = await getSonosState(householdId, sonos, sonosTokenStore);
  if (error?.problem === "unavailable") log.warn({ err: error.message }, "Sonos unavailable for the app's music page");
  return rooms.map(room => ({ id: room.id, name: room.name }));
}
