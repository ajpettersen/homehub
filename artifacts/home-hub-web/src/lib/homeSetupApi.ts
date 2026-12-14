import { useQuery } from "@tanstack/react-query";
import { getResolvedTimeZone } from "@/lib/dateOnly";

// Quick setup for home maintenance and kids' chores (`/home-setup`,
// api-server routes/homeSetup.ts). Shapes match lib/homeSetupAnswers.ts and
// lib/homeSetupCatalog.ts there.

export type HomeType = "house" | "townhouse" | "condo" | "cabin";
export type Winters = "cold" | "mild" | "hot";
export interface Vehicle { name: string; winterTires: boolean }

export interface HomeAnswers {
  homeType: HomeType;
  own: boolean;
  built: "before1980" | "1980to2000" | "after2000" | null;
  winters: Winters;
  southern: boolean;
  systems: string[];
  filterSizes: string[];
  waterHeater: "tankGas" | "tankElectric" | "tankless" | "none" | null;
  water: string[];
  outside: string[];
  inside: string[];
  /** Combination smoke and carbon monoxide detectors. */
  detectors: number;
  extinguishers: boolean;
  vehicles: Vehicle[];
  cabinUse: "yearRound" | "seasonal";
  cabinExtras: string[];
  rentedOut: boolean;
}

export type RoutineKind = "morning" | "bedtime";
export type RewardMode = "points" | "pointsAndPay" | "none";
export interface KidAnswers { age: number | null; chores?: string[]; routines: RoutineKind[] }
export interface KidsAnswers { kids: Record<string, KidAnswers>; reward: RewardMode; choreDay: number }

export interface SetupHome { id: number; name: string; type: string; answers: HomeAnswers; saved: boolean; addedAt: string | null }
export interface SetupKid { id: number; name: string; age: number | null }
export interface CatalogChore { key: string; title: string; frequency: ChoreFrequency; minAge: number; offered: boolean }
export type ChoreFrequency = "daily" | "weekly" | "biweekly" | "monthly";

export interface HomeSetupStatus {
  ready: boolean;
  today: string;
  climateGuessed: boolean;
  homes: SetupHome[];
  kids: SetupKid[];
  kidsAnswers: KidsAnswers;
  kidsSaved: boolean;
  kidsAddedAt: string | null;
  houseFacts: { pets: boolean; lawn: boolean; snow: boolean };
  choreCatalog: CatalogChore[];
}

export type Area = "cabin" | "heating" | "water" | "kitchen" | "outside" | "safety" | "vehicles";
export interface MaintenanceProposal {
  key: string;
  area: Area;
  title: string;
  description: string | null;
  category: string;
  frequencyDays: number;
  nextDueDate: string;
  checked: boolean;
  existing: string | null;
}
export interface ChoreProposal {
  key: string;
  choreKey: string;
  memberId: number;
  title: string;
  frequency: ChoreFrequency;
  points: number;
  rewardCents: number;
  dueDate: string;
  checked: boolean;
  existing: string | null;
}
export interface RoutineProposal {
  key: string;
  kind: RoutineKind;
  memberId: number;
  name: string;
  days: number;
  startsAt: string;
  endsAt: string;
  points: number;
  steps: { text: string; icon: string }[];
  checked: boolean;
  existing: string | null;
}
export interface Preview { maintenance?: MaintenanceProposal[]; chores?: ChoreProposal[]; routines?: RoutineProposal[] }
export interface AddResult {
  added: { maintenance: number; chores: number; routines: number };
  skipped: string[];
  repeated: boolean;
}

export type Part = { part: "home"; propertyId: number } | { part: "kids" };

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

export const HOME_SETUP_KEY = ["/api/home-setup"] as const;

export const homeSetupApi = {
  status: () => send<HomeSetupStatus>(`/api/home-setup?timezone=${encodeURIComponent(getResolvedTimeZone())}`, "GET"),
  save: (part: Part, answers: HomeAnswers | KidsAnswers) =>
    send<{ answers: unknown }>("/api/home-setup/answers", "PUT", { ...part, answers, timezone: getResolvedTimeZone() }),
  preview: (part: Part, answers: HomeAnswers | KidsAnswers) =>
    send<Preview>("/api/home-setup/preview", "POST", { ...part, answers, timezone: getResolvedTimeZone() }),
  add: (part: Part, requestId: string, items: { maintenance?: unknown[]; chores?: unknown[]; routines?: unknown[] }) =>
    send<AddResult>("/api/home-setup/add", "POST", { ...part, requestId, ...items, timezone: getResolvedTimeZone() }),
  /** The household's cabin: reused if there is one, otherwise made. */
  addPlace: (name: string) => send<{ id: number; name: string; created: boolean }>("/api/home-setup/place", "POST", { name }),
};

export function useHomeSetup(enabled: boolean) {
  return useQuery({ queryKey: HOME_SETUP_KEY, queryFn: homeSetupApi.status, enabled, retry: false, staleTime: 30_000 });
}

/** A fresh id for one "Add" press; reused if the same press is retried. */
export function newRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replaceAll("-", "")
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** The setup page for one part (and, for a home, which one to start on). */
export const homeSetupHref = (part: "home" | "kids", propertyId?: string | number) =>
  `/home-setup?part=${part}${propertyId !== undefined ? `&home=${encodeURIComponent(String(propertyId))}` : ""}`;
