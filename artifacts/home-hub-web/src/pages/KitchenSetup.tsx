import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetMe, getGetMeQueryKey,
  useGetFamilyMembers, getGetFamilyMembersQueryKey,
  useGetProperties, getGetPropertiesQueryKey,
} from "@workspace/api-client-react";
import { ArrowLeft, ArrowRight, Check, Loader2, PartyPopper } from "lucide-react";
import {
  KITCHEN_SETUP_KEY, kitchenSetupApi, useKitchenSetup,
  type HouseholdAnswers, type PersonalAnswers,
} from "@/lib/kitchenSetupApi";
import {
  ItemsStep, KidsStep, OrderStep, PersonalStep, PlanStep, RecipesStep, ReviewStep, StoresStep,
} from "@/components/kitchen-setup/SetupSteps";
import { settingsLink } from "@/lib/settingsLinks";

/**
 * Meal & shopping setup (`/kitchen-setup`; Settings → Kitchen, or the card
 * each parent gets). The household parts (stores, aisle order, what's bought
 * where, how the family plans, the kids' tastes, favourite recipes) are done
 * once by whoever gets there first; every adult then adds their own part. If
 * someone already did the household parts, the next adult sees a short
 * review of them and only their own questions. Each screen saves as you
 * leave it, and every screen can be skipped.
 */
type StepId = "review" | "stores" | "order" | "items" | "plan" | "kids" | "recipes" | "me" | "done";

const TITLES: Record<StepId, { title: string; hint: string }> = {
  review: { title: "Already set up", hint: "Have a look. Change anything that's off." },
  stores: { title: "Where do you shop?", hint: "Add the stores your family uses, and star the main one." },
  order: { title: "What do you walk past first?", hint: "Put each store's sections in the order you walk them. Your list follows it." },
  items: { title: "What do you buy where?", hint: "Tap the store for the things you always get at one place. Skip the rest." },
  plan: { title: "How do you plan meals?", hint: "Helps the planner and the assistant suggest a week that fits." },
  kids: { title: "What do the kids eat?", hint: "A few words each is plenty." },
  recipes: { title: "Add favourite recipes", hint: "Snap a recipe card or paste a link. Add as many as you like, or none." },
  me: { title: "Your part", hint: "Just about you." },
  done: { title: "All set", hint: "" },
};

export default function KitchenSetup() {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const { data: properties } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });
  const isParent = me?.role === "family" && !!me.linkedFamilyMemberId
    && !!members?.some(member => String(member.id) === String(me.linkedFamilyMemberId) && member.role === "parent");
  const { data: status, isLoading, isError, refetch } = useKitchenSetup(isParent);
  const property = properties?.find(p => p.type === "house") ?? properties?.[0];

  const [index, setIndex] = useState(0);
  const [editAll, setEditAll] = useState(false);
  const [household, setHousehold] = useState<HouseholdAnswers | null>(null);
  const [personal, setPersonal] = useState<PersonalAnswers | null>(null);
  const [picks, setPicks] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Whether this adult only reviews the household parts; fixed at first load.
  const reviewMode = useRef<boolean | null>(null);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!status || household) return;
    setHousehold(status.household.answers);
    setPersonal(status.me.answers);
    reviewMode.current = status.household.done && !status.household.byYou;
  }, [status, household]);
  useEffect(() => { top.current?.scrollIntoView({ block: "start" }); }, [index]);

  if (me && members && !isParent) {
    return <Message title="This one's for parents" body="Meal & shopping setup is done from a parent's account." />;
  }
  if (isError) {
    return <Message title="Couldn't load setup" body="Check your connection and try again." action={<button type="button" onClick={() => void refetch()} className="min-h-11 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground">Try again</button>} />;
  }
  if (isLoading || !status || !household || !personal) {
    return <div className="flex flex-1 items-center justify-center p-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }
  if (!status.ready) {
    return <Message title="Not switched on yet" body="Meal & shopping setup arrives with the next update. Nothing you need to do." />;
  }

  const reviewing = reviewMode.current === true && !editAll;
  const steps: StepId[] = reviewing
    ? ["review", "me", "done"]
    : ["stores", "order", "items", "plan", ...(status.kids.length ? ["kids" as const] : []), "recipes", "me", "done"];
  const step = steps[Math.min(index, steps.length - 1)];
  const questionCount = steps.length - 1;

  /** Saves what this screen changed, then moves on. */
  const next = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      if (step === "items") {
        const items = Object.entries(picks).map(([name, storeId]) => ({ name, storeId }));
        if (items.length) await kitchenSetupApi.saveItemStores(items);
      } else if (step === "plan" || step === "kids") {
        await kitchenSetupApi.saveHousehold(household, false);
      } else if (step === "me") {
        await kitchenSetupApi.saveMe(personal);
        if (!reviewing) await kitchenSetupApi.saveHousehold(household, true);
        await kitchenSetupApi.complete(reviewMode.current === true);
      }
      if (step === "stores" || step === "order" || step === "me") await queryClient.invalidateQueries({ queryKey: KITCHEN_SETUP_KEY });
      setIndex(index + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  if (step === "done") {
    return (
      <Message
        icon={<PartyPopper className="h-7 w-7" />}
        title="All set"
        body="Your list now sorts by store and aisle, and new items go to the store you usually buy them at. Change any of this in Settings → Kitchen."
        action={<Link href="/meals" className="inline-flex min-h-12 items-center justify-center rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground">Go to Kitchen</Link>}
      />
    );
  }

  const { title, hint } = TITLES[step];
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col px-4 pb-6 pt-4 sm:px-6" data-testid="kitchen-setup">
      <div ref={top} />
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-bold text-muted-foreground" aria-live="polite">
          {index + 1} of {questionCount}
        </p>
        <button type="button" onClick={() => navigate(settingsLink("kitchen"))} className="min-h-11 rounded-xl px-3 text-sm font-semibold text-muted-foreground hover:bg-muted">
          Finish later
        </button>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${((index + 1) / questionCount) * 100}%` }} />
      </div>

      <h1 className="mt-5 font-serif text-2xl font-bold text-foreground sm:text-3xl">
        {step === "review" && status.household.completedByName ? `${status.household.completedByName} set these up` : title}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">{hint}</p>

      <div className="mt-5">
        {step === "review" && <ReviewStep status={status} onEdit={() => { setEditAll(true); setIndex(0); }} />}
        {step === "stores" && <StoresStep />}
        {step === "order" && <OrderStep />}
        {step === "items" && <ItemsStep stores={status.stores} picks={picks} setPicks={setPicks} />}
        {step === "plan" && <PlanStep status={status} answers={household} setAnswers={setHousehold} />}
        {step === "kids" && <KidsStep status={status} answers={household} setAnswers={setHousehold} />}
        {step === "recipes" && <RecipesStep propertyId={property ? String(property.id) : ""} />}
        {step === "me" && <PersonalStep status={status} answers={personal} setAnswers={setPersonal} />}
      </div>

      {error && <p role="alert" className="mt-4 text-sm font-semibold text-destructive">{error}</p>}
      <div className="mt-6 flex items-center gap-3">
        {index > 0 && (
          <button type="button" onClick={() => { setError(""); setIndex(index - 1); }} disabled={saving}
            className="inline-flex min-h-12 items-center gap-1.5 rounded-xl border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted disabled:opacity-50">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
          </button>
        )}
        <button type="button" onClick={() => void next()} disabled={saving} data-testid="kitchen-setup-next"
          className="inline-flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : step === "me" ? <Check className="h-4 w-4" aria-hidden="true" /> : null}
          {step === "me" ? "Finish" : step === "review" ? "Looks right" : "Next"}
          {step !== "me" && !saving && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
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
