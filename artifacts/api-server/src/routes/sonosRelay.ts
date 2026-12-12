import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { forgetRelay, relayRooms } from "../lib/sonosRelay";
import { createRelayCode, listRelays, revokeRelay } from "../lib/sonosRelayStore";

// Settings → Music → Sonos speakers → Sonos relay: a household admin creates a pairing
// code for the wall screen app, sees whether it's connected, and revokes it.
// Mounted after requireApprovedHousehold. The app's own endpoints are in
// routes/sonosRelayDevice.ts.

const router = Router();
const creates = new Map<number, number[]>();

function requireAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can set up the Sonos relay." });
    return null;
  }
  return scope;
}

function cleanName(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40) || "Wall screen" : "Wall screen";
}

router.get("/sonos-relay", async (_req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  try {
    const rows = await listRelays(scope.householdId);
    const rooms = relayRooms(scope.householdId);
    res.set("Cache-Control", "no-store");
    res.json({
      // Only one relay plays at a time (the one that polled last); its rooms are shown with it.
      relays: rows.map(row => ({ ...row, connected: row.paired && !!row.lastSeenAt && Date.now() - row.lastSeenAt.getTime() < 2 * 60_000 })),
      rooms: rooms.map(room => room.name),
    });
  } catch {
    res.status(500).json({ error: "Couldn't load the Sonos relay." });
  }
});

router.post("/sonos-relay", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  // A few codes an hour is plenty; this stops a stuck button filling the table.
  const now = Date.now();
  const recent = (creates.get(scope.householdId) ?? []).filter(at => now - at < 60 * 60_000);
  if (recent.length >= 10) { res.status(429).json({ error: "Too many pairing codes. Try again in an hour." }); return; }
  creates.set(scope.householdId, [...recent, now]);
  const relayId = req.body?.relayId === undefined ? null : Number(req.body.relayId);
  if (relayId !== null && !Number.isInteger(relayId)) { res.status(400).json({ error: "Unknown relay." }); return; }
  try {
    const result = await createRelayCode(scope.householdId, scope.clerkId, cleanName(req.body?.name), relayId);
    if (result === "too_many") { res.status(409).json({ error: "Remove a wall screen first (three at most)." }); return; }
    if (result === "not_found") { res.status(404).json({ error: "Unknown relay." }); return; }
    res.set("Cache-Control", "no-store");
    res.json(result);
  } catch {
    res.status(500).json({ error: "Couldn't create a pairing code." });
  }
});

router.delete("/sonos-relay/:id", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const relayId = Number(req.params.id);
  if (!Number.isInteger(relayId)) { res.status(400).json({ error: "Unknown relay." }); return; }
  try {
    if (!await revokeRelay(scope.householdId, relayId)) { res.status(404).json({ error: "Unknown relay." }); return; }
    forgetRelay(scope.householdId, relayId);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: "Couldn't remove the relay." });
  }
});

export default router;
