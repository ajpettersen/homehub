import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, ChevronRight, Home, Loader2, Monitor, Smile } from "lucide-react";
import {
  useCreateFamilyMember, useCreateProperty, useGetFamilyMembers, useGetMe, useGetProperties,
  getGetFamilyMembersQueryKey, getGetMeQueryKey, getGetPropertiesQueryKey,
} from "@workspace/api-client-react";
import { PERSON_COLORS } from "@/lib/personColors";
import { settingsLink } from "@/lib/settingsLinks";
import { START_STEPS, ageOn, freeColor, isStartStep, nextStep, openingStep, stepState, type StartFacts, type StartStep, type StepState } from "@/lib/startHere";
import { NativeSelect } from "@/components/ui/native-select";

// Start here (survey, 2026-12-15): one guided pass over the first things to
// set up: your home, the kids with their ages (then the chores quick setup),
// calendar links and the wall screen. Every step can be skipped; the page
// stays in Settings → Advanced → Start here. Steps that live elsewhere link
// to their own place rather than copying it.

const STEP_INFO: Record<StartStep, { title: string; icon: typeof Home }> = {
  home: { title: "Your home", icon: Home },
  kids: { title: "Kids and their ages", icon: Smile },
  calendars: { title: "Family calendars", icon: CalendarDays },
  wall: { title: "The wall screen", icon: Monitor },
};

async function count(url: string, key: "calendars" | "screens"): Promise<number> {
  const response = await fetch(url, { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  const body = await response.json() as Record<string, unknown>;
  const list = body[key];
  return Array.isArray(list) ? list.length : 0;
}

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export default function StartHere() {
  const queryClient = useQueryClient();
  const [location, setLocation] = useLocation();
  const asked = new URLSearchParams(useSearch()).get("step");
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const { data: properties } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const isAdmin = me?.role === "family" && !!me?.isAdmin;
  const canAdd = me?.role === "family" && !!me?.linkedFamilyMemberId;
  const calendars = useQuery({ queryKey: ["start-here", "calendars"], queryFn: () => count("/api/household/kiosk-feeds", "calendars"), enabled: isAdmin, retry: false });
  const screens = useQuery({ queryKey: ["start-here", "screens"], queryFn: () => count("/api/household/kiosk-screens", "screens"), enabled: isAdmin, retry: false });

  const kids = (members ?? []).filter(member => member.role === "child");
  const facts: StartFacts = {
    homes: properties?.length ?? 0,
    kids,
    calendars: isAdmin && calendars.isSuccess ? calendars.data : null,
    screens: isAdmin && screens.isSuccess ? screens.data : null,
  };
  const loaded = !!me && !!properties && !!members;
  // The step opened once everything has loaded; after that the address decides.
  const [opened, setOpened] = useState<StartStep | null>(null);
  useEffect(() => {
    if (loaded && !opened) setOpened(openingStep(asked, facts));
  }, [loaded, opened, asked, facts]);
  const step: StartStep = isStartStep(asked) ? asked : opened ?? "home";
  const go = (next: StartStep | null) => {
    if (next) setLocation(`${location}?step=${next}`);
    else setLocation("/");
  };

  if (!loaded) {
    return <div className="flex flex-1 items-center justify-center p-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }
  const following = nextStep(step);

  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 animate-in fade-in duration-500" data-testid="start-here">
      <header>
        <h1 className="font-serif text-3xl font-bold tracking-tight text-foreground sm:text-4xl">Start here</h1>
        <p className="mt-1 text-sm font-medium text-muted-foreground">Four things that make HomeHub useful. Skip any of them; this page stays in Settings → Advanced.</p>
      </header>

      <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Steps">
        {START_STEPS.map((id, index) => {
          const info = STEP_INFO[id];
          const state = stepState(id, facts);
          const active = id === step;
          return (
            <li key={id} className="min-w-0">
              <button type="button" onClick={() => go(id)} aria-current={active ? "step" : undefined}
                className={`flex min-h-12 w-full min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm font-bold transition-colors ${active ? "border-primary bg-primary/10 text-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground"}`}>
                <StepMark state={state} number={index + 1} />
                <span className="min-w-0 leading-tight">{info.title}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <section className="rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6" aria-labelledby="start-step-title">
        <h2 id="start-step-title" className="flex items-center gap-2 font-serif text-2xl font-bold text-foreground">
          {(() => { const Icon = STEP_INFO[step].icon; return <Icon className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />; })()}
          {STEP_INFO[step].title}
        </h2>
        <div className="mt-4">
          {step === "home" && <HomeStep homes={properties ?? []} canAdd={canAdd} onAdded={() => queryClient.invalidateQueries({ queryKey: getGetPropertiesQueryKey() })} />}
          {step === "kids" && <KidsStep kids={kids} canAdd={canAdd} colors={(members ?? []).map(member => member.color)} onAdded={() => queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() })} />}
          {step === "calendars" && <CalendarsStep count={facts.calendars} isAdmin={isAdmin} />}
          {step === "wall" && <WallStep count={facts.screens} isAdmin={isAdmin} />}
        </div>
        <div className="mt-6 flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-end">
          <button type="button" onClick={() => go(following)} className="min-h-11 rounded-xl px-4 text-sm font-bold text-muted-foreground hover:bg-muted hover:text-foreground" data-testid="button-start-skip">
            {following ? "Skip for now" : "Finish later"}
          </button>
          <button type="button" onClick={() => go(following)} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-foreground px-5 text-sm font-bold text-background hover:bg-foreground/90" data-testid="button-start-next">
            {following ? <>Next: {STEP_INFO[following].title}<ChevronRight className="h-4 w-4" /></> : "Done"}
          </button>
        </div>
      </section>
    </main>
  );
}

function StepMark({ state, number }: { state: StepState; number: number }) {
  if (state === "done") {
    return <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground" aria-label="Done"><Check className="h-3.5 w-3.5" /></span>;
  }
  return <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border text-xs" aria-hidden="true">{number}</span>;
}

function Done({ children }: { children: ReactNode }) {
  return <p className="flex items-start gap-2 rounded-xl bg-primary/10 px-3 py-2 text-sm font-medium text-foreground"><Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span>{children}</span></p>;
}

const input = "min-h-11 w-full min-w-0 rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary";
const primary = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50";
const secondary = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-border px-4 text-sm font-bold text-foreground hover:bg-muted";

function HomeStep({ homes, canAdd, onAdded }: { homes: Array<{ id: string; name: string; type?: string | null }>; canAdd: boolean; onAdded: () => void }) {
  const create = useCreateProperty();
  const [name, setName] = useState(homes.length === 0 ? "Home" : "");
  const [type, setType] = useState<"house" | "cabin">("house");
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError("");
    create.mutate({ data: { name: name.trim(), type } }, {
      onSuccess: () => { setName(""); onAdded(); },
      onError: () => setError("That didn't save. Try again."),
    });
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Chores, maintenance and the shopping list belong to a home. Add a cabin too if you have one.</p>
      {homes.length > 0 && <Done>{homes.map(home => home.name).join(", ")}</Done>}
      {canAdd ? (
        <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="start-home-name">Home name</label>
          <input id="start-home-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder={homes.length ? "Add another (the cabin…)" : "Home"} className={input} />
          <label className="sr-only" htmlFor="start-home-type">Kind</label>
          <NativeSelect id="start-home-type" value={type} onChange={event => setType(event.target.value as "house" | "cabin")} className="w-full sm:w-36">
            <option value="house">House</option>
            <option value="cabin">Cabin</option>
          </NativeSelect>
          <button type="submit" disabled={create.isPending || !name.trim()} className={primary}>{create.isPending && <Loader2 className="h-4 w-4 animate-spin" />}Add</button>
        </form>
      ) : <p className="text-sm text-muted-foreground">A parent adds homes.</p>}
      {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      {homes.length > 0 && <Link href="/tasks?view=maintenance#properties" className="inline-block text-sm font-bold text-primary hover:underline">Edit homes and addresses</Link>}
    </div>
  );
}

function KidsStep({ kids, canAdd, colors, onAdded }: { kids: Array<{ id: string; name: string; birthDate?: string | null }>; canAdd: boolean; colors: Array<string | null | undefined>; onAdded: () => void }) {
  const create = useCreateFamilyMember();
  const [name, setName] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [error, setError] = useState("");
  const today = localToday();
  const missingAge = kids.filter(kid => !kid.birthDate);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError("");
    create.mutate({ data: { name: name.trim(), role: "child", color: freeColor(PERSON_COLORS.map(color => color.hex), colors), birthDate: birthDate || null } }, {
      onSuccess: () => { setName(""); setBirthDate(""); onAdded(); },
      onError: () => setError("That didn't save. Try again."),
    });
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Ages put kids in order and pick chores that fit them.</p>
      {kids.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {kids.map(kid => {
            const age = ageOn(kid.birthDate, today);
            return <li key={kid.id} className="rounded-full border border-border px-3 py-1.5 text-sm font-semibold">{kid.name}{age !== null ? `, ${age}` : <span className="font-normal text-muted-foreground"> · no birthday</span>}</li>;
          })}
        </ul>
      )}
      {missingAge.length > 0 && (
        <p className="text-sm text-muted-foreground">Add a birthday in <Link href={"/people?view=family#family-members"} className="font-bold text-primary hover:underline">Your family</Link> for {missingAge.map(kid => kid.name).join(", ")}.</p>
      )}
      {canAdd ? (
        <form onSubmit={submit} className="grid gap-2 sm:grid-cols-[1fr_11rem_auto]">
          <label className="sr-only" htmlFor="start-kid-name">First name</label>
          <input id="start-kid-name" value={name} onChange={event => setName(event.target.value)} maxLength={60} placeholder="First name" className={input} />
          <label className="sr-only" htmlFor="start-kid-birthday">Birthday</label>
          <input id="start-kid-birthday" type="date" value={birthDate} max={today} onChange={event => setBirthDate(event.target.value)} className={input} aria-describedby="start-kid-birthday-hint" />
          <p id="start-kid-birthday-hint" className="text-xs text-muted-foreground sm:order-last sm:col-span-3">Birthday is optional, but chores by age need it.</p>
          <button type="submit" disabled={create.isPending || !name.trim()} className={primary}>{create.isPending && <Loader2 className="h-4 w-4 animate-spin" />}Add kid</button>
        </form>
      ) : <p className="text-sm text-muted-foreground">A parent adds the kids.</p>}
      {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      {kids.length > 0 && canAdd && (
        <Link href="/home-setup?part=kids" className={secondary} data-testid="link-start-chores">Pick chores for each kid by age</Link>
      )}
    </div>
  );
}

function CalendarsStep({ count, isAdmin }: { count: number | null; isAdmin: boolean }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Paste each calendar's secret iCal link (Google, iCloud, Outlook, school). The Calendar page and the wall screen then show the family's week.</p>
      {count !== null && count > 0 && <Done>{count === 1 ? "1 calendar connected." : `${count} calendars connected.`}</Done>}
      {isAdmin
        ? <Link href={settingsLink("calendar", "calendars")} className={secondary}>{count ? "Add or change calendar links" : "Add calendar links"}</Link>
        : <p className="text-sm text-muted-foreground">A household admin adds calendar links in Settings → Calendars &amp; weather.</p>}
    </div>
  );
}

function WallStep({ count, isAdmin }: { count: number | null; isAdmin: boolean }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">A tablet in the kitchen shows today, chores, the calendar and music. To pair it, sign in to HomeHub on the tablet and tap Wall screen in the menu, or type the pairing key at <span className="font-mono">/kiosk</span>.</p>
      {count !== null && count > 0 && <Done>{count === 1 ? "1 screen paired." : `${count} screens paired.`}</Done>}
      {isAdmin
        ? <Link href={settingsLink("wall-screen", "open")} className={secondary}>Wall screen settings</Link>
        : <p className="text-sm text-muted-foreground">A household admin pairs the wall screen.</p>}
    </div>
  );
}
