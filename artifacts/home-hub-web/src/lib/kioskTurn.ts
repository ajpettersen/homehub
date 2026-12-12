// End of turn for the wall screen's voice: from a transcript of the clip so
// far, has the person finished talking? Used to end the turn early when
// they have, and to wait longer when they trail off.

// Words a request doesn't end on. Kept short on purpose: "turn the music
// on", "what time it is", "what's soccer at" all end on words that look
// unfinished, and waiting longer there would only slow them down.
const TRAILING = /(?:^|\s)(?:and|or|but|because|if|when|until|the|a|an|to|for|of|with|my|your|our|his|her|their|um+|uh+|er+|it's|i'm|can|could|would)[\s.,!?…-]*$/i;
// One-word asks that are whole on their own; any other single word (the wake name, "Hey") waits for more.
const ONE_WORD_ASKS = /^(?:stop|pause|play|resume|skip|next|back|previous|louder|quieter|softer|shuffle|thanks|thank you|yes|yeah|yep|no|nope|cancel|done|okay|ok)[.!?]*$/i;

export type TurnEnd = "finished" | "unfinished" | "unsure";
/** Reads a transcript of the clip so far: has the person finished? */
export function turnEnd(text: string): TurnEnd {
  const words = text.trim();
  if (!words) return "unsure";
  if (/[,…]$|\.\.\.$|[-–—]$/.test(words) || TRAILING.test(words)) return "unfinished";
  if (!/\s/.test(words.replace(/[.!?]+$/, "")) && !ONE_WORD_ASKS.test(words)) return "unsure";
  return "finished";
}

