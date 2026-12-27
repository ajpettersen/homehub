/** Home's 3D printer card (components/printer/Printer.tsx): the server's answer checked, and its words. */
export type PrinterCardState = "preparing" | "printing" | "paused" | "help" | "failed";
export type PrinterProblem = "filament" | "cover" | "jam" | "heat" | "other";

export interface PrinterCard {
  state: PrinterCardState;
  name: string | null;
  percent: number | null;
  minutesLeft: number | null;
  layer: number | null;
  layers: number | null;
  problem: PrinterProblem | null;
  /** HomeHub hasn't heard from it for a few minutes. */
  stale: boolean;
}

const STATES: PrinterCardState[] = ["preparing", "printing", "paused", "help", "failed"];
const PROBLEM: Record<PrinterProblem, string> = {
  filament: "Out of filament. Load more at the printer to carry on.",
  cover: "Its cover is off or open. Check the printer.",
  jam: "The nozzle may be clogged. Check the printer.",
  heat: "It has a temperature or fan problem. Check the printer.",
  other: "It stopped and needs a look. The printer's screen says why.",
};

const whole = (value: unknown, max: number) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : null;

export function readPrinterCard(answer: unknown): PrinterCard | null {
  const card = (answer as { card?: unknown } | null)?.card as Record<string, unknown> | null | undefined;
  if (!card || typeof card !== "object") return null;
  const state = STATES.find(item => item === card.state);
  if (!state) return null;
  const problem = typeof card.problem === "string" && Object.hasOwn(PROBLEM, card.problem) ? card.problem as PrinterProblem : null;
  return {
    state,
    name: typeof card.name === "string" && card.name.trim() ? card.name.trim() : null,
    percent: whole(card.percent, 100),
    minutesLeft: whole(card.minutesLeft, 100_000),
    layer: whole(card.layer, 1_000_000),
    layers: whole(card.layers, 1_000_000),
    problem,
    stale: card.stale === true,
  };
}

export function printerCardText(card: PrinterCard): string {
  switch (card.state) {
    case "preparing": return "Getting ready to print";
    case "printing": return "Printing";
    case "paused": return "Paused";
    case "failed": return "The print didn't finish. Check the printer.";
    case "help": return PROBLEM[card.problem ?? "other"];
  }
}

/** "About 2 h 5 min left"; null when the printer didn't say. */
export function minutesLeftText(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes < 1) return "Almost done";
  if (minutes < 60) return `About ${minutes} min left`;
  const rest = minutes % 60;
  return `About ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""} left`;
}
