// Homie learns on its own, through the real app (routes/kioskVoice.ts,
// routes/voiceLearned.ts, lib/voiceLearnedStore.ts): before migration 0143
// learning is silently off and Settings hides the list; after it, a miss then
// a fix on the wall screen is kept (sealed, keyed by an HMAC), said again it
// runs what it meant through the usual checks (a meaning that's refused stays
// refused; the AI step gets the meaning, not the words), flagged or
// unmoderated pairs aren't kept, the AI step sees pairs only as quoted data,
// only household admins (and the owner's key) list or delete them, nothing
// under /api/kiosk shows them, and the caps and the 90-day clean-up hold.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// OpenAI is a small fake in this process (moderation flags "flagme"; the AI
// step misses anything with "noodle", "zorp", "flagme" or "wibble").
// Run: pnpm --filter @workspace/api-server run test:voice-learned-routes
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import type PgModule from "pg";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `voice_learned_test_${crypto.randomUUID().replaceAll("-", "")}`;
const KEY = crypto.randomBytes(32).toString("hex");
const PAIRING_KEY = crypto.randomBytes(24).toString("hex");
const OWNER_EMAIL = "owner@voice-learned-test.example";
const TIME_ZONE = "America/Chicago";
const migrationsDir = path.resolve(process.cwd(), "../../lib/db/migrations");
const migration = await readFile(path.join(migrationsDir, "0143_voice_learned_phrases.sql"), "utf8");
const screensMigration = await readFile(path.join(migrationsDir, "0106_kiosk_screens.sql"), "utf8").catch(() => null);

// --- A fake OpenAI -----------------------------------------------------------------------------------------
const fake = { moderationDown: false, aiDown: false, requests: [] as Array<{ instructions: string; input: Array<{ role?: string; content?: unknown }> }> };
const readJson = (req: IncomingMessage) => new Promise<any>(resolve => {
  const chunks: Buffer[] = [];
  req.on("data", chunk => chunks.push(chunk));
  req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch { resolve({}); } });
});
const lastUserText = (input: Array<{ role?: string; content?: unknown }>) => String([...input].reverse().find(item => item.role === "user")?.content ?? "");
const fakeOpenAi = createServer(async (req, res) => {
  const body = await readJson(req);
  const send = (status: number, value: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (req.url === "/v1/moderations") {
    if (fake.moderationDown) return send(500, { error: { message: "down" } });
    const input: string[] = Array.isArray(body.input) ? body.input : [body.input];
    return send(200, { id: "modr", model: "omni", results: input.map(text => ({ flagged: /flagme/i.test(String(text)), categories: {}, category_scores: {} })) });
  }
  if (req.url === "/v1/responses") {
    if (fake.aiDown) return send(500, { error: { message: "down" } });
    fake.requests.push({ instructions: String(body.instructions ?? ""), input: body.input ?? [] });
    const heard = lastUserText(body.input ?? []);
    // No tool call at all: the AI step couldn't tell what was wanted (a miss).
    const output = /noodle|zorp|flagme|wibble/i.test(heard) ? [] : [{
      type: "function_call", call_id: "c1", name: "say",
      arguments: JSON.stringify({ kind: "general", reply: "The moon is about 239,000 miles away.", expects_reply: false }),
    }];
    return send(200, { id: "resp", object: "response", status: "completed", model: "fake", output });
  }
  send(404, { error: { message: "not here" } });
});
fakeOpenAi.listen(0, "127.0.0.1");
await new Promise(resolve => fakeOpenAi.once("listening", resolve));

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    // A database that already has 0143 applied: leave it out, so "before" really is before.
    if (tablename === "voice_learned_phrases") continue;
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text <> 'voice_learned_phrases'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  if (screensMigration) await admin.query(screensMigration);

  // Household 1: AJ (owner, admin), Emily (parent, not an admin), Holden with a sign-in, a cleaner. Household 2: a neighbour.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Pettersen test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'AJ', 'parent', 'AJ'), (2, 1, 'Emily', 'parent', 'E'), (3, 1, 'Holden', 'child', 'H'), (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Main House'), (3, 2, 'Next door');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id, allowed_property_id) VALUES
      ('user_owner', 1, 'family', true, 1, NULL), ('user_emily', 1, 'family', false, 2, NULL),
      ('user_kid', 1, 'family', false, 3, NULL), ('user_cleaner', 1, 'cleaner', false, NULL, 1),
      ('user_neighbor', 2, 'family', true, 10, NULL);
    INSERT INTO user_credentials (clerk_id, email) VALUES ('user_owner', '${OWNER_EMAIL}'),
      ('user_emily', 'emily@voice-learned-test.example'), ('user_kid', 'kid@voice-learned-test.example'),
      ('user_cleaner', 'cleaner@voice-learned-test.example'), ('user_neighbor', 'n@voice-learned-test.example');
    INSERT INTO kiosk_screens (id, household_id, name, role) VALUES ('home_screen_0000000001', 1, 'Kitchen', 'home');
    INSERT INTO kiosk_wake_settings (household_id, enabled, wake_name) VALUES (1, true, 'Homie');
  `);
  const sessions: Record<string, string> = {};
  for (const who of ["owner", "emily", "kid", "cleaner", "neighbor"]) {
    const token = crypto.randomBytes(32).toString("base64url");
    sessions[who] = token;
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(token).digest("hex"), `user_${who}`],
    );
  }

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.VOICE_LEARNED_TEST_LOG ?? "silent";
  process.env.HOMEHUB_AGENT_API_KEY = KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = OWNER_EMAIL;
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `http://127.0.0.1:${(fakeOpenAi.address() as AddressInfo).port}/v1`;
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test-key";
  delete process.env.VOICE_BRAIN;
  process.env.SESSION_SECRET ||= crypto.randomBytes(32).toString("hex");
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { createKioskCookieValue, KIOSK_COOKIE_NAME } = await import("../src/lib/kioskAccess");
  const store = await import("../src/lib/voiceLearnedStore");
  // More requests than a minute allows the screen: lift the command and AI limits for the test.
  const limits = await import("../src/lib/voiceLimits");
  for (const rules of [limits.COMMAND_LIMITS, limits.AI_LIMITS]) {
    for (const rule of rules) rule.limiter = new limits.SlidingWindowLimiter(1000, 60_000);
  }
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const homeCookie = `${KIOSK_COOKIE_NAME}=${createKioskCookieValue(PAIRING_KEY, "home_screen_0000000001")}`;

  const call = async (method: string, url: string, who: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (who === "key") headers.authorization = `Bearer ${KEY}`;
    else if (who === "home") headers.cookie = homeCookie;
    else if (who !== "none") headers.cookie = `homehub_session=${sessions[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text };
  };
  const expect = async (method: string, url: string, who: string, status: number, body?: unknown) => {
    const result = await call(method, url, who, body);
    assert.equal(result.status, status, `${method} ${url} as ${who}: ${result.status} ${result.text.slice(0, 300)}`);
    return result.body;
  };
  const voice = (text: string, extra: Record<string, unknown> = {}) => expect("POST", "/kiosk/voice/command", "home", 200, { text, timezone: TIME_ZONE, ...extra });
  const rows = async (householdId = 1) => (await admin.query(`SELECT * FROM voice_learned_phrases WHERE household_id = $1 ORDER BY id`, [householdId])).rows;
  /** Learning runs after the answer: wait for the table to reach `n` rows (or time out and let the assert say so). */
  const settle = async (n: number, householdId = 1) => {
    for (let i = 0; i < 60 && (await rows(householdId)).length !== n; i++) await wait(50);
    await wait(150);
  };

  // --- Before 0143: learning is off, nothing breaks, Settings hides the list -----------------------------
  const missBefore = await voice("the noodle thing");
  assert.equal(missBefore.action.type, "not_understood", "the fake AI step misses it");
  const fixBefore = await voice("set a timer for 10 minutes");
  assert.equal(fixBefore.action.type, "timer.start");
  await wait(300);
  assert.deepEqual(await expect("GET", "/household/voice-learned", "owner", 200), { ready: false, phrases: [] });
  await expect("DELETE", "/household/voice-learned", "owner", 503);

  // --- 0143 (twice: it's safe to rerun) --------------------------------------------------------------------
  await admin.query(migration);
  await admin.query(migration);
  const empty = await expect("GET", "/household/voice-learned", "owner", 200);
  assert.equal(empty.ready, true);
  assert.deepEqual(empty.phrases, []);
  assert.deepEqual(empty.limits, { perDay: 20, kept: 200, unusedDays: 90 });

  // --- A miss, then a new tap: not learned (it may be a new request) ---------------------------------------
  await voice("Homie, the noodle thing");
  await voice("set a timer for 10 minutes");
  await wait(300);
  assert.equal((await rows()).length, 0, "only the follow-up answering the miss teaches it");
  // The AI step couldn't run (down, its cap, a timeout): the patterns' "didn't catch that" is never a miss.
  fake.aiDown = true;
  const aiDown = await voice("Homie, the noodle thing");
  assert.notEqual(aiDown.action.type, "timer.start");
  fake.aiDown = false;
  await voice("set a timer for 10 minutes", { followUp: true });
  await wait(300);
  assert.equal((await rows()).length, 0, "words the AI might have understood are never learned");

  // --- A miss, then a fix in the follow-up on the same screen: learned ---------------------------------------
  const activity = async () => (await admin.query(`SELECT kind, audience, actor_member_id, actor_label, target, detail, count, link FROM household_activity WHERE household_id = 1 AND kind = 'voice.learned'`)).rows;
  assert.deepEqual(await activity(), []);
  await voice("Homie, the noodle thing");
  // Said again in the listen after "didn't catch that" (no name needed): the usual way it's fixed.
  await voice("set a timer for 10 minutes", { followUp: true });
  await settle(1);
  const [learned] = await rows();
  assert.ok(learned, "learned");
  assert.equal(learned.kind, "pattern", "its meaning ran as a free pattern");
  // Parents are told, with no words: a count, linking to Settings → Voice.
  for (let i = 0; i < 40 && (await activity()).length === 0; i++) await wait(50);
  assert.deepEqual(await activity(), [{ kind: "voice.learned", audience: "adults", actor_member_id: null, actor_label: "Homie", target: null, detail: null, count: 1, link: "/settings?section=voice-learned" }]);
  assert.match(learned.phrase_key, /^[0-9a-f]{64}$/);
  for (const plainHash of ["the noodle thing", "1\nthe noodle thing", "1:the noodle thing"]) {
    assert.notEqual(learned.phrase_key, crypto.createHash("sha256").update(plainHash).digest("hex"), "a keyed hash, never a plain one");
  }
  assert.ok(!/noodle|timer|minutes/i.test(learned.sealed), "both wordings sealed");
  assert.equal(learned.uses, 0);
  const listed = await expect("GET", "/household/voice-learned", "owner", 200);
  assert.equal(listed.phrases.length, 1);
  assert.equal(listed.phrases[0].said, "the noodle thing", "the wake name and case taken off");
  assert.equal(listed.phrases[0].meant, "set a timer for 10 minutes");
  assert.equal(listed.phrases[0].uses, 0);

  // --- Said again: what it meant runs, the screen is answered with what it heard --------------------------
  const used = await voice("The noodle thing.");
  assert.equal(used.action.type, "timer.start", "the learned meaning ran through the patterns");
  assert.equal(used.action.seconds, 600);
  assert.equal(used.heard, "The noodle thing.", "the screen still shows what it heard");
  for (let i = 0; i < 40 && (await rows())[0].uses !== 1; i++) await wait(50);
  const afterUse = (await rows())[0];
  assert.equal(afterUse.uses, 1);
  assert.ok(afterUse.last_used_at);
  // Only an exact match (after clean-up): similar words aren't it.
  const similar = await voice("the noodle things");
  assert.equal(similar.action.type, "not_understood");
  // Never in a follow-up (heard without the name: room or TV talk ends quietly there).
  const inFollowUp = await voice("The noodle thing.", { followUp: true });
  assert.notEqual(inFollowUp.action.type, "timer.start", "a learned wording never runs in a follow-up");
  assert.equal((await rows())[0].uses, 1, "not counted as a use");

  // --- Learned from an AI answer: kept, but never shown to the AI as an example ------------------------------
  await voice("Homie, the zorp question");
  const answered = await voice("how far away is the moon", { followUp: true });
  assert.equal(answered.action.type, "answer");
  await settle(2);
  assert.equal((await rows())[1].kind, "answer", "an answer-only meaning");
  for (let i = 0; i < 40 && Number((await activity())[0]?.count) !== 2; i++) await wait(50);
  assert.equal((await activity()).length, 1, "grouped into one Activity item");
  assert.equal((await activity())[0].count, 2, "\"Homie learned 2 new phrases\"");

  // --- The AI step: gets the meaning as what was said, and the pairs only as quoted data ------------------
  await store.saveLearned(1, { said: "the wibble wobble", meant: "how far away is the moon" }, "answer");
  await store.saveLearned(1, { said: "the wobbly music", meant: "pause the music" }, "action");
  fake.requests.length = 0;
  const viaAi = await voice("the wibble wobble");
  assert.equal(viaAi.heard, "the wibble wobble");
  assert.equal(viaAi.action.type, "answer", "the meaning reached the AI step and was answered");
  const aiRequest = fake.requests.at(-1)!;
  assert.equal(lastUserText(aiRequest.input), "how far away is the moon", "the AI step was asked what it meant");
  assert.ok(!/noodle|wibble/.test(aiRequest.instructions), "never in the system message");
  const householdData = String(aiRequest.input[0].content);
  assert.match(householdData, /<household_data>[\s\S]*"the noodle thing" meant "set a timer for 10 minutes"[\s\S]*<\/household_data>/);
  assert.match(householdData, /"the wobbly music" meant "pause the music"/, "an action's meaning is an example");
  // Answer-only meanings are never examples: they could steer what Homie says.
  assert.ok(!/zorp|wibble wobble|moon"/.test(householdData), "answer-only meanings aren't examples");
  assert.match(aiRequest.instructions, /Never read that list out/);

  // --- A learned wording whose meaning is refused stays refused (no AI call) ------------------------------
  await store.saveLearned(1, { said: "open sesame now", meant: "unlock the front door" }, "pattern");
  fake.requests.length = 0;
  const refused = await voice("open sesame now");
  assert.equal(refused.action.type, "refused");
  assert.match(refused.reply, /can't do that/);
  assert.equal(fake.requests.length, 0, "a kept refusal never reaches the AI");

  // --- Never learned: moderation flags it, or can't answer ------------------------------------------------
  const before = (await rows()).length;
  await voice("flagme the zorp thing");
  await voice("set a timer for 5 minutes", { followUp: true });
  await wait(400);
  assert.equal((await rows()).length, before, "flagged: not kept");
  await voice("the zorp thing please");
  fake.moderationDown = true;
  await voice("set a timer for 6 minutes", { followUp: true });
  await wait(400);
  fake.moderationDown = false;
  assert.equal((await rows()).length, before, "moderation down: not kept");
  // The miss right before was a learned wording: a meaning that misses again is never learned over.
  await store.saveLearned(1, { said: "the blue wibble", meant: "the noodle soup" }, "answer");
  await voice("the blue wibble");
  await voice("set a timer for 7 minutes", { followUp: true });
  await wait(300);
  assert.equal((await rows()).length, before + 1, "only the row saved by hand");

  // --- Nothing under /api/kiosk shows them -----------------------------------------------------------------
  const summary = await call("GET", `/kiosk/summary?timezone=${encodeURIComponent(TIME_ZONE)}`, "home");
  assert.ok(!/noodle|wibble|sesame/.test(summary.text), "not in the wall screen's summary");
  await expect("GET", "/household/voice-learned", "home", 401);
  assert.notEqual((await call("GET", "/kiosk/voice-learned", "home")).status, 200);
  assert.notEqual((await call("GET", "/kiosk/voice/learned", "home")).status, 200);

  // --- Who may list and delete -------------------------------------------------------------------------------
  await expect("GET", "/household/voice-learned", "none", 401);
  await expect("GET", "/household/voice-learned", "emily", 403);
  await expect("GET", "/household/voice-learned", "kid", 403);
  assert.notEqual((await call("GET", "/household/voice-learned", "cleaner")).status, 200);
  assert.deepEqual((await expect("GET", "/household/voice-learned", "neighbor", 200)).phrases, [], "another household sees none of them");
  const byKey = await expect("GET", "/household/voice-learned", "key", 200);
  assert.equal(byKey.phrases.length, before + 1, "the owner's key acts as the owner");
  const newest = byKey.phrases[0];
  assert.equal(newest.said, "the blue wibble", "newest first");
  await expect("DELETE", `/household/voice-learned/${newest.id}`, "kid", 403);
  await expect("DELETE", `/household/voice-learned/${newest.id}`, "emily", 403);
  await expect("DELETE", `/household/voice-learned/${newest.id}`, "neighbor", 404);
  await expect("DELETE", `/household/voice-learned/${newest.id}`, "home", 401);
  await expect("DELETE", "/household/voice-learned/abc", "owner", 400);
  await expect("DELETE", `/household/voice-learned/${newest.id}`, "owner", 200);
  await expect("DELETE", `/household/voice-learned/${newest.id}`, "owner", 404);
  // Deleted: said again, it's "didn't catch that" again.
  const forgotten = await voice("the blue wibble");
  assert.equal(forgotten.action.type, "not_understood");
  await expect("DELETE", "/household/voice-learned", "emily", 403);
  await expect("DELETE", "/household/voice-learned", "neighbor", 200);
  assert.equal((await rows()).length, before, "the neighbour's forget-all left this household's alone");
  assert.deepEqual(await expect("DELETE", "/household/voice-learned", "owner", 200), { ok: true, forgotten: before });
  assert.deepEqual((await expect("GET", "/household/voice-learned", "owner", 200)).phrases, []);
  const gone = await voice("the noodle thing");
  assert.equal(gone.action.type, "not_understood", "forgotten everywhere, the key cache included");

  // --- Caps: 20 new a day, 200 kept, 90 days unused (household 2) -------------------------------------------
  for (let i = 0; i < 20; i++) assert.equal(await store.saveLearned(2, { said: `wording number ${i} here`, meant: "what's for dinner" }, "pattern"), "learned", `#${i}`);
  assert.equal(await store.saveLearned(2, { said: "one too many today", meant: "what's for dinner" }, "pattern"), "daily_cap");
  assert.equal(await store.saveLearned(2, { said: "wording number 3 here", meant: "what's for dinner" }, "pattern"), "daily_cap", "the cap comes first");
  await admin.query(`UPDATE voice_learned_phrases SET created_at = now() - interval '2 days' WHERE household_id = 2`);
  assert.equal(await store.saveLearned(2, { said: "wording number 3 here", meant: "something else" }, "pattern"), "exists", "a wording already learned stays as it was");
  // 200 kept: fill to 205 (backdated, each used a little earlier than the next), then one more.
  await admin.query(`
    INSERT INTO voice_learned_phrases (household_id, phrase_key, sealed, created_at, last_used_at)
    SELECT 2, 'filler' || n, 'x', now() - interval '3 days', now() - make_interval(hours => 200 - n)
    FROM generate_series(1, 185) AS n`);
  assert.equal((await rows(2)).length, 205);
  assert.equal(await store.saveLearned(2, { said: "the newest wording", meant: "what's for dinner" }, "pattern"), "learned");
  const kept = await rows(2);
  assert.equal(kept.length, 200, "the least recently used went");
  assert.ok(kept.some(row => row.phrase_key === "filler185"), "the most recently used filler stayed");
  assert.ok(!kept.some(row => row.phrase_key === "filler1"), "the least recently used filler went");
  assert.ok((await store.listLearned(2)).some(row => row.said === "the newest wording"));
  // Unused for 90 days: deleted when the list is read; one used lately stays even if learned long ago.
  await admin.query(`UPDATE voice_learned_phrases SET created_at = now() - interval '200 days', last_used_at = now() - interval '91 days' WHERE household_id = 2 AND phrase_key LIKE 'filler%' AND phrase_key <> 'filler185'`);
  await admin.query(`UPDATE voice_learned_phrases SET created_at = now() - interval '200 days', last_used_at = now() - interval '10 days' WHERE household_id = 2 AND phrase_key = 'filler185'`);
  await admin.query(`UPDATE voice_learned_phrases SET created_at = now() - interval '91 days', last_used_at = NULL WHERE household_id = 2 AND phrase_key NOT LIKE 'filler%' AND ctid IN (SELECT ctid FROM voice_learned_phrases WHERE household_id = 2 AND phrase_key NOT LIKE 'filler%' LIMIT 1)`);
  const afterPrune = await store.listLearned(2);
  const left = await rows(2);
  assert.equal(left.filter(row => row.phrase_key.startsWith("filler")).length, 1, "unused fillers deleted");
  // 21 real ones (20 + the newest), one of them unused for 91 days, plus the one filler used lately.
  assert.equal(left.length, 21 - 1 + 1);
  assert.equal(afterPrune.length, 20, "the unreadable filler isn't listed");
  // A row moved to another household doesn't open there (bound to its household and key).
  const moved = (await rows(2)).find(row => !row.phrase_key.startsWith("filler"))!;
  await admin.query(`UPDATE voice_learned_phrases SET household_id = 1 WHERE id = $1`, [moved.id]);
  assert.deepEqual(await store.listLearned(1), [], "a sealed row only opens in its own household");

  console.log("voice learning routes: ok");
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  server?.close();
  fakeOpenAi.close();
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(err => console.error("Couldn't drop the test schema", err));
  await admin.end();
  process.exit(failed ? 1 : 0);
}
