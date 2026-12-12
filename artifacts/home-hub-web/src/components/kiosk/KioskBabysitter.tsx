import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronRight, Phone, ShieldAlert, X } from "lucide-react";

// The wall screen's Babysitter tab: phone numbers (tap to call) and the
// instructions parents wrote. It talks only to /api/kiosk/babysitter, which
// answers with nothing unless a parent has switched the tab on in the app, so
// the tab appears and disappears on its own. Nothing here edits anything.

export interface KioskBabysitterContact { key: string; name: string; label: string; phone: string; tel: string; kind: "emergency" | "poison" | "person" }
export interface KioskBabysitter {
  on: boolean;
  until: string | null;
  sections: Array<{ key: string; title: string; text: string }>;
  contacts: KioskBabysitterContact[];
}

const OFF: KioskBabysitter = { on: false, until: null, sections: [], contacts: [] };
const ACTIVE_POLL_MS = 30_000;
const IDLE_POLL_MS = 60_000;
/** Until the first answer (the screen may still be pairing), try again soon. */
const RETRY_MS = 15_000;

/** Whether the Babysitter tab shows, and what's in it. Turns itself off when "until" passes, even offline. */
export function useKioskBabysitter(active: boolean): KioskBabysitter {
  const [data, setData] = useState<KioskBabysitter>(OFF);
  const [, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const load = async () => {
      let ok = false;
      try {
        const response = await fetch("/api/kiosk/babysitter", { cache: "no-store" });
        if (response.ok) {
          const body = await response.json() as KioskBabysitter;
          if (!cancelled && typeof body.on === "boolean") { setData(body.on ? body : OFF); ok = true; }
        } else if (response.status === 401 && !cancelled) {
          setData(OFF);
        }
      } catch {
        // Keep what we had; the "until" check below still turns it off on time.
      }
      if (!cancelled) timer = window.setTimeout(() => void load(), !ok ? RETRY_MS : active ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    };
    void load();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [active]);
  // Re-check "until" every 30 s so the tab goes away on time without the server.
  useEffect(() => {
    if (!data.until) return;
    const timer = window.setInterval(() => setTick(tick => tick + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [data.until]);
  if (data.on && data.until && Date.parse(data.until) <= Date.now()) return OFF;
  return data;
}

interface PagedRow { key: string; height: number; node: React.ReactNode; heading?: boolean }
export interface KioskBabysitterKit {
  GLASS: string;
  PagedList: (props: { rows: PagedRow[]; resetKey?: string; pager?: "below" | "compact" | "side" }) => React.ReactNode;
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

function untilLabel(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return `Until ${time}`;
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `Until ${time} tomorrow`;
  return `Until ${date.toLocaleDateString([], { weekday: "long" })} ${time}`;
}

function phoneSize(phone: string): string {
  if (phone.length > 22) return "text-base";
  if (phone.length > 16) return "text-lg";
  return "text-xl";
}

function ContactRow({ contact, height }: { contact: KioskBabysitterContact; height: number }) {
  const urgent = contact.kind === "emergency";
  return (
    <a
      href={`tel:${contact.tel}`}
      style={{ height: height - 8 }}
      className={`flex w-full min-w-0 items-center gap-4 rounded-2xl px-4 active:scale-[0.99] ${urgent ? "bg-red-600 text-white" : "bg-white/55 active:bg-primary/10 dark:bg-white/5"}`}
      aria-label={`Call ${contact.name}${contact.label ? `, ${contact.label}` : ""}: ${contact.phone}`}
    >
      <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${urgent ? "bg-white/20" : contact.kind === "poison" ? "bg-amber-500/15 text-amber-700 dark:text-amber-400" : "bg-primary/12 text-primary"}`}>
        {urgent ? <ShieldAlert className="h-6 w-6" /> : <Phone className="h-5 w-5" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xl font-semibold leading-tight">{contact.name}</span>
        {contact.label && <span className={`block truncate text-base leading-tight ${urgent ? "text-white/85" : "text-muted-foreground"}`}>{contact.label}</span>}
      </span>
      {/* The number is the point (the tablet can't call), so it never gives way to the name; only an absurdly long one shrinks. */}
      <span className={`max-w-[62%] shrink-0 truncate text-right font-medium tabular-nums tracking-tight ${phoneSize(contact.phone)} ${urgent ? "" : "text-foreground"}`}>{contact.phone}</span>
    </a>
  );
}

function SectionRow({ section, height, onOpen }: { section: KioskBabysitter["sections"][number]; height: number; onOpen: () => void }) {
  const preview = section.text.split("\n").find(line => line.trim()) ?? "";
  return (
    <button type="button" onClick={onOpen} style={{ height: height - 8 }} className="flex w-full min-w-0 items-center gap-4 rounded-2xl bg-white/55 px-4 text-left active:bg-primary/10 dark:bg-white/5">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xl font-semibold leading-tight">{section.title}</span>
        <span className="block truncate text-base leading-tight text-muted-foreground">{preview}</span>
      </span>
      <ChevronRight className="h-6 w-6 shrink-0 text-primary" />
    </button>
  );
}

/** One section, full screen, in the biggest type that fits without scrolling. */
function SectionReader({ section, onClose }: { section: KioskBabysitter["sections"][number]; onClose: () => void }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState(40);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const fit = () => {
      let next = 44;
      box.style.fontSize = `${next}px`;
      while (next > 16 && box.scrollHeight > box.clientHeight) {
        next -= 2;
        box.style.fontSize = `${next}px`;
      }
      setSize(next);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [section.text]);
  return (
    <div className="fixed inset-0 z-40 flex items-stretch justify-center bg-black/55 p-4 backdrop-blur-md" role="dialog" aria-modal="true" aria-label={section.title} onClick={onClose}>
      {/* Solid, not glass: long text is read here, and the tab's red and orange rows showed through. */}
      <div className="flex w-full max-w-6xl flex-col rounded-[2rem] border border-white/40 bg-white p-6 text-foreground shadow-2xl dark:border-white/10 dark:bg-neutral-900" onClick={event => event.stopPropagation()}>
        <div className="mb-4 flex shrink-0 items-center gap-3">
          <BookOpen className="h-7 w-7 shrink-0 text-primary" />
          <h2 className="line-clamp-2 min-w-0 flex-1 break-words text-3xl font-semibold leading-tight">{section.title}</h2>
          <button type="button" onClick={onClose} className="flex h-14 items-center gap-2 rounded-2xl bg-primary px-6 text-xl font-semibold text-primary-foreground active:opacity-90">
            <X className="h-6 w-6" /> Close
          </button>
        </div>
        <div ref={boxRef} style={{ fontSize: size }} className="min-h-0 flex-1 overflow-hidden whitespace-pre-line break-words font-normal leading-snug">
          {section.text}
        </div>
      </div>
    </div>
  );
}

/** Rows are 64–84 px (a two-line row is 53 px plus its 8 px gap), stretched to fill the card. */
const ROW_MIN = 64;
const ROW_MAX = 84;
/** The kit's PagedList pager heights ("below" and "compact"), which it takes off a page that needs Back/Next. */
const PAGER = { below: 72, compact: 60 } as const;

/** The height of the box a list lives in, kept current (reminder alerts and timers come and go above it). */
function useBoxHeight(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, height];
}

/**
 * One fixed row height for a list, picked so a page is as many whole rows as
 * fit at ROW_MIN, then stretched (up to ROW_MAX) to fill what's left, so a
 * page never ends in a gap the size of most of a row.
 */
function fitRowHeight(count: number, height: number, pager: number): number {
  if (height <= 0 || count === 0) return ROW_MAX;
  const room = height - 1;
  if (count * ROW_MAX <= room) return ROW_MAX;
  if (count * ROW_MIN <= room) return Math.floor(room / count);
  const budget = room - pager;
  const perPage = Math.max(1, Math.floor(budget / ROW_MIN));
  return Math.max(ROW_MIN, Math.min(ROW_MAX, Math.floor(budget / perPage)));
}

/** A card's height with every row at ROW_MAX: padding, heading, rows, border. */
function cardHeight(rows: number): number {
  return 16 + 12 + 36 + rows * ROW_MAX + 4;
}

/** The smallest card that still shows `rows` rows at ROW_MIN (above a pager, if it has one). */
function pagedCardHeight(rows: number, pager: "below" | "compact" | null): number {
  return 16 + 12 + 36 + rows * ROW_MIN + (pager ? PAGER[pager] : 0) + 6;
}

function FittedList({ count, pager, PagedList, build }: {
  count: number;
  pager: "below" | "compact";
  PagedList: KioskBabysitterKit["PagedList"];
  build: (rowHeight: number) => PagedRow[];
}) {
  const [ref, height] = useBoxHeight();
  const rowHeight = fitRowHeight(count, height, PAGER[pager]);
  const rows = useMemo(() => build(rowHeight), [build, rowHeight]);
  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      <PagedList rows={rows} resetKey={`${count}:${rowHeight}`} pager={pager} />
    </div>
  );
}

export function BabysitterTab({ babysitter, kit }: { babysitter: KioskBabysitter; kit: KioskBabysitterKit }) {
  const { GLASS, PagedList } = kit;
  const [open, setOpen] = useState<string | null>(null);
  const tight = useMedia("(max-height: 760px)");
  const wide = useMedia("(min-aspect-ratio: 23/20)");
  const { contacts, sections } = babysitter;
  const buildContacts = useCallback((rowHeight: number): PagedRow[] => contacts.map(contact => ({
    key: contact.key, height: rowHeight, node: <ContactRow contact={contact} height={rowHeight} />,
  })), [contacts]);
  const buildSections = useCallback((rowHeight: number): PagedRow[] => sections.map(section => ({
    key: section.key, height: rowHeight, node: <SectionRow section={section} height={rowHeight} onOpen={() => setOpen(section.key)} />,
  })), [sections]);
  const reading = sections.find(section => section.key === open) ?? null;
  const until = untilLabel(babysitter.until);
  const pager = tight ? "compact" : "below";

  const heading = (title: string, extra?: string | null) => (
    <h2 className="mb-2 flex min-h-7 shrink-0 items-center gap-3">
      <span className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{title}</span>
      {extra && <span className="ml-auto shrink-0 text-base font-medium text-foreground/80">{extra}</span>}
    </h2>
  );

  // A card never grows past what its rows need at full height, so a short
  // list leaves the photo showing instead of a tall empty pane.
  // Wide: side by side. Portrait: phone numbers on top, instructions under
  // them, and the numbers come first: instructions keep two rows and a pager
  // (one on a short screen), the numbers get the rest, and whatever the
  // numbers don't need goes back to the instructions.
  const both = contacts.length > 0 && sections.length > 0;
  const [boxRef, boxHeight] = useBoxHeight();
  const contactsStyle: React.CSSProperties = { maxHeight: cardHeight(contacts.length) };
  const sectionsStyle: React.CSSProperties = { maxHeight: cardHeight(sections.length) };
  if (both && !wide && boxHeight > 0) {
    const room = boxHeight - 12;
    const floorRows = Math.min(sections.length, room >= 640 ? 2 : 1);
    const sectionsFloor = Math.min(cardHeight(sections.length), pagedCardHeight(floorRows, sections.length > floorRows ? pager : null));
    const contactsHeight = Math.max(0, Math.min(cardHeight(contacts.length), room - sectionsFloor));
    const sectionsHeight = Math.min(cardHeight(sections.length), room - contactsHeight);
    Object.assign(contactsStyle, { height: contactsHeight, flex: "none" });
    Object.assign(sectionsStyle, { height: sectionsHeight, flex: "none" });
  }
  const card = `flex min-h-0 flex-col rounded-[1.75rem] px-4 pb-3 pt-4 ${GLASS}`;
  return (
    <div ref={boxRef} className={`h-full min-h-0 gap-3 ${wide && both ? "grid grid-cols-2 grid-rows-1 items-start" : "flex flex-col"}`}>
      {contacts.length > 0 && (
        <section style={contactsStyle} className={`${card} ${wide && both ? "h-full" : both ? "" : "flex-1"}`} aria-label="Phone numbers">
          {heading("Phone numbers", until)}
          <FittedList count={contacts.length} pager={pager} PagedList={PagedList} build={buildContacts} />
        </section>
      )}
      {sections.length > 0 && (
        <section style={sectionsStyle} className={`${card} ${wide && both ? "h-full" : both ? "" : "flex-1"}`} aria-label="Instructions">
          {heading("Instructions", contacts.length === 0 ? until : "Tap to read")}
          <FittedList count={sections.length} pager={pager} PagedList={PagedList} build={buildSections} />
        </section>
      )}
      {contacts.length === 0 && sections.length === 0 && (
        <section className={`self-start rounded-[1.75rem] px-6 py-5 text-lg text-muted-foreground ${GLASS}`}>
          Nothing here yet. A parent can add instructions and phone numbers in HomeHub → People → Babysitter info.
        </section>
      )}
      {reading && <SectionReader section={reading} onClose={() => setOpen(null)} />}
    </div>
  );
}
