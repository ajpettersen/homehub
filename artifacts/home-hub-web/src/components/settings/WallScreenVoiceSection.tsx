import { useEffect, useRef, useState } from "react";
import { Loader2, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { WallScreenWakeSection } from "./WallScreenWakeSection";
import { WallScreenTeachVoiceSection } from "./WallScreenTeachVoiceSection";
import { WallScreenDefaultPlace } from "./WallScreenDefaultPlace";
import { VoiceSettingRow } from "./VoiceSettingRow";

/**
 * `speechVoice` is the choice: one of `voices` (OpenAI's), or `tabletVoice` (the wall screen app's own).
 * `speechStyle` is Homie's style, one of `styles` (an older server sends neither: calm, no choice).
 */
type VoiceSettings = { speechVoice: string; voices: string[]; tabletVoice?: string; speechStyle?: string; styles?: string[] };

// Homie's style (AJ, 2026-12-23): how lines are delivered, never what they say. An original style, not anyone's voice.
// (The gym screen's own voice and style use the same names: WallScreenScreensSection.tsx.)
export const STYLE_LABELS: Record<string, string> = { calm: "Calm", hype: "Hype announcer" };
const STYLE_NOTES: Record<string, string> = {
  calm: "Warm and everyday.",
  hype: "Says the same words, excited like a sports announcer. Game-day cheers follow the season.",
};

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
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
  const [styles, setStyles] = useState<string[]>([]);
  const [speechStyle, setSpeechStyle] = useState<string | null>(null);
  const [styleSaving, setStyleSaving] = useState(false);
  const [styleError, setStyleError] = useState<string | null>(null);
  // Which Test is going: "voice:<name>" (Speaking voice) or "style:<name>" (Homie's style).
  const [sample, setSample] = useState<{ id: string; state: "loading" | "playing" } | null>(null);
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
        setStyles(Array.isArray(body.styles) ? body.styles : []);
        setSpeechStyle(typeof body.speechStyle === "string" ? body.speechStyle : null);
        savedStyle.current = typeof body.speechStyle === "string" ? body.speechStyle : null;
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

  // Same rule as the voice: the last choice wins, and a failed save puts the saved one back.
  const styleRun = useRef(0);
  const savedStyle = useRef<string | null>(null);
  const chooseStyle = async (style: string) => {
    if (style === speechStyle) return;
    stopSample();
    const run = ++styleRun.current;
    setSpeechStyle(style);
    setStyleSaving(true);
    setStyleError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice/style", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ speechStyle: style }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't save that style. Please try again.");
      }
      savedStyle.current = style;
    } catch (err) {
      if (run !== styleRun.current) return;
      setSpeechStyle(savedStyle.current);
      setStyleError((err as Error).message);
    } finally {
      if (run === styleRun.current) setStyleSaving(false);
    }
  };

  const stopSample = () => {
    sampleRun.current += 1;
    releasePlayer();
    setSample(null);
  };

  /** Plays the sample line in `voice` and `style` (calm when there's no style choice); `id` says which Test it is. */
  const playSample = async (id: string, voice: string, style: string | null, showError: (message: string) => void) => {
    if (sample?.id === id) return stopSample();
    stopSample();
    const run = sampleRun.current;
    setSample({ id, state: "loading" });
    setVoiceError(null);
    setStyleError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice/sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(style ? { voice, style } : { voice }),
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
      setSample({ id, state: "playing" });
      await audio.play();
    } catch (err) {
      if (run !== sampleRun.current) return;
      releasePlayer();
      setSample(null);
      showError((err as Error).message);
    }
  };

  // Every choice in order: OpenAI's (the recommended one first), then the tablet's own voice when offered.
  const choices = tabletVoice ? [...voices, tabletVoice] : [...voices];
  // A saved choice the server no longer lists still shows, rather than the list pretending another is picked.
  if (speechVoice && !choices.includes(speechVoice)) choices.unshift(speechVoice);
  const recommended = voices[0];
  const tabletChosen = speechVoice !== null && speechVoice === tabletVoice;
  const busy = sample !== null && sample.id === `voice:${speechVoice}` ? sample.state : null;
  const voiceName = speechVoice ? capitalize(speechVoice) : "";
  // Names only, so the closed dropdown never cuts one off; the line under "Speaking voice" says how the picked one sounds.
  const optionLabel = (voice: string) => voice === tabletVoice
    ? "Tablet's own voice"
    : `${capitalize(voice)}${voice === recommended ? " (recommended)" : ""}`;
  const voiceLine = tabletChosen
    ? "Free but more robotic. It plays on the tablet only (wall screen app 12 or later)."
    : speechVoice && VOICE_NOTES[speechVoice] ? `${VOICE_NOTES[speechVoice]}.` : "How Homie sounds on the wall screen.";
  // Homie's style: the voice's sample line, delivered in that style (not with the tablet's own voice, which has no styles).
  const styleChoices = speechStyle && !styles.includes(speechStyle) ? [speechStyle, ...styles] : styles;
  const styleBusy = sample !== null && sample.id === `style:${speechStyle}` ? sample.state : null;
  const styleName = speechStyle ? STYLE_LABELS[speechStyle] ?? capitalize(speechStyle) : "";
  // With the tablet's own voice the style's Test is off, so this line says why.
  const styleLine = tabletChosen
    ? "The tablet's own voice has no styles, so there's nothing to test. Hype only changes the cheers."
    : speechStyle && STYLE_NOTES[speechStyle] ? STYLE_NOTES[speechStyle] : "How Homie delivers what it says.";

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
              onClick={() => void playSample(`voice:${speechVoice}`, speechVoice, speechStyle, setVoiceError)}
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

      {/* Only once the server offers styles (an older one sends none). */}
      {!error && speechVoice !== null && styleChoices.length > 0 && speechStyle !== null && (
        <VoiceSettingRow
          label="Homie's style"
          htmlFor="homie-style"
          descriptionId="homie-style-hint"
          description={styleLine}
          below={styleError && <p role="alert" className="text-sm font-semibold text-destructive">{styleError}</p>}
        >
          <NativeSelect
            id="homie-style"
            className="w-full"
            value={speechStyle}
            aria-describedby="homie-style-hint"
            onChange={event => void chooseStyle(event.target.value)}
          >
            {styleChoices.map(style => <option key={style} value={style}>{STYLE_LABELS[style] ?? capitalize(style)}</option>)}
          </NativeSelect>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-24 shrink-0 gap-1.5 px-3"
            disabled={tabletChosen}
            onClick={() => void playSample(`style:${speechStyle}`, speechVoice, speechStyle, setStyleError)}
            aria-label={styleBusy === "loading" ? `Cancel the ${styleName} sample`
              : styleBusy === "playing" ? `Stop the ${styleName} sample`
              : tabletChosen ? "Test (not with the tablet's own voice)" : `Test the ${styleName} style`}
          >
            {styleBusy === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : styleBusy === "playing" ? <Square className="h-3.5 w-3.5" /> : <Play className="h-4 w-4" />}
            {styleBusy === "loading" ? "Cancel" : styleBusy === "playing" ? "Stop" : "Test"}
          </Button>
          {styleSaving && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
        </VoiceSettingRow>
      )}

      <WallScreenDefaultPlace />

      <WallScreenWakeSection onSaved={() => setWakeSaves(n => n + 1)} />

      <WallScreenTeachVoiceSection refreshKey={wakeSaves} />
    </div>
  );
}
