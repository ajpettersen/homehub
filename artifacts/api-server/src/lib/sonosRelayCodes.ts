import { createHash, randomBytes, randomInt } from "node:crypto";

// Pairing codes and tokens for the wall screen app's Sonos relay. Pure, so tests can load it.

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** "K7PM-2QXD": 8 characters, no 0/O or 1/I to mix up. */
export function newPairCode(): string {
  let code = "";
  for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** What someone typed, as stored: upper case, no dash or spaces; null if it can't be a code. */
export function normalizePairCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.toUpperCase().replace(/[\s-]/g, "");
  return code.length === 8 && [...code].every(char => CODE_ALPHABET.includes(char)) ? code : null;
}

export const newRelayToken = () => `hhr_${randomBytes(32).toString("base64url")}`;
export const RELAY_TOKEN = /^hhr_[A-Za-z0-9_-]{43}$/;

