import { useLayoutEffect, useRef, useState } from "react";
import { useFontsReady } from "./useTextFit";

/** A way to lay the box out, set on it directly. `weight`: how much its type counts for (1 unless given). */
export interface Arrangement { apply: (box: HTMLElement) => void; weight?: number; /** No larger type than this can hold (worked out, not looked at), px. */ most?: number; /** Only sizes at which nothing takes more lines than this. */ lines?: number }

/** A line of a word box (data-fit-word), em: its leading-[1.15]. */
const LINE = 1.15;
/** Changing the layout has to earn it: the one on screen counts this much more. */
const STAY = 1.05;
/** Sizes that settled differently after a fit (a font, a wrapped header) fit again at most this many times. */
const REFITS_MAX = 3;
/** The latest fits, by what was fitted and the box's size: coming back to the same thing is a look or two, not a search. */
const known = new Map<string, { at: number; px: number; breaks: boolean }>();
const KNOWN_MAX = 12;

/**
 * One type size for everything in a box of fixed size: the largest, `max` down to `min` px, at which each list in it
 * (data-fit-box) holds its rows and no word is wider than its line (data-fit-word). It's set on the box itself, in one
 * go before it's painted, so nothing is drawn twice while it's found and there are no unseen copies; what's inside
 * sizes itself in em. Words may only break in two (--gym-break) when even `min` can't keep them whole. `arrangements(width, height)`: the ways the box may be laid out; the one with the largest type
 * (times its weight) wins, the first when none
 * fits. `content` is what the words are: a change fits again, and so does the box
 * changing size. Answers whether it all fits even at `min`.
 */
export function useFitType<T extends HTMLElement>(content: string, max: number, min: number, arrangements: (width: number, height: number) => Arrangement[]): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const fonts = useFontsReady();
  const [fitted, setFitted] = useState({ content: "", fits: true });
  const ways = useRef(arrangements);
  ways.current = arrangements;
  const shown = useRef({ at: -1, of: 0 });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const boxes = [...box.querySelectorAll<HTMLElement>("[data-fit-box]")];
    const words = [...box.querySelectorAll<HTMLElement>("[data-fit-word]")];
    let lines = Infinity;
    const holds = (px: number) => {
      box.style.fontSize = `${px}px`;
      return boxes.every(part => part.clientHeight > 0 && part.scrollHeight <= part.clientHeight + 1) && words.every(line => line.scrollWidth <= line.clientWidth + 1 && line.clientHeight <= (lines + 0.4) * LINE * px);
    };
    // A word that breaks fits any line, so while looking they don't: one too wide sticks out and is seen.
    let breaks = false;
    const breakWords = (on: boolean) => { breaks = on; box.style.setProperty("--gym-break", on ? "break-word" : "normal"); };
    const sizes = () => [box, ...boxes].map(part => `${part.clientWidth}x${part.clientHeight}`).join();
    let settled = "", refits = 0, outer = "";
    const fit = () => {
      if (box.clientHeight <= 0 || sizes() === settled) return;
      const now = `${box.clientWidth}x${box.clientHeight}`;
      refits = now === outer ? refits + 1 : 0;
      if (refits > REFITS_MAX) return;
      outer = now;
      const tries = ways.current(box.clientWidth, box.clientHeight);
      const key = `${now}|${max}|${min}|${content}`;
      const done = (at: number, px: number) => {
        known.delete(key);
        known.set(key, { at, px, breaks });
        if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!);
        shown.current = { at, of: tries.length };
        const fits = holds(px);
        setFitted(old => (old.content === content && old.fits === fits ? old : { content, fits }));
        settled = sizes();
      };
      const before = known.get(key);
      if (before && tries[before.at]) {
        breakWords(before.breaks);
        tries[before.at].apply(box);
        lines = tries[before.at].lines ?? Infinity;
        // Still the largest it holds (a font may have arrived since).
        if ((before.px >= max || !holds(before.px + 1)) && holds(before.px)) return done(before.at, before.px);
      }
      const stay = shown.current.of === tries.length ? shown.current.at : -1;
      let best = { score: 0, px: min, at: 0 };
      // The likeliest first: a good one early puts the rest out without a look.
      const promise = (way: Arrangement) => (way.weight ?? 1) * Math.min(max, way.most ?? max);
      const order = tries.map((_, at) => at).sort((a, b) => Number(b === stay) - Number(a === stay) || promise(tries[b]) - promise(tries[a]) || a - b);
      const look = () => {
        for (const at of order) {
          const weight = (tries[at].weight ?? 1) * (at === stay ? STAY : 1);
          // The least that beats the best so far: most ways are out after one look.
          let low = Math.max(min, Math.floor(best.score / weight) + 1), high = Math.min(max, tries[at].most ?? max);
          if (low > high) continue;
          tries[at].apply(box);
          lines = tries[at].lines ?? Infinity;
          // Worked out closely, the most is often it, or one over.
          let found = false;
          for (let looks = 0; tries[at].most !== undefined && looks < 2 && high >= low && !found; looks++) {
            if (holds(high)) { found = true; low = high; } else high--;
          }
          if (!found && (low > high || !holds(low))) continue;
          while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (holds(middle)) low = middle; else high = middle - 1;
          }
          best = { score: low * weight, px: low, at };
        }
      };
      breakWords(false);
      look();
      if (!best.score) { breakWords(true); look(); }
      tries[best.at]?.apply(box);
      lines = tries[best.at]?.lines ?? Infinity;
      done(best.at, best.px);
    };
    fit();
    const observer = new ResizeObserver(fit);
    for (const part of [box, ...boxes]) observer.observe(part);
    return () => observer.disconnect();
  }, [content, max, min, fonts]);
  // Until this content has been fitted, it fits: the last one's answer says nothing about it.
  return [ref, fitted.content !== content || fitted.fits];
}
