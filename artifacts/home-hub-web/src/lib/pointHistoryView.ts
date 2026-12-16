// A kid's stars history in Kids → Stars: which rows to show, and which to
// fold away as testing. The ledger (point_transactions) is never edited:
// this only decides what the list shows. A folded row still counts in the
// balance, and the fold says by how much.
//
// Rows like these came from trying the feature out: a chore called "Test"
// checked off, a parent's adjustment noted "Test", then one noted "Back to
// normal" (or "reset", "undo"…) to put the balance back.

export interface HistoryRowLike {
  id: string;
  points: number;
  type: string;
  description: string;
}

const TEST_TEXT = /^\s*(test|testing|tester)\b/i;
const RESET_TEXT = /^\s*(back to normal|reset|undo|undid|revert(ed)?|put (it )?back|correction|fix(ed|ing)? (the )?test)\b/i;

/** A row whose own words say it was a test. */
export function looksLikeTest(row: Pick<HistoryRowLike, "description">): boolean {
  return TEST_TEXT.test(row.description ?? "");
}

/** A parent's adjustment that only puts a balance back. */
export function looksLikeReset(row: Pick<HistoryRowLike, "description" | "type">): boolean {
  return row.type === "adjustment" && RESET_TEXT.test(row.description ?? "");
}

export interface HistoryView<T extends HistoryRowLike> {
  shown: T[];
  /** Testing and the adjustments that undid it, newest first. */
  testing: T[];
  /** What the folded rows add up to (0 when they cancel out). */
  testingNet: number;
}

/**
 * Folds test rows, and "back to normal" adjustments when the kid's history
 * has a test row too or the adjustment exactly cancels the adjustment just
 * before it. Rows arrive newest first.
 */
export function splitPointHistory<T extends HistoryRowLike>(rows: readonly T[]): HistoryView<T> {
  const testIds = new Set(rows.filter(looksLikeTest).map(row => row.id));
  const anyTest = testIds.size > 0;
  rows.forEach((row, i) => {
    if (!looksLikeReset(row)) return;
    const before = rows.slice(i + 1).find(other => other.type === "adjustment");
    const cancels = !!before && before.points === -row.points;
    if (anyTest || cancels) {
      testIds.add(row.id);
      if (cancels && before) testIds.add(before.id);
    }
  });
  const testing = rows.filter(row => testIds.has(row.id));
  return {
    shown: rows.filter(row => !testIds.has(row.id)),
    testing,
    testingNet: testing.reduce((sum, row) => sum + row.points, 0),
  };
}
