import type { ChantSport } from "./kioskGameChant.ts";
import type { GameStage, StageWho } from "./kioskGameStage.ts";

// ── A saved show, played back (Kids → Shows, and a shared show's page) ──────
//
// What the server kept (api-server lib/savedShows.ts): who says what and when,
// the drums and horns, and each line's sound, 4 bits a sample. From that and a
// moment in time this works out the stage, the same GameStage the kitchen's
// screen draws (lib/kioskGameStage.ts), so the same stage draws both, and what
// sounds when. Pure; lib/showReplayPlayer.ts makes the noise.

export interface ReplayLine { who: StageWho; lineup?: true; at: number; ms: number; text: string; clips: number[] }
export interface ShowReplay {
  kind: "news" | "game"; day: string; familyName: string | null; font: string; team: string | null; sport: ChantSport; ms: number;
  lines: ReplayLine[]; cues: Array<{ name: string; at: number; ms: number }>; jumps: number[];
  /** The sound file is these one after another, in samples; 0 where a line's sound is gone. */
  clips: number[];
}

export const CLIP_RATE = 24_000;
/** The server leaves 50 ms of quiet at each end of a clip; with this between two of one line they're as far apart as they were (kioskAudio's HANDOFF_S). */
const BETWEEN_CLIPS_MS = 50;

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
  494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];

/** One clip's sound (the other half of encodeAdpcm in api-server lib/savedShowRules.ts). */
export function decodeAdpcm(audio: Uint8Array, samples: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(samples);
  let predicted = 0;
  let index = 0;
  for (let i = 0; i < samples; i++) {
    const code = i % 2 ? audio[i >> 1] >> 4 : audio[i >> 1] & 15;
    const step = STEPS[index];
    let moved = step >> 3;
    if (code & 4) moved += step;
    if (code & 2) moved += step >> 1;
    if (code & 1) moved += step >> 2;
    predicted = Math.max(-32768, Math.min(32767, code & 8 ? predicted - moved : predicted + moved));
    index = Math.max(0, Math.min(88, index + INDEX[code & 7]));
    out[i] = predicted / 32768;
  }
  return out;
}

/** Each clip out of the sound file; null for one that's gone, or everything after a file cut short. */
export function cutClips(file: Uint8Array, clips: readonly number[]): Array<Float32Array<ArrayBuffer> | null> {
  let at = 0;
  return clips.map(samples => {
    const bytes = Math.ceil(samples / 2);
    const from = at;
    at += bytes;
    return samples > 0 && at <= file.length ? decodeAdpcm(file.subarray(from, at), samples) : null;
  });
}

export interface PlacedClip { clip: number; at: number; ms: number }
/** Every clip's moment. A line's own clips follow each other. */
export function placeClips(show: ShowReplay): PlacedClip[] {
  return show.lines.flatMap(line => {
    let at = line.at;
    return line.clips.flatMap(clip => {
      const ms = ((show.clips[clip] ?? 0) / CLIP_RATE) * 1000;
      if (ms <= 0) return [];
      const placed = { clip, at, ms };
      at += ms + BETWEEN_CLIPS_MS;
      return [placed];
    });
  });
}

/** When a line stops being said: with its sound, or, with none, for as long as it took that day. */
function overAt(show: ShowReplay, line: ReplayLine): number {
  const sound = line.clips.reduce((sum, clip) => sum + (show.clips[clip] ?? 0), 0);
  return line.at + (sound > 0 ? (sound / CLIP_RATE) * 1000 + BETWEEN_CLIPS_MS * (line.clips.length - 1) : line.ms);
}
/** How long the whole thing lasts. */
export function replayLength(show: ShowReplay): number {
  return Math.max(show.ms, ...show.lines.map(line => overAt(show, line)));
}

/** The drums before a "Skol!" show the word before anyone says it, as on the day. */
const drumsBefore = (show: ShowReplay, line: ReplayLine) => (line.who === "all" ? show.cues.findLast(cue => cue.name === "viking-skol-beat" && cue.at <= line.at)?.at : undefined) ?? line.at;

/** The stage at this moment. */
export function stageAt(show: ShowReplay, at: number, up = true): GameStage {
  const line = show.lines.findLast(each => drumsBefore(show, each) <= at) ?? null;
  return {
    up, teamShort: show.team ?? "", sport: show.sport, news: show.kind === "news",
    line: line && { who: line.who, text: line.text, ...(line.lineup ? { lineup: true as const } : {}) },
    // With no sound for it, nobody's mouth pretends: the words, and a pause.
    talking: line !== null && at >= line.at && at < overAt(show, line) && line.clips.some(clip => (show.clips[clip] ?? 0) > 0),
    rookieIn: show.lines.some(each => each.who === "rookie" && each.at <= at),
    jumps: show.jumps.filter(jump => jump <= at).length,
  };
}
export function sameStage(a: GameStage, b: GameStage): boolean {
  return a.up === b.up && a.talking === b.talking && a.rookieIn === b.rookieIn && a.jumps === b.jumps && a.line?.text === b.line?.text && a.line?.who === b.line?.who;
}

/** "2:25". */
export function clockLength(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "Family news" or "Wolves pregame show". */
export function showTitle(show: { kind: string; team: string | null }): string {
  return show.kind === "news" ? "Family news" : `${show.team ?? "Game"} pregame show`;
}
