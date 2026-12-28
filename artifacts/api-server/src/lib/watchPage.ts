import type { Express, Response } from "express";

/**
 * The page a shared show opens on (/watch#<token>; home-hub-web watch.html, a
 * page of its own, not the app). Nothing on it comes from anywhere else, it
 * can't be framed, indexed or kept, and the token after # never reaches the
 * server's log or another site.
 */
export const WATCH_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "connect-src 'self'", "img-src 'self'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join("; "),
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/** The headers above, on this answer. */
export function setWatchHeaders(res: Response): void {
  for (const [name, value] of Object.entries(WATCH_HEADERS)) res.setHeader(name, value);
}

/** Before the static files. An odd spelling of the address (/%77atch.html) reaches those instead, which set the same headers (app.ts). */
export function serveWatchPage(app: Express, staticDir: string): void {
  const send = (res: Response) => {
    setWatchHeaders(res);
    // sendFile would otherwise set its own Cache-Control.
    res.sendFile("watch.html", { root: staticDir, cacheControl: false, etag: false, lastModified: false });
  };
  app.get(["/watch", "/watch.html"], (_req, res) => send(res));
}
