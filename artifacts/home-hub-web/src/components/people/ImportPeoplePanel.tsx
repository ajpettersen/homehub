import React, { useMemo, useState } from "react";
import { FileUp, X } from "lucide-react";
import { parseContacts, type ImportedContact } from "@/lib/contactImport";
import { CATEGORY_LABELS, CATEGORY_ORDER, type PersonCategory } from "./categories";

// Add many people at once: paste a list ("Jane Smith, 612-555-0101" per line)
// or pick a contact card file (.vcf) exported from a phone. The file is read
// here in the browser; only the rows left ticked are sent to HomeHub.

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 100;

export function ImportPeoplePanel({ onClose, onAdded }: { onClose: () => void; onAdded: () => Promise<unknown> }) {
  const [text, setText] = useState("");
  const [category, setCategory] = useState<PersonCategory>("neighbor");
  const [skipped, setSkipped] = useState<Set<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const rows: ImportedContact[] = useMemo(() => parseContacts(text), [text]);
  const chosen = rows.filter((_, index) => !skipped.has(index));

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setMessage(null);
    if (file.size > MAX_FILE_BYTES) { setMessage({ error: true, text: "That file is too big. Export just the contacts you want." }); return; }
    setText(await file.text());
    setSkipped(new Set());
  };

  const submit = async () => {
    if (chosen.length === 0) return;
    if (chosen.length > MAX_ROWS) { setMessage({ error: true, text: `Add at most ${MAX_ROWS} people at a time.` }); return; }
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/people/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, people: chosen }),
      });
      const body = await response.json().catch(() => null) as { added?: unknown[]; skipped?: number; error?: string } | null;
      if (!response.ok || !body?.added) throw new Error(body?.error ?? "Couldn't add those people.");
      await onAdded();
      const already = body.skipped ? ` (${body.skipped} already saved)` : "";
      setMessage({ error: false, text: `Added ${body.added.length} to ${CATEGORY_LABELS[category]}${already}.` });
      setText("");
      setSkipped(new Set());
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border-2 border-primary/20 bg-card p-5 shadow-sm" aria-labelledby="import-people-title">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 id="import-people-title" className="font-serif text-xl font-bold">Import a list</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Paste names and numbers, one person per line, or pick a contact card file (.vcf) from your phone.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close import" className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>
      </div>

      <textarea
        aria-label="Names and phone numbers"
        rows={5}
        value={text}
        onChange={event => { setText(event.target.value); setSkipped(new Set()); setMessage(null); }}
        placeholder={"Jane Smith, 612-555-0101\nBob & Sue Larson (612) 555-0102"}
        className="w-full resize-y rounded-xl border border-border bg-background px-3.5 py-2.5 font-mono text-sm outline-none focus:border-primary"
      />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm font-bold hover:bg-muted">
          <FileUp className="h-4 w-4" /> Choose a contact file
          <input type="file" accept=".vcf,.vcard,text/vcard,text/x-vcard,.txt,.csv,text/plain,text/csv" className="sr-only" onChange={event => { void readFile(event.target.files?.[0]); event.target.value = ""; }} />
        </label>
        <label className="flex items-center gap-2 text-sm font-semibold">
          Add to
          <select value={category} onChange={event => setCategory(event.target.value as PersonCategory)} className="rounded-xl border border-border bg-background px-3 py-2 text-sm">
            {CATEGORY_ORDER.map(option => <option key={option} value={option}>{CATEGORY_LABELS[option]}</option>)}
          </select>
        </label>
      </div>

      {rows.length > 0 && (
        <div className="mt-4">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Found {rows.length}. Untick anyone to leave out.</p>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {rows.map((row, index) => (
              <li key={index}>
                <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={!skipped.has(index)}
                    onChange={() => setSkipped(current => { const next = new Set(current); if (next.has(index)) next.delete(index); else next.add(index); return next; })}
                    className="h-4 w-4 accent-primary"
                  />
                  <span className="min-w-0 flex-1 truncate font-semibold">{row.name}</span>
                  <span className="shrink-0 text-muted-foreground">{row.phone ?? "no phone"}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}

      {message && <p role={message.error ? "alert" : "status"} className={`mt-3 text-sm font-medium ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={onClose} className="flex-1 rounded-xl border border-border py-2.5 text-sm font-bold hover:bg-muted">Done</button>
        <button type="button" onClick={() => void submit()} disabled={busy || chosen.length === 0} className="flex-1 rounded-xl bg-primary py-2.5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {busy ? "Adding…" : `Add ${chosen.length || ""} to ${CATEGORY_LABELS[category]}`.replace("  ", " ")}
        </button>
      </div>
    </section>
  );
}
