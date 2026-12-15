// Home's time-aware tile (Today / Tonight / Tomorrow, lib/kioskTimeTile.ts): a still tile in the
// `staticTile` slot of the row along the bottom. No tap: it only says what's next.

import { Backpack, Bus, Cake, CalendarDays, CloudSun, Sofa, Trash2, UtensilsCrossed } from "lucide-react";
import { KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { TileShell, type TileSize } from "@/components/kiosk/KioskHomeTiles";
import type { TimeTile, TimeTileLine } from "@/lib/kioskTimeTile";

const ICONS: Record<TimeTileLine["icon"], typeof Backpack> = {
  school: Backpack, noschool: Sofa, weather: CloudSun, event: CalendarDays, dinner: UtensilsCrossed, bus: Bus, trash: Trash2, occasion: Cake,
};

/** How many lines the tile has room for: the row tile's content area holds four (two when compact), slim one. */
export function timeTileLines(size: TileSize, compact: boolean): number {
  if (size === "slim") return 1;
  return compact ? 2 : 4;
}

export function TimeTileView({ size, glass, tone, tile, compact }: { size: TileSize; glass: string; tone: string; tile: TimeTile; compact: boolean }) {
  const lines = tile.lines.slice(0, timeTileLines(size, compact));
  const HeadIcon = tile.phase === "today" ? CloudSun : tile.phase === "tonight" ? UtensilsCrossed : CalendarDays;
  const text = compact || size === "slim" ? "text-base" : KIOSK_TEXT.meta.replace("font-medium", "font-normal");
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<HeadIcon />} label={tile.title} ariaLabel={`${tile.title}: ${tile.lines.map(line => line.text).join(". ")}`}>
      {lines.map(line => {
        const Icon = ICONS[line.icon];
        return (
          <span key={line.key} className={`flex h-6 min-w-0 shrink-0 items-center gap-2 ${text} ${line.icon === "occasion" ? "text-primary" : ""}`}>
            {size === "row" && <Icon aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 truncate">{line.text}</span>
          </span>
        );
      })}
    </TileShell>
  );
}
