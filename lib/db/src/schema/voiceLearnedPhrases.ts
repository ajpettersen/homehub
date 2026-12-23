import { index, integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/**
 * What the wall screen's Homie learned on its own (migration 0143): a wording
 * it missed, kept as meaning the wording that worked right after. Both texts
 * sealed together (api-server lib/voiceLearnedStore.ts); `phraseKey` is an
 * HMAC of the household and the first wording, for lookup. No member id.
 */
export const voiceLearnedPhrasesTable = pgTable("voice_learned_phrases", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  phraseKey: text("phrase_key").notNull(),
  sealed: text("sealed").notNull(),
  /** How the meaning ran when learned: "pattern", "action" or "answer" (only the first two are AI examples). */
  kind: text("kind").notNull().default("answer"),
  uses: integer("uses").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
}, table => [
  uniqueIndex("voice_learned_phrases_key_idx").on(table.householdId, table.phraseKey),
  index("voice_learned_phrases_household_idx").on(table.householdId, table.createdAt),
]);
