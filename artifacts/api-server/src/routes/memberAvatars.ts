import { Router, type Response } from "express";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  AvatarsNeedMigration, avatarHeaders, deleteAvatar, listAvatars, loadAvatar, memberIdParam, memberInHousehold,
  parseAvatarUpload, saveAvatar, takeAvatarChange,
} from "../lib/memberAvatars";

// Family members' photo avatars (People → Your family, lib/memberAvatars.ts).
// Family accounts see them; only parents (an approved account linked to a
// parent record, or the owner's API key) set or remove one. Cleaner accounts
// get nothing: these are the kids' faces. Never log an image.
const router = Router();

/** Family accounts only (cleaners get 403). */
function requireFamily(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.status(403).json({ error: "Household access required" });
    return null;
  }
  return scope;
}

const errorFields = (err: unknown) => ({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } });

/** GET /api/family-members/avatars — who has a photo, and its version (no images). */
router.get("/family-members/avatars", async (req, res) => {
  try {
    const scope = requireFamily(res);
    if (!scope) return;
    res.setHeader("Cache-Control", "private, no-cache");
    res.json({ avatars: await listAvatars(scope.householdId) });
  } catch (err) {
    req.log.error(errorFields(err), "Failed to list member photos");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/family-members/:id/avatar?v=<version> — the photo itself. */
router.get("/family-members/:id/avatar", async (req, res) => {
  try {
    const scope = requireFamily(res);
    if (!scope) return;
    const memberId = memberIdParam(req.params.id);
    const avatar = memberId ? await loadAvatar(scope.householdId, memberId) : null;
    if (!avatar) {
      res.status(404).end();
      return;
    }
    res.set(avatarHeaders(req.query.v === avatar.version));
    res.type(avatar.mimeType).send(avatar.bytes);
  } catch (err) {
    req.log.error(errorFields(err), "Failed to load a member photo");
    res.status(500).end();
  }
});

/** PUT /api/family-members/:id/avatar {image: data URL} — set a photo (parents). Only a small square crop. */
router.put("/family-members/:id/avatar", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const memberId = memberIdParam(req.params.id);
    if (!memberId || !(await memberInHousehold(scope.householdId, memberId))) {
      res.status(404).json({ error: "That person isn't in your family." });
      return;
    }
    const upload = parseAvatarUpload(req.body?.image);
    if (!upload.ok) {
      res.status(upload.status).json({ error: upload.error });
      return;
    }
    if (!takeAvatarChange(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of photo changes. Try again in a while." });
      return;
    }
    const version = await saveAvatar(scope.householdId, memberId, upload.mimeType, upload.bytes);
    res.json({ memberId, version });
  } catch (err) {
    if (err instanceof AvatarsNeedMigration) {
      res.status(503).json({ error: "Photos aren't switched on yet. Letters still show." });
      return;
    }
    req.log.error(errorFields(err), "Failed to save a member photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/family-members/:id/avatar — back to the letter (parents). */
router.delete("/family-members/:id/avatar", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const memberId = memberIdParam(req.params.id);
    if (!memberId || !(await memberInHousehold(scope.householdId, memberId))) {
      res.status(404).json({ error: "That person isn't in your family." });
      return;
    }
    if (!takeAvatarChange(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of photo changes. Try again in a while." });
      return;
    }
    await deleteAvatar(scope.householdId, memberId);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof AvatarsNeedMigration) {
      res.status(503).json({ error: "Photos aren't switched on yet. Letters still show." });
      return;
    }
    req.log.error(errorFields(err), "Failed to remove a member photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
