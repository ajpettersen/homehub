import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Loader2, Receipt, RefreshCw, X } from "lucide-react";
import {
  EstimateError,
  PRICES_KEY,
  deletePrice,
  estimateKey,
  formatRange,
  getEstimate,
  getPrices,
  parsePrice,
  refreshEstimate,
  savePrice,
  type EstimateView,
} from "@/lib/groceryEstimateApi";
import { ReceiptScanner } from "./ReceiptScanner";

export interface EstimateLine { name: string; storeId: string | null }

/**
 * What the list will probably cost. Always a range and always called an
 * estimate: no store publishes its prices, so it's the family's own prices
 * plus a guess for the rest. Shows nothing for accounts that can't see costs.
 */
export function GroceryEstimateCard({ listId, lines, signature, stores }: {
  listId: string;
  stores: Array<{ id: string; name: string }>;
  /** Things still to buy, for "add a price". */
  lines: EstimateLine[];
  /** Changes whenever the list does, so the card can say it's out of date. */
  signature: string;
}) {
  const queryClient = useQueryClient();
  const { data: view } = useQuery({ queryKey: estimateKey(listId), queryFn: () => getEstimate(listId), staleTime: 60_000 });
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState(false);

  // Reading is free (it never asks the model), so re-check after every change.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: estimateKey(listId) });
  }, [signature, listId, queryClient]);

  if (!view || (view.itemCount === 0 && !view.estimate)) return null;

  const update = async () => {
    setWorking(true);
    setMessage("");
    try {
      const next = await refreshEstimate(listId);
      queryClient.setQueryData<EstimateView | null>(estimateKey(listId), next);
    } catch (err) {
      setMessage(err instanceof EstimateError ? err.message : "Couldn't work out an estimate. Please try again.");
    } finally {
      setWorking(false);
    }
  };

  const estimate = view.estimate;
  const stale = view.status === "stale";
  // Nothing on the list could be priced: say so, never "About $0".
  const nothingPriced = !!estimate && estimate.knownCount + estimate.guessedCount === 0;

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-3.5" data-testid="grocery-estimate">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Estimated cost</p>
          {nothingPriced ? (
            <p className="mt-0.5 text-sm font-semibold text-foreground">Couldn&rsquo;t estimate this list yet</p>
          ) : estimate ? (
            <p className="mt-0.5 text-xl font-bold text-foreground">{formatRange(estimate.lowCents, estimate.highCents)}</p>
          ) : (
            <p className="mt-0.5 text-sm font-medium text-muted-foreground">See roughly what this list will cost.</p>
          )}
        </div>
        {(!estimate || stale) && (
          <button
            type="button"
            onClick={update}
            disabled={working || view.itemCount === 0}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {estimate ? "Update" : "Estimate"}
          </button>
        )}
      </div>

      {nothingPriced && (
        <p className="mt-1 text-xs text-muted-foreground">
          {stale ? "The list or your prices changed since then. " : ""}
          None of these could be priced. Add a price or scan a receipt below and they&rsquo;ll count.
        </p>
      )}
      {estimate && !nothingPriced && (
        <p className="mt-1 text-xs text-muted-foreground">
          {stale ? "The list or your prices changed since this estimate. " : ""}
          An estimate, not store prices: {estimate.knownCount} from your prices, {estimate.guessedCount} guessed
          {estimate.notIncluded.length > 0 ? `, ${estimate.notIncluded.length} not included` : ""}.
        </p>
      )}
      {message && <p role="alert" className="mt-1.5 text-xs font-semibold text-destructive">{message}</p>}

      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className="mt-1 flex min-h-11 w-full items-center justify-between gap-2 text-left text-xs font-bold text-primary"
      >
        <span>{estimate ? "By store and your prices" : "Your prices"}</span>
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="space-y-4 border-t border-border/60 pt-3">
          {estimate && !nothingPriced && estimate.stores.length > 0 && (
            <ul className="space-y-1.5">
              {estimate.stores.map(store => (
                <li key={store.storeId ?? "any"} className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">
                    {store.storeName} <span className="text-xs text-muted-foreground">({store.itemCount})</span>
                  </span>
                  <span className="shrink-0 font-semibold">{formatRange(store.lowCents, store.highCents)}</span>
                </li>
              ))}
            </ul>
          )}
          {estimate && !nothingPriced && estimate.notIncluded.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Not included (no good guess): {estimate.notIncluded.join(", ")}. Add a price below to count {estimate.notIncluded.length === 1 ? "it" : "them"}.
            </p>
          )}
          <PriceEditor lines={lines} stores={stores} onChanged={() => void queryClient.invalidateQueries({ queryKey: estimateKey(listId) })} />
        </div>
      )}
    </section>
  );
}

/** Type what something costs; the estimate uses it instead of a guess from then on. */
function PriceEditor({ lines, stores, onChanged }: { lines: EstimateLine[]; stores: Array<{ id: string; name: string }>; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const { data: prices } = useQuery({ queryKey: PRICES_KEY, queryFn: getPrices, staleTime: 60_000 });
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const names = [...new Set(lines.map(line => line.name))].sort((a, b) => a.localeCompare(b));
  const chosen = name || names[0] || "";

  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: PRICES_KEY });
    onChanged();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const cents = parsePrice(price);
    if (!chosen) return;
    if (cents === null) {
      setError("Type a price like 3.49.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await savePrice({ name: chosen, storeId: lines.find(line => line.name === chosen)?.storeId ?? null, priceCents: cents });
      setPrice("");
      changed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that price.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setError("");
    try {
      await deletePrice(id);
      changed();
    } catch {
      setError("Couldn't remove that price.");
    }
  };

  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">
        <Receipt className="h-3.5 w-3.5" /> Know a price?
      </p>
      {names.length > 0 ? (
        <form onSubmit={submit} className="flex items-stretch gap-2">
          <select
            value={chosen}
            onChange={event => setName(event.target.value)}
            aria-label="Item"
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-2 text-sm font-medium"
          >
            {names.map(option => <option key={option} value={option}>{option}</option>)}
          </select>
          <div className="flex min-h-11 w-24 shrink-0 items-center rounded-xl border border-border bg-background px-2">
            <span className="text-sm text-muted-foreground">$</span>
            <input
              value={price}
              onChange={event => { setPrice(event.target.value); setError(""); }}
              inputMode="decimal"
              placeholder="3.49"
              aria-label="Price for one"
              className="w-full min-w-0 bg-transparent px-1 text-sm font-medium focus:outline-none"
            />
          </div>
          <button type="submit" disabled={saving} className="min-h-11 shrink-0 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground disabled:opacity-50">
            Save
          </button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">Add something to the list to give it a price.</p>
      )}
      <p className="text-xs text-muted-foreground">The price for one, at the store it's filed under.</p>
      {error && <p role="alert" className="text-xs font-semibold text-destructive">{error}</p>}
      <ReceiptScanner stores={stores} onSaved={changed} />
      {(prices ?? []).length > 0 && (
        <ul className="max-h-48 space-y-1 overflow-y-auto">
          {(prices ?? []).map(saved => (
            <li key={saved.id} className="flex items-center gap-2 rounded-lg bg-muted/40 pl-3 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium capitalize">{saved.item}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{saved.storeName ?? "Any store"}</span>
              <span className="shrink-0 font-semibold">${(saved.priceCents / 100).toFixed(2)}</span>
              <button type="button" onClick={() => void remove(saved.id)} aria-label={`Remove the price for ${saved.item}`} className="flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground hover:text-destructive">
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
