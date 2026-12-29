import { useLayoutEffect, useRef, useState } from "react";
import { useFontsReady } from "./useTextFit";

/**
 * The largest type, `max` down to `min` px, at which everything in a box of fixed size fits it and no word is wider than
 * its line (elements marked data-fit-word). It's set on the box itself, in one go before it's painted, so nothing is
 * drawn again while it's found; what's inside sizes itself in em. `content` is what the words are: a change fits again,
 * and so does the box changing size. Answers whether they fit even at `min`.
 */
export function useFitType<T extends HTMLElement>(content: string, max: number, min: number): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const fonts = useFontsReady();
  const [fits, setFits] = useState(true);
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
      let low = min, high = max;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (holds(middle)) low = middle; else high = middle - 1;
      }
      setFits(holds(low));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [content, max, min, fonts]);
  return [ref, fits];
}
