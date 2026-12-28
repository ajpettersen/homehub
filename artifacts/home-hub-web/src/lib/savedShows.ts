import type { ShowReplay } from "@/lib/showReplay";

// Kids → Shows: the news and pregame shows the kitchen screen played, for
// parents (api-server routes/savedShows.ts).

export interface SavedShow { id: number; kind: "news" | "game"; day: string; team: string | null; durationMs: number; savedAt: string; sharedUntil: string | null }
export interface SavedShows { ready: boolean; keepDays: number; shareDays: number; shows: SavedShow[] }

export const SAVED_SHOWS_KEY = ["saved-shows"] as const;

async function ask(path: string, method = "GET"): Promise<Response> {
  const response = await fetch(`/api/saved-shows${path}`, { method, credentials: "include" });
  if (response.status >= 500 && response.status !== 503) throw new Error("Something went wrong. Try again.");
  if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "Something went wrong. Try again.");
  return response;
}
export const listSavedShows = async () => await (await ask("")).json() as SavedShows;
export async function loadSavedShow(id: number): Promise<{ show: ShowReplay; sound: ArrayBuffer }> {
  const [show, sound] = await Promise.all([ask(`/${id}`).then(response => response.json() as Promise<ShowReplay>), ask(`/${id}/sound`).then(response => response.arrayBuffer())]);
  return { show, sound };
}
export const deleteSavedShow = async (id: number) => { await ask(`/${id}`, "DELETE"); };
export const stopSharing = async (id: number) => { await ask(`/${id}/share`, "DELETE"); };
/** The address, once: HomeHub keeps only a fingerprint of it. What's after # never reaches a server's log. */
export async function shareShow(id: number): Promise<{ link: string; until: string }> {
  const { token, until } = await (await ask(`/${id}/share`, "POST")).json() as { token: string; until: string };
  return { link: `${window.location.origin}${import.meta.env.BASE_URL}watch#${token}`, until };
}
