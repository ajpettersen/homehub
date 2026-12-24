// The parent's clock, for the phone alerts (lib/parentAlertRules.ts) and for
// what comes back to Home (lib/comeBackRules.ts). No imports, so both can use it.

/** "HH:MM" on a zone's wall clock; UTC when the zone is unusable. */
export function localTime(now: Date, timezone: string): string {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)?.value ?? "00";
    return `${part("hour")}:${part("minute")}`;
  };
  try {
    return read(timezone);
  } catch {
    return read("UTC");
  }
}

/** Whether "HH:MM" falls in [start, end), which may run past midnight. start = end means no quiet time. */
export function inQuietWindow(time: string, start: string, end: string): boolean {
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}

/** "YYYY-MM-DD" on a zone's wall clock; UTC when the zone is unusable. */
export function localDay(now: Date, timezone: string): string {
  const read = (zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  try {
    return read(timezone);
  } catch {
    return read("UTC");
  }
}
