// Maintenance supplies (filters, softener salt, batteries) on the Maintenance
// page. Server: routes/maintenanceSupplies.ts, lib/maintenanceSupplies.ts.
import { useCallback, useEffect, useState } from "react";

export type SupplyStatus = "out" | "low" | "ok";

export interface Supply {
  id: string;
  propertyId: string | null;
  name: string;
  partNumber: string | null;
  quantity: number;
  unit: string;
  lowPoint: number | null;
  buyLink: string | null;
  status: SupplyStatus;
  updatedAt: string;
}

export interface SupplyLink {
  taskId: string;
  supplyId: string;
  uses: number;
}

export interface SupplySuggestion {
  taskId: string;
  name: string;
  unit: string;
  uses: number;
  existingSupplyId: string | null;
}

export interface SuppliesData {
  supplies: Supply[];
  links: SupplyLink[];
  dismissedTaskIds: string[];
  suggestions: SupplySuggestion[];
  canEdit: boolean;
  notReady?: boolean;
}

export interface ShoppingAdd {
  listId: number;
  listName: string;
  added: boolean;
  itemName: string;
}

/** What the complete route adds when "how many now?" was answered. */
export type SupplyUpdate =
  | { supply: Supply; previous: number; shoppingList: ShoppingAdd | null }
  | { failed: true };

export interface SupplyInput {
  name: string;
  partNumber: string | null;
  quantity: number;
  unit: string;
  lowPoint: number | null;
  buyLink: string | null;
  propertyId: string | null;
}

export class SupplyApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function suppliesApi<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: init?.method ?? "GET",
    cache: "no-store",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new SupplyApiError(data.error ?? "Something went wrong. Try again.", response.status);
  return data as T;
}

/** "1 filter" / "3 filters" / "2" with no unit. Units are typed plural; one drops a trailing s. */
export function countLabel(count: number, unit: string): string {
  const u = unit.trim();
  if (!u) return String(count);
  if (count === 1 && /[^s]s$/i.test(u)) return `1 ${u.slice(0, -1)}`;
  return `${count} ${u}`;
}

/** The done dialog's prefill: what's left after this task, never below 0. */
export function countAfterUse(quantity: number, uses: number): number {
  return Math.max(0, quantity - uses);
}

/** The supplies list, with a reload for after changes. */
export function useMaintenanceSupplies() {
  const [data, setData] = useState<SuppliesData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await suppliesApi<SuppliesData>("/maintenance-supplies"));
      setError(null);
    } catch (err) {
      setError(err instanceof SupplyApiError ? err.message : "Couldn't load supplies.");
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, reload };
}
