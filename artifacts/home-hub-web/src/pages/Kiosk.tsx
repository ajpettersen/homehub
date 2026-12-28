import { WeatherEffect } from "@/components/kiosk/KioskWeatherEffect";
import { applyClockFont } from "@/lib/kioskClockFonts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noteScreenTab } from "@/lib/kioskMic";
import { CalendarDays, Baby, Home, Music, Smile, UtensilsCrossed, Volume2, WifiOff, Wrench, type LucideIcon } from "lucide-react";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { isWallScreenApp, signOut } from "@/lib/wallScreen";
import { kioskAudioLocked, unlockKioskAudio } from "@/lib/kioskAudio";
import { applyTheme } from "@/lib/themes";
import { kioskIsDark } from "@/lib/kioskTheme";
import { timerAlarmFrom } from "@/lib/kioskTimerAlarm";
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import { KioskModeBar } from "@/components/kiosk/KioskModeBar";
import { useAnyKioskPinPad } from "@/components/kiosk/useKioskPinPad";
import { KIOSK_NAV } from "@/components/kiosk/kioskSizes";
import { useKioskFullscreen } from "@/components/kiosk/useKioskFullscreen";
import { useTabletBatteryReport } from "@/components/kiosk/useTabletBatteryReport";
import { ReminderAlerts, activeReminders, useReminderAnnouncements, type KioskReminder } from "@/components/kiosk/KioskReminders";
import { KioskCooking } from "@/components/kiosk/KioskCooking";
import { MAX_TIMERS, TimerAlarm, TimerFocus, TimerStrip, useKioskTimers } from "@/components/kiosk/KioskTimers";
import { VoiceButton, VoiceSheet, useKioskVoice } from "@/components/kiosk/KioskVoice";
import { WakeIndicator, useWakeWord, wakeLabel, withFakeWake } from "@/components/kiosk/KioskWake";
import { MusicTab, useQuickMusic } from "@/components/kiosk/KioskMusic";
import { activeDeparture } from "@/components/kiosk/departureTimes";
import { CountdownStrip, DeparturePill, DepartureTakeover } from "@/components/kiosk/KioskDepartures";
import { kioskCameraOpen, loadKioskCameras, useKioskCameras } from "@/components/kiosk/KioskCameraView";
import { useKioskThermostats } from "@/components/kiosk/KioskThermostats";
import { useKioskFantasy } from "@/components/kiosk/KioskFantasy";
import { BabysitterTab, useKioskBabysitter } from "@/components/kiosk/KioskBabysitter";
import { todayChoresFirst, withRecentlyDone } from "@/components/kiosk/kidChoreColumns";
import { CalendarTab } from "@/components/kiosk/KioskCalendar";
import { canPlayInThisBrowser, useWebPlayback } from "@/components/music/useWebPlayback";
import { SchoolMorningView } from "@/components/kiosk/KioskSchoolMorningView";
import { allMorningRoutinesDone, inMorningWindow, morningKids, schoolMorningShowing, schoolMorningWindow, verseHours, verseShowing } from "@/components/kiosk/schoolMorningView";
import { NOBODY_HOME, choresForHome, departuresForSchool, homeToday, kidsForSchool, routinesForSchool, summaryRoutinesForSchool } from "@/components/kiosk/homeToday";
import { KioskPopups, useOpenPopups } from "@/components/kiosk/KioskPopups";
import { RELOADED_AT_KEY, newBuildOut, runningBuild, shouldReloadForBuild, talkWasUsed } from "@/lib/kioskVersionReload";
import { swallowGhostTaps } from "@/lib/kioskGhostTap";
import { idleBackToHome, tapTab } from "@/components/kiosk/kioskTabReset";
import { doorbellPopups, leavePopups, printerPopups, rainPopups, routinePopups, thermostatPopups, vacuumPopups, type PopupItem } from "@/lib/kioskPopups";
import { useKioskDoorbell } from "@/components/kiosk/useKioskDoorbell";
import { useKioskPrinter } from "@/components/kiosk/useKioskPrinter";
import { nudgeKioskVacuum, useKioskVacuumPoll, useKioskVacuums } from "@/components/kiosk/useKioskVacuum";
import { openKioskCamera } from "@/components/kiosk/KioskCameraView";
import { KioskTabBoundary } from "@/components/kiosk/KioskTabBoundary";
import { tickerItems } from "@/components/kiosk/KioskTicker";
import { KioskFrame, useFrameSleep } from "@/components/kiosk/KioskFrame";
import { frameScheduledNow, inNightClockHours } from "@/lib/kioskFrame";
import { nightDimFrom } from "@/lib/kioskNight";
import { setWallNightSetting } from "@/lib/wallAppNight";
import type { KidsSection } from "@/components/kiosk/KioskKids";
import { DotLabels, dotLabels } from "@/components/kiosk/personDots";
import { AvatarNamesContext, idsByName } from "@/lib/memberAvatars";
import { useKioskRoutines, withStartedAt } from "@/components/kiosk/KioskRoutines";
import type { RoutineDay } from "@/lib/routineWindow";
import { KioskStarBurst } from "@/components/kiosk/KioskStarBurst";
import { KioskGameStage } from "@/components/kiosk/KioskGameStage";
import { ReadyCelebration } from "@/components/kiosk/KioskReadyCelebration";
import { celebrateStars, noteTap } from "@/lib/kioskCelebrate";
import { cheer } from "@/lib/kioskCheers";
import { useKioskCheers } from "@/components/kiosk/useKioskCheers";
import { useKioskGameChant } from "@/components/kiosk/useKioskGameChant";
import { useKioskNews } from "@/components/kiosk/useKioskNews";
import { publishHypeFamily } from "@/components/kiosk/kioskGameHypePlayer";
import { hypeFamily } from "@/lib/kioskGameHype";
import { listenForKioskErrors, setCrashReportTab } from "@/lib/kioskCrashReport";
import { isSchoolDay } from "@/components/kiosk/kioskSchool";
import type { KioskChore, KioskSummary, Tab } from "@/components/kiosk/kioskTypes";
import { useNow, GLASS, useScreenShape, PagedList } from "@/components/kiosk/kioskLayout";
import { type ChoreActions, ChoreActionsContext, UNDO_SHOW_MS } from "@/components/kiosk/KioskChoreRow";
import { Backdrop, backdropIsPhoto } from "@/components/kiosk/KioskBackdrop";
import { photoGlassVars } from "@/lib/kioskGlass";
import { TopBar } from "@/components/kiosk/KioskTopBar";
import { ExitContext, HoldToExit } from "@/components/kiosk/KioskHoldToExit";
import { NightClock } from "@/components/kiosk/KioskNightClock";
import { KioskIdleClock, useIdleClock } from "@/components/kiosk/KioskIdleClock";
import { awakeMinutesOf } from "@/lib/kioskIdleClock";
import { activeWeatherAlerts } from "@/components/kiosk/weatherAlerts";
import { ExitPinPad } from "@/components/kiosk/KioskExitPinPad";
import { Notice, PairingScreen } from "@/components/kiosk/KioskPairing";
import { HOME_GAP } from "@/components/kiosk/kioskHomeFit";
import { type HomePending, morningTileLine } from "@/components/kiosk/KioskHomeTileRow";
import { HOME_FEEDS_WAIT_MS, HomeTab } from "@/components/kiosk/KioskHomeTab";
import { choresLeftToday } from "@/components/kiosk/KioskHomeToday";
import { KidsTab } from "@/components/kiosk/KioskKidsTab";
import { MealsTab } from "@/components/kiosk/KioskMealsTab";
import { MaintenanceTab } from "@/components/kiosk/KioskMaintenanceTab";

type LoadState =
  | { kind: "loading" }
  | { kind: "needsPairing"; message?: string }
  | { kind: "notConfigured" }
  | { kind: "error"; message: string }
  | { kind: "ready"; summary: KioskSummary };

const REFRESH_MS = 60_000;
/** While a calendar is still downloading (right after a server restart), check back sooner. */
const PENDING_REFRESH_MS = 10_000;
const BACK_TO_HOME_MS = 2 * 60_000;
const NO_REMINDERS: KioskReminder[] = [];
const NIGHT_PEEK_MS = 2 * 60_000;
/** Tab bar buttons: tall with the label under the icon, or one slim row on a short window (wide enough for both side by side). */
const NAV_BUTTON = KIOSK_NAV.button;
const NAV_ICON = KIOSK_NAV.icon;

const TABS: Array<{ id: Tab; label: string; Icon: LucideIcon }> = [
  { id: "home", label: "Home", Icon: Home },
  { id: "calendar", label: "Calendar", Icon: CalendarDays },
  { id: "kids", label: "Kids", Icon: Smile },
  { id: "meals", label: "Meals", Icon: UtensilsCrossed },
  { id: "music", label: "Music", Icon: Music },
  // Only while the household has home maintenance tasks (KioskMaintenanceTab.tsx). After Music, so no tab moves.
  // Soft hyphens: on a phone-narrow tab bar it breaks "Mainte-nance" rather than being cut.
  { id: "maintenance", label: "Main\u00ADte\u00ADnance", Icon: Wrench },
  // Only while a parent has the Babysitter tab switched on (People → Babysitter info).
  // Last, so switching it on never moves the tabs the kids know by place (family survey, 2026-12-15).
  { id: "sitter", label: "Sitter", Icon: Baby },
];

// The School morning view: the day it was left with Home, and the day it last popped up (so a reload doesn't pop it again).
const MORNING_AWAY_KEY = "homehub.kiosk.schoolMorning.away";
const MORNING_POPPED_KEY = "homehub.kiosk.schoolMorning.popped";
function readMorningDay(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeMorningDay(key: string, day: string | null): void {
  try { if (day) localStorage.setItem(key, day); else localStorage.removeItem(key); } catch { /* blocked: it just pops up again after a reload */ }
}

const SAVED_SUMMARY_KEY = "homehub-kiosk-last-summary";
const SAVED_SUMMARY_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * The last summary this paired screen loaded, so a restart shows the house at
 * once while the fresh one loads. Only today's, and at most 12 hours old; it's
 * the same data the screen already shows, and it's dropped when the screen is
 * un-paired.
 */
function readSavedSummary(): KioskSummary | null {
  try {
    const raw = localStorage.getItem(SAVED_SUMMARY_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { savedAt?: number; summary?: KioskSummary };
    if (!saved.summary || typeof saved.savedAt !== "number" || Date.now() - saved.savedAt > SAVED_SUMMARY_MAX_AGE_MS) return null;
    const today = new Date().toLocaleDateString("en-CA");
    return saved.summary.today === today ? saved.summary : null;
  } catch {
    return null;
  }
}

function saveSummary(summary: KioskSummary): void {
  try { localStorage.setItem(SAVED_SUMMARY_KEY, JSON.stringify({ savedAt: Date.now(), summary })); } catch { /* full or blocked: just load normally next time */ }
}

function forgetSavedSummary(): void {
  try { localStorage.removeItem(SAVED_SUMMARY_KEY); } catch { /* nothing to do */ }
}

/**
 * True when this browser is also signed in to HomeHub (a parent's computer or
 * phone), never on the wall tablet, which pairing signs out. Only then does
 * the screen offer a way back to the app: on the tablet, "Exit" would just
 * strand the kids on a sign-in page.
 */
function useSignedInToApp(): { signedIn: boolean; checks: number } {
  const [signedIn, setSignedIn] = useState(false);
  // Counts answers that said "signed in", so the wall app's sign-out runs again after one that failed.
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const check = () => fetch("/api/auth/session", { credentials: "include", cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<{ signedIn?: boolean }> : { signedIn: false })
      .then(body => {
        if (cancelled) return;
        setSignedIn(body.signedIn === true);
        if (body.signedIn === true) setChecks(count => count + 1);
      })
      .catch(() => undefined);
    void check();
    const timer = window.setInterval(() => void check(), 5 * 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  return { signedIn, checks };
}

/**
 * A link ending in #key=… pairs without typing. The part after # is never sent
 * to the server or logged. It's taken out of the address bar at once, when the
 * page opens and when only the # part changes in an open tab (hashchange), and
 * kept in memory only for the pairing screen.
 */
function useKeyFromLink(): { key: string } | null {
  const [linkKey, setLinkKey] = useState<{ key: string } | null>(null);
  useEffect(() => {
    const take = () => {
      const key = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("key");
      if (!key) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      setLinkKey({ key });
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  return linkKey;
}

export default function Kiosk() {
  const linkKey = useKeyFromLink();
  const [state, setState] = useState<LoadState>(() => {
    const saved = readSavedSummary();
    return saved ? { kind: "ready", summary: saved } : { kind: "loading" };
  });
  const { signedIn: sessionInThisBrowser, checks: sessionChecks } = useSignedInToApp();
  // The wall screen app is always the wall tablet: a HomeHub sign-in there (left over from pairing, or a
  // parent who signed in some other way) is signed out, and "Back to HomeHub" never shows to the kids,
  // not even for the moment before that sign-out lands. Nothing on the screen changes, so no reload
  // either (that reload made the screen draw twice on start).
  // Only once the screen is paired: the pairing screen does its own pair-then-sign-out, and signing out
  // underneath it would make that pairing fail.
  const signedInToApp = sessionInThisBrowser && !isWallScreenApp();
  const pairedScreen = state.kind === "ready";
  useEffect(() => {
    if (!pairedScreen || !sessionInThisBrowser || !isWallScreenApp()) return;
    // Again on every check that still finds the session (every 5 minutes), so a failed sign-out doesn't stick.
    void signOut();
  }, [pairedScreen, sessionInThisBrowser, sessionChecks]);
  // Not on a parent's computer: full screen there would just get in the way.
  const goFullscreen = useKioskFullscreen(!signedInToApp);
  // The wall screen app's battery temperature, for parents' heat alert (shows nothing here).
  useTabletBatteryReport(pairedScreen && isWallScreenApp());
  const shape = useScreenShape();
  // Lives here, not in the Music tab, so music on this computer keeps playing
  // when someone switches tabs. Nothing loads until "Play on this computer".
  const webPlayback = useWebPlayback(() => undefined);
  const canPlayHere = signedInToApp && canPlayInThisBrowser();
  const [tab, setTab] = useState<Tab>("home");
  /** Bumped to draw the current tab again from its top view (its own button tapped again, or the screen left alone). */
  const [tabReset, setTabReset] = useState(0);
  // Which section the Kids tab shows. Kept while the screen is in use (a kid
  // checking scores isn't sent back to Chores on every tab switch); going back
  // to Home after a while untouched resets it to Chores.
  const [kidsSection, setKidsSection] = useState<KidsSection>("chores");
  /** Home's "+N more" opened Chores for this kid; their column is marked (KioskChoresTab.tsx). */
  const [choreFocus, setChoreFocus] = useState<{ name: string | null; at: number } | null>(null);
  // A day Home's "+N more" asked Calendar to show (its page), or null for Calendar's own first page.
  const [calendarFocus, setCalendarFocus] = useState<string | null>(null);
  // Leaving Calendar forgets it: the tab bar opens Calendar on its usual page.
  useEffect(() => { if (tab !== "calendar") setCalendarFocus(null); }, [tab]);
  // Crashes go to the server log: which tab, and errors that escape React.
  // Set while rendering (a plain assignment), so a crash on the first draw
  // already knows its tab. Kids names its section ("kids-teams"): the log
  // takes only letters and hyphens.
  setCrashReportTab(tab === "kids" ? `kids-${kidsSection}` : tab);
  useEffect(() => listenForKioskErrors(), []);
  // Home's own feeds live here, so going back to Home shows what's known at once (polling music only on Home).
  const homeMusic = useQuickMusic(state.kind === "ready" && tab === "home");
  const { data: homeThermostats, reload: reloadThermostats } = useKioskThermostats();
  const { cameras: homeCameras, loading: camerasLoading } = useKioskCameras();
  const firstThermostats = useRef(homeThermostats);
  // Paired just now (it mounted before pairing, when it couldn't load): ask again at once.
  const wasReady = useRef(state.kind === "ready");
  useEffect(() => {
    if (state.kind === "ready" && !wasReady.current) { reloadThermostats(); void loadKioskCameras(true); }
    wasReady.current = state.kind === "ready";
  }, [state.kind, reloadThermostats]);
  // A feed that doesn't answer (offline, not set up) stops holding its slot after a while.
  const [homeFeedsWaited, setHomeFeedsWaited] = useState(false);
  useEffect(() => {
    if (state.kind !== "ready" || homeFeedsWaited) return;
    const timer = window.setTimeout(() => setHomeFeedsWaited(true), HOME_FEEDS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [state.kind, homeFeedsWaited]);
  const homePending: HomePending = {
    music: !homeMusic.loaded && !homeFeedsWaited,
    thermostats: homeThermostats === firstThermostats.current && !homeFeedsWaited,
    cameras: camerasLoading && !homeFeedsWaited,
  };
  // For the anonymous wake numbers in the voice log (which tab the name was said on; Kids by section, as before).
  useEffect(() => noteScreenTab(tab === "kids" ? (kidsSection === "grocery" ? "chores" : kidsSection) : tab), [tab, kidsSection]);
  // Guided cooking for one of this week's meals (read-only; its timers are the screen's own).
  const [cooking, setCooking] = useState<{ id: string; meal: string } | null>(null);
  const fantasy = useKioskFantasy(tab === "kids" && kidsSection === "teams");
  const babysitter = useKioskBabysitter(tab === "sitter");
  const maintenanceTab = state.kind === "ready" && !!state.summary.maintenanceTab;
  const tabs = TABS.filter(t => (t.id !== "sitter" || babysitter.on) && (t.id !== "maintenance" || maintenanceTab));
  const readySummary = state.kind === "ready" ? state.summary : null;
  const schoolToday = useMemo(() => !!readySummary && isSchoolDay(readySummary.today, readySummary.calendar.events, readySummary.school), [readySummary]);
  // When morning routines open today (lib/routineWindow.ts, the rule the server checks ticks with): on a day off
  // (no school by this screen's isSchoolDay, or by the server's: the school calendar and Calendar's one-tap "No
  // school today") a morning routine opens only with the kids' first Hatch wake-up or a kid's Start.
  const routineSchoolDay = schoolToday && readySummary?.routineDay?.schoolDay !== false;
  const routineHatch = readySummary?.routineDay?.hatchWake ?? readySummary?.schoolMorning?.hatchWake ?? null;
  const routineDay = useMemo<RoutineDay>(() => ({ schoolDay: routineSchoolDay, hatchWake: routineHatch }), [routineSchoolDay, routineHatch]);
  // Kids' sections: Teams once a parent set up fantasy teams, Grocery when there are kids to ask.
  const routines = useKioskRoutines(state.kind === "ready", routineDay);
  const kidsSections: KidsSection[] = ["chores", ...(routines.routines.length ? ["routines" as const] : []), ...(state.kind === "ready" && state.summary.money ? ["money" as const] : []), ...(fantasy.configured ? ["teams" as const] : []), ...(state.kind === "ready" && state.summary.kids?.length ? ["grocery" as const] : [])];
  const kidsSectionShown: KidsSection = kidsSections.includes(kidsSection) ? kidsSection : "chores";
  // Switched off (or its time ran out) while open: back to Home.
  useEffect(() => { if (tab === "sitter" && !babysitter.on) setTab("home"); }, [tab, babysitter.on]);
  useEffect(() => { if (tab === "maintenance" && state.kind === "ready" && !maintenanceTab) setTab("home"); }, [tab, state.kind, maintenanceTab]);
  const [offline, setOffline] = useState(false);
  const [peekUntil, setPeekUntil] = useState(0);
  const now = useNow(15_000);
  // School morning (components/kiosk/schoolMorningView.ts): on school mornings a view takes Home's place,
  // from the earlier of the kids' first Hatch wake-up and the parent's start time until the bus has gone. Home leaves it for the day; a tile brings it back.
  // Home today (components/kiosk/homeToday.ts): kids a parent marked as staying home from school. Their
  // column, bus, morning routine and Home's chore nag leave the school morning; everyone else's stays.
  const home = useMemo(() => readySummary ? homeToday({
    kids: readySummary.kids, homeToday: readySummary.homeToday, routines: routines.routines, schoolDay: schoolToday,
    recessNames: (readySummary.school?.kidRecesses ?? []).filter(kid => kid.times.length).map(kid => kid.name),
  }) : NOBODY_HOME, [readySummary, routines.routines, schoolToday]);
  const schoolDepartures = useMemo(() => departuresForSchool(readySummary?.departures, home), [readySummary, home]);
  const { mark: markRoutineStep, reload: reloadRoutines, start: startRoutine, day: routinesDay } = routines;
  const schoolRoutines = useMemo(() => ({ routines: routinesForSchool(routines.routines, home), day: routinesDay, mark: markRoutineStep, start: startRoutine, reload: reloadRoutines }), [routines.routines, routinesDay, markRoutineStep, startRoutine, reloadRoutines, home]);
  const morningWindow = useMemo(() => readySummary && !home.everyone ? schoolMorningWindow({
    config: readySummary.schoolMorning,
    schoolDay: schoolToday,
    departures: schoolDepartures ?? [],
  }) : null, [readySummary, home.everyone, schoolDepartures, schoolToday]);
  const morningDay = readySummary?.today ?? "";
  const [morningAwayOn, setMorningAwayOn] = useState<string | null>(() => readMorningDay(MORNING_AWAY_KEY));
  const morningOn = inMorningWindow(morningWindow, now);
  const morningShowing = schoolMorningShowing(morningWindow, now, morningDay, morningAwayOn);
  // The same window as two times today, for Home's time tile (Today before it, Tonight after it).
  const morningSpan = useMemo(() => {
    if (!morningWindow || !morningDay) return null;
    const at = (minutes: number) => { const date = new Date(`${morningDay}T00:00:00`); date.setMinutes(minutes); return date; };
    return { start: at(morningWindow.start), end: at(morningWindow.end) };
  }, [morningWindow, morningDay]);
  // "Everyone's ready!": the kids with a morning routine, with their ids for photos.
  const readyKids = useMemo(() => {
    const kids = readySummary?.kids ?? [];
    return morningKids(kidsForSchool(kids, home), schoolRoutines.routines).filter(column => column.routine).map(column => {
      const kid = kids.find(item => item.name === column.name);
      return { id: kid?.id ?? null, name: column.name, color: column.color, initials: kid?.initials ?? null };
    });
  }, [readySummary, schoolRoutines.routines, home]);
  const leaveMorning = () => { setMorningAwayOn(morningDay); writeMorningDay(MORNING_AWAY_KEY, morningDay); };
  const openMorning = () => { setMorningAwayOn(null); writeMorningDay(MORNING_AWAY_KEY, null); setTab("home"); };
  // When the window opens the screen goes to Home (where the view is), once a day: tapping away isn't undone.
  useEffect(() => {
    if (!morningShowing || readMorningDay(MORNING_POPPED_KEY) === morningDay) return;
    writeMorningDay(MORNING_POPPED_KEY, morningDay);
    setTab("home");
  }, [morningShowing, morningDay]);
  // The bus countdown opening during the School morning view: on the view (its own big countdown and every
  // kid's routine), not the full-screen countdown over another tab, which would hide the last steps (family
  // survey, 2026-12-15). Once per departure, so a tap away afterwards stays away.
  const busKey = morningShowing && readySummary ? activeDeparture(schoolDepartures ?? [], now)?.key ?? null : null;
  const busShownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!busKey || busShownFor.current === busKey) return;
    busShownFor.current = busKey;
    setTab("home");
  }, [busKey]);
  const loadedDay = useRef<string | null>(null);
  const lastTouch = useRef(Date.now());
  /** The last real touch, 0 until the first (the picture frame's schedule doesn't count the page loading as one). */
  const lastTap = useRef(0);
  const timeZone = useMemo(() => getResolvedTimeZone(), []);
  const { timers, start: startTimer, remove: removeTimer, adjust: adjustTimer } = useKioskTimers();
  // The timer shown big (TimerFocus), by id; closes when that timer is gone.
  const [openTimer, setOpenTimer] = useState<string | null>(null);
  useEffect(() => {
    if (openTimer && !timers.some(timer => timer.id === openTimer)) setOpenTimer(null);
  }, [openTimer, timers]);
  const [pinPadOpen, setPinPadOpen] = useState(false);
  // Any PIN pad on the screen (exit, Give stars, a thermostat change): the exit one is known here a render early.
  const anyPinPad = useAnyKioskPinPad();
  const pinUp = pinPadOpen || anyPinPad;
  const closePinPad = useCallback(() => setPinPadOpen(false), []);
  // Reminders tapped Done here, hidden right away before the next refresh confirms it.
  const [doneHere, setDoneHere] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/kiosk/summary?timezone=${encodeURIComponent(timeZone)}`, { cache: "no-store" });
      if (response.status === 401) {
        forgetSavedSummary();
        setState({ kind: "needsPairing" });
        return;
      }
      if (response.status === 503) {
        const body = await response.json().catch(() => null) as { code?: string; error?: string } | null;
        if (body?.code === "not_configured") { forgetSavedSummary(); setState({ kind: "notConfigured" }); return; }
        throw new Error(body?.error ?? "Server said 503");
      }
      if (!response.ok) throw new Error(`Server said ${response.status}`);
      const summary = await response.json() as KioskSummary;
      // A new day is a good moment to pick up any new version of the app.
      if (loadedDay.current && loadedDay.current !== summary.today) {
        window.location.reload();
        return;
      }
      loadedDay.current = summary.today;
      saveSummary(summary);
      setOffline(false);
      setState({ kind: "ready", summary });
    } catch (error) {
      // Keep showing the last good data if the connection blips.
      setOffline(true);
      setState(current => current.kind === "ready" ? current : { kind: "error", message: error instanceof Error ? error.message : "Couldn't load" });
    }
  }, [timeZone]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("online", onVisible); };
  }, [load]);

  // Right after a server restart calendars take a while to download; until
  // they're in, check every few seconds instead of every minute.
  const calendarPending = state.kind === "ready" && (state.summary.calendar.pending?.length ?? 0) > 0;
  useEffect(() => {
    if (!calendarPending) return;
    const timer = window.setInterval(() => void load(), PENDING_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [calendarPending, load]);

  // Keep the display from sleeping while it is showing the dashboard.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = async () => {
      try { lock = (await navigator.wakeLock?.request("screen")) ?? null; } catch { /* not supported or denied */ }
    };
    void request();
    const onVisible = () => { if (document.visibilityState === "visible") void request(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); void lock?.release(); };
  }, []);

  // Wander off to another tab and the screen finds its own way back to Home.
  const idleResetFor = useRef<number | null>(null);
  useEffect(() => {
    // Home too: an open view there (the thermostats) closes, once per quiet spell.
    const timer = window.setInterval(() => {
      if (!idleBackToHome(Date.now(), lastTouch.current, idleResetFor.current, BACK_TO_HOME_MS)) return;
      idleResetFor.current = lastTouch.current;
      setTab("home"); setKidsSection("chores"); setTabReset(count => count + 1);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);
  /** A tab button: another tab opens; the tab you're on goes back to its top view (a sub-view is never a trap). */
  const selectTab = (id: Tab) => {
    // From another tab, Home goes back to the School morning view while it's on; on the view itself, the
    // Home button means Home: it leaves the view for the day (Home's tile brings it back).
    if (id === "home" && tab === "home" && morningShowing) leaveMorning();
    const next = tapTab({ tab, reset: tabReset }, id);
    if (next.sameTab) {
      if (id === "kids") setKidsSection("chores");
      if (id === "calendar") setCalendarFocus(null);
      setThermostatsWanted(false);
    }
    setTab(next.tab);
    setTabReset(next.reset);
  };

  // For the version reload only (lib/kioskVersionReload.ts): a tap on an open Talk isn't use of the screen
  // (closing a false wake is one), an answer is. Listening for a follow-up, only its button is Talk.
  const lastUsed = useRef(Date.now());
  const talkOpen = useRef<"no" | "sheet" | "button">("no");
  const touch = (target?: EventTarget | null) => {
    lastTouch.current = Date.now();
    lastTap.current = lastTouch.current;
    const onTalk = talkOpen.current === "sheet" || (talkOpen.current === "button" && target instanceof Element && !!target.closest("[data-kiosk-talk]"));
    if (!onTalk) lastUsed.current = lastTouch.current;
  };

  // Chores checked off here moments ago: they stay where they were, with Undo, for UNDO_SHOW_MS.
  const [recentDone, setRecentDone] = useState<Array<{ chore: KioskChore; index: number; until: number }>>([]);
  useEffect(() => {
    if (!recentDone.length) return;
    const next = Math.min(...recentDone.map(item => item.until));
    const timer = window.setTimeout(() => setRecentDone(list => list.filter(item => item.until > Date.now())), Math.max(0, next - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [recentDone]);

  /** Checks a chore off, then refreshes. Returns a message if it didn't work. */
  const completeChore = useCallback(async (chore: KioskChore, memberId?: string): Promise<string | null> => {
    const index = state.kind === "ready" ? Math.max(0, state.summary.chores.findIndex(item => item.id === chore.id)) : 0;
    try {
      // memberId: who did a kids' home job any kid may do ("Who did it?", KioskWhoDidIt.tsx).
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(chore.id)}/complete?timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`,
        memberId ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memberId }) } : { method: "POST" });
      const body = await response.json().catch(() => null) as { error?: string; undoMs?: number; pointsEarned?: number } | null;
      if (!response.ok) {
        await load();
        return body?.error ?? "Couldn't save that. Try again.";
      }
      // Stars earned now (a paid chore's come with a parent's approval): they fly from the Done button.
      if ((body?.pointsEarned ?? 0) > 0) celebrateStars({ kidName: chore.assigneeName, stars: body!.pointsEarned! });
      cheer({ name: chore.assigneeName, stars: body?.pointsEarned ?? 0 });
      // A plain chore: Undo for a few seconds (a paid one waits for a parent, so the server says 0).
      if ((body?.undoMs ?? 0) > 0) {
        const until = Date.now() + Math.min(UNDO_SHOW_MS, body!.undoMs! - 3_000);
        setRecentDone(list => [...list.filter(item => item.chore.id !== chore.id), { chore, index, until }]);
      }
      await load();
      return null;
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load, state]);

  /** Takes back a chore checked off here moments ago (POST /api/kiosk/chores/:id/undo). */
  const undoChore = useCallback(async (id: string): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(id)}/undo`, { method: "POST" });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setRecentDone(list => list.filter(item => item.chore.id !== id));
      await load();
      return response.ok ? null : body?.error ?? "Couldn't undo that.";
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load]);
  const choreActions = useMemo<ChoreActions>(() => ({
    complete: completeChore, undo: undoChore, recent: new Set(recentDone.map(item => item.chore.id)),
    kids: state.kind === "ready" ? state.summary.kids : undefined,
  }), [completeChore, undoChore, recentDone, state]);

  /** Marks a reminder done for today, then refreshes. Returns a message if it didn't work. */
  const completeReminder = useCallback(async (id: string): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/reminders/${encodeURIComponent(id)}/done`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: timeZone }),
      });
      if (!response.ok && response.status !== 404) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        return body?.error ?? "Couldn't save that. Try again.";
      }
      setDoneHere(current => new Set(current).add(id));
      void load();
      return null;
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load, timeZone]);

  /**
   * Opens a tab, or a section of Kids: "calendar", "kids/teams". Voice and
   * Home's "now" strip use it. `strict`: a section this screen doesn't have
   * opens nothing; otherwise Kids opens on its last section.
   */
  const openTarget = (target: string, strict = false) => {
    const [nextTab, part] = target.split("/") as [Tab, string | undefined];
    if (!tabs.some(item => item.id === nextTab)) return;
    // "calendar/2026-12-14": the Calendar page with that day.
    if (nextTab === "calendar") {
      lastTouch.current = Date.now();
      setCalendarFocus(part && /^\d{4}-\d{2}-\d{2}$/.test(part) ? part : null);
      setTab("calendar");
      return;
    }
    const section = part as KidsSection | undefined;
    const known = !!section && kidsSections.includes(section);
    if (section && !known && strict) return;
    lastTouch.current = Date.now();
    if (known) setKidsSection(section!);
    setTab(nextTab);
  };

  const voice = useKioskVoice({
    timeZone,
    timerControls: { timers, start: startTimer, remove: removeTimer, adjust: adjustTimer, max: MAX_TIMERS },
    // A voice command may have moved the vacuum: its pop-up asks once more, a few seconds on.
    onChanged: () => { void load(); nudgeKioskVacuum(); },
    // After a voice command, show what it did (music, chores…), if this screen has that tab.
    // A section this screen doesn't have (fantasy off): stay put rather than land somewhere else.
    onShowTab: next => openTarget(next, true),
  });
  talkOpen.current = voice.phase.kind === "idle" ? "no" : "followUp" in voice.phase && voice.phase.followUp !== undefined ? "button" : "sheet";
  const talkUsed = talkWasUsed(voice.phase);
  useEffect(() => { if (talkUsed) lastUsed.current = Date.now(); }, [talkUsed]);
  // Hearing its name opens Talk, like tapping it. Not while Talk or any PIN pad is up.
  const ringing = timers.some(timer => timer.endsAt <= now.getTime());
  // While an answer is up (or being said) the name still works: it interrupts and starts over.
  const voiceBusy = voice.phase.kind === "starting" || voice.phase.kind === "listening" || voice.phase.kind === "thinking";
  const [wakeNoteSpace, setWakeNoteSpace] = useState(0);
  // A ringing timer and its name said: the alarm goes quiet for that conversation
  // ("stop" there ends it; otherwise it rings on when the conversation is over).
  const [alarmHushed, setAlarmHushed] = useState(false);
  useEffect(() => {
    if (alarmHushed && (voice.phase.kind === "idle" || !ringing)) setAlarmHushed(false);
  }, [alarmHushed, voice.phase.kind, ringing]);
  const stopRinging = useCallback(() => {
    const at = Date.now();
    timers.filter(timer => timer.endsAt <= at).forEach(timer => removeTimer(timer.id));
  }, [timers, removeTimer]);
  const wake = withFakeWake(useWakeWord({
    busy: voiceBusy || pinUp,
    paired: state.kind === "ready",
    ringing,
    // "Stop" (or "turn it off") while it rings: the ringing timers end, nothing is sent anywhere.
    onStop: stopRinging,
    onWake: () => {
      if (ringing) setAlarmHushed(true);
      void voice.listen();
    },
  }));

  const serverReminders = state.kind === "ready" ? state.summary.reminders ?? NO_REMINDERS : NO_REMINDERS;
  const reminders = useMemo(
    () => serverReminders.map(reminder => doneHere.has(reminder.id) ? { ...reminder, doneToday: true } : reminder),
    [serverReminders, doneHere],
  );
  const dueReminders = useMemo(() => activeReminders(reminders, now), [reminders, now]);
  useReminderAnnouncements(dueReminders, now, state.kind === "ready" ? state.summary.today : "");
  const dueReminderIds = useMemo(() => new Set(dueReminders.map(reminder => reminder.id)), [dueReminders]);
  // The game-time chant (lib/kioskGameChant.ts): five minutes before one of the household's teams plays (and the family
  // is home for it), a pop-up, claps and a short chant, once per game. It waits while Talk is open, a timer rings,
  // cooking or a PIN pad is up (and behind any overlay, a camera, quiet hours or locked sound).
  // The family news (lib/kioskNewsShow.ts, every morning from the kids' routine time): from this load's own summary only, never the saved or offline one.
  const news = useKioskNews({
    summary: !offline && readySummary && loadedDay.current === readySummary.today ? readySummary : null, now, schoolDay: schoolToday, everyoneHome: home.everyone,
    departures: schoolDepartures ?? [], routines: routines.routines,
  });
  const gameChant = useKioskGameChant(readySummary?.game, !!readySummary, voice.phase.kind !== "idle" || ringing || !!cooking || pinUp, news);
  // The hype opens with the family's starting lineup.
  useEffect(() => { publishHypeFamily(hypeFamily(readySummary?.kids, readySummary?.people, readySummary?.familyName)); }, [readySummary?.kids, readySummary?.people, readySummary?.familyName]);
  // Pop-ups (components/kiosk/KioskPopups.tsx): someone at the door, a thermostat alert, a routine starting, "leave by", rain on the way,
  // a game about to start. Someone at the door goes first: it's the one that can't wait (the parents' doorbell watch saw it).
  const doorbell = useKioskDoorbell(!!readySummary);
  // The vacuum cleaning (components/kiosk/useKioskVacuum.ts): never asked in the night clock's hours or while hidden.
  useKioskVacuumPoll(!!readySummary && !inNightClockHours(now.getHours()));
  const vacuum = useKioskVacuums();
  // A 3D print that just finished: one pop-up, never in the night clock's hours.
  const finishedPrint = useKioskPrinter(!!readySummary && !inNightClockHours(now.getHours()));
  const popupItems = useMemo<PopupItem[]>(() => readySummary ? [
    ...doorbellPopups(doorbell),
    ...thermostatPopups(homeThermostats),
    ...leavePopups(readySummary.calendar.events, now),
    // Ahead of routines and rain: only two show at once, and while the chant
    // plays its pop-up is how to stop it (UI review, PR #295).
    ...gameChant.popups,
    ...routinePopups(summaryRoutinesForSchool(withStartedAt(readySummary.routines, routines.routines), home), now, readySummary.today, routineDay),
    ...printerPopups(finishedPrint),
    ...rainPopups(readySummary.weather, now),
    ...vacuumPopups(vacuum),
  ] : [], [readySummary, homeThermostats, now, doorbell, home, routines.routines, routineDay, gameChant.popups, vacuum, finishedPrint]);
  // A tapped thermostat pop-up opens the thermostats on Home.
  /** A thermostat pop-up was tapped: Home opens its thermostats view, then says so (so drawing Home again never reopens it). */
  const [thermostatsWanted, setThermostatsWanted] = useState(false);
  const openPopup = (item: PopupItem) => {
    if (item.kind === "thermostat") { setTab("home"); setThermostatsWanted(true); }
    else if (item.kind === "routine") openTarget("kids/routines");
    // Only a doorbell a parent allowed on the wall screen has a key; the view route checks it again.
    else if (item.kind === "doorbell" && item.cameraKey) openKioskCamera(item.cameraKey);
  };
  // The household's colour theme (Settings → Look & feel), same as the app.
  const themeId = state.kind === "ready" ? state.summary.theme : undefined;
  useEffect(() => { applyTheme(themeId); }, [themeId]);
  // The wall screen's font (Settings → Wall screen → Font); until the summary says, the one this screen wore last.
  const clockFontId = state.kind === "ready" ? state.summary.clockFont : undefined;
  useEffect(() => { applyClockFont(clockFontId); }, [clockFontId]);
  // Settings → Wall screen → Dim at night, handed to the wall app (lib/wallAppNight.ts); the night clock says when.
  const nightDim = nightDimFrom(state.kind === "ready" ? state.summary.nightDim : undefined);
  useEffect(() => { setWallNightSetting({ enabled: nightDim.enabled, level: nightDim.level }); }, [nightDim.enabled, nightDim.level]);

  // The picture frame: one photo in a mat, after a while untouched and/or on a schedule (lib/kioskFrame.ts).
  // Anything that has to stay on screen keeps it away and wakes it.
  const frame = state.kind === "ready" ? state.summary.frame ?? null : null;
  // A frame photo that won't load: the dashboard (and at night the night clock) instead of an empty mat.
  const [brokenFrame, setBrokenFrame] = useState<string | null>(null);
  const frameUsable = frame && brokenFrame !== frame.photoVersion ? frame : null;
  const nightHours = inNightClockHours(now.getHours());
  const frameBlocked = dueReminders.length > 0 || timers.length > 0 || voice.phase.kind !== "idle" || !!cooking || pinUp || !!openTimer;
  const { asleep: frameAsleep, wake: wakeFrame } = useFrameSleep({ frame: frameUsable, blocked: frameBlocked, lastTouch: lastTap, night: nightHours });
  // Waking shows Home, not whatever tab was left open.
  useEffect(() => {
    if (!frameAsleep) return;
    setTab("home");
    setKidsSection("chores");
  }, [frameAsleep]);
  // A new deploy (summary.buildId changed): reload to pick it up, but only when nobody is using the screen
  // (lib/kioskVersionReload.ts): no ringing timer, Talk, camera, PIN pad, cooking or pop-up, and 2 minutes unused.
  const runningBuildId = useRef<string | null>(null);
  runningBuildId.current = runningBuild(runningBuildId.current, readySummary?.buildId);
  const popupsUp = useOpenPopups(popupItems, now).length > 0;
  // The resting clock (lib/kioskIdleClock.ts): outside the morning view and the night clock, after
  // Settings → Wall screen → Resting clock's minutes untouched. Anything time-bound keeps it away and wakes it.
  const { asleep: idleAsleep, wake: wakeIdle } = useIdleClock({
    enabled: !!readySummary,
    // A weather warning (only on Home's banner) keeps it awake for as long as it lasts.
    blocked: frameBlocked || popupsUp || ringing || activeWeatherAlerts(readySummary?.weatherAlerts, now).length > 0,
    lastTouch: lastTap,
    awakeMinutes: awakeMinutesOf(readySummary?.idleClock?.awakeMinutes),
    night: nightHours,
    // The whole school-morning window, also after the view was left for the day: kids are still getting ready.
    morning: morningOn,
    frameIdle: !!frameUsable && frameUsable.idleMinutes > 0,
  });
  // Like the frame: waking shows Home, at its top view.
  useEffect(() => {
    if (!idleAsleep) return;
    setTab("home");
    setKidsSection("chores");
    setTabReset(count => count + 1);
  }, [idleAsleep]);
  const newBuildSince = useRef<number | null>(null);
  useEffect(() => {
    if (!newBuildOut(runningBuildId.current, readySummary?.buildId)) newBuildSince.current = null;
    else newBuildSince.current ??= Date.now();
    let lastReloadAt: number | null = null;
    try { const saved = Number(localStorage.getItem(RELOADED_AT_KEY)); lastReloadAt = Number.isFinite(saved) && saved > 0 ? saved : null; } catch { /* blocked */ }
    const reload = shouldReloadForBuild({
      running: runningBuildId.current, latest: readySummary?.buildId,
      busy: { timerRinging: ringing, talking: voice.phase.kind !== "idle", cameraOpen: kioskCameraOpen(), pinPadOpen: pinUp, cooking: !!cooking, popupUp: popupsUp || dueReminders.length > 0 },
      lastUsed: lastUsed.current, outSince: newBuildSince.current, now: now.getTime(), lastReloadAt,
    });
    if (!reload) return;
    try { localStorage.setItem(RELOADED_AT_KEY, String(Date.now())); } catch { /* blocked: the cooldown is then per page */ }
    window.location.reload();
  }, [readySummary?.buildId, now, ringing, voice.phase.kind, pinUp, cooking, popupsUp, dueReminders.length]);
  // Homie's cheers for a chore checked off or a routine finished here (lib/kioskCheers.ts).
  useKioskCheers(state.kind === "ready", state.kind === "ready" ? state.summary.today : "", voice.phase.kind !== "idle");

  if (state.kind === "loading") return <BrandedSplash wall label="Getting the house ready…" />;
  if (state.kind === "needsPairing") return <PairingScreen initialMessage={state.message} onPaired={() => { swallowGhostTaps(document); void load(); }} linkKey={linkKey} />;
  if (state.kind === "notConfigured") {
    return (
      <Notice title="This screen isn't set up yet">
        <p>Add a screen key to HomeHub, then reload this page.</p>
        <p>In Railway, add a variable named <strong>KIOSK_PAIRING_KEY</strong> with a long secret (16 or more characters).</p>
      </Notice>
    );
  }
  if (state.kind === "error") return <Notice title="Can't reach HomeHub"><p>{state.message}. Trying again in a minute.</p></Notice>;

  // The School morning view can start before 6 (an early Hatch wake): it wins over the night clock.
  const isNight = inNightClockHours(now.getHours()) && !morningShowing;
  // A reminder or timer wakes the screen up, even at night.
  // So does talking to it: the clock never takes over mid-sentence.
  // A camera view (opened by voice or the Cameras tile) keeps it away too, so the video isn't dimmed.
  // During the picture frame's scheduled hours the frame replaces the night clock.
  const frameHours = !!frameUsable && frameScheduledNow(frameUsable.schedule, now);
  if (isNight && !frameHours && now.getTime() > peekUntil && dueReminders.length === 0 && timers.length === 0 && voice.phase.kind === "idle" && !cooking && !kioskCameraOpen()) {
    return <NightClock now={now} onWake={() => { unlockKioskAudio(); setPeekUntil(Date.now() + NIGHT_PEEK_MS); }} />;
  }

  // Departures without the kids at home (Home today); every tab, the pill and the takeover read these.
  const summary = { ...state.summary, reminders, chores: todayChoresFirst(withRecentlyDone(state.summary.chores, recentDone), state.summary.today), departures: schoolDepartures, routines: withStartedAt(state.summary.routines, routines.routines) };
  // Home doesn't nag a kid at home about their chores or morning routine (Kids → Chores and Routines still have them).
  const homeSummary = home.names.size === 0 ? summary : {
    ...summary,
    chores: choresForHome(summary.chores, home),
    routines: summaryRoutinesForSchool(summary.routines, home),
    school: summary.school ? { ...summary.school, kidRecesses: summary.school.kidRecesses && kidsForSchool(summary.school.kidRecesses, home) } : summary.school,
  };
  // So Home's Today never says "All done" while a kid at home still has chores.
  const choresSetAside = homeSummary === summary ? 0 : choresLeftToday(summary.chores, summary.today).length - choresLeftToday(homeSummary.chores, summary.today).length;
  const soundOff = kioskAudioLocked() && (reminders.length > 0 || timers.length > 0);
  // Settings → Wall screen → Light & dark; automatic is dark from sunset to sunrise.
  const isDark = kioskIsDark(summary.display, now, summary.weather ? summary.weather.isDay : null);
  // Settings → Wall screen → Timer alarm; today's loud beeps until a parent picks something else.
  const timerAlarm = timerAlarmFrom(summary.timerAlarm);
  // Anything but the tall portrait tablet: height is what runs out, so pinned alerts take less of it.
  const pinnedTight = !shape.tall || shape.wide;
  const onExit = summary.exitPinSet || signedInToApp
    ? () => { if (summary.exitPinSet) setPinPadOpen(true); else window.location.href = "/"; }
    : undefined;
  // Everyone the screen knows, so two people never share a dot's letters.
  const dotPeople = dotLabels([
    ...(summary.people ?? []),
    ...(summary.kids ?? []),
    ...(summary.points?.kids ?? []),
    ...summary.chores.flatMap(chore => (chore.assigneeName ? [{ name: chore.assigneeName, initials: chore.assigneeInitials }] : [])),
  ]);
  // Who has a photo is known by member id; chores and reminders name people, so map names to ids.
  const avatarNames = idsByName([
    ...(summary.people ?? []),
    ...(summary.kids ?? []),
    ...(summary.points?.kids ?? []).map(kid => ({ id: kid.memberId, name: kid.name })),
    ...summary.calendar.events.flatMap(event => event.people ?? []).filter(person => person.id !== "0"),
  ]);
  return (
    <AvatarNamesContext.Provider value={avatarNames}>
    <DotLabels.Provider value={dotPeople}>
    <ChoreActionsContext.Provider value={choreActions}>
    <ExitContext.Provider value={onExit}>
    <div data-kiosk-root className={`relative isolate flex h-[100dvh] select-none flex-col overflow-hidden pt-[env(safe-area-inset-top)] text-foreground ${isDark ? "dark" : ""}`} style={backdropIsPhoto(summary) ? photoGlassVars() as React.CSSProperties : undefined} onPointerDown={event => { touch(event.target); noteTap({ x: event.clientX, y: event.clientY }); unlockKioskAudio(); goFullscreen(); }} onKeyDown={() => touch()}>
      <Backdrop summary={summary} isDay={!isDark} calm={tab !== "home"} now={now} />
      {/* Snow or rain falling behind Home's cards while it's snowing or raining now (Settings → Wall screen → Snow and rain). */}
      {tab === "home" && !morningShowing && <WeatherEffect code={summary.weather?.code} enabled={summary.weatherEffects !== false} dark={isDark} />}
      {/* Floats over the top and fades away a few seconds after a tap: the screen is full-bleed. Home draws
          its own in the clock's corner (every shape), so it never sits over the ticker at the top. */}
      {tab !== "home" && <KioskModeBar exitHint={!!onExit} />}
      {/* Home draws its own, bigger clock and weather. One slim line on a
          landscape or short screen while reminders or timers are pinned, so
          the tab keeps its room. */}
      {tab !== "home" && <TopBar now={now} size={shape.compact || (pinnedTight && (dueReminders.length > 0 || timers.length > 0)) ? "compact" : "normal"} />}
      <div className={`shrink-0 empty:hidden ${tab === "home" ? "pt-3" : ""}`}>
      {offline && (
        <p className="mx-4 mb-2 flex items-center gap-2 rounded-2xl bg-amber-100/95 px-5 py-2 text-lg font-semibold text-amber-900 dark:bg-amber-500/25 dark:text-amber-100">
          <WifiOff className="h-5 w-5" /> Offline. Showing the last update.
        </p>
      )}
      {soundOff && (
        <p className="mx-4 mb-2 flex items-center gap-2 rounded-2xl bg-sky-100/95 px-5 py-2 text-lg font-semibold text-sky-900 dark:bg-sky-500/25 dark:text-sky-100">
          <Volume2 className="h-5 w-5" /> Sound is off until someone taps the screen.
        </p>
      )}
      <ReminderAlerts reminders={dueReminders} onDone={completeReminder} short={pinnedTight} wide={shape.wide} />
      <KioskPopups items={popupItems} warnings={activeWeatherAlerts(summary.weatherAlerts, now).filter(alert => alert.level === "warning").map(alert => alert.id)} now={now} short={pinnedTight} glass={GLASS} onOpen={openPopup} onClose={item => { if (item.kind === "game") gameChant.stop(item.key); }} />
      {tab !== "home" && <TimerStrip timers={timers} onRemove={removeTimer} onOpen={setOpenTimer} glass={GLASS} />}
      {/* A dismissed bus countdown's pill (Home has the now strip's line instead); the full screen is at the root. */}
      {tab !== "home" && <DeparturePill departures={summary.departures ?? []} today={summary.today} now={now} glass={GLASS} />}
      </div>
      {/* Nothing scrolls: every tab fits what it shows to the space it has. */}
      {/* While the wake note shows above Talk, the tab ends above it (its bottom sits at the bar's top edge). */}
      <main className="min-h-0 flex-1 overflow-hidden px-4 pb-3" style={wakeNoteSpace ? { paddingBottom: wakeNoteSpace + HOME_GAP } : undefined}>
        {/* One tab's crash stays in that tab, never a white screen. */}
        <KioskTabBoundary key={`${tab}:${tabReset}`} glass={GLASS}>
        {tab === "home" && morningShowing && morningWindow && (
          <SchoolMorningView morning={morningWindow} config={summary.schoolMorning!} now={now} today={summary.today} weather={summary.weather}
            rotationDay={summary.school?.rotationDay ?? null} kids={summary.kids ?? []} home={home} kidRecesses={homeSummary.school?.kidRecesses} routines={schoolRoutines}
            reminders={reminders} inBanner={dueReminderIds} onReminderDone={completeReminder} schoolDays={summary.school?.days}
            popupsBlocked={ringing || pinUp || kioskCameraOpen()}
            verse={verseShowing(now, verseHours((summary as unknown as { ticker?: { verseHours?: unknown } | null }).ticker)) ? tickerItems(summary as unknown as { ticker?: { items?: unknown } | null }) : []}
            glass={GLASS} wide={shape.wide} compact={shape.compact} onHome={() => selectTab("home")} wrapClock={clock => <HoldToExit>{clock}</HoldToExit>} />
        )}
        {tab === "home" && !morningShowing && <HomeTab onOpenKid={name => { lastTouch.current = Date.now(); setChoreFocus({ name, at: Date.now() }); setKidsSection("chores"); setTab("kids"); }} morningSpan={morningSpan} schoolMorningTile={morningOn && morningWindow ? { open: openMorning, line: morningTileLine(morningWindow, now) } : null} summary={homeSummary} routineDay={routineDay} choresSetAside={choresSetAside} everyoneHome={home.everyone} now={now} onOpen={setTab} onOpenTarget={target => openTarget(target)} shape={shape} timers={timers} onRemoveTimer={removeTimer} onOpenTimer={setOpenTimer} music={homeMusic} thermostats={homeThermostats} cameras={homeCameras} pending={homePending} answered={homeMusic.loaded && homeThermostats !== firstThermostats.current && !camerasLoading} dueReminderIds={dueReminderIds} thermostatsWanted={thermostatsWanted} onThermostatsShown={() => setThermostatsWanted(false)} />}
        {tab === "calendar" && <div className="flex h-full min-h-0 flex-col gap-3">
          <CountdownStrip countdowns={summary.countdowns ?? []} glass={GLASS} />
          <div className="min-h-0 flex-1"><CalendarTab calendar={summary.calendar} today={summary.today} now={now} shape={shape} kit={{ GLASS, PagedList }} focusDay={calendarFocus} todayItems={{ reminders: summary.reminders, departures: summary.departures ?? [] }} /></div>
        </div>}
        {tab === "kids" && (
          <KidsTab
            sections={kidsSections}
            section={kidsSectionShown}
            onSection={setKidsSection}
            summary={summary}
            shape={shape}
            onRefresh={() => void load()}
            fantasy={fantasy}
            routines={routines}
            now={now}
            focusKid={choreFocus && Date.now() - choreFocus.at < 10_000 ? choreFocus.name : null}
          />
        )}
        {tab === "meals" && <MealsTab key={shape.wide ? "wide" : "tall"} summary={summary} wide={shape.wide} now={now} onCook={meal => setCooking({ id: meal.id, meal: meal.meal })} />}
        {tab === "sitter" && babysitter.on && <BabysitterTab babysitter={babysitter} kit={{ GLASS, PagedList }} />}
        {tab === "music" && <MusicTab webPlayback={canPlayHere ? webPlayback : null} />}
        {tab === "maintenance" && <MaintenanceTab summary={summary} shape={shape} onRefresh={() => void load()} />}
        </KioskTabBoundary>
      </main>
      <nav className={`mx-4 ${shape.compact ? "mb-[max(0.75rem,env(safe-area-inset-bottom))]" : "mb-[max(1rem,env(safe-area-inset-bottom))]"} grid shrink-0 gap-1.5 rounded-[2rem] p-2 ${GLASS}`} style={{ gridTemplateColumns: `repeat(${tabs.length},minmax(0,1fr)) minmax(0,1.35fr)` }} aria-label="Screens">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => selectTab(id)}
            aria-label={label.replace(/\u00AD/g, "")}
            aria-current={tab === id ? "page" : undefined}
            className={`flex items-center justify-center rounded-[1.5rem] transition-colors ${NAV_BUTTON[shape.compact ? "compact" : "normal"]} ${tab === id ? "bg-primary text-primary-foreground shadow-md shadow-primary/30" : "text-muted-foreground active:bg-muted"}`}
          >
            <Icon className={NAV_ICON[shape.compact ? "compact" : "normal"]} />
            {/* Never cut: a label too long for a narrow screen's tab wraps at its soft hyphens onto a second line. */}
            <span className={`max-w-full break-words px-0.5 text-center leading-tight ${KIOSK_NAV.label}`}>{label}</span>
          </button>
        ))}
        <VoiceButton compact={shape.compact} phase={voice.phase} onListen={() => void voice.listen()} onStop={voice.stop} wake={<WakeIndicator status={wake} compact={shape.compact} onNoteSpace={setWakeNoteSpace} />} wakeLabel={wakeLabel(wake)} />
      </nav>
      {cooking && (
        <KioskCooking
          mealId={cooking.id}
          mealName={cooking.meal}
          timeZone={timeZone}
          glass={GLASS}
          timers={timers}
          onStartTimer={startTimer}
          onRemoveTimer={removeTimer}
          onOpenTimer={setOpenTimer}
          onTalk={() => void voice.listen()}
          onClose={() => setCooking(null)}
        />
      )}
      {/* A tapped timer, big, over the tab (and cooking); Talk's sheet still shows over it. */}
      {openTimer && (
        <TimerFocus
          timers={timers}
          id={openTimer}
          onSelect={setOpenTimer}
          onAdjust={adjustTimer}
          onRemove={removeTimer}
          onClose={() => setOpenTimer(null)}
          compact={shape.compact}
        />
      )}
      {/* Timers are started by voice (or a cooking step); when one runs out it takes over whatever tab is showing. */}
      {/* The bus countdown (z-[45]) sits under a ringing timer and the PIN pad (z-50) and the camera view. */}
      <DepartureTakeover departures={summary.departures ?? []} today={summary.today} now={now} compact={shape.compact} covered={tab === "home" && morningShowing} />
      {/* Stars flying to a kid's chip, and "Everyone's ready!" once a school morning (lib/kioskCelebrate.ts). Both wait behind the overlays below. */}
      <KioskStarBurst />
      <ReadyCelebration schoolMorning={morningOn} allDone={allMorningRoutinesDone(schoolRoutines.routines)} today={summary.today} kids={readyKids} />
      {/* The pregame show's cartoon stage (z-[43]), only while a hype plays: under everything that ends one. */}
      <KioskGameStage familyName={summary.familyName} />
      <TimerAlarm timers={timers} onRemove={removeTimer} onSnooze={adjustTimer} compact={shape.compact} alarm={timerAlarm} hushed={alarmHushed} voiceStop={wake.kind === "listening"} />
      {pinPadOpen && <ExitPinPad compact={shape.compact} onClose={closePinPad} />}
      <VoiceSheet compact={shape.compact} phase={voice.phase} onStop={voice.stop} onClose={voice.close} onRetry={() => void voice.listen()} />
      <KioskIdleClock asleep={idleAsleep} now={now} weather={summary.weather ?? null} onWake={() => { wakeIdle(); unlockKioskAudio(); }} />
      {frameUsable && <KioskFrame frame={frameUsable} asleep={frameAsleep} dim={isDark} onWake={() => { wakeFrame(); unlockKioskAudio(); }} onBroken={setBrokenFrame} />}
    </div>
    </ExitContext.Provider>
    </ChoreActionsContext.Provider>
    </DotLabels.Provider>
    </AvatarNamesContext.Provider>
  );
}
