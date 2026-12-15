// Which "Not set up yet" suggestions a person gets (lib/settingsSuggestions.ts
// reads the facts). No database here, so test/settings-suggestions.test.ts can
// run it on its own.

/**
 * Every suggestion id, in the order the card lists them. "push" is worked out
 * by the browser (this device's notifications); it's here so it can be hidden.
 * The web app's list (SettingsSuggestions.tsx) uses the same ids.
 */
export const SUGGESTION_IDS = [
  "exit-pin", "calendars", "weather", "departures", "school-calendar", "recess",
  "spotify", "wake-name", "reminders", "sonos", "hatch", "push",
] as const;
export type SuggestionId = typeof SUGGESTION_IDS[number];

/** Settings sections only a household admin sees (the web app's `familyAdmin`). */
const ADMIN_ONLY = new Set<SuggestionId>(["exit-pin", "calendars", "weather", "school-calendar", "recess", "spotify", "wake-name", "sonos"]);
/** Only worth suggesting when the family has a child. */
const NEEDS_KIDS = new Set<SuggestionId>(["departures", "school-calendar", "recess", "hatch"]);

export function isSuggestionId(value: unknown): value is SuggestionId {
  return typeof value === "string" && (SUGGESTION_IDS as readonly string[]).includes(value);
}

/**
 * Setup tips a person can hide the same way (stored with the suggestions'
 * dismissals), but never suggested: Settings → Music's "Spotify doesn't see
 * your Sonos speakers" advice.
 */
export const TIP_IDS = ["sonos-spotify-tip"] as const;
export type TipId = typeof TIP_IDS[number];

/** A suggestion or a tip: what POST /settings/suggestions/dismiss takes. */
export function isHideableId(value: unknown): value is SuggestionId | TipId {
  return isSuggestionId(value) || (typeof value === "string" && (TIP_IDS as readonly string[]).includes(value));
}

/** Set up or not, per check; null when it can't be told (a migration not applied yet), so it's never suggested. */
export type HouseholdSetupFacts = { hasKids: boolean } & Record<Exclude<SuggestionId, "push">, boolean | null>;

export interface SuggestionViewer {
  role: "family" | "cleaner";
  isAdmin: boolean;
  /** Linked to a person in the family: needed to add departures and reminders, so only then are they suggested. */
  linkedFamilyMemberId: number | string | null;
}

/** The ids to suggest to this person: not set up, and something they'd see in Settings. */
export function suggestionsFor(viewer: SuggestionViewer, facts: HouseholdSetupFacts): SuggestionId[] {
  if (viewer.role !== "family") return [];
  return SUGGESTION_IDS.filter(id => {
    if (id === "push") return false;
    if (ADMIN_ONLY.has(id) && !viewer.isAdmin) return false;
    if (!ADMIN_ONLY.has(id) && !viewer.isAdmin && viewer.linkedFamilyMemberId === null) return false;
    if (NEEDS_KIDS.has(id) && !facts.hasKids) return false;
    return facts[id] === false;
  });
}
