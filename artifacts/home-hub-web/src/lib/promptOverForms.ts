// When the "Set up meals & shopping" card (KitchenSetupPrompt) may show: never over a
// form someone has open. The family survey (2026-12-15) saw it pop up over the
// Add family member form's colour grid.

export interface Box { left: number; top: number; right: number; bottom: number }

/** Where the card sits (its fixed classes), roughly, for a window of this size. */
export function promptBox(width: number, height: number): Box {
  if (width >= 768) {
    const right = width - (width >= 1024 ? 20 : 16);
    const bottom = height - (width >= 1024 ? 96 : 88);
    return { left: right - 384, top: bottom - 230, right, bottom };
  }
  // 0.5rem above the phone tab bar (--phone-tab-bar: 4rem and a hairline, plus the safe area, unknown here).
  const bottom = height - 73;
  return { left: 12, top: bottom - 230, right: width - 12, bottom };
}

export function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** How long after someone last typed or tapped in a form it still counts as in use. */
export const FORM_QUIET_MS = 20_000;

/**
 * True while the card would be in the way: someone is in a form (a field has focus, or they
 * typed or tapped in one in the last 20 s), a dialog is open, or an open form sits where the
 * card would go.
 */
export function promptInTheWay(state: {
  fieldFocused: boolean;
  dialogOpen: boolean;
  msSinceFormUse: number;
  card: Box;
  forms: Box[];
}): boolean {
  if (state.fieldFocused || state.dialogOpen) return true;
  if (state.msSinceFormUse < FORM_QUIET_MS) return true;
  return state.forms.some(form => overlaps(form, state.card));
}
