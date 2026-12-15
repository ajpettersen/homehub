import { useCallback, useState, type ReactNode } from "react";
import { Loader2, Moon } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { BabysitterInfoData, ShownMode, ShownRequest, SitterTonight } from "./BabysitterInfo";

// Sitter mode check-in (AJ, 2026-12-15): what's different tonight, asked the
// moment a parent turns sitter mode on (Home's switch, People → Babysitter
// info, Settings → Wall screen). Every field is optional; "Skip" turns it on
// with no notes. It opens with last time's answers, which the server keeps
// only as defaults. The wall screen's Sitter tab shows the notes while sitter
// mode is on, and the server wipes them when it goes off.

type BedtimeKind = "none" | "time" | "flexible";
interface BedtimeForm { kind: BedtimeKind; time: string }
interface FormState {
  bedtimes: Record<string, BedtimeForm>;
  screenChoice: string | null;
  screenNote: string;
  food: string;
  where: string;
  homeAt: string;
  notes: string;
}

function formFrom(tonight: SitterTonight | null, kids: BabysitterInfoData["kids"]): FormState {
  const byId = new Map((tonight?.bedtimes ?? []).map(bedtime => [bedtime.memberId, bedtime]));
  const bedtimes: Record<string, BedtimeForm> = {};
  for (const kid of kids) {
    const saved = byId.get(kid.id);
    bedtimes[kid.id] = saved?.flexible ? { kind: "flexible", time: "" }
      : saved?.time ? { kind: "time", time: saved.time }
        : { kind: "none", time: "" };
  }
  return {
    bedtimes,
    screenChoice: tonight?.screenChoice ?? null,
    screenNote: tonight?.screenNote ?? "",
    food: tonight?.food ?? "",
    where: tonight?.where ?? "",
    homeAt: tonight?.homeAt ?? "",
    notes: tonight?.notes ?? "",
  };
}

function formToTonight(form: FormState): SitterTonight {
  return {
    bedtimes: Object.entries(form.bedtimes).flatMap(([memberId, bedtime]): SitterTonight["bedtimes"] => {
      if (bedtime.kind === "flexible") return [{ memberId, time: null, flexible: true }];
      if (bedtime.kind === "time" && bedtime.time) return [{ memberId, time: bedtime.time, flexible: false }];
      return [];
    }),
    screenChoice: form.screenChoice,
    screenNote: form.screenNote.trim(),
    food: form.food.trim(),
    where: form.where.trim(),
    homeAt: form.homeAt || null,
    notes: form.notes.trim(),
  };
}

function isBlank(form: FormState): boolean {
  const tonight = formToTonight(form);
  return !tonight.bedtimes.length && !tonight.screenChoice && !tonight.screenNote && !tonight.food && !tonight.where && !tonight.homeAt && !tonight.notes;
}

const FIELD_BASE = "rounded-xl border border-border bg-background text-base text-foreground placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 sm:text-sm dark:[color-scheme:dark]";
const FIELD = `w-full px-3 py-2.5 ${FIELD_BASE}`;
// Textareas grow with what's typed (from their minimum to a cap, then scroll),
// so a filled-in note from last time is never cut off mid-line.
const TEXTAREA = `${FIELD} resize-none [field-sizing:content] max-h-48`;
const LABEL = "mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground";

function Chip({ active, onClick, children, label }: { active: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} aria-label={label}
      className={`inline-flex min-h-11 items-center rounded-full sm:min-h-10 border px-3.5 text-sm font-semibold transition-colors ${
        active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted"
      }`}>
      {children}
    </button>
  );
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

export function SitterCheckInDialog({ data, purpose, open, busy, error, onSave, onSkip, onClose }: {
  data: BabysitterInfoData;
  /** "turn-on": asked while turning sitter mode on. "edit": changing tonight's notes while it's on. */
  purpose: "turn-on" | "edit";
  open: boolean;
  busy: boolean;
  error: string | null;
  onSave: (tonight: SitterTonight) => void;
  onSkip: () => void;
  onClose: () => void;
}) {
  // Editing: tonight's notes, or last time's when there are none yet (after a Skip).
  const start = purpose === "edit" && data.tonight ? data.tonight : data.tonightDefaults;
  const [form, setForm] = useState<FormState>(() => formFrom(start, data.kids));
  const [cleared, setCleared] = useState(false);
  const fromLastTime = !cleared && !(purpose === "edit" && data.tonight) && !!data.tonightDefaults;
  const max = data.tonightLimits?.textChars ?? 300;
  const update = (patch: Partial<FormState>) => setForm(current => ({ ...current, ...patch }));
  const setBedtime = (id: string, patch: Partial<BedtimeForm>) => setForm(current => ({
    ...current, bedtimes: { ...current.bedtimes, [id]: { ...current.bedtimes[id], ...patch } },
  }));

  return (
    <Dialog open={open} onOpenChange={value => { if (!value && !busy) onClose(); }}>
      <DialogContent
        data-testid="dialog-sitter-checkin"
        // Phones: a full-height sheet. Larger screens: a centred dialog.
        className="flex flex-col gap-0 overflow-hidden p-0 focus:outline-none max-sm:inset-0 max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:[&>button:last-child]:top-[max(0.75rem,env(safe-area-inset-top))] sm:max-h-[min(48rem,calc(100dvh-2rem))] sm:max-w-xl sm:p-0"
        onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true }); }}
      >
        <header className="shrink-0 border-b border-border/70 px-4 pb-3 pt-[max(1rem,env(safe-area-inset-top))] pr-14 sm:px-6 sm:pt-5">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            <Moon className="h-3.5 w-3.5" aria-hidden /> Sitter mode
          </p>
          <DialogTitle className="mt-1 text-2xl">Anything different tonight?</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            It shows on the wall screen&rsquo;s Sitter tab until sitter mode goes off. Everything is optional.
          </p>
          {fromLastTime && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              Filled in from last time.
              <button type="button" onClick={() => { setForm(formFrom(null, data.kids)); setCleared(true); }} className="font-semibold text-primary hover:underline">Clear all</button>
            </p>
          )}
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain scroll-py-4 px-4 py-4 sm:px-6">
          {data.kids.length > 0 && (
            <fieldset>
              <legend className={LABEL}>Bedtime tonight</legend>
              <div className="space-y-2">
                {data.kids.map(kid => {
                  const bedtime = form.bedtimes[kid.id] ?? { kind: "none", time: "" };
                  const name = firstName(kid.name);
                  return (
                    <div key={kid.id} className="flex items-center gap-2 rounded-xl border border-border/70 bg-card py-1.5 pl-3 pr-1.5">
                      <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{name}</span>
                      <input
                        type="time"
                        step={300}
                        aria-label={`${name}'s bedtime`}
                        value={bedtime.kind === "time" ? bedtime.time : ""}
                        onChange={event => setBedtime(kid.id, event.target.value ? { kind: "time", time: event.target.value } : { kind: "none", time: "" })}
                        className={`${FIELD_BASE} w-[8.25rem] shrink-0 px-2.5 py-2 ${bedtime.kind === "flexible" ? "opacity-50" : ""}`}
                      />
                      <Chip active={bedtime.kind === "flexible"} label={`${name}'s bedtime is flexible`}
                        onClick={() => setBedtime(kid.id, bedtime.kind === "flexible" ? { kind: "none", time: "" } : { kind: "flexible", time: "" })}>
                        Flexible
                      </Chip>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          )}

          <fieldset>
            <legend className={LABEL}>Screen time tonight</legend>
            <div className="mb-2 flex flex-wrap gap-2">
              {data.screenChoices.map(choice => (
                <Chip key={choice.key} active={form.screenChoice === choice.key}
                  onClick={() => update({ screenChoice: form.screenChoice === choice.key ? null : choice.key })}>
                  {choice.label}
                </Chip>
              ))}
            </div>
            <input type="text" value={form.screenNote} maxLength={max} onChange={event => update({ screenNote: event.target.value })}
              aria-label="Screen time note" placeholder="Anything else? e.g. Only after pajamas" className={FIELD} />
          </fieldset>

          <div>
            <label htmlFor="sitter-food" className={LABEL}>Snacks &amp; dinner</label>
            <textarea id="sitter-food" rows={2} value={form.food} maxLength={max} onChange={event => update({ food: event.target.value })}
              placeholder="e.g. Pizza in the freezer, 425° for 15 min. Popcorn is fine." className={`${TEXTAREA} min-h-[4.75rem]`} />
          </div>

          <div className="grid gap-3 sm:grid-cols-[1fr_9.5rem]">
            <div>
              <label htmlFor="sitter-where" className={LABEL}>Where we&rsquo;ll be</label>
              <input id="sitter-where" type="text" value={form.where} maxLength={max} onChange={event => update({ where: event.target.value })}
                placeholder="e.g. Dinner downtown, phones on" className={FIELD} />
            </div>
            <div>
              <label htmlFor="sitter-home" className={LABEL}>Home by</label>
              <input id="sitter-home" type="time" step={300} value={form.homeAt} onChange={event => update({ homeAt: event.target.value })} className={FIELD} />
            </div>
          </div>

          <div>
            <label htmlFor="sitter-notes" className={LABEL}>Anything else tonight</label>
            <textarea id="sitter-notes" rows={3} value={form.notes} maxLength={max} onChange={event => update({ notes: event.target.value })}
              placeholder="e.g. Loose tooth, so gentle brushing. Dog goes out at 9." className={`${TEXTAREA} min-h-[6.25rem]`} />
          </div>
        </div>

        <footer className="shrink-0 space-y-2 border-t border-border/70 bg-background px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6 sm:pb-5">
          {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
          <div className="flex gap-2 sm:justify-end">
            <button type="button" disabled={busy} onClick={purpose === "turn-on" ? onSkip : onClose} data-testid="button-sitter-skip"
              className="min-h-11 shrink-0 rounded-xl border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted disabled:opacity-60">
              {purpose === "turn-on" ? "Skip" : "Cancel"}
            </button>
            <button type="button" disabled={busy || (purpose === "edit" && isBlank(form) && !data.tonight)} onClick={() => onSave(formToTonight(form))}
              data-testid="button-sitter-save"
              className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-center sm:flex-none text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-60">
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {purpose === "turn-on" ? "Save & turn on sitter mode" : "Save tonight’s notes"}
            </button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Turning sitter mode on through the check-in. `turnOn(mode, until)` opens
 * the pop-up (or, before migration 0125, just turns it on); `editTonight()`
 * opens it for tonight's notes while it's on. Render `dialog` somewhere.
 */
export function useSitterCheckIn({ data, setShown, saveTonight }: {
  data: BabysitterInfoData | null;
  setShown: (mode: ShownMode, until?: Date) => Promise<unknown>;
  saveTonight: (tonight: SitterTonight, shown?: ShownRequest) => Promise<unknown>;
}) {
  const [pending, setPending] = useState<{ purpose: "turn-on" | "edit"; shown: ShownRequest | null; key: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const turnOn = useCallback(async (mode: "on" | "until", until?: Date) => {
    const shown: ShownRequest = mode === "until" && until ? { mode: "until", until } : { mode: "on" };
    if (!data?.tonightReady) {
      await setShown(shown.mode, shown.mode === "until" ? shown.until : undefined);
      return;
    }
    setError(null);
    setPending({ purpose: "turn-on", shown, key: Date.now() });
  }, [data?.tonightReady, setShown]);

  const editTonight = useCallback(() => {
    setError(null);
    setPending({ purpose: "edit", shown: null, key: Date.now() });
  }, []);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setPending(null);
    } catch (err) {
      setError((err as Error).message || "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const dialog = data && pending ? (
    <SitterCheckInDialog
      key={pending.key}
      data={data}
      purpose={pending.purpose}
      open
      busy={busy}
      error={error}
      onSave={tonight => void run(() => saveTonight(tonight, pending.shown ?? undefined))}
      onSkip={() => void run(() => {
        const shown = pending.shown ?? { mode: "on" as const };
        return setShown(shown.mode, shown.mode === "until" ? shown.until : undefined);
      })}
      onClose={() => setPending(null)}
    />
  ) : null;

  return { turnOn, editTonight, dialog, open: !!pending };
}

/** A one-line summary of tonight's notes for the app ("2 bedtimes · dinner · home by 11 PM"). */
export function tonightSummary(tonight: SitterTonight | null): string | null {
  if (!tonight) return null;
  const parts: string[] = [];
  if (tonight.bedtimes.length) parts.push(tonight.bedtimes.length === 1 ? "1 bedtime" : `${tonight.bedtimes.length} bedtimes`);
  if (tonight.screenChoice || tonight.screenNote) parts.push("screen time");
  if (tonight.food) parts.push("food");
  if (tonight.where) parts.push("where you'll be");
  if (tonight.homeAt) {
    const [hours, minutes] = tonight.homeAt.split(":").map(Number);
    const at = new Date(); at.setHours(hours, minutes, 0, 0);
    parts.push(`home by ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
  }
  if (tonight.notes) parts.push("notes");
  return parts.length ? parts.join(" · ") : null;
}
