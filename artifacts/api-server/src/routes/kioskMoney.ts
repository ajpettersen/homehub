import { Router, type Response } from "express";
import { db } from "@workspace/db";
import { recordActivity } from "../lib/householdActivity";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { SCREEN_REQUEST_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";
import { rememberScreenSplit, takeScreenSplit } from "../lib/kioskMoneyUndo";
import { settleMatchSoon } from "../lib/walletBucketJob";
import {
  SCREEN_MATCH_DELAY_MS, SPLIT_UNDO_MS, askToSpend, bucketSettings, bucketsMissing, kidsBuckets, moveReady, splitMoney,
  taxReady, undoScreenSplit, wallMoveRule, type WallRefusal,
} from "../lib/walletBuckets";
import { investToGiveAtWall, moveAtWall } from "../lib/kioskMoneyMove";
import { householdZones } from "../lib/parentAlerts";
import { dailyPct, parseCents, splitTarget } from "../lib/walletBucketMath";

// The wall screen's Kids → Money (lib/walletBuckets.ts). It may only:
// - show each kid's To split, Spend, Invest and Give,
// - split a kid's own To split money among their buckets (and undo that
//   split from the same screen within 15 s; its Give match is paid only
//   after that),
// - move a kid's own Spend money into Invest and/or Give (the same 15 s
//   Undo and deferred match; migration 0132), and
// - ask (never move) to move unlocked Invest money to Spend; a parent
//   approves in the app, and the move then pays the household's tax on the
//   growth in it (migration 0146; the screen shows an estimate first), and
// - move unlocked Invest money (not already asked for) into Give: tax-free,
//   no parent's yes, the same 15 s Undo and deferred match and the same
//   wall limit as a move from Spend (migration 0146).
// It also shows what Invest has earned (`invest.growth`) and each kid's
// yearly tax so far (`taxesSoFar`, cents only).
// It shows Give doubled at once: money just put in whose match is still
// waiting out the Undo window comes as `giveComing` (put and match), and the
// screen asks again until the match lands.
// Never spend, donate, change settings or touch Give beyond putting money
// in. The kid must be a child of the household (findChild), every write is
// one transaction with the kid's row locked, and the screen's request limits
// apply. Logs only error names, never amounts or names.

const router = Router();

function kidId(value: unknown) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

router.get("/kiosk/money", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const zone = (await householdZones([scope.householdId])).get(scope.householdId) ?? "UTC";
    const [kids, settings, canMove, moveRule, taxes] = await Promise.all([
      kidsBuckets(db, scope.householdId, new Date(), zone), bucketSettings(db, scope.householdId), moveReady(db),
      wallMoveRule(db, scope.householdId), taxReady(db),
    ]);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      available: true,
      canMove,
      // A parent's limit on moves out of Spend here: "cap" per kid a day, or
      // "pin" above the amount (the exit PIN, sent with the move).
      moveRule: moveRule.rule,
      moveLimit: moveRule.rule === "none" ? null : moveRule.limitCents,
      matchPct: settings.giveMatchPct,
      // Invest's interest, in percent a day (0.75), compounding daily.
      dailyPct: dailyPct(settings.investDailyBp),
      lockDays: settings.investLockDays,
      // Migration 0146: opened Invest money can go to Give here, and moving it
      // to Spend pays this tax (percent) on its growth.
      investToGive: canMove && taxes,
      taxPct: settings.investTaxPct,
      kids: kids.map(kid => ({
        memberId: String(kid.memberId),
        name: kid.name,
        color: kid.color,
        toSplit: Math.max(0, kid.toSplit),
        spend: kid.spend,
        give: kid.give,
        invest: {
          invested: kid.invest.invested,
          unlocked: kid.invest.unlocked,
          askable: kid.invest.askable,
          nextUnlock: kid.invest.nextUnlock,
          // What Invest has earned and still holds, and (with a tax) the opened money a move would take next.
          growth: kid.invest.growth,
          ...(settings.investTaxPct > 0 ? { open: kid.invest.open } : {}),
        },
        askedCents: kid.askedCents,
        giveComing: kid.giveComing,
        // This year's tax so far, to keep in Spend (none before 2027).
        taxesSoFar: kid.taxesSoFar && kid.taxesSoFar.cents > 0 ? kid.taxesSoFar.cents : null,
      })),
    });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.json({ available: false, kids: [] });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/money/:memberId/split", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = kidId(req.params.memberId);
    if (!memberId) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeVoiceSlot(SCREEN_REQUEST_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a minute." });
      return;
    }
    const body = req.body ?? {};
    const result = await splitMoney(db, {
      householdId: scope.householdId,
      memberId,
      split: { spend: body.spend, invest: body.invest, give: body.give },
      createdBy: "wall-screen",
      source: "screen",
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Who's this? Pick your name again." });
      return;
    }
    if (result.kind === "invalid") {
      res.status(409).json({ error: result.error });
      return;
    }
    await recordActivity({
      householdId: scope.householdId, kind: "money.split", actor: { memberId, label: null },
      count: result.total, target: splitTarget(result.split),
    });
    if (result.splitId !== null) rememberScreenSplit(scope.householdId, scope.screen?.id ?? null, result.splitId);
    if (result.matchPending) settleMatchSoon(scope.householdId);
    res.status(201).json({
      ok: true, ...result.split, match: result.match,
      splitId: result.splitId === null ? null : String(result.splitId),
      undoMs: result.splitId === null ? 0 : SPLIT_UNDO_MS,
      // When the Give match should have landed (the screen looks again then).
      matchInMs: result.matchPending ? SCREEN_MATCH_DELAY_MS + 3_000 : 0,
    });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.status(503).json({ error: "Money isn't switched on yet." });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money split failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/money/:memberId/move", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = kidId(req.params.memberId);
    if (!memberId) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeVoiceSlot(SCREEN_REQUEST_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a minute." });
      return;
    }
    if (!(await moveReady(db))) {
      res.status(503).json({ error: "Moving money isn't switched on yet." });
      return;
    }
    const body = req.body ?? {};
    const result = await moveAtWall(db, {
      householdId: scope.householdId,
      memberId,
      move: { invest: body.invest, give: body.give },
      pin: body.pin,
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Who's this? Pick your name again." });
      return;
    }
    if (result.kind === "invalid") {
      res.status(409).json({ error: result.error });
      return;
    }
    if (result.kind === "over_cap") {
      res.status(409).json({ error: "That's more than today's limit, ask a parent." });
      return;
    }
    if (result.kind === "needs_pin") {
      res.status(403).json({ error: "A parent's PIN is needed for that much.", needsPin: true });
      return;
    }
    if (result.kind === "pin_not_set") {
      res.status(404).json({ error: "That's more than kids can move here. Ask a parent." });
      return;
    }
    if (result.kind === "pin_locked") {
      res.status(429).json({ error: "Too many wrong PINs. Try again in 15 minutes." });
      return;
    }
    if (result.kind === "pin_wrong") {
      res.status(401).json({ error: "That PIN isn't right.", needsPin: true });
      return;
    }
    await recordActivity({
      householdId: scope.householdId, kind: "money.spend_moved", actor: { memberId, label: null },
      count: result.total, target: splitTarget(result.move),
    });
    if (result.splitId !== null) rememberScreenSplit(scope.householdId, scope.screen?.id ?? null, result.splitId);
    if (result.matchPending) settleMatchSoon(scope.householdId);
    res.status(201).json({
      ok: true, ...result.move, match: result.match,
      splitId: result.splitId === null ? null : String(result.splitId),
      undoMs: result.splitId === null ? 0 : SPLIT_UNDO_MS,
      // When the Give match should have landed (the screen looks again then).
      matchInMs: result.matchPending ? SCREEN_MATCH_DELAY_MS + 3_000 : 0,
    });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.status(503).json({ error: "Money isn't switched on yet." });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money move failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/money/splits/:id/undo", requireKioskPairing, async (req, res) => {
  const tooLate = "Too late to undo. A parent can move it in the app.";
  try {
    const scope = getKioskScope(res);
    const splitId = kidId(req.params.id);
    if (!splitId) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeScreenSplit(scope.householdId, scope.screen?.id ?? null, splitId)) {
      res.status(409).json({ error: tooLate });
      return;
    }
    const result = await undoScreenSplit(db, { householdId: scope.householdId, splitId, createdBy: "wall-screen" });
    if (result.kind !== "ok") {
      res.status(409).json({ error: tooLate });
      return;
    }
    await recordActivity({
      householdId: scope.householdId, kind: "money.undone", actor: { memberId: result.memberId, label: null },
      count: result.total, target: result.fromSpend || result.fromInvest ? "move" : null, detail: "at the wall screen",
    });
    res.json({ ok: true, total: result.total });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.status(503).json({ error: "Money isn't switched on yet." });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money undo failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** A wall move refused by the parent's limit, as the move from Spend answers it. */
function sendWallRefusal(res: Response, refusal: WallRefusal) {
  switch (refusal.kind) {
    case "over_cap": res.status(409).json({ error: "That's more than today's limit, ask a parent." }); return;
    case "needs_pin": res.status(403).json({ error: "A parent's PIN is needed for that much.", needsPin: true }); return;
    case "pin_not_set": res.status(404).json({ error: "That's more than kids can move here. Ask a parent." }); return;
    case "pin_locked": res.status(429).json({ error: "Too many wrong PINs. Try again in 15 minutes." }); return;
    case "pin_wrong": res.status(401).json({ error: "That PIN isn't right.", needsPin: true }); return;
  }
}

router.post("/kiosk/money/:memberId/invest-to-give", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = kidId(req.params.memberId);
    const cents = parseCents(req.body?.cents);
    if (!memberId || !cents) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeVoiceSlot(SCREEN_REQUEST_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a minute." });
      return;
    }
    const result = await investToGiveAtWall(db, { householdId: scope.householdId, memberId, cents, pin: req.body?.pin });
    switch (result.kind) {
      case "missing":
        res.status(404).json({ error: "Who's this? Pick your name again." });
        return;
      case "notReady":
        res.status(503).json({ error: "Moving Invest money to Give isn't switched on yet." });
        return;
      case "invalid":
        res.status(409).json({ error: result.error });
        return;
      case "notEnough":
        res.status(409).json({ error: `Only $${(result.movable / 100).toFixed(2)} of Invest is open to move.` });
        return;
      case "ok":
        break;
      default:
        sendWallRefusal(res, result);
        return;
    }
    await recordActivity({ householdId: scope.householdId, kind: "money.invest_given", actor: { memberId, label: null }, count: result.cents });
    if (result.splitId !== null) rememberScreenSplit(scope.householdId, scope.screen?.id ?? null, result.splitId);
    if (result.matchPending) settleMatchSoon(scope.householdId);
    res.status(201).json({
      ok: true, give: result.cents, match: result.match,
      splitId: result.splitId === null ? null : String(result.splitId),
      undoMs: result.splitId === null ? 0 : SPLIT_UNDO_MS,
      matchInMs: result.matchPending ? SCREEN_MATCH_DELAY_MS + 3_000 : 0,
    });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.status(503).json({ error: "Money isn't switched on yet." });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money invest-to-give failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/money/:memberId/ask", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = kidId(req.params.memberId);
    const cents = parseCents(req.body?.amountCents);
    if (!memberId || !cents) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeVoiceSlot(SCREEN_REQUEST_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a minute." });
      return;
    }
    const result = await askToSpend(db, { householdId: scope.householdId, memberId, amountCents: cents, source: "screen" });
    switch (result.kind) {
      case "missing":
        res.status(404).json({ error: "Who's this? Pick your name again." });
        return;
      case "notEnough":
        res.status(409).json({ error: `Only $${(result.askable / 100).toFixed(2)} is unlocked to ask for.` });
        return;
      case "tooManyPending":
        res.status(409).json({ error: "You already asked. Wait for a parent to say yes or no." });
        return;
      case "dailyLimit":
        res.status(429).json({ error: "That's enough asking for today. Try again tomorrow." });
        return;
    }
    await recordActivity({ householdId: scope.householdId, kind: "money.ask", actor: { memberId, label: null }, count: result.amountCents });
    res.status(201).json({ ok: true, amountCents: result.amountCents });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.status(503).json({ error: "Money isn't switched on yet." });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money ask failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
