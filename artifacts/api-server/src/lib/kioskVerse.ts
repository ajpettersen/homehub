// The wall screen ticker's only line since 2026-12-15 (the owner's choice, replacing games, jokes, facts,
// countdowns and family lines): one Bible verse a day from the Berean Standard Bible (the owner's choice,
// 2026-12-15: reads like the NIV/ESV and is public domain, so no key or fetch; NIV and ESV would need permission),
// word for word from the built-in list in lib/kioskVerses.ts, labelled "(BSB)" as the BSB invites for verbatim
// text. No fetch, no AI. Picked by the household's local date, so every screen in the house shows the same verse
// all day. The screen decides when it shows: from the end of the night clock for the hours set in Settings
// (components/kiosk/schoolMorningView.ts `verseShowing`).

import { VERSES } from "./kioskVerses";
import { finishItems, localNow, type TickerItem } from "./kioskTicker";

const DAY_MS = 86_400_000;

/** Which verse a date gets: consecutive days walk the list, so no verse repeats within a year (there are more than 366). */
export function verseIndex(date: string, count = VERSES.length): number {
  const days = Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
  if (!Number.isFinite(days) || count <= 0) return 0;
  return ((days % count) + count) % count;
}

/** The translation's short name on the line, and its name on the detail card. */
export const VERSE_TRANSLATION = { abbreviation: "BSB", name: "Berean Standard Bible" } as const;

/** Today's verse as a ticker line: "This is the day that the LORD has made… — Psalm 118:24 (BSB)". */
export function verseOfTheDay(date: string): TickerItem {
  const [reference, text] = VERSES[verseIndex(date)];
  return finishItems([{
    id: `verse:${date}`, kind: "verse", icon: "verse",
    text: `${text} — ${reference} (${VERSE_TRANSLATION.abbreviation})`,
    detail: `${reference}, ${VERSE_TRANSLATION.name}`,
    rank: 0, at: 0,
  }])[0];
}

/** Today's verse for the screen's time zone. */
export function verseForZone(timeZone: string, now = new Date()): TickerItem {
  return verseOfTheDay(localNow(timeZone, now).date);
}
