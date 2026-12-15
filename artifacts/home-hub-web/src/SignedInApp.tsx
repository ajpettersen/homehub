import { useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useGetMe, getGetMeQueryKey } from '@workspace/api-client-react';
import CalendarPage from '@/pages/Calendar';
import MusicPage from '@/pages/Music';
import { Shell } from '@/components/layout/Shell';
import { useHomeHubSignOut } from '@/hooks/useHomeHubSignOut';
import Onboarding from '@/pages/Onboarding';
import AssistantPage from "@/pages/Assistant";
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import Dashboard from '@/pages/Dashboard';
import ActivityHistory from '@/pages/ActivityHistory';
import Chores from '@/pages/Chores';
import Kitchen from '@/pages/Kitchen';
import Tasks from '@/pages/Tasks';
import Workouts from '@/pages/Workouts';
import Settings from '@/pages/Settings';
import People from '@/pages/People';
import NotFound from '@/pages/not-found';
import Landing from '@/pages/Landing';
import AccountSetup from '@/pages/AccountSetup';
import PersonalSetup from '@/pages/PersonalSetup';
import KitchenSetup from '@/pages/KitchenSetup';
import HomeSetup from '@/pages/HomeSetup';
import StartHere from '@/pages/StartHere';
import { KitchenSetupPrompt } from '@/components/kitchen-setup/KitchenSetupPrompt';
import { Redirect, Route, Switch, useLocation, useSearch } from 'wouter';

// The signed-in app (and the signed-out landing page): its own chunk, loaded
// by App.tsx only for paths that need it, so the wall screen (/kiosk) never
// downloads these pages and they never download the wall screen.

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
  const previewMode = isDevelopmentPreviewMode();

  if (!isLoaded && !previewMode) {
    return (
      <BrandedSplash label="Loading HomeHub…" />
    );
  }

  if (!isSignedIn && !previewMode) {
    return <SignInRedirect />;
  }

  if (previewMode) {
    return (
      <Shell>
        <KitchenSetupPrompt />
        <Switch>
          <Route path="/" component={Dashboard} />
          <Route path="/activity" component={ActivityHistory} />
          <Route path="/chores" component={ChoresRedirect} />
          <Route path="/kids" component={Chores} />
          <Route path="/meals" component={Kitchen} />
          <Route path="/calendar" component={CalendarPage} />
          <Route path="/assistant" component={AssistantPage} />
          <Route path="/music" component={MusicPage} />
          <Route path="/teams"><Redirect to="/settings/kids#fantasy" replace /></Route>
          <Route path="/tasks" component={Tasks} />
          <Route path="/workouts" component={Workouts} />
          <Route path="/properties">
            <Redirect to="/tasks?view=maintenance&preview=1" />
          </Route>
          <Route path="/settings" component={Settings} />
          <Route path="/settings/:group" component={Settings} />
          <Route path="/setup" component={SetupRerun} />
          <Route path="/kitchen-setup" component={KitchenSetup} />
          <Route path="/home-setup" component={HomeSetup} />
          <Route path="/start" component={StartHere} />
          <Route path="/people" component={People} />
          <Route component={NotFound} />
        </Switch>
      </Shell>
    );
  }

  return (
    <OnboardingGate>
      <Shell>
        <KitchenSetupPrompt />
        <Switch>
          <Route path="/" component={Dashboard} />
          <Route path="/activity" component={ActivityHistory} />
          <Route path="/chores" component={ChoresRedirect} />
          <Route path="/kids" component={Chores} />
          <Route path="/meals" component={Kitchen} />
          <Route path="/calendar" component={CalendarPage} />
          <Route path="/assistant" component={AssistantPage} />
          <Route path="/music" component={MusicPage} />
          <Route path="/teams"><Redirect to="/settings/kids#fantasy" replace /></Route>
          <Route path="/tasks" component={Tasks} />
          <Route path="/workouts" component={Workouts} />
          <Route path="/properties">
            <Redirect to="/tasks?view=maintenance" />
          </Route>
          <Route path="/settings" component={Settings} />
          <Route path="/settings/:group" component={Settings} />
          <Route path="/setup" component={SetupRerun} />
          <Route path="/kitchen-setup" component={KitchenSetup} />
          <Route path="/home-setup" component={HomeSetup} />
          <Route path="/start" component={StartHere} />
          <Route path="/people" component={People} />
          <Route component={NotFound} />
        </Switch>
      </Shell>
    </OnboardingGate>
  );
}

/**
 * "/" and every other signed-in path render this same component, so moving
 * to or from Home keeps Shell (and the music player in it) mounted instead of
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
