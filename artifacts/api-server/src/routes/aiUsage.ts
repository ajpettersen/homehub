// Settings → Advanced → AI usage and cost: what the paid AI calls have cost
// lately and the lines the owner is alerted at (lib/aiUsage.ts). Read-only.
// Household admins who are parents only, and only in the owner's household
// (the one the alert goes to): the server's bill is nobody else's business.
// Numbers, model names and fixed feature names; nothing anyone asked.
import { Router } from "express";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { aiUsageOwnerHousehold, aiUsageReport } from "../lib/aiUsage";
import { featureName } from "../lib/aiUsageRules";

const router = Router();

router.get("/ai-usage", async (req, res): Promise<void> => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  if (!scope.isAdmin) {
    res.status(403).json({ error: "A household admin is required" });
    return;
  }
  try {
    if (await aiUsageOwnerHousehold() !== scope.householdId) {
      res.status(403).json({ error: "Only the household that runs this HomeHub can see this" });
      return;
    }
    const report = await aiUsageReport();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ...report,
      features: report.features.map(row => ({ ...row, name: featureName(row.feature) })),
    });
  } catch (err) {
    req.log.error({ errorName: (err as Error)?.name }, "Couldn't read AI usage");
    res.status(500).json({ error: "Couldn't load AI usage. Try again." });
  }
});

export default router;
