// The shape of GET /api/kiosk/summary as the wall screen reads it, and the screen's tabs.
// pages/Kiosk.tsx polls it; the tabs under components/kiosk/ draw it.

import type { KioskBackground } from "@/lib/kioskBackgrounds";
import type { KioskDisplay } from "@/lib/kioskTheme";
import type { KioskTimerAlarm } from "@/lib/kioskTimerAlarm";
import type { KioskReminder } from "@/components/kiosk/KioskReminders";
import type { KioskCountdown, KioskDeparture } from "@/components/kiosk/KioskDepartures";
import type { KioskPoints } from "@/components/kiosk/KioskPoints";
import type { KioskGroceryRequest, KioskKid } from "@/components/kiosk/KidRequests";
import type { KioskPosting } from "@/components/kiosk/UpForGrabs";
import type { KioskCalendar } from "@/components/kiosk/KioskCalendar";
import type { KioskWeather } from "@/components/kiosk/KioskWeather";
import { schoolMorning } from "@/components/kiosk/schoolMorning";
import type { SchoolMorningConfig } from "@/components/kiosk/schoolMorningView";
import type { KioskFrame as KioskFrameSettings } from "@/lib/kioskFrame";
import type { KioskWeatherAlert } from "@/components/kiosk/weatherAlerts";
import type { KioskSchool } from "@/components/kiosk/kioskSchool";

export interface KioskChore {
  /** `icon`: its picture (a routine icon key: a parent's pick, else guessed from the title); missing from older servers. */
  id: string; title: string; icon?: string; assigneeName: string | null; assigneeColor: string | null;
  assigneeInitials: string | null; dueDate: string | null; isOverdue: boolean; points: number; awaitingApproval: boolean;
  /**
   * A kids' home job (Maintenance → "Kids can do this", migration 0147): Done waits for a parent's OK, and
   * with no one assigned ("any kid") Done asks who did it. Missing from older servers.
   */
  kidJob?: boolean;
  /**
   * Only on a kid's own "up for grabs" copy, for Drop (api-server lib/choreGrabs.ts): until when dropping it is
   * free (ISO; null once that's passed), what it costs after (half its stars, 0 when let off) and why it's let
   * off (stars already taken for this one today, or twice today already). Missing from older servers.
   */
  grab?: { freeUntil: string | null; cost: number; waived?: "posting" | "daily" | null } | null;
}
export interface KioskMeal { id: string; dayOfWeek: number; mealType: string; meal: string; hasRecipe?: boolean }
export interface KioskMaintenance { id: string; title: string; propertyName: string; nextDueDate: string; isOverdue: boolean }
export interface KioskSummary {
  householdName: string;
  /** The surname for Home's greeting ("Pettersen"); null or missing (an older server): "Good morning!" alone. */
  familyName?: string | null;
  /** National Weather Service alerts, most serious first (null = none set up or couldn't read). */
  weatherAlerts?: KioskWeatherAlert[] | null;
  today: string;
  weekStart: string;
  weather: KioskWeather | null;
  /** Tomorrow's meals by date (next week's plan on a Sunday). Missing from older servers. */
  tomorrowMeals?: Array<{ mealType: string; meal: string }>;
  /** Recess times and school breakfast (Settings → Calendar & weather). Missing from older servers. */
  school?: KioskSchool | null;
  /** The School morning view: on/off, fallback start, today's kids' Hatch wake-up, breakfast. Missing from older servers. */
  schoolMorning?: SchoolMorningConfig | null;
  photoVersion: string | null;
  /** Whether leaving asks for a PIN. Missing from servers older than the exit PIN. */
  exitPinSet?: boolean;
  /** Missing from servers older than the background presets. */
  background?: KioskBackground;
  /** When the screen is light or dark. Missing from servers older than migration 0067's setting. */
  display?: KioskDisplay;
  /** Settings → Wall screen → Font: a family id from lib/kioskClockFonts.ts. Missing from an older server (the default then). */
  clockFont?: string;
  /** Falling snow and rain behind Home; missing (an older server) means on. */
  weatherEffects?: boolean;
  /** Settings → Wall screen → Dim at night: the wall app turns the backlight down while the night clock is up. */
  nightDim?: { enabled: boolean; level: number };
  /** The resting clock: minutes awake after the last touch (Settings → Wall screen → Resting clock). Missing from older servers. */
  idleClock?: { awakeMinutes: number };
  /** How the timer-done alarm sounds; missing from an older server, so defaults then. */
  timerAlarm?: Partial<KioskTimerAlarm> | null;
  /** The picture frame (Settings → Wall screen → Picture frame): idle timing and/or schedule. Null when off; missing before migration 0095's server. */
  frame?: KioskFrameSettings | null;
  /** The household's colour theme id (lib/themes.ts); the screen wears it like the app. */
  theme?: string;
  meals: KioskMeal[];
  chores: KioskChore[];
  maintenance: KioskMaintenance[];
  reminders: KioskReminder[];
  /** Today's school-run departures and the nearest countdowns (Leaving & countdowns). Missing from older servers. */
  departures?: KioskDeparture[];
  countdowns?: KioskCountdown[];
  /** `pending`: calendars still downloading after a server restart; the next refresh has them. */
  calendar: KioskCalendar;
  /** Kids' chore points and rewards. Null/missing before the points migration. */
  points?: KioskPoints | null;
  /** Kids → Money shows (Spend, Invest and Give; the household uses wallets). Missing from older servers. */
  money?: boolean;
  /** The household's kids, oldest first. Missing from older servers. */
  kids?: KioskKid[];
  /** The household's parents and kids, oldest first (never pets), for dot letters and photos by name. Missing from older servers. */
  people?: KioskKid[];
  /** Ids of the kids a parent marked as staying home from school today (components/kiosk/homeToday.ts). Missing from older servers. */
  homeToday?: string[];
  /** Kids' grocery requests waiting for a parent. */
  groceryRequests?: KioskGroceryRequest[];
  /** Bonus chores a kid can take (migration 0077). */
  upForGrabs?: KioskPosting[];
  /** Kids' routines today, progress only (pop-ups and Home's pill; lib/kioskPopups.ts). */
  routines?: unknown[];
  /**
   * When morning routines open today (lib/routineWindow.ts): `schoolDay` is the server's verdict (the school
   * calendar and Calendar's one-tap "No school today"), which the screen ANDs with its own isSchoolDay;
   * `hatchWake` the kids' first Hatch wake-up today, "HH:MM" or null. Missing from older servers.
   */
  routineDay?: { schoolDay?: boolean; hatchWake?: string | null } | null;
  /** The web build this server serves (production only, else null): a new one makes the screen reload when idle (lib/kioskVersionReload.ts). */
  buildId?: string | null;
  /** Home's Tomorrow tile: tomorrow's first morning departure ("HH:MM") and garbage night. Missing from older servers. */
  tomorrow?: { morningDeparture: string | null; pickup: "trash" | "trash_recycling" | null } | null;
  /** Birthdays, the anniversary and holidays in the next 3 days: first names and the occasion only. */
  occasions?: KioskOccasion[];
  /** The Maintenance tab shows: the household has home (not vehicle) maintenance tasks. Missing from older servers. */
  maintenanceTab?: boolean;
  /**
   * The game-time chant (lib/kioskGameChant.ts): today's next game for one of the household's Sports teams
   * that the family will be home for, from the calendars. Only the team's short name, the sport, the
   * start and when a late game's show opens; null with none, missing from older servers.
   */
  game?: KioskGame | null;
}

export type KioskGameSport = "basketball" | "football" | "hockey" | "baseball" | "soccer" | "other";
export interface KioskGame {
  teamShort: string; sport: KioskGameSport;
  /** The real start. */
  startsAt: string;
  /** Only when its show opens early (a game at 7 PM or later opens at 6:45): when the button comes and when it goes. */
  showAt?: string; showUntil?: string;
  /** A Vikings football game in the NFL's months: the game hype (lib/kioskGameHype.ts) may end "Skol!". Missing otherwise. */
  skol?: boolean;
  /** A pregame show supplied for this game (a parent's or the owner's assistant's), only from about two minutes before its button comes: who says each line, in order. */
  show?: Array<{ role: "host" | "cohost" | "rookie"; text: string }>;
}

export interface KioskOccasion { id: string; kind: "birthday" | "anniversary" | "holiday"; text: string; daysAway: number; names: string[] }

// Kids holds chores, the kids' fantasy teams and grocery asks, as sections (components/kiosk/KioskKids.tsx).
export type Tab = "home" | "sitter" | "calendar" | "kids" | "meals" | "music" | "maintenance";
