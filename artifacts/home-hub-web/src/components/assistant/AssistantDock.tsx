import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, Sparkles, X } from "lucide-react";
import { HouseholdChat } from "@/components/assistant/HouseholdChat";

/**
 * The HomeHub Assistant on a computer or tablet: a button in the bottom
 * corner of every signed-in page that opens the conversation in a panel
 * above it. Shell mounts this once, beside the page and above the music
 * bar, so it never covers the player, and the conversation (attachments and
 * a reply still coming included) lives on when the panel closes or the page
 * changes: closing only hides it. Expand fills the page area. Escape closes.
 * Phones use the Ask tab instead (pages/Assistant.tsx); Shell doesn't mount
 * this there, nor on /assistant itself.
 */
export function AssistantDock({ hidden = false }: {
  /** On a page that shows the assistant itself: keep the conversation, show nothing. */
  hidden?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const shown = open && !hidden;

  const close = () => {
    setOpen(false);
    // Back to the button, unless the focus is already somewhere else on the page
    // (it falls to <body> when the box is disabled while a reply is coming).
    const active = document.activeElement;
    if (!active || active === document.body || panelRef.current?.contains(active)) {
      window.setTimeout(() => buttonRef.current?.focus(), 0);
    }
  };

  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown]);

  const headerButton = "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

  return (
    <>
      {/* Kept mounted while closed (just not shown), so nothing in it is lost. */}
      <div
        ref={panelRef}
        id="assistant-panel"
        role="dialog"
        aria-label="HomeHub Assistant"
        aria-hidden={!shown}
        inert={!shown}
        className={`absolute z-30 flex flex-col drop-shadow-2xl ${shown ? "" : "hidden"} ${
          expanded
            ? "inset-3 lg:inset-4"
            : "bottom-3 right-3 h-[min(40rem,calc(100%-1.5rem))] w-[min(26rem,calc(100%-1.5rem))] lg:bottom-4 lg:right-4 xl:h-[min(48rem,calc(100%-2rem))] xl:w-[28rem]"
        }`}
      >
        <HouseholdChat
          defaultExpanded
          page
          focusInput={shown}
          headerActions={(
            <>
              <button type="button" onClick={() => setExpanded(value => !value)} className={headerButton} aria-label={expanded ? "Make the assistant smaller" : "Expand the assistant"} title={expanded ? "Smaller" : "Expand"}>
                {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
              <button type="button" onClick={close} className={headerButton} aria-label="Close the assistant" title="Close (Esc)">
                <X className="h-5 w-5" />
              </button>
            </>
          )}
        />
      </div>
      {!shown && !hidden && (
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={false}
          aria-controls="assistant-panel"
          className="absolute bottom-3 right-3 z-30 flex h-14 items-center gap-2 rounded-full bg-primary pl-4 pr-5 font-bold text-primary-foreground shadow-lg transition-transform hover:-translate-y-0.5 hover:shadow-xl focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/40 lg:bottom-4 lg:right-4"
        >
          <Sparkles className="h-5 w-5" aria-hidden="true" />
          Ask HomeHub
        </button>
      )}
    </>
  );
}
