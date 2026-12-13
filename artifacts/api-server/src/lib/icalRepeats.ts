import type { VEvent } from "node-ical";

/**
 * Repeating calendar events HomeHub won't expand: HOURLY and faster, or a
 * rule that repeats within a day (several BYHOUR / BYMINUTE / BYSECOND
 * values). No family or school calendar needs those, and node-ical builds
 * every instance before any cap applies: a DAILY rule with BYMINUTE=0..59
 * over a few weeks is tens of thousands of them, and adding BYSECOND runs
 * the server out of memory. Used by lib/kioskFeeds.ts and lib/schoolCalendar.ts
 * before calling expandRecurringEvent.
 *
 * node-ical's rrule options today are words and camelCase ("DAILY", byHour);
 * older versions used rrule.js's numbers (HOURLY = 4) and lowercase keys.
 * Both are checked, so an upgrade can't quietly switch this off again.
 */
export function tooFrequent(event: Pick<VEvent, "rrule">): boolean {
  const options = (event.rrule as unknown as { options?: Record<string, unknown> } | undefined)?.options;
  if (!options) return false;
  const freq = options.freq;
  if (typeof freq === "number" ? freq >= 4 : typeof freq === "string" && /^(HOURLY|MINUTELY|SECONDLY)$/i.test(freq)) return true;
  const many = (value: unknown) => Array.isArray(value) && value.length > 1;
  return ["byHour", "byMinute", "bySecond", "byhour", "byminute", "bysecond"].some(key => many(options[key]));
}

/**
 * More excluded dates (EXDATE) than any real calendar has. node-ical checks
 * every instance of an all-day repeat against the whole list, so 100,000 of
 * them stall the server for seconds (minutes over the school calendar's
 * window). Such an event is skipped, not expanded.
 */
export const MAX_EXDATES = 1_000;
export function tooManyExdates(event: Pick<VEvent, "exdate">): boolean {
  const exdate = (event as { exdate?: unknown }).exdate;
  return !!exdate && typeof exdate === "object" && Object.keys(exdate).length > MAX_EXDATES;
}

/** Repeating events one calendar may expand per read, so a feed of thousands of them can't hold the server up. */
export const MAX_REPEATS_EXPANDED = 2_000;
