import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock, Bell, BellRing, Bus, CalendarDays, ChevronDown, CloudSun, GraduationCap, KeyRound, Mic, Music, Sparkles, Speaker, Timer, X,
  type LucideIcon,
} from "lucide-react";
import { supportsWebPush } from "@/lib/webPush";
import type { SettingsSection } from "@/components/settings/settingsRegistry";

// Settings → "Not set up yet": useful things the family hasn't set up, each with
// why in one line and a button to the setting. The server says which ones apply
// (GET /api/settings/suggestions, yes/no only, admin-only ones only for admins);
// "push" is this device's own notifications, so the browser works it out.
// Hiding one is per person: on the server once migration 0107 is applied, and in
// this browser either way.

interface Suggestion {
  /** Same ids as the server's SUGGESTION_IDS (api-server lib/settingsSuggestionRules.ts). */
  id: string;
  /** The Settings section it opens. Shown only when that section is one this person sees. */
  section: string;
  /** Text inside the section to highlight (the setting itself). */
  find?: string;
  title: string;
  why: string;
  icon: LucideIcon;
}

export const SUGGESTIONS: Suggestion[] = [
  { id: "exit-pin", section: "exit-pin", title: "Set an exit PIN", why: "Keeps kids on the wall screen, and lets you give stars there.", icon: KeyRound },
  { id: "calendars", section: "calendars", title: "Add the family calendar", why: "The wall screen shows the week and what's coming up.", icon: CalendarDays },
  { id: "weather", section: "weather", title: "Pick your town for the weather", why: "For the forecast and what the kids should wear.", icon: CloudSun },
  { id: "departures", section: "departures", title: "Add the bus or school run", why: "A \"Bus in 12 min\" countdown on school mornings.", icon: Bus },
  { id: "school-calendar", section: "school-calendar", title: "Add the school calendar", why: "No bus countdown on no-school days, and later on late starts.", icon: GraduationCap },
  { id: "recess", section: "recess", title: "Add recess times", why: "Shows how cold or wet recess will be on school mornings.", icon: Timer },
  { id: "spotify", section: "spotify", title: "Connect Spotify", why: "Play music on your speakers from the wall screen or by voice.", icon: Music },
  { id: "wake-name", section: "voice", find: "Wake name", title: "Turn on the wake name", why: "Say \"Hey Homie\" instead of tapping Talk.", icon: Mic },
  { id: "reminders", section: "reminders", title: "Add a wall screen reminder", why: "The screen says it out loud at the time you pick.", icon: BellRing },
  { id: "sonos", section: "sonos", title: "Connect Sonos speakers", why: "Play in any room, or everywhere at once.", icon: Speaker },
  { id: "hatch", section: "hatch", title: "Connect the kids' Hatch lights", why: "See their wake-up alarms in HomeHub.", icon: AlarmClock },
  { id: "push", section: "notifications", find: "This phone", title: "Turn on notifications here", why: "Reminders and alerts on this device, even with HomeHub closed.", icon: Bell },
];

export const SUGGESTIONS_QUERY_KEY = ["settings-suggestions"] as const;
/** At first only this many show; the rest are behind "Show all". */
const FIRST = 3;

interface SuggestionsAnswer { notSetUp: string[]; dismissed: string[]; canDismiss: boolean }

function localKey(clerkId: string) { return `homehub.settings.hiddenSuggestions.${clerkId}`; }
function readLocal(clerkId: string): string[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(localKey(clerkId)) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}
function writeLocal(clerkId: string, ids: string[]) {
  try { window.localStorage.setItem(localKey(clerkId), JSON.stringify(ids)); } catch { /* private mode: the server copy still works */ }
}

/** True when this device could get notifications but hasn't been turned on. Never asks for permission or registers anything. */
function usePushOff(): boolean {
  const [off, setOff] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (!supportsWebPush() || Notification.permission === "denied") return;
    navigator.serviceWorker.getRegistration()
      .then(registration => registration ? registration.pushManager.getSubscription() : null)
      .then(subscription => { if (!cancelled) setOff(!(Notification.permission === "granted" && subscription)); })
      .catch(() => { /* can't tell: say nothing */ });
    return () => { cancelled = true; };
  }, []);
  return off;
}

export function SettingsSuggestions({ clerkId, visible, onOpen }: {
  clerkId: string;
  /** The sections this person sees; a suggestion for any other is left out. */
  visible: SettingsSection[];
  onOpen: (section: SettingsSection, find?: string) => void;
}) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: SUGGESTIONS_QUERY_KEY,
    queryFn: async (): Promise<SuggestionsAnswer> => {
      const response = await fetch("/api/settings/suggestions", { credentials: "include", cache: "no-store" });
      if (!response.ok) throw new Error(`Suggestions failed: ${response.status}`);
      return response.json();
    },
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const pushOff = usePushOff();
  const [hiddenHere, setHiddenHere] = useState(() => readLocal(clerkId));
  const [expanded, setExpanded] = useState(false);

  const hidden = new Set([...(data?.dismissed ?? []), ...hiddenHere]);
  const notSetUp = new Set(data?.notSetUp ?? []);
  if (pushOff) notSetUp.add("push");
  const sections = new Map(visible.map(section => [section.id, section]));
  const applies = SUGGESTIONS.filter(item => notSetUp.has(item.id) && sections.has(item.section));
  const shown = applies.filter(item => !hidden.has(item.id));
  const hiddenCount = applies.length - shown.length;

  if (!data && !pushOff) return null;
  if (shown.length === 0 && hiddenCount === 0) return null;

  const hide = (id: string) => {
    const next = [...new Set([...hiddenHere, id])];
    setHiddenHere(next);
    writeLocal(clerkId, next);
    void fetch("/api/settings/suggestions/dismiss", {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
    }).then(response => { if (response.ok) void queryClient.invalidateQueries({ queryKey: SUGGESTIONS_QUERY_KEY }); }).catch(() => {});
  };
  const bringBack = () => {
    setHiddenHere([]);
    writeLocal(clerkId, []);
    void fetch("/api/settings/suggestions/dismissed", { method: "DELETE", credentials: "include" })
      .then(() => queryClient.invalidateQueries({ queryKey: SUGGESTIONS_QUERY_KEY })).catch(() => {});
  };

  if (shown.length === 0) {
    return (
      <p className="px-1 text-sm text-muted-foreground">
        <button type="button" onClick={bringBack} className="min-h-10 font-semibold underline underline-offset-2 hover:text-foreground">
          Show {hiddenCount} hidden suggestion{hiddenCount === 1 ? "" : "s"}
        </button>
      </p>
    );
  }

  const list = expanded ? shown : shown.slice(0, FIRST);
  return (
    <section aria-labelledby="settings-suggestions-title" className="rounded-2xl border border-primary/25 bg-primary/5 p-3 shadow-sm sm:p-5" data-testid="settings-suggestions">
      <div className="flex items-center gap-2.5">
        <Sparkles className="h-5 w-5 shrink-0 text-primary" aria-hidden />
        <h2 id="settings-suggestions-title" className="min-w-0 flex-1 text-base font-bold text-foreground">Not set up yet</h2>
        <span className="shrink-0 text-sm font-semibold text-muted-foreground">{shown.length}</span>
      </div>
      <ul className="mt-3 space-y-2">
        {list.map(item => {
          const section = sections.get(item.section)!;
          const Icon = item.icon;
          return (
            <li key={item.id} className="flex items-center gap-2 rounded-xl bg-card py-2.5 pl-3 pr-1.5 shadow-sm sm:gap-3 sm:pr-3">
              <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary sm:flex"><Icon className="h-4 w-4" aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold leading-snug text-foreground">{item.title}</span>
                <span className="block text-sm leading-snug text-muted-foreground">{item.why}</span>
              </span>
              <button type="button" onClick={() => onOpen(section, item.find)}
                className="min-h-10 shrink-0 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90">
                Set up
              </button>
              <button type="button" onClick={() => hide(item.id)} aria-label={`Hide "${item.title}"`} title="Hide this"
                className="flex h-10 w-9 shrink-0 sm:-mr-1 sm:w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            </li>
          );
        })}
      </ul>
      {(shown.length > FIRST || hiddenCount > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 text-sm font-semibold text-muted-foreground">
          {shown.length > FIRST && (
            <button type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}
              className="inline-flex min-h-10 items-center gap-1 hover:text-foreground">
              {expanded ? "Show fewer" : `Show all ${shown.length}`}
              <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden />
            </button>
          )}
          {hiddenCount > 0 && (
            <button type="button" onClick={bringBack} className="min-h-10 hover:text-foreground">
              Show {hiddenCount} hidden
            </button>
          )}
        </div>
      )}
    </section>
  );
}
