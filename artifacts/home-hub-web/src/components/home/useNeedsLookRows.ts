import { useQuery } from "@tanstack/react-query";
import { Camera, Wrench } from "lucide-react";
import {
  getGetDashboardQueryKey, getGetMeQueryKey, useGetDashboard, useGetMe, type HomeHubWebTab,
} from "@workspace/api-client-react";
import { type NeedsLookRow } from "@/components/activity/HomeActivity";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { dueHomeChecks, homeCheckStartHref } from "@/lib/homeCheck";
import { dueCheckText } from "@/lib/homeCheckRules";

export const HOME_CHECKS_DUE_KEY = ["home-checks-due"] as const;
export const HOME_SNOOZES_KEY = ["home-snoozes"] as const;

/**
 * Reads one of Home's own rows (seen, checked off or opened): it waits in
 * the Archive until its next daily come-back on this person's clock, 9 AM
 * (routes/homeSnoozes.ts, `read: true`; migration 0123).
 */
export async function readHomeRow(key: string): Promise<void> {
  const response = await fetch("/api/home/snoozes", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, read: true, timezone: getResolvedTimeZone() }),
  });
  if (!response.ok) throw new Error(`Read failed: ${response.status}`);
}

/**
 * Home's own "Needs a look" rows (not Activity items): overdue maintenance
 * from the dashboard, and homes due for their photo check (parents only).
 * Home lists them until they're read; the Archive lists them while they're
 * still true. Both read the same cached queries.
 */
export function useNeedsLookRows(): NeedsLookRow[] {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const tabOn = (tab: HomeHubWebTab) => !me?.visibleTabs || me.visibleTabs.includes(tab);
  const showMaintenance = tabOn("properties");
  const params = { timezone: getResolvedTimeZone() };
  const { data: dashboard } = useGetDashboard(params, {
    query: { queryKey: getGetDashboardQueryKey(params), retry: false, enabled: me?.role === "family" },
  });
  const canCheckHomes = me?.role === "family" && (!!me?.isAdmin || !!me?.linkedFamilyMemberId) && showMaintenance;
  const { data: homeChecksDue = [] } = useQuery({
    queryKey: HOME_CHECKS_DUE_KEY, queryFn: dueHomeChecks, enabled: canCheckHomes, retry: false, staleTime: 60_000,
  });
  if (me?.role !== "family" || !dashboard) return [];
  const overdue = showMaintenance ? dashboard.maintenanceOverdue : 0;
  return [
    ...(overdue > 0
      ? [{
          id: "maintenance-overdue",
          text: overdue === 1
            ? `${dashboard.upcomingMaintenance.find(task => task.isOverdue)?.title ?? "A maintenance job"} is overdue`
            : `${overdue} maintenance jobs are overdue`,
          link: "/tasks?view=maintenance",
          icon: Wrench,
        }]
      : []),
    // A home due for its check: for two weeks, or until the check is done (lib/homeCheckReminderRules.ts on the server).
    ...(canCheckHomes ? homeChecksDue : []).map(home => ({
      id: `home-check-due:${home.propertyId}`,
      text: dueCheckText(home.name),
      link: homeCheckStartHref(home.propertyId),
      icon: Camera,
      // Due, not overdue: red stays for what's late or broken.
      quiet: true,
      pushTag: `home-check-${home.propertyId}`,
    })),
  ];
}
