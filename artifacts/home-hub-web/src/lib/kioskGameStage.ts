import { useSyncExternalStore } from "react";
import type { ChantSport, ShowRole } from "./kioskGameChant.ts";

// ── The pregame show's cartoon stage (AJ, 2026-12-27) ───────────────────────
//
// "Could it have cartoon characters on video on the screen?", "Could they
// interview a cartoon player?" While a hype plays ("Hype us up!",
// lib/kioskGameHype.ts) a cartoon set fills the screen: Penny Playbook (the
// host), Big Walt (the co-host) and, in a supplied show, Bo Biscuit the rookie,
// number zero. All made up: never a real person's likeness, never a team's logo.
//
// This file is what the stage knows and decides: who is talking, the words,
// when everyone jumps, how a mouth follows the voice, the colours. The player
// (components/kiosk/kioskGameHypePlayer.ts) tells it what's being said; it
// never plays, stops or changes the show. The drawings are in
// components/kiosk/kioskGameStageArt.tsx, how they move in
// KioskGameStageView.tsx, loaded only when a game's pop-up comes up
// (KioskGameStage.tsx).
//
// Its own store, not the player's: that one redraws the whole wall screen.

/** Who has the line: one character, or everybody ("Skol!"). */
export type StageWho = ShowRole | "all";
export const STAGE_NAMES: Readonly<Record<StageWho, string>> = {
  host: "Penny Playbook", cohost: "Big Walt", rookie: "Bo Biscuit", all: "Everybody",
};

export interface StageLine { who: StageWho; text: string; /** Part of the family's lineup: everyone jumps while it's said. */ lineup?: true }

/** What Penny has in her raised hand: an open wave, or something she's holding. */
export type PennyProp = "wave" | "microphone" | "mug" | "clipboard" | "notes";
/** A wave every other day, a prop on the days between: from the date alone, so a show looks the same each time it's played that day. */
const PENNY_PROPS: readonly PennyProp[] = ["wave", "microphone", "wave", "mug", "wave", "clipboard", "wave", "notes"];
export function pennyProp(at: Date): PennyProp {
  return PENNY_PROPS[Math.floor(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000) % PENNY_PROPS.length]!;
}

export interface GameStage {
  up: boolean;
  teamShort: string;
  sport: ChantSport;
  /** The family news (lib/kioskNewsShow.ts): the same people and desk on a news set. */
  news: boolean;
  /** The line being said, kept until the next one begins (null: the opener is playing). */
  line: StageLine | null;
  /** Its words are being heard now. */
  talking: boolean;
  /** The rookie has popped up (from his first line until the end). */
  rookieIn: boolean;
  /** Counts up: everybody jumps. */
  jumps: number;
}

const DOWN: GameStage = { up: false, teamShort: "", sport: "other", news: false, line: null, talking: false, rookieIn: false, jumps: 0 };
let state: GameStage = DOWN;
/** The line now on stage; a line that ended late never quiets the one after it. */
let lineId = 0;
const listeners = new Set<() => void>();

function set(next: Partial<GameStage>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function gameStage(): GameStage {
  return state;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useGameStage(): GameStage {
  return useSyncExternalStore(subscribe, gameStage);
}

/** A hype began: the set, with nobody talking yet. */
export function stageUp(game: { teamShort: string; sport: ChantSport; news?: string }): void {
  lineId++;
  set({ ...DOWN, up: true, teamShort: game.teamShort, sport: game.sport, news: !!game.news });
}

/** A line began (`talking`), or is about to (the drums before a "Skol!"). Returns its id for stageQuiet; nothing when the stage is down. */
export function stageLine(line: StageLine, talking = true): number {
  if (!state.up) return 0;
  set({ line, talking, rookieIn: state.rookieIn || line.who === "rookie" });
  return ++lineId;
}

/** That line is over: the mouth closes, the words stay until the next one. */
export function stageQuiet(id: number): void {
  if (state.up && id === lineId && state.talking) set({ talking: false });
}

/** Everybody jumps, once. */
export function stageJump(): void {
  if (state.up) set({ jumps: state.jumps + 1 });
}

/** The hype ended, however it ended. The last picture is kept for the moment it takes to fade. */
export function stageDown(): void {
  if (!state.up) return;
  lineId++;
  set({ up: false, talking: false });
}

// ── Mouths ──────────────────────────────────────────────────────────────────

/** Closed, a little open, wide open. */
export type MouthShape = 0 | 1 | 2;
/** How often a mouth may change; half as often on a warm tablet. */
export const MOUTH_MS = 80;
/** Quieter than this is never talk, however quiet the voice. */
const VOICE_FLOOR = 0.012;

/** Against the loudest of the last second or two, so a soft voice moves its mouth as much as a loud one. */
export function mouthFor(level: number, peak: number): { shape: MouthShape; peak: number } {
  const next = Math.max(level, peak * 0.97, VOICE_FLOOR * 2);
  const share = level / next;
  return { shape: level < VOICE_FLOOR || share < 0.18 ? 0 : share < 0.55 ? 1 : 2, peak: next };
}

/** With no sound to measure (the tablet's own voice), a steady talking pattern while the line is said. */
const PATTERN: readonly MouthShape[] = [1, 2, 1, 0, 2, 1, 2, 1, 0, 1];
export function mouthPattern(tick: number): MouthShape {
  return PATTERN[tick % PATTERN.length];
}

// ── The camera ──────────────────────────────────────────────────────────────

/** The set is drawn in a box this size (kioskGameStageArt.tsx). */
export const STAGE_W = 900;
export const STAGE_H = 600;
/** A gentle push in: small enough that the desk's sign is always whole. */
const ZOOM = 1.14;
const FOCUS: Readonly<Record<ShowRole, number>> = { host: 340, cohost: 560, rookie: 450 };

/** Leans toward whoever is talking; the whole set for the lineup, "Skol!" and the opener. The desk never leaves the bottom edge. */
export function stageCamera(line: StageLine | null, calm: boolean): string {
  if (calm || !line || line.who === "all" || line.lineup) return "translate(0%, 0%) scale(1)";
  const x = ((STAGE_W / 2 - FOCUS[line.who]) / STAGE_W) * ZOOM * 100;
  return `translate(${x.toFixed(2)}%, 0%) scale(${ZOOM})`;
}

// ── The desk's sign ─────────────────────────────────────────────────────────

/** "… Sports Network" (AJ): the family's name the greeting already uses, never written here. */
export function networkName(familyName: string | null | undefined, news = false): string {
  const name = typeof familyName === "string" ? familyName.replace(/\s+/g, " ").trim() : "";
  return `${name || "Family"} ${news ? "News" : "Sports"} Network`;
}

// ── Colours ─────────────────────────────────────────────────────────────────

export interface StageColours {
  /** The studio's wall, its darkest shade (the sign, the words' panel) and its light beams. */
  wall: string; deep: string; beam: string;
  /** The desk and the name tag, and the lettering on them. */
  accent: string; ink: string;
  jersey: string; jerseyDeep: string;
}

const PLAIN: StageColours = { wall: "#1b2a52", deep: "#0f1932", beam: "#2b3f74", accent: "#ffc62f", ink: "#14213f", jersey: "#2f55b0", jerseyDeep: "#21408c" };
const WOLVES: StageColours = { wall: "#0f2b4d", deep: "#07172c", beam: "#1d4270", accent: "#8bc53f", ink: "#07172c", jersey: "#266092", jerseyDeep: "#194a73" };

/** By the team's short name (api-server lib/gameChant.ts TEAM_ALIASES); any other team gets the plain set. Colours only, no logos. */
export const TEAM_COLOURS: Readonly<Record<string, StageColours>> = {
  Vikings: { wall: "#22103f", deep: "#120722", beam: "#3b2166", accent: "#ffc62f", ink: "#2a0d50", jersey: "#5a2a99", jerseyDeep: "#431c78" },
  Wolves: WOLVES,
  Lynx: WOLVES,
  Wild: { wall: "#123b2c", deep: "#082018", beam: "#1f5943", accent: "#eab13a", ink: "#082018", jersey: "#a6192e", jerseyDeep: "#7c1222" },
  Twins: { wall: "#0b2a57", deep: "#051833", beam: "#1b4480", accent: "#f0c35a", ink: "#051833", jersey: "#c8213f", jerseyDeep: "#97152d" },
  Gophers: { wall: "#520a1a", deep: "#2d040d", beam: "#76162c", accent: "#ffcc33", ink: "#3a0611", jersey: "#9b1b34", jerseyDeep: "#741026" },
  Loons: { wall: "#262b30", deep: "#121517", beam: "#3d454c", accent: "#8cd2f4", ink: "#121517", jersey: "#4d6b7d", jerseyDeep: "#385060" },
};

export function stageColours(teamShort: string): StageColours {
  return Object.hasOwn(TEAM_COLOURS, teamShort) ? TEAM_COLOURS[teamShort] : PLAIN;
}

/** The floor behind the desk, by sport: grass, hardwood, ice. */
export const STAGE_FLOORS: Readonly<Record<ChantSport, { base: string; stripe: string }>> = {
  football: { base: "#2f8f4e", stripe: "#37a35a" },
  soccer: { base: "#2f8f4e", stripe: "#37a35a" },
  baseball: { base: "#3b8a45", stripe: "#459a50" },
  basketball: { base: "#c58a4e", stripe: "#d0975c" },
  hockey: { base: "#d5e7f3", stripe: "#e6f2fa" },
  other: { base: "#4d6a8a", stripe: "#587798" },
};
