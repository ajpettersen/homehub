import { and, desc, eq } from "drizzle-orm";
import { db, spotifySpeakersTable } from "@workspace/db";
import type { SpeakerStore } from "./spotifySpeakerMemory";

// The database side of lib/spotifySpeakerMemory.ts (migration 0061). Until the
// migration is applied, loads and saves fail quietly and memory alone is used.

const MAX_ROWS = 50;

export const spotifySpeakerStore: SpeakerStore = {
  async load(householdId) {
    const rows = await db.select({ id: spotifySpeakersTable.spotifyId, name: spotifySpeakersTable.name, type: spotifySpeakersTable.type })
      .from(spotifySpeakersTable).where(eq(spotifySpeakersTable.householdId, householdId))
      .orderBy(desc(spotifySpeakersTable.seenAt)).limit(MAX_ROWS);
    return rows.reverse();
  },
  async save(householdId, speakers) {
    for (const speaker of speakers.slice(0, MAX_ROWS)) {
      await db.insert(spotifySpeakersTable)
        .values({ householdId, spotifyId: speaker.id, name: speaker.name, type: speaker.type, seenAt: new Date() })
        .onConflictDoUpdate({
          target: [spotifySpeakersTable.householdId, spotifySpeakersTable.spotifyId],
          set: { name: speaker.name, type: speaker.type, seenAt: new Date() },
        });
    }
  },
};

/** When Spotify is disconnected or another account connected: the old ids mean nothing. */
export async function deleteSpotifySpeakers(householdId: number): Promise<void> {
  await db.delete(spotifySpeakersTable).where(and(eq(spotifySpeakersTable.householdId, householdId)));
}
