// The Kids tab's chore columns and the Undo placeholder (src/components/kiosk/kidChoreColumns.ts).
import assert from "node:assert/strict";
import { choreColumns, columnGrid, columnPage, todayChoresFirst, withRecentlyDone } from "../src/components/kiosk/kidChoreColumns.ts";

const kids = [{ name: "Ben" }, { name: "Leo" }, { name: "Nora" }];
const chore = (id, assigneeName) => ({ id, assigneeName });
const chores = [chore("1", "Nora"), chore("2", "Ben"), chore("3", null), chore("4", "Mom"), chore("5", "Nora")];

// Every kid has a column, oldest first, even with nothing due; grown-ups next; Anyone last.
const columns = choreColumns(chores, kids);
assert.deepEqual(columns.map(column => column.person), ["Ben", "Leo", "Nora", "Mom", null]);
assert.deepEqual(columns.find(column => column.person === "Nora").chores.map(c => c.id), ["1", "5"]);
assert.deepEqual(columns.find(column => column.person === "Leo").chores, [], "Leo: all done, still there");
assert.deepEqual(choreColumns([chore("1", "Nora")], kids).map(column => column.person), ["Ben", "Leo", "Nora"], "no Anyone column without its chores");

// The arrangement showing the most chores per column, at least minWidth wide; fewer rows on a tie; balanced rows.
const sizes = { minWidth: 220, gap: 12, head: 56, tile: 84, pad: 4 };
assert.deepEqual(columnGrid(5, 1390, 490, sizes), { cols: 5, rows: 1, fits: 5 }, "landscape tablet: five across");
assert.deepEqual(columnGrid(7, 1390, 490, sizes), { cols: 4, rows: 2, fits: 2 }, "seven: 4 + 3");
assert.deepEqual(columnGrid(5, 720, 700, sizes), { cols: 3, rows: 2, fits: 3 }, "portrait: three across beats two across in three rows");
assert.deepEqual(columnGrid(4, 1000, 300, sizes), { cols: 4, rows: 1, fits: 2 });
assert.deepEqual(columnGrid(4, 600, 900, sizes), { cols: 2, rows: 2, fits: 4 }, "2 + 2, not 3 + 1");
assert.deepEqual(columnGrid(3, 150, 900, sizes), { cols: 1, rows: 3, fits: 2 }, "nothing wide enough: one column");
assert.deepEqual(columnGrid(2, 1000, 100, sizes), { cols: 2, rows: 1, fits: 1 }, "at least one shows");
assert.deepEqual(columnGrid(0, 1200, 500, sizes), { cols: 1, rows: 0, fits: 0 });

// A long column pages itself (arrows in its heading, so every slot is a chore); its kid stays on the first screen.
assert.deepEqual(columnPage([1, 2, 3], 4, 0), { shown: [1, 2, 3], pages: 1, page: 0 });
assert.deepEqual(columnPage([1, 2, 3, 4, 5, 6, 7], 3, 0), { shown: [1, 2, 3], pages: 3, page: 0 });
assert.deepEqual(columnPage([1, 2, 3, 4, 5, 6, 7], 3, 2), { shown: [7], pages: 3, page: 2 });
assert.deepEqual(columnPage([1, 2, 3, 4, 5, 6, 7], 3, 9), { shown: [7], pages: 3, page: 2 }, "a page past the end comes back");
assert.deepEqual(columnPage([1, 2], 0, 0), { shown: [1], pages: 2, page: 0 }, "at least one shows");

// A chore checked off moments ago goes back where it was.
const list = [chore("a", "Ben"), chore("c", "Ben")];
assert.deepEqual(withRecentlyDone(list, [{ chore: chore("b", "Ben"), index: 1 }]).map(c => c.id), ["a", "b", "c"]);
assert.deepEqual(withRecentlyDone([...list, chore("b", "Ben")], [{ chore: chore("b", "Ben"), index: 1 }]).map(c => c.id), ["a", "b", "c"], "not twice");
assert.deepEqual(withRecentlyDone([], [{ chore: chore("b", "Ben"), index: 5 }]).map(c => c.id), ["b"]);

// Today's chores before overdue ones (2026-12-17), otherwise the server's order.
{
  const c = (id, isOverdue) => ({ id, isOverdue });
  assert.deepEqual(todayChoresFirst([c("a", true), c("b", false), c("c", true), c("d", false)]).map(x => x.id), ["b", "d", "a", "c"]);
  assert.deepEqual(todayChoresFirst([]), []);
}

console.log("kiosk chore columns: ok");
