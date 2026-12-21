import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { VoiceSettingRow } from "./VoiceSettingRow";
import { NativeSelect } from "@/components/ui/native-select";

/**
 * Settings → Voice: where "play X" goes from the wall screen when nobody names
 * a room and nothing is playing (after the room that's playing and the last
 * room the screen used).
 */
export function WallScreenDefaultPlace() {
  const [places, setPlaces] = useState<string[] | null>(null);
  const [value, setValue] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [settings, list] = await Promise.all([
          fetch("/api/household/kiosk-voice", { cache: "no-store" }).then(r => (r.ok ? r.json() : Promise.reject())) as Promise<{ defaultPlace?: string | null }>,
          fetch("/api/household/kiosk-voice/places", { cache: "no-store" }).then(r => (r.ok ? r.json() : { places: [] })) as Promise<{ places?: string[] }>,
        ]);
        if (cancelled) return;
        setValue(settings.defaultPlace ?? null);
        setPlaces(Array.isArray(list.places) ? list.places : []);
      } catch {
        if (!cancelled) setError("Couldn't load the rooms.");
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const choose = async (next: string) => {
    const before = value;
    const place = next || null;
    setValue(place);
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultPlace: place }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      }
    } catch (err) {
      setValue(before);
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // A saved place that isn't listed right now (a speaker that's off) still shows.
  const options = places ? [...places] : [];
  if (value && !options.some(option => option.toLowerCase() === value.toLowerCase())) options.unshift(value);
  return (
    <VoiceSettingRow
      label="Music by voice"
      htmlFor="music-by-voice"
      description={'"Play…" with no room named goes to the last room used, or else here.'}
      below={<>
        {loaded && places !== null && places.length === 0 && !error && (
          <p className="text-xs text-muted-foreground">No rooms or speakers found. Connect Sonos or Spotify in Settings → Music, and turn a speaker on.</p>
        )}
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </>}
    >
      {!loaded ? (
        <p className="flex h-11 items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : (
        <>
          <NativeSelect id="music-by-voice" className="w-full" value={value ?? ""} disabled={saving} onChange={event => void choose(event.target.value)}>
            <option value="">Ask which room</option>
            {options.map(option => <option key={option} value={option}>{option}</option>)}
          </NativeSelect>
          {saving && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
        </>
      )}
    </VoiceSettingRow>
  );
}
