import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FRAME_DAYS, describeFrameDays } from "@/lib/kioskFrame";
import { preparePhoto } from "./WallScreenPhotoSection";

interface FrameSettings { enabled: boolean; days: number; from: string; until: string }

/** "22:00" as the browser writes times ("10:00 PM"). */
function clockLabel(clock: string): string {
  const [hours, minutes] = clock.split(":").map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/**
 * Settings → Wall screen → Frame mode: on a schedule, the wall screen shows
 * one photo in a white mat, like a framed picture, instead of the dashboard.
 */
export function WallScreenFrameSection() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<FrameSettings | null>(null);
  const [days, setDays] = useState(127);
  const [from, setFrom] = useState("22:00");
  const [until, setUntil] = useState("06:00");
  const [photoVersion, setPhotoVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "upload" | "remove" | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-frame", { cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<FrameSettings & { photoVersion: string | null }> : Promise.reject())
      .then(body => {
        if (cancelled) return;
        setSaved(body);
        setDays(body.days);
        setFrom(body.from);
        setUntil(body.until);
        setPhotoVersion(body.photoVersion);
      })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load frame mode." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (next: FrameSettings) => {
    setBusy("save");
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-frame", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save that. Please try again."));
      setSaved(next);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file: File) => {
    setBusy("upload");
    setMessage(null);
    try {
      const image = await preparePhoto(file);
      const response = await fetch("/api/household/kiosk-frame-photo", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save the photo."));
      const body = await response.json() as { photoVersion: string };
      setPhotoVersion(body.photoVersion);
      setMessage({ error: false, text: saved?.enabled ? "Photo saved. The wall screen picks it up within a minute." : "Photo saved. Switch frame mode on when you're ready." });
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : "Couldn't save the photo." });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm("Remove the framed photo? Frame mode turns off until you choose another.")) return;
    setBusy("remove");
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-frame-photo", { method: "DELETE" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't remove the photo."));
      setPhotoVersion(null);
      setSaved(current => current && { ...current, enabled: false });
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : "Couldn't remove the photo." });
    } finally {
      setBusy(null);
    }
  };

  if (!saved) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }

  const timesValid = /^\d\d:\d\d$/.test(from) && /^\d\d:\d\d$/.test(until) && from !== until;
  const scheduleValid = timesValid && days > 0;
  const scheduleChanged = saved.days !== days || saved.from !== from || saved.until !== until;
  const toggleDay = (bit: number) => setDays(current => current ^ bit);

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Like a frame TV: during the hours you pick, the wall screen shows your photo in a white mat instead of the dashboard.
        A tap, a reminder, a timer or talking to it brings the dashboard back for a couple of minutes.
      </p>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        {/* A small picture of what the screen shows. */}
        <div className="flex aspect-[3/4] w-40 shrink-0 items-center justify-center rounded-md p-4 shadow-sm ring-1 ring-border" style={{ background: "#f7f5f0" }}>
          {photoVersion ? (
            <img
              src={`/api/household/kiosk-frame-photo?v=${encodeURIComponent(photoVersion)}`}
              alt="The framed photo"
              className="block h-auto max-h-full w-auto max-w-full object-contain"
              style={{ boxShadow: "0 0 0 2px #fffefa, 0 0 0 3px rgba(60, 50, 30, 0.18), 0 1px 2px rgba(0, 0, 0, 0.2)" }}
            />
          ) : (
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={busy !== null}
              className="flex h-full w-full flex-col items-center justify-center gap-2 rounded border-2 border-dashed border-neutral-300 text-sm font-bold text-neutral-500 hover:border-primary/50 hover:text-primary"
            >
              {busy === "upload" ? <Loader2 className="h-6 w-6 animate-spin" /> : <ImagePlus className="h-6 w-6" />}
              Choose photo
            </button>
          )}
        </div>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => inputRef.current?.click()} disabled={busy !== null}>
              {busy === "upload" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
              {photoVersion ? "Choose a different photo" : "Choose a photo"}
            </Button>
            {photoVersion && (
              <Button type="button" variant="ghost" onClick={() => void remove()} disabled={busy !== null}>
                {busy === "remove" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                Remove
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">The whole photo is shown, never cropped: the mat fills in around it. It's separate from the dashboard's background.</p>
        </div>
      </div>

      <label className="flex items-center justify-between gap-4 rounded-xl border border-border bg-background px-4 py-3">
        <span>
          <span className="block text-sm font-bold text-foreground">Frame mode</span>
          <span className="block text-xs text-muted-foreground">
            {saved.enabled ? `On · ${describeFrameDays(saved.days)}, ${clockLabel(saved.from)} to ${clockLabel(saved.until)}` : photoVersion ? "Off" : "Choose a photo to switch it on"}
          </span>
        </span>
        <Switch
          checked={saved.enabled}
          disabled={busy !== null || !photoVersion || (!saved.enabled && !scheduleValid)}
          onCheckedChange={enabled => void save({ enabled, days, from, until })}
          aria-label="Frame mode"
        />
      </label>

      <form
        className="space-y-3 rounded-xl border border-border bg-muted/30 p-3"
        onSubmit={event => { event.preventDefault(); if (scheduleValid) void save({ enabled: saved.enabled, days, from, until }); }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1">
            <span className="block text-sm font-semibold">Show the photo from</span>
            <input type="time" value={from} onChange={event => setFrom(event.target.value)} className="h-11 rounded-lg border border-border bg-background px-3 text-base" />
          </label>
          <label className="space-y-1">
            <span className="block text-sm font-semibold">Dashboard again at</span>
            <input type="time" value={until} onChange={event => setUntil(event.target.value)} className="h-11 rounded-lg border border-border bg-background px-3 text-base" />
          </label>
        </div>
        <div className="space-y-1">
          <span className="block text-sm font-semibold">On</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
            {FRAME_DAYS.map(day => {
              const on = (days & day.bit) !== 0;
              return (
                <button
                  key={day.label}
                  type="button"
                  onClick={() => toggleDay(day.bit)}
                  aria-pressed={on}
                  aria-label={day.label}
                  className={`h-10 w-10 rounded-full text-sm font-bold transition-colors ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground hover:bg-muted"}`}
                >
                  {day.short}
                </button>
              );
            })}
          </div>
          {from > until && timesValid && <p className="text-xs text-muted-foreground">Overnight: it starts on the days picked and ends the next morning.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={busy !== null || !scheduleValid || !scheduleChanged}
            className="h-11 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
          >
            {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save schedule"}
          </button>
          {!timesValid && <p className="text-xs font-semibold text-destructive">Pick two different times.</p>}
          {timesValid && days === 0 && <p className="text-xs font-semibold text-destructive">Pick at least one day.</p>}
        </div>
      </form>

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
      <p className="text-xs text-muted-foreground">It follows the wall screen's own clock, and dims when the screen is in its dark look. While it's on, it replaces the night clock.</p>
    </div>
  );
}
