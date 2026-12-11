import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Spotify Connect ids of a household's speakers as Spotify last listed them
// (api-server/src/lib/spotifySpeakerMemory.ts). An idle Sonos room drops out
// of Spotify's device list; its old id lets HomeHub reach it again, also
// after a restart. Names and ids only.
export const spotifySpeakersTable = pgTable("spotify_speakers", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  spotifyId: text("spotify_id").notNull(),
  name: text("name").notNull(),
  type: text("type").notNull().default(""),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.spotifyId] })]);
