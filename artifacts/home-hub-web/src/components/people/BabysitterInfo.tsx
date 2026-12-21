import { getResolvedTimeZone } from "@/lib/dateOnly";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetPeopleQueryKey, useCreatePerson, type Person } from "@workspace/api-client-react";
import { Baby, Check, Monitor, Moon, Phone, Plus, ShieldAlert } from "lucide-react";
import { CATEGORY_LABELS, type PersonCategory } from "./categories";
import { tonightSummary, useSitterCheckIn } from "./SitterCheckIn";
import { NativeSelect } from "@/components/ui/native-select";

// Babysitter info: what a sitter needs (instructions + phone numbers), written
// here and shown on the wall screen's Babysitter tab only while a parent has
// it switched on. The switch is also in Settings → Wall screen.

export type ShownMode = "off" | "on" | "until";
export interface BabysitterInfoData {
  sections: Array<{ key: string; text: string }>;
  contacts: Array<{ personId: string; label: string }>;
  show911: boolean;
  showPoisonControl: boolean;
  shownMode: ShownMode;
  shownUntil: string | null;
  shownNow: boolean;
  canEdit: boolean;
  limits: { sectionChars: number; contacts: number; labelChars: number };
  sectionDefs: Array<{ key: string; title: string }>;
  poisonControlPhone: string;
  /** Tonight's check-in notes: null when there are none or sitter mode is off. */
  tonight: SitterTonight | null;
  /** The last notes used, only to prefill the next check-in (parents only). */
  tonightDefaults: SitterTonight | null;
  /** False until migration 0125: sitter mode then turns on without asking. */
  tonightReady: boolean;
  /** The household's kids, oldest first. */
  kids: Array<{ id: string; name: string }>;
  tonightLimits: { textChars: number };
  screenChoices: Array<{ key: string; label: string }>;
}
export interface SitterTonight {
  bedtimes: Array<{ memberId: string; time: string | null; flexible: boolean }>;
  screenChoice: string | null;
  screenNote: string;
  food: string;
  where: string;
  homeAt: string | null;
  notes: string;
}
export type ShownRequest = { mode: "on" } | { mode: "until"; until: Date };

const PLACEHOLDERS: Record<string, string> = {
  bedtime: "e.g. Emma 7:30 (2 books, nightlight on). Liam 8:30, lights out by 9.",
  routine: "e.g. Bath after dinner, brush teeth, one show max before bed.",
  food: "e.g. Dinner is in the fridge, 350° for 20 min. Snacks in the pantry, no candy after 6.",
  allergies: "e.g. Liam: peanuts (EpiPen in the kitchen drawer by the fridge).",
  medications: "e.g. None tonight. Tylenol for fever only after calling us.",
  rules: "e.g. No screens after 8. Dog stays in the kitchen. Don't open the door for anyone.",
  wifi: "e.g. Network: Home5G · Password: …",
  where: "e.g. First aid kit under the bathroom sink. Flashlight in the hall closet. Breaker box in the basement.",
  emergency: "e.g. Our address: 123 Elm St. Nearest hospital: … Spare key with the Larsons next door.",
};

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? "Something went wrong. Please try again.");
  return body;
}

export function useBabysitterInfo() {
  const [data, setData] = useState<BabysitterInfoData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await readJson<BabysitterInfoData>(await fetch("/api/babysitter", { cache: "no-store" })));
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const save = useCallback(async (values: Partial<Pick<BabysitterInfoData, "sections" | "contacts" | "show911" | "showPoisonControl">>) => {
    const next = await readJson<BabysitterInfoData>(await fetch("/api/babysitter", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values),
    }));
    setData(next);
    return next;
  }, []);
  const setShown = useCallback(async (mode: ShownMode, until?: Date) => {
    const next = await readJson<BabysitterInfoData>(await fetch("/api/babysitter/shown", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      // The zone decides when plain "on" ends (10 PM here).
      body: JSON.stringify({ mode, until: until?.toISOString(), timezone: getResolvedTimeZone() }),
    }));
    setData(next);
    return next;
  }, []);
  /** Tonight's notes; with `shown`, sitter mode is turned on in the same call. */
  const saveTonight = useCallback(async (tonight: SitterTonight, shown?: ShownRequest) => {
    const response = await fetch("/api/babysitter/tonight", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...tonight,
        timezone: getResolvedTimeZone(),
        shown: shown ? { mode: shown.mode, until: shown.mode === "until" ? shown.until.toISOString() : undefined } : undefined,
      }),
    });
    if (response.status === 409) {
      // Sitter mode ran out while this page was open: show it as off.
      void reload();
      throw new Error("Sitter mode has already turned off. Turn it on again to add tonight's notes.");
    }
    const next = await readJson<BabysitterInfoData>(response);
    setData(next);
    return next;
  }, [reload]);
  return { data, loadError, reload, save, setShown, saveTonight };
}

/** 8 AM tomorrow, or 8 AM today if it's still the middle of the night. */
export function nextMorning(now = new Date()): Date {
  const morning = new Date(now);
  if (now.getHours() >= 5) morning.setDate(morning.getDate() + 1);
  morning.setHours(8, 0, 0, 0);
  return morning;
}

export function formatUntil(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return `${time} today`;
  if (date.toDateString() === tomorrow.toDateString()) return `${time} tomorrow`;
  return `${date.toLocaleDateString([], { weekday: "long" })} ${time}`;
}

/**
 * Off / on until tomorrow morning / on until turned off. Turning it on from
 * off asks the sitter check-in first (SitterCheckIn.tsx); switching between
 * the two "on" choices or off saves right away. While it's on, tonight's
 * notes can be changed here too.
 */
export function BabysitterShowSwitch({ data, setShown, saveTonight }: {
  data: BabysitterInfoData;
  setShown: (mode: ShownMode, until?: Date) => Promise<unknown>;
  saveTonight: (tonight: SitterTonight, shown?: ShownRequest) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checkIn = useSitterCheckIn({ data, setShown, saveTonight });
  const morning = nextMorning();
  const morningLabel = morning.toDateString() === new Date().toDateString() ? "On until 8 AM" : "On until 8 AM tomorrow";
  const current: "off" | "morning" | "on" | "until" = !data.shownNow ? "off" : data.shownMode === "on" ? "on" : "until";
  const pick = async (mode: ShownMode, until?: Date) => {
    setBusy(true);
    setError(null);
    try {
      if (mode !== "off" && !data.shownNow) await checkIn.turnOn(mode, until);
      else await setShown(mode, until);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const summary = tonightSummary(data.tonight);
  const options: Array<{ id: string; label: string; active: boolean; onClick: () => void }> = [
    { id: "off", label: "Off", active: current === "off", onClick: () => void pick("off") },
    { id: "morning", label: morningLabel, active: current === "until", onClick: () => void pick("until", morning) },
    { id: "on", label: "On until 10 PM", active: current === "on", onClick: () => void pick("on") },
  ];
  return (
    <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${data.shownNow ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>
          <Monitor className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-bold text-foreground">Babysitter tab on the wall screen</h3>
          <p className="mt-0.5 text-sm text-muted-foreground" aria-live="polite">
            {!data.shownNow
              ? "Off. The wall screen shows no phone numbers or instructions."
              : data.shownMode === "until" && data.shownUntil
                ? `Showing until ${formatUntil(data.shownUntil)}, then it turns itself off.`
                : data.shownUntil
                  ? `Showing until ${formatUntil(data.shownUntil)}, then it turns itself off with tonight's notes.`
                  : "Showing until someone turns it off."}
          </p>
        </div>
      </div>
      {data.canEdit ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-3" role="group" aria-label="Show the Babysitter tab">
          {options.map(option => (
            <button
              key={option.id}
              type="button"
              disabled={busy}
              onClick={option.onClick}
              aria-pressed={option.active}
              className={`rounded-xl border px-3 py-2.5 text-sm font-bold transition-colors disabled:opacity-60 ${option.active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted"}`}
            >
              {option.active && <Check className="mr-1 inline-block h-4 w-4" />}{option.label}
            </button>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">Only a parent can turn it on or off.</p>
      )}
      {data.canEdit && data.shownNow && data.tonightReady && (
        <div className="mt-3 flex items-start gap-x-3 rounded-xl bg-muted/60 px-3 py-2.5 text-sm">
          <Moon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1 text-foreground">
            <span className="font-semibold">Tonight: </span>
            <span className="text-muted-foreground">{summary ?? "no notes for the sitter"}</span>
          </span>
          <button type="button" onClick={checkIn.editTonight} data-testid="button-sitter-edit-tonight" className="-my-3 min-h-11 shrink-0 px-1 font-bold text-primary hover:underline">
            {summary ? "Edit" : "Add notes"}
          </button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm font-medium text-destructive">{error}</p>}
      {checkIn.dialog}
    </div>
  );
}

const DEFAULT_LABEL: Record<PersonCategory, string> = { family: "", neighbor: "Neighbor", babysitter: "Sitter", other: "" };

export function BabysitterInfoEditor({ people }: { people: Person[] }) {
  const { data, loadError, reload, save, setShown, saveTonight } = useBabysitterInfo();
  const queryClient = useQueryClient();
  const createPerson = useCreatePerson();
  const [sections, setSections] = useState<Record<string, string>>({});
  const [contacts, setContacts] = useState<Array<{ personId: string; label: string }>>([]);
  const [show911, setShow911] = useState(true);
  const [showPoison, setShowPoison] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [quick, setQuick] = useState({ name: "", phone: "", category: "other" as PersonCategory });
  const [quickError, setQuickError] = useState<string | null>(null);

  // Start the form from what's saved (once, and again after each save).
  useEffect(() => {
    if (!data || dirty) return;
    setSections(Object.fromEntries(data.sections.map(section => [section.key, section.text])));
    setContacts(data.contacts);
    setShow911(data.show911);
    setShowPoison(data.showPoisonControl);
  }, [data, dirty]);

  const withPhone = useMemo(() => people.filter(person => person.phone?.trim()), [people]);
  const byCategory = useMemo(() => {
    const order: PersonCategory[] = ["family", "neighbor", "babysitter", "other"];
    return order.map(category => ({ category, people: withPhone.filter(person => (person.category ?? "other") === category) }))
      .filter(group => group.people.length > 0);
  }, [withPhone]);

  if (loadError) {
    return (
      <div role="alert" className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5 text-sm text-destructive">
        {loadError} <button type="button" onClick={() => void reload()} className="ml-2 font-bold underline">Try again</button>
      </div>
    );
  }
  if (!data) return <div className="h-64 hh-bone rounded-2xl" />;
  const canEdit = data.canEdit;
  const picked = new Map(contacts.map(contact => [contact.personId, contact]));
  const change = () => { setDirty(true); setMessage(null); };

  const togglePerson = (person: Person) => {
    change();
    setContacts(current => current.some(c => c.personId === person.id)
      ? current.filter(c => c.personId !== person.id)
      : [...current, { personId: person.id, label: DEFAULT_LABEL[(person.category ?? "other") as PersonCategory] ?? "" }]);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await save({
        sections: data.sectionDefs.map(def => ({ key: def.key, text: sections[def.key] ?? "" })),
        contacts,
        show911,
        showPoisonControl: showPoison,
      });
      setDirty(false);
      setMessage({ error: false, text: data.shownNow ? "Saved. The wall screen shows it within a minute." : "Saved. Turn the tab on above when the sitter comes." });
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const quickAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!quick.name.trim() || !quick.phone.trim()) return;
    setQuickError(null);
    try {
      const person = await createPerson.mutateAsync({ data: { name: quick.name.trim(), phone: quick.phone.trim(), category: quick.category } });
      await queryClient.invalidateQueries({ queryKey: getGetPeopleQueryKey() });
      change();
      setContacts(current => [...current, { personId: person.id, label: DEFAULT_LABEL[quick.category] }]);
      setQuick({ name: "", phone: "", category: quick.category });
    } catch (err) {
      setQuickError((err as any)?.data?.error || (err instanceof Error ? err.message : "Couldn't add them."));
    }
  };

  const input = "w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary disabled:opacity-70";
  return (
    <div className="space-y-6">
      <BabysitterShowSwitch data={data} setShown={setShown} saveTonight={saveTonight} />

      <form onSubmit={submit} className="space-y-6">
        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h2 className="font-serif text-2xl font-bold text-foreground">Instructions</h2>
          <p className="mt-1 text-sm text-muted-foreground">Short and plain reads best on the wall. Leave a box empty to skip it.</p>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {data.sectionDefs.map(def => (
              <div key={def.key}>
                <label htmlFor={`sitter-${def.key}`} className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">{def.title}</label>
                <textarea
                  id={`sitter-${def.key}`}
                  rows={3}
                  maxLength={data.limits.sectionChars}
                  disabled={!canEdit}
                  value={sections[def.key] ?? ""}
                  onChange={event => { change(); setSections(current => ({ ...current, [def.key]: event.target.value })); }}
                  placeholder={PLACEHOLDERS[def.key]}
                  className={`${input} resize-y`}
                />
              </div>
            ))}
          </div>
          {sections.wifi?.trim() && (
            <p className="mt-3 text-xs text-muted-foreground">The Wi-Fi password shows on the wall only while the Babysitter tab is on.</p>
          )}
        </section>

        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h2 className="font-serif text-2xl font-bold text-foreground">Phone numbers</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick who the sitter can call, and add a label like "Mom", "Grandma" or "Pediatrician". Only people with a phone number are listed.
          </p>
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-sm font-semibold">
              <input type="checkbox" disabled={!canEdit} checked={show911} onChange={event => { change(); setShow911(event.target.checked); }} className="h-4 w-4 accent-primary" />
              <ShieldAlert className="h-4 w-4 text-destructive" /> 911 (emergency)
            </label>
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-sm font-semibold">
              <input type="checkbox" disabled={!canEdit} checked={showPoison} onChange={event => { change(); setShowPoison(event.target.checked); }} className="h-4 w-4 accent-primary" />
              <Phone className="h-4 w-4 text-primary" /> Poison Control {data.poisonControlPhone}
            </label>
          </div>
          {byCategory.length === 0 ? (
            <p className="mt-4 rounded-xl border-2 border-dashed border-border p-4 text-sm text-muted-foreground">
              No one with a phone number yet. Add people below, or on the People tab.
            </p>
          ) : byCategory.map(group => (
            <div key={group.category} className="mt-5">
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{CATEGORY_LABELS[group.category]}</h3>
              <ul className="space-y-2">
                {group.people.map(person => {
                  const pick = picked.get(person.id);
                  return (
                    <li key={person.id} className={`flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-2.5 ${pick ? "border-primary/40 bg-primary/5" : "border-border"}`}>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                        <input type="checkbox" disabled={!canEdit} checked={!!pick} onChange={() => togglePerson(person)} className="h-4 w-4 shrink-0 accent-primary" aria-label={`Show ${person.name}`} />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-bold">{person.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">{person.phone}</span>
                        </span>
                      </label>
                      {pick && (
                        <input
                          aria-label={`Label for ${person.name}`}
                          disabled={!canEdit}
                          maxLength={data.limits.labelChars}
                          value={pick.label}
                          onChange={event => { change(); const label = event.target.value; setContacts(current => current.map(c => c.personId === person.id ? { ...c, label } : c)); }}
                          placeholder="Label, e.g. Mom"
                          className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm outline-none focus:border-primary sm:w-48"
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {contacts.length > data.limits.contacts && (
            <p role="alert" className="mt-3 text-sm font-medium text-destructive">Pick at most {data.limits.contacts} people.</p>
          )}
        </section>

        {canEdit && (
          <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card/95 p-3 shadow-lg backdrop-blur">
            <button type="submit" disabled={saving || !dirty || contacts.length > data.limits.contacts} className="rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
              {saving ? "Saving…" : "Save babysitter info"}
            </button>
            {message ? (
              <p role={message.error ? "alert" : "status"} className={`text-sm font-medium ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>
            ) : dirty ? <p className="text-sm text-muted-foreground">Unsaved changes</p> : null}
          </div>
        )}
      </form>

      {canEdit && (
        <form onSubmit={quickAdd} className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h3 className="flex items-center gap-2 font-bold text-foreground"><Baby className="h-4 w-4 text-primary" /> Someone missing?</h3>
          <p className="mt-1 text-sm text-muted-foreground">Add a grandparent, the doctor or a neighbor to People and pick them in one step.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
            <input aria-label="New contact name" maxLength={120} value={quick.name} onChange={event => setQuick(q => ({ ...q, name: event.target.value }))} placeholder="Name" className={input} />
            <input aria-label="New contact phone" inputMode="tel" maxLength={40} value={quick.phone} onChange={event => setQuick(q => ({ ...q, phone: event.target.value }))} placeholder="Phone" className={input} />
            <NativeSelect aria-label="New contact group" value={quick.category} onChange={event => setQuick(q => ({ ...q, category: event.target.value as PersonCategory }))} className="w-full">
              {(Object.keys(CATEGORY_LABELS) as PersonCategory[]).map(category => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
            </NativeSelect>
            <button type="submit" disabled={createPerson.isPending || !quick.name.trim() || !quick.phone.trim()} className="inline-flex items-center justify-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-bold hover:bg-muted disabled:opacity-50">
              <Plus className="h-4 w-4" /> Add & pick
            </button>
          </div>
          {quickError && <p role="alert" className="mt-2 text-sm font-medium text-destructive">{quickError}</p>}
          {dirty && <p className="mt-2 text-xs text-muted-foreground">Remember to save above.</p>}
        </form>
      )}
    </div>
  );
}
