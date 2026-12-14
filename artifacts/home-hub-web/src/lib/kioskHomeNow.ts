import type { LucideIcon } from "lucide-react";
import { wearNowSource } from "./kioskNowWear.ts";

// ── Home's "now" strip: time-bound lines at the top of wall-screen Home ─────
//
// For a line on Home while something matters this morning or evening
// ("Coat and hat today"). Home is meant to stay calm: something that happens
// at a time (leaving, a routine starting, a thermostat alert, rain) is a
// pop-up instead (lib/kioskPopups.ts, components/kiosk/KioskPopups.tsx), with
// at most a small pill on Home's clock afterwards. To plug in:
//
//   1. Put the data in the wall screen's summary (GET /api/kiosk/summary), the
//      one request Home already waits for. Never fetch from a source: Home
//      paints once, in its final layout, and a line that arrives later would
//      push everything down.
//   2. Write a source: a pure function of the summary and the screen's clock
//      that returns the lines it wants now (none most of the time). It runs on
//      every redraw (about every 15 seconds), so keep it cheap and never throw.
//   3. Add it to HOME_NOW_SOURCES below (one line), in its own file if it's
//      more than a few lines.
//
// Home shows at most HOME_NOW_MAX_ROWS lines (1 on a short window or under the alert line), highest
// `priority` first, each one fixed-height (HOME_NOW_ROW) with its text cut
// short rather than wrapped. A line can be tapped (open a tab, a sheet).

export interface HomeNowItem {
  /** Unique and stable across redraws ("leave:event-123"). */
  key: string;
  /** Higher shows first; ties keep the sources' order. Suggested: 100 urgent (leave now), 50 due soon, 10 all day. */
  priority: number;
  Icon: LucideIcon;
  /** One of the wall screen's TONES (icon background); omit for the default. */
  tone?: string;
  /** The line itself, short: "Leave in 12 min for swim". */
  text: string;
  /** Smaller, after the text, dropped first when space runs out: "Pool at 4:30". */
  detail?: string;
  /** What a tap does; omit for a line you can't tap. */
  onTap?: () => void;
}

/** What a source sees. `summary` is the screen's summary as the server sent it (read only the fields you added). */
export interface HomeNowContext {
  summary: Record<string, unknown> & { today: string };
  /** The screen's clock (it ticks every 15 seconds). */
  now: Date;
  /** Open a tab ("home", "calendar", "kids", "meals", "music") or a section of Kids ("kids/teams"; a section the screen doesn't have opens Kids as it was). */
  openTab: (tab: string) => void;
}

export type HomeNowSource = (context: HomeNowContext) => HomeNowItem[];

/** Every source, in order. */
export const HOME_NOW_SOURCES: HomeNowSource[] = [
  wearNowSource, // What to wear, mornings and evenings (lib/kioskNowWear.ts)
];

/** Big enough to read from across the kitchen (the owner found 56 px too small, 2026-12-14). */
export const HOME_NOW_ROW = 68;
export const HOME_NOW_MAX_ROWS = { normal: 2, compact: 1 } as const;

/** The lines to show now, best first, at most `max`. A source that throws is skipped. */
export function homeNowItems(context: HomeNowContext, max: number, sources: readonly HomeNowSource[] = HOME_NOW_SOURCES): HomeNowItem[] {
  const all: Array<HomeNowItem & { order: number }> = [];
  for (const source of sources) {
    try {
      for (const item of source(context)) all.push({ ...item, order: all.length });
    } catch {
      // One feature's mistake never takes Home down.
    }
  }
  return all.sort((a, b) => b.priority - a.priority || a.order - b.order).slice(0, max);
}

/** The strip's height for `count` lines (0 when there are none): rows plus the gaps between them. */
export function homeNowHeight(count: number, gap: number): number {
  return count > 0 ? count * HOME_NOW_ROW + (count - 1) * 8 + gap : 0;
}
