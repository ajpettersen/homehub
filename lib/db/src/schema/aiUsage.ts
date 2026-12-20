import { bigint, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * What the paid AI calls used, added up by the hour (migration 0140,
 * api-server lib/aiUsage.ts). One row per hour, provider, model and part of
 * the app. Numbers only: never a household, a person or anything said.
 * `micro_usd` is the estimate at list price when it was recorded;
 * `unpriced_calls` are calls with no price or no usage report, counted at $0.
 */
export const aiUsageHourlyTable = pgTable("ai_usage_hourly", {
  hour: timestamp("hour", { withTimezone: true }).notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  feature: text("feature").notNull(),
  calls: integer("calls").notNull().default(0),
  inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
  cachedTokens: bigint("cached_tokens", { mode: "number" }).notNull().default(0),
  outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
  seconds: integer("seconds").notNull().default(0),
  microUsd: bigint("micro_usd", { mode: "number" }).notNull().default(0),
  unpricedCalls: integer("unpriced_calls").notNull().default(0),
}, table => [primaryKey({ columns: [table.hour, table.provider, table.model, table.feature] })]);
