import { Component, Suspense, useEffect, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useGetMe, getGetMeQueryKey } from '@workspace/api-client-react';
import { Shell } from '@/components/layout/Shell';
import { useHomeHubSignOut } from '@/hooks/useHomeHubSignOut';
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import NotFound from '@/pages/not-found';
import { KitchenSetupPrompt } from '@/components/kitchen-setup/KitchenSetupPrompt';
import { lazyPage, preloadablePage, reloadForNewBuild } from '@/lib/lazyPage';
import { Redirect, Route, Switch, useLocation, useSearch } from 'wouter';

// The signed-in app (and the signed-out landing page): its own chunk, loaded
// by App.tsx only for paths that need it, so the wall screen (/kiosk) never
// downloads these pages and they never download the wall screen.
//
// Each page is its own chunk too, so opening HomeHub downloads the Shell and
// the page on screen, not Kitchen, Settings and Workouts as well. The rest are
// fetched quietly once the first page has drawn (prefetchPages), so moving
// between tabs doesn't wait on the network. A page that can't load (an old
// tab after a deploy) reloads once, like App.tsx's chunks (lib/lazyPage.ts).
const Dashboard = preloadablePage(() => import('@/pages/Dashboard'));
const ActivityHistory = preloadablePage(() => import('@/pages/ActivityHistory'));
const Chores = preloadablePage(() => import('@/pages/Chores'));
const Kitchen = preloadablePage(() => import('@/pages/Kitchen'));
const CalendarPage = preloadablePage(() => import('@/pages/Calendar'));
const AssistantPage = preloadablePage(() => import('@/pages/Assistant'));
const Tasks = preloadablePage(() => import('@/pages/Tasks'));
const Workouts = preloadablePage(() => import('@/pages/Workouts'));
const Settings = preloadablePage(() => import('@/pages/Settings'));
const People = preloadablePage(() => import('@/pages/People'));
const KitchenSetup = preloadablePage(() => import('@/pages/KitchenSetup'));
const HomeSetup = preloadablePage(() => import('@/pages/HomeSetup'));
const HomeCheck = preloadablePage(() => import('@/pages/HomeCheck'));
const HomeCheckStart = preloadablePage(() => import('@/pages/HomeCheckStart'));
const StartHere = preloadablePage(() => import('@/pages/StartHere'));
const PREFETCHED = [Dashboard, ActivityHistory, Chores, Kitchen, CalendarPage, AssistantPage, Tasks, Workouts, Settings, People, KitchenSetup, HomeSetup, HomeCheck, StartHere];
// Seen once per account, or by signed-out visitors: never prefetched.
const Onboarding = lazyPage(() => import('@/pages/Onboarding'));
const AccountSetup = lazyPage(() => import('@/pages/AccountSetup'));
const PersonalSetup = lazyPage(() => import('@/pages/PersonalSetup'));
const Landing = lazyPage(() => import('@/pages/Landing'));
// The gym screen's preview (Settings → Wall screen → Screens): full-window, outside the Shell.
const GymPreview = lazyPage(() => import('@/pages/GymPreview'));
const GymPreviewFrame = lazyPage(() => import('@/pages/GymPreviewFrame'));
// A saved cartoon show (Kids → Shows): the whole window too.
const ShowReplay = lazyPage(() => import('@/pages/ShowReplay'));

let prefetched = false;
/** After the first page has drawn and the browser is idle, fetch the other pages' code (errors ignored: they load on demand). */
function prefetchPages() {
  if (prefetched) return;
  prefetched = true;
  const run = () => { for (const page of PREFETCHED) page.preload(); };
  const idle = (window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(run, { timeout: 5_000 });
  else window.setTimeout(run, 2_000);
}

/** In the page area while a page's code loads: the Shell (sidebar, tab bar) stays put. */
function PageLoading() {
  useEffect(() => () => prefetchPages(), []);
  return (
    <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <span className="h-8 w-8 animate-spin rounded-full border-4 border-primary/20 border-t-primary" aria-hidden="true" />
    </div>
  );
}

/**
 * A page that couldn't load (its chunk failed even after lazyPage's one reload) or crashed: the message
 * goes in the page area, so the Shell stays. Going to another address clears it
 * (without remounting pages on every move, as a `key` would).
 */
class PageErrorBoundary extends Component<{ children: ReactNode; location: string }, { failed: boolean; at: string | null }> {
  state = { failed: false, at: null as string | null };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.setState({ at: this.props.location });
  }

  componentDidUpdate() {
    if (this.state.failed && this.state.at !== null && this.state.at !== this.props.location) this.setState({ failed: false, at: null });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-[40vh] items-center justify-center px-6" role="alert">
        <div className="max-w-sm text-center">
          <p className="font-bold text-foreground">This page didn't finish loading.</p>
          <p className="mt-1 text-sm text-muted-foreground">Check the connection, then reload.</p>
          <button type="button" onClick={() => { reloadForNewBuild(true); }} className="mt-4 rounded-lg bg-primary px-5 py-3 text-base font-bold text-primary-foreground">Reload</button>
        </div>
      </div>
    );
  }
}

/** The routes inside the Shell; `preview` is the dev preview's address for homes. */
function AppRoutes({ preview = false }: { preview?: boolean }) {
  const [location] = useLocation();
  return (
    <PageErrorBoundary location={location}>
    <Suspense fallback={<PageLoading />}>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/activity" component={ActivityHistory} />
        <Route path="/chores" component={ChoresRedirect} />
        <Route path="/kids" component={Chores} />
        <Route path="/meals" component={Kitchen} />
        <Route path="/calendar" component={CalendarPage} />
        <Route path="/assistant" component={AssistantPage} />
        {/* No Music page: music plays at the wall screen; its connections are in Settings → Music. */}
        <Route path="/music"><Redirect to="/settings/music" replace /></Route>
        <Route path="/teams"><Redirect to="/settings/kids#fantasy" replace /></Route>
        <Route path="/tasks" component={Tasks} />
        <Route path="/workouts" component={Workouts} />
        <Route path="/properties">
          <Redirect to={preview ? "/tasks?view=maintenance&preview=1" : "/tasks?view=maintenance"} />
        </Route>
        <Route path="/settings" component={Settings} />
        <Route path="/settings/:group" component={Settings} />
        <Route path="/setup" component={SetupRerun} />
        <Route path="/kitchen-setup" component={KitchenSetup} />
        <Route path="/home-setup" component={HomeSetup} />
        <Route path="/home-check/start/:propertyId" component={HomeCheckStart} />
        <Route path="/home-check/:id" component={HomeCheck} />
        <Route path="/start" component={StartHere} />
        <Route path="/people" component={People} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
    </PageErrorBoundary>
  );
}

/** The gym screen's preview, the tablet-sized page inside it, and a saved show: signed in, but no sidebar or tab bar. */
function WholeWindowRoutes() {
  const [location] = useLocation();
  return (
    <PageErrorBoundary location={location}>
    <Suspense fallback={<PageLoading />}>
      <Switch>
        {/* In the gym tablet's own light look (pages/KioskEntry.tsx), so the preview shows what the gym sees. */}
        <Route path="/gym-preview/frame"><div data-kiosk-light className="contents"><GymPreviewFrame /></div></Route>
        <Route path="/gym-preview" component={GymPreview} />
        <Route path="/shows/:id" component={ShowReplay} />
      </Switch>
    </Suspense>
    </PageErrorBoundary>
  );
}

// Chores is a view of Kids now (one nav entry); old links keep their ?view.
function ChoresRedirect() {
  const search = useSearch();
  return <Redirect to={`/kids${search ? `?${search}` : ""}`} replace />;
}

function SignInRedirect() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    setLocation('/sign-in', { replace: true });
  }, [setLocation]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <p className="text-sm text-muted-foreground">Opening sign in…</p>
    </div>
  );
}

function isDevelopmentPreviewMode(): boolean {
  return import.meta.env.DEV;
}

/**
 * Shows the first-login setup wizard to approved household owners whose
 * household has not completed onboarding yet. Everyone else (pending users,
 * cleaners, already-onboarded households) sees the normal app.
 */
function OnboardingGate({ children }: { children: React.ReactNode }) {
  // The API authenticates via the session cookie, so a successful /api/me
  // response is the authoritative signal that the user is signed in.
  const signOut = useHomeHubSignOut();
  const { data: me, isLoading, isError, refetch } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });

  if (isError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-sm text-center">
          <p className="font-bold text-foreground">We couldn’t load your account.</p>
          <p className="mt-1 text-sm text-muted-foreground">Try again, or sign out and return later.</p>
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" onClick={() => void refetch()} className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground">Try again</button>
            <button type="button" onClick={() => void signOut()} className="rounded-lg border border-border px-4 py-2 text-sm font-bold">Sign out</button>
          </div>
        </div>
      </div>
    );
  }

  if (isLoading || !me) {
    return (
      <BrandedSplash label="Loading your account…" />
    );
  }

  if (me.role === 'pending') {
    return <AccountSetup />;
  }

  if (me?.role === 'family' && me.isAdmin && !me.onboardingCompleted) {
    return <Onboarding />;
  }
  
  if (me.needsPersonalSetup) {
    return <PersonalSetup />;
  }

  return <>{children}</>;
}

function SetupRerun() {
  const [, navigate] = useLocation();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });

  if (!me) {
    return (
      <BrandedSplash label="Loading household setup…" />
    );
  }

  if (me.role !== "family" || !me.isAdmin) {
    return <Redirect to="/settings" />;
  }

  return (
    <Onboarding
      rerun
      onCancel={() => navigate("/settings")}
      onComplete={() => navigate("/settings")}
    />
  );
}
function AuthenticatedApp() {
  const { isLoaded, isSignedIn } = useAuth();
  const [location] = useLocation();
  const previewMode = isDevelopmentPreviewMode();

  if (!isLoaded && !previewMode) {
    return (
      <BrandedSplash label="Loading HomeHub…" />
    );
  }

  if (!isSignedIn && !previewMode) {
    return <SignInRedirect />;
  }

  if (location === "/gym-preview" || location.startsWith("/gym-preview/") || /^\/shows\/\d+$/.test(location)) {
    return <WholeWindowRoutes />;
  }

  if (previewMode) {
    return (
      <Shell>
        <KitchenSetupPrompt />
        <AppRoutes preview />
      </Shell>
    );
  }

  return (
    <OnboardingGate>
      <Shell>
        <KitchenSetupPrompt />
        <AppRoutes />
      </Shell>
    </OnboardingGate>
  );
}

/**
 * "/" and every other signed-in path render this same component, so moving
 * to or from Home keeps Shell mounted instead of
 * swapping one route component for another. Signed-out visitors to "/" get
 * the landing page; anywhere else AuthenticatedApp sends them to sign in.
 */
export default function AppEntry() {
  const [location] = useLocation();
  const { isLoaded, isSignedIn } = useAuth();
  const previewMode = isDevelopmentPreviewMode();

  if (location === "/" && isLoaded && !isSignedIn && !previewMode) {
    return <Landing />;
  }

  return <AuthenticatedApp />;
}
