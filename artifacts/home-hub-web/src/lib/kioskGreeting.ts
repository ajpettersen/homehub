// The wall screen Home's greeting (components/kiosk/KioskHomeHeader.tsx). Pure, for test/kiosk-greeting.test.mjs.

/** "Good morning" from 4 AM, "Good afternoon" from noon, "Good evening" from 5 PM (the night clock takes over at 10). */
export function partOfDay(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 4 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  return "evening";
}

/**
 * "Good morning, Pettersen family" with the surname the server worked out (never a first name), else
 * "Good morning!". Only a plain name word is used, so nothing odd ever reaches the screen.
 */
export function homeGreeting(hour: number, familyName: string | null | undefined): string {
  const hello = `Good ${partOfDay(hour)}`;
  const name = typeof familyName === "string" ? familyName.trim() : "";
  if (!name || name.length > 32 || !/^\p{L}[\p{L}'’-]*$/u.test(name)) return `${hello}!`;
  return `${hello}, ${name} family`;
}
