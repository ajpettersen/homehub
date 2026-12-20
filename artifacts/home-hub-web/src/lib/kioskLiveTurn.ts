import { closesConversation } from "./kioskConversation.ts";
import { EARLY_CHECK_MS, turnEnd, type TurnEnd } from "./kioskTurn.ts";

// End of turn with live transcription (lib/kioskLiveTranscribe.ts): the words
// are written while the person talks, so instead of sending the clip so far
// for an early try, each pause commits what was said (a segment, written in
// under a second, since the model has kept up), and the turn reads the
// segments: words that trail off wait up to 1.6 s as before, and when the
// turn ends the words are already in hand (or a moment away). Talking
// again just carries on into the next segment (nothing is thrown away or
// paid twice). Shared by the screen (KioskVoice), dev/voice-turn-sim.mjs and
// the api-server's live check.

/** Quiet this long after talking commits what was said so far (as the early try did). */
export const LIVE_COMMIT_QUIET_MS = EARLY_CHECK_MS;
/**
 * With the words in hand and looking finished, the turn ends once it has
 * been quiet this long. Not shorter than the usual waits (0.8 s, 1.2 s just
 * after starting): a segment's words come back about 0.9 s into the quiet
 * (commit at 0.35 s, then OpenAI's 0.45–0.75 s), after the 0.8 s wait
 * anyway, and ending short asks sooner cut people off. dev/voice-turn-sim.mjs
 * with SIM_LIVE=1 (2026-12-17), turns cut short of 80 with a 0.5 s / 0.9 s
 * pause mid-sentence: 1200 ms 13 / 35 (today's clip path 12 / 34), 1000 ms
 * 22 / 42, 600 ms 22 / 49.
 */
export const LIVE_FINISHED_QUIET_MS = 1_200;
/**
 * The turn is over but the last segment isn't back yet: after this long the
 * clip is sent for transcription as well, and whichever answers first is
 * used, so a slow or stuck stream costs at most this much over the old way.
 */
export const LIVE_HEDGE_MS = 700;
/** Segments a turn (the server allows 20). */
const MAX_COMMITS = 16;
/**
 * A busy room (wake turns only): the first segments already make a whole
 * request, and the room has kept talking this long since, never quiet long
 * enough to end the turn. The turn ends with just those segments' words,
 * not everyone's chatter up to the 10 s cap. Longer than a request's own
 * pause plus its last words ("play some music" … "in the kitchen"), so a
 * quiet room still ends on its own quiet first. dev/voice-turn-sim.mjs
 * SIM_LIVE=1 SIM_BUSY=1.
 */
export const BUSY_CUT_MS = 2_500;

/** Words in front of a request that aren't it: greetings, fillers and the usual wake name as transcription spells it. */
const LEAD_FILLERS = new Set([
  "hey", "hi", "hello", "ok", "okay", "so", "um", "umm", "uh", "uhh", "er", "erm", "well", "oh", "yes", "yeah", "yep", "alright",
  "homie", "homey", "homy", "hommie", "homi",
]);
const WAKE_SPELLINGS = new Set(["homie", "homey", "homy", "hommie", "homi"]);
/** Commands whole in one or two words ("stop", "pause it", "next song"); anything else wants 3 words. */
const SHORT_COMMAND = /^(?:stop|pause|play|resume|skip|next|previous|louder|quieter|softer|shuffle|cancel)(?: (?:it|that|this|now|please|song|track|music|timer|timers|alarm))?(?: please)?$/;

/**
 * Do these words make a request a busy room's turn can end on? Not when
 * they're only a filler, a closing word or the wake name ("okay", "so",
 * "hey Homie", "thanks"): those wait for the next part. A one- or two-word
 * command ("stop", "pause it") counts; anything else needs 3 words once the
 * fillers and the name in front are off.
 */
export function busyRequest(text: string): boolean {
  if (closesConversation(text)) return false;
  const words = text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ,]+/g, " ").replace(/\s+/g, " ").trim();
  // "Hey Jarvis, …" / "Daphne, …": one word set off by a comma in front may be a name (as kioskConversation reads it), or not ("Stop, Homie").
  const unnamed = words.replace(/^(?:(?:hey|hi|ok|okay)\s+)?[a-z']{2,20}\s*,\s*/, "");
  return [words, unnamed].some(version => {
    const list = version.replace(/,/g, " ").split(" ").filter(Boolean);
    while (list.length && LEAD_FILLERS.has(list[0])) list.shift();
    // "…, Homie" at the end isn't part of it either.
    while (list.length && WAKE_SPELLINGS.has(list[list.length - 1])) list.pop();
    const rest = list.join(" ");
    if (!rest || closesConversation(rest)) return false;
    return SHORT_COMMAND.test(rest) || list.length >= 3;
  });
}

export class LiveTurn {
  private commits = 0;
  private readonly texts = new Map<number, string>();
  private talkedSinceCommit = false;
  /** When each segment was committed (the `at` clock of step()). */
  private readonly committedAt = new Map<number, number>();
  private now = Number.NaN;
  private readonly commit: (n: number) => void;

  /** `commit(n)` asks the stream to commit everything sent so far as segment n (1, 2, …). */
  constructor(commit: (n: number) => void) {
    this.commit = commit;
  }

  /**
   * One sound reading, once someone has been heard: talking now, or how long
   * it has been quiet. Commits at the first LIVE_COMMIT_QUIET_MS of each pause.
   * `at`: a clock in ms, for busyWords().
   */
  step(talking: boolean, quietMs: number, at = Number.NaN): void {
    this.now = at;
    if (talking) {
      this.talkedSinceCommit = true;
      return;
    }
    if (this.talkedSinceCommit && quietMs >= LIVE_COMMIT_QUIET_MS) this.commitNow();
  }

  /** The turn is ending: whatever was said since the last commit is committed now. */
  finish(): void {
    if (this.talkedSinceCommit || this.commits === 0) this.commitNow();
  }

  /** Segment n's words arrived. */
  segment(n: number, text: string): void {
    if (n >= 1 && n <= this.commits) this.texts.set(n, text);
  }

  /** How many segments have been asked for. */
  get asked(): number {
    return this.commits;
  }

  /**
   * Everything said, once every segment is back and nothing has been said
   * since the last commit; null otherwise.
   */
  words(): string | null {
    if (this.talkedSinceCommit || this.commits === 0) return null;
    const parts: string[] = [];
    for (let n = 1; n <= this.commits; n++) {
      const text = this.texts.get(n);
      if (text === undefined) return null;
      parts.push(text);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }

  /**
   * A busy room: the words of the first segments that read as a whole
   * request, once they are all back and the room has kept talking for
   * `cutMs` since the last of them was committed (`at`: step()'s clock).
   * A first part that's only a filler, a closing word or the wake name
   * ("Okay.", "Hey Homie.") waits for the next one (busyRequest). Only the
   * first whole request counts, so a room that keeps pausing and talking
   * can't keep moving it on. Null otherwise.
   */
  busyWords(at: number, cutMs = BUSY_CUT_MS, isRequest: (words: string) => boolean = busyRequest): string | null {
    const parts: string[] = [];
    for (let n = 1; n <= this.commits; n++) {
      const text = this.texts.get(n);
      if (text === undefined) return null;
      parts.push(text);
      const words = parts.join(" ").replace(/\s+/g, " ").trim();
      if (turnEnd(words) !== "finished" || !isRequest(words)) continue;
      const more = n < this.commits || this.talkedSinceCommit;
      const since = at - (this.committedAt.get(n) ?? Number.NaN);
      return more && since >= cutMs ? words : null;
    }
    return null;
  }

  /**
   * What the words say about the turn, `quietMs` into a pause: "end" (they
   * look finished and it's been quiet long enough), "wait" (they trail off:
   * use the longer quiet), or null (no words yet, or can't tell: the usual
   * waits).
   */
  decision(quietMs: number, finishedQuietMs = LIVE_FINISHED_QUIET_MS): "end" | "wait" | null {
    const words = this.words();
    if (words === null) return null;
    const end: TurnEnd = turnEnd(words);
    if (end === "finished") return quietMs >= finishedQuietMs ? "end" : null;
    return end === "unfinished" ? "wait" : null;
  }

  private commitNow(): void {
    if (this.commits >= MAX_COMMITS) return;
    this.commits += 1;
    this.committedAt.set(this.commits, this.now);
    this.talkedSinceCommit = false;
    this.commit(this.commits);
  }
}
