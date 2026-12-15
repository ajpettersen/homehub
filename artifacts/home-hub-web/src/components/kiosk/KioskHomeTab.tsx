// The Home tab: a calm glance that fills the screen (see "Home is a calm glance" in CLAUDE.md).

import { useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronRight } from "lucide-react";
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import { KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { minutesSince } from "@/components/kiosk/KioskReminders";
import { TIMER_CARD, TimerGrid, fitTimers, type KioskTimer } from "@/components/kiosk/KioskTimers";
import type { QuickMusic } from "@/components/kiosk/KioskMusic";
import { DeparturePill, useDeparturePillShowing } from "@/components/kiosk/KioskDepartures";
import { HOME_ROW_TILE } from "@/components/kiosk/KioskHomeTiles";
import type { RingViewCamera } from "@/components/ring/RingLiveView";
import { KioskThermostatsView, type KioskThermostatsData } from "@/components/kiosk/KioskThermostats";
import { WorkMark, calendarColors, isWorkEvent } from "@/components/kiosk/KioskCalendar";
import { TodayWeather, dayParts, todayWeatherHeight } from "@/components/kiosk/KioskWeather";
import { forecastNotable } from "@/components/kiosk/forecastPlan";
import { schoolMorning } from "@/components/kiosk/schoolMorning";
import { SchoolMorningCard, schoolMorningHeight } from "@/components/kiosk/KioskSchoolMorning";
import { choresWaitUntil, verseHours, verseShowing } from "@/components/kiosk/schoolMorningView";
import { HomePillButton, usePopupsShowing } from "@/components/kiosk/KioskPopups";
import { leavePill, routinePill, thermostatPill } from "@/lib/kioskPopups";
import { KioskTicker, TICKER_HEIGHT, tickerItems } from "@/components/kiosk/KioskTicker";
import { HomeNowStrip } from "@/components/kiosk/KioskHomeNow";
import { WeatherAlertBanner, WEATHER_ALERT_HEIGHT } from "@/components/kiosk/KioskWeatherAlert";
import { activeWeatherAlerts } from "@/components/kiosk/weatherAlerts";
import { HOME_NOW_MAX_ROWS, homeNowHeight, homeNowItems } from "@/lib/kioskHomeNow";
import { isSchoolDay } from "@/components/kiosk/KioskLunch";
import { schoolMenusOn } from "@/components/kiosk/KioskMealsLunch";
import type { KioskSummary, Tab } from "./kioskTypes";
import { addDays, dayHeading, eventsOnDay, GLASS, TONES, type ScreenShape, useSize, DayHeading } from "./kioskLayout";
import { CHORE_ROW } from "./KioskChoreRow";
import { HOME_GAP, HOME_SHORT_BELOW, HOME_ROW, HOME_DAY_HEADING, HOME_CARD_CHROME, HOME_TILES, HERO_MIN, HERO_WIDE, HERO_WIDE_SHARE, HOME_WIDE_SPLIT_MIN_WIDTH, HOME_FIVE_TILES_MIN_WIDTH, HOME_COMING_UP_MAX, COMING_UP_ROOM, HOME_PILLS_MAX, TODAY_MIN_ROWS, todayCardHeight, HERO_WIDE_FOLDED_SHARE, HERO_TALL_SHARE, FORECAST_MIN_WIDTH, HERO_SIDE_BY_SIDE_MIN_WIDTH, type HomeRow, fitHomeRows } from "./kioskHomeFit";
import { HomeHero } from "./KioskHomeHero";
import { localClock, type TodayItem, TodayRow, HomeToday, choresLeftToday } from "./KioskHomeToday";
import { type HomePending, homeTileItems, HomeTileGrid } from "./KioskHomeTileRow";

/**
 * What Home looked like last time: which tiles and whether the alert line
 * showed. On the next start (or a slow answer) those slots are kept, so Home
 * paints once in its final layout instead of drawing a short row and then
 * jumping when the music and thermostats answer.
 */
const HOME_LAYOUT_KEY = "homehub-kiosk-home-layout";
interface HomeLayoutMemory { tiles: string[]; alert: boolean }
function readHomeLayout(): HomeLayoutMemory {
  try {
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY) ?? "null") as Partial<HomeLayoutMemory> | null;
    return { tiles: Array.isArray(saved?.tiles) ? saved!.tiles.filter((key): key is string => typeof key === "string") : [], alert: saved?.alert === true };
  } catch {
    return { tiles: [], alert: false };
  }
}
function saveHomeLayout(memory: HomeLayoutMemory): void {
  try { localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(memory)); } catch { /* blocked: the next start just isn't as steady */ }
}

/**
 * Home holds its first paint until its size stops changing (Android's
 * full-screen hides the system bars a moment after start, which changes the
 * height), at most HOME_SETTLE_MAX_MS. Once per page: switching tabs doesn't
 * wait again.
 */
const HOME_SETTLE_QUIET_MS = 600;
const HOME_SETTLE_MAX_MS = 1500;
let homeSettledOnce = false;
/** How long a remembered tile's slot waits for its feed's first answer. */
export const HOME_FEEDS_WAIT_MS = 10_000;

export function HomeTab({ summary: fullSummary, now, onOpen, onOpenTarget, shape, timers, onRemoveTimer, onOpenTimer, onRefresh, music, thermostats, cameras, pending, answered, dueReminderIds, thermostatsWanted, onThermostatsShown, schoolMorningTile }: {
  summary: KioskSummary; now: Date; onOpen: (tab: Tab) => void; shape: ScreenShape;
  /** While the School morning window lasts (and the view was left): its tile, in place of the School today card. */
  schoolMorningTile?: { open: () => void; line: string } | null;
  /** A tab or a Kids section ("kids/routines"), for the pills and the "now" strip's lines. */
  onOpenTarget: (target: string) => void;
  timers: KioskTimer[]; onRemoveTimer: (id: string) => void; onOpenTimer: (id: string) => void; onRefresh: () => void;
  /** Home's feeds live in Kiosk, so coming back to Home doesn't start them over. */
  music: QuickMusic; thermostats: KioskThermostatsData; cameras: RingViewCamera[]; pending: HomePending;
  /** Both feeds really answered (not just waited out): only then is what Home shows worth remembering. */
  answered: boolean;
  /** Reminders up in the banner right now: not listed in "Coming up" as well. */
  dueReminderIds: ReadonlySet<string>;
  /** A thermostat pop-up was tapped: open the thermostats, then call onThermostatsShown. */
  thermostatsWanted: boolean; onThermostatsShown: () => void;
}) {
  // Home shows and counts only today's chores (Kids → Chores lists them all). On a school day they wait for the
  // bus: the morning routine is the morning's list (owner, 2026-12-15; before, "All done" showed while routines weren't).
  const choresWait = choresWaitUntil(fullSummary.departures ?? [], isSchoolDay(fullSummary.today, fullSummary.calendar.events, fullSummary.school), now);
  const waitingForBus = choresWait !== null;
  const summary = useMemo(() => ({ ...fullSummary, chores: waitingForBus ? [] : choresLeftToday(fullSummary.chores, fullSummary.today) }), [fullSummary, waitingForBus]);
  const [memory] = useState(readHomeLayout);
  const remembered = useMemo(() => new Set(memory.tiles), [memory]);
  const [sheet, setSheet] = useState<"thermostats" | null>(null);
  useEffect(() => {
    if (!thermostatsWanted) return;
    setSheet("thermostats");
    onThermostatsShown();
  }, [thermostatsWanted, onThermostatsShown]);
  const today = summary.today;
  const tomorrow = addDays(today, 1);
  const colors = useMemo(() => calendarColors(summary.calendar), [summary.calendar]);
  const calendarLoading = (summary.calendar.pending?.length ?? 0) > 0;
  const compact = shape.compact;
  const rowHeight = HOME_ROW[compact ? "compact" : "normal"];
  const chrome = HOME_CARD_CHROME[compact ? "compact" : "normal"];
  const tilesHeight = HOME_TILES[compact ? "compact" : "normal"];
  const rowTileHeight = HOME_ROW_TILE[compact ? "compact" : "normal"];
  const choreCount = summary.chores.length;
  /** The Today card with this many chore rows (never more than there are chores). */
  const todayFor = (rowsWanted: number) => todayCardHeight(compact, Math.min(choreCount, rowsWanted));
  const todayMin = todayFor(TODAY_MIN_ROWS);

  // What's still to come today (events in their calendar's colour, and
  // reminders not yet due: a due one is in the banner), then tomorrow, as fixed-height rows.
  const rows = useMemo<HomeRow[]>(() => {
    const todayEvents = eventsOnDay(summary.calendar.events, today);
    const upcoming: TodayItem[] = [
      ...todayEvents.filter(event => event.allDay || new Date(event.end ?? event.start) > now)
        .map(event => ({ kind: "event" as const, key: `e${event.id}`, sort: event.allDay ? "00:00" : localClock(event.start), event })),
      ...summary.reminders.filter(reminder => !reminder.doneToday && !dueReminderIds.has(reminder.id) && minutesSince(reminder.time, now) < 0)
        .map(reminder => ({ kind: "reminder" as const, key: `r${reminder.id}`, sort: reminder.time, reminder })),
    ].sort((a, b) => a.sort.localeCompare(b.sort));
    const row = (item: TodayItem, day: string): HomeRow => ({
      key: item.key,
      height: rowHeight,
      today: day === today,
      day,
      work: item.kind === "event" && isWorkEvent(item.event),
      node: <TodayRow item={item} now={now} today={today} day={day} colors={colors} compact={compact} />,
    });
    const result: HomeRow[] = upcoming.map(item => row(item, today));
    const tomorrowEvents = eventsOnDay(summary.calendar.events, tomorrow);
    if (tomorrowEvents.length > 0) {
      if (result.length === 0) result.push({ key: "nothing-today", height: rowHeight, note: true, node: <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing else today.</p> });
      result.push({ key: "h-tomorrow", height: HOME_DAY_HEADING, heading: true, node: <DayHeading>Tomorrow</DayHeading> });
      result.push(...tomorrowEvents.map(event => row({ kind: "event", key: `t${event.id}`, sort: "", event }, tomorrow)));
    }
    // The rest of the week, only when today and tomorrow leave some of the few rows free.
    for (let n = 2; n <= 6; n++) {
      const day = addDays(today, n);
      const dayEvents = eventsOnDay(summary.calendar.events, day);
      if (dayEvents.length === 0) continue;
      if (result.length === 0) result.push({ key: "nothing-soon", height: rowHeight, note: true, node: <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing else today.</p> });
      result.push({ key: `h-${day}`, height: HOME_DAY_HEADING, heading: true, extra: true, node: <DayHeading>{dayHeading(day, today)}</DayHeading> });
      result.push(...dayEvents.map(event => ({ ...row({ kind: "event", key: `d${day}${event.id}`, sort: "", event }, day), extra: true })));
    }
    return result;
  }, [summary.calendar.events, summary.reminders, dueReminderIds, today, tomorrow, now, rowHeight, colors, compact]);

  // School days, from an hour before the bus until it leaves: one card with lunch and each kid's recess weather.
  const schoolDay = isSchoolDay(today, summary.calendar.events, summary.school);
  const morning = schoolMorningTile ? null : schoolMorning({
    schoolDay, today, now, kids: summary.kids ?? [], kidRecesses: summary.school?.kidRecesses,
    lunches: summary.school?.lunches ?? [], departures: summary.departures ?? [],
    hourly: summary.weather?.hourly,
  });
  const lunchHeight = schoolMorningHeight(morning, compact);
  const parts = summary.weather ? dayParts(summary.weather, today, tomorrow, now) : [];
  // The full card only when rain, snow or a big swing is coming; otherwise it
  // folds away (the clock's weather already says now, high and low).
  const fullForecast = parts.length > 0 && forecastNotable(parts, summary.weather?.radar);
  const forecastHeight = todayWeatherHeight();

  // Small pills on the clock for what's still going on after its pop-up closed.
  const routinePillItem = routinePill((summary as { routines?: unknown }).routines, now, today);
  const leavePillItem = leavePill(summary.calendar.events, now);
  const thermostatPillItem = thermostatPill(thermostats);
  // At most two, most urgent first (a cold cabin, the bus, leaving, a routine): the clock stays the main thing,
  // and a short hero beside the clock has room for two rows at most, one of them shared with the Radar button.
  const departureShowing = useDeparturePillShowing(summary.departures ?? [], today, now);
  const [leaveUp, routineUp, thermostatUp] = usePopupsShowing([leavePillItem?.popupKey, routinePillItem?.popupKey, thermostatPillItem?.popupKey], now);
  const pillList = [
    thermostatPillItem && !thermostatUp && <HomePillButton key="thermostat" pill={thermostatPillItem} now={now} glass={GLASS} onTap={() => setSheet("thermostats")} />,
    departureShowing && <DeparturePill key="departure" inline departures={summary.departures ?? []} today={today} now={now} glass={GLASS} />,
    leavePillItem && !leaveUp && <HomePillButton key="leave" pill={leavePillItem} now={now} glass={GLASS} onTap={() => onOpenTarget("calendar")} />,
    routinePillItem && !routineUp && <HomePillButton key="routine" pill={routinePillItem} now={now} glass={GLASS} onTap={() => onOpenTarget("kids/routines")} />,
  ].filter(Boolean).slice(0, HOME_PILLS_MAX);
  const pills = pillList.length > 0 ? <>{pillList}</> : undefined;

  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const [settled, setSettled] = useState(homeSettledOnce);
  useEffect(() => {
    if (settled) return;
    const timer = window.setTimeout(() => { homeSettledOnce = true; setSettled(true); }, HOME_SETTLE_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [settled]);
  useEffect(() => {
    if (settled || height === 0) return;
    const timer = window.setTimeout(() => {
      // The live size, not just the last one reported: a resize the observer hasn't delivered yet still counts.
      const element = ref.current;
      if (element && (element.clientWidth !== width || element.clientHeight !== height)) return;
      homeSettledOnce = true;
      setSettled(true);
    }, HOME_SETTLE_QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [settled, width, height, ref]);
  const measured = height > 0 && settled;
  // Nothing coming up: no point in a column for it, so the one-column layout (clock and weather across the top).
  const wide = shape.wide && rows.length > 0;
  // The stacked clock, date and weather (wide) need a little more than the one slim line.
  const heroMin = wide ? (compact ? HERO_MIN.compactWide : HERO_MIN.wide) : compact ? HERO_MIN.compact : HERO_MIN.tall;
  const comingUpMin = chrome + (rows.length === 0 ? 52 : rowHeight);

  // Who gets the height, most important first: the clock (at its smallest),
  // timers, the Today card, what's coming up (a few rows at most), the
  // forecast while it matters. Whatever's left is photo, or grows the clock.
  // The "now" strip comes first, above everything (empty since what to wear left the wall screen, 2026-12-15).
  // A weather alert ("breaking news", components/kiosk/KioskWeatherAlert.tsx) goes first in the same top band,
  // and leaves one "now" line under it. The news ticker takes the alert's place in the band while none is up.
  const weatherAlerts = activeWeatherAlerts(summary.weatherAlerts, now);
  const weatherAlertShowing = weatherAlerts.length > 0;
  // A short screen (a 1024×768 laptop, say) can't spare the band's full height: the Today card and the clock's
  // countdown line come first. There the alert is the slim size with no "now" line under it, and without an
  // alert there is at most one "now" line.
  const shortHome = height > 0 && height < HOME_SHORT_BELOW;
  const alertHeight = weatherAlertShowing ? WEATHER_ALERT_HEIGHT[compact || shortHome ? "compact" : "normal"] : 0;
  const nowMax = weatherAlertShowing ? (shortHome ? 0 : 1) : shortHome ? 1 : HOME_NOW_MAX_ROWS[compact ? "compact" : "normal"];
  const nowItems = homeNowItems({ summary: summary as unknown as Record<string, unknown> & { today: string }, now, openTab: onOpenTarget }, nowMax);
  // The news ticker (components/kiosk/KioskTicker.tsx; its lines come with the summary) takes the alert's place in
  // the band while no alert is up, and steps aside (`hidden`) while one is: the band holds one of them, never both.
  // The verse of the day: from the end of the night clock for the household's hours (Settings, default 3).
  const tickerLines = verseShowing(now, verseHours((summary as unknown as { ticker?: { verseHours?: unknown } | null }).ticker)) ? tickerItems(summary as unknown as { ticker?: { items?: unknown } | null }) : [];
  const tickerHeight = !weatherAlertShowing && tickerLines.length ? TICKER_HEIGHT[compact ? "compact" : "normal"] : 0;
  const bandTop = alertHeight || tickerHeight;
  const stripHeight = bandTop > 0
    ? bandTop + (nowItems.length > 0 ? homeNowHeight(nowItems.length, 8) : 0) + HOME_GAP
    : homeNowHeight(nowItems.length, HOME_GAP);
  const timerLayout = fitTimers(timers.length, width, Math.max(TIMER_CARD.small.height, height - stripHeight - heroMin - HOME_GAP), HOME_GAP);
  const tileItems = homeTileItems({
    summary, compact, onOpen, music, readings: thermostats, cameras, pending, remembered,
    onThermostats: () => setSheet("thermostats"),
    onSchoolMorning: schoolMorningTile,
    calendarNote: shape.wide && rows.length === 0 ? (calendarLoading ? "Loading calendar…" : summary.calendar.configured ? "Nothing else today" : "No calendar yet (Settings)") : undefined,
  });
  // Landscape: the tiles that have something to say along the bottom, in four slots (five on a wide
  // screen); slots without a tile are photo.
  const rowSlots = width >= HOME_FIVE_TILES_MIN_WIDTH && tileItems.length >= 5 ? 5 : 4;
  const rowTiles = shape.wide ? tileItems.slice(0, rowSlots) : [];
  // On a school morning the School today card comes before the tiles: a short window drops the row rather than the card.
  const schoolNeeds = wide && morning ? lunchHeight + HOME_GAP + comingUpMin : 0;
  const columnsWithoutRow = height - stripHeight - (timerLayout ? timerLayout.height + HOME_GAP : 0);
  const rowCrowdsSchool = schoolNeeds > 0 && columnsWithoutRow >= schoolNeeds && columnsWithoutRow - rowTileHeight - HOME_GAP < schoolNeeds;
  const showRow = rowTiles.length > 0 && height - stripHeight >= heroMin + rowTileHeight + HOME_GAP * 2 + comingUpMin && !rowCrowdsSchool;
  // Landscape with just one tile: it sits under the Today card and "Coming up" runs down beside it, rather than
  // a lone tile in a row with a hole beside it (or one stretched across the whole screen).
  const rowInColumn = wide && showRow && rowTiles.length === 1;
  // …in whichever column has more room to spare: under "Coming up" on a quiet calendar, under the chores on a busy one.
  const comingUpNeeds = chrome + rows.reduce((sum, row) => sum + row.height, 0) + (morning ? lunchHeight + HOME_GAP : 0);
  const choresNeed = todayCardHeight(compact, choreCount) + HOME_GAP + heroMin + (fullForecast ? forecastHeight + HOME_GAP : 0);
  const contentHeight = height - stripHeight - (timerLayout ? timerLayout.height + HOME_GAP : 0) - (showRow && !rowInColumn ? rowTileHeight + HOME_GAP : 0);
  const tileOnRight = rowInColumn && comingUpNeeds < choresNeed
    && contentHeight - (morning ? lunchHeight + HOME_GAP : 0) - rowTileHeight - HOME_GAP >= comingUpMin;
  // Portrait: slim tiles two across, two rows (three on a tall screen), only the ones there are.
  const portraitRows = !shape.wide ? (compact ? 1 : contentHeight >= 1000 ? 3 : 2) : 0;
  const portraitTiles = !shape.wide ? tileItems.slice(0, portraitRows * 2) : [];
  const portraitTilesHeight = portraitTiles.length ? Math.ceil(portraitTiles.length / 2) * (tilesHeight + HOME_GAP) - HOME_GAP : 0;
  let comingUp: ReturnType<typeof fitHomeRows> | null = null;
  /** A fixed clock height; undefined: the clock takes whatever is left (flex). */
  let heroHeight: number | undefined;
  let showTiles = false;
  let showForecast = false;
  let showLunch = false;
  let showToday = false;
  let todayHeight = 0;
  /** Landscape, quiet calendar: "Coming up" ends at its last row, its column's cards at the bottom. */
  let quiet = false;
  /** Whole extra chore rows for the Today card out of `space`, never more than there are chores; returns the height used. */
  const growToday = (space: number) => {
    if (!showToday) return 0;
    const rowsMore = Math.max(0, Math.min(Math.floor(space / CHORE_ROW), Math.round((todayFor(choreCount) - todayHeight) / CHORE_ROW)));
    todayHeight += rowsMore * CHORE_ROW;
    return rowsMore * CHORE_ROW;
  };
  /** Landscape, nothing coming up: "Coming up" is a tile in the row. */
  let calendarTile = false;
  const fitComingUp = (space: number) => {
    if (space < comingUpMin) return null;
    return rows.length === 0 ? { shown: [], hidden: 0, hiddenWork: 0, height: 52, firstHiddenDay: null } : fitHomeRows(rows, space - chrome, HOME_COMING_UP_MAX);
  };
  if (wide) {
    // Two columns: the clock, the forecast (while it matters) and Today on the left; lunch and what's coming up on the right.
    // Each card ends at its last row; the rest of each column is photo.
    const columnWidth = width >= HOME_WIDE_SPLIT_MIN_WIDTH ? (width - HOME_GAP) * 5 / 11 : (width - HOME_GAP) / 2;
    const fold = !fullForecast || columnWidth < FORECAST_MIN_WIDTH;
    // A pill beside the clock needs a little more height than the bare clock (it clipped the countdown line by 4 px at 1024×768).
    heroHeight = compact ? heroMin : Math.max(HERO_WIDE + (pillList.length > 0 ? 24 : 0), Math.round(contentHeight * (fold ? HERO_WIDE_FOLDED_SHARE : HERO_WIDE_SHARE)));
    let left = contentHeight - heroHeight - (rowInColumn && !tileOnRight ? rowTileHeight + HOME_GAP : 0);
    // The forecast (while it matters) only if Today still gets its short list under it.
    showForecast = !fold && left >= forecastHeight + HOME_GAP + todayMin + HOME_GAP;
    if (showForecast) left -= forecastHeight + HOME_GAP;
    showToday = left >= todayFor(1) + HOME_GAP;
    if (showToday) {
      todayHeight = todayFor(0);
      left -= todayHeight + HOME_GAP;
      left -= growToday(left);
    }
    // The column is filled: what the chores don't need grows the clock.
    heroHeight += Math.max(0, left);
    showLunch = !!morning && contentHeight >= lunchHeight + HOME_GAP + comingUpMin;
    comingUp = fitComingUp(contentHeight - (showLunch ? lunchHeight + HOME_GAP : 0) - (tileOnRight ? rowTileHeight + HOME_GAP : 0));
    // A quiet calendar (every row shown, a chore row or more to spare): "Coming up" ends at its last row and the
    // right column's cards sit at the bottom, photo above. The spare can't go left: the Today card already shows
    // every chore that fits, and the clock is at its biggest (10rem, or the column's width).
    quiet = !!comingUp && rows.length > 0 && comingUp.hidden === 0 && comingUp.hiddenWork === 0
      && contentHeight - (showLunch ? lunchHeight + HOME_GAP : 0) - (tileOnRight ? rowTileHeight + HOME_GAP : 0) - (chrome + comingUp.height + COMING_UP_ROOM) >= CHORE_ROW;
  } else if (!compact && rows.length > 0) {
    // Portrait: the clock and (while it matters) the forecast at the top, the cards at the bottom, photo between.
    const baseHero = Math.max(heroMin, Math.round(contentHeight * HERO_TALL_SHARE.busy));
    let left = contentHeight - baseHero;
    // Lunch first on school mornings: it's what the kids look for (a small portrait screen drops the Today card before it).
    showLunch = !!morning && left >= lunchHeight + HOME_GAP + comingUpMin + HOME_GAP;
    if (showLunch) left -= lunchHeight + HOME_GAP;
    showToday = left >= todayMin + HOME_GAP + comingUpMin + HOME_GAP;
    if (showToday) { todayHeight = todayMin; left -= todayHeight + HOME_GAP; }
    showTiles = portraitTiles.length > 0 && left >= portraitTilesHeight + HOME_GAP + comingUpMin + HOME_GAP;
    if (showTiles) left -= portraitTilesHeight + HOME_GAP;
    // The forecast only if "Coming up" still gets a few rows.
    const fewRows = chrome + rows.slice(0, 3).reduce((sum, row) => sum + row.height, 0);
    showForecast = fullForecast && left >= forecastHeight + HOME_GAP + fewRows + HOME_GAP;
    if (showForecast) left -= forecastHeight + HOME_GAP;
    // Up to four chores before "Coming up", while it keeps a few rows.
    left -= growToday(Math.min(left - HOME_GAP - fewRows - HOME_GAP, (4 - TODAY_MIN_ROWS) * CHORE_ROW));
    comingUp = fitComingUp(left - HOME_GAP);
    if (comingUp) left -= chrome + comingUp.height + HOME_GAP;
    // Then every chore that fits, then the clock takes the rest: no gap between the clock and the cards.
    left -= growToday(left);
    heroHeight = baseHero + Math.max(0, left);
  } else {
    let left = contentHeight - heroMin;
    showLunch = !!morning && left >= lunchHeight + HOME_GAP;
    if (showLunch) left -= lunchHeight + HOME_GAP;
    showToday = left >= todayFor(1) + HOME_GAP;
    if (showToday) { todayHeight = Math.min(todayMin, left - HOME_GAP); left -= todayHeight + HOME_GAP; }
    // Landscape: the row across the bottom (already out of contentHeight). Portrait: the slim tiles.
    showTiles = !shape.wide && portraitTiles.length > 0 && left >= portraitTilesHeight + HOME_GAP;
    if (showTiles) left -= portraitTilesHeight + HOME_GAP;
    // Landscape with nothing coming up: that's a tile in the row, so the photo keeps the room.
    calendarTile = shape.wide && rows.length === 0 && showRow;
    comingUp = calendarTile ? null : fitComingUp(left - HOME_GAP);
    if (comingUp) left -= chrome + comingUp.height + HOME_GAP;
    showForecast = fullForecast && !compact && left >= forecastHeight + HOME_GAP;
    if (showForecast) left -= forecastHeight + HOME_GAP;
    // More chores in what's left, keeping the clock at its smallest; the clock takes the rest.
    left -= growToday(left);
  }

  const comingUpCard = comingUp && (
    // Landscape: down to the bottom of its column, level with the Today card (a short card left a hole under it).
    // A quiet calendar: it ends at its last row, with a little room.
    <section className={`flex flex-col rounded-[1.75rem] ${wide && !quiet ? "min-h-0 flex-1" : "shrink-0"} ${compact ? "px-4 pb-2 pt-2" : "px-5 pb-3 pt-3"} ${GLASS}`} style={wide && !quiet ? { minHeight: chrome + comingUp.height } : { height: chrome + comingUp.height + (quiet ? COMING_UP_ROOM : 0) }} aria-label="Coming up">
      <h2 className={`flex h-12 shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label} ${compact ? "" : "mb-0.5"}`}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES.primary}`}><CalendarDays className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="flex-1 truncate">Coming up</span>
        {(comingUp.hidden > 0 || comingUp.hiddenWork > 0) && (
          // Opens the Calendar page with the first hidden day (on a weekend, Monday's are on next week's page).
          <button type="button" onClick={() => onOpenTarget(comingUp.firstHiddenDay ? `calendar/${comingUp.firstHiddenDay}` : "calendar")} className="-mr-2 flex h-12 shrink-0 items-center gap-1.5 rounded-2xl px-3 text-base font-semibold normal-case tracking-normal text-primary active:bg-primary/10">
            {comingUp.hidden > 0 && <span>+{comingUp.hidden}{compact ? "" : " more"}</span>}
            {comingUp.hidden > 0 && comingUp.hiddenWork > 0 && <span className="text-muted-foreground">·</span>}
            {comingUp.hiddenWork > 0 && <span className="flex items-center gap-1 text-muted-foreground"><WorkMark className="h-4 w-4" />+{comingUp.hiddenWork}{compact ? "" : " work"}</span>}
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </h2>
      {rows.length === 0 ? (
        <p className={`flex h-[52px] items-center text-muted-foreground ${KIOSK_TEXT.body}`}>
          {calendarLoading ? "Loading calendar…" : summary.calendar.configured ? "Nothing else today." : "No calendar yet. Add one in Settings → Calendar & weather."}
        </p>
      ) : (
        <ul className="min-h-0 overflow-hidden">
          {comingUp.shown.map(row => <li key={row.key} style={{ height: row.height }} className="flex items-center">{row.node}</li>)}
        </ul>
      )}
    </section>
  );
  const timerGrid = timerLayout && (
    <TimerGrid timers={timers} onRemove={onRemoveTimer} onOpen={onOpenTimer} cols={timerLayout.cols} size={timerLayout.size} shown={timerLayout.shown} glass={GLASS} />
  );
  const splitWide = wide && width >= HOME_WIDE_SPLIT_MIN_WIDTH;
  const leftWidth = !wide ? width : splitWide ? (width - HOME_GAP) * 5 / 11 : (width - HOME_GAP) / 2;
  const tiles = showTiles && <HomeTileGrid items={portraitTiles} size="slim" cols={2} height={portraitTilesHeight} width={width} />;
  const tileRow = showRow && !rowInColumn && <HomeTileGrid items={rowTiles} size="row" cols={rowTiles.length} height={rowTileHeight} width={width} />;
  // Remember what Home settled on, once its feeds have really answered (not while a slot is only kept).
  const tileKeys = tileItems.map(item => item.key).join(",");
  useEffect(() => {
    if (pending.music || pending.thermostats || pending.cameras || !answered) return;
    saveHomeLayout({ tiles: tileKeys.split(",").filter(Boolean), alert: false });
  }, [tileKeys, pending.music, pending.thermostats, pending.cameras, answered]);
  // Every thermostat, straight on the page in Home's own space (its cards are the glass), with Back.
  const thermostatsView = sheet === "thermostats" && measured && (
    <div className="shrink-0" style={{ height }}>
      <KioskThermostatsView data={thermostats} glass={GLASS} onBack={() => setSheet(null)} />
    </div>
  );
  const forecast = showForecast && <TodayWeather parts={parts} glass={GLASS} height={forecastHeight} />;
  const lunchCard = showLunch && morning && <SchoolMorningCard morning={morning} glass={GLASS} compact={compact} height={lunchHeight} menus={schoolMenusOn(summary.school, today)} />;
  // Across the whole width, like the tile row under it (in one-column landscape a half-width card left a hole beside it).
  const todayCard = showToday && <HomeToday summary={summary} compact={compact} height={todayHeight} onOpen={onOpen} choresAfter={choresWait} />;

  return (
    <div className={`flex h-full flex-col ${compact ? "pt-0" : "pt-1"}`}>
      <div ref={ref} className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        {thermostatsView}
        {!thermostatsView && measured && (bandTop > 0 || nowItems.length > 0) && (
          <div className="flex shrink-0 flex-col gap-2">
            {weatherAlertShowing && <WeatherAlertBanner alerts={weatherAlerts} now={now} compact={compact || shortHome} />}
            {tickerLines.length > 0 && <KioskTicker items={tickerLines} hidden={weatherAlertShowing} size={compact ? "compact" : "normal"} />}
            <HomeNowStrip items={nowItems} glass={GLASS} defaultTone={TONES.primary} />
          </div>
        )}
        {!measured || thermostatsView ? null : wide ? (
          <>
            <div className={`grid min-h-0 flex-1 gap-3 ${!comingUpCard ? "grid-cols-1" : splitWide ? "grid-cols-[minmax(0,5fr)_minmax(0,6fr)]" : "grid-cols-2"}`}>
              <div className="flex min-h-0 min-w-0 flex-col gap-3">
                {/* Weather beside the clock, big enough to read across the room, when the column is wide enough; a short window has no height to stack them either. */}
                <HomeHero summary={summary} now={now} height={heroHeight} modeLabel pills={pills} pillCount={pillList.length} stacked={!compact && leftWidth < HERO_SIDE_BY_SIDE_MIN_WIDTH} />
                {forecast}
                {todayCard}
                {rowInColumn && !tileOnRight && <HomeTileGrid items={rowTiles} size="row" cols={1} height={rowTileHeight} width={leftWidth} />}
              </div>
              {/* A quiet calendar's cards sit at the bottom, level with the left column's, photo above. */}
              {comingUpCard && <div className={`flex min-h-0 min-w-0 flex-col gap-3 ${quiet ? "justify-end" : ""}`}>{lunchCard}{comingUpCard}{tileOnRight && <HomeTileGrid items={rowTiles} size="row" cols={1} height={rowTileHeight} width={width - leftWidth - HOME_GAP} />}</div>}
            </div>
            {tileRow}
            {timerGrid}
          </>
        ) : (
          <>
            <HomeHero summary={summary} now={now} stacked={false} height={heroHeight} modeLabel pills={pills} pillCount={pillList.length} />
            {timerGrid}
            {forecast}
            {/* The cards sit at the bottom; with a fixed clock (portrait) the photo shows between. */}
            {(lunchCard || comingUpCard || todayCard || tiles) && (
              <div className={`flex shrink-0 flex-col gap-3 ${heroHeight !== undefined ? "mt-auto" : ""}`}>
                {lunchCard}
                {comingUpCard}
                {todayCard}
                {tiles}
              </div>
            )}
            {tileRow && <div className="mt-auto">{tileRow}</div>}
          </>
        )}
      </div>
      {/* Until Home's first paint (it waits for the window to stop resizing), the start-up splash stays up
          over everything, so the screen goes straight from splash to the finished Home, never a blank page with a tab bar. */}
      {!settled && <div className="fixed inset-0 z-[60]"><BrandedSplash wall label="Getting the house ready…" /></div>}
    </div>
  );
}
