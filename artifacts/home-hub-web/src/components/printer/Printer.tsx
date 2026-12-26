import { useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, CircleX, Loader2, Pause, Printer as PrinterIcon } from "lucide-react";
import { minutesLeftText, printerCardText, readPrinterCard, type PrinterCard } from "@/lib/printerCard";
import { settingsLink } from "@/lib/settingsLinks";

/**
 * The 3D printer on Home, for parents, only while it's printing or needs a
 * look (GET /api/printer/status says which; otherwise nothing is drawn).
 * Watching only: there is nothing to press. Asked once a minute, only while
 * the page is showing.
 */
const REFRESH_MS = 60_000;

function usePrinterCard(): PrinterCard | null {
  const [card, setCard] = useState<PrinterCard | null>(null);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const response = await fetch("/api/printer/status", { cache: "no-store" });
        if (!response.ok) return;
        const next = readPrinterCard(await response.json());
        if (!stopped) setCard(next);
      } catch {
        // Keep what was shown; the next look tries again.
      }
    };
    const ifShowing = () => { if (document.visibilityState === "visible") void load(); };
    void load();
    const timer = window.setInterval(ifShowing, REFRESH_MS);
    document.addEventListener("visibilitychange", ifShowing);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ifShowing);
    };
  }, []);
  return card;
}

export function HomePrinter() {
  const card = usePrinterCard();
  if (!card) return null;
  const look = card.state === "help" || card.state === "failed";
  const Icon = card.state === "failed" ? CircleX : look ? AlertTriangle : card.state === "paused" ? Pause : card.state === "preparing" ? Loader2 : PrinterIcon;
  const showBar = card.percent !== null && (card.state === "printing" || card.state === "paused" || card.state === "help");
  const left = card.state === "printing" ? minutesLeftText(card.minutesLeft) : null;
  const layers = card.state === "printing" && card.layer !== null && card.layers !== null ? `Layer ${card.layer} of ${card.layers}` : null;
  return (
    <section className="space-y-2" aria-label="3D printer" data-testid="home-printer">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">3D printer</h2>
        <Link href={settingsLink("connections", "printer")} className="inline-flex min-h-11 items-center rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground sm:min-h-10">Settings</Link>
      </div>
      <div className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${look ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : card.state === "printing" || card.state === "preparing" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
            <Icon className={`h-5 w-5 ${card.state === "preparing" ? "motion-safe:animate-spin" : ""}`} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="break-words font-semibold text-foreground">{card.name ?? "3D print"}</p>
            {/* One line, to keep Home short: the time left stands in for "Printing", and the layer count needs more room than a phone has. */}
            <p className={`text-pretty text-sm ${look ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}>
              {left ?? printerCardText(card)}{layers && <span className="hidden sm:inline"> · {layers}</span>}
            </p>
          </div>
          {showBar && <p className="shrink-0 text-lg font-semibold tabular-nums text-foreground">{card.percent}%</p>}
        </div>
        {showBar && (
          <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Print progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={card.percent ?? 0}>
            <div className="h-full rounded-full bg-primary" style={{ width: `${card.percent}%` }} />
          </div>
        )}
        {card.stale && <p className="text-xs text-muted-foreground">HomeHub hasn't heard from the printer in a few minutes. This is what it said last.</p>}
      </div>
    </section>
  );
}
