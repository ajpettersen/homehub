import { createContext, useContext, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

// Who has a photo avatar (People → Your family → photos), for the shared
// PersonAvatar (components/PersonAvatar.tsx). The signed-in app asks
// /api/family-members/avatars; the kitchen wall screen asks /api/kiosk/avatars
// and the gym screen /api/kiosk/gym/avatars, only its own people's and only
// while its workouts are open (KioskEntry sets the source). All answer member
// ids and versions only; each photo's URL carries its version, so the browser
// keeps it until it changes.

export type AvatarSource = "app" | "kiosk" | "gym" | "none";

/** The paired screens: they look for new photos every few minutes, rather than on focus. */
const onScreen = (source: AvatarSource) => source === "kiosk" || source === "gym";

export const AvatarSourceContext = createContext<AvatarSource>("app");

interface AvatarList { avatars: Array<{ memberId: number; version: string }> }

export const memberAvatarsKey = (source: AvatarSource) => ["member-avatars", source] as const;

async function fetchAvatars(source: AvatarSource): Promise<Map<string, string>> {
  const url = source === "kiosk" ? "/api/kiosk/avatars" : source === "gym" ? "/api/kiosk/gym/avatars" : "/api/family-members/avatars";
  const response = await fetch(url, { credentials: "include" });
  // Not paired, a cleaner, an older server, or the gym screen's workouts locked: everyone keeps their letter.
  if (!response.ok) return new Map();
  const body = await response.json() as AvatarList;
  return new Map((body.avatars ?? []).map(avatar => [String(avatar.memberId), String(avatar.version)]));
}

/** Member id → photo version, for everyone with a photo. Empty while loading or with no source. */
export function useAvatarVersions(): { source: AvatarSource; versions: Map<string, string> } {
  const source = useContext(AvatarSourceContext);
  const query = useQuery({
    queryKey: memberAvatarsKey(source),
    queryFn: () => fetchAvatars(source),
    enabled: source !== "none",
    // The wall screens check for new photos every 5 minutes; the app on focus.
    staleTime: onScreen(source) ? 4 * 60_000 : 60_000,
    refetchInterval: onScreen(source) ? 5 * 60_000 : false,
    retry: false,
  });
  return { source, versions: query.data ?? EMPTY };
}
const EMPTY = new Map<string, string>();

/** The URL of a member's photo, or null when they have none. */
export function avatarUrl(source: AvatarSource, memberId: string, version: string | undefined): string | null {
  if (!version || source === "none" || !/^\d+$/.test(memberId)) return null;
  const v = encodeURIComponent(version);
  return source === "kiosk" ? `/api/kiosk/avatars/${memberId}?v=${v}`
    : source === "gym" ? `/api/kiosk/gym/avatars/${memberId}?v=${v}`
    : `/api/family-members/${memberId}/avatar?v=${v}`;
}

/** Re-reads who has a photo (after a parent saves or removes one). */
export function useRefreshAvatars() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["member-avatars"] });
}

/** First names → member ids, for places that only know a name. A name two people share maps to no one. */
export function idsByName(people: Array<{ id: string | number; name: string }>): Map<string, string> {
  const ids = new Map<string, string>();
  const shared = new Set<string>();
  for (const person of people) {
    const name = person.name?.trim();
    if (!name || person.id === null || person.id === undefined) continue;
    const id = String(person.id);
    if (ids.has(name) && ids.get(name) !== id) shared.add(name);
    else ids.set(name, id);
  }
  for (const name of shared) ids.delete(name);
  return ids;
}

/** Names the current page knows, for avatars drawn from a name alone (the wall screen's chores, reminders). */
export const AvatarNamesContext = createContext<Map<string, string>>(new Map());

export function useAvatarNames(people: Array<{ id: string | number; name: string }>): Map<string, string> {
  return useMemo(() => idsByName(people), [people.map(person => `${person.id}:${person.name}`).join("|")]);
}
