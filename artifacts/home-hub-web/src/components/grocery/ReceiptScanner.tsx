import { useRef, useState } from "react";
import { Camera, ImagePlus, Loader2 } from "lucide-react";
import { readImage } from "@/components/meals/ImagePicker";
import { parsePrice, readReceipt, saveReceiptPrices } from "@/lib/groceryEstimateApi";
import { ANY_STORE } from "./StoreTabs";

interface Row { id: number; keep: boolean; name: string; price: string }

/**
 * Prices from a receipt photo. The photo is read once and not kept; a parent
 * checks every line (untick, rename, fix a price) before anything is saved,
 * and only item names and prices are saved.
 */
export function ReceiptScanner({ stores, onSaved }: { stores: Array<{ id: string; name: string }>; onSaved: () => void }) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"" | "reading" | "saving">("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [storeId, setStoreId] = useState<string>("");
  const [boughtOn, setBoughtOn] = useState<string | null>(null);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy("reading");
    setError("");
    setDone("");
    try {
      const image = await readImage(file);
      const reading = await readReceipt(image.dataUrl);
      setRows(reading.lines.map((line, index) => ({ id: index, keep: true, name: line.name, price: (line.priceCents / 100).toFixed(2) })));
      setStoreId(reading.storeId ?? "");
      setBoughtOn(reading.boughtOn);
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't read that receipt. Please try again.");
    } finally {
      setBusy("");
    }
  };

  const change = (id: number, patch: Partial<Row>) => setRows(current => current?.map(row => row.id === id ? { ...row, ...patch } : row) ?? null);
  const kept = (rows ?? []).filter(row => row.keep);

  const save = async () => {
    const lines: Array<{ name: string; priceCents: number }> = [];
    for (const row of kept) {
      const cents = parsePrice(row.price);
      if (!row.name.trim() || cents === null) {
        setError(`Check the line "${row.name.trim() || "with no name"}": it needs a name and a price like 3.49.`);
        return;
      }
      lines.push({ name: row.name.trim(), priceCents: cents });
    }
    if (lines.length === 0) return;
    setBusy("saving");
    setError("");
    try {
      const saved = await saveReceiptPrices({ storeId: storeId || null, boughtOn, lines });
      setRows(null);
      setDone(`Saved ${saved} price${saved === 1 ? "" : "s"}.`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save those prices.");
    } finally {
      setBusy("");
    }
  };

  if (rows) {
    return (
      <div className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-3" data-testid="receipt-review">
        <div>
          <p className="text-sm font-bold">Check these prices</p>
          <p className="text-xs text-muted-foreground">Untick anything wrong. Only the names and prices are saved; the photo isn't kept.</p>
        </div>
        <label className="block text-xs font-bold text-muted-foreground">
          Store
          <select value={storeId} onChange={event => setStoreId(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-border bg-background px-2 text-sm font-medium text-foreground">
            <option value="">{ANY_STORE}</option>
            {stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
          </select>
        </label>
        <ul className="space-y-1.5">
          {rows.map(row => (
            <li key={row.id} className={`flex items-center gap-2 ${row.keep ? "" : "opacity-50"}`}>
              <input
                type="checkbox"
                checked={row.keep}
                onChange={event => change(row.id, { keep: event.target.checked })}
                aria-label={`Keep ${row.name}`}
                className="h-6 w-6 shrink-0 accent-[hsl(var(--primary))]"
              />
              <input
                value={row.name}
                onChange={event => change(row.id, { name: event.target.value })}
                aria-label="Item"
                maxLength={60}
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-sm font-medium"
              />
              <div className="flex min-h-11 w-24 shrink-0 items-center rounded-xl border border-border bg-background px-2">
                <span className="text-sm text-muted-foreground">$</span>
                <input
                  value={row.price}
                  onChange={event => change(row.id, { price: event.target.value })}
                  inputMode="decimal"
                  aria-label={`Price for one ${row.name}`}
                  className="w-full min-w-0 bg-transparent px-1 text-sm font-medium focus:outline-none"
                />
              </div>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="text-xs font-semibold text-destructive">{error}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={() => { setRows(null); setError(""); }} className="min-h-11 flex-1 rounded-xl border-2 border-border text-sm font-bold hover:bg-muted">
            Cancel
          </button>
          <button type="button" onClick={() => void save()} disabled={busy === "saving" || kept.length === 0} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-bold text-primary-foreground disabled:opacity-50">
            {busy === "saving" && <Loader2 className="h-4 w-4 animate-spin" />}
            Save {kept.length} price{kept.length === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <button type="button" disabled={busy !== ""} onClick={() => cameraRef.current?.click()} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-primary/30 text-sm font-bold text-primary hover:bg-primary/5 disabled:opacity-50">
          {busy === "reading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
          {busy === "reading" ? "Reading the receipt…" : "Scan a receipt"}
        </button>
        <button type="button" disabled={busy !== ""} onClick={() => libraryRef.current?.click()} aria-label="Choose a receipt photo" className="flex min-h-11 w-12 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted disabled:opacity-50">
          <ImagePlus className="h-4 w-4" />
        </button>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={event => { void pick(event.target.files?.[0]); event.target.value = ""; }} />
      <input ref={libraryRef} type="file" accept="image/*" className="hidden" data-testid="receipt-file" onChange={event => { void pick(event.target.files?.[0]); event.target.value = ""; }} />
      <p className="text-xs text-muted-foreground">Reads the item prices so estimates get closer. You check them first; the photo isn't kept.</p>
      {error && <p role="alert" className="text-xs font-semibold text-destructive">{error}</p>}
      {done && <p role="status" className="text-xs font-semibold text-primary">{done}</p>}
    </div>
  );
}
