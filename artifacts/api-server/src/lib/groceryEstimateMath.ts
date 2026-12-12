import { createHash } from "node:crypto";
import { groceryItemKey } from "./groceryItemKey";

/**
 * The sums behind the shopping list's cost estimate. No database and no AI
 * here (`test:grocery-estimate`). The estimate is always a range:
 *  - an item the family has a price for (a confirmed receipt line, or typed)
 *    counts at that price, give or take 10%, times how many are on the list;
 *  - anything else is the AI's low–high guess for the whole line;
 *  - what neither can price is listed as not included, never guessed.
 */
export const KNOWN_PRICE_SPREAD = 0.1;
/** No single line may be guessed above this; a higher guess is thrown away. */
export const MAX_LINE_CENTS = 30_000;
export const MAX_ESTIMATE_ITEMS = 120;

export interface EstimateItem { name: string; quantity: string | null; storeId: number | null }
export interface KnownPrice { itemKey: string; storeId: number | null; priceCents: number }
export interface AiRange { lowCents: number; highCents: number }

export interface StoreEstimate {
  storeId: number | null;
  lowCents: number;
  highCents: number;
  itemCount: number;
}
export interface EstimateResult {
  lowCents: number;
  highCents: number;
  /** Lines priced from the family's own receipts or typed prices. */
  knownCount: number;
  /** Lines priced by the AI's guess. */
  guessedCount: number;
  /** Names of lines left out of the total. */
  notIncluded: string[];
  stores: StoreEstimate[];
}

/**
 * How many of an item the amount means, when it plainly says: "2", "2 bags",
 * "x3", "3 x". A weight or size ("2 lbs", "12 oz", "1/2 gallon") is one line,
 * not that many items, so it counts as 1 and the price covers it.
 */
export function quantityCount(quantity: string | null | undefined): number {
  if (!quantity) return 1;
  const text = quantity.trim().toLowerCase();
  const match = /^x?\s*(\d{1,2})\s*(x|bags?|boxe?s?|cans?|packs?|pkgs?|packages?|bottles?|jars?|cartons?|bunche?s?|loaf|loaves|dozen|heads?|containers?|tubs?|rolls?|pouche?s?|sticks?|bars?|cups?|cases?)?$/.exec(text);
  if (!match) return 1;
  const count = Number(match[1]);
  return count >= 1 && count <= 24 ? count : 1;
}

/** The price to use for an item: the newest at its own store, else the newest anywhere. `prices` is newest first. */
export function pickKnownPrice(prices: KnownPrice[], itemKey: string, storeId: number | null): number | null {
  const mine = prices.filter(price => price.itemKey === itemKey);
  const atStore = storeId === null ? undefined : mine.find(price => price.storeId === storeId);
  return (atStore ?? mine[0])?.priceCents ?? null;
}

/** Split the list into lines with a known price and lines to ask the AI about. */
export function planEstimate(items: EstimateItem[], prices: KnownPrice[]) {
  const known: Array<{ index: number; lowCents: number; highCents: number }> = [];
  const unknown: number[] = [];
  items.forEach((item, index) => {
    const key = groceryItemKey(item.name);
    const price = key ? pickKnownPrice(prices, key, item.storeId) : null;
    if (price === null) {
      unknown.push(index);
      return;
    }
    const total = price * quantityCount(item.quantity);
    known.push({
      index,
      lowCents: Math.round(total * (1 - KNOWN_PRICE_SPREAD)),
      highCents: Math.round(total * (1 + KNOWN_PRICE_SPREAD)),
    });
  });
  return { known, unknown };
}

/** A model's answer for one line, or null if it isn't a sane range. */
export function cleanAiRange(value: unknown): AiRange | null {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const low = raw.lowCents;
  const high = raw.highCents;
  if (typeof low !== "number" || typeof high !== "number") return null;
  if (!Number.isInteger(low) || !Number.isInteger(high)) return null;
  if (low < 1 || high < low || high > MAX_LINE_CENTS) return null;
  // A "range" wider than 5x isn't an estimate.
  if (high > low * 5) return null;
  return { lowCents: low, highCents: high };
}

export function combineEstimate(
  items: EstimateItem[],
  known: Array<{ index: number; lowCents: number; highCents: number }>,
  guesses: ReadonlyMap<number, AiRange>,
): EstimateResult {
  const byStore = new Map<number | null, StoreEstimate>();
  const notIncluded: string[] = [];
  let knownCount = 0;
  let guessedCount = 0;
  const knownByIndex = new Map(known.map(line => [line.index, line]));
  items.forEach((item, index) => {
    const line = knownByIndex.get(index) ?? guesses.get(index);
    if (!line) {
      notIncluded.push(item.name);
      return;
    }
    if (knownByIndex.has(index)) knownCount += 1;
    else guessedCount += 1;
    const store = byStore.get(item.storeId) ?? { storeId: item.storeId, lowCents: 0, highCents: 0, itemCount: 0 };
    store.lowCents += line.lowCents;
    store.highCents += line.highCents;
    store.itemCount += 1;
    byStore.set(item.storeId, store);
  });
  const stores = [...byStore.values()];
  return {
    lowCents: stores.reduce((sum, store) => sum + store.lowCents, 0),
    highCents: stores.reduce((sum, store) => sum + store.highCents, 0),
    knownCount,
    guessedCount,
    notIncluded,
    stores,
  };
}

/**
 * Changes whenever the estimate would: the lines (name, amount, store) in any
 * order, and the known prices used for them.
 */
export function estimateHash(items: EstimateItem[], prices: KnownPrice[]): string {
  const lines = items.map(item => {
    const key = groceryItemKey(item.name);
    const price = key ? pickKnownPrice(prices, key, item.storeId) : null;
    return `${item.name.trim().toLowerCase()}|${(item.quantity ?? "").trim().toLowerCase()}|${item.storeId ?? ""}|${price ?? ""}`;
  }).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * A US state from an address ("…, Edina, MN 55424" → "MN"), for regional
 * prices. Only the state ever leaves the server, never the address.
 */
export function stateFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const match = /\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/.exec(address);
  return match ? match[1] : null;
}
