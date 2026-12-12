import { useQuery } from "@tanstack/react-query";

// Meal & shopping setup (routes/kitchenSetup.ts on the server). Parents only;
// for anyone else the status request answers 403 and nothing is shown.

export interface KidTastes { memberId: number; likes: string; wontEat: string }
export interface HouseholdAnswers {
  cooks: number[];
  nightsOut: number | null;
  /** 0 = Sunday. */
  shoppingDay: number | null;
  budgetCents: number | null;
  planning: string;
  kids: KidTastes[];
}
export interface PersonalAnswers {
  cookNights: number[];
  usualStoreId: number | null;
  likes: string;
  dislikes: string;
}
export interface KitchenSetupStatus {
  /** False until the server's tables exist; nothing is asked or saved before then. */
  ready: boolean;
  prompt: boolean;
  promptsShown: number;
  never: boolean;
  completed: boolean;
  household: { done: boolean; completedByName: string | null; completedAt: string | null; byYou: boolean; answers: HouseholdAnswers };
  me: { answers: PersonalAnswers; reviewedHousehold: boolean };
  parents: Array<{ id: number; name: string }>;
  kids: Array<{ id: number; name: string }>;
  stores: Array<{ id: number; name: string }>;
}
export interface UsualItem { name: string; category: string | null; storeId: number | null }

export const KITCHEN_SETUP_KEY = ["/api/kitchen-setup"] as const;

async function send<T>(path: string, method: "GET" | "POST" | "PUT", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data;
}

export const kitchenSetupApi = {
  status: () => send<KitchenSetupStatus>("/api/kitchen-setup", "GET"),
  prompted: () => send<{ counted: boolean }>("/api/kitchen-setup/prompted", "POST"),
  never: () => send<{ ok: true }>("/api/kitchen-setup/never", "POST"),
  saveHousehold: (answers: HouseholdAnswers, finish: boolean) =>
    send<{ answers: HouseholdAnswers }>("/api/kitchen-setup/household", "PUT", { answers, finish }),
  saveMe: (answers: PersonalAnswers) => send<{ answers: PersonalAnswers }>("/api/kitchen-setup/me", "PUT", { answers }),
  complete: (reviewedHousehold: boolean) => send<{ ok: true }>("/api/kitchen-setup/complete", "POST", { reviewedHousehold }),
  items: () => send<UsualItem[]>("/api/kitchen-setup/items", "GET"),
  saveItemStores: (items: Array<{ name: string; storeId: number; category?: string | null }>) =>
    send<{ saved: number }>("/api/kitchen-setup/item-stores", "POST", { items }),
};

/** The signed-in parent's setup status; `enabled` keeps it off for everyone else. */
export function useKitchenSetup(enabled: boolean) {
  return useQuery({
    queryKey: KITCHEN_SETUP_KEY,
    queryFn: kitchenSetupApi.status,
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}
