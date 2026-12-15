import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A parent's picture for a chore or reward on the wall screen (migration 0118,
// api-server lib/kidPictures.ts). Keyed by the title (title_key, lowercased,
// spaces squeezed), not the row, so a recurring chore's next copy, "everyone
// has to do it" copies and grabbed bonus chores all keep it. Without a row the
// picture is guessed from the title. `icon` is one of ROUTINE_ICONS.
export const kidPictureChoicesTable = pgTable("kid_picture_choices", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"chore" | "reward">().notNull(),
  titleKey: text("title_key").notNull(),
  icon: text("icon").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.kind, table.titleKey] })]);

export type KidPictureChoice = typeof kidPictureChoicesTable.$inferSelect;
