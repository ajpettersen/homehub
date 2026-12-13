import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { preparePhoto } from "@/components/settings/WallScreenPhotoSection";

interface FrameSettings {
  idleMinutes: number;
  photoVersion: string | null;
  choices?: number[];
}

const DEFAULT_CHOICES = [0, 1, 2, 5, 10, 15, 30, 60];

function choiceLabel(minutes: number): string {
  if (minutes === 0) return "Off";
  if (minutes === 60) return "1 hour";
  return `${minutes} min`;
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

type Busy = "upload" | "remove" | number | null;

/**
 * Settings → Wall screen → Picture frame: after a while with no touch, the
 * wall screen fades to one photo inside a white mat, and a touch wakes it.
 * Its own photo, separate from the background.
 */
export function WallScreenFrameSection() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState<FrameSettings | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/household/kiosk-frame", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the picture frame."));
      setSettings(await response.json() as FrameSettings);
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : "Couldn't load the picture frame." });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  /** Sends one change; the server answers with the settings as saved. */
  const send = async (kind: Busy, request: () => Promise<Response>, fallback: string, saved: string) => {
    setBusy(kind);
    setMessage(null);
    try {
      const response = await request();
      if (!response.ok) throw new Error(await errorFrom(response, fallback));
      const body = await response.json() as FrameSettings;
      setSettings(current => ({ ...current, ...body }));
      setMessage({ error: false, text: saved });
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : fallback });
    } finally {
      setBusy(null);
    }
  };

  const chooseTime = (idleMinutes: number) => {
    if (busy !== null || idleMinutes === settings?.idleMinutes) return;
    void send(idleMinutes, () => fetch("/api/household/kiosk-frame", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idleMinutes }),
    }), "Couldn't save that.", "Saved. The wall screen picks it up within a minute.");
  };

  const upload = async (file: File) => {
    setBusy("upload");
    setMessage(null);
    let image: string;
    try {
      image = await preparePhoto(file);
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : "Couldn't read that photo." });
      setBusy(null);
      return;
    }
    await send("upload", () => fetch("/api/household/kiosk-frame-photo", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
    }), "Couldn't save the photo.", "Photo saved. The wall screen picks it up within a minute.");
  };

  const remove = () => {
    if (!window.confirm("Remove the picture frame photo? The wall screen won't fade to a photo until you add another.")) return;
    void send("remove", () => fetch("/api/household/kiosk-frame-photo", { method: "DELETE" }),
      "Couldn't remove the photo.", "Photo removed.");
  };

  if (!settings) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  const hasPhoto = !!settings.photoVersion;
  const choices = settings.choices?.length ? settings.choices : DEFAULT_CHOICES;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        When nobody has touched the wall screen for a while, it fades to a photo in a white mat, like a picture on the wall.
        A touch brings the dashboard back. Reminders, timers and Talk wake it on their own, and from 10 pm to 6 am the night clock shows instead.
      </p>

      <div className="flex flex-wrap items-start gap-4">
        {/* A small wall screen showing the frame, as it will look. */}
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy !== null}
          aria-label={hasPhoto ? "Choose a different frame photo" : "Choose a frame photo"}
          className="relative flex aspect-[3/4] w-36 shrink-0 items-center justify-center overflow-hidden rounded-xl border-[6px] border-neutral-900 bg-[#f6f4ef] p-3 shadow-md transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-80 dark:border-neutral-700"
        >
          {hasPhoto ? (
            <img
              src={`/api/household/kiosk-frame-photo?v=${encodeURIComponent(settings.photoVersion!)}`}
              alt="The picture frame photo"
              className="max-h-full max-w-full shadow-[0_0_0_2px_#fff,0_0_0_3px_rgb(0_0_0/0.1)]"
            />
          ) : (
            <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 border-2 border-dashed border-neutral-300 text-xs font-bold text-neutral-500">
              {busy === "upload" ? <Loader2 className="h-6 w-6 animate-spin" /> : <ImagePlus className="h-6 w-6" />}
              Add a photo
            </span>
          )}
          {busy === "upload" && hasPhoto && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white"><Loader2 className="h-6 w-6 animate-spin" /></span>
          )}
        </button>

        <div className="min-w-[15rem] flex-1 space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => inputRef.current?.click()} disabled={busy !== null}>
              {busy === "upload" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
              {hasPhoto ? "Choose a different photo" : "Choose a photo"}
            </Button>
            {hasPhoto && (
              <Button type="button" variant="ghost" onClick={remove} disabled={busy !== null}>
                {busy === "remove" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                Remove photo
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">The whole photo is shown, never cropped, and the mat fills the rest. A photo the same shape as the screen (tall for a tablet hung upright) fills it best.</p>
        </div>
      </div>

      <fieldset className="space-y-2" disabled={busy !== null}>
        <legend className="text-sm font-semibold">Show it after</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Show the picture frame after">
          {choices.map(minutes => {
            const active = settings.idleMinutes === minutes;
            return (
              <button
                key={minutes}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => chooseTime(minutes)}
                className={`flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted"}`}
              >
                {busy === minutes ? <Loader2 className="h-4 w-4 animate-spin" /> : active && <Check className="h-4 w-4 text-primary" />}
                {choiceLabel(minutes)}
              </button>
            );
          })}
        </div>
        {!hasPhoto && settings.idleMinutes > 0 && (
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">Add a photo to switch it on.</p>
        )}
      </fieldset>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
