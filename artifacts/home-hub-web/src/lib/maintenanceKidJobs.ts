// Kids' home jobs (Maintenance → a task → "Kids can do this"). Server:
// routes/maintenanceKidJobs.ts, lib/maintenanceKidJobs.ts (migration 0147).
// Parents only: everyone else gets nothing, and the control isn't shown.
import { useCallback, useEffect, useState } from "react";

export interface KidJob {
  taskId: string;
  points: number;
  /** One kid, or null for any kid. */
  memberId: string | null;
  /** A kid did it and it's waiting for a parent in Kids → Chores. */
  waiting: boolean;
  waitingMemberId: string | null;
}

export class KidJobApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function kidJobsApi<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: init?.method ?? "GET",
    cache: "no-store",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (!response.ok) throw new KidJobApiError(data.error ?? "Something went wrong. Try again.", response.status, data.code);
  return data as T;
}

/** Stars a parent can pick quickly; any whole number 0–1000 can be typed. */
export const KID_JOB_STAR_CHOICES = [5, 10, 20, 50] as const;

/** The household's kids' jobs by task id, loaded only for a parent (`enabled`). */
export function useKidJobs(enabled: boolean) {
  const [jobs, setJobs] = useState<Map<string, KidJob> | null>(null);
  const [notReady, setNotReady] = useState(false);
  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const data = await kidJobsApi<{ jobs: KidJob[] }>("/maintenance-kid-jobs");
      setJobs(new Map(data.jobs.map(job => [job.taskId, job])));
      setNotReady(false);
    } catch (err) {
      if (err instanceof KidJobApiError && err.code === "not_ready") setNotReady(true);
      // Anything else: the control stays hidden rather than showing a wrong state.
    }
  }, [enabled]);
  useEffect(() => { void reload(); }, [reload]);
  return { jobs, notReady, reload };
}
