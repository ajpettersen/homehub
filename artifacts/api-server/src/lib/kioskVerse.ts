// The wall screen ticker's only line since 2026-12-15 (the owner's choice, replacing games, jokes, facts,
// countdowns and family lines): one Bible verse a day from the Berean Standard Bible (the owner's choice,
// 2026-12-15: reads like the NIV/ESV and is public domain, so no key or fetch; NIV and ESV would need permission),
// word for word from the built-in lists, labelled "(BSB)" as the BSB invites for verbatim text. Seasonal since
// 2026-12-18 ("Bible verses should be more seasonal"): lib/kioskVerseCalendar.ts says what a date is (Christmas Day,
// Advent, Lent, summer…), and the verse comes from that day's own verse or its season's pool
// (lib/kioskVerseSeasons.ts), else from the general list (lib/kioskVerses.ts). No fetch, no AI. Picked by the
// household's local date, so every screen in the house shows the same verse all day. The screen decides when it
// shows: from the end of the night clock for the hours set in Settings (components/kiosk/schoolMorningView.ts
// `verseShowing`). Never log a verse.

import { VERSES, type Verse } from "./kioskVerses";
import { DAY_VERSES, SEASON_VERSES } from "./kioskVerseSeasons";
import { VERSE_LABELS, dayNumber, poolIndex, versePlan, type VerseDay, type VersePool } from "./kioskVerseCalendar";
import { finishItems, localNow, type TickerItem } from "./kioskTicker";

/**
 * Which general verse a date gets: consecutive days walk the list, so no verse repeats within a year (there are more
 * than 366). Days that show a seasonal verse skip their turn, so the general list still never repeats within a year.
 */
export function verseIndex(date: string, count = VERSES.length): number {
  const days = dayNumber(date);
  if (!Number.isFinite(days) || count <= 0) return 0;
  return ((days % count) + count) % count;
}

/** A date's verse and, when it's a seasonal one, the season or day it's for. */
export function verseForDate(date: string): { verse: Verse; season: VerseDay | VersePool | null } {
  const plan = versePlan(date);
  if (plan.kind === "day") return { verse: DAY_VERSES[plan.day], season: plan.day };
  if (plan.kind === "pool") {
    const verses = SEASON_VERSES[plan.pool];
    return { verse: verses[poolIndex(plan.pool, plan.start, plan.use, verses.length)], season: plan.pool };
  }
  return { verse: VERSES[verseIndex(date)], season: null };
}

/** The translation's short name on the line, and its name on the detail card. */
export const VERSE_TRANSLATION = { abbreviation: "BSB", name: "Berean Standard Bible" } as const;

/**
 * Today's verse as a ticker line: "This is the day that the LORD has made… — Psalm 118:24 (BSB)". The detail card
 * names the translation, and under it the season or day a seasonal verse is for ("For Advent"; none for winter,
 * spring, summer and fall).
 */
export function verseOfTheDay(date: string): TickerItem {
  const { verse: [reference, text], season } = verseForDate(date);
  const detail = `${reference}, ${VERSE_TRANSLATION.name}`;
  const label = season ? VERSE_LABELS[season] : null;
  return finishItems([{
    id: `verse:${date}`, kind: "verse", icon: "verse",
    text: `${text} — ${reference} (${VERSE_TRANSLATION.abbreviation})`,
    detail: label ? `${detail}\nFor ${label}` : detail,
    rank: 0, at: 0,
  }])[0];
}

/** Today's verse for the screen's time zone. */
export function verseForZone(timeZone: string, now = new Date()): TickerItem {
  return verseOfTheDay(localNow(timeZone, now).date);
}
