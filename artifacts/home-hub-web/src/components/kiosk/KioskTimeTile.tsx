// Home's time-aware tile (Today / Tonight / Tomorrow, lib/kioskTimeTile.ts): a still tile in the
// `staticTile` slot of the row along the bottom. No tap: it only says what's next.

import { useLayoutEffect, useRef, useState } from "react";
import { Backpack, Bus, Cake, CalendarDays, CloudSun, Sofa, Trash2, UtensilsCrossed } from "lucide-react";
import { TileShell, type TileSize } from "@/components/kiosk/KioskHomeTiles";
import { keepMostUseful, type TimeTile, type TimeTileLine } from "@/lib/kioskTimeTile";
import { useFontsReady } from "./useTextFit";

const ICONS: Record<TimeTileLine["icon"], typeof Backpack> = {
  school: Backpack, noschool: Sofa, weather: CloudSun, event: CalendarDays, dinner: UtensilsCrossed, bus: Bus, trash: Trash2, occasion: Cake,
};

/**
 * How many lines the tile has room for: the row tile's content area holds four (two when compact), slim one
 * (which may still wrap to two text lines: a slim tile is 68–80 px, its label and two lines at 16 px take 56).
 */
export function timeTileLines(size: TileSize, compact: boolean): number {
  if (size === "slim") return 1;
  return compact ? 2 : 4;
}

/**
 * Type sizes the tile steps through (px, line height 1.25) before it gives up a line: every line whole is worth
 * a slightly smaller type, and a smaller type is worth more than a line. 14 px is as small as the wall screen goes.
 */
const STEPS = { row: [18, 17, 16, 15, 14], compact: [16, 15, 14], slim: [16, 15, 14] } as const;

/** Each try in order: every size with all the lines, then every size with one line fewer (the least useful), and so on. */
function tries(count: number, sizes: readonly number[]): Array<{ px: number; lines: number }> {
  const out: Array<{ px: number; lines: number }> = [];
  for (let lines = count; lines >= 1; lines--) for (const px of sizes) out.push({ px, lines });
  return out;
}

export function TimeTileView({ size, glass, tone, tile, compact }: { size: TileSize; glass: string; tone: string; tile: TimeTile; compact: boolean }) {
  const all = keepMostUseful(tile.lines, timeTileLines(size, compact));
  const HeadIcon = tile.phase === "today" ? CloudSun : tile.phase === "tonight" ? UtensilsCrossed : CalendarDays;
  const slim = size === "slim";
  const sizes = STEPS[slim ? "slim" : compact ? "compact" : "row"];
  // Rows wrap to two lines; the tile measures itself and takes the first try where nothing is cut or spills over
  // (AJ, 2026-12-15: "Tomorrow" cut its event off). Back to the first try when the words, the tile's size or the
  // letters change (a font file arriving, or another font picked in Settings → Wall screen → Font).
  const body = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState(0);
  // Lines too long for their two lines even at the smallest type: no count of lines makes them fit (each line has
  // the tile's whole width), so they give way first, not more useful lines that fit.
  const [unfit, setUnfit] = useState<string[]>([]);
  const [box, setBox] = useState("");
  const fonts = useFontsReady();
  const words = all.map(line => line.text).join("|");
  const key = `${words}|${box}|${fonts}`;
  const [measured, setMeasured] = useState(key);
  if (measured !== key) { setMeasured(key); setStep(0); setUnfit([]); }
  useLayoutEffect(() => {
    const element = body.current?.parentElement;
    if (!element) return;
    const observer = new ResizeObserver(() => setBox(`${Math.round(element.clientWidth)}x${Math.round(element.clientHeight)}`));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const usable = all.filter(line => !unfit.includes(line.key));
  const steps = tries(usable.length, sizes);
  const at = steps[Math.min(step, steps.length - 1)];
  const lines = keepMostUseful(usable, at.lines);
  useLayoutEffect(() => {
    const element = body.current;
    const holder = element?.parentElement;
    if (!element || !holder) return;
    const spills = element.scrollHeight > holder.clientHeight + 1;
    const cut = [...element.querySelectorAll<HTMLElement>("[data-line]")].filter(line => line.scrollHeight > line.clientHeight + 1 || line.scrollWidth > line.clientWidth + 1);
    if (!spills && cut.length === 0) return;
    if (at.px === sizes[sizes.length - 1] && cut.length > 0 && cut.length < lines.length) {
      setUnfit(keys => [...keys, ...cut.map(line => line.dataset.key ?? "")]);
      setStep(0);
      return;
    }
    if (step < steps.length - 1) setStep(value => value + 1);
  }, [step, key, unfit, steps.length, at.px, sizes, lines.length]);
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<HeadIcon />} label={tile.title} ariaLabel={`${tile.title}: ${tile.lines.map(line => line.text).join(". ")}`}>
      <span ref={body} className={`flex min-w-0 flex-col ${slim ? "" : "gap-0.5"}`} style={{ fontSize: at.px, lineHeight: 1.25 }}>
        {lines.map(line => {
          const Icon = ICONS[line.icon];
          return (
            <span key={line.key} className={`flex min-w-0 shrink-0 items-start gap-2 ${line.icon === "occasion" ? "text-primary" : ""}`}>
              {size === "row" && <Icon aria-hidden className="mt-[0.2em] h-[1em] w-[1em] shrink-0 text-muted-foreground" />}
              {/* Two lines at most, slim too (a wider font left "Dinner · Sheet-pan chicken fajitas with pepp…" on one
                  line); "…" only if even the last try can't fit the words. */}
              <span data-line data-key={line.key} className="min-w-0 break-words line-clamp-2">{line.text}</span>
            </span>
          );
        })}
      </span>
    </TileShell>
  );
}
