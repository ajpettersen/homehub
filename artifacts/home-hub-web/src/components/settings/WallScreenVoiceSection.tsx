import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Play, Square } from "lucide-react";
import { Switch } from "@/components/ui/switch";

type VoiceSettings = { generalQuestions: boolean; speechVoice: string; voices: string[] };

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Settings → Voice (Wall screen group): the screen's speaking voice, and whether Talk answers general questions with AI. */
export function WallScreenVoiceSection() {
  const [generalQuestions, setGeneralQuestions] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [voices, setVoices] = useState<string[]>([]);
  const [speechVoice, setSpeechVoice] = useState<string | null>(null);
  const [voiceSaving, setVoiceSaving] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [sample, setSample] = useState<{ voice: string; state: "loading" | "playing" } | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);

  // Stop a sample when leaving the page.
  useEffect(() => () => {
    player.current?.pause();
    player.current = null;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/household/kiosk-voice", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as VoiceSettings;
        if (cancelled) return;
        setGeneralQuestions(body.generalQuestions);
        setVoices(Array.isArray(body.voices) ? body.voices : []);
        setSpeechVoice(body.speechVoice ?? null);
      } catch {
        if (!cancelled) setError("Couldn't load the voice settings.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const change = async (value: boolean) => {
    const before = generalQuestions;
    setGeneralQuestions(value);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generalQuestions: value }),
      });
      if (!response.ok) throw new Error();
    } catch {
      setGeneralQuestions(before);
      setError("Couldn't save that. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const chooseVoice = async (voice: string) => {
    if (voice === speechVoice || voiceSaving) return;
    const before = speechVoice;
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
    } catch (err) {
      setSpeechVoice(before);
      setVoiceError((err as Error).message);
    } finally {
      setVoiceSaving(null);
    }
  };

  const stopSample = () => {
    player.current?.pause();
    player.current = null;
    setSample(null);
  };

  const playSample = async (voice: string) => {
    if (sample?.voice === voice) return stopSample();
    stopSample();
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
      const url = URL.createObjectURL(await response.blob());
      const audio = new Audio(url);
      player.current = audio;
      const done = () => {
        URL.revokeObjectURL(url);
        if (player.current === audio) {
          player.current = null;
          setSample(null);
        }
      };
      audio.onended = done;
      audio.onerror = done;
      setSample({ voice, state: "playing" });
      await audio.play();
    } catch (err) {
      setSample(null);
      setVoiceError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold">Speaking voice</h4>
          <p className="text-xs text-muted-foreground">
            The voice the wall screen uses for answers, reminders and timers. It's an AI voice from OpenAI (a small cost per
            new line, with a daily limit). If it isn't available, the tablet's own voice speaks instead.
          </p>
        </div>
        {speechVoice !== null && voices.length > 0 && (
          <div role="radiogroup" aria-label="Speaking voice" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {voices.map((voice, index) => {
              const chosen = voice === speechVoice;
              const playing = sample?.voice === voice;
              return (
                <div
                  key={voice}
                  className={`flex items-center gap-2 rounded-xl border p-2 pl-3 ${chosen ? "border-primary bg-primary/5" : "border-border"}`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={chosen}
                    disabled={voiceSaving !== null}
                    onClick={() => void chooseVoice(voice)}
                    className="flex min-h-10 flex-1 items-center gap-3 text-left text-sm disabled:opacity-70"
                  >
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${chosen ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"}`}>
                      {voiceSaving === voice ? <Loader2 className="h-3 w-3 animate-spin" /> : chosen && <Check className="h-3 w-3" />}
                    </span>
                    <span className="font-medium">{capitalize(voice)}</span>
                    {index === 0 && <span className="text-xs text-muted-foreground">Recommended</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => void playSample(voice)}
                    aria-label={playing && sample?.state === "playing" ? `Stop the ${capitalize(voice)} sample` : `Play a ${capitalize(voice)} sample`}
                    className="flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {playing
                      ? sample?.state === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-3.5 w-3.5" />
                      : <Play className="h-4 w-4" />}
                    {playing && sample?.state === "playing" ? "Stop" : "Sample"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {voiceError && <p role="alert" className="text-sm font-semibold text-destructive">{voiceError}</p>}
      </section>

      <section className="space-y-4">
      <h4 className="text-sm font-semibold">Talk</h4>
      <p className="text-sm text-muted-foreground">
        Tap Talk on the wall screen to set timers, play music, check off chores, add a reminder or ask about the week.
        Simple commands are handled on their own. Anything else goes to AI, which sees the week's calendar, meals, chores,
        reminders, weather and music, so it can answer things like "do we need to leave soon?". It can only do those same
        wall screen actions. What people say is only remembered for two minutes, for follow-up questions.
      </p>
      {generalQuestions === null && !error
        ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        : generalQuestions !== null && (
          <label className="flex items-start gap-4 rounded-xl border border-border p-4">
            <span className="flex-1 space-y-1">
              <span className="block text-sm font-semibold">Answer general questions</span>
              <span className="block text-xs text-muted-foreground">
                Short, kid-friendly answers to things like "how do you spell necessary" or "how many ounces in a cup". No web browsing; anything unsuitable is politely refused.
              </span>
            </span>
            <Switch
              checked={generalQuestions}
              disabled={busy}
              aria-label="Answer general questions"
              onCheckedChange={value => void change(value)}
            />
          </label>
        )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </section>
    </div>
  );
}
