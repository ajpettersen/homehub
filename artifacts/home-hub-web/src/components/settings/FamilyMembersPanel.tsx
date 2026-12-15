import { useState } from "react";
import { Plus, ScanFace, Users } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateFamilyMember,
  useUpdateFamilyMember,
  useDeleteFamilyMember,
  getGetFamilyMembersQueryKey,
} from "@workspace/api-client-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { MemberCard, MemberForm } from "@/components/settings/FamilyMembersSettings";
import { LinkYourselfNotice } from "@/components/settings/AccountsSettings";
import { AccordionSection, COLORS, Role } from "@/components/settings/SettingsShared";
import { PersonAvatar } from "@/components/PersonAvatar";
import { FamilyPhotoDialog, type PhotoMember } from "@/components/people/FamilyPhotoDialog";
import { AnniversaryEditor, useAnniversary } from "@/components/settings/AnniversaryEditor";
import { monthDay } from "@/lib/familyDates";

/** Settings → Family & people → Family members (moved out of pages/Settings.tsx unchanged). */
export function FamilyMembersPanel({ familyMembers, canManageMembers }: { familyMembers: any[] | undefined; canManageMembers: boolean }) {
  const queryClient = useQueryClient();
  const createMember = useCreateFamilyMember();
  const updateMember = useUpdateFamilyMember();
  const deleteMember = useDeleteFamilyMember();
  const [addingMember, setAddingMember] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [deletingMember, setDeletingMember] = useState<any>(null);
  // People → Your family → photos: from one family photo (null), or one person's.
  const [photoFor, setPhotoFor] = useState<PhotoMember | null | undefined>(undefined);
  const photoMembers: PhotoMember[] = (familyMembers ?? []).map(member => ({ id: String(member.id), name: member.name, color: member.color, role: member.role }));
  const anniversary = useAnniversary();
  const anniversaryLabel = monthDay(anniversary.data?.date);
  const partnerIds = new Set((anniversary.data?.partners ?? []).map(partner => partner.id));
  const invalidateMembers = () => queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() });

  const memberSummary = familyMembers && familyMembers.length > 0 ? (
    <div className="flex items-center gap-1.5 mt-1">
      {familyMembers.slice(0, 6).map(m => (
        <PersonAvatar key={m.id} memberId={m.id} name={m.name} color={m.color} className="w-6 h-6 text-[10px] font-bold" decorative />
      ))}
      <span className="text-xs text-muted-foreground ml-1">{familyMembers.length} member{familyMembers.length !== 1 ? "s" : ""}</span>
    </div>
  ) : null;

  return (
    <>
      {/* ── Family Members ──────────────────────────────────────────────────── */}
      <AccordionSection
        icon={<Users className="w-4 h-4" />}
        title="Family members"
        summary={memberSummary}
        defaultOpen={false}
        action={
          canManageMembers && !addingMember ? (
            <button onClick={() => { setAddingMember(true); setEditingMemberId(null); }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary text-primary-foreground font-bold text-xs hover:bg-primary/90 transition-colors">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          ) : undefined
        }
      >
        <LinkYourselfNotice what="family members" />
        {canManageMembers && photoMembers.length > 0 && (
          <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border bg-muted/40 p-3.5 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <ScanFace className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
              <div className="min-w-0">
                <p className="text-sm font-bold">Photos instead of letters</p>
                <p className="text-xs text-muted-foreground">Pick one family photo and tap who's who. Shows in the app and on the wall screen.</p>
              </div>
            </div>
            <button type="button" onClick={() => setPhotoFor(null)} data-testid="button-family-photo"
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90">
              Use a family photo
            </button>
          </div>
        )}
        {canManageMembers && addingMember && (
          <div className="mb-5">
            <MemberForm initial={{ name: "", role: "child", color: COLORS[0], photoUrl: "" }}
              onSave={async data => {
                setMemberError(null);
                try {
                  await createMember.mutateAsync({ data: { name: data.name, role: data.role as "child" | "pet", color: data.color, photoUrl: data.photoUrl || null, birthDate: data.birthDate || null } });
                  invalidateMembers();
                  setAddingMember(false);
                } catch (err) {
                  setMemberError((err as any)?.data?.error || (err as Error).message || "Failed to add member");
                }
              }}
              onCancel={() => { setMemberError(null); setAddingMember(false); }} saving={createMember.isPending} error={memberError} />
          </div>
        )}

        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
          {familyMembers?.map(member =>
            canManageMembers && editingMemberId === member.id ? (
              <div key={member.id} className="col-span-full">
                <MemberForm
                  initial={{ name: member.name, role: member.role as Role, color: member.color, photoUrl: member.photoUrl ?? "", birthDate: member.birthDate ?? "" }}
                  lockAdultRole={member.role === "parent" && member.hasLinkedAccount}
                  onSave={async data => {
                    setMemberError(null);
                    try {
                      await updateMember.mutateAsync({ id: member.id, data: { name: data.name, role: data.role, color: data.color, photoUrl: data.photoUrl || null, birthDate: data.birthDate || null } });
                      invalidateMembers();
                      setEditingMemberId(null);
                    } catch (err) {
                      setMemberError((err as any)?.data?.error || (err as Error).message || "Failed to update member");
                    }
                  }}
                  onCancel={() => { setMemberError(null); setEditingMemberId(null); }} saving={updateMember.isPending} error={memberError} />
              </div>
            ) : (
              <MemberCard key={member.id} member={member}
                canManage={canManageMembers}
                anniversary={partnerIds.has(String(member.id)) ? anniversaryLabel : null}
                onEdit={() => { setEditingMemberId(member.id); setAddingMember(false); }}
                onPhoto={canManageMembers ? () => setPhotoFor({ id: String(member.id), name: member.name, color: member.color, role: member.role }) : undefined}
                onDelete={() => {
                  deleteMember.reset();
                  setDeletingMember(member);
                }} />
            )
          )}
        </div>

        <AnniversaryEditor state={anniversary} parents={(familyMembers ?? []).filter(member => member.role === "parent")} />

        {canManageMembers && !addingMember && (
          <button onClick={() => { setAddingMember(true); setEditingMemberId(null); }}
            className="w-full mt-4 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-border/60 hover:border-primary/40 hover:bg-muted/30 text-muted-foreground text-sm font-medium transition-all">
            <Plus className="w-4 h-4 text-primary/60" /> Add family member
          </button>
        )}

        <FamilyPhotoDialog open={photoFor !== undefined} onOpenChange={open => { if (!open) setPhotoFor(undefined); }}
          members={photoMembers} forMember={photoFor ?? null} />

        <ConfirmActionDialog
          open={!!deletingMember}
          onOpenChange={(isOpen) => {
            if (!isOpen && !deleteMember.isPending) setDeletingMember(null);
          }}
          title="Remove Family Member"
          description={
            deletingMember
              ? `Remove ${deletingMember.name}? This only works when they have no linked account or household history.`
              : ""
          }
          confirmLabel="Remove"
          destructive={true}
          pending={deleteMember.isPending}
          error={
            deleteMember.isError
              ? deletingMember?.role === "parent"
                ? "This person still has household history. Use Merge duplicates (above) so it moves to the person you keep."
                : "This family member still has household history and cannot be removed until it is reassigned."
              : null
          }
          onConfirm={() => {
            if (deletingMember) {
              deleteMember.mutate(
                { id: deletingMember.id },
                {
                  onSuccess: () => {
                    invalidateMembers();
                    setDeletingMember(null);
                  },
                }
              );
            }
          }}
        />
      </AccordionSection>
    </>
  );
}
