import { Link, useLocation, useSearch } from "wouter";
import { personStyle } from "@/lib/personColors";
import { Home, CheckSquare, Settings, UtensilsCrossed, ChevronDown, Dumbbell, ArrowLeft, LogOut, Smile, Wrench, Monitor, Loader2, CalendarDays, ListChecks, Trophy, Music, MoreHorizontal, Sparkles, X, type LucideIcon } from "lucide-react";
import { openWallScreen } from "@/lib/wallScreen";
import { MusicPlayer } from "@/components/music/MusicPlayer";
import { AssistantDock } from "@/components/assistant/AssistantDock";
import { MusicProvider } from "@/components/music/MusicContext";
import { useActiveMember } from "@/context/ActiveMemberContext";
import { useHomeHubSignOut } from "@/hooks/useHomeHubSignOut";
import {
  useGetFamilyMembers,
  getGetFamilyMembersQueryKey,
  useGetMe,
  getGetMeQueryKey,
  type HomeHubWebTab,
} from "@workspace/api-client-react";
import { ConnectionsBanner, ProblemCount, useConnectionHealth } from "@/components/connections/ConnectionsBanner";
import { useEffect, useState } from "react";
import { usePreferences } from "@/context/PreferencesContext";
import { useHouseholdTheme } from "@/hooks/useHouseholdTheme";
import { appBackgroundById } from "@/lib/appBackgrounds";
import { hslTriple } from "@/lib/themes";
import { settingsLink } from "@/lib/settingsLinks";

interface NavItem {
  /** Shown when the household has any of these tabs turned on (empty: always). */
  tabs: HomeHubWebTab[];
  /** Extra condition: family accounts only, linked adults only, or households with fantasy teams. */
  needs?: "family" | "music" | "teams";
  href: string;
  label: string;
  icon: LucideIcon;
  isActive: (path: string, view: string | null) => boolean;
}

// Kids shows Chores plus other tabs (Wallet, Alarms, Points…; pages/Chores.tsx,
// `?view=`). Chores gets its own entry, like the wall screen's tab; Kids opens
// Wallet and is lit for every tab but Chores.
const isKidsExtra = (view: string | null) => !!view && view !== "chores";

// The same things the wall screen offers, in its tab order, names and icons
// (pages/Kiosk.tsx TABS): Home, Calendar, Chores, Meals, Teams, Music.
const HOME: NavItem = { tabs: ["home"], href: "/", label: "Home", icon: Home, isActive: path => path === "/" };
const CALENDAR: NavItem = { tabs: [], needs: "family", href: "/calendar", label: "Calendar", icon: CalendarDays, isActive: path => path === "/calendar" };
const CHORES: NavItem = { tabs: ["chores"], href: "/chores", label: "Chores", icon: ListChecks, isActive: (path, view) => (path === "/chores" || path === "/kids") && !isKidsExtra(view) };
const MEALS: NavItem = { tabs: ["meals"], href: "/meals", label: "Meals", icon: UtensilsCrossed, isActive: path => path === "/meals" };
const TEAMS: NavItem = { tabs: [], needs: "teams", href: "/teams", label: "Teams", icon: Trophy, isActive: path => path === "/teams" };
// The HomeHub Assistant: its own tab on phones; on a computer, the button in the corner of every page (AssistantDock).
const ASK: NavItem = { tabs: [], href: "/assistant", label: "Ask", icon: Sparkles, isActive: path => path === "/assistant" };
const MUSIC: NavItem = { tabs: [], needs: "music", href: "/music", label: "Music", icon: Music, isActive: path => path === "/music" };
const SHARED = [HOME, CALENDAR, CHORES, MEALS, TEAMS, MUSIC];

// Then what only the app has. Settings last.
const TODOS: NavItem = { tabs: ["tasks"], href: "/tasks?view=todos", label: "Tasks", icon: CheckSquare, isActive: (path, view) => path === "/tasks" && view !== "maintenance" };
const MAINTENANCE: NavItem = { tabs: ["properties"], href: "/tasks?view=maintenance", label: "Maintenance", icon: Wrench, isActive: (path, view) => path === "/tasks" && view === "maintenance" };
// The phone has no room for both, so one entry opens whichever Tasks views are turned on.
const TASKS_COMBINED: NavItem = { tabs: ["tasks", "properties"], href: "/tasks", label: "Tasks", icon: CheckSquare, isActive: path => path === "/tasks" };
const KIDS: NavItem = { tabs: ["chores"], href: "/kids?view=wallet", label: "Kids", icon: Smile, isActive: (path, view) => (path === "/kids" || path === "/chores") && isKidsExtra(view) };
const WORKOUTS: NavItem = { tabs: ["workouts"], href: "/workouts", label: "Workouts", icon: Dumbbell, isActive: path => path === "/workouts" };
// People is opened from Settings, so it keeps Settings highlighted.
const SETTINGS: NavItem = { tabs: ["settings"], href: "/settings", label: "Settings", icon: Settings, isActive: path => path === "/settings" || path.startsWith("/settings/") || path === "/people" };

const desktopAppOnly = [TODOS, MAINTENANCE, KIDS, WORKOUTS];
// Ask sits right after the first four tabs (Home, Calendar, Chores, Meals), so it's always on the bar.
const mobileNavItems = [...SHARED.slice(0, 4), ASK, ...SHARED.slice(4), TASKS_COMBINED, KIDS, WORKOUTS, SETTINGS];
/** The phone tab bar holds this many entries; past that, the last slot is More. */
const PHONE_SLOTS = 6;

/** True from the md breakpoint (768px) up, where the assistant is a corner button instead of the Ask tab. Read at once, so phones never mount it. */
function useWideScreen(): boolean {
  const query = "(min-width: 768px)";
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setWide(list.matches);
    list.addEventListener("change", onChange);
    onChange();
    return () => list.removeEventListener("change", onChange);
  }, []);
  return wide;
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const view = new URLSearchParams(useSearch()).get("view");
  const { activeMember, setActiveMember } = useActiveMember();
  const { preferences } = usePreferences();
  // The household's colour theme, on every signed-in page (Settings → Look & feel).
  useHouseholdTheme();
  const { data: familyMembers } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const [memberPickerOpen, setMemberPickerOpen] = useState(false);
  const [musicBarShown, setMusicBarShown] = useState(false);
  const [wallScreen, setWallScreen] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [moreOpen, setMoreOpen] = useState(false);
  const wideScreen = useWideScreen();
  const [hasTeams, setHasTeams] = useState(false);
  const signOut = useHomeHubSignOut();
  // Linked services that need a parent (Spotify signed out, …): banner + count on Settings.
  const { problems: connectionProblems, loaded: connectionsLoaded } = useConnectionHealth();
  const problemCount = connectionProblems.length;
  const isFamily = me?.role === "family";
  const musicEnabled = isFamily && !!me?.linkedFamilyMemberId;

  // Teams shows only once a parent has picked fantasy teams, like the wall screen.
  useEffect(() => {
    if (!isFamily) return;
    let cancelled = false;
    fetch("/api/app/features", { cache: "no-store" })
      .then(response => (response.ok ? response.json() : null))
      .then((features: { teams?: boolean } | null) => { if (!cancelled) setHasTeams(features?.teams === true); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [isFamily]);

  useEffect(() => { setMoreOpen(false); }, [location, view]);

  useEffect(() => {
    if (activeMember || !me?.linkedFamilyMemberId || !familyMembers?.length) return;
    const linkedMember = familyMembers.find(member => member.id === me.linkedFamilyMemberId);
    if (linkedMember) setActiveMember(linkedMember);
  }, [activeMember, familyMembers, me?.linkedFamilyMemberId, setActiveMember]);

  const handleSignOut = async () => {
    setMemberPickerOpen(false);
    await signOut();
  };

  const selectableMembers = familyMembers ?? [];
  const visibleTabs = me?.visibleTabs ? new Set<HomeHubWebTab>(me.visibleTabs) : null;
  const isVisible = (item: NavItem) => {
    if (item.needs === "family" && !isFamily) return false;
    if (item.needs === "music" && !musicEnabled) return false;
    if (item.needs === "teams" && !(isFamily && hasTeams)) return false;
    return item.tabs.length === 0 || !visibleTabs || item.tabs.some(tab => visibleTabs.has(tab));
  };
  const sharedNavItems = SHARED.filter(isVisible);
  const appOnlyNavItems = desktopAppOnly.filter(isVisible);
  const settingsVisible = isVisible(SETTINGS);
  const visibleMobileNavItems = mobileNavItems.filter(isVisible);
  const phoneTabs = visibleMobileNavItems.length > PHONE_SLOTS ? visibleMobileNavItems.slice(0, PHONE_SLOTS - 1) : visibleMobileNavItems;
  const phoneMore = visibleMobileNavItems.length > PHONE_SLOTS ? visibleMobileNavItems.slice(PHONE_SLOTS - 1) : [];
  const moreActive = phoneMore.some(item => item.isActive(location, view));
  const compactNav = preferences.appearance.density === "compact";
  const fillPage = location === "/assistant";
  // Settings → Look & feel → Background, this device only (lib/appBackgrounds.ts).
  const pageBackground = appBackgroundById(preferences.appearance.background);
  const navLink = (item: NavItem) => {
    const isActive = item.isActive(location, view);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={isActive ? "page" : undefined}
        className={`flex items-center gap-3 px-4 ${compactNav ? "py-2" : "py-2.5 [@media(max-height:760px)]:py-1.5"} rounded-xl transition-all duration-200 font-medium ${
          isActive
            ? "bg-primary/10 text-primary"
            : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        }`}
      >
        <item.icon className={`w-5 h-5 ${isActive ? "text-primary" : ""}`} />
        {item.label}
        {item === SETTINGS && <ProblemCount count={problemCount} className="ml-auto" />}
      </Link>
    );
  };

  return (
    <MusicProvider enabled={musicEnabled} canManageSpotify={!!me?.isAdmin}>
    <div
      className={`theme-wash h-[100dvh] min-h-0 flex flex-col md:flex-row bg-background overflow-hidden ${preferences.appearance.density === "compact" ? "density-compact" : ""} ${pageBackground.id === "theme" ? "" : "app-plain"} ${pageBackground.hex ? "app-solid" : ""}`}
      style={pageBackground.hex ? { "--app-background": hslTriple(pageBackground.hex) } as React.CSSProperties : undefined}
    >

      {/* ── Desktop sidebar ── */}
      <aside className={`hidden md:flex w-64 h-[100dvh] sticky top-0 bg-card/80 backdrop-blur-xl border-r border-border flex-col shadow-sm shrink-0 overflow-y-auto [scrollbar-width:thin] ${preferences.appearance.density === "compact" ? "p-3" : "p-4"}`}>
        <div className="flex items-center gap-3 px-2 mb-6 mt-2">
          <div className="w-10 h-10 rounded-xl bg-primary flex items-center justify-center text-primary-foreground font-serif font-bold text-xl shadow-md rotate-[-3deg]">
            H
          </div>
          <span className="text-2xl font-serif font-bold text-foreground">HomeHub</span>
        </div>

        <nav className="flex-1 space-y-0.5" aria-label="Main navigation">
          {sharedNavItems.map(navLink)}
          {appOnlyNavItems.length > 0 && <div className="mx-4 my-2 border-t border-border" role="separator" />}
          {appOnlyNavItems.map(navLink)}
          {settingsVisible && (
            <>
              <div className="mx-4 my-2 border-t border-border" role="separator" />
              {navLink(SETTINGS)}
            </>
          )}
        </nav>

        {me?.role === "family" && me.isAdmin && (
          <div className="mb-1">
            <button
              type="button"
              disabled={wallScreen.busy}
              onClick={async () => {
                setWallScreen({ busy: true, error: null });
                const error = await openWallScreen();
                setWallScreen({ busy: false, error });
              }}
              className="flex w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 font-bold text-primary transition-colors hover:bg-primary/10"
              data-testid="button-open-wall-screen"
            >
              {wallScreen.busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Monitor className="h-5 w-5" />}
              Wall screen
            </button>
            {wallScreen.error && <p role="alert" className="mt-1 px-1 text-xs font-semibold text-destructive">{wallScreen.error}</p>}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleSignOut()}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-border px-3 py-2 text-sm font-bold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          data-testid="button-sign-out-desktop"
        >
          <LogOut className="h-4 w-4" />
          Sign out
        </button>
      </aside>

      {/* ── Main content ── */}
      <main className="flex-1 flex flex-col h-[100dvh] min-h-0 overflow-hidden">

        {/* Mobile top bar. It sits above the page (z-30) so the member picker's menu, which
            hangs below the bar, can be tapped where it overlaps the page. The frosted
            background is a layer of its own: a backdrop-filter on the header itself would
            trap the picker's full-screen "tap outside to close" layer inside the bar. */}
        <header className={`relative z-30 md:hidden flex items-center justify-between px-4 ${preferences.appearance.density === "compact" ? "py-2" : "py-3"} border-b border-border shrink-0`}>
          <div className="pointer-events-none absolute inset-0 -z-10 bg-card/80 backdrop-blur-xl" aria-hidden="true" />
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center text-primary-foreground font-serif font-bold text-base shadow-sm rotate-[-3deg]">
              H
            </div>
            <span className="text-lg font-serif font-bold text-foreground">HomeHub</span>
          </div>

          {/* Member picker pill */}
          <div className="flex items-center gap-2">
          <div className="relative">
            <button
              onClick={() => setMemberPickerOpen(v => !v)}
              data-testid="button-member-picker"
              className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-muted/60 border border-border/60 text-sm font-medium transition-colors active:bg-muted"
            >
              {activeMember ? (
                <>
                  <div
                    className="w-5 h-5 rounded-full flex items-center justify-center font-bold text-xs shrink-0"
                    style={personStyle(activeMember.color)}
                  >
                    {activeMember.name.charAt(0)}
                  </div>
                  <span>{activeMember.name}</span>
                </>
              ) : (
                <span className="text-muted-foreground">Who's here?</span>
              )}
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
            </button>

            {memberPickerOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMemberPickerOpen(false)} />
                <div className="absolute right-0 top-full mt-2 z-40 bg-card border border-border rounded-2xl shadow-lg p-2 min-w-[160px]">
                  {selectableMembers.map(member => (
                    <button
                      key={member.id}
                      onClick={() => { setActiveMember(member); setMemberPickerOpen(false); }}
                      className={`flex items-center gap-3 w-full p-2.5 rounded-xl transition-all text-left ${
                        activeMember?.id === member.id
                          ? "bg-primary/10 text-primary"
                          : "hover:bg-muted/50"
                      }`}
                    >
                      <div
                        className="w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0"
                        style={personStyle(member.color)}
                      >
                        {member.name.charAt(0)}
                      </div>
                      <span className="font-medium text-sm">{member.name}</span>
                      {activeMember?.id === member.id && (
                        <div className="w-2 h-2 rounded-full bg-green-500 ml-auto" />
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              title="Sign out"
              data-testid="button-sign-out-mobile"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/60 text-muted-foreground transition-colors active:bg-muted"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Page content, with the assistant's corner button over its bottom right: inside this
            box, so it sits above the music bar and never covers it. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
        {/* The Assistant page fills this area exactly (its conversation scrolls, not the page), so it's a column. */}
        <div className={`flex-1 min-h-0 overflow-y-auto p-4 ${fillPage ? "flex flex-col" : ""} ${preferences.appearance.density === "compact" ? "md:p-5" : "md:p-8"}`}>
          <div className={`max-w-6xl mx-auto ${fillPage ? "flex w-full min-h-0 flex-1 flex-col" : ""}`}>
            {/* A Settings group page has its own "← Settings". */}
            {location !== "/" && !fillPage && !location.startsWith("/settings/") && (
              <Link
                href={location === "/people" ? settingsLink("family", "people") : "/"}
                aria-label={location === "/people" ? "Back to Settings" : "Back to Home"}
                className="mb-5 inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-semibold text-muted-foreground shadow-sm transition-colors hover:border-primary/30 hover:bg-primary/5 hover:text-primary"
              >
                <ArrowLeft className="h-4 w-4" />
                {location === "/people" ? "Back to Settings" : "Back to Home"}
              </Link>
            )}
            {!location.startsWith("/settings") && <ConnectionsBanner problems={connectionProblems} loaded={connectionsLoaded} />}
            {children}
          </div>
          <div
            className={`${musicBarShown ? "h-[calc(10.5rem+env(safe-area-inset-bottom))]" : "h-[calc(6.5rem+env(safe-area-inset-bottom))]"} shrink-0 md:hidden`}
            aria-hidden="true"
          />
          {/* Room under the page for the assistant's button, so it never hides the last row or button. */}
          {wideScreen && !fillPage && <div className="hidden h-16 shrink-0 md:block" aria-hidden="true" />}
        </div>
        {wideScreen && <AssistantDock hidden={fillPage} />}
        </div>

        {/* Spotify for parents: a now-playing bar under the page (above the tab bar on phones).
            Mounted once here, outside the page, so music keeps going between pages. */}
        {musicEnabled && (
          <MusicPlayer
            compact={preferences.appearance.density === "compact"}
            onVisibleChange={setMusicBarShown}
          />
        )}
      </main>

      {/* ── Phone: More sheet ── */}
      {moreOpen && phoneMore.length > 0 && (
        <>
          <div className="fixed inset-0 z-40 bg-foreground/20 backdrop-blur-[2px] md:hidden" onClick={() => setMoreOpen(false)} aria-hidden="true" />
          <div
            id="phone-more"
            role="dialog"
            aria-label="More pages"
            className="fixed inset-x-2 z-50 rounded-2xl border border-border bg-card p-3 shadow-xl md:hidden"
            style={{ bottom: `calc(max(env(safe-area-inset-bottom), 0.75rem) + ${compactNav ? "56px" : "64px"} + 0.5rem)` }}
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <p className="text-sm font-bold text-foreground">More</p>
              <button type="button" aria-label="Close" onClick={() => setMoreOpen(false)} className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {phoneMore.map(item => {
                const isActive = item.isActive(location, view);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-testid={`nav-${item.label.toLowerCase()}`}
                    aria-current={isActive ? "page" : undefined}
                    className={`flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                      isActive ? "border-primary/30 bg-primary/10 text-primary" : "border-border bg-background text-foreground active:bg-muted"
                    }`}
                  >
                    <span className="relative">
                      <item.icon className="h-6 w-6" />
                      {item === SETTINGS && <ProblemCount count={problemCount} className="absolute -right-3 -top-2" />}
                    </span>
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* ── Phone bottom tab bar: the wall screen's first tabs, then More ── */}
      <nav
        className="fixed inset-x-2 z-40 flex items-stretch overflow-hidden rounded-2xl border border-border bg-card shadow-lg md:hidden"
        style={{ bottom: "max(env(safe-area-inset-bottom), 0.75rem)" }}
        aria-label="Primary navigation"
      >
        {phoneTabs.map((item) => {
          const isActive = item.isActive(location, view) && !moreOpen;
          return (
            <Link
              key={item.href}
              href={item.href}
              data-testid={`nav-${item.label.toLowerCase()}`}
              aria-current={isActive ? "page" : undefined}
              className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-1 ${compactNav ? "py-2 min-h-[56px]" : "py-3 min-h-[64px]"} transition-colors ${isActive ? "text-primary" : "text-muted-foreground"}`}
            >
              <span className="relative">
                <item.icon className="w-6 h-6" />
                {item === SETTINGS && <ProblemCount count={problemCount} className="absolute -right-3 -top-2" />}
              </span>
              <span className="text-[10px] sm:text-[11px] font-semibold leading-tight">{item.label}</span>
            </Link>
          );
        })}
        {phoneMore.length > 0 && (
          <button
            type="button"
            onClick={() => setMoreOpen(value => !value)}
            aria-expanded={moreOpen}
            aria-controls="phone-more"
            data-testid="nav-more"
            className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-1 ${compactNav ? "py-2 min-h-[56px]" : "py-3 min-h-[64px]"} transition-colors ${moreOpen || moreActive ? "text-primary" : "text-muted-foreground"}`}
          >
            <span className="relative">
              <MoreHorizontal className="w-6 h-6" />
              {phoneMore.includes(SETTINGS) && <ProblemCount count={problemCount} className="absolute -right-3 -top-2" />}
            </span>
            <span className="text-[10px] sm:text-[11px] font-semibold leading-tight">More</span>
          </button>
        )}
      </nav>
    </div>
    </MusicProvider>
  );
}
