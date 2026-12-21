import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, Mic, Palette, Pencil, Printer, Square, X } from "lucide-react";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { startKioskDrawing } from "@/lib/kioskDrawing";
import { useSpeakToText } from "./KidRequests";
import { KIOSK_TEXT } from "./kioskSizes";

// Kids → Coloring (owner-approved 2026-12-13): a kid types or says what to
// draw, the server draws a black-and-white coloring page (POST
// /api/kiosk/coloring: off unless a parent turned it on, words and picture
// both moderated, a daily limit), and the page opens full size with Print,
// Make another and Close. Pages from the last day (the newest few) stay as
// thumbnails for printing again. Nothing scrolls: the thumbnails share
// whatever height is left.
//
// Print: inside the wall screen app (artifacts/wall-screen-android) the page
// asks the app's bridge to print that page by its id; the app fetches it
// from HomeHub itself and hands it to Android's printing. In a plain browser,
// it prints just the picture.

declare global {
  interface Window {
    /** The wall screen app's print bridge (ColoringPrinter.java); absent in a browser. */
    HomeHubWallPrint?: { printColoringPage(id: string): boolean };
  }
}

const SUBJECT_MAX = 60;
const IDEAS = ["a dragon playing hockey", "a cat in a rocket ship", "a castle with a rainbow"];
/** A voice ask waits this long for the Coloring section to open. */
const VOICE_ASK_MS = 2 * 60_000;

const pageUrl = (id: string) => `/api/kiosk/coloring/${id}.png`;

// "Homie, make a coloring page of …": the voice reply hands the subject here,
// and the section (open now, or opening once the Talk sheet closes) draws it.
let voiceAsk: { subject: string; at: number } | null = null;
const voiceListeners = new Set<() => void>();

/** From a voice answer's actions: asks the Coloring section to draw what was said. */
export function coloringFromVoice(actions: readonly { type: string; done?: unknown; subject?: unknown }[]): void {
  const action = actions.find(item => item.type === "coloring.make" && item.done === true && typeof item.subject === "string");
  if (!action) return;
  voiceAsk = { subject: (action.subject as string).slice(0, SUBJECT_MAX), at: Date.now() };
  voiceListeners.forEach(listener => listener());
}

function takeVoiceAsk(): string | null {
  const ask = voiceAsk;
  voiceAsk = null;
  return ask && Date.now() - ask.at < VOICE_ASK_MS ? ask.subject : null;
}

type PrintOutcome = "app" | "browser" | "failed";

/** Prints one page: through the wall screen app when it's there, otherwise just the picture in this browser. */
function printColoringPage(id: string): PrintOutcome {
  const bridge = window.HomeHubWallPrint;
  if (bridge && typeof bridge.printColoringPage === "function") {
    try {
      return bridge.printColoringPage(id) ? "app" : "failed";
    } catch {
      return "failed";
    }
  }
  // A hidden frame holding only the picture, so nothing else on the screen prints.
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none";
  frame.srcdoc = `<!doctype html><html><head><title>Coloring page</title><style>@page{margin:10mm}html,body{margin:0;height:100%;background:#fff}img{display:block;width:100%;height:100%;object-fit:contain}</style></head><body><img alt="" src="${window.location.origin}${pageUrl(id)}"></body></html>`;
  const remove = () => window.setTimeout(() => frame.remove(), 1000);
  frame.onload = () => {
    const view = frame.contentWindow;
    if (!view) { frame.remove(); return; }
    view.addEventListener("afterprint", remove, { once: true });
    view.focus();
    view.print();
    // Some browsers never fire afterprint.
    window.setTimeout(() => frame.remove(), 120_000);
  };
  document.body.appendChild(frame);
  return "browser";
}

export function ColoringSection({ glass, compact, wide }: { glass: string; compact: boolean; wide: boolean }) {
  const [text, setText] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef(true);
  const busy = useRef(false);
  /** Lets the page reload for a new version again (lib/kioskDrawing.ts): the drawing is over, or nobody is on this section any more. */
  const drawingOver = useRef<() => void>(() => {});
  const speak = useSpeakToText(words => { setText(words); setProblem(null); });

  const loadPages = useCallback(() => {
    fetch("/api/kiosk/coloring", { cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<{ pages?: unknown }> : null)
      .then(body => {
        if (!shown.current || !body || !Array.isArray(body.pages)) return;
        setPages(body.pages.filter((id): id is string => typeof id === "string" && /^[0-9a-f]{32}$/.test(id)));
      })
      .catch(() => undefined);
  }, []);

  const draw = useCallback(async (subject: string) => {
    const words = subject.trim();
    if (!words || busy.current) return;
    busy.current = true;
    const over = startKioskDrawing();
    drawingOver.current = over;
    setDrawing(true);
    setProblem(null);
    try {
      const response = await fetch("/api/kiosk/coloring", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: words, timezone: getResolvedTimeZone() }),
      });
      const body = await response.json().catch(() => null) as { id?: string; error?: string } | null;
      if (!shown.current) return;
      if (!response.ok || !body?.id || !/^[0-9a-f]{32}$/.test(body.id)) {
        setProblem(body?.error ?? "The drawing didn't work. Try again in a little while.");
        return;
      }
      const id = body.id;
      setPages(current => [id, ...current.filter(page => page !== id)].slice(0, 6));
      setOpen(id);
    } catch {
      if (shown.current) setProblem("No connection. Try again in a moment.");
    } finally {
      busy.current = false;
      over();
      if (shown.current) setDrawing(false);
    }
  }, []);

  useEffect(() => {
    shown.current = true;
    loadPages();
    // A voice ask made just now (or while this section was opening).
    const startVoiceAsk = () => {
      const subject = takeVoiceAsk();
      if (!subject) return;
      setText(subject);
      void draw(subject);
    };
    startVoiceAsk();
    voiceListeners.add(startVoiceAsk);
    return () => { shown.current = false; drawingOver.current(); voiceListeners.delete(startVoiceAsk); };
  }, [draw, loadPages]);

  const trimmed = text.trim();
  const status = problem
    ? <p role="alert" className={`flex min-w-0 items-center gap-2 text-destructive ${KIOSK_TEXT.body}`}><AlertCircle className="h-6 w-6 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{problem}</span></p>
    : speak.state === "recording"
      ? <FitText className={`text-muted-foreground ${KIOSK_TEXT.body}`} min={0.75}>Listening… tap the square when you're done.</FitText>
      : speak.error
        ? <p role="alert" className={`break-words text-destructive ${KIOSK_TEXT.body}`}>{speak.error}</p>
        : <FitText className={`text-muted-foreground ${KIOSK_TEXT.body}`} min={0.75}>Say or type what to draw. It comes out black and white, ready to color.</FitText>;

  return (
    <>
      <section className={`flex h-full min-h-0 flex-col rounded-[1.75rem] ${compact ? "gap-2 p-4" : "gap-3 p-6"} ${glass}`} aria-label="Coloring pages">
        <form className="flex shrink-0 items-center gap-3" onSubmit={event => { event.preventDefault(); void draw(trimmed); }}>
          <Palette className="h-8 w-8 shrink-0 text-fuchsia-600 dark:text-fuchsia-300" aria-hidden="true" />
          <input
            ref={input}
            aria-label="What to draw"
            value={text}
            maxLength={SUBJECT_MAX}
            enterKeyHint="go"
            disabled={drawing}
            onChange={event => { setText(event.target.value); setProblem(null); }}
            placeholder="A dragon playing hockey"
            className={`min-w-0 flex-1 rounded-2xl border-2 border-border bg-background px-5 text-xl focus:border-primary focus:outline-none disabled:opacity-60 ${compact ? "h-14" : "h-16"}`}
          />
          <button
            type="button"
            onClick={() => (speak.state === "recording" ? speak.stop() : void speak.start())}
            disabled={drawing || speak.state === "working"}
            aria-label={speak.state === "recording" ? "Stop" : "Say it"}
            className={`flex shrink-0 items-center justify-center rounded-full disabled:opacity-60 ${compact ? "h-14 w-14" : "h-16 w-16"} ${speak.state === "recording" ? "animate-pulse bg-red-500 text-white" : "bg-muted text-foreground active:bg-muted-foreground/20"}`}
          >
            {speak.state === "working" ? <Loader2 className="h-6 w-6 animate-spin" /> : speak.state === "recording" ? <Square className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
          </button>
          <button
            type="submit"
            disabled={!trimmed || drawing || speak.state !== "idle"}
            className={`flex shrink-0 items-center justify-center gap-2 rounded-full bg-primary px-7 text-xl font-semibold text-primary-foreground disabled:opacity-50 ${compact ? "h-14" : "h-16"}`}
          >
            <Pencil className="h-6 w-6" aria-hidden="true" /> Draw it
          </button>
        </form>
        <div className="flex h-8 shrink-0 items-center">{status}</div>

        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {drawing ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-3xl border-2 border-dashed border-border text-center" role="status">
              <Loader2 className="h-14 w-14 animate-spin text-primary" aria-hidden="true" />
              <p className="text-2xl font-semibold">Drawing your page…</p>
              <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>This takes about half a minute.</p>
            </div>
          ) : pages.length > 0 ? (
            <>
              <h2 className={`flex h-6 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.label}`}>Today's pages · tap one to print it again</h2>
              <div className="grid min-h-0 flex-1 gap-3" style={{ gridTemplateColumns: `repeat(${wide ? 6 : 3},minmax(0,1fr))`, gridTemplateRows: `repeat(${wide ? 1 : 2},minmax(0,1fr))` }}>
                {pages.slice(0, 6).map((id, index) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setOpen(id)}
                    aria-label={`Coloring page ${index + 1}`}
                    className="flex min-h-0 min-w-0 items-center justify-center overflow-hidden rounded-2xl border-2 border-border bg-white p-1 active:border-primary"
                  >
                    <img src={pageUrl(id)} alt="" className="max-h-full max-w-full object-contain" />
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-3xl border-2 border-dashed border-border px-4 text-center">
              <p className={`text-muted-foreground ${KIOSK_TEXT.label}`}>Ideas</p>
              <div className="flex max-w-full flex-wrap justify-center gap-3">
                {IDEAS.map(idea => (
                  <button key={idea} type="button" onClick={() => { setText(idea); setProblem(null); }}
                    className="min-h-12 max-w-full break-words rounded-full border-2 border-border bg-background px-5 text-lg active:border-primary">
                    {idea}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
      {open && (
        <ColoringPageView
          id={open}
          wide={wide}
          compact={compact}
          onClose={() => setOpen(null)}
          onAnother={() => { setOpen(null); setProblem(null); window.setTimeout(() => input.current?.focus(), 0); }}
        />
      )}
    </>
  );
}

/** One page, full size, with Print, Make another and Close. */
function ColoringPageView({ id, wide, compact, onClose, onAnother }: {
  id: string; wide: boolean; compact: boolean; onClose: () => void; onAnother: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const [printing, setPrinting] = useState<PrintOutcome | null>(null);
  useEffect(() => {
    if (!printing) return;
    const timer = window.setTimeout(() => setPrinting(null), 6000);
    return () => window.clearTimeout(timer);
  }, [printing]);

  const print = () => {
    if (!loaded) return;
    setPrinting(printColoringPage(id));
  };
  const button = `flex min-h-16 items-center justify-center gap-3 rounded-full px-6 text-xl font-semibold ${wide ? "w-full" : "min-w-0 flex-1"}`;
  const note = printing === "app"
    ? "Opening the printer…"
    : printing === "failed"
      ? "Couldn't start printing. Try again."
      : printing === "browser" ? "Pick a printer in the box." : "";

  return (
    <div className="fixed inset-0 z-40 flex items-stretch justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Coloring page"
        onClick={event => event.stopPropagation()}
        className={`flex min-h-0 w-full max-w-6xl gap-4 rounded-[2.25rem] bg-card shadow-2xl ${wide ? "flex-row" : "flex-col"} ${compact ? "p-4" : "p-6"}`}
      >
        <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden rounded-2xl bg-white">
          {!loaded && !broken && <Loader2 className="absolute h-12 w-12 animate-spin text-neutral-400" aria-hidden="true" />}
          {broken
            ? <p className="px-6 text-center text-xl text-neutral-600">That page is gone. Make a new one.</p>
            : <img
                src={pageUrl(id)}
                alt="Your coloring page"
                onLoad={() => setLoaded(true)}
                onError={() => setBroken(true)}
                className={`max-h-full max-w-full object-contain ${loaded ? "" : "invisible"}`}
              />}
        </div>
        <div className={`flex shrink-0 gap-3 ${wide ? "w-64 flex-col justify-center" : "flex-row flex-wrap"}`}>
          <button type="button" onClick={print} disabled={!loaded} className={`${button} bg-primary text-primary-foreground disabled:opacity-50`}>
            <Printer className="h-7 w-7" aria-hidden="true" /> Print
          </button>
          <button type="button" onClick={onAnother} className={`${button} bg-muted text-foreground active:bg-muted-foreground/20`}>
            <Pencil className="h-6 w-6" aria-hidden="true" /> Make another
          </button>
          <button type="button" onClick={onClose} className={`${button} bg-muted text-foreground active:bg-muted-foreground/20`}>
            <X className="h-6 w-6" aria-hidden="true" /> Close
          </button>
          <p role="status" className={`min-h-14 text-center text-muted-foreground ${KIOSK_TEXT.body} ${wide ? "" : "w-full"}`}>{note}</p>
        </div>
      </div>
    </div>
  );
}
