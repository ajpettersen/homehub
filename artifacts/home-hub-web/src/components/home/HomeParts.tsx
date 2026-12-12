import type { ReactNode } from "react";
import { Link } from "wouter";
import type { DashboardSummary } from "@workspace/api-client-react";
import { AlertTriangle, CheckCircle2, CheckSquare, ChevronRight, Clock, Droplets, House, ShieldAlert, ShieldCheck, ShieldOff, Utensils, Wrench } from "lucide-react";
import { formatDateOnly } from "@/lib/dateOnly";
import { STATE_LABEL, URGENT, useCabinSecurity } from "@/components/security/CabinSecurity";
import { targetLabel, useThermostats } from "@/components/thermostats/Thermostats";

/**
 * Home's building blocks (pages/Dashboard.tsx). One heading style, one card
 * style, light type: Home reads as one page, not a stack of different cards.
 */

/** A section's heading: a small tinted icon, a serif title, and an optional link on the right. */
export function HomeSectionHeading({ id, icon, title, extra, action }: { id?: string; icon: ReactNode; title: ReactNode; extra?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-2">
      <h2 id={id} className="flex min-w-0 items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary [&_svg]:h-4 [&_svg]:w-4" aria-hidden>{icon}</span>
        <span className="truncate font-serif text-xl font-semibold text-foreground">{title}</span>
      </h2>
      {extra}
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  );
}

/** "Calendar ›": a section's link to its full page. */
export function HomeSectionLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex min-h-9 items-center gap-0.5 rounded-xl px-2 text-sm font-medium text-primary hover:bg-primary/10">
      {children} <ChevronRight className="h-4 w-4" />
    </Link>
  );
}

export const HOME_CARD = "overflow-hidden rounded-2xl border border-border bg-card shadow-sm";

// ── Glance: three small tiles (chores, meals, to-dos), the page's shortcuts ──

type Tone = "primary" | "secondary" | "accent";
const TONE: Record<Tone, { tile: string; icon: string; number: string }> = {
  primary: { tile: "bg-primary/10 border-primary/15", icon: "bg-primary/15 text-primary", number: "text-primary" },
  secondary: { tile: "bg-secondary border-secondary", icon: "bg-background/60 text-secondary-foreground", number: "text-secondary-foreground" },
  accent: { tile: "bg-accent/30 border-accent/40", icon: "bg-background/60 text-accent-foreground", number: "text-accent-foreground" },
};

function GlanceTile({ href, tone, icon, count, label, note }: { href: string; tone: Tone; icon: ReactNode; count: number; label: string; note?: string | null }) {
  const t = TONE[tone];
  return (
    <Link href={href} className={`group flex min-h-[4.5rem] items-center gap-3 rounded-2xl border px-3 py-2.5 transition-colors hover:brightness-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:px-4 ${t.tile}`}>
      <span className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-full sm:flex [&_svg]:h-[18px] [&_svg]:w-[18px] ${t.icon}`} aria-hidden>{icon}</span>
      <span className="min-w-0">
        <span className={`block font-serif text-2xl font-semibold leading-none sm:text-3xl ${t.number}`}>{count}</span>
        <span className="mt-1 block truncate text-xs font-medium text-foreground/75">{label}</span>
        {note && <span className="mt-0.5 flex items-center gap-1 truncate text-[11px] font-medium text-destructive"><AlertTriangle className="h-3 w-3 shrink-0" />{note}</span>}
      </span>
    </Link>
  );
}

export function HomeGlance({ dashboard, showChores, showMeals, showTodos, showMaintenance }: {
  dashboard: DashboardSummary; showChores: boolean; showMeals: boolean; showTodos: boolean; showMaintenance: boolean;
}) {
  const showTasks = showTodos || showMaintenance;
  const count = [showChores, showMeals, showTasks].filter(Boolean).length;
  if (count === 0) return null;
  const tasks = (showTodos ? dashboard.activeTodoItems : 0) + (showMaintenance ? dashboard.maintenanceDueSoon : 0);
  return (
    <div className={`grid gap-2.5 sm:gap-3 ${count === 3 ? "grid-cols-3" : count === 2 ? "grid-cols-2" : "grid-cols-1"}`}>
      {showChores && <GlanceTile href="/chores" tone="primary" icon={<CheckCircle2 />} count={dashboard.choresToday} label="Chores today" note={dashboard.choresOverdue > 0 ? `${dashboard.choresOverdue} overdue` : null} />}
      {showMeals && <GlanceTile href="/meals" tone="secondary" icon={<Utensils />} count={dashboard.todaysMeals.length} label={dashboard.todaysMeals.length === 1 ? "Meal planned" : "Meals planned"} />}
      {showTasks && <GlanceTile href={showTodos ? "/tasks" : "/tasks?view=maintenance"} tone="accent" icon={<CheckSquare />} count={tasks} label={showTodos ? "To-dos" : "Maintenance"} note={showMaintenance && dashboard.maintenanceOverdue > 0 ? `${dashboard.maintenanceOverdue} overdue` : null} />}
    </div>
  );
}

// ── Today's meals: one card, a row per meal ──

const MEAL_ORDER = ["breakfast", "lunch", "dinner", "snack"];

export function HomeMeals({ meals, className = "" }: { meals: DashboardSummary["todaysMeals"]; className?: string }) {
  const sorted = [...meals].sort((a, b) => MEAL_ORDER.indexOf(a.mealType) - MEAL_ORDER.indexOf(b.mealType));
  return (
    <section className={`space-y-2.5 ${className}`} aria-labelledby="home-meals-heading">
      <HomeSectionHeading id="home-meals-heading" icon={<Utensils />} title="Today's meals" action={<HomeSectionLink href="/meals">Meals</HomeSectionLink>} />
      {sorted.length === 0 ? (
        <Link href="/meals" className="block rounded-2xl border-2 border-dashed border-border px-4 py-5 text-center hover:border-primary/40 hover:bg-primary/5">
          <p className="text-sm text-muted-foreground">Nothing planned for today yet.</p>
          <p className="mt-1 text-xs font-medium text-primary">Plan a meal →</p>
        </Link>
      ) : (
        <Link href="/meals" className={`block ${HOME_CARD} hover:border-primary/30`}>
          <ul className="divide-y divide-border">
            {sorted.map(meal => (
              <li key={meal.id} className="flex min-h-12 items-center gap-3 px-4 py-2">
                <span className="w-[4.5rem] shrink-0 text-xs font-medium capitalize text-secondary-foreground">
                  <span className="rounded-full bg-secondary px-2 py-0.5">{meal.mealType}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium text-foreground">{meal.meal}</span>
                  {meal.notes && <span className="block truncate text-xs text-muted-foreground">{meal.notes}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Link>
      )}
    </section>
  );
}

// ── To do: the to-do lists and maintenance coming up, in one card ──

export function HomeTodo({ dashboard, showTodos, showMaintenance, className = "" }: { dashboard: DashboardSummary; showTodos: boolean; showMaintenance: boolean; className?: string }) {
  if (!showTodos && !showMaintenance) return null;
  const tasks = showMaintenance ? dashboard.upcomingMaintenance : [];
  return (
    <section className={`space-y-2.5 ${className}`} aria-labelledby="home-todo-heading">
      <HomeSectionHeading id="home-todo-heading" icon={<CheckSquare />} title={showTodos ? "To do" : "Maintenance"} action={<HomeSectionLink href={showTodos ? "/tasks" : "/tasks?view=maintenance"}>Tasks</HomeSectionLink>} />
      <div className={HOME_CARD}>
        <ul className="divide-y divide-border">
          {showTodos && (
            <li>
              <Link href="/tasks?view=todos" className="flex min-h-12 items-center gap-3 px-4 py-2 hover:bg-muted/50">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/30 text-accent-foreground"><CheckSquare className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1 text-[15px] text-foreground">
                  {dashboard.activeTodoItems === 0 ? "All caught up on to-dos" : <><span className="font-medium">{dashboard.activeTodoItems}</span> open on your lists</>}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          )}
          {tasks.map(task => (
            <li key={task.id}>
              <Link href="/tasks?view=maintenance" className="flex min-h-12 items-center gap-3 px-4 py-2 hover:bg-muted/50">
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${task.isOverdue ? "bg-destructive/10 text-destructive" : "bg-orange-500/10 text-orange-600 dark:text-orange-300"}`}><Wrench className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] text-foreground">{task.title}</span>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground"><Clock className="h-3 w-3" />{formatDateOnly(task.nextDueDate, "MMM d")} · {task.propertyName}</span>
                </span>
                {task.isOverdue && <span className="shrink-0 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">Overdue</span>}
              </Link>
            </li>
          ))}
          {showMaintenance && tasks.length === 0 && (
            <li className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm text-muted-foreground">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600"><House className="h-4 w-4" /></span>
              House is in top shape
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

// ── House: the cabin's alarm and the thermostats as small tiles in one section ──

export function HomeHouse({ className = "", showSecurity }: { className?: string; showSecurity: boolean }) {
  const { snapshot: security } = useCabinSecurity();
  const { snapshot: thermostats } = useThermostats();
  const systems = showSecurity && security?.connected ? security.systems : [];
  const securityProblem = showSecurity && security?.connected ? security.problemMessage : null;
  const thermostatOn = thermostats?.providers.some(p => p.connected) ?? false;
  const readings = thermostatOn ? thermostats!.thermostats : [];
  const thermostatProblems = thermostatOn ? thermostats!.providers.flatMap(p => (p.problemMessage ? [p.problemMessage] : [])) : [];
  const problems = [securityProblem, ...thermostatProblems].filter((p): p is string => !!p);
  if (systems.length === 0 && readings.length === 0 && problems.length === 0) return null;
  return (
    <section className={`space-y-2.5 ${className}`} aria-labelledby="home-house-heading" data-testid="home-house">
      <HomeSectionHeading id="home-house-heading" icon={<House />} title="House" action={<HomeSectionLink href="/settings?section=thermostats">Settings</HomeSectionLink>} />
      <div className="grid grid-cols-2 gap-2.5 [&>*:last-child:nth-child(odd)]:col-span-2">
        {systems.map((system, index) => {
          const urgent = system.alarming || system.alerts.some(alert => URGENT.has(alert.kind));
          const armed = system.state === "home" || system.state === "away";
          const Icon = urgent ? ShieldAlert : armed ? ShieldCheck : ShieldOff;
          return (
            <div key={`s${index}`} className={`rounded-2xl border p-3 shadow-sm ${urgent ? "border-destructive/50 bg-destructive/10" : "border-border bg-card"}`} role={urgent ? "alert" : undefined} data-testid="security-system">
              <p className="truncate text-xs text-muted-foreground">{system.place} alarm</p>
              <p className={`mt-1 flex items-center gap-1.5 text-[15px] font-medium ${urgent ? "text-destructive" : "text-foreground"}`}>
                <Icon className={`h-4 w-4 shrink-0 ${urgent ? "" : armed ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`} />
                <span className="truncate">{STATE_LABEL[system.state].replace("Armed: ", "Armed · ")}</span>
              </p>
              {system.alerts.length > 0
                ? <p className="mt-0.5 truncate text-xs text-destructive">{system.alerts.length} alert{system.alerts.length === 1 ? "" : "s"}</p>
                : system.temperatures[0] && <p className="mt-0.5 truncate text-xs text-muted-foreground">{system.temperatures[0].name} {system.temperatures[0].degrees}°F</p>}
            </div>
          );
        })}
        {readings.map((reading, index) => (
          <div key={`t${index}`} className="rounded-2xl border border-border bg-card p-3 shadow-sm" data-testid="thermostat-tile">
            <p className="truncate text-xs text-muted-foreground">{reading.place === reading.name ? reading.place : `${reading.place} · ${reading.name}`}</p>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="font-serif text-2xl font-semibold leading-none text-foreground">{reading.temperature === null ? "–" : `${Math.round(reading.temperature)}°`}</span>
              {reading.humidity !== null && <span className="flex items-center gap-0.5 text-xs text-muted-foreground"><Droplets className="h-3 w-3" />{reading.humidity}%</span>}
            </p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{reading.online ? targetLabel(reading) : "Offline"}</p>
          </div>
        ))}
      </div>
      {problems.map((problem, index) => (
        <p key={index} className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300" role="status">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{problem}
        </p>
      ))}
    </section>
  );
}
