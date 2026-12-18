import { FitBlock, FitText } from "./KioskFitText";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Loader2, PenLine, StickyNote, X } from "lucide-react";
import { TileShell, type TileSize } from "./KioskHomeTiles";
import { KIOSK_TEXT } from "./kioskSizes";
import { KioskAvatar } from "./KioskAvatar";

// The family message board on the wall screen: a Home tile with the newest
// note opens the board (up to 6 notes a page, newest first); anyone can write
// one, from one of the household's people or "Someone". The server checks
// every note (plain words, moderation, a daily cap) before it's saved, so the
// sheet waits for its answer and says kindly when a note can't go up.
// Only a parent removes notes, in the app (Settings → Wall screen → Message board).

export interface KioskNote { id: string; text: string; authorName: string | null; authorColor: string | null; authorInitials: string | null; createdAt: string }
export interface KioskNotePerson { id: string; name: string; color: string | null; initials: string | null }
export interface KioskNotesBoard { enabled: boolean; notes: KioskNote[]; people: KioskNotePerson[] }

export const NOTE_MAX = 80;
// Two lines of note (80 letters don't fit on one, even on a wide screen) and the who-and-when line.
const NOTE_ROW = { normal: 88, compact: 80 } as const;
const NOTES_PAGE_MAX = 6;
/** Back/Next under the notes (h-16). */
const PAGER_HEIGHT = 64;
/** "No notes yet": a line with room around it, not a whole empty sheet. */
const EMPTY_BOARD_HEIGHT = 160;
const DONE_CLOSE_MS = 3_000;

/** "just now", "12 min ago", "3 h ago", "Tue". */
export function noteAge(createdAt: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(createdAt).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(createdAt).toLocaleDateString(undefined, { weekday: "short" });
}

function Dot({ name, initials, color, size }: { name: string | null; initials: string | null; color: string | null; size: string }) {
  // Their photo, else letters that tell people apart (personDots.ts), readable on any colour.
  if (!name) {
    return <span className={`flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-muted-foreground ${size}`} aria-hidden="true">?</span>;
  }
  return <KioskAvatar name={name} initials={initials} color={color} className={`shrink-0 font-semibold ${size}`} />;
}

/** "Emily · 12 min ago": a long name gets smaller (then wraps), never the age. */
function NoteByline({ name, age }: { name: string | null; age: string }) {
  return (
    <span className="flex min-w-0 text-base text-muted-foreground">
      <span className="min-w-0"><FitText min={0.8}>{name ?? "Someone"}</FitText></span>
      <span className="shrink-0 whitespace-pre">{` · ${age}`}</span>
    </span>
  );
}

/** Home's tile: the newest note and who left it, or an invitation to write one. */
export function NotesTile({ size, glass, tone, board, now, onOpen, compact }: {
  size: TileSize; glass: string; tone: string; board: KioskNotesBoard; now: Date; onOpen: () => void; compact: boolean;
}) {
  const newest = board.notes[0];
  const value = compact ? "text-base" : KIOSK_TEXT.value;
  return (
    <TileShell
      size={size} glass={glass} tone={tone} icon={<StickyNote />} label={board.notes.length > 1 ? `Notes · ${board.notes.length}` : "Notes"} onClick={onOpen}
      ariaLabel={newest ? `Notes, ${board.notes.length}. Newest: ${newest.text}` : "Notes. Leave one for everyone"}
    >
      {/* The whole note (80 letters at most: three lines in the narrowest row tile), else one line that gets smaller. */}
      {size === "row" && !compact
        ? <span className={`block break-words leading-snug ${value} ${newest ? "" : "text-muted-foreground"}`}>{newest ? newest.text : "Leave a note"}</span>
        : <FitText className={`${value} ${newest ? "" : "text-muted-foreground"}`} min={0.7}>{newest ? newest.text : "Leave a note"}</FitText>}
      {size === "row" && !compact && (newest
        ? <NoteByline name={newest.authorName} age={noteAge(newest.createdAt, now)} />
        : <FitText className="text-base text-muted-foreground">Everyone sees it here</FitText>)}
    </TileShell>
  );
}

type Step =
  | { kind: "board" }
  | { kind: "who" }
  | { kind: "write"; person: KioskNotePerson | null }
  | { kind: "done"; text: string };

/** The board: notes a page at a time, and writing a new one. */
export function NotesSheet({ board, now, compact, onClose, onPosted, startWriting = false }: {
  board: KioskNotesBoard; now: Date; compact: boolean; onClose: () => void;
  /** A note went up: reload the summary so Home and the board show it. */
  onPosted: () => void;
  startWriting?: boolean;
}) {
  const [step, setStep] = useState<Step>(startWriting ? { kind: "who" } : { kind: "board" });
  useEffect(() => {
    if (step.kind !== "done") return;
    const timer = window.setTimeout(() => setStep({ kind: "board" }), DONE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = step.kind === "board" ? "Notes" : step.kind === "who" ? "Who's it from?" : step.kind === "write" ? `From ${step.person?.name ?? "Someone"}` : "On the board!";
  const back = step.kind === "who" ? () => setStep({ kind: "board" }) : step.kind === "write" ? () => setStep({ kind: "who" }) : null;

  // The board is as tall as its notes (a page at most), so one or two notes don't sit in a big empty sheet;
  // a short window caps it and the pages get shorter. Padding, the 56 px title row and its margin, then the rows.
  const shownRows = Math.min(board.notes.length, NOTES_PAGE_MAX);
  const rowHeight = NOTE_ROW[compact ? "compact" : "normal"];
  const boardHeight = (compact ? 40 + 56 + 12 : 56 + 56 + 20) + (shownRows > 0 ? shownRows * rowHeight + (board.notes.length > NOTES_PAGE_MAX ? PAGER_HEIGHT : 0) : EMPTY_BOARD_HEIGHT);

  return (
    // Near the top: the tablet's keyboard covers the lower half while writing.
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 p-4 pt-[max(1rem,4vh)]" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        onClick={event => event.stopPropagation()}
        className={`flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-[2.25rem] bg-card shadow-2xl ${compact ? "p-5" : "p-7"}`}
        style={step.kind === "board" ? { height: boardHeight } : undefined}
      >
        <div className={`flex shrink-0 items-center gap-3 ${compact ? "mb-3" : "mb-5"}`}>
          {back && (
            <button type="button" onClick={back} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Back">
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          <h2 className={`flex min-w-0 flex-1 items-center gap-3 font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}>
            <StickyNote className="h-9 w-9 shrink-0 text-amber-500" />
            <FitText className="min-w-0 flex-1">{title}</FitText>
          </h2>
          {step.kind === "board" && (
            <button type="button" onClick={() => setStep({ kind: "who" })} className="flex min-h-14 shrink-0 items-center gap-2 rounded-full bg-primary px-5 text-lg font-semibold text-primary-foreground">
              <PenLine className="h-5 w-5" aria-hidden="true" /> Write
            </button>
          )}
          <button type="button" onClick={onClose} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Close">
            <X className="h-6 w-6" />
          </button>
        </div>

        {step.kind === "board" && <BoardPages notes={board.notes} now={now} compact={compact} />}

        {step.kind === "who" && (
          <WhoStep people={board.people} onPick={person => setStep({ kind: "write", person })} />
        )}

        {step.kind === "write" && (
          <WriteStep person={step.person} onPosted={text => { onPosted(); setStep({ kind: "done", text }); }} />
        )}

        {step.kind === "done" && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 py-4 text-center">
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"><Check className="h-12 w-12" /></span>
            <p className="max-w-2xl break-words text-xl">{step.text}</p>
            <button type="button" onClick={() => setStep({ kind: "board" })} className="mt-2 min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">See the board</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Notes newest first, as many as fit (at most 6) a page; Back/Next for the rest. Nothing scrolls. */
function BoardPages({ notes, now, compact }: { notes: KioskNote[]; now: Date; compact: boolean }) {
  const rowHeight = NOTE_ROW[compact ? "compact" : "normal"];
  const ref = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(0);
  const [page, setPage] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSpace(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
    // Re-measure when the first note arrives while the board is open (the empty board has nothing to measure).
  }, [notes.length === 0]);
  if (notes.length === 0) {
    return <p className={`flex min-h-0 flex-1 items-center justify-center text-center text-muted-foreground ${KIOSK_TEXT.body}`}>No notes yet. Tap Write to leave one for everyone.</p>;
  }
  // Room for the pager only when it's needed.
  const fitAll = Math.floor(space / rowHeight);
  const perPage = Math.max(1, Math.min(NOTES_PAGE_MAX, notes.length > Math.min(NOTES_PAGE_MAX, fitAll) ? Math.floor((space - PAGER_HEIGHT) / rowHeight) : fitAll));
  const pages = Math.max(1, Math.ceil(notes.length / perPage));
  const current = Math.min(page, pages - 1);
  const shown = notes.slice(current * perPage, current * perPage + perPage);
  return (
    // Measured as a whole (list and pager), so the pager's room is taken out once.
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">
        {space > 0 && (
          <ul>
            {shown.map(note => (
              <li key={note.id} style={{ height: rowHeight }} className="flex items-center gap-4 border-b border-border/60 last:border-b-0">
                <Dot name={note.authorName} initials={note.authorInitials} color={note.authorColor} size="h-11 w-11 text-base" />
                <span className="min-w-0 flex-1">
                  {/* The whole note in the row's fixed height: it wraps and gets smaller until it fits, never "…". */}
                  <FitBlock className={compact ? "max-h-[3.25rem]" : "max-h-[3.75rem]"} max={compact ? 18 : 20} min={14} lineHeight={1.25}>{note.text}</FitBlock>
                  <NoteByline name={note.authorName} age={noteAge(note.createdAt, now)} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {pages > 1 && (
        <div className="flex h-16 shrink-0 items-center gap-3 pt-2">
          <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="flex min-h-12 flex-1 items-center justify-center gap-1 rounded-full bg-muted text-lg font-semibold disabled:opacity-40"><ChevronLeft className="h-5 w-5" /> Back</button>
          <span className="shrink-0 text-base tabular-nums text-muted-foreground">{current + 1} of {pages}</span>
          <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="flex min-h-12 flex-1 items-center justify-center gap-1 rounded-full bg-primary text-lg font-semibold text-primary-foreground disabled:opacity-40">Next <ChevronRight className="h-5 w-5" /></button>
        </div>
      )}
    </div>
  );
}

function WhoStep({ people, onPick }: { people: KioskNotePerson[]; onPick: (person: KioskNotePerson | null) => void }) {
  const choices: Array<KioskNotePerson | null> = [...people.slice(0, 8), null];
  const cols = choices.length <= 3 ? choices.length : choices.length === 4 ? 2 : 3;
  return (
    <div className="grid min-h-0 gap-3 overflow-hidden" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: "minmax(0,8.5rem)" }}>
      {choices.map(person => (
        <button key={person?.id ?? "someone"} type="button" onClick={() => onPick(person)} className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-border bg-background p-3 active:border-primary active:bg-primary/10">
          <Dot name={person?.name ?? null} initials={person?.initials ?? null} color={person?.color ?? null} size="h-14 w-14 text-xl" />
          <span className="w-full text-center"><FitText className="mx-auto text-xl font-semibold" min={0.7}>{person?.name ?? "Someone"}</FitText></span>
        </button>
      ))}
    </div>
  );
}

function WriteStep({ person, onPosted }: { person: KioskNotePerson | null; onPosted: (text: string) => void }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<{ kind: "idle" } | { kind: "sending" } | { kind: "error"; message: string }>({ kind: "idle" });
  const trimmed = text.replace(/\s+/g, " ").trim();
  const post = async () => {
    if (!trimmed || state.kind === "sending") return;
    setState({ kind: "sending" });
    try {
      const response = await fetch("/api/kiosk/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: person ? Number(person.id) : null, text: trimmed }),
      });
      if (response.ok) { onPosted(trimmed); return; }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setState({ kind: "error", message: body?.error && response.status < 500 ? body.error : "The board couldn't take that just now. Try again in a minute." });
    } catch {
      setState({ kind: "error", message: "No connection. Try again in a moment." });
    }
  };
  return (
    <form className="flex min-h-0 flex-col gap-4" onSubmit={event => { event.preventDefault(); void post(); }}>
      {/* Two lines, so the whole note (80 letters) shows while it's written; Enter still posts. */}
      <textarea
        autoFocus
        aria-label="Your note"
        value={text}
        maxLength={NOTE_MAX}
        rows={2}
        enterKeyHint="send"
        onChange={event => { setText(event.target.value.replace(/[\r\n]+/g, " ")); if (state.kind === "error") setState({ kind: "idle" }); }}
        onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void post(); } }}
        placeholder="Practice moved to 5"
        className="h-[5.5rem] min-w-0 resize-none overflow-hidden rounded-2xl border-2 border-border bg-background px-5 py-3 text-xl leading-7 focus:border-primary focus:outline-none"
      />
      <div className="flex min-h-14 items-center gap-3">
        <span className={`min-w-0 flex-1 text-base ${state.kind === "error" ? "font-semibold text-red-700 dark:text-red-300" : "text-muted-foreground"}`} role={state.kind === "error" ? "alert" : undefined}>
          {state.kind === "error" ? state.message : state.kind === "sending" ? "Checking it…" : `${NOTE_MAX - text.length} letters left · everyone sees it`}
        </span>
        <button type="submit" disabled={!trimmed || state.kind === "sending"} className="flex min-h-14 shrink-0 items-center gap-2 rounded-full bg-primary px-8 text-lg font-semibold text-primary-foreground disabled:opacity-50">
          {state.kind === "sending" ? <Loader2 className="h-5 w-5 animate-spin" /> : <StickyNote className="h-5 w-5" aria-hidden="true" />} Post
        </button>
      </div>
    </form>
  );
}
