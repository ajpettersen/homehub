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
}

export type ParentOnlyField = "frequency" | "points" | "reward" | "assignee" | "upForGrabs" | "startDate";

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
};
