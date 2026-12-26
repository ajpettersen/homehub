import { Router, type Response } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { cleanAccessCode, cleanPrinterAddress, printerCard, tabletState, type TabletState } from "../lib/printerRules";
import { forgetPrinterLease, printerAskedAt } from "../lib/printerRelay";
import { deletePrinter, printerInfo, printerReady, printerStatus, savePrinter, type PrinterInfo } from "../lib/printerStore";
import { listRelays } from "../lib/sonosRelayStore";

// The household's Bambu Lab 3D printer, watched only: connecting it in
// Settings → Home & devices → 3D printer (a household admin, with the access
// code from the printer's own screen; no Bambu account), and the card on Home
// (parents). Mounted after requireApprovedHousehold. There is no route that
// changes anything on the printer, and nothing here talks to it: the wall
// tablet's app does (routes/printerRelayDevice.ts).
//
// The code is write-only: no answer has it, or the serial number or address.
// Logs carry error names only.

const router = Router();
const serverStartedAt = Date.now();

const HOUR_MS = 60 * 60_000;
const SAVES_PER_HOUR = 10;
const saves = new Map<number, number[]>();

function requireParent(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !(scope.isAdmin || isApprovedLinkedAdultScope(scope))) {
    res.status(403).json({ error: "Only a parent can see the 3D printer." });
    return null;
  }
  return scope;
}

function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect or disconnect the 3D printer." });
    return null;
  }
  return scope;
}

/** A tablet that reads it stopped saying anything for this long: "not reached", whatever it said last. */
const QUIET_MS = 5 * 60_000;

/** One word for Settings (components/settings/PrinterSection.tsx has the sentences). */
export function printerProblem(info: PrinterInfo, tablet: TabletState, now: number): string {
  if (info.codeRefused) return "code_refused";
  if (tablet !== "ready") return `tablet_${tablet}`;
  const { status } = info;
  if (!status) return "looking";
  if (now - status.reportedAt.getTime() > QUIET_MS) return "unreachable";
  return status.link === "ok" ? "connected" : status.link;
}

async function tabletFor(householdId: number, now: number): Promise<TabletState> {
  const relays = (await listRelays(householdId)).filter(relay => relay.paired);
  const seen = relays.map(relay => relay.lastSeenAt?.getTime() ?? 0);
  return tabletState({
    paired: relays.length > 0,
    lastSeenAt: seen.length > 0 ? Math.max(...seen) || null : null,
    askedAt: printerAskedAt(householdId),
    serverStartedAt,
    now,
  });
}

router.get("/printer/connection", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  res.set("Cache-Control", "no-store");
  try {
    const now = Date.now();
    if (!await printerReady()) { res.json({ available: false, canManage: scope.isAdmin, connected: false }); return; }
    const [info, tablet] = await Promise.all([printerInfo(scope.householdId), tabletFor(scope.householdId, now)]);
    res.json({
      available: true,
      canManage: scope.isAdmin,
      connected: info !== null,
      tablet,
      ...(info ? { status: printerProblem(info, tablet, now), hasAddress: info.hasAddress } : {}),
    });
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Couldn't load the 3D printer's connection");
    res.status(500).json({ error: "Couldn't load the 3D printer. Try again." });
  }
});

router.post("/printer/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const body = (req.body ?? {}) as { code?: unknown; address?: unknown };
  const code = cleanAccessCode(body.code);
  if (code === "zeros") {
    res.status(400).json({ error: "The printer shows zeros until it has made a code. Tap the refresh arrow beside it, then enter the new one." });
    return;
  }
  if (!code) {
    res.status(400).json({ error: "That doesn't look like an access code. It's 8 letters and numbers on the printer's own screen." });
    return;
  }
  const typed = typeof body.address === "string" ? body.address.trim() : "";
  const address = typed ? cleanPrinterAddress(typed) : null;
  if (typed && !address) {
    res.status(400).json({ error: "The address must be the numbers the printer shows, like 192.168.1.40." });
    return;
  }
  const now = Date.now();
  const recent = (saves.get(scope.householdId) ?? []).filter(at => now - at < HOUR_MS);
  if (recent.length >= SAVES_PER_HOUR) { res.status(429).json({ error: "That's a lot of tries. Try again in an hour." }); return; }
  saves.set(scope.householdId, [...recent, now]);
  try {
    if (!await printerReady()) { res.status(503).json({ error: "The 3D printer turns on after the next server update." }); return; }
    await savePrinter(scope.householdId, code, address, scope.clerkId);
    forgetPrinterLease(scope.householdId);
    res.json({ ok: true });
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Couldn't save the 3D printer");
    res.status(500).json({ error: "Couldn't save that. Try again." });
  }
});

router.delete("/printer/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  try {
    if (await printerReady()) await deletePrinter(scope.householdId);
    forgetPrinterLease(scope.householdId);
    res.json({ ok: true });
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Couldn't disconnect the 3D printer");
    res.status(500).json({ error: "Couldn't disconnect it. Try again." });
  }
});

/** Home's card: null unless something is printing or needs a look. */
router.get("/printer/status", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  res.set("Cache-Control", "no-store");
  try {
    res.json({ card: printerCard(await printerStatus(scope.householdId), Date.now()) });
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Couldn't load the 3D printer's status");
    res.status(500).json({ error: "Couldn't load the 3D printer." });
  }
});

export default router;
