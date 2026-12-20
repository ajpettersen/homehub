// AI usage and cost against a database (lib/aiUsage.ts): calls are added to
// their hour, totals and the Settings report read back, and the owner's alert
// comes due at its line. A DEV DATABASE ONLY, never production: the first
// half is dated in 2001, so real rows are never counted or touched, but the
// last part (who is told) makes two households with sign-ins and a few
// dollars of made-up usage in the current hour, removed at the end. It
// refuses to run on Railway. Needs migration 0140 and DATABASE_URL; before
// 0140 it checks that nothing is kept or alerted, and says so.
// Run: pnpm --filter @workspace/api-server run test:ai-usage
import assert from "node:assert/strict";
import { aiUsageHourlyTable, db, pool } from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import {
  aiUsageOwnerHousehold, aiUsageReport, dueAiUsageAlerts, flushAiUsage, noteAnthropicUsage, noteOpenAiUsage,
  resetAiUsageForTests, usageByFeature, usageByModel, usageTotals,
} from "../src/lib/aiUsage";
import { withAiFeature } from "../src/lib/aiUsageScope";
import crypto from "node:crypto";
import {
  familyMembersTable, householdNotificationPreferencesTable, householdsTable, userCredentialsTable, userProfilesTable,
  userSessionsTable, webPushSubscriptionsTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import { planParentAlertRun, saveParentAlertPrefs } from "../src/lib/parentAlerts";
import { DEFAULT_PARENT_ALERT_PREFS } from "../src/lib/parentAlertRules";

if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.NODE_ENV === "production") {
  throw new Error("ai-usage integration: this writes test households and usage; run it on a dev database, not on Railway");
}

const now = new Date("2001-03-10T12:30:00Z");
const earlier = new Date("2001-03-10T09:05:00Z");
const lastWeek = new Date("2001-03-04T09:05:00Z");
const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);
const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
const tidy = () => db.delete(aiUsageHourlyTable).where(lt(aiUsageHourlyTable.hour, new Date("2002-01-01T00:00:00Z")));
const saved = { ...process.env };

const chat = { endpoint: "chat" as const, model: "gpt-5.6-luna-2026-07-30", usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, prompt_tokens_details: { cached_tokens: 0 } } };
const [{ exists }] = (await db.execute(sql`select to_regclass('public.ai_usage_hourly') is not null as exists`)).rows as Array<{ exists: boolean }>;

try {
  resetAiUsageForTests();
  if (!exists) {
    // Before 0140: a call is noted, found to have nowhere to go, and dropped; nothing reads as usage.
    noteOpenAiUsage(chat, now);
    assert.equal(await flushAiUsage(), "not_ready");
    noteOpenAiUsage(chat, new Date());
    assert.equal(await flushAiUsage(), "nothing", "nothing is held while the table is missing");
    const report = await aiUsageReport(now);
    assert.equal(report.available, false);
    assert.equal(report.month.calls, 0);
    assert.deepEqual(await dueAiUsageAlerts(now, true), []);
    console.log("ai-usage integration: migration 0140 isn't applied here; checked that nothing is kept or alerted, skipped the rest");
  } else {
    await tidy();
    assert.equal(await flushAiUsage(), "nothing");

    // Three calls in one hour from two parts of the app, one an hour-long cache write on Claude.
    withAiFeature("ai/chat", () => noteOpenAiUsage(chat, now));
    withAiFeature("ai/chat", () => noteOpenAiUsage(chat, now));
    withAiFeature("home-checks", () => noteAnthropicUsage({ model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2000 } } }, now));
    // Speech is filed under speech whatever request it rode along with; a clip of audio by the minute.
    withAiFeature("kiosk/voice", () => {
      noteOpenAiUsage({ endpoint: "realtime", model: "gpt-realtime-2.1-mini", usage: { input_token_details: { text_tokens: 200, audio_tokens: 0 }, output_token_details: { text_tokens: 20, audio_tokens: 400 } } }, now);
      noteOpenAiUsage({ endpoint: "transcription", model: "gpt-transcribe", usage: { type: "duration", seconds: 60 } }, now);
    });
    // A model with no price, and a call with no usage: kept, marked, never free-and-forgotten.
    noteOpenAiUsage({ endpoint: "chat", model: "gpt-audio", usage: { prompt_tokens: 10, completion_tokens: 10 } }, earlier);
    noteOpenAiUsage({ endpoint: "chat", model: "gpt-5.6-luna", usage: null }, earlier);
    // Last week's: in the 30 days, not the 24 hours.
    withAiFeature("kiosk/coloring", () => noteOpenAiUsage({ endpoint: "image", model: "gpt-image-1-mini", usage: null, images: 2 }, lastWeek));
    assert.equal(await flushAiUsage(), "saved");
    assert.equal(await flushAiUsage(), "nothing");

    const chatCost = 2 * (200_000 + 1_200_000);
    const opusCost = 1000 * 4 + 500 * 20 + 2000 * 8;
    const speechCost = Math.round(200 * 0.6 + 20 * 2.4 + 400 * 20);
    const day = await usageTotals(dayAgo, now);
    assert.deepEqual(day, { calls: 7, microUsd: chatCost + opusCost + speechCost + 4500, unpricedCalls: 2 });
    const month = await usageTotals(monthAgo, now);
    assert.deepEqual(month, { calls: 8, microUsd: day.microUsd + 30_000, unpricedCalls: 2 });

    // The same hour again adds to its row instead of making another.
    withAiFeature("ai/chat", () => noteOpenAiUsage(chat, now));
    assert.equal(await flushAiUsage(), "saved");
    const [{ rows }] = (await db.execute(sql`select count(*)::int as rows from ai_usage_hourly where hour < '2002-01-01' and feature = 'ai/chat'`)).rows as Array<{ rows: number }>;
    assert.equal(rows, 1);
    const features = await usageByFeature(dayAgo, now);
    assert.deepEqual(features.map(row => row.feature), ["ai/chat", "home-checks", "kiosk/speech", "kiosk/voice", "background"], "dearest first");
    assert.deepEqual(features[0], { feature: "ai/chat", calls: 3, microUsd: 3 * 1_400_000, unpricedCalls: 0 });
    assert.deepEqual(features.at(-1), { feature: "background", calls: 2, microUsd: 0, unpricedCalls: 2 });
    const models = await usageByModel(monthAgo, now);
    assert.deepEqual(models.find(row => row.model === "gpt-5.6-luna"), { provider: "openai", model: "gpt-5.6-luna", calls: 4, microUsd: 4_200_000, unpricedCalls: 1 }, "a dated model name is filed under the model");
    assert.equal(models.find(row => row.model === "claude-opus-5-5")?.provider, "anthropic");
    assert.equal(models.find(row => row.model === "gpt-audio")?.unpricedCalls, 1);

    // What the Settings card gets.
    const report = await aiUsageReport(now);
    assert.equal(report.available, true);
    assert.equal(report.day.calls, 8);
    assert.equal(report.week.calls, 9, "six days ago is inside the week");
    assert.equal(report.month.calls, 9);
    assert.deepEqual(report.limits, { dayUsd: 5, monthUsd: 60 });
    assert.equal(report.features.find(row => row.feature === "kiosk/coloring")?.dayMicroUsd, 0);
    assert.equal(report.features.find(row => row.feature === "ai/chat")?.dayMicroUsd, 4_200_000);

    // The alert: nothing under the line, the day's once over it, both when both are.
    process.env.AI_USAGE_ALERT_HOUSEHOLD_ID = "424242";
    assert.equal(await aiUsageOwnerHousehold(), 424242);
    assert.deepEqual(await dueAiUsageAlerts(now, true), [], "about $4.25 is under $5");
    process.env.AI_ALERT_DAY_USD = "4";
    const due = await dueAiUsageAlerts(now, true);
    assert.deepEqual(due, [{
      householdId: 424242, kind: "day", period: "2001-03-10",
      title: "AI cost is running high",
      body: "About $4.24 in the last 24 hours (your line is $4.00). Most of it: the assistant.",
    }]);
    // Asked again within five minutes: the same answer, without another look.
    process.env.AI_ALERT_DAY_USD = "400";
    assert.equal(await dueAiUsageAlerts(new Date(now.getTime() + 60_000)), due);
    assert.deepEqual(await dueAiUsageAlerts(new Date(now.getTime() + 6 * 60_000)), []);
    process.env.AI_ALERT_DAY_USD = "4";
    process.env.AI_ALERT_MONTH_USD = "4.2";
    assert.deepEqual((await dueAiUsageAlerts(now, true)).map(alert => alert.kind), ["day", "month"]);
    // With no household named, it's the first one there is (or nobody, in an empty database).
    delete process.env.AI_USAGE_ALERT_HOUSEHOLD_ID;
    const [{ first }] = (await db.execute(sql`select min(id)::int as first from households`)).rows as Array<{ first: number | null }>;
    assert.equal(await aiUsageOwnerHousehold(), first);

    // ── who is told: the owner household's admin parents, on their phones ──
    const suffix = crypto.randomUUID().replaceAll("-", "");
    const feature = `test-${suffix.slice(0, 12)}`;
    const real = new Date();
    // A zone where it's about midday right now, so the defaults' quiet hours don't hold it.
    const offset = 12 - real.getUTCHours();
    const middayZone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    const [household] = await db.insert(householdsTable).values({ name: `AI usage ${suffix}` }).returning();
    const [other] = await db.insert(householdsTable).values({ name: `AI usage other ${suffix}` }).returning();
    const clerkIds = ["owner", "partner", "elsewhere"].map(name => `${name}_${suffix}`);
    try {
      await db.insert(householdNotificationPreferencesTable).values([{ householdId: household!.id, timezone: middayZone }, { householdId: other!.id, timezone: middayZone }]);
      const [owner, partner, elsewhere] = await db.insert(familyMembersTable).values([
        { householdId: household!.id, name: "Owner", role: "parent", color: "#2563EB", avatarInitials: "O" },
        { householdId: household!.id, name: "Partner", role: "parent", color: "#DB2777", avatarInitials: "P" },
        { householdId: other!.id, name: "Elsewhere", role: "parent", color: "#16A34A", avatarInitials: "E" },
      ]).returning();
      await db.insert(userProfilesTable).values([
        { clerkId: clerkIds[0]!, householdId: household!.id, role: "family", linkedFamilyMemberId: owner!.id, isAdmin: true },
        { clerkId: clerkIds[1]!, householdId: household!.id, role: "family", linkedFamilyMemberId: partner!.id, isAdmin: false },
        // An admin of another family on the same server: never told the owner's bill.
        { clerkId: clerkIds[2]!, householdId: other!.id, role: "family", linkedFamilyMemberId: elsewhere!.id, isAdmin: true },
      ]);
      await db.insert(userCredentialsTable).values(clerkIds.map(clerkId => ({ clerkId, email: `${clerkId}@example.test` })));
      await db.insert(userSessionsTable).values(clerkIds.map(clerkId => ({ tokenHash: clerkId, clerkId, expiresAt: new Date(real.getTime() + 86_400_000) })));
      const subs = await db.insert(webPushSubscriptionsTable).values([household!.id, household!.id, other!.id].map((householdId, index) => ({
        householdId, clerkId: clerkIds[index]!, endpoint: `https://push.example/${suffix}/${index}`, keys: { p256dh: "x", auth: "y" },
      }))).returning();
      const report = (what: string, detail: string | undefined) => { throw new Error(`source failed: ${what} ${detail}`); };
      const planned = async () => (await planParentAlertRun(real, report, [household!.id, other!.id])).plans.filter(plan => plan.alert.deliveryKind === "parent.ai-usage");

      process.env.AI_USAGE_ALERT_HOUSEHOLD_ID = String(household!.id);
      process.env.AI_ALERT_DAY_USD = "100000";
      process.env.AI_ALERT_MONTH_USD = "100000";
      resetAiUsageForTests();
      assert.deepEqual(await planned(), [], "under the line: nobody is told");

      // A call lands; the line is a cent.
      withAiFeature(feature, () => noteOpenAiUsage(chat, real));
      process.env.AI_ALERT_DAY_USD = "0.01";
      resetAiUsageForTests();
      withAiFeature(feature, () => noteOpenAiUsage(chat, real));
      const plans = await planned();
      assert.deepEqual(plans.map(plan => plan.device.subscriptionId), [subs[0]!.id], "the owner household's admin parent only: not the other parent, not another family's admin");
      assert.equal(plans[0]!.alert.title, "AI cost is running high");
      assert.equal(plans[0]!.alert.url, "/settings?section=ai-usage");
      assert.match(plans[0]!.alert.body, /^About \$\d[\d,.]* in the last 24 hours \(your line is \$0\.01\)\. Most of it: /);
      assert.equal(plans[0]!.dedupeKey, `parent:ai-usage:day:${real.toISOString().slice(0, 10)}:web:${subs[0]!.id}`);

      // The owner switches it off: nobody is told.
      await saveParentAlertPrefs(household!.id, owner!.id, { ...DEFAULT_PARENT_ALERT_PREFS, aiUsage: false });
      assert.deepEqual(await planned(), []);
    } finally {
      await db.delete(aiUsageHourlyTable).where(eq(aiUsageHourlyTable.feature, feature));
      await db.delete(webPushSubscriptionsTable).where(inArray(webPushSubscriptionsTable.clerkId, clerkIds));
      await db.delete(userSessionsTable).where(inArray(userSessionsTable.clerkId, clerkIds));
      await db.delete(userCredentialsTable).where(inArray(userCredentialsTable.clerkId, clerkIds));
      await db.delete(userProfilesTable).where(inArray(userProfilesTable.clerkId, clerkIds));
      await db.delete(householdsTable).where(inArray(householdsTable.id, [household!.id, other!.id]));
    }

    console.log("ai-usage integration: all checks passed");
  }
} finally {
  process.env = saved;
  resetAiUsageForTests();
  if (exists) await tidy();
  await pool.end();
}
