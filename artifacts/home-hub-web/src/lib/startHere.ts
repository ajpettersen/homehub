// "Start here" (pages/StartHere.tsx): one guided pass over the first things a
// family sets up. Every step can be skipped, and the page is always reachable
// from Settings → Advanced. No server of its own: each step reads what the
// app already has. Self-contained so test/start-here.test.mjs runs it in Node.

export const START_STEPS = ["home", "kids", "calendars", "wall"] as const;
export type StartStep = typeof START_STEPS[number];

export interface StartFacts {
  homes: number;
  kids: Array<{ birthDate?: string | null }>;
  /** null: can't tell (not an admin, or it didn't load). */
  calendars: number | null;
  screens: number | null;
}

export type StepState = "done" | "todo" | "unknown";

export function stepState(step: StartStep, facts: StartFacts): StepState {
  switch (step) {
    case "home": return facts.homes > 0 ? "done" : "todo";
    // Kids are done once there's at least one and every kid has a birthday (ages pick chores).
    case "kids": return facts.kids.length > 0 && facts.kids.every(kid => !!kid.birthDate) ? "done" : "todo";
    case "calendars": return facts.calendars === null ? "unknown" : facts.calendars > 0 ? "done" : "todo";
    case "wall": return facts.screens === null ? "unknown" : facts.screens > 0 ? "done" : "todo";
  }
}

export function isStartStep(value: unknown): value is StartStep {
  return typeof value === "string" && (START_STEPS as readonly string[]).includes(value);
}

/** Where the page opens: the asked-for step, else the first not done, else the first. */
export function openingStep(asked: unknown, facts: StartFacts): StartStep {
  if (isStartStep(asked)) return asked;
  return START_STEPS.find(step => stepState(step, facts) === "todo") ?? START_STEPS[0];
}

/** The step after this one, or null after the last. */
export function nextStep(step: StartStep): StartStep | null {
  const index = START_STEPS.indexOf(step);
  return index >= 0 && index < START_STEPS.length - 1 ? START_STEPS[index + 1] : null;
}

/** Whole years on `today` (YYYY-MM-DD), or null for a missing or odd date. */
export function ageOn(birthDate: string | null | undefined, today: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate ?? "");
  const now = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  if (!match || !now) return null;
  let age = Number(now[1]) - Number(match[1]);
  if (now[2] + now[3] < match[2] + match[3]) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

/** A kid's colour: the first palette colour nobody in the family wears yet. */
export function freeColor(palette: string[], taken: Array<string | null | undefined>): string {
  const used = new Set(taken.filter(Boolean).map(color => color!.toLowerCase()));
  return palette.find(color => !used.has(color.toLowerCase())) ?? palette[0];
}
