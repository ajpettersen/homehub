// Home's Today card (dinner and today's chores) and the rows of Coming up.

import { Check, BellRing, ChevronRight, ListChecks, Sunrise, UtensilsCrossed, Wrench } from "lucide-react";
import { KIOSK_ROW, KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { minutesSince, reminderTimeLabel, type KioskReminder } from "@/components/kiosk/KioskReminders";
import { PeopleDots, WORK_TITLE, WorkMark, colorOf, isWorkEvent, type CalendarColor, type KioskEvent, eventWhen } from "@/components/kiosk/KioskCalendar";
import type { KioskChore, KioskMaintenance, KioskSummary, Tab } from "./kioskTypes";
import { shortDay, GLASS, TONES, Avatar, byKidOrder } from "./kioskLayout";
import { CHORE_ROW, ChoreRow } from "./KioskChoreRow";
import { allFit, fitCount, nextStep, ROW_TYPE } from "./kioskTextFit";
import { MEASURER, type Measured, useBoxSize, useMeasured, useStepNeed } from "./useTextFit";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TODAY_HEAD, TODAY_MIN_ROWS, TODAY_NARROW_BELOW } from "./kioskHomeFit";
import { morningRoutines } from "./schoolMorningView";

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
        <span className={`min-w-0 flex-1 break-words leading-snug ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} ${work ? WORK_TITLE : ""}`}>{item.event.title}</span>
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
        <span className={`min-w-0 flex-1 break-words leading-snug ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} ${reminder.doneToday ? "line-through" : ""}`}>{reminder.title}</span>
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
      <span className={`min-w-0 flex-1 break-words leading-snug ${KIOSK_TEXT.row}`}>{task.title}</span>
    </div>
  );
}

/** summary.routines: progress only (api-server routes/kiosk.ts). */
interface RoutineSummary { kidName: string; kidColor?: string | null; startsAt: string; finished: boolean; done?: number; total?: number }

/**
 * How many of the first chores the Today card always makes room for: the TODAY_MIN_ROWS Home sizes it for, as
 * far as its room holds rows of the usual height (and never more than there are).
 */
export function todayRowsKept(chores: number, room: number): number {
  return Math.min(chores, Math.max(1, Math.min(TODAY_MIN_ROWS, Math.floor(room / CHORE_ROW))));
}

/**
 * The type step the Today card needs so its first `kept` chores fit whole: one smaller while they don't and a
 * name wraps. useStepNeed keeps the size when a long list can't all fit anyway (the rest is "+N more"), but a
 * font whose letters run wider (Settings → Wall screen → Font) can wrap the first names onto one more line,
 * leaving one chore where Home made room for two, or a first chore taller than the whole list and cut off.
 * Smaller type comes first then (owner, 2026-12-17). Kept while the content stays the same.
 */
function useFirstRowsNeed(content: string, level: number, measured: Measured | null, room: number, kept: number): number {
  const [asked, setAsked] = useState<{ content: string; need: number }>({ content, need: 0 });
  const current = asked.content === content ? asked.need : 0;
  useLayoutEffect(() => {
    if (!measured || room < CHORE_ROW || kept <= 0) return;
    const fits = allFit(measured.heights.slice(0, kept), room) || !measured.wraps;
    const need = nextStep(current, level, fits);
    if (need !== current || asked.content !== content) setAsked({ content, need });
  });
  return current;
}

/**
 * Today: tonight's dinner as one line, then today's chores with Done buttons
 * (kids check off from Home), oldest kid first. Whole rows only; whatever
 * doesn't fit is "+N more" in the chores title, which opens Kids.
 */
export function HomeToday({ summary, compact, height, onOpen, onOpenKid, choresAfter = null, waiting = 0, setAside = false }: {
  summary: KioskSummary; compact: boolean; height: number; onOpen: (tab: Tab) => void;
  /** "+N more": Kids → Chores with the kid whose chore is first to be left off here (null: anyone's). */
  onOpenKid?: (name: string | null) => void;
  /** Before the bus on a school day ("HH:MM"): chores wait until it has left (the summary's chores are empty then). */
  choresAfter?: string | null;
  /** Before the bus: how many of today's chores are waiting for it. */
  waiting?: number;
  /** Some of today's chores belong to a kid staying home today and aren't listed here: never "All done". */
  setAside?: boolean;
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
  // Whole rows in the list's own measured room (dinner may take two lines).
  const [listRef, listSize] = useBoxSize<HTMLDivElement>();
  const room = listSize.height;
  const fits = Math.max(0, Math.floor(room / CHORE_ROW));
  // Chore names wrap rather than lose their end (owner, 2026-12-17): the card measures every chore at its type
  // step and steps down (ROW_TYPE, 20px to 16px) before leaving chores to "+N more".
  const measurer = useRef<HTMLDivElement>(null);
  const content = JSON.stringify([chores.map(chore => [chore.id, chore.title, chore.awaitingApproval, chore.isOverdue, chore.points]), listSize.width, room]);
  const [level, setLevel] = useState(compact ? 1 : 0);
  const measured = useMeasured(measurer, `${content}|${level}`);
  const need = useStepNeed(content, level, measured, room);
  // And the first chores Home made room for always fit whole: smaller type before fewer of them.
  const firstNeed = useFirstRowsNeed(content, level, measured, room, todayRowsKept(chores.length, room));
  const start = compact ? 1 : 0;
  useEffect(() => { setLevel(Math.max(start, need, firstNeed)); }, [start, need, firstNeed]);
  const shownCount = choresAfter ? 0 : measured ? fitCount(measured.heights, room) : Math.min(chores.length, fits);
  // A list whose first chore alone is taller than the room still shows it (fitCount keeps one), never just a title.
  const shown = chores.slice(0, shownCount);
  const hidden = chores.length - shown.length;
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  const choreType = ROW_TYPE[level];
  // A half-width card on a small landscape screen: small stars and a round Done, so names keep their width.
  const narrow = listSize.width > 0 && listSize.width < TODAY_NARROW_BELOW;
  // Before the bus: each kid's morning routine, oldest first.
  const routineRows = choresAfter
    ? morningRoutines(((summary as { routines?: unknown[] }).routines ?? []) as RoutineSummary[])
      .map(routine => {
        const kid = (summary.kids ?? []).find(entry => entry.name === routine.kidName);
        return {
          key: `${routine.kidName}:${routine.startsAt}`, name: routine.kidName, initials: kid?.initials ?? null, color: kid?.color ?? routine.kidColor ?? null,
          steps: routine.total ?? 0, doneSteps: routine.done ?? 0, done: routine.finished || (!!routine.total && (routine.done ?? 0) >= routine.total),
        };
      })
      .sort((a, b) => order(a.name, b.name))
    : [];
  // Rows the routines take: one each when they fit beside the "after the bus" line, else side by side on one.
  const routineUsed = routineRows.length === 0 || fits === 0 ? 0 : routineRows.length <= fits - 1 ? routineRows.length : 1;
  return (
    <section className={`flex min-h-0 shrink-0 flex-col overflow-hidden rounded-[1.75rem] ${compact ? "px-4 py-2" : "px-5 py-3"} ${GLASS}`} style={{ height }} aria-label="Today">
      <button type="button" onClick={() => onOpen("meals")} className="flex w-full min-w-0 shrink-0 items-center gap-4 border-b border-border/60 text-left active:opacity-70" style={{ minHeight: rowHeight }}>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TONES.accent}`}><UtensilsCrossed className="h-5 w-5" /></span>
        <span className={`w-[4.5rem] shrink-0 text-muted-foreground ${KIOSK_TEXT.meta}`}>Dinner</span>
        <span className={`min-w-0 flex-1 break-words py-1 leading-snug ${text} ${dinner ? "" : "text-muted-foreground"}`}>{dinner ? dinner.meal : "Not planned yet"}</span>
      </button>
      {choresAfter ? (
        <>
          {/* Before the bus the morning routine is the list: each kid's progress, chores after the bus. */}
          <h2 className={`flex shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`} style={{ height: TODAY_HEAD }}>
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES.secondary}`}><Sunrise className="h-[1.1rem] w-[1.1rem]" /></span>
            <span className="flex-1">Morning routines</span>
          </h2>
          <div ref={listRef} className="min-h-0 flex-1">
            <ul className="min-h-0">
              {routineRows.length > 0 && routineRows.length <= fits - 1 ? (routineRows.map(row => (
                <li key={row.key} style={{ minHeight: CHORE_ROW }} className="flex items-center">
                  <button type="button" onClick={() => onOpen("kids")} className="flex w-full min-w-0 items-center gap-4 self-stretch text-left active:opacity-70">
                    <Avatar name={row.name} initials={row.initials} color={row.color} />
                    <span className={`min-w-0 flex-1 break-words ${text}`}>{row.name}</span>
                    {row.done
                      ? <span className={`flex shrink-0 items-center gap-1.5 text-emerald-700 dark:text-emerald-400 ${KIOSK_TEXT.meta}`}><Check className="h-5 w-5" /> Done</span>
                      : <span className={`shrink-0 tabular-nums text-muted-foreground ${KIOSK_TEXT.meta}`}>{row.doneSteps} of {row.steps}</span>}
                  </button>
                </li>
              ))) : routineUsed === 1 ? (
                // More kids than rows: side by side on one row.
                <li style={{ minHeight: CHORE_ROW }} className="flex items-center">
                  <button type="button" onClick={() => onOpen("kids")} className="flex w-full min-w-0 items-center gap-5 self-stretch text-left active:opacity-70">
                    {routineRows.slice(0, 4).map(row => (
                      <span key={row.key} className="flex min-w-0 items-center gap-2">
                        <Avatar name={row.name} initials={row.initials} color={row.color} size="h-9 w-9 text-sm" />
                        {row.done
                          ? <Check className="h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-label={`${row.name} done`} />
                          : <span className={`shrink-0 tabular-nums text-muted-foreground ${KIOSK_TEXT.meta}`} aria-label={`${row.name} ${row.doneSteps} of ${row.steps}`}>{row.doneSteps}/{row.steps}</span>}
                      </span>
                    ))}
                  </button>
                </li>
              ) : null}
              {fits > routineUsed && (
                <li style={{ minHeight: CHORE_ROW }} className={`flex items-center gap-4 text-muted-foreground ${KIOSK_TEXT.meta}`}>
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center"><ListChecks className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1">{waiting > 0 ? `Chores after the bus · ${waiting} waiting` : "No chores after the bus"}</span>
                </li>
              )}
            </ul>
          </div>
        </>
      ) : (
        <>
          <h2 className={`flex shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`} style={{ height: TODAY_HEAD }}>
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES.secondary}`}><ListChecks className="h-[1.1rem] w-[1.1rem]" /></span>
            <span className="flex-1">Chores today</span>
            {chores.length === 0 ? (
              setAside ? null : <span className={`normal-case tracking-normal text-foreground ${KIOSK_TEXT.meta}`}>All done 🎉</span>
            ) : hidden > 0 ? (
              <button type="button" onClick={() => (onOpenKid ? onOpenKid(chores[shown.length]?.assigneeName ?? null) : onOpen("kids"))} className={`relative z-[1] -my-0.5 -mr-2 flex h-12 shrink-0 items-center gap-1.5 rounded-2xl px-3 normal-case tracking-normal text-primary active:bg-primary/10 ${KIOSK_TEXT.button}`}>
                +{hidden} more <ChevronRight className="h-5 w-5" />
              </button>
            ) : (
              <span className={`normal-case tracking-normal tabular-nums ${KIOSK_TEXT.meta}`}>{chores.length} left</span>
            )}
          </h2>
          <div ref={listRef} className="relative min-h-0 flex-1">
            <div className={MEASURER} aria-hidden="true">
              <div ref={measurer} className="flex flex-col">
                {chores.map(chore => <div key={chore.id} className="flex"><ChoreRow chore={chore} type={choreType} narrow={narrow} still /></div>)}
              </div>
            </div>
            <ul className="min-h-0">
              {shown.map(chore => <li key={chore.id} className="flex items-center"><ChoreRow chore={chore} type={choreType} narrow={narrow} /></li>)}
              {/* Nothing to do: one calm line, and the card keeps its height (level with "Coming up"). */}
              {chores.length === 0 && fits > 0 && (
                <li style={{ height: CHORE_ROW }} className={`flex items-center text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing else to do today.</li>
              )}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}

// "Chores left today" lives with the Kids tab's chore helpers (pure, so it's tested there).
export { choresLeftToday } from "./kidChoreColumns";
