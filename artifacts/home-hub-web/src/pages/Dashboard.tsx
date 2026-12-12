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
import { HomeThermostats } from "@/components/thermostats/Thermostats";
import { ThermostatAlertBanner } from "@/components/thermostats/ThermostatAlerts";
import { HomeWeek } from "@/components/calendar/HomeWeek";
import { HomeActivity } from "@/components/activity/HomeActivity";
import { HomeCabinSecurity } from "@/components/security/CabinSecurity";
import { HomeRing } from "@/components/ring/Ring";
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

  return (
    <div className="flex flex-col space-y-8">
      <div>
        <h1 className="text-4xl font-serif font-bold text-foreground mb-2">
          {greeting(new Date().getHours(), me?.linkedFamilyMemberName)}
        </h1>
        <p className="text-muted-foreground text-lg">Here's what's happening around the house today.</p>
      </div>

      {/* Summary cards */}
      {summaryCardCount > 0 && <div className={`grid ${summaryCardCount === 3 ? "grid-cols-3" : summaryCardCount === 2 ? "grid-cols-2" : "grid-cols-1"} gap-3 lg:gap-6 ${preferences.tabs.home.focus === "assistant" ? "order-2" : "order-1"}`}>
        {showChores && <Link href="/chores" className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
          <Card className="bg-primary/10 border-primary/20 shadow-sm relative overflow-hidden transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer">
            <div className="absolute -right-4 -top-4 opacity-10"><CheckCircle2 className="h-20 w-20 lg:h-32 lg:w-32" /></div>
            <CardHeader className="p-3 pb-1 sm:p-4 sm:pb-2 lg:p-6 lg:pb-2">
              <CardTitle className="text-primary text-[11px] leading-tight sm:text-xs lg:text-sm uppercase tracking-wider font-sans">Chores Due Today</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-4 sm:pt-0 lg:p-6 lg:pt-0">
              <div className="text-3xl sm:text-4xl lg:text-5xl font-serif font-bold text-primary">{dashboard.choresToday}</div>
              {dashboard.choresOverdue > 0 && (
                <p className="text-xs lg:text-sm font-medium text-destructive mt-1 lg:mt-2 flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 lg:h-4 lg:w-4" /> {dashboard.choresOverdue} overdue
                </p>
              )}
              <p className="hidden sm:block text-xs font-semibold text-primary/70 mt-3">View chores →</p>
            </CardContent>
          </Card>
        </Link>}

        {showMeals && <Link href="/meals" className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
          <Card className="bg-secondary text-secondary-foreground border-secondary shadow-sm relative overflow-hidden transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer">
            <div className="absolute -right-4 -top-4 opacity-10"><Utensils className="h-20 w-20 lg:h-32 lg:w-32" /></div>
            <CardHeader className="p-3 pb-1 sm:p-4 sm:pb-2 lg:p-6 lg:pb-2">
              <CardTitle className="text-secondary-foreground text-[11px] leading-tight sm:text-xs lg:text-sm uppercase tracking-wider font-sans">Today's Meals</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-4 sm:pt-0 lg:p-6 lg:pt-0">
              <div className="text-3xl sm:text-4xl lg:text-5xl font-serif font-bold text-secondary-foreground">{dashboard.todaysMeals.length}</div>
              <p className="hidden sm:block text-xs font-semibold text-secondary-foreground/85 mt-3">Open meal plan →</p>
            </CardContent>
          </Card>
        </Link>}

        {showTasksArea && <Link href={showTodos ? "/tasks" : "/tasks?view=maintenance"} className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
          <Card className="bg-accent/20 border-accent/30 shadow-sm relative overflow-hidden transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer">
            <div className="absolute -right-4 -top-4 opacity-10 text-accent-foreground"><CheckSquare className="h-20 w-20 lg:h-32 lg:w-32" /></div>
            <CardHeader className="p-3 pb-1 sm:p-4 sm:pb-2 lg:p-6 lg:pb-2">
              <CardTitle className="text-accent-foreground text-[11px] leading-tight sm:text-xs lg:text-sm uppercase tracking-wider font-sans">{showTodos ? "Tasks" : "Maintenance"}</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-4 sm:pt-0 lg:p-6 lg:pt-0">
              <div className="flex items-baseline gap-2">
                <div className="text-3xl sm:text-4xl lg:text-5xl font-serif font-bold text-accent-foreground">{(showTodos ? dashboard.activeTodoItems : 0) + (showMaintenance ? dashboard.maintenanceDueSoon : 0)}</div>
              </div>
              {showMaintenance && dashboard.maintenanceOverdue > 0 && (
                <p className="text-xs lg:text-sm font-medium text-destructive mt-1 lg:mt-2 flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 lg:h-4 lg:w-4" /> {dashboard.maintenanceOverdue} maintenance overdue
                </p>
              )}
              <p className="hidden sm:block text-xs font-semibold text-accent-foreground/70 mt-3">
                {showTodos && showMaintenance ? "View to-dos and maintenance →" : showTodos ? "View to-dos →" : "View maintenance →"}
              </p>
            </CardContent>
          </Card>
        </Link>}
      </div>}

      {/* HomeHub Assistant. On phones it's its own tab (Ask, pages/Assistant.tsx) instead, out of the way of Home. */}
      <div className={`hidden md:block ${preferences.tabs.home.focus === "assistant" ? "order-1" : "order-2"}`}>
        <HouseholdChat defaultExpanded={preferences.tabs.home.focus === "assistant"} />
      </div>

      {/* Who did what lately (chores, groceries, meals…); family accounts only. */}
      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <ThermostatAlertBanner className="order-first" />}
      {me?.role === "family" && <HomeActivity className="order-3" />}

      {me?.role === "family" && <HomeWeek className="order-3" />}

      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <HomeCabinSecurity className="order-3" />}
      {me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId) && <HomeRing className="order-3" />}
      {me?.role === "family" && <HomeThermostats className="order-3" />}

      {/* Main content */}
      {(showMeals || showTasksArea) && <div className={`order-3 grid grid-cols-1 ${showMeals && showTasksArea ? "lg:grid-cols-2" : ""} gap-8`}>
        {showMeals && <div className="space-y-6">
          <h2 className="text-2xl font-serif font-semibold border-b-2 border-border pb-2 inline-block">On the Menu</h2>
          {dashboard.todaysMeals.length === 0 ? (
            <Link href="/meals" className="block p-6 border-2 border-dashed border-border rounded-2xl text-center hover:border-primary/50 hover:bg-primary/5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <p className="text-muted-foreground">Nothing planned for today yet.</p>
              <p className="text-xs font-semibold text-primary mt-2">Plan a meal →</p>
            </Link>
          ) : (
            <div className="space-y-4">
              {dashboard.todaysMeals.map(meal => (
                <Link key={meal.id} href="/meals" className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                  <Card className="border-l-4 border-l-secondary transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer">
                  <CardContent className="p-4 flex justify-between items-center">
                    <div>
                      <Badge variant="outline" className="mb-2 bg-secondary text-secondary-foreground border-secondary">{meal.mealType}</Badge>
                      <h3 className="font-semibold text-lg">{meal.meal}</h3>
                      {meal.notes && <p className="text-sm text-muted-foreground mt-1">{meal.notes}</p>}
                    </div>
                  </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </div>}

        {showTasksArea && <div className="space-y-6">
          <h2 className="text-2xl font-serif font-semibold border-b-2 border-border pb-2 inline-block">
            {showTodos && showMaintenance ? "Tasks & Maintenance" : showTodos ? "Tasks" : "Maintenance"}
          </h2>

          {showTodos && <Link href="/tasks?view=todos" className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 mb-6">
            <Card className="border-l-4 border-l-accent transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer bg-accent/5 border-border">
              <CardContent className="p-4 flex items-center gap-4">
                <div className="flex-1">
                  <h3 className="font-semibold text-lg leading-tight">General To-dos</h3>
                  <p className="text-sm text-muted-foreground mt-1">
                    {dashboard.activeTodoItems === 0
                      ? "All caught up on your to-do lists."
                      : `${dashboard.activeTodoItems} active task${dashboard.activeTodoItems === 1 ? '' : 's'} across your lists`}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-full bg-accent/20 flex items-center justify-center shrink-0">
                  <CheckSquare className="text-accent-foreground w-5 h-5" />
                </div>
              </CardContent>
            </Card>
          </Link>}

          {!showMaintenance ? null : dashboard.upcomingMaintenance.length === 0 ? (
            <Link href="/tasks?view=maintenance" className="block p-6 border-2 border-dashed border-border rounded-2xl text-center hover:border-primary/50 hover:bg-primary/5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <p className="text-muted-foreground">House is in top shape!</p>
              <p className="text-xs font-semibold text-primary mt-2">View property maintenance →</p>
            </Link>
          ) : (
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Property Maintenance</h3>
              {dashboard.upcomingMaintenance.map(task => (
                <Link key={task.id} href="/tasks?view=maintenance" className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                  <Card className={`border-l-4 ${task.isOverdue ? "border-l-destructive" : "border-l-orange-500"} transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer border-border`}>
                  <CardContent className="p-4">
                    <div className="flex justify-between items-start mb-2">
                      <h3 className="font-semibold text-lg leading-tight">{task.title}</h3>

                      {task.isOverdue && <Badge variant="destructive" className="ml-2 whitespace-nowrap text-[10px]">Overdue</Badge>}
                    </div>
                    <div className="flex gap-4 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> Due: {formatDateOnly(task.nextDueDate, "MMM d")}</span>
                      <span className="flex items-center gap-1 text-primary">{task.propertyName}</span>
                    </div>
                  </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </div>}
      </div>}
    </div>
  );
}
