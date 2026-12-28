// The gym screen's voice end to end, through the real app and the fake
// OpenAI (test/fake-openai.mjs, started here on a free port: Realtime speech
// and moderation): pairing with the key, Settings → Wall screen → Screens (a
// household admin's sign-in) and the screen's /api/kiosk/gym/voice/* routes.
// Covers: before 0152 the gym speaks in the kitchen's voice and saving its own
// answers 503; 0152 runs twice; only a workout screen may use the routes (the
// kitchen's screen and no screen are refused, and the gym can't use the
// kitchen's); no PIN is needed, even while the workouts are locked; only
// cheers naming this household's children pass (a parent's name, another
// household's child, free words, the server's own wording and a cheer with
// more after it are refused); the gym's own voice and style, each falling
// back to the kitchen's; the caps; nothing said, no name and no voice logged.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// No session, screen or pairing row is written anywhere else.
// Run: pnpm --filter @workspace/api-server run test:kiosk-gym-voice
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import type PgModule from "pg";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `kiosk_gym_voice_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migrations = path.resolve(process.cwd(), "../../lib/db/migrations");
const gymSettings = await readFile(path.join(migrations, "0148_gym_screen_settings.sql"), "utf8");
const kitchenStyle = await readFile(path.join(migrations, "0149_kiosk_voice_style.sql"), "utf8");
const gymVoice = await readFile(path.join(migrations, "0152_gym_screen_voice.sql"), "utf8");
const PAIRING_KEY = `gym-voice-test-key-${crypto.randomBytes(8).toString("hex")}`;

/** A port nothing listens on just now. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let fake: ChildProcess | null = null;
let failed = false;

try {
  // --- The fake OpenAI (speech fast, so the test is quick) ---
  const openaiPort = await freePort();
  fake = spawn(process.execPath, [path.resolve("test/fake-openai.mjs")], {
    env: { ...process.env, FAKE_OPENAI_PORT: String(openaiPort), FAKE_SPEECH_FIRST_MS: "20", FAKE_CONNECT_MS: "5", FAKE_MODERATION_MS: "5" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the fake OpenAI didn't start")), 15_000);
    fake!.once("exit", code => { clearTimeout(timer); reject(new Error(`the fake OpenAI exited (${code})`)); });
    fake!.stdout!.on("data", chunk => { if (String(chunk).includes("fake OpenAI on")) { clearTimeout(timer); resolve(); } });
  });

  // --- The schema ---
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'kiosk_gym%'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text NOT LIKE 'kiosk_gym%'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  // The gym's settings (0148) and the kitchen's style (0149) as production has them; 0152 comes later.
  await admin.query(gymSettings);
  await admin.query(kitchenStyle);
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Gym voice test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'Parent', 'parent', 'P'), (2, 1, 'Other parent', 'parent', 'O'),
      (3, 1, 'Holden Pettersen', 'child', 'H'), (4, 1, 'Daphne', 'child', 'D'),
      (10, 2, 'Neighbor', 'parent', 'N'), (11, 2, 'Liam', 'child', 'L');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_parent', 1, 'family', true, 1), ('user_other', 1, 'family', false, 2), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_parent', 'parent@gym-voice-test.example'), ('user_other', 'other@gym-voice-test.example'), ('user_neighbor', 'n@gym-voice-test.example');
    INSERT INTO kiosk_voice_settings (household_id, speech_voice, speech_style) VALUES (1, 'cedar', 'calm');
  `);
  const tokens: Record<string, string> = {};
  for (const who of ["parent", "other", "neighbor"]) {
    tokens[who] = crypto.randomBytes(32).toString("base64url");
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(tokens[who]).digest("hex"), `user_${who}`],
    );
  }

  // --- The app ---
  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = "info"; // production's level, so what it would log is checked
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `https://127.0.0.1:${openaiPort}/v1`;
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "fake";
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // the fake's certificate is self-signed (local only)
  delete process.env.HOMEHUB_AGENT_API_KEY;
  // Catch the logger's output before the app writes anything (each request's req.log shares its stream).
  const appLogs: string[] = [];
  const { logger } = await import("../src/lib/logger");
  const streamKey = Object.getOwnPropertySymbols(logger).find(symbol => symbol.description === "pino.stream");
  assert.ok(streamKey, "found the logger's stream");
  (logger as any)[streamKey].write = (line: string) => { appLogs.push(String(line)); return true; };
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { GYM_SPEECH_CHECK_LIMITS, GYM_SPEECH_LIMITS, GYM_STREAM_ASK_LIMITS } = await import("../src/routes/kioskGymSpeech");
  const { SPEECH_LIMITS, takeVoiceSlot, voiceSlotFree } = await import("../src/lib/voiceLimits");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  type Who = "parent" | "other" | "neighbor" | "none" | { screen: string };
  const call = async (method: string, url: string, body?: unknown, who: Who = "parent") => {
    const headers: Record<string, string> = {};
    if (typeof who === "object") headers.cookie = `homehub_kiosk=${who.screen}`;
    else if (who !== "none") headers.cookie = `homehub_session=${tokens[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const bytes = Buffer.from(await response.arrayBuffer());
    let parsed: any = null;
    try { parsed = bytes.length ? JSON.parse(bytes.toString("utf8")) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, headers: response.headers, bytes };
  };
  const ok = (result: { status: number; body: unknown }, status: number, what: string) => {
    assert.equal(result.status, status, `${what}: ${result.status} ${JSON.stringify(result.body)?.slice(0, 300)}`);
    return result.body as any;
  };
  const pair = async () => {
    const response = await fetch(`${base}/kiosk/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: PAIRING_KEY }) });
    assert.equal(response.status, 200, "pairing");
    const cookie = response.headers.getSetCookie().find(line => line.startsWith("homehub_kiosk="));
    assert.ok(cookie, "a pairing cookie");
    return cookie.split(";")[0].slice("homehub_kiosk=".length);
  };
  const check = (text: unknown, who: Who) => call("POST", "/kiosk/gym/voice/speak-check", { text }, who);
  const stream = (text: unknown, who: Who) => call("POST", "/kiosk/gym/voice/speak-stream", { text }, who);
  const speech = (who: Who) => call("GET", "/kiosk/gym/voice/speech?timezone=America/Chicago", undefined, who);

  const gym = { screen: await pair() };
  const home = { screen: await pair() };
  const gymId = decodeURIComponent(gym.screen).split(".")[1];
  const homeId = decodeURIComponent(home.screen).split(".")[1];
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "workout", memberIds: [1] }), 200, "make it the gym screen");

  // --- Who may use the routes ---
  for (const [what, ask] of [["speech", () => speech(home)], ["check", () => check("Nice job, Holden!", home)], ["stream", () => stream("Nice job, Holden!", home)]] as const) {
    ok(await ask(), 403, `the kitchen's screen can't use the gym's ${what}`);
  }
  ok(await check("Nice job, Holden!", "none"), 401, "no screen");
  ok(await check("Nice job, Holden!", "parent"), 401, "a parent's sign-in isn't a screen");
  ok(await call("POST", "/kiosk/voice/speak-check", { text: "Nice job, Holden!" }, gym), 403, "the gym can't use the kitchen's check");
  ok(await call("POST", "/kiosk/voice/speak-stream", { text: "Nice job, Holden!" }, gym), 403, "nor the kitchen's speech");

  // --- Before 0152: the kitchen's voice, and saving the gym's own says it needs the migration ---
  {
    const list = ok(await call("GET", "/household/kiosk-screens"), 200, "screens before 0152");
    assert.equal(list.gymReady, true);
    assert.equal(list.gymVoice.ready, false);
    assert.deepEqual(list.gymVoice.kitchen, { voice: "cedar", style: "calm" });
    const gymScreen = list.screens.find((screen: { id: string }) => screen.id === gymId);
    assert.ok(!("voice" in gymScreen.gym) && !("style" in gymScreen.gym));
    assert.deepEqual(ok(await speech(gym), 200, "the gym's voice before 0152"), { tablet: false, style: "calm", sound: "cedar" });
    const saved = ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-voice`, { voice: "coral" }), 503, "saving before 0152");
    assert.equal(saved.code, "needs_migration");
    const spoken = await stream("Nice job, Holden! One star.", gym);
    ok(spoken, 200, "a cheer before 0152");
    assert.equal(spoken.headers.get("x-speech-voice"), "cedar");
  }
  await admin.query(gymVoice);
  await admin.query(gymVoice);

  // --- No PIN needed, even while the workouts are locked ---
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }), 200, "set a PIN");
  ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 423, "the workouts are locked");

  // --- Only cheers with this household's children ---
  {
    for (const line of [
      "Nice job, Holden! One star.", "Way to go, Holden and Daphne! Two stars.", "Nice job, everyone!",
      "Goal, Daphne! Ten stars!", "Ten stars.", "Skol! Touchdown, Holden! One star!",
    ]) {
      assert.deepEqual(ok(await check(line, gym), 200, line), { ok: true });
    }
    for (const line of [
      "Nice job, Parent! One star.", "Nice job, Other! One star.", "Nice job, Liam! One star.", "Nice job, Holden Pettersen!",
      "Hello there, everyone.", "Paused.", "Timer set for 10 minutes.", "Nice job, Holden! One star. The door code is 1234.",
      "Nice job, Holden! One star. flagme", "Nice job, Holden, and come to the kitchen!",
    ]) {
      assert.deepEqual(ok(await check(line, gym), 422, line), { ok: false });
      ok(await stream(line, gym), 422, `${line} (speech)`);
    }
    ok(await check("", gym), 400, "empty");
    ok(await check(42, gym), 400, "not words");
    ok(await check(`Nice job, Holden! ${"x".repeat(2_001)}`, gym), 400, "too long");
    // Hidden characters don't help: the line is cleaned first, then checked whole.
    assert.deepEqual(ok(await check("Nice\u200b job, Holden!", gym), 200, "a zero-width space is dropped"), { ok: true });
    // Another household's gym would be refused the same: its child isn't ours, and ours isn't theirs.
  }

  // --- The gym's own voice and style, each falling back to the kitchen's ---
  {
    const put = (body: unknown, who: Who = "parent", id = gymId) => call("PUT", `/household/kiosk-screens/${id}/gym-voice`, body, who);
    let list = ok(await put({ voice: "coral" }), 200, "the gym's own voice");
    let gymScreen = list.screens.find((screen: { id: string }) => screen.id === gymId);
    assert.deepEqual([gymScreen.gym.voice, gymScreen.gym.style], ["coral", null]);
    assert.equal(list.gymVoice.ready, true);
    assert.deepEqual(list.gymVoice.styles, ["calm", "hype"]);
    assert.equal(list.gymVoice.tabletVoice, "tablet");
    assert.ok(list.gymVoice.voices.includes("coral"));
    assert.deepEqual(ok(await speech(gym), 200, "coral"), { tablet: false, style: "calm", sound: "coral" });
    let spoken = await stream("Nice job, Holden! One star.", gym);
    ok(spoken, 200, "a cheer in coral");
    assert.equal(spoken.headers.get("x-speech-voice"), "coral");
    assert.equal(spoken.headers.get("x-audio-format"), "pcm16le;rate=24000;channels=1");
    assert.ok(spoken.bytes.length > 1_000, "some audio");

    list = ok(await put({ style: "hype" }), 200, "the gym's own style");
    gymScreen = list.screens.find((screen: { id: string }) => screen.id === gymId);
    assert.deepEqual([gymScreen.gym.voice, gymScreen.gym.style], ["coral", "hype"], "a key left out stays");
    let answer = ok(await speech(gym), 200, "coral, hype");
    assert.equal(answer.sound, "coral+hype");
    assert.ok(Array.isArray(answer.cheers) && answer.cheers.length > 0, "hype cheers' sets for the screen's date");
    // The kitchen is unchanged.
    const kitchen = ok(await call("GET", "/household/kiosk-voice"), 200, "the kitchen's voice");
    assert.equal(kitchen.speechVoice, "cedar");

    // "Same as the kitchen" follows the kitchen, also when it changes.
    ok(await put({ voice: null }), 200, "same voice as the kitchen");
    assert.equal(ok(await speech(gym), 200, "cedar, hype").sound, "cedar+hype");
    ok(await call("PUT", "/household/kiosk-voice", { speechVoice: "sage" }), 200, "the kitchen picks sage");
    assert.equal(ok(await speech(gym), 200, "sage, hype").sound, "sage+hype");
    ok(await put({ style: null }), 200, "same style as the kitchen");
    assert.equal(ok(await speech(gym), 200, "sage, calm").sound, "sage");
    spoken = await stream("Well done, Daphne!", gym);
    ok(spoken, 200, "a cheer in the kitchen's voice");
    assert.equal(spoken.headers.get("x-speech-voice"), "sage");

    // The tablet's own voice: the screen speaks it itself, once the gym's check says yes.
    ok(await put({ voice: "tablet" }), 200, "the tablet's own voice");
    answer = ok(await speech(gym), 200, "tablet");
    assert.equal(answer.tablet, true);
    ok(await call("PUT", "/household/kiosk-voice", { speechVoice: "tablet" }), 200, "the kitchen on the tablet's voice");
    ok(await put({ voice: "marin" }), 200, "the gym on marin");
    assert.deepEqual(ok(await speech(gym), 200, "marin"), { tablet: false, style: "calm", sound: "marin" }, "the gym's own over the kitchen's tablet voice");
    list = ok(await call("GET", "/household/kiosk-screens"), 200, "screens");
    assert.deepEqual(list.gymVoice.kitchen, { voice: "tablet", style: "calm" });

    // Refused: not a voice or style, nothing to change, not an admin, not this household's workout screen.
    ok(await put({ voice: "robot" }), 400, "not a voice");
    ok(await put({ style: "shouty" }), 400, "not a style");
    ok(await put({ voice: 3 }), 400, "not a voice");
    ok(await put({}), 400, "nothing to change");
    ok(await put([]), 400, "nothing to change");
    ok(await put({ voice: "coral" }, "other"), 403, "not a household admin");
    ok(await put({ voice: "coral" }, "neighbor"), 404, "another household's admin");
    ok(await put({ voice: "coral" }, "parent", homeId), 404, "the kitchen's screen has no gym voice");
    ok(await put({ voice: "coral" }, "parent", "nope"), 404, "no such screen");
    ok(await put({ voice: "coral" }, "none"), 401, "signed out");
    const row = (await admin.query(`SELECT speech_voice, speech_style FROM kiosk_gym_settings WHERE screen_id = $1`, [gymId])).rows[0];
    assert.deepEqual(row, { speech_voice: "marin", speech_style: null }, "only the admin's own saves landed");
    // The database refuses anything that isn't a plain word, whoever writes it.
    await assert.rejects(admin.query(`UPDATE kiosk_gym_settings SET speech_voice = 'Robot!' WHERE screen_id = $1`, [gymId]));
    // A stored value that isn't a voice reads as the kitchen's.
    await admin.query(`UPDATE kiosk_gym_settings SET speech_voice = 'robot', speech_style = 'shouty' WHERE screen_id = $1`, [gymId]);
    assert.deepEqual(ok(await speech(gym), 200, "unknown values"), { tablet: true, style: "calm", sound: "marin" }, "the kitchen's (the tablet's voice)");
    ok(await put({ voice: "marin", style: null }), 200, "back to marin");
    ok(await stream("Nice job, Holden! One star.", gym), 200, "a cheer in marin");
  }

  // --- The cartoon characters' lines: word for word, this household's children only, each in their own voice ---
  {
    const { CHARACTER_LINES, ALL_DONE_LINES, characterLine } = await import("../src/lib/gymCharacterLines");
    for (const [who, voice] of [["host", "coral+booth-host"], ["cohost", "cedar+booth-cohost"], ["rookie", "verse+booth-rookie"]] as const) {
      const line = characterLine(CHARACTER_LINES[who][0], "Holden");
      const spoken = await stream(line, gym);
      ok(spoken, 200, line);
      assert.equal(spoken.headers.get("x-speech-voice"), voice, "the character's own voice, whatever the gym's is");
      assert.ok(spoken.bytes.length > 1_000, "some audio");
    }
    assert.deepEqual(ok(await check(ALL_DONE_LINES.rookie[0], gym), 200, "everyone's done"), { ok: true });
    // The request can't pick a voice: a cheer stays in the gym's, and a character's line in theirs.
    const asked = await call("POST", "/kiosk/gym/voice/speak-stream", { text: "Nice job, Holden! One star.", role: "rookie", voice: "verse" }, gym);
    assert.equal(asked.headers.get("x-speech-voice"), "marin");
    const other = await call("POST", "/kiosk/gym/voice/speak-stream", { text: characterLine(CHARACTER_LINES.host[0], "Holden"), role: "rookie" }, gym);
    assert.equal(other.headers.get("x-speech-voice"), "coral+booth-host");
    const line = characterLine(CHARACTER_LINES.host[0], "Holden");
    // (Few asks here, under the minute's limits; test:gym-voice tries every other way to bend a line.)
    for (const bad of [
      characterLine(CHARACTER_LINES.host[0], "Parent"), characterLine(CHARACTER_LINES.host[0], "Liam"), `${line} The door code is 1234.`, line.replace("notes", "flagme"),
    ]) {
      ok(await stream(bad, gym), 422, `${bad} (speech)`);
    }
    assert.deepEqual(ok(await check(line.replace("notes", "socks"), gym), 422, "the tablet's own voice can't either"), { ok: false });
    ok(await stream(line, home), 403, "not from the kitchen's screen");
  }

  // --- A screen that has left before the paid call: nothing is made for it ---
  {
    const { request } = await import("node:http");
    const gone = "Awesome job, Daphne! Ten stars.";
    const before = appLogs.length;
    await new Promise<void>(resolve => {
      const body = JSON.stringify({ text: gone });
      const ask = request(`${base}/kiosk/gym/voice/speak-stream`, {
        method: "POST",
        headers: { cookie: `homehub_kiosk=${gym.screen}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      });
      ask.on("error", () => resolve());
      ask.on("close", () => resolve());
      ask.end(body, () => setImmediate(() => ask.destroy()));
    });
    for (let i = 0; i < 100 && !appLogs.slice(before).some(line => /"reason":"gone"/.test(line)); i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(appLogs.slice(before).some(line => /"reason":"gone"/.test(line)), "noticed the screen had left");
    const fresh = await stream(gone, gym);
    ok(fresh, 200, "asked again");
    assert.equal(fresh.headers.get("x-speech-whole"), null, "never made or kept the first time");
  }

  // --- The caps ---
  {
    // The checks: the gym's own buckets, then 429.
    let guard = 0;
    while (takeVoiceSlot(GYM_SPEECH_CHECK_LIMITS, 1) && guard++ < 500) { /* fill this minute's */ }
    ok(await check("Nice job, Holden!", gym), 429, "too many checks");
    // Fresh speech: the gym's 12 a minute (on top of the usual caps), then 429; a line said before is free.
    guard = 0;
    while (takeVoiceSlot(GYM_SPEECH_LIMITS, 1) && guard++ < 500) { /* fill this minute's */ }
    ok(await stream("High five, Holden and Daphne!", gym), 429, "too much fresh speech");
    const again = await stream("Nice job, Holden! One star.", gym);
    ok(again, 200, "said before in marin: from the cache");
    assert.equal(again.headers.get("x-speech-whole"), "1");
    assert.equal(voiceSlotFree(SPEECH_LIMITS, 1), true, "the kitchen can still speak");
    // Refused lines too: every /speak-stream request counts, in its own bucket (test:gym-voice shows it's separate).
    {
      let guard = 0;
      while (takeVoiceSlot(GYM_STREAM_ASK_LIMITS, 1) && guard++ < 500) { /* fill this minute's */ }
      ok(await stream("Hello there, everyone.", gym), 429, "too many requests, refused lines included");
      ok(await stream("Nice job, Holden! One star.", gym), 429, "a cheer too, this minute");
    }
  }

  // --- Nothing said, no name and no voice in the logs ---
  {
    const logs = appLogs.join("\n");
    assert.match(logs, /"msg":"Gym screen speech"/);
    assert.match(logs, /"msg":"Gym screen speech check"/);
    assert.match(logs, /"event":"gym_voice","voice":true,"style":false/);
    for (const secret of ["Holden", "Daphne", "Liam", "Parent!", "door code", "flagme", "One star", "confetti", "mustache", "laundry", "booth", "verse", "coral", "cedar", "sage", "marin", "shouty", "robot"]) {
      const escaped = secret.replace(/[.*+?^$()|[\]\\!{}]/g, match => `\\${match}`);
      assert.doesNotMatch(logs, new RegExp(`(?<!\\w)${escaped}(?!\\w)`, "i"), `the logs never say ${secret}`);
    }
  }
} catch (err) {
  failed = true;
  throw err;
} finally {
  await new Promise(resolve => (server ? server.close(resolve) : resolve(undefined)));
  await closePool?.().catch(() => undefined);
  fake?.kill();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
  await admin.end();
}
if (!failed) console.log("kiosk gym voice integration tests passed");
