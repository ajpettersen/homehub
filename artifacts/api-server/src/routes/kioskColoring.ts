import { Router } from "express";
import { openai } from "@workspace/integrations-openai-ai-server";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { moderateScreenText } from "../lib/kidScreenRequests";
import {
  COLORING_IMAGE_MODEL, COLORING_IMAGE_QUALITY, COLORING_IMAGE_SIZE, COLORING_IMAGE_TIMEOUT_MS,
  getColoringPage, getColoringSettings, isColoringPageId, makeColoringPage, pruneColoringPages,
  recentColoringPages, saveColoringPage, type ColoringDrawer, type ImageModerator,
} from "../lib/coloringPages";

// Coloring pages at the wall screen (lib/coloringPages.ts). Three routes, all
// behind the pairing cookie: make a page (paid, rate-limited, off unless a
// parent turned it on), fetch one of this household's pages as a PNG, and
// list the ones still kept for printing again. The subject is never logged.

const router = Router();

const MODERATION_MODEL = "omni-moderation-latest";

/** The paid call: one image, never retried, with a short timeout. */
const drawWithOpenAi: ColoringDrawer = async prompt => {
  const response = await openai.images.generate({
    model: COLORING_IMAGE_MODEL,
    prompt,
    n: 1,
    size: COLORING_IMAGE_SIZE,
    quality: COLORING_IMAGE_QUALITY,
    background: "opaque",
    output_format: "png",
  }, { timeout: COLORING_IMAGE_TIMEOUT_MS, maxRetries: 0 });
  const base64 = response.data?.[0]?.b64_json;
  if (!base64) throw new Error("No image returned");
  return Buffer.from(base64, "base64");
};

/** The finished picture through OpenAI moderation (free). Throws when it can't answer. */
const moderatePicture: ImageModerator = async png => {
  const response = await openai.moderations.create({
    model: MODERATION_MODEL,
    input: [{ type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } }],
  }, { timeout: 10_000, maxRetries: 0 });
  const results = response.results ?? [];
  if (results.length === 0) throw new Error("Moderation returned no results");
  return results.some(result => result?.flagged !== false);
};

// Pages older than a day go even if nobody makes another one.
const prune = setInterval(() => {
  pruneColoringPages().catch(() => undefined);
}, 60 * 60 * 1000);
prune.unref();

/** POST /api/kiosk/coloring {subject} → {id}: draws a page for this household. */
router.post("/kiosk/coloring", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const started = Date.now();
  try {
    const scope = getKioskScope(res);
    const body = req.body as { subject?: unknown; timezone?: unknown } | undefined;
    // The daily limit counts the screen's own day (UTC if it didn't say).
    const timeZone = resolveMaintenanceTimeZone(body?.timezone) ?? "UTC";
    const result = await makeColoringPage(scope.householdId, body?.subject, {
      day: dateInMaintenanceTimeZone(timeZone),
      settings: getColoringSettings,
      moderateText: moderateScreenText,
      moderateImage: moderatePicture,
      draw: drawWithOpenAi,
      save: saveColoringPage,
    });
    // Numbers and outcome only: never the subject.
    req.log.info({ ok: result.ok, code: result.ok ? "made" : result.code, ms: Date.now() - started }, "Wall screen coloring page");
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ id: result.id });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Couldn't make a wall screen coloring page");
    res.status(500).json({ error: "The drawing didn't work. Try again in a little while." });
  }
});

/** GET /api/kiosk/coloring → {pages: [id…]}: this household's pages still kept, newest first. */
router.get("/kiosk/coloring", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const scope = getKioskScope(res);
    const settings = await getColoringSettings(scope.householdId);
    res.json({ enabled: settings.enabled, pages: settings.enabled ? await recentColoringPages(scope.householdId) : [] });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Couldn't list wall screen coloring pages");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/kiosk/coloring/:id.png: one of this household's pages, while it's kept. */
router.get("/kiosk/coloring/:id.png", requireKioskPairing, async (req, res) => {
  const id = (req.params as Record<string, string>).id;
  try {
    const scope = getKioskScope(res);
    // Turned off: the pages still kept aren't shown either.
    const enabled = isColoringPageId(id) && (await getColoringSettings(scope.householdId)).enabled;
    const png = enabled ? await getColoringPage(scope.householdId, id) : null;
    if (!png) {
      res.set("Cache-Control", "no-store");
      res.status(404).json({ error: "That page is gone. Make a new one." });
      return;
    }
    res.set("Content-Type", "image/png");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Disposition", "inline; filename=\"coloring-page.png\"");
    // Per screen (it needs the pairing cookie); a page never changes.
    res.set("Cache-Control", "private, max-age=86400, immutable");
    res.end(png);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Couldn't load a wall screen coloring page");
    res.set("Cache-Control", "no-store");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
