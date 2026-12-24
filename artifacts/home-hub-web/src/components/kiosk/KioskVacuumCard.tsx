import { useEffect, useState } from "react";
import { Home as HomeIcon, Loader2, Pause, Play, type LucideIcon } from "lucide-react";
import type { PopupItem, WallVacuumAction } from "@/lib/kioskPopups";
import { FitText } from "./KioskFitText";
import { KIOSK_TAP } from "./kioskSizes";
import { sendKioskVacuum, useKioskVacuums } from "./useKioskVacuum";

/** How long a button's problem replaces the battery line. */
const PROBLEM_MS = 6_000;

/**
 * The vacuum's pop-up (lib/kioskPopups.ts vacuumPopups): its sentence and
 * battery, then Pause or Resume (one button, both words in the same spot, so
 * it never changes size under a finger) and Send home, only what the vacuum
 * can do now. Starting a clean isn't here: that's voice and the app. While a
 * press is on its way every button waits; a problem says so for a few
 * seconds in the battery's place (the server's own words), so nothing moves.
 * Only the card's X closes it: a tap that just misses a button mustn't.
 */
export function KioskVacuumCard({ item, Icon, badge }: { item: PopupItem; Icon: LucideIcon; badge: string }) {
  const answer = useKioskVacuums();
  const vacuum = answer?.vacuums.find(entry => entry.key === item.vacuumKey) ?? null;
  const [busy, setBusy] = useState<WallVacuumAction | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(null), PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [problem]);
  const can = vacuum?.can ?? [];
  const toggle: WallVacuumAction | null = can.includes("resume") ? "resume" : can.includes("pause") ? "pause" : null;
  const press = async (action: WallVacuumAction) => {
    if (busy || !item.vacuumKey) return;
    setBusy(action);
    setProblem(null);
    const result = await sendKioskVacuum(item.vacuumKey, action);
    setBusy(null);
    if (!result.ok) setProblem(result.message);
  };
  const button = "flex shrink-0 items-center justify-center gap-2 rounded-full px-5 text-lg font-semibold leading-tight [text-shadow:none] active:opacity-80 disabled:opacity-60";
  return (
    // The words, then the buttons; the buttons wrap under them once the words would get less than 16rem (badge
    // included, about 12rem of text). Squeezed narrower beside Pause and Send home (two pop-ups side by side on a
    // 1280 px screen), a long sentence ran to seven lines and the card grew taller than with the buttons beneath.
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2 self-stretch py-2">
      <div className="flex min-w-[min(100%,16rem)] flex-1 items-center gap-4">
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${badge}`}><Icon className="h-6 w-6" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <FitText className="text-xl font-semibold leading-tight" min={0.8}>{item.title}</FitText>
          {problem
            ? <span role="status" className="block"><FitText className="text-base font-medium text-foreground" min={0.9}>{problem}</FitText></span>
            : item.detail && <FitText className="text-base text-muted-foreground" min={0.9}>{item.detail}</FitText>}
        </span>
      </div>
      {(toggle || can.includes("home")) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {toggle && (
            <button type="button" onClick={() => void press(toggle)} disabled={busy !== null}
              aria-label={toggle === "pause" ? "Pause the vacuum" : "Resume cleaning"}
              className={`${button} bg-primary text-primary-foreground`} style={{ height: KIOSK_TAP }}>
              {/* Both icons and both words in one spot (and the spinner over them), so Pause and Resume are one size. */}
              <span className="grid shrink-0" aria-hidden>
                <Pause className={`col-start-1 row-start-1 h-5 w-5 ${busy !== toggle && toggle === "pause" ? "" : "invisible"}`} />
                <Play className={`col-start-1 row-start-1 h-5 w-5 ${busy !== toggle && toggle === "resume" ? "" : "invisible"}`} />
                <Loader2 className={`col-start-1 row-start-1 h-5 w-5 motion-safe:animate-spin ${busy === toggle ? "" : "invisible"}`} />
              </span>
              <span className="grid" aria-hidden>
                <span className={`col-start-1 row-start-1 whitespace-nowrap ${toggle === "pause" ? "" : "invisible"}`}>Pause</span>
                <span className={`col-start-1 row-start-1 whitespace-nowrap ${toggle === "resume" ? "" : "invisible"}`}>Resume</span>
              </span>
            </button>
          )}
          {can.includes("home") && (
            <button type="button" onClick={() => void press("home")} disabled={busy !== null} aria-label="Send the vacuum home"
              className={`${button} bg-muted text-foreground`} style={{ height: KIOSK_TAP }}>
              <span className="grid shrink-0" aria-hidden>
                <HomeIcon className={`col-start-1 row-start-1 h-5 w-5 ${busy === "home" ? "invisible" : ""}`} />
                <Loader2 className={`col-start-1 row-start-1 h-5 w-5 motion-safe:animate-spin ${busy === "home" ? "" : "invisible"}`} />
              </span>
              <span className="whitespace-nowrap" aria-hidden>Send home</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
