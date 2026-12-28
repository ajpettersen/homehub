import type { ChantGame, ShowLine } from "./kioskGameChant.ts";
import { isQuietHour, type HomePill, type PopupItem } from "./kioskPopups.ts";

// ── A sample of the cartoon pregame show, for one day (AJ, 2026-12-27) ──────
//
// "Put a hype up sample for the boys to click on the screen." A game-style
// pop-up with the usual "Hype us up!" button and no game behind it: the whole
// show with Penny, Big Walt and Bo, until SAMPLE_ENDS_AT, which is fixed here.
// After that nothing shows it and the player won't start it, so this file and
// its few uses (search for hypeSample) can be deleted any time later.
//
// It is never a real game: its own key and its own count of plays on this
// screen, so it can't touch a game's plays, arrivals or five-minute chant, and
// it isn't offered from the moment a real game's fifteen minutes begin. Every
// stop and speech cap of the hype applies as usual.
//
// Facts checked 2026-12-27: public, about the season so far, right on any day
// until the next game, whose date isn't said. Never a family name here: the
// lineup and the desk take those from the summary.

/** Taken down on the morning of December 28, 2026, at the owner's ask. */
export const SAMPLE_ENDS_AT = Date.parse("2026-12-28T06:00:00-06:00");
export const SAMPLE_PLAYS = 6;
/** localStorage: when it was played on this screen. */
export const SAMPLE_PLAYS_KEY = "homehub.kiosk.hypeSample";
/** The card gives way to its pill after this long (a pop-up keeps the resting clock away). */
export const SAMPLE_CARD_MS = 30 * 60_000;

export const SAMPLE_SHOW: readonly ShowLine[] = [
  { role: "host", text: "Big Walt, the Vikings are ten and five, and next up they go to New York to play the Jets." },
  { role: "cohost", text: "They need this one, Penny. They just lost to Washington, seventeen to ten." },
  { role: "host", text: "Ouch. They were up ten to nothing in that game!" },
  { role: "cohost", text: "They sure were. The defense played hard. Now the offense has to finish what it starts." },
  { role: "host", text: "Let's ask a player! Please welcome the rookie, number zero, Bo Biscuit!" },
  { role: "rookie", text: "Hi, Mom! Is this thing on? I brought a cookie!" },
  { role: "host", text: "Bo, what did the team work on this week?" },
  { role: "rookie", text: "Scoring! Coach says ten points is a good start, but it's a bad finish." },
  { role: "cohost", text: "Smart coach. And how do you stay ready, Bo?" },
  { role: "rookie", text: "I stretch, I study the plays, and I only eat snacks on days that end in Y." },
  { role: "cohost", text: "Son, that's every day." },
  { role: "rookie", text: "I know! I'm really, really ready!" },
  { role: "host", text: "Who gets the first touchdown dance?" },
  { role: "rookie", text: "Everybody in your kitchen! Show me your best one, right now!" },
  { role: "cohost", text: "Ha! I've seen worse moves in the pros. Everybody on your feet!" },
  { role: "host", text: "Let's go, Vikings! Arms up high, clap with me, and shout it out!" },
];

/** What the player plays. `at` is the sample's end, so the "over by the start" rule ends it by then too. */
export const HYPE_SAMPLE: ChantGame = {
  teamShort: "Vikings", sport: "football", startsAt: new Date(SAMPLE_ENDS_AT).toISOString(), at: SAMPLE_ENDS_AT, skol: true, show: [...SAMPLE_SHOW], sample: true,
};

/** It may be shown and started: before its end, never 10 PM–6 AM. */
export function hypeSampleOpen(now: number): boolean {
  return now < SAMPLE_ENDS_AT && !isQuietHour(new Date(now));
}

export function readSamplePlays(raw: string | null | undefined): number[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((at): at is number => typeof at === "number" && Number.isFinite(at)) : [];
  } catch {
    return [];
  }
}
export function samplePlaysLeft(plays: readonly number[]): number {
  return Math.max(0, SAMPLE_PLAYS - plays.length);
}

export function samplePopup(key: string, playing: boolean): PopupItem {
  return {
    key, kind: "game", tone: "primary", title: "Pregame show sample", detail: "Meet Penny, Big Walt and Bo!", silent: true,
    // Behind everything that matters until it plays; then in a game's place, so its Stop isn't pushed out. Its Stop never goes while it plays.
    ...(playing ? {} : { last: true }), showMs: playing ? 24 * 60 * 60_000 : SAMPLE_CARD_MS,
  };
}
export function samplePill(key: string): HomePill {
  return { key: "game", kind: "game", tone: "primary", text: "Pregame show", label: "Pregame show sample. Open the Hype us up button.", popupKey: key };
}
