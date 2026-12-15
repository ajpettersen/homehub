// Kept apart from kioskScreens.ts (which needs the database) so its test runs without one.

/**
 * A new screen's name: "Wall screen" for the first, then "Screen 2", "Screen 3"…,
 * the lowest number no listed screen has (ignoring case and spaces). Counting
 * screens instead gave repeats once some were removed or went stale.
 */
export function nextScreenName(taken: string[]): string {
  const used = new Set(taken.map(name => name.trim().toLowerCase().replace(/\s+/g, " ")));
  if (!used.has("wall screen")) return "Wall screen";
  for (let n = 2; ; n++) if (!used.has(`screen ${n}`)) return `Screen ${n}`;
}
