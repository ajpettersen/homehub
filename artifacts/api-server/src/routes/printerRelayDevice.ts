import { Router } from "express";
import { cleanPrinterReport } from "../lib/printerRules";
import { holdsPrinter, takeRelayAsk } from "../lib/printerRelay";
import { keepPrinterReport, loadPrinter } from "../lib/printerStore";
import { relayForToken } from "../lib/sonosRelayStore";

// The wall screen app reading the 3D printer (artifacts/wall-screen-android
// PrinterWatch.java). Mounted before requireApprovedHousehold: the app holds a
// relay token, not a sign-in, exactly like routes/sonosRelayDevice.ts.
//
// This is the only place the printer's access code leaves the server, and only
// for the household the token belongs to, once per code (the app says which
// version it already has). There is no command here: the answer is what to
// watch, never something to do.
//
// Logs: a fixed word for how the link is, when it changes. Never the code, the
// serial number, the address or a print's name.

const router = Router();

/** How soon the app asks again; sooner by itself when the print changes. */
const EVERY_MS = 30_000;
const IDLE_EVERY_MS = 60_000;
const lastLink = new Map<number, string>();

router.post("/relay/printer", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const header = req.get("authorization") ?? "";
  // A database hiccup isn't "unpaired": the app forgets its token on a 401.
  let relay: { householdId: number; relayId: number } | null;
  try {
    relay = await relayForToken(header.startsWith("Bearer ") ? header.slice(7) : null);
  } catch {
    res.status(503).json({ error: "try later" });
    return;
  }
  if (!relay) { res.status(401).json({ error: "unpaired" }); return; }
  if (!takeRelayAsk(relay.relayId)) { res.status(429).json({ error: "too soon" }); return; }
  const body = (req.body ?? {}) as { have?: unknown; status?: unknown };
  const have = typeof body.have === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(body.have) ? body.have : null;
  const report = body.status === undefined || body.status === null ? null : cleanPrinterReport(body.status);
  if (body.status && !report) { res.status(400).json({ error: "bad status" }); return; }
  const nothing = { version: null, printer: null, everyMs: IDLE_EVERY_MS };
  try {
    if (!holdsPrinter(relay.householdId, relay.relayId, have ? report?.link ?? null : null)) { res.json(nothing); return; }
    if (have && report) {
      const kept = await keepPrinterReport(relay.householdId, have, report);
      if (kept === "kept" && lastLink.get(relay.householdId) !== report.link) {
        lastLink.set(relay.householdId, report.link);
        req.log.info({ link: report.link }, "3D printer link");
      }
    }
    const stored = await loadPrinter(relay.householdId);
    if (!stored?.access || stored.codeRefused) { res.json(nothing); return; }
    res.json({
      version: stored.version,
      ...(stored.version === have ? {} : { printer: stored.access }),
      everyMs: EVERY_MS,
    });
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "3D printer report failed");
    res.status(500).json({ error: "try later" });
  }
});

export default router;
