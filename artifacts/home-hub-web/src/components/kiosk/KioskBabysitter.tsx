import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronRight, Moon, Phone, ShieldAlert, X } from "lucide-react";
import { KIOSK_TEXT } from "./kioskSizes";

// The wall screen's Babysitter tab: phone numbers (tap to call) and the
// instructions parents wrote. It talks only to /api/kiosk/babysitter, which
// answers with nothing unless a parent has switched the tab on in the app, so
// the tab appears and disappears on its own. Nothing here edits anything.
// Tonight's check-in notes (asked when a parent turns sitter mode on) sit in a
// "Tonight" card above the rest; the server sends them only while it's on.

export interface KioskBabysitterContact { key: string; name: string; label: string; phone: string; tel: string; kind: "emergency" | "poison" | "parent" | "person" }
export interface KioskBabysitter {
  on: boolean;
  until: string | null;
  sections: Array<{ key: string; title: string; text: string }>;
  contacts: KioskBabysitterContact[];
  tonight?: KioskTonight | null;
}
export interface KioskTonight {
  bedtimes: Array<{ name: string; time: string }>;
  screens: string | null;
  food: string | null;
  where: string | null;
  homeAt: string | null;
  notes: string | null;
}

const OFF: KioskBabysitter = { on: false, until: null, sections: [], contacts: [], tonight: null };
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
        } else if (response.status >= 400 && response.status < 500 && !cancelled) {
          // Refused (un-paired, or no longer a home screen): show nothing. A 5xx or no network keeps what it had.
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
        <FitText className="text-xl font-semibold leading-tight" min={0.75}>{contact.name}</FitText>
        {contact.label && <FitText className={`text-base leading-tight ${urgent ? "text-white/85" : "text-muted-foreground"}`} min={0.8}>{contact.label}</FitText>}
      </span>
      {/* The number is the point (the tablet can't call), so it never gives way to the name; only an absurdly long one shrinks. */}
      <span className={`max-w-[62%] shrink-0 break-all text-right font-medium tabular-nums tracking-tight ${phoneSize(contact.phone)} ${urgent ? "" : "text-foreground"}`}>{contact.phone}</span>
    </a>
  );
}

function SectionRow({ section, height, onOpen }: { section: KioskBabysitter["sections"][number]; height: number; onOpen: () => void }) {
  const preview = section.text.split("\n").find(line => line.trim()) ?? "";
  return (
    <button type="button" onClick={onOpen} style={{ height: height - 8 }} className="flex w-full min-w-0 items-center gap-4 rounded-2xl bg-white/55 px-4 text-left active:bg-primary/10 dark:bg-white/5">
      <span className="min-w-0 flex-1">
        <FitText className="text-xl font-semibold leading-tight" min={0.75}>{section.title}</FitText>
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
          <h2 className="min-w-0 flex-1 break-words text-3xl font-semibold leading-tight">{section.title}</h2>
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

/**
 * Whether a tile's text runs past the bottom of its box (it then shows "Tap
 * to read all"), and if so where to stop it: the bottom of the last whole
 * line or row that fits, so the tile never ends on half a line.
 */
function useWholeLines(content: unknown): [React.RefObject<HTMLDivElement | null>, React.RefObject<HTMLDivElement | null>, number | null] {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const linesRef = useRef<HTMLDivElement | null>(null);
  const [clip, setClip] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const lines = linesRef.current;
    if (!box || !lines) return;
    const check = () => {
      const room = box.clientHeight;
      // "Tap to read all" (when showing) takes room the text would get back without it.
      const more = box.parentElement?.querySelector<HTMLElement>("[data-tonight-more]");
      const freed = more ? more.offsetHeight + (parseFloat(getComputedStyle(more).marginTop) || 0) : 0;
      if (lines.scrollHeight <= room + freed + 1) { setClip(null); return; }
      let best = 0;
      lines.querySelectorAll<HTMLElement>("li, p").forEach(element => {
        if (element.tagName === "LI") {
          const bottom = element.offsetTop + element.offsetHeight;
          if (bottom <= room) best = Math.max(best, bottom);
          return;
        }
        const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 24;
        const count = Math.max(1, Math.round(element.offsetHeight / lineHeight));
        for (let line = 1; line <= count; line += 1) {
          const bottom = element.offsetTop + line * lineHeight;
          if (bottom <= room + 0.5) best = Math.max(best, Math.ceil(bottom));
        }
      });
      setClip(best);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(box);
    return () => observer.disconnect();
  }, [content]);
  return [boxRef, linesRef, clip];
}

interface TonightTileData { key: string; title: string; text: string; lead?: string | null; rows?: Array<{ name: string; time: string }> }

/**
 * One fact about tonight in a fixed-size tile: its title, then as much text as
 * fits. When it doesn't all fit, the tile says so and a tap opens the whole
 * thing full screen (never a scroll, and no "…").
 */
function TonightTile({ tile, span, onOpen }: { tile: TonightTileData; span: number; onOpen: () => void }) {
  // Measured again when the words change, not on every render (the clock re-renders the screen each second).
  const [boxRef, linesRef, clip] = useWholeLines(`${tile.lead ?? ""}\n${tile.text}\n${tile.rows?.length ?? 0}`);
  const over = clip !== null;
  // The tile is always the same element, so the measuring refs stay attached
  // when it starts or stops overflowing; a tap target covers it only then.
  return (
    <div data-tonight-tile style={span > 1 ? { gridColumn: `span ${span}` } : undefined} className="relative flex min-h-0 min-w-0 flex-col rounded-2xl bg-white/55 px-4 py-3 text-left dark:bg-white/5">
      <span className={`${KIOSK_TEXT.label} block shrink-0 text-muted-foreground`}>{tile.title}</span>
      <div ref={boxRef} data-tonight-box className="mt-1.5 min-h-0 flex-1 overflow-hidden">
        <div ref={linesRef} data-tonight-lines className="relative overflow-hidden" style={over ? { height: clip } : undefined}>
          {tile.rows ? (
            <ul className="space-y-1">
              {tile.rows.map((row, index) => (
                <li key={`${index}:${row.name}`} className="flex min-w-0 items-baseline gap-3">
                  <FitText className={`${KIOSK_TEXT.body} min-w-0 flex-1`} min={0.75}>{row.name}</FitText>
                  <span className="shrink-0 text-xl font-medium tabular-nums">{row.time}</span>
                </li>
              ))}
            </ul>
          ) : (
            <>
              {tile.lead && <p className="text-2xl font-medium leading-tight tabular-nums">{tile.lead}</p>}
              {tile.text && <p className={`${KIOSK_TEXT.body} whitespace-pre-line break-words leading-snug ${tile.lead ? "mt-1" : ""}`}>{tile.text}</p>}
            </>
          )}
          {over && <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-white/80 to-transparent dark:from-neutral-900/80" />}
        </div>
      </div>
      {over && <span data-tonight-more className={`${KIOSK_TEXT.button} mt-1 flex shrink-0 items-center gap-1 text-primary`}>Tap to read all <ChevronRight className="h-4 w-4" /></span>}
      {over && <button type="button" onClick={onOpen} className="absolute inset-0 rounded-2xl active:bg-primary/10" aria-label={`${tile.title}: read all`} />}
    </div>
  );
}

function tonightTiles(tonight: KioskTonight): TonightTileData[] {
  const tiles: TonightTileData[] = [];
  if (tonight.bedtimes.length) {
    tiles.push({
      key: "bedtimes", title: "Bedtime tonight", rows: tonight.bedtimes,
      text: tonight.bedtimes.map(row => `${row.name}: ${row.time}`).join("\n"),
    });
  }
  if (tonight.homeAt || tonight.where) {
    tiles.push({
      key: "where", title: tonight.where ? "Where we'll be" : "Home by",
      lead: tonight.homeAt ? (tonight.where ? `Home by ${tonight.homeAt}` : tonight.homeAt) : null,
      text: tonight.where ?? "",
    });
  }
  if (tonight.screens) tiles.push({ key: "screens", title: "Screen time", text: tonight.screens });
  if (tonight.food) tiles.push({ key: "food", title: "Snacks & dinner", text: tonight.food });
  if (tonight.notes) tiles.push({ key: "notes", title: "Also tonight", text: tonight.notes });
  return tiles;
}

/** The card's padding and heading (pt-4, the heading's 28 px and mb-2, pb-4). */
const CARD_CHROME = 16 + 28 + 8 + 16;
const TILE_GAP = 8;

/** Enough for a tile's title, three lines and "Tap to read all". */
const ROW_FLOOR = 150;

/**
 * Splits `room` between rows of tiles that need `needs`: every row gets what
 * it needs when that fits; otherwise each first gets up to ROW_FLOOR (so no
 * row is squeezed to its titles) and the rest goes to rows by what they still lack.
 */
function shareRows(needs: number[], room: number): number[] {
  const total = needs.reduce((sum, need) => sum + need, 0);
  if (total <= room || room <= 0) return needs;
  const floor = Math.min(ROW_FLOOR, room / needs.length);
  const floors = needs.map(need => Math.min(need, floor));
  const left = room - floors.reduce((sum, size) => sum + size, 0);
  const lacking = needs.reduce((sum, need, index) => sum + need - floors[index], 0);
  return needs.map((need, index) => floors[index] + (lacking > 0 ? left * (need - floors[index]) / lacking : 0));
}

/**
 * The "Tonight" card: up to five tiles in one row when wide, two or three to a
 * row when narrow (a short last row stretches its longest tile, so no hole). It
 * is at most `maxHeight` tall, and no taller than its tiles' text needs, so a
 * short evening leaves the photo showing instead of empty glass.
 */
function TonightCard({ tonight, until, GLASS, wide, maxHeight, onRead }: {
  tonight: KioskTonight;
  until: string | null;
  GLASS: string;
  wide: boolean;
  maxHeight: number;
  onRead: (tile: TonightTileData) => void;
}) {
  const tiles = tonightTiles(tonight);
  const columns = wide ? tiles.length : Math.min(tiles.length, tiles.length > 4 ? 3 : 2);
  // A short last row has a hole; its longest tile stretches across it.
  const spare = tiles.length % columns;
  const lastRow = tiles.slice(tiles.length - spare);
  const stretch = spare ? tiles.length - spare + lastRow.reduce((best, tile, index) => (
    (tile.lead ?? "").length + tile.text.length > (lastRow[best].lead ?? "").length + lastRow[best].text.length ? index : best
  ), 0) : -1;
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [natural, setNatural] = useState(0);
  // Each row of tiles needs as much as its tallest tile's text; when the card
  // can't give every row that, rows give way in proportion (a long bedtime
  // list keeps more of its room than a row of one-liners).
  const [rowNeeds, setRowNeeds] = useState<number[]>([]);
  const [chrome, setChrome] = useState(CARD_CHROME);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = () => {
      // What each tile would need to show everything: its own height, less
      // the text box and any "Tap to read all", plus the text's full height.
      const heights = [...grid.querySelectorAll<HTMLElement>("[data-tonight-tile]")].map(tile => {
        const box = tile.querySelector<HTMLElement>("[data-tonight-box]");
        const lines = tile.querySelector<HTMLElement>("[data-tonight-lines]");
        const more = tile.querySelector<HTMLElement>("[data-tonight-more]");
        if (!box || !lines) return 0;
        const moreHeight = more ? more.offsetHeight + parseFloat(getComputedStyle(more).marginTop || "0") : 0;
        return tile.offsetHeight - box.offsetHeight - moreHeight + lines.scrollHeight;
      });
      const needs = Array.from({ length: Math.ceil(heights.length / columns) }, (_, row) => (
        Math.ceil(Math.max(0, ...heights.slice(row * columns, row * columns + columns)))
      ));
      const card = grid.parentElement;
      const chrome = card ? card.offsetHeight - grid.offsetHeight : CARD_CHROME;
      setChrome(previous => previous === chrome ? previous : chrome);
      setNatural(Math.ceil(chrome + Math.max(0, needs.length - 1) * TILE_GAP + needs.reduce((sum, need) => sum + need, 0)) + 1);
      setRowNeeds(previous => previous.join() === needs.join() ? previous : needs);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [tonight, columns]);
  const height = natural > 0 ? Math.min(maxHeight, natural) : maxHeight;
  const rowCount = Math.ceil(tiles.length / columns);
  const rowSizes = rowNeeds.length === rowCount ? shareRows(rowNeeds, height - chrome - (rowCount - 1) * TILE_GAP) : null;
  return (
    <section style={{ height }} className={`flex min-h-0 shrink-0 flex-col rounded-[1.75rem] px-4 pb-4 pt-4 ${GLASS}`} aria-label="Tonight">
      <h2 className="mb-2 flex min-h-7 shrink-0 items-center gap-2">
        <Moon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className={`${KIOSK_TEXT.label} text-muted-foreground`}>Tonight</span>
        {until && <span className="ml-auto shrink-0 text-base font-medium text-foreground/80">{until}</span>}
      </h2>
      <div ref={gridRef} className="grid min-h-0 flex-1 gap-2" style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridTemplateRows: rowSizes ? rowSizes.map(size => `minmax(0, ${Math.max(1, size)}fr)`).join(" ") : undefined,
        gridAutoRows: "minmax(0, 1fr)",
      }}>
        {tiles.map((tile, index) => (
          <TonightTile
            key={tile.key}
            tile={tile}
            span={index === stretch ? columns - spare + 1 : 1}
            onOpen={() => onRead(tile)}
          />
        ))}
      </div>
    </section>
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

/**
 * The most the Tonight card may take: at least enough for a few lines in every
 * tile, plus whatever the phone numbers and instructions don't need at full
 * row height (`restNeed`), up to about half the tab. On its own it may take
 * the whole tab (it still stops at what its text needs).
 */
function tonightCardHeight(outer: number, wide: boolean, restNeed: number | null): number {
  if (outer <= 0) return 260;
  if (restNeed === null) return outer;
  const base = Math.max(236, Math.min(wide ? 340 : 400, Math.round(outer * (wide ? 0.4 : 0.34))));
  const spare = outer - 12 - restNeed;
  return Math.max(base, Math.min(spare, Math.round(outer * (wide ? 0.55 : 0.5))));
}

export function BabysitterTab({ babysitter, kit }: { babysitter: KioskBabysitter; kit: KioskBabysitterKit }) {
  const { GLASS, PagedList } = kit;
  const [open, setOpen] = useState<string | null>(null);
  const [tonightOpen, setTonightOpen] = useState<{ key: string; title: string; text: string } | null>(null);
  const tight = useMedia("(max-height: 760px)");
  const wide = useMedia("(min-aspect-ratio: 23/20)");
  const { contacts, sections } = babysitter;
  const tonight = babysitter.tonight ?? null;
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
      <FitText className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground" min={0.85}>{title}</FitText>
      {extra && <span className="ml-auto shrink-0 text-base font-medium text-foreground/80">{extra}</span>}
    </h2>
  );

  // Tonight's card (when there are notes) takes a fixed slice at the top;
  // phone numbers and instructions share what's left, as before.
  const rest = contacts.length > 0 || sections.length > 0;
  const [outerRef, outerHeight] = useBoxHeight();
  const sideBySide = wide && contacts.length > 0 && sections.length > 0;
  const restNeed = !rest ? null
    : sideBySide ? Math.max(cardHeight(contacts.length), cardHeight(sections.length))
    : (contacts.length ? cardHeight(contacts.length) : 0) + (sections.length ? cardHeight(sections.length) : 0) + (contacts.length && sections.length ? 12 : 0);
  const tonightMax = tonightCardHeight(outerHeight, wide, restNeed);
  // "Until…" shows once, at the top.
  const restUntil = tonight ? null : until;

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
    <div ref={outerRef} className="flex h-full min-h-0 flex-col gap-3">
      {tonight && <TonightCard tonight={tonight} until={until} GLASS={GLASS} wide={wide} maxHeight={tonightMax} onRead={tile => setTonightOpen({ key: tile.key, title: tile.title, text: [tile.lead, tile.text].filter(Boolean).join("\n") })} />}
      {rest && (
        <div ref={boxRef} className={`min-h-0 flex-1 gap-3 ${wide && both ? "grid grid-cols-2 grid-rows-1 items-start" : "flex flex-col"}`}>
          {contacts.length > 0 && (
            <section style={contactsStyle} className={`${card} ${wide && both ? "h-full" : both ? "" : "flex-1"}`} aria-label="Phone numbers">
              {heading("Phone numbers", restUntil)}
              <FittedList count={contacts.length} pager={pager} PagedList={PagedList} build={buildContacts} />
            </section>
          )}
          {sections.length > 0 && (
            <section style={sectionsStyle} className={`${card} ${wide && both ? "h-full" : both ? "" : "flex-1"}`} aria-label="Instructions">
              {heading("Instructions", contacts.length === 0 ? restUntil ?? "Tap to read" : "Tap to read")}
              <FittedList count={sections.length} pager={pager} PagedList={PagedList} build={buildSections} />
            </section>
          )}
        </div>
      )}
      {!rest && !tonight && (
        <section className={`self-start rounded-[1.75rem] px-6 py-5 text-lg text-muted-foreground ${GLASS}`}>
          Nothing here yet. A parent can add instructions and phone numbers in HomeHub → People → Babysitter info.
        </section>
      )}
      {reading && <SectionReader section={reading} onClose={() => setOpen(null)} />}
      {tonightOpen && <SectionReader section={tonightOpen} onClose={() => setTonightOpen(null)} />}
    </div>
  );
}
