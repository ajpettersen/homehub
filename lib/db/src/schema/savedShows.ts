import { customType, date, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/** One line the server made and cleared for a show, kept for its replay (migration 0161; api-server lib/savedShows.ts). */
export const showLinesTable = pgTable("show_lines", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** An HMAC of the household, voice and words: the wall screen names lines by it. */
  lineId: text("line_id").notNull(),
  text: text("text").notNull(),
  /** 24 kHz mono, 4-bit IMA ADPCM; null when it was too long to keep. */
  audio: bytea("audio"),
  samples: integer("samples").notNull(),
  keepUntil: timestamp("keep_until", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.householdId, table.lineId] }),
  index("show_lines_keep_until_idx").on(table.keepUntil),
]);

export interface SavedShowLine { who: string; lineup?: true; at: number; ms: number; text: string; ids: string[] }
export interface SavedShowCue { name: string; at: number; ms: number }
export interface SavedShowTimeline { lines: SavedShowLine[]; cues: SavedShowCue[]; jumps: number[] }

/** A news or pregame show that played to its end on the kitchen screen. Fourteen days, thirty per household. */
export const savedShowsTable = pgTable("saved_shows", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** "news:<day>" or "game:<team>:<start>": one copy per show. */
  showKey: text("show_key").notNull(),
  kind: text("kind").notNull(),
  day: date("day", { mode: "string" }).notNull(),
  /** The family's name on the desk, as it was that day (null: "Family News Network"). */
  familyName: text("family_name"),
  font: text("font").notNull(),
  team: text("team"),
  sport: text("sport").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  durationMs: integer("duration_ms").notNull(),
  timeline: jsonb("timeline").$type<SavedShowTimeline>().notNull(),
  lineIds: text("line_ids").array().notNull().default([]),
  audioBytes: integer("audio_bytes").notNull().default(0),
  /** A parent deleted it: emptied, and kept only so the same show isn't saved again. */
  removedAt: timestamp("removed_at", { withTimezone: true }),
  /** SHA-256 of the share link's token; the token itself is never stored. */
  shareHash: text("share_hash"),
  shareExpiresAt: timestamp("share_expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("saved_shows_household_key_idx").on(table.householdId, table.showKey),
  uniqueIndex("saved_shows_share_hash_idx").on(table.shareHash),
  index("saved_shows_created_idx").on(table.createdAt),
]);
