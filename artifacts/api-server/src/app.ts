import path from "node:path";
import fs from "node:fs";
import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { loadSignedInUser } from "./lib/userSessions";
import { agentKeyAuth } from "./lib/agentAuth";
import { installAgentActivity } from "./lib/agentActivity";
import router from "./routes";
import { logger } from "./lib/logger";
import { serializeRequestForLog } from "./lib/requestLogging";
import { CLIENT_ERROR_BODY_LIMIT } from "./lib/kioskClientErrors";
import { serveWatchPage, setWatchHeaders } from "./lib/watchPage";

const app: Express = express();

// Invite tokens are bearer credentials. Browsers must not forward an invite
// fragment or any other HomeHub URL as a referrer to another origin.
app.use((_req, res, next) => {
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(
  pinoHttp({
    logger,
    serializers: {
        req: serializeRequestForLog,
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Same-origin browser requests (the normal case now that this server also
// serves the built frontend) carry no Origin header at all and are never
// subject to CORS regardless of this config. This allowlist only matters
// for the handful of legitimate cross-origin cases: local dev (Vite on a
// different port than the API), and any other real deployment of this app.
const DEFAULT_ALLOWED_ORIGINS = [
  "https://homehub-production-5db0.up.railway.app",
];
const EXTRA_ALLOWED_ORIGINS = (process.env.EXTRA_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const ALLOWED_ORIGINS = new Set([...DEFAULT_ALLOWED_ORIGINS, ...EXTRA_ALLOWED_ORIGINS]);

app.use(cors({
  credentials: true,
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (process.env.NODE_ENV !== "production") return callback(null, true);
    // No CORS headers for a disallowed origin — no error, no distinct status
    // code. The server still responds normally; it's the browser, seeing no
    // Access-Control-Allow-Origin, that refuses to hand the response to that
    // origin's JS. (Throwing here instead falls through to Express's default
    // error handler and returns a bare, confusing 500.)
    callback(null, ALLOWED_ORIGINS.has(origin));
  },
}));
// The wall screen's crash reports get a tiny limit of their own. Parsed
// here first, so the 15 MB parser below leaves them alone.
app.use("/api/kiosk/client-error", express.json({ limit: CLIENT_ERROR_BODY_LIMIT }));
// The tablet's battery report is three numbers: 1 KB is plenty.
app.use("/api/kiosk/tablet-battery", express.json({ limit: "1kb" }));
// What played in a show is names and numbers (routes/kioskShows.ts); a shared show is opened with one token.
app.use("/api/kiosk/shows", express.json({ limit: "32kb" }));
app.use("/api/shared-show", express.json({ limit: "1kb" }));
// A member's photo is one 256 px crop (at most 200 KB, base64 in JSON), so it
// never gets the 15 MB below (routes/memberAvatars.ts checks it again).
const AVATAR_UPLOAD = /^\/api\/family-members\/[^/]+\/avatar\/?$/i;
app.put(AVATAR_UPLOAD, express.json({ limit: "300kb" }));
// A home check photo is one picture shrunk in the browser (at most 4 MB, plus
// a small copy, base64 in JSON): 7 MB, not the 15 MB below.
const HOME_CHECK_PHOTO = /^\/api\/home-checks\/[^/]+\/photos\/?$/i;
app.post(HOME_CHECK_PHOTO, express.json({ limit: "7mb" }));
// A walk-through still is one small picture (at most 512 KB, base64 in JSON).
const HOME_CHECK_STILL = /^\/api\/home-check-plans\/[^/]+\/frames\/?$/i;
app.post(HOME_CHECK_STILL, express.json({ limit: "1mb" }));
// Too big for that limit: a bare 413, matched the same way as the parser
// (any case, trailing slash), so nothing reaches Express's default handler.
app.use(["/api/kiosk/client-error", "/api/kiosk/tablet-battery", "/api/kiosk/shows", "/api/shared-show", AVATAR_UPLOAD, HOME_CHECK_PHOTO, HOME_CHECK_STILL], (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if ((err as { type?: string } | null)?.type === "entity.too.large") {
    res.status(413).end();
    return;
  }
  next(err);
});
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));
// A body that isn't valid JSON: answer 400 without logging anything. The
// parser's message quotes the start of the body, which can be a password.
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if ((err as { type?: string } | null)?.type === "entity.parse.failed") {
    res.status(400).json({ error: "That request wasn't valid JSON." });
    return;
  }
  next(err);
});

// Works out who is signed in (HomeHub's own session cookie) for every route.
app.use(loadSignedInUser);
// The owner's assistant: "Authorization: Bearer <key>" acts as his account,
// minus a deny list (lib/agentAuth.ts). Without a Bearer header nothing changes.
installAgentActivity();
app.use("/api", agentKeyAuth);

app.use("/api", router);

// In production this same server also serves the frontend's already-built
// files directly, so the app and its API share one URL.
if (process.env.NODE_ENV === "production") {
  const staticDir = path.resolve(import.meta.dirname, "../../home-hub-web/dist/public");
  if (fs.existsSync(staticDir)) {
    serveWatchPage(app, staticDir);
    app.use(express.static(staticDir, {
      setHeaders(res, filePath) {
        // Vite's hashed bundles never change under the same name: keep them a year,
        // so a restarted wall screen doesn't download or re-check them.
        if (filePath.endsWith(`${path.sep}index.html`)) {
          // "/" itself is served from here: re-checked every time, like the fallback below.
          res.setHeader("Cache-Control", "no-cache");
        } else if (filePath.endsWith(`${path.sep}watch.html`)) {
          setWatchHeaders(res);
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else if (filePath.includes(`${path.sep}kiosk-wake${path.sep}`)) {
          // The ~9 MB wake-name model: a day, then a cheap re-check.
          res.setHeader("Cache-Control", "public, max-age=86400");
        }
      },
    }));
    app.get(/^\/(?!api\/).*/, (req, res) => {
      // A missing script, style or other asset is a 404, never index.html:
      // an old tab asking for the last build's chunk must fail cleanly so the
      // page can reload once (home-hub-web lib/lazyPage.ts).
      if (req.path.startsWith("/assets/") || /\.(?:m?js|css|map|json|wasm|png|jpe?g|svg|webp|ico|woff2?|onnx|txt)$/i.test(req.path)) {
        res.status(404).end();
        return;
      }
      // Always re-checked, so a reload after a deploy gets the new build's chunk names.
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(staticDir, "index.html"));
    });
  } else {
    logger.warn({ staticDir }, "Built frontend not found; skipping static file serving");
  }
}

export default app;
