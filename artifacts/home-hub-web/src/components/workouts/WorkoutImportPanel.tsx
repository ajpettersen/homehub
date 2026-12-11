import React, { useEffect, useRef, useState } from "react";
import { ClipboardPaste, ImagePlus, RefreshCw, X } from "lucide-react";
import { useImportWorkoutPlan, type WorkoutWeekPlanItem } from "@workspace/api-client-react";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Paste a plan written anywhere else (Grok, a trainer's email, a note) or add
 * a screenshot of it. The server's AI turns it into editable planned workouts
 * for the week being viewed; nothing is saved until the review is saved.
 */
export function WorkoutImportPanel({
  weekStart,
  weekLabel,
  onImported,
  onClose,
}: {
  weekStart: string;
  weekLabel: string;
  onImported: (items: WorkoutWeekPlanItem[]) => void;
  onClose: () => void;
}) {
  const importPlan = useImportWorkoutPlan();
  const [text, setText] = useState("");
  const [image, setImage] = useState<{ name: string; dataUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    sectionRef.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, []);

  const pickImage = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return setError("That isn't a picture. Add a screenshot (PNG or JPEG).");
    if (file.size > MAX_IMAGE_BYTES) return setError("That picture is too big (8 MB at most). Try a smaller screenshot.");
    const reader = new FileReader();
    reader.onload = () => {
      setError(null);
      setImage({ name: file.name, dataUrl: String(reader.result) });
    };
    reader.onerror = () => setError("That picture couldn't be read.");
    reader.readAsDataURL(file);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!text.trim() && !image) {
      setError("Paste the plan's text or add a screenshot first.");
      return;
    }
    try {
      const result = await importPlan.mutateAsync({
        data: { weekStart, ...(text.trim() ? { text: text.trim() } : {}), ...(image ? { image: image.dataUrl } : {}) },
      });
      if (result.items.length === 0) {
        setError(`No workouts for ${weekLabel} were found in that. Check the week above, or paste the part with the days.`);
        return;
      }
      onImported(result.items);
    } catch (err) {
      const message = (err as { data?: { error?: string } })?.data?.error;
      setError(message || "The plan couldn't be read right now. Please try again.");
    }
  };

  return (
    <section ref={sectionRef} className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-6" data-testid="workout-import-panel" aria-labelledby="workout-import-heading">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.13em] text-primary">Bring in a plan</p>
          <h2 id="workout-import-heading" className="font-serif text-2xl font-bold">Paste a plan for {weekLabel}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Copy the week's plan from Grok (or anywhere) and paste it here, or add a screenshot. You'll check it over before anything is added.
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-muted-foreground hover:bg-muted">
          <X className="h-5 w-5" />
        </button>
      </div>
      <form onSubmit={submit} className="mt-4 space-y-3">
        <textarea
          data-testid="input-workout-import-text"
          value={text}
          onChange={event => setText(event.target.value)}
          maxLength={20000}
          rows={7}
          placeholder={"Monday: together, upper body 40 min\nTuesday: Me, 5k run\nWednesday: her, yoga 30 min…"}
          className="block w-full resize-y rounded-xl border border-border bg-background p-3 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
        />
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-border bg-background px-3 py-2 text-sm font-bold hover:bg-muted">
            <ImagePlus className="h-4 w-4 text-primary" />
            {image ? "Change screenshot" : "Add a screenshot"}
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={pickImage} className="sr-only" data-testid="input-workout-import-image" />
          </label>
          {image && (
            <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs font-semibold">
              <span className="truncate">{image.name}</span>
              <button type="button" onClick={() => setImage(null)} aria-label="Remove screenshot" className="rounded-full p-0.5 hover:bg-background"><X className="h-3 w-3" /></button>
            </span>
          )}
          <button
            type="submit"
            data-testid="button-submit-workout-import"
            disabled={importPlan.isPending}
            className="ml-auto inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {importPlan.isPending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ClipboardPaste className="h-4 w-4" />}
            {importPlan.isPending ? "Reading the plan…" : "Read the plan"}
          </button>
        </div>
        {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      </form>
    </section>
  );
}
