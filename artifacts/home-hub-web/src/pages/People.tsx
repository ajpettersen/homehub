import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CardBones, HeadingBones, PageSkeleton } from "@/components/brand/PageSkeleton";
import { useAuth } from "@/context/AuthContext";
import { usePreferences } from "@/context/PreferencesContext";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetPeople, getGetPeopleQueryKey, useCreatePerson, useUpdatePerson, useDeletePerson,
  useGetContractors, getGetContractorsQueryKey, useUpdateContractor, useDeleteContractor,
  type Person, type Contractor
} from "@workspace/api-client-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { getLocalDateOnly } from "@/lib/dateOnly";
import { useSubmitOnce } from "@/hooks/useSubmitOnce";
import { Card, CardContent } from "@/components/ui/card";
import { BabysitterInfoEditor } from "@/components/people/BabysitterInfo";
import { TabSection } from "@/components/settings/TabSection";
import { ImportPeoplePanel } from "@/components/people/ImportPeoplePanel";
import { CATEGORY_LABELS, CATEGORY_ORDER, CATEGORY_SINGULAR, categoryOf, type PersonCategory } from "@/components/people/categories";
import {
  Check,
  CalendarClock,
  Baby,
  HeartHandshake,
  ChevronDown,
  Mail,
  MapPin,
  MoveRight,
  Pencil,
  Upload,
  Phone,
  Plus,
  Search,
  Star,
  Tag,
  Trash2,
  UserRound,
  UsersRound,
  Wrench,
  X,
} from "lucide-react";

const DEFAULT_GROUPS = [
  "Baseball",
  "Cabin",
  "PTO",
  "School",
  "Family friends",
];

interface PersonFormState {
  name: string;
  category: PersonCategory;
  address: string;
  groups: string[];
  photoUrl: string;
  phone: string;
  email: string;
  notes: string;
  lastContactedAt: string;
  nextFollowUpAt: string;
}

interface ContractorFormState {
  name: string;
  trade: string;
  phone: string;
  email: string;
  notes: string;
  pastWork: string;
  preferred: boolean;
}

const emptyForm = (category: PersonCategory = "other"): PersonFormState => ({
  name: "", category, address: "", groups: [], photoUrl: "", phone: "", email: "", notes: "", lastContactedAt: "", nextFollowUpAt: "",
});

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part.charAt(0).toUpperCase())
    .join("");
}

function followUpLabel(date: string | null) {
  if (!date) return null;
  const today = getLocalDateOnly();
  if (date < today) return "Follow-up overdue";
  if (date === today) return "Follow up today";
  return `Follow up ${new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

function PersonForm({
  initial,
  availableGroups,
  onSave,
  onCancel,
  saving,
  error,
}: {
  initial: PersonFormState;
  availableGroups: string[];
  onSave: (form: PersonFormState) => unknown;
  onCancel: () => void;
  saving: boolean;
  error?: string | null;
}) {
  const submitOnce = useSubmitOnce();
  const [form, setForm] = useState<PersonFormState>(initial);
  const [newGroup, setNewGroup] = useState("");

  const toggleGroup = (group: string) => {
    setForm(current => ({
      ...current,
      groups: current.groups.includes(group)
        ? current.groups.filter(item => item !== group)
        : [...current.groups, group],
    }));
  };

  const addCustomGroup = (event: React.FormEvent) => {
    event.preventDefault();
    const group = newGroup.trim();
    if (!group) return;
    setForm(current => ({
      ...current,
      groups: current.groups.includes(group) ? current.groups : [...current.groups, group],
    }));
    setNewGroup("");
  };

  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        if (form.name.trim()) void submitOnce.run(() => onSave({ ...form, name: form.name.trim() }));
      }}
      className="rounded-2xl border-2 border-primary/20 bg-card p-5 shadow-sm"
    >
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-serif text-xl font-bold">{initial.name ? "Edit person" : `Add ${CATEGORY_SINGULAR[form.category]}`}</h2>
        <button type="button" onClick={onCancel} aria-label="Close person form" className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-muted">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-4">
        <div>
          <label htmlFor="person-name" className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Name</label>
          <input
            id="person-name"
            autoFocus
            required
            maxLength={120}
            value={form.name}
            onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
            placeholder="e.g. Sarah Johnson"
            className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm font-medium outline-none focus:border-primary"
          />
        </div>

        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Group</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Group">
            {CATEGORY_ORDER.map(category => (
              <button
                key={category}
                type="button"
                role="radio"
                aria-checked={form.category === category}
                onClick={() => setForm(current => ({ ...current, category }))}
                className={`rounded-xl border px-3 py-2 text-sm font-bold transition-colors ${form.category === category ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}
              >
                {CATEGORY_LABELS[category]}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Phone <span className="font-normal normal-case">(optional)</span></label>
            <input
              aria-label="Person phone"
              inputMode="tel"
              maxLength={40}
              value={form.phone}
              onChange={event => setForm(current => ({ ...current, phone: event.target.value }))}
              placeholder="(555) 555-5555"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Email <span className="font-normal normal-case">(optional)</span></label>
            <input
              aria-label="Person email"
              type="email"
              maxLength={254}
              value={form.email}
              onChange={event => setForm(current => ({ ...current, email: event.target.value }))}
              placeholder="name@example.com"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
            />
          </div>
        </div>

        <div>
          <label htmlFor="person-address" className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Address <span className="font-normal normal-case">(optional)</span></label>
          <input
            id="person-address"
            maxLength={300}
            value={form.address}
            onChange={event => setForm(current => ({ ...current, address: event.target.value }))}
            placeholder="e.g. 125 Elm St"
            className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
          />
        </div>

        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Photo URL <span className="font-normal normal-case">(optional)</span></label>
          <input
            aria-label="Person photo URL"
            type="url"
            maxLength={1000}
            value={form.photoUrl}
            onChange={event => setForm(current => ({ ...current, photoUrl: event.target.value }))}
            placeholder="https://…"
            className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
          />
        </div>

        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2 block">Labels <span className="font-normal normal-case">(optional)</span></label>
          <div className="flex flex-wrap gap-2">
            {[...new Set([...availableGroups, ...form.groups])].map(group => {
              const selected = form.groups.includes(group);
              return (
                <button
                  key={group}
                  type="button"
                  onClick={() => toggleGroup(group)}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                  }`}
                >
                  {selected && <Check className="mr-1 inline-block w-3 h-3" />}
                  {group}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex gap-2">
            <input
              aria-label="Add another relationship label"
              value={newGroup}
              maxLength={40}
              onChange={event => setNewGroup(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addCustomGroup(event);
                }
              }}
              placeholder="Add another label…"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs outline-none focus:border-primary"
            />
            <button type="button" onClick={addCustomGroup} disabled={!newGroup.trim()} className="rounded-lg border border-border px-3 py-1.5 text-xs font-bold text-muted-foreground hover:bg-muted disabled:opacity-40">
              Add label
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="person-notes" className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Notes <span className="font-normal normal-case">(optional)</span></label>
          <textarea
            id="person-notes"
            maxLength={1000}
            rows={3}
            value={form.notes}
            onChange={event => setForm(current => ({ ...current, notes: event.target.value }))}
            placeholder="Anything useful to remember…"
            className="w-full resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Last contacted <span className="font-normal normal-case">(optional)</span></label>
            <input
              aria-label="Last contacted date"
              type="date"
              value={form.lastContactedAt}
              onChange={event => setForm(current => ({ ...current, lastContactedAt: event.target.value }))}
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5 block">Next follow-up <span className="font-normal normal-case">(optional)</span></label>
            <input
              aria-label="Next follow-up date"
              type="date"
              value={form.nextFollowUpAt}
              onChange={event => setForm(current => ({ ...current, nextFollowUpAt: event.target.value }))}
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
            />
          </div>
        </div>
      </div>

      {error && <p role="alert" className="mt-3 text-sm font-medium text-destructive">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onCancel} className="flex-1 rounded-xl border border-border py-2.5 text-sm font-bold hover:bg-muted">
          Cancel
        </button>
        <button type="submit" disabled={saving || submitOnce.busy || !form.name.trim()} className="flex-1 rounded-xl bg-primary py-2.5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {saving ? "Saving…" : initial.name ? "Save changes" : `Add ${CATEGORY_SINGULAR[form.category]}`}
        </button>
      </div>
    </form>
  );
}

function PersonCard({ person, onEdit, onDelete }: { person: Person; onEdit: () => void; onDelete: () => void }) {
  const followUp = followUpLabel(person.nextFollowUpAt ?? null);
  return (
    <Card className="group transition-shadow hover:shadow-md">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10 text-sm font-bold text-primary">
            {person.photoUrl ? (
              <img src={person.photoUrl} alt={person.name} className="h-full w-full object-cover" />
            ) : (
              initials(person.name) || <UserRound className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-bold text-base">{person.name}</h3>
            {person.phone && <p className="truncate text-sm text-muted-foreground">{person.phone}</p>}
            {person.address && <p className="flex items-center gap-1 truncate text-xs text-muted-foreground"><MapPin className="h-3 w-3 shrink-0" />{person.address}</p>}
            {person.groups.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {person.groups.map(group => (
                  <span key={group} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                    <Tag className="w-2.5 h-2.5" />{group}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="flex shrink-0 gap-1 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100">
            <button onClick={onEdit} title={`Edit ${person.name}`} aria-label={`Edit ${person.name}`} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-primary/10 hover:text-primary">
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button onClick={onDelete} title={`Remove ${person.name}`} aria-label={`Remove ${person.name}`} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        {(person.phone || person.email) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {person.phone && (
              <a href={`tel:${person.phone}`} className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:text-primary">
                <Phone className="w-3 h-3" /> Call
              </a>
            )}
            {person.email && (
              <a href={`mailto:${person.email}`} className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:text-primary">
                <Mail className="w-3 h-3" /> Email
              </a>
            )}
          </div>
        )}
        {person.notes && (
          <p className="mt-3 whitespace-pre-line border-t border-border/70 pt-3 text-sm leading-relaxed text-muted-foreground">{person.notes}</p>
        )}
        {followUp && (
          <div className={`mt-3 flex items-center gap-1.5 text-xs font-bold ${person.nextFollowUpAt! < getLocalDateOnly() ? "text-destructive" : "text-primary"}`}>
            <CalendarClock className="w-3.5 h-3.5" /> {followUp}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ContractorForm({
  initial,
  onSave,
  onCancel,
  saving,
  error,
}: {
  initial: ContractorFormState;
  onSave: (form: ContractorFormState) => void;
  onCancel: () => void;
  saving: boolean;
  error?: string | null;
}) {
  const [form, setForm] = useState(initial);
  const set = <K extends keyof ContractorFormState>(key: K, value: ContractorFormState[K]) =>
    setForm(current => ({ ...current, [key]: value }));

  return (
    <form onSubmit={event => { event.preventDefault(); if (form.name.trim() && form.trade.trim()) onSave({ ...form, name: form.name.trim(), trade: form.trade.trim() }); }}
      className="rounded-2xl border-2 border-primary/20 bg-card p-5 shadow-sm">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="font-serif text-xl font-bold">{initial.name ? "Edit contractor" : "Add contractor"}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Save people you trust for home repairs and services.</p>
        </div>
        <button type="button" onClick={onCancel} aria-label="Close contractor form" className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Name</label>
            <input aria-label="Contractor name" autoFocus required maxLength={120} value={form.name} onChange={event => set("name", event.target.value)}
              placeholder="e.g. Northstar Plumbing"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm font-medium outline-none focus:border-primary" />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Trade or service</label>
            <input aria-label="Contractor trade or service" required maxLength={120} value={form.trade} onChange={event => set("trade", event.target.value)}
              placeholder="e.g. Plumber, HVAC, electrician"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm font-medium outline-none focus:border-primary" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Phone <span className="font-normal normal-case">(optional)</span></label>
            <input aria-label="Contractor phone" inputMode="tel" maxLength={40} value={form.phone} onChange={event => set("phone", event.target.value)}
              placeholder="(555) 555-5555"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary" />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Email <span className="font-normal normal-case">(optional)</span></label>
            <input aria-label="Contractor email" type="email" maxLength={254} value={form.email} onChange={event => set("email", event.target.value)}
              placeholder="service@example.com"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary" />
          </div>
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Past work <span className="font-normal normal-case">(optional)</span></label>
          <textarea aria-label="Contractor past work" maxLength={1600} rows={2} value={form.pastWork} onChange={event => set("pastWork", event.target.value)}
            placeholder="e.g. Repaired the cabin water heater in 2025"
            className="w-full resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary" />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Notes <span className="font-normal normal-case">(optional)</span></label>
          <textarea aria-label="Contractor notes" maxLength={1200} rows={3} value={form.notes} onChange={event => set("notes", event.target.value)}
            placeholder="Pricing, availability, specialty, or anything else useful…"
            className="w-full resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary" />
        </div>
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-sm font-semibold">
          <input type="checkbox" checked={form.preferred} onChange={event => set("preferred", event.target.checked)} className="h-4 w-4 accent-primary" />
          <Star className={`h-4 w-4 ${form.preferred ? "fill-primary text-primary" : "text-muted-foreground"}`} />
          Preferred contractor
        </label>
      </div>
      {error && <p role="alert" className="mt-3 text-sm font-medium text-destructive">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onCancel} className="flex-1 rounded-xl border border-border py-2.5 text-sm font-bold hover:bg-muted">Cancel</button>
        <button type="submit" disabled={saving || !form.name.trim() || !form.trade.trim()} className="flex-1 rounded-xl bg-primary py-2.5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {saving ? "Saving…" : initial.name ? "Save changes" : "Add contractor"}
        </button>
      </div>
    </form>
  );
}

function ContractorCard({ contractor, onEdit, onDelete, onMove, moving }: { contractor: Contractor; onEdit: () => void; onDelete: () => void; onMove: () => void; moving: boolean }) {
  return (
    <Card className="group transition-shadow hover:shadow-md">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Wrench className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate font-bold text-base">{contractor.name}</h3>
              {contractor.preferred && <Star className="h-3.5 w-3.5 shrink-0 fill-primary text-primary" aria-label="Preferred contractor" />}
            </div>
            <p className="mt-0.5 text-sm font-semibold text-primary">{contractor.trade}</p>
          </div>
          <div className="flex shrink-0 gap-1 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100">
            <button onClick={onEdit} title={`Edit ${contractor.name}`} aria-label={`Edit ${contractor.name}`} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-primary/10 hover:text-primary"><Pencil className="h-3.5 w-3.5" /></button>
            <button onClick={onDelete} title={`Remove ${contractor.name}`} aria-label={`Remove ${contractor.name}`} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        </div>
        {(contractor.phone || contractor.email) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {contractor.phone && <a href={`tel:${contractor.phone}`} className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:text-primary"><Phone className="h-3 w-3" /> Call</a>}
            {contractor.email && <a href={`mailto:${contractor.email}`} className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:text-primary"><Mail className="h-3 w-3" /> Email</a>}
          </div>
        )}
        {contractor.pastWork && <p className="mt-3 border-t border-border/70 pt-3 text-sm leading-relaxed text-muted-foreground"><span className="font-bold text-foreground">Past work:</span> {contractor.pastWork}</p>}
        {contractor.notes && <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{contractor.notes}</p>}
        <button type="button" onClick={onMove} disabled={moving} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50">
          <MoveRight className="h-3.5 w-3.5" /> {moving ? "Moving…" : "Move to Other"}
        </button>
      </CardContent>
    </Card>
  );
}

const GROUP_HINTS: Record<PersonCategory, string> = {
  family: "Parents, grandparents, aunts and uncles.",
  neighbor: "The people next door and down the street.",
  babysitter: "Sitters you call, with their numbers.",
  other: "Teachers, coaches, the doctor, friends and old contractors.",
};

/** Name + phone and Enter: the fast way to add a neighbor or sitter. */
function QuickAdd({ category, onAdded }: { category: PersonCategory; onAdded: () => Promise<unknown> }) {
  const createPerson = useCreatePerson();
  const submitOnce = useSubmitOnce();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    void submitOnce.run(save);
  };
  const save = async () => {
    setError(null);
    try {
      await createPerson.mutateAsync({ data: { name: name.trim(), phone: phone.trim() || null, category } });
      await onAdded();
      setName("");
      setPhone("");
      document.getElementById(`quick-add-${category}`)?.focus();
    } catch (err) {
      setError((err as any)?.data?.error || (err instanceof Error ? err.message : "Couldn't add them."));
    }
  };
  const singular = CATEGORY_SINGULAR[category];
  return (
    <form onSubmit={submit} className="mb-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id={`quick-add-${category}`} aria-label={`New ${singular}'s name`} maxLength={120} value={name} onChange={event => setName(event.target.value)}
          placeholder={`Add a ${singular}: name`}
          className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3.5 py-2 text-sm outline-none focus:border-primary" />
        <input aria-label={`New ${singular}'s phone`} inputMode="tel" maxLength={40} value={phone} onChange={event => setPhone(event.target.value)}
          placeholder="Phone (optional)"
          className="min-w-0 rounded-xl border border-border bg-background px-3.5 py-2 text-sm outline-none focus:border-primary sm:w-48" />
        <button type="submit" disabled={submitOnce.busy || !name.trim()} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-foreground px-4 py-2 text-sm font-bold text-background hover:opacity-90 disabled:opacity-40">
          <Plus className="h-4 w-4" /> Add
        </button>
      </div>
      {error && <p role="alert" className="mt-1.5 text-sm font-medium text-destructive">{error}</p>}
    </form>
  );
}

type PeopleView = "people" | "family" | "babysitter";

function readView(): PeopleView {
  const view = new URLSearchParams(window.location.search).get("view");
  return view === "babysitter" || view === "family" ? view : "people";
}

export default function People() {
  const { isLoaded: authLoaded, isSignedIn } = useAuth();
  const { preferences } = usePreferences();
  const queryClient = useQueryClient();
  const { data: people = [], isLoading: loadingPeople, isError: isPeopleError, error: peopleErrorObj, refetch: refetchPeople } = useGetPeople({
    query: { queryKey: getGetPeopleQueryKey(), enabled: !!isSignedIn }
  });
  const { data: contractors = [] } = useGetContractors(undefined, { query: { queryKey: getGetContractorsQueryKey(), enabled: !!isSignedIn } });
  const createPerson = useCreatePerson();
  const updatePerson = useUpdatePerson();
  const deletePersonMutation = useDeletePerson();
  const updateContractor = useUpdateContractor();
  const deleteContractorMutation = useDeleteContractor();

  const [view, setViewState] = useState<PeopleView>(readView);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<PersonFormState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [contractorForm, setContractorForm] = useState<ContractorFormState | null>(null);
  const [editingContractorId, setEditingContractorId] = useState<string | null>(null);
  const [movingContractorId, setMovingContractorId] = useState<string | null>(null);
  const [deletingPerson, setDeletingPerson] = useState<Person | null>(null);
  const [deletePersonError, setDeletePersonError] = useState<string | null>(null);
  const [deletingContractor, setDeletingContractor] = useState<Contractor | null>(null);
  const [deleteContractorError, setDeleteContractorError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const setView = (next: PeopleView) => {
    setViewState(next);
    const url = new URL(window.location.href);
    if (next !== "people") url.searchParams.set("view", next); else url.searchParams.delete("view");
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  };

  const labels = useMemo(() => [...new Set([...DEFAULT_GROUPS, ...people.flatMap(person => person.groups)])], [people]);
  const refreshPeople = useCallback(() => queryClient.invalidateQueries({ queryKey: getGetPeopleQueryKey() }), [queryClient]);

  const filteredPeople = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return people;
    return people.filter(person => [person.name, person.notes ?? "", person.phone ?? "", person.address ?? "", ...person.groups].join(" ").toLowerCase().includes(query));
  }, [people, search]);
  const grouped = useMemo(() => CATEGORY_ORDER.map(category => ({
    category,
    people: filteredPeople.filter(person => categoryOf(person) === category),
  })), [filteredPeople]);

  const dueFollowUps = useMemo(() => {
    const today = getLocalDateOnly();
    return people.filter(person => person.nextFollowUpAt && person.nextFollowUpAt <= today)
      .sort((a, b) => (a.nextFollowUpAt ?? "").localeCompare(b.nextFollowUpAt ?? ""));
  }, [people]);

  const startAdd = (category: PersonCategory = "other") => {
    setActionError(null);
    setEditingId(null);
    setForm(emptyForm(category));
  };

  const startEdit = (person: Person) => {
    setActionError(null);
    setEditingId(person.id);
    setForm({
      name: person.name,
      category: categoryOf(person),
      address: person.address ?? "",
      groups: person.groups,
      photoUrl: person.photoUrl ?? "",
      phone: person.phone ?? "",
      email: person.email ?? "",
      notes: person.notes ?? "",
      lastContactedAt: person.lastContactedAt ?? "",
      nextFollowUpAt: person.nextFollowUpAt ?? "",
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const savePerson = async (values: PersonFormState) => {
    setActionError(null);
    try {
      if (editingId) {
        await updatePerson.mutateAsync({ id: editingId, data: values });
      } else {
        await createPerson.mutateAsync({ data: values });
      }
      await refreshPeople();
      setForm(null);
      setEditingId(null);
    } catch (err) {
      setActionError((err as any)?.data?.error || (err instanceof Error ? err.message : "Unable to save person"));
    }
  };

  const performDeletePerson = async () => {
    if (!deletingPerson) return;
    setDeletePersonError(null);
    try {
      await deletePersonMutation.mutateAsync({ id: deletingPerson.id });
      await refreshPeople();
      setDeletingPerson(null);
    } catch (err) {
      setDeletePersonError((err as any)?.data?.error || (err instanceof Error ? err.message : "Unable to remove person"));
    }
  };

  const startEditContractor = (contractor: Contractor) => {
    setActionError(null);
    setEditingContractorId(contractor.id);
    setContractorForm({
      name: contractor.name,
      trade: contractor.trade,
      phone: contractor.phone ?? "",
      email: contractor.email ?? "",
      notes: contractor.notes ?? "",
      pastWork: contractor.pastWork ?? "",
      preferred: contractor.preferred,
    });
  };

  const saveContractor = async (values: ContractorFormState) => {
    if (!editingContractorId) return;
    setActionError(null);
    try {
      await updateContractor.mutateAsync({ id: editingContractorId, data: values });
      await queryClient.invalidateQueries({ queryKey: getGetContractorsQueryKey() });
      setContractorForm(null);
      setEditingContractorId(null);
    } catch (err) {
      setActionError((err as any)?.data?.error || (err instanceof Error ? err.message : "Unable to save contractor"));
    }
  };

  const moveContractor = async (contractor: Contractor) => {
    setActionError(null);
    setMovingContractorId(contractor.id);
    try {
      const response = await fetch(`/api/contractors/${encodeURIComponent(contractor.id)}/move-to-people`, { method: "POST" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't move that contractor.");
      }
      await Promise.all([refreshPeople(), queryClient.invalidateQueries({ queryKey: getGetContractorsQueryKey() })]);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setMovingContractorId(null);
    }
  };

  const performDeleteContractor = async () => {
    if (!deletingContractor) return;
    setDeleteContractorError(null);
    try {
      await deleteContractorMutation.mutateAsync({ id: deletingContractor.id });
      await queryClient.invalidateQueries({ queryKey: getGetContractorsQueryKey() });
      setDeletingContractor(null);
    } catch (err) {
      setDeleteContractorError((err as any)?.data?.error || (err instanceof Error ? err.message : "Unable to remove contractor"));
    }
  };

  if (!authLoaded) {
    return <PageSkeleton label="Loading people…" className="mx-auto max-w-5xl"><HeadingBones /><div className="grid gap-4 sm:grid-cols-2">{[0, 1, 2, 3].map(index => <CardBones key={index} lines={2} />)}</div></PageSkeleton>;
  }
  if (!isSignedIn) {
    return (
      <div className="mx-auto max-w-5xl text-center py-20">
        <h1 className="font-serif text-3xl font-bold">Please sign in</h1>
        <p className="mt-2 text-muted-foreground">You must be signed in to view your household people.</p>
      </div>
    );
  }
  // Contacts load per home, so a household with no home yet can't list them; "Your family"
  // (members and colours) doesn't need them, so it never waits on them.
  const peopleNotReady = loadingPeople ? (
    <PageSkeleton label="Loading people…"><div className="grid gap-4 sm:grid-cols-2">{[0, 1, 2, 3].map(index => <CardBones key={index} lines={2} />)}</div></PageSkeleton>
  ) : isPeopleError ? (
    <div className="py-16 text-center">
      <h2 className="font-serif text-2xl font-bold text-destructive">Something went wrong</h2>
      <p className="mt-2 text-muted-foreground">{(peopleErrorObj as Error)?.message || "Unable to load people"}</p>
      <button onClick={() => { void refetchPeople(); }} className="mt-4 rounded-xl bg-primary px-4 py-2 font-bold text-primary-foreground">Try again</button>
    </div>
  ) : null;

  const showDirectory = preferences.tabs.people.layout === "compact";
  const renderPeople = (list: Person[]) => showDirectory ? (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="divide-y divide-border">
        {list.map(person => (
          <div key={person.id} className="group flex items-center justify-between gap-4 p-4 hover:bg-muted/30">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10 text-xs font-bold text-primary">
                {person.photoUrl ? <img src={person.photoUrl} alt={person.name} className="h-full w-full object-cover" /> : initials(person.name) || <UserRound className="h-4 w-4" />}
              </div>
              <div className="min-w-0">
                <p className="truncate font-bold text-sm">{person.name}</p>
                <p className="truncate text-xs text-muted-foreground">{[person.phone, person.address].filter(Boolean).join(" · ") || person.groups.join(", ") || "No phone yet"}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <div className="flex gap-1">
                {person.phone && <a href={`tel:${person.phone}`} aria-label={`Call ${person.name}`} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"><Phone className="h-4 w-4" /></a>}
                {person.email && <a href={`mailto:${person.email}`} aria-label={`Email ${person.name}`} className="hidden h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted sm:flex"><Mail className="h-4 w-4" /></a>}
              </div>
              <button onClick={() => startEdit(person)} aria-label={`Edit ${person.name}`} title={`Edit ${person.name}`} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-primary/10 hover:text-primary"><Pencil className="h-4 w-4" /></button>
              <button onClick={() => { setDeletingPerson(person); setDeletePersonError(null); }} aria-label={`Remove ${person.name}`} title={`Remove ${person.name}`} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  ) : (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {list.map(person => (
        <PersonCard key={person.id} person={person} onEdit={() => startEdit(person)} onDelete={() => { setDeletingPerson(person); setDeletePersonError(null); }} />
      ))}
    </div>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-10">
      <header className="space-y-4">
        <div>
          <h1 className="font-serif text-4xl font-bold text-foreground">People</h1>
          <p className="mt-2 text-lg text-muted-foreground">Family, neighbors and sitters, with the numbers you need.</p>
        </div>
        <div className="flex w-full rounded-xl bg-muted p-1 sm:inline-flex sm:w-auto" role="tablist" aria-label="People views">
          {([["people", "People", UsersRound], ["family", "Your family", HeartHandshake], ["babysitter", "Babysitter info", Baby]] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`inline-flex min-h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-bold transition-colors sm:flex-none sm:px-4 ${view === id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Icon className="hidden h-4 w-4 sm:block" aria-hidden /> {label}
            </button>
          ))}
        </div>
      </header>

      {view !== "family" && peopleNotReady ? peopleNotReady : view === "babysitter" ? (
        <BabysitterInfoEditor people={people} />
      ) : view === "family" ? (
        // Who's in the family and their colours (moved here from Settings, which keeps a link).
        <div className="space-y-6">
          <TabSection id="family-members" />
          <TabSection id="family-colors" />
        </div>
      ) : (
        <>
          {actionError && !form && !contractorForm && (
            <div role="alert" className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive">
              {actionError}
              <button onClick={() => setActionError(null)} aria-label="Dismiss" className="text-destructive hover:opacity-80"><X className="h-4 w-4" /></button>
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                aria-label="Search people"
                value={search}
                onChange={event => setSearch(event.target.value)}
                placeholder="Search names, phones, notes…"
                className="w-full rounded-xl border border-border bg-background py-2 pl-9 pr-4 text-sm focus:border-primary focus:outline-none"
              />
            </div>
            <div className="flex gap-2 sm:ml-auto">
              <button onClick={() => { setImporting(open => !open); setForm(null); }} aria-expanded={importing} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-2 text-sm font-bold text-foreground hover:bg-muted sm:flex-none">
                <Upload className="h-4 w-4" /> Import list
              </button>
              <button onClick={() => { startAdd(); setImporting(false); }} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:bg-primary/90 sm:flex-none">
                <Plus className="h-4 w-4" /> Add person
              </button>
            </div>
          </div>

          {importing && <ImportPeoplePanel onClose={() => setImporting(false)} onAdded={refreshPeople} />}

          {form && (
            <PersonForm
              key={editingId ?? `new-${form.category}`}
              initial={form}
              availableGroups={labels}
              onSave={savePerson}
              onCancel={() => { setForm(null); setActionError(null); }}
              saving={createPerson.isPending || updatePerson.isPending}
              error={actionError}
            />
          )}

          {dueFollowUps.length > 0 && !search && (
            <section>
              <h2 className="mb-4 font-serif text-2xl font-bold text-foreground">Follow-ups due</h2>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {dueFollowUps.map(person => (
                  <PersonCard key={person.id} person={person} onEdit={() => startEdit(person)} onDelete={() => { setDeletingPerson(person); setDeletePersonError(null); }} />
                ))}
              </div>
            </section>
          )}

          {grouped.map(({ category, people: list }) => {
            if (search && list.length === 0 && !(category === "other" && contractors.length > 0)) return null;
            return (
              <section key={category} aria-labelledby={`people-${category}`}>
                <div className="mb-3 flex items-end justify-between gap-4">
                  <div>
                    <h2 id={`people-${category}`} className="font-serif text-2xl font-bold text-foreground">
                      {CATEGORY_LABELS[category]} <span className="text-base font-semibold text-muted-foreground">{list.length}</span>
                    </h2>
                    <p className="mt-0.5 text-sm text-muted-foreground">{GROUP_HINTS[category]}</p>
                  </div>
                  <button onClick={() => startAdd(category)} className="hidden shrink-0 text-sm font-bold text-primary hover:underline sm:inline">
                    More details…
                  </button>
                </div>
                {!search && <QuickAdd category={category} onAdded={refreshPeople} />}
                {list.length === 0 ? (
                  <p className="rounded-2xl border-2 border-dashed border-border p-5 text-center text-sm text-muted-foreground">
                    {search ? "No one here matches your search." : `No ${CATEGORY_LABELS[category].toLowerCase()} yet.`}
                  </p>
                ) : renderPeople(list)}

                {category === "other" && contractors.length > 0 && (
                  <details className="group/contractors mt-4 rounded-2xl border border-border bg-card shadow-sm">
                    <summary className="flex cursor-pointer list-none items-center gap-3 p-4 font-bold text-foreground">
                      <Wrench className="h-4 w-4 text-muted-foreground" />
                      Contractors from before <span className="text-sm font-semibold text-muted-foreground">{contractors.length}</span>
                      <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground transition-transform group-open/contractors:rotate-180" />
                    </summary>
                    <div className="space-y-4 border-t border-border p-4">
                      <p className="text-sm text-muted-foreground">
                        People no longer has a Contractors section. These are kept as they were; "Move to Other" makes one a regular person (trade and past work go in their notes).
                      </p>
                      {contractorForm && (
                        <ContractorForm
                          initial={contractorForm}
                          onSave={saveContractor}
                          onCancel={() => { setContractorForm(null); setActionError(null); }}
                          saving={updateContractor.isPending}
                          error={actionError}
                        />
                      )}
                      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {contractors.map(contractor => (
                          <ContractorCard
                            key={contractor.id}
                            contractor={contractor}
                            onEdit={() => startEditContractor(contractor)}
                            onDelete={() => { setDeletingContractor(contractor); setDeleteContractorError(null); }}
                            onMove={() => void moveContractor(contractor)}
                            moving={movingContractorId === contractor.id}
                          />
                        ))}
                      </div>
                    </div>
                  </details>
                )}
              </section>
            );
          })}
        </>
      )}

      <ConfirmActionDialog
        open={!!deletingPerson}
        onOpenChange={(open) => !open && setDeletingPerson(null)}
        title="Remove person?"
        description={`Are you sure you want to remove ${deletingPerson?.name}? This cannot be undone.`}
        confirmLabel="Remove"
        onConfirm={performDeletePerson}
        pending={deletePersonMutation.isPending}
        error={deletePersonError}
        destructive
      />
      <ConfirmActionDialog
        open={!!deletingContractor}
        onOpenChange={(open) => !open && setDeletingContractor(null)}
        title="Remove contractor?"
        description={`Are you sure you want to remove ${deletingContractor?.name}? This cannot be undone.`}
        confirmLabel="Remove"
        onConfirm={performDeleteContractor}
        pending={deleteContractorMutation.isPending}
        error={deleteContractorError}
        destructive
      />
    </div>
  );
}
