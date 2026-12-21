// The kitchen setup card never covers an open form (src/lib/promptOverForms.ts).
import assert from "node:assert/strict";
const { promptBox, promptInTheWay, overlaps, FORM_QUIET_MS } = await import("../src/lib/promptOverForms.ts");

const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const calm = { fieldFocused: false, dialogOpen: false, msSinceFormUse: Infinity, forms: [] };

// Laptop: the card is bottom right, above the assistant button.
const laptop = promptBox(1280, 860);
assert.deepEqual(laptop, box(876, 534, 1260, 764));
// Phone: across the bottom, above the tab bar.
const phone = promptBox(375, 812);
assert.equal(phone.left, 12);
assert.equal(phone.right, 363);
assert.ok(phone.bottom <= 812 - 65, "clear of the 65 px tab bar");

assert.equal(overlaps(box(0, 0, 10, 10), box(10, 0, 20, 10)), false, "touching edges don't overlap");
assert.equal(overlaps(box(0, 0, 10, 10), box(5, 5, 20, 20)), true);

// Nothing open: show it.
assert.equal(promptInTheWay({ ...calm, card: laptop }), false);
// A form far from the card (top of the page): fine.
assert.equal(promptInTheWay({ ...calm, card: laptop, forms: [box(300, 100, 900, 400)] }), false);
// The Add family member form running down into the card's corner: wait.
assert.equal(promptInTheWay({ ...calm, card: laptop, forms: [box(300, 200, 1000, 700)] }), true);
// Typing in a field, a dialog open, or a form used a moment ago: wait.
assert.equal(promptInTheWay({ ...calm, card: laptop, fieldFocused: true }), true);
assert.equal(promptInTheWay({ ...calm, card: laptop, dialogOpen: true }), true);
assert.equal(promptInTheWay({ ...calm, card: laptop, msSinceFormUse: 5_000 }), true);
assert.equal(promptInTheWay({ ...calm, card: laptop, msSinceFormUse: FORM_QUIET_MS }), false);

console.log("prompt-over-forms: ok");
