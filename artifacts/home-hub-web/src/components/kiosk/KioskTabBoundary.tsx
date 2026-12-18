import { FitText } from "./KioskFitText";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { reportKioskError } from "@/lib/kioskCrashReport";

/**
 * Keeps one wall-screen tab's crash inside that tab. Without it, any render
 * error whites out the whole screen until someone reloads the tablet (the
 * Music tab did that on 2026-12-12). The card has a fixed height and never
 * scrolls; tapping it draws the tab again. Kiosk.tsx keys it by tab, so
 * switching tabs starts fresh too. Each crash is reported to the server log
 * (lib/kioskCrashReport.ts), once per page load.
 */
export class KioskTabBoundary extends Component<{ children: ReactNode; glass: string }, { failed: boolean; attempt: number }> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // The error's name only: a message can quote household data.
    console.error("Wall screen tab failed to draw", error?.name ?? "Error");
    // The server log gets a short, checked report (lib/kioskCrashReport.ts).
    reportKioskError("tab", error, info?.componentStack);
  }

  render() {
    if (!this.state.failed) return <div key={this.state.attempt} className="contents">{this.props.children}</div>;
    return (
      <button
        type="button"
        onClick={() => this.setState(({ attempt }) => ({ failed: false, attempt: attempt + 1 }))}
        className={`flex h-28 w-full items-center justify-center gap-3 overflow-hidden rounded-[1.75rem] px-6 text-foreground active:opacity-80 ${this.props.glass}`}
        style={{ minHeight: KIOSK_TAP }}
      >
        <RotateCw className="h-6 w-6 shrink-0 text-foreground/75" aria-hidden />
        <FitText className={KIOSK_TEXT.body} min={0.75}>This didn't load. Tap to try again</FitText>
      </button>
    );
  }
}
