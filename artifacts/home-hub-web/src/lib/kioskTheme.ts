// When the wall screen is dark (Settings → Wall screen → Light & dark). The
// server only says which rule; the screen applies it to its own clock.

export type KioskThemeMode = "auto" | "light" | "dark" | "custom";
export interface KioskDisplay { themeMode: KioskThemeMode; darkFrom: string | null; darkUntil: string | null }

export const KIOSK_THEME_CHOICES: { value: KioskThemeMode; label: string; description: string }[] = [
  { value: "auto", label: "Automatic", description: "Dark from sunset to sunrise" },
  { value: "light", label: "Always light", description: "Light all day and night" },
  { value: "dark", label: "Always dark", description: "Dark all day and night" },
  { value: "custom", label: "Custom times", description: "Dark between two times you pick" },
];

function minutes(clock: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Whether the screen should be dark now. `isDay` is the weather's own
 * sunrise/sunset answer, or null without weather (then 7 pm to 7 am).
 */
export function kioskIsDark(display: KioskDisplay | null | undefined, now: Date, isDay: boolean | null): boolean {
  const mode = display?.themeMode ?? "auto";
  if (mode === "light") return false;
  if (mode === "dark") return true;
  const hour = now.getHours();
  if (mode === "custom") {
    const from = minutes(display?.darkFrom ?? "");
    const until = minutes(display?.darkUntil ?? "");
    if (from !== null && until !== null && from !== until) {
      const current = hour * 60 + now.getMinutes();
      // 19:00 → 07:00 wraps past midnight; 13:00 → 15:00 doesn't.
      return from < until ? current >= from && current < until : current >= from || current < until;
    }
  }
  return isDay === null ? hour < 7 || hour >= 19 : !isDay;
}
