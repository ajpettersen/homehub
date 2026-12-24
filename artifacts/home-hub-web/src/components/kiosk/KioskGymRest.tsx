// The gym screen at rest, ten minutes after the last touch: the kitchen's
// resting clock (time and date, big, over the frosted background) and, while
// music is on, the kitchen Home's own Music tile for the screen's room, so a
// song can be paused without waking anything. A tap anywhere else wakes the
// screen (KioskGymScreen picks the tab).

import { useNow, GLASS, TONES, useSize } from "./kioskLayout";
import { RestingClockFace } from "./KioskIdleClock";
import { MusicTile, NARROW_ROW_TILE, HOME_ROW_TILE } from "./KioskHomeTiles";
import type { QuickMusic } from "./KioskMusic";

export function KioskGymRest({ music, compact, onWake, onOpenMusic }: {
  music: QuickMusic;
  compact: boolean;
  onWake: () => void;
  onOpenMusic: () => void;
}) {
  // Its own clock, so the rest of the screen isn't drawn again every few seconds.
  const now = useNow(15_000);
  const [tileRef, tile] = useSize<HTMLDivElement>();
  const playing = !music.unavailable && !!music.nowPlaying;
  const time = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return (
    <div
      role="button"
      tabIndex={0}
      data-kiosk-idle-clock
      aria-label={`${time}. Tap to wake the screen`}
      onClick={onWake}
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onWake(); } }}
      className="absolute inset-0 z-[60] flex w-full cursor-none select-none flex-col items-center justify-center gap-[3vmin] bg-background/70 px-6 text-foreground backdrop-blur-2xl"
      data-testid="gym-rest"
    >
      <RestingClockFace now={now} />
      {playing && (
        // The tile's own buttons (play/pause, a playlist) work without waking; its song opens Music.
        <div ref={tileRef} className="mt-[1vmin] w-[min(40rem,100%)] cursor-auto" style={{ height: HOME_ROW_TILE[compact ? "compact" : "normal"] }}
          onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
          <MusicTile size="row" glass={GLASS} tone={TONES.violet} music={music} onOpenMusic={onOpenMusic}
            chipRoom={compact ? 0 : Math.floor((tile.width - 32) / 100)} narrow={tile.width > 0 && tile.width < NARROW_ROW_TILE} />
        </div>
      )}
    </div>
  );
}
