import { Router, type Request, type Response } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { RadarBusyError, kioskRadar, mapSquare, radarSquare } from "../lib/kioskRadar";

// The wall screen's rain radar (lib/kioskRadar.ts). READ-ONLY, GET only.
// Squares are fetched by the server and passed through, so the tablet never
// contacts RainViewer or OpenStreetMap, and only the household's own grid can
// be asked for. No latitude or longitude is ever sent to the screen.

const router = Router();

const INT = /^\d{1,10}$/;
const AREA = /^[A-Za-z0-9_-]{12}$/;

async function location(res: Response) {
  const { location } = await getKioskFeedConfig(getKioskScope(res).householdId);
  return location;
}

function sendSquare(res: Response, square: { body: Uint8Array; maxAgeSeconds: number } | null): void {
  if (!square) {
    res.setHeader("Cache-Control", "no-store");
    res.status(404).end();
    return;
  }
  res.setHeader("Content-Type", "image/png");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Per screen (it needs the pairing cookie); the address changes with the place and frame.
  res.setHeader("Cache-Control", `private, max-age=${square.maxAgeSeconds}, immutable`);
  res.end(Buffer.from(square.body));
}

function failed(req: Request, res: Response, err: unknown, what: string): void {
  res.setHeader("Cache-Control", "no-store");
  if (err instanceof RadarBusyError) {
    res.setHeader("Retry-After", "20");
    res.status(503).json({ error: "busy" });
    return;
  }
  req.log.warn({ reason: (err as Error)?.message?.slice(0, 40) ?? "unknown" }, what);
  res.status(502).json({ error: "unavailable" });
}

router.get("/kiosk/radar", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const place = await location(res);
    if (!place) {
      res.json({ available: false });
      return;
    }
    res.json(await kioskRadar(place.latitude, place.longitude));
  } catch (err) {
    failed(req, res, err, "Couldn't load the radar frames");
  }
});

router.get("/kiosk/radar/:area/rain/:time/:col/:row.png", requireKioskPairing, async (req, res) => {
  const { area, time, col, row } = req.params as Record<string, string>;
  if (!AREA.test(area) || !INT.test(time) || !INT.test(col) || !INT.test(row)) {
    sendSquare(res, null);
    return;
  }
  try {
    const place = await location(res);
    sendSquare(res, place ? await radarSquare(place.latitude, place.longitude, area, Number(time), Number(col), Number(row)) : null);
  } catch (err) {
    failed(req, res, err, "Couldn't load a radar square");
  }
});

router.get("/kiosk/radar/:area/map/:col/:row.png", requireKioskPairing, async (req, res) => {
  const { area, col, row } = req.params as Record<string, string>;
  if (!AREA.test(area) || !INT.test(col) || !INT.test(row)) {
    sendSquare(res, null);
    return;
  }
  try {
    const place = await location(res);
    sendSquare(res, place ? await mapSquare(place.latitude, place.longitude, area, Number(col), Number(row)) : null);
  } catch (err) {
    failed(req, res, err, "Couldn't load a map square");
  }
});

export default router;
