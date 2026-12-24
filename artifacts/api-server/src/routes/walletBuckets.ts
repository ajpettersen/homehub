import { Router, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, familyMembersTable } from "@workspace/db";
import { recordForAccount } from "../lib/householdActivity";
import { centsPerPoint } from "../lib/chorePoints";
import {
  getApprovedHouseholdScope,
  requireApprovedLinkedAdult,
} from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  bucketSettings,
  bucketsMissing,
  dailyReady,
  decideInvestAsk,
  donateFromGive,
  kidHistory,
  kidsBuckets,
  moveFromSpend,
  moveInvestToGive,
  moveInvestToSpend,
  moveReady,
  pendingAsks,
  saveBucketSettings,
  saveWallMoveRule,
  settingsJson,
  splitMoney,
  checkWallMoveRule,
  taxReady,
  wallMoveRule,
  type WallMoveRule,
} from "../lib/walletBuckets";
import { householdZones } from "../lib/parentAlerts";
import { getExitPinHash } from "../lib/kioskExitPin";
import { resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { checkSettings, parseCents, splitTarget } from "../lib/walletBucketMath";
import { convertStarsSoon } from "../lib/walletBucketJob";

// Kids → Wallet: Spend, Invest and Give (lib/walletBuckets.ts). Family
// accounts can look (a kid's own sign-in sees only their own); a kid can
// split their own To split money; everything else is a parent's. Before
// migration 0131 the read says { available: false } and writes answer 503.
// Taxes (migration 0146): a move of Invest money to Spend pays the
// household's tax on its growth (an ask shows an estimate; approving works
// it out from the lots then); opened Invest money can go to Give tax-free;
// each kid's yearly tax so far shows with how it's worked out.
// Never log amounts, names or what a donation said.
const router = Router();

const NOT_YET = "Spend, Invest and Give aren't switched on yet.";

function parseId(value: unknown) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function failed(res: Response, req: { log: { error: (data: object, message: string) => void } }, err: unknown, what: string) {
  if (bucketsMissing(err)) {
    res.status(503).json({ error: NOT_YET });
    return;
  }
  req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: string })?.code } }, what);
  res.status(500).json({ error: "Internal server error" });
}

/** The signed-in account's own family member and their role (null when unlinked). */
async function linkedRole(scope: PropertyAuthorizationScope): Promise<"parent" | "child" | null> {
  if (scope.linkedFamilyMemberId === null) return null;
  const [member] = await db.select({ role: familyMembersTable.role }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, scope.linkedFamilyMemberId),
    eq(familyMembersTable.householdId, scope.householdId),
  )).limit(1);
  return member?.role === "parent" ? "parent" : member?.role === "child" ? "child" : null;
}

/** An approved account linked to a parent (or the owner's key, which acts as him). */
async function requireParent(res: Response): Promise<PropertyAuthorizationScope | null> {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return null;
  if ((await linkedRole(scope)) !== "parent") {
    res.status(403).json({ error: "Only a parent can do that." });
    return null;
  }
  return scope;
}

router.get("/wallet-buckets", async (req, res) => {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.json({ available: false, kids: [], asks: [] });
    return;
  }
  try {
    const role = await linkedRole(scope);
    // The page's own clock, for folding interest into weeks (UTC when missing or odd).
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone) ?? "UTC";
    // The yearly tax goes by the household's clock (the same one that bills it), not the page's.
    const householdZone = (await householdZones([scope.householdId])).get(scope.householdId) ?? "UTC";
    const [kids, settings, cents, asks, canMove, moveRule, daily, taxes] = await Promise.all([
      kidsBuckets(db, scope.householdId, new Date(), householdZone),
      bucketSettings(db, scope.householdId),
      centsPerPoint(db, scope.householdId),
      pendingAsks(db, scope.householdId),
      moveReady(db),
      wallMoveRule(db, scope.householdId),
      dailyReady(db),
      taxReady(db),
    ]);
    const hasExitPin = role === "parent" ? !!(await getExitPinHash(scope.householdId)) : false;
    // A kid's own sign-in sees their own wallet only, as Kids → Wallet always has.
    const visible = role === "child" ? kids.filter(kid => kid.memberId === scope.linkedFamilyMemberId) : kids;
    const ids = new Set(visible.map(kid => kid.memberId));
    const histories = await Promise.all(visible.map(kid => kidHistory(db, scope.householdId, kid.memberId, 12, timeZone)));
    res.json({
      available: true,
      canManage: role === "parent",
      // "Move from Spend" (migration 0132): hidden until it's applied.
      canMoveFromSpend: canMove,
      // The wall screen's limit on those moves (a parent's choice; "none" by default).
      wallMoves: wallMovesJson(moveRule, hasExitPin),
      settings: settingsJson(settings),
      // Daily interest (migration 0137): until it's applied the rate can't be saved and none is paid.
      dailyInterest: daily,
      // Taxes and moving Invest money to Give (migration 0146): until it's applied, no tax and no Give move.
      taxes: taxes && canMove,
      centsPerPoint: cents,
      kids: visible.map((kid, index) => ({ ...kid, memberId: String(kid.memberId), history: histories[index] })),
      asks: asks.filter(ask => ids.has(ask.memberId)).map(ask => ({
        id: String(ask.id), memberId: String(ask.memberId), memberName: ask.memberName,
        amountCents: ask.amountCents, source: ask.source, createdAt: ask.createdAt.toISOString(),
        // What approving it now would take as tax on growth (worked out again when it's approved).
        taxCents: ask.taxCents, growthCents: ask.growthCents,
      })),
    });
  } catch (err) {
    if (bucketsMissing(err)) {
      res.json({ available: false, kids: [], asks: [] });
      return;
    }
    failed(res, req, err, "Failed to load wallet buckets");
  }
});

// Moving Spend money into Invest and/or Give: a parent, for a kid.
router.post("/wallet-buckets/:memberId/move-from-spend", async (req, res) => {
  const scope = await requireParent(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  if (!memberId) {
    res.status(400).json({ error: "Invalid memberId" });
    return;
  }
  try {
    if (!(await moveReady(db))) {
      res.status(503).json({ error: "Moving money out of Spend isn't switched on yet." });
      return;
    }
    const result = await moveFromSpend(db, {
      householdId: scope.householdId, memberId,
      move: { invest: req.body?.invest, give: req.body?.give }, createdBy: scope.clerkId, source: "app",
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Child not found" });
      return;
    }
    if (result.kind !== "ok") {
      // No cap is passed for the app, so over_cap can't happen here.
      res.status(400).json({ error: result.kind === "invalid" ? result.error : "Invalid request" });
      return;
    }
    await recordForAccount(scope, { kind: "money.spend_moved", subjectMemberId: memberId, count: result.total, target: splitTarget(result.move) });
    res.status(201).json({ ok: true, ...result.move, match: result.match });
  } catch (err) {
    failed(res, req, err, "Failed to move money out of Spend");
  }
});

// Splitting To split money. A parent for any kid; a kid's own sign-in for themselves.
router.post("/wallet-buckets/:memberId/split", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  if (!memberId) {
    res.status(400).json({ error: "Invalid memberId" });
    return;
  }
  try {
    const role = await linkedRole(scope);
    if (role !== "parent" && !(role === "child" && scope.linkedFamilyMemberId === memberId)) {
      res.status(403).json({ error: "You can split your own money only." });
      return;
    }
    const result = await splitMoney(db, {
      householdId: scope.householdId, memberId, split: req.body ?? {}, createdBy: scope.clerkId,
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Child not found" });
      return;
    }
    if (result.kind === "invalid") {
      res.status(400).json({ error: result.error });
      return;
    }
    await recordForAccount(scope, { kind: "money.split", subjectMemberId: memberId, count: result.total, target: splitTarget(result.split) });
    res.status(201).json({ ok: true, ...result.split, match: result.match });
  } catch (err) {
    failed(res, req, err, "Failed to split money");
  }
});

// A parent moves unlocked Invest money to Spend.
router.post("/wallet-buckets/:memberId/invest-to-spend", async (req, res) => {
  const scope = await requireParent(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  const cents = parseCents(req.body?.amountCents);
  if (!memberId || !cents) {
    res.status(400).json({ error: "Give an amount in cents" });
    return;
  }
  try {
    const result = await moveInvestToSpend(db, { householdId: scope.householdId, memberId, cents, createdBy: scope.clerkId });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Child not found" });
      return;
    }
    if (result.kind === "notEnough") {
      res.status(409).json({ error: `Only $${(result.unlocked / 100).toFixed(2)} is unlocked right now.` });
      return;
    }
    await recordForAccount(scope, { kind: "money.moved", subjectMemberId: memberId, count: cents, detail: taxDetail(result.tax) });
    res.status(201).json({ ok: true, amountCents: cents, taxCents: result.tax, growthCents: result.growth, landedCents: cents - result.tax });
  } catch (err) {
    failed(res, req, err, "Failed to move Invest money");
  }
});

/** "tax on growth $0.10" for a move's Activity line; nothing without a tax. */
function taxDetail(cents: number): string | null {
  return cents > 0 ? `tax on growth $${(cents / 100).toFixed(2)}` : null;
}

// A parent moves opened Invest money into Give: tax-free, matched at once (migration 0146).
router.post("/wallet-buckets/:memberId/invest-to-give", async (req, res) => {
  const scope = await requireParent(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  const cents = parseCents(req.body?.amountCents);
  if (!memberId || !cents) {
    res.status(400).json({ error: "Give an amount in cents" });
    return;
  }
  try {
    const result = await moveInvestToGive(db, { householdId: scope.householdId, memberId, cents, createdBy: scope.clerkId, source: "app" });
    switch (result.kind) {
      case "missing":
        res.status(404).json({ error: "Child not found" });
        return;
      case "notReady":
        res.status(503).json({ error: "Moving Invest money to Give isn't switched on yet." });
        return;
      case "notEnough":
        res.status(409).json({ error: `Only $${(result.movable / 100).toFixed(2)} of Invest is open and not asked for.` });
        return;
      case "ok":
        break;
      default:
        // No wall limit is passed for the app, so a refusal can't happen here.
        res.status(400).json({ error: result.kind === "invalid" ? result.error : "Invalid request" });
        return;
    }
    await recordForAccount(scope, { kind: "money.invest_given", subjectMemberId: memberId, count: cents });
    res.status(201).json({ ok: true, amountCents: cents, match: result.match });
  } catch (err) {
    failed(res, req, err, "Failed to move Invest money to Give");
  }
});

// A parent records a donation out of Give: the only way money leaves Give.
router.post("/wallet-buckets/:memberId/donate", async (req, res) => {
  const scope = await requireParent(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  const cents = parseCents(req.body?.amountCents);
  if (!memberId || !cents) {
    res.status(400).json({ error: "Give an amount in cents" });
    return;
  }
  try {
    const result = await donateFromGive(db, { householdId: scope.householdId, memberId, cents, to: req.body?.to, createdBy: scope.clerkId });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Child not found" });
      return;
    }
    if (result.kind === "invalid") {
      res.status(400).json({ error: result.error });
      return;
    }
    if (result.kind === "notEnough") {
      res.status(409).json({ error: `Give has $${(result.give / 100).toFixed(2)}.` });
      return;
    }
    await recordForAccount(scope, { kind: "money.donated", subjectMemberId: memberId, count: cents, target: result.to });
    res.status(201).json({ ok: true, amountCents: cents });
  } catch (err) {
    failed(res, req, err, "Failed to record a donation");
  }
});

router.put("/wallet-buckets/settings", async (req, res) => {
  const scope = await requireParent(res);
  if (!scope) return;
  try {
    const current = await bucketSettings(db, scope.householdId);
    const checked = checkSettings(req.body ?? {}, current);
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    // The daily rate needs migration 0137 and the taxes 0146; the other settings save without them.
    if (checked.settings.investDailyBp !== current.investDailyBp && !(await dailyReady(db))) {
      res.status(503).json({ error: "Daily interest isn't switched on yet." });
      return;
    }
    if ((checked.settings.investTaxPct !== current.investTaxPct || checked.settings.incomeTaxPct !== current.incomeTaxPct)
      && !(await taxReady(db))) {
      res.status(503).json({ error: "Taxes aren't switched on yet." });
      return;
    }
    await saveBucketSettings(db, scope.householdId, checked.settings, scope.clerkId);
    // A new stars level takes effect now, not at the next job run.
    if (checked.settings.starsEvery) convertStarsSoon(scope.householdId);
    res.json(settingsJson(checked.settings));
  } catch (err) {
    failed(res, req, err, "Failed to save wallet bucket settings");
  }
});

// The wall screen's limit on moves out of Spend (migration 0132; the app is
// never limited). "pin" needs the wall screen's exit PIN to exist.
router.put("/wallet-buckets/wall-moves", async (req, res) => {
  const scope = await requireParent(res);
  if (!scope) return;
  try {
    if (!(await moveReady(db))) {
      res.status(503).json({ error: "Moving money isn't switched on yet." });
      return;
    }
    const checked = checkWallMoveRule(req.body ?? {});
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    if (checked.value.rule === "pin" && !(await getExitPinHash(scope.householdId))) {
      res.status(409).json({ error: "Set the wall screen's exit PIN first, in Settings → Wall screen." });
      return;
    }
    await saveWallMoveRule(db, scope.householdId, checked.value, scope.clerkId);
    res.json(wallMovesJson(checked.value, true));
  } catch (err) {
    failed(res, req, err, "Failed to save the wall screen's move limit");
  }
});

function wallMovesJson(rule: WallMoveRule, hasExitPin: boolean) {
  return { rule: rule.rule, limitCents: rule.rule === "none" ? null : rule.limitCents, hasExitPin };
}

async function decide(req: Parameters<Parameters<typeof router.post>[1]>[0], res: Response, approve: boolean) {
  const scope = await requireParent(res);
  if (!scope) return;
  const requestId = parseId(req.params.id);
  if (!requestId) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    const result = await decideInvestAsk(db, { householdId: scope.householdId, requestId, approve, decidedBy: scope.clerkId });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.kind === "notPending") {
      res.status(409).json({ error: `That ask was already ${result.status}.` });
      return;
    }
    if (result.kind === "notEnough") {
      res.status(409).json({ error: `Only $${(result.unlocked / 100).toFixed(2)} is unlocked right now.` });
      return;
    }
    if (approve) {
      await recordForAccount(scope, { kind: "money.moved", subjectMemberId: result.memberId, count: result.amountCents, detail: taxDetail(result.tax) });
    }
    // The tax actually taken, worked out from the lots now (the ask showed an estimate).
    res.json({ ok: true, status: result.status, taxCents: result.tax, growthCents: result.growth, landedCents: result.amountCents - result.tax });
  } catch (err) {
    failed(res, req, err, "Failed to decide an Invest ask");
  }
}

router.post("/invest-requests/:id/approve", (req, res) => decide(req, res, true));
router.post("/invest-requests/:id/decline", (req, res) => decide(req, res, false));

export default router;
