// The household's main home: what Maintenance opens on (unless a home was
// picked in Settings), the Kitchen's home and Home's quick grocery add.
//
// A property's type says house or cabin, but Settings' "Add property" used
// to start on Cabin, so a main house added there could be typed "cabin" and
// the oldest property (often the cabin) won. So: a property typed "house";
// else one whose name doesn't say cabin, lake, rental…; else the oldest.

export interface HomeLike {
  id: string;
  name: string;
  type?: string | null;
}

const AWAY_NAME = /\b(cabin|lake|lakeside|cottage|camp|chalet|lodge|rental|vacation|getaway|up north|beach)\b/i;

export function mainHome<T extends HomeLike>(properties: readonly T[] | null | undefined): T | undefined {
  if (!properties?.length) return undefined;
  return properties.find(p => p.type === "house")
    ?? properties.find(p => !AWAY_NAME.test(p.name ?? ""))
    ?? properties[0];
}

/**
 * Which home a page opens on. `wanted` is a link's `?property=` or the
 * Settings pick: a home's id (a deliberate pick, always honoured while that
 * home exists) or a type word ("house", the built-in default), which means
 * the main home.
 */
export function openingHome<T extends HomeLike>(properties: readonly T[] | null | undefined, wanted?: string | null): T | undefined {
  if (!properties?.length) return undefined;
  if (wanted) {
    const byId = properties.find(p => p.id === wanted);
    if (byId) return byId;
    if (wanted !== "house") {
      const byType = properties.find(p => p.type === wanted);
      if (byType) return byType;
    }
  }
  return mainHome(properties);
}
