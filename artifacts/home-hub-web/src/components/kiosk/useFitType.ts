import { useLayoutEffect, useRef, useState } from "react";
import { useFontsReady } from "./useTextFit";

/**
 * The largest type, `max` down to `min` px, at which everything in a box of fixed size fits it and no word is wider than
 * its line (elements marked data-fit-word). It's set on the box itself, in one go before it's painted, so nothing is
 * drawn again while it's found; what's inside sizes itself in em. `content` is what the words are: a change fits again,
 * and so does the box changing size. Answers whether they fit even at `min`. `arrangements`: other ways to lay the box
 * out (columns, say), set on it the same way; the one with the largest type wins, the first on a tie.
 */
export function useFitType<T extends HTMLElement>(content: string, max: number, min: number, arrangements: ((box: T) => void)[] = []): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const fonts = useFontsReady();
  const [fits, setFits] = useState(true);
  const ways = useRef(arrangements);
  ways.current = arrangements;
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const holds = (px: number) => {
      box.style.fontSize = `${px}px`;
      return box.scrollHeight <= box.clientHeight + 1
        && ![...box.querySelectorAll<HTMLElement>("[data-fit-word]")].some(line => line.scrollWidth > line.clientWidth + 1);
    };
    const fit = () => {
      if (box.clientHeight <= 0) return;
      const largest = () => {
        let low = min, high = max;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (holds(middle)) low = middle; else high = middle - 1;
        }
        return low;
      };
      let best = -1, way = 0;
      ways.current.forEach((arrange, index) => {
        arrange(box);
        const px = largest();
        if (px > best) { best = px; way = index; }
      });
      if (ways.current.length > 1) ways.current[way](box);
      setFits(holds(ways.current.length ? best : largest()));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [content, max, min, fonts]);
  return [ref, fits];
}
