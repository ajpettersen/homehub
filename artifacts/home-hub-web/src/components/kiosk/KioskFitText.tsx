// One line of words that must be read whole (a name, a countdown, a song) in a
// spot with a fixed width: instead of "…" it gets smaller until it fits, down
// to `min` of its size, and only then wraps onto more lines (owner,
// 2026-12-17: nothing on the wall screen is cut off). For lists whose rows can
// grow, see kioskTextFit.ts.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { textWidth, useBoxSize, useFontsReady } from "./useTextFit";

interface Fit { scale: number; wrap: boolean; natural: number }

export function FitText({ children, className = "", min = 0.75, oneLine = false, wordMin }: {
  children: React.ReactNode;
  /** The text's own classes (size, weight, colour, alignment). */
  className?: string;
  /** The smallest it may get, as a share of its size, before it wraps instead. */
  min?: number;
  /**
   * For a row whose height can't grow (a cover's caption, a fixed music row): at `min` it stays on one
   * line and only then ends in "…", the last resort.
   */
  oneLine?: boolean;
  /**
   * Wrapped, it may get smaller than `min`, down to this share, so its longest word fits the line rather than
   * breaking in two ("Westminster" in a narrow pill, in a wide face). Below it, the word breaks, last.
   */
  wordMin?: number;
}) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const fonts = useFontsReady();
  const [fit, setFit] = useState<Fit>({ scale: 1, wrap: false, natural: 0 });
  useLayoutEffect(() => {
    const box = outer.current;
    const text = inner.current;
    if (!box || !text) return;
    // Wrapped: `min`, or smaller (not below `wordMin`) when that's what it takes for the longest word to fit a line.
    const wrapScale = (room: number) => {
      if (wordMin === undefined || wordMin >= min || oneLine) return min;
      const style = getComputedStyle(box);
      const px = parseFloat(style.fontSize) || 16;
      const longest = Math.max(0, ...(text.textContent ?? "").split(/\s+|(?<=-)/).map(word => textWidth(word, px, Number(style.fontWeight) || 400)));
      if (longest <= 0) return min;
      return Math.max(wordMin, Math.min(min, Math.floor((room - 2) / longest * 100) / 100));
    };
    const measure = () => {
      // The words' width at full size, from their width at the size they're drawn now (on one line while measuring).
      text.style.whiteSpace = "nowrap";
      const range = document.createRange();
      range.selectNodeContents(text);
      const natural = Math.ceil(range.getBoundingClientRect().width / Number(text.dataset.scale || 1));
      text.style.whiteSpace = "";
      // The box asks for the words' full width (below), so what it gets is the room: a place that sizes to its
      // words (a pill, a chip) doesn't shrink with them and push them smaller again.
      const room = box.clientWidth;
      if (room <= 0 || natural <= 0) return;
      const wanted = natural <= room ? 1 : Math.floor((room - 1) / natural * 100) / 100;
      const next: Fit = wanted >= min ? { scale: wanted, wrap: false, natural } : { scale: wrapScale(room), wrap: true, natural };
      setFit(old => (old.scale === next.scale && old.wrap === next.wrap && old.natural === next.natural ? old : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [children, min, fonts, oneLine, wordMin]);
  return (
    // As wide as the words at full size, never wider than its place: what's left is the room it fits into.
    <span ref={outer} className={`block min-w-0 max-w-full ${className}`} style={fit.natural ? { width: fit.natural + 1 } : undefined}>
      <span ref={inner} data-scale={fit.scale} data-fit-text
        className={fit.wrap ? (oneLine ? "block truncate" : "block break-words") : "block whitespace-nowrap"}
        style={{ fontSize: fit.scale < 1 ? `${fit.scale}em` : undefined, lineHeight: fit.wrap && !oneLine ? 1.2 : undefined }}>
        {children}
      </span>
    </span>
  );
}

/**
 * Words in a box of fixed height (a reward tile's name): they wrap, and get
 * smaller a pixel at a time, from `max` down to `min` px, until all of them
 * fit. Never "…". Text inside takes its size from here (no text-size class).
 */
export function FitBlock({ children, className = "", max, min, lineHeight = 1.2, contentKey, onFit }: {
  children: React.ReactNode; className?: string; max: number; min: number; lineHeight?: number;
  /** What the words are, when `children` isn't plain text (a day of meals): a change starts again from `max`. */
  contentKey?: string;
  /**
   * Told, once it has settled, whether the words fit (false: even at `min` they don't) and at what size, so
   * the caller can show something shorter instead.
   */
  onFit?: (fits: boolean, px: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const fonts = useFontsReady();
  const [px, setPx] = useState(max);
  // Start again from the largest size when the words, the box's width or the screen change. Never on the box's
  // own height: a box sized by its words (`max-h-…`) gets shorter as they shrink, which would start it over forever.
  const [key, setKey] = useState("");
  const [screen, setScreen] = useState(() => (typeof window === "undefined" ? "" : `${window.innerWidth}x${window.innerHeight}`));
  useEffect(() => {
    const onResize = () => setScreen(`${window.innerWidth}x${window.innerHeight}`);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const now = `${contentKey ?? String(children)}|${element.clientWidth}|${screen}|${fonts}|${max}`;
    if (now !== key) { setKey(now); setPx(max); return; }
    const over = element.scrollHeight > element.clientHeight + 1;
    if (over && px > min) setPx(px - 1);
    else onFit?.(!over, px);
  });
  return (
    <div ref={box} className={`overflow-hidden break-words ${className}`} style={{ fontSize: px, lineHeight }}>
      <div data-fit-text>{children}</div>
    </div>
  );
}

/**
 * A Home pill's words (the clock's pills; the bus pill only in a short window's bar, where nothing can grow):
 * smaller and on more lines rather than "…", never taller than the clock's row has room for.
 * - Its box asks for the words' width at full size (measured on a canvas in the wall screen's font), not for what
 *   they take at the size they're drawn, like FitText: a pill sized by its words otherwise got narrower as they
 *   shrank, which started FitBlock over at full size, forever (React's "Maximum update depth" took Home down in a
 *   short window's bar, where two pills share one row).
 * - It never starts bigger than the size at which its longest word fits the line, so a narrow pill shows
 *   "School / bus", not "Schoo / l bus" (FitBlock only looks at height). A word still breaks at `min`, last.
 * - `tall`: a short window's bar, where two pills share a row (each as wide as `usePillWidths` asks): room for
 *   four lines at the smallest size (the longest name a departure can have, 40 letters, needs four).
 */
export function FitPillText({ text, tall = false }: { text: string; tall?: boolean }) {
  const fonts = useFontsReady();
  const [box, size] = useBoxSize<HTMLSpanElement>();
  // Figures are tabular here (each about as wide as a 0), plus a few px for where the canvas and the page differ.
  // A line may also break after a hyphen ("Maximilian-" / "Alexander"), so that's where a word ends.
  const [natural, longest] = useMemo(() => {
    const at = (words: string) => textWidth(words.replace(/\d/g, "0"), PILL_TEXT.max, 500);
    return [Math.ceil(at(text)) + 4, Math.max(0, ...text.split(/\s+|(?<=-)/).map(at))];
  }, [text, fonts]);
  const max = size.width > 0 && longest > 0
    ? Math.max(PILL_TEXT.min, Math.min(PILL_TEXT.max, Math.floor((PILL_TEXT.max * (size.width - 2)) / longest)))
    : PILL_TEXT.max;
  return (
    <span ref={box} className="block min-w-0 max-w-full" style={{ width: natural }}>
      <FitBlock className={`${tall ? "max-h-[3.375rem]" : "max-h-12"} tabular-nums`} max={max} min={PILL_TEXT.min} lineHeight={1.2}>{text}</FitBlock>
    </span>
  );
}

/** A pill's words: 18 px (the pill's text-lg) down to 11 px. */
const PILL_TEXT = { max: 18, min: 11 } as const;

/**
 * How wide a Home pill asks to be in a short window's bar, where two share one row (styles for the pill's button).
 * - `flexBasis`: what its words need to fit in four lines at the smallest size, beside its icon and padding (and the
 *   bus pill's countdown, `trailing`). The row starts each pill there and shares what's left evenly up to the
 *   words' full width; when the two don't fit, the second wraps onto the row's hidden line (KioskHomeHeader).
 *   Started at the same width, a pill with a long name and a countdown got a sliver for its words in a 1024 px
 *   wide window ("Westmi / nster", "Elementary School" cut off) while the other pill had room to spare.
 * - `minWidth`: never narrower than its longest word at the smallest size, so a word never breaks (at most half the
 *   row, 17cqw of the bar's 34).
 */
export function usePillWidths(text: string, trailing = ""): { flexBasis: number; minWidth: string } {
  const fonts = useFontsReady();
  return useMemo(() => {
    const at = (words: string, px: number) => textWidth(words.replace(/\d/g, "0"), px, 500);
    const longest = Math.max(0, ...text.split(/\s+|(?<=-)/).map(word => at(word, PILL_TEXT.min)));
    // Four lines hold about 3.2 lines' worth of words: lines break between words, never mid-word.
    const words = Math.ceil(Math.max(longest, at(text, PILL_TEXT.min) / 3.2)) + 6;
    // The button's padding (16 + 16), its icon (20) and the gap after it (8); the countdown and the gap before it.
    const around = 60 + (trailing ? Math.ceil(at(trailing, PILL_TEXT.max)) + 8 : 0);
    return { flexBasis: words + around, minWidth: `min(${Math.ceil(longest) + 6 + around}px, calc(17cqw - 4px))` };
  }, [text, trailing, fonts]);
}
