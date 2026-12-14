import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetMe, getGetMeQueryKey,
  useGetFamilyMembers, getGetFamilyMembersQueryKey,
} from "@workspace/api-client-react";
import { ArrowLeft, ArrowRight, Check, Home, Loader2, PartyPopper, Smile } from "lucide-react";
import {
  HOME_SETUP_KEY, homeSetupApi, homeSetupHref, newRequestId, useHomeSetup,
  type ChoreProposal, type HomeAnswers, type HomeSetupStatus, type KidAnswers, type KidsAnswers,
  type MaintenanceProposal, type Part, type RoutineProposal,
} from "@/lib/homeSetupApi";
import { AboutStep, CabinStep, HeatingStep, InsideStep, OutsideStep, SafetyStep, VehiclesStep, WaterStep } from "@/components/home-setup/HomeSteps";
import { AgesStep, KidChoresStep, RewardsStep, RoutinesStep } from "@/components/home-setup/KidsSteps";
import { ChoresReview, MaintenanceReview } from "@/components/home-setup/ReviewList";
import { Chip, OneOf, Question, inputClass } from "@/components/home-setup/SetupControls";
import { settingsLink } from "@/lib/settingsLinks";

/**
 * Quick setup (`/home-setup?part=home|kids`): a few tap-to-choose questions
 * about the home or the kids, then one list to review and add in one go.
 * Follows Meal & shopping setup: short screens, every one skippable, answers
 * saved as you leave each screen. Things the household already has are
 * skipped and said so. Parents only.
 */
export default function HomeSetup() {
  const part = new URLSearchParams(useSearch()).get("part");
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const isParent = me?.role === "family" && !!me.linkedFamilyMemberId
    && !!members?.some(member => String(member.id) === String(me.linkedFamilyMemberId) && member.role === "parent");
  const { data: status, isLoading, isError, refetch } = useHomeSetup(isParent);

  if (me && members && !isParent) {
    return <Message title="This one's for parents" body="Quick setup is done from a parent's account." />;
  }
  if (isError) {
    return <Message title="Couldn't load setup" body="Check your connection and try again."
      action={<button type="button" onClick={() => void refetch()} className="min-h-11 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground">Try again</button>} />;
  }
  if (isLoading || !status) {
    return <div className="flex flex-1 items-center justify-center p-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }
  if (!status.ready) {
    return <Message title="Not switched on yet" body="Quick setup arrives with the next update. Nothing you need to do." />;
  }
  if (part === "home") {
    if (!status.homes.length) {
      return <Message title="Add your home first" body="Quick setup asks about a home you've added. Add one in Settings, then come back."
        action={<Link href={settingsLink("connections", "properties")} className="inline-flex min-h-12 items-center rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground">Open Settings</Link>} />;
    }
    return <HomeFlow status={status} />;
  }
  if (part === "kids") {
    if (!status.kids.length) {
      return <Message title="Add your kids first" body="Chores are suggested for each kid by age. Add them in Family, then come back."
        action={<Link href={settingsLink("family", "family-members")} className="inline-flex min-h-12 items-center rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground">Open Family</Link>} />;
    }
    return <KidsFlow status={status} />;
  }
  return <Chooser status={status} />;
}

function Chooser({ status }: { status: HomeSetupStatus }) {
  const card = "flex min-h-24 items-center gap-4 rounded-2xl border-2 border-border bg-card p-4 text-left hover:border-primary/50 hover:bg-muted/40";
  return (
    <div className="mx-auto w-full max-w-xl px-4 pb-6 pt-6 sm:px-6">
      <h1 className="font-serif text-2xl font-bold text-foreground sm:text-3xl">Quick setup</h1>
      <p className="mt-1 text-sm text-muted-foreground">Answer a few questions and get a full list to look over and add in one go.</p>
      <div className="mt-5 grid gap-3">
        <Link href={homeSetupHref("home")} className={card}>
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Home className="h-6 w-6" /></span>
          <span><span className="block font-bold text-foreground">Home maintenance</span>
            <span className="block text-sm text-muted-foreground">Filters, gutters, the furnace, seasonal jobs{status.homes.some(home => home.addedAt) ? " · done before" : ""}</span></span>
        </Link>
        <Link href={homeSetupHref("kids")} className={card}>
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Smile className="h-6 w-6" /></span>
          <span><span className="block font-bold text-foreground">Kids' chores</span>
            <span className="block text-sm text-muted-foreground">Chores by age, points or pay, morning and bedtime routines{status.kidsAddedAt ? " · done before" : ""}</span></span>
        </Link>
      </div>
    </div>
  );
}

// ── Shared frame ─────────────────────────────────────────────────────────

function Frame({ index, count, title, hint, onLater, children, error, onBack, onNext, nextLabel, busy, nextDisabled, finalStep }: {
  index: number; count: number; title: string; hint: string; onLater: () => void; children: React.ReactNode; error: string;
  onBack: (() => void) | null; onNext: () => void; nextLabel: string; busy: boolean; nextDisabled?: boolean; finalStep?: boolean;
}) {
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { top.current?.scrollIntoView({ block: "start" }); }, [index]);
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col px-4 pb-6 pt-4 sm:px-6" data-testid="home-setup">
      <div ref={top} />
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-bold text-muted-foreground" aria-live="polite">{index + 1} of {count}</p>
        <button type="button" onClick={onLater} className="min-h-11 rounded-xl px-3 text-sm font-semibold text-muted-foreground hover:bg-muted">Finish later</button>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${((index + 1) / count) * 100}%` }} />
      </div>
      <h1 className="mt-5 font-serif text-2xl font-bold text-foreground sm:text-3xl">{title}</h1>
      {hint && <p className="mt-1 text-sm text-muted-foreground">{hint}</p>}
      <div className="mt-5">{children}</div>
      {error && <p role="alert" className="mt-4 text-sm font-semibold text-destructive">{error}</p>}
      <div className="mt-6 flex items-center gap-3">
        {onBack && (
          <button type="button" onClick={onBack} disabled={busy}
            className="inline-flex min-h-12 items-center gap-1.5 rounded-xl border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted disabled:opacity-50">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
          </button>
        )}
        <button type="button" onClick={onNext} disabled={busy || nextDisabled} data-testid="home-setup-next"
          className="inline-flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : finalStep ? <Check className="h-4 w-4" aria-hidden="true" /> : null}
          {nextLabel}
          {!finalStep && !busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}

function errorText(err: unknown) {
  return err instanceof Error && err.message ? err.message : "Couldn't save. Please try again.";
}

function addedOn(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

function AgainNote({ when }: { when: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4 text-sm text-foreground">
      <p className="font-bold">You added a list from these questions on {addedOn(when)}.</p>
      <p className="mt-1 text-muted-foreground">Go through them again to add anything that's missing. Your answers are filled in, and anything you already have is skipped.</p>
    </div>
  );
}

/** The add button's words: "Add 23 items". */
const addLabel = (count: number) => (count === 1 ? "Add 1 item" : `Add ${count} items`);

// ── Home maintenance ─────────────────────────────────────────────────────

type HomeStep = "other" | "which" | "again" | "about" | "heating" | "water" | "inside" | "outside" | "cabin" | "safety" | "vehicles" | "review";
const HOME_TITLES: Record<HomeStep, { title: string; hint: string }> = {
  other: { title: "Another place?", hint: "It gets its own list, set up right after this home." },
  which: { title: "Which home?", hint: "Do one at a time. Come back for the other." },
  again: { title: "Done this before", hint: "" },
  about: { title: "About the home", hint: "Tap what fits. Skip anything you're unsure of." },
  heating: { title: "Heating and cooling", hint: "Filters and tune-ups come from this." },
  water: { title: "Water", hint: "Flushing, salt, filters and the like." },
  inside: { title: "Inside", hint: "Appliances and fireplaces with upkeep." },
  outside: { title: "Outside", hint: "Seasonal jobs follow your winters." },
  cabin: { title: "The cabin", hint: "Opening and closing, propane, the dock and guests." },
  safety: { title: "Safety", hint: "Detector tests and batteries." },
  vehicles: { title: "Cars", hint: "Optional: oil changes, tire rotations and winter tires." },
  review: { title: "Your maintenance list", hint: "Untick anything you don't want; tap the pencil to change it." },
};

function HomeFlow({ status }: { status: HomeSetupStatus }) {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const asked = Number(new URLSearchParams(useSearch()).get("home"));
  const firstHome = status.homes.find(home => home.id === asked) ?? status.homes.find(home => home.type === "house") ?? status.homes[0];
  const [homeId, setHomeId] = useState(firstHome.id);
  // Arriving from one home's maintenance list already says which home.
  const [askWhich, setAskWhich] = useState(!status.homes.some(home => home.id === asked));
  // "Another place to look after?" only while the household has no cabin, and
  // not when they came from one home's list.
  const [askOther, setAskOther] = useState(!status.homes.some(home => home.type === "cabin") && !status.homes.some(home => home.id === asked));
  const [other, setOther] = useState<{ wanted: boolean; name: string }>({ wanted: false, name: "Cabin" });
  const home = status.homes.find(h => h.id === homeId) ?? firstHome;
  const [answers, setAnswers] = useState<HomeAnswers>(firstHome.answers);
  const [index, setIndex] = useState(0);
  const [items, setItems] = useState<MaintenanceProposal[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ added: number; skipped: number } | null>(null);
  const requestId = useRef<string | null>(null);
  const part: Part = { part: "home", propertyId: home.id };

  const isCabin = answers.homeType === "cabin";
  const steps: HomeStep[] = [
    ...(askOther ? ["other" as const] : []),
    ...(status.homes.length > 1 && askWhich ? ["which" as const] : []),
    ...(home.addedAt ? ["again" as const] : []),
    "about",
    ...(isCabin ? ["cabin" as const] : []),
    "heating", "water", "inside", "outside", "safety",
    // Cars belong to the family, not the cabin: asked with the main home.
    ...(isCabin ? [] : ["vehicles" as const]),
    "review",
  ];
  const step = steps[Math.min(index, steps.length - 1)];
  const later = () => navigate("/tasks?view=maintenance");
  const set = (change: Partial<HomeAnswers>) => setAnswers(current => ({ ...current, ...change }));

  const startHome = (id: number) => {
    const next = status.homes.find(h => h.id === id);
    if (!next) return;
    setHomeId(next.id);
    setAnswers(next.answers);
    setResult(null);
    setItems(null);
    setAskWhich(false);
    setAskOther(false);
    setIndex(0);
  };

  if (result) {
    const others = status.homes.filter(h => h.id !== home.id);
    return (
      <Message icon={<PartyPopper className="h-7 w-7" />} title={result.added ? "Added" : "Nothing new to add"}
        body={`${result.added} maintenance ${result.added === 1 ? "task" : "tasks"} added to ${home.name}${result.skipped ? `, ${result.skipped} you already had skipped` : ""}. Each comes up when it's due.`}
        action={(
          <div className="flex flex-wrap justify-center gap-2">
            <Link href="/tasks?view=maintenance" className="inline-flex min-h-12 items-center rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground">See maintenance</Link>
            {others.map(h => (
              <button key={h.id} type="button" onClick={() => startHome(h.id)}
                className="inline-flex min-h-12 items-center rounded-xl border border-border px-6 text-sm font-bold hover:bg-muted">Set up {h.name}</button>
            ))}
          </div>
        )} />
    );
  }

  const next = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (step === "review") {
        const chosen = (items ?? []).filter(item => item.checked && !item.existing);
        requestId.current ??= newRequestId();
        const added = await homeSetupApi.add(part, requestId.current, {
          maintenance: chosen.map(item => ({
            title: item.title.trim(), description: item.description, category: item.category,
            frequencyDays: item.frequencyDays, nextDueDate: item.nextDueDate,
          })),
        });
        requestId.current = null;
        await queryClient.invalidateQueries();
        setResult({ added: added.added.maintenance, skipped: added.skipped.length + (items ?? []).filter(item => item.existing).length });
        return;
      }
      if (step === "other" && other.wanted) {
        await homeSetupApi.addPlace(other.name.trim() || "Cabin");
        await queryClient.invalidateQueries({ queryKey: HOME_SETUP_KEY });
        // Carry on with this home; the done screen offers the new place next.
        setAskWhich(false);
      }
      if (step !== "other" && step !== "which" && step !== "again") await homeSetupApi.save(part, answers);
      if (steps[index + 1] === "review") {
        const preview = await homeSetupApi.preview(part, answers);
        setItems(preview.maintenance ?? []);
        requestId.current = null;
      }
      setIndex(index + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const checkedCount = (items ?? []).filter(item => item.checked && !item.existing).length;
  const blankTitle = (items ?? []).some(item => item.checked && !item.existing && !item.title.trim());
  const { title, hint } = HOME_TITLES[step];
  return (
    <Frame index={index} count={steps.length} title={step === "about" ? `About ${home.name}` : title} hint={hint} onLater={later} error={error || (blankTitle ? "Give every ticked task a name." : "")}
      onBack={index > 0 ? () => { setError(""); setIndex(index - 1); } : null} onNext={() => void next()} busy={busy}
      nextLabel={step === "review" ? addLabel(checkedCount) : "Next"} finalStep={step === "review"} nextDisabled={step === "review" && (checkedCount === 0 || blankTitle)}>
      {step === "other" && (
        <div className="space-y-4">
          <Question label="Do you have another place to look after (cabin, lake place, rental)?">
            <OneOf value={other.wanted} onChange={wanted => setOther(current => ({ ...current, wanted }))}
              options={[{ value: false, label: "No" }, { value: true, label: "Yes" }]} />
          </Question>
          {other.wanted && (
            <Question label="What do you call it?">
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {["Cabin", "Lake place", "Rental"].map(name => (
                    <Chip key={name} selected={other.name === name} onClick={() => setOther(current => ({ ...current, name }))}>{name}</Chip>
                  ))}
                </div>
                <input value={other.name} onChange={event => setOther(current => ({ ...current, name: event.target.value.slice(0, 60) }))}
                  aria-label="Name of the other place" placeholder="Cabin" maxLength={60} className={inputClass} />
              </div>
            </Question>
          )}
        </div>
      )}
      {step === "which" && (
        <div className="flex flex-wrap gap-2">
          {status.homes.map(h => (
            <Chip key={h.id} selected={h.id === home.id} onClick={() => { setHomeId(h.id); setAnswers(h.answers); setItems(null); }}>
              {h.name}{h.addedAt ? " · done before" : ""}
            </Chip>
          ))}
        </div>
      )}
      {step === "again" && home.addedAt && <AgainNote when={home.addedAt} />}
      {step === "about" && <AboutStep answers={answers} set={set} status={status} />}
      {step === "heating" && <HeatingStep answers={answers} set={set} />}
      {step === "water" && <WaterStep answers={answers} set={set} />}
      {step === "inside" && <InsideStep answers={answers} set={set} />}
      {step === "outside" && <OutsideStep answers={answers} set={set} />}
      {step === "cabin" && <CabinStep answers={answers} set={set} />}
      {step === "safety" && <SafetyStep answers={answers} set={set} />}
      {step === "vehicles" && <VehiclesStep answers={answers} set={set} />}
      {step === "review" && items && (
        items.length === 0
          ? <p className="text-sm text-muted-foreground">Nothing to suggest from those answers. Go back and tick what the home has.</p>
          : <MaintenanceReview items={items} setItems={setItems} today={status.today} />
      )}
    </Frame>
  );
}

// ── Kids' chores ─────────────────────────────────────────────────────────

function KidsFlow({ status }: { status: HomeSetupStatus }) {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<KidsAnswers>(status.kidsAnswers);
  const [index, setIndex] = useState(0);
  const [chores, setChores] = useState<ChoreProposal[] | null>(null);
  const [routines, setRoutines] = useState<RoutineProposal[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ chores: number; routines: number; skipped: number } | null>(null);
  const requestId = useRef<string | null>(null);
  const part: Part = { part: "kids" };
  const kids = status.kids;

  const steps: string[] = [
    ...(status.kidsAddedAt ? ["again"] : []),
    "ages", ...kids.map(kid => `chores:${kid.id}`), "rewards", "routines", "review",
  ];
  const step = steps[Math.min(index, steps.length - 1)];
  const kidStep = step.startsWith("chores:") ? kids.find(kid => `chores:${kid.id}` === step) : undefined;
  const setKid = (id: number, change: Partial<KidAnswers>) => setAnswers(current => ({
    ...current,
    kids: { ...current.kids, [String(id)]: { ...(current.kids[String(id)] ?? { age: null, routines: [] }), ...change } },
  }));

  if (result) {
    const parts = [
      `${result.chores} ${result.chores === 1 ? "chore" : "chores"}`,
      ...(result.routines ? [`${result.routines} ${result.routines === 1 ? "routine" : "routines"}`] : []),
    ];
    return (
      <Message icon={<PartyPopper className="h-7 w-7" />} title={result.chores || result.routines ? "Added" : "Nothing new to add"}
        body={`${parts.join(" and ")} added${result.skipped ? `, ${result.skipped} already there skipped` : ""}. They show on the Kids page and the wall screen.`}
        action={<Link href="/chores" className="inline-flex min-h-12 items-center rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground">See chores</Link>} />
    );
  }

  const next = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (step === "review") {
        const chosenChores = (chores ?? []).filter(chore => chore.checked && !chore.existing);
        const chosenRoutines = routines.filter(routine => routine.checked && !routine.existing);
        requestId.current ??= newRequestId();
        const added = await homeSetupApi.add(part, requestId.current, {
          chores: chosenChores.map(chore => ({
            title: chore.title.trim(), memberId: chore.memberId, frequency: chore.frequency,
            points: chore.points, rewardCents: chore.rewardCents, dueDate: chore.dueDate,
          })),
          routines: chosenRoutines.map(routine => ({
            memberId: routine.memberId, name: routine.name, days: routine.days, startsAt: routine.startsAt,
            endsAt: routine.endsAt, points: routine.points, steps: routine.steps,
          })),
        });
        requestId.current = null;
        await queryClient.invalidateQueries();
        setResult({
          chores: added.added.chores, routines: added.added.routines,
          skipped: added.skipped.length + (chores ?? []).filter(c => c.existing).length + routines.filter(r => r.existing).length,
        });
        return;
      }
      let nextAnswers = answers;
      const upcoming = steps[index + 1];
      // Entering a kid's chores for the first time: tick the suggestions for their age.
      const upcomingKid = upcoming?.startsWith("chores:") ? Number(upcoming.slice(7)) : null;
      if (upcomingKid !== null && !answers.kids[String(upcomingKid)]?.chores) {
        const preview = await homeSetupApi.preview(part, answers);
        const suggested = (preview.chores ?? []).filter(chore => chore.memberId === upcomingKid).map(chore => chore.choreKey);
        nextAnswers = { ...answers, kids: { ...answers.kids, [String(upcomingKid)]: { ...answers.kids[String(upcomingKid)], chores: suggested } } };
        setAnswers(nextAnswers);
      }
      if (step !== "again") await homeSetupApi.save(part, nextAnswers);
      if (upcoming === "review") {
        const preview = await homeSetupApi.preview(part, nextAnswers);
        setChores(preview.chores ?? []);
        setRoutines(preview.routines ?? []);
        requestId.current = null;
      }
      setIndex(index + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const checkedCount = (chores ?? []).filter(c => c.checked && !c.existing).length + routines.filter(r => r.checked && !r.existing).length;
  const blankTitle = (chores ?? []).some(chore => chore.checked && !chore.existing && !chore.title.trim());
  const title = step === "again" ? "Done this before"
    : step === "ages" ? "How old is everyone?"
    : kidStep ? `What can ${kidStep.name} do?`
    : step === "rewards" ? "Points, money, or neither?"
    : step === "routines" ? "Morning and bedtime routines?"
    : "Your chore list";
  const hint = step === "ages" ? "Chores are suggested by age."
    : kidStep ? "Tap to add or remove. Pick as few or as many as you like."
    : step === "routines" ? "Optional. Skip if you don't want them."
    : step === "review" ? "Untick anything you don't want; tap the pencil to change it." : "";
  return (
    <Frame index={index} count={steps.length} title={title} hint={hint} onLater={() => navigate("/chores")} error={error || (blankTitle ? "Give every ticked chore a name." : "")}
      onBack={index > 0 ? () => { setError(""); setIndex(index - 1); } : null} onNext={() => void next()} busy={busy}
      nextLabel={step === "review" ? addLabel(checkedCount) : "Next"} finalStep={step === "review"} nextDisabled={step === "review" && (checkedCount === 0 || blankTitle)}>
      {step === "again" && status.kidsAddedAt && <AgainNote when={status.kidsAddedAt} />}
      {step === "ages" && <AgesStep kids={kids} answers={answers} setKid={setKid} />}
      {kidStep && <KidChoresStep kid={kidStep} status={status} answers={answers} setKid={setKid} />}
      {step === "rewards" && <RewardsStep answers={answers} set={change => setAnswers(current => ({ ...current, ...change }))} />}
      {step === "routines" && <RoutinesStep kids={kids} answers={answers} setKid={setKid} />}
      {step === "review" && chores && (
        chores.length + routines.length === 0
          ? <p className="text-sm text-muted-foreground">No chores picked. Go back and tick a few for each kid.</p>
          : <ChoresReview chores={chores} setChores={setChores} routines={routines} setRoutines={setRoutines} kids={kids} today={status.today} />
      )}
    </Frame>
  );
}

function Message({ title, body, action, icon }: { title: string; body: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 py-14 text-center">
      {icon && <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">{icon}</span>}
      <h1 className="font-serif text-2xl font-bold text-foreground">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

