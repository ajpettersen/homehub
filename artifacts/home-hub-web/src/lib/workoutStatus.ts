import { useQuery } from "@tanstack/react-query";

// Whether the signed-in person takes part in any workout. Workouts stays out
// of the nav until they do (survey, 2026-12-15): Settings → Notifications and
// the page itself ("Add a workout") are the ways in until then.
export const WORKOUT_STATUS_KEY = ["workout-status"] as const;

async function readWorkoutStatus(): Promise<{ mine: boolean }> {
  const response = await fetch("/api/workout-status", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(`workout status ${response.status}`);
  const body = await response.json() as { mine?: unknown };
  return { mine: body.mine === true };
}

/** null while unknown (loading or failed): callers then keep Workouts showing. */
export function useHasOwnWorkouts(enabled = true): boolean | null {
  const { data } = useQuery({ queryKey: WORKOUT_STATUS_KEY, queryFn: readWorkoutStatus, enabled, retry: false, staleTime: 60_000 });
  return data ? data.mine : null;
}
