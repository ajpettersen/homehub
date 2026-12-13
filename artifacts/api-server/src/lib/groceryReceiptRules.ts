import { groceryItemKey, matchStoreByName } from "./groceryItemKey";

/**
 * What HomeHub keeps from a receipt photo: item names and what one of each
 * cost. Nothing else on a receipt (card digits, the cashier, the address,
 * loyalty numbers, totals) is ever returned or stored, and neither is the
 * photo. Everything here is checked again, whatever the model said.
 */
export const MAX_RECEIPT_LINES = 80;
const MAX_NAME = 60;
const MAX_UNIT_CENTS = 100_000;

export interface ReceiptLine { name: string; priceCents: number }
export interface ReceiptReading {
  storeId: number | null;
  storeName: string | null;
  /** YYYY-MM-DD, only when it is a real date in the last year. */
  boughtOn: string | null;
  lines: ReceiptLine[];
}

/** A plain product name: letters, numbers and a little punctuation. No links, no long digit runs. */
export function cleanReceiptName(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/https?:\/\/\S+|www\.\S+/gi, " ")
    .replace(/[^\p{L}\p{N} &%'.,/()-]+/gu, " ")
    // Card, phone, loyalty or barcode numbers have no place in an item name.
    .replace(/\d{5,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  return /\p{L}{2}/u.test(text) ? text : "";
}

/** The date printed on the receipt, if it is believable: not in the future, not more than a year old. */
export function cleanReceiptDate(value: unknown, today: string): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(time) || !Number.isFinite(now)) return null;
  if (new Date(time).toISOString().slice(0, 10) !== value) return null;
  const day = 24 * 60 * 60_000;
  // `today` is the household's own date (the request's time zone), so no slack.
  return time <= now && time >= now - 366 * day ? value : null;
}

/**
 * Turns the model's answer into at most 80 lines of name + price for one.
 * A line's price is its total divided by how many were bought. Lines that
 * aren't products (no name, a fee, a discount, a nonsense price) are dropped,
 * and the same item twice is kept once (the first).
 */
export function cleanReceipt(
  raw: unknown,
  stores: Array<{ id: number; name: string }>,
  today: string,
): ReceiptReading | null {
  const answer = raw as { isReceipt?: unknown; storeName?: unknown; purchasedOn?: unknown; lines?: unknown } | null;
  if (!answer || answer.isReceipt !== true || !Array.isArray(answer.lines)) return null;

  const lines: ReceiptLine[] = [];
  const seen = new Set<string>();
  for (const entry of answer.lines.slice(0, 300)) {
    if (lines.length >= MAX_RECEIPT_LINES) break;
    const line = entry as { item?: unknown; priceCents?: unknown; quantity?: unknown } | null;
    const name = cleanReceiptName(line?.item);
    const key = groceryItemKey(name);
    if (!name || !key || seen.has(key)) continue;
    const total = Number(line?.priceCents);
    const count = Number(line?.quantity);
    if (!Number.isInteger(total) || total < 1) continue;
    const each = Math.round(total / (Number.isInteger(count) && count >= 1 && count <= 50 ? count : 1));
    if (each < 1 || each > MAX_UNIT_CENTS) continue;
    seen.add(key);
    lines.push({ name, priceCents: each });
  }
  if (lines.length === 0) return null;

  // Only ever one of the household's own stores; the receipt's wording is not kept.
  const said = typeof answer.storeName === "string" ? answer.storeName.slice(0, 80) : "";
  const store = said ? matchStoreByName(stores, said) : null;
  return {
    storeId: store?.id ?? null,
    storeName: store?.name ?? null,
    boughtOn: cleanReceiptDate(answer.purchasedOn, today),
    lines,
  };
}

/** The lines a parent confirmed on the review screen, checked the same way before saving. */
export function cleanConfirmedLines(raw: unknown): ReceiptLine[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RECEIPT_LINES) return null;
  const lines: ReceiptLine[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const line = entry as { name?: unknown; priceCents?: unknown } | null;
    const name = cleanReceiptName(line?.name);
    const key = groceryItemKey(name);
    const priceCents = Number(line?.priceCents);
    if (!name || !key || !Number.isInteger(priceCents) || priceCents < 1 || priceCents > MAX_UNIT_CENTS) return null;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push({ name, priceCents });
  }
  return lines;
}
