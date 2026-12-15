import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Pencil, Trash2, X, Check, ChevronDown, Cake, Heart, Camera } from "lucide-react";
import { useSubmitOnce } from "@/hooks/useSubmitOnce";
import { ColorPicker, MANUAL_MEMBER_ROLES, MemberFormState, ROLES, Role } from "@/components/settings/SettingsShared";
import { PersonAvatar } from "@/components/PersonAvatar";
import { Link } from "wouter";
import { settingsLink } from "@/lib/settingsLinks";
import { monthDay } from "@/lib/familyDates";

// Settings → Family & people → family members: the add/edit form and a member card.

// ── MemberForm ────────────────────────────────────────────────────────────────
export function MemberForm({ initial, onSave, onCancel, saving, lockAdultRole = false }: {
  initial: MemberFormState; onSave: (d: MemberFormState) => unknown; onCancel: () => void; saving: boolean; lockAdultRole?: boolean; error?: string | null;
}) {
  const submitOnce = useSubmitOnce();
  const [form, setForm] = useState<MemberFormState>(initial);
  const set = (k: keyof MemberFormState, v: string) => setForm(f => ({ ...f, [k]: v }));
  const roleOptions = lockAdultRole ? (["parent"] as const) : initial.role === "parent" ? ROLES : MANUAL_MEMBER_ROLES;

  return (
    <form onSubmit={e => { e.preventDefault(); void submitOnce.run(() => onSave(form)); }}
      className="space-y-4 bg-card border-2 border-primary/20 rounded-2xl p-5 shadow-md">
      <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Name</label>
        <input autoFocus required value={form.name} onChange={e => set("name", e.target.value)}
          className="w-full bg-background border-2 border-border rounded-xl px-4 py-2.5 font-medium focus:outline-none focus:border-primary"
          placeholder="e.g. Alex" />
      </div>
      <div>
        <label htmlFor="member-birthday" className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">
          Birthday <span className="font-normal normal-case text-muted-foreground">(optional)</span>
        </label>
        <input id="member-birthday" type="date" value={form.birthDate ?? ""} max={new Date().toISOString().slice(0, 10)}
          onChange={e => set("birthDate", e.target.value)}
          className="w-full sm:max-w-[14rem] bg-background border-2 border-border rounded-xl px-4 py-2.5 min-h-11 text-sm font-medium focus:outline-none focus:border-primary" />
        <p className="mt-1.5 text-xs text-muted-foreground">
          {form.role === "child"
            ? "Puts kids oldest first, and the wall screen says when their birthday is coming."
            : "The wall screen says when it's coming, without the year."}
        </p>
      </div>
      <div>
        <label htmlFor="member-role" className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Role</label>
        <div className="relative">
          <select
            id="member-role"
            value={form.role}
            onChange={e => set("role", e.target.value as Role)}
            className="w-full appearance-none rounded-xl border-2 border-border bg-background px-4 py-2.5 text-sm font-bold capitalize text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          >
            {roleOptions.map(r => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" />
        </div>
        {lockAdultRole && <p className="mt-1.5 text-xs text-muted-foreground">This adult’s role is protected while their approved account is active.</p>}
        {roleOptions === MANUAL_MEMBER_ROLES && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Adding the other parent or another grown-up? Send them an{" "}
            <Link href={settingsLink("family", "accounts")} className="font-bold text-primary underline">invite link</Link>{" "}
            so they get their own sign-in.
          </p>
        )}
      </div>
      <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Color</label>
        <ColorPicker value={form.color} onChange={c => set("color", c)} name={form.name || undefined} />
      </div>
      <div className="flex gap-3 pt-1">
        <button type="button" onClick={onCancel}
          className="flex-1 py-2.5 font-bold rounded-xl border-2 border-border text-foreground hover:bg-muted transition-colors flex items-center justify-center gap-2">
          <X className="w-4 h-4" /> Cancel
        </button>
        <button type="submit" disabled={saving || submitOnce.busy}
          className="flex-1 py-2.5 font-bold rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 shadow-md shadow-primary/20 flex items-center justify-center gap-2">
          <Check className="w-4 h-4" /> {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

// ── MemberCard ────────────────────────────────────────────────────────────────
export function MemberCard({ member, onEdit, onDelete, onPhoto, canManage, anniversary }: { member: any; onEdit: () => void; onDelete: () => void; onPhoto?: () => void; canManage: boolean; anniversary?: string | null }) {
  return (
    <Card className="group relative overflow-hidden hover:shadow-md transition-shadow">
      <CardContent className="p-4 flex items-center gap-3.5">
        {onPhoto ? (
          // The photo itself is the "Change photo" button (a camera badge says so), so the
          // card keeps room for its text on a phone instead of a third icon button.
          <button type="button" onClick={onPhoto} className="relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card" title="Change photo" aria-label={`Change ${member.name}'s photo`}>
            <PersonAvatar memberId={member.id} name={member.name} color={member.color} className="w-11 h-11 font-bold text-lg shadow-inner" decorative />
            <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-colors group-hover:text-primary" aria-hidden="true">
              <Camera className="h-3 w-3" />
            </span>
          </button>
        ) : (
          <PersonAvatar memberId={member.id} name={member.name} color={member.color} className="w-11 h-11 font-bold text-lg shadow-inner" decorative />
        )}
        <div className="flex-1 min-w-0">
          <h3 className="font-bold text-base leading-tight truncate">{member.name}</h3>
          <p className="text-xs text-muted-foreground capitalize mt-0.5">{member.role}</p>
          {monthDay(member.birthDate)
            ? <p className="mt-1 flex items-center gap-1.5 text-xs text-foreground" data-testid="member-birthday"><Cake className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" /><span className="min-w-0">Birthday: <span className="whitespace-nowrap">{monthDay(member.birthDate)}</span></span></p>
            : canManage && <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><Cake className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">No birthday yet</span></p>}
          {anniversary && <p className="mt-0.5 flex items-center gap-1.5 text-xs text-foreground" data-testid="member-anniversary"><Heart className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" /><span className="min-w-0">Anniversary: <span className="whitespace-nowrap">{anniversary}</span></span></p>}
          {member.role === "parent" && (
            <p className={`mt-1 text-xs font-semibold ${member.hasLinkedAccount ? "text-green-700 dark:text-green-400" : "text-amber-700 dark:text-amber-400"}`}>
              {member.hasLinkedAccount ? "Account linked" : "Legacy adult · account not linked"}
            </p>
          )}
        </div>
        {canManage && <div className="flex shrink-0 gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
          <button onClick={onEdit} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary sm:h-7 sm:w-7" title="Edit" aria-label={`Edit ${member.name}`}>
            <Pencil className="w-3.5 h-3.5" />
          </button>
          {!member.hasLinkedAccount && (
            <button onClick={onDelete} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive sm:h-7 sm:w-7" title="Delete" aria-label={`Delete ${member.name}`}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>}
      </CardContent>
    </Card>
  );
}
