import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { KIOSK_PRESETS, KIOSK_PRESET_IDS, KIOSK_SEASONS, presetStyle, seasonFor, themeBackdropStyle, type KioskBackground, type KioskPreset } from "@/lib/kioskBackgrounds";
import { Button } from "@/components/ui/button";
import { useHouseholdTheme } from "@/hooks/useHouseholdTheme";

const MAX_EDGE = 2400;
/** Everything that isn't a season. */
const SCENES = KIOSK_PRESET_IDS.filter(preset => !(KIOSK_SEASONS as string[]).includes(preset));
const MAX_BYTES = 5 * 1024 * 1024;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Shrinks the photo and re-saves it as a JPEG in the browser. Redrawing it
 * also drops the camera's metadata, including the GPS location a phone
 * photo of the house would otherwise carry.
 */
export async function preparePhoto(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("Couldn't read that photo. Try a JPEG or PNG. iPhone HEIC photos open best from Safari.");
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return blobToDataUrl(blob);
  }
  throw new Error("That photo is too large even after shrinking it.");
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

type Busy = "upload" | "remove" | KioskBackground | null;

/**
 * Settings → Wall screen: pick one of the built-in backgrounds or upload a
 * photo. Shown behind the clock on the wall screen's Home tab.
 */
export function WallScreenPhotoSection() {
  const { theme } = useHouseholdTheme();
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<KioskBackground | null>(null);
  const [photoVersion, setPhotoVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/household/kiosk-background", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the background."));
      const body = await response.json() as { background: KioskBackground; photoVersion: string | null };
      setSelected(body.background);
      setPhotoVersion(body.photoVersion);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the background.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const choose = async (background: KioskBackground) => {
    if (background === selected || busy) return;
    const before = selected;
    setSelected(background);
    setBusy(background);
    setError(null);
    try {
      const response = await fetch("/api/household/kiosk-background", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ background }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save that."));
    } catch (err) {
      setSelected(before);
      setError(err instanceof Error ? err.message : "Couldn't save that.");
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file: File) => {
    setBusy("upload");
    setError(null);
    try {
      const image = await preparePhoto(file);
      const response = await fetch("/api/household/kiosk-photo", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save the photo."));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the photo.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm("Remove your photo from the wall screen?")) return;
    setBusy("remove");
    setError(null);
    try {
      const response = await fetch("/api/household/kiosk-photo", { method: "DELETE" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't remove the photo."));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove the photo.");
    } finally {
      setBusy(null);
    }
  };

  const tileClass = (active: boolean) => `group relative aspect-[3/4] overflow-hidden rounded-2xl text-left shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${active
    ? "ring-4 ring-primary ring-offset-2 ring-offset-card"
    : "ring-1 ring-border hover:-translate-y-0.5 hover:shadow-md"}`;
  const label = (text: string, active: boolean, spinning: boolean) => (
    <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/60 to-transparent px-3 pb-2.5 pt-6 text-sm font-bold text-white">
      {text}
      {spinning ? <Loader2 className="h-5 w-5 animate-spin" /> : active && (
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="h-4 w-4" /></span>
      )}
    </span>
  );

  const presetTile = (preset: KioskPreset) => (
    <button
      key={preset}
      type="button"
      onClick={() => void choose(preset)}
      aria-pressed={selected === preset}
      aria-label={`${KIOSK_PRESETS[preset].label} background`}
      className={tileClass(selected === preset)}
    >
      <span className="absolute inset-0" style={presetStyle(preset, true)} />
      <span className="absolute inset-x-0 bottom-0 top-1/2" style={{ ...presetStyle(preset, false), clipPath: "polygon(0 35%, 100% 0, 100% 100%, 0 100%)" }} />
      {label(KIOSK_PRESETS[preset].label, selected === preset, busy === preset)}
    </button>
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Shown behind everything on the wall screen. The built-in ones have a day and a night look and switch with the screen's light and dark.
      </p>

      {selected === null && !error ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      ) : (
        <>
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Through the year</h3>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          <button
            type="button"
            onClick={() => void choose("seasonal")}
            aria-pressed={selected === "seasonal"}
            aria-label="Seasonal background, changes by date"
            className={tileClass(selected === "seasonal")}
          >
            {/* A slice of each season, so it reads as "all of them". */}
            {KIOSK_SEASONS.map((season, index) => (
              <span key={season} className="absolute inset-y-0" style={{ ...presetStyle(season, true), left: `${index * 20}%`, width: "20%" }} />
            ))}
            <span className="absolute left-2 top-2 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-bold text-white">Auto</span>
            {label("Seasonal", selected === "seasonal", busy === "seasonal")}
          </button>
          {KIOSK_SEASONS.map(season => presetTile(season))}
        </div>
        <p className="text-xs text-muted-foreground">
          Seasonal changes on its own: winter until March 19, then spring, summer and fall, and holidays through December.
          It's {KIOSK_PRESETS[seasonFor(new Date())].label.toLowerCase()} now.
        </p>
        <h3 className="pt-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Your theme, scenes and your photo</h3>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          <button
            type="button"
            onClick={() => void choose("theme")}
            aria-pressed={selected === "theme"}
            aria-label={`${theme.name} theme colours as the background`}
            className={tileClass(selected === "theme")}
          >
            <span className="absolute inset-0" style={themeBackdropStyle(theme, true)} />
            <span className="absolute inset-x-0 bottom-0 top-1/2" style={{ ...themeBackdropStyle(theme, false), clipPath: "polygon(0 35%, 100% 0, 100% 100%, 0 100%)" }} />
            <span className="absolute left-2 top-2 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-bold text-white">Theme · default</span>
            {label(theme.name, selected === "theme", busy === "theme")}
          </button>
          {SCENES.map(preset => presetTile(preset))}

          {photoVersion ? (
            <button
              type="button"
              onClick={() => void choose("photo")}
              aria-pressed={selected === "photo"}
              aria-label="Your photo as the background"
              className={tileClass(selected === "photo")}
            >
              <img src={`/api/household/kiosk-photo?v=${photoVersion}`} alt="" className="absolute inset-0 h-full w-full object-cover" />
              {label("Your photo", selected === "photo", busy === "photo" || busy === "upload")}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={busy !== null}
              className="relative flex aspect-[3/4] flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border bg-muted/40 text-sm font-bold text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
            >
              {busy === "upload" ? <Loader2 className="h-7 w-7 animate-spin" /> : <ImagePlus className="h-7 w-7" />}
              Your photo
            </button>
          )}
        </div>
        </>
      )}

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
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => inputRef.current?.click()} disabled={busy !== null}>
          {busy === "upload" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
          {photoVersion ? "Upload a different photo" : "Upload your own photo"}
        </Button>
        {photoVersion && (
          <Button type="button" variant="ghost" onClick={() => void remove()} disabled={busy !== null}>
            {busy === "remove" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
            Remove photo
          </Button>
        )}
      </div>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">The wall screen picks up a change within a minute. A wide photo with sky at the top works best.</p>
    </div>
  );
}
