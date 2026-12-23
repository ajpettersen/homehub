import { useState } from "react";
import { Check, Loader2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersonAvatar } from "@/components/PersonAvatar";
import { personStyle } from "@/lib/personColors";
import { FAMILY_ID, sameWho, selectionOf, toggleWho, whoStatus, type WhoChoices } from "@/lib/calendarWho";
import type { CalendarEvent } from "./week";

// The event details sheet's "who it's for", for a household admin: one row of
// chips (Whole family, then the kids, then the parents) and Save. It saves the
// same parent's choice Settings → Calendar & weather does, on every calendar
// the event came from (PUT /api/app/calendar/people with the event's opaque
// `whoKeys`), so it sticks through edits and every repeat, and wins over
// HomeHub's own guess. "Let HomeHub decide" drops it again.

async function errorFrom(response: Response): Promise<string> {
  if (response.status === 404) return "That event isn't on the calendar anymore.";
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? "Couldn't save who that's for.";
}

export function EventWho({ event, who, onSaved }: { event: CalendarEvent; who: WhoChoices; onSaved?: () => Promise<void> | void }) {
  const [saved, setSaved] = useState(() => selectionOf(event.people));
  const [chosen, setChosen] = useState(event.peopleChosen === true);
  const [selection, setSelection] = useState(saved);
  const [busy, setBusy] = useState<"save" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changed = !sameWho(selection, saved);

  const send = async (memberIds: number[] | null) => {
    setBusy(memberIds === null ? "undo" : "save");
    setError(null);
    try {
      const response = await fetch("/api/app/calendar/people", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ whoKeys: event.whoKeys ?? [], memberIds }),
      });
      if (!response.ok) throw new Error(await errorFrom(response));
      if (memberIds !== null) {
        setSaved(memberIds);
        setChosen(true);
      }
      // The week and the sheet show what the server now says (HomeHub's own pick after an undo).
      await onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save who that's for.");
    } finally {
      setBusy(null);
    }
  };

  // Someone on the event who isn't offered here (a pet picked in Settings) stays in `selection`, so saving keeps them.
  const chips = [
    { id: FAMILY_ID, name: "Whole family", color: who.familyColor },
    ...who.people.map(person => ({ id: person.id, name: person.name, color: person.color })),
  ];

  return (
    <div className="flex gap-3">
      {/* As tall as a chip, so the icon sits level with the first row of chips. */}
      <dt className="flex h-11 items-center text-muted-foreground sm:h-10"><Users className="h-4 w-4" aria-label="Who it's for" /></dt>
      <dd className="min-w-0 flex-1 space-y-2">
        <div role="group" aria-label="Who it's for" className="flex flex-wrap gap-1.5">
          {chips.map(chip => {
            const on = selection.includes(chip.id);
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={on}
                disabled={busy !== null}
                onClick={() => setSelection(current => toggleWho(current, chip.id))}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border-2 py-0.5 pl-1 pr-3 text-left text-sm font-semibold transition-[opacity,filter] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-60 sm:min-h-10 ${on ? "border-transparent hover:brightness-95" : "border-border bg-card text-foreground hover:bg-muted"}`}
                // Picked: filled with their colour. Not picked: their picture carries the colour (an outline in a
                // deep colour, like the Family navy, all but vanished on the dark theme).
                style={on ? personStyle(chip.color) : undefined}
              >
                {/* The tick sits on the picture's corner, so picking never changes a chip's width (no re-wrap under a finger). */}
                <span className="relative shrink-0">
                  {chip.id === FAMILY_ID
                    ? <span aria-hidden className={`inline-flex h-7 w-7 items-center justify-center rounded-full ${on ? "ring-2 ring-white/80" : ""}`} style={personStyle(chip.color)}><Users className="h-3.5 w-3.5" /></span>
                    : <PersonAvatar memberId={chip.id} name={chip.name} color={chip.color} decorative className={`h-7 w-7 text-xs font-bold ${on ? "ring-2 ring-white/80" : ""}`} />}
                  {on && (
                    <span aria-hidden className="absolute -bottom-1 -right-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-background text-foreground shadow-sm ring-1 ring-border">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </span>
                <span className="break-words">{chip.name}</span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="min-w-0 flex-1 basis-40 text-xs text-muted-foreground" aria-live="polite">{whoStatus(selection, saved, chosen)}</p>
          {/* "Let HomeHub decide" and Cancel share one spot (the hidden one is `invisible`: no taps, no focus)
              and Save is always there, so the sheet keeps its size, and the chips their place, as you pick. */}
          <span className="ml-auto flex items-center gap-2">
            <span className="grid justify-items-end">
              <span className={`col-start-1 row-start-1 ${chosen && !changed ? "" : "invisible"}`}>
                {/* Right-aligned, so the spinner grows it leftwards and the words stay put. */}
                <Button type="button" variant="link" size="sm" className="h-11 px-1 sm:h-10" disabled={busy !== null || !chosen || changed} onClick={() => void send(null)}>
                  {busy === "undo" && <Loader2 className="h-4 w-4 animate-spin" />} Let HomeHub decide
                </Button>
              </span>
              <span className={`col-start-1 row-start-1 ${changed ? "" : "invisible"}`}>
                <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-10" disabled={busy !== null || !changed} onClick={() => setSelection(saved)}>Cancel</Button>
              </span>
            </span>
            {/* While saving, the spinner sits over the word, so the buttons keep their width and place. */}
            <Button type="button" size="sm" className="relative h-11 px-4 sm:h-10" disabled={busy !== null || !changed} onClick={() => void send(selection)}>
              <span className={busy === "save" ? "opacity-0" : undefined}>Save</span>
              {busy === "save" && <Loader2 className="absolute h-4 w-4 animate-spin" aria-hidden />}
            </Button>
          </span>
        </div>
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </dd>
    </div>
  );
}
