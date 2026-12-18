// One line of words that must be read whole (a name, a countdown, a song) in a
// spot with a fixed width: instead of "…" it gets smaller until it fits, down
// to `min` of its size, and only then wraps onto more lines (owner,
// 2026-12-17: nothing on the wall screen is cut off). For lists whose rows can
// grow, see kioskTextFit.ts.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFontsReady } from "./useTextFit";

interface Fit { scale: number; wrap: boolean; natural: number }

export function FitText({ children, className = "", min = 0.75, oneLine = false }: {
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
}) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const fonts = useFontsReady();
  const [fit, setFit] = useState<Fit>({ scale: 1, wrap: false, natural: 0 });
  useLayoutEffect(() => {
    const box = outer.current;
    const text = inner.current;
    if (!box || !text) return;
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
      const next: Fit = wanted >= min ? { scale: wanted, wrap: false, natural } : { scale: min, wrap: true, natural };
      setFit(old => (old.scale === next.scale && old.wrap === next.wrap && old.natural === next.natural ? old : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [children, min, fonts, oneLine]);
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
