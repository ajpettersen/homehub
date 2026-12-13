import { ListChecks } from "lucide-react";
import type { HomeNowItem, HomeNowSource } from "./kioskHomeNow";

// Home's "now" strip: kids' routines whose window is open on the screen's
// clock, one line per routine name ("Morning · Ava 3/6 · Ben ✓"), until every
// kid has finished it. The data is `summary.routines` (routes/kiosk.ts); the
// steps themselves are in Kids → Routines, which a tap opens.

interface SummaryRoutine {
  id: string; name: string; kidName: string;
  startsAt: string; endsAt: string; finished: boolean; done: number; total: number;
}

function minutesOf(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}${hour < 12 ? " am" : " pm"}`;
}

function isRoutine(value: unknown): value is SummaryRoutine {
  const r = value as SummaryRoutine;
  return !!r && typeof r.name === "string" && typeof r.kidName === "string" && typeof r.startsAt === "string"
    && typeof r.endsAt === "string" && typeof r.done === "number" && typeof r.total === "number";
}

export const routinesNowSource: HomeNowSource = ({ summary, now, openTab }) => {
  const list = Array.isArray(summary.routines) ? summary.routines.filter(isRoutine) : [];
  const minute = now.getHours() * 60 + now.getMinutes();
  const open = list.filter(routine => minute >= minutesOf(routine.startsAt) && minute < minutesOf(routine.endsAt));
  const byName = new Map<string, SummaryRoutine[]>();
  for (const routine of open) byName.set(routine.name, [...(byName.get(routine.name) ?? []), routine]);
  // With two routines open and room for one line, the one ending soonest
  // wins, then the one with more kids still going.
  const groups = [...byName.entries()]
    .filter(([, routines]) => !routines.every(routine => routine.finished))
    .sort(([, a], [, b]) => Math.min(...a.map(r => minutesOf(r.endsAt))) - Math.min(...b.map(r => minutesOf(r.endsAt)))
      || b.filter(r => !r.finished).length - a.filter(r => !r.finished).length);
  const items: HomeNowItem[] = [];
  for (const [name, routines] of groups) {
    // Who's still going first, then who's done.
    const sorted = [...routines].sort((a, b) => Number(a.finished) - Number(b.finished));
    const kids = sorted.map(routine => `${routine.kidName} ${routine.finished ? "✓" : `${routine.done}/${routine.total}`}`).join(" · ");
    const ends = Math.max(...routines.map(routine => minutesOf(routine.endsAt)));
    const endsAt = routines.find(routine => minutesOf(routine.endsAt) === ends)!.endsAt;
    items.push({
      key: `routine:${name}`,
      priority: 60,
      Icon: ListChecks,
      text: `${name} · ${kids}`,
      detail: `until ${timeLabel(endsAt)}`,
      onTap: () => openTab("kids/routines"),
    });
  }
  return items;
};
