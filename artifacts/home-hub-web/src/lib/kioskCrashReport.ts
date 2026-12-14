import { isWallScreenApp } from "@/lib/wallScreen";

// The wall screen tells the server when it crashes (POST
// /api/kiosk/client-error), since nobody watches the tablet's console. A
// report holds only which tab, the error's name and message, the top of its
// stacks, the build, the window size and whether this is the wall app:
// never household data, localStorage or the page address. Sending is fire
// and forget; nothing here may throw into the screen.

const MAX_REPORTS_PER_LOAD = 5;
const sent = new Set<string>();
let currentTab: string | null = null;

/** Which tab the screen shows, so a report can say where it happened. */
export function setCrashReportTab(tab: string): void {
  currentTab = tab;
}

function topLines(value: unknown, lines: number): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  // What the server keeps anyway (8 lines of 160), so the body stays well under its 4 KB.
  return value.split("\n").filter(line => line.trim()).slice(0, lines).map(line => line.slice(0, 160)).join("\n");
}

export function reportKioskError(source: "tab" | "error" | "rejection" | "bridge", error: unknown, componentStack?: string | null): void {
  try {
    const isError = error instanceof Error;
    const name = isError ? error.name || "Error" : "NonError";
    // A value that isn't an Error could be anything, household data included: say only its type.
    const message = isError ? String(error.message ?? "") : `Not an Error (${error === null ? "null" : typeof error})`;
    const key = `${name}|${message}`;
    if (sent.has(key) || sent.size >= MAX_REPORTS_PER_LOAD) return;
    sent.add(key);
    const build = import.meta.env.VITE_BUILD_ID;
    let report: Record<string, unknown> = {
      source,
      tab: currentTab,
      name: name.slice(0, 60),
      message: message.slice(0, 240),
      stack: isError ? topLines(error.stack, 8) : undefined,
      componentStack: topLines(componentStack, 8),
      build: typeof build === "string" && build ? build : undefined,
      viewport: { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight) },
      wallApp: isWallScreenApp(),
    };
    let body = JSON.stringify(report);
    // Long non-English text can pass the server's 4 KB in UTF-8: drop the stacks then.
    if (new Blob([body]).size > 3500) {
      report = { ...report, stack: undefined, componentStack: undefined };
      body = JSON.stringify(report);
    }
    void fetch("/api/kiosk/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      keepalive: true,
      body,
    }).catch(() => undefined);
  } catch {
    // Reporting must never break the screen.
  }
}

/** Reports errors that escape React (window "error" and "unhandledrejection"). Returns the cleanup. */
export function listenForKioskErrors(): () => void {
  const onError = (event: ErrorEvent) => {
    // A cross-origin script's error carries nothing useful ("Script error.").
    if (!event.error && (!event.message || event.message === "Script error.")) return;
    reportKioskError("error", event.error ?? Object.assign(new Error(event.message), { name: "ErrorEvent", stack: "" }));
  };
  const onRejection = (event: PromiseRejectionEvent) => reportKioskError("rejection", event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
