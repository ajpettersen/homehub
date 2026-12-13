import { getResolvedTimeZone } from "@/lib/dateOnly";

/**
 * Kitchen history (server: routes/kitchenHistory.ts, table kitchen_archives,
 * migration 0081). Clearing a list or a week keeps a copy; any copy, or any
 * past week still in the plan, can be used again.
 */

export type HistoryMeal = { dayOfWeek: number; mealType: string; meal: string; notes: string | null };
export type HistoryItem = { name: string; quantity: string | null };
export type HistoryEntry = {
  id: string;
  archiveId?: string;
  weekStart?: string | null;
  label: string;
  reason: "cleared" | "finished" | "planned";
  createdAt: string;
  count: number;
  items?: HistoryItem[];
  meals?: HistoryMeal[];
};

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data as { error?: string } | null)?.error || "That didn't work. Please try again.");
  return data as T;
}

const post = <T,>(url: string, body: unknown) => call<T>(url, { method: "POST", body: JSON.stringify(body) });

export function loadHistory(propertyId: string, kind: "groceries" | "meals", currentWeekStart: string) {
  const params = new URLSearchParams({ propertyId, kind, currentWeekStart });
  return call<{ needsMigration: boolean; entries: HistoryEntry[] }>(`/api/kitchen-history?${params}`);
}

/** Clears these items (the ones the screen hid behind Undo), keeping a copy in history. */
export function clearGroceryList(listId: string, body: { itemIds: string[]; only?: "checked" }) {
  return post<{ cleared: number; archiveId: string | null }>(`/api/grocery-lists/${encodeURIComponent(listId)}/clear`, { ...body, timezone: getResolvedTimeZone() });
}

export function reuseGroceryList(archiveId: string, listId: string) {
  return post<{ added: number; skipped: number }>(`/api/kitchen-history/groceries/${encodeURIComponent(archiveId)}/reuse`, { listId });
}

export function clearMealWeek(propertyId: string, weekStart: string) {
  return post<{ cleared: number; archiveId: string | null }>("/api/meal-plans/clear-week", { propertyId, weekStart });
}

export function repeatMealWeek(propertyId: string, toWeekStart: string, from: { archiveId?: string; fromWeekStart?: string }) {
  return post<{ added: number; skipped: number }>("/api/kitchen-history/meals/repeat", { propertyId, toWeekStart, ...from });
}
