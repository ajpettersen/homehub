// The measuring half of kioskTextFit.ts: a list renders an invisible copy of
// all its rows (the measurer), reads their heights, and asks for a smaller type
// step until they fit or the floor is reached. Hooks stay above every early
// return (test:kiosk-hooks).

import { useCallback, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { appliedTextFontStack, kioskFontsVersion, subscribeKioskFonts } from "@/lib/kioskClockFonts";
import { allFit, nextStep, ROW_TYPE_SMALLEST } from "./kioskTextFit";

/**
 * The box a measurer's rows sit in: unseen, untouchable, and of no height, so
 * it never makes its card overflow (the layout check counts that as clipping).
 */
export const MEASURER = "pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden";

/**
 * 0 until the web fonts have loaded, then a number that changes whenever the
 * wall screen's font changes (Settings → Wall screen → Font) or a font file
 * finishes loading, so rows are measured again in the letters they're drawn in.
 * Use it as a key or a dependency; it's truthy once there's something to measure.
 */
export function useFontsReady(): number {
  return useSyncExternalStore(subscribeKioskFonts, kioskFontsVersion, kioskFontsVersion);
}

/** What a measurer read: each row's height, and whether any text marked `data-fit-text` wraps. */
export interface Measured { heights: number[]; wraps: boolean }

/**
 * The heights of `ref`'s direct children (the measurer's rows), read after
 * layout, and whether any of their `data-fit-text` lines wraps. Null until
 * they have been read for this `key` (what's drawn, its width and its type
 * step), so a stale reading is never used.
 */
export function useMeasured(ref: React.RefObject<HTMLElement | null>, key: string): Measured | null {
  const fonts = useFontsReady();
  const fullKey = `${key}|${fonts}`;
  const [read, setRead] = useState<(Measured & { key: string }) | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const heights = [...box.children].map(child => (child as HTMLElement).offsetHeight);
    const wraps = [...box.querySelectorAll<HTMLElement>("[data-fit-text]")].some(line => {
      const lineHeight = parseFloat(getComputedStyle(line).lineHeight) || 24;
      return line.offsetHeight > lineHeight * 1.5;
    });
    setRead(old => old && old.key === fullKey && old.wraps === wraps && old.heights.length === heights.length && old.heights.every((height, i) => height === heights[i]) ? old : { key: fullKey, heights, wraps });
  });
  return read && read.key === fullKey ? read : null;
}

/**
 * useMeasured for lists drawn at several widths at once (the gym screen's workout cards and their headers, each
 * measured at a ladder of widths it may be drawn at): each measurer's children's heights, by its id
 * (`boxes.current[id]`), read after layout. Null until every one has been read for this `key`, then not read again
 * until the key changes: it must name everything the boxes are drawn from. (There can be thousands of rows, and
 * reading them on every tap is what made the gym tablet slow to answer one.)
 */
export function useMeasuredLists(boxes: React.RefObject<Record<number, HTMLElement | null>>, ids: number[], key: string): Record<number, number[]> | null {
  const fonts = useFontsReady();
  const fullKey = `${key}|${ids.join(",")}|${fonts}`;
  const [read, setRead] = useState<{ key: string; heights: Record<number, number[]> } | null>(null);
  useLayoutEffect(() => {
    if (read?.key === fullKey) return;
    const heights: Record<number, number[]> = {};
    for (const id of ids) {
      const box = boxes.current?.[id];
      if (!box) return;
      heights[id] = [...box.children].map(child => (child as HTMLElement).offsetHeight);
    }
    setRead({ key: fullKey, heights });
  });
  return read && read.key === fullKey ? read.heights : null;
}

/**
 * Whether a word is too wide for its line in each box (`ids` in `boxes`): true where some text's longest word is
 * wider than the room its element has, so the browser breaks it in the middle (the boxes wrap with break-words, so
 * their heights stay true; the words are measured with a canvas in each element's own font). Null until measured
 * for `key`, then not measured again until it changes, as useMeasuredLists.
 */
export function useMeasuredOverflow(boxes: React.RefObject<Record<number, HTMLElement | null>>, ids: number[], key: string): Record<number, boolean> | null {
  const fonts = useFontsReady();
  const fullKey = `${key}|${ids.join(",")}|${fonts}`;
  const [read, setRead] = useState<{ key: string; over: Record<number, boolean> } | null>(null);
  useLayoutEffect(() => {
    if (read?.key === fullKey) return;
    const over: Record<number, boolean> = {};
    for (const id of ids) {
      const box = boxes.current?.[id];
      if (!box) return;
      over[id] = wordTooWide(box);
    }
    setRead({ key: fullKey, over });
  });
  return read && read.key === fullKey ? read.over : null;
}

let wordCanvas: CanvasRenderingContext2D | null = null;
/** Displays that sit inside a line rather than making one. */
const INLINE = new Set(["inline", "inline-block", "inline-flex"]);
/** Whether any text in `box` has a word wider than its element's line (hyphenated words may break after a hyphen). */
function wordTooWide(box: HTMLElement): boolean {
  wordCanvas ??= document.createElement("canvas").getContext("2d");
  if (!wordCanvas) return false;
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const seen = new Set<Element>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || seen.has(element) || !node.textContent?.trim()) continue;
    seen.add(element);
    const style = getComputedStyle(element);
    // Words in a span (or an inline block, at most the line's width) have the room of the line they sit on.
    let line: Element = element;
    while (line.parentElement && line !== box && INLINE.has(getComputedStyle(line).display)) line = line.parentElement;
    const lineStyle = line === element ? style : getComputedStyle(line);
    const room = line.clientWidth - parseFloat(lineStyle.paddingLeft) - parseFloat(lineStyle.paddingRight);
    if (room <= 0) continue;
    wordCanvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const text = style.textTransform === "uppercase" ? (element.textContent ?? "").toUpperCase() : element.textContent ?? "";
    const words = text.split(/\s+/).flatMap(word => word.split(/(?<=-)/)).filter(Boolean);
    if (words.some(word => wordCanvas!.measureText(word).width > room + 0.5)) return true;
  }
  return false;
}

/**
 * The type step one list needs: it measures at `level`, and when its rows
 * don't fit in `room`, asks for the next smaller step, but only while some
 * text wraps and they would all fit if none did (otherwise smaller type can't
 * bring the whole list in, so it keeps its size and pages or shows "+N more").
 * What it asked is kept while `content` stays the same.
 */
export function useStepNeed(content: string, level: number, measured: Measured | null, room: number, smallest = ROW_TYPE_SMALLEST): number {
  const [asked, setAsked] = useState<{ content: string; need: number }>({ content, need: 0 });
  const current = asked.content === content ? asked.need : 0;
  useLayoutEffect(() => {
    if (!measured || room <= 0) return;
    const { heights } = measured;
    const couldAllFit = heights.length * Math.min(...heights) <= room;
    const need = nextStep(current, level, allFit(heights, room) || !measured.wraps || !couldAllFit, smallest);
    if (need !== current || asked.content !== content) setAsked({ content, need });
  });
  return current;
}

/**
 * One type step shared by several lists (a tab's columns): each reports what it
 * needs, and all wear the smallest any needed, never below `start`. Lists
 * that are gone stop counting (`ids`).
 */
export function useSharedStep(start: number, ids: string[]): [number, (id: string, need: number) => void] {
  const [needs, setNeeds] = useState<Record<string, number>>({});
  const report = useCallback((id: string, need: number) => {
    setNeeds(old => (old[id] === need ? old : { ...old, [id]: need }));
  }, []);
  const idKey = ids.join("\u0000");
  const level = useMemo(() => Math.max(start, ...idKey.split("\u0000").map(id => needs[id] ?? 0)), [start, idKey, needs]);
  return [level, report];
}

/**
 * An element's width and height, kept current, through a callback ref: unlike
 * useSize it follows the element when it's swapped for another (a list that
 * only exists while there's something to list).
 */
export function useBoxSize<T extends HTMLElement>(): [(element: T | null) => void, { width: number; height: number }] {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const update = () => setSize(current => current.width === element.clientWidth && current.height === element.clientHeight
      ? current : { width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size];
}

let textCanvas: CanvasRenderingContext2D | null | undefined;
/** A line of text's width at `px` in the wall screen's own font (0 where there's no canvas). */
export function textWidth(text: string, px: number, weight = 400): number {
  if (textCanvas === undefined) textCanvas = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!textCanvas) return 0;
  textCanvas.font = `${weight} ${px}px ${kioskTextFamily()}`;
  return textCanvas.measureText(text).width;
}

/** The family the wall screen's text is drawn in: the chosen font's text face, else the page's own. */
export function kioskTextFamily(): string {
  return appliedTextFontStack() ?? getComputedStyle(document.body).fontFamily;
}

/**
 * Lines `text` needs at `px` in `width` px, for rows whose height must be known
 * before they're drawn (Home's Coming up). Twelve percent spare for where
 * wrapped words break; at most `max`.
 */
export function linesFor(text: string, px: number, width: number, max = 3): number {
  if (width <= 0) return 1;
  const wide = textWidth(text, px);
  // One line needs no spare (it either fits or it doesn't); wrapped lines lose some width where words break.
  return wide <= width - 2 ? 1 : Math.max(2, Math.min(max, Math.ceil(wide / (width * 0.88))));
}
