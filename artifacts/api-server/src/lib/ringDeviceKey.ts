// A Ring device's key for HomeHub's memory: a keyed hash of Ring's (short,
// numeric) id, so what's remembered (the doorbell watch's rings, pushed
// events, a parent alert's dedupe key) can't be turned back into Ring's id.

import { createHmac } from "node:crypto";

export function deviceKey(id: string): string {
  const secret = process.env.SESSION_SECRET?.trim() || "homehub-doorbell-dev";
  return createHmac("sha256", secret).update(`homehub-doorbell:${id}`).digest("base64url").slice(0, 12);
}
