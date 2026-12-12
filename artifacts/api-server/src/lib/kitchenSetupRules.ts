/**
 * Meal & shopping setup: when to ask, and what an answer may contain. No
 * database here, so it can be tested on its own (`test:kitchen-setup`).
 */
export const MAX_SETUP_PROMPTS = 3;
/** A prompt comes back after this long even without a new sign-in (phones stay signed in for months). */
export const PROMPT_GAP_MS = 3 * 24 * 60 * 60 * 1000;

export interface PromptState {
  promptsShown: number;
  lastPromptedAt: Date | null;
  neverAt: Date | null;
  completedAt: Date | null;
}

/**
 * Ask now? Never once finished or after "Never", at most 3 times, and after
 * the first only on a new sign-in (a session started since the last prompt)
 * or 3 days later, whichever comes first.
 */
export function shouldPrompt(state: PromptState | null, sessionStartedAt: Date | null, now: Date): boolean {
  if (!state) return true;
  if (state.completedAt || state.neverAt) return false;
  if (state.promptsShown >= MAX_SETUP_PROMPTS) return false;
  if (state.promptsShown <= 0 || !state.lastPromptedAt) return true;
  if (sessionStartedAt && sessionStartedAt.getTime() > state.lastPromptedAt.getTime()) return true;
  return now.getTime() - state.lastPromptedAt.getTime() >= PROMPT_GAP_MS;
}

export interface KidTastes { memberId: number; likes: string; wontEat: string }
export interface HouseholdAnswers {
  /** Family member ids of the adults who usually cook. */
  cooks: number[];
  /** Nights a week eating out or takeout. */
  nightsOut: number | null;
  /** 0 = Sunday … 6 = Saturday. */
  shoppingDay: number | null;
  /** Weekly grocery budget, in cents. */
  budgetCents: number | null;
  planning: string;
  kids: KidTastes[];
}
export interface PersonalAnswers {
  /** Days this person usually cooks, 0 = Sunday. */
  cookNights: number[];
  usualStoreId: number | null;
  likes: string;
  dislikes: string;
}

const TEXT_MAX = 300;
export const MAX_BUDGET_CENTS = 500_000;

function text(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
}
function intIn(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}
function ids(value: unknown, allowed: ReadonlySet<number>): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is number => typeof id === "number" && allowed.has(id)))];
}

/** Keeps only what's valid; ids must belong to the household (`parentIds`, `kidIds`). */
export function cleanHouseholdAnswers(value: unknown, parentIds: ReadonlySet<number>, kidIds: ReadonlySet<number>): HouseholdAnswers {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const seen = new Set<number>();
  const kids: KidTastes[] = [];
  for (const raw of Array.isArray(input.kids) ? input.kids.slice(0, 20) : []) {
    const kid = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const memberId = typeof kid.memberId === "number" ? kid.memberId : NaN;
    if (!kidIds.has(memberId) || seen.has(memberId)) continue;
    seen.add(memberId);
    const likes = text(kid.likes);
    const wontEat = text(kid.wontEat);
    if (likes || wontEat) kids.push({ memberId, likes, wontEat });
  }
  return {
    cooks: ids(input.cooks, parentIds),
    nightsOut: intIn(input.nightsOut, 0, 7),
    shoppingDay: intIn(input.shoppingDay, 0, 6),
    budgetCents: intIn(input.budgetCents, 0, MAX_BUDGET_CENTS),
    planning: text(input.planning),
    kids,
  };
}

export function cleanPersonalAnswers(value: unknown, storeIds: ReadonlySet<number>): PersonalAnswers {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const days = new Set([0, 1, 2, 3, 4, 5, 6]);
  const usualStoreId = typeof input.usualStoreId === "number" && storeIds.has(input.usualStoreId) ? input.usualStoreId : null;
  return {
    cookNights: ids(input.cookNights, days).sort((a, b) => a - b),
    usualStoreId,
    likes: text(input.likes),
    dislikes: text(input.dislikes),
  };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * The setup answers as plain lines for the assistant and the meal planner.
 * Names come from the household's own member list; the free text was typed by
 * a parent and is passed as data like the rest of the family's memories.
 */
export function mealProfileLines(
  household: HouseholdAnswers | null,
  people: Array<{ name: string; answers: PersonalAnswers }>,
  names: ReadonlyMap<number, string>,
  storeNames: ReadonlyMap<number, string>,
): string[] {
  const lines: string[] = [];
  if (household) {
    const cooks = household.cooks.map(id => names.get(id)).filter(Boolean);
    if (cooks.length) lines.push(`Usually cooks: ${cooks.join(" and ")}.`);
    if (household.nightsOut !== null) lines.push(`Eats out or gets takeout about ${household.nightsOut} night${household.nightsOut === 1 ? "" : "s"} a week.`);
    if (household.shoppingDay !== null) lines.push(`Main grocery shopping day: ${DAYS[household.shoppingDay]}.`);
    if (household.budgetCents !== null && household.budgetCents > 0) {
      lines.push(`Weekly grocery budget: about ${Math.round(household.budgetCents / 100)} dollars.`);
    }
    if (household.planning) lines.push(`How they plan meals: ${household.planning}`);
    for (const kid of household.kids) {
      const name = names.get(kid.memberId);
      if (!name) continue;
      if (kid.likes) lines.push(`${name} likes: ${kid.likes}`);
      if (kid.wontEat) lines.push(`${name} won't eat: ${kid.wontEat}`);
    }
  }
  for (const person of people) {
    const { answers, name } = person;
    if (answers.cookNights.length) lines.push(`${name} usually cooks on ${answers.cookNights.map(day => DAYS[day]).join(", ")}.`);
    if (answers.likes) lines.push(`${name} likes: ${answers.likes}`);
    if (answers.dislikes) lines.push(`${name} doesn't like: ${answers.dislikes}`);
    const store = answers.usualStoreId === null ? undefined : storeNames.get(answers.usualStoreId);
    if (store) lines.push(`${name} usually shops at ${store}.`);
  }
  return lines;
}
