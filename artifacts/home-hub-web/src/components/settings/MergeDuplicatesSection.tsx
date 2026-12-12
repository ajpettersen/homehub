import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, Loader2, Merge } from "lucide-react";
import { getGetFamilyMembersQueryKey, getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { AccordionSection } from "@/components/settings/SettingsShared";
import { personStyle } from "@/lib/personColors";

interface Member { id: string | number; name: string; role: string; color: string }
interface SignIn { email: string | null; hasPassword: boolean; isAdmin: boolean; lastSignIn: string | null; isYou: boolean }
interface PlanPerson { id: number; name: string; role: string; color: string; hasSignIn: boolean; signIn?: SignIn | null }
interface Plan {
  keep: PlanPerson; drop: PlanPerson; moves: Array<{ key: string; label: string; count: number }>; blockers: string[];
  /** Both copies have a sign-in: the admin picks whose stays; the other is unlinked. */
  needsSignInChoice?: boolean;
}
type SignInChoice = "keep" | "drop";

function describeSignIn(signIn: SignIn | null | undefined): string {
  if (!signIn) return "";
  const parts = [signIn.email ?? "no email"];
  if (signIn.isYou) parts.push("you");
  parts.push(signIn.lastSignIn ? `last signed in ${new Date(signIn.lastSignIn).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "not signed in since HomeHub's own sign-in");
  if (!signIn.hasPassword) parts.push("no password set");
  return parts.join(" · ");
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "Something went wrong.");
  return body;
}

/**
 * Settings → Family & accounts → Merge duplicates: one person who ended up
 * in HomeHub twice ("AJ" and "AJ Pettersen"). Pick who stays; everything of
 * the other's (chores, points, wallet, reminders, workouts, calendar, their
 * sign-in…) moves over, then the extra copy is deleted. A preview shows what
 * moves first, and nothing changes until "Merge" is pressed. Household admins
 * only (the server checks too).
 */
export function MergeDuplicatesSection({ members }: { members: Member[] }) {
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const isAdmin = me?.role === "family" && !!me.isAdmin;
  const [suggested, setSuggested] = useState<Array<{ a: number; b: number }>>([]);
  const [keep, setKeep] = useState("");
  const [drop, setDrop] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [signIn, setSignIn] = useState<SignInChoice | null>(null);
  const [busy, setBusy] = useState<"preview" | "merge" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const byId = useMemo(() => new Map(members.map(member => [String(member.id), member])), [members]);

  useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    fetch("/api/household/members/duplicates", { cache: "no-store" })
      .then(response => readJson<{ pairs: Array<{ a: number; b: number }> }>(response))
      .then(body => { if (live) setSuggested(body.pairs); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [isAdmin, members]);

  // A new choice needs a new preview.
  useEffect(() => { setPlan(null); setError(null); setSignIn(null); }, [keep, drop]);

  if (!isAdmin || members.length < 2) return null;

  const preview = async (keepId = keep, dropId = drop, choice: SignInChoice | null = signIn) => {
    if (!keepId || !dropId || keepId === dropId) return;
    setBusy("preview"); setError(null); setDone(null);
    try {
      const params = new URLSearchParams({ keep: keepId, drop: dropId, ...(choice ? { signIn: choice } : {}) });
      setPlan(await readJson<Plan>(await fetch(`/api/household/members/merge-preview?${params}`, { cache: "no-store" })));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const merge = async () => {
    if (!plan) return;
    setBusy("merge"); setError(null);
    try {
      await readJson(await fetch("/api/household/members/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keep: plan.keep.id, drop: plan.drop.id, ...(signIn ? { signIn } : {}) }),
      }));
      setDone(`${plan.drop.name} was merged into ${plan.keep.name}.`);
      setPlan(null); setKeep(""); setDrop(""); setSignIn(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() }),
      ]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const pick = (keepId: number, dropId: number) => {
    setKeep(String(keepId)); setDrop(String(dropId));
    void preview(String(keepId), String(dropId));
  };

  const select = "h-11 w-full rounded-xl border border-border bg-background px-3 text-sm font-medium";
  const chip = (member: Pick<Member, "name" | "color">) => (
    <span className="inline-flex items-center gap-2 font-semibold">
      <span className="flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold" style={personStyle(member.color)}>{member.name.charAt(0).toUpperCase()}</span>
      {member.name}
    </span>
  );

  return (
    <AccordionSection
      icon={<Merge className="h-4 w-4" />}
      title="Merge duplicates"
      summary={<span className="text-xs text-muted-foreground">{suggested.length > 0 ? `${suggested.length} possible duplicate${suggested.length === 1 ? "" : "s"}` : "Someone in HomeHub twice? Combine them"}</span>}
      defaultOpen={suggested.length > 0}
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          When one person is in HomeHub twice, keep one: everything of the other's (chores, points, wallet, reminders, workouts,
          calendar events, their sign-in) moves to the one you keep, then the extra copy is deleted. The one you keep keeps their name and colour.
        </p>

        {suggested.length > 0 && (
          <ul className="space-y-2" aria-label="Possible duplicates">
            {suggested.map(({ a, b }) => {
              const first = byId.get(String(a)); const second = byId.get(String(b));
              if (!first || !second) return null;
              return (
                <li key={`${a}-${b}`} className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm dark:border-amber-500/30 dark:bg-amber-500/10">
                  <span className="mr-auto">{chip(first)} <span className="mx-1 text-muted-foreground">and</span> {chip(second)}</span>
                  <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => pick(a, b)} disabled={busy !== null}>Keep {first.name}</Button>
                  <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => pick(b, a)} disabled={busy !== null}>Keep {second.name}</Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end">
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Merge away</span>
            <select className={select} value={drop} onChange={event => setDrop(event.target.value)}>
              <option value="">Choose…</option>
              {members.filter(member => String(member.id) !== keep).map(member => <option key={member.id} value={String(member.id)}>{member.name} ({member.role})</option>)}
            </select>
          </label>
          <ArrowRight className="mx-auto mb-3 hidden h-5 w-5 text-muted-foreground sm:block" aria-hidden="true" />
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Keep</span>
            <select className={select} value={keep} onChange={event => setKeep(event.target.value)}>
              <option value="">Choose…</option>
              {members.filter(member => String(member.id) !== drop).map(member => <option key={member.id} value={String(member.id)}>{member.name} ({member.role})</option>)}
            </select>
          </label>
          <Button type="button" className="h-11" onClick={() => void preview()} disabled={!keep || !drop || busy !== null}>
            {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Preview"}
          </Button>
        </div>

        {plan && (
          <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4" aria-live="polite">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {chip(plan.drop)} <ArrowRight className="h-4 w-4 text-muted-foreground" /> {chip(plan.keep)}
            </p>
            {plan.drop.hasSignIn && !plan.needsSignInChoice && (
              <p className="text-sm font-semibold">{plan.drop.name}'s sign-in will belong to {plan.keep.name} from now on.</p>
            )}
            {plan.needsSignInChoice && (
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-semibold">Both have a sign-in. A person can only have one: whose stays with {plan.keep.name}?</legend>
                {(["keep", "drop"] as const).map(choice => {
                  const person = choice === "keep" ? plan.keep : plan.drop;
                  return (
                    <label key={choice} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm ${signIn === choice ? "border-primary bg-primary/5" : "border-border bg-background"}`}>
                      <input
                        type="radio" name="merge-sign-in" className="mt-1" checked={signIn === choice} disabled={busy !== null}
                        onChange={() => { setSignIn(choice); void preview(keep, drop, choice); }}
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">{person.name}'s sign-in</span>
                        <span className="block break-words text-xs text-muted-foreground">{describeSignIn(person.signIn)}</span>
                      </span>
                    </label>
                  );
                })}
                <p className="text-xs text-muted-foreground">
                  The other sign-in isn't deleted: it can still sign in, but won't be anyone in the family. Link or remove it in Household Roles &amp; Access afterwards.
                </p>
              </fieldset>
            )}
            {plan.moves.length > 0 ? (
              <ul className="grid gap-1 text-sm sm:grid-cols-2">
                {plan.moves.map(move => (
                  <li key={move.key} className="flex justify-between gap-3 rounded-lg bg-background px-3 py-1.5">
                    <span>{move.label}</span><span className="font-semibold tabular-nums">{move.count}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">{plan.drop.name} has nothing to move.</p>}
            {plan.blockers.length > 0 ? (
              <ul className="space-y-1 text-sm font-semibold text-amber-800 dark:text-amber-300">
                {plan.blockers.map(blocker => <li key={blocker} className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{blocker}</li>)}
              </ul>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="destructive" className="h-11" onClick={() => void merge()} disabled={busy !== null || (!!plan.needsSignInChoice && !signIn)}>
                  {busy === "merge" ? <Loader2 className="h-4 w-4 animate-spin" /> : `Merge and delete ${plan.drop.name}`}
                </Button>
                <span className="text-xs text-muted-foreground">This can't be undone. All or nothing: if anything can't move, nothing changes.</span>
              </div>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
        {done && <p className="flex items-center gap-2 text-sm font-semibold text-green-700 dark:text-green-400"><Check className="h-4 w-4" />{done}</p>}
      </div>
    </AccordionSection>
  );
}
