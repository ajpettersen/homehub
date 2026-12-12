/**
 * The key an item is remembered under: lowercase, punctuation dropped, and a
 * plural ending folded, so "Takis", "takis!" and "Taki" are one item. It is
 * deliberately simple and never guesses ("chips" is not "Takis"): a wrong
 * store is one tap to fix, and the fix is remembered.
 *
 * Migration 0082 seeds the memory with the same steps in SQL; keep them equal.
 */
export function groceryItemKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/ies$/, "y")
    .replace(/(ch|sh|x|z|o|ss)es$/, "$1")
    .replace(/([^su])s$/, "$1");
}

/**
 * The store a typed or spoken name means, among the household's stores:
 * the same name (ignoring case, "the" and punctuation), else the only store
 * whose name contains it or is contained in it. Null when none or several fit.
 */
export function matchStoreByName<T extends { name: string }>(stores: T[], said: string): T | null {
  // Apostrophes vanish ("Trader Joe's" is "trader joes"); other punctuation is a space.
  const clean = (value: string) => value.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/^the /, "");
  const wanted = clean(said);
  if (!wanted) return null;
  const exact = stores.filter(store => clean(store.name) === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const loose = stores.filter(store => {
    const name = clean(store.name);
    return name.length > 0 && (name.includes(wanted) || wanted.includes(name));
  });
  return loose.length === 1 ? loose[0] : null;
}
