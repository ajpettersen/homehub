import { createHash } from "node:crypto";
import { clipForSpeech } from "./voiceSpeech";

// "Tablet's own voice" (Settings → Voice): the wall screen app speaks with
// Android's text-to-speech, so the server makes no audio. The rule stays the
// one the OpenAI voice keeps: nothing the AI wrote and no household text is
// spoken before it passed moderation. Lines this server just wrote and
// checked (noteIssuedLine), its own fixed wording (isOwnLine) and cheers
// need nothing more; anything else the screen wants to say is moderated
// here first, once, and then remembered as checked like any issued line.
// Moderation failing or refusing means the line isn't said (fails closed).

export type SpeechCheck =
  | { ok: true; how: "known" | "moderated" }
  | { ok: false; status: 422 | 429 | 503; reason: "flagged" | "limit" | "moderation_failed" | "empty" };

export interface SpeechCheckDeps {
  /** Issued by this server, its own wording, or a cheer (routes/kioskSpeech.ts alreadyChecked). */
  alreadyChecked(householdId: number, line: string): Promise<boolean>;
  /** OpenAI moderation: true when flagged; throws when it couldn't answer. */
  flagged(line: string): Promise<boolean>;
  /** A slot in SPEECH_CHECK_LIMITS. */
  takeSlot(householdId: number): boolean;
  /** Remembers a line that passed, so asking again (and its parts) costs nothing. */
  noteChecked(householdId: number, line: string): void;
}

export function createSpeechChecker(deps: SpeechCheckDeps) {
  // One moderation call per line at a time: /command starts it the moment the
  // reply is written, and the screen's own ask joins it.
  const pending = new Map<string, Promise<SpeechCheck>>();

  async function run(householdId: number, line: string): Promise<SpeechCheck> {
    if (await deps.alreadyChecked(householdId, line)) return { ok: true, how: "known" };
    if (!deps.takeSlot(householdId)) return { ok: false, status: 429, reason: "limit" };
    let flagged: boolean;
    try {
      flagged = await deps.flagged(line);
    } catch {
      return { ok: false, status: 503, reason: "moderation_failed" };
    }
    if (flagged) return { ok: false, status: 422, reason: "flagged" };
    deps.noteChecked(householdId, line);
    return { ok: true, how: "moderated" };
  }

  /** Whether the tablet may say this line (clipped the way the screen clips it). */
  function check(householdId: number, text: string): Promise<SpeechCheck> {
    const line = clipForSpeech(text);
    if (!line) return Promise.resolve({ ok: false, status: 422, reason: "empty" });
    const key = createHash("sha256").update(`${householdId}\u0000${line}`).digest("hex");
    const joined = pending.get(key);
    if (joined) return joined;
    const made = run(householdId, line).catch((): SpeechCheck => ({ ok: false, status: 503, reason: "moderation_failed" }));
    pending.set(key, made);
    void made.finally(() => { if (pending.get(key) === made) pending.delete(key); });
    return made;
  }

  /** Starts the check for a reply the screen is about to say (speakAhead "check"), ignoring the outcome. */
  function checkAhead(householdId: number, text: string): void {
    void check(householdId, text);
  }

  return { check, checkAhead };
}
