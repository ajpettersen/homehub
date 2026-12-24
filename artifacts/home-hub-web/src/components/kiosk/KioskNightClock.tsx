// The night clock: a dim, full-screen clock during the night hours; a tap peeks at the screen.

import { useEffect } from "react";
import { Moon } from "lucide-react";
import { setWallNightClock } from "@/lib/wallAppNight";

export function NightClock({ now, onWake }: { now: Date; onWake: () => void }) {
  // While it's on screen the wall app dims the backlight (Settings → Wall screen → Dim at night). Anything that
  // takes it down (a tap, a timer, an alarm, a reminder, Talk) unmounts it, and the screen is bright at once.
  useEffect(() => {
    setWallNightClock(true);
    return () => setWallNightClock(false);
  }, []);
  return (
    <button
      type="button"
      data-kiosk-lettering
      onClick={onWake}
      className="flex min-h-screen w-full cursor-none select-none flex-col items-center justify-center bg-black text-neutral-500"
      aria-label="Wake the screen"
    >
      <Moon className="mb-6 h-10 w-10" />
      <span className="kiosk-clock text-8xl">
        {now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
      </span>
      <span className="mt-4 text-2xl">Tap to wake</span>
    </button>
  );
}
