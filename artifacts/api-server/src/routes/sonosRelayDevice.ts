import { Router } from "express";
import { cleanRelayRooms, relayPoll, relayRepaired } from "../lib/sonosRelay";
import { normalizePairCode } from "../lib/sonosRelayCodes";
import { pairRelay, relayForToken } from "../lib/sonosRelayStore";
import { cleanRelayGroups, noteRelayGroups, type TrackResolver } from "../lib/sonosRelayNowPlaying";
import { parseTrackInfo, spotifyConfig, spotifySession } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";

// The wall screen app's own endpoints (artifacts/wall-screen-android). Mounted
// before requireApprovedHousehold: the app holds a relay token, not a sign-in.
// It can only trade a pairing code for a token, long-poll for commands and
// report what its Sonos groups are playing; nothing here reads or changes
// anything else in HomeHub.

const router = Router();

// Wrong codes are limited overall (not per IP: see CLAUDE.md), like the wall screen's key.
const MISS_LIMIT = 10;
const LOCK_MS = 10 * 60_000;
let misses: number[] = [];

router.post("/relay/pair", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  misses = misses.filter(at => now - at < LOCK_MS);
  if (misses.length >= MISS_LIMIT) { res.status(429).json({ error: "Too many wrong codes. Try again in 10 minutes." }); return; }
  const code = normalizePairCode(req.body?.code);
  // Counted before the lookup, so a burst of guesses can't all slip in before the lock; a right code takes it back.
  misses.push(now);
  try {
    const paired = code ? await pairRelay(code) : null;
    if (!paired) {
      res.status(401).json({ error: "That code didn't work. Make a new one in HomeHub Settings → Music → Sonos speakers → Sonos relay." });
      return;
    }
    misses.splice(misses.indexOf(now), 1);
    relayRepaired(paired.householdId, paired.relayId);
    res.json({ token: paired.token });
  } catch {
    res.status(500).json({ error: "Couldn't pair right now." });
  }
});

router.post("/relay/poll", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const header = req.get("authorization") ?? "";
  const relay = await relayForToken(header.startsWith("Bearer ") ? header.slice(7) : null).catch(() => null);
  if (!relay) { res.status(401).json({ error: "unpaired" }); return; }
  const rooms = cleanRelayRooms(req.body?.rooms);
  if (!rooms) { res.status(400).json({ error: "bad rooms" }); return; }
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  const commands = await relayPoll(relay.householdId, relay.relayId, rooms, req.body?.results, { abort: abort.signal });
  if (!res.writableEnded && !abort.signal.aborted) res.json({ commands });
});

// What the relay's Sonos groups are playing (lib/sonosRelayNowPlaying.ts), so the wall screen's player shows
// music the relay started over the home network. At most one report every 2 s per relay; extra ones are dropped.
const REPORT_GAP_MS = 2_000;
const lastReport = new Map<number, number>();

router.post("/relay/state", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const header = req.get("authorization") ?? "";
  const relay = await relayForToken(header.startsWith("Bearer ") ? header.slice(7) : null).catch(() => null);
  if (!relay) { res.status(401).json({ error: "unpaired" }); return; }
  const now = Date.now();
  if (now - (lastReport.get(relay.relayId) ?? 0) < REPORT_GAP_MS) { res.status(429).json({ error: "too soon" }); return; }
  lastReport.set(relay.relayId, now);
  const groups = cleanRelayGroups(req.body?.groups);
  if (!groups) { res.status(400).json({ error: "bad groups" }); return; }
  const config = spotifyConfig();
  // Only Spotify's own catalogue answer for a track id: never the relay's art or links.
  const resolve: TrackResolver | null = config
    ? async id => parseTrackInfo(await spotifySession(relay.householdId, config, spotifyTokenStore).request("GET", `/tracks/${id}`))
    : null;
  await noteRelayGroups(relay.householdId, groups, resolve);
  res.json({ ok: true });
});

export default router;
