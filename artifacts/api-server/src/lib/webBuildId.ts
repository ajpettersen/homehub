import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Which build of the web app this server is handing out, so a wall screen that
// stays open for days notices a deploy and reloads when nobody is using it
// (components/kiosk/useKioskVersionReload.ts). It's a short hash of the built
// index.html, whose script and style names change with every build; in
// development (no build) it's null and the screen never reloads for it.
// Read once: a deploy is a new server.

let cached: { id: string | null } | null = null;

export function webBuildId(): string | null {
  // Local testing only: a made-up build id (change it while the screen is open to see it reload).
  if (process.env.NODE_ENV !== "production" && process.env.HOMEHUB_FAKE_BUILD_ID) return process.env.HOMEHUB_FAKE_BUILD_ID.slice(0, 40);
  if (cached) return cached.id;
  let id: string | null = null;
  if (process.env.NODE_ENV === "production") {
    try {
      const html = fs.readFileSync(path.resolve(import.meta.dirname, "../../home-hub-web/dist/public/index.html"));
      id = createHash("sha256").update(html).digest("hex").slice(0, 12);
    } catch {
      id = null;
    }
  }
  cached = { id };
  return id;
}

/** For tests and local checks: pretend to be another build. */
export function setWebBuildIdForTest(id: string | null): void {
  cached = { id };
}
