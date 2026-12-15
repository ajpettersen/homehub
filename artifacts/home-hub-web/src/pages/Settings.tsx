import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AlertTriangle, ArrowLeft, ChevronRight, ExternalLink, Search, X } from "lucide-react";
import { useConnectionProblems } from "@/components/connections/ConnectionsBanner";
import { SectionPageContext } from "@/components/settings/SettingsShared";
import { SettingsSuggestions } from "@/components/settings/SettingsSuggestions";
import { useSettingsContext } from "@/components/settings/useSettingsContext";
import {
  SETTINGS_GROUPS, SETTINGS_SECTIONS, asSeenInSettings, searchSettings, sectionForLegacyId, settingsPath,
  type SettingsContext, type SettingsGroup, type SettingsSection,
} from "@/components/settings/settingsRegistry";
import type { SettingsMatch } from "@/lib/settingsSearch";

// The Settings page draws itself from components/settings/settingsRegistry.tsx:
// add a section there, not here.
//
// Wide screens (1024 px and up): a menu of groups on the left (the open group lists
// its sections), the group's sections on the right. The page fills the Shell's page
// area (see settingsColumns there) and each column scrolls on its own; a sticky menu
// sized to the window got cut off under the music bar until the right side reached
// its end. Narrower: a
// list of groups, then one group's page with a back button. Addresses are
// /settings/<group>#<section>; older /settings?section=<id> links still work, and so
// does an address whose section has since moved to another group.
//
// Search (lib/settingsSearch.ts) finds sections and single settings inside them;
// picking one opens its group, scrolls to it and highlights it for a moment.
// "Not set up yet" (SettingsSuggestions) sits on top of the plain /settings page.

const WIDE = "(min-width: 1024px)";

function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

/** The part after # (a section id), kept in step with the address bar. */
function useHash(location: string): [string, (hash: string) => void] {
  const read = () => decodeURIComponent(window.location.hash.replace(/^#/, ""));
  const [hash, setHash] = useState(read);
  useEffect(() => { setHash(read()); }, [location]);
  useEffect(() => {
    const update = () => setHash(read());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return [hash, setHash];
}

export default function Settings() {
  const [location, navigate] = useLocation();
  const search = useSearch();
  const wide = useWide();
  const [hash, setHash] = useHash(location);
  const [query, setQuery] = useState("");
  /** The setting to highlight once its group is showing (bumped on every pick, so the same one flashes again). */
  const [flash, setFlash] = useState<Flash | null>(null);

  const ctx = useSettingsContext();
  const { me } = ctx;
  // A section that lives on a tab (People, Calendar…) is a "Manage this in …" link here.
  const visible = SETTINGS_SECTIONS.filter(section => !section.show || section.show(ctx)).map(section => asSeenInSettings(section, ctx));
  /** Sections listed in the menus; search-only ones are found by search and suggestions alone. */
  const listed = visible.filter(section => !section.searchOnly);
  const groups = SETTINGS_GROUPS.filter(group => listed.some(section => section.group === group.id));

  // Linked services that need a parent: marked in the menu and above their section.
  const connectionProblems = useConnectionProblems();
  const problemsFor = (section: SettingsSection) => connectionProblems.filter(problem => section.problems?.includes(problem.id));
  const groupHasProblem = (group: SettingsGroup) => visible.some(section => section.group === group.id && problemsFor(section).length > 0);

  // Older links: /settings?section=<id> (and Spotify/Sonos/Honeywell sign-ins coming back with
  // ?spotify=… / ?sonos=… / ?honeywell=…) go to the section's new address, keeping those.
  useEffect(() => {
    const params = new URLSearchParams(search);
    const requested = params.get("section");
    const backFromMusic = params.has("spotify") || params.has("sonos");
    const legacyId = backFromMusic && (!requested || requested === "wall-screen") ? "music"
      : !requested && params.has("honeywell") ? "thermostats" : requested;
    if (!legacyId || location.startsWith("/settings/") || !ctx.me) return;
    params.delete("section");
    const rest = params.toString();
    const found = sectionForLegacyId(legacyId);
    const target = found && asSeenInSettings(found, ctx);
    if (target?.href) navigate(target.href, { replace: true });
    else navigate(target ? settingsPath(target.id, rest) : `/settings${rest ? `?${rest}` : ""}`, { replace: true });
  }, [search, location, navigate, ctx.me]);

  const pathGroup = location.match(/^\/settings\/([^/?#]+)/)?.[1] ?? null;
  const known = groups.find(group => group.id === pathGroup) ?? null;

  // A section that moved to another group: /settings/<old group>#<id> goes to its new group.
  useEffect(() => {
    if (!pathGroup || !hash) return;
    const section = visible.find(item => item.id === hash);
    if (section?.href) navigate(section.href, { replace: true });
    else if (section && section.group !== pathGroup) navigate(settingsPath(section.id, search), { replace: true });
  }, [pathGroup, hash, visible.map(item => item.id).join(","), search, navigate]);
  // Wide screens always show a group (the first, at plain /settings); narrow ones show the list.
  const open = known ?? (wide ? groups[0] ?? null : null);

  const goTo = (section: SettingsSection, find?: string) => {
    setQuery("");
    if (section.href) { navigate(section.href); return; }
    navigate(settingsPath(section.id));
    setHash(section.id);
    setFlash(current => ({ section: section.id, find, n: (current?.n ?? 0) + 1 }));
  };
  const goToGroup = (group: SettingsGroup) => { setQuery(""); navigate(`/settings/${group.id}`); setHash(""); };

  const results = query.trim() ? searchSettings(query, visible) : null;

  if (!me) return <div className="mx-auto max-w-6xl p-2 text-muted-foreground" role="status">Loading settings…</div>;

  const searchBox = <SettingsSearch value={query} onChange={setQuery} />;
  const resultsList = results && <SearchResults results={results} query={query} onPick={goTo} />;
  const suggestions = <SettingsSuggestions clerkId={me.clerkId} visible={visible} onOpen={goTo} />;

  if (wide) {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 gap-6 animate-in fade-in duration-300 xl:gap-10">
        <aside className="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto overscroll-contain pb-4 [scrollbar-width:thin] xl:w-64">
          <h1 className="px-1 font-serif text-3xl font-bold tracking-tight text-foreground">Settings</h1>
          {searchBox}
          <nav aria-label="Settings groups">
            <ul className="space-y-0.5">
              {groups.map(group => {
                const isOpen = !results && open?.id === group.id;
                const Icon = group.icon;
                return (
                  <li key={group.id}>
                    <Link
                      href={`/settings/${group.id}`}
                      onClick={event => { event.preventDefault(); goToGroup(group); }}
                      aria-current={isOpen ? "page" : undefined}
                      className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold transition-colors ${isOpen ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{group.title}</span>
                      {groupHasProblem(group) && <ProblemDot />}
                    </Link>
                    {isOpen && (
                      <ul className="mb-2 ml-5 mt-0.5 space-y-0.5 border-l border-border pl-2" aria-label={`${group.title} sections`}>
                        {listed.filter(section => section.group === group.id).map(section => (
                          <li key={section.id}>
                            <a
                              href={section.href ?? settingsPath(section.id)}
                              onClick={event => { event.preventDefault(); goTo(section); }}
                              aria-current={hash === section.id ? "location" : undefined}
                              className={`flex min-h-9 items-center gap-2 rounded-lg px-2 text-sm transition-colors ${hash === section.id ? "font-semibold text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
                            >
                              <span className="min-w-0 flex-1 truncate">{section.title}</span>
                              {section.href && <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-label="opens another page" />}
                              {problemsFor(section).length > 0 && <ProblemDot />}
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
        </aside>
        <div className="-mx-2 min-w-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-16 [scrollbar-width:thin]">
          {resultsList ?? (
            <div className="space-y-6">
              {!pathGroup && suggestions}
              {open && <GroupPage group={open} sections={listed} ctx={ctx} hash={hash} flash={flash} problemsFor={problemsFor} onPick={goTo} />}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Narrow screens: the search box stays in one place (so typing never loses focus);
  // under it, results, or the open group, or "Not set up yet" and the list of groups.
  return (
    <div className="mx-auto max-w-3xl space-y-4 animate-in fade-in duration-300">
      {open ? (
        <button
          type="button"
          onClick={() => { setQuery(""); navigate("/settings"); setHash(""); }}
          className="-ml-2 flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-bold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="h-5 w-5" /> Settings
        </button>
      ) : (
        <h1 className="font-serif text-4xl font-bold tracking-tight text-foreground">Settings</h1>
      )}
      {searchBox}
      {resultsList ?? (open ? (
        <GroupPage group={open} sections={listed} ctx={ctx} hash={hash} flash={flash} problemsFor={problemsFor} onPick={goTo} jumpLinks />
      ) : (
        <>
          {suggestions}
          <ul className="space-y-2.5" aria-label="Settings groups">
            {groups.map(group => {
              const Icon = group.icon;
              return (
                <li key={group.id}>
                  <Link
                    href={`/settings/${group.id}`}
                    onClick={event => { event.preventDefault(); goToGroup(group); }}
                    data-testid={`settings-group-${group.id}`}
                    className="group flex min-h-[4.5rem] w-full items-center gap-4 rounded-2xl border border-border bg-card px-4 py-3 text-left shadow-sm transition-colors hover:border-primary/40"
                  >
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Icon className="h-5 w-5" aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 text-base font-bold text-foreground">{group.title}{groupHasProblem(group) && <ProblemDot />}</span>
                      <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">{group.description}</span>
                    </span>
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      ))}
    </div>
  );
}

function ProblemDot() {
  return <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-destructive" role="img" aria-label="needs you" />;
}

function SettingsSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="relative block">
      <span className="sr-only">Search settings</span>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        type="search"
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => { if (event.key === "Escape") onChange(""); }}
        placeholder="Search (PIN, bus…)"
        className="h-11 w-full rounded-xl border border-input bg-background pl-9 pr-9 text-base sm:text-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search"
          className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
          <X className="h-4 w-4" />
        </button>
      )}
    </label>
  );
}

function SearchResults({ results, query, onPick }: {
  results: SettingsMatch<SettingsSection>[]; query: string; onPick: (section: SettingsSection, find?: string) => void;
}) {
  return (
    <section aria-label="Search results" className="space-y-2">
      <p className="px-1 text-sm font-semibold text-muted-foreground" role="status">
        {results.length === 0 ? `Nothing in Settings matches "${query.trim()}".` : `${results.length} match${results.length === 1 ? "" : "es"}`}
      </p>
      <ul className="space-y-2">
        {results.map(({ section, item }) => {
          const group = SETTINGS_GROUPS.find(entry => entry.id === section.group);
          const Icon = section.icon;
          return (
            <li key={`${section.id}:${item?.label ?? ""}`}>
              <a
                href={section.href ?? settingsPath(section.id)}
                onClick={event => { event.preventDefault(); onPick(section, item ? item.find ?? item.label : undefined); }}
                className="flex min-h-[4rem] items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-sm transition-colors hover:border-primary/40"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    {section.movedTo ? `${section.movedTo} tab` : group?.title}{item && section.title !== group?.title && <> › {section.title}</>}
                  </span>
                  <span className="block font-bold text-foreground">{item ? item.label : section.title}</span>
                  {!item && <span className="block truncate text-sm text-muted-foreground">{section.description}</span>}
                </span>
                {section.href ? <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />}
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A setting to show the person after a search or a suggestion: its section, and text inside it. */
interface Flash { section: string; find?: string; n: number }

const loose = (text: string) => text.toLowerCase().replace(/[“”"’']/g, "").replace(/\s+/g, " ").trim();

/** The setting inside a section whose text starts with `find` (the innermost such element), else null. */
function findSetting(root: HTMLElement, find: string): HTMLElement | null {
  const want = loose(find);
  let best: HTMLElement | null = null;
  for (const element of root.querySelectorAll<HTMLElement>("h2, h3, h4, h5, legend, label, p, span, button, div")) {
    if (best && !best.contains(element)) break;
    if (element.offsetParent === null) continue;
    if (loose(element.textContent ?? "").startsWith(want)) best = element;
  }
  return best;
}

/** What to light up for a found setting: its own block, never the whole section card unless it's the card's title. */
function blockFor(root: HTMLElement, found: HTMLElement): HTMLElement {
  if (found.tagName === "H2") return found.closest("section") ?? found;
  const block = found.closest<HTMLElement>("section, fieldset, li");
  if (block && root.contains(block) && block.parentElement !== root) return block;
  return found.parentElement && found.parentElement !== root ? found.parentElement : found;
}

function glow(element: HTMLElement) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const on = { boxShadow: "0 0 0 3px hsl(var(--primary))", backgroundColor: "hsl(var(--primary) / 0.10)", borderRadius: "12px" };
  const off = { boxShadow: "0 0 0 3px hsl(var(--primary) / 0)", backgroundColor: "hsl(var(--primary) / 0)", borderRadius: "12px" };
  element.animate(reduce ? [on, on, off] : [off, on, on, off], { duration: 2600, easing: "ease-out" });
}

function GroupPage({ group, sections, ctx, hash, flash, problemsFor, onPick, jumpLinks = false }: {
  group: SettingsGroup; sections: SettingsSection[]; ctx: SettingsContext; hash: string; flash: Flash | null;
  /** Narrow screens (no side menu): the group's sections as chips under its title. */
  jumpLinks?: boolean;
  problemsFor: (section: SettingsSection) => ReturnType<typeof useConnectionProblems>;
  onPick: (section: SettingsSection, find?: string) => void;
}) {
  const own = useMemo(() => sections.filter(section => section.group === group.id), [sections, group.id]);
  const problems = own.flatMap(section => problemsFor(section).map(problem => ({ problem, section })));

  // Scroll to the section in the address. Sections load their own data and grow, so look again a
  // couple of times, unless the person has scrolled since.
  const scrolledByHand = useRef(false);
  useEffect(() => {
    scrolledByHand.current = false;
    if (!hash) return;
    const go = () => { if (!scrolledByHand.current) document.getElementById(`settings-${hash}`)?.scrollIntoView({ block: "start" }); };
    const stop = () => { scrolledByHand.current = true; };
    go();
    const timers = [250, 900].map(ms => window.setTimeout(go, ms));
    window.addEventListener("wheel", stop, { passive: true, once: true });
    window.addEventListener("touchmove", stop, { passive: true, once: true });
    return () => { timers.forEach(window.clearTimeout); window.removeEventListener("wheel", stop); window.removeEventListener("touchmove", stop); };
  }, [hash, group.id]);
  // A new group starts at the top of the page (the back button included).
  useEffect(() => {
    if (window.location.hash) return;
    const scroller = document.getElementById("settings-group-top")?.closest(".overflow-y-auto");
    if (scroller) scroller.scrollTo({ top: 0 }); else window.scrollTo({ top: 0 });
  }, [group.id]);

  // A picked search result or suggestion: once its section has loaded, bring the setting into
  // view and light it up for a moment. A setting that can't be found lights up its whole section.
  useEffect(() => {
    if (!flash || !own.some(section => section.id === flash.section)) return;
    let done = false;
    const tries = [400, 1000, 1800];
    const attempt = (last: boolean) => {
      if (done) return;
      const root = document.getElementById(`settings-${flash.section}`);
      if (!root) return;
      const found = flash.find ? findSetting(root, flash.find) : null;
      if (!found && flash.find && !last) return;
      done = true;
      const target = found ? blockFor(root, found) : (root.firstElementChild as HTMLElement | null) ?? root;
      if (found) target.scrollIntoView({ block: "center", behavior: "smooth" });
      glow(target);
    };
    const timers = tries.map((ms, index) => window.setTimeout(() => attempt(index === tries.length - 1), ms));
    return () => timers.forEach(window.clearTimeout);
  }, [flash, own]);

  return (
    <div className="space-y-4">
      <div id="settings-group-top" className="scroll-mt-4 pb-1">
        <h2 className="font-serif text-3xl font-bold tracking-tight text-foreground md:text-4xl">{group.title}</h2>
        <p className="mt-1 font-medium text-muted-foreground">{group.description}</p>
      </div>
      {jumpLinks && own.length > 2 && (
        <nav aria-label={`${group.title} sections`}>
          <ul className="flex flex-wrap gap-2">
            {own.map(section => (
              <li key={section.id}>
                <a href={section.href ?? settingsPath(section.id)} onClick={event => { event.preventDefault(); onPick(section); }}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-sm font-semibold text-foreground shadow-sm hover:border-primary/40">
                  {section.title}
                  {problemsFor(section).length > 0 && <ProblemDot />}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {problems.length > 0 && (
        <div role="status" className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden />
          <ul className="space-y-1 font-semibold">
            {problems.map(({ problem, section }) => (
              <li key={`${problem.id}:${problem.problem}`}>
                {problem.message}.{" "}
                <a href={section.href ?? settingsPath(section.id)} onClick={event => { event.preventDefault(); onPick(section); }} className="underline underline-offset-2">
                  {section.href ? `Fix it on ${section.title}` : "Fix it below"}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <SectionPageContext.Provider value={true}>
        {own.map((section, index) => {
          const heading = section.subgroup && section.subgroup !== own[index - 1]?.subgroup ? section.subgroup : null;
          return (
            <div key={section.id} className="space-y-4">
              {heading && <h3 className="px-1 pt-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">{heading}</h3>}
              <div id={`settings-${section.id}`} className="scroll-mt-4 space-y-4">
                {section.render ? section.render(ctx) : section.href ? <LinkOut section={section} /> : null}
              </div>
            </div>
          );
        })}
      </SectionPageContext.Provider>
    </div>
  );
}

/** A section that lives on another page. */
function LinkOut({ section }: { section: SettingsSection }) {
  const Icon = section.icon;
  return (
    <Link href={section.href!} className="group flex items-center gap-3.5 rounded-2xl border border-border bg-card px-5 py-4 shadow-sm transition-colors hover:border-primary/40">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-4 w-4" aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-bold text-foreground">{section.title}</span>
        <span className="block text-sm text-muted-foreground">
          {section.movedTo ? <>Manage this in {section.movedTo} <span aria-hidden>→</span></> : section.description}
        </span>
      </span>
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

