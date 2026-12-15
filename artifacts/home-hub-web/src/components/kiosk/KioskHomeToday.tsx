// Home's Today card (dinner and today's chores) and the rows of Coming up.

import { Check, BellRing, ChevronRight, ListChecks, UtensilsCrossed, Wrench } from "lucide-react";
import { KIOSK_ROW, KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { minutesSince, reminderTimeLabel, type KioskReminder } from "@/components/kiosk/KioskReminders";
import { PeopleDots, WORK_TITLE, WorkMark, colorOf, isWorkEvent, type CalendarColor, type KioskEvent, eventWhen } from "@/components/kiosk/KioskCalendar";
import type { KioskChore, KioskMaintenance, KioskSummary, Tab } from "./kioskTypes";
import { shortDay, GLASS, TONES, Avatar, byKidOrder } from "./kioskLayout";
import { CHORE_ROW, ChoreRow } from "./KioskChoreRow";
import { TODAY_HEAD, todayCardHeight } from "./kioskHomeFit";

/** "HH:MM" on the screen's clock, for putting events and reminders in one list. */
export function localClock(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export type TodayItem =
  | { kind: "event"; key: string; sort: string; event: KioskEvent }
  | { kind: "reminder"; key: string; sort: string; reminder: KioskReminder }
  | { kind: "maintenance"; key: string; sort: string; task: KioskMaintenance };

/** `day`: the day the row is listed under (today or tomorrow), for "Starts" / "Last day". */
export function TodayRow({ item, now, today, day = today, colors, compact = false }: { item: TodayItem; now: Date; today: string; day?: string; colors: Map<string, CalendarColor>; compact?: boolean }) {
  if (item.kind === "event") {
    const isPast = !item.event.allDay && new Date(item.event.end ?? item.event.start) <= now;
    const color = colorOf(colors, item.event);
    const work = isWorkEvent(item.event);
    return (
      <div style={color.vars} className={`flex w-full items-center ${compact ? "gap-3" : "gap-4"} ${isPast ? "opacity-45" : ""}`}>
        <span className={`h-8 w-1.5 shrink-0 rounded-full ${color.dot} ${work ? "opacity-60" : ""}`} />
        <span className={`shrink-0 ${KIOSK_TEXT.meta} ${compact ? "w-[5.25rem]" : "w-24"} ${color.text}`}>{eventWhen(item.event, day, now)}</span>
        {work && <WorkMark className="h-5 w-5" />}
        <span className={`min-w-0 flex-1 truncate ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} ${work ? WORK_TITLE : ""}`}>{item.event.title}</span>
        <PeopleDots event={item.event} className="h-3.5 w-3.5" />
      </div>
    );
  }
  if (item.kind === "reminder") {
    const { reminder } = item;
    const due = !reminder.doneToday && minutesSince(reminder.time, now) >= 0;
    return (
      <div className={`flex w-full items-center ${compact ? "gap-3" : "gap-4"} ${reminder.doneToday ? "opacity-45" : ""}`}>
        {/* Takes the event bar's 6px, so the time and title line up with the events' (overhanging into the gap, not out of the list). */}
        <BellRing className={`-mr-[10px] h-4 w-4 shrink-0 ${due ? "text-violet-600 dark:text-violet-400" : "text-muted-foreground"}`} />
        <span className={`${compact ? "w-[5.25rem]" : "w-24"} shrink-0 ${KIOSK_TEXT.meta} text-violet-600 dark:text-violet-400`}>{reminderTimeLabel(reminder.time)}</span>
        <span className={`min-w-0 flex-1 truncate ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} ${reminder.doneToday ? "line-through" : ""}`}>{reminder.title}</span>
        {reminder.personName && <Avatar name={reminder.personName} initials={reminder.personInitials} color={reminder.personColor} size="h-9 w-9 text-sm" />}
        {reminder.doneToday && <Check className="h-6 w-6 shrink-0 text-emerald-600" aria-label="Done" />}
      </div>
    );
  }
  const { task } = item;
  return (
    <div className="flex w-full items-center gap-4">
      <Wrench className="h-5 w-5 shrink-0 text-muted-foreground" />
      <span className={`w-24 shrink-0 ${KIOSK_TEXT.meta} ${task.isOverdue ? "text-destructive" : "text-muted-foreground"}`}>
        {task.isOverdue ? "Overdue" : shortDay(task.nextDueDate, today)}
      </span>
      <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.row}`}>{task.title}</span>
    </div>
  );
}

/**
 * Today: tonight's dinner as one line, then today's chores with Done buttons
 * (kids check off from Home), oldest kid first. Whole rows only; whatever
 * doesn't fit is "+N more" in the chores title, which opens Kids.
 */
export function HomeToday({ summary, compact, height, onOpen, choresAfter = null }: {
  summary: KioskSummary; compact: boolean; height: number; onOpen: (tab: Tab) => void;
  /** Before the bus on a school day ("HH:MM"): chores wait until it has left (the summary's chores are empty then). */
  choresAfter?: string | null;
}) {
  const todayDow = new Date(`${summary.today}T12:00:00`).getDay();
  const dinner = summary.meals.find(meal => meal.dayOfWeek === todayDow && meal.mealType === "dinner");
  // Taking turns, oldest kid first (each kid's first chore, then each kid's second…), so every kid sees one of theirs.
  const order = byKidOrder(summary.kids ?? []);
  const byKid = new Map<string, KioskChore[]>();
  for (const chore of summary.chores) {
    const key = chore.assigneeName ?? "Anyone";
    byKid.set(key, [...(byKid.get(key) ?? []), chore]);
  }
  const lists = [...byKid.entries()].sort(([a], [b]) => order(a, b)).map(([, list]) => list);
  const chores: KioskChore[] = [];
  for (let i = 0; chores.length < summary.chores.length; i++) for (const list of lists) if (list[i]) chores.push(list[i]);
  const rowHeight = KIOSK_ROW[compact ? "compact" : "normal"];
  const fits = Math.max(0, Math.floor((height - todayCardHeight(compact, 0)) / CHORE_ROW));
  // "+N more" needs a hidden chore to point at, so a list one row too long shows one row fewer.
  const shown = chores.slice(0, fits);
  const hidden = chores.length - shown.length;
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  return (
    <section className={`flex min-h-0 shrink-0 flex-col overflow-hidden rounded-[1.75rem] ${compact ? "px-4 py-2" : "px-5 py-3"} ${GLASS}`} style={{ height }} aria-label="Today">
      <button type="button" onClick={() => onOpen("meals")} className="flex w-full min-w-0 shrink-0 items-center gap-4 border-b border-border/60 text-left active:opacity-70" style={{ height: rowHeight }}>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TONES.accent}`}><UtensilsCrossed className="h-5 w-5" /></span>
        <span className={`w-[4.5rem] shrink-0 text-muted-foreground ${KIOSK_TEXT.meta}`}>Dinner</span>
        <span className={`min-w-0 flex-1 truncate ${text} ${dinner ? "" : "text-muted-foreground"}`}>{dinner ? dinner.meal : "Not planned yet"}</span>
      </button>
      <h2 className={`flex shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`} style={{ height: TODAY_HEAD }}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES.secondary}`}><ListChecks className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="flex-1 truncate">Chores today</span>
        {choresAfter ? (
          <span className={`normal-case tracking-normal text-muted-foreground ${KIOSK_TEXT.meta}`}>After the bus</span>
        ) : chores.length === 0 ? (
          <span className={`normal-case tracking-normal text-foreground ${KIOSK_TEXT.meta}`}>All done 🎉</span>
        ) : hidden > 0 ? (
          <button type="button" onClick={() => onOpen("kids")} className={`-mr-2 flex h-11 shrink-0 items-center gap-1.5 rounded-2xl px-3 normal-case tracking-normal text-primary active:bg-primary/10 ${KIOSK_TEXT.button}`}>
            +{hidden} more <ChevronRight className="h-5 w-5" />
          </button>
        ) : (
          <span className={`normal-case tracking-normal tabular-nums ${KIOSK_TEXT.meta}`}>{chores.length} left</span>
        )}
      </h2>
      <ul className="min-h-0">
        {shown.map(chore => <li key={chore.id} style={{ height: CHORE_ROW }} className="flex items-center"><ChoreRow chore={chore} /></li>)}
      </ul>
    </section>
  );
}

/**
 * "Chores left today", the same count as the app's Home (api-server
 * lib/kioskChores.ts choreLeftToday): due today or earlier, or undated; not
 * one waiting for a parent's approval, and not a one-off due later (Kids →
 * Chores still lists those, so a kid can get ahead).
 */
export function choresLeftToday(chores: KioskChore[], today: string): KioskChore[] {
  return chores.filter(chore => !chore.awaitingApproval && (!chore.dueDate || chore.dueDate <= today));
}
