// When the wall screen keeps listening after a reply (a "follow-up", no wake
// name needed). It used to listen after every reply, so kitchen talk or the
// TV after a finished answer was transcribed and answered. Now it listens
// only when the reply invites an answer, or the person was cut off mid-way.
// Everything else ends the conversation; the name or a tap starts a new one.

/**
 * A reply that asks something or offers something: "Which room?", "Want me
 * to start it?". The question needn't be last: the pattern matcher's own
 * "Who's asking? Say it again with your name, like …" asks too.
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
