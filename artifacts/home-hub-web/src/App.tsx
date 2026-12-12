import { Component, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { ActiveMemberProvider, useActiveMember } from '@/context/ActiveMemberContext';
import { PreferencesProvider } from '@/context/PreferencesContext';
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import { lazyPage, reloadForNewBuild } from '@/lib/lazyPage';
import { Route, Switch, Router as WouterRouter } from 'wouter';

// Each entry point is its own chunk: the wall screen (/kiosk) downloads only
// itself, and the signed-in app never downloads the wall screen. A chunk that
// fails to load (an old tab after a deploy) reloads the page once
// (lib/lazyPage.ts); if that doesn't help, ChunkErrorScreen offers a reload.
const loadKiosk = () => import('@/pages/Kiosk');
const isWallScreenPath = /\/kiosk\/?$/.test(window.location.pathname);
// Start the wall screen's download at once, not when React first draws it.
if (isWallScreenPath) void loadKiosk().catch(() => undefined);
const Kiosk = lazyPage(loadKiosk);
const SignedInApp = lazyPage(() => import('@/SignedInApp'));
const SignInPage = lazyPage(() => import('@/pages/AuthPages').then(module => ({ default: module.SignInPage })));
const SignUpPage = lazyPage(() => import('@/pages/AuthPages').then(module => ({ default: module.SignUpPage })));
const SetPasswordPage = lazyPage(() => import('@/pages/AuthPages').then(module => ({ default: module.SetPasswordPage })));
const Invite = lazyPage(() => import('@/pages/Invite'));

const queryClient = new QueryClient();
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
