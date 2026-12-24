import { useEffect, useState } from "react";
import { lazyPage } from "@/lib/lazyPage";
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import { AvatarSourceContext } from "@/lib/memberAvatars";

// /kiosk opens the page for this screen's role (Settings → Wall screen →
// Screens): the kitchen wall screen (Kiosk.tsx) or the gym's workout screen.
// The server decides the role; this only picks the page. A screen that isn't
// paired gets Kiosk.tsx, which shows the pairing screen.

const loadKiosk = () => import("@/pages/Kiosk");
const Kiosk = lazyPage(loadKiosk);
const WorkoutScreen = lazyPage(() => import("@/pages/WorkoutScreen"));

type Role = "home" | "workout";
const ROLE_KEY = "homehub:kiosk-role";
const RECHECK_MS = 60_000;

function cachedRole(): Role | null {
  try {
    const value = window.localStorage.getItem(ROLE_KEY);
    return value === "home" || value === "workout" ? value : null;
  } catch {
    return null;
  }
}

export default function KioskEntry() {
  const [role, setRole] = useState<Role | null>(cachedRole);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const response = await fetch("/api/kiosk/screen", { credentials: "include", cache: "no-store" });
        if (cancelled) return;
        if (response.ok) {
          const body = await response.json() as { role?: string };
          const next: Role = body.role === "workout" ? "workout" : "home";
          try { window.localStorage.setItem(ROLE_KEY, next); } catch { /* fine */ }
          setRole(next);
        } else if (response.status === 401 || response.status === 503) {
          // Not paired (or removed in Settings): the wall screen's own pairing screen.
          try { window.localStorage.removeItem(ROLE_KEY); } catch { /* fine */ }
          setRole("home");
        } else {
          setRole(current => current ?? "home");
        }
      } catch {
        // Offline: keep what it was.
        if (!cancelled) setRole(current => current ?? "home");
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), RECHECK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const onAsk = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("homehub:kiosk-role-check", onAsk);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("homehub:kiosk-role-check", onAsk);
    };
  }, []);

  if (role === null) return <BrandedSplash wall label="Getting the house ready…" />;
  // Photos on each screen come from its own kiosk route (the gym's: its own people's, while its workouts are open).
  return role === "workout"
    ? <AvatarSourceContext.Provider value="gym"><WorkoutScreen /></AvatarSourceContext.Provider>
    : <AvatarSourceContext.Provider value="kiosk"><Kiosk /></AvatarSourceContext.Provider>;
}
