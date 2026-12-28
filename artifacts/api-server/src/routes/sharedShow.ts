import { Router, type Request, type Response } from "express";
import { SavedShowsNeedMigration, loadSharedShow, loadSharedShowSound } from "../lib/savedShows";
import { createLimit, shareTokenHash } from "../lib/savedShowRules";

// One shared show, for whoever has its link (/watch#<token>, lib/watchPage.ts):
// no sign-in, so nothing here but that show. The token comes in the body,
// never the address, so it's in no log. A wrong, ended, turned-off or
// malformed link, and saving not switched on, all get the same answer.
//
// The limits are by link and for the whole server, never by visitor address
// (see CLAUDE.md on why addresses can't be trusted here).
const router = Router();

const everyone = createLimit(300, 60_000);
const oneLink = createLimit(30, 60_000);

function notHere(res: Response): void {
  res.status(404).json({ error: "This link doesn't work any more." });
}

async function answer(req: Request, res: Response, send: (hash: string) => Promise<boolean>): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (!everyone()) {
    res.status(429).json({ error: "Too many people are watching. Try again in a minute." });
    return;
  }
  const hash = shareTokenHash((req.body as { token?: unknown } | undefined)?.token);
  try {
    if (!hash) return notHere(res);
    if (!oneLink(hash)) {
      res.status(429).json({ error: "Too many people are watching. Try again in a minute." });
      return;
    }
    if (!(await send(hash))) notHere(res);
  } catch (err) {
    if (err instanceof SavedShowsNeedMigration) return notHere(res);
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to open a shared show");
    res.status(500).json({ error: "Internal server error" });
  }
}

/** POST /api/shared-show {token} — the show's words and timing. */
router.post("/shared-show", (req, res) => answer(req, res, async hash => {
  const show = await loadSharedShow(hash);
  if (show) res.json(show);
  return show !== null;
}));

/** POST /api/shared-show/sound {token} — its sound. */
router.post("/shared-show/sound", (req, res) => answer(req, res, async hash => {
  const sound = await loadSharedShowSound(hash);
  if (sound) res.type("application/octet-stream").send(sound);
  return sound !== null;
}));

export default router;
