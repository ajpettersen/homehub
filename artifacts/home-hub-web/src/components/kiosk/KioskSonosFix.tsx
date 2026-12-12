import { X } from "lucide-react";

/**
 * "Fix Sport Court": the one-time steps that let Spotify reach a Sonos room,
 * for a parent standing at the wall screen. Only words; nothing here changes
 * a setting (that happens in the Sonos and Spotify apps). Settings → Wall
 * Screen → Sonos shows the same steps with the household's Spotify account
 * named. Short enough to fit without scrolling.
 */
export function KioskSonosFix({ room, onClose }: { room: string; onClose: () => void }) {
  const steps = [
    "On a phone, open the Sonos app → Settings → Services & Voice.",
    "Under Music & Content, add Spotify, or check it's signed in with the same Spotify account as HomeHub.",
    `Open the Spotify app on that account, play anything, tap the speaker icon and pick ${room}.`,
    "Come back and play it here again. It only needs doing once.",
  ];
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4 backdrop-blur-md" role="dialog" aria-modal="true" aria-label={`Fix ${room}`} onClick={onClose}>
      <div className="flex max-h-full w-full max-w-2xl flex-col gap-4 overflow-hidden rounded-3xl bg-white p-6 text-foreground shadow-2xl dark:bg-neutral-900" onClick={event => event.stopPropagation()}>
        <div className="flex items-start gap-3">
          <h2 className="min-w-0 flex-1 text-2xl font-bold leading-tight">Set up {room} for Spotify</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="-m-2 flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-black/10">
            <X className="h-7 w-7" />
          </button>
        </div>
        <ol className="flex min-h-0 flex-col gap-3">
          {steps.map((step, index) => (
            <li key={step} className="flex items-start gap-3 text-lg leading-snug">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-lg font-bold text-primary-foreground">{index + 1}</span>
              <span className="min-w-0 pt-1">{step}</span>
            </li>
          ))}
        </ol>
        <p className="text-base text-foreground/70">A parent can see which Spotify account HomeHub uses in Settings → Music → Sonos speakers.</p>
        <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-primary text-lg font-bold text-primary-foreground active:scale-95">Got it</button>
      </div>
    </div>
  );
}
