// Who may get a Spotify access token for "Play on this computer" (the Web
// Playback SDK in the signed-in app), and how often. Kept free of database
// and Express imports so the rules can be unit-tested on their own.
//
// The wall screen never uses this: /api/kiosk/* has no sign-in and never
// sees a token.

import { PLAYER_SCOPES, missingScopes } from "./spotifyClient";

export interface PlayerRefusal {
  status: number;
  problem: "not_allowed" | "not_set_up" | "not_connected" | "reconnect" | "player_scopes" | "rate_limited";
  error: string;
}

export interface PlayerAccessInput {
  /** An approved family account linked to a parent record (isApprovedLinkedAdultScope). */
  isLinkedAdult: boolean;
  /** SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are set. */
  configured: boolean;
  connection: { needsReconnect: boolean; scopes: string } | null;
}

export const RECONNECT_FOR_PLAYER = "Reconnect Spotify to play on this computer. A household admin can do that in Settings → Music → Spotify.";

/** Null when the browser may have a token; otherwise why not. Checked in this order. */
export function checkPlayerAccess(input: PlayerAccessInput): PlayerRefusal | null {
  if (!input.isLinkedAdult) {
    return { status: 403, problem: "not_allowed", error: "Only a parent's account can play Spotify on this computer." };
  }
  if (!input.configured) {
    return { status: 409, problem: "not_set_up", error: "Spotify isn't set up for HomeHub yet." };
  }
  if (!input.connection) {
    return { status: 409, problem: "not_connected", error: "Spotify isn't connected yet. A household admin can connect it in Settings → Music → Spotify." };
  }
  if (input.connection.needsReconnect) {
    return { status: 409, problem: "reconnect", error: "Spotify needs to be connected again. A household admin can do that in Settings → Music → Spotify." };
  }
  if (missingScopes(input.connection.scopes, PLAYER_SCOPES).length > 0) {
    return { status: 409, problem: "player_scopes", error: RECONNECT_FOR_PLAYER };
  }
  return null;
}

/**
 * A sliding-window limit per key (a signed-in account). The SDK asks for a
 * token when it starts and about once an hour after that, so a handful a
 * minute is plenty; this stops a stuck page or a script from draining it.
 */
export function createRateLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string, now = Date.now()): boolean => {
    const recent = (hits.get(key) ?? []).filter(at => now - at < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    // Keep the map from growing without bound.
    if (hits.size > 500) for (const [k, times] of hits) if (times.every(at => now - at >= windowMs)) hits.delete(k);
    return true;
  };
}

export const PLAYER_TOKEN_LIMIT = { max: 12, windowMs: 10 * 60_000 };
export const PLAYER_RATE_LIMITED: PlayerRefusal = {
  status: 429,
  problem: "rate_limited",
  error: "Too many requests for a Spotify token. Wait a few minutes and try again.",
};
