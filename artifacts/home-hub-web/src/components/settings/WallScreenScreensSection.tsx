import { useEffect, useState } from "react";
import { Dumbbell, Home, Loader2, Trash2 } from "lucide-react";
import { useGetFamilyMembers, getGetFamilyMembersQueryKey } from "@workspace/api-client-react";
import { personStyle } from "@/lib/personColors";
import { duplicateNameIds, screenLabel, seenLabel } from "@/lib/screenLabels";

type Role = "home" | "workout";
interface Screen { id: string; name: string; role: Role; memberIds: number[]; createdAt: string; lastSeenAt: string | null }

/**
 * Settings → Wall screen → Screens. Every paired screen, its name and role:
 * Home (the kitchen wall screen) or Workout (a gym screen with only today's
 * workouts for the people picked here). Removing one un-pairs it.
 */
export function WallScreenScreensSection() {
  const [screens, setScreens] = useState<Screen[] | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const parents = (members ?? []).filter(member => member.role === "parent");
  // Older pairings could repeat a name ("Screen 9" twice): those say when each was last seen.
  const duplicates = duplicateNameIds(screens ?? []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-screens", { cache: "no-store" })
      .then(async response => {
        const body = await response.json().catch(() => null) as { screens?: Screen[]; error?: string } | null;
        if (!response.ok || !body?.screens) throw new Error(body?.error ?? "Couldn't load the screens.");
        return body.screens;
      })
      .then(list => { if (!cancelled) setScreens(list); })
      .catch(err => { if (!cancelled) setMessage({ error: true, text: (err as Error).message }); });
    return () => { cancelled = true; };
  }, []);

  const send = async (screen: Screen, init: RequestInit, done: string) => {
    setBusyId(screen.id);
    setMessage(null);
    try {
      const response = await fetch(`/api/household/kiosk-screens/${encodeURIComponent(screen.id)}`, init);
      const body = await response.json().catch(() => null) as { screens?: Screen[]; error?: string } | null;
      if (!response.ok || !body?.screens) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setScreens(body.screens);
      setMessage({ error: false, text: done });
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  };
  const patch = (screen: Screen, changes: Partial<Pick<Screen, "name" | "role" | "memberIds">>, done: string) =>
    send(screen, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes) }, done);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Every tablet paired with HomeHub. <strong>Home</strong> is the kitchen wall screen. <strong>Workout</strong> shows only
        today's workouts and a timer, for a tablet in the gym: pair it like the wall screen, then switch it to Workout here and
        pick whose workouts it shows. It changes within a minute. Removing a screen un-pairs it.
      </p>
      {screens === null && !message && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      )}
      {screens?.length === 0 && <p className="text-sm text-muted-foreground">No screens yet. A wall screen shows up here the next time it opens.</p>}
      <ul className="space-y-3">
        {screens?.map(screen => {
          const busy = busyId === screen.id;
          const label = screenLabel(screen, duplicates);
          const draftName = names[screen.id] ?? screen.name;
          return (
            <li key={screen.id} className="rounded-2xl border border-border bg-card p-4 space-y-3" data-testid={`screen-${screen.id}`}>
              <div className="flex flex-wrap items-end gap-3">
                <label className="min-w-40 flex-1 space-y-1">
                  <span className="block text-xs font-semibold text-muted-foreground">Name</span>
                  <input
                    value={draftName}
                    maxLength={40}
                    onChange={event => setNames(current => ({ ...current, [screen.id]: event.target.value }))}
                    onBlur={() => {
                      const name = draftName.trim();
                      if (name && name !== screen.name) void patch(screen, { name }, "Name saved.");
                    }}
                    className="h-10 w-full rounded-xl border border-input bg-background px-3 text-sm"
                  />
                </label>
                <div className="flex items-center gap-3">
                  <div className="flex rounded-xl border border-border p-1" role="radiogroup" aria-label={`What ${label} shows`}>
                    {([["home", "Home", Home], ["workout", "Workout", Dumbbell]] as const).map(([role, label, Icon]) => (
                      <button
                        key={role}
                        type="button"
                        role="radio"
                        aria-checked={screen.role === role}
                        disabled={busy}
                        onClick={() => { if (screen.role !== role) void patch(screen, { role }, role === "workout" ? "Switched to Workout." : "Switched to Home."); }}
                        className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold ${screen.role === role ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
                      >
                        <Icon className="h-3.5 w-3.5" /> {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${label}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Remove ${label}? It will need pairing again.`)) void send(screen, { method: "DELETE" }, "Screen removed.");
                    }}
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted hover:text-destructive"
                  >
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{seenLabel(screen.lastSeenAt)} · paired {new Date(screen.createdAt).toLocaleDateString()}</p>
              {duplicates.has(screen.id) && (
                <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Another screen has this name too. Rename one to tell them apart.</p>
              )}
              {screen.role === "workout" && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground">Whose workouts it shows</p>
                  <div className="flex flex-wrap gap-2">
                    {parents.map(parent => {
                      const parentId = Number(parent.id);
                      const on = screen.memberIds.includes(parentId);
                      return (
                        <button
                          key={parent.id}
                          type="button"
                          aria-pressed={on}
                          disabled={busy}
                          onClick={() => void patch(screen, {
                            memberIds: on ? screen.memberIds.filter(id => id !== parentId) : [...screen.memberIds, parentId],
                          }, "Saved.")}
                          style={on ? personStyle(parent.color) : undefined}
                          className={`h-9 rounded-full border px-4 text-sm font-semibold ${on ? "border-transparent" : "border-border hover:bg-muted"}`}
                        >
                          {parent.name}
                        </button>
                      );
                    })}
                  </div>
                  {screen.memberIds.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">Pick at least one person, or the screen has nothing to show.</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "text-destructive" : "text-muted-foreground"}`}>{message.text}</p>}
    </div>
  );
}
