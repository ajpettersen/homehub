import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Heart, Loader2 } from "lucide-react";
import { defaultPartners, monthDay } from "@/lib/familyDates";

// The couple's wedding anniversary (People → Your family): one per household,
// linked to the two parents (GET/PUT /api/household/anniversary, migration
// 0122). Everyone in the family sees it; only a parent edits it.

export interface AnniversaryData { date: string | null; partners: Array<{ id: string; name: string }>; canEdit: boolean }
const KEY = ["household-anniversary"] as const;

async function readAnniversary(): Promise<AnniversaryData> {
  const response = await fetch("/api/household/anniversary", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return await response.json() as AnniversaryData;
}

export function useAnniversary() {
  return useQuery({ queryKey: KEY, queryFn: readAnniversary, retry: false });
}

export function AnniversaryEditor({ state, parents }: { state: ReturnType<typeof useAnniversary>; parents: Array<{ id: string | number; name: string }> }) {
  const queryClient = useQueryClient();
  const data = state.data;
  const parentIds = parents.map(parent => String(parent.id));
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState("");
  const [pair, setPair] = useState<[string, string]>(["", ""]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!editing) return;
    setDate(data?.date ?? "");
    setPair(defaultPartners((data?.partners ?? []).map(partner => partner.id), parentIds));
    // Only when the form opens.
  }, [editing]);

  // Before migration 0122, or for an account that can't read it: nothing here.
  if (!data) return null;
  const label = monthDay(data.date);
  if (!label && !data.canEdit) return null;
  if (parents.length < 2 && !label) return null;

  const send = async (body: unknown) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/household/anniversary", {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null) as (AnniversaryData & { error?: string }) | null;
      if (!response.ok || !result) throw new Error(result?.error ?? "That didn't save. Try again.");
      queryClient.setQueryData(KEY, result);
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send({ date, partnerIds: pair });
  };
  const names = data.partners.map(partner => partner.name.split(" ")[0]).join(" and ");

  const fieldLabel = "text-xs font-bold uppercase tracking-wider text-muted-foreground";
  const fieldBox = "mt-1 block min-h-11 w-full rounded-xl border-2 border-border bg-background px-4 text-sm font-medium normal-case tracking-normal text-foreground focus:border-primary focus:outline-none";

  return (
    <div className="@container mt-4 rounded-2xl border border-card-border bg-card p-4 text-card-foreground shadow-sm" data-testid="anniversary">
      <div className="flex items-center gap-3.5">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Heart className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-bold leading-tight">
            Anniversary{label ? <span className="font-medium">: {label}</span> : null}
          </p>
          {(names || !label) && <p className="mt-0.5 truncate text-xs text-muted-foreground">{label ? names : "Not set yet"}</p>}
        </div>
        {data.canEdit && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="min-h-11 shrink-0 rounded-xl px-3 text-sm font-bold text-primary hover:bg-primary/10">
            {label ? "Change" : "Add"}
          </button>
        )}
      </div>
      {editing && (
        <form onSubmit={submit} className="mt-4 grid gap-3 @lg:grid-cols-[11rem_1fr_1fr]">
          <label className={fieldLabel}>
            Wedding date
            <input type="date" required value={date} max={new Date().toISOString().slice(0, 10)} onChange={event => setDate(event.target.value)}
              className={fieldBox} />
          </label>
          {[0, 1].map(index => (
            <label key={index} className={fieldLabel}>
              {index === 0 ? "Parent" : "And"}
              <span className="relative block">
                <select value={pair[index]} onChange={event => setPair(current => index === 0 ? [event.target.value, current[1]] : [current[0], event.target.value])}
                  className={`${fieldBox} appearance-none truncate pr-10`}>
                  {parents.map(parent => <option key={parent.id} value={String(parent.id)}>{parent.name}</option>)}
                </select>
                <ChevronDown className="pointer-events-none absolute right-4 top-1/2 mt-0.5 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" aria-hidden="true" />
              </span>
            </label>
          ))}
          <p className="text-xs text-muted-foreground @lg:col-span-3">Shows on both your profiles. The wall screen says when it's coming, never which year.</p>
          {pair[0] && pair[0] === pair[1] && <p className="text-xs font-medium text-destructive @lg:col-span-3">Pick two different people.</p>}
          <div className="flex flex-wrap gap-2 @lg:col-span-3">
            <button type="submit" disabled={busy || !date || !pair[0] || !pair[1] || pair[0] === pair[1]}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}Save
            </button>
            <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(""); }} className="min-h-11 rounded-xl border-2 border-border px-5 text-sm font-bold text-foreground hover:bg-muted">Cancel</button>
            {data.date && (
              <button type="button" disabled={busy} onClick={() => void send({ date: null })} className="min-h-11 rounded-xl px-4 text-sm font-bold text-muted-foreground hover:bg-muted hover:text-foreground">Remove</button>
            )}
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-sm font-medium text-destructive" role="alert">{error}</p>}
    </div>
  );
}
