// The parents' workout on the gym screen in up to four parts (owner,
// 2026-12-29): warm-up, weights, finishers, stretching, one to a screen with
// one check each. Here: which section an exercise is in when nobody said
// (fixed rules, never AI), what a section's header says ("3 x 10 each side"),
// and what checking one means.
//
// Two identical copies: api-server/src/lib/gymSections.ts and
// home-hub-web/src/lib/gymSections.ts (the screen shows a tap at once, before
// the server answers). test:gym-sections fails unless they are byte for byte
// the same, so change both together. No imports.

export const GYM_SECTIONS = ["warmup", "weights", "finisher", "stretch"] as const;
export type GymSection = typeof GYM_SECTIONS[number];
export const isGymSection = (value: unknown): value is GymSection => (GYM_SECTIONS as readonly unknown[]).includes(value);
export const SECTION_NAMES: Record<GymSection, string> = { warmup: "Warm-up", weights: "Weights", finisher: "Finishers", stretch: "Stretching" };

export interface SectionInput { name: string; notes?: string | null; muscleGroups?: readonly string[] | null; section?: string | null }

// A label opens the notes, or a line or sentence of them ("Warm-up: …", "Finisher"). Elsewhere the word is only talk
// about the exercise ("stretch at the top", "2 warm-up sets first").
const label = (words: string) => new RegExp(`(?:^|[\\n.;|•(\\[])\\s*(?:the |a )?(?:${words})(?![\\w-]| (?:sets?|weights?|with|to|first|the|your|before)\\b)`, "i");
const LABELS: Array<[GymSection, RegExp]> = [
  ["warmup", label("warm[- ]?ups?|plyos?|plyometrics?|activation|primer")],
  ["finisher", label("finishers?|burn[- ]?outs?|metcon|amrap|emom|tabata")],
  ["stretch", label("stretch(?:es|ing)?|cool[- ]?downs?|static stretch(?:es|ing)?")],
];
const STRETCH_NAME = /\b(?:stretch(?:es|ing)?|cool[- ]?down|foam roll(?:ing|er)?|child'?s pose|pigeon(?: pose)?|(?:cobra|butterfly|frog) pose|yoga)\b/i;
const WARMUP_NAME = /\b(?:warm[- ]?up|plyos?)\b/i;
const FINISHER_NAME = /\bfinisher\b/i;
// Jumps and quick feet: a warm-up before the weights, a finisher after them.
const PLYO_NAME = /\b(?:(?:box|broad|squat|star|tuck|lunge|split|lateral|vertical|depth|skater|seated) (?:jumps?|hops?|bounds?)|jumping jacks?|jump squats?|pogos?(?: hops?| jumps?)?|bounds?|bounding|skaters?|high knees|butt kicks?|jump rope|burpees?)\b/i;

/** Each exercise's section, in order: what was said, else its notes, else its name, muscle groups and place in the workout, else weights. */
export function sectionsOf(exercises: readonly SectionInput[]): GymSection[] {
  const known = exercises.map((exercise): GymSection | "early-or-finisher" | "early-or-stretch" => {
    if (isGymSection(exercise.section)) return exercise.section;
    for (const [section, pattern] of LABELS) if (pattern.test(exercise.notes ?? "")) return section;
    if (WARMUP_NAME.test(exercise.name)) return "warmup";
    if (FINISHER_NAME.test(exercise.name)) return "finisher";
    if (STRETCH_NAME.test(exercise.name)) return "stretch";
    if (PLYO_NAME.test(exercise.name)) return "early-or-finisher";
    const groups = exercise.muscleGroups ?? [];
    if (groups.length && groups.every(group => group === "mobility")) return "early-or-stretch";
    if (groups.length && groups.every(group => group === "cardio" || group === "mobility")) return "early-or-finisher";
    return "weights";
  });
  const first = known.indexOf("weights");
  return known.map((section, index) => {
    if (section === "early-or-stretch") return first >= 0 && index < first ? "warmup" : "stretch";
    // With no weights at all it is the workout (a run, a jumping day).
    if (section === "early-or-finisher") return first < 0 ? "weights" : index < first ? "warmup" : "finisher";
    return section;
  });
}

const ONE_LIMB = /\b(?:single|one|1)[- ](?:leg|arm)(?:ged|ed)?\b/i;
const EACH_SIDE = /(?:\b(?:each|per)|\/) ?(?:side|leg|arm)\b/i;

/** "Each side": what was said; else a single-leg or one-arm name, or words that say so. Alternating isn't. */
export function perSideOf(exercise: { name: string; notes?: string | null; perSide?: boolean | null }): boolean {
  if (typeof exercise.perSide === "boolean") return exercise.perSide;
  return ONE_LIMB.test(exercise.name) || EACH_SIDE.test(`${exercise.name}\n${exercise.notes ?? ""}`);
}

/**
 * The name as the gym screen says it: without a trailing aside ("Goblet squat (heels up)", "RDL - slow"). An aside
 * with a number in it stays ("Easy run, 3 miles"): that's how much to do.
 */
export function shortExerciseName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  const bare = clean.replace(/\s*[([]([^)\]]*)[)\]]?/g, (aside, inside: string) => /\d/.test(inside) ? aside : " ").replace(/\s+/g, " ").trim();
  const cut = / [-–—] |[:;,]\s/.exec(bare);
  const short = cut && !/\d/.test(bare.slice(cut.index)) ? bare.slice(0, cut.index).trim() : bare;
  return short.length >= 3 ? short : clean;
}

// ── Sections and their checks ───────────────────────────────────────────────

/** The workout's sections: those with an exercise in them, in order. */
export const sectionList = (exercises: ReadonlyArray<{ section: GymSection }>): GymSection[] =>
  GYM_SECTIONS.filter(section => exercises.some(exercise => exercise.section === section));

/** The section whose check completes the workout: the last one (stretching, when there is any). */
export const lastSection = (sections: readonly GymSection[]): GymSection | null => sections[sections.length - 1] ?? null;

/**
 * The section to be on: the first unchecked one after the furthest checked one
 * (so a warm-up nobody checked isn't gone back to); null once the last is checked.
 */
export function currentSection(sections: readonly GymSection[], checked: readonly GymSection[]): GymSection | null {
  const furthest = sections.reduce((at, section, index) => checked.includes(section) ? index : at, -1);
  return sections[furthest + 1] ?? null;
}

// ── What a header and its rows say ──────────────────────────────────────────

export interface AmountInput { sets: number | null; reps: number | null; durationSeconds: number | null; perSide: boolean }

export function secondsText(seconds: number): string {
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}:${String(rest).padStart(2, "0")} min` : `${minutes} min`;
}

/** Sets and reps (or time) without the side: "3 x 10", "2 x 30 sec", "10 reps", "3 sets", "" when nothing was said. */
export function amountText(exercise: Omit<AmountInput, "perSide">): string {
  const sets = exercise.sets && exercise.sets > 1 ? exercise.sets : null;
  const time = exercise.durationSeconds ? secondsText(exercise.durationSeconds) : "";
  if (exercise.reps) {
    const reps = sets ? `${sets} x ${exercise.reps}` : `${exercise.reps} ${exercise.reps === 1 ? "rep" : "reps"}`;
    return time ? `${reps}, ${time}` : reps;
  }
  if (time) return sets ? `${sets} x ${time}` : time;
  return sets ? `${sets} sets` : "";
}

export const EACH_SIDE_TEXT = "each side";

/**
 * A section's header and what each of its rows adds. The same sets and reps for all: said once in the header, with
 * "each side" there too when it's all of them, else on just those rows. Different: each row says its own.
 */
export function sectionAmounts(exercises: readonly AmountInput[]): { header: string; rows: string[] } {
  const amounts = exercises.map(amountText);
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  if (new Set(amounts).size > 1) return { header: "", rows: exercises.map((exercise, index) => join(amounts[index], exercise.perSide ? EACH_SIDE_TEXT : "")) };
  const all = exercises.length > 0 && exercises.every(exercise => exercise.perSide);
  return {
    header: join(amounts[0] ?? "", all ? EACH_SIDE_TEXT : ""),
    rows: exercises.map(exercise => exercise.perSide && !all ? EACH_SIDE_TEXT : ""),
  };
}
