import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, Loader2, Minus, Package, Pencil, Plus, ShoppingCart, Trash2, X } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import {
  SupplyApiError,
  countAfterUse,
  countLabel,
  suppliesApi,
  type ShoppingAdd,
  type SuppliesData,
  type Supply,
  type SupplyInput,
  type SupplySuggestion,
  type SupplyUpdate,
} from "@/lib/maintenanceSupplies";

// Maintenance → Supplies: what the household keeps on hand for upkeep, linked
// to the tasks that use them. Marking a linked task done asks how many are
// left; at the low point it goes on the shopping list (never ordered).
// App only: nothing here reaches the wall screen or Homie.

type Property = { id: string; name: string };

const errorText = (err: unknown, fallback: string) => err instanceof SupplyApiError ? err.message : fallback;

/** Supplies a task at this place can use: this place's and the whole household's. */
export function suppliesForPlace(data: SuppliesData | null, propertyId: string | undefined): Supply[] {
  return (data?.supplies ?? []).filter(s => s.propertyId === null || s.propertyId === propertyId);
}

export function StatusBadge({ supply }: { supply: Supply }) {
  if (supply.status === "out") {
    return <span className="shrink-0 rounded-full bg-destructive px-2 py-0.5 text-[11px] font-bold text-destructive-foreground">Out</span>;
  }
  if (supply.status === "low") {
    return <span className="shrink-0 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-white">Low</span>;
  }
  return null;
}

/** The sentence shown after a count is saved. */
export function supplyNotice(update: SupplyUpdate | undefined): string | null {
  if (!update) return null;
  if ("failed" in update) return "The task is done, but the supply count didn't save. Update it under Supplies.";
  const { supply, shoppingList } = update;
  const left = countLabel(supply.quantity, supply.unit);
  if (shoppingList?.added) return `${supply.name} is ${supply.status === "out" ? "out" : `low (${left} left)`}: added to ${shoppingList.listName}.`;
  if (shoppingList) return `${supply.name} is ${supply.status === "out" ? "out" : `low (${left} left)`}. It's already on ${shoppingList.listName}.`;
  return `${supply.name}: ${left} left.`;
}

/** "Batteries" counted in "batteries": don't say "4 batteries of Batteries". */
const sameAsUnit = (supply: Supply) => {
  const unit = supply.unit.trim().toLowerCase();
  return !!unit && supply.name.toLowerCase().includes(unit.replace(/s$/, ""));
};

// ── the done dialog ───────────────────────────────────────────────────────────

/**
 * "You have about N left. How many now?" Prefilled with N − uses, editable.
 * Done saves the count with the completion; Skip completes without touching it.
 */
export function SupplyDoneDialog({
  open,
  taskTitle,
  supply,
  uses,
  pending,
  error,
  onDone,
  onClose,
}: {
  open: boolean;
  taskTitle: string;
  supply: Supply | null;
  uses: number;
  pending: boolean;
  error: string | null;
  onDone: (count: number | null) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  useEffect(() => {
    if (open && supply) setValue(String(countAfterUse(supply.quantity, uses)));
  }, [open, supply, uses]);
  if (!supply) return null;
  const parsed = /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : null;
  const unit = supply.unit || "left";
  return (
    <AlertDialog open={open} onOpenChange={next => { if (!next && !pending) onClose(); }}>
      <AlertDialogContent className="w-[calc(100%-1.5rem)] max-w-md rounded-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>Mark “{taskTitle}” done</AlertDialogTitle>
          <AlertDialogDescription>
            You have about {countLabel(supply.quantity, supply.unit)}{sameAsUnit(supply) ? "" : ` of ${supply.name}`} left. How many now?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form
          className="space-y-4"
          onSubmit={event => {
            event.preventDefault();
            if (parsed !== null && !pending) onDone(parsed);
          }}
        >
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              aria-label="One fewer"
              disabled={pending || (parsed ?? 0) <= 0}
              onClick={() => setValue(String(Math.max(0, (parsed ?? 0) - 1)))}
              className="flex h-11 w-11 items-center justify-center rounded-xl border-2 border-border hover:border-primary/40 disabled:opacity-40"
            >
              <Minus className="h-4 w-4" />
            </button>
            <label className="flex flex-col items-center">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={9999}
                value={value}
                onChange={event => setValue(event.target.value)}
                disabled={pending}
                aria-label={`How many ${unit} now`}
                data-testid="input-supply-count"
                className="w-24 rounded-xl border-2 border-border bg-background px-3 py-2 text-center text-2xl font-bold focus:border-primary focus:outline-none"
              />
              <span className="mt-1 text-xs font-medium text-muted-foreground">{unit}</span>
            </label>
            <button
              type="button"
              aria-label="One more"
              disabled={pending || (parsed ?? 0) >= 9999}
              onClick={() => setValue(String((parsed ?? 0) + 1))}
              className="flex h-11 w-11 items-center justify-center rounded-xl border-2 border-border hover:border-primary/40 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
          {/* Height kept either way, so the buttons don't jump as the count changes. */}
          <p className="min-h-8 text-center text-xs font-medium text-amber-700 dark:text-amber-400" aria-live="polite">
            {supply.lowPoint !== null && parsed !== null && parsed <= supply.lowPoint && parsed < supply.quantity
              ? "That's at the low point: HomeHub will put it on the shopping list."
              : ""}
          </p>
          {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">{error}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={onClose} disabled={pending} className="min-h-11 rounded-xl px-4 text-sm font-bold text-muted-foreground hover:bg-muted disabled:opacity-50">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onDone(null)}
              disabled={pending}
              data-testid="button-supply-skip"
              className="min-h-11 rounded-xl border-2 border-border px-4 text-sm font-bold hover:bg-muted disabled:opacity-50"
            >
              Skip count
            </button>
            <button
              type="submit"
              disabled={pending || parsed === null}
              data-testid="button-supply-done"
              className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
            >
              {pending && <Loader2 className="h-4 w-4 animate-spin" />} Done
            </button>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── add / edit form ───────────────────────────────────────────────────────────

const inputClass = "w-full rounded-xl border-2 border-border bg-background px-3 py-2 text-sm font-medium focus:border-primary focus:outline-none";
const labelClass = "mb-1 block text-[11px] font-bold uppercase tracking-wider text-muted-foreground";

export function SupplyForm({
  initial,
  properties,
  defaultPropertyId,
  saving,
  error,
  submitLabel,
  onSave,
  onCancel,
}: {
  initial?: Partial<Supply>;
  properties: Property[];
  defaultPropertyId: string | null;
  saving: boolean;
  error: string | null;
  submitLabel: string;
  onSave: (input: SupplyInput) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [partNumber, setPartNumber] = useState(initial?.partNumber ?? "");
  const [quantity, setQuantity] = useState(initial?.quantity === undefined ? "" : String(initial.quantity));
  const [unit, setUnit] = useState(initial?.unit ?? "");
  const [lowPoint, setLowPoint] = useState(initial?.lowPoint === undefined ? "1" : initial.lowPoint === null ? "" : String(initial.lowPoint));
  const [buyLink, setBuyLink] = useState(initial?.buyLink ?? "");
  const [propertyId, setPropertyId] = useState<string>(initial ? (initial.propertyId ?? "") : (defaultPropertyId ?? ""));
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = () => {
    const qty = quantity.trim() === "" ? 0 : Number(quantity);
    const low = lowPoint.trim() === "" ? null : Number(lowPoint);
    if (!name.trim()) return setLocalError("Give the supply a name.");
    if (!Number.isInteger(qty) || qty < 0 || qty > 9999) return setLocalError("How many on hand should be a whole number.");
    if (low !== null && (!Number.isInteger(low) || low < 0 || low > 9999)) return setLocalError("The low point should be a whole number, or empty.");
    setLocalError(null);
    onSave({
      name: name.trim(),
      partNumber: partNumber.trim() || null,
      quantity: qty,
      unit: unit.trim(),
      lowPoint: low,
      buyLink: buyLink.trim() || null,
      propertyId: propertyId || null,
    });
  };

  return (
    <form
      className="space-y-3 rounded-2xl border-2 border-primary/30 bg-card p-4"
      onSubmit={event => { event.preventDefault(); if (!saving) submit(); }}
      data-testid="form-supply"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className={labelClass}>Name</span>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={120} placeholder="Furnace filter" className={inputClass} autoFocus />
        </label>
        <label className="block">
          <span className={labelClass}>Size or part number</span>
          <input value={partNumber} onChange={e => setPartNumber(e.target.value)} maxLength={120} placeholder="16×25×1, MERV 11" className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>For</span>
          <select value={propertyId} onChange={e => setPropertyId(e.target.value)} className={inputClass}>
            <option value="">Whole household</option>
            {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={labelClass}>On hand</span>
            <input type="number" inputMode="numeric" min={0} max={9999} value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="0" className={inputClass} />
          </label>
          <label className="block">
            <span className={labelClass}>Unit</span>
            <input value={unit} onChange={e => setUnit(e.target.value)} maxLength={30} placeholder="filters" className={inputClass} />
          </label>
        </div>
        <label className="block">
          <span className={labelClass}>Low point</span>
          <input type="number" inputMode="numeric" min={0} max={9999} value={lowPoint} onChange={e => setLowPoint(e.target.value)} placeholder="None" className={inputClass} />
          <span className="mt-1 block text-xs text-muted-foreground">At or below this, it goes on the shopping list.</span>
        </label>
        <label className="block sm:col-span-2">
          <span className={labelClass}>Store or product link (optional)</span>
          <input type="url" inputMode="url" value={buyLink} onChange={e => setBuyLink(e.target.value)} maxLength={500} placeholder="https://" className={inputClass} />
        </label>
      </div>
      {(localError || error) && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">{localError ?? error}</p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={saving} className="min-h-11 rounded-xl px-4 text-sm font-bold text-muted-foreground hover:bg-muted">Cancel</button>
        <button type="submit" disabled={saving} className="flex min-h-11 items-center gap-2 rounded-xl bg-foreground px-4 text-sm font-bold text-background disabled:opacity-50">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} {submitLabel}
        </button>
      </div>
    </form>
  );
}

// ── the section ───────────────────────────────────────────────────────────────

export function SuppliesSection({
  data,
  reload,
  property,
  properties,
  tasks,
  onNotice,
}: {
  data: SuppliesData | null;
  reload: () => Promise<void>;
  property: Property;
  properties: Property[];
  tasks: { id: string; title: string }[];
  onNotice: (text: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Supply | null>(null);

  if (!data || data.notReady) return null;
  const shown = suppliesForPlace(data, property.id);
  const usedBy = (supplyId: string) => data.links
    .filter(link => link.supplyId === supplyId)
    .map(link => tasks.find(task => task.id === link.taskId)?.title)
    .filter((title): title is string => !!title);

  const save = async (work: () => Promise<unknown>, after: () => void) => {
    setSaving(true);
    setError(null);
    try {
      await work();
      after();
      await reload();
    } catch (err) {
      setError(errorText(err, "Couldn't save that supply."));
    } finally {
      setSaving(false);
    }
  };

  const nudge = async (supply: Supply, delta: number) => {
    const quantity = Math.max(0, Math.min(9999, supply.quantity + delta));
    if (quantity === supply.quantity) return;
    setBusyId(supply.id);
    setError(null);
    try {
      await suppliesApi(`/maintenance-supplies/${supply.id}`, { method: "PATCH", body: { quantity } });
      await reload();
    } catch (err) {
      setError(errorText(err, "Couldn't change the count."));
    } finally {
      setBusyId(null);
    }
  };

  const addToList = async (supply: Supply) => {
    setBusyId(supply.id);
    setError(null);
    try {
      const { shoppingList } = await suppliesApi<{ shoppingList: ShoppingAdd }>(`/maintenance-supplies/${supply.id}/shopping-list`, { method: "POST" });
      onNotice(shoppingList.added ? `Added ${shoppingList.itemName} to ${shoppingList.listName}.` : `${shoppingList.itemName} is already on ${shoppingList.listName}.`);
    } catch (err) {
      setError(errorText(err, "Couldn't add it to the shopping list."));
    } finally {
      setBusyId(null);
    }
  };

  const performDelete = async () => {
    if (!deleting) return;
    await save(() => suppliesApi(`/maintenance-supplies/${deleting.id}`, { method: "DELETE" }), () => setDeleting(null));
  };

  const placeName = (supply: Supply) => supply.propertyId === null
    ? "Whole household"
    : properties.find(p => p.id === supply.propertyId)?.name ?? "";

  return (
    <section id="supplies" className="space-y-3" aria-labelledby="supplies-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="supplies-heading" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <Package className="h-3.5 w-3.5" /> Supplies ({shown.length})
        </h2>
        {data.canEdit && !adding && (
          <button
            type="button"
            onClick={() => { setAdding(true); setEditingId(null); setError(null); }}
            data-testid="button-add-supply"
            className="flex min-h-10 items-center gap-1.5 rounded-xl border-2 border-border px-3 text-sm font-bold hover:bg-muted"
          >
            <Plus className="h-4 w-4" /> Add supply
          </button>
        )}
      </div>

      {error && !adding && !editingId && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">{error}</p>
      )}

      {adding && (
        <SupplyForm
          properties={properties}
          defaultPropertyId={property.id}
          saving={saving}
          error={error}
          submitLabel="Add supply"
          onCancel={() => { setAdding(false); setError(null); }}
          onSave={input => void save(() => suppliesApi("/maintenance-supplies", { method: "POST", body: input }), () => setAdding(false))}
        />
      )}

      {shown.length === 0 && !adding ? (
        <div className="rounded-2xl border-2 border-dashed border-border bg-card px-4 py-5 text-sm text-muted-foreground">
          Keep count of filters, softener salt and batteries. When you mark a task that uses one done, HomeHub asks how many are left and adds it to the shopping list when you're low.
        </div>
      ) : (
        <ul className="space-y-2">
          {shown.map(supply => editingId === supply.id ? (
            <li key={supply.id}>
              <SupplyForm
                initial={supply}
                properties={properties}
                defaultPropertyId={supply.propertyId}
                saving={saving}
                error={error}
                submitLabel="Save"
                onCancel={() => { setEditingId(null); setError(null); }}
                onSave={input => void save(() => suppliesApi(`/maintenance-supplies/${supply.id}`, { method: "PATCH", body: input }), () => setEditingId(null))}
              />
            </li>
          ) : (
            <li
              key={supply.id}
              data-testid={`supply-${supply.id}`}
              className={`rounded-2xl border-2 bg-card p-3 ${supply.status === "out" ? "border-destructive/40" : supply.status === "low" ? "border-amber-400/60" : "border-border/60"}`}
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="truncate text-sm font-semibold" title={supply.name}>{supply.name}</p>
                    <StatusBadge supply={supply} />
                  </div>
                  {(() => {
                    const detail = [supply.partNumber, placeName(supply), usedBy(supply.id).length ? `Used by ${usedBy(supply.id).join(", ")}` : null].filter(Boolean).join(" · ");
                    return <p className="truncate text-xs text-muted-foreground" title={detail}>{detail}</p>;
                  })()}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {data.canEdit && (
                    <button type="button" aria-label={`One fewer ${supply.name}`} onClick={() => void nudge(supply, -1)} disabled={busyId === supply.id || supply.quantity <= 0}
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-border hover:border-primary/40 disabled:opacity-40">
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <span className="min-w-[4.5rem] text-center text-sm font-bold tabular-nums" aria-live="polite">
                    {countLabel(supply.quantity, supply.unit)}
                  </span>
                  {data.canEdit && (
                    <button type="button" aria-label={`One more ${supply.name}`} onClick={() => void nudge(supply, 1)} disabled={busyId === supply.id || supply.quantity >= 9999}
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-border hover:border-primary/40 disabled:opacity-40">
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {supply.lowPoint !== null && (
                  <span className="text-xs text-muted-foreground">Low at {supply.lowPoint}</span>
                )}
                <span className="flex-1" />
                {data.canEdit && supply.status !== "ok" && (
                  <button type="button" onClick={() => void addToList(supply)} disabled={busyId === supply.id}
                    className="flex min-h-9 items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 text-xs font-bold text-primary hover:bg-primary/20 disabled:opacity-50">
                    <ShoppingCart className="h-3.5 w-3.5" /> Add to shopping list
                  </button>
                )}
                {supply.buyLink && (
                  <a href={supply.buyLink} target="_blank" rel="noopener noreferrer nofollow"
                    className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-bold text-primary hover:bg-primary/10">
                    Where to buy <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {data.canEdit && (
                  <>
                    <button type="button" aria-label={`Edit ${supply.name}`} onClick={() => { setEditingId(supply.id); setAdding(false); setError(null); }}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label={`Delete ${supply.name}`} onClick={() => setDeleting(supply)}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmActionDialog
        open={!!deleting}
        onOpenChange={open => { if (!open && !saving) setDeleting(null); }}
        title="Delete supply"
        description={`Delete “${deleting?.name}”? Tasks that use it stop asking for a count.`}
        confirmLabel="Delete"
        destructive
        pending={saving}
        error={deleting ? error : null}
        onConfirm={performDelete}
      />
    </section>
  );
}

// ── on a task ─────────────────────────────────────────────────────────────────

/** The "Supplies" line in a task's details: which supply it uses and how many, editable. */
export function TaskSupplyControls({
  taskId,
  propertyId,
  data,
  reload,
}: {
  taskId: string;
  propertyId: string;
  data: SuppliesData | null;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!data || data.notReady) return null;
  const link = data.links.find(l => l.taskId === taskId);
  const choices = suppliesForPlace(data, propertyId);
  const linked = link ? data.supplies.find(s => s.id === link.supplyId) : undefined;
  if (!data.canEdit && !linked) return null;

  const setLink = async (supplyId: string | null, uses: number) => {
    setBusy(true);
    setError(null);
    try {
      await suppliesApi(`/maintenance-tasks/${taskId}/supply`, { method: "PUT", body: { supplyId, uses } });
      await reload();
    } catch (err) {
      setError(errorText(err, "Couldn't change the supply."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div onClick={e => e.stopPropagation()}>
      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Uses supply</p>
      {!data.canEdit && linked ? (
        <p className="text-sm">{link!.uses} × {linked.name} ({countLabel(linked.quantity, linked.unit)} left)</p>
      ) : choices.length === 0 ? (
        <p className="text-xs text-muted-foreground">Add a supply under Supplies below to count what this task uses.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={link?.supplyId ?? ""}
            disabled={busy}
            aria-label="Supply this task uses"
            onChange={event => void setLink(event.target.value || null, link?.uses ?? 1)}
            className="min-h-9 max-w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-bold focus:border-primary focus:outline-none"
          >
            <option value="">None</option>
            {choices.map(s => <option key={s.id} value={s.id}>{s.name}{s.partNumber ? ` (${s.partNumber})` : ""}</option>)}
          </select>
          {link && (
            <label className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              uses
              <select
                value={link.uses}
                disabled={busy}
                aria-label="How many each time"
                onChange={event => void setLink(link.supplyId, Number(event.target.value))}
                className="min-h-9 rounded-lg border border-border bg-background px-2 py-1.5 text-xs font-bold focus:border-primary focus:outline-none"
              >
                {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
              </select>
              each time{linked ? ` · ${countLabel(linked.quantity, linked.unit)} left` : ""}
            </label>
          )}
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}

/**
 * "Track filters for this?" on a task that obviously uses a supply. Track asks
 * how many there are now (or links the supply already kept); No thanks hides it
 * for good.
 */
export function SupplySuggestionPrompt({
  suggestion,
  propertyId,
  reload,
}: {
  suggestion: SupplySuggestion;
  propertyId: string;
  reload: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [count, setCount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
    } catch (err) {
      setError(errorText(err, "Couldn't save that."));
      setBusy(false);
    }
  };

  const track = () => {
    if (suggestion.existingSupplyId) {
      void run(() => suppliesApi(`/maintenance-tasks/${suggestion.taskId}/supply`, { method: "PUT", body: { supplyId: suggestion.existingSupplyId, uses: suggestion.uses } }));
    } else setAsking(true);
  };

  const parsed = /^\d{1,4}$/.test(count.trim()) ? Number(count.trim()) : null;
  const unit = suggestion.unit;
  let body: ReactNode;
  if (asking) {
    body = (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={event => {
          event.preventDefault();
          if (parsed === null || busy) return;
          void run(() => suppliesApi("/maintenance-supplies", {
            method: "POST",
            body: { name: suggestion.name, unit, quantity: parsed, lowPoint: 1, propertyId, taskId: suggestion.taskId, uses: suggestion.uses },
          }));
        }}
      >
        <label className="flex items-center gap-2 text-xs font-medium">
          How many do you have?
          <input
            type="number" inputMode="numeric" min={0} max={9999} value={count} autoFocus
            onChange={e => setCount(e.target.value)}
            aria-label={`How many ${unit} you have`}
            className="w-20 rounded-lg border border-border bg-background px-2 py-1.5 text-sm font-bold focus:border-primary focus:outline-none"
          />
          {unit}
        </label>
        <button type="submit" disabled={busy || parsed === null} className="flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground disabled:opacity-50">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
        </button>
        <button type="button" onClick={() => setAsking(false)} disabled={busy} className="min-h-9 rounded-lg px-2 text-xs font-bold text-muted-foreground hover:bg-muted">Cancel</button>
      </form>
    );
  } else {
    body = (
      <div className="flex items-center gap-2">
        <Package className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-xs font-medium">Count {unit} for this? <span className="text-muted-foreground">({suggestion.name})</span></span>
        <button type="button" onClick={track} disabled={busy} data-testid={`button-track-supply-${suggestion.taskId}`}
          className="flex min-h-9 items-center gap-1.5 rounded-lg bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20 disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Track it
        </button>
        <button type="button" aria-label="No thanks" disabled={busy}
          onClick={() => void run(() => suppliesApi(`/maintenance-tasks/${suggestion.taskId}/supply-suggestion/dismiss`, { method: "POST" }))}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }
  return (
    <div className="border-t border-border/50 bg-primary/5 px-4 py-2" onClick={e => e.stopPropagation()}>
      {body}
      {error && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}
