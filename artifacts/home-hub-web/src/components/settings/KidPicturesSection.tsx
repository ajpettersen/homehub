import { useCallback, useEffect, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { ROUTINE_ICON_KEYS, ROUTINE_ICON_SET, routineIcon } from "@/components/kiosk/routineIcons";

// Kids → Routines → Chore & reward pictures. Every chore and reward on the
// wall screen shows a picture, so a kid who can't read yet can find theirs
// (family survey, 2026-12-15). HomeHub guesses one from the title
// (api-server lib/kidPictures.ts); a parent can pick another here. A pick
// covers every chore with that title (a daily chore's next copy keeps it).
// Parents only: the server refuses anyone else.

interface Item { kind: "chore" | "reward"; title: string; icon: string; guess: string; chosen: boolean }

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

export function KidPicturesSection({ canEdit }: { canEdit: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/kid-pictures", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the pictures."));
      setItems(((await response.json()) as { items: Item[] }).items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the pictures.");
    }
  }, []);
  useEffect(() => { if (canEdit) void load(); }, [load, canEdit]);

  const pick = async (item: Item, icon: string | null) => {
    const key = `${item.kind}:${item.title}`;
    setBusy(key);
    setError(null);
    try {
      const response = await fetch("/api/kid-pictures", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: item.kind, title: item.title, icon }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save that."));
      setOpen(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that.");
    } finally {
      setBusy(null);
    }
  };

  if (!canEdit) return <p className="text-sm text-muted-foreground">A parent can pick the pictures for chores and rewards.</p>;
  if (items === null) return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;

  const groups: Array<{ kind: Item["kind"]; heading: string }> = [{ kind: "chore", heading: "Chores" }, { kind: "reward", heading: "Rewards" }];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Each chore and reward on the wall screen has a picture, so kids who can't read yet can find theirs. HomeHub picks one from the name; tap one to choose another.
      </p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {items.length === 0 && <p className="text-sm text-muted-foreground">No chores or rewards yet.</p>}
      {groups.map(group => {
        const list = items.filter(item => item.kind === group.kind);
        if (!list.length) return null;
        return (
          <div key={group.kind} className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group.heading}</p>
            <ul className="grid gap-2 sm:grid-cols-2">
              {list.map(item => {
                const key = `${item.kind}:${item.title}`;
                const Icon = routineIcon(item.icon);
                const isOpen = open === key;
                return (
                  <li key={key} className={`rounded-xl border border-border bg-background p-2 ${isOpen ? "sm:col-span-2" : ""}`}>
                    <div className="flex items-center gap-3">
                      <button type="button" onClick={() => setOpen(isOpen ? null : key)} aria-expanded={isOpen}
                        aria-label={`${item.title}: picture ${ROUTINE_ICON_SET[item.icon]?.label ?? item.icon}. Change`}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary hover:bg-primary/15">
                        <Icon className="h-6 w-6" aria-hidden="true" />
                      </button>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{item.title}</span>
                        <span className="block text-xs text-muted-foreground">{item.chosen ? "Picked by a parent" : "Picked from the name"}</span>
                      </span>
                      {busy === key && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
                      {item.chosen && busy !== key && (
                        <button type="button" onClick={() => void pick(item, null)} title="Use the picture from the name" aria-label={`${item.title}: use the picture from the name`}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
                          <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {isOpen && (
                      <div className="mt-2 grid grid-cols-7 gap-1 sm:grid-cols-11" role="group" aria-label={`Pictures for ${item.title}`}>
                        {ROUTINE_ICON_KEYS.map(icon => {
                          const { Icon: Pick, label } = ROUTINE_ICON_SET[icon];
                          return (
                            <button key={icon} type="button" title={label} aria-label={label} aria-pressed={item.icon === icon} disabled={busy !== null}
                              onClick={() => void pick(item, icon)}
                              className={`flex h-10 items-center justify-center rounded-lg ${item.icon === icon ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                              <Pick className="h-5 w-5" aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
