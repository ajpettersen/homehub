import { Megaphone, Newspaper, Square } from "lucide-react";
import { isQuietHour } from "@/lib/kioskPopups";
import { hypeOffered, startGameHype, stopGameHype, useGameHype } from "./kioskGameHypePlayer";

/**
 * The game pop-up's big "Hype us up!" button (lib/kioskGameHype.ts, the
 * player in kioskGameHypePlayer.ts): a minute or more of hype, then Stop while
 * it plays. Both words sit in the same spot, so the button keeps one size and
 * nothing under a finger moves. Dimmed while Talk, a ringing timer, cooking
 * or a PIN pad is going; gone once this screen used the game's plays, and in
 * quiet hours. On the family news's card (`news`) it says "Play the news".
 */
export function KioskGameHypeButton({ popupKey, now, news = false }: { popupKey: string; now: Date; news?: boolean }) {
  const hype = useGameHype();
  const playing = hype.playing === popupKey;
  if (!playing && ((hypeOffered(hype, popupKey)?.left ?? 0) <= 0 || isQuietHour(now))) return null;
  const waiting = !playing && hype.busy;
  const Icon = news ? Newspaper : Megaphone;
  const words = news ? "Play the news" : "Hype us up!";
  return (
    <button
      type="button"
      // Called inside the tap, so sound the browser held back until a touch can start.
      onClick={() => { if (playing) stopGameHype(); else void startGameHype(popupKey); }}
      disabled={waiting}
      aria-label={playing ? (news ? "Stop the news" : "Stop the hype") : words}
      className="flex min-h-14 min-w-0 max-w-full shrink-0 items-center justify-center gap-3 rounded-full bg-primary px-6 py-2 text-left text-xl font-semibold leading-tight text-primary-foreground shadow-sm [text-shadow:none] active:opacity-80 disabled:opacity-50"
    >
      <span className="grid shrink-0" aria-hidden>
        <Icon className={`col-start-1 row-start-1 h-6 w-6 ${playing ? "invisible" : ""}`} />
        <Square className={`col-start-1 row-start-1 h-6 w-6 fill-current ${playing ? "" : "invisible"}`} />
      </span>
      <span className="grid min-w-0" aria-hidden>
        <span className={`col-start-1 row-start-1 break-words ${playing ? "invisible" : ""}`}>{words}</span>
        <span className={`col-start-1 row-start-1 break-words ${playing ? "" : "invisible"}`}>Stop</span>
      </span>
    </button>
  );
}
