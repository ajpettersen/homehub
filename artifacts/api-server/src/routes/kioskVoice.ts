import express, { Router, type NextFunction, type Request, type Response } from "express";
import { db, choresTable, familyMembersTable, kioskRemindersTable, mealPlansTable } from "@workspace/db";
import { and, desc, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { AUDIO_MIME, AUDIO_UPLOAD_MAX_BYTES, checkVoiceClip } from "../lib/voiceAudio";
import { getKioskScope, requireKioskPairing, type KioskScope } from "../lib/kioskAccess";
import { getKioskCalendar, getKioskWeather } from "../lib/kioskFeeds";
import { getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { getVoiceGeneralQuestions } from "../lib/kioskVoiceSettings";
import { interpretWithAi, type VoiceAiClient, type VoiceAiContext } from "../lib/voiceAi";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { MAX_REMINDERS, parseReminderInput, reminderIsOn } from "../lib/reminders";
import {
  VOICE_TEXT_MAX,
  calendarReply,
  choresReply,
  matchChore,
  mealsReply,
  parseVoiceCommand,
  reminderReply,
  remindersReply,
  timerReply,
  todayReply,
  weatherReply,
  type SpokenEvent,
  type VoiceAction,
  planMusic,
  voiceNeedsAi,
  weatherWords,
} from "../lib/voiceCommands";
import { AI_LIMITS, COMMAND_LIMITS, TRANSCRIBE_LIMITS, VOICE_REMINDER_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";
import { markChoreComplete } from "./chores";
import { countLiveReminders } from "./reminders";
import { SpotifyError, problemMessage, spotifyConfig } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";
import { getMusicState, runMusicCommand } from "../lib/kioskMusic";

// Voice control for the wall screen. Like the rest of /api/kiosk/* this has no
// sign-in, so it can only do what lib/voiceCommands.ts allows: timers (run by
// the screen), one-off reminders for today or tomorrow, checking off a chore,
// and reading out today's information. It never touches routes/ai.ts.
//
// The screen sends a clip to /transcribe, shows what it heard, then sends the
// text to /command, so nothing happens before the person can see the words.

const router = Router();

const TRANSCRIBE_TIMEOUT_MS = 15_000;
const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";

function limitReached(res: Response) {
  res.status(429).json({ error: "The wall screen is listening too often. Try again in a minute." });
}

// Reads the clip only after pairing and the rate limit have passed, and turns
// an oversized body into a JSON error instead of Express's HTML page.
const readAudio = express.raw({ type: () => true, limit: AUDIO_UPLOAD_MAX_BYTES });
function readAudioBody(req: Request, res: Response, next: NextFunction) {
  readAudio(req, res, err => {
    if (!err) return next();
    const status = (err as { status?: number }).status;
    if (status === 413) {
      res.status(413).json({ error: "That recording is too long. Keep it under 10 seconds." });
      return;
    }
    res.status(400).json({ error: "Couldn't read that recording." });
  });
}

function checkTranscribeLimit(_req: Request, res: Response, next: NextFunction) {
  if (!takeVoiceSlot(TRANSCRIBE_LIMITS, getKioskScope(res).householdId)) return limitReached(res);
  next();
}

router.post("/kiosk/voice/transcribe", requireKioskPairing, checkTranscribeLimit, readAudioBody, async (req, res) => {
  try {
    const audio = req.body;
    if (!Buffer.isBuffer(audio)) {
      res.status(400).json({ error: "I didn't hear anything. Try again." });
      return;
    }
    // Size and WAV-length checks bound what the paid call can cost (lib/voiceAudio.ts).
    const clip = checkVoiceClip(audio);
    if (!clip.ok) {
      res.status(clip.status).json({ error: clip.error });
      return;
    }
    const result = await openai.audio.transcriptions.create({
      file: new File([new Uint8Array(audio)], `clip.${clip.format}`, { type: AUDIO_MIME[clip.format] }),
      model: TRANSCRIBE_MODEL,
      language: "en",
      prompt: "A family talking to their kitchen wall screen: timers, reminders, chores, meals, weather, calendar.",
    }, { timeout: TRANSCRIBE_TIMEOUT_MS, maxRetries: 0 }); // A retry could be billed twice for one clip.
    res.json({ text: (result.text ?? "").trim().slice(0, VOICE_TEXT_MAX) });
  } catch (err) {
    req.log.error({ err }, "Failed to transcribe wall screen audio");
    res.status(502).json({ error: "Sorry, I couldn't understand that. Try again." });
  }
});

// ---------------------------------------------------------------------------

function mondayOf(dateOnly: string): string {
  // Meal plan weeks start Monday everywhere (see CLAUDE.md "Data model gotchas").
  const day = new Date(`${dateOnly}T00:00:00Z`).getUTCDay();
  return addMaintenanceDays(dateOnly, day === 0 ? -6 : 1 - day);
}

function localTimeIn(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(now);
  const hour = parts.find(part => part.type === "hour")?.value ?? "00";
  const minute = parts.find(part => part.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

/** Same chores the screen shows: not done yet and due today or earlier. */
async function loadOpenChores(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return [];
  return db.select({
    id: choresTable.id,
    title: choresTable.title,
    assigneeName: familyMembersTable.name,
    status: choresTable.status,
  }).from(choresTable)
    .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
    .where(and(
      inArray(choresTable.propertyId, scope.propertyIds),
      isNull(choresTable.completedAt),
      lte(choresTable.dueDate, today),
    ))
    .orderBy(choresTable.dueDate)
    .limit(40);
}

/** Chores due by today that are already done, to answer "I finished…" said a second time. */
async function loadDoneChores(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return [];
  return db.select({
    id: choresTable.id,
    title: choresTable.title,
    assigneeName: familyMembersTable.name,
  }).from(choresTable)
    .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
    .where(and(
      inArray(choresTable.propertyId, scope.propertyIds),
      isNotNull(choresTable.completedAt),
      lte(choresTable.dueDate, today),
    ))
    .orderBy(desc(choresTable.completedAt))
    .limit(40);
}

async function loadMeals(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return [];
  const dayOfWeek = new Date(`${today}T00:00:00Z`).getUTCDay();
  return db.select({ mealType: mealPlansTable.mealType, meal: mealPlansTable.meal }).from(mealPlansTable).where(and(
    inArray(mealPlansTable.propertyId, scope.propertyIds),
    eq(mealPlansTable.weekStart, mondayOf(today)),
    eq(mealPlansTable.dayOfWeek, dayOfWeek),
  ));
}

async function loadReminders(scope: KioskScope, today: string) {
  const rows = await db.select({
    title: kioskRemindersTable.title,
    time: kioskRemindersTable.time,
    days: kioskRemindersTable.days,
    onDate: kioskRemindersTable.onDate,
    enabled: kioskRemindersTable.enabled,
    lastDoneOn: kioskRemindersTable.lastDoneOn,
    personName: familyMembersTable.name,
  }).from(kioskRemindersTable)
    .leftJoin(familyMembersTable, eq(kioskRemindersTable.familyMemberId, familyMembersTable.id))
    .where(and(eq(kioskRemindersTable.householdId, scope.householdId), eq(kioskRemindersTable.enabled, true)));
  return rows.filter(row => reminderIsOn(row, today)).map(row => ({
    title: row.title,
    time: row.time,
    personName: row.personName,
    doneToday: row.lastDoneOn === today,
  }));
}

interface DayEvent { day: "today" | "tomorrow"; title: string; allDay: boolean; start: string | null; end: string | null }

/**
 * Today's and tomorrow's events from the calendars set in Settings (or the
 * older Railway variables), or null when no calendar is set up.
 */
async function loadCalendar(scope: KioskScope, today: string, timeZone: string): Promise<DayEvent[] | null> {
  const { calendars } = await getKioskFeedConfig(scope.householdId);
  if (calendars.length === 0) return null;
  const { events } = await getKioskCalendar(calendars, 3);
  const tomorrow = addMaintenanceDays(today, 1);
  const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  const speak = (date: Date) => timeFormat.format(date).replace(":00", "");
  return events.flatMap((event): DayEvent[] => {
    if (event.allDay) {
      // All-day ends are exclusive dates.
      const on = (day: string) => event.start <= day && (event.end ? event.end > day : event.start === day);
      return (["today", "tomorrow"] as const)
        .filter(day => on(day === "today" ? today : tomorrow))
        .map(day => ({ day, title: event.title, allDay: true, start: null, end: null }));
    }
    const start = new Date(event.start);
    if (Number.isNaN(start.getTime())) return [];
    const date = dateInMaintenanceTimeZone(timeZone, start);
    const day = date === today ? "today" : date === tomorrow ? "tomorrow" : null;
    if (!day) return [];
    const end = event.end ? new Date(event.end) : null;
    return [{ day, title: event.title, allDay: false, start: speak(start), end: end && !Number.isNaN(end.getTime()) ? speak(end) : null }];
  });
}

function todaysEvents(events: DayEvent[] | null): SpokenEvent[] | null {
  if (events === null) return null;
  return events.filter(event => event.day === "today").map(event => ({ title: event.title, allDay: event.allDay, time: event.start }));
}

async function loadEvents(scope: KioskScope, today: string, timeZone: string): Promise<SpokenEvent[] | null> {
  return todaysEvents(await loadCalendar(scope, today, timeZone));
}

/** The weather for the place set in Settings (or the Railway variables), or null. */
async function loadWeather(scope: KioskScope) {
  const { location } = await getKioskFeedConfig(scope.householdId);
  if (!location) return null;
  const weather = await getKioskWeather(location.latitude, location.longitude);
  return weather ? { ...weather, place: location.name } : null;
}

async function readOut(action: Extract<VoiceAction, { type: "read" }>, scope: KioskScope, today: string, timeZone: string, nowTime: string): Promise<string> {
  const toSpokenChores = (chores: Awaited<ReturnType<typeof loadOpenChores>>) => chores.map(chore => ({
    title: chore.title,
    assigneeName: chore.assigneeName,
    awaitingApproval: chore.status === "pending",
  }));
  switch (action.topic) {
    case "chores":
      return choresReply(toSpokenChores(await loadOpenChores(scope, today)));
    case "meals":
      return mealsReply(await loadMeals(scope, today), action.mealType);
    case "reminders":
      return remindersReply(await loadReminders(scope, today), nowTime);
    case "weather":
      return weatherReply(await loadWeather(scope).catch(() => null));
    case "calendar": {
      const events = await loadEvents(scope, today, timeZone).catch(() => undefined);
      if (events === undefined) return "Sorry, I couldn't reach the calendar just now.";
      return events === null ? "The calendar isn't set up on this screen yet." : calendarReply(events);
    }
    case "today": {
      // One slow or broken feed shouldn't stop the rest from being read out.
      const [weather, events, chores, meals, reminders] = await Promise.all([
        loadWeather(scope).catch(() => null),
        loadEvents(scope, today, timeZone).catch(() => null),
        loadOpenChores(scope, today).catch(() => []),
        loadMeals(scope, today).catch(() => []),
        loadReminders(scope, today).catch(() => []),
      ]);
      return todayReply({ weather, events, chores: toSpokenChores(chores), meals, reminders, nowTime });
    }
  }
}

async function addReminder(action: Extract<VoiceAction, { type: "reminder.add" }>, scope: KioskScope, today: string) {
  const onDate = action.day === "tomorrow" ? addMaintenanceDays(today, 1) : today;
  // Same checks as a reminder added in Settings, always one-off and for everyone.
  const parsed = parseReminderInput({ title: action.title, time: action.time, onDate, days: 0, familyMemberId: null }, null);
  if (!parsed.ok) return { ok: false as const, reply: `Sorry, I couldn't add that reminder. ${parsed.error}` };
  // Anyone at the screen can do this, so voice gets its own small daily allowance.
  if (!takeVoiceSlot(VOICE_REMINDER_LIMITS, scope.householdId)) {
    return { ok: false as const, reply: "That's enough new reminders from the wall screen for today. A parent can add more in the HomeHub app." };
  }
  const existing = await countLiveReminders(scope.householdId, today);
  if (existing >= MAX_REMINDERS) {
    return { ok: false as const, reply: `There are already ${MAX_REMINDERS} reminders. Remove some in the HomeHub app first.` };
  }
  const [created] = await db.insert(kioskRemindersTable)
    .values({ ...parsed.value, householdId: scope.householdId })
    .returning({ id: kioskRemindersTable.id });
  return { ok: true as const, id: String(created.id), onDate, reply: reminderReply(parsed.value.title, action.day, parsed.value.time) };
}

async function completeChore(action: Extract<VoiceAction, { type: "chore.complete" }>, scope: KioskScope, today: string) {
  const chores = await loadOpenChores(scope, today);
  const found = matchChore(action.choreName, action.person, chores);
  if (found.kind === "none") {
    // Said twice? Then say it's done rather than that it doesn't exist.
    const done = await loadDoneChores(scope, today);
    const already = matchChore(action.choreName, action.person, done);
    if (already.kind !== "none") {
      const chore = already.kind === "match" ? already.chore : already.options[0];
      return { ok: false as const, reply: `${chore.title} is already checked off.` };
    }
    return { ok: false as const, reply: `I couldn't find a chore called "${action.choreName}" for today.` };
  }
  if (found.kind === "ambiguous") {
    const options = found.options.slice(0, 3).map(chore => (chore.assigneeName ? `${chore.title} for ${chore.assigneeName.split(" ")[0]}` : chore.title));
    return { ok: false as const, reply: `Which one: ${options.join(", or ")}? Say whose it is, like "Sam finished the dishes".` };
  }
  const chore = found.chore;
  if (chore.status === "pending") {
    return { ok: false as const, reply: `${chore.title} is already waiting for a parent to approve it.` };
  }
  const result = await markChoreComplete(chore.id, scope.propertyIds, chore.assigneeName ?? "Wall screen", null);
  if (result.kind === "missing") return { ok: false as const, reply: `${chore.title} is already done.` };
  if (result.kind === "conflict") return { ok: false as const, reply: `${chore.title} is already waiting for a parent to approve it.` };
  return {
    ok: true as const,
    choreId: String(chore.id),
    choreTitle: chore.title,
    status: result.status,
    reply: result.status === "pending"
      ? `Nice work! ${chore.title} is checked off and waiting for a parent to approve it.`
      : `Nice work! ${chore.title} is checked off.`,
  };
}

/**
 * Music by voice: the same playback-only commands as the Music tab, through
 * lib/kioskMusic.ts (its playlist check and command limit still apply).
 */
async function runVoiceMusic(action: Extract<VoiceAction, { type: `music.${string}` }>, scope: KioskScope) {
  const config = spotifyConfig();
  if (!config) return { done: false, reply: "Spotify isn't set up for this screen yet." };
  const state = await getMusicState(scope.householdId, config, spotifyTokenStore);
  if (state.error) return { done: false, reply: voiceProblem(state.error.problem) };
  const plan = planMusic(action, state);
  if (plan.kind === "reply") return { done: false, reply: plan.reply };
  try {
    await runMusicCommand(scope.householdId, plan.command, config, spotifyTokenStore);
    return { done: true, reply: plan.reply };
  } catch (err) {
    return { done: false, reply: voiceProblem(err instanceof SpotifyError ? err.problem : "unavailable") };
  }
}

function voiceProblem(problem: SpotifyError["problem"]): string {
  // The Music tab's words say "pick a speaker", which you can't do by voice.
  if (problem === "no_device") return "Nothing is playing right now. Say which speaker, like \"play music in the kitchen\".";
  return problemMessage(problem);
}

// ---------------------------------------------------------------------------
// The AI step (lib/voiceAi.ts), for what the pattern matcher couldn't handle.

/** The same facts the fixed answers use, plus tomorrow's events and the music setup. */
async function buildAiContext(scope: KioskScope, today: string, timeZone: string, nowTime: string, now: Date): Promise<VoiceAiContext> {
  const config = spotifyConfig();
  const [events, chores, meals, reminders, weather, music, generalQuestions] = await Promise.all([
    loadCalendar(scope, today, timeZone).catch(() => null),
    loadOpenChores(scope, today).catch(() => []),
    loadMeals(scope, today).catch(() => []),
    loadReminders(scope, today).catch(() => []),
    loadWeather(scope).catch(() => null),
    config ? getMusicState(scope.householdId, config, spotifyTokenStore).catch(() => null) : Promise.resolve(null),
    getVoiceGeneralQuestions(scope.householdId),
  ]);
  const dateLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone }).format(now);
  return {
    dateLabel,
    localTime: nowTime,
    events,
    chores: chores.map(chore => ({ title: chore.title, person: chore.assigneeName, waitingForApproval: chore.status === "pending" })),
    meals,
    reminders: reminders.map(reminder => ({ title: reminder.title, time: reminder.time, person: reminder.personName, doneToday: reminder.doneToday })),
    weather: weather ? {
      place: weather.place,
      temperatureF: weather.temperatureF,
      feelsLikeF: weather.feelsLikeF,
      highF: weather.highF,
      lowF: weather.lowF,
      rainChancePct: weather.rainChancePct,
      windMph: weather.windMph,
      conditions: weatherWords(weather.code),
    } : null,
    music: {
      connected: !!music && !music.error,
      nowPlaying: music?.nowPlaying ? {
        title: music.nowPlaying.title,
        by: music.nowPlaying.subtitle,
        speaker: music.nowPlaying.speaker?.name ?? null,
        isPlaying: music.nowPlaying.isPlaying,
      } : null,
      speakers: music?.speakers.map(speaker => speaker.name) ?? [],
      playlists: music?.playlists.map(playlist => playlist.name) ?? [],
    },
    generalQuestions,
  };
}

// lib/voiceAi.ts builds a plain non-streaming tool-call request (tested there);
// this only adapts the SDK's overloaded types to it.
const voiceAiClient: VoiceAiClient = {
  chat: {
    completions: {
      create: (body, options) => openai.chat.completions.create(body as unknown as Parameters<typeof openai.chat.completions.create>[0] & { stream?: false }, options),
    },
  },
  moderations: { create: (body, options) => openai.moderations.create(body, options) },
};

/**
 * Lets the AI have a go when the pattern matcher's answer is missing or may
 * be a guess. Keeps the matcher's answer if the AI is over its limit or fails.
 */
async function withAi(heard: string, matched: VoiceAction, scope: KioskScope, today: string, timeZone: string, nowTime: string, now: Date, log: Request["log"]): Promise<VoiceAction> {
  if (!voiceNeedsAi(matched, heard)) return matched;
  if (!takeVoiceSlot(AI_LIMITS, scope.householdId)) return matched;
  try {
    const context = await buildAiContext(scope, today, timeZone, nowTime, now);
    return await interpretWithAi(voiceAiClient, heard, context);
  } catch (err) {
    // No transcript in the log, only what went wrong.
    log.warn({ errName: (err as Error)?.name, errStatus: (err as { status?: number })?.status }, "Wall screen voice AI step failed");
    return matched;
  }
}

router.post("/kiosk/voice/command", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const text = req.body?.text;
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone);
    if (typeof text !== "string" || !timeZone) {
      res.status(400).json({ error: "Send { text, timezone }." });
      return;
    }
    if (text.length > VOICE_TEXT_MAX * 2) {
      res.status(400).json({ error: "That's too long for a command." });
      return;
    }
    if (!takeVoiceSlot(COMMAND_LIMITS, scope.householdId)) return limitReached(res);

    const heard = text.trim().replace(/\s+/g, " ").slice(0, VOICE_TEXT_MAX);
    const now = new Date();
    const today = dateInMaintenanceTimeZone(timeZone, now);
    const nowTime = localTimeIn(timeZone, now);
    const action = await withAi(heard, parseVoiceCommand(heard, { localTime: nowTime }), scope, today, timeZone, nowTime, now, req.log);

    switch (action.type) {
      case "timer.start":
      case "timer.cancel":
      case "timer.check":
        // Timers live only on the screen, which runs them. For a check, the
        // screen knows how much time is left, so it writes the reply itself.
        res.json({ heard, action, reply: timerReply(action) });
        return;
      case "reminder.add": {
        const result = await addReminder(action, scope, today);
        res.json({
          heard,
          action: result.ok ? { ...action, done: true, reminderId: result.id, onDate: result.onDate } : { ...action, done: false },
          reply: result.reply,
        });
        return;
      }
      case "chore.complete": {
        const result = await completeChore(action, scope, today);
        res.json({
          heard,
          action: result.ok
            ? { ...action, done: true, choreId: result.choreId, choreTitle: result.choreTitle, status: result.status }
            : { ...action, done: false },
          reply: result.reply,
        });
        return;
      }
      case "music.control":
      case "music.volume":
      case "music.playlist":
      case "music.status": {
        const result = await runVoiceMusic(action, scope);
        res.json({ heard, action: { ...action, done: result.done }, reply: result.reply });
        return;
      }
      case "read":
        res.json({ heard, action, reply: await readOut(action, scope, today, timeZone, nowTime) });
        return;
      case "answer":
        res.json({ heard, action: { type: action.type, general: action.general }, reply: action.reply });
        return;
      case "refused":
      case "not_understood":
        res.json({ heard, action: { type: action.type }, reply: action.reply });
        return;
    }
  } catch (err) {
    req.log.error({ err }, "Failed to run wall screen voice command");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
