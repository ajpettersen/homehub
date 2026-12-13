/**
 * A reminder title said at the wall screen ("remind me to … at 5") goes on
 * the screen for everyone, so it gets the same moderation as a kid's typed
 * reminder (lib/kidScreenRequests.ts). Titles the AI step wrote were already
 * moderated with the rest of its answer; this is for the matched phrase.
 *
 * Flagged: refused kindly, and the try still uses the day's allowance so
 * words can't be probed for free. Moderation can't answer: nothing is saved,
 * the allowance isn't used, and the screen says to try again in a bit.
 */
import { VOICE_REMINDER_LIMITS, takeVoiceSlot, type LimitRule } from "./voiceLimits";

/** True when moderation flags the text; throws when it can't answer. */
export type TitleModerator = (texts: string[]) => Promise<boolean>;

export const REMINDER_NOT_PLAIN = "I can only put plain words on the screen. Try saying it another way.";
export const REMINDER_CANT_CHECK = "I can't check words right now. Try again in a little while.";
export const REMINDER_FLAGGED = "I can't put that reminder on the screen. Try different words.";
export const REMINDER_DAY_FULL = "That's enough new reminders from the wall screen for today. A parent can add more in the HomeHub app.";

export type ReminderTitleCheck =
  | { ok: true }
  | { ok: false; reason: "not_plain" | "unavailable" | "flagged" | "limit"; reply: string };

export async function checkVoiceReminderTitle(
  title: string,
  householdId: number,
  moderate: TitleModerator,
  opts: { alreadyModerated?: boolean; limits?: LimitRule[]; isPlain?: (title: string) => boolean } = {},
): Promise<ReminderTitleCheck> {
  const limits = opts.limits ?? VOICE_REMINDER_LIMITS;
  // Plain words only, like a kid's typed reminder (no links, markup or emoji), for the AI's titles too.
  if (opts.isPlain && !opts.isPlain(title)) return { ok: false, reason: "not_plain", reply: REMINDER_NOT_PLAIN };
  let flagged = false;
  if (!opts.alreadyModerated) {
    // Through a promise first, so even an error thrown before the call starts counts as "couldn't answer".
    const answer = await Promise.resolve().then(() => moderate([title])).then(result => result === true, () => null);
    if (answer === null) return { ok: false, reason: "unavailable", reply: REMINDER_CANT_CHECK };
    flagged = answer;
  }
  // Anyone at the screen can do this, so voice gets its own small daily allowance.
  if (!takeVoiceSlot(limits, householdId)) return { ok: false, reason: "limit", reply: REMINDER_DAY_FULL };
  if (flagged) return { ok: false, reason: "flagged", reply: REMINDER_FLAGGED };
  return { ok: true };
}
