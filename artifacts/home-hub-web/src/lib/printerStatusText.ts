/** Settings → 3D printer: what each word from GET /api/printer/connection means (routes/printer.ts, printerProblem). */
export interface PrinterStatusText {
  tone: "quiet" | "good" | "warn";
  title: string;
  detail?: string;
  /** The tablet's app is what's missing: link to where it's paired. */
  relay?: boolean;
}

const TABLET: Record<string, PrinterStatusText> = {
  tablet_missing: { tone: "warn", title: "The wall tablet's app isn't paired", detail: "The wall screen app reads the printer over your Wi-Fi, so it has to be paired first.", relay: true },
  tablet_offline: { tone: "warn", title: "The wall tablet isn't connected", detail: "Check that the tablet is on, on your Wi-Fi and showing HomeHub.", relay: true },
  tablet_old_app: { tone: "warn", title: "The wall screen app needs an update", detail: "The version on the tablet can't read a 3D printer yet. Update it on the tablet." },
  tablet_checking: { tone: "quiet", title: "Checking the wall tablet…" },
};

const STATUS: Record<string, PrinterStatusText> = {
  connected: { tone: "good", title: "Connected" },
  looking: { tone: "quiet", title: "Looking for the printer…", detail: "This can take a couple of minutes, and up to six right after the code or the printer's connection changes." },
  code_refused: { tone: "warn", title: "The printer didn't accept the code", detail: "HomeHub has stopped trying it. The code changes when the printer is reset or its code is refreshed: enter the one on its screen now." },
  unreachable: { tone: "warn", title: "Printer not reached", detail: "Check that it's on and on the same Wi-Fi as the wall tablet. If it is, enter the address shown beside the code on its screen. The tablet keeps looking." },
  several: { tone: "warn", title: "More than one Bambu Lab printer on your Wi-Fi", detail: "Enter the address of the one to watch. It's beside the code on that printer's screen." },
  no_status: { tone: "warn", title: "The printer isn't sharing its status", detail: "The code worked, but the printer doesn't tell your Wi-Fi what it's doing. Some printer versions only share that in LAN Only mode. HomeHub can't change that and won't try to get around it; it looks again about once an hour." },
  certificate: { tone: "warn", title: "HomeHub couldn't be sure it's your printer", detail: "Something answered, but its security certificate isn't one from Bambu Lab, or it's a different printer. The code wasn't sent. If you changed printers, disconnect and connect again." },
};

/** `status` is undefined before a printer is connected; the tablet's own trouble still shows, so it can be fixed first. */
export function printerStatusText(status: string | undefined, tablet: string | undefined): PrinterStatusText {
  if (status) return STATUS[status] ?? TABLET[status] ?? STATUS.looking;
  return (tablet && tablet !== "checking" && TABLET[`tablet_${tablet}`]) || { tone: "quiet", title: "Not connected." };
}
