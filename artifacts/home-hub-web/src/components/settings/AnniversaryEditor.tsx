import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Heart, Loader2 } from "lucide-react";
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

  return (
    <div className="mt-4 rounded-2xl border border-border bg-card p-4" data-testid="anniversary">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Heart className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-bold">Anniversary</span>
          {label ? <span className="text-foreground">: {label}{names ? ` · ${names}` : ""}</span> : <span className="text-muted-foreground"> · not set</span>}
        </p>
        {data.canEdit && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="min-h-10 rounded-xl px-3 text-sm font-bold text-primary hover:bg-primary/10">
            {label ? "Change" : "Add"}
          </button>
        )}
      </div>
      {editing && (
        <form onSubmit={submit} className="mt-3 grid gap-2 sm:grid-cols-[11rem_1fr_1fr]">
          <label className="text-xs font-bold text-muted-foreground">
            Wedding date
            <input type="date" required value={date} max={new Date().toISOString().slice(0, 10)} onChange={event => setDate(event.target.value)}
              className="mt-1 block min-h-11 w-full rounded-xl border-2 border-border bg-background px-3 text-sm font-medium text-foreground focus:border-primary focus:outline-none" />
          </label>
          {[0, 1].map(index => (
            <label key={index} className="text-xs font-bold text-muted-foreground">
              {index === 0 ? "Parent" : "And"}
              <select value={pair[index]} onChange={event => setPair(current => index === 0 ? [event.target.value, current[1]] : [current[0], event.target.value])}
                className="mt-1 block min-h-11 w-full rounded-xl border-2 border-border bg-background px-3 text-sm font-medium text-foreground focus:border-primary focus:outline-none">
                {parents.map(parent => <option key={parent.id} value={String(parent.id)}>{parent.name}</option>)}
              </select>
            </label>
          ))}
          <p className="text-xs text-muted-foreground sm:col-span-3">Shows on both your profiles. The wall screen says when it's coming, never which year.</p>
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <button type="submit" disabled={busy || !date || !pair[0] || !pair[1] || pair[0] === pair[1]}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}Save
            </button>
            <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(""); }} className="min-h-11 rounded-xl border border-border px-4 text-sm font-bold hover:bg-muted">Cancel</button>
            {data.date && (
              <button type="button" disabled={busy} onClick={() => void send({ date: null })} className="min-h-11 rounded-xl px-4 text-sm font-bold text-muted-foreground hover:bg-muted hover:text-foreground">Remove</button>
            )}
          </div>
          {pair[0] && pair[0] === pair[1] && <p className="text-xs font-medium text-destructive sm:col-span-3">Pick two different people.</p>}
        </form>
      )}
      {error && <p className="mt-2 text-sm font-medium text-destructive" role="alert">{error}</p>}
    </div>
  );
}
