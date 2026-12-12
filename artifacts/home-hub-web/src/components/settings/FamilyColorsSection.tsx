import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Sparkles } from "lucide-react";
import { getGetFamilyMembersQueryKey, useUpdateFamilyMember } from "@workspace/api-client-react";
import { PersonColorPicker } from "@/components/PersonColorPicker";
import { personStyle, sameColor } from "@/lib/personColors";
import { useHouseholdTheme } from "@/hooks/useHouseholdTheme";

interface FamilyColor { color: string; themeColor: string; chosen: boolean }

interface Member { id: string | number; name: string; color: string; photoUrl?: string | null }

/**
 * Settings → Family & people → Family colours: everyone's colour in one
 * place. Each person's calendar events, chores, reminders and points use it,
 * in the app and on the wall screen. Tap someone to change theirs.
 */
export function FamilyColorsSection({ members, canEdit, canEditFamily = false }: { members: Member[]; canEdit: boolean; canEditFamily?: boolean }) {
  const queryClient = useQueryClient();
  const updateMember = useUpdateFamilyMember();
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { theme } = useHouseholdTheme();
  const [confirming, setConfirming] = useState(false);
  const [applying, setApplying] = useState(false);
  // "Family": the colour of calendar events that are for everyone (church, a family
  // dinner). It follows the theme's own Family colour until a parent picks one.
  const [family, setFamily] = useState<FamilyColor | null>(null);
  const [savingFamily, setSavingFamily] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/household/family-color", { cache: "no-store" })
      .then(response => (response.ok ? response.json() : null))
      .then((body: FamilyColor | null) => { if (live && body?.color) setFamily(body); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [theme.id]);
  // A hex picks that colour; null goes back to the theme's.
  const chooseFamily = async (color: string | null) => {
    const before = family;
    if (family) setFamily({ ...family, color: color ?? family.themeColor, chosen: color !== null });
    setSavingFamily(true); setError(null);
    try {
      const response = await fetch("/api/household/family-color", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ color }) });
      const body = await response.json().catch(() => ({})) as Partial<FamilyColor> & { error?: string };
      if (!response.ok || !body.color) throw new Error(body.error ?? "");
      setFamily(body as FamilyColor);
    } catch (err) {
      setFamily(before);
      setError((err as Error).message || "Couldn't change the Family colour.");
    } finally {
      setSavingFamily(false);
    }
  };

  if (members.length === 0) return <p className="text-sm text-muted-foreground">Add family members first.</p>;

  const choose = (member: Member, color: string) => {
    setError(null);
    updateMember.mutate({ id: member.id as never, data: { color } }, {
      onSuccess: () => { void queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }); },
      onError: () => setError(`Couldn't change ${member.name}'s colour.`),
    });
  };

  // Hands out the theme's person colours in list order (parents can still change anyone after).
  const applyThemeColors = async () => {
    setError(null);
    setApplying(true);
    try {
      for (const [index, member] of members.entries()) {
        const color = theme.people[index % theme.people.length].hex;
        if (sameColor(member.color, color)) continue;
        await updateMember.mutateAsync({ id: member.id as never, data: { color } });
      }
      // Family goes back to the theme's own colour too.
      if (canEditFamily && family?.chosen) await chooseFamily(null);
    } catch {
      setError("Couldn't change everyone's colour. Some may have changed; try again.");
    } finally {
      setApplying(false);
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() });
    }
  };

  // Two people sharing a colour can't be told apart on the wall screen.
  const shared = new Set(members.filter(member => members.some(other => other.id !== member.id && sameColor(other.color, member.color))).map(member => String(member.id)));

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Each person's calendar events, chores, reminders and points show in their colour, here and on the wall screen.
      </p>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted/40 px-4 py-3">
          <span className="flex gap-1" aria-hidden>
            {members.map((member, index) => (
              <span key={String(member.id)} className="h-5 w-5 rounded-full ring-2 ring-card" style={{ backgroundColor: personStyle(theme.people[index % theme.people.length].hex).backgroundColor }} />
            ))}
          </span>
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">
            {confirming ? `Give everyone a ${theme.name} colour? You can still change anyone after.` : `Match everyone to the ${theme.name} theme.`}
          </span>
          {confirming ? (
            <span className="flex gap-2">
              <button type="button" onClick={() => setConfirming(false)} disabled={applying} className="h-10 rounded-lg px-3 text-sm font-semibold text-muted-foreground hover:bg-muted">Cancel</button>
              <button type="button" onClick={() => void applyThemeColors()} disabled={applying} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-70">
                {applying && <Loader2 className="h-4 w-4 animate-spin" />} Yes, change them
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className="inline-flex h-10 items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 text-sm font-bold text-primary hover:bg-primary/15">
              <Sparkles className="h-4 w-4" /> Use theme's person colours
            </button>
          )}
        </div>
      )}
      <ul className="divide-y divide-border rounded-xl border border-border">
        {family && (
          <li className="px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="flex h-10 min-w-10 shrink-0 items-center justify-center rounded-full px-3 text-sm font-bold" style={personStyle(family.color)}>F</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">Family</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {family.chosen ? "Calendar events for everyone, shown once in this colour" : `Calendar events for everyone · the ${theme.name} theme's colour`}
                </span>
              </span>
              {canEditFamily && family.chosen && (
                <button type="button" onClick={() => void chooseFamily(null)} disabled={savingFamily} className="h-10 rounded-lg px-3 text-sm font-semibold text-muted-foreground hover:bg-muted disabled:opacity-60">
                  Use the theme's
                </button>
              )}
              {canEditFamily && (
                <button type="button" onClick={() => setOpen(open === "family" ? null : "family")} className="h-10 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary/10">
                  {open === "family" ? "Done" : "Change"}
                </button>
              )}
            </div>
            {open === "family" && (
              <div className="mt-3">
                <PersonColorPicker value={family.color} onChange={color => void chooseFamily(color)} name="Family" usedFor="Used for calendar events that are for the whole family, here and on the wall screen." />
              </div>
            )}
          </li>
        )}
        {members.map(member => {
          const id = String(member.id);
          return (
            <li key={id} className="px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="flex h-10 min-w-10 shrink-0 items-center justify-center rounded-full px-3 text-sm font-bold" style={personStyle(member.color)}>
                  {member.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate font-semibold">{member.name}</span>
                {shared.has(id) && <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">Same as someone else</span>}
                {canEdit && (
                  <button type="button" onClick={() => setOpen(open === id ? null : id)} className="h-10 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary/10">
                    {open === id ? "Done" : "Change"}
                  </button>
                )}
              </div>
              {open === id && (
                <div className="mt-3">
                  <PersonColorPicker value={member.color} onChange={color => choose(member, color)} name={member.name} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {(updateMember.isPending || savingFamily) && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
