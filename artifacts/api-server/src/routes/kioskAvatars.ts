import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { avatarHeaders, listAvatars, loadAvatar, memberIdParam } from "../lib/memberAvatars";

// Family members' photos on the kitchen wall screen, in place of their
// letters (lib/memberAvatars.ts). Showing only: the household's own members'
// crops, by member id. Nothing here changes a photo, and nothing is logged
// but an error's name.
const router = Router();

/** GET /api/kiosk/avatars — member ids with a photo, and each photo's version. */
router.get("/kiosk/avatars", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    res.setHeader("Cache-Control", "private, no-cache");
    res.json({ avatars: await listAvatars(scope.householdId) });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to list wall screen member photos");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/kiosk/avatars/:memberId?v=<version> — one member's photo, cached on the screen under its version. */
router.get("/kiosk/avatars/:memberId", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = memberIdParam(req.params.memberId);
    const avatar = memberId ? await loadAvatar(scope.householdId, memberId) : null;
    if (!avatar) {
      res.status(404).end();
      return;
    }
    res.set(avatarHeaders(req.query.v === avatar.version));
    res.type(avatar.mimeType).send(avatar.bytes);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load a wall screen member photo");
    res.status(500).end();
  }
});

export default router;
