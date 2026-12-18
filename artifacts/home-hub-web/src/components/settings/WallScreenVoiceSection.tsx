import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Loader2, Play, Square, Tablet } from "lucide-react";
import { WallScreenWakeSection } from "./WallScreenWakeSection";
import { WallScreenTeachVoiceSection } from "./WallScreenTeachVoiceSection";
import { WallScreenDefaultPlace } from "./WallScreenDefaultPlace";

/** `speechVoice` is the choice: one of `voices` (OpenAI's), or `tabletVoice` (the wall screen app's own). */
type VoiceSettings = { speechVoice: string; voices: string[]; tabletVoice?: string };

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const withArticle = (name: string) => `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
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

/** Settings → Voice: the wake name, the screen's speaking voice, and where music plays by voice. What Talk answers is fixed. */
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
  const radios = useRef<Array<HTMLButtonElement | null>>([]);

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

  // The last choice wins: quick arrow presses each save, and an older save
  // finishing late never undoes a newer one.
  const saveRun = useRef(0);
  const savedVoice = useRef<string | null>(null);
  const chooseVoice = async (voice: string) => {
    if (voice === speechVoice) return;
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

  // Every choice in order: the tablet's own voice first (when offered), then OpenAI's.
  const choices = tabletVoice ? [tabletVoice, ...voices] : voices;
  const recommended = voices[0];

  // Arrow keys move between voices (one tab stop for the whole list), like a radio group should.
  const onRadioKey = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + choices.length) % choices.length;
    radios.current[next]?.focus();
    void chooseVoice(choices[next]);
  };

  const radioMark = (voice: string, chosen: boolean) => (
    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${chosen ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"}`}>
      {voiceSaving === voice ? <Loader2 className="h-3 w-3 animate-spin" /> : chosen && <Check className="h-3 w-3" />}
    </span>
  );

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold">Speaking voice</h4>
          <p className="text-xs text-muted-foreground">
            The voice the wall screen uses for answers, reminders and timers. OpenAI's voices are AI voices, spoken a little
            quicker than their usual pace (a small cost per new line, with a daily limit); press Sample to hear one. If one
            isn't available, the tablet's own voice speaks instead.
          </p>
        </div>
        {speechVoice === null && !error && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        )}
        {speechVoice !== null && choices.length > 0 && (
          <div role="radiogroup" aria-label="Speaking voice" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {choices.map((voice, index) => {
              const chosen = voice === speechVoice;
              const playing = sample?.voice === voice;
              if (voice === tabletVoice) {
                // Android's own voice, made on the tablet: no sample to fetch from the server.
                return (
                  <div
                    key={voice}
                    className={`flex items-center gap-2 rounded-xl border p-2 pl-3 sm:col-span-2 ${chosen ? "border-primary bg-primary/5" : "border-border"}`}
                  >
                    <button
                      type="button"
                      role="radio"
                      ref={element => { radios.current[index] = element; }}
                      aria-checked={chosen}
                      aria-label="Tablet's own voice"
                      tabIndex={chosen ? 0 : -1}
                      onKeyDown={event => onRadioKey(event, index)}
                      onClick={() => void chooseVoice(voice)}
                      className="flex min-h-10 flex-1 items-center gap-3 py-1 text-left text-sm disabled:opacity-70"
                    >
                      {radioMark(voice, chosen)}
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium">Tablet's own voice</span>
                        <span className="text-xs text-muted-foreground">
                          Made on the tablet, so it starts talking sooner and costs nothing, but sounds more robotic. Needs the
                          wall screen app 12 or later; anywhere else {capitalize(recommended ?? "the first voice")} speaks.
                        </span>
                      </span>
                    </button>
                    <Tablet aria-hidden="true" className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
                  </div>
                );
              }
              return (
                <div
                  key={voice}
                  className={`flex items-center gap-2 rounded-xl border p-2 pl-3 ${chosen ? "border-primary bg-primary/5" : "border-border"}`}
                >
                  <button
                    type="button"
                    role="radio"
                    ref={element => { radios.current[index] = element; }}
                    aria-checked={chosen}
                    aria-label={voice === recommended ? `${capitalize(voice)}, recommended` : capitalize(voice)}
                    tabIndex={chosen ? 0 : -1}
                    onKeyDown={event => onRadioKey(event, index)}
                    onClick={() => void chooseVoice(voice)}
                    className="flex min-h-10 flex-1 items-center gap-3 text-left text-sm disabled:opacity-70"
                  >
                    {radioMark(voice, chosen)}
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">
                        {capitalize(voice)}
                        {voice === recommended && <span className="ml-2 text-xs font-normal text-muted-foreground">Recommended</span>}
                      </span>
                      {VOICE_NOTES[voice] && <span className="text-xs text-muted-foreground">{VOICE_NOTES[voice]}</span>}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void playSample(voice)}
                    aria-label={playing
                      ? sample?.state === "loading" ? `Cancel the ${capitalize(voice)} sample` : `Stop the ${capitalize(voice)} sample`
                      : `Play ${withArticle(capitalize(voice))} sample`}
                    className="flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {playing
                      ? sample?.state === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-3.5 w-3.5" />
                      : <Play className="h-4 w-4" />}
                    {playing ? sample?.state === "loading" ? "Cancel" : "Stop" : "Sample"}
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
        reminders, weather and music, so it can answer things like "do we need to leave soon?". When asked, it can also read
        the grocery list, maintenance due soon, the cookbook, rental guests' dates, the message board, Hatch alarms, kids'
        points and routines. It never sees babysitter info, codes, anyone's own to-dos or workouts, cameras, accounts or money.
        It can only do those same wall screen actions. What people say is only remembered for two minutes, for follow-up questions.
      </p>
      <p className="text-sm text-muted-foreground">
        It also answers general questions ("how do you spell necessary") and looks up today's facts online, like store hours or scores,
        with short, kid-friendly answers; nothing from the web can start a timer, play music or change anything. It can say when cabin
        guests arrive.
      </p>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </section>

      <section className="space-y-4">
        <h4 className="text-sm font-semibold">Music by voice</h4>
        <WallScreenDefaultPlace />
      </section>

      <section className="space-y-4">
        <h4 className="text-sm font-semibold">Wake name</h4>
        <WallScreenWakeSection onSaved={() => setWakeSaves(n => n + 1)} />
      </section>

      <section className="space-y-4">
        <h4 className="text-sm font-semibold">Teach Homie a voice</h4>
        <WallScreenTeachVoiceSection refreshKey={wakeSaves} />
      </section>
    </div>
  );
}
