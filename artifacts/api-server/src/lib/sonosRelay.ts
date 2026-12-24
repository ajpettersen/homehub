import { randomBytes } from "node:crypto";

// The wall screen app's Sonos relay (artifacts/wall-screen-android): an app in
// the house that plays Spotify links on Sonos rooms over the home network,
// which the cloud can't do for an idle room. It keeps one outbound HTTPS
// long-poll open (routes/sonosRelay.ts): each poll says which rooms it found
// and how its last commands went, and waits up to ~25 s for new commands.
//
// HomeHub only ever sends the commands below, for rooms the relay itself
// reported, with Spotify links it built from its own allow-listed play paths.
// The relay checks all of that again on its side. Kept in memory: one server.

export interface RelayRoom { uuid: string; name: string }

export type RelayCommand =
  /** `shuffle`: the speaker turns its shuffle on once it plays (an older relay ignores it; the links are already shuffled). */
  | { kind: "play"; rooms: string[]; links: string[]; shuffle?: boolean }
  | { kind: "pause" | "resume" | "next" | "previous"; room: string }
  /** Shuffle and repeat, in Sonos's own words. An app from before this answers "refused" and changes nothing. */
  | { kind: "playmode"; room: string; mode: RelayPlayMode }
  | { kind: "volume"; rooms: string[]; percent: number };

export const RELAY_PLAY_MODES = ["NORMAL", "REPEAT_ALL", "REPEAT_ONE", "SHUFFLE_NOREPEAT", "SHUFFLE", "SHUFFLE_REPEAT_ONE"] as const;
export type RelayPlayMode = (typeof RELAY_PLAY_MODES)[number];

/** Sonos's one word for shuffle and repeat together ("SHUFFLE" is shuffle with repeat all). */
export function relayPlayMode(shuffle: boolean, repeat: "off" | "all" | "one"): RelayPlayMode {
  if (repeat === "one") return shuffle ? "SHUFFLE_REPEAT_ONE" : "REPEAT_ONE";
  if (repeat === "all") return shuffle ? "SHUFFLE" : "REPEAT_ALL";
  return shuffle ? "SHUFFLE_NOREPEAT" : "NORMAL";
}

export type RelayProblem =
  | "spotify_not_added" | "unknown_room" | "speaker_unreachable" | "refused" | "failed"
  | "relay_offline" | "relay_not_sent" | "relay_timeout";

export interface RelayResult { ok: boolean; problem?: RelayProblem }

/** A relay counts as connected while its last poll ended this recently (or one is waiting now). */
export const RELAY_TIMING = { connectedMs: 45_000, pollWaitMs: 25_000, commandTimeoutMs: 15_000 };

const MAX_ROOMS = 32;
const MAX_QUEUED = 10;
const ROOM_UUID = /^RINCON_[A-Za-z0-9]{10,40}$/;
const SPOTIFY_LINK = /^spotify:(track|album|playlist|episode|show):[A-Za-z0-9]{10,40}$/;
export const MAX_LINKS = 100;
const RELAY_PROBLEMS = new Set<RelayProblem>(["spotify_not_added", "unknown_room", "speaker_unreachable", "refused", "failed"]);

interface Pending { resolve: (result: RelayResult) => void; timer: ReturnType<typeof setTimeout> }
interface RelayState {
  relayId: number;
  rooms: RelayRoom[];
  lastPollAt: number;
  waiter: ((commands: Array<{ id: string; command: RelayCommand }>) => void) | null;
  queue: Array<{ id: string; command: RelayCommand }>;
  pending: Map<string, Pending>;
}

const relays = new Map<number, Map<number, RelayState>>();
/** Relays revoked lately: a poll that was already past its token check when it was revoked isn't let back in. */
const revoked = new Map<number, number>();
const REVOKED_KEEP_MS = 5 * 60_000;

/**
 * The rooms a relay reported, cleaned: Sonos ids and short plain names only. An odd entry (say, some other
 * device answering on the Wi-Fi) is dropped rather than refusing the whole list. While Sonos is
 * busy these names stand in for its own: on the wall screen, for voice and in Settings' list of music rooms.
 */
export function cleanRelayRooms(value: unknown): RelayRoom[] | null {
  if (!Array.isArray(value)) return null;
  const rooms: RelayRoom[] = [];
  for (const raw of value.slice(0, MAX_ROOMS * 2)) {
    if (rooms.length >= MAX_ROOMS) break;
    const room = raw as { uuid?: unknown; name?: unknown } | null;
    if (typeof room?.uuid !== "string" || !ROOM_UUID.test(room.uuid) || typeof room.name !== "string") continue;
    // Shown on the wall screen and spoken while Sonos is busy (lib/kioskSonos.ts): the same cleaning as the
    // relay's track titles, and never a link or an address a leaked relay token could put on the screen.
    const name = room.name.replace(/\p{Cf}/gu, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);
    if (!name || /:\/\/|www\.|@|\.(com|net|org|io|co)\b/i.test(name) || rooms.some(item => item.uuid === room.uuid)) continue;
    rooms.push({ uuid: room.uuid, name });
  }
  return rooms;
}

/** A command HomeHub may send: the same checks the relay makes. */
export function validRelayCommand(command: RelayCommand, rooms: RelayRoom[]): boolean {
  const known = (uuid: string) => rooms.some(room => room.uuid === uuid);
  switch (command.kind) {
    case "play":
      return command.rooms.length > 0 && command.rooms.length <= MAX_ROOMS && command.rooms.every(known)
        && command.links.length > 0 && command.links.length <= MAX_LINKS && command.links.every(link => SPOTIFY_LINK.test(link))
        && (command.shuffle === undefined || typeof command.shuffle === "boolean");
    case "volume":
      return command.rooms.length > 0 && command.rooms.every(known) && Number.isInteger(command.percent) && command.percent >= 0 && command.percent <= 100;
    case "pause": case "resume": case "next": case "previous":
      return known(command.room);
    case "playmode":
      return known(command.room) && RELAY_PLAY_MODES.includes(command.mode);
    default:
      return false;
  }
}

function stateFor(householdId: number, relayId: number): RelayState {
  let household = relays.get(householdId);
  if (!household) { household = new Map(); relays.set(householdId, household); }
  let state = household.get(relayId);
  if (!state) {
    state = { relayId, rooms: [], lastPollAt: 0, waiter: null, queue: [], pending: new Map() };
    household.set(relayId, state);
  }
  return state;
}

function connected(state: RelayState, now = Date.now()): boolean {
  return state.waiter !== null || now - state.lastPollAt < RELAY_TIMING.connectedMs;
}

/** The connected relay that most recently polled, if any. */
function activeRelay(householdId: number): RelayState | null {
  let best: RelayState | null = null;
  for (const state of relays.get(householdId)?.values() ?? []) {
    if (connected(state) && (!best || state.lastPollAt > best.lastPollAt)) best = state;
  }
  return best;
}

/** Rooms a connected relay can play on right now; empty when no relay is connected. */
export function relayRooms(householdId: number): RelayRoom[] {
  return activeRelay(householdId)?.rooms ?? [];
}

/**
 * One poll from a relay: records its rooms and results, then answers with the
 * queued commands at once, or waits for one (up to `waitMs`), or until `abort`.
 */
export function relayPoll(
  householdId: number,
  relayId: number,
  rooms: RelayRoom[],
  results: unknown,
  { waitMs = RELAY_TIMING.pollWaitMs, abort }: { waitMs?: number; abort?: AbortSignal } = {},
): Promise<Array<{ id: string; command: RelayCommand }>> {
  const now = Date.now();
  for (const [id, at] of revoked) if (now - at > REVOKED_KEEP_MS) revoked.delete(id);
  if (revoked.has(relayId)) return Promise.resolve([]);
  const state = stateFor(householdId, relayId);
  state.rooms = rooms;
  state.lastPollAt = Date.now();
  if (Array.isArray(results)) {
    for (const raw of results.slice(0, MAX_QUEUED * 2)) {
      const result = raw as { id?: unknown; ok?: unknown; problem?: unknown } | null;
      const pending = typeof result?.id === "string" ? state.pending.get(result.id) : undefined;
      if (!pending || !result) continue;
      state.pending.delete(result.id as string);
      clearTimeout(pending.timer);
      const problem = typeof result.problem === "string" && RELAY_PROBLEMS.has(result.problem as RelayProblem) ? result.problem as RelayProblem : "failed";
      pending.resolve(result.ok === true ? { ok: true } : { ok: false, problem });
    }
  }
  // A newer poll from the same relay replaces an older one still waiting.
  state.waiter?.([]);
  state.waiter = null;
  if (state.queue.length) return Promise.resolve(state.queue.splice(0));
  return new Promise(resolve => {
    const finish = (commands: Array<{ id: string; command: RelayCommand }>) => {
      clearTimeout(timer);
      abort?.removeEventListener("abort", onAbort);
      if (state.waiter === finish) state.waiter = null;
      state.lastPollAt = Date.now();
      resolve(commands);
    };
    const onAbort = () => finish([]);
    const timer = setTimeout(() => finish([]), waitMs);
    abort?.addEventListener("abort", onAbort);
    state.waiter = finish;
  });
}

/** Sends one command to the household's connected relay and waits for how it went. */
export function sendToRelay(householdId: number, command: RelayCommand, timeoutMs = RELAY_TIMING.commandTimeoutMs): Promise<RelayResult> {
  const state = activeRelay(householdId);
  if (!state) return Promise.resolve({ ok: false, problem: "relay_offline" });
  // Refused before anything reached the relay: the caller may use another way without playing twice.
  if (!validRelayCommand(command, state.rooms)) return Promise.resolve({ ok: false, problem: "relay_not_sent" });
  if (state.queue.length >= MAX_QUEUED) return Promise.resolve({ ok: false, problem: "relay_not_sent" });
  const id = randomBytes(9).toString("base64url");
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      const queued = state.queue.findIndex(item => item.id === id);
      if (queued >= 0) state.queue.splice(queued, 1);
      resolve({ ok: false, problem: "relay_timeout" });
    }, timeoutMs);
    state.pending.set(id, { resolve, timer });
    const item = { id, command };
    if (state.waiter) state.waiter([item]);
    else state.queue.push(item);
  });
}

/** A revoked relay: drop it, answer whatever was waiting on it, and keep it out. */
export function forgetRelay(householdId: number, relayId: number): void {
  revoked.set(relayId, Date.now());
  dropRelay(householdId, relayId);
}

/** A relay paired again: its old token's waiting poll is answered; the new token's polls are welcome. */
export function relayRepaired(householdId: number, relayId: number): void {
  revoked.delete(relayId);
  dropRelay(householdId, relayId);
}

function dropRelay(householdId: number, relayId: number): void {
  const state = relays.get(householdId)?.get(relayId);
  if (!state) return;
  state.waiter?.([]);
  for (const pending of state.pending.values()) { clearTimeout(pending.timer); pending.resolve({ ok: false, problem: "relay_offline" }); }
  relays.get(householdId)!.delete(relayId);
}

/** For tests. */
export function resetRelays(): void {
  for (const [householdId, household] of relays) for (const relayId of [...household.keys()]) dropRelay(householdId, relayId);
  relays.clear();
  revoked.clear();
}

export function relayProblemReply(problem: RelayProblem | undefined, place: string): string {
  switch (problem) {
    case "spotify_not_added":
      return `${place} can't play Spotify yet: in the Sonos app, open Settings → Services & Voice and sign in to Spotify again.`;
    case "speaker_unreachable":
      return `The wall screen couldn't reach ${place} on the Wi-Fi. Check the speaker is on.`;
    default:
      return `${place} didn't start. Try again in a moment.`;
  }
}
