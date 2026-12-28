/**
 * What an item sent in for the family news may hold (lib/newsItems.ts,
 * routes/newsItems.ts, migration 0160; the owner, 2026-12-27). The words come
 * from outside, so each sentence passes a supplied pregame show line's checks
 * (checkShowText: plain words, nothing the wake listener listens for), the
 * family news's own list of private things (lib/kioskNewsPrivacy.ts), and
 * moderation; here when saved, again when read back, on the screen, and
 * moderated once more when spoken.
 *
 * Pure: no database, no fetching, so tests run it as is.
 */
import { checkShowText } from "./gameShowRules";
import { sentencePrivateReason } from "./kioskNewsPrivacy";
import { addMaintenanceDays, isDateOnly } from "./maintenanceDates";

export const NEWS_KINDS = ["score", "school", "local", "team"] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];
export const NEWS_OUTCOMES = ["win", "loss", "tie"] as const;
export type NewsOutcome = (typeof NEWS_OUTCOMES)[number];
/** Sentences in one item, each a line of its own. */
export const NEWS_SENTENCES_MAX = 2;
export const NEWS_SENTENCE_CHARS = 140;
/** Items for one day: about what a day off's show has room for. */
export const NEWS_ITEMS_A_DAY = 8;
export const NEWS_ITEMS_AHEAD_DAYS = 14;

export interface NewsItemInput { date: string; kind: NewsKind; text: string[]; kid: string | null; outcome: NewsOutcome | null; sourceName: string | null; sourceUrl: string | null }
export interface NewsItem extends NewsItemInput { id: string; updatedAt: string }
/** All the wall screen gets of one. */
export interface ScreenNewsItem { kind: NewsKind; text: string[]; kid?: string; outcome?: NewsOutcome }

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

export function checkSentence(value: unknown): { ok: true; text: string } | { ok: false; why: string } {
  const checked = checkShowText(value);
  if (!checked.ok) return checked;
  if (checked.text.length > NEWS_SENTENCE_CHARS) return { ok: false, why: `is ${checked.text.length} characters; ${NEWS_SENTENCE_CHARS} is the most` };
  const reason = sentencePrivateReason(checked.text);
  if (reason) return { ok: false, why: `has a word the news never says out loud (${reason}): nothing medical, legal, about money, work, a parent's own plans or who's away. If it's only the wording ("shots", "results"), say it another way ("baskets", "scores")` };
  return checked;
}

/** A PUT's body. `kids` are the children's first names; `today` the household's date. */
export function parseNewsItem(body: unknown, kids: readonly string[], today: string): { ok: true; value: NewsItemInput } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return no("Send { date, kind, text }.");
  const { date, kind, text, kid: name, outcome, sourceName, sourceUrl } = body as Record<string, unknown>;
  if (!isDateOnly(date) || date < today || date > addMaintenanceDays(today, NEWS_ITEMS_AHEAD_DAYS)) return no(`date must be the day it's read, like 2027-01-11: today (${today}) up to ${NEWS_ITEMS_AHEAD_DAYS} days ahead.`);
  if (!oneOf(NEWS_KINDS, kind)) return no(`kind must be ${NEWS_KINDS.join(", ")}.`);
  if (!Array.isArray(text) || text.length < 1 || text.length > NEWS_SENTENCES_MAX) return no(`text must be a list of 1 to ${NEWS_SENTENCES_MAX} sentences.`);
  const sentences: string[] = [];
  const problems: string[] = [];
  for (const [i, value] of text.entries()) {
    const checked = checkSentence(value);
    if (checked.ok) sentences.push(checked.text);
    else problems.push(`Sentence ${i + 1} ${checked.why}.`);
  }
  if (problems.length) return no(problems.join(" "));

  let kid: string | null = null;
  if (name !== undefined && name !== null) {
    if (kind !== "score") return no("kid goes only with a score.");
    const found = typeof name === "string" ? kids.filter(entry => entry.toLowerCase() === name.trim().toLowerCase()) : [];
    if (found.length !== 1) return no("kid must be the first name of one of the household's children, exactly as in HomeHub.");
    kid = found[0]!;
  }
  if (outcome !== undefined && outcome !== null && !(kind === "score" && oneOf(NEWS_OUTCOMES, outcome))) return no("outcome is win, loss or tie, and only for a score.");

  let from: string | null = null;
  if (sourceName !== undefined && sourceName !== null) {
    from = typeof sourceName === "string" ? sourceName.replace(/[\p{C}<>]/gu, "").replace(/\s+/g, " ").trim() : "";
    if (!from || from.length > 80) return no("sourceName is up to 80 characters.");
  }
  let link: string | null = null;
  if (sourceUrl !== undefined && sourceUrl !== null) {
    link = typeof sourceUrl === "string" && sourceUrl.length <= 500 && URL.canParse(sourceUrl) ? new URL(sourceUrl).toString() : null;
    if (!link || link.length > 500 || !/^https?:\/\//.test(link) || new URL(link).username || new URL(link).password) return no("sourceUrl must be a web address (http or https), up to 500 characters.");
  }
  return { ok: true, value: { date, kind, text: sentences, kid, outcome: (outcome as NewsOutcome | undefined) ?? null, sourceName: from, sourceUrl: link } };
}

/** Whether a PUT would change nothing. */
export function sameNewsItem(a: NewsItemInput, b: NewsItemInput): boolean {
  const key = (item: NewsItemInput) => JSON.stringify([item.date, item.kind, item.text, item.kid, item.outcome, item.sourceName, item.sourceUrl]);
  return key(a) === key(b);
}

/** What the screen gets: the words only, checked again, one that no longer passes left out whole. Never an id, a date or a source. */
export function itemsForScreen(items: readonly NewsItemInput[]): ScreenNewsItem[] {
  return items.filter(item => oneOf(NEWS_KINDS, item.kind) && Array.isArray(item.text) && item.text.length >= 1 && item.text.length <= NEWS_SENTENCES_MAX && item.text.every(text => checkSentence(text).ok))
    .map(item => ({ kind: item.kind, text: item.text, ...(item.kid ? { kid: item.kid } : {}), ...(oneOf(NEWS_OUTCOMES, item.outcome) ? { outcome: item.outcome } : {}) }))
    .slice(0, NEWS_ITEMS_A_DAY);
}

/** The kids are ready for the news: there are gym workouts today and every one is finished. Only this yes or no goes to the kitchen. */
export function gymDone(workouts: ReadonlyArray<{ finished: boolean }>): boolean {
  return workouts.length > 0 && workouts.every(workout => workout.finished);
}
