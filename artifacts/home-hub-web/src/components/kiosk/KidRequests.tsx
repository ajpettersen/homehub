import { routineIcon } from "./routineIcons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, BellPlus, Check, ChevronLeft, Ellipsis, Hand, Loader2, Mic, ShoppingCart, Square, X } from "lucide-react";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { usePointsLineRoom } from "./KioskPoints";
import { KioskAvatar } from "./KioskAvatar";

// Things a kid adds at the wall screen: their own reminder for a day in the
// coming week, and a grocery request a parent approves in the app before it joins
// the list. The kid picks their name; the server checks it's a child of the
// household, that the words are short and plain, moderates them, and caps
// how many a day. Speaking uses the same transcription (and limits) as Talk.

export interface KioskKid { id: string; name: string; color: string; initials: string | null }
export interface KioskGroceryRequest { id: string; text: string; personName: string | null }

export const KID_BAR_HEIGHT = 64;
const TEXT_MAX = 60;
const DONE_CLOSE_MS = 4_000;
const RECORD_MS = 6_000;

type Mode = "reminder" | "grocery";

/** Days ahead a kid can pick for a reminder (server: KID_REMINDER_DAYS_AHEAD). */
const DAYS_AHEAD = 6;
const FAILED_SHOWN_MS = 60_000;

// ── Sending ────────────────────────────────────────────────────────────────
// The server moderates every request (a call to OpenAI) before saving it,
// which takes a second or two. The sheet waits for that ("Sending…") and says
// "Sent!" only once it's saved; if the server says no, the reason shows in the
// sheet so the kid can change it or try again. A grocery ask counts as waiting
// while it's on its way. If the sheet was closed before the answer came, a
// refusal becomes a quiet note instead (reminders on the Kids tab's Chores
// line, grocery asks on its Grocery line).

interface OutboxItem { id: number; mode: Mode; kidName: string; text: string; failed: string | null }
let outbox: OutboxItem[] = [];
let nextOutboxId = 1;
const outboxListeners = new Set<() => void>();
function setOutbox(next: OutboxItem[]) {
  outbox = next;
  outboxListeners.forEach(listener => listener());
}
function useOutbox(): OutboxItem[] {
  return useSyncExternalStore(
    listener => { outboxListeners.add(listener); return () => { outboxListeners.delete(listener); }; },
    () => outbox,
  );
}
function dropFromOutbox(id: number) {
  setOutbox(outbox.filter(item => item.id !== id));
}

/**
 * Sends a request and resolves with null once it's saved, or the reason it
 * wasn't. `stillShown()` says whether the sheet is there to show the reason;
 * when it isn't, the refusal becomes a quiet note.
 */
function sendKidRequest(mode: Mode, kid: KioskKid, text: string, body: Record<string, unknown>, onSent: () => void, stillShown: () => boolean): Promise<string | null> {
  const id = nextOutboxId++;
  setOutbox([...outbox, { id, mode, kidName: kid.name, text, failed: null }]);
  const fail = (message: string) => {
    if (stillShown()) { dropFromOutbox(id); return message; }
    setOutbox(outbox.map(item => (item.id === id ? { ...item, failed: message } : item)));
    window.setTimeout(() => dropFromOutbox(id), FAILED_SHOWN_MS);
    return message;
  };
  return fetch(mode === "reminder" ? "/api/kiosk/kid-reminders" : "/api/kiosk/grocery-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then(async response => {
    if (response.ok) {
      dropFromOutbox(id);
      onSent();
      return null;
    }
    const answer = await response.json().catch(() => null) as { error?: string } | null;
    return fail(answer?.error ?? "Couldn't save. Try again.");
  }).catch(() => fail("No connection. Try again in a moment."));
}

/** A request the server turned down, as one quiet line a kid can tap away. */
function FailedNote({ item, iconOnly }: { item: OutboxItem; iconOnly: boolean }) {
  return (
    <button
      type="button"
      onClick={() => dropFromOutbox(item.id)}
      aria-label={`"${item.text}" wasn't sent: ${item.failed}. Tap to dismiss.`}
      title={item.failed ?? undefined}
      className="flex min-h-12 min-w-12 max-w-[22rem] shrink items-center gap-2 rounded-full bg-red-100 px-3 text-base font-semibold text-red-900 active:bg-red-200 dark:bg-red-500/20 dark:text-red-100"
    >
      <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
      {/* A long ask gives way, never "wasn't sent". */}
      {!iconOnly && <span className="flex min-w-0"><span className="truncate">“{item.text}</span><span className="shrink-0 whitespace-pre">” wasn't sent</span></span>}
    </button>
  );
}

function KidDot({ kid, size }: { kid: KioskKid; size: string }) {
  // Two letters when another kid shares the initial (personDots.ts); the text colour that reads on theirs.
  return <KioskAvatar memberId={kid.id} name={kid.name} initials={kid.initials} color={kid.color} className={`font-semibold ${size}`} />;
}

/**
 * How much a line of buttons says, as room allows: 3 = everything
 * ("2 waiting"), 2 = the buttons' words with bare counts, 1 = icons and
 * counts, 0 = also just the icon on a "wasn't sent" note (inline only: the
 * note says what failed, so it keeps its words longer than the buttons do).
 * The width each level needs is measured while it shows; it steps down when
 * that's more than the room, and back up only to a level known to fit.
 * - On its own line: the room is the line.
 * - Inline (sharing the points line): the room is what's left of the shared
 *   line after every kid's stars, since every kid showing matters more than
 *   the words.
 */
const TOP_LEVEL = 3;

function useWordsLevel(inline: boolean, content: string): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [level, setLevel] = useState(TOP_LEVEL);
  const needed = useRef([0, 0, 0, 0]);
  const { need: pointsNeed } = usePointsLineRoom();

  // New content (a count, a note): start from everything and measure again.
  useLayoutEffect(() => { needed.current = [0, 0, 0, 0]; setLevel(TOP_LEVEL); }, [content]);

  useLayoutEffect(() => {
    const line = ref.current;
    const shared = inline ? line?.parentElement : null;
    if (!line) return;
    const check = () => {
      needed.current[level] = inline ? line.offsetWidth : line.scrollWidth;
      const room = shared
        ? shared.clientWidth - pointsNeed - (parseFloat(getComputedStyle(shared).columnGap) || 0)
        : line.clientWidth;
      if (needed.current[level] > room + 1) {
        if (level > 0) setLevel(level - 1);
      } else if (level < TOP_LEVEL && needed.current[level + 1] > 0 && needed.current[level + 1] <= room + 1) {
        setLevel(level + 1);
      }
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(shared ?? line);
    return () => observer.disconnect();
  }, [inline, level, pointsNeed, content]);
  return [ref, level];
}

/**
 * One line on the Kids tab's Chores: kids add their own reminder, take a chore
 * that's up for grabs, or (where Grocery has no section of its own) ask for groceries. `inline` drops the line's own border
 * and height so it can share the points bar's line on a wide screen.
 */
export function KidRequestsBar({ waiting: saved, onOpen, inline = false, grabs = 0, onGrab, grocery = true, more = false }: {
  waiting: number; onOpen: (mode: Mode) => void; inline?: boolean;
  /** Show the Grocery ask button. Off on the Kids tab, where Grocery has its own section. */
  grocery?: boolean;
  /** Bonus chores up for grabs (components/kiosk/UpForGrabs.tsx). The line's button shows only when there are some; "More" always lists it. */
  grabs?: number; onGrab?: () => void;
  /** One "More" button that opens My reminder and Up for grabs, instead of a button each (the Kids tab's Chores toolbar). */
  more?: boolean;
}) {
  // Two components, not an early return: each keeps its own hooks.
  return more && !grocery
    ? <KidMoreButton onOpen={onOpen} grabs={grabs} onGrab={onGrab} inline={inline} />
    : <KidRequestsLine waiting={saved} onOpen={onOpen} inline={inline} grabs={grabs} onGrab={onGrab} grocery={grocery} />;
}

function KidRequestsLine({ waiting: saved, onOpen, inline, grabs, onGrab, grocery }: {
  waiting: number; onOpen: (mode: Mode) => void; inline: boolean; grabs: number; onGrab?: () => void; grocery: boolean;
}) {
  const items = useOutbox();
  // Asks still on their way count as waiting already.
  const waiting = saved + items.filter(item => item.mode === "grocery" && !item.failed).length;
  // With Grocery in its own section, its failures show there instead.
  const failed = items.filter(item => item.failed && (grocery || item.mode !== "grocery")).slice(-1)[0];
  const showGrabs = grabs > 0 && !!onGrab;
  const [lineRef, level] = useWordsLevel(inline, `${waiting}|${showGrabs ? grabs : 0}|${failed?.id ?? ""}`);
  // Buttons keep their size: when room runs out the words go, never half a word.
  const words = level >= 2;
  const button = "flex min-h-12 min-w-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 text-base font-semibold";
  const badge = "shrink-0 rounded-full px-2.5 text-base tabular-nums";
  return (
    <div
      ref={lineRef}
      className={`flex min-w-0 items-center gap-3 overflow-hidden ${inline ? "shrink-0" : "shrink-0 border-b border-border/60"}`}
      style={inline ? undefined : { height: KID_BAR_HEIGHT }}
    >
      <button type="button" onClick={() => onOpen("reminder")} aria-label="My reminder" className={`${button} bg-sky-100 text-sky-900 active:bg-sky-200 dark:bg-sky-500/20 dark:text-sky-100`}>
        <BellPlus className="h-6 w-6 shrink-0" aria-hidden="true" />{words && <span>My reminder</span>}
      </button>
      {grocery && <button type="button" onClick={() => onOpen("grocery")} className={`${button} bg-emerald-100 text-emerald-900 active:bg-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-100`} aria-label={waiting > 0 ? `Grocery ask, ${waiting} waiting` : "Grocery ask"}>
        <ShoppingCart className="h-6 w-6 shrink-0" aria-hidden="true" />{words && <span>Grocery ask</span>}
        {waiting > 0 && <span className={`${badge} bg-emerald-700/15 dark:bg-emerald-300/20`}>{waiting}{level === 3 && " waiting"}</span>}
      </button>}
      {showGrabs && (
        <button type="button" onClick={onGrab} aria-label={`Up for grabs, ${grabs}`} className={`${button} bg-amber-100 text-amber-900 active:bg-amber-200 dark:bg-amber-500/20 dark:text-amber-100`}>
          <Hand className="h-6 w-6 shrink-0" aria-hidden="true" />{words && <span>Up for grabs</span>}
          <span className={`${badge} bg-amber-700/15 dark:bg-amber-300/20`}>{grabs}</span>
        </button>
      )}
      {/* The ask in the note gives way first, then the buttons' words; sharing the points line, its words go last of all. */}
      {failed && <FailedNote item={failed} iconOnly={inline && level === 0} />}
    </div>
  );
}

/**
 * The top line of the Kids tab's Grocery section: one big button opens the
 * grocery-ask sheet (the same sheet and limits as before); a failed ask shows
 * its note here.
 */
export function GroceryAskLine({ onAsk }: { onAsk: () => void }) {
  const items = useOutbox();
  const failed = items.filter(item => item.mode === "grocery" && item.failed).slice(-1)[0];
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border/60" style={{ height: KID_BAR_HEIGHT + 8 }}>
      <button type="button" onClick={onAsk} className="flex min-h-14 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-emerald-100 px-5 text-lg font-semibold text-emerald-900 active:bg-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-100">
        <ShoppingCart className="h-6 w-6 shrink-0" aria-hidden="true" /> Ask for something
      </button>
      {failed ? <FailedNote item={failed} iconOnly={false} /> : <span className="min-w-0 truncate text-base text-muted-foreground">A parent says yes in the app</span>}
    </div>
  );
}

/** Grocery asks sent from this screen that the server hasn't saved yet (they show as waiting). */
export function useGroceryOnTheWay(): Array<{ id: string; text: string; personName: string }> {
  const items = useOutbox();
  return useMemo(() => items.filter(item => item.mode === "grocery" && !item.failed).map(item => ({ id: `outbox-${item.id}`, text: item.text, personName: item.kidName })), [items]);
}

type Step =
  | { kind: "who" }
  | { kind: "write"; kid: KioskKid }
  | { kind: "done"; kid: KioskKid; text: string; when: string | null };

/** The next half hour from now, as "HH:MM" (at most 23:30). */
function nextHalfHour(now = new Date()): string {
  const minutes = Math.min(23 * 60 + 30, Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function timeLabel(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export function KidRequestSheet({ mode, kids, waiting, compact, onClose, onDone }: {
  mode: Mode; kids: KioskKid[]; waiting: KioskGroceryRequest[]; compact: boolean; onClose: () => void; onDone: () => void;
}) {
  const [step, setStep] = useState<Step>(() => kids.length === 1 ? { kind: "write", kid: kids[0] } : { kind: "who" });
  // Why the server said no. It takes the title's place, so the sheet never grows
  // or moves (and stays clear of the on-screen keyboard).
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => setRefused(null), [step]);

  useEffect(() => {
    if (step.kind !== "done") return;
    const timer = window.setTimeout(onClose, DONE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [step, onClose]);

  const Icon = mode === "reminder" ? BellPlus : ShoppingCart;
  const suffix = mode === "reminder" ? "'s reminder" : " wants…";
  const title = step.kind === "who"
    ? "Who is it for?"
    : step.kind === "done"
      ? (mode === "reminder" ? "Reminder sent!" : "Asked!")
      : mode === "reminder" ? `${step.kid.name}'s reminder` : `${step.kid.name} wants…`;

  return (
    // Near the top on every screen: the on-screen keyboard covers the lower half (more of it in landscape).
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 p-4 pt-[max(1rem,4vh)]" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        onClick={event => event.stopPropagation()}
        className={`flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-[2.25rem] bg-card shadow-2xl ${compact ? "p-5" : "p-7"}`}
      >
        <div className={`flex shrink-0 items-center gap-3 ${compact ? "mb-3" : "mb-5"}`}>
          {step.kind === "write" && kids.length > 1 && (
            <button type="button" onClick={() => setStep({ kind: "who" })} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Back to who it's for">
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          {step.kind === "write" && refused ? (
            <p role="alert" className="flex min-w-0 flex-1 items-center gap-3 text-lg font-semibold leading-7 text-destructive">
              <AlertCircle className="h-9 w-9 shrink-0" aria-hidden="true" />
              <span className="line-clamp-2 min-w-0">{refused}</span>
            </p>
          ) : (
          <h2 className={`flex min-w-0 flex-1 items-center gap-3 font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}>
            <Icon className={`h-9 w-9 shrink-0 ${mode === "reminder" ? "text-sky-600" : "text-emerald-600"}`} />
            {/* A long name gives way, never the words after it. */}
            {step.kind === "write"
              ? <span className="flex min-w-0"><span className="truncate">{step.kid.name}</span><span className="shrink-0 whitespace-pre">{suffix}</span></span>
              : <span className="truncate">{title}</span>}
          </h2>
          )}
          <button type="button" onClick={onClose} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Close">
            <X className="h-6 w-6" />
          </button>
        </div>

        {step.kind === "who" && (
          <div
            className="grid min-h-0 gap-3 overflow-hidden"
            style={{ gridTemplateColumns: `repeat(${kids.length === 4 ? 2 : Math.max(1, Math.min(kids.length, 3))},minmax(0,1fr))`, gridAutoRows: "minmax(0,10rem)" }}
          >
            {kids.slice(0, 9).map(kid => (
              <button key={kid.id} type="button" onClick={() => setStep({ kind: "write", kid })} className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-border bg-background p-3 active:border-primary active:bg-primary/10">
                <KidDot kid={kid} size="h-14 w-14 text-xl" />
                <span className="max-w-full truncate text-xl font-semibold">{kid.name}</span>
              </button>
            ))}
          </div>
        )}

        {step.kind === "write" && (
          <WriteStep
            mode={mode}
            kid={step.kid}
            waiting={waiting.filter(request => request.personName === step.kid.name)}
            onDone={onDone}
            onSaved={(text, when) => setStep({ kind: "done", kid: step.kid, text, when })}
            setRefused={setRefused}
          />
        )}

        {step.kind === "done" && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 py-4 text-center">
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"><Check className="h-12 w-12" /></span>
            <p className="line-clamp-2 max-w-2xl text-xl">{step.text}</p>
            <p className="max-w-2xl text-xl text-muted-foreground">
              {mode === "reminder"
                ? `The screen will remind ${step.kid.name} ${step.when ?? ""}.`
                : "A parent will add it to the list, or say no, in the HomeHub app."}
            </p>
            <button type="button" onClick={onClose} className="mt-2 min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">OK</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Spoken text cut to the limit at a word boundary, never mid-word. */
function fitWords(text: string): string {
  if (text.length <= TEXT_MAX) return text;
  const cut = text.slice(0, TEXT_MAX + 1);
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : cut.slice(0, TEXT_MAX)).trim();
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type));
}

/** Tap to speak (up to 6 s), tap again to stop; the words land in the text box to check before saving. */
export function useSpeakToText(onText: (text: string) => void) {
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stopTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (stopTimer.current) window.clearTimeout(stopTimer.current);
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  }, []);

  const stop = () => {
    if (stopTimer.current) window.clearTimeout(stopTimer.current);
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  };

  const start = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This screen can't use the microphone. Type it instead.");
      return;
    }
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch {
      setError("The microphone is off. Type it instead.");
      return;
    }
    const mimeType = pickMimeType();
    const chunks: Blob[] = [];
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(media, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    } catch {
      media.getTracks().forEach(track => track.stop());
      setError("This screen can't record. Type it instead.");
      return;
    }
    recorder.current = rec;
    rec.ondataavailable = event => { if (event.data.size > 0) chunks.push(event.data); };
    rec.onstop = async () => {
      media.getTracks().forEach(track => track.stop());
      recorder.current = null;
      setState("working");
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" });
        const response = await fetch("/api/kiosk/voice/transcribe", {
          method: "POST",
          headers: { "Content-Type": blob.type || "application/octet-stream" },
          body: blob,
        });
        const body = await response.json().catch(() => null) as { text?: string; error?: string } | null;
        if (!response.ok) setError(body?.error ?? "Couldn't hear that. Type it instead.");
        else if (body?.text?.trim()) onText(fitWords(body.text.trim().replace(/[.!?]+$/, "")));
        else setError("Didn't catch that. Try again, or type it.");
      } catch {
        setError("No connection. Type it instead.");
      } finally {
        setState("idle");
      }
    };
    rec.start();
    setState("recording");
    stopTimer.current = window.setTimeout(stop, RECORD_MS);
  };

  return { state, error, start, stop };
}

/** "Today", "Tomorrow", then the weekday ("Sat"), for `offset` days from now on the screen's clock. */
function dayLabel(offset: number, long = false): string {
  if (offset === 0) return "Today";
  if (offset === 1) return "Tomorrow";
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date.toLocaleDateString(undefined, { weekday: long ? "long" : "short" });
}

/** How the done step says when: "today at 4:30 PM", "on Saturday at 9:00 AM". */
function whenLabel(offset: number, time: string): string {
  const day = offset <= 1 ? dayLabel(offset).toLowerCase() : `on ${dayLabel(offset, true)}`;
  return `${day} at ${timeLabel(time)}`;
}

/**
 * Picture presets for "My reminder" (family survey, 2026-12-15: under-8s can't type a reminder or a time). A tap
 * fills the words and a sensible time; a morning one already past today moves to tomorrow. The words are plain,
 * so they pass the same checks as typed ones.
 */
export const REMINDER_PRESETS: Array<{ text: string; icon: string; time: string }> = [
  { text: "Library book", icon: "book", time: "07:30" },
  { text: "Gym shoes", icon: "shoes", time: "07:30" },
  { text: "Water bottle", icon: "water", time: "07:30" },
  { text: "Show and tell", icon: "star", time: "07:30" },
  { text: "Homework", icon: "homework", time: "16:00" },
  { text: "Practice", icon: "practice", time: "16:30" },
];

function WriteStep({ mode, kid, waiting, onSaved, onDone, setRefused }: {
  mode: Mode; kid: KioskKid; waiting: KioskGroceryRequest[]; onSaved: (text: string, when: string | null) => void; onDone: () => void;
  /** Shows why the server said no in the sheet's title row (KidRequestSheet). */
  setRefused: (reason: string | null) => void;
}) {
  const [text, setText] = useState("");
  // Late in the evening, today is nearly over: start on tomorrow morning.
  const late = new Date().getHours() >= 22;
  const [day, setDay] = useState(late ? 1 : 0);
  const [time, setTime] = useState(() => (late ? "07:30" : nextHalfHour()));
  const speak = useSpeakToText(words => setText(words));
  const items = useOutbox();
  const trimmed = text.trim();
  const [sending, setSending] = useState(false);
  // Asks of this kid's still on their way show as waiting too, except the one
  // this sheet is sending (the button says so; listing it too would add a line
  // and then take it away again if the server says no).
  const waitingNow = [...waiting.map(request => request.text), ...items.filter(item => item.mode === "grocery" && !item.failed && item.kidName === kid.name && !(sending && item.text === trimmed)).map(item => item.text)];
  const shown = useRef(true);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);

  // Says "Sent!" only once the server has saved it; otherwise shows why not.
  const save = () => {
    if (!trimmed || sending) return;
    const body = mode === "reminder"
      ? { memberId: kid.id, title: trimmed, day, time, timezone: getResolvedTimeZone() }
      : { memberId: kid.id, text: trimmed };
    const when = mode === "reminder" ? whenLabel(day, time) : null;
    setSending(true);
    setRefused(null);
    void sendKidRequest(mode, kid, trimmed, body, onDone, () => shown.current).then(problem => {
      if (!shown.current) return;
      setSending(false);
      if (problem) setRefused(problem);
      else onSaved(trimmed, when);
    });
  };

  const segment = (active: boolean) => `min-h-14 min-w-0 rounded-2xl px-2 text-base font-semibold ${active ? "bg-foreground text-background" : "bg-muted text-foreground active:bg-muted-foreground/20"}`;

  return (
    <form className="flex min-h-0 flex-col gap-4" onSubmit={event => { event.preventDefault(); save(); }}>
      <div className="flex items-center gap-3">
        <input
          autoFocus
          aria-label={mode === "reminder" ? "What to remind you" : "What you want from the store"}
          value={text}
          maxLength={TEXT_MAX}
          enterKeyHint="done"
          onChange={event => { setText(event.target.value); setRefused(null); }}
          placeholder={mode === "reminder" ? "Pack my swim bag" : "Goldfish crackers"}
          className="min-h-14 min-w-0 flex-1 rounded-2xl border-2 border-border bg-background px-5 text-xl focus:border-primary focus:outline-none"
        />
        <button
          type="button"
          onClick={() => (speak.state === "recording" ? speak.stop() : void speak.start())}
          disabled={speak.state === "working"}
          aria-label={speak.state === "recording" ? "Stop" : "Say it"}
          className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-full ${speak.state === "recording" ? "animate-pulse bg-red-500 text-white" : "bg-muted text-foreground active:bg-muted-foreground/20"}`}
        >
          {speak.state === "working" ? <Loader2 className="h-6 w-6 animate-spin" /> : speak.state === "recording" ? <Square className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
        </button>
      </div>
      {speak.state === "recording" && <p className="text-xl text-muted-foreground">Listening… tap the square when you're done.</p>}

      {mode === "reminder" && (
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${REMINDER_PRESETS.length},minmax(0,1fr))` }} role="group" aria-label="Pick a reminder">
          {REMINDER_PRESETS.map(preset => {
            const PresetIcon = routineIcon(preset.icon);
            const picked = trimmed === preset.text;
            return (
              <button key={preset.text} type="button" aria-pressed={picked} aria-label={preset.text}
                onClick={() => {
                  setText(preset.text);
                  setRefused(null);
                  setTime(preset.time);
                  const now = new Date();
                  const [hour, minute] = preset.time.split(":").map(Number);
                  if (day === 0 && hour * 60 + minute <= now.getHours() * 60 + now.getMinutes()) setDay(1);
                }}
                className={`flex h-20 min-w-0 flex-col items-center justify-center gap-1 rounded-2xl border-2 px-1 active:scale-95 ${picked ? "border-primary bg-primary/10" : "border-border bg-background"}`}>
                <PresetIcon className="h-8 w-8 shrink-0 text-primary" aria-hidden="true" />
                <span className="w-full truncate text-center text-sm font-semibold leading-tight">{preset.text}</span>
              </button>
            );
          })}
        </div>
      )}

      {mode === "reminder" && (
        // Today, tomorrow and the five days after: one row of seven. Each
        // column is at least as wide as its word, so "Tomorrow" is never cut.
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${DAYS_AHEAD + 1},minmax(max-content,1fr))` }} role="radiogroup" aria-label="Which day">
          {Array.from({ length: DAYS_AHEAD + 1 }, (_, offset) => (
            <button key={offset} type="button" role="radio" aria-checked={day === offset} aria-label={dayLabel(offset, true)}
              onClick={() => setDay(offset)} className={segment(day === offset)}>
              <span className="block whitespace-nowrap">{dayLabel(offset)}</span>
            </button>
          ))}
        </div>
      )}

      {mode === "grocery" && waitingNow.length > 0 && (
        <p className="truncate text-xl text-muted-foreground">Already waiting: {waitingNow.join(", ")}</p>
      )}

      {speak.error && <p role="alert" className="truncate text-lg font-semibold text-destructive">{speak.error}</p>}

      {/* The time shares the last row with the button: a shorter sheet stays clear of the on-screen keyboard. */}
      <div className="flex items-center gap-3">
        {mode === "reminder" && (
          <label className="flex shrink-0 items-center gap-3 text-lg font-semibold">
            at
            <input
              type="time"
              value={time}
              required
              onChange={event => setTime(event.target.value)}
              className="min-h-14 rounded-2xl border-2 border-border bg-background px-4 text-lg font-semibold focus:border-primary focus:outline-none"
            />
          </label>
        )}
        <button type="submit" aria-label={mode === "reminder" ? "Add reminder" : "Ask a parent"} disabled={!trimmed || sending || speak.state !== "idle"} className="flex min-h-14 min-w-0 flex-1 items-center justify-center gap-3 rounded-full bg-primary px-6 text-xl font-semibold text-primary-foreground disabled:opacity-50">
          {sending ? <Loader2 className="h-6 w-6 shrink-0 animate-spin" /> : <Check className="h-6 w-6 shrink-0" />}
          <span className="truncate">{sending ? "Sending…" : mode === "reminder" ? "Add reminder" : "Ask a parent"}</span>
        </button>
      </div>
    </form>
  );
}

/**
 * The Chores toolbar's "More": one button (with the number up for grabs, when
 * there are some) that opens a small menu of My reminder and Up for grabs
 * (always listed; "Nothing up for grabs right now" when none are posted).
 * The menu is fixed to the screen under the button, so the toolbar's own
 * clipping can't cut it off; tapping outside closes it.
 */
function KidMoreButton({ onOpen, grabs, onGrab, inline }: { onOpen: (mode: Mode) => void; grabs: number; onGrab?: () => void; inline: boolean }) {
  const [menu, setMenu] = useState<{ top: number; left?: number; right?: number; host: Element } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const failed = useOutbox().filter(item => item.failed && item.mode !== "grocery").slice(-1)[0];
  const showGrabs = grabs > 0 && !!onGrab;
  const open = () => {
    const box = button.current?.getBoundingClientRect();
    // Drawn on the wall screen's own root (it keeps the night look): inside the frosted card, `fixed` would be
    // measured from the card (backdrop-filter makes it the containing block) and the menu landed far below the button.
    const host = button.current?.closest("[data-kiosk-root]") ?? document.body;
    // Lined up with the button's outer edge: its right edge on the right of the screen (the wide toolbar), its
    // left edge on the left (portrait, where it has a line of its own), so the menu never runs off the screen.
    if (box) setMenu(box.left + box.width / 2 > window.innerWidth / 2
      ? { top: box.bottom + 8, right: Math.max(8, window.innerWidth - box.right), host }
      : { top: box.bottom + 8, left: Math.max(8, box.left), host });
  };
  const row = "flex h-14 w-full min-w-0 items-center gap-3 whitespace-nowrap rounded-2xl px-4 text-left";
  const item = `${row} text-lg font-semibold`;
  return (
    <div className={`flex min-w-0 items-center gap-3 ${inline ? "shrink-0" : "shrink-0 border-b border-border/60"}`} style={inline ? undefined : { height: KID_BAR_HEIGHT }}>
      {failed && <FailedNote item={failed} iconOnly={inline} />}
      <button ref={button} type="button" onClick={open} aria-haspopup="menu" aria-expanded={!!menu}
        className="flex min-h-12 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-muted px-4 text-base font-semibold active:bg-muted/70">
        <Ellipsis className="h-6 w-6 shrink-0" aria-hidden="true" /> More
        {showGrabs && <span className="shrink-0 rounded-full bg-amber-500/20 px-2.5 text-base tabular-nums text-amber-900 dark:text-amber-100" aria-label={`${grabs} up for grabs`}>{grabs}</span>}
      </button>
      {menu && createPortal(
        <div className="fixed inset-0 z-40" onClick={() => setMenu(null)}>
          <div role="menu" onClick={event => event.stopPropagation()} className="absolute flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-3xl bg-background p-2 shadow-2xl ring-1 ring-border" style={{ top: menu.top, left: menu.left, right: menu.right }}>
            <button type="button" role="menuitem" onClick={() => { setMenu(null); onOpen("reminder"); }} className={`${item} text-sky-900 active:bg-sky-100 dark:text-sky-100 dark:active:bg-sky-500/20`}>
              <BellPlus className="h-6 w-6 shrink-0" aria-hidden="true" /> My reminder
            </button>
            {/* Always here, so kids know bonus chores exist; with none posted it's one quiet line in the same spot that does nothing. */}
            {showGrabs ? (
              <button type="button" role="menuitem" onClick={() => { setMenu(null); onGrab?.(); }} className={`${item} text-amber-900 active:bg-amber-100 dark:text-amber-100 dark:active:bg-amber-500/20`}>
                <Hand className="h-6 w-6 shrink-0" aria-hidden="true" /> Up for grabs
                <span className="ml-auto shrink-0 rounded-full bg-amber-700/15 px-2.5 text-base tabular-nums dark:bg-amber-300/20">{grabs}</span>
              </button>
            ) : (
              <div role="menuitem" aria-disabled="true" className={`${row} text-base font-medium text-muted-foreground`}>
                <Hand className="h-6 w-6 shrink-0 opacity-60" aria-hidden="true" /> <span className="truncate">Nothing up for grabs right now</span>
              </div>
            )}
          </div>
        </div>,
        menu.host,
      )}
    </div>
  );
}
