// When the wall screen keeps listening after a reply (a "follow-up", no wake
// name needed). It used to listen after every reply, so kitchen talk or the
// TV after a finished answer was transcribed and answered. Now it listens
// only when the reply invites an answer, or the person was cut off mid-way.
// Everything else ends the conversation; the name or a tap starts a new one.

/**
 * A reply that asks something or offers something: "Which room?", "Want me
 * to start it?". The question needn't be last: the pattern matcher's own
 * "Who's asking? Just say your name." asks too.
 */
const ASKS = /\?["”')]*(?:\s|$)/;
const OFFERS = /\b(?:want me to|would you like(?: me)? to|should i|shall i|do you want)\b/i;
/** They stopped on a word that leads into more: "set a timer for the pasta and", "…and also". */
const TRAILS_OFF = /\b(?:and|and also|also|plus|then|and then|oh and)[,.…]*\s*$/i;

export function replyInvitesAnswer(reply: string): boolean {
  const text = reply.trim();
  return ASKS.test(text) || OFFERS.test(text);
}

export function soundsUnfinished(heard: string): boolean {
  return TRAILS_OFF.test(heard.trim());
}

/**
 * Whether the screen should listen for an answer after this reply, without
 * the name. `flagged` is the AI's own `expects_reply`; the patterns cover
 * replies the pattern matcher wrote ("Who's asking?", "Did you mean A or B?").
 */
export function expectsReply(reply: string, heard: string, flagged = false): boolean {
  if (!reply.trim()) return false;
  return flagged || replyInvitesAnswer(reply) || soundsUnfinished(heard);
}

/**
 * "Add Takis to the grocery list" → "Who's asking?" → "Holden": the answer
 * is the name the grocery ask was missing. Returns the ask said again with
 * the name ("add Takis to the grocery list for Holden"), which then goes
 * through the ordinary grocery-ask pattern and its checks (a family member's
 * exact first name, moderation, limits); a name said before that nobody has
 * ("…for Holdin") is replaced. Null for anything else. Pattern only, since
 * "Who's asking?" is the screen's own fixed line (the AI's ask_for_grocery
 * leaves a name it can't place out instead of asking).
 */
export function answerToWhosAsking(last: { heard: string; reply: string } | undefined, said: string, whoReply: string): string | null {
  if (!last || last.reply !== whoReply) return null;
  const name = nameAnswer(said);
  if (!name) return null;
  return `${last.heard.trim().replace(/[.!?]+$/, "").replace(/\s+for\s+[A-Za-z'-]+$/i, "")} for ${name}`;
}

/**
 * A one-name answer to "Who's asking?" or "Who's this?": "Holden", "it's
 * Holden", "I'm Holden", "me, Holden", "Holden here". The name as said, or
 * null when it isn't just a name (then it's an ordinary request). Pattern only.
 */
export function nameAnswer(said: string): string | null {
  const name = said.trim()
    .replace(/^(?:it'?s|it is|i'?m|i am|this is|me,?|for|my name is|my name'?s)\s+/i, "")
    .replace(/(?:\s+(?:here|is asking|asking|wants it|is talking|talking))?[\s.!,]*$/i, "");
  return /^[A-Za-z][A-Za-z'-]{1,29}$/.test(name) ? name : null;
}
