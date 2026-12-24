// React hooks must run in the same order on every render. A hook below an
// early return ("still loading" → return a spinner) is skipped on the first
// render and called on the next, React throws, and the wall screen went white
// when the Music tab opened (2026-12-12). This is a rough check of the wall
// screen's files for that shape: inside a top-level function or component, a
// top-level `useX(` line after a top-level `return`. (The repo has no ESLint.)
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const kioskDir = join(root, "src/components/kiosk");
const files = [
  ...readdirSync(kioskDir).filter(name => /\.tsx?$/.test(name)).map(name => join(kioskDir, name)),
  join(root, "src/pages/Kiosk.tsx"),
  join(root, "src/pages/WorkoutScreen.tsx"),
];

/** Lines like `  useEffect(` that follow an early `return` in the same top-level function. */
export function hooksAfterReturn(source) {
  const lines = source.split("\n");
  const found = [];
  let fn = null;
  let returnedAt = null;
  lines.forEach((line, index) => {
    const start = /^(?:export )?(?:default )?(?:async )?function (\w+)|^(?:export )?const ([A-Za-z]\w*) = /.exec(line);
    if (start) { fn = start[1] ?? start[2]; returnedAt = null; return; }
    if (line.startsWith("}")) { fn = null; return; }
    if (!fn) return;
    const returnsHere = /^ {2}(?:if \(.*\) )?return\b/.test(line);
    const ifBlock = /^ {2}if \(.*\) \{$/.test(line) && (() => {
      for (const next of lines.slice(index + 1, index + 15)) {
        if (next.startsWith("  }")) return false;
        if (/^ {4}return\b/.test(next)) return true;
      }
      return false;
    })();
    if ((returnsHere || ifBlock) && returnedAt === null) returnedAt = index + 1;
    if (returnedAt !== null && /^ {2}(?:const .*= )?use[A-Z]\w*\(/.test(line)) found.push({ fn, line: index + 1, returnedAt });
  });
  return found;
}

// The check finds the shape that crashed the Music tab…
const crashed = `export function MusicTab() {
  const [state] = useState(null);
  if (state === null) {
    return <Spinner />;
  }
  const playing = state.playing;
  useEffect(() => { note(playing); }, [playing]);
  return <div />;
}`;
assert.deepEqual(hooksAfterReturn(crashed).map(hit => hit.line), [7]);
// …and leaves hooks inside callbacks and nested functions alone.
const fine = `export function Tab() {
  const value = useMemo(() => 1, []);
  useEffect(() => { if (!value) return; }, [value]);
  if (!value) return null;
  const onClick = () => { return 1; };
  return <div onClick={onClick} />;
}`;
assert.deepEqual(hooksAfterReturn(fine), []);

const problems = files.flatMap(file => hooksAfterReturn(readFileSync(file, "utf8")).map(hit => `${file.slice(root.length)}:${hit.line} ${hit.fn} (return at line ${hit.returnedAt})`));
assert.deepEqual(problems, [], `hooks after an early return:\n${problems.join("\n")}`);
console.log(`kiosk hooks: ${files.length} files, no hook after an early return`);
