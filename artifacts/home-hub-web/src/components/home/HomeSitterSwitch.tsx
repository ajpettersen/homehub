import { useState } from "react";
import { Baby, Loader2 } from "lucide-react";
import { formatUntil, nextMorning, useBabysitterInfo } from "@/components/people/BabysitterInfo";
import { useSitterCheckIn } from "@/components/people/SitterCheckIn";

/**
 * Home's one-tap babysitter switch (AJ, 2026-12-15): "Sitter's here" turns
 * the wall screen's Sitter tab on until 8 AM, "Sitter's gone" turns it off.
 * The same switch and route as People → Babysitter info (PUT
 * /api/babysitter/shown), so only an approved adult linked to a family record
 * sees it. While it's on, its button says so ("Sitter's here · Turn off").
 * Turning it on asks the sitter check-in first (tonight's bedtimes, food,
 * where you'll be…; SitterCheckIn.tsx), which can be skipped.
 */
export function useSitterSwitch() {
  const { data, setShown, saveTonight } = useBabysitterInfo();
  const checkIn = useSitterCheckIn({ data, setShown, saveTonight });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const on = !!data?.shownNow;
  const toggle = async () => {
    setBusy(true);
    setError("");
    try {
      if (on) await setShown("off");
      else await checkIn.turnOn("until", nextMorning());
    } catch (err) {
      setError((err as Error).message || "That didn't switch. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const status = !data || !on ? null
    : data.shownMode === "until" && data.shownUntil ? `Sitter tab on the wall screen until ${formatUntil(data.shownUntil)}` : "Sitter tab on the wall screen until you turn it off";
  return { available: !!data?.canEdit, on, busy, error, status, toggle, dialog: checkIn.dialog };
}

/**
 * The switch is its own status: "Sitter's here" while it's off; while it's on,
 * "Sitter's here · Turn off" (a tap turns it off), with until when in its
 * title. No separate banner on Home.
 */
export function SitterButton({ sitter, className = "" }: { sitter: ReturnType<typeof useSitterSwitch>; className?: string }) {
  return (
    <>
    <button type="button" onClick={() => void sitter.toggle()} disabled={sitter.busy} aria-pressed={sitter.on} data-testid="button-sitter-switch"
      title={sitter.status ? `${sitter.status}. Tap to turn it off.` : "Shows the Sitter tab on the wall screen until 8 AM"}
      aria-label={sitter.on ? `${sitter.status ?? "Sitter tab is on"}. Turn off` : "Sitter's here: show the Sitter tab on the wall screen"}
      className={`inline-flex min-h-11 flex-auto items-center justify-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors disabled:opacity-60 sm:min-h-10 sm:flex-none ${
        sitter.on ? "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/15" : "border-border/70 bg-card/70 text-muted-foreground hover:border-primary/40 hover:text-foreground"
      } ${className}`}>
      {sitter.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Baby className={`h-4 w-4 ${sitter.on ? "text-primary" : ""}`} aria-hidden />}
      Sitter&rsquo;s here
      {sitter.on && <><span className="text-muted-foreground" aria-hidden>·</span><span className="font-semibold text-primary">Turn off</span></>}
    </button>
    {/* Beside the button, never inside it: clicks in a portal still bubble through React to its parent. */}
    {sitter.dialog}
    </>
  );
}

export function SitterError({ sitter }: { sitter: ReturnType<typeof useSitterSwitch> }) {
  if (!sitter.error) return null;
  return <p className="rounded-xl bg-destructive/10 px-4 py-2 text-sm font-medium text-destructive" role="alert">{sitter.error}</p>;
}
