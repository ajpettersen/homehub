// Nothing on the wall screen is cut off (owner, 2026-12-17: "Nothing on the wall
// screen should get cut off on text"; kids who can't read the whole chore won't
// know what to do). Lists whose rows can grow (a chore that wraps to two or three
// lines) measure invisible copies of their rows, step the type down evenly to a
// floor that still reads across a kitchen, and only then show fewer rows behind
// "+N more" or a pager. Pure helpers, tested by test/kiosk-text-fit.test.mjs; the
// hooks that measure are in useTextFit.ts.

/**
 * A row's main text, largest first: a chore, a routine step, a reward. Every
 * list (or every column of one tab) wears one step, the smallest any needed.
 * Never below 16px: chore names are read by kids from across the kitchen.
 */
export const ROW_TYPE = [
  "text-xl leading-snug",
  "text-lg leading-snug",
  "text-[17px] leading-snug",
  "text-base leading-snug",
] as const;
export const ROW_TYPE_SMALLEST = ROW_TYPE.length - 1;

/**
 * The gym screen's workout cards (components/kiosk/KioskGymWorkouts.tsx): ROW_TYPE's steps, then smaller, down to
 * 11px. That screen shows every workout of a kind whole, side by side, with nothing behind a pager (AJ, 2026-12-24:
 * "display the entire workout at one time with out clicking"; "the font can get small we will be walking right up
 * to it"), so it goes below ROW_TYPE's floor. `title` is a card's title; `name` an exercise's name; `detail` the
 * lines under it (sets × reps, weight, time, its notes) and the card's when and whose, never bigger than the name.
 */
export const GYM_ROW_TYPE = [
  { title: "text-2xl leading-tight", name: ROW_TYPE[0], detail: "text-base leading-snug" },
  { title: "text-2xl leading-tight", name: ROW_TYPE[1], detail: "text-base leading-snug" },
  { title: "text-xl leading-tight", name: ROW_TYPE[2], detail: "text-[15px] leading-snug" },
  { title: "text-xl leading-tight", name: ROW_TYPE[3], detail: "text-[15px] leading-snug" },
  { title: "text-lg leading-tight", name: "text-[15px] leading-snug", detail: "text-sm leading-snug" },
  { title: "text-lg leading-tight", name: "text-sm leading-snug", detail: "text-[13px] leading-snug" },
  { title: "text-base leading-tight", name: "text-[13px] leading-snug", detail: "text-[12px] leading-snug" },
  { title: "text-[15px] leading-tight", name: "text-[12px] leading-snug", detail: "text-[11px] leading-snug" },
  { title: "text-sm leading-tight", name: "text-[11px] leading-snug", detail: "text-[11px] leading-snug" },
] as const;
export const GYM_ROW_TYPE_SMALLEST = GYM_ROW_TYPE.length - 1;

const sum = (list: number[]) => list.reduce((total, height) => total + height, 0);

/** Whether rows of these heights all fit in `room` px. */
export function allFit(heights: number[], room: number): boolean {
  return sum(heights) <= room;
}

/**
 * How many rows (from the first) fit in `room` px. When they don't all fit,
 * `moreHeight` px is kept for the "+N more" line. Always at least one row when
 * there is one, so a card is never all title and no content.
 */
export function fitCount(heights: number[], room: number, moreHeight = 0): number {
  if (allFit(heights, room)) return heights.length;
  let used = 0;
  let count = 0;
  while (count < heights.length && used + heights[count] <= room - moreHeight) used += heights[count++];
  return heights.length > 0 ? Math.max(1, count) : 0;
}

/**
 * Splits rows into pages of whole rows whose heights add up to no more than
 * `room` px (at least one row a page). Returns [from, to) per page.
 */
export function pagesByHeight(heights: number[], room: number): Array<[number, number]> {
  const pages: Array<[number, number]> = [];
  let from = 0;
  while (from < heights.length) {
    let to = from;
    let used = 0;
    while (to < heights.length && (to === from || used + heights[to] <= room)) used += heights[to++];
    pages.push([from, to]);
    from = to;
  }
  return pages.length ? pages : [[0, 0]];
}

/**
 * The step a list asks for after measuring at `level`: one smaller when its
 * rows don't fit and there is a smaller one, otherwise what it already asked
 * (`asked`, kept while its content is the same, so a list that fits once the
 * type is smaller doesn't ask to grow back and flicker).
 */
export function nextStep(asked: number, level: number, fits: boolean, smallest = ROW_TYPE_SMALLEST): number {
  return !fits && level < smallest ? Math.max(asked, level + 1) : asked;
}
