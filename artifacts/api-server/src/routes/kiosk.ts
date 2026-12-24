import { familyGreetingName } from "../lib/familyGreeting";
import { failingCalendarCount } from "../lib/connectionHealth";
import { WALL_SCREEN, recordActivity } from "../lib/householdActivity";
import { giveStars } from "../lib/kioskStars";
import { Router } from "express";
import { MEAL_TYPE_ORDER } from "../lib/mealPlanSlots";
import { forgetDuck } from "../lib/voiceDuck";
import { logger } from "../lib/logger";
import {
  db,
  choresTable,
  familyMembersTable,
  groceryRequestsTable,
  kioskPhotosTable,
  kioskSettingsTable,
  kioskRemindersTable,
  kioskDeparturesTable,
  kioskCountdownsTable,
  maintenanceTasksTable,
  mealPlansTable,
  propertiesTable,
} from "@workspace/db";
import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import {
  KIOSK_COOKIE_NAME,
  KIOSK_COOKIE_OPTIONS,
  getKioskScope,
  getPairingKey,
  keyMatches,
  pairingCookieFor,
  pairingLocked,
  readCookie,
  recordPairingFailure,
  requireKioskPairing,
  resolveKioskHousehold,
} from "../lib/kioskAccess";
import { TooManyScreens } from "../lib/kioskScreens";
import { getGameScheduleCalendar, getKioskWeather, type KioskCalendarEvent } from "../lib/kioskFeeds";
import { gameChantOn, gameToday, type FamilyEventLike, type GameToday } from "../lib/gameChant";
import type { TickerSettings } from "../lib/kioskTicker";
import { getWeatherAlerts } from "../lib/weatherAlerts";
import { withRadar } from "../lib/weatherWear";
import { getWallScreenCalendar } from "../lib/calendarSortingService";
import { calendarsToShow, gameSchedules, getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { webBuildId } from "../lib/webBuildId";
import { getTickerSettings } from "../lib/kioskTickerSettings";
import { getClockFont } from "../lib/kioskClockFont";
import { pickupOn } from "../lib/kioskTomorrow";
import { getSchoolSettings, getScreenBreakfasts, getScreenMenuWeek, recessTimesFor } from "../lib/schoolMenus";
import { getSchoolMorningSettings, hatchWakeToday } from "../lib/schoolMorningSettings";
import { NIGHT_DIM_DEFAULTS, getNightDim } from "../lib/kioskNightDim";
import { getWeatherEffectsEnabled } from "../lib/kioskWeatherEffects";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { markChoreComplete, reopenDueChoresIn } from "./chores";
import { hasWallMaintenance } from "./kioskMaintenance";
import { kidJobChoreIds, syncKidJobsIn } from "../lib/maintenanceKidJobs";
import { parseKidJobMember } from "../lib/maintenanceWallRules";
import { SCREEN_CHORE_LIMIT, choreOnScreenBy, screenChoreOrder } from "../lib/kioskChores";
import { choreIsOverdue } from "../lib/choreRecurrence";
import { KIDS_BY_AGE, kioskPoints, requestReward } from "../lib/chorePoints";
import { addKidReminder, requestGroceryItem } from "../lib/kidScreenRequests";
import { grabChore, openPostings, screenGrabInfo, type ScreenGrabInfo } from "../lib/choreGrabs";
import { loadPictureChoices, pictureFor } from "../lib/kidPictures";
import { forgetScreenCompletion, rememberScreenCompletion, screenCompletionFor, undoScreenChoreCompletion, UNDO_WINDOW_MS } from "../lib/kioskChoreUndo";
import { SCREEN_REQUEST_LIMITS, SlidingWindowLimiter, takeVoiceSlot, type LimitRule } from "../lib/voiceLimits";
import { reminderIsOn } from "../lib/reminders";
import { departureTimeWithSchool, followsSchool, screenCountdowns } from "../lib/departures";
import { loadAnniversary } from "../lib/anniversary";
import { upcomingOccasions } from "../lib/occasions";
import { homeTodayIds } from "../lib/kidHomeToday";
import { homeTodayCounts } from "../lib/kidHomeTodayRules";
import { isMorningRoutine } from "../lib/routineWindowRules";
import { loadSchoolCalendar } from "../lib/schoolCalendars";
import { schoolDayOn } from "../lib/schoolCalendar";
import { hasSchool, offDaysOf, screenRotationDay } from "../lib/schoolRotation";
import { loadReminderRotations } from "../lib/reminderRotations";
import { snowOrColdToday } from "../lib/routineWeather";
import { IDLE_CLOCK_DEFAULT_MINUTES, getIdleClockSettings } from "../lib/kioskIdleClock";
import { resolveKioskBackground } from "../lib/kioskBackgrounds";
import { getDisplaySettings } from "../lib/kioskDisplaySettings";
import { TIMER_ALARM_DEFAULTS, getTimerAlarmSettings } from "../lib/kioskTimerAlarmSettings";
import { getColoringSettings } from "../lib/coloringPages";
import { moneyShown } from "../lib/walletBuckets";
import { frameForScreen, getFramePhoto, getFrameSettings } from "../lib/kioskFrameSettings";
import { getHouseholdTheme } from "../lib/householdThemeSettings";
import { SpotifyError, problemMessage, spotifyConfig } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";
import { getAllowExplicit } from "../lib/kioskMusicSettings";
import { cleanSearchQuery, findMusic } from "../lib/musicSearch";
import { getMusicState, parseMusicCommand, parsePlaceRooms, runMusicCommand } from "../lib/kioskMusic";
import { lastSonosPlace, rememberSonosPlace } from "../lib/lastSonosPlace";
import { reportStaleReadsTo } from "../lib/playbackHold";
import { controlFailedMessage, controlPlayback, controlProblem, type ControlTrace, type PlaybackControl } from "../lib/musicControl";
import { SonosError, sonosConfig, sonosProblemMessage } from "../lib/sonosClient";
import { sonosTokenStore } from "../lib/sonosConnection";
import { getSonosFavorites, playSonosFavorite, reportSpeakerEventsTo } from "../lib/kioskSonos";
import { playIn } from "../lib/playInRooms";
import { getPlaylistPeople } from "../lib/playlistTags";
import { getDefaultPlace } from "../lib/voiceDefaultPlace";
import { storeSpotifySpeakersIn } from "../lib/spotifySpeakerMemory";
import { spotifySpeakerStore } from "../lib/spotifySpeakerStore";
import { didYouMeanFavorite, favoriteMayStandIn, matchFavorite } from "../lib/favoriteMatch";
import { checkExitPin, getExitPinHash } from "../lib/kioskExitPin";
import { cookableKey, cookableMeals } from "../lib/kioskRecipes";
import { addNote, notesNeedMigration, screenBoard } from "../lib/kioskNotes";
import { kioskRoutines } from "../lib/kidRoutines";
import { buildTicker } from "../lib/kioskTickerFeed";

// Enough to tell from Railway's logs why a room couldn't play Spotify.
reportSpeakerEventsTo(info => logger.info(info, "Sonos speakers for Spotify"));
// A Pause or Play kept its state over a late report that said otherwise (lib/playbackHold.ts). Codes only:
// source sonos_cloud / relay / spotify, and the state held. On real speakers this says which report was stale.
reportStaleReadsTo(info => logger.info({ event: "playback_hold", ...info }, "Music control"));
// Remembered Spotify speaker ids survive a deploy (migration 0061; memory alone until it's applied).
storeSpotifySpeakersIn(spotifySpeakerStore);

const router = Router();

/** How long the summary waits on a slow outside service before answering without it. */
const SLOW_SOURCE_WAIT_MS = 3_000;
function withinTime<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<F>(resolve => { timer = setTimeout(() => resolve(fallback), ms); timer.unref?.(); });
  work.catch(() => undefined);
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** How long the summary waits for a Game schedule's first read; a slower one is ready on the next refresh. */
const GAME_SCHEDULE_WAIT_MS = 1_000;

/**
 * Today's next game for the game-time chant (lib/gameChant.ts), or null. Only the team's short
 * name, the sport and the start leave here. Never throws, never logs a title or a match.
 */
async function gameForScreen(settings: TickerSettings | null, family: FamilyEventLike[], schedule: Promise<KioskCalendarEvent[]>, timeZone: string): Promise<GameToday | null> {
  if (!gameChantOn(settings)) return null;
  try {
    return gameToday({ teams: settings.teams, family, schedules: await schedule, now: new Date(), timeZone });
  } catch {
    return null;
  }
}

// Meal plan weeks start Monday everywhere (see CLAUDE.md "Data model gotchas").
function mondayOf(dateOnly: string): string {
  const day = new Date(`${dateOnly}T00:00:00Z`).getUTCDay();
  return addMaintenanceDays(dateOnly, day === 0 ? -6 : 1 - day);
}

router.post("/kiosk/pair", async (req, res) => {
  const key = getPairingKey();
  if (!key) {
    res.status(503).json({ code: "not_configured", error: "The wall screen isn't set up yet. Add KIOSK_PAIRING_KEY (16+ characters) in Railway." });
    return;
  }
  if (pairingLocked()) {
    res.status(429).json({ error: "Too many wrong keys. Wait ten minutes and try again." });
    return;
  }
  if (!keyMatches(req.body?.key, key)) {
    recordPairingFailure();
    res.status(401).json({ error: "That key isn't right." });
    return;
  }
  try {
    const household = await resolveKioskHousehold();
    const cookie = await pairingCookieFor(key, household?.id ?? null, readCookie(req.headers.cookie, KIOSK_COOKIE_NAME));
    res.cookie(KIOSK_COOKIE_NAME, cookie, KIOSK_COOKIE_OPTIONS);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof TooManyScreens) {
      res.status(409).json({ error: "This home already has 10 paired screens. Remove one in Settings → Wall screen → Screens first." });
      return;
    }
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to pair a wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// The wall screen can show household info, check off chores, dismiss today's
// reminders and work the household's Spotify speakers, nothing else.
// Settings and every other change belong in the app, so a stolen or shared
// screen can't do much damage.
router.get("/kiosk/summary", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const today = dateInMaintenanceTimeZone(timeZone);
    const weekStart = mondayOf(today);
    const weekEnd = addMaintenanceDays(weekStart, 6);
    const inThirtyDays = addMaintenanceDays(today, 30);

    const noProperties = scope.propertyIds.length === 0;
    // Tomorrow's meals for Home's "Tomorrow:" line. On a Sunday tomorrow is
    // in next week's plan (weeks start Monday), which `meals` doesn't hold.
    // dayOfWeek is 0 = Sunday, like getUTCDay().
    const tomorrow = addMaintenanceDays(today, 1);
    const tomorrowDow = new Date(`${tomorrow}T00:00:00Z`).getUTCDay();
    const tomorrowWeekStart = mondayOf(tomorrow);
    const nextWeekTomorrow: Promise<Array<{ mealType: string; meal: string }> | null> = noProperties || tomorrowWeekStart === weekStart
      ? Promise.resolve(null)
      : db.select({ mealType: mealPlansTable.mealType, meal: mealPlansTable.meal }).from(mealPlansTable).where(and(
        inArray(mealPlansTable.propertyId, scope.propertyIds),
        eq(mealPlansTable.weekStart, tomorrowWeekStart),
        eq(mealPlansTable.dayOfWeek, tomorrowDow),
      )).orderBy(MEAL_TYPE_ORDER).limit(20)
        .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load tomorrow's meals"); return []; });
    // A daily chore checked off yesterday (by the screen's own clock) is
    // today's chore again from midnight, even if nobody has opened the app's
    // chore list since. Started first and awaited just before chores are
    // read, so it overlaps the other lookups.
    const reopened = noProperties ? Promise.resolve() : Promise.all([
      reopenDueChoresIn(scope.propertyIds, timeZone, (data, message) => req.log.warn(data, message))
        .then(() => undefined, err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't reopen recurring chores"); }),
      // Kids' maintenance jobs follow their tasks (a task done in the app moves its job on; lib/maintenanceKidJobs.ts).
      syncKidJobsIn(scope.householdId, scope.propertyIds)
        .then(() => undefined, err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't bring kids' home jobs up to date"); }),
    ]);
    // Whether the Maintenance tab shows: a home task that isn't finished (routes/kioskMaintenance.ts).
    const maintenanceTab = hasWallMaintenance(scope.propertyIds)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't check for home maintenance"); return false; });

    const feeds = await getKioskFeedConfig(scope.householdId);
    // National Weather Service alerts for the weather place (lib/weatherAlerts.ts, cached; the screen
    // never waits more than 2 s for weather.gov, and a slow read still lands in the cache for next time).
    const weatherAlerts = feeds.location
      ? Promise.race([
        getWeatherAlerts(feeds.location.latitude, feeds.location.longitude),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 2_000).unref()),
      ])
      : Promise.resolve(null);
    // Every calendar but a Game schedule, which only the game-time chant reads (below).
    const calendarSources = calendarsToShow(feeds.calendars);

    const exitPinSet = getExitPinHash(scope.householdId).then(hash => hash !== null);
    const display = getDisplaySettings(scope.householdId);
    // Which bundled face the clocks use (Settings → Wall screen → Clock font); the default on any failure.
    const clockFont = getClockFont(scope.householdId);
    // How the timer-done alarm sounds (Settings → Wall screen → Timer alarm); never takes the summary down.
    const timerAlarm = getTimerAlarmSettings(scope.householdId).catch(() => ({ ...TIMER_ALARM_DEFAULTS }));
    // Whether Kids → Coloring shows (Settings → Wall screen → Coloring pages); off on any failure.
    const coloringPages = getColoringSettings(scope.householdId).then(found => found.enabled, () => false);
    // Whether Kids → Money shows (lib/walletBuckets.ts): buckets switched on and the household uses wallets.
    const money = moneyShown(scope.householdId);
    // The picture frame (Settings → Wall screen → Picture frame): null unless it has a photo and
    // something that brings it up. Never takes the summary down.
    const frame = getFrameSettings(scope.householdId).then(frameForScreen).catch(() => null);
    const theme = getHouseholdTheme(scope.householdId);
    // Kids' points and the rewards they can ask for. Before migration 0058 is
    // applied (or on any failure) the screen just shows no points.
    const points = kioskPoints(scope.householdId)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load wall screen points"); return null; });
    // Grocery requests still waiting for a parent, so a kid can see theirs went through.
    const groceryRequests = db.select({
      id: groceryRequestsTable.id,
      text: groceryRequestsTable.text,
      memberId: groceryRequestsTable.memberId,
    }).from(groceryRequestsTable).where(and(
      eq(groceryRequestsTable.householdId, scope.householdId),
      eq(groceryRequestsTable.status, "pending"),
    )).orderBy(groceryRequestsTable.createdAt).limit(30)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load grocery requests"); return []; });
    // Recess time and school breakfast menus (Settings → Calendar & weather). Like
    // the photo, a problem here never takes the screen down.
    // The school calendar (lib/schoolCalendars.ts): only dates and kinds (no
    // school, late start, early release), yesterday to two weeks ahead; never
    // titles or the link. It decides school days; nothing of it is shown.
    const schoolCalendar = loadSchoolCalendar(scope.householdId, timeZone, addMaintenanceDays(today, -1), addMaintenanceDays(today, 14))
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load the school calendar"); return { days: null, departureRules: {}, rotation: [] }; });
    // Today's school rotation day ("Day 3", 1–6): the school calendar's, else counted from a parent's anchor
    // (lib/schoolRotation.ts). A number only; null when there's nothing to go on.
    const rotationDay = schoolCalendar.then(found => screenRotationDay(scope.householdId, timeZone, today, found.rotation))
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't work out the rotation day"); return null; });
    const school = getSchoolSettings(scope.householdId)
      .then(async settings => ({
        recess: settings.recess,
        // Each kid's recess times (the school morning card), filled in below once the family is loaded.
        settings,
        // This week's school breakfast by day (the Meals tab): food names only.
        menuWeek: settings.menus.length ? await getScreenMenuWeek(settings.menus, weekStart).catch(() => []) : [],
        // Absent when no school calendar is set up (the screen keeps its old rules).
        ...((await schoolCalendar).days ? { days: (await schoolCalendar).days! } : {}),
      }))
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load wall screen school info"); return null; });
    // The news ticker's lines (lib/kioskTickerFeed.ts): null when it's switched off or not ready in time,
    // so Home can size its top band before it draws. Never takes the screen down.
    const ticker = withinTime(buildTicker(scope, timeZone).then(answer => answer.items.length ? { items: answer.items, verseHours: answer.verseHours } : null), SLOW_SOURCE_WAIT_MS, null)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load the wall screen ticker"); return null; });
    // The School morning view (lib/schoolMorningSettings.ts): whether it's on, the parent's start (minutes
    // before the bus, or the older clock time), today's earliest kids' Hatch wake-up ("HH:MM" only, never a device name) and the school
    // breakfast. Hatch and breakfast are read only on weekdays while it's on. Never takes the screen down.
    const weekday = (() => { const day = new Date(`${today}T12:00:00Z`).getUTCDay(); return day >= 1 && day <= 5; })();
    // Garbage and recycling day (stored with the ticker's settings), for the Tomorrow tile's "garbage night".
    // The same settings hold the Sports switch and teams, for the game-time chant.
    const pickupSettings = getTickerSettings(scope.householdId).then(found => found.settings).catch(() => null);
    // A Game schedule (Settings → Calendar & weather), read only while the chant is on, and only to
    // find today's game: never shown, sorted or sent anywhere (lib/kioskFeeds.ts getGameScheduleCalendar).
    const gameSchedule = pickupSettings.then(settings => gameChantOn(settings) && gameSchedules(feeds.calendars).length > 0
      ? getGameScheduleCalendar(gameSchedules(feeds.calendars), GAME_SCHEDULE_WAIT_MS).then(found => found.events)
      : [])
      .catch(() => [] as KioskCalendarEvent[]);
    // Falling snow and rain behind Home (Settings → Wall screen → Snow and rain): one switch, on by default.
    const weatherEffects = getWeatherEffectsEnabled(scope.householdId).catch(() => true);
    // Dimming the tablet's screen under the night clock (Settings → Wall screen → Dim at night; app 11 and later).
    const nightDim = getNightDim(scope.householdId).catch(() => ({ ...NIGHT_DIM_DEFAULTS }));
    // The resting clock (Settings → Wall screen → Resting clock): minutes awake after the last touch. A number only.
    const idleClock = getIdleClockSettings(scope.householdId).catch(() => ({ awakeMinutes: IDLE_CLOCK_DEFAULT_MINUTES }));
    // Today's earliest kids' Hatch wake-up, read at most once per summary (the School morning view's start,
    // and a morning routine's opening: lib/routineWindowRules.ts). Cached for hours (hatchWakeToday).
    let hatchRead: Promise<string | null> | null = null;
    const hatchWakeOnce = () => (hatchRead ??= hatchWakeToday(scope.householdId, today).catch(() => null));
    const schoolMorningInfo = getSchoolMorningSettings(scope.householdId)
      .then(async settings => {
        if (!settings.enabled) return { enabled: false, startTime: settings.startTime, startLeadMin: settings.startLeadMin, hatchWake: null, breakfasts: [] };
        const schoolMenus = (await school)?.settings.menus ?? [];
        const [hatchWake, breakfasts] = await Promise.all([
          weekday ? hatchWakeOnce() : null,
          weekday && schoolMenus.length ? getScreenBreakfasts(schoolMenus, today).catch(() => []) : [],
        ]);
        return { enabled: true, startTime: settings.startTime, startLeadMin: settings.startLeadMin, hatchWake, breakfasts };
      })
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load the school morning"); return null; });
    // The family message board (lib/kioskNotes.ts). Like the photo, a problem here never takes the screen down.
    const notes = screenBoard(scope.householdId)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load the message board"); return { enabled: false, notes: [] }; });
    // Kids' routines today, for Home's "now" strip (lib/kioskNowRoutines.ts on the
    // screen): progress only; Kids → Routines loads the steps itself.
    // `startedAt`: when a kid tapped Start on a day off ("HH:MM"), else null.
    const routines = snowOrColdToday(scope.householdId, today).then(snowOrCold => kioskRoutines(db, scope.householdId, today, snowOrCold))
      .then(list => list.map(routine => ({
        id: routine.id, name: routine.name, kidName: routine.kidName,
        startsAt: routine.startsAt, endsAt: routine.endsAt, finished: routine.finished, startedAt: routine.startedAt,
        done: routine.steps.filter(step => step.done).length, total: routine.steps.length,
      })))
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load kids' routines"); return []; });
    // When today's morning routines open (lib/routineWindowRules.ts): the kids' first Hatch wake-up, read
    // only when a morning routine is on today ("HH:MM" only, never a device name, id or MAC).
    const routineHatchWake = routines.then((list: Array<{ startsAt: string }>) => list.some(routine => isMorningRoutine(routine.startsAt)) ? hatchWakeOnce() : null);
    // Bonus chores a kid can take (lib/choreGrabs.ts).
    const upForGrabs = openPostings(scope.propertyIds, today)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load up-for-grabs chores"); return []; });
    // Chores' and rewards' pictures (lib/kidPictures.ts): a parent's pick, else guessed from the title.
    const pictures = loadPictureChoices(db, scope.householdId)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load chore pictures"); return new Map(); });
    // Kids staying home from school today (migration 0142, routes/homeToday.ts): the screen drops their
    // school morning, bus countdown and Home's chore nag (components/kiosk/homeToday.ts). Ids only.
    const homeToday = homeTodayIds(scope.householdId, today).then(found => found.ids)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load Home today"); return [] as number[]; });
    // The couple's anniversary (migration 0122), for `occasions`; a problem here never takes the screen down.
    const anniversary = loadAnniversary(scope.householdId)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load the anniversary"); return null; });
    await reopened;
    const [members, chores, maintenance, meals, calendar, weather, photo, reminders] = await Promise.all([
      db.select({
        id: familyMembersTable.id,
        name: familyMembersTable.name,
        color: familyMembersTable.color,
        initials: familyMembersTable.avatarInitials,
        role: familyMembersTable.role,
        // Only for `occasions` below, never sent as is.
        birthDate: familyMembersTable.birthDate,
      }).from(familyMembersTable).where(eq(familyMembersTable.householdId, scope.householdId)).orderBy(...KIDS_BY_AGE),
      noProperties ? [] : db.select({
        id: choresTable.id,
        title: choresTable.title,
        assigneeId: choresTable.assigneeId,
        dueDate: choresTable.dueDate,
        frequency: choresTable.frequency,
        points: choresTable.points,
        status: choresTable.status,
        // A kid's up-for-grabs copy: when it was grabbed, for Drop (lib/choreGrabs.ts).
        grabbedFromId: choresTable.grabbedFromId,
        createdAt: choresTable.createdAt,
      }).from(choresTable).where(and(
        inArray(choresTable.propertyId, scope.propertyIds),
        isNull(choresTable.completedAt),
        choreOnScreenBy(today),
      )).orderBy(...screenChoreOrder(today)).limit(SCREEN_CHORE_LIMIT),
      noProperties ? [] : db.select({
        id: maintenanceTasksTable.id,
        title: maintenanceTasksTable.title,
        nextDueDate: maintenanceTasksTable.nextDueDate,
        propertyName: propertiesTable.name,
      }).from(maintenanceTasksTable)
        .leftJoin(propertiesTable, eq(maintenanceTasksTable.propertyId, propertiesTable.id))
        .where(and(
          inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
          lte(maintenanceTasksTable.nextDueDate, inThirtyDays),
          or(ne(maintenanceTasksTable.scheduleType, "one-time"), eq(maintenanceTasksTable.isCompleted, false)),
        ))
        .orderBy(maintenanceTasksTable.nextDueDate).limit(12),
      noProperties ? [] : db.select({
        id: mealPlansTable.id,
        dayOfWeek: mealPlansTable.dayOfWeek,
        mealType: mealPlansTable.mealType,
        meal: mealPlansTable.meal,
        propertyId: mealPlansTable.propertyId,
      }).from(mealPlansTable).where(and(
        inArray(mealPlansTable.propertyId, scope.propertyIds),
        eq(mealPlansTable.weekStart, weekStart),
      )).orderBy(mealPlansTable.dayOfWeek, MEAL_TYPE_ORDER),
      calendarSources.length > 0
        // Work events left out when Settings says "family events only".
        ? getWallScreenCalendar(scope.householdId, calendarSources).catch(() => ({ events: [], errors: calendarSources.map(source => source.label), pending: [] as string[] }))
        : Promise.resolve(null),
      feeds.location ? getKioskWeather(feeds.location.latitude, feeds.location.longitude) : Promise.resolve(null),
      Promise.all([
        db.select({ updatedAt: kioskPhotosTable.updatedAt }).from(kioskPhotosTable)
          .where(eq(kioskPhotosTable.householdId, scope.householdId)).then(rows => rows[0] ?? null),
        db.select({ background: kioskSettingsTable.background }).from(kioskSettingsTable)
          .where(eq(kioskSettingsTable.householdId, scope.householdId)).then(rows => rows[0]?.background ?? null)
          // Before the kiosk_settings migration runs, fall back to the old behaviour.
          .catch(() => null),
      ]).then(([found, background]) => ({ found, background }))
        // A missing photo should never take the whole screen down.
        .catch(() => null),
      db.select().from(kioskRemindersTable).where(and(
        eq(kioskRemindersTable.householdId, scope.householdId),
        eq(kioskRemindersTable.enabled, true),
      )).orderBy(kioskRemindersTable.time)
        // Like the photo: a reminders problem should never take the screen down.
        .catch((err): Array<typeof kioskRemindersTable.$inferSelect> => { req.log.warn({ err }, "Couldn't load wall screen reminders"); return []; }),
    ]);
    // Reminders that repeat on school rotation days (migration 0141; none before it): id → Day mask.
    const reminderRotations = await loadReminderRotations(scope.householdId)
      .catch(err => { req.log.warn({ code: (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code }, "Couldn't load rotation-day reminders"); return new Map<number, number>(); });

    // School-run departures and countdowns (Settings → Wall Screen). Extras:
    // before migration 0092, or on any error, the screen just goes without.
    const [departureRows, countdownRows] = await Promise.all([
      db.select().from(kioskDeparturesTable).where(and(eq(kioskDeparturesTable.householdId, scope.householdId), eq(kioskDeparturesTable.enabled, true)))
        .catch(err => { req.log.warn({ code: (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code }, "Couldn't load departures"); return []; }),
      db.select().from(kioskCountdownsTable).where(and(eq(kioskCountdownsTable.householdId, scope.householdId), gte(kioskCountdownsTable.onDate, today)))
        .catch(err => { req.log.warn({ code: (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code }, "Couldn't load countdowns"); return []; }),
    ]);
    const { days: schoolDays, departureRules: schoolRules } = await schoolCalendar;
    const pictureChoices = await pictures;
    const schoolToday = schoolDays ? schoolDayOn(schoolDays, today).day : null;
    // Today's rotation day for those reminders: only on a school day (the same rule the count uses), else none.
    const reminderRotationDay = reminderRotations.size > 0 && hasSchool(today, offDaysOf(schoolDays)) ? await rotationDay : null;
    // Calendar events a parent marked "count down to this": the next one of each.
    const calendarCountdowns = (calendar?.events ?? []).filter(event => event.countDown).map(event => ({
      id: `calendar:${event.id}`,
      name: event.title,
      date: event.allDay ? event.start.slice(0, 10) : dateInMaintenanceTimeZone(timeZone, new Date(event.start)),
      emoji: null,
      source: "calendar" as const,
    }));

    // A school day by the server's lights: a weekday, not a day off on the school calendar, not Calendar's
    // one-tap "No school today" (homeTodayCounts). Home today and the routines' window both read it.
    const serverSchoolDay = homeTodayCounts({ calendarSchoolDay: schoolDayOn(schoolDays, today).school, departures: departureRows, departureRules: schoolRules, today });
    const memberById = new Map(members.map(member => [member.id, member]));
    const [kidJobChores, grabInfo] = await Promise.all([
      // Which chores are kids' maintenance jobs: Done asks which kid when it's for any kid, and waits for a parent.
      kidJobChoreIds(db, chores.map(chore => chore.id))
        .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load kids' home jobs"); return new Set<number>(); }),
      // Drop on a kid's own grabbed copy: free until when, and what it costs after (lib/choreGrabs.ts; none before 0145).
      screenGrabInfo(scope.householdId, chores)
        .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't load bonus chore drops"); return new Map<number, ScreenGrabInfo>(); }),
    ]);
    // Which meals have a cookbook recipe to cook step by step (wall screen → Meals → Cook).
    const cookable = await cookableMeals(scope.propertyIds, meals)
      .catch(() => new Set<string>());
    res.json({
      householdName: scope.householdName,
      // Which web build this server hands out (lib/webBuildId.ts): when it changes, the screen reloads once idle.
      buildId: webBuildId(),
      // The surname for Home's greeting ("Good morning, Pettersen family"): from the household's name, else the
      // parents' shared last name, else null. Never a first name (lib/familyGreeting.ts).
      familyName: familyGreetingName(scope.householdName, members.filter(member => member.role === "parent").map(member => member.name)),
      // The household's kids, oldest first: chores are grouped in this order,
      // and kids pick their name from it to add a reminder or grocery request.
      kids: members.filter(member => member.role === "child").map(member => ({
        id: String(member.id), name: member.name, color: member.color, initials: member.initials,
      })),
      // Which of those kids are home from school today (a parent's switch in the app), by id.
      // Only on a school day: none on a weekend, a school day off or Calendar's one-tap "No school today" (homeTodayCounts).
      homeToday: serverSchoolDay
        ? await homeToday.then(ids => ids.filter(id => members.some(member => member.id === id && member.role === "child")).map(String))
        : [],
      upForGrabs: (await upForGrabs).map(posting => ({ ...posting, icon: pictureFor(pictureChoices, "chore", posting.title) })),
      routines: await routines,
      // When morning routines open today (lib/routineWindowRules.ts, the same rule on the screen):
      // `schoolDay` is the server's verdict (school calendar and Calendar's one-tap "No school today"),
      // which the screen ANDs with its own isSchoolDay; `hatchWake` is "HH:MM" or null.
      routineDay: { schoolDay: serverSchoolDay, hatchWake: await routineHatchWake },
      // The message board, and who a note can be from (the household's people, oldest first; never pets).
      notes: {
        ...(await notes),
        people: members.filter(member => member.role === "parent" || member.role === "child").map(member => ({
          id: String(member.id), name: member.name, color: member.color, initials: member.initials,
        })),
      },
      groceryRequests: (await groceryRequests).map(request => ({
        id: String(request.id),
        text: request.text,
        // No member: said at the wall screen without a name (migration 0116).
        personName: request.memberId === null ? null : memberById.get(request.memberId)?.name ?? null,
      })),
      today,
      weekStart,
      weekEnd,
      // Plus whether to offer the radar (lib/weatherWear.ts). What to wear is Homie's only, not sent here.
      weather: weather ? withRadar(weather) : null,
      // One-line news ticker on Home (components/kiosk/KioskTicker.tsx): ready-made short lines, or null.
      ticker: await ticker,
      // Active weather alerts, most serious first ("breaking news" on Home); null = none set up or couldn't read.
      weatherAlerts: await weatherAlerts,
      // Each kid's recess times go out as first name, colour and "HH:MM" only, for kids that have one.
      school: await school.then(async found => {
        if (!found) return null;
        const { settings, ...rest } = found;
        const kidRecesses = members.filter(member => member.role === "child").flatMap(member => {
          const { times } = recessTimesFor(settings, member.id);
          return times.length ? [{ name: member.name, color: member.color, times }] : [];
        });
        return { ...rest, kidRecesses, rotationDay: await rotationDay };
      }),
      schoolMorning: await schoolMorningInfo,
      weatherEffects: await weatherEffects,
      nightDim: await nightDim,
      idleClock: await idleClock,
      // Whether leaving the wall screen asks for a PIN (never the PIN itself).
      exitPinSet: await exitPinSet,
      // When the screen is light or dark; it works out sunset itself.
      display: await display,
      // The clocks' and countdowns' font: one of a fixed list of ids ("block", "tall"…), nothing else.
      clockFont: await clockFont,
      // The timer-done alarm: a built-in sound name, volume, seconds it rings, and whether it says "done" first.
      timerAlarm: await timerAlarm,
      // Kids → Coloring is on (never the daily limit or anything else).
      coloringPages: await coloringPages,
      money: await money,
      // The picture frame: after idleMinutes untouched and/or on its schedule, the frame photo (null: never).
      frame: await frame,
      theme: await theme,
      // Changes whenever the photo does, so the screen can cache it by URL.
      background: resolveKioskBackground(photo?.background, !!photo?.found),
      photoVersion: photo?.found ? String(photo.found.updatedAt.getTime()) : null,
      meals: meals.map(({ propertyId, ...meal }) => ({ ...meal, id: String(meal.id), hasRecipe: cookable.has(cookableKey(propertyId, meal.meal)) })),
      // Tomorrow's meals by date, from next week's plan on a Sunday: names and types only.
      tomorrowMeals: (await nextWeekTomorrow ?? (meals as Array<{ dayOfWeek: number; mealType: string; meal: string }>).filter(meal => meal.dayOfWeek === tomorrowDow))
        .map(meal => ({ mealType: meal.mealType, meal: meal.meal })),
      points: await points.then(found => found && {
        kids: found.kids.map(kid => ({ ...kid, initials: memberById.get(Number(kid.memberId))?.initials ?? null })),
        rewards: found.rewards.map(reward => ({ ...reward, icon: pictureFor(pictureChoices, "reward", reward.title) })),
      }),
      chores: chores.map(chore => {
        const assignee = chore.assigneeId ? memberById.get(chore.assigneeId) : undefined;
        return {
          id: String(chore.id),
          title: chore.title,
          icon: pictureFor(pictureChoices, "chore", chore.title),
          assigneeName: assignee?.name ?? null,
          assigneeColor: assignee?.color ?? null,
          assigneeInitials: assignee?.initials ?? null,
          dueDate: chore.dueDate,
          isOverdue: choreIsOverdue(chore, today),
          points: chore.points,
          awaitingApproval: chore.status === "pending",
          // A kids' maintenance job (lib/maintenanceKidJobs.ts): checking it off always waits for a parent.
          ...(kidJobChores.has(chore.id) && { kidJob: true }),
          // Only on a kid's grabbed copy, once migration 0145 is applied: { freeUntil, cost }.
          grab: grabInfo.get(chore.id) ?? null,
        };
      }),
      // The Maintenance tab shows (a yes/no; its list is GET /api/kiosk/maintenance).
      maintenanceTab: await maintenanceTab,
      maintenance: maintenance.map(task => ({
        id: String(task.id),
        title: task.title,
        propertyName: task.propertyName ?? "",
        nextDueDate: task.nextDueDate,
        isOverdue: task.nextDueDate < today,
      })),
      // Today's reminders; the screen itself decides when each one is due. A rotation-day one is here only on a
      // school day whose rotation day it repeats on, as an ordinary reminder.
      reminders: reminders.filter(reminder => reminderIsOn({ ...reminder, rotationDays: reminderRotations.get(reminder.id) ?? 0 }, today, reminderRotationDay)).map(reminder => {
        const member = reminder.familyMemberId ? memberById.get(reminder.familyMemberId) : undefined;
        return {
          id: String(reminder.id),
          title: reminder.title,
          time: reminder.time,
          personName: member?.name ?? null,
          personColor: member?.color ?? null,
          personInitials: member?.initials ?? null,
          doneToday: reminder.lastDoneOn === today,
        };
      }),
      // Today's departures; the screen counts down from its own clock.
      departures: departureRows.flatMap(row => {
        const time = departureTimeWithSchool(row, today, schoolToday, followsSchool(row, schoolRules));
        // Who it's for, in their colours (members since removed are skipped).
        const people = (row.memberIds ?? []).flatMap(id => {
          const member = memberById.get(id);
          return member ? [{ name: member.name, color: member.color ?? null, initials: member.initials ?? null }] : [];
        });
        return time ? [{ id: String(row.id), name: row.name, time, windowMinutes: row.windowMinutes, announce: row.announce, people }] : [];
      }).sort((a, b) => a.time.localeCompare(b.time)),
      // Home's Tomorrow tile (3–10 PM): the first morning departure ("HH:MM", after the school calendar) and whether
      // tomorrow is garbage day ("trash", "trash_recycling" or null). Nothing else about tomorrow is new here.
      tomorrow: {
        morningDeparture: departureRows.flatMap(row => {
          const schoolTomorrow = schoolDays ? schoolDayOn(schoolDays, tomorrow).day : null;
          const time = departureTimeWithSchool(row, tomorrow, schoolTomorrow, followsSchool(row, schoolRules));
          return time && time < "12:00" ? [time] : [];
        }).sort()[0] ?? null,
        pickup: pickupOn(await pickupSettings, tomorrow),
      },
      // Birthdays, the anniversary and holidays in the next 3 days (lib/occasions.ts):
      // first names and the occasion only; an age only on a kid's own birthday.
      occasions: await anniversary.then(found => upcomingOccasions({
        today,
        members: members.map(member => ({ id: member.id, name: member.name, role: member.role, birthDate: member.birthDate ?? null })),
        anniversary: found ? { date: found.date, partnerNames: found.partners.map(partner => partner.name) } : null,
      })).catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't work out occasions"); return []; }),
      // Nearest first, hidden once past: a parent's countdowns and marked calendar events.
      countdowns: screenCountdowns([
        ...countdownRows.map(row => ({ id: `countdown:${row.id}`, name: row.name, date: row.onDate, emoji: row.emoji, source: "countdown" as const })),
        ...calendarCountdowns,
      ], today),
      // The game-time chant: today's next game the family will be home for, as a team's short name,
      // its sport and the start (lib/gameChant.ts). Never a title, an opponent or a calendar.
      game: await gameForScreen(await pickupSettings, calendar?.events ?? [], gameSchedule, timeZone),
      calendar: calendar === null
        ? { configured: false, events: [], failedCalendars: [] }
        // `pending`: still downloading for the first time; the next refresh has them.
        // `needsParent`: a link has failed for hours (lib/connectionHealth.ts); just a yes/no.
        : { configured: true, events: calendar.events, failedCalendars: calendar.errors, pending: calendar.pending, needsParent: failingCalendarCount(calendarSources.map(source => source.url)) > 0 },
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to build kiosk summary");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Checking off a chore from the wall. Paid chores still wait for a parent to
// approve them in the app, so this never moves money by itself.
router.post("/kiosk/chores/:id/complete", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const [chore] = scope.propertyIds.length === 0 ? [] : await db.select({
      assigneeName: familyMembersTable.name,
    }).from(choresTable)
      .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
      .where(and(eq(choresTable.id, id), inArray(choresTable.propertyId, scope.propertyIds), isNull(choresTable.completedAt)));
    if (!chore) {
      res.status(404).json({ error: "That chore is already done or gone." });
      return;
    }
    // The screen's own day, for a chore's start date (none sent: the latest day anywhere; a bad one: refused).
    const choreZone = req.query.timezone === undefined ? null : resolveMaintenanceTimeZone(req.query.timezone);
    if (req.query.timezone !== undefined && !choreZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    // A kids' maintenance job for any kid: who did it (picked at the screen; lib/maintenanceKidJobs.ts).
    const doer = parseKidJobMember(req.body?.memberId);
    if (doer === "bad") {
      res.status(400).json({ error: "Invalid kid" });
      return;
    }
    const result = await markChoreComplete(id, scope, chore.assigneeName ?? "Wall screen", null, "assignee",
      choreZone ? dateInMaintenanceTimeZone(choreZone) : undefined, doer);
    if (result.kind === "missing") {
      res.status(404).json({ error: "That chore is already done or gone." });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({ error: result.error, ...("code" in result && result.code ? { code: result.code } : {}) });
      return;
    }
    // A plain chore can be undone from this screen for a few seconds (lib/kioskChoreUndo.ts); a paid one waits for a parent.
    const undoable = result.status === "approved" && result.chore.rewardCents === 0 && !!result.chore.completedAt;
    if (undoable) rememberScreenCompletion(scope.householdId, scope.screen?.id ?? null, id, result.chore.completedAt!);
    res.json({ ok: true, status: result.status, pointsEarned: result.pointsEarned, undoMs: undoable ? UNDO_WINDOW_MS : 0 });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to complete chore from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Undo for a chore this screen just checked off (lib/kioskChoreUndo.ts): only
// its own completion from the last few seconds, only while that is still the
// chore's latest, never a paid chore, and only once. The points go back
// through the ledger's own reversal.
router.post("/kiosk/chores/:id/undo", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const screenId = scope.screen?.id ?? null;
    const completedAt = screenCompletionFor(scope.householdId, screenId, id);
    if (!completedAt) {
      res.status(409).json({ error: "Too late to undo. A parent can take it back in the app." });
      return;
    }
    // Forgotten before the write, so two quick taps can't both get here.
    forgetScreenCompletion(scope.householdId, screenId, id);
    const result = await undoScreenChoreCompletion(db, { householdId: scope.householdId, propertyIds: scope.propertyIds, choreId: id, completedAt });
    if (result.kind !== "ok") {
      res.status(409).json({ error: "Too late to undo. A parent can take it back in the app." });
      return;
    }
    // The "did … at the wall screen" item stays in Activity; say it was undone.
    await recordActivity({
      householdId: scope.householdId,
      kind: "chore.undone",
      actor: result.assigneeId ? { memberId: result.assigneeId, label: null } : WALL_SCREEN,
      target: result.title,
      detail: "at the wall screen",
    });
    res.json({ ok: true, pointsTakenBack: result.points });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to undo a chore from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A kid asking for a reward at the screen. This spends nothing: a parent
// approves (which spends the points) or declines it in the signed-in app.
// Refused unless the kid's points, less what they've already asked for, cover
// it; a few waiting requests per kid and a daily cap per household.
router.post("/kiosk/rewards/:id/request", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const rewardId = Number(req.params.id);
    const memberId = Number(req.body?.memberId);
    if (!Number.isInteger(rewardId) || rewardId <= 0 || !Number.isInteger(memberId) || memberId <= 0) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const result = await requestReward(db, { householdId: scope.householdId, memberId, rewardId, source: "screen" });
    switch (result.kind) {
      case "ok":
        if (!result.already) {
          await recordActivity({ householdId: scope.householdId, kind: "request.reward", actor: { memberId, label: null }, target: result.request.title });
        }
        res.json({ ok: true, already: result.already, title: result.request.title, cost: result.request.cost });
        return;
      case "missing":
        res.status(404).json({ error: "That reward isn't on the list anymore." });
        return;
      case "notEnough":
        res.status(409).json({ error: `Not enough stars yet: ${result.available} of ${result.cost}.` });
        return;
      case "tooManyPending":
        res.status(409).json({ error: "You already have a few waiting. Ask a parent to look at those first." });
        return;
      case "dailyLimit":
        res.status(429).json({ error: "That's enough asking for today. Try again tomorrow." });
        return;
    }
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to request a reward from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A kid adds their own reminder for today or tomorrow. Plain words only,
// moderated, and shares voice's allowance of 10 new reminders a day; parents
// see and remove them in Settings.
router.post("/kiosk/kid-reminders", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone);
    const memberId = Number(req.body?.memberId);
    if (!timeZone || !Number.isInteger(memberId) || memberId <= 0) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const result = await addKidReminder({
      householdId: scope.householdId,
      memberId,
      title: req.body?.title,
      day: req.body?.day,
      time: req.body?.time,
      today: dateInMaintenanceTimeZone(timeZone),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    await recordActivity({ householdId: scope.householdId, kind: "reminder.kid", actor: { memberId, label: null }, target: result.title, detail: result.onDate });
    res.status(201).json({ ok: true, id: String(result.id), onDate: result.onDate, title: result.title });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to add a kid's reminder from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A kid takes an "up for grabs" bonus chore: they get their own copy, due
// today, to check off like any chore. Taking a spot moves no points; checking
// the copy off earns them as usual (paid ones wait for a parent).
router.post("/kiosk/chores/:id/grab", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const postingId = Number(req.params.id);
    const memberId = Number(req.body?.memberId);
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone);
    if (!Number.isInteger(postingId) || postingId <= 0 || !Number.isInteger(memberId) || memberId <= 0 || !timeZone) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeVoiceSlot(SCREEN_REQUEST_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "Slow down a little and try again in a minute." });
      return;
    }
    const result = await grabChore({
      householdId: scope.householdId,
      propertyIds: scope.propertyIds,
      postingId,
      memberId,
      today: dateInMaintenanceTimeZone(timeZone),
    });
    if (result.kind === "missing") { res.status(404).json({ error: "That one's gone." }); return; }
    if (result.kind === "notKid") { res.status(404).json({ error: "Pick your name again." }); return; }
    if (result.kind === "already") { res.status(409).json({ error: "You already took this one." }); return; }
    if (result.kind === "full") { res.status(409).json({ error: "Someone beat you to it." }); return; }
    if (result.kind === "tooMany") { res.status(409).json({ error: "That's 3 bonus chores already. Finish one first." }); return; }
    // Anyone at the screen can tap a kid's name, so say where it happened (like a screen check-off).
    await recordActivity({ householdId: scope.householdId, kind: "chore.grabbed", actor: { memberId, label: null }, target: result.title, detail: "at the wall screen" });
    res.status(201).json({ ok: true, choreId: String(result.choreId), title: result.title });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to grab a chore from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A kid asks for something on the grocery list. It waits for a parent in the
// app; nothing is added to a real list from here.
router.post("/kiosk/grocery-requests", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = Number(req.body?.memberId);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const result = await requestGroceryItem({ householdId: scope.householdId, memberId, text: req.body?.text });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    await recordActivity({ householdId: scope.householdId, kind: "request.grocery", actor: { memberId, label: null }, target: result.text, groupKey: "asks" });
    res.status(201).json({ ok: true, id: String(result.id), text: result.text });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to add a grocery request from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A note on the family message board, left at the screen (lib/kioskNotes.ts).
// memberId null means "Someone". The text passes moderation before it's
// saved; never log it.
router.post("/kiosk/notes", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    // null/absent = "Someone"; otherwise a plain positive id (a number or digits), within Postgres's integer.
    const rawMember = req.body?.memberId;
    const memberId = rawMember === null || rawMember === undefined ? null
      : typeof rawMember === "number" || (typeof rawMember === "string" && /^\d{1,10}$/.test(rawMember)) ? Number(rawMember) : NaN;
    if (memberId !== null && (!Number.isInteger(memberId) || memberId <= 0 || memberId > 2_147_483_647)) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const result = await addNote({ householdId: scope.householdId, memberId, text: req.body?.text });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ ok: true, note: result.note });
  } catch (err) {
    if (notesNeedMigration(err)) {
      res.status(503).json({ error: "The message board isn't ready yet. Ask a parent." });
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to add a note from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Tapping "Done" on a reminder at the screen. This only hides it for the
// rest of the day; changing reminders still happens in the signed-in app.
router.post("/kiosk/reminders/:id/done", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = Number(req.params.id);
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone);
    if (!Number.isInteger(id) || !timeZone) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const today = dateInMaintenanceTimeZone(timeZone);
    const updated = await db.update(kioskRemindersTable)
      .set({ lastDoneOn: today })
      .where(and(eq(kioskRemindersTable.id, id), eq(kioskRemindersTable.householdId, scope.householdId)))
      .returning({ id: kioskRemindersTable.id });
    if (updated.length === 0) {
      res.status(404).json({ error: "That reminder is gone." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to mark reminder done from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Leaving the wall screen for the app's home page, when a household admin set
// an exit PIN. A right PIN unlocks nothing on the server: the app still needs
// its own sign-in. Wrong tries are limited per household.
// Tries per household and server-wide, on top of the 5-miss lock.
const EXIT_PIN_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(600, 24 * 60 * 60 * 1000), perHousehold: false },
];

router.post("/kiosk/exit-pin", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    if (!takeVoiceSlot(EXIT_PIN_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "Too many tries. Wait a minute." });
      return;
    }
    const result = await checkExitPin(scope.householdId, req.body?.pin);
    if (result === "ok") { res.json({ ok: true }); return; }
    if (result === "locked") { res.status(429).json({ error: "Too many wrong PINs. Try again in 15 minutes." }); return; }
    if (result === "not_set") { res.status(404).json({ error: "No exit PIN is set. Set one in HomeHub Settings → Wall screen." }); return; }
    res.status(401).json({ error: "That PIN isn't right." });
  } catch (err) {
    req.log.error({ err }, "Failed to check the wall screen exit PIN");
    res.status(500).json({ error: "Internal server error" });
  }
});

// "Give stars": a parent gives a kid a few points at the screen. The exit
// PIN comes with every give and is checked here (same misses and lock as
// Exit); limits and the daily total are in lib/kioskStars.ts. Never log the PIN.
router.post("/kiosk/give-stars", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const result = await giveStars(scope.householdId, {
      memberId: req.body?.memberId, memberIds: req.body?.memberIds, stars: req.body?.stars, reason: req.body?.reason, pin: req.body?.pin,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    for (const memberId of result.memberIds) {
      await recordActivity({
        householdId: scope.householdId, kind: "points.given", actor: WALL_SCREEN,
        subjectMemberId: memberId, count: result.stars, target: result.reason,
      });
    }
    res.status(201).json({ ok: true, stars: result.stars, leftToday: result.leftToday });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to give stars from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Music: the screen is a remote for the household's Spotify speakers. It sees
// what's playing and can play, pause, skip, change volume and pick a speaker
// or one of the household's playlists. Nothing that changes the account.
// Spotify problems come back as 200 with a `problem` so the screen can say
// what's wrong; they never affect the rest of the wall screen.

// The screen polls every few seconds; whose playlists are and the default
// place change only in Settings, so they're read at most every 30 s.
const MUSIC_EXTRAS_FRESH_MS = 30_000;
const musicExtrasCache = new Map<number, { at: number; value: Promise<{ people: Map<string, string[]>; defaultPlace: string | null }> }>();
function musicExtras(householdId: number) {
  const cached = musicExtrasCache.get(householdId);
  if (cached && Date.now() - cached.at < MUSIC_EXTRAS_FRESH_MS) return cached.value;
  const value = Promise.all([getPlaylistPeople(householdId), getDefaultPlace(householdId)])
    .then(([people, defaultPlace]) => ({ people, defaultPlace }))
    .catch(() => ({ people: new Map<string, string[]>(), defaultPlace: null }));
  musicExtrasCache.set(householdId, { at: Date.now(), value });
  return value;
}

router.get("/kiosk/music", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const config = spotifyConfig();
  if (!config) {
    res.json({ problem: "not_set_up", message: "Spotify isn't set up for this screen yet.", nowPlaying: null, speakers: [], playlists: [] });
    return;
  }
  const [{ error, ...state }, people, defaultPlace] = await Promise.all([
    getMusicState(scope.householdId, config, spotifyTokenStore),
    musicExtras(scope.householdId).then(extras => extras.people),
    musicExtras(scope.householdId).then(extras => extras.defaultPlace),
  ]);
  if (error?.problem === "unavailable") req.log.warn({ err: error.message }, "Spotify unavailable for the wall screen");
  res.json({
    problem: error?.problem ?? null,
    message: error ? problemMessage(error.problem) : null,
    ...state,
    // Whose each playlist is (first names only), for the screen's "Holden's", "Daphne's"… filter.
    playlists: state.playlists.map(playlist => ({ ...playlist, people: playlist.people ?? people.get(playlist.id) ?? [] })),
    // Where music goes when nothing is playing and the screen hasn't picked a place (Settings → Voice).
    defaultPlace,
  });
});

// Search: songs, artists, albums and playlists, with explicit songs left out
// unless a household admin allows them. Limited per household (lib/musicSearch.ts).
router.get("/kiosk/music/search", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const query = cleanSearchQuery(req.query.q);
  if (!query) {
    res.status(400).json({ error: "Type something to search for." });
    return;
  }
  const config = spotifyConfig();
  if (!config) {
    res.json({ problem: "not_set_up", message: "Spotify isn't set up for this screen yet.", results: null });
    return;
  }
  const allowExplicit = await getAllowExplicit(scope.householdId);
  try {
    // The Music tab shows the best match first, the way voice would pick it: an explicit song's clean
    // version (marked clean), or no Top result when it has none (lib/musicSearch.ts findMusic).
    const found = await findMusic(scope.householdId, query, null, allowExplicit, config, spotifyTokenStore);
    if (found.cleanVersion !== "n/a") req.log.info({ event: "music_search", cleanVersion: found.cleanVersion }, "Music search");
    res.json({ problem: null, message: null, allowExplicit, results: found.results, top: found.best });
  } catch (err) {
    const known = err instanceof SpotifyError ? err.problem : "unavailable";
    if (known === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Spotify search failed");
    res.json({ problem: known, message: problemMessage(known), allowExplicit, results: null });
  }
});

// Expected Spotify problems (Premium, no speaker, outage…) answer 200 with
// ok: false, so the screen's console doesn't fill with errors while it polls.
router.post("/kiosk/music/:action", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const command = parseMusicCommand(String(req.params.action), req.body);
  if (!command) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const config = spotifyConfig();
  const roomIds = parsePlaceRooms(req.body);
  if (roomIds === undefined || (roomIds && command.kind !== "play" && command.kind !== "play_item")) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  // Pause, resume, skip and volume go to what's really playing: a Sonos group
  // playing by itself (started from the Sonos app) gets them through Sonos (lib/musicControl.ts).
  const control: PlaybackControl | null = command.kind === "pause" || command.kind === "next" || command.kind === "previous" ? { kind: command.kind }
    : command.kind === "volume" ? { kind: "volume", percent: command.percent }
    : command.kind === "shuffle" ? { kind: "shuffle", on: command.on }
    : command.kind === "repeat" ? { kind: "repeat", mode: command.mode }
    : command.kind === "play" && !command.playlistId && !command.deviceId && !roomIds ? { kind: "play" }
    : null;
  const sonosForControl = control ? sonosConfig() : null;
  // The screen's copy of where Play goes back to, for when this server forgot it (a deploy or restart
  // while the music was paused). Only fills an empty memory; room ids only, checked like roomIds.
  if (control && (control.kind === "play" || control.kind === "pause") && lastSonosPlace(scope.householdId).length === 0) {
    const hinted = parsePlaceRooms({ roomIds: (req.body as Record<string, unknown> | undefined)?.lastRoomIds });
    if (hinted) rememberSonosPlace(scope.householdId, hinted);
  }
  if (control && (config || sonosForControl)) {
    const sonos = sonosForControl;
    const trace: ControlTrace = {};
    try {
      const source = await controlPlayback(scope.householdId, control, {
        spotify: config ? { config, store: spotifyTokenStore } : null,
        sonos: sonos ? { config: sonos, store: sonosTokenStore } : null,
      }, trace);
      if (control.kind === "volume") forgetDuck(scope.householdId);
      // One line per control, codes only (no titles, rooms or names): where it went, why, and how it ended.
      req.log.info({ event: "music_control", action: control.kind, via: trace.via ?? source.via, why: trace.why ?? null, outcome: trace.outcome ?? "ok", relay: trace.relay ?? false }, "Music control");
      res.json({ ok: true, via: source.via, ...(source.playModes ? { playModes: source.playModes } : {}) });
    } catch (err) {
      req.log.warn({ event: "music_control", action: control.kind, via: trace.via ?? null, why: trace.why ?? null, outcome: controlProblem(err) }, "Music control");
      const plain = controlFailedMessage(control, err);
      if (err instanceof SonosError) {
        res.json({ ok: false, problem: err.problem, error: plain ?? sonosProblemMessage(err.problem) });
        return;
      }
      const known = err instanceof SpotifyError ? err.problem : "unavailable";
      res.json({ ok: false, problem: known, error: plain ?? problemMessage(known) });
    }
    return;
  }
  if (!config) {
    res.json({ ok: false, problem: "not_set_up", error: "Spotify isn't set up for this screen yet." });
    return;
  }
  // One line per play request from the screen, like voice's: where it was aimed and how it ended. Codes only.
  const playStarted = Date.now();
  const logPlay = (route: "rooms" | "spotify", why: string) => {
    if (command.kind !== "play" && command.kind !== "play_item") return;
    req.log.info({
      event: "music_request", source: "screen", action: command.kind === "play" && !command.playlistId ? "control:play" : "music.playlist",
      place: roomIds ? "named" : command.deviceId ? "named" : "active", route, outcome: why.startsWith("ok") ? "ok" : "failed", why, ms: Date.now() - playStarted,
    }, "Music request");
  };
  if (roomIds && (command.kind === "play" || command.kind === "play_item")) {
    // Sonos rooms: the same play as voice and the app's Music page (lib/playInRooms.ts).
    const sonos = sonosConfig();
    if (!sonos) {
      logPlay("rooms", "sonos:not_set_up");
      res.json({ ok: false, problem: "not_set_up", error: "Sonos isn't set up for this screen yet." });
      return;
    }
    const allowExplicit = await getAllowExplicit(scope.householdId);
    const result = await playIn({
      householdId: scope.householdId,
      spotify: { config, store: spotifyTokenStore },
      sonos: { config: sonos, store: sonosTokenStore },
      allowExplicit,
    }, roomIds, command);
    if (result.ok) {
      logPlay("rooms", `ok:${result.how}`);
      res.json({ ok: true, roomNames: result.roomNames });
      return;
    }
    if (result.problem === "unavailable") req.log.warn("Couldn't play in Sonos rooms");
    if (result.problem === "spotify_not_found" && favoriteMayStandIn(command, allowExplicit)) {
      // Spotify can't reach the room: the household's Sonos Favorite of the same name, if there is one
      // (never for a song while explicit is off: it could be the explicit original).
      const name = command.kind === "play" && command.playlistId
        ? (await getMusicState(scope.householdId, config, spotifyTokenStore).catch(() => null))?.playlists.find(item => item.id === command.playlistId)?.name ?? null
        : typeof req.body?.name === "string" ? req.body.name.slice(0, 100) : null;
      const favorites = await getSonosFavorites(scope.householdId, sonos, sonosTokenStore).catch(() => []);
      const found = name ? matchFavorite(name, favorites) : { kind: "none" as const };
      if (found.kind === "match") {
        try {
          await playSonosFavorite(scope.householdId, roomIds, found.item, sonos, sonosTokenStore);
          logPlay("rooms", "ok:sonos_favorite");
          res.json({ ok: true, sonosFavorite: found.item.name });
          return;
        } catch (favoriteErr) {
          res.json({ ok: false, problem: "spotify_not_found", error: sonosProblemMessage(favoriteErr instanceof SonosError ? favoriteErr.problem : "unavailable") });
          return;
        }
      }
      if (found.kind === "ambiguous") {
        res.json({ ok: false, problem: "spotify_not_found", error: didYouMeanFavorite(found.options) });
        return;
      }
    }
    logPlay("rooms", `${result.from}:${result.problem}`);
    res.json({ ok: false, problem: result.problem, error: result.reply });
    return;
  }
  try {
    const allowExplicit = command.kind === "play_item" || command.kind === "play" ? await getAllowExplicit(scope.householdId) : false;
    await runMusicCommand(scope.householdId, command, config, spotifyTokenStore, allowExplicit);
    // Set by hand: voice mustn't later put its old volume back (only once it worked).
    if (command.kind === "volume" || command.kind === "transfer") forgetDuck(scope.householdId);
    logPlay("spotify", "ok:spotify");
    res.json({ ok: true });
  } catch (err) {
    const known = err instanceof SpotifyError ? err.problem : "unavailable";
    logPlay("spotify", `spotify:${known}`);
    if (known === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Spotify command failed");
    else req.log.warn({ action: command.kind, problem: `spotify:${known}` }, "Music command failed");
    res.json({ ok: false, problem: known, error: problemMessage(known) });
  }
});

// The picture frame's photo. Read-only, paired screens only, like /kiosk/photo.
router.get("/kiosk/frame-photo", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const found = await getFramePhoto(scope.householdId);
    if (!found) {
      res.status(404).end();
      return;
    }
    // The screen asks for ?v=<frame.photoVersion>, so a new photo gets a new URL.
    res.set({ "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
    res.type(found.mimeType).send(found.photo);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load kiosk frame photo");
    res.status(500).end();
  }
});

router.get("/kiosk/photo", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const [photo] = await db.select({ mimeType: kioskPhotosTable.mimeType, bytes: kioskPhotosTable.bytes })
      .from(kioskPhotosTable).where(eq(kioskPhotosTable.householdId, scope.householdId));
    if (!photo) {
      res.status(404).end();
      return;
    }
    // The screen asks for ?v=<photoVersion>, so a new photo gets a new URL.
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.type(photo.mimeType).send(photo.bytes);
  } catch (err) {
    req.log.error({ err }, "Failed to load kiosk photo");
    res.status(500).end();
  }
});

export default router;
