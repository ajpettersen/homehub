import { ASKER_SURE, askerGate, speechGate } from "./kioskTurn.ts";
import { BUSY_CUT_MS, LIVE_FINISHED_QUIET_MS, type LiveTurn, wholeAnswer, wholeRequest } from "./kioskLiveTurn.ts";

// One Talk turn's end-of-turn rules, from the sound level readings (20 ms
// each on the shared microphone): is someone talking, has the request been
// said, and why did the recording stop. The screen (components/kiosk/
// KioskVoice.tsx) and dev/voice-turn-sim.mjs both run this, so the sim
// measures what the tablet does.

/** What started the turn: the wake name, a tap on Talk, or listening on after a reply. */
export type TurnKind = "wake" | "tap" | "followUp";

/**
 * Why the recording stopped, as the number the screen reports (`turnEnd` on
 * /command's `screen`, numbers only): 1 quiet after talking, 2 the live
 * words looked finished, 3 a busy room's request was in (busy cut), 4 the
 * 10 s cap, 5 an early transcription looked finished, 6 nobody spoke,
 * 7 stopped by hand, 8 the microphone stopped, 9 the asker's words were in
 * and they stopped while others kept talking (askerDone).
 */
export const TURN_END = { quiet: 1, words: 2, busy: 3, cap: 4, early: 5, nobody: 6, stopped: 7, micGone: 8, askerDone: 9 } as const;
export type TurnEndWhy = keyof typeof TURN_END;

/** Stop on our own after this much quiet once someone has talked a while… */
export const SILENCE_STOP_MS = 800;
/** …this much just after they started ("Set a timer for… ten minutes"). */
export const EARLY_SILENCE_STOP_MS = 1_200;
/** Talking for less than this counts as "just started". */
export const EARLY_SPEECH_MS = 1_200;
/** Words that trail off ("remind me to") wait this long. */
export const UNFINISHED_SILENCE_MS = 1_600;
/** In a follow-up, this much unbroken talking counts as someone talking (a door bang doesn't). */
export const FOLLOW_UP_SPEECH_MS = 250;

/** What one reading did. */
export interface Heard {
  /** Talking now (the room's gate and, where it applies, the asker's). */
  talking: boolean;
  /** Talking again after speech had already been heard (an early try is then out of date). */
  again: boolean;
  /** Someone was heard for the first time this turn: send the live audio, show "listening". */
  started: boolean;
  /** Stop recording now, and why; null to carry on. */
  end: TurnEndWhy | null;
}

/** The rules a turn runs by (the sim swaps in others to compare). */
export interface TurnRules {
  /** Turns where only talking near the asker's own level counts (askerGate). */
  askerKinds: readonly TurnKind[];
  /** Turns the busy cut can end (LiveTurn.busyWords). */
  busyKinds: readonly TurnKind[];
  /** The busy cut: how long the room keeps talking after a whole request. */
  busyCutMs: number;
  /** Turns that end once the asker's words are in and they stopped, whoever else talks on. */
  doneKinds: readonly TurnKind[];
  /** Follow-ups start from the asker's level the turn before learned. */
  carryAsker: boolean;
  /**
   * What opens a follow-up (its 0.25 s of unbroken talking): this share of
   * the carried level on top of the room's gate. 0, the room's gate alone,
   * as before: a short answer's own consonants ("the k-itchen") dip under a
   * quarter of the asker's level, so at 0.25 quiet follow-ups went unheard
   * 32 times of 80 against 27, and 42 when said 6 dB quieter than the turn
   * before (dev/voice-turn-sim.mjs, 2026-12-23). Once open, the carried
   * level holds: the room's quieter talk doesn't keep it going.
   */
  openShare: number;
  /** Talking at least this share of the asker's level is surely them. */
  sureShare: number;
  /**
   * The asker-done end: how long after the asker's last sure moment, when
   * others were already talking over the request (busy room)…
   */
  doneOverMs: number;
  /**
   * …and otherwise (someone else only started after it, or the asker's own
   * words just got quieter), only while the room is still talking.
   */
  doneAfterMs: number;
}

/** Talking under the asker's sure line this long, before they finished, means others talk over them. */
export const OVERLAP_MS = 300;
/** The room counts as still talking when it talked this recently. */
export const STILL_TALKING_MS = 300;

/**
 * The screen's rules (2026-12-23: 5 of 12 production turns ran to the 10 s
 * cap with the kitchen busy, 4 of them taps or follow-ups, which had no
 * busy-room rule). dev/voice-turn-sim.mjs SIM_LIVE=1 SIM_BUSY=1 over wake,
 * tap and follow-up turns with others taking turns or two or three kids
 * talking at once, 6 or 12 dB under the asker (2,880 turns): ran to the cap
 * 1,099 → 131, request cut short 138 → 155. A quiet kitchen: the same
 * turns cut short as before (taps with a 0.5 s pause 14 of 80, 0.9 s 35),
 * quiet follow-ups never heard 25 against 27.
 */
export const TURN_RULES: TurnRules = {
  askerKinds: ["wake", "tap", "followUp"],
  busyKinds: ["wake", "tap", "followUp"],
  busyCutMs: BUSY_CUT_MS,
  doneKinds: ["wake", "tap", "followUp"],
  carryAsker: true,
  openShare: 0,
  sureShare: ASKER_SURE,
  doneOverMs: LIVE_FINISHED_QUIET_MS,
  doneAfterMs: 2_000,
};

export interface TurnListenerOptions {
  kind: TurnKind;
  /** The clock (ms) when listening began. */
  startedAt: number;
  /** Nobody talking this long ends the turn quietly (`nobody`). */
  noSpeechMs: number;
  /** Live transcription's turn (segments and their words), when the stream is open. */
  live?: LiveTurn | null;
  /** Whether the live stream works right now (it can fail mid-turn). */
  liveWorks?: () => boolean;
  /** How loud whoever spoke the turn before was (askerLevel()), for a follow-up. */
  askerLevel?: number;
  /** Other rules than the screen's (the sim). */
  rules?: TurnRules;
  /** Finished live words end the turn after this much quiet (the sim's override). */
  finishedQuietMs?: number;
}

export class TurnListener {
  readonly kind: TurnKind;
  speechSeen = false;
  /** When talking was first heard (0 before), and last heard. */
  firstLoud = 0;
  lastLoud: number;
  /** Where the current run of talking began, on the recording's own clock (`audioAt`). */
  loudRunFrom = 0;
  /** A longer quiet to wait for (words that trail off), 0 for the usual waits. */
  quietOverride = 0;
  /** The words the turn ended with, when a busy-room rule ended it (`busy`, `askerDone`): only the asker's request. */
  busyText: string | null = null;
  private loudRun = 0;
  /** Talking under the asker's sure line, unbroken (ms), and whether such a stretch came before a sure moment. */
  private unsureRun = 0;
  private talkedOver = false;
  private readonly startedAt: number;
  private readonly noSpeechMs: number;
  private readonly gate = speechGate();
  private readonly asker: ReturnType<typeof askerGate> | null;
  private live: LiveTurn | null;
  private readonly liveWorks: () => boolean;
  private readonly rules: TurnRules;
  private readonly finishedQuietMs: number;
  /** Words that make the whole of what this turn is for: a request, or a follow-up's answer. */
  private readonly whole: (words: string) => boolean;

  constructor(options: TurnListenerOptions) {
    this.kind = options.kind;
    this.startedAt = options.startedAt;
    this.lastLoud = options.startedAt;
    this.noSpeechMs = options.noSpeechMs;
    this.live = options.live ?? null;
    this.liveWorks = options.liveWorks ?? (() => this.live !== null);
    this.rules = options.rules ?? TURN_RULES;
    this.finishedQuietMs = options.finishedQuietMs ?? LIVE_FINISHED_QUIET_MS;
    // A busy room: whoever said the name or tapped is the voice that keeps it going.
    const carried = this.kind === "followUp" && this.rules.carryAsker ? options.askerLevel ?? 0 : 0;
    this.asker = this.rules.askerKinds.includes(this.kind) ? askerGate(carried) : null;
    this.whole = this.kind === "followUp" ? wholeAnswer : wholeRequest;
  }

  /**
   * One sound reading: `level` (RMS, 0–1) over `ms` of sound, `now` on the
   * turn's clock, `audioAt` where the reading ends on the recording's clock.
   */
  hear(level: number, ms: number, now: number, audioAt = Number.NaN): Heard {
    const loud = this.gate.loud(level, ms, now);
    // A follow-up opens on the room's gate and a lower share of the carried level; then the asker's gate holds.
    const opening = this.kind === "followUp" && !this.speechSeen;
    const talking = loud && (this.asker === null || (opening ? this.asker.sure(level, this.rules.openShare) : this.asker.asker(level, ms)));
    // Surely the asker (at least half their level), where their level is followed.
    const sure = this.asker && this.rules.doneKinds.includes(this.kind) ? talking && this.asker.sure(level, this.rules.sureShare) : undefined;
    if (sure !== undefined && this.speechSeen) {
      if (sure) {
        if (this.unsureRun >= OVERLAP_MS) this.talkedOver = true;
        this.unsureRun = 0;
      } else if (talking) {
        this.unsureRun += ms;
      }
    }
    const again = talking && this.speechSeen;
    let started = false;
    if (talking) {
      // Live: a "wait longer" from the last segment no longer holds.
      if (this.live) this.quietOverride = 0;
      this.lastLoud = now;
      if (!this.firstLoud) this.firstLoud = now;
      if (this.loudRun === 0) this.loudRunFrom = audioAt - ms;
      this.loudRun += ms;
      // A follow-up needs a moment of unbroken talking, so a clatter, a TV or the lowered music doesn't get sent.
      if (!this.speechSeen && (this.kind !== "followUp" || this.loudRun >= FOLLOW_UP_SPEECH_MS)) {
        this.speechSeen = true;
        started = true;
      }
    } else {
      this.loudRun = 0;
    }
    const heard = (end: TurnEndWhy | null): Heard => ({ talking, again, started, end });
    if (this.speechSeen && this.live && this.liveWorks()) {
      this.live.step(talking, now - this.lastLoud, now, sure);
      // The words so far: finished ones end the turn after a shorter quiet, trailing ones wait longer.
      const decision = this.live.decision(now - this.lastLoud, this.finishedQuietMs);
      if (decision === "end") return heard("words");
      if (decision === "wait") this.quietOverride = UNFINISHED_SILENCE_MS;
      // The asker's request is in and they've stopped as long as finished words wait in a quiet
      // room, but others keep talking: end with just their words.
      const askerQuiet = sure !== undefined ? this.live.askerQuietMs(now) : 0;
      const doneAfter = this.talkedOver ? this.rules.doneOverMs : this.rules.doneAfterMs;
      if (askerQuiet >= doneAfter && (this.talkedOver || now - this.lastLoud <= STILL_TALKING_MS)) {
        const words = this.live.askerWords(this.whole);
        if (words !== null) {
          this.busyText = words;
          return heard("askerDone");
        }
      }
      // A whole request is in and the room has kept talking a while since: end with just the request.
      const busy = this.rules.busyKinds.includes(this.kind) ? this.live.busyWords(now, this.rules.busyCutMs, this.whole) : null;
      if (busy !== null) {
        this.busyText = busy;
        return heard("busy");
      }
    }
    if (this.speechSeen && now - this.lastLoud > this.quietFor()) return heard("quiet");
    if (!this.speechSeen && now - this.startedAt > this.noSpeechMs) return heard("nobody");
    return heard(null);
  }

  /** The live stream's turn, once it's open (the screen opens it after listening starts). */
  attachLive(turn: LiveTurn): void {
    this.live = turn;
  }

  /** How long the person asking hasn't surely talked (live turns), else how long nobody has. */
  askerQuietMs(now: number): number {
    const quiet = this.live?.askerQuietMs(now) ?? Number.NaN;
    return Number.isFinite(quiet) ? quiet : now - this.lastLoud;
  }

  /** How loud the person asking was (0 until known): a follow-up starts from it. */
  askerLevel(): number {
    return this.asker?.level() ?? 0;
  }

  /** How long a quiet ends the turn right now. */
  quietFor(): number {
    return this.quietOverride || (this.lastLoud - this.firstLoud < EARLY_SPEECH_MS ? EARLY_SILENCE_STOP_MS : SILENCE_STOP_MS);
  }
}
