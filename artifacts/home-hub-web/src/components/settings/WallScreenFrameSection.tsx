import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { preparePhoto } from "@/components/settings/WallScreenPhotoSection";
import { FRAME_DAYS, describeFrameDays } from "@/lib/kioskFrame";

interface Schedule { on: boolean; days: number; from: string; until: string }
interface FrameSettings {
  idleMinutes: number;
  schedule: Schedule;
  photoVersion: string | null;
  choices?: number[];
}

const DEFAULT_CHOICES = [0, 1, 2, 5, 10, 15, 30, 60];
const MAT = "#f6f4ef";

function choiceLabel(minutes: number): string {
  if (minutes === 0) return "Off";
  if (minutes === 60) return "1 hour";
  return `${minutes} min`;
}

/** "22:00" as the browser writes times ("10:00 PM"). */
function clockLabel(clock: string): string {
  const [hours, minutes] = clock.split(":").map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

type Busy = "upload" | "remove" | "schedule" | number | null;

/**
 * Settings → Wall screen → Picture frame: one photo, shown whole in a warm
 * mat, after a while with no touch and/or during set hours (where it
 * replaces the night clock). Its own photo, separate from the background.
 */
export function WallScreenFrameSection() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState<FrameSettings | null>(null);
  // The schedule being edited; saved with "Save schedule" or the switch.
  const [draft, setDraft] = useState<Schedule | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/household/kiosk-frame", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the picture frame."));
      const body = await response.json() as FrameSettings;
      setSettings(body);
      setDraft(body.schedule);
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
      setDraft(body.schedule);
      setMessage({ error: false, text: saved });
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : fallback });
    } finally {
      setBusy(null);
    }
  };

  const saveTiming = (kind: Busy, idleMinutes: number, schedule: Schedule) => send(kind, () => fetch("/api/household/kiosk-frame", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idleMinutes, schedule }),
  }), "Couldn't save that.", "Saved. The wall screen picks it up within a minute.");

  const upload = async (file: File) => {
    setBusy("upload");
    setMessage(null);
    let image: string;
    try {
      // Re-drawn in the browser: shrinks it and drops the camera's metadata (the server strips it again).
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
    if (!window.confirm("Remove the picture frame photo? The wall screen won't show the frame until you add another.")) return;
    void send("remove", () => fetch("/api/household/kiosk-frame-photo", { method: "DELETE" }),
      "Couldn't remove the photo.", "Photo removed.");
  };

  if (!settings || !draft) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  const hasPhoto = !!settings.photoVersion;
  const choices = settings.choices?.length ? settings.choices : DEFAULT_CHOICES;
  const timesValid = /^\d\d:\d\d$/.test(draft.from) && /^\d\d:\d\d$/.test(draft.until) && draft.from !== draft.until;
  const scheduleValid = timesValid && draft.days > 0;
  const saved = settings.schedule;
  const scheduleChanged = saved.days !== draft.days || saved.from !== draft.from || saved.until !== draft.until;
  const nothingOn = settings.idleMinutes === 0 && !saved.on;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        The wall screen shows one photo in a warm mat, like a framed print: after a while with no touch, during the hours you pick, or both.
        A tap brings the dashboard back. Reminders, timers, the bus countdown and Talk wake it on their own.
      </p>

      <div className="flex flex-wrap items-start gap-4">
        {/* A small wall screen showing the frame, as it will look. */}
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy !== null}
          aria-label={hasPhoto ? "Choose a different frame photo" : "Choose a frame photo"}
          className="relative flex aspect-[4/3] w-44 shrink-0 items-center justify-center overflow-hidden rounded-xl border-[6px] border-neutral-900 p-3 shadow-md transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-80 dark:border-neutral-700"
          style={{ background: MAT }}
        >
          {hasPhoto ? (
            <img
              src={`/api/household/kiosk-frame-photo?v=${encodeURIComponent(settings.photoVersion!)}`}
              alt="The picture frame photo"
              className="block max-h-full max-w-full object-contain shadow-[0_0_0_2px_#fffefa,0_0_0_3px_rgb(60_50_30/0.18)]"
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
          <p className="text-xs text-muted-foreground">
            The whole photo is shown, never cropped; the mat fills the rest. It's separate from the wall screen's background, and its location and camera details are removed.
            {!hasPhoto && " Your first photo switches it on at 10 minutes idle."}
          </p>
        </div>
      </div>

      <fieldset className="space-y-2" disabled={busy !== null}>
        <legend className="text-sm font-semibold">Show it after no one has touched the screen for</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Show the picture frame after">
          {choices.map(minutes => {
            const active = settings.idleMinutes === minutes;
            return (
              <button
                key={minutes}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => { if (!active) void saveTiming(minutes, minutes, saved); }}
                className={`flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted"}`}
              >
                {busy === minutes ? <Loader2 className="h-4 w-4 animate-spin" /> : active && <Check className="h-4 w-4 text-primary" />}
                {choiceLabel(minutes)}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">From 10 pm to 6 am the night clock shows instead, unless the schedule below covers those hours.</p>
      </fieldset>

      <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3">
        <label className="flex items-center justify-between gap-4">
          <span>
            <span className="block text-sm font-bold text-foreground">On a schedule</span>
            <span className="block text-xs text-muted-foreground">
              {saved.on ? `${describeFrameDays(saved.days)}, ${clockLabel(saved.from)} to ${clockLabel(saved.until)}. A tap shows the dashboard for 2 minutes; it replaces the night clock in these hours.` : "Show the photo during set hours, like a frame TV."}
            </span>
          </span>
          <Switch
            checked={saved.on}
            disabled={busy !== null || (!saved.on && !scheduleValid)}
            onCheckedChange={on => void saveTiming("schedule", settings.idleMinutes, { ...draft, on })}
            aria-label="Picture frame on a schedule"
          />
        </label>
        <form
          className="space-y-3"
          onSubmit={event => { event.preventDefault(); if (scheduleValid) void saveTiming("schedule", settings.idleMinutes, { ...draft, on: saved.on }); }}
        >
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1">
              <span className="block text-sm font-semibold">From</span>
              <input type="time" value={draft.from} onChange={event => setDraft({ ...draft, from: event.target.value })} className="h-11 rounded-lg border border-border bg-background px-3 text-base" />
            </label>
            <label className="space-y-1">
              <span className="block text-sm font-semibold">Until</span>
              <input type="time" value={draft.until} onChange={event => setDraft({ ...draft, until: event.target.value })} className="h-11 rounded-lg border border-border bg-background px-3 text-base" />
            </label>
          </div>
          <div className="space-y-1">
            <span className="block text-sm font-semibold">On</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
              {FRAME_DAYS.map(day => {
                const on = (draft.days & day.bit) !== 0;
                return (
                  <button
                    key={day.label}
                    type="button"
                    onClick={() => setDraft({ ...draft, days: draft.days ^ day.bit })}
                    aria-pressed={on}
                    aria-label={day.label}
                    className={`h-10 w-10 rounded-full text-sm font-bold transition-colors ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground hover:bg-muted"}`}
                  >
                    {day.short}
                  </button>
                );
              })}
            </div>
            {draft.from > draft.until && timesValid && <p className="text-xs text-muted-foreground">Overnight: it starts on the days picked and ends the next morning.</p>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy !== null || !scheduleValid || !scheduleChanged}>
              {busy === "schedule" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save schedule
            </Button>
            {!timesValid && <p className="text-xs font-semibold text-destructive">Pick two different times.</p>}
            {timesValid && draft.days === 0 && <p className="text-xs font-semibold text-destructive">Pick at least one day.</p>}
          </div>
        </form>
      </div>

      {!hasPhoto && !nothingOn && <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">Add a photo to switch it on.</p>}
      {hasPhoto && nothingOn && <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">It's off: pick a time above or switch on the schedule.</p>}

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
      <p className="text-xs text-muted-foreground">It follows the wall screen's own clock, and the photo is dimmed when the screen is in its dark look.</p>
    </div>
  );
}
