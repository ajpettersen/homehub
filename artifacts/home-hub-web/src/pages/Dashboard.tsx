import { Bone, CardBones, HeadingBones, PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetDashboard,
  getGetDashboardQueryKey,
  useGetMe, getGetMeQueryKey, type HomeHubWebTab
} from "@workspace/api-client-react";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { HomeWeek } from "@/components/calendar/HomeWeek";
import { HomeActivity } from "@/components/activity/HomeActivity";
import { HomeGlance, HomeHouse, HomeMeals, HomeTodo } from "@/components/home/HomeParts";
import { CheckCircle2, Clock, Utensils, AlertTriangle, CheckSquare } from "lucide-react";
import { formatDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { usePreferences } from "@/context/PreferencesContext";
import { HouseholdChat } from "@/components/assistant/HouseholdChat";

function greeting(hour: number, name?: string | null): string {
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  const firstName = name?.trim().split(/\s+/)[0];
  return firstName ? `Good ${part}, ${firstName}!` : `Good ${part}!`;
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const { preferences } = usePreferences();
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  // Match the nav: sections for tabs the household turned off stay hidden here too.
  const tabOn = (tab: HomeHubWebTab) => !me?.visibleTabs || me.visibleTabs.includes(tab);
  const showChores = tabOn("chores");
  const showMeals = tabOn("meals");
  const showTodos = tabOn("tasks");
  const showMaintenance = tabOn("properties");
  const showTasksArea = showTodos || showMaintenance;
  const summaryCardCount = [showChores, showMeals, showTasksArea].filter(Boolean).length;
  const dashboardParams = { timezone: getResolvedTimeZone() };
  const {
    data: dashboard,
    isLoading,
    isFetching,
    isError,
    refetch: retryDashboard,
  } = useGetDashboard(dashboardParams, { query: { queryKey: getGetDashboardQueryKey(dashboardParams), retry: false } });
  if (isLoading) {
    // Home's own shape: the greeting, the three summary cards (side by side on a phone too), then the sections.
    return (
      <PageSkeleton label="Loading Home…">
        <HeadingBones />
        <div className="grid grid-cols-3 gap-3 sm:gap-4">
          {[0, 1, 2].map(index => (
            <div key={index} className="rounded-2xl border border-border bg-card p-3 shadow-sm sm:p-4 lg:p-6">
              <Bone className="mb-3 h-3 w-2/3" />
              <Bone className="h-9 w-10 sm:h-11 sm:w-12" />
            </div>
          ))}
        </div>
        <CardBones lines={1} className="hidden md:block" />
        {/* Activity (who did what lately) */}
        <div className="space-y-3"><Bone className="h-6 w-28" /><RowBones rows={3} /></div>
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-3"><Bone className="h-6 w-36" /><CardBones lines={1} /><CardBones lines={1} /></div>
          <div className="space-y-3"><Bone className="h-6 w-44" /><RowBones rows={3} /></div>
        </div>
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

  const family = me?.role === "family";
  const showSecurity = family && (me.isAdmin || !!me.linkedFamilyMemberId);
  const assistantFirst = preferences.tabs.home.focus === "assistant";
  const todayLabel = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  // Phones: one column, the day first (calendar, meals), then what happened, then the rest.
  // Desktop: the week across the top; below it the day on the left and the household on the right.
  return (
    <div className="flex flex-col gap-6 lg:gap-8">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{todayLabel}</p>
          <h1 className="font-serif text-3xl font-semibold leading-tight text-foreground sm:text-4xl">
            {greeting(new Date().getHours(), me?.linkedFamilyMemberName)}
          </h1>
        </div>
      </header>

      <div className={`flex flex-col gap-6 lg:gap-8 ${assistantFirst ? "" : ""}`}>
        {/* HomeHub Assistant: desktop only (phones have the Ask tab). */}
        <div className={`hidden md:block ${assistantFirst ? "order-1" : "order-3"}`}>
          <HouseholdChat defaultExpanded={assistantFirst} />
        </div>

        <div className="order-2">
          <HomeGlance dashboard={dashboard} showChores={showChores} showMeals={showMeals} showTodos={showTodos} showMaintenance={showMaintenance} />
        </div>

        {family && <HomeWeek className="order-4" />}

        <div className="order-5 grid gap-6 lg:grid-cols-2 lg:gap-8">
          <div className="flex flex-col gap-6 lg:gap-8">
            {showMeals && <HomeMeals meals={dashboard.todaysMeals} />}
            {/* Phones put Activity here, between the day and the chores of the house. */}
            {family && <HomeActivity className="lg:hidden" shownAtFirst={3} />}
            <HomeTodo dashboard={dashboard} showTodos={showTodos} showMaintenance={showMaintenance} />
          </div>
          <div className="flex flex-col gap-6 lg:gap-8">
            {family && <HomeActivity className="hidden lg:block" shownAtFirst={5} />}
            {family && <HomeHouse showSecurity={showSecurity} />}
          </div>
        </div>
      </div>
    </div>
  );
}
