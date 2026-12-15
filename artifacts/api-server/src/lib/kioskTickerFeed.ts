// The wall screen ticker's line for one household. Since 2026-12-15 it is only the Bible verse of the day
// (lib/kioskVerse.ts, the owner's choice): no games, jokes, facts, countdowns or family lines, so nothing is
// fetched and nothing waits. Settings → Wall screen → Verse of the day is its on/off (`enabled`) and how many
// hours it shows after the night clock (`verseHours`; the screen decides the hours from its own clock). The old kinds, teams and
// garbage-night settings are still stored; the teams and the Sports switch now only feed the morning screen's
// Sports news (lib/kioskSportsNews.ts). Never log what's in a line.

import { type TickerItem } from "./kioskTicker";
import { getTickerSettings } from "./kioskTickerSettings";
import { verseForZone } from "./kioskVerse";

export interface TickerAnswer {
  items: TickerItem[];
  /** How many hours the screen shows the verse, from the end of its night clock (Settings, 1–12). */
  verseHours: number;
  /** How soon the screen should ask again. */
  refreshSeconds: number;
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; answer: TickerAnswer }>();

export async function buildTicker(scope: { householdId: number; propertyIds: number[] }, timeZone: string, now = new Date()): Promise<TickerAnswer> {
  const key = `${scope.householdId}:${timeZone}`;
  const nowMs = now.getTime();
  const cached = cache.get(key);
  if (cached && nowMs - cached.at < CACHE_MS) return cached.answer;

  const { settings } = await getTickerSettings(scope.householdId);
  const answer: TickerAnswer = settings.enabled
    ? { items: [verseForZone(timeZone, now)], verseHours: settings.verseHours, refreshSeconds: 600 }
    : { items: [], verseHours: settings.verseHours, refreshSeconds: 300 };
  cache.set(key, { at: nowMs, answer });
  if (cache.size > 200) for (const [k, v] of cache) if (nowMs - v.at > CACHE_MS) cache.delete(k);
  return answer;
}

/** A settings change shows on the next ask, not 30 seconds later. */
export function forgetTicker(householdId: number): void {
  for (const key of cache.keys()) if (key.startsWith(`${householdId}:`)) cache.delete(key);
}
