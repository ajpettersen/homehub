// Home's one-line "Today" when no calendar is connected (survey, 2026-12-15):
// tonight's dinner, then the next departure still to come today (the bus).
// Self-contained so test/today-line.test.mjs runs it in Node.

export interface TodayLineData { dinner: string | null; departures: Array<{ name: string; time: string }> }

/** "7:42 AM" from "07:42". */
export function clock(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  const suffix = hour < 12 ? "AM" : "PM";
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

/**
 * The line's parts, or [] when there's nothing to say. `nowHHMM` is the
 * browser's clock; a departure counts until it's 5 minutes gone.
 */
export function todayLineParts(data: TodayLineData | null | undefined, nowHHMM: string): string[] {
  if (!data) return [];
  const parts: string[] = [];
  const dinner = data.dinner?.trim();
  if (dinner) parts.push(`Dinner: ${dinner}`);
  const [h, m] = nowHHMM.split(":").map(Number);
  const cutoff = h * 60 + m - 5;
  const next = data.departures.find(departure => {
    const [dh, dm] = departure.time.split(":").map(Number);
    return dh * 60 + dm >= cutoff;
  });
  if (next) parts.push(`${next.name.trim() || "Leave"} at ${clock(next.time)}`);
  return parts;
}
