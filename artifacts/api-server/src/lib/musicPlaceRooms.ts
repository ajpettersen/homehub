import type { Request } from "express";
import { type SpotifyAppConfig } from "./spotifyClient";
import { spotifyTokenStore } from "./spotifyConnection";
import { getAllowExplicit } from "./kioskMusicSettings";
import { sonosConfig } from "./sonosClient";
import { sonosTokenStore } from "./sonosConnection";
import { getSonosState } from "./kioskSonos";
import { playIn, type RoomPlay } from "./playInRooms";

// Playing on Sonos rooms (a "place") from the signed-in app's Music page, the
// same play as the wall screen and voice (lib/playInRooms.ts).

export type RoomPlayResult = { ok: true } | { ok: false; problem: string; error: string };

export async function playInRoomsFromApp(
  householdId: number,
  command: RoomPlay,
  roomIds: string[],
  config: SpotifyAppConfig,
  log: Request["log"],
): Promise<RoomPlayResult> {
  const sonos = sonosConfig();
  if (!sonos) return { ok: false, problem: "not_set_up", error: "Sonos isn't set up for HomeHub yet." };
  const result = await playIn({
    householdId,
    spotify: { config, store: spotifyTokenStore },
    sonos: { config: sonos, store: sonosTokenStore },
    allowExplicit: await getAllowExplicit(householdId),
  }, roomIds, command);
  if (result.ok) return { ok: true };
  if (result.problem === "unavailable") log.warn("Couldn't play in Sonos rooms");
  return { ok: false, problem: result.problem, error: result.reply };
}

/** The household's Sonos rooms for the place list: names and ids only. */
export async function listPlaceRooms(householdId: number, log: Request["log"]): Promise<Array<{ id: string; name: string }>> {
  const sonos = sonosConfig();
  if (!sonos) return [];
  const { error, rooms } = await getSonosState(householdId, sonos, sonosTokenStore);
  if (error?.problem === "unavailable") log.warn({ err: error.message }, "Sonos unavailable for the app's music page");
  return rooms.map(room => ({ id: room.id, name: room.name }));
}
