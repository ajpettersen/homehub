import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Loader2, Mic, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TeachMicrophone, loadVoices, type VoiceTemplate } from "@/lib/voiceTeach";
import { VoiceSettingRow } from "./VoiceSettingRow";

type Person = {
  memberId: number;
  name: string;
  role: string;
  takes: number;
  recordedFor: string | null;
  updatedAt: string | null;
};
type VoicesBody = { wakeName: string | null; people: Person[]; limits: { people: number; minTakes: number; maxTakes: number } };

/** Takes asked for per person (the server takes 4–8). */
const TAKES = 6;

type Recording = {
  memberId: number;
  takes: VoiceTemplate[];
  state: "idle" | "listening" | "saving";
  note: { ok: boolean; text: string } | null;
};

/**
 * Settings → Voice → Teach Homie a voice. A parent records someone saying the
 * wake name a few times; each take becomes numbers in this browser
 * (lib/voiceTeach.ts) and only those numbers are saved, never the sound.
 * The people list is folded until asked for, so the Voice page stays short.
 */
export function WallScreenTeachVoiceSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<VoicesBody | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [showPeople, setShowPeople] = useState(false);
  const mic = useRef<TeachMicrophone | null>(null);
  const abort = useRef<AbortController | null>(null);
  /** Bumped on Cancel or another person's Teach, so a take still finishing can't reopen a closed panel. */
  const session = useRef(0);

  const load = async () => {
    try {
      const response = await fetch("/api/household/wake-voices", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setData(await response.json() as VoicesBody);
      setLoadError(null);
    } catch {
      setLoadError("Couldn't load the taught voices.");
    }
  };

  useEffect(() => { setMessage(null); void load(); }, [refreshKey]);
  useEffect(() => () => { abort.current?.abort(); mic.current?.close(); }, []);

  const stopRecording = () => {
    session.current += 1;
    abort.current?.abort();
    mic.current?.close();
    mic.current = null;
    setRecording(null);
  };

  const start = (memberId: number) => {
    stopRecording();
    setMessage(null);
    setRecording({ memberId, takes: [], state: "idle", note: null });
  };

  const recordTake = async () => {
    if (!recording) return;
    const current = recording;
    const mine = session.current;
    const stillMine = () => session.current === mine;
    setRecording({ ...current, state: "listening", note: null });
    try {
      const api = await loadVoices();
      if (!mic.current) {
        const opened = new TeachMicrophone();
        mic.current = opened;
        await opened.open();
        // Cancelled while the microphone was opening: let it go.
        if (!stillMine()) { opened.close(); return; }
      }
      abort.current = new AbortController();
      const samples = await mic.current.record(abort.current.signal);
      if (!stillMine()) return;
      const template = samples ? api.template(samples) : null;
      if (!template) {
        setRecording({ ...current, state: "idle", note: { ok: false, text: "Didn't catch that clearly. Say it once, a little louder, then stop." } });
        return;
      }
      let takes = [...current.takes, template];
      let note: Recording["note"] = { ok: true, text: takes.length >= TAKES ? "Got them all." : "Got it." };
      if (takes.length >= TAKES) {
        const odd = api.oddOneOut(takes);
        if (odd >= 0) {
          takes = takes.filter((_, index) => index !== odd);
          note = { ok: false, text: `Take ${odd + 1} didn't sound like the others (a different word, or someone else talking?). Record one more.` };
        }
      }
      setRecording({ ...current, takes, state: "idle", note });
    } catch {
      if (!stillMine()) return;
      mic.current?.close();
      mic.current = null;
      setRecording({ ...current, state: "idle", note: { ok: false, text: "The microphone isn't available. Allow it for this site, then try again." } });
    }
  };

  const save = async () => {
    if (!recording || recording.takes.length < TAKES) return;
    const current = recording;
    setRecording({ ...current, state: "saving" });
    try {
      const response = await fetch(`/api/household/wake-voices/${current.memberId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templates: current.takes }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        setRecording({ ...current, state: "idle", note: { ok: false, text: body.error ?? "Couldn't save. Try again." } });
        return;
      }
      stopRecording();
      setMessage({ ok: true, text: "Saved. The wall screen picks it up within five minutes." });
      await load();
    } catch {
      setRecording({ ...current, state: "idle", note: { ok: false, text: "No connection. Try again." } });
    }
  };

  const remove = async (person: Person) => {
    if (!window.confirm(`Delete ${person.name}'s voice? Everything kept from the recordings is deleted. The wall screen still hears the name the usual way.`)) return;
    setMessage(null);
    try {
      const response = await fetch(`/api/household/wake-voices/${person.memberId}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      setMessage({ ok: true, text: `Deleted ${person.name}'s voice.` });
      await load();
    } catch {
      setMessage({ ok: false, text: "Couldn't delete it. Try again." });
    }
  };

  const heading = (description: string, below?: ReactNode, control?: ReactNode) => (
    <VoiceSettingRow label="Teach Homie a voice" description={description} below={below}>{control}</VoiceSettingRow>
  );
  if (loadError) return heading("Record someone saying the wake name if the screen misses them.", <p role="alert" className="text-sm font-semibold text-destructive">{loadError}</p>);
  if (!data) return heading("Record someone saying the wake name if the screen misses them.", <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>);
  if (!data.wakeName) return heading("Save a wake name above first. Then you can record people saying it.");

  const wakeName = data.wakeName;
  const sameName = (a: string | null) => !!a && a.trim().toLowerCase() === wakeName.trim().toLowerCase();
  const taughtCount = data.people.filter(person => person.takes > 0 && sameName(person.recordedFor)).length;
  // Hiding the list never hides a recording under way: Cancel ends that first.
  const toggle = recording ? null : (
    <Button
      type="button"
      variant="outline"
      className="h-11 gap-1.5 px-3"
      aria-expanded={showPeople}
      aria-controls="teach-voice-people"
      onClick={() => setShowPeople(open => !open)}
    >
      {showPeople ? "Hide people" : "Show people"}
      <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${showPeople ? "rotate-180" : ""}`} />
    </Button>
  );
  const taughtLine = taughtCount === 0 ? "No one taught yet." : `${taughtCount} of ${data.people.length} taught.`;
  return heading(
    `Record anyone the screen misses (kids especially). ${taughtLine}`,
    <>
      {(showPeople || recording) && <div id="teach-voice-people" className="space-y-2">
        <div className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            Record them saying "{wakeName}" a few times on this phone or computer. The screen then listens for their voice
            too. The sound stays on this device: only a pattern of numbers from each recording is saved, encrypted, and sent
            to your paired wall screen so it can recognise them. Delete it any time.
          </p>
          <p>
            Homie also uses these to guess who's asking when someone says "{wakeName}" and then asks for groceries, a
            reminder, or "who am I?". A guess is only a label (Kitchen shows "by voice"), and when it isn't sure it asks.
          </p>
        </div>
        <ul className="divide-y divide-border rounded-xl border border-border">
          {data.people.map(person => {
            const taught = person.takes > 0;
            const current = taught && sameName(person.recordedFor);
            const open = recording?.memberId === person.memberId ? recording : null;
            return (
              <li key={person.memberId} className="space-y-3 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{person.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {current ? `Taught · ${person.takes} recordings`
                        : taught ? `Recorded saying "${person.recordedFor}" (not used, but kept until deleted). Record again for "${wakeName}".`
                        : person.role === "child" ? "Not taught yet" : "Not taught (adults are usually heard fine)"}
                    </span>
                  </span>
                  {!open && (
                    <Button type="button" size="sm" className="h-11 sm:h-9" variant={current ? "outline" : "default"} onClick={() => start(person.memberId)}>
                      <Mic className="mr-2 h-4 w-4" /> {taught ? "Record again" : "Teach"}
                    </Button>
                  )}
                  {taught && !open && (
                    <Button type="button" size="sm" className="h-11 w-11 sm:h-9 sm:w-9" variant="ghost" aria-label={`Delete ${person.name}'s voice`} onClick={() => void remove(person)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                {open && (
                  <div className="space-y-3 rounded-lg bg-muted/50 p-3">
                    <p className="text-sm">
                      Have {person.name} stand close and say <span className="font-semibold">"{wakeName}"</span> once after each tap, the way
                      they'd call the screen. {TAKES} times.
                    </p>
                    <div className="flex items-center gap-1.5" aria-label={`${open.takes.length} of ${TAKES} recorded`}>
                      {Array.from({ length: TAKES }, (_, index) => (
                        <span key={index} className={`h-2.5 w-2.5 rounded-full ${index < open.takes.length ? "bg-primary" : "bg-border"}`} />
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {open.takes.length < TAKES ? (
                        <Button type="button" onClick={() => void recordTake()} disabled={open.state !== "idle"}>
                          {open.state === "listening" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mic className="mr-2 h-4 w-4" />}
                          {open.state === "listening" ? `Listening… say "${wakeName}"` : `Record ${open.takes.length + 1} of ${TAKES}`}
                        </Button>
                      ) : (
                        <Button type="button" onClick={() => void save()} disabled={open.state !== "idle"}>
                          {open.state === "saving" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
                          Save {person.name}'s voice
                        </Button>
                      )}
                      <Button type="button" variant="ghost" onClick={stopRecording}>
                        <X className="mr-2 h-4 w-4" /> Cancel
                      </Button>
                    </div>
                    {open.note && (
                      <p role={open.note.ok ? "status" : "alert"} className={`text-sm font-semibold ${open.note.ok ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
                        {open.note.text}
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-300" : "text-destructive"}`}>
          {message.text}
        </p>
      )}
    </>,
    toggle,
  );
}
