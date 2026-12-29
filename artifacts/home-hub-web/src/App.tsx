import { Component, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { ActiveMemberProvider, useActiveMember } from '@/context/ActiveMemberContext';
import { PreferencesProvider } from '@/context/PreferencesContext';
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import { lazyPage, reloadForNewBuild } from '@/lib/lazyPage';
import { themeBackdropStyle } from '@/lib/kioskBackgrounds';
import { cachedThemeId, themeById } from '@/lib/themes';
import { Route, Switch, Router as WouterRouter } from 'wouter';
import { setConnectionsClient } from '@/lib/connectionHealth';
import { cachedKioskRole } from '@/lib/kioskRole';

// Each entry point is its own chunk: the wall screen (/kiosk) downloads only
// itself, and the signed-in app never downloads the wall screen. A chunk that
// fails to load (an old tab after a deploy) reloads the page once
// (lib/lazyPage.ts); if that doesn't help, ChunkErrorScreen offers a reload.
// /kiosk picks its page by the screen's role (pages/KioskEntry.tsx): the
// kitchen wall screen, or a gym's workout screen.
const loadKiosk = () => import('@/pages/KioskEntry');
const isWallScreenPath = /\/kiosk\/?$/.test(window.location.pathname);
// Start the wall screen's download at once, not when React first draws it: only the page this screen showed last
// time. The kitchen's is about 700 kB of script, which a small gym tablet would spend seconds running for nothing.
// A screen that doesn't know its role yet (just paired, or never) loads its page once the server has said.
if (isWallScreenPath) {
  void loadKiosk().catch(() => undefined);
  const role = cachedKioskRole();
  if (role === 'workout') void import('@/pages/WorkoutScreen').catch(() => undefined);
  else if (role === 'home') void import('@/pages/Kiosk').catch(() => undefined);
}
const Kiosk = lazyPage(loadKiosk);
const SignedInApp = lazyPage(() => import('@/SignedInApp'));
const SignInPage = lazyPage(() => import('@/pages/AuthPages').then(module => ({ default: module.SignInPage })));
const SignUpPage = lazyPage(() => import('@/pages/AuthPages').then(module => ({ default: module.SignUpPage })));
const SetPasswordPage = lazyPage(() => import('@/pages/AuthPages').then(module => ({ default: module.SetPasswordPage })));
const Invite = lazyPage(() => import('@/pages/Invite'));

const queryClient = new QueryClient();
setConnectionsClient(queryClient);
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

function ProfileInitializer() {
  const { isLoaded, isSignedIn } = useAuth();

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    void fetch('/api/me', { credentials: 'include' });
  }, [isLoaded, isSignedIn]);

  return null;
}

function AuthScopedStateReset() {
  const { isLoaded, userId } = useAuth();
  const queryClient = useQueryClient();
  const { setActiveMember } = useActiveMember();
  const previousUserId = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!isLoaded) return;
    if (previousUserId.current !== undefined && previousUserId.current !== userId) {
      setActiveMember(null);
      queryClient.clear();
    }
    previousUserId.current = userId;
  }, [isLoaded, queryClient, setActiveMember, userId]);
  return null;
}


/** Shown when a page's code couldn't load even after the one automatic reload; retries each minute. */
class ChunkErrorScreen extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  private retry: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate() {
    // Nobody may be at the wall tablet to tap Reload: try again by itself
    // each minute (lazyPage allows one reload a minute).
    if (this.state.failed && !this.retry) this.retry = setTimeout(() => reloadForNewBuild(), 60_000);
  }

  componentWillUnmount() {
    clearTimeout(this.retry);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (isWallScreenPath) {
      // The wall screen's version: on its backdrop (like its splash), readable from across the room.
      const hour = new Date().getHours();
      return (
        <div className="flex min-h-[100dvh] items-center justify-center bg-black px-8 text-white" style={themeBackdropStyle(themeById(cachedThemeId()), hour >= 7 && hour < 19)}>
          <div className="max-w-xl text-center" role="alert">
            <p className="font-serif text-4xl font-bold tracking-tight [text-shadow:0_1px_12px_rgba(0,0,0,.35)]">HomeHub didn't finish loading.</p>
            <p className="mt-3 text-xl text-white/85 [text-shadow:0_1px_8px_rgba(0,0,0,.35)]">Check the connection. It tries again by itself every minute.</p>
            <button type="button" onClick={() => { reloadForNewBuild(true); }} className="mt-8 min-h-14 rounded-2xl bg-white px-8 text-xl font-bold text-neutral-900 shadow-lg">Reload now</button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background px-6">
        <div className="max-w-sm text-center">
          <p className="font-bold text-foreground">HomeHub didn't finish loading.</p>
          <p className="mt-1 text-sm text-muted-foreground">Check the connection, then reload.</p>
          <button type="button" onClick={() => { reloadForNewBuild(true); }} className="mt-4 rounded-lg bg-primary px-5 py-3 text-base font-bold text-primary-foreground">Reload</button>
        </div>
      </div>
    );
  }
}

function Router() {
  return (
    <ChunkErrorScreen>
      <Suspense fallback={isWallScreenPath ? <BrandedSplash wall label="Getting the house ready…" /> : <BrandedSplash />}>
        <Switch>
          <Route path="/sign-in/*?" component={SignInPage} />
          <Route path="/sign-up/*?" component={SignUpPage} />
          <Route path="/set-password" component={SetPasswordPage} />
          <Route path="/invite" component={Invite} />
          <Route path="/kiosk" component={Kiosk} />
          <Route component={SignedInApp} />
        </Switch>
      </Suspense>
    </ChunkErrorScreen>
  );
}

function HomeHubApp() {
  return (
    <AuthProvider>
      <ProfileInitializer />
      <QueryClientProvider client={queryClient}>
        <ActiveMemberProvider>
          <AuthScopedStateReset />
          <PreferencesProvider>
            <Router />
          </PreferencesProvider>
        </ActiveMemberProvider>
      </QueryClientProvider>
    </AuthProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      <HomeHubApp />
    </WouterRouter>
  );
}

export default App;
