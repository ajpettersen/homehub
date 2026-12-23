/**
 * The rules behind the wall screen's Maintenance tab and kids' maintenance
 * jobs (the owner, 2026-12-23), kept pure so they can be tested without a
 * database. The database side is lib/maintenanceKidJobs.ts and
 * routes/kioskMaintenance.ts.
 */
import { addMaintenanceDays } from "./maintenanceDates";

/**
 * How far ahead the wall's Maintenance tab looks, and how early a kids' job
 * shows in Kids → Chores: two weeks. The same window Homie reads ("maintenance
 * due in 14 days per property", lib/voiceHouseholdReads.ts), so the wall and
 * Homie agree; long enough to plan a weekend around (gutters, the furnace
 * filter), short enough that a monthly task isn't listed a month early.
 */
export const WALL_MAINTENANCE_AHEAD_DAYS = 14;

/** Most tasks the tab gets (it pages them; nothing scrolls). */
export const WALL_MAINTENANCE_LIMIT = 60;

export interface WallTaskLike {
  category: string;
  scheduleType: string;
  isCompleted: boolean;
  nextDueDate: string;
}

/**
 * Car tasks aren't on the wall: they're listed under Vehicles in the app
 * (never under a home), and the owner asked for the house and the cabin.
 * A car task can still be a kids' job (washing the car): that shows in
 * Kids → Chores like any kids' job.
 */
export function isVehicleTask(task: { category: string }): boolean {
  return task.category === "vehicle";
}

/** A one-time task that's been done is finished for good. */
export function isFinished(task: { scheduleType: string; isCompleted: boolean }): boolean {
  return task.scheduleType === "one-time" && task.isCompleted;
}

/** On the Maintenance tab on `today` ("YYYY-MM-DD", the screen's day): a home's task, overdue or due within the window. */
export function onWallMaintenance(task: WallTaskLike, today: string): boolean {
  return !isVehicleTask(task) && !isFinished(task) && task.nextDueDate <= addMaintenanceDays(today, WALL_MAINTENANCE_AHEAD_DAYS);
}

export interface HomeLike { id: number; name: string; type: string | null }

/** The same words as the web's lib/mainHome.ts: a name like these is a getaway, not the main home. */
const AWAY_NAME = /\b(cabin|lake|lakeside|cottage|camp|chalet|lodge|rental|vacation|getaway|up north|beach)\b/i;

/**
 * The main home, by the web's `mainHome()` rule (lib/mainHome.ts): a home
 * typed house, else one not named like a getaway, else the oldest.
 */
export function mainHomeOf<T extends HomeLike>(homes: readonly T[]): T | undefined {
  const oldest = [...homes].sort((a, b) => a.id - b.id);
  return oldest.find(home => home.type === "house")
    ?? oldest.find(home => !AWAY_NAME.test(home.name ?? ""))
    ?? oldest[0];
}

/** The tab's order: the main home, then cabins (typed cabin or named like one), then the rest, oldest first. */
export function wallHomeOrder<T extends HomeLike>(homes: readonly T[]): T[] {
  const main = mainHomeOf(homes);
  const rank = (home: T) => home === main ? 0 : home.type === "cabin" || AWAY_NAME.test(home.name ?? "") ? 1 : 2;
  return [...homes].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

// ── Kids' jobs ────────────────────────────────────────────────────────────────

export const KID_JOB_STARS_MAX = 1000;

/** Stars for a kids' job from a request: a whole number 0–1000, else null. */
export function parseKidJobStars(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= KID_JOB_STARS_MAX ? n : null;
}

/** Who a kids' job is for from a request: null = any kid, a positive id, or "bad". */
export function parseKidJobMember(value: unknown): number | null | "bad" {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : "bad";
}

export interface KidJobTask { title: string; propertyId: number; nextDueDate: string }
export interface KidJobSetting { points: number; memberId: number | null }

/** What the open job's chore should say for this task and setting. */
export interface JobChore {
  title: string;
  propertyId: number;
  assigneeId: number | null;
  points: number;
  frequency: "once";
  dueDate: string;
  startDate: string;
}

/**
 * The job's chore: a one-off due on the task's due date, for that kid (or no
 * one: any kid picks their name), worth the job's stars, not on the screen
 * before the tab's window opens (a chore's start date, migration 0126).
 * A job overdue more than a day falls off Kids → Chores like any one-off
 * (lib/kioskChores.ts), but stays on the Maintenance tab with its stars.
 */
export function desiredJobChore(task: KidJobTask, job: KidJobSetting): JobChore {
  return {
    title: task.title,
    propertyId: task.propertyId,
    assigneeId: job.memberId,
    points: job.points,
    frequency: "once",
    dueDate: task.nextDueDate,
    startDate: addMaintenanceDays(task.nextDueDate, -WALL_MAINTENANCE_AHEAD_DAYS),
  };
}

/** Whether an open, untouched job chore already says what it should. */
export function jobChoreMatches(chore: { title: string; propertyId: number; assigneeId: number | null; points: number; frequency: string; dueDate: string | null; startDate: string | null }, want: JobChore): boolean {
  return chore.title === want.title && chore.propertyId === want.propertyId && chore.assigneeId === want.assigneeId
    && chore.points === want.points && chore.frequency === want.frequency && chore.dueDate === want.dueDate && chore.startDate === want.startDate;
}

/**
 * Whether approving a kid's job should mark the task done: only while the
 * task is still on the occurrence the kid did (`jobDueDate`, the chore's due
 * date when they checked it off). If someone marked the task done meanwhile,
 * or a parent moved its date, it isn't marked done twice: the kid still gets
 * their stars.
 */
export function taskStillDueFor(task: { scheduleType: string; isCompleted: boolean; nextDueDate: string }, jobDueDate: string | null): boolean {
  if (isFinished(task)) return false;
  return jobDueDate !== null && task.nextDueDate === jobDueDate;
}

/** The completion day for a job a parent approves: the kid's own day, never after the approval's. */
export function jobCompletionDay(doneOn: string | null, completedAt: Date | null, approvalDay: string): string {
  const day = doneOn ?? (completedAt ? completedAt.toISOString().slice(0, 10) : approvalDay);
  return day > approvalDay ? approvalDay : day;
}

// ── The tab's payload ─────────────────────────────────────────────────────────

export interface WallTaskRow extends WallTaskLike { id: number; title: string; propertyId: number }
export interface WallJobRow {
  points: number;
  memberId: number | null;
  choreStatus: string | null;
  choreAssigneeId: number | null;
}

/** One row on the tab. Nothing else about a task reaches the wall screen. */
export interface WallMaintenanceTask {
  id: string;
  title: string;
  dueDate: string;
  overdue: boolean;
  /** A kids' job: its stars, whose it is (null: any kid), and whether a kid did it and it waits for a parent. */
  kidJob: { stars: number; kidId: string | null; waiting: boolean; doneById: string | null } | null;
}
export interface WallMaintenanceHome { id: string; name: string; tasks: WallMaintenanceTask[] }

/**
 * What the wall's Maintenance tab gets: each home's tasks overdue or due in
 * the next two weeks (vehicles left out), the main home first, then cabins,
 * earliest due first (so overdue ones lead). Only names, titles, dates and a
 * kids' job's stars and kid: never descriptions, costs, supplies, assignees,
 * addresses or anything else the rows carry. Homes with nothing due aren't
 * listed.
 */
export function wallMaintenanceList(
  homes: readonly HomeLike[],
  tasks: readonly WallTaskRow[],
  jobs: ReadonlyMap<number, WallJobRow>,
  today: string,
): { today: string; aheadDays: number; homes: WallMaintenanceHome[] } {
  const shown = tasks
    .filter(task => onWallMaintenance(task, today))
    .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate) || a.id - b.id)
    .slice(0, WALL_MAINTENANCE_LIMIT);
  const list = wallHomeOrder(homes).map(home => ({
    id: String(home.id),
    name: home.name,
    tasks: shown.filter(task => task.propertyId === home.id).map(task => wallTask(task, jobs.get(task.id) ?? null, today)),
  })).filter(home => home.tasks.length > 0);
  return { today, aheadDays: WALL_MAINTENANCE_AHEAD_DAYS, homes: list };
}

function wallTask(task: WallTaskRow, job: WallJobRow | null, today: string): WallMaintenanceTask {
  const waiting = job?.choreStatus === "pending";
  return {
    id: String(task.id),
    title: task.title,
    dueDate: task.nextDueDate,
    overdue: task.nextDueDate < today,
    kidJob: job && {
      stars: job.points,
      kidId: job.memberId === null ? null : String(job.memberId),
      waiting,
      doneById: waiting && job.choreAssigneeId !== null ? String(job.choreAssigneeId) : null,
    },
  };
}
