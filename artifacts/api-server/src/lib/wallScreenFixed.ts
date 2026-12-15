/**
 * Wall-screen choices that used to be settings and are now fixed (the owner's
 * Settings clean-up, 2026-12-15). The old tables and columns stay in the
 * database, unread; nothing writes them any more. Change a value here, not in
 * Settings. Where production had stored something other than the old default,
 * that stored value is the one kept below.
 */
import type { KioskDisplaySettings } from "./kioskDisplay";
import type { NightDimSettings } from "./kioskNightDimRules";
import type { KioskTimerAlarmSettings } from "./kioskTimerAlarm";

/** Light and dark: automatic, dark from sunset to sunrise. */
export const FIXED_DISPLAY: Readonly<KioskDisplaySettings> = Object.freeze({ themeMode: "auto", darkFrom: null, darkUntil: null });
/** Snow and rain falling behind Home while it's snowing or raining: always on. */
export const FIXED_WEATHER_EFFECTS = true;
/** Dim at night: on, at 8 percent. */
export const FIXED_NIGHT_DIM: Readonly<NightDimSettings> = Object.freeze({ enabled: true, level: 8 });
/** Tablet heat warning, °F. */
export const FIXED_TABLET_WARN_F = 113;
/** The timer alarm: what production had chosen (bells, loud, 30 seconds, says "is done"). */
export const FIXED_TIMER_ALARM: Readonly<KioskTimerAlarmSettings> = Object.freeze({ sound: "bells", volume: "loud", ringSeconds: 30, sayDone: true });
/** Verse of the day: shown for this many hours from the end of the night clock (6 to 9 AM). Its on/off stays a setting. */
export const FIXED_VERSE_HOURS = 3;
/** Coloring pages a day per household. Its on/off stays a setting. */
export const FIXED_COLORING_PER_DAY = 10;
/** Explicit songs: never. */
export const FIXED_ALLOW_EXPLICIT = false;
/** Voice: general questions, online lookups and cabin guest arrivals are always on. */
export const FIXED_VOICE = Object.freeze({ generalQuestions: true, webLookups: true, guestArrivals: true });
