import { createHash } from "node:crypto";

/**
 * Pure helpers for short recipe steps (see recipeShortSteps.ts): no database,
 * so tests can load them without the app's environment.
 */

export const MAX_SHORT_STEP = 160;

/** Which original steps a short version was made from. */
export function stepsHash(steps: string[]): string {
  return createHash("sha256").update(JSON.stringify(steps)).digest("hex").slice(0, 32);
}

const NUMBER = /\d+(?:[.,/]\d+)?|[½⅓⅔¼¾⅛]/g;

/**
 * Checks the model's short steps against the originals, one for one. A short
 * step is used only if it's shorter and keeps every number of the original
 * (amounts, times, temperatures); otherwise that step stays as written.
 * Returns null when the answer doesn't line up with the recipe at all.
 */
export function cleanShortSteps(original: string[], candidate: unknown): string[] | null {
  if (!Array.isArray(candidate) || candidate.length !== original.length) return null;
  return original.map((step, index) => {
    const raw = candidate[index];
    if (typeof raw !== "string") return step;
    const short = raw
      .replace(/\*\*|__|`/g, "")
      .replace(/^\s*(?:step\s*)?\d+[.):]\s+/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!short || short.length > MAX_SHORT_STEP || short.length >= step.trim().length) return step;
    const numbers = step.match(NUMBER) ?? [];
    const kept = short.match(NUMBER) ?? [];
    const left = [...kept];
    for (const number of numbers) {
      const at = left.indexOf(number);
      if (at < 0) return step;
      left.splice(at, 1);
    }
    return short;
  });
}
