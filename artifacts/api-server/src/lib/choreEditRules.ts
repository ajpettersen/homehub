/**
 * What only a parent may change on an existing chore (an approved account
 * linked to a parent record: `isApprovedLinkedAdultScope`). Everyone else in
 * the family can still rename it, move its due date and check it off, but
 * not what it's worth, how often it comes back, who earns it or whether it's
 * up for grabs: turning a finished one-off points chore into a daily one, or
 * giving a paid one a reward, would let a kid mint their own points or money.
 *
 * The app's edit form sends every field, changed or not, so only a value
 * that differs from what's stored counts as a change.
 */
export interface ChoreForEditCheck {
  frequency: string;
  points: number;
  rewardCents: number;
  bundleItems: string[];
  assigneeId: number | null;
  upForGrabs: boolean;
  grabLimit: number | null;
  /** Migration 0126; absent in older callers means none. */
  startDate?: string | null;
  /** Absent in older callers: due-date changes aren't checked. */
  dueDate?: string | null;
}

/** Repeating chores whose due date sets when they come back (lib/choreRecurrence.ts `choreReopensOn`). */
const SCHEDULED_FREQUENCIES = new Set(["weekly", "biweekly", "monthly"]);

export type ParentOnlyField = "frequency" | "points" | "reward" | "assignee" | "upForGrabs" | "startDate" | "dueDate";

export function parentOnlyChange(existing: ChoreForEditCheck, body: Record<string, unknown>): ParentOnlyField | null {
  if (body.frequency !== undefined && body.frequency !== existing.frequency) return "frequency";
  if (body.points !== undefined && Number(body.points) !== existing.points) return "points";
  if (body.rewardCents !== undefined && Number(body.rewardCents) !== existing.rewardCents) return "reward";
  // A paid chore's checklist is what the reward pays for; an unpaid one's is just a list.
  if (body.bundleItems !== undefined && existing.rewardCents > 0) {
    const sent = Array.isArray(body.bundleItems) ? body.bundleItems.map(item => String(item).trim()) : body.bundleItems;
    if (JSON.stringify(sent) !== JSON.stringify(existing.bundleItems)) return "reward";
  }
  if (body.assignToAllKids === true) return "assignee";
  if (body.assigneeId !== undefined && !(body.upForGrabs === true && existing.upForGrabs)
    && String(body.assigneeId ?? "") !== String(existing.assigneeId ?? "")) return "assignee";
  if (body.upForGrabs !== undefined && body.upForGrabs !== existing.upForGrabs) return "upForGrabs";
  // When a chore starts decides when it can earn (and a due date before it moves up to it).
  if (body.startDate !== undefined && (body.startDate || null) !== (existing.startDate ?? null)) return "startDate";
  // A weekly, biweekly or monthly chore comes back on its due date's schedule
  // (2026-12-17), so moving one that earns stars or money back to today after
  // each check-off would earn it every day. A parent's call; anyone can still
  // move the date of a chore that earns nothing, or of a daily or one-off one.
  if (existing.dueDate !== undefined && body.dueDate !== undefined
    && SCHEDULED_FREQUENCIES.has(existing.frequency) && (existing.points > 0 || existing.rewardCents > 0)
    && normalDate(body.dueDate) !== (existing.dueDate ?? null)) return "dueDate";
  if (body.grabLimit !== undefined && body.grabLimit !== null && body.grabLimit !== ""
    && Number(body.grabLimit) !== (existing.grabLimit ?? 1)) return "upForGrabs";
  return null;
}

export const PARENT_ONLY_MESSAGE: Record<ParentOnlyField, string> = {
  frequency: "Only a parent can change how often a chore repeats",
  points: "Only a parent can change a chore's stars",
  reward: "Only a parent can change a chore's reward",
  assignee: "Only a parent can change who a chore is for",
  upForGrabs: "Only a parent can change a chore's up-for-grabs settings",
  startDate: "Only a parent can change when a chore starts",
  dueDate: "Only a parent can move the due date of a repeating chore that earns stars",
};

/** "2026-12-18", "2026-12-18T00:00:00.000Z", "" or null → the date part, or null. */
function normalDate(value: unknown): string | null {
  if (value === null || value === "") return null;
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text;
}
