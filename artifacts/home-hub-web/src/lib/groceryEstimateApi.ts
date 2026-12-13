import { getResolvedTimeZone } from "@/lib/dateOnly";

// The shopping list's cost estimate (routes/groceryEstimate.ts on the
// server). Adults only: for anyone else the read answers 403 and the list
// shows nothing about cost.

export interface StoreEstimate {
  storeId: number | null;
  storeName: string;
  lowCents: number;
  highCents: number;
  itemCount: number;
}
export interface EstimateView {
  /** fresh: matches the list now. stale: the list changed since. none: never estimated. */
  status: "fresh" | "stale" | "none";
  estimate: {
    lowCents: number;
    highCents: number;
    knownCount: number;
    guessedCount: number;
    notIncluded: string[];
    stores: StoreEstimate[];
  } | null;
  createdAt: string | null;
  itemCount: number;
}
export interface SavedPrice {
  id: string;
  item: string;
  storeId: string | null;
  storeName: string | null;
  priceCents: number;
  sizeText: string | null;
  source: "typed" | "receipt";
  boughtOn: string | null;
}

export const estimateKey = (listId: string) => ["/api/grocery-estimate", listId] as const;
export const PRICES_KEY = ["/api/grocery-prices"] as const;

export class EstimateError extends Error {
  constructor(message: string, readonly status: number, readonly view?: EstimateView) {
    super(message);
  }
}

async function readJson(response: Response): Promise<any> {
  return response.json().catch(() => null);
}

/** Null when this account can't see costs or the server isn't ready for them. */
export async function getEstimate(listId: string): Promise<EstimateView | null> {
  const response = await fetch(`/api/grocery-estimate?listId=${encodeURIComponent(listId)}`);
  if (response.status === 403 || response.status === 503 || response.status === 404) return null;
  const body = await readJson(response);
  if (!response.ok) throw new EstimateError(body?.error ?? "Couldn't load the estimate.", response.status);
  return body as EstimateView;
}

export async function refreshEstimate(listId: string): Promise<EstimateView> {
  const response = await fetch("/api/grocery-estimate/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ listId }),
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new EstimateError(
      body?.error ?? "Couldn't work out an estimate. Please try again.",
      response.status,
      response.status === 429 && body?.status ? body as EstimateView : undefined,
    );
  }
  return body as EstimateView;
}

export async function getPrices(): Promise<SavedPrice[]> {
  const response = await fetch("/api/grocery-prices");
  if (!response.ok) return [];
  return (await readJson(response)) ?? [];
}

export async function savePrice(input: { name: string; storeId: string | null; priceCents: number }): Promise<void> {
  const response = await fetch("/api/grocery-prices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = await readJson(response);
    throw new EstimateError(body?.error ?? "Couldn't save that price.", response.status);
  }
}

export async function deletePrice(id: string): Promise<void> {
  const response = await fetch(`/api/grocery-prices/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!response.ok) throw new EstimateError("Couldn't remove that price.", response.status);
}

/** "$118 – $152": the low end rounded down, the high end up, so the range never looks tighter than it is. */
export function formatRange(lowCents: number, highCents: number): string {
  const low = Math.floor(lowCents / 100);
  const high = Math.ceil(highCents / 100);
  return low === high ? `About $${low}` : `$${low} – $${high}`;
}

/** "3.49", "$3", "3,49" → cents; null when it isn't a price between 1¢ and $1,000. */
export function parsePrice(text: string): number | null {
  const cleaned = text.trim().replace(/^\$/, "").replace(",", ".");
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(cleaned)) return null;
  const cents = Math.round(Number(cleaned) * 100);
  return cents >= 1 && cents <= 100_000 ? cents : null;
}

export interface ReceiptReading {
  storeId: string | null;
  storeName: string | null;
  boughtOn: string | null;
  lines: Array<{ name: string; priceCents: number }>;
}

/** Sends one receipt photo to be read. Nothing is saved, and the photo isn't kept. */
export async function readReceipt(imageDataUrl: string): Promise<ReceiptReading> {
  const response = await fetch("/api/grocery-receipt/read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: imageDataUrl, timezone: getResolvedTimeZone() }),
  });
  const body = await readJson(response);
  if (!response.ok) throw new EstimateError(body?.error ?? "We couldn't read that receipt. Please try again.", response.status);
  return body as ReceiptReading;
}

export async function saveReceiptPrices(input: { storeId: string | null; boughtOn: string | null; lines: Array<{ name: string; priceCents: number }> }): Promise<number> {
  const response = await fetch("/api/grocery-prices/receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, timezone: getResolvedTimeZone() }),
  });
  const body = await readJson(response);
  if (!response.ok) throw new EstimateError(body?.error ?? "Couldn't save those prices.", response.status);
  return Number(body?.saved ?? 0);
}
