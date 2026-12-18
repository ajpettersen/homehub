// How a wall-screen conversation ends, decided on the screen with no server
// call and no AI: closing words ("thanks", "got it", "good night") and talk
// in a follow-up that plainly isn't for the screen ("Mom, can I…", a TV's
// "thanks for watching"). The server decides the rest (lib/voiceConversation.ts
// there: whether a reply invites an answer, and the AI's "not for me").

/** Words that end it whenever they're said. ("Stop" isn't one: "Homie, stop" stops the music.) */
const CLOSERS = [
  "thanks", "thank you", "thank you so much", "thank you very much", "thanks so much", "thanks a lot", "thank u", "ty",
  "that's all", "thats all", "that is all", "that's it", "thats it", "that is it",
  "never mind", "nevermind", "nothing", "nothing else", "no", "nope", "nah", "no thanks", "no thank you", "not now",
  "all done", "i'm done", "im done", "i'm good", "im good", "i'm all set", "im all set", "we're done", "were done", "we're good", "were good", "we're all done", "we're all set", "i'm all done",
  "bye", "goodbye", "bye bye", "good night", "goodnight", "night night", "see you", "see ya", "got it", "gotcha",
];
/**
 * Words that end it only when the screen didn't just ask something: after
 * "Want me to start it?" an "okay" means yes, so it goes to the server.
 */
const ACKS = [
  "ok", "okay", "k", "kk", "okey dokey", "cool", "great", "perfect", "awesome", "nice", "good", "fine", "alright", "all right",
  "sounds good", "wonderful", "excellent", "sweet", "oh", "oh ok", "oh okay", "ah", "hmm", "mm", "huh", "wow",
];
const PHRASES = [...CLOSERS.map(text => ({ words: text.split(" "), closer: true })), ...ACKS.map(text => ({ words: text.split(" "), closer: false }))]
  .sort((a, b) => b.words.length - a.words.length);

function words(text: string): string[] {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
}

/** "Homie, thanks" / "Thanks, Homie": a single word set off by a comma (the name) doesn't count. */
function withoutName(text: string): string[] {
  return [text.replace(/^\s*(?:hey\s+)?[a-z']{2,20}\s*,\s*/i, ""), text.replace(/,\s*[a-z']{2,20}[\s.!]*$/i, "")];
}

function onlyClosingWords(text: string, afterQuestion: boolean): boolean {
  const list = words(text);
  if (list.length === 0 || list.length > 8) return false;
  let sawCloser = false;
  let i = 0;
  while (i < list.length) {
    const phrase = PHRASES.find(item => item.words.every((word, k) => list[i + k] === word));
    if (!phrase) return false;
    sawCloser ||= phrase.closer;
    i += phrase.words.length;
  }
  return sawCloser || !afterQuestion;
}

/**
 * The conversation is over: nothing to send. "Pause the music, thanks" is a
 * command, so every word has to be a closing one. `afterQuestion`: the
 * screen just asked something, so a bare "okay" is an answer, not a goodbye.
 */
export function closesConversation(text: string, afterQuestion = false): boolean {
  return [text, ...withoutName(text)].some(version => onlyClosingWords(version, afterQuestion));
}

/** Talking to someone else in the room. */
const TO_SOMEONE_ELSE = /^\s*(?:mom|mommy|mum|mummy|mama|momma|dad|daddy|papa|honey|hon|babe|baby|sweetie|sweetheart|guys|you guys|dude|bro|buddy|kids)\b\s*(?:[,!.?]|$)/i;
/** What transcription makes of a TV or of noise. */
const NOISE = /^\s*(?:(?:thanks|thank you) for watching|please subscribe|like and subscribe|subscribe|you|\.+|[♪♫\s]+|\[[^\]]*\]|\([^)]*\))[\s.!]*$/i;

/**
 * Heard in a follow-up (no name, right after a reply) and plainly not for
 * the screen. Kept narrow: anything else goes to the server, where words
 * nothing understands also end it quietly.
 */
export function notForScreen(text: string): boolean {
  return TO_SOMEONE_ELSE.test(text) || NOISE.test(text);
}

/** Old servers don't say; then a reply that ends in a question invites an answer. */
export function replyExpectsAnswer(reply: string, expectsReply: boolean | undefined): boolean {
  if (typeof expectsReply === "boolean") return expectsReply;
  return /\?["”')]*(?:\s|$)/.test(reply.trim());
}

/**
 * What's left to say of a reply whose first sentence was already said (the
 * server's early answer). Nothing when the reply doesn't carry on from that
 * sentence: the server then cut it to what was said, so nothing is repeated.
 */
export function restAfterSaid(reply: string, said: string): string {
  return reply.startsWith(`${said} `) ? reply.slice(said.length).trim() : "";
}
