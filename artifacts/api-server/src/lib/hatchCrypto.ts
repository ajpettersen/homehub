import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Encrypts stored third-party logins at rest (AES-256-GCM): the Hatch password,
// the Spotify, Sonos, Honeywell, ecobee, SimpliSafe and Ring refresh tokens, the Roborock login, the 3D printer's access code, a private ESPN league's login cookies, the titles of calendar events a parent sorted by hand, and the wordings Homie learned at the wall screen. Each kind gets its own key (the `purpose`),
// so one can never be decrypted as the other. The key is derived from
// SESSION_SECRET, which production already has, so there is no extra setup.
// If that secret ever changes, stored passwords simply stop decrypting and the
// household reconnects Hatch. A stolen database copy alone can't read them.

const HATCH_PURPOSE = "hatch-credentials-v1";
export const SPOTIFY_TOKEN_PURPOSE = "spotify-refresh-token-v1";
export const SONOS_TOKEN_PURPOSE = "sonos-refresh-token-v1";
export const KIOSK_CALENDARS_PURPOSE = "kiosk-calendar-links-v1";
/** A private ESPN league's espn_s2 + SWID cookies (a full ESPN login). */
export const ESPN_LOGIN_PURPOSE = "espn-fantasy-login-v1";
/** The Honeywell Home (Resideo) OAuth refresh token. */
export const HONEYWELL_TOKEN_PURPOSE = "honeywell-refresh-token-v1";
/** The ecobee refresh token (signed in with the ecobee.com password, which is never stored). */
export const ECOBEE_TOKEN_PURPOSE = "ecobee-refresh-token-v1";
/** The SimpliSafe refresh token (the cabin security system, read-only in HomeHub). */
export const SIMPLISAFE_TOKEN_PURPOSE = "simplisafe-refresh-token-v1";
/** The Ring refresh token (doorbells and cameras, read-only in HomeHub; the Ring password is never stored). */
export const RING_TOKEN_PURPOSE = "ring-refresh-token-v1";
/** The Roborock login: Roborock's user data (token and MQTT keys), the home id, each vacuum's id and local key, room names (the password and emailed code are never stored). */
export const ROBOROCK_LOGIN_PURPOSE = "roborock-login-v1";
/** The 3D printer's access code (from its own screen), with its serial number and home-network address once known. */
export const PRINTER_ACCESS_PURPOSE = "bambu-printer-access-v1";
/** Titles of calendar events a parent sorted by hand, kept as examples for the sorter. */
export const CALENDAR_SORT_EXAMPLES_PURPOSE = "calendar-sort-examples-v1";
/** A rental listing's calendar export link (Airbnb, VRBO…): whoever holds it sees the bookings. */
export const RENTAL_CALENDAR_PURPOSE = "rental-calendar-link-v1";
/** The kids' school calendar links (lib/schoolCalendars.ts). */
export const SCHOOL_CALENDARS_PURPOSE = "school-calendar-links-v1";
/** Wordings the wall screen's Homie learned on its own: what was said, and what it meant (lib/voiceLearnedStore.ts). */
export const VOICE_LEARNED_PURPOSE = "voice-learned-phrases-v1";

function keyFor(secret: string, purpose: string): Buffer {
  // The salt stays "homehub-hatch" so Hatch passwords saved before this was shared still decrypt.
  return Buffer.from(hkdfSync("sha256", secret, "homehub-hatch", purpose, 32));
}

export function encryptSecret(plain: string, secret: string, purpose = HATCH_PURPOSE): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret, purpose), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

/** Returns null for anything that doesn't decrypt cleanly: wrong secret, tampering, or an unknown format. */
export function decryptSecret(token: string, secret: string, purpose = HATCH_PURPOSE): string | null {
  try {
    const [version, iv, tag, ciphertext, ...extra] = token.split(".");
    if (version !== "v1" || !iv || !tag || !ciphertext || extra.length > 0) return null;
    const decipher = createDecipheriv("aes-256-gcm", keyFor(secret, purpose), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
