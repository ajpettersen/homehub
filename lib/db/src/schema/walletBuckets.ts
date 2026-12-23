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
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";
import { walletTransactionsTable } from "./walletTransactions";

// Spend, Invest and Give buckets (migration 0131, api-server lib/walletBuckets.ts).
// wallet_transactions is still the whole wallet; these entries say how much
// of it is in each bucket, and the rest is "To split".

/**
 * The household's bucket choices; no row = the defaults. Migration 0132
 * adds wall_move_rule and wall_move_limit_cents (the wall screen's limit on
 * moves out of Spend), 0137 invest_daily_bp (Invest's rate a day, in
 * hundredths of a percent), and 0146 invest_tax_pct and income_tax_pct (the
 * tax on growth moved to Spend, and the yearly tax), raw-SQL only and left
 * out here on purpose, like wallet_screen_splits.source: don't drizzle-push
 * over 0132, 0137 or 0146. (0146's other raw-SQL parts: wallet_invest_lots
 * .tax_carry, wallet_bucket_entries.growth_cents, and the wallet_tax_bills table.)
 */
export const walletBucketSettingsTable = pgTable("wallet_bucket_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** The old "% per 30 days" (0131). Unread since 0137's daily rate. */
  investRatePct: integer("invest_rate_pct").notNull().default(10),
  investLockDays: integer("invest_lock_days").notNull().default(30),
  giveMatchPct: integer("give_match_pct").notNull().default(100),
  starsEvery: integer("stars_every"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One deposit into Invest: locked until unlocksAt, earning daily (0137). Its
 * accrued_days and interest_carry (days paid since its last old 30-day mark
 * or its deposit, and the fraction of a cent carried) are raw SQL only, like 0132's columns: Drizzle names
 * every column in inserts, so splits keep working before 0137.
 */
export const walletInvestLotsTable = pgTable(
  "wallet_invest_lots",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    principalCents: integer("principal_cents").notNull(),
    depositedAt: timestamp("deposited_at", { withTimezone: true }).notNull().defaultNow(),
    unlocksAt: timestamp("unlocks_at", { withTimezone: true }).notNull(),
    paidMarks: integer("paid_marks").notNull().default(0),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "wallet_invest_lots_member_household_fk",
    }).onDelete("cascade"),
    check("wallet_invest_lots_principal_positive", sql`${table.principalCents} > 0`),
    index("wallet_invest_lots_member_idx").on(table.householdId, table.memberId, table.depositedAt),
  ],
);

/** A kid asking to move unlocked Invest money to Spend; moves nothing until a parent approves. */
export const walletInvestRequestsTable = pgTable(
  "wallet_invest_requests",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    amountCents: integer("amount_cents").notNull(),
    status: text("status").notNull().default("pending"), // pending | approved | declined
    source: text("source").notNull().default("screen"), // screen | app
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: text("decided_by"),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "wallet_invest_requests_member_household_fk",
    }).onDelete("cascade"),
    index("wallet_invest_requests_household_status_idx").on(table.householdId, table.status, table.createdAt),
  ],
);

/**
 * A split made at the wall screen: undoable for 15 s, and its Give match is
 * paid only after that (by the wallet job). Splits made in the app have none.
 */
export const walletScreenSplitsTable = pgTable(
  "wallet_screen_splits",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    matchCents: integer("match_cents").notNull().default(0),
    matchDueAt: timestamp("match_due_at", { withTimezone: true }).notNull(),
    lastWalletId: integer("last_wallet_id"),
    // Migration 0132 adds "source" (split | spend). It's left out of this
    // table on purpose: Drizzle names every column in inserts and selects,
    // so wall-screen splits keep working on a database without 0132. Only
    // the move from Spend (which needs 0132) writes it, in plain SQL.
    // Don't drizzle-push over 0132: "source" is raw-SQL only, and a push
    // would drop it (and its check).
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "wallet_screen_splits_member_household_fk",
    }).onDelete("cascade"),
  ],
);

/** How much of the wallet sits in each bucket. Never changed (a database trigger). */
export const walletBucketEntriesTable = pgTable(
  "wallet_bucket_entries",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    bucket: text("bucket").notNull(), // spend | invest | give
    amountCents: integer("amount_cents").notNull(),
    // opening | split | match | interest | to_spend | from_invest | donation | manual | undo | from_spend | spend_in
    // | daily_interest (0137: a lot's share of a kid's day of interest; several share one wallet row)
    // | to_give | invest_in | tax | year_tax (0146: opened Invest money into Give, the tax on growth moved to Spend, a year's tax)
    kind: text("kind").notNull(),
    lotId: integer("lot_id").references(() => walletInvestLotsTable.id, { onDelete: "cascade" }),
    /** interest: the 30-day mark it paid; daily_interest: the lot's last day it pays. */
    mark: integer("mark"),
    walletTransactionId: integer("wallet_transaction_id").references(() => walletTransactionsTable.id, { onDelete: "cascade" }),
    investRequestId: integer("invest_request_id").references(() => walletInvestRequestsTable.id, { onDelete: "cascade" }),
    splitId: integer("split_id").references(() => walletScreenSplitsTable.id, { onDelete: "cascade" }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "wallet_bucket_entries_member_household_fk",
    }).onDelete("cascade"),
    index("wallet_bucket_entries_member_idx").on(table.householdId, table.memberId, table.bucket),
    uniqueIndex("wallet_bucket_entries_interest_unique").on(table.lotId, table.mark).where(sql`${table.kind} = 'interest'`),
  ],
);

export type WalletBucketEntry = typeof walletBucketEntriesTable.$inferSelect;
export type WalletInvestLot = typeof walletInvestLotsTable.$inferSelect;
