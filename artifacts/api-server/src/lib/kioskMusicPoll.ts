import type { MusicLook } from "./kioskMusic";

/**
 * How recent a look a polling screen needs (GET /api/kiosk/music, /api/kiosk/gym/music), from what it says:
 * `idle=1`, nobody has touched it for a while; `choosing=1`, someone is on its Music tab picking where to play.
 * Hints only: how often Spotify is asked is decided here on the server, for all screens together.
 */
export function musicPoll(query: Record<string, unknown>): MusicLook {
  const choosing = query.choosing === "1";
  return { poll: true, choosing, idle: query.idle === "1" && !choosing };
}
