// Home's fixed sizes and the arithmetic that fits its rows to the screen (Home never scrolls).

import { KIOSK_ROW } from "@/components/kiosk/kioskSizes";
import { CHORE_ROW } from "./KioskChoreRow";

/** Home: a calm glance that fills the screen. Fixed heights, so it can be fitted exactly. */
export const HOME_GAP = 12;
/** Home shorter than this (in px, the tab's own area) keeps the top band to one line. */
export const HOME_SHORT_BELOW = 700;
export const HOME_ROW = KIOSK_ROW;
export const HOME_DAY_HEADING = 36;
/** "Coming up" card padding plus its title row (which holds the "+N more" button): pt-3 + h-12 + mb-0.5 + pb-3, compact pt-2 + h-12 + pb-2. */
export const HOME_CARD_CHROME = { normal: 74, compact: 64 };
export const HOME_TILES = { normal: 80, compact: 68 };
/**
 * Home's top bar (greeting, clock, date, weather; KioskHomeHeader.tsx) across the whole screen. It takes
 * `share` of Home's height, between `min` and `max`; a short window gets the compact one.
 */
export const HEADER = { min: 180, max: 270, share: 0.3, compact: 104, portraitShare: 0.2, portraitMax: 280 };
/** From this width, "Coming up" (long titles) gets the wider column: 5 to 6. */
export const HOME_WIDE_SPLIT_MIN_WIDTH = 1400;
/** The tile row has five slots from this width of Home (a window about 32 px wider); narrower, four. */
export const HOME_FIVE_TILES_MIN_WIDTH = 1200;
/** "Coming up" takes as many rows as its column has room for (the owner found a 5-row cap left Home looking empty). */
export const HOME_COMING_UP_MAX = Number.POSITIVE_INFINITY;
/** A quiet "Coming up" ends this far under its last row. */
export const COMING_UP_ROOM = 16;
/** Pills on the clock (thermostat, bus, leave-by, routine), most urgent first. */
export const HOME_PILLS_MAX = 2;
/** The Today card: padding, tonight's dinner (one row), the "Chores today" title, then whole chore rows. */
const TODAY_PAD = { normal: 24, compact: 16 };
/** GLASS's 1px border, top and bottom: left out, every sized Today card (portrait) came up 2px short of its last row. */
const TODAY_BORDER = 2;
export const TODAY_HEAD = 44;
/** On a school morning or a short window the chores list can shrink to this many rows (plus "+N more"). */
export const TODAY_MIN_ROWS = 2;
/**
 * A chores list narrower than this (px; Today's half of a 1024 px landscape screen) gets the narrow rows (small
 * stars, round Done): with the usual ones a chore's name had about 130 px, and a long one didn't fit whole.
 */
export const TODAY_NARROW_BELOW = 500;
export function todayCardHeight(compact: boolean, choreRows: number): number {
  return TODAY_PAD[compact ? "compact" : "normal"] + TODAY_BORDER + KIOSK_ROW[compact ? "compact" : "normal"] + TODAY_HEAD + choreRows * CHORE_ROW;
}
/** Portrait, the forecast card (when rain, snow or a big swing is coming) needs about this much width beside nothing else. */
export const FORECAST_MIN_WIDTH = 400;

/**
 * `heading`: a day name, never left alone at the bottom. `note`: text that
 * isn't an item (not counted in "+N more"). `work`: a work event, which only
 * gets a slot once every family thing that day has one. `day`: the item's
 * date, so "+N more" can open the Calendar page that has them.
 */
/** `extra`: later in the week, only to fill space left over; never counted in "+N more". */
export interface HomeRow { key: string; height: number; /** A title that wraps: its height is worked out from the column's width; `aside`: px beside it for this row only (people dots, the work mark, a reminder's person). */ text?: string; aside?: number; heading?: boolean; note?: boolean; work?: boolean; today?: boolean; day?: string; extra?: boolean; node: React.ReactNode }
interface HomeFit { shown: HomeRow[]; hidden: number; hiddenWork: number; height: number; firstHiddenDay: string | null }

const isHomeItem = (row: HomeRow) => !row.heading && !row.note;

/** The rows that fit in `space` (at most `maxItems` items), in order, never ending on a lone heading. */
function fitInOrder(rows: HomeRow[], space: number, maxItems: number): { shown: HomeRow[]; height: number } {
  const shown: HomeRow[] = [];
  let used = 0;
  let items = 0;
  for (const row of rows) {
    if (used + row.height > space || (isHomeItem(row) && items >= maxItems)) break;
    shown.push(row);
    used += row.height;
    if (isHomeItem(row)) items += 1;
  }
  while (shown.length && shown[shown.length - 1].heading) used -= shown.pop()!.height;
  return { shown, height: used };
}

/**
 * What fits, family first: while a family thing on some day (today, tomorrow)
 * doesn't fit, that day's last-shown work event gives up its slot. Hidden
 * ones are counted apart, so the card can say "+2 more · +3 work".
 */
export function fitHomeRows(rows: HomeRow[], space: number, maxItems: number): HomeFit {
  let candidates = rows;
  let fit = fitInOrder(candidates, space, maxItems);
  for (;;) {
    const shownKeys = new Set(fit.shown.map(row => row.key));
    const daysMissingFamily = new Set(candidates
      .filter(row => row.day && !row.extra && isHomeItem(row) && !row.work && !shownKeys.has(row.key))
      .map(row => row.day));
    const lastWork = [...fit.shown].reverse().find(row => row.work && !row.extra && row.day && daysMissingFamily.has(row.day));
    if (!lastWork) break;
    candidates = candidates.filter(row => row !== lastWork);
    fit = fitInOrder(candidates, space, maxItems);
  }
  const shownKeys = new Set(fit.shown.map(row => row.key));
  const left = rows.filter(row => isHomeItem(row) && !row.extra && !shownKeys.has(row.key));
  return { ...fit, hidden: left.filter(row => !row.work).length, hiddenWork: left.filter(row => row.work).length, firstHiddenDay: left.find(row => row.day)?.day ?? null };
}

/** A Coming up row's height by how many lines its title wraps to (owner, 2026-12-17: nothing cut off). */
export const HOME_ROW_LINES = { normal: [56, 80, 108], compact: [48, 70, 96] } as const;
/** The title's size in px (KIOSK_TEXT.row / rowCompact), for measuring. */
export const HOME_ROW_PX = { normal: 20, compact: 18 } as const;
/** What every Coming up row's title doesn't get of the card's width: padding, the colour bar, the time and their gaps. */
export const HOME_ROW_ASIDE = { normal: 40 + 6 + 96 + 2 * 16, compact: 32 + 6 + 84 + 2 * 12 } as const;
