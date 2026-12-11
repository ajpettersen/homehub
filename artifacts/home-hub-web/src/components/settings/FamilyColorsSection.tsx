import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { getGetFamilyMembersQueryKey, useUpdateFamilyMember } from "@workspace/api-client-react";
import { PersonColorPicker } from "@/components/PersonColorPicker";
import { personStyle, sameColor } from "@/lib/personColors";

interface Member { id: string | number; name: string; color: string; photoUrl?: string | null }

/**
 * Settings → Family & people → Family colours: everyone's colour in one
 * place. Each person's calendar events, chores, reminders and points use it,
 * in the app and on the wall screen. Tap someone to change theirs.
 */
export function FamilyColorsSection({ members, canEdit }: { members: Member[]; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const updateMember = useUpdateFamilyMember();
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (members.length === 0) return <p className="text-sm text-muted-foreground">Add family members first.</p>;

  const choose = (member: Member, color: string) => {
    setError(null);
    updateMember.mutate({ id: member.id as never, data: { color } }, {
      onSuccess: () => { void queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }); },
      onError: () => setError(`Couldn't change ${member.name}'s colour.`),
    });
  };

  // Two people sharing a colour can't be told apart on the wall screen.
  const shared = new Set(members.filter(member => members.some(other => other.id !== member.id && sameColor(other.color, member.color))).map(member => String(member.id)));

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Each person's calendar events, chores, reminders and points show in their colour, here and on the wall screen.
      </p>
      <ul className="divide-y divide-border rounded-xl border border-border">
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
      {updateMember.isPending && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
