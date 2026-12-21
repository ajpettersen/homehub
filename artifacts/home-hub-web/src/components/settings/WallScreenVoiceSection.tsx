import { useEffect, useRef, useState } from "react";
import { Loader2, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { WallScreenWakeSection } from "./WallScreenWakeSection";
import { WallScreenTeachVoiceSection } from "./WallScreenTeachVoiceSection";
import { WallScreenDefaultPlace } from "./WallScreenDefaultPlace";
import { VoiceSettingRow } from "./VoiceSettingRow";

/** `speechVoice` is the choice: one of `voices` (OpenAI's), or `tabletVoice` (the wall screen app's own). */
type VoiceSettings = { speechVoice: string; voices: string[]; tabletVoice?: string };

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
// A word or two on how each of OpenAI's voices sounds, so parents know which to try first.
const VOICE_NOTES: Record<string, string> = {
  marin: "Warm and natural",
  cedar: "Calm and natural, deeper",
  coral: "Friendly and bright",
  sage: "Gentle and calm",
  alloy: "Neutral and clear",
  ash: "Soft and clear",
  ballad: "Expressive",
  echo: "Calm and steady",
  shimmer: "Bright and upbeat",
  verse: "Lively",
};

/**
 * Settings → Voice → Wake name & voice: the screen's speaking voice (a dropdown
 * with Test), where music plays by voice, the wake name, and taught voices.
 * What Talk answers is fixed, so it isn't explained here.
 */
export function WallScreenVoiceSection() {
  const [wakeSaves, setWakeSaves] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [voices, setVoices] = useState<string[]>([]);
  // "tablet" once the server offers it: the wall screen app (12 and later) speaks by itself.
  const [tabletVoice, setTabletVoice] = useState<string | null>(null);
  const [speechVoice, setSpeechVoice] = useState<string | null>(null);
  const [voiceSaving, setVoiceSaving] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [sample, setSample] = useState<{ voice: string; state: "loading" | "playing" } | null>(null);
  const player = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  // Bumped whenever a sample starts or stops, so a slow one that was cancelled never plays.
  const sampleRun = useRef(0);

  const releasePlayer = () => {
    if (!player.current) return;
    player.current.audio.pause();
    URL.revokeObjectURL(player.current.url);
    player.current = null;
  };

  // Stop a sample when leaving the page.
  useEffect(() => () => {
    sampleRun.current += 1;
    releasePlayer();
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/household/kiosk-voice", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as VoiceSettings;
        if (cancelled) return;
        setVoices(Array.isArray(body.voices) ? body.voices : []);
        setTabletVoice(typeof body.tabletVoice === "string" ? body.tabletVoice : null);
        setSpeechVoice(body.speechVoice ?? null);
        savedVoice.current = body.speechVoice ?? null;
      } catch {
        if (!cancelled) setError("Couldn't load the voice settings.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // The last choice wins: quick arrow presses on the dropdown each save, and an
  // older save finishing late never undoes a newer one.
  const saveRun = useRef(0);
  const savedVoice = useRef<string | null>(null);
  const chooseVoice = async (voice: string) => {
    if (voice === speechVoice) return;
    // A sample of the voice before mustn't keep talking over the new choice.
    stopSample();
    const run = ++saveRun.current;
    setSpeechVoice(voice);
    setVoiceSaving(voice);
    setVoiceError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ speechVoice: voice }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't save that voice. Please try again.");
      }
      savedVoice.current = voice;
    } catch (err) {
      if (run !== saveRun.current) return;
      setSpeechVoice(savedVoice.current);
      setVoiceError((err as Error).message);
    } finally {
      if (run === saveRun.current) setVoiceSaving(null);
    }
  };

  const stopSample = () => {
    sampleRun.current += 1;
    releasePlayer();
    setSample(null);
  };

  const playSample = async (voice: string) => {
    if (sample?.voice === voice) return stopSample();
    stopSample();
    const run = sampleRun.current;
    setSample({ voice, state: "loading" });
    setVoiceError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice/sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(response.status === 429 ? "That's enough samples for today. Try again tomorrow." : body?.error ?? "Couldn't play that sample.");
      }
      const blob = await response.blob();
      if (run !== sampleRun.current) return; // cancelled, or another sample started
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      player.current = { audio, url };
      const done = () => {
        if (player.current?.audio !== audio) return;
        releasePlayer();
        setSample(null);
      };
      audio.onended = done;
      audio.onerror = done;
      setSample({ voice, state: "playing" });
      await audio.play();
    } catch (err) {
      if (run !== sampleRun.current) return;
      releasePlayer();
      setSample(null);
      setVoiceError((err as Error).message);
    }
  };

  // Every choice in order: OpenAI's (the recommended one first), then the tablet's own voice when offered.
  const choices = tabletVoice ? [...voices, tabletVoice] : [...voices];
  // A saved choice the server no longer lists still shows, rather than the list pretending another is picked.
  if (speechVoice && !choices.includes(speechVoice)) choices.unshift(speechVoice);
  const recommended = voices[0];
  const tabletChosen = speechVoice !== null && speechVoice === tabletVoice;
  const busy = sample !== null && sample.voice === speechVoice ? sample.state : null;
  const voiceName = speechVoice ? capitalize(speechVoice) : "";
  // Names only, so the closed dropdown never cuts one off; the line under "Speaking voice" says how the picked one sounds.
  const optionLabel = (voice: string) => voice === tabletVoice
    ? "Tablet's own voice"
    : `${capitalize(voice)}${voice === recommended ? " (recommended)" : ""}`;
  const voiceLine = tabletChosen
    ? "Free but more robotic. It plays on the tablet only (wall screen app 12 or later)."
    : speechVoice && VOICE_NOTES[speechVoice] ? `${VOICE_NOTES[speechVoice]}.` : "How Homie sounds on the wall screen.";

  return (
    <div className="@container -my-3 divide-y divide-border">
      <VoiceSettingRow
        label="Speaking voice"
        htmlFor="speaking-voice"
        descriptionId="speaking-voice-hint"
        description={voiceLine}
        below={voiceError && <p role="alert" className="text-sm font-semibold text-destructive">{voiceError}</p>}
      >
        {error ? (
          <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
        ) : speechVoice === null ? (
          <p className="flex h-11 items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        ) : (
          <>
            <NativeSelect
              id="speaking-voice"
              className="w-full"
              value={speechVoice}
              aria-describedby="speaking-voice-hint"
              onChange={event => void chooseVoice(event.target.value)}
            >
              {choices.map(voice => <option key={voice} value={voice}>{optionLabel(voice)}</option>)}
            </NativeSelect>
            <Button
              type="button"
              variant="outline"
              className="h-11 w-24 shrink-0 gap-1.5 px-3"
              disabled={tabletChosen}
              onClick={() => void playSample(speechVoice)}
              aria-label={busy === "loading" ? `Cancel the ${voiceName} sample`
                : busy === "playing" ? `Stop the ${voiceName} sample`
                : tabletChosen ? "Test (plays on the tablet only)" : `Test the ${voiceName} voice`}
            >
              {busy === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : busy === "playing" ? <Square className="h-3.5 w-3.5" /> : <Play className="h-4 w-4" />}
              {busy === "loading" ? "Cancel" : busy === "playing" ? "Stop" : "Test"}
            </Button>
            {voiceSaving && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
          </>
        )}
      </VoiceSettingRow>

      <WallScreenDefaultPlace />

      <WallScreenWakeSection onSaved={() => setWakeSaves(n => n + 1)} />

      <WallScreenTeachVoiceSection refreshKey={wakeSaves} />
    </div>
  );
}
