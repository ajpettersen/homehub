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
/** The clock and weather never get less than this; whatever Home doesn't need also goes to them. */
/** compactWide: a short landscape window (1280x650 under the Kiosk mode strip) still fits the clock, date and weather in a line at 108. */
export const HERO_MIN = { tall: 200, wide: 150, compact: 96, compactWide: 108 };
/**
 * Landscape: the clock, date and weather take just this much at the top of
 * the left column (the owner found the old, stretchy hero mostly blank
 * space); what's left goes to the forecast, today's chores and dinner.
 */
export const HERO_WIDE = 156;
/** On a bigger landscape screen (the 12.7" tablet, a monitor) the clock gets this share of Home's height instead, when that's more. */
export const HERO_WIDE_SHARE = 0.18;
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
export const TODAY_HEAD = 44;
/** On a school morning or a short window the chores list can shrink to this many rows (plus "+N more"). */
export const TODAY_MIN_ROWS = 2;
export function todayCardHeight(compact: boolean, choreRows: number): number {
  return TODAY_PAD[compact ? "compact" : "normal"] + KIOSK_ROW[compact ? "compact" : "normal"] + TODAY_HEAD + choreRows * CHORE_ROW;
}
/** Landscape with the forecast folded away: the clock gets this share of the column instead. */
export const HERO_WIDE_FOLDED_SHARE = 0.3;
/**
 * Portrait with something coming up: the clock takes this share of Home on a
 * busy day, up to the larger share on a quiet one, and the cards fill the rest.
 */
export const HERO_TALL_SHARE = { busy: 0.22, quiet: 0.34 };
/** Morning, midday and evening need about this much width. */
export const FORECAST_MIN_WIDTH = 400;
/** Wide screens: a column at least this wide puts the weather beside the clock rather than under it. */
export const HERO_SIDE_BY_SIDE_MIN_WIDTH = 560;
/** The hero height that fits two rows of pills plus the "Kiosk mode" label in its corner (48 + 8 + 48 + 8 + 28, py-2); its "hold the clock" line adds 16. */
export const HERO_CORNER_THREE_ROWS = 156;
/** The corner's rows one under another: py-2 plus each row and the 8 px gaps between them (pills and the Radar button are 48 px). */
export function heroCornerHeight(rows: number[]): number {
  return 16 + rows.reduce((sum, row) => sum + row, 0) + Math.max(0, rows.length - 1) * 8;
}

/**
 * `heading`: a day name, never left alone at the bottom. `note`: text that
 * isn't an item (not counted in "+N more"). `work`: a work event, which only
 * gets a slot once every family thing that day has one. `day`: the item's
 * date, so "+N more" can open the Calendar page that has them.
 */
/** `extra`: later in the week, only to fill space left over; never counted in "+N more". */
export interface HomeRow { key: string; height: number; heading?: boolean; note?: boolean; work?: boolean; today?: boolean; day?: string; extra?: boolean; node: React.ReactNode }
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
