// Homie's style on the wall screen (Settings → Voice → Homie's style, AJ
// 2026-12-23): "calm" or "hype". The server delivers its own voice's lines in
// that style; the screen only needs it for cheers (lib/kioskCheers.ts:
// which line set, and today's seasonal hype sets) and to forget lines it kept
// in another voice or style (lib/kioskSpeechMemory.ts). Learned from
// GET /api/kiosk/voice/speech (lib/deviceSpeech.ts readSpeechChoice), asked
// every minute on the paired screen. Calm until the server says otherwise.

import { isHypeCheerSet, type HypeCheerSet } from "@/lib/kioskCheers";
import { noteLineSounds, resetLineSounds } from "@/lib/kioskLineStore";
import { noteSpeechVoice } from "@/lib/kioskSpeechMemory";

export type KioskSpeechStyle = "calm" | "hype";

let style: KioskSpeechStyle = "calm";
let cheerSets: HypeCheerSet[] = [];

export function kioskSpeechStyle(): KioskSpeechStyle {
  return style;
}

/** Today's hype cheer sets, as the server picked them (empty: the general set). */
export function kioskCheerSets(): readonly HypeCheerSet[] {
  return cheerSets;
}

/**
 * What /api/kiosk/voice/speech said. A reply without a style (an older
 * server, or one that couldn't read the settings) changes nothing.
 */
export function noteSpeechChoice(body: { style?: unknown; cheers?: unknown; sound?: unknown; show?: unknown } | null | undefined): void {
  if (!body || typeof body.style !== "string") return;
  style = body.style === "hype" ? "hype" : "calm";
  cheerSets = style === "hype" && Array.isArray(body.cheers) ? body.cheers.filter(isHypeCheerSet).slice(0, 6) : [];
  // The voice and style the server speaks in now: anything kept in another is dropped at once,
  // rather than when the next line comes back from the server.
  if (typeof body.sound === "string" && /^[a-z]{1,20}(\+[a-z]{1,20})?$/.test(body.sound)) noteSpeechVoice(body.sound);
  // And the shows' announcers', for the lines the tablet keeps for weeks.
  noteLineSounds(body.sound, body.show);
}

/** Back to calm: when speech switches between the kitchen's and the gym's (lib/deviceSpeech.ts), and in tests. */
export function resetSpeechStyle(): void {
  style = "calm";
  cheerSets = [];
  resetLineSounds();
}
