import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ITEM_ID } from "./musicSearch";

// Whose each household playlist is (migration 0063, Settings → Wall Screen →
// Playlists). Kept only in HomeHub, never written to Spotify. Its own table,
// read with plain SQL, so a deploy before the migration runs breaks nothing:
// no tags, as before.

/** Most people one playlist can be tagged with. */
export const MAX_TAGS_PER_PLAYLIST = 8;

export class PlaylistTagsNeedMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

/** Playlist id → the family members it's tagged with. */
export async function getPlaylistTags(householdId: number): Promise<Map<string, number[]>> {
  const tags = new Map<string, number[]>();
  try {
    const result = await db.execute(sql`
      SELECT playlist_id, family_member_id FROM spotify_playlist_tags
      WHERE household_id = ${householdId} ORDER BY created_at, family_member_id`);
    for (const row of result.rows as Array<{ playlist_id: string; family_member_id: number }>) {
      tags.set(row.playlist_id, [...(tags.get(row.playlist_id) ?? []), Number(row.family_member_id)]);
    }
  } catch (err) {
    if (errorCode(err) !== "42P01") console.error("Failed to read playlist tags", errorCode(err) ?? (err as Error)?.name);
  }
  return tags;
}

/** Playlist id → first names, for the wall screen (names only, no ids). */
export async function getPlaylistPeople(householdId: number): Promise<Map<string, string[]>> {
  const people = new Map<string, string[]>();
  try {
    const result = await db.execute(sql`
      SELECT t.playlist_id, m.name FROM spotify_playlist_tags t
      JOIN family_members m ON m.id = t.family_member_id AND m.household_id = t.household_id
      WHERE t.household_id = ${householdId} ORDER BY m.name`);
    for (const row of result.rows as Array<{ playlist_id: string; name: string }>) {
      const first = String(row.name).trim().split(/\s+/)[0] ?? "";
      if (!first) continue;
      const names = people.get(row.playlist_id) ?? [];
      if (!names.includes(first)) people.set(row.playlist_id, [...names, first]);
    }
  } catch (err) {
    if (errorCode(err) !== "42P01") console.error("Failed to read playlist tags", errorCode(err) ?? (err as Error)?.name);
  }
  return people;
}

/** A playlist id and member ids as sent by Settings; null when malformed. */
export function parsePlaylistTagUpdate(playlistId: unknown, memberIds: unknown): { playlistId: string; memberIds: number[] } | null {
  if (typeof playlistId !== "string" || !ITEM_ID.test(playlistId)) return null;
  if (!Array.isArray(memberIds) || memberIds.length > MAX_TAGS_PER_PLAYLIST) return null;
  if (!memberIds.every(id => Number.isSafeInteger(id) && (id as number) > 0)) return null;
  return { playlistId, memberIds: [...new Set(memberIds as number[])] };
}

/**
 * Replaces one playlist's tags. The caller checks the playlist is one of the
 * household's; the database refuses people from another household.
 */
export async function savePlaylistTags(householdId: number, playlistId: string, memberIds: number[]): Promise<void> {
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`DELETE FROM spotify_playlist_tags WHERE household_id = ${householdId} AND playlist_id = ${playlistId}`);
      for (const memberId of memberIds) {
        await tx.execute(sql`
          INSERT INTO spotify_playlist_tags (household_id, playlist_id, family_member_id)
          VALUES (${householdId}, ${playlistId}, ${memberId})`);
      }
    });
  } catch (err) {
    if (errorCode(err) === "42P01") throw new PlaylistTagsNeedMigration();
    throw err;
  }
}
