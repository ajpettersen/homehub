// The wall screen's Maintenance tab (KioskMaintenanceTab.tsx): pure helpers,
// tested by test/kiosk-maintenance.test.mjs. Server: api-server
// routes/kioskMaintenance.ts, lib/maintenanceWallRules.ts.

/** One task on the tab. Nothing else about a task reaches the wall screen. */
export interface WallMaintenanceTask {
  id: string;
  title: string;
  /** "YYYY-MM-DD" */
  dueDate: string;
  overdue: boolean;
  /** A kids' job: its stars, whose it is (null: any kid), and whether a kid did it and it waits for a parent. */
  kidJob: { stars: number; kidId: string | null; waiting: boolean; doneById: string | null } | null;
}
export interface WallMaintenanceHome { id: string; name: string; tasks: WallMaintenanceTask[] }
export interface WallMaintenanceData { today: string; aheadDays: number; homes: WallMaintenanceHome[] }

const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
function monthDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** When a task is due, in a few words: "Overdue since Dec 18", "Due today", "Due tomorrow", "Due Fri", "Due Jan 3". */
export function maintenanceDueLabel(dueDate: string, today: string): string {
  const days = daysBetween(today, dueDate);
  if (!Number.isFinite(days)) return "";
  if (days < 0) return days === -1 ? "Overdue since yesterday" : `Overdue since ${monthDay(dueDate)}`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days <= 6) return `Due ${SHORT_WEEKDAYS[new Date(`${dueDate}T00:00:00Z`).getUTCDay()]}`;
  return `Due ${monthDay(dueDate)}`;
}

/** How many of a home's tasks are overdue, for its heading. */
export function overdueCount(home: WallMaintenanceHome): number {
  return home.tasks.filter(task => task.overdue).length;
}

/**
 * The data with tasks marked done here moments ago put back where they were
 * (struck through, with Undo), so nothing jumps while Undo is up.
 */
export function withRecentTasks(data: WallMaintenanceData, recent: ReadonlyArray<{ homeId: string; task: WallMaintenanceTask; index: number }>): WallMaintenanceData {
  if (!recent.length) return data;
  const homes = data.homes.map(home => ({ ...home, tasks: home.tasks.filter(task => !recent.some(item => item.task.id === task.id)) }));
  for (const item of [...recent].sort((a, b) => a.index - b.index)) {
    const home = homes.find(candidate => candidate.id === item.homeId);
    if (home) home.tasks.splice(Math.min(item.index, home.tasks.length), 0, item.task);
  }
  return { ...data, homes };
}

/** Whether a Done on this task asks "Who did it?" first: a kids' job any kid may do, not already waiting. */
export function asksWhoDidIt(task: WallMaintenanceTask): boolean {
  return !!task.kidJob && task.kidJob.kidId === null && !task.kidJob.waiting;
}
