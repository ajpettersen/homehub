// The Kids tab's chores as one column per kid (family survey, 2026-12-15: the
// kindergartner was on page 2 and couldn't find herself). Every kid in the
// household gets a column, oldest first, even with nothing due ("All done!"),
// so nobody moves when a sibling finishes. Grown-ups with chores come next and
// "Anyone" last. Columns too narrow for a chore and its Done button go two (or
// more) to a row instead, so every kid is always on the first screen.

export interface ColumnChore { id: string; assigneeName: string | null }

export interface ChoreColumn<C> { person: string | null; chores: C[] }

/** Kids oldest first (the summary's order), then anyone else by name, then no one in particular (null). */
export function choreColumns<C extends ColumnChore>(chores: C[], kids: Array<{ name: string }>): ChoreColumn<C>[] {
  const byPerson = new Map<string | null, C[]>();
  for (const kid of kids) byPerson.set(kid.name, []);
  for (const chore of chores) {
    const list = byPerson.get(chore.assigneeName) ?? [];
    list.push(chore);
    byPerson.set(chore.assigneeName, list);
  }
  const age = (name: string) => { const index = kids.findIndex(kid => kid.name === name); return index < 0 ? kids.length : index; };
  return [...byPerson.entries()]
    .filter(([person, list]) => person !== null || list.length > 0)
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : age(a) - age(b) || a.localeCompare(b)))
    .map(([person, list]) => ({ person, chores: list }));
}

/** Sizes a column grid is worked out from: a column's narrowest, the gap, its heading's and a chore's height, and its inner padding. */
export interface ColumnSizes { minWidth: number; gap: number; head: number; tile: number; pad: number }

/**
 * How the columns are arranged: of the arrangements whose columns are at
 * least `minWidth` wide, the one that shows the most chores in each (`fits`),
 * fewer rows on a tie. Rows are balanced: four kids on a narrow screen are
 * 2 + 2, not 3 + 1. Nothing fits `minWidth`: one column, one row each.
 */
export function columnGrid(count: number, width: number, height: number, sizes: ColumnSizes): { cols: number; rows: number; fits: number } {
  if (count <= 0) return { cols: 1, rows: 0, fits: 0 };
  const fitsIn = (rows: number) => Math.floor((Math.floor((height - (rows - 1) * sizes.gap) / rows) - sizes.head - sizes.pad) / sizes.tile);
  let best: { cols: number; rows: number; fits: number } | null = null;
  for (let rows = 1; rows <= count; rows++) {
    const cols = Math.ceil(count / rows);
    if (Math.ceil(count / cols) !== rows) continue; // the same columns as fewer rows
    if ((width - (cols - 1) * sizes.gap) / cols < sizes.minWidth) continue;
    const fits = fitsIn(rows);
    if (!best || fits > best.fits) best = { cols, rows, fits };
  }
  best ??= { cols: 1, rows: count, fits: fitsIn(count) };
  return { ...best, fits: Math.max(1, best.fits) };
}

/** Chores a column shows on its page (`page` from 0), and how many pages there are. The pager sits in the column's heading. */
export function columnPage<C>(chores: C[], fits: number, page: number): { shown: C[]; pages: number; page: number } {
  const per = Math.max(1, fits);
  if (chores.length <= per) return { shown: chores, pages: 1, page: 0 };
  const pages = Math.ceil(chores.length / per);
  const current = Math.min(Math.max(0, page), pages - 1);
  return { shown: chores.slice(current * per, current * per + per), pages, page: current };
}

/**
 * The summary's chores with ones checked off moments ago put back where they
 * were (showing Undo instead of Done), so nothing jumps while Undo is up.
 */
export function withRecentlyDone<C extends { id: string }>(chores: C[], recent: Array<{ chore: C; index: number }>): C[] {
  const list = chores.filter(chore => !recent.some(item => item.chore.id === chore.id));
  for (const item of [...recent].sort((a, b) => a.index - b.index)) list.splice(Math.min(item.index, list.length), 0, item.chore);
  return list;
}

/**
 * Today's chores before overdue ones (owner, 2026-12-17: "overdue takes up
 * too much space"), otherwise in the server's order. Home's Today card and
 * the Kids columns show whole rows only, so whatever is left over goes behind
 * "+N more" or the column's pager: that's the overdue ones, not today's.
 * (Daily chores are never overdue: api-server lib/choreRecurrence.ts.)
 */
export function todayChoresFirst<C extends { isOverdue: boolean }>(chores: C[]): C[] {
  return [...chores.filter(chore => !chore.isOverdue), ...chores.filter(chore => chore.isOverdue)];
}
