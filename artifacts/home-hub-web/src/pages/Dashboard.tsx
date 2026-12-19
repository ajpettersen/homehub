import { Bone, CardBones, PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useGetDashboard,
  getGetDashboardQueryKey,
  useGetMe, getGetMeQueryKey, type HomeHubWebTab
} from "@workspace/api-client-react";
import { HomeThermostats } from "@/components/thermostats/Thermostats";
import { HomeToday } from "@/components/calendar/HomeToday";
import { type NeedsLookRow } from "@/components/activity/HomeActivity";
import { HomeForYou } from "@/components/home/HomeForYou";
import { HomeQuickActions } from "@/components/home/HomeQuickActions";
import { HomeCabinSecurity } from "@/components/security/CabinSecurity";
import { HomeRing } from "@/components/ring/Ring";
import { HomeVacuums } from "@/components/vacuum/Vacuums";
import { HomeRentalCleanings } from "@/components/rentals/HomeRentalCleanings";
import { AlertTriangle, Camera, Wrench } from "lucide-react";
import { dueHomeChecks, homeCheckStartHref } from "@/lib/homeCheck";
import { dueCheckText } from "@/lib/homeCheckRules";
import { getResolvedTimeZone } from "@/lib/dateOnly";

function greeting(hour: number, name?: string | null): string {
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  const firstName = name?.trim().split(/\s+/)[0];
  return firstName ? `Good ${part}, ${firstName}` : `Good ${part}`;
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
  // Homes whose photo check-up came due (parents only; the server answers nobody else).
  const canCheckHomes = me?.role === "family" && (!!me?.isAdmin || !!me?.linkedFamilyMemberId) && showMaintenance;
  const { data: homeChecksDue = [] } = useQuery({
    queryKey: ["home-checks-due"], queryFn: dueHomeChecks, enabled: canCheckHomes, retry: false, staleTime: 60_000,
  });
  if (isLoading) {
    // Home's own shape: the greeting, the quick actions, For you, then today.
    return (
      <PageSkeleton label="Loading Home…">
        <Bone className="h-8 w-64" />
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2].map(index => <Bone key={index} className="h-10 w-36 rounded-full" />)}
        </div>
        <div className="space-y-2"><Bone className="h-6 w-24" /><RowBones rows={3} /></div>
        <div className="space-y-2"><Bone className="h-6 w-24" /><CardBones lines={2} /></div>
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

  // Overdue maintenance waits in For you's "Needs a look" until it's done (its id is its "Not today" key).
  const overdue = showMaintenance ? dashboard.maintenanceOverdue : 0;
  const needsLook: NeedsLookRow[] = [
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
    })),
  ];
  const family = me?.role === "family";
  const parent = family && (!!me?.isAdmin || !!me?.linkedFamilyMemberId);

  // Calm and stripped down (owner, 2026-12-15): one line of greeting, quiet quick actions,
  // one "For you" list (what needs a parent, what's new, what isn't set up yet), today's
  // calendar, then the devices that are connected. Thermostat and tablet-heat alerts are
  // rows in For you now, not banners; the thermostat tiles stay (AJ sets the heat there).
  return (
    // From laptop width the column sits left and stops short of the corner where the
    // assistant's "Ask HomeHub" button floats (components/assistant/AssistantDock.tsx),
    // so no row's right end is ever under it.
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 lg:mx-0 lg:max-w-[min(56rem,calc(100%-10.5rem))]">
      <h1 className="font-serif text-2xl font-bold text-foreground sm:text-3xl">
        {greeting(new Date().getHours(), me?.linkedFamilyMemberName)}
      </h1>

      <HomeQuickActions grocery={showMeals} todos={showTodos} className="-mt-2" />

      {/* The HomeHub Assistant isn't a card here: on a computer it's the button in the
          bottom corner of every page (components/assistant/AssistantDock.tsx); on phones, the Ask tab. */}

      {family && me && <HomeForYou clerkId={me.clerkId} needsLook={needsLook} hatchVisible={tabOn("chores")} />}

      {family && <HomeToday />}

      {family && (
        <div className="flex flex-col gap-6 empty:hidden">
          <HomeRentalCleanings />
          {parent && <HomeCabinSecurity />}
          {parent && <HomeRing />}
          {parent && <HomeVacuums />}
          <HomeThermostats />
        </div>
      )}
    </div>
  );
}
