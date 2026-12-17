import { Router } from "express";
import { db } from "@workspace/db";
import { recordActivity } from "../lib/householdActivity";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { SCREEN_REQUEST_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";
import { askToSpend, bucketSettings, bucketsMissing, kidsBuckets, splitMoney } from "../lib/walletBuckets";
import { parseCents, splitTarget } from "../lib/walletBucketMath";

// The wall screen's Kids → Money (lib/walletBuckets.ts). It may only:
// - show each kid's To split, Spend, Invest and Give,
// - split a kid's own To split money among their buckets, and
// - ask (never move) to move unlocked Invest money to Spend; a parent
//   approves in the app.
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
    const [kids, settings] = await Promise.all([kidsBuckets(db, scope.householdId), bucketSettings(db, scope.householdId)]);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      available: true,
      matchPct: settings.giveMatchPct,
      ratePct: settings.investRatePct,
      lockDays: settings.investLockDays,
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
        },
        askedCents: kid.askedCents,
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
    res.status(201).json({ ok: true, ...result.split, match: result.match });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.status(503).json({ error: "Money isn't switched on yet." });
      return;
    }
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk money split failed");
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
