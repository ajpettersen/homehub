import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { choresTable } from "./chores";
import { walletTransactionsTable } from "./walletTransactions";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";
import { kidRoutinesTable } from "./kidRoutines";

/**
 * Rewards a parent sets up ("30 min screen time = 50 pts"). Kids spend
 * points on them. One with `walletCents` (migration 0157) is money: approving
 * it pays that much into the kid's wallet.
 */
export const rewardsTable = pgTable(
  "rewards",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    cost: integer("cost").notNull(),
    walletCents: integer("wallet_cents"), // null = not money
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    check("rewards_cost_range", sql`${table.cost} BETWEEN 1 AND 100000`),
    check("rewards_wallet_cents_range", sql`${table.walletCents} IS NULL OR ${table.walletCents} BETWEEN 1 AND 100000`),
    check("rewards_title_length", sql`char_length(${table.title}) BETWEEN 1 AND 60`),
    index("rewards_household_idx").on(table.householdId),
  ],
);

/**
 * A kid asking for a reward (at the wall screen or in the app). Spends
 * nothing until a parent approves it; title, cost and dollars are copied so a later
 * edit or delete of the reward can't change what was asked for.
 */
export const rewardRequestsTable = pgTable(
  "reward_requests",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    rewardId: integer("reward_id").references(() => rewardsTable.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    cost: integer("cost").notNull(),
    status: text("status").notNull().default("pending"), // pending | approved | declined
    source: text("source").notNull(), // screen | app
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: text("decided_by"),
    walletCents: integer("wallet_cents"), // what approving pays; null = not money
    walletTransactionId: integer("wallet_transaction_id").references(() => walletTransactionsTable.id),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "reward_requests_member_household_fk",
    }).onDelete("cascade"),
    check("reward_requests_status_check", sql`${table.status} IN ('pending', 'approved', 'declined')`),
    check("reward_requests_source_check", sql`${table.source} IN ('screen', 'app')`),
    check("reward_requests_cost_positive", sql`${table.cost} > 0`),
    check("reward_requests_wallet_cents_range", sql`${table.walletCents} IS NULL OR ${table.walletCents} BETWEEN 1 AND 100000`),
    check("reward_requests_wallet_link_check", sql`${table.walletTransactionId} IS NULL OR (${table.status} = 'approved' AND ${table.walletCents} IS NOT NULL)`),
    uniqueIndex("reward_requests_wallet_unique")
      .on(table.walletTransactionId)
      .where(sql`${table.walletTransactionId} IS NOT NULL`),
    index("reward_requests_household_status_idx").on(table.householdId, table.status, table.createdAt),
    // One open request per kid per reward: a second tap is the same request.
    uniqueIndex("reward_requests_one_pending")
      .on(table.memberId, table.rewardId)
      .where(sql`${table.status} = 'pending' AND ${table.rewardId} IS NOT NULL`),
  ],
);

/**
 * Every change to a kid's points. The balance is the sum; rows are never
 * edited. Unique indexes make chore awards, their reversal, and a reward's
 * spend each happen at most once however often a request is retried.
 */
export const pointTransactionsTable = pgTable(
  "point_transactions",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    points: integer("points").notNull(),
    type: text("type").notNull(), // chore | chore_undo | reward | adjustment | wallet | routine | grab_cost
    description: text("description").notNull(),
    choreId: integer("chore_id").references(() => choresTable.id, { onDelete: "set null" }),
    // Which completion of a recurring chore earned this (completedAt in ms),
    // or for 'routine' the local day it was finished ("YYYY-MM-DD"), or for
    // 'grab_cost' (migration 0145) "grab:<copy id>", one per grabbed copy
    // (whose chore_id is then the posting, not the deleted copy).
    occurrenceKey: text("occurrence_key"),
    // For 'routine': the kid's routine that was finished.
    routineId: integer("routine_id").references(() => kidRoutinesTable.id, { onDelete: "set null" }),
    rewardRequestId: integer("reward_request_id").references(() => rewardRequestsTable.id),
    // For chore_undo: the chore row it takes back (each can be taken back once).
    reversesId: integer("reverses_id"),
    // For wallet: the wallet credit these points became.
    walletTransactionId: integer("wallet_transaction_id").references(() => walletTransactionsTable.id),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "point_transactions_member_household_fk",
    }).onDelete("cascade"),
    check("point_transactions_type_check", sql`${table.type} IN ('chore', 'chore_undo', 'reward', 'adjustment', 'wallet', 'routine', 'grab_cost')`),
    // Migration 0145: a 'grab_cost' (an up-for-grabs chore dropped or run out)
    // is negative, and only giving one back (a 'chore_undo' carrying its
    // "grab:" key) may be a positive 'chore_undo'.
    check(
      "point_transactions_sign_check",
      sql`(${table.type} IN ('chore', 'routine') AND ${table.points} > 0)
        OR (${table.type} IN ('reward', 'wallet', 'grab_cost') AND ${table.points} < 0)
        OR (${table.type} = 'chore_undo' AND (${table.points} < 0 OR (${table.points} > 0 AND COALESCE(${table.occurrenceKey}, '') LIKE 'grab:%')))
        OR (${table.type} = 'adjustment' AND ${table.points} <> 0)`,
    ),
    foreignKey({
      columns: [table.reversesId],
      foreignColumns: [table.id],
      name: "point_transactions_reverses_fk",
    }),
    check(
      "point_transactions_undo_link_check",
      sql`(${table.type} = 'chore_undo') = (${table.reversesId} IS NOT NULL)`,
    ),
    check(
      "point_transactions_wallet_link_check",
      sql`(${table.type} = 'wallet') = (${table.walletTransactionId} IS NOT NULL)`,
    ),
    uniqueIndex("point_transactions_wallet_unique")
      .on(table.walletTransactionId)
      .where(sql`${table.walletTransactionId} IS NOT NULL`),
    check(
      "point_transactions_reward_link_check",
      sql`(${table.type} = 'reward') = (${table.rewardRequestId} IS NOT NULL)`,
    ),
    index("point_transactions_household_member_created_idx").on(
      table.householdId,
      table.memberId,
      table.createdAt,
    ),
    uniqueIndex("point_transactions_chore_occurrence_unique")
      .on(table.choreId, table.occurrenceKey)
      .where(sql`${table.type} = 'chore' AND ${table.choreId} IS NOT NULL`),
    uniqueIndex("point_transactions_routine_day_unique")
      .on(table.routineId, table.occurrenceKey)
      .where(sql`${table.type} = 'routine' AND ${table.routineId} IS NOT NULL`),
    uniqueIndex("point_transactions_grab_cost_unique")
      .on(table.occurrenceKey)
      .where(sql`${table.type} = 'grab_cost'`),
    uniqueIndex("point_transactions_reverses_unique")
      .on(table.reversesId)
      .where(sql`${table.reversesId} IS NOT NULL`),
    uniqueIndex("point_transactions_reward_request_unique")
      .on(table.rewardRequestId)
      .where(sql`${table.rewardRequestId} IS NOT NULL`),
  ],
);

/** What a point is worth in a household; null = no money value. */
export const householdPointSettingsTable = pgTable(
  "household_point_settings",
  {
    householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
    centsPerPoint: integer("cents_per_point"),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    check("household_point_settings_cents_range", sql`${table.centsPerPoint} IS NULL OR ${table.centsPerPoint} BETWEEN 1 AND 1000`),
  ],
);

/**
 * The reward a kid is saving for (one per kid), picked from the household's
 * rewards in the app. Shown with a progress bar; asking for it is an
 * ordinary reward request. Deleting the reward clears the goal.
 */
export const kidRewardGoalsTable = pgTable(
  "kid_reward_goals",
  {
    memberId: integer("member_id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    rewardId: integer("reward_id").notNull().references(() => rewardsTable.id, { onDelete: "cascade" }),
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "kid_reward_goals_member_household_fk",
    }).onDelete("cascade"),
    index("kid_reward_goals_household_idx").on(table.householdId),
  ],
);

export type PointTransaction = typeof pointTransactionsTable.$inferSelect;
export type Reward = typeof rewardsTable.$inferSelect;
export type RewardRequest = typeof rewardRequestsTable.$inferSelect;
