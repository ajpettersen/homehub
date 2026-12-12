import { Router } from "express";
import { cleanRelayRooms, relayPoll, relayRepaired } from "../lib/sonosRelay";
import { normalizePairCode } from "../lib/sonosRelayCodes";
import { pairRelay, relayForToken } from "../lib/sonosRelayStore";

// The wall screen app's own endpoints (artifacts/wall-screen-android). Mounted
// before requireApprovedHousehold: the app holds a relay token, not a sign-in.
// It can only trade a pairing code for a token and long-poll for commands;
// nothing here reads or changes anything else in HomeHub.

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

export default router;
