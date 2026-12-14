import { Bone, CardBones, HeadingBones, PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetDashboard,
  getGetDashboardQueryKey,
  useGetMe, getGetMeQueryKey, type HomeHubWebTab
} from "@workspace/api-client-react";
import { HomeThermostats } from "@/components/thermostats/Thermostats";
import { ThermostatAlertBanner } from "@/components/thermostats/ThermostatAlerts";
import { TabletHeatBanner } from "@/components/tablet/TabletHeat";
import { HomeToday } from "@/components/calendar/HomeToday";
import { HomeActivity, type NeedsLookRow } from "@/components/activity/HomeActivity";
import { HomeQuickActions } from "@/components/home/HomeQuickActions";
import { HomeCabinSecurity } from "@/components/security/CabinSecurity";
import { HomeRing } from "@/components/ring/Ring";
import { HomeRentalCleanings } from "@/components/rentals/HomeRentalCleanings";
import { AlertTriangle, Wrench } from "lucide-react";
import { getResolvedTimeZone } from "@/lib/dateOnly";

function greeting(hour: number, name?: string | null): string {
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  const firstName = name?.trim().split(/\s+/)[0];
  return firstName ? `Good ${part}, ${firstName}!` : `Good ${part}!`;
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  // Match the nav: sections for tabs the household turned off stay hidden here too.
  const tabOn = (tab: HomeHubWebTab) => !me?.visibleTabs || me.visibleTabs.includes(tab);
  const showMeals = tabOn("meals");
  const showTodos = tabOn("tasks");
  const showMaintenance = tabOn("properties");
  const dashboardParams = { timezone: getResolvedTimeZone() };
  const {
    data: dashboard,
    isLoading,
    isFetching,
    isError,
    refetch: retryDashboard,
  } = useGetDashboard(dashboardParams, { query: { queryKey: getGetDashboardQueryKey(dashboardParams), retry: false } });
  if (isLoading) {
    // Home's own shape: the greeting, the quick actions, Activity, then today.
    return (
      <PageSkeleton label="Loading Home…">
        <HeadingBones />
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2].map(index => <Bone key={index} className="h-11 w-40 rounded-xl" />)}
        </div>
        {/* Activity (who did what lately) */}
        <div className="space-y-3"><Bone className="h-6 w-28" /><RowBones rows={3} /></div>
        <div className="space-y-3"><Bone className="h-6 w-24" /><CardBones lines={2} /></div>
      </PageSkeleton>
    );
  }

  if (isError || !dashboard) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center rounded-3xl border-2 border-dashed border-destructive/30 bg-card px-5 py-12 text-center" role="alert">
        <AlertTriangle className="mb-3 h-10 w-10 text-destructive" />
        <h1 className="font-serif text-2xl font-bold">HomeHub couldn’t load</h1>
        <p className="mt-2 max-w-md text-sm text-muted-foreground">
          Check your connection and try again. Your household information is still safe.
        </p>
        <button
          type="button"
          onClick={() => {
            queryClient.resetQueries({ queryKey: getGetDashboardQueryKey() });
            void retryDashboard();
          }}
          disabled={isFetching}
          className="mt-5 min-h-[44px] rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {isFetching ? "Trying again..." : "Try again"}
        </button>
      </div>
    );
  }

  // Overdue maintenance waits under Activity's "Needs a look" until it's done.
  const overdue = showMaintenance ? dashboard.maintenanceOverdue : 0;
  const needsLook: NeedsLookRow[] = overdue > 0
    ? [{
        id: "maintenance-overdue",
        text: overdue === 1
          ? `${dashboard.upcomingMaintenance.find(task => task.isOverdue)?.title ?? "A maintenance job"} is overdue`
          : `${overdue} maintenance jobs are overdue`,
        link: "/tasks?view=maintenance",
        icon: Wrench,
      }]
    : [];

  return (
    <div className="flex flex-col space-y-8">
      <div>
        <h1 className="text-4xl font-serif font-bold text-foreground mb-2">
          {greeting(new Date().getHours(), me?.linkedFamilyMemberName)}
        </h1>
        <p className="text-muted-foreground text-lg">Here's what's happening around the house today.</p>
      </div>

      {/* Quick actions: make lists without leaving Home (owner, 2026-12-14). */}
      <HomeQuickActions grocery={showMeals} todos={showTodos} className="order-1" />

      {/* The HomeHub Assistant isn't a card here any more: on a computer it's the button in the
          bottom corner of every page (components/assistant/AssistantDock.tsx); on phones, the Ask tab. */}

      {/* Who did what lately (chores, groceries, meals…); family accounts only. */}
      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <ThermostatAlertBanner className="order-first" />}
      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <TabletHeatBanner className="order-first" />}
      {me?.role === "family" && <HomeRentalCleanings className="order-2" />}
      {me?.role === "family" && <HomeActivity className="order-3" needsLook={needsLook} />}

      {me?.role === "family" && <HomeToday className="order-3" />}

      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <HomeCabinSecurity className="order-3" />}
      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <HomeRing className="order-3" />}
      {me?.role === "family" && <HomeThermostats className="order-3" />}

    </div>
  );
}
