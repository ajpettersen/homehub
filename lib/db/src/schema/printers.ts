import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The household's Bambu Lab 3D printer, watched only (migration 0158). The
// access code from the printer's own screen, plus its serial number and
// home-network address once known, is one sealed JSON blob (purpose
// "bambu-printer-access-v1", api-server/src/lib/hatchCrypto.ts). It is
// write-only: only the household's paired wall tablet app ever gets it.
export const printerConnectionsTable = pgTable("printer_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedLogin: text("encrypted_login").notNull(),
  /** Random, new with every code entered: a report about an older code is dropped. */
  version: text("version").notNull(),
  /** The printer refused this code: it isn't handed out again until a parent enters a new one. */
  codeRefused: boolean("code_refused").notNull().default(false),
  /** Account id of the admin who connected it. */
  connectedBy: text("connected_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The latest reading only, and what the alerts need about the current print (lib/printerRules.ts). */
export const printerStatusTable = pgTable("printer_status", {
  householdId: integer("household_id").primaryKey().references(() => printerConnectionsTable.householdId, { onDelete: "cascade" }),
  link: text("link").notNull(),
  reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
  state: text("state"),
  stateAt: timestamp("state_at", { withTimezone: true }),
  percent: integer("percent"),
  minutesLeft: integer("minutes_left"),
  layer: integer("layer"),
  layers: integer("layers"),
  problem: text("problem"),
  printName: text("print_name"),
  jobKey: text("job_key"),
  jobStartedAt: timestamp("job_started_at", { withTimezone: true }),
  jobEndedAt: timestamp("job_ended_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  helpAt: timestamp("help_at", { withTimezone: true }),
});

export type PrinterStatusRow = typeof printerStatusTable.$inferSelect;
