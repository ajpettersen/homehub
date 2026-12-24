// The gym screen at rest, ten minutes after the last touch: a big date and the weather now (picture, temperature,
// one word, today's high and low), in the kitchen resting clock's look, with no time (AJ, 2026-12-24: "really only
// need weather and date on lock screen"; the gym has a clock on the wall). With no weather place set, only the date.
// While music is on, the kitchen Home's own Music tile for the screen's room sits under it, so a song can be paused
// without waking anything. A tap anywhere else wakes the screen (KioskGymScreen picks the tab). On a browser signed
// in to HomeHub, holding the date leaves (the paired tablet has no way out).

import { highLowText } from "@/lib/kioskIdleClock";
import type { GymWeather } from "@/lib/gymScreen";
import { useNow, GLASS, TONES, useSize } from "./kioskLayout";
import { HoldToExit } from "./KioskHoldToExit";
import { MusicTile, NARROW_ROW_TILE, HOME_ROW_TILE } from "./KioskHomeTiles";
import type { QuickMusic } from "./KioskMusic";
import { WeatherPicture, weatherWord } from "./KioskWeather";

export function KioskGymRest({ music, weather, compact, onWake, onOpenMusic }: {
  music: QuickMusic;
  weather: GymWeather | null;
  compact: boolean;
  onWake: () => void;
  onOpenMusic: () => void;
}) {
  // Its own minute tick, so the rest of the screen isn't drawn again.
  const now = useNow(60_000);
  const [tileRef, tile] = useSize<HTMLDivElement>();
  const playing = !music.unavailable && !!music.nowPlaying;
  const weekday = now.toLocaleDateString(undefined, { weekday: "long" });
  const day = now.toLocaleDateString(undefined, { month: "long", day: "numeric" });
  const highLow = highLowText(weather);
  return (
    <div
      role="button"
      tabIndex={0}
      data-kiosk-idle-clock
      aria-label={`${weekday}, ${day}. Tap to wake the screen`}
      onClick={onWake}
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onWake(); } }}
      className="absolute inset-0 z-[60] flex w-full cursor-none select-none flex-col items-center justify-center gap-[3vmin] bg-background/70 px-6 text-foreground backdrop-blur-2xl"
      data-testid="gym-rest"
    >
      {/* The date, big: the weekday as large as the kitchen's resting time is, the day under it like the kitchen's date. */}
      <HoldToExit className="flex flex-col items-center text-center">
        <span className="block font-semibold leading-none tracking-tight" style={{ fontSize: "min(clamp(4rem, 19vmin, 14rem), 14vw)" }}>{weekday}</span>
        <span className="mt-[2vmin] block font-medium leading-tight text-foreground/85" style={{ fontSize: "clamp(1.75rem, 7vmin, 5rem)" }}>{day}</span>
      </HoldToExit>
      {weather && (
        <span className="mt-[1vmin] flex flex-wrap items-center justify-center gap-x-[2.5vmin] gap-y-1 leading-none" style={{ fontSize: "clamp(1.5rem, 5vmin, 3.75rem)" }} data-testid="gym-rest-weather">
          <WeatherPicture code={weather.code} isDay={weather.isDay} className="h-[1.6em] w-[1.6em]" />
          <span className="font-semibold tabular-nums">{Math.round(weather.temperatureF)}°</span>
          <span className="text-foreground/80">{weatherWord(weather.code, weather.isDay)}</span>
          {highLow && <span className="tabular-nums text-foreground/70">{highLow}</span>}
        </span>
      )}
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
