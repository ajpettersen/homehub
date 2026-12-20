// What the paid AI calls cost: adds each answer's usage to its hour
// (ai_usage_hourly, migration 0140), reads the totals for Settings → Advanced
// → AI usage and cost, and says when the owner should get a phone alert
// (through lib/parentAlerts.ts). The rules, prices and wording are in
// lib/aiUsageRules.ts.
//
// Every OpenAI answer comes through one client (its fetch is watched in
// @workspace/integrations-openai-ai-server), the Realtime sockets report
// themselves, and the Anthropic call sites report through
// lib/aiUsageReport.ts. Numbers, model names and a fixed feature name only:
// nothing here ever sees what was asked or answered.
//
// Before 0140 nothing is kept and nothing is alerted; the card says so.
import { and, gte, lt, lte, sql } from "drizzle-orm";
import { aiUsageHourlyTable, db, householdsTable } from "@workspace/db";
// The "/usage" entry, not the package's front door: that one builds the client and needs its key to load.
import { onOpenAiUsage, type OpenAiUsageSample } from "@workspace/integrations-openai-ai-server/usage";
import { onAnthropicUsage, onLiveTranscription } from "./aiUsageReport";
import { currentAiFeature } from "./aiUsageScope";
import {
  addEntry, alertLimits, alertPeriod, alertsDue, alertWords, anthropicCounts, entryKey, hourBucket,
  LIVE_FEATURE, openAiCounts, SPEECH_FEATURE, usageEntry,
  type FeatureTotal, type UsageAlertKind, type UsageEntry, type UsageTotals,
} from "./aiUsageRules";

type Log = { info: (data: object, message: string) => void; warn: (data: object, message: string) => void };

const FLUSH_EVERY_MS = 5_000;
/** After finding the table missing: how long nothing is kept before looking again. */
const NOT_READY_WAIT_MS = 10 * 60_000;
const KEEP_DAYS = 400;
/**
 * Far more hour × model × feature rows than five seconds can produce. Past it
 * (a database down for a long while) a new row is left out and counted in
 * `leftOut`; what's already waiting is kept.
 */
const MAX_PENDING = 500;
let leftOut = 0;

const pending = new Map<string, { hour: Date; entry: UsageEntry }>();
let notReadyUntil = 0;
let flushing: Promise<FlushOutcome> | null = null;
let lastPrune = 0;

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string; cause?: { code?: string } } | null)?.code ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
}
const tableMissing = (err: unknown) => errorCode(err) === "42P01" || errorCode(err) === "42703";

/** Adds one call to its hour, in memory until the next save. */
export function noteAiUsage(entry: UsageEntry, now = new Date()): void {
  if (now.getTime() < notReadyUntil) return;
  const hour = hourBucket(now);
  const key = entryKey(entry, hour);
  const held = pending.get(key);
  if (held) {
    addEntry(held.entry, entry);
    return;
  }
  if (pending.size >= MAX_PENDING) {
    leftOut += entry.calls;
    return;
  }
  pending.set(key, { hour, entry: { ...entry } });
}

export function noteOpenAiUsage(sample: OpenAiUsageSample, now = new Date()): void {
  const feature = sample.endpoint === "realtime" ? SPEECH_FEATURE : sample.endpoint === "live-transcription" ? LIVE_FEATURE : currentAiFeature();
  noteAiUsage(usageEntry({ provider: "openai", model: sample.model, feature, counts: openAiCounts(sample) }), now);
}

export function noteAnthropicUsage(sample: { model: string | null; usage: unknown }, now = new Date()): void {
  noteAiUsage(usageEntry({ provider: "anthropic", model: sample.model, feature: currentAiFeature(), counts: anthropicCounts(sample.usage) }), now);
}

export type FlushOutcome = "saved" | "nothing" | "not_ready" | "failed";

async function save(): Promise<FlushOutcome> {
  if (pending.size === 0) return "nothing";
  const batch = [...pending.values()];
  pending.clear();
  try {
    await db.insert(aiUsageHourlyTable).values(batch.map(({ hour, entry }) => ({ hour, ...entry }))).onConflictDoUpdate({
      target: [aiUsageHourlyTable.hour, aiUsageHourlyTable.provider, aiUsageHourlyTable.model, aiUsageHourlyTable.feature],
      set: {
        calls: sql`${aiUsageHourlyTable.calls} + excluded.calls`,
        inputTokens: sql`${aiUsageHourlyTable.inputTokens} + excluded.input_tokens`,
        cachedTokens: sql`${aiUsageHourlyTable.cachedTokens} + excluded.cached_tokens`,
        outputTokens: sql`${aiUsageHourlyTable.outputTokens} + excluded.output_tokens`,
        seconds: sql`${aiUsageHourlyTable.seconds} + excluded.seconds`,
        microUsd: sql`${aiUsageHourlyTable.microUsd} + excluded.micro_usd`,
        unpricedCalls: sql`${aiUsageHourlyTable.unpricedCalls} + excluded.unpriced_calls`,
      },
    });
    return "saved";
  } catch (err) {
    if (tableMissing(err)) {
      // Before 0140: nothing is kept. Look again in a while.
      notReadyUntil = Date.now() + NOT_READY_WAIT_MS;
      return "not_ready";
    }
    // A hiccup: put the batch back for the next save (added to whatever arrived meanwhile).
    for (const { hour, entry } of batch) {
      const key = entryKey(entry, hour);
      const held = pending.get(key);
      if (held) addEntry(held.entry, entry);
      else if (pending.size < MAX_PENDING) pending.set(key, { hour, entry });
      else leftOut += entry.calls;
    }
    throw err;
  }
}

/** Saves what's waiting. One at a time; never throws. */
export async function flushAiUsage(onError?: (reason: string) => void): Promise<FlushOutcome> {
  if (flushing) return flushing;
  flushing = save().catch((err): FlushOutcome => {
    onError?.(errorCode(err) ?? (err instanceof Error ? err.name : "unknown"));
    return "failed";
  }).finally(() => {
    flushing = null;
  });
  return flushing;
}

// ── reading ──────────────────────────────────────────────────────────────────

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const sums = {
  calls: sql<number>`coalesce(sum(${aiUsageHourlyTable.calls}), 0)::int`,
  microUsd: sql<number>`coalesce(sum(${aiUsageHourlyTable.microUsd}), 0)::float8`,
  unpricedCalls: sql<number>`coalesce(sum(${aiUsageHourlyTable.unpricedCalls}), 0)::int`,
};

/** Whole hours from the one `since` falls in to the one `until` falls in. */
const between = (since: Date, until: Date) => and(gte(aiUsageHourlyTable.hour, hourBucket(since)), lte(aiUsageHourlyTable.hour, hourBucket(until)));

/** Totals from one moment to another (whole hours: the hours they fall in count). */
export async function usageTotals(since: Date, until = new Date()): Promise<UsageTotals> {
  const [row] = await db.select(sums).from(aiUsageHourlyTable).where(between(since, until));
  return { calls: row?.calls ?? 0, microUsd: Math.round(row?.microUsd ?? 0), unpricedCalls: row?.unpricedCalls ?? 0 };
}

export async function usageByFeature(since: Date, until = new Date()): Promise<FeatureTotal[]> {
  const rows = await db.select({ feature: aiUsageHourlyTable.feature, ...sums }).from(aiUsageHourlyTable)
    .where(between(since, until)).groupBy(aiUsageHourlyTable.feature)
    .orderBy(sql`sum(${aiUsageHourlyTable.microUsd}) desc`, aiUsageHourlyTable.feature).limit(40);
  return rows.map(row => ({ ...row, microUsd: Math.round(row.microUsd) }));
}

export interface ModelTotal extends UsageTotals {
  provider: string;
  model: string;
}

export async function usageByModel(since: Date, until = new Date()): Promise<ModelTotal[]> {
  const rows = await db.select({ provider: aiUsageHourlyTable.provider, model: aiUsageHourlyTable.model, ...sums }).from(aiUsageHourlyTable)
    .where(between(since, until)).groupBy(aiUsageHourlyTable.provider, aiUsageHourlyTable.model)
    .orderBy(sql`sum(${aiUsageHourlyTable.microUsd}) desc`, aiUsageHourlyTable.model).limit(40);
  return rows.map(row => ({ ...row, microUsd: Math.round(row.microUsd) }));
}

export interface AiUsageReport {
  /** False before migration 0140: nothing is recorded yet. */
  available: boolean;
  day: UsageTotals;
  week: UsageTotals;
  month: UsageTotals;
  features: Array<FeatureTotal & { dayMicroUsd: number }>;
  models: ModelTotal[];
  limits: { dayUsd: number; monthUsd: number };
}

const NOTHING: UsageTotals = { calls: 0, microUsd: 0, unpricedCalls: 0 };

/** Everything the Settings card shows. Saves what's waiting first, so it's current. */
export async function aiUsageReport(now = new Date()): Promise<AiUsageReport> {
  const limits = alertLimits();
  await flushAiUsage();
  try {
    const monthAgo = new Date(now.getTime() - 30 * DAY_MS);
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const [day, week, month, features, dayFeatures, models] = await Promise.all([
      usageTotals(dayAgo, now),
      usageTotals(new Date(now.getTime() - 7 * DAY_MS), now),
      usageTotals(monthAgo, now),
      usageByFeature(monthAgo, now),
      usageByFeature(dayAgo, now),
      usageByModel(monthAgo, now),
    ]);
    const today = new Map(dayFeatures.map(row => [row.feature, row.microUsd]));
    return { available: true, day, week, month, features: features.map(row => ({ ...row, dayMicroUsd: today.get(row.feature) ?? 0 })), models, limits };
  } catch (err) {
    if (!tableMissing(err)) throw err;
    return { available: false, day: NOTHING, week: NOTHING, month: NOTHING, features: [], models: [], limits };
  }
}

// ── the owner's alert ────────────────────────────────────────────────────────

/**
 * Whose phones hear about the server's AI cost: the household named by
 * AI_USAGE_ALERT_HOUSEHOLD_ID, else the first household there is (the
 * owner's). Another family on the same server never gets the owner's bill.
 */
export async function aiUsageOwnerHousehold(env: NodeJS.ProcessEnv = process.env): Promise<number | null> {
  const configured = Number(env.AI_USAGE_ALERT_HOUSEHOLD_ID);
  if (Number.isInteger(configured) && configured > 0) return configured;
  const [row] = await db.select({ id: sql<number | null>`min(${householdsTable.id})` }).from(householdsTable);
  return row?.id ?? null;
}

/** Whether a household is the one that sees the server's AI cost. False when it can't be told. */
export async function isAiUsageOwnerHousehold(householdId: number): Promise<boolean> {
  try {
    return await aiUsageOwnerHousehold() === householdId;
  } catch {
    return false;
  }
}

/** Calls left out because too much was waiting to be saved; reading it starts the count again. */
export function takeLeftOut(): number {
  const count = leftOut;
  leftOut = 0;
  return count;
}

export interface DueUsageAlert {
  householdId: number;
  kind: UsageAlertKind;
  /** Part of the alert's key: one alert per kind per period. */
  period: string;
  title: string;
  body: string;
}

const ALERT_CHECK_EVERY_MS = 5 * 60_000;
let lastAlertCheck: { at: number; due: DueUsageAlert[] } | null = null;

/**
 * The alerts that are due right now (none before 0140). Looked up at most
 * every five minutes; the parent alerts run every minute.
 */
export async function dueAiUsageAlerts(now = new Date(), fresh = false): Promise<DueUsageAlert[]> {
  if (!fresh && lastAlertCheck && now.getTime() - lastAlertCheck.at < ALERT_CHECK_EVERY_MS && now.getTime() >= lastAlertCheck.at) return lastAlertCheck.due;
  await flushAiUsage();
  let due: DueUsageAlert[] = [];
  try {
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const monthAgo = new Date(now.getTime() - 30 * DAY_MS);
    const [day, month] = await Promise.all([usageTotals(dayAgo, now), usageTotals(monthAgo, now)]);
    const limits = alertLimits();
    const kinds = alertsDue({ day, month }, limits);
    if (kinds.length > 0) {
      const householdId = await aiUsageOwnerHousehold();
      if (householdId !== null) {
        due = await Promise.all(kinds.map(async kind => {
          const [top] = await usageByFeature(kind === "day" ? dayAgo : monthAgo, now);
          return { householdId, kind, period: alertPeriod(kind, now), ...alertWords(kind, kind === "day" ? day : month, top ?? null, limits) };
        }));
      }
    }
  } catch (err) {
    if (!tableMissing(err)) throw err;
  }
  lastAlertCheck = { at: now.getTime(), due };
  return due;
}

// ── starting ─────────────────────────────────────────────────────────────────

async function prune(now: number): Promise<void> {
  if (now - lastPrune < DAY_MS) return;
  lastPrune = now;
  await db.delete(aiUsageHourlyTable).where(lt(aiUsageHourlyTable.hour, new Date(now - KEEP_DAYS * DAY_MS)));
}

let lastWarned = 0;

/** Starts listening and saving. Reasons only in the log (an error's code or name). */
export function startAiUsageRecording(log: Log): void {
  onOpenAiUsage(sample => noteOpenAiUsage(sample));
  onAnthropicUsage(sample => noteAnthropicUsage(sample));
  onLiveTranscription(sample => noteOpenAiUsage({ endpoint: "live-transcription", model: sample.model, usage: null, seconds: sample.seconds }));
  const warn = (reason: string) => {
    // A database that's down fails every five seconds: say so once an hour.
    if (Date.now() - lastWarned < HOUR_MS) return;
    lastWarned = Date.now();
    log.warn({ reason }, "AI usage: couldn't save");
  };
  const timer = setInterval(() => {
    void flushAiUsage(warn).then(outcome => {
      const dropped = takeLeftOut();
      if (dropped > 0) log.warn({ calls: dropped }, "AI usage: too much waiting to be saved, some calls weren't counted");
      if (outcome === "saved") return prune(Date.now()).catch(() => undefined);
      return undefined;
    });
  }, FLUSH_EVERY_MS);
  timer.unref();
  log.info({}, "AI usage recording started");
}

/** For tests: forget what's waiting and what was remembered. */
export function resetAiUsageForTests(): void {
  pending.clear();
  leftOut = 0;
  notReadyUntil = 0;
  lastAlertCheck = null;
  lastPrune = 0;
}
