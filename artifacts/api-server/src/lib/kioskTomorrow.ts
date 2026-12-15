// Garbage day for the wall screen's Tomorrow tile: from the pickup settings the
// ticker used to show (Settings stored `trashWeekday`, `recycling`,
// `recyclingStart`). Pure, for test/kiosk-tomorrow.test.ts.

import { daysBetween } from "./kioskTicker";

export interface PickupSettings { trashWeekday: number | null; recycling: "none" | "weekly" | "biweekly"; recyclingStart: string | null }

/** What goes out to the curb on `dateOnly`: "trash", "trash_recycling", or null. */
export function pickupOn(settings: PickupSettings | null | undefined, dateOnly: string): "trash" | "trash_recycling" | null {
  if (!settings || settings.trashWeekday === null) return null;
  const weekday = new Date(`${dateOnly}T12:00:00Z`).getUTCDay();
  if (weekday !== settings.trashWeekday) return null;
  if (settings.recycling === "weekly") return "trash_recycling";
  if (settings.recycling === "biweekly" && settings.recyclingStart) {
    const days = daysBetween(settings.recyclingStart, dateOnly);
    return ((days % 14) + 14) % 14 === 0 ? "trash_recycling" : "trash";
  }
  return "trash";
}
