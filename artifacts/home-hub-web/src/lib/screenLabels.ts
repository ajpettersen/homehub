// Settings → Wall screen → Screens: telling apart screens that share a name
// (older pairings could repeat "Screen 9"). Each screen's label is its name,
// plus when it was last seen if another screen has the same name.

export interface NamedScreen { id: string; name: string; createdAt: string; lastSeenAt: string | null }

const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

export function seenLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return "Not seen yet";
  const minutes = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 10) return "On now";
  if (minutes < 60) return `Seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Seen ${hours} h ago`;
  return `Seen ${new Date(iso).toLocaleDateString()}`;
}

/** Ids of screens whose name another listed screen also has. */
export function duplicateNameIds(screens: NamedScreen[]): Set<string> {
  const byName = new Map<string, string[]>();
  for (const screen of screens) byName.set(key(screen.name), [...(byName.get(key(screen.name)) ?? []), screen.id]);
  return new Set([...byName.values()].filter(ids => ids.length > 1).flat());
}

/** "Screen 9" when it's the only one; "Screen 9 (seen 3 h ago)" when another shares the name. */
export function screenLabel(screen: NamedScreen, duplicates: Set<string>, now = Date.now()): string {
  if (!duplicates.has(screen.id)) return screen.name;
  const seen = seenLabel(screen.lastSeenAt, now);
  return `${screen.name} (${seen.charAt(0).toLowerCase()}${seen.slice(1)})`;
}
