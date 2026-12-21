import { useEffect, useState, type FormEvent } from "react";
import { Check, Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { VoiceSettingRow, VoiceHowItWorks } from "./VoiceSettingRow";

type WakeSettings = {
  enabled: boolean;
  wakeName: string | null;
  sensitivity: number;
  quietStart: string | null;
  quietEnd: string | null;
  advice: string[];
};

/** The last step: "Eager" (the server's WAKE_SENSITIVITY_EAGER), a wider search and quiet voices lifted. */
const EAGER = 11;
const SENSITIVITY_WORDS: Record<number, string> = { 1: "Fewest false wakes", 5: "Balanced", 10: "Wakes easily", [EAGER]: "Eager: almost never misses" };

/** Settings → Voice: the wall screen's wake name (heard on the tablet only). */
export function WallScreenWakeSection({ onSaved }: { onSaved?: () => void } = {}) {
  const [saved, setSaved] = useState<WakeSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [name, setName] = useState("");
  const [sensitivity, setSensitivity] = useState(5);
  const [nightOff, setNightOff] = useState(false);
  const [quietStart, setQuietStart] = useState("22:00");
  const [quietEnd, setQuietEnd] = useState("06:00");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = (body: WakeSettings) => {
    setSaved(body);
    setEnabled(body.enabled);
    setName(body.wakeName ?? "");
    setSensitivity(body.sensitivity);
    setNightOff(Boolean(body.quietStart && body.quietEnd));
    if (body.quietStart) setQuietStart(body.quietStart);
    if (body.quietEnd) setQuietEnd(body.quietEnd);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/household/kiosk-wake", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as WakeSettings;
        if (!cancelled) apply(body);
      } catch {
        if (!cancelled) setLoadError("Couldn't load the wake name settings.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-wake", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled,
          wakeName: name.trim() || null,
          sensitivity,
          quietStart: nightOff ? quietStart : null,
          quietEnd: nightOff ? quietEnd : null,
        }),
      });
      const body = await response.json().catch(() => ({})) as WakeSettings & { error?: string };
      if (!response.ok) {
        setMessage({ ok: false, text: body.error ?? "Couldn't save. Try again." });
        return;
      }
      apply(body);
      onSaved?.();
      setMessage({ ok: true, text: body.enabled ? "Saved. The wall screen picks it up within five minutes." : "Saved." });
    } catch {
      setMessage({ ok: false, text: "No connection. Try again." });
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <p role="alert" className="py-3 text-sm font-semibold text-destructive">{loadError}</p>;
  if (!saved) return <p className="flex items-center gap-2 py-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;

  const sensitivityWord = SENSITIVITY_WORDS[sensitivity] ?? (sensitivity < 5 ? "Fewer false wakes" : "Wakes more easily");
  return (
    <form className="divide-y divide-border" onSubmit={event => void save(event)}>
      <VoiceSettingRow label="Listen for a wake name" description="Say a name instead of tapping Talk." descriptionId="wake-listen-hint" inline>
        <Switch checked={enabled} aria-label="Listen for a wake name" aria-describedby="wake-listen-hint" onCheckedChange={setEnabled} />
      </VoiceSettingRow>

      <VoiceSettingRow
        label="Wake name"
        htmlFor="wake-name"
        descriptionId="wake-name-tips"
        description="Unusual names of two or three syllables work best."
        below={saved.advice.length > 0 && name.trim() === (saved.wakeName ?? "") && (
          <ul className="space-y-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
            {saved.advice.map(line => <li key={line}>{line}</li>)}
          </ul>
        )}
      >
        <Input
          id="wake-name"
          className="h-11"
          value={name}
          maxLength={32}
          autoComplete="off"
          placeholder="Hey Homie"
          onChange={event => setName(event.target.value)}
          aria-describedby="wake-name-tips"
        />
      </VoiceSettingRow>

      <VoiceSettingRow label="Sensitivity" labelId="wake-sensitivity-label" description={sensitivityWord}>
        <Slider
          className="py-3"
          min={1}
          max={EAGER}
          step={1}
          value={[sensitivity]}
          onValueChange={([value]) => setSensitivity(value)}
          aria-labelledby="wake-sensitivity-label"
          aria-valuetext={`${sensitivity} of ${EAGER}, ${sensitivityWord.toLowerCase()}`}
        />
      </VoiceSettingRow>

      <VoiceSettingRow
        label="Stop listening at night"
        descriptionId="wake-night-hint"
        description="Tapping Talk still works."
        inline
        below={nightOff && (
          <div className="grid w-fit grid-cols-[auto_8rem] items-center gap-x-3 gap-y-2 text-sm sm:flex">
            <label className="contents">From <Input type="time" className="h-11 w-32 dark:[color-scheme:dark]" value={quietStart} onChange={event => setQuietStart(event.target.value)} required /></label>
            <label className="contents">to <Input type="time" className="h-11 w-32 dark:[color-scheme:dark]" value={quietEnd} onChange={event => setQuietEnd(event.target.value)} required /></label>
          </div>
        )}
      >
        <Switch checked={nightOff} aria-label="Stop listening at night" aria-describedby="wake-night-hint" onCheckedChange={setNightOff} />
      </VoiceSettingRow>

      <div className="space-y-1 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={saving} className="min-h-11 sm:min-h-10">
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
            Save wake name
          </Button>
          {message && (
            <p role={message.ok ? "status" : "alert"} className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-300" : "text-destructive"}`}>
              {message.text}
            </p>
          )}
        </div>
        <VoiceHowItWorks summary="How the wake name works">
          <p>
            The tablet listens for the name itself, and nothing it hears leaves the tablet until it hears the name. Then it
            chimes and listens for up to ten seconds, like a tap on Talk. It needs the wall screen's microphone allowed (in
            Fully Kiosk: Enable Microphone Access).
          </p>
          <p>
            Names of two or three syllables with unusual sounds work best ("Hey Homie", "Jarvis", "Okay Harbor"). Avoid
            everyday words and the family's own names, or the screen will wake during normal talk.
          </p>
          <p>
            Sensitivity: if it wakes when nobody called it, move it left; if it misses the name, move it right. Eager hears
            the name from across the room and over music, and sometimes wakes when nobody called it. When nobody talks after
            a false wake, it goes quiet without saying anything; if the TV is talking, it may answer the TV. If it wakes 4
            times in 10 minutes, it stops listening for half an hour (tapping Talk still works).
          </p>
          <p>Stopping at night saves the tablet's battery and processor, and nothing wakes it by accident while everyone sleeps.</p>
        </VoiceHowItWorks>
      </div>
    </form>
  );
}
