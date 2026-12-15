import { customType, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// A family member's photo avatar (migration 0124, api-server lib/memberAvatars.ts):
// one small square crop per person, made in a parent's browser from a family
// photo. In the database rather than the repo, which is public. The member
// foreign key (with household_id) deletes it with the member.
export const memberAvatarsTable = pgTable("member_avatars", {
  familyMemberId: integer("family_member_id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").$type<"image/webp" | "image/jpeg">().notNull(),
  bytes: bytea("bytes").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type MemberAvatar = typeof memberAvatarsTable.$inferSelect;
