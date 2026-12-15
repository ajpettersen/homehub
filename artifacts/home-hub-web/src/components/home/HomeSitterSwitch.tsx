import { useState } from "react";
import { Baby, Loader2 } from "lucide-react";
import { formatUntil, nextMorning, useBabysitterInfo } from "@/components/people/BabysitterInfo";

/**
 * Home's one-tap babysitter switch (AJ, 2026-12-15): "Sitter's here" turns
 * the wall screen's Sitter tab on until 8 AM, "Sitter's gone" turns it off.
 * The same switch and route as People → Babysitter info (PUT
 * /api/babysitter/shown), so only an approved adult linked to a family record
 * sees it. While it's on, the state shows on Home.
 */
export function useSitterSwitch() {
  const { data, setShown } = useBabysitterInfo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const on = !!data?.shownNow;
  const toggle = async () => {
    setBusy(true);
    setError("");
    try {
      if (on) await setShown("off");
      else await setShown("until", nextMorning());
    } catch (err) {
      setError((err as Error).message || "That didn't switch. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const status = !data || !on ? null
    : data.shownMode === "until" && data.shownUntil ? `Sitter tab on the wall screen until ${formatUntil(data.shownUntil)}` : "Sitter tab on the wall screen until you turn it off";
  return { available: !!data?.canEdit, on, busy, error, status, toggle };
}

export function SitterButton({ sitter, className = "" }: { sitter: ReturnType<typeof useSitterSwitch>; className?: string }) {
  return (
    <button type="button" onClick={() => void sitter.toggle()} disabled={sitter.busy} aria-pressed={sitter.on} data-testid="button-sitter-switch"
      className={`inline-flex min-h-11 flex-auto items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors disabled:opacity-60 sm:flex-none ${
        sitter.on ? "border-primary bg-primary/10 text-foreground hover:bg-primary/15" : "border-border bg-card text-foreground hover:border-primary/40 hover:bg-primary/5"
      } ${className}`}>
      {sitter.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Baby className="h-4 w-4" aria-hidden />}
      {sitter.on ? "Sitter's gone" : "Sitter's here"}
    </button>
  );
}

export function SitterStatus({ sitter }: { sitter: ReturnType<typeof useSitterSwitch> }) {
  if (sitter.error) return <p className="rounded-xl bg-destructive/10 px-4 py-2 text-sm font-medium text-destructive" role="alert">{sitter.error}</p>;
  if (!sitter.status) return null;
  return (
    <p className="flex min-h-10 items-start gap-2 rounded-xl bg-primary/10 px-4 py-2 text-sm leading-5 text-foreground" role="status" data-testid="sitter-status">
      <Baby className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0">
        {sitter.status}.{" "}
        <button type="button" onClick={() => void sitter.toggle()} disabled={sitter.busy} className="whitespace-nowrap font-semibold text-primary hover:underline disabled:opacity-60">Turn off</button>
      </span>
    </p>
  );
}
