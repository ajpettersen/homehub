// Which shopping list Kitchen → Shopping opens on, and which Home's quick
// add uses, so the two agree. A household can have several lists (one per
// home, a second one at the house, a "Shopping List" the assistant made),
// and things added elsewhere land on whichever list the adder picked; the
// Shopping tab offers every list and says where the waiting items are.

export interface ShoppingListLike {
  id: string;
  name: string;
  propertyId: string;
  propertyName?: string | null;
  itemCount: number;
  checkedCount: number;
}

/** Items still to buy on a list. */
export function openCount(list: Pick<ShoppingListLike, "itemCount" | "checkedCount">): number {
  return Math.max(0, (list.itemCount ?? 0) - (list.checkedCount ?? 0));
}

/**
 * The list to show: the one asked for (`?list=`, an Activity link), else the
 * main home's oldest list, else the household's oldest. Lists arrive oldest
 * first (the server orders by id).
 */
export function mainShoppingList<T extends ShoppingListLike>(
  lists: readonly T[] | null | undefined,
  homePropertyId: string | number | null | undefined,
  wantedId?: string | null,
): T | undefined {
  if (!lists?.length) return undefined;
  if (wantedId) {
    const wanted = lists.find(list => list.id === wantedId);
    if (wanted) return wanted;
  }
  const home = homePropertyId == null ? undefined : String(homePropertyId);
  return lists.find(list => String(list.propertyId) === home) ?? lists[0];
}

/** Other lists that still have something to buy, most first. */
export function otherListsWithItems<T extends ShoppingListLike>(lists: readonly T[] | null | undefined, currentId: string): T[] {
  return (lists ?? [])
    .filter(list => list.id !== currentId && openCount(list) > 0)
    .sort((a, b) => openCount(b) - openCount(a));
}

/** "Groceries" or, when the lists span homes, "Groceries · Cabin". */
export function shoppingListLabel(list: ShoppingListLike, lists: readonly ShoppingListLike[]): string {
  const homes = new Set(lists.map(l => String(l.propertyId)));
  const home = list.propertyName?.trim();
  return homes.size > 1 && home ? `${list.name} · ${home}` : list.name;
}
