/** What the model has written so far, for the phone's progress line: the title and running counts. */
export function recipeProgress(partial: string): { name?: string; ingredients: number; steps: number } {
  const name = partial.match(/"name"\s*:\s*"((?:[^"\\]|\\.){1,120})"/)?.[1];
  const ingredients = (partial.match(/"category"\s*:/g) ?? []).length;
  const stepsStart = partial.indexOf('"instructions"');
  let steps = 0;
  if (stepsStart >= 0) {
    const after = partial.slice(stepsStart);
    const end = after.indexOf("]");
    steps = Math.max(0, ((end >= 0 ? after.slice(0, end) : after).match(/"(?:[^"\\]|\\.)*"/g) ?? []).length - 1);
  }
  let shownName: string | undefined;
  if (name) { try { shownName = JSON.parse(`"${name}"`); } catch { shownName = undefined; } }
  return { ...(shownName ? { name: shownName.slice(0, 120) } : {}), ingredients, steps };
}
