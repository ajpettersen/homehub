// The wall screen's side of weather alerts (the server's lib/weatherAlerts.ts
// sends them as summary.weatherAlerts). Pure, for KioskWeatherAlert.tsx.

export type KioskWeatherAlertLevel = "warning" | "watch" | "advisory";

export interface KioskWeatherAlert {
  id: string;
  event: string;
  level: KioskWeatherAlertLevel;
  endsAt: string | null;
  startsAt: string | null;
  headline: string | null;
  description: string;
  instruction: string | null;
}

const LEVELS = new Set<string>(["warning", "watch", "advisory"]);

/** The alerts that haven't ended by the screen's clock, as sent (most serious first); anything malformed is dropped. */
export function activeWeatherAlerts(alerts: unknown, now: Date): KioskWeatherAlert[] {
  if (!Array.isArray(alerts)) return [];
  return alerts.filter((alert): alert is KioskWeatherAlert =>
    !!alert && typeof alert === "object"
    && typeof (alert as KioskWeatherAlert).event === "string" && (alert as KioskWeatherAlert).event.length > 0
    && LEVELS.has((alert as KioskWeatherAlert).level)
    && ((alert as KioskWeatherAlert).endsAt === null || !(Date.parse((alert as KioskWeatherAlert).endsAt as string) <= now.getTime())));
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const clock = (date: Date) => date.toLocaleTimeString("en-US", { hour: "numeric", minute: date.getMinutes() ? "2-digit" : undefined });

/** "until 6 PM", "until tomorrow 6 AM", "until Wednesday 6 PM"; "" without an end. Starting later: "from 9 PM". */
export function alertUntil(alert: Pick<KioskWeatherAlert, "endsAt" | "startsAt">, now: Date): string {
  const describe = (date: Date) => {
    if (sameDay(date, now)) return clock(date);
    const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
    if (sameDay(date, tomorrow)) return `tomorrow ${clock(date)}`;
    return `${date.toLocaleDateString("en-US", { weekday: "long" })} ${clock(date)}`;
  };
  const start = alert.startsAt ? new Date(alert.startsAt) : null;
  if (start && Number.isFinite(start.getTime()) && start.getTime() > now.getTime() + 30 * 60_000) return `from ${describe(start)}`;
  const end = alert.endsAt ? new Date(alert.endsAt) : null;
  return end && Number.isFinite(end.getTime()) ? `until ${describe(end)}` : "";
}
