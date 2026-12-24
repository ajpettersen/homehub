import { ACTIVITY_GUESSED_BY_VOICE, HOMIE, WALL_SCREEN, recordActivity } from "../lib/householdActivity";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { MEAL_TYPE_ORDER, mealTypeRank } from "../lib/mealPlanSlots";
import { cleanPlaceName } from "../lib/musicPlaces";
import { db, choresTable, familyMembersTable, groceryRequestsTable, kioskDeparturesTable, kioskRemindersTable, mealPlansTable } from "@workspace/db";
import { and, desc, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { AUDIO_MIME, AUDIO_UPLOAD_MAX_BYTES, checkVoiceClip } from "../lib/voiceAudio";
import { getKioskScope, requireKioskPairing, type KioskScope } from "../lib/kioskAccess";
import { getKioskWeather } from "../lib/kioskFeeds";
import { localNow, wearAdvice, wearReply } from "../lib/weatherWear";
import { getWallScreenCalendar } from "../lib/calendarSortingService";
import { getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { getWeatherAlerts, weatherAlertsReply } from "../lib/weatherAlerts";
import { getVoiceSettings } from "../lib/kioskVoiceSettings";
import { getColoringSettings } from "../lib/coloringPages";
import { holdLookup, takeLookup, type CommandBody } from "../lib/voiceLookupWait";
import { LOOKUP_FILLER, cleanWebQuestion, runWebLookup, WEB_LOOKUP_TIMEOUT_MS, type WebLookupClient } from "../lib/voiceWebLookup";
import { readHouseholdTopic } from "../lib/voiceHouseholdData";
import { formatSchoolAhead } from "../lib/voiceHouseholdReads";
import { isOwnLine } from "../lib/voiceOwnLines";
import { noteIssuedLine } from "../lib/voiceSpeech";
import { speechAheadFor, warmSpeechLinks } from "./kioskSpeech";
import { getWakeSettings } from "../lib/kioskWakeSettings";
import { duckMusic, restoreMusic, type DuckOps } from "../lib/voiceDuck";
import { getDefaultPlace } from "../lib/voiceDefaultPlace";
import { answerToWhosAsking, expectsReply, nameAnswer } from "../lib/voiceConversation";
import { LEARNED_AI_EXAMPLES, aiMeaningKind, aiTurnKind, learnPair, matchedTurnKind, mayUseLearned, pairToLearn, type MeaningKind, type MissedTurn } from "../lib/voiceLearned";
import { findLearned, learnedExamples, noteLearnedUse, onLearnedChange, saveLearned, type FoundLearned } from "../lib/voiceLearnedStore";
import { SpeakerGuess, groceryAskerByVoice, reminderPersonByVoice, speakerLogKind, whoIsTalking } from "../lib/voiceSpeakerGuess";
import { markGroceryAsker, markReminderWho, onAskerMarkError } from "../lib/voiceAskerMarks";
import {
  GROCERY_WHO_UNKNOWN_REPLY,
  claimGroceryWho,
  dropUnclaimedGroceryWho,
  forgetGroceryWho,
  groceryWhoReply,
  holdGroceryWho,
  pendingGroceryWho,
  takeGroceryWho,
  type PendingGroceryWho,
} from "../lib/voiceGroceryWho";
import { cleanLastPlace, pickFallbackPlace, spokenPlace } from "../lib/musicPlaces";
import { noteVoiceNames, transcriptionPrompt, voiceNamesOf } from "../lib/voiceVocabulary";
import { AI_UNAVAILABLE_REPLY, MAX_SCREEN_TIMERS, VOICE_AI_TIMEOUT_MS, VOICE_AI_TOOLS, isFlagged, restAfter, runVoiceAi, systemPrompt, WEB_FAILED_REPLY, type AiMusic, type ScreenTimer, type VoiceAiClient, type VoiceAiContext, type VoiceAiResult, type VoiceTurn } from "../lib/voiceAi";
import { VOICE_CLAUDE_MAX_TOKENS, anthropicClient, chooseBrain, claudeBrain, claudeStreamFrom, claudeThinkingFrom, type VoiceBrain } from "../lib/voiceBrain";
import { FIXED_VOICE } from "../lib/wallScreenFixed";
import { getTickerSettings } from "../lib/kioskTickerSettings";
import type { SportsTeam } from "../lib/voiceGames";
import { logger } from "../lib/logger";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { MAX_REMINDERS, REMINDER_TITLE_MAX, nextRotationDate, parseReminderInput, reminderIsOn } from "../lib/reminders";
import { loadReminderRotations } from "../lib/reminderRotations";
import { rotationDaysOn } from "../lib/schoolRotation";
import { departureTimeWithSchool, followsSchool } from "../lib/departures";
import { loadSchoolCalendar } from "../lib/schoolCalendars";
import { schoolDayOn, schoolDayRanges, schoolDayReply, type SchoolDay } from "../lib/schoolCalendar";
import { homeTodayNames, homeTodaySchoolDay } from "../lib/kidHomeToday";
import { withHomeToday } from "../lib/kidHomeTodayRules";
import { loadSeriesSettings } from "../lib/calendarSeriesSettings";
import {
  MAX_TIMER_SECONDS,
  VOICE_TEXT_MAX,
  calendarReply,
  choresReply,
  matchChore,
  mealsReply,
  timeReply,
  describeDuration,
  dateReply,
  GROCERY_WHO_REPLY,
  NOT_A_NAME_ANSWER,
  NOT_UNDERSTOOD_REPLY,
  SPEAKER_SURE_MEMORY,
  SPEAKER_UNSURE_REPLY,
  speakerCantReply,
  speakerHelloReply,
  speakerSureReply,
  notUnderstoodReply,
  groceryAskReply,
  pickAsker,
  stripWakeName,
  normalizeTranscript,
  parseVoiceCommand,
  reminderReply,
  reminderSavedAskWho,
  rotationNotThisWeekReply,
  rotationUnknownReply,
  REMINDER_DAYS_AHEAD,
  REMINDER_TIME_REPLY,
  REMINDER_WHO_QUESTION,
  type ReminderWho,
  remindersReply,
  departuresReply,
  timerReply,
  answerToWhichTimer,
  needsWhichTimer,
  whichTimerReply,
  type ContextTimer,
  todayReply,
  pointsReply,
  weatherReply,
  type SpokenEvent,
  type VoiceAction,
  planMusic,
  musicBlockedBy,
  searchPlayReply,
  cleanVersionReply,
  NO_CLEAN_VERSION_REPLY,
  speakTime,
  voiceNeedsAi,
  weatherWords,
} from "../lib/voiceCommands";
import { AI_LIMITS, COMMAND_LIMITS, TRANSCRIBE_LIMITS, VOICE_GROCERY_LIMITS, VOICE_REMINDER_LIMITS, WEB_LOOKUP_LIMITS, takeVoiceSlot, voiceSlotFree } from "../lib/voiceLimits";
import { checkVoiceReminderTitle } from "../lib/voiceReminderCheck";
import {
  TIME_UNCLEAR_REPLY,
  WHO_FAMILY_REPLY,
  WHO_UNCLEAR_REPLY,
  answerToReminderTime,
  claimReminderWho,
  dropUnclaimedReminderWho,
  firstName,
  guessMayFill,
  holdReminderWho,
  pendingReminderWho,
  namesOf,
  parseWhoAnswer,
  resolveReminderPeople,
  takeReminderWho,
  titleForOne,
  titleWithUnknown,
  type HouseholdPerson,
  type PendingWho,
} from "../lib/voiceReminderWho";

import { cleanScreenText, requestGroceryItem } from "../lib/kidScreenRequests";
import { markChoreComplete } from "./chores";
import { SCREEN_CHORE_LIMIT, choreOnScreenBy, screenChoreOrder } from "../lib/kioskChores";
import { countLiveReminders } from "./reminders";
import { SpotifyError, problemMessage, spotifyConfig } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";
import { getMusicState, runMusicCommand } from "../lib/kioskMusic";
import { controlPlayback, controlProblem, pickPlaybackSource, type PlaybackControl } from "../lib/musicControl";
import { lastSonosPlace } from "../lib/lastSonosPlace";
import { fantasySpokenReply, fantasyVoiceLines, loadKioskFantasy } from "../lib/espnFantasyLeagues";
import { kioskPoints } from "../lib/chorePoints";
import { getAllowExplicit } from "../lib/kioskMusicSettings";
import { findMusic, type CleanVersion } from "../lib/musicSearch";
import { SonosError, sonosConfig, sonosProblemMessage, type SonosProblem, type SonosRoom as SonosRoomState } from "../lib/sonosClient";
import { sonosTokenStore } from "../lib/sonosConnection";
import { getSonosState, relayRoomsAsState, runSonosCommand, type SonosGroupState as SonosGroupStateT } from "../lib/kioskSonos";
import { relayRooms } from "../lib/sonosRelay";
import { missingRoomReply, rememberedSonosRooms } from "../lib/voiceSonosRooms";
import { mightBeAboutRooms, runRoomAction, type RoomVoiceAction } from "../lib/voiceSonos";
import { cameraReply, mightBeAboutCameras, type VoiceCamera } from "../lib/voiceCameras";
import { lastCameraShown } from "../lib/voiceCameraMemory";
import { cameraLabel, wallScreenCameras } from "../lib/ringCameras";
import { errorCode, personalSpeakerReply, placeForVoice, playsInHouse, playsInRooms, runMusicInRooms, voiceMusicProblem, type Outcome, type VoiceMusicAction } from "../lib/voicePlaces";
import type { PlaceRoom } from "../lib/musicPlaces";
import { tabletHeatReply } from "../lib/tabletHeat";
import { kioskThermostats } from "../lib/thermostatAlerts";
import { householdZones } from "../lib/parentAlerts";
import { readVacuumsWithin, runVacuumCommand, takeWallVacuumCommand, vacuumVoiceInfo } from "../lib/vacuums";
import { VACUUM_LIMIT_REPLY, VACUUM_NIGHT_REPLY, VACUUM_STATUS_MEMORY, VACUUM_UNAVAILABLE_REPLY, mightBeAboutVacuum, vacuumCommandReply, vacuumNeedsEarlierTalk, vacuumNight, vacuumNightZone, vacuumReplyForMemory, vacuumStatusReply } from "../lib/voiceVacuum";
import { thermostatSpokenReply } from "../lib/voiceThermostats";
import { getTabletHeat } from "../lib/tabletHeatStore";

// Voice control for the wall screen. Like the rest of /api/kiosk/* this has no
// sign-in, so it can only do what lib/voiceCommands.ts allows: timers (run by
// the screen), one-off reminders up to a week ahead, checking off a chore,
// and reading out today's information. It never touches routes/ai.ts.
//
// The screen sends a clip to /transcribe, shows what it heard, then sends the
// text to /command, so nothing happens before the person can see the words.

const router = Router();
// How an asker was known (lib/voiceAskerMarks.ts): a failed mark logs its error's name and code only.
onAskerMarkError((what, info) => logger.warn(info, what));

const TRANSCRIBE_TIMEOUT_MS = 15_000;
// gpt-4o-mini-transcribe shuts down 2027-02-26; gpt-transcribe is OpenAI's
// replacement for finished clips ($0.0045 a minute against $0.003). Measured
// 2026-12-14 on 12 short asks: median 600 ms (383–1,065), all 12 right, against
// 578 ms (265–3,912) for the old model. Live transcription (gpt-live-transcribe
// over Realtime, $0.017 a minute) takes about as long after a commit (0.45–0.75 s,
// 2026-12-17), but it has heard the words while they were said, so nothing is
// left to upload at the end: see routes/kioskLiveTranscribe.ts.
const TRANSCRIBE_MODEL = "gpt-transcribe";

function limitReached(res: Response) {
  res.status(429).json({ error: "The wall screen is listening too often. Try again in a minute." });
}

// Reads the clip only after pairing and the rate limit have passed, and turns
// an oversized body into a JSON error instead of Express's HTML page.
const readAudio = express.raw({ type: () => true, limit: AUDIO_UPLOAD_MAX_BYTES });
function readAudioBody(req: Request, res: Response, next: NextFunction) {
  readAudio(req, res, err => {
    if (!err) return next();
    // The screen gave up while still sending (an early try it no longer needs): not a bad recording.
    if (req.destroyed || res.destroyed) return;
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

/** Family first names are read at most every 10 minutes; the rest comes from the Music tab's polling. */
const FAMILY_NAMES_FRESH_MS = 10 * 60_000;
const familyNamesAt = new Map<number, number>();

export async function transcriptionPromptFor(householdId: number): Promise<string> {
  if (Date.now() - (familyNamesAt.get(householdId) ?? 0) > FAMILY_NAMES_FRESH_MS) {
    familyNamesAt.set(householdId, Date.now());
    try {
      const rows = await db.select({ name: familyMembersTable.name }).from(familyMembersTable)
        .where(eq(familyMembersTable.householdId, householdId)).limit(20);
      noteVoiceNames(householdId, "people", rows.map(row => row.name.split(" ")[0] ?? ""));
    } catch {
      // Names only help; transcribe without them.
      familyNamesAt.delete(householdId);
    }
  }
  return transcriptionPrompt(householdId);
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
    // The screen gives up on an early try when the person keeps talking: stop OpenAI's work on it
    // too, so it doesn't hold up the clip that replaces it.
    const gaveUp = new AbortController();
    const onClose = () => { if (!res.writableEnded) gaveUp.abort(); };
    res.on("close", onClose);
    const startedAt = Date.now();
    try {
      const result = await openai.audio.transcriptions.create({
        file: new File([new Uint8Array(audio)], `clip.${clip.format}`, { type: AUDIO_MIME[clip.format] }),
        model: TRANSCRIBE_MODEL,
        language: "en",
        // The household's room, speaker, playlist and family names, so they're heard right. Never logged.
        prompt: await transcriptionPromptFor(getKioskScope(res).householdId),
      }, { timeout: TRANSCRIBE_TIMEOUT_MS, maxRetries: 0, signal: gaveUp.signal }); // A retry could be billed twice for one clip.
      // Numbers only (never the words): how big the clip was and how long OpenAI took.
      req.log.info({ bytes: audio.length, format: clip.format, openaiMs: Date.now() - startedAt }, "Wall screen transcription");
      res.json({ text: (result.text ?? "").trim().slice(0, VOICE_TEXT_MAX) });
    } finally {
      res.off("close", onClose);
    }
  } catch (err) {
    if (res.destroyed || res.writableEnded) {
      // The screen hung up (an early try it no longer needs): nothing to answer.
      req.log.info({ errName: (err as Error)?.name }, "Wall screen transcription dropped by the screen");
      return;
    }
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

/** "HH:MM" on the household's stored clock (never the screen's word for it, unless none is stored). */
async function householdClock(householdId: number, screenZone: string): Promise<string> {
  const stored = await householdZones([householdId]).then(zones => zones.get(householdId), () => undefined);
  return localTimeIn(vacuumNightZone(stored, screenZone));
}

function localTimeIn(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(now);
  const hour = parts.find(part => part.type === "hour")?.value ?? "00";
  const minute = parts.find(part => part.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

/** Same chores the screen's Chores tab shows: not done yet, today's first, then ones due later this week (lib/kioskChores.ts). */
async function loadOpenChores(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return [];
  return db.select({
    id: choresTable.id,
    title: choresTable.title,
    assigneeName: familyMembersTable.name,
    status: choresTable.status,
    dueDate: choresTable.dueDate,
  }).from(choresTable)
    .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
    .where(and(
      inArray(choresTable.propertyId, scope.propertyIds),
      isNull(choresTable.completedAt),
      choreOnScreenBy(today),
    ))
    .orderBy(...screenChoreOrder(today))
    .limit(SCREEN_CHORE_LIMIT);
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
      choreOnScreenBy(today),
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
  )).orderBy(MEAL_TYPE_ORDER);
}

/** The school calendar's days from today to a week ahead (lib/schoolCalendars.ts), or null days when none is set up. */
/** Kids a parent marked home from school today (first names; read only), and only on a school day. */
function homeTodayIfSchool(householdId: number, timeZone: string, today: string): Promise<string[]> {
  return homeTodaySchoolDay(householdId, timeZone, today)
    .then(school => school ? homeTodayNames(householdId, today) : [])
    .catch(() => [] as string[]);
}

async function loadSchool(scope: KioskScope, today: string, timeZone: string, daysAhead = 7) {
  return loadSchoolCalendar(scope.householdId, timeZone, today, addMaintenanceDays(today, daysAhead))
    .catch(() => ({ days: null as SchoolDay[] | null, departureRules: {} as Record<string, boolean> }));
}

/**
 * The departures that run on `date` (household-local), and whether the
 * household has any at all. Before migration 0092: none. Ones that follow
 * the school calendar skip days with no school and move on late starts.
 */
async function loadDepartures(scope: KioskScope, date: string, timeZone: string): Promise<{ any: boolean; today: Array<{ name: string; time: string }> }> {
  const [rows, school] = await Promise.all([
    db.select().from(kioskDeparturesTable)
      .where(and(eq(kioskDeparturesTable.householdId, scope.householdId), eq(kioskDeparturesTable.enabled, true)))
      .catch(() => []),
    loadSchool(scope, date, timeZone),
  ]);
  const schoolDay = school.days ? schoolDayOn(school.days, date).day : null;
  return {
    any: rows.length > 0,
    today: rows.flatMap(row => {
      const time = departureTimeWithSchool(row, date, schoolDay, followsSchool(row, school.departureRules));
      return time ? [{ name: row.name, time }] : [];
    }),
  };
}

/**
 * The reminders on `today` (any household-local date). A rotation-day one is
 * on only when that date is a school day whose rotation day it repeats on
 * (lib/schoolRotation.ts); before migration 0141 there are none.
 */
async function loadReminders(scope: KioskScope, today: string, timeZone: string) {
  const rows = await db.select({
    id: kioskRemindersTable.id,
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
  const rotations = await loadReminderRotations(scope.householdId);
  const rotationDay = rows.some(row => rotations.has(row.id))
    ? (await rotationDaysOn(scope.householdId, timeZone, [today])).get(today) ?? null
    : null;
  return rows.filter(row => reminderIsOn({ ...row, rotationDays: rotations.get(row.id) ?? 0 }, today, rotationDay)).map(row => ({
    title: row.title,
    time: row.time,
    personName: row.personName,
    doneToday: row.lastDoneOn === today,
  }));
}

interface DayEvent {
  date: string; title: string; allDay: boolean; start: string | null; end: string | null; calendar: string; work: boolean; people: string[];
  /** With a parent's travel time for the series: when to leave, "HH:MM" (24-hour) and spoken. */
  leaveBy?: { time: string; spoken: string } | null;
}

/**
 * Events from today through `days - 1` days ahead, from the calendars set in
 * Settings (or the older Railway variables), or null when no calendar is set up.
 */
async function loadCalendar(scope: KioskScope, today: string, timeZone: string, days: number): Promise<DayEvent[] | null> {
  const { calendars } = await getKioskFeedConfig(scope.householdId);
  if (calendars.length === 0) return null;
  // The same events the screen shows: with "family events only" on, no work ones.
  const { events } = await getWallScreenCalendar(scope.householdId, calendars, days + 1);
  const dates = Array.from({ length: days }, (_, index) => addMaintenanceDays(today, index));
  const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  const speak = (date: Date) => timeFormat.format(date).replace(":00", "");
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
  return events.flatMap((event): DayEvent[] => {
    if (event.allDay) {
      // All-day ends are exclusive dates.
      return dates
        .filter(day => event.start <= day && (event.end ? event.end > day : event.start === day))
        .map(date => ({ date, title: event.title, allDay: true, start: null, end: null, calendar: event.calendar, work: event.kind === "work", people: event.people.map(person => person.name) }));
    }
    const start = new Date(event.start);
    if (Number.isNaN(start.getTime())) return [];
    const date = dateInMaintenanceTimeZone(timeZone, start);
    if (!dates.includes(date)) return [];
    const end = event.end ? new Date(event.end) : null;
    // "Leave by" only from a travel time a parent set; nothing is guessed.
    const leave = event.travelMinutes ? new Date(start.getTime() - event.travelMinutes * 60_000) : null;
    const leaveBy = leave && dateInMaintenanceTimeZone(timeZone, leave) === date ? { time: clock.format(leave), spoken: speak(leave) } : null;
    return [{ date, title: event.title, allDay: false, start: speak(start), end: end && !Number.isNaN(end.getTime()) ? speak(end) : null, calendar: event.calendar, work: event.kind === "work", people: event.people.map(person => person.name), leaveBy }];
  });
}

async function loadEvents(scope: KioskScope, today: string, timeZone: string): Promise<SpokenEvent[] | null> {
  const events = await loadCalendar(scope, today, timeZone, 1);
  if (events === null) return null;
  return events.map(event => ({ title: event.title, allDay: event.allDay, time: event.start }));
}

/** The weather for the place set in Settings (or the Railway variables), or null. */
async function loadWeather(scope: KioskScope) {
  const { location } = await getKioskFeedConfig(scope.householdId);
  if (!location) return null;
  const [weather, alerts] = await Promise.all([
    getKioskWeather(location.latitude, location.longitude),
    loadAlertsAt(location),
  ]);
  return weather ? { ...weather, place: location.name, alerts } : null;
}

/** National Weather Service alerts (lib/weatherAlerts.ts, cached), never waiting more than 2 s; null = couldn't read. */
function loadAlertsAt(location: { latitude: number; longitude: number }) {
  return Promise.race([
    getWeatherAlerts(location.latitude, location.longitude),
    new Promise<null>(resolve => setTimeout(() => resolve(null), 2_000).unref()),
  ]);
}

/** "Is there a weather warning?": the alerts, or why not. */
async function loadAlertsReply(scope: KioskScope, timeZone: string): Promise<string> {
  const { location } = await getKioskFeedConfig(scope.householdId);
  if (!location) return weatherAlertsReply(null, false);
  return weatherAlertsReply(await loadAlertsAt(location).catch(() => null), true, timeZone);
}

async function readOut(action: Extract<VoiceAction, { type: "read" }>, scope: KioskScope, today: string, timeZone: string, nowTime: string, said = ""): Promise<string> {
  const toSpokenChores = (chores: Awaited<ReturnType<typeof loadOpenChores>>) => chores.map(chore => ({
    title: chore.title,
    assigneeName: chore.assigneeName,
    awaitingApproval: chore.status === "pending",
    dueLater: chore.dueDate && chore.dueDate > today ? spokenDueDay(chore.dueDate, today) : null,
  }));
  switch (action.topic) {
    case "points": {
      const found = await kioskPoints(scope.householdId).catch(() => null);
      return found ? pointsReply(found.kids, action.person ?? null) : "Sorry, I couldn't check stars just now.";
    }
    case "fantasy":
      return fantasySpokenReply(await loadKioskFantasy(scope.householdId).catch(() => null), action.person ?? null);
    case "chores":
      return choresReply(toSpokenChores(await loadOpenChores(scope, today)));
    case "meals": {
      const day = action.day ?? "today";
      return mealsReply(await loadMeals(scope, day === "tomorrow" ? addMaintenanceDays(today, 1) : today), action.mealType, day);
    }
    case "school_day": {
      const day = action.day ?? "today";
      const date = day === "tomorrow" ? addMaintenanceDays(today, 1) : today;
      const [school, home] = await Promise.all([
        loadSchool(scope, today, timeZone),
        day === "today" ? homeTodayIfSchool(scope.householdId, timeZone, today) : [],
      ]);
      // "Yes, there's school today. Holden is home today." (a parent's Home today switch; read only here).
      return withHomeToday(schoolDayReply(school.days, date, day), home);
    }
    case "time":
      return timeReply(nowTime);
    case "date":
      return dateReply(new Date(), timeZone);
    case "reminders":
      return remindersReply(await loadReminders(scope, today, timeZone), nowTime);
    case "departures": {
      const [departures, events, series] = await Promise.all([
        loadDepartures(scope, today, timeZone).catch(() => ({ any: false, today: [] })),
        loadCalendar(scope, today, timeZone, 1).catch(() => null),
        loadSeriesSettings(scope.householdId).catch(() => new Map()),
      ]);
      const leaves = (events ?? []).flatMap(event => event.leaveBy ? [{ title: event.title, leaveBy: event.leaveBy.time }] : []);
      const configured = departures.any || [...series.values()].some(setting => setting.travelMinutes !== null);
      return departuresReply(departures.today, leaves, nowTime, configured);
    }
    case "weather":
      return weatherReply(await loadWeather(scope).catch(() => null));
    case "wear":
      return wearReply(await loadWeather(scope).catch(() => null), action.day);
    case "weather_alerts":
      return loadAlertsReply(scope, timeZone).catch(() => weatherAlertsReply(null, true));
    case "thermostats":
      return thermostatSpokenReply(await kioskThermostats(scope.householdId).catch(() => null), action.place ?? null);
    case "tablet_heat": {
      const heat = await getTabletHeat(scope.householdId).catch(() => null);
      return heat ? tabletHeatReply(heat.reading, heat.warnF, Date.now(), heat.alert !== null) : "Sorry, I couldn't check the tablet's temperature just now.";
    }
    case "calendar": {
      const day = action.day ?? "today";
      const events = await loadEvents(scope, day === "tomorrow" ? addMaintenanceDays(today, 1) : today, timeZone).catch(() => undefined);
      if (events === undefined) return "Sorry, I couldn't reach the calendar just now.";
      return events === null ? "The calendar isn't set up on this screen yet." : calendarReply(events, day);
    }
    case "today": {
      // One slow or broken feed shouldn't stop the rest from being read out.
      const [weather, events, chores, meals, reminders] = await Promise.all([
        loadWeather(scope).catch(() => null),
        loadEvents(scope, today, timeZone).catch(() => null),
        loadOpenChores(scope, today).catch(() => []),
        loadMeals(scope, today).catch(() => []),
        loadReminders(scope, today, timeZone).catch(() => []),
      ]);
      return todayReply({ weather, events, chores: toSpokenChores(chores), meals, reminders, nowTime });
    }
  }
}

/** The household's parents and children (never pets), for "remind Holden…". */
async function reminderPeople(householdId: number): Promise<HouseholdPerson[]> {
  return db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role })
    .from(familyMembersTable).where(and(
      eq(familyMembersTable.householdId, householdId),
      inArray(familyMembersTable.role, ["parent", "child"]),
    )).orderBy(familyMembersTable.id).limit(40);
}

/**
 * "Remind me I have Wings on Day 3 at 7:30": how many days from today the next
 * Day 3 is (lib/schoolRotation.ts: school days only, the school calendar's
 * "Day N" or the count from a parent's "today is Day N"), within the week
 * voice reminders reach; today only while its time is still ahead. Nothing is
 * saved when it isn't known: voice never guesses a date or makes a repeat.
 */
async function rotationReminderDay(rotationDay: number, time: string, scope: KioskScope, today: string, timeZone: string, nowTime: string): Promise<{ ok: true; day: number } | { ok: false; reply: string }> {
  const dates = Array.from({ length: REMINDER_DAYS_AHEAD + 1 }, (_, index) => addMaintenanceDays(today, index));
  const found = await rotationDaysOn(scope.householdId, timeZone, dates).catch(() => null);
  const next = nextRotationDate(rotationDay, dates.map(date => found?.get(date) ?? null), time, nowTime);
  if (next.kind === "found") return { ok: true, day: next.daysAhead };
  return { ok: false, reply: next.kind === "unknown" ? rotationUnknownReply(rotationDay) : rotationNotThisWeekReply(rotationDay) };
}

/**
 * A one-off reminder by voice, for whoever was named (lib/voiceReminderWho.ts):
 * one row per person, in their colour on the screen; nobody named (or "me")
 * saves one for everyone and asks "Who's the reminder for?". Moderated once,
 * fails closed; each row takes one of voice's 10 a day and counts toward
 * the 100 cap.
 */
async function addReminder(action: Extract<VoiceAction, { type: "reminder.add" }>, scope: KioskScope, today: string, fromAi: boolean, voiceGuess: SpeakerGuess | null) {
  // One-off, today up to a week ahead; anything else never reaches the database.
  if (!Number.isInteger(action.day) || action.day < 0 || action.day > REMINDER_DAYS_AHEAD) {
    return { ok: false as const, reply: "From the wall screen I can set one-off reminders for the next week." };
  }
  const onDate = addMaintenanceDays(today, action.day);
  const household = await reminderPeople(scope.householdId);
  let people = resolveReminderPeople(action.who, household);
  // "Remind me…" or no name, after the wake name in a taught voice the tablet
  // was sure of: that person, without asking (lib/voiceSpeakerGuess.ts; a
  // label only). Never for "us"/"we", which is more than the one talking, and
  // never when a name was said that isn't the family's ("remind Grandma…"):
  // that keeps saving for everyone and asking.
  const guessed = guessMayFill(action.who, people) ? await reminderPersonByVoice(voiceGuess, scope.householdId, household) : null;
  if (guessed) people = { ...people, members: [guessed, ...people.members.filter(member => member.id !== guessed.id)], family: false, ask: false };
  // "Remind me to take my pills", known to be Holden's: "Holden, take your pills".
  const guessedSelf = guessed !== null && action.who?.self === true && people.members.length === 1;
  const title = titleWithUnknown(action.title, people.unknown);
  // Same checks as a reminder added in Settings, always one-off.
  const parsed = parseReminderInput({ title, time: action.time, onDate, days: 0, familyMemberId: null }, null);
  if (!parsed.ok) return { ok: false as const, reply: `Sorry, I couldn't add that reminder. ${parsed.error}` };
  // The title goes on the screen for everyone: moderated like a kid's typed one
  // (the AI's own titles already were), and the day's allowance is used only
  // once moderation has answered. Nothing is saved otherwise.
  const checked = await checkVoiceReminderTitle(parsed.value.title, scope.householdId, texts => isFlagged(voiceAiClient, texts), {
    alreadyModerated: fromAi && people.unknown.length === 0,
    // parseReminderInput already capped the length; this is cleanScreenText's links/markup/emoji check.
    isPlain: candidate => cleanScreenText(candidate, candidate.length + 1) !== null,
  });
  if (!checked.ok) return { ok: false as const, reply: checked.reply };
  // One row each; the first took its allowance in the check above.
  const rows: Array<{ member: HouseholdPerson | null }> = [
    ...people.members.map(member => ({ member })),
    ...(people.family ? [{ member: null }] : []),
  ];
  const existing = await countLiveReminders(scope.householdId, today);
  if (existing + 1 > MAX_REMINDERS) {
    return { ok: false as const, reply: `There are already ${MAX_REMINDERS} reminders. Remove some in the HomeHub app first.` };
  }
  let room = Math.min(rows.length, MAX_REMINDERS - existing);
  for (let index = 1; index < room; index++) {
    if (!takeVoiceSlot(VOICE_REMINDER_LIMITS, scope.householdId)) { room = index; break; }
  }
  const saving = rows.slice(0, room);
  const created = await db.insert(kioskRemindersTable)
    .values(saving.map(row => ({
      ...parsed.value,
      // "Holden, take your library book": said to that one person.
      title: row.member ? titleForOne(parsed.value.title, guessedSelf).slice(0, REMINDER_TITLE_MAX) : parsed.value.title,
      familyMemberId: row.member?.id ?? null,
      householdId: scope.householdId,
      source: "voice",
    })))
    .returning({ id: kioskRemindersTable.id, familyMemberId: kioskRemindersTable.familyMemberId });
  // Home → Activity: the reminder's title, never what was said.
  await recordActivity({ householdId: scope.householdId, kind: "reminder.voice", actor: WALL_SCREEN, target: parsed.value.title, detail: onDate });
  // How each person was known, for Calendar → Reminders ("by voice"): a label only.
  const guessedIds = created.filter(row => guessed !== null && row.familyMemberId === guessed.id).map(row => row.id);
  const saidIds = created.filter(row => row.familyMemberId !== null && !guessedIds.includes(row.id)).map(row => row.id);
  await markReminderWho(scope.householdId, guessedIds, "voice");
  await markReminderWho(scope.householdId, saidIds, "said");
  const names = namesOf(saving.flatMap(row => (row.member ? [row.member] : [])));
  const left = rows.length - saving.length;
  const short = left > 0 ? ` That's all the reminders I can add right now, so ${left === 1 ? "one wasn't" : `${left} weren't`} saved.` : "";
  const familyRow = created.find(row => row.familyMemberId === null);
  if (people.ask && familyRow) {
    // Saved for everyone now; "Who's the reminder for?" moves it (answerToReminderWho).
    holdReminderWho(scope.householdId, {
      reminderId: familyRow.id, title: parsed.value.title, day: action.day, time: parsed.value.time, onDate,
      toDo: action.toDo === true, self: action.who?.self === true, heard: "",
    });
    const reply = names.length > 0
      ? `${reminderReply(parsed.value.title, action.day, parsed.value.time, onDate, names, action.toDo === true, action.rotationDay)}${short} Who else is it for?`
      : `${reminderSavedAskWho(parsed.value.title, action.day, parsed.value.time, onDate, action.rotationDay)}${short}`;
    return { ok: true as const, id: String(created[0].id), onDate, asks: true, reply };
  }
  const said = guessedSelf ? titleForOne(parsed.value.title, true) : parsed.value.title;
  const reply = `${reminderReply(said, action.day, parsed.value.time, onDate, names.length > 0 ? names : null, action.toDo === true, action.rotationDay)}${short}`;
  // A guessed name is said to the room, but the AI and the follow-up memory get "you" instead.
  const guessedSaved = guessed !== null && guessedIds.length > 0;
  const others = namesOf(saving.flatMap(row => (row.member && row.member.id !== guessed?.id ? [row.member] : [])));
  const noName = guessedSaved
    ? `${reminderReply(said, action.day, parsed.value.time, onDate, ["you", ...others], action.toDo === true, action.rotationDay)}${short}`
    : undefined;
  return { ok: true as const, id: String(created[0].id), onDate, asks: false, reply, ...(noName ? { noName } : {}) };
}

/**
 * "Who's the reminder for?" answered ("Holden", "me, AJ", "the kids",
 * "everyone"): the reminder saved for everyone moves to that person (more
 * people get their own copy). Anyone not in the family, or "me" alone,
 * leaves it for everyone, and says so. Only pronouns in the words change,
 * so nothing new needs moderating.
 */
async function answerReminderWho(pendingWho: PendingWho, who: ReminderWho, scope: KioskScope, today: string) {
  const people = resolveReminderPeople(who, await reminderPeople(scope.householdId));
  if (people.members.length === 0) {
    return { ok: true as const, reply: who.family ? WHO_FAMILY_REPLY : WHO_UNCLEAR_REPLY };
  }
  const [first, ...others] = people.members;
  // Only the row this screen just saved, still for everyone and from voice.
  const moved = await db.update(kioskRemindersTable)
    .set({ familyMemberId: first.id, title: titleForOne(pendingWho.title, pendingWho.self).slice(0, REMINDER_TITLE_MAX) })
    .where(and(
      eq(kioskRemindersTable.id, pendingWho.reminderId),
      eq(kioskRemindersTable.householdId, scope.householdId),
      eq(kioskRemindersTable.source, "voice"),
      isNull(kioskRemindersTable.familyMemberId),
    ))
    .returning({ id: kioskRemindersTable.id });
  if (moved.length === 0) return { ok: false as const, reply: "That reminder isn't there any more. Say the whole reminder again." };
  await markReminderWho(scope.householdId, [pendingWho.reminderId], "answer");
  const added: HouseholdPerson[] = [first];
  if (others.length > 0) {
    const existing = await countLiveReminders(scope.householdId, today);
    const extra = others.slice(0, Math.max(0, MAX_REMINDERS - existing)).filter(() => takeVoiceSlot(VOICE_REMINDER_LIMITS, scope.householdId));
    if (extra.length > 0) {
      const copies = await db.insert(kioskRemindersTable).values(extra.map(member => ({
        householdId: scope.householdId, title: titleForOne(pendingWho.title, false).slice(0, REMINDER_TITLE_MAX), time: pendingWho.time,
        onDate: pendingWho.onDate, days: 0, familyMemberId: member.id, source: "voice",
      }))).returning({ id: kioskRemindersTable.id });
      await markReminderWho(scope.householdId, copies.map(row => row.id), "answer");
      added.push(...extra);
      // Home → Activity, like the first one: the saved words, never what was said.
      await recordActivity({ householdId: scope.householdId, kind: "reminder.voice", actor: WALL_SCREEN, target: titleForOne(pendingWho.title, false).slice(0, REMINDER_TITLE_MAX), detail: pendingWho.onDate });
    }
  }
  // "Remind me to take my vitamins" → "AJ": said back to AJ as "your vitamins".
  const said = pendingWho.self && others.length === 0 ? titleForOne(pendingWho.title, true) : pendingWho.title;
  return { ok: true as const, reply: reminderReply(said, pendingWho.day, pendingWho.time, pendingWho.onDate, namesOf(added), pendingWho.toDo) };
}

/**
 * "Add Takis to the grocery list for Holden", "remind Mom to add popcorn to
 * the list", or the AI's ask_for_grocery. Nothing joins a list here: it
 * files the same ask a kid types in Kids → Grocery, which a parent approves
 * or declines in the app. The person named must be one of the household's
 * family members; the words go through the same plain-text check and
 * moderation (failing closed) and the same caps, plus voice's own daily one.
 */
async function askForGrocery(action: Extract<VoiceAction, { type: "grocery.ask" }>, scope: KioskScope, voiceGuess: SpeakerGuess | null) {
  // A name said must be a family member's, or it asks again. No name said:
  // whose taught voice said the wake name, when the tablet was sure
  // (lib/voiceSpeakerGuess.ts; a label only). Otherwise filed as from "Wall
  // screen" (AJ's ask, 2026-12-15) and then "Who's asking?", whose answer
  // moves it (answerGroceryWho). Always an ask a parent approves.
  const members = await reminderPeople(scope.householdId);
  let asker: HouseholdPerson | null = null;
  let source: "said" | "voice" | null = null;
  if (action.person) {
    asker = pickAsker(members, action.person);
    if (!asker) return { ok: false as const, reply: GROCERY_WHO_REPLY };
    source = "said";
  }
  if (!takeVoiceSlot(VOICE_GROCERY_LIMITS, scope.householdId)) {
    return { ok: false as const, reply: "That's enough grocery asks by voice for today. A parent can add things in the HomeHub app." };
  }
  if (!asker) {
    asker = await groceryAskerByVoice(voiceGuess, scope.householdId, members);
    if (asker) source = "voice";
  }
  const item = action.item.charAt(0).toUpperCase() + action.item.slice(1);
  let result: Awaited<ReturnType<typeof requestGroceryItem>>;
  try {
    // How the asker was known is saved with the ask (Kitchen and the parents' push show a guess as "(by voice)").
    result = await requestGroceryItem({ householdId: scope.householdId, memberId: asker?.id ?? null, text: item, anyMember: true, askerSource: source ?? undefined });
  } catch (err) {
    // Before migration 0116 an ask needs a family member: ask who, as before.
    const e = err as { code?: string; cause?: { code?: string } } | null;
    if (!asker && (e?.code ?? e?.cause?.code) === "23502") return { ok: false as const, reply: GROCERY_WHO_REPLY };
    throw err;
  }
  if (!result.ok) {
    const reply = result.status === 422 ? "That one can't go on the list. Try different words."
      : result.status === 429 || result.status === 409 || result.status === 503 ? result.error
      : "Sorry, I couldn't pass that on. Try it on the Kids tab, under Grocery.";
    return { ok: false as const, reply };
  }
  // Home → Activity, the same entry a typed ask makes; a guessed asker is marked as a guess there too.
  await recordActivity({
    householdId: scope.householdId, kind: "request.grocery", actor: asker ? { memberId: asker.id, label: null } : WALL_SCREEN, target: result.text,
    ...(source === "voice" ? { detail: ACTIVITY_GUESSED_BY_VOICE, groupKey: "asks-voice" } : { groupKey: "asks" }),
  });
  if (!asker) {
    // Filed already; the answer to "Who's asking?" moves it, and silence leaves it from the wall screen.
    holdGroceryWho(scope.householdId, result.id);
    return { ok: true as const, id: String(result.id), asks: true, reply: `${groceryAskReply(result.text, null)} ${GROCERY_WHO_REPLY}` };
  }
  const reply = groceryAskReply(result.text, firstName(asker.name));
  // A guessed name is said to the room, but never handed to the AI or kept for follow-ups.
  return { ok: true as const, id: String(result.id), asks: false, reply, ...(source === "voice" ? { noName: groceryAskReply(result.text, null) } : {}) };
}

/**
 * "Who's asking?" answered after a grocery ask filed from "Wall screen":
 * a family member's first name moves that ask to them (only that row, still
 * waiting, still from the wall screen); any other name leaves it, and says so.
 */
async function answerGroceryWho(waiting: PendingGroceryWho, asker: HouseholdPerson | null, scope: KioskScope) {
  if (!asker) return { ok: false as const, reply: GROCERY_WHO_UNKNOWN_REPLY };
  const moved = await db.update(groceryRequestsTable)
    .set({ memberId: asker.id })
    .where(and(
      eq(groceryRequestsTable.id, waiting.requestId),
      eq(groceryRequestsTable.householdId, scope.householdId),
      eq(groceryRequestsTable.status, "pending"),
      isNull(groceryRequestsTable.memberId),
    ))
    .returning({ id: groceryRequestsTable.id });
  if (moved.length === 0) return { ok: false as const, reply: "A parent already has that one. It's from the wall screen." };
  await markGroceryAsker(scope.householdId, waiting.requestId, "answer");
  return { ok: true as const, reply: groceryWhoReply(firstName(asker.name)) };
}

/**
 * "Who am I?", "do you know who's talking?": whose taught voice said the wake
 * name, read out. Nothing is saved or changed (lib/voiceSpeakerGuess.ts).
 */
async function answerWhoIsTalking(scope: KioskScope, voiceGuess: SpeakerGuess | null) {
  const family = await reminderPeople(scope.householdId);
  const answer = await whoIsTalking(voiceGuess, scope.householdId, family);
  if (answer.kind === "sure") return { ok: true as const, known: true, asks: false, reply: speakerSureReply(firstName(answer.member.name)) };
  if (answer.kind === "unsure") return { ok: true as const, known: false, asks: true, reply: SPEAKER_UNSURE_REPLY };
  const wakeName = await getWakeSettings(scope.householdId).then(settings => (settings.enabled ? settings.wakeName : null)).catch(() => null);
  return { ok: true as const, known: false, asks: false, reply: speakerCantReply(wakeName) };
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
  const result = await markChoreComplete(chore.id, scope, chore.assigneeName ?? "Wall screen", null, "assignee", today);
  if (result.kind === "missing") return { ok: false as const, reply: `${chore.title} is already done.` };
  if (result.kind === "conflict") {
    // A home job any kid can do needs their name: that's a tap on the wall screen (lib/maintenanceKidJobs.ts).
    if ("code" in result && result.code === "pickKid") {
      return { ok: false as const, reply: `Tap Done on ${chore.title} on the wall screen and pick who did it.` };
    }
    return {
      ok: false as const,
      reply: result.error === "That chore is already done"
        ? `${chore.title} is already checked off.`
        : `${chore.title} is already waiting for a parent to approve it.`,
    };
  }
  const earned = result.pointsEarned > 0 && chore.assigneeName
    ? ` That's ${result.pointsEarned} ${result.pointsEarned === 1 ? "point" : "points"} for ${chore.assigneeName.split(" ")[0]}.`
    : "";
  return {
    ok: true as const,
    choreId: String(chore.id),
    choreTitle: chore.title,
    status: result.status,
    reply: result.status === "pending"
      ? `Nice work! ${chore.title} is checked off and waiting for a parent to approve it.`
      : `Nice work! ${chore.title} is checked off.${earned}`,
  };
}

/**
 * Music by voice: the same playback-only commands as the Music tab, through
 * lib/kioskMusic.ts (its playlist check and command limit still apply). A
 * name that isn't one of the household's playlists becomes a Spotify search
 * (lib/musicSearch.ts: same search limit, same explicit setting). A named
 * place is looked up once among the Sonos rooms and Spotify speakers
 * (lib/voicePlaces.ts); Sonos rooms get Spotify on them first.
 */
async function runVoiceMusic(action: VoiceMusicAction, scope: KioskScope, heard: string, lastPlace: string | null = null): Promise<Outcome> {
  const started = Date.now();
  const trace: MusicTrace = { place: action.type !== "music.status" && action.speaker ? "named" : "none" };
  const result = await runVoiceMusicSteps(action, scope, heard, lastPlace, trace).catch((error: unknown): Outcome => ({
    done: false, reply: voiceMusicProblem(error instanceof SpotifyError ? error.problem : "unavailable"), why: errorCode(error),
  }));
  // One line per music request: what kind, where it was aimed, how it ended. Codes only: no titles,
  // no names, nothing that was said.
  logger.info({
    event: "music_request", source: "voice", action: action.type === "music.control" ? `control:${action.command}` : action.type,
    place: trace.place, route: trace.route ?? null, outcome: result.done ? "ok" : "failed", why: result.why ?? (result.done ? "ok" : "reply"),
    cleanVersion: result.cleanVersion ?? "n/a", ms: Date.now() - started,
  }, "Music request");
  return result;
}

/** Where a voice music request went, for its log line. */
interface MusicTrace { place: "named" | "none" | "fallback" | "active"; route?: "rooms" | "spotify" }

async function runVoiceMusicSteps(action: VoiceMusicAction, scope: KioskScope, heard: string, lastPlace: string | null, trace: MusicTrace): Promise<Outcome> {
  const config = spotifyConfig();
  const spotify = config ? { config, store: spotifyTokenStore } : null;
  let state = config ? await getMusicState(scope.householdId, config, spotifyTokenStore) : null;
  // A slow or busy Spotify is read once more (a free read, never a paid call).
  if (config && state?.error && !musicBlockedBy(state.error.problem)) state = await getMusicState(scope.householdId, config, spotifyTokenStore);
  // Couldn't see what's playing, but playing may well still work: try it and let Spotify say.
  const unknownPlayer = !!state?.error && !musicBlockedBy(state.error.problem);

  if (action.type !== "music.status" && action.speaker) {
    const found = await loadSonosForPlace(scope);
    const sonos = found.sonos;
    const place = placeForVoice(action.speaker, heard, found.rooms, state && !state.error ? state.speakers : [],
      spoken => missingRoomReply(spoken, rememberedSonosRooms(scope.householdId), found.rooms.length === 0 && found.down ? sonosDownReply(found.down) : null));
    // A place that might be a Spotify speaker we couldn't list: say the real problem.
    if (place.kind === "reply" && unknownPlayer && state?.error) return { done: false, reply: voiceMusicProblem(state.error.problem), why: errorCode(state.error) };
    if (place.kind === "reply") return { done: false, reply: place.reply, why: "place_not_found" };
    // Sonos out for a moment: the wall screen app's relay can still start music on rooms it reaches.
    // Anything that needs Sonos itself says why it can't, rather than sending calls that will fail.
    if (place.kind === "rooms" && !sonos && found.down && playsInRooms(action)) {
      const relay = relayRooms(scope.householdId);
      const starts = action.type === "music.playlist" || (action.type === "music.control" && action.command === "play");
      if (!starts || !place.rooms.every(room => relay.some(item => item.uuid === room.id)) || !sonosConfig()) {
        return { done: false, reply: sonosDownReply(found.down), why: `sonos:${found.down}` };
      }
      trace.route = "rooms";
      return runMusicInRooms(action, place.rooms, found.groups, {
        householdId: scope.householdId,
        spotify,
        sonos: { config: sonosConfig()!, store: sonosTokenStore },
        allowExplicit: () => getAllowExplicit(scope.householdId),
      });
    }
    if (place.kind === "rooms" && sonos && playsInRooms(action)) {
      trace.route = "rooms";
      return runMusicInRooms(action, place.rooms, sonos.state.groups, {
        householdId: scope.householdId,
        spotify,
        sonos: { config: sonos.config, store: sonosTokenStore },
        allowExplicit: () => getAllowExplicit(scope.householdId),
      });
    }
    // A Spotify speaker by its exact name, or (a place nobody said) as if none was named.
    action = { ...action, speaker: place.kind === "speaker" ? place.name : null };
  }

  // Pause, skip and volume with no place go to what's really playing, decided the
  // same way as the Music tab's buttons (lib/musicControl.ts): a Sonos group
  // playing by itself (started from the Sonos app) is controlled through Sonos.
  if ((action.type === "music.control" || action.type === "music.volume") && !action.speaker) {
    const sonos = await loadSonos(scope);
    if (sonos) {
      const control: PlaybackControl = action.type === "music.volume" ? { kind: "volume", percent: 0 } : { kind: action.command };
      const source = pickPlaybackSource(control, state && !state.error ? state : null, sonos.state, lastSonosPlace(scope.householdId));
      const group = source.via === "sonos" ? sonos.state.groups.find(item => item.id === source.groupId) : undefined;
      const rooms = group ? sonos.state.rooms.filter(room => group.roomIds.includes(room.id)) : [];
      if (rooms.length > 0 && control.kind === "play" && source.via === "sonos") {
        // "Play" / "resume": pick up what that group had (its own music, or Spotify), rather than start something new.
        try {
          await runSonosCommand(scope.householdId, { kind: "play", roomId: source.roomId }, sonos.config, sonosTokenStore);
          return { done: true, reply: `Playing in ${spokenPlace(rooms.map(room => room.name))}.` };
        } catch {
          return { done: false, reply: "The speakers didn't start. Say what to play, like \"play the Beatles\"." };
        }
      }
      if (rooms.length > 0) {
        return runMusicInRooms(action, rooms, sonos.state.groups, {
          householdId: scope.householdId,
          spotify,
          sonos: { config: sonos.config, store: sonosTokenStore },
          allowExplicit: () => getAllowExplicit(scope.householdId),
        });
      }
    }
  }

  // "Play X" with no place and nothing playing on Spotify: the room that's playing, the last one, or the default.
  // A speaker Spotify still calls active but that isn't playing (a phone's old, paused session, often hours
  // old) doesn't count: "play X" at the wall screen means the house. Only with no such place does it go there.
  const startsMusic = action.type === "music.playlist" || (action.type === "music.control" && action.command === "play");
  const housePlace = async () => {
    const sonos = await loadSonos(scope);
    const where = { rooms: sonos?.state.rooms ?? [], groups: sonos?.state.groups ?? [], speakers: state && !state.error ? state.speakers : [], lastPlace };
    // The household's default is read only when nothing closer is known.
    const place = pickFallbackPlace({ ...where, defaultPlace: null }) ?? pickFallbackPlace({ ...where, defaultPlace: await getDefaultPlace(scope.householdId) });
    return { sonos, place };
  };
  const playInHouse = (rooms: PlaceRoom[], sonos: NonNullable<Awaited<ReturnType<typeof loadSonos>>>) => {
    trace.route = "rooms";
    return runMusicInRooms(action as Exclude<VoiceMusicAction, { type: "music.status" }>, rooms, sonos.state.groups, {
      householdId: scope.householdId,
      spotify,
      sonos: { config: sonos.config, store: sonosTokenStore },
      allowExplicit: () => getAllowExplicit(scope.householdId),
    });
  };
  if (action.type !== "music.status" && playsInHouse({ startsMusic, placeNamed: !!action.speaker, spotifyAnswered: !!state && !state.error, spotifyPlaying: !!state?.nowPlaying?.isPlaying })) {
    const { sonos, place } = await housePlace();
    if (place) trace.place = "fallback";
    if (place?.kind === "rooms" && sonos) return playInHouse(place.rooms, sonos);
    if (place?.kind === "speaker") action = { ...action, speaker: place.name };
  }
  // Still no place, and Spotify's only speaker is someone's phone or computer: not there (lib/voicePlaces.ts).
  if (action.type !== "music.status" && state && !state.error) {
    const activeId = state.nowPlaying?.speaker?.id ?? state.speakers.find(item => item.isActive)?.id ?? null;
    const active = activeId ? state.speakers.find(item => item.id === activeId) ?? null : null;
    const personal = personalSpeakerReply({
      action: action.type === "music.playlist" ? "music.playlist" : "other", placeNamed: !!action.speaker,
      housePlaceFound: trace.place === "fallback", speaker: active, playing: !!state.nowPlaying?.isPlaying,
    });
    if (personal) return { done: false, ...personal };
  }
  if (trace.place === "none" && action.type !== "music.status" && !action.speaker) trace.place = "active";
  // Spotify had no active speaker after all (404): once, the house's place instead of a refusal.
  const noSpeakerRetry = async (error: unknown, deviceId: string | null): Promise<Outcome | null> => {
    if (!startsMusic || deviceId || !(error instanceof SpotifyError) || error.problem !== "no_device" || action.type === "music.status") return null;
    const { sonos, place } = await housePlace();
    if (place?.kind === "rooms" && sonos) {
      trace.place = "fallback";
      return playInHouse(place.rooms, sonos);
    }
    return { done: false, reply: "Spotify has no speaker on right now. Say where, like \"play it in the kitchen\". A parent can set a usual speaker in HomeHub's Settings → Voice.", why: "spotify:no_device" };
  };
  trace.route = "spotify";

  if (!config || !state) return { done: false, reply: "Spotify isn't set up for this screen yet.", why: "spotify:not_set_up" };
  if (state.error && !unknownPlayer) return { done: false, reply: voiceMusicProblem(state.error.problem), why: errorCode(state.error) };
  if (state.error && action.type === "music.status") return { done: false, reply: voiceMusicProblem(state.error.problem), why: errorCode(state.error) };
  const plan = planMusic(action, state, { unknownPlayer });
  if (plan.kind === "reply") {
    // "Which speaker?" with no speaker anywhere: the house's place, if there is one, rather than a question.
    if (startsMusic && /^Which speaker\?/.test(plan.reply)) {
      const retried = await noSpeakerRetry(new SpotifyError("no_device", "no speaker"), null);
      // Played in the house, or a real reason it couldn't (better than the question).
      if (retried && retried.why !== "spotify:no_device") return retried;
    }
    return { done: false, reply: plan.reply, why: /^Which speaker/.test(plan.reply) ? "ask_place" : "reply" };
  }
  if (plan.kind === "search") {
    // Whether an explicit song was asked for and its clean version found, for the log line (lib/musicSearch.ts findMusic).
    let cleanVersion: CleanVersion = "n/a";
    const noted = (outcome: Outcome): Outcome => (cleanVersion === "n/a" ? outcome : { ...outcome, cleanVersion });
    try {
      const allowExplicit = await getAllowExplicit(scope.householdId);
      const found = await findMusic(scope.householdId, plan.query, plan.prefer, allowExplicit, config, spotifyTokenStore);
      cleanVersion = found.cleanVersion;
      // The song asked for is explicit: its clean version or nothing, never an unrelated song, karaoke or a cover.
      if (found.cleanVersion === "none") return noted({ done: false, reply: NO_CLEAN_VERSION_REPLY, why: "explicit" });
      if (found.cleanVersion === "failed") return noted({ done: false, reply: voiceMusicProblem(found.error?.problem ?? "unavailable"), why: errorCode(found.error) });
      const { best, results } = found;
      if (!best) {
        return {
          done: false,
          reply: results.hiddenExplicit > 0
            ? `What I found for ${plan.query} is marked explicit, and explicit music is off.`
            : `I couldn't find ${plan.query} on Spotify.`,
          why: results.hiddenExplicit > 0 ? "explicit" : "not_found",
        };
      }
      const shuffle = action.type === "music.playlist" && action.shuffle === true && best.type !== "track";
      // The same play as any search result: runMusicCommand reads the song fresh and refuses it if it's explicit.
      await runMusicCommand(scope.householdId, { kind: "play_item", item: { type: best.type, id: best.id }, deviceId: plan.deviceId, ...(shuffle ? { shuffle } : {}) }, config, spotifyTokenStore, allowExplicit);
      const reply = found.song ? cleanVersionReply(found.song, plan.where) : shuffledReply(searchPlayReply(best, allowExplicit, plan.where), shuffle);
      return noted({ done: true, reply, why: "ok:spotify" });
    } catch (err) {
      const retried = await noSpeakerRetry(err, plan.deviceId);
      if (retried) return noted(retried);
      return noted({ done: false, reply: voiceMusicProblem(err instanceof SpotifyError ? err.problem : "unavailable"), why: errorCode(err) });
    }
  }
  try {
    const allowExplicit = plan.command.kind === "play" ? await getAllowExplicit(scope.householdId) : false;
    const shuffle = action.type === "music.playlist" && action.shuffle === true && plan.command.kind === "play" && !!plan.command.playlistId;
    const command = shuffle && plan.command.kind === "play" ? { ...plan.command, shuffle } : plan.command;
    await runMusicCommand(scope.householdId, command, config, spotifyTokenStore, allowExplicit);
    return { done: true, reply: shuffledReply(plan.reply, shuffle), why: "ok:spotify" };
  } catch (err) {
    const retried = await noSpeakerRetry(err, "deviceId" in plan.command ? plan.command.deviceId ?? null : null);
    if (retried) return retried;
    return { done: false, reply: voiceMusicProblem(err instanceof SpotifyError ? err.problem : "unavailable"), why: errorCode(err) };
  }
}

/** The household's Sonos rooms, when Sonos is connected and answering (cached a few seconds). */
/** "Playing X…" said as "Shuffling X…" for a shuffle play. */
function shuffledReply(reply: string, shuffle: boolean): string {
  return shuffle ? reply.replace(/^Playing\b/, "Shuffling") : reply;
}

/** Why Sonos can't be used by voice right now, in words. */
function sonosDownReply(problem: SonosProblem): string {
  if (problem === "not_connected" || problem === "reconnect") return "Sonos needs a parent to connect it again in HomeHub Settings.";
  return problem === "unavailable" || problem === "rate_limited"
    ? "Sonos isn't answering right now, so I can't play there. Try again in a moment."
    : sonosProblemMessage(problem);
}

async function loadSonos(scope: KioskScope) {
  const config = sonosConfig();
  if (!config) return null;
  const state = await getSonosState(scope.householdId, config, sonosTokenStore).catch(() => null);
  return state && !state.error ? { config, state } : null;
}

/**
 * Sonos for finding a named place. Like loadSonos, but through a short Sonos outage or rate limit it
 * still has the rooms Sonos listed last time (getSonosState keeps them), so a named room is found
 * rather than "can't see" (lib/voiceSonosRooms.ts). `down`: why Sonos itself can't be used right now.
 */
async function loadSonosForPlace(scope: KioskScope): Promise<{
  sonos: Awaited<ReturnType<typeof loadSonos>>;
  rooms: SonosRoomState[];
  groups: SonosGroupStateT[];
  down: SonosProblem | null;
}> {
  const config = sonosConfig();
  if (!config) return { sonos: null, rooms: [], groups: [], down: null };
  const state = await getSonosState(scope.householdId, config, sonosTokenStore).catch(() => null);
  if (!state) return { sonos: null, rooms: relayRoomsAsSonos(scope), groups: [], down: "unavailable" };
  if (!state.error) return { sonos: { config, state }, rooms: state.rooms, groups: state.groups, down: null };
  // Sonos can't be read and remembers no rooms: the rooms the wall screen app's relay found at home can
  // still be named (and played by the relay, below), rather than "Sonos isn't answering".
  return { sonos: null, rooms: state.rooms.length ? state.rooms : relayRoomsAsSonos(scope), groups: state.groups, down: state.error.problem };
}

function relayRoomsAsSonos(scope: KioskScope): SonosRoomState[] {
  return relayRoomsAsState(scope.householdId).rooms;
}

/**
 * What "move it", "add the kitchen" or "everywhere" should do when no Sonos room
 * is playing: "start" music in the rooms (Spotify not playing anywhere either),
 * or leave someone's Spotify alone when it's playing on another device (a phone,
 * the car): that isn't the wall screen's to take. "sonos" regroups what plays.
 * A paused room counts as not playing: regrouping silence used to answer
 * "Playing in the Sport Court." with nothing playing.
 */
async function roomsMusicSource(scope: KioskScope, groups: Array<{ playback: string }>): Promise<{ kind: "sonos" | "start" } | { kind: "elsewhere"; speaker: string }> {
  if (groups.some(group => group.playback === "playing")) return { kind: "sonos" };
  const config = spotifyConfig();
  const state = config ? await getMusicState(scope.householdId, config, spotifyTokenStore).catch(() => null) : null;
  if (state?.nowPlaying?.isPlaying) return { kind: "elsewhere", speaker: state.nowPlaying.speaker?.name ?? "another device" };
  // Spotify not answering: it can't be told whether music plays elsewhere, so regroup as before rather than start.
  if (!state || state.error) return { kind: "sonos" };
  return { kind: "start" };
}

/**
 * Rooms by voice: "play it everywhere", "add the kitchen"… The same commands
 * the Rooms view sends (lib/kioskSonos.ts), with its room check and command limit.
 */
async function runVoiceRooms(action: RoomVoiceAction, scope: KioskScope, loaded?: Awaited<ReturnType<typeof loadSonos>>) {
  const sonos = loaded ?? await loadSonos(scope);
  if (!sonos) return { done: false, reply: "The Sonos speakers aren't available right now." };
  const spotify = spotifyConfig();
  const result = await runRoomAction(scope.householdId, action, sonos.state.rooms, sonos.config, sonosTokenStore, spotify ? { config: spotify, store: spotifyTokenStore } : null);
  return { done: result.ok, reply: result.reply };
}

// ---------------------------------------------------------------------------
// The AI step (lib/voiceAi.ts), for what the pattern matcher couldn't handle.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A later due date as said aloud: "tomorrow", a weekday within the week, else "Friday, December 25". */
function spokenDueDay(date: string, today: string): string {
  if (date === addMaintenanceDays(today, 1)) return "tomorrow";
  const day = new Date(`${date}T00:00:00Z`);
  if (date <= addMaintenanceDays(today, 6)) return WEEKDAYS[day.getUTCDay()];
  return `${WEEKDAYS[day.getUTCDay()]}, ${day.toLocaleString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })}`;
}

function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addMaintenanceDays(today, 1)) return "Tomorrow";
  const day = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[day.getUTCDay()]} ${day.toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

/** "2026-10-07T17:21" (the forecast place's own clock) → "5:21 PM". */
function clockFromLocal(value: string | null): string | null {
  const match = value ? /T(\d{2}):(\d{2})/.exec(value) : null;
  return match ? speakTime(`${match[1]}:${match[2]}`) : null;
}

/** This week's meals (Monday-based, like everywhere else), plus next week's on a Sunday so "tomorrow" has an answer. */
async function loadWeekMeals(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return [];
  const weekStart = mondayOf(today);
  const tomorrowWeek = mondayOf(addMaintenanceDays(today, 1));
  const weeks = tomorrowWeek === weekStart ? [weekStart] : [weekStart, tomorrowWeek];
  const rows = await db.select({ weekStart: mealPlansTable.weekStart, dayOfWeek: mealPlansTable.dayOfWeek, mealType: mealPlansTable.mealType, meal: mealPlansTable.meal })
    .from(mealPlansTable)
    .where(and(inArray(mealPlansTable.propertyId, scope.propertyIds), inArray(mealPlansTable.weekStart, weeks)))
    .limit(120);
  // dayOfWeek is 0 = Sunday, like getUTCDay(); the week runs Monday to Sunday.
  return rows
    .map(({ weekStart: week, ...row }) => ({ ...row, date: addMaintenanceDays(String(week), (row.dayOfWeek + 6) % 7) }))
    .sort((a, b) => a.date.localeCompare(b.date) || mealTypeRank(a.mealType) - mealTypeRank(b.mealType));
}

/** Everyone's names (pets too), and which are pets (never who's asking for groceries). */
async function loadFamily(scope: KioskScope): Promise<{ names: string[]; pets: string[] }> {
  const rows = await db.select({ name: familyMembersTable.name, role: familyMembersTable.role }).from(familyMembersTable)
    .where(eq(familyMembersTable.householdId, scope.householdId)).limit(20);
  return { names: rows.map(row => row.name), pets: rows.filter(row => row.role === "pet").map(row => row.name) };
}

/**
 * The family's names (pets too) for the pattern matcher, kept a minute per
 * household: "remind Dad to pick up Daphne" is a pickup, "…pick up eggs" a
 * grocery ask. Memory only, never logged; undefined if they can't be read.
 */
const FAMILY_FOR_PATTERNS_MS = 60_000;
const familyForPatterns = new Map<number, { at: number; family: { names: string[]; pets: string[] } }>();
async function familyNamesFor(scope: KioskScope): Promise<{ names: string[]; pets: string[] } | undefined> {
  const kept = familyForPatterns.get(scope.householdId);
  if (kept && Date.now() - kept.at < FAMILY_FOR_PATTERNS_MS) return kept.family;
  try {
    const family = await loadFamily(scope);
    familyForPatterns.set(scope.householdId, { at: Date.now(), family });
    return family;
  } catch {
    return undefined;
  }
}

/**
 * The household's Sports news teams (Settings → Wall screen), so "did the Wild
 * win?" is looked up as the team the family follows (lib/voiceGames.ts). Kept
 * a minute per household, like the names; undefined (the default Minnesota
 * teams) if they can't be read.
 */
const sportsTeamsForPatterns = new Map<number, { at: number; teams: SportsTeam[] }>();
async function sportsTeamsFor(scope: KioskScope): Promise<SportsTeam[] | undefined> {
  const kept = sportsTeamsForPatterns.get(scope.householdId);
  if (kept && Date.now() - kept.at < FAMILY_FOR_PATTERNS_MS) return kept.teams;
  try {
    const { settings } = await getTickerSettings(scope.householdId);
    sportsTeamsForPatterns.set(scope.householdId, { at: Date.now(), teams: settings.teams });
    return settings.teams;
  } catch {
    return undefined;
  }
}

/** The screen's timers, as it sent them. Anything malformed is dropped. */
function parseScreenTimers(value: unknown): ScreenTimer[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_SCREEN_TIMERS).flatMap((item): ScreenTimer[] => {
    const id = typeof item?.id === "string" && /^[\w-]{1,64}$/.test(item.id) ? item.id : null;
    // Labels go into replies and the AI's history: same plain-words rule as a checked name.
    const label = typeof item?.label === "string" ? cleanScreenText(item.label.slice(0, 40), 40) ?? "Timer" : null;
    const secondsLeft = Number(item?.secondsLeft);
    // "Pasta 2": set by the screen when a second timer with that name started.
    const number = Number.isInteger(item?.number) && item.number >= 2 && item.number <= 9 ? item.number as number : undefined;
    if (!id || !label || !Number.isFinite(secondsLeft)) return [];
    return [{ id, label, secondsLeft: Math.max(0, Math.min(MAX_TIMER_SECONDS, Math.round(secondsLeft))), ...(number ? { number } : {}) }];
  });
}

/** Everything the screen knows, for the model to connect the dots. Each part fails on its own. */
// What the AI step knows about the household, kept for a short while: it
// takes several lookups (calendar, Spotify, Sonos, ESPN, weather), and the
// screen asks for it to be fetched as soon as someone starts talking
// (POST /kiosk/voice/warm), so it's ready when the words arrive. Only in
// this server's memory, never logged; a parent's change shows within 30 s.
const AI_DATA_MS = 30_000;
const AI_DATA_MAX = 50;
type AiData = Awaited<ReturnType<typeof fetchAiData>>;
const aiData = new Map<string, { at: number; data: Promise<AiData> }>();

function aiDataFor(scope: KioskScope, today: string, timeZone: string): Promise<AiData> {
  const key = `${scope.householdId}|${today}|${timeZone}`;
  const now = Date.now();
  const cached = aiData.get(key);
  if (cached && now - cached.at < AI_DATA_MS) return cached.data;
  const data = fetchAiData(scope, today, timeZone);
  aiData.set(key, { at: now, data });
  // A failed lookup isn't kept.
  data.catch(() => { if (aiData.get(key)?.data === data) aiData.delete(key); });
  // Oldest first; never more than AI_DATA_MAX households' worth.
  for (const oldKey of aiData.keys()) {
    if (aiData.size <= AI_DATA_MAX) break;
    if (oldKey !== key) aiData.delete(oldKey);
  }
  return data;
}

/** Forget the household's cached data (after a voice action changed something). */
function forgetAiData(householdId: number) {
  for (const key of aiData.keys()) if (key.startsWith(`${householdId}|`)) aiData.delete(key);
}
// A wording learned, or one a parent deleted in Settings: the AI step's examples are read again.
onLearnedChange(forgetAiData);

async function fetchAiData(scope: KioskScope, today: string, timeZone: string) {
  const tomorrow = addMaintenanceDays(today, 1);
  const config = spotifyConfig();
  const [family, events, meals, chores, remindersToday, remindersTomorrow, weather, music, voiceSettings, fantasy, sonos, departuresToday, departuresTomorrow, schoolDays, homeToday, learned] = await Promise.all([
    loadFamily(scope).catch(() => ({ names: [] as string[], pets: [] as string[] })),
    loadCalendar(scope, today, timeZone, 7).catch(() => null),
    loadWeekMeals(scope, today).catch(() => []),
    loadOpenChores(scope, today).catch(() => []),
    loadReminders(scope, today, timeZone).catch(() => []),
    loadReminders(scope, tomorrow, timeZone).catch(() => []),
    loadWeather(scope).catch(() => null),
    config ? getMusicState(scope.householdId, config, spotifyTokenStore).catch(() => null) : Promise.resolve(null),
    getVoiceSettings(scope.householdId),
    // Read-only ESPN fantasy scores; an ESPN problem just leaves them out.
    loadKioskFantasy(scope.householdId).then(fantasyVoiceLines).catch(() => []),
    loadSonos(scope),
    loadDepartures(scope, today, timeZone).then(found => found.today).catch(() => []),
    loadDepartures(scope, tomorrow, timeZone).then(found => found.today).catch(() => []),
    // Whether there's school today and tomorrow (the school calendar): dates and kinds only.
    // Two weeks of it, so "is there school next Friday?" has an answer.
    loadSchool(scope, today, timeZone, 14).then(school => school.days
      ? `Today: ${schoolDayReply(school.days, today, "today")} Tomorrow: ${schoolDayReply(school.days, tomorrow, "tomorrow")} ${formatSchoolAhead(schoolDayRanges(school.days.filter(day => day.date > tomorrow)), today)}`
      : null),
    // Kids a parent marked home from school today (first names; read only).
    homeTodayIfSchool(scope.householdId, timeZone, today),
    // What this household's Homie learned on its own (lib/voiceLearned.ts), as quoted examples; none before 0143.
    learnedExamples(scope.householdId, LEARNED_AI_EXAMPLES),
  ]);
  const { generalQuestions, webLookups } = voiceSettings;
  return { family: family.names, pets: family.pets, events, meals, chores, remindersToday, remindersTomorrow, weather, music, generalQuestions, webLookups, fantasy, sonos, departuresToday, departuresTomorrow, schoolDays, homeToday, learned };
}

function musicStatus(config: unknown, music: { error: SpotifyError | null } | null): AiMusic["status"] {
  if (!config) return "not_connected";
  if (!music) return "unknown";
  if (!music.error) return "ok";
  if (music.error.problem === "not_connected") return "not_connected";
  if (music.error.problem === "reconnect") return "reconnect";
  if (music.error.problem === "premium") return "premium";
  return "unknown";
}

async function buildAiContext(scope: KioskScope, today: string, timeZone: string, nowTime: string, now: Date, timers: ScreenTimer[]): Promise<VoiceAiContext> {
  const { family, pets, events, meals, chores, remindersToday, remindersTomorrow, weather, music, generalQuestions, webLookups, fantasy, sonos, departuresToday, departuresTomorrow, schoolDays, homeToday, learned } = await aiDataFor(scope, today, timeZone);
  return {
    dateLabel: new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone }).format(now),
    localTime: nowTime,
    family,
    pets,
    events: events?.map(event => ({
      dayLabel: dayLabel(event.date, today),
      title: event.title,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      calendar: event.calendar || null,
      work: event.work,
      people: event.people,
      leaveBy: event.leaveBy?.spoken ?? null,
    })) ?? null,
    departures: [
      ...departuresToday.map(item => ({ day: "today" as const, name: item.name, time: item.time })),
      ...departuresTomorrow.map(item => ({ day: "tomorrow" as const, name: item.name, time: item.time })),
    ],
    meals: meals.map(meal => ({ dayLabel: dayLabel(meal.date, today), mealType: meal.mealType, meal: meal.meal })),
    chores: chores.map(chore => ({
      title: chore.title, person: chore.assigneeName, waitingForApproval: chore.status === "pending",
      // Due later this week: can be done early, but isn't today's.
      dueLater: chore.dueDate && chore.dueDate > today ? dayLabel(chore.dueDate, today) : null,
    })),
    reminders: [
      ...remindersToday.map(reminder => ({ day: "today" as const, title: reminder.title, time: reminder.time, person: reminder.personName, done: reminder.doneToday })),
      // Tomorrow's haven't happened yet, whatever was done today.
      ...remindersTomorrow.map(reminder => ({ day: "tomorrow" as const, title: reminder.title, time: reminder.time, person: reminder.personName, done: false })),
    ],
    weather: weather ? {
      place: weather.place,
      temperatureF: weather.temperatureF,
      feelsLikeF: weather.feelsLikeF,
      windMph: weather.windMph,
      conditions: weatherWords(weather.code),
      // The screen's own rule-based line, so a spoken answer can't disagree with it.
      whatToWear: (() => { const now = localNow(weather); return now ? wearAdvice(weather.hourly ?? [], now)?.line ?? null : null; })(),
      // National Weather Service alerts in one spoken line, or null when there are none / couldn't check.
      alerts: weather.alerts && weather.alerts.length > 0 ? weatherAlertsReply(weather.alerts, true, timeZone) : null,
      sunrise: clockFromLocal(weather.sunrise),
      sunset: clockFromLocal(weather.sunset),
      forecast: weather.forecast.map(day => ({
        dayLabel: dayLabel(day.date, today),
        highF: day.highF,
        lowF: day.lowF,
        conditions: weatherWords(day.code),
        rainChancePct: day.rainChancePct,
      })),
    } : null,
    music: {
      // "Not connected" only when it truly isn't (nothing set up, or a parent
      // must reconnect); a busy or slow Spotify just means unknown, and
      // playing still works (the play itself reports any real problem).
      status: musicStatus(spotifyConfig(), music),
      nowPlaying: music?.nowPlaying ? {
        title: music.nowPlaying.title,
        by: music.nowPlaying.subtitle,
        speaker: music.nowPlaying.speaker?.name ?? null,
        isPlaying: music.nowPlaying.isPlaying,
      } : null,
      speakers: music?.speakers.map(speaker => speaker.name) ?? [],
      // Whose each is and what the family calls it (Settings → Music → Playlists), so "Emily's workout" is understood.
      playlists: music?.playlists.map(playlist => {
        const whose = (playlist.people ?? []).map(person => (person === "Family" ? "the family's" : `${person}'s`));
        const said = (playlist.aliases ?? []).map(alias => `"${alias}"`);
        const notes = [...whose, ...(said.length ? [`also called ${said.join(", ")}`] : [])];
        return notes.length ? `${playlist.name} (${notes.join("; ")})` : playlist.name;
      }) ?? [],
    },
    rooms: sonos?.state.groups.map(group => ({
      rooms: group.roomIds.map(id => sonos.state.rooms.find(room => room.id === id)?.name ?? "Speaker"),
      playing: group.nowPlaying?.title ?? null,
      isPlaying: group.playback === "playing",
      volume: group.volume,
    })),
    timers,
    generalQuestions,
    webLookups,
    fantasy,
    schoolDays,
    homeToday,
    learned,
  };
}

// lib/voiceAi.ts builds a plain Responses request (tested there); this only
// adapts the SDK's overloaded types to it.
const voiceAiClient: VoiceAiClient = {
  responses: {
    create: (body, options) => openai.responses.create(
      body as unknown as Parameters<typeof openai.responses.create>[0] & { stream?: false },
      options,
    ) as unknown as Promise<{ output?: Array<{ type?: string }> }>,
  },
  moderations: { create: (body, options) => openai.moderations.create(body, options) },
};
// The online lookup's own call (lib/voiceWebLookup.ts): web_search is its only tool.
const webLookupClient: WebLookupClient = {
  responses: {
    create: (body, options) => openai.responses.create(
      body as unknown as Parameters<typeof openai.responses.create>[0] & { stream?: false },
      options,
    ) as unknown as Promise<{ output?: Array<Record<string, unknown>> }>,
  },
};
/** The whole AI request's budget for a lookup to fit in, so the screen never waits too long. */
const WEB_LOOKUP_DEADLINE_MS = 20_000;
/** A search needs at least this much of that budget left, or the answer is WEB_SLOW_REPLY without one. */
const WEB_LOOKUP_MIN_MS = 2_000;


// The AI step's model (VOICE_BRAIN, lib/voiceBrain.ts): OpenAI's unless set
// to "claude" with an Anthropic key. Decided once at start.
const brainChoice = chooseBrain(process.env);
// VOICE_CLAUDE_THINKING (adaptive | off) and VOICE_CLAUDE_STREAM (on unless "off") tune it.
const voiceBrain: VoiceBrain | undefined = brainChoice.name === "claude"
  ? claudeBrain(anthropicClient(), {
    model: brainChoice.model, tools: VOICE_AI_TOOLS, maxOutputTokens: VOICE_CLAUDE_MAX_TOKENS, timeoutMs: VOICE_AI_TIMEOUT_MS,
    thinking: claudeThinkingFrom(process.env, brainChoice.model), stream: claudeStreamFrom(process.env),
  })
  : undefined;
const brainName = voiceBrain ? `claude:${voiceBrain.model}` : "openai";
const brainMode = voiceBrain?.mode ?? "openai";
if ("reason" in brainChoice && brainChoice.reason) logger.warn({ reason: brainChoice.reason }, "VOICE_BRAIN not used; the voice AI step uses OpenAI");

// The last couple of exchanges per household, for follow-ups like "make it
// 15" or "what about Saturday?". Only in this server's memory, for two
// minutes; never in the database or the logs.
const MEMORY_MS = 2 * 60_000;
const memory = new Map<number, { at: number; turns: VoiceTurn[] }>();

function recentTurns(householdId: number, now = Date.now()): VoiceTurn[] {
  const entry = memory.get(householdId);
  if (!entry || now - entry.at > MEMORY_MS) {
    memory.delete(householdId);
    return [];
  }
  return entry.turns;
}

function remember(householdId: number, turn: VoiceTurn, now = Date.now()) {
  const turns = [...recentTurns(householdId, now), turn].slice(-2);
  memory.set(householdId, { at: now, turns });
  // Drop anything stale so the map can't grow.
  for (const [id, entry] of memory) if (now - entry.at > MEMORY_MS) memory.delete(id);
}

/** The exchange just remembered was about the robot vacuum: a follow-up right after it may start it (lib/voiceVacuum.ts). */
function noteVacuumTurn(householdId: number): void {
  const last = memory.get(householdId)?.turns.at(-1);
  if (last) last.vacuum = true;
}

/** The exchange just remembered was a miss (the AI step's "didn't catch that"): the follow-up right after may teach it (lib/voiceLearned.ts). Never sent to a model. */
function noteMissedTurn(householdId: number, missed: MissedTurn): void {
  const last = memory.get(householdId)?.turns.at(-1);
  if (last) last.missed = missed;
}

// ---------------------------------------------------------------------------

/**
 * noName: the reply without a name Homie only guessed by voice (or a
 * placeholder). That, never `reply`, is what the AI gets back as the action's
 * result and what's kept for follow-ups, so a guess never reaches a model.
 * sayAsIs: it did something other than the words asked for (the clean
 * version of an explicit song), so the AI's own confirmation isn't said.
 */
type Done = { action: Record<string, unknown>; reply: string; ok: boolean; noName?: string; sayAsIs?: boolean };

/** How long a timer waits for its name to be checked before starting without it. */
const TIMER_LABEL_WAIT_MS = 1_500;

/**
 * A spoken timer name, if it may go on the screen: plain words that pass
 * moderation. Otherwise (flagged, or moderation down or slow) the timer still
 * starts, just unnamed: a kitchen timer must never fail to start.
 */
async function checkTimerLabel(label: string, householdId: number): Promise<string | null> {
  const plain = cleanScreenText(label, 40);
  if (!plain || plain !== label) return null;
  let wait: ReturnType<typeof setTimeout> | undefined;
  const flagged = await Promise.race([
    isFlagged(voiceAiClient, [label]).catch(() => null),
    new Promise<null>(resolve => { wait = setTimeout(() => resolve(null), TIMER_LABEL_WAIT_MS); wait.unref?.(); }),
  ]);
  clearTimeout(wait);
  if (flagged !== false) logger.info({ householdId, outcome: flagged === null ? "unchecked" : "flagged" }, "Wall screen timer started without its name");
  return flagged === false ? label : null;
}

/** Carries out one allowed action, with all its usual checks. */
async function runOne(action: VoiceAction, scope: KioskScope, today: string, timeZone: string, nowTime: string, heard: string, lastPlace: string | null = null, fromAi = false, voiceGuess: SpeakerGuess | null = null): Promise<Done> {
  switch (action.type) {
    case "timer.start": {
      // A timer's name goes on the screen for everyone, so it gets a kid's typed words' checks.
      const label = action.label ? await checkTimerLabel(action.label, scope.householdId) : null;
      const started = { ...action, label };
      return { action: started, reply: timerReply(started), ok: true };
    }
    case "timer.cancel":
    case "timer.check":
    case "timer.add":
      // Timers live only on the screen, which runs them. For a check, the
      // screen knows how much time is left, so it writes the reply itself.
      return { action, reply: timerReply(action), ok: true };
    case "timer.which":
      return { action, reply: action.reply, ok: true };
    case "reminder.add": {
      // "…on Day 3": the next date this week whose school rotation day is 3, then an ordinary one-off reminder.
      if (action.rotationDay !== undefined) {
        const found = await rotationReminderDay(action.rotationDay, action.time, scope, today, timeZone, nowTime);
        if (!found.ok) return { action: { ...action, done: false }, reply: found.reply, ok: false };
        // This request's own parsed action: from here on it's an ordinary one-off N days ahead.
        action.day = found.day;
      }
      // fromAi: the AI step already moderated its title (lib/voiceAi.ts) before asking for this.
      const result = await addReminder(action, scope, today, fromAi, voiceGuess);
      return {
        action: result.ok ? { ...action, done: true, reminderId: result.id, onDate: result.onDate } : { ...action, done: false },
        reply: result.reply,
        ok: result.ok,
        ...("noName" in result && result.noName ? { noName: result.noName } : {}),
      };
    }
    case "grocery.ask": {
      const result = await askForGrocery(action, scope, voiceGuess);
      return {
        // The words said aren't echoed back in the action; the reply has them.
        action: result.ok ? { type: action.type, done: true, requestId: result.id } : { type: action.type, done: false },
        reply: result.reply,
        ok: result.ok,
        ...("noName" in result && result.noName ? { noName: result.noName } : {}),
      };
    }
    case "speaker.who": {
      // Read-only: nothing is saved, and the guess never goes to the AI (a sure answer is remembered without the name).
      const result = await answerWhoIsTalking(scope, voiceGuess);
      return {
        action: { type: action.type, known: result.known }, reply: result.reply, ok: result.ok,
        ...(result.known ? { noName: SPEAKER_SURE_MEMORY } : {}),
      };
    }
    case "chore.complete": {
      const result = await completeChore(action, scope, today);
      return {
        action: result.ok
          ? { ...action, done: true, choreId: result.choreId, choreTitle: result.choreTitle, status: result.status }
          : { ...action, done: false },
        reply: result.reply,
        ok: result.ok,
      };
    }
    case "rooms.move":
    case "rooms.add":
    case "rooms.everywhere": {
      await restoreMusic(scope.householdId);
      // Nothing playing on the speakers: nothing to move or join, so the household's Spotify plays there
      // (picking up what a phone is playing, like choosing the room in the Spotify app).
      const sonos = await loadSonos(scope);
      const source = sonos ? await roomsMusicSource(scope, sonos.state.groups) : null;
      if (source?.kind === "elsewhere") {
        const reply = `Spotify is playing on ${cleanPlaceName(source.speaker)}. Move it from there, or tell me what to play here.`;
        return { action: { ...action, done: false }, reply, ok: false };
      }
      if (sonos && source?.kind === "start") {
        const rooms = action.type === "rooms.everywhere" ? sonos.state.rooms : sonos.state.rooms.filter(room => action.rooms.includes(room.name));
        if (rooms.length) {
          const spotify = spotifyConfig();
          const result = await runMusicInRooms({ type: "music.control", command: "play", speaker: null }, rooms, sonos.state.groups, {
            householdId: scope.householdId,
            spotify: spotify ? { config: spotify, store: spotifyTokenStore } : null,
            sonos: { config: sonos.config, store: sonosTokenStore },
            allowExplicit: () => getAllowExplicit(scope.householdId),
          });
          return { action: { ...action, done: result.done }, reply: result.reply, ok: result.done };
        }
      }
      const result = await runVoiceRooms(action, scope, sonos);
      return { action: { ...action, done: result.done }, reply: result.reply, ok: result.done };
    }
    case "rooms.stop":
    case "rooms.volume": {
      await restoreMusic(scope.householdId);
      const result = await runVoiceRooms(action, scope);
      return { action: { ...action, done: result.done }, reply: result.reply, ok: result.done };
    }
    case "music.volume":
    case "music.control":
    case "music.playlist":
    case "music.status": {
      // Lowered while they talked: put it back first, so a volume change starts
      // from where it really was and new music doesn't start quiet.
      if (action.type !== "music.status") await restoreMusic(scope.householdId);
      const result = await runVoiceMusic(action, scope, heard, lastPlace);
      // A clean version played in place of the explicit song asked for: that's said, not a plain "Playing X".
      return { action: { ...action, done: result.done }, reply: result.reply, ok: result.done, ...(result.done && result.cleanVersion === "found" ? { sayAsIs: true } : {}) };
    }
    case "vacuum.command": {
      // Only start, clean rooms, pause and send home (lib/vacuums.ts); never at night, and the wall's own limits.
      const shown = { type: action.type, command: action.command };
      if ((action.command === "start" || action.command === "rooms") && vacuumNight(await householdClock(scope.householdId, timeZone))) {
        return { action: { ...shown, done: false }, reply: VACUUM_NIGHT_REPLY, ok: false };
      }
      if (!takeWallVacuumCommand(scope.householdId)) return { action: { ...shown, done: false }, reply: VACUUM_LIMIT_REPLY, ok: false };
      const result = await runVacuumCommand(scope.householdId, { name: action.vacuum }, action.command, action.rooms, WALL_SCREEN);
      // The screen gets what kind of command it was, never the vacuum's name or rooms; follow-ups and
      // the AI get a refusal without its list of rooms or names.
      const reply = vacuumCommandReply(result);
      const kept = vacuumReplyForMemory(reply);
      return { action: { ...shown, done: result.ok }, reply, ok: result.ok, ...(kept ? { noName: kept } : {}) };
    }
    case "vacuum.status": {
      // The same 30-second reading as Home's card: asking again soon doesn't reach the vacuum.
      // Never more than 4 s: a slow Roborock gets the last reading, said with its age.
      const answer = await readVacuumsWithin(scope.householdId).catch(() => null);
      // Follow-ups keep a placeholder, never its words (the vacuum's name and rooms).
      return { action: { type: action.type }, reply: answer ? vacuumStatusReply(answer, action.vacuum) : VACUUM_UNAVAILABLE_REPLY, ok: answer?.status === "ok", noName: VACUUM_STATUS_MEMORY };
    }
    case "coloring.make": {
      // The screen draws it in Kids → Coloring (POST /api/kiosk/coloring), which checks the words,
      // moderation and the limits. Here only whether it's on, and never the words said back.
      const enabled = await getColoringSettings(scope.householdId).then(found => found.enabled, () => false);
      if (!enabled) return { action: { type: action.type, done: false }, reply: "Coloring pages aren't turned on. A parent can turn them on in the HomeHub app.", ok: false };
      return { action: { ...action, done: true }, reply: "Okay, let's make a coloring page. Watch the screen.", ok: true };
    }
    case "camera.show":
      // The screen opens it (components/kiosk/KioskCameraView.tsx) through /api/kiosk/ring/view, which checks the camera again.
      return { action, reply: cameraReply(action), ok: action.cameras.length > 0 };
    case "music.sleep":
      // Runs on the screen, like a timer: it pauses the music when the time is up.
      return { action, reply: `Okay, I'll turn the music off in ${describeDuration(action.seconds)}.`, ok: true };
    case "music.shuffle":
    case "music.repeat": {
      // Like the Music tab's buttons: to what's really playing, a Sonos group or Spotify (lib/musicControl.ts).
      await restoreMusic(scope.householdId);
      const config = spotifyConfig();
      const sonos = sonosConfig();
      if (!config && !sonos) return { action: { ...action, done: false }, reply: "Music isn't set up for this screen yet.", ok: false };
      const control: PlaybackControl = action.type === "music.shuffle" ? { kind: "shuffle", on: action.on } : { kind: "repeat", mode: action.mode };
      try {
        await controlPlayback(scope.householdId, control, {
          spotify: config ? { config, store: spotifyTokenStore } : null,
          sonos: sonos ? { config: sonos, store: sonosTokenStore } : null,
        });
        const reply = action.type === "music.shuffle"
          ? (action.on ? "Shuffling." : "Okay, playing in order.")
          : action.mode === "one" ? "Okay, repeating this song." : action.mode === "all" ? "Okay, repeat is on." : "Okay, no more repeating.";
        return { action: { ...action, done: true }, reply, ok: true };
      } catch (err) {
        logger.warn({ action: control.kind, problem: controlProblem(err) }, "Voice music control failed");
        const reply = err instanceof SonosError ? sonosProblemMessage(err.problem) : voiceMusicProblem(err instanceof SpotifyError ? err.problem : "unavailable");
        return { action: { ...action, done: false }, reply, ok: false };
      }
    }
    case "music.more": {
      // More by whoever is playing: their songs, through the same search and explicit setting.
      await restoreMusic(scope.householdId);
      const config = spotifyConfig();
      const state = config ? await getMusicState(scope.householdId, config, spotifyTokenStore).catch(() => null) : null;
      if (state?.error) return { action: { ...action, done: false }, reply: voiceMusicProblem(state.error.problem), ok: false };
      const artist = state?.nowPlaying?.subtitle.split(", ")[0]?.trim();
      if (!artist) return { action: { ...action, done: false }, reply: "Nothing is playing right now, so I'm not sure what to play more of.", ok: false };
      const speaker = state?.nowPlaying?.speaker?.name ?? null;
      const result = await runVoiceMusic({ type: "music.playlist", name: artist, prefer: "artist", speaker: null }, scope, heard, lastPlace);
      return { action: { ...action, done: result.done, artist, speaker }, reply: result.reply, ok: result.done };
    }
    case "sports.lookup":
      // Looked up by the AI step (lookupFirst); here only when that couldn't run (its daily cap, or its data didn't load).
      return { action: { type: "refused" }, reply: AI_UNAVAILABLE_REPLY, ok: false };
    case "read":
      return { action, reply: await readOut(action, scope, today, timeZone, nowTime, heard), ok: true };
    case "answer":
      return { action: { type: action.type, general: action.general }, reply: action.reply, ok: true };
    case "refused":
    case "not_understood": {
      // A vacuum refusal is kept for follow-ups without its list of rooms.
      const kept = vacuumReplyForMemory(action.reply);
      return { action: { type: action.type }, reply: action.reply, ok: false, ...(kept ? { noName: kept } : {}) };
    }
  }
}

/** The music-lowering commands, through the same playback-only calls (and limits) as the Music tab. */
function duckOps(scope: KioskScope): DuckOps {
  const spotify = spotifyConfig();
  const sonos = sonosConfig();
  return {
    async read() {
      const [music, rooms] = await Promise.all([
        spotify ? getMusicState(scope.householdId, spotify, spotifyTokenStore).catch(() => null) : null,
        sonos ? getSonosState(scope.householdId, sonos, sonosTokenStore).catch(() => null) : null,
      ]);
      const playing = music && !music.error ? music.nowPlaying : null;
      return {
        spotify: playing ? {
          isPlaying: playing.isPlaying,
          speakerName: playing.speaker?.name ?? null,
          volume: playing.speaker?.volumePercent ?? null,
          supportsVolume: playing.speaker?.supportsVolume ?? false,
        } : null,
        sonos: rooms && !rooms.error ? {
          rooms: rooms.rooms.map(room => ({ id: room.id, name: room.name })),
          groups: rooms.groups.map(group => ({ roomIds: group.roomIds, playing: group.playback === "playing", volume: group.volume })),
        } : null,
      };
    },
    async setSpotifyVolume(percent) {
      if (!spotify) throw new Error("Spotify isn't set up");
      await runMusicCommand(scope.householdId, { kind: "volume", percent }, spotify, spotifyTokenStore);
    },
    async setSonosVolume(roomId, percent) {
      if (!sonos) throw new Error("Sonos isn't set up");
      await runSonosCommand(scope.householdId, { kind: "volume", roomId, percent }, sonos, sonosTokenStore);
    },
  };
}

/**
 * POST /api/kiosk/voice/duck {on} — someone woke the screen: lower the music
 * while they talk ({on: true}), and put it back afterwards ({on: false}).
 * Volume only; it comes back by itself after 45 s whatever happens.
 */
router.post("/kiosk/voice/duck", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const on = req.body?.on;
    if (typeof on !== "boolean") {
      res.status(400).json({ error: "Send { on: true or false }." });
      return;
    }
    if (!on) {
      await restoreMusic(scope.householdId);
      res.json({ ok: true, ducked: false, needsPause: false });
      return;
    }
    res.json({ ok: true, ...(await duckMusic(scope.householdId, duckOps(scope))) });
  } catch (err) {
    req.log.warn({ errName: (err as Error)?.name }, "Wall screen music duck failed");
    res.json({ ok: false, ducked: false, needsPause: false });
  }
});

/** Only known, finite, sensible numbers from the screen's timing report; anything else is dropped. */
function screenTimings(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const key of ["spotLagMs", "wakeToRecordMs", "speechEndMs", "uploadMs", "transcribeMs", "lastFirstAudioMs", "earlyEnd", "earlyTranscribe", "earlyDropped", "clipKb", "opus", "load", "viaWake", "wakeCount", "voiceWakeCount", "taughtVoices", "voiceBestRatio", "voiceFirstRatio", "voiceMargin", "tapCount", "wakeLoad", "micRate", "micNs", "micAgc", "micEc", "maxChunkGapMs", "workerGapMs", "tab", "musicOn", "keptSpeech", "live", "liveFallback", "liveWordsAfterEndMs", "liveSecs", "liveCount", "liveReadyMs", "liveSegments", "busyCut", "turnEnd", "turnMs"] as const) {
    const number = (value as Record<string, unknown>)[key];
    if (typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 600_000) out[key] = Math.round(number * 100) / 100;
  }
  return Object.keys(out).length ? out : undefined;
}

const WARM_EVERY_MS = 10_000;
const lastWarm = new Map<number, number>();

/**
 * POST /api/kiosk/voice/warm {timezone} — someone started talking: fetch the
 * household data the AI step may need, so it's ready (reads only; repeat
 * calls within 30 s reuse the same lookup), open speech connections (free
 * until used) and, when it has likely gone cold, Claude's cached prompt
 * (prewarmBrain: the one paid part, about $0.001, capped in the brain).
 */
router.post("/kiosk/voice/warm", requireKioskPairing, (req, res) => {
  const timeZone = resolveMaintenanceTimeZone(req.body?.timezone);
  if (!timeZone) {
    res.status(400).json({ error: "Send { timezone }." });
    return;
  }
  const scope = getKioskScope(res);
  const now = Date.now();
  // At most one warm-up per household every 10 s, whatever time zone it names.
  if (now - (lastWarm.get(scope.householdId) ?? 0) >= WARM_EVERY_MS) {
    lastWarm.set(scope.householdId, now);
    aiDataFor(scope, dateInMaintenanceTimeZone(timeZone, new Date()), timeZone).catch(() => undefined);
    // Only when the screen's sound works: otherwise the tablet's own voice speaks and these would go unused.
    if (req.body?.speech === true) warmSpeechLinks();
    prewarmBrain();
  }
  res.status(204).end();
});

/**
 * Claude's cached prompt (tools + system, the same for every household) lasts
 * an hour from its last use. When someone starts talking (a tap or the wake
 * name) and nothing has used it for most of that hour, it's written again now
 * (a max_tokens 0 request: reads the prompt, writes no answer, about $0.001),
 * so the request a moment later reads it instead. The brain sends one at a
 * time for the whole server, at most PREWARM_DAILY_MAX a day; numbers only
 * in the log.
 */
function prewarmBrain(): void {
  if (!voiceBrain?.prewarm) return;
  const started = Date.now();
  const system = systemPrompt(FIXED_VOICE.generalQuestions, FIXED_VOICE.generalQuestions && FIXED_VOICE.webLookups);
  voiceBrain.prewarm(system).then(usage => {
    if (usage) logger.info({ ms: Date.now() - started, cacheWriteTok: usage.cacheWrite, cacheWrite1hTok: usage.cacheWrite1h, cacheReadTok: usage.cacheRead, inTok: usage.input, brain: brainName, brainMode }, "Wall screen voice AI prewarm");
  }, err => {
    logger.warn({ ms: Date.now() - started, errName: (err as Error)?.name, errStatus: (err as { status?: number })?.status }, "Wall screen voice AI prewarm failed");
  });
}

/**
 * POST /api/kiosk/voice/lookup {id} — the answer to a lookup /command started
 * (it answered with LOOKUP_FILLER and this id). Waits for it; single use, this
 * household only, gone after a minute. Same body as /command.
 */
router.post("/kiosk/voice/lookup", requireKioskPairing, async (req, res) => {
  const body = takeLookup(getKioskScope(res).householdId, req.body?.id);
  if (!body) {
    res.status(404).json({ error: "That answer isn't here any more. Try asking again." });
    return;
  }
  res.json(await body);
});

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
    // The exchange just before this one, and this screen: if that was a miss ("didn't catch that") on
    // this screen and this is the follow-up right after it, this request may teach Homie what it meant
    // (lib/voiceLearned.ts).
    const before = recentTurns(scope.householdId).at(-1);
    const screenId = scope.screen?.id ?? null;
    // Only start making the reply's audio when the screen says it can play it
    // (true); "check" is the tablet's own voice, which only needs the line moderated.
    const speakAhead = req.body?.speakAhead === true || req.body?.speakAhead === "check";
    const prepareSpeech = speechAheadFor(req.body?.speakAhead);
    // Where this screen last played music, for "play X" with no place.
    const lastPlace = cleanLastPlace(req.body?.lastPlace);
    // Heard in the seconds after the last reply, without the name: may be people talking, or the TV.
    const followUp = req.body?.followUp === true;
    // The screen can take an answer's first sentence now and the rest from /voice/lookup (newer screens only).
    const takesEarly = req.body?.early === true;
    // The screen's own timings (numbers only), for tuning the wake and the answer speed on the tablet.
    const screen = screenTimings(req.body?.timing);
    // Whose taught voice said the wake name, as the tablet guessed it: only on
    // the turn right after a wake, and only ever a label for a grocery ask's
    // asker, a "remind me" reminder or "who am I?" (lib/voiceSpeakerGuess.ts).
    const voiceGuess = SpeakerGuess.fromRequest(req.body?.speaker, { followUp, viaWake: screen?.viaWake === 1 });
    // For the log: "sure" / "unsure" / "none" on a wake turn; never the key or a name.
    const guessKind = speakerLogKind(voiceGuess);
    const now = new Date();
    const today = dateInMaintenanceTimeZone(timeZone, now);
    const nowTime = localTimeIn(timeZone, now);
    const timers = parseScreenTimers(req.body?.timers);
    // Sonos is only asked for room names when what was said could be about
    // rooms (not "set a timer"); names from the warmed data are fine for that.
    // Saying the wake name again ("Homie, set a timer") shouldn't stop a plain command matching.
    const wakeName = await getWakeSettings(scope.householdId).then(settings => settings.wakeName).catch(() => null);
    // "Who's asking?" answered with just a name: the grocery ask again, with it.
    const lastTurn = followUp ? recentTurns(scope.householdId).at(-1) : undefined;
    dropUnclaimedReminderWho(scope.householdId);
    dropUnclaimedGroceryWho(scope.householdId);
    // Not when the ask was already filed and is waiting for its name (answerGroceryWho below): never a second ask.
    const rewritten = pendingGroceryWho(scope.householdId) ? null : answerToWhosAsking(lastTurn, heard, GROCERY_WHO_REPLY);
    // Only ever a grocery ask: the earlier words are never reused for anything else.
    const asGroceryAsk = rewritten !== null && parseVoiceCommand(stripWakeName(rewritten, wakeName), { localTime: nowTime }).type === "grocery.ask";
    let plain = stripWakeName(asGroceryAsk ? rewritten : heard, wakeName);
    // "Who's the reminder for?" answered ("Holden", "me, AJ", "everyone"): the
    // reminder just saved for everyone moves to that person. Pattern only.
    const whoAnswer = followUp ? parseWhoAnswer(plain) : null;
    const waitingWho = whoAnswer ? takeReminderWho(scope.householdId, lastTurn?.heard) : null;
    if (waitingWho && whoAnswer) {
      const answered = await answerReminderWho(waitingWho, whoAnswer, scope, today);
      if (answered.ok) forgetAiData(scope.householdId);
      req.log.info({ screen, matched: "reminder.who", ok: answered.ok, followUp }, "Wall screen voice command");
      remember(scope.householdId, { heard, reply: answered.reply });
      // Names and the reminder's words: moderated before it's said, like any household text.
      if (speakAhead) void prepareSpeech(scope.householdId, answered.reply, false);
      res.json({ heard, action: { type: "reminder.who", done: answered.ok }, reply: answered.reply, expectsReply: false });
      return;
    }
    // "Who's asking?" after a grocery ask filed from the wall screen, answered
    // with a name ("Holden", "it's Holden"): that ask moves to them. Pattern only.
    // Only right after a turn that asked one of those (no family read otherwise).
    const askedForName = followUp && (pendingGroceryWho(scope.householdId) !== null || lastTurn?.reply === SPEAKER_UNSURE_REPLY);
    const askerName = askedForName ? nameAnswer(plain) : null;
    if (askerName) {
      const asker = pickAsker(await reminderPeople(scope.householdId), askerName);
      const waitingAsk = asker || !NOT_A_NAME_ANSWER.test(askerName) ? takeGroceryWho(scope.householdId, lastTurn?.heard) : null;
      if (waitingAsk) {
        const answered = await answerGroceryWho(waitingAsk, asker, scope);
        req.log.info({ screen, matched: "grocery.who", ok: answered.ok, followUp }, "Wall screen voice command");
        remember(scope.householdId, { heard, reply: answered.reply });
        // A name: moderated before it's said.
        if (speakAhead) void prepareSpeech(scope.householdId, answered.reply, false);
        res.json({ heard, action: { type: "grocery.who", done: answered.ok }, reply: answered.reply, expectsReply: false });
        return;
      }
      // "I'm not sure. Who's this?" answered: a hello to a family member, and nothing is kept.
      if (lastTurn?.reply === SPEAKER_UNSURE_REPLY && (asker || !NOT_A_NAME_ANSWER.test(askerName))) {
        const reply = speakerHelloReply(asker ? firstName(asker.name) : null);
        req.log.info({ screen, matched: "speaker.hello", ok: true, followUp }, "Wall screen voice command");
        remember(scope.householdId, { heard, reply });
        if (speakAhead) void prepareSpeech(scope.householdId, reply, false);
        res.json({ heard, action: { type: "speaker.hello" }, reply, expectsReply: false });
        return;
      }
    }
    // "What time?" answered ("at 5", "tomorrow at 7:30"): the reminder said again with it.
    const timeAnswer = followUp && !asGroceryAsk ? answerToReminderTime(lastTurn, plain, REMINDER_TIME_REPLY) : undefined;
    if (typeof timeAnswer === "string") {
      const again = stripWakeName(timeAnswer, wakeName);
      const timeContext = { localTime: nowTime, weekday: new Date(`${today}T12:00:00Z`).getUTCDay() };
      const withTime = parseVoiceCommand(again, timeContext);
      // The answer may only add a time: the words to remind stay as first said.
      const asFirstSaid = parseVoiceCommand(`${stripWakeName(lastTurn?.heard ?? "", wakeName).replace(/[.!?]+$/, "")} at 9 am`, timeContext);
      if (withTime.type === "reminder.add" && asFirstSaid.type === "reminder.add" && withTime.title === asFirstSaid.title) {
        plain = again;
      } else {
        req.log.info({ screen, matched: "reminder.time", ok: false, followUp }, "Wall screen voice command");
        remember(scope.householdId, { heard, reply: TIME_UNCLEAR_REPLY });
        noteIssuedLine(scope.householdId, TIME_UNCLEAR_REPLY);
        if (speakAhead) void prepareSpeech(scope.householdId, TIME_UNCLEAR_REPLY, true);
        res.json({ heard, action: { type: "not_understood" }, reply: TIME_UNCLEAR_REPLY, expectsReply: false });
        return;
      }
    }
    const sonos = mightBeAboutRooms(plain) ? await aiDataFor(scope, today, timeZone).then(data => data.sonos).catch(() => loadSonos(scope)) : null;
    // The household's day of the week (today is its local date), for "remind me Friday".
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    // Which teams "the Wild" and "the game" mean (read alongside the cameras and names below).
    const sportsTeams = sportsTeamsFor(scope);
    // Only the cameras a parent allowed on this screen (HomeHub's own table, never a call to Ring).
    const cameras: VoiceCamera[] = await wallScreenCameras(scope.householdId).then(list => list.map(camera => ({
      key: camera.key, name: cameraLabel(camera), otherNames: camera.spokenName ? [camera.name] : [], kind: camera.kind,
    }))).catch(() => []);
    // The screen's timers: a ringing one is what "turn it off" means, and a name without "timer" counts only if one has it.
    const contextTimers: ContextTimer[] = timers.map(timer => ({ label: timer.label, number: timer.number, ringing: timer.secondsLeft <= 0 }));
    const family = await familyNamesFor(scope);
    // The robot vacuum's name and rooms, from HomeHub's own copy (never a call to Roborock).
    const vacuums = await vacuumVoiceInfo(scope.householdId).catch(() => []);
    const commandContext = {
      localTime: nowTime, weekday, roomNames: sonos?.state.rooms.map(room => room.name),
      cameras, lastCameraKey: lastCameraShown(scope.householdId), timers: contextTimers,
      // Heard without the name: a bare "we need milk" may be talk in the kitchen (the AI decides).
      followUp,
      familyNames: family?.names,
      petNames: family?.pets,
      vacuums,
      // Speakers and rooms the Music tab last read, and where it last played: a vacuum named like one is only "the vacuum".
      placeNames: vacuums.length ? [...voiceNamesOf(scope.householdId, ["rooms", "speakers"]), ...(lastPlace ? [lastPlace] : [])] : [],
      sportsTeams: await sportsTeams,
    };
    // Whether this exchange is about the robot vacuum: a follow-up right after it may start it (see below).
    const aboutVacuum = (text: string) => vacuums.length > 0 && mightBeAboutVacuum(text, vacuums.map(vacuum => vacuum.name),
      [...(family?.names ?? []), ...(family?.pets ?? [])], [...(commandContext.roomNames ?? []), ...commandContext.placeNames]);
    // "Which timer?" answered in the follow-up ("the pasta"): the earlier cancel or add, with that timer.
    const whichAnswer = followUp ? answerToWhichTimer(lastTurn, plain, commandContext) : null;
    let matched = whichAnswer ?? parseVoiceCommand(plain, commandContext);
    // Words nothing matched may be a wording Homie learned on its own (lib/voiceLearned.ts): then what it
    // learned they mean runs instead, as if that had been said, through every usual check (the patterns,
    // the AI step's cue words, moderation, limits, refusals). Never for an answer to something just asked,
    // and never in a follow-up (heard without the wake name: room or TV talk there must end quietly).
    // The screen is still answered with what it heard; `said` is what the request runs.
    const missedPlain = plain;
    let said = heard;
    let learnedUse: FoundLearned | null = null;
    if (mayUseLearned(matched, whichAnswer !== null || timeAnswer !== undefined || asGroceryAsk || followUp)) {
      learnedUse = await findLearned(scope.householdId, plain);
      if (learnedUse) {
        said = learnedUse.meant;
        plain = stripWakeName(said, wakeName);
        // What it means may name rooms when the words heard didn't.
        if (!commandContext.roomNames && mightBeAboutRooms(plain)) {
          const rooms = await aiDataFor(scope, today, timeZone).then(data => data.sonos).catch(() => loadSonos(scope));
          commandContext.roomNames = rooms?.state.rooms.map(room => room.name);
        }
        matched = parseVoiceCommand(plain, commandContext);
        void noteLearnedUse(scope.householdId, learnedUse.id);
      }
    }
    // The AI step answered "didn't catch that": kept with the exchange, so the follow-up right after may teach it.
    const missed = (): MissedTurn => ({ text: missedPlain, at: Date.now(), screen: screenId, learned: learnedUse !== null });
    // This follow-up worked: if the exchange before it was a miss on this screen in the last 45 s, learn that
    // the miss meant this (checked, moderated and kept in the background; never logged as words). Parents
    // get an Activity item (no words) pointing at Settings → Voice.
    const learnFromThis = (kind: MeaningKind) => {
      const found = pairToLearn(before, { text: stripWakeName(said, wakeName), at: Date.now(), screen: screenId, usedLearned: learnedUse !== null, followUp },
        words => parseVoiceCommand(words, commandContext));
      if ("why" in found) {
        if (found.why !== "no_miss") req.log.info({ learned: false, why: found.why }, "Wall screen voice learning");
        return;
      }
      void learnPair(found.pair, { moderate: texts => isFlagged(voiceAiClient, texts), save: pair => saveLearned(scope.householdId, pair, kind) })
        .then(async outcome => {
          req.log.info({ learned: outcome === "learned", outcome, kind }, "Wall screen voice learning");
          if (outcome === "learned") await recordActivity({ householdId: scope.householdId, kind: "voice.learned", actor: HOMIE, groupKey: "learned" });
        });
    };
    // Heard without the wake name (maybe a TV): starting the vacuum or cleaning rooms only right after
    // talk about it (the owner's default, 2026-12-18); pausing and sending it home always. Ends quietly.
    if (vacuumNeedsEarlierTalk(matched, followUp, lastTurn?.vacuum === true)) {
      req.log.info({ screen, matched: "vacuum.command", ok: false, followUp, problem: "follow_up" }, "Wall screen voice command");
      res.json({ heard, action: { type: "not_for_me" }, reply: "", expectsReply: false });
      return;
    }
    // Several timers and no name: ask which (free, pattern only).
    if (needsWhichTimer(matched, contextTimers)) matched = { type: "timer.which", reply: whichTimerReply(contextTimers) };
    // The short "didn't catch that", with one example only for a question.
    if (matched.type === "not_understood" && matched.reply === NOT_UNDERSTOOD_REPLY) matched = { ...matched, reply: notUnderstoodReply(plain) };

    if (followUp && matched.type === "not_understood" && timeAnswer === null) {
      // Right after "What time?": say plainly that nothing was saved, rather than going quiet.
      req.log.info({ screen, matched: "reminder.time", ok: false, followUp }, "Wall screen voice command");
      remember(scope.householdId, { heard, reply: TIME_UNCLEAR_REPLY });
      noteIssuedLine(scope.householdId, TIME_UNCLEAR_REPLY);
      if (speakAhead) void prepareSpeech(scope.householdId, TIME_UNCLEAR_REPLY, true);
      res.json({ heard, action: { type: "not_understood" }, reply: TIME_UNCLEAR_REPLY, expectsReply: false });
      return;
    }
    const aiWanted = voiceNeedsAi(matched, plain);
    if (aiWanted && takeVoiceSlot(AI_LIMITS, scope.householdId)) {
      const started = Date.now();
      const done: Done[] = [];
      try {
        const context = await buildAiContext(scope, today, timeZone, nowTime, now, timers);
        // Names only, and only when it sounds like a camera was asked about, so it can say how to ask; it has no tool that opens one.
        if (mightBeAboutCameras(normalizeTranscript(plain))) context.cameras = cameras.map(camera => camera.name);
        // The vacuum's name and rooms, so the vacuum tool can name them (rooms must still have been said).
        if (vacuums.length) context.vacuums = vacuums;
        context.followUp = followUp;
        // A follow-up right after talk about the vacuum: what was said then counts for the vacuum tool.
        context.vacuumBefore = followUp && lastTurn?.vacuum ? lastTurn.heard : null;
        // Taken off the front before the vacuum tool looks for a question.
        context.wakeName = wakeName;
        // Whether this exchange read the vacuum's status (kept with the turn, never sent to a model).
        let readVacuum = false;
        const contextMs = Date.now() - started;
        // How many timers the screen will have, as this request's actions add and cancel them.
        let screenTimers = timers.length;
        // Resolved the moment the filler can go out: when Claude's stream shows a lookup starting
        // (onLookup), else when the search starts. The screen then gets the filler at once and the answer later.
        let lookupStarted: () => void = () => undefined;
        /** When the filler went out (from the AI step's start, like firstPartMs), and whether before the round ended. For the log. */
        let fillerMs: number | null = null;
        let fillerEarly = false;
        const lookingUp = new Promise<"lookup">(resolve => {
          lookupStarted = () => {
            fillerMs ??= Date.now() - started;
            resolve("lookup");
          };
        });
        // Resolved when an answer's first sentence has passed moderation while the rest is still being
        // written: the screen then gets that sentence at once and the rest from /voice/lookup.
        let earlyReady: (value: { part: string; kind: string }) => void = () => undefined;
        const startedEarly = new Promise<{ part: string; kind: string }>(resolve => { earlyReady = resolve; });
        let aiResult: VoiceAiResult | null = null;
        // A sports team's game (lib/voiceGames.ts): looked up at once, the model not asked.
        const gameLookup = matched.type === "sports.lookup" ? matched.question : null;
        const aiRun = runVoiceAi(voiceAiClient, said, context, recentTurns(scope.householdId), async action => {
          if (action.type === "timer.start" && screenTimers >= MAX_SCREEN_TIMERS) {
            return { ok: false, result: "Not done: the screen already has the most timers it can run." };
          }
          // A learned wording never uses the speaker guess: it runs as if tapped.
          const outcome = await runOne(action, scope, today, timeZone, nowTime, said, lastPlace, true, learnedUse ? null : voiceGuess);
          if (action.type === "timer.start") screenTimers++;
          if (action.type === "timer.cancel") screenTimers = action.all ? 0 : Math.max(0, screenTimers - 1);
          done.push(outcome);
          // Never a name Homie only guessed by voice: the AI gets the no-name wording.
          return { ok: outcome.ok, result: outcome.noName ?? outcome.reply, ...(outcome.sayAsIs ? { sayAsIs: true } : {}) };
        }, {
          brain: voiceBrain,
          // More of the app, read-only (lib/voiceHouseholdReads.ts lists what, and what never).
          readHousehold: (topic, name) => {
            if (topic === "vacuum") readVacuum = true;
            return readHouseholdTopic(scope, topic, name, today, timeZone);
          },
          // Answer-only online lookups: the switch, the caps, and the question without family names.
          lookUpOnline: async raw => {
            // Words from outside text (calendar invites, reminders, chores) only leave if someone said them.
            const question = cleanWebQuestion(raw, {
              family: context.family,
              said: [said, ...recentTurns(scope.householdId).map(turn => turn.heard)].join(" "),
              privateTexts: [
                // Learned wordings (lib/voiceLearned.ts) only leave in a question if said now.
                ...(context.learned ?? []).flatMap(pair => [pair.said, pair.meant]),
                ...(context.events ?? []).flatMap(event => [event.title, event.calendar ?? ""]),
                ...context.reminders.map(reminder => reminder.title),
                ...context.chores.map(chore => chore.title),
                ...(context.departures ?? []).map(item => item.name),
              ],
            });
            if (!question) return { kind: "failed" };
            if (!takeVoiceSlot(WEB_LOOKUP_LIMITS, scope.householdId)) return { kind: "limit" };
            const timeLeft = Math.min(WEB_LOOKUP_TIMEOUT_MS, WEB_LOOKUP_DEADLINE_MS - (Date.now() - started));
            if (timeLeft < WEB_LOOKUP_MIN_MS) return { kind: "slow" };
            lookupStarted();
            return runWebLookup(webLookupClient, question, { dateLabel: context.dateLabel, localTime: nowTime, timeZone, town: context.weather?.place ?? null }, timeLeft);
          },
          // Claude, streamed: the filler goes out the moment a lookup starts as the round's first tool call,
          // before the round ends. Answer-only from then on: the search still waits for the round to end
          // normally (and for the checks above); anything else gets fixed words from /voice/lookup.
          // Only when the caps and the time left would let a search start now.
          lookupLikely: () => voiceSlotFree(WEB_LOOKUP_LIMITS, scope.householdId) && WEB_LOOKUP_DEADLINE_MS - (Date.now() - started) >= WEB_LOOKUP_MIN_MS + 1_000,
          onLookup: () => {
            fillerEarly = true;
            lookupStarted();
          },
          ...(gameLookup !== null ? { lookupFirst: gameLookup } : {}),
          onDraft: (draft, passes) => {
            // Start the answer's audio while moderation checks it; none of it is heard or kept unless it passes.
            // (After an early first sentence, this is only the rest.)
            if (speakAhead) void prepareSpeech(scope.householdId, draft, true, passes);
          },
          ...(takesEarly ? {
            onEarly: (part: string, passes: Promise<boolean>, kind: string) => {
              // Its audio starts now, held back by the gate until moderation passes; the screen gets it only then.
              if (speakAhead) void prepareSpeech(scope.householdId, part, true, passes);
              void passes.then(ok => { if (ok) earlyReady({ part, kind }); });
            },
          } : {}),
        });
        const finished = aiRun.then((result): CommandBody => {
          aiResult = result;
          const usage = result.timings.usage;
          // Timing only: no transcript or reply in the log.
          const askedWhoNow = pendingGroceryWho(scope.householdId)?.heard === "";
          req.log.info({
            ms: Date.now() - started, screen, speaker: guessKind, contextMs, modelMs: result.timings.model, moderationMs: result.timings.moderation,
            actionMs: result.timings.actions, rounds: result.rounds, actions: result.actions.length, type: result.type, brain: brainName,
            reads: result.reads, readMs: result.timings.reads, web: result.web, webMs: result.timings.web,
            // Lookups as fixed codes (never words): why it was asked for, what came of it, and when the filler went out.
            ...(result.webWhy ? { webWhy: result.webWhy } : {}), ...(result.webResult ? { webResult: result.webResult } : {}),
            ...(fillerMs !== null ? { fillerMs, fillerEarly } : {}),
            ...(gameLookup !== null ? { lookupFirst: true } : {}),
            followUp, asks: result.asks, brainMode, ...(askedWhoNow ? { askedWho: true } : {}), ...(learnedUse ? { usedLearned: true } : {}),
            // Started early: when the first sentence was ready (from the request's start), and its length in characters.
            ...(result.timings.firstPart !== null ? { firstPartMs: contextMs + result.timings.firstPart, firstPartChars: result.firstPart?.length ?? 0 } : {}),
            ...(usage.length ? {
              inTok: usage.map(round => round.input), cacheReadTok: usage.map(round => round.cacheRead),
              cacheWriteTok: usage.map(round => round.cacheWrite), cacheWrite1hTok: usage.map(round => round.cacheWrite1h), outTok: usage.map(round => round.output),
            } : {}),
          }, "Wall screen voice AI");
          if (done.some(item => item.ok)) forgetAiData(scope.householdId);
          // Talk that wasn't for the screen ends the conversation: nothing to answer, nothing to remember.
          if (result.type === "not_for_me") return { heard, action: { type: "not_for_me" }, reply: "", expectsReply: false };
          // A reminder saved for everyone because nobody was named: make sure the reply asks who it's for.
          const asksWho = pendingReminderWho(scope.householdId)?.heard === "";
          if (asksWho && !/\?/.test(result.reply)) result.reply = `${result.reply} ${REMINDER_WHO_QUESTION}`.trim();
          // A grocery ask filed from the wall screen: "Who's asking?", unless the reminder's question is already being asked.
          const asksAsker = !asksWho && pendingGroceryWho(scope.householdId)?.heard === "";
          if (asksWho) forgetGroceryWho(scope.householdId);
          if (asksAsker && !/\?/.test(result.reply)) result.reply = `${result.reply} ${GROCERY_WHO_REPLY}`.trim();
          // A miss (the AI's own "unclear" on a tap or wake turn) is kept with its exchange; a follow-up that worked may teach it.
          const turnKind = aiTurnKind(result, done.map(item => item.ok), followUp);
          // A web answer is never kept for follow-ups: the next request can act, and web text must never reach a model that can.
          remember(scope.householdId, { heard: said, reply: result.web ? "(I looked that up online and read out the answer.)" : result.reply });
          if (turnKind === "miss") noteMissedTurn(scope.householdId, missed());
          if (turnKind === "fix") learnFromThis(aiMeaningKind(done.map(item => item.ok)));
          if (readVacuum || done.some(item => item.action.type === "vacuum.command") || aboutVacuum(said)) noteVacuumTurn(scope.householdId);
          claimReminderWho(scope.householdId, said);
          claimGroceryWho(scope.householdId, said);
          // Already moderated by the AI step, so speaking it needn't check again.
          noteIssuedLine(scope.householdId, result.reply);
          if (result.firstPart) {
            // Started early: the screen says the first part, then asks for exactly the rest.
            const rest = restAfter(result.reply, result.firstPart);
            noteIssuedLine(scope.householdId, result.firstPart);
            if (rest) {
              noteIssuedLine(scope.householdId, rest);
              if (speakAhead) void prepareSpeech(scope.householdId, rest, true);
            }
          } else if (speakAhead) {
            // Start making the audio now (if it wasn't started alongside moderation); the screen asks for it right after this answer arrives.
            void prepareSpeech(scope.householdId, result.reply, true);
          }
          return {
            heard,
            // done: true only when everything it tried worked (the screen shows a partial failure in amber).
            action: { type: result.type, general: result.general, ...(done.length ? { done: done.every(item => item.ok) } : {}) },
            actions: done.map(item => item.action),
            reply: result.reply,
            // Listen for an answer only when the reply invites one (or they trailed off): lib/voiceConversation.ts.
            expectsReply: expectsReply(result.reply, said, result.asks || asksWho || asksAsker) || (result.type === "not_understood" && !followUp),
          };
        });
        const first = await Promise.race([finished, lookingUp, startedEarly]);
        if (typeof first === "object" && "part" in first) {
          // The first sentence passed moderation while the rest was still being written: say it now.
          // The rest comes from /voice/lookup with this id, as `said` + the whole reply (only the rest is new).
          const { part, kind } = first;
          noteIssuedLine(scope.householdId, part);
          const rest = finished.then((body): CommandBody => {
            // Whatever happened after, the reply starts with what's being said; nothing that doesn't follow on is said.
            const reply = body.reply === part || body.reply.startsWith(`${part} `) ? body.reply : part;
            return { ...body, reply, said: part };
          }, (err): CommandBody => {
            req.log.warn({ errName: (err as Error)?.name }, "Wall screen voice answer failed after its first sentence");
            return { heard, action: { type: "answer", general: false }, actions: [], reply: part, said: part, expectsReply: false };
          });
          res.json({ heard, action: { type: kind === "refuse" ? "refused" : kind === "unclear" ? "not_understood" : "answer", pending: holdLookup(scope.householdId, rest) }, reply: part, expectsReply: false });
          return;
        }
        if (first === "lookup") {
          // Searching (or, on Claude's stream, about to): answer now with the filler; the screen says it and
          // collects the answer from /kiosk/voice/lookup. A lookup that then can't go ahead answers there with
          // fixed words (runVoiceAi), never the pattern matcher's fallback, which could act.
          const answer = finished.catch(err => {
            req.log.warn({ errName: (err as Error)?.name }, "Wall screen voice lookup failed after it started");
            // Like the step failing before the filler: actions from an earlier round still say they happened.
            const reply = done.length > 0 ? "Done." : WEB_FAILED_REPLY;
            noteIssuedLine(scope.householdId, reply);
            return done.length > 0
              ? { heard, action: { type: "done", done: done.every(item => item.ok) }, actions: done.map(item => item.action), reply }
              : { heard, action: { type: "refused", general: false }, actions: [], reply };
          });
          noteIssuedLine(scope.householdId, LOOKUP_FILLER);
          if (speakAhead) void prepareSpeech(scope.householdId, LOOKUP_FILLER, true);
          res.json({ heard, action: { type: "lookup", pending: holdLookup(scope.householdId, answer) }, reply: LOOKUP_FILLER });
          return;
        }
        // The whole answer won the race after all: make all of it (an early first part joins what's already being made).
        const settled = aiResult as VoiceAiResult | null;
        if (speakAhead && settled?.firstPart) void prepareSpeech(scope.householdId, first.reply, true);
        res.json(first);
        return;
      } catch (err) {
        // The first model call failed: fall back to the pattern matcher's
        // answer. No transcript in the log, only what went wrong.
        req.log.warn({ ms: Date.now() - started, errName: (err as Error)?.name, errStatus: (err as { status?: number })?.status }, "Wall screen voice AI step failed");
        if (done.length > 0) {
          // Some of it happened. Those replies can repeat names the model wrote, unchecked, so keep it plain.
          remember(scope.householdId, { heard: said, reply: "Done." });
          noteIssuedLine(scope.householdId, "Done.");
          res.json({ heard, action: { type: "done", done: done.every(item => item.ok) }, actions: done.map(item => item.action), reply: "Done." });
          return;
        }
      }
    }

    // In a follow-up, words nothing understood most likely weren't for the
    // screen: end quietly. Unless they needed the AI and it couldn't run (down,
    // or the day's cap): then it may have been a real question ("what about
    // tomorrow"), so say so rather than going silent.
    if (followUp && matched.type === "not_understood") {
      req.log.info({ screen, matched: matched.type, followUp, aiWanted, ...(learnedUse ? { usedLearned: true } : {}) }, "Wall screen voice command");
      res.json(aiWanted
        ? { heard, action: { type: "not_understood" }, reply: AI_UNAVAILABLE_REPLY, expectsReply: false }
        : { heard, action: { type: "not_for_me" }, reply: "", expectsReply: false });
      return;
    }
    const matchedStarted = Date.now();
    const outcome = await runOne(matched, scope, today, timeZone, nowTime, plain, lastPlace, false, learnedUse ? null : voiceGuess);
    if (outcome.ok && matched.type !== "read" && matched.type !== "speaker.who") forgetAiData(scope.householdId);
    // speaker: how sure the tablet was on a wake turn; asked: this turn asked "Who's asking?". Counts only.
    const askedWho = pendingGroceryWho(scope.householdId)?.heard === "";
    req.log.info({ ms: Date.now() - matchedStarted, screen, matched: matched.type, ok: outcome.ok, followUp, speaker: guessKind, ...(askedWho ? { askedWho } : {}), ...(learnedUse ? { usedLearned: true } : {}) }, "Wall screen voice command");
    // Read-outs repeat outside text (calendar titles); the model already gets those as data.
    // A name only guessed by voice is never kept (the next request's AI reads these turns).
    // (The vacuum's status and its lists of rooms or names are kept as noName placeholders: see runOne.)
    // A matched request is never a miss (its "didn't catch that" means the AI couldn't run); one that worked in a follow-up may teach the miss before it.
    const turnKind = matchedTurnKind(matched, outcome.ok, expectsReply(outcome.reply, said));
    remember(scope.householdId, { heard: said, reply: matched.type === "read" ? `(I read out ${matched.topic === "today" ? "today's summary" : `the ${matched.topic}`}.)` : outcome.noName ?? outcome.reply });
    if (turnKind === "fix") learnFromThis("pattern");
    if (matched.type === "vacuum.command" || matched.type === "vacuum.status" || aboutVacuum(said)) noteVacuumTurn(scope.householdId);
    claimReminderWho(scope.householdId, said);
    claimGroceryWho(scope.householdId, said);
    // Matched replies can repeat what was typed or outside text (calendar
    // titles), so speaking them moderates them first, unless the line is
    // wholly the server's own fixed wording (isOwnLine: "Paused.", "Timer
    // set for 10 minutes."), which needs no check and so plays sooner.
    // Checks and cancels are reworded by the screen, which runs the timers;
    // a timer start is said as written here.
    const own = isOwnLine(outcome.reply);
    if (own) noteIssuedLine(scope.householdId, outcome.reply);
    if (speakAhead && matched.type !== "timer.check" && matched.type !== "timer.cancel" && matched.type !== "timer.add") void prepareSpeech(scope.householdId, outcome.reply, own);
    // Not understood on a fresh turn: the reply asks them to try again, so listen for it.
    res.json({ heard, action: outcome.action, reply: outcome.reply, expectsReply: expectsReply(outcome.reply, said) || matched.type === "not_understood" });
  } catch (err) {
    // Not the whole error: a database error's message includes the query's values (a spoken reminder title).
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to run wall screen voice command");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
