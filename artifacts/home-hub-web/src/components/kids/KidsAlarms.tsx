import { useState } from "react";
import { Link } from "wouter";
import { settingsLink } from "@/lib/settingsLinks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClock, AlertTriangle, ChevronRight, Loader2, Moon, Pencil } from "lucide-react";
import { connectionsChanged } from "@/lib/connectionHealth";
import { PersonAvatar } from "@/components/PersonAvatar";
import { getResolvedTimeZone } from "@/lib/dateOnly";

interface HatchAlarm {
  id: string; kind: "wake" | "bedtime"; name: string; enabled: boolean; wakeTime: string | null; days: string;
  /** Hatch's day bits: Sunday 1, Monday 2 … Saturday 64. Missing from older servers. */
  daysMask?: number;
  /** Whether HomeHub can change it (Restore 1st gen IoT, 2 and 3 alarms only). Missing from older servers. */
  editable?: boolean;
}
interface LightOwner { id: number; name: string; color: string }
interface HatchDevice {
  id: string; name: string; product: string; modelName: string | null; alarmsSupported: boolean; alarms: HatchAlarm[];
  /** Whose light, when a parent said. Missing from older servers. */
  owner?: LightOwner | null;
}
interface Person { id: number; name: string; color: string; role: string }
interface HatchAlarmsResponse {
  configured: boolean;
  unavailable: boolean;
  /** Why `unavailable`: only "sign_in" means the saved Hatch login was refused. Missing on older servers. */
  problem?: "sign_in" | "read" | "busy" | "unreachable" | null;
  stale: boolean;
  devices: HatchDevice[];
  canManage: boolean;
  /** A parent: may say whose a light is and change alarms. Missing from older servers. */
  canEdit?: boolean;
  /** Who a light can belong to (parents only). */
  people?: Person[];
  connectedAs: string | null;
  /** "app" when a parent signed in here; "env" when it was set up on the server. */
  source: "app" | "env" | null;
}

const MODEL_NAMES: Record<string, string> = {
  restMini: "Hatch Rest Mini",
  restPlus: "Hatch Rest+",
  restBaby: "Hatch Rest (original)",
  restore: "Hatch Restore (original)",
  riot: "Hatch Rest (2nd gen)",
  riotPlus: "Hatch Rest+ (2nd gen)",
  restoreIot: "Hatch Restore",
  restoreV4: "Hatch Restore 2",
  restoreV5: "Hatch Restore 3",
};

/** Kids' lights first (in the family's order), then grown-ups', then lights nobody's been given. */
function orderedDevices(devices: HatchDevice[], people: Person[]): HatchDevice[] {
  const rank = new Map(people.map((person, index) => [person.id, index]));
  const position = (device: HatchDevice) => (device.owner ? rank.get(device.owner.id) ?? people.length : people.length + 1);
  return devices.map((device, index) => ({ device, index }))
    .sort((a, b) => position(a.device) - position(b.device) || a.index - b.index)
    .map(entry => entry.device);
}

function modelName(device: HatchDevice): string {
  return device.modelName ?? MODEL_NAMES[device.product] ?? "Hatch device";
}

const DAY_BITS: Array<{ bit: number; short: string; name: string }> = [
  { bit: 2, short: "M", name: "Monday" }, { bit: 4, short: "T", name: "Tuesday" }, { bit: 8, short: "W", name: "Wednesday" },
  { bit: 16, short: "T", name: "Thursday" }, { bit: 32, short: "F", name: "Friday" }, { bit: 64, short: "S", name: "Saturday" },
  { bit: 1, short: "S", name: "Sunday" },
];

class AlarmChangeError extends Error {
  constructor(message: string, readonly problem: string | null) { super(message); }
}

async function changeAlarm(deviceId: string, alarm: HatchAlarm, change: { enabled?: boolean; wakeTime?: string; daysMask?: number }): Promise<void> {
  const response = await fetch(`/api/hatch/lights/${encodeURIComponent(deviceId)}/alarms/${encodeURIComponent(alarm.id)}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      seen: { enabled: alarm.enabled, wakeTime: alarm.wakeTime, daysMask: alarm.daysMask ?? 0 },
      ...change,
      timezone: getResolvedTimeZone(),
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string; problem?: string } | null;
    throw new AlarmChangeError(body?.error ?? "Couldn't change the alarm. Check it in the Hatch app.", body?.problem ?? null);
  }
}

function AlarmSwitch({ on, label, disabled, onToggle }: { on: boolean; label: string; disabled: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors after:absolute after:inset-x-0 after:-inset-y-2 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50 ${on ? "bg-primary" : "bg-muted-foreground/30"}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-background shadow transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  );
}

function AlarmEditor({ alarm, saving, onSave, onCancel }: {
  alarm: HatchAlarm; saving: boolean; onSave: (change: { wakeTime?: string; daysMask?: number }) => void; onCancel: () => void;
}) {
  const [time, setTime] = useState(alarm.wakeTime ?? "07:00");
  const [mask, setMask] = useState(alarm.daysMask ?? 0);
  const repeats = (alarm.daysMask ?? 0) !== 0;
  const change: { wakeTime?: string; daysMask?: number } = {};
  if (time && time !== alarm.wakeTime) change.wakeTime = time;
  if (repeats && mask !== alarm.daysMask) change.daysMask = mask;
  const nothing = Object.keys(change).length === 0;
  return (
    <form
      className="mt-2 space-y-3 rounded-2xl border border-border bg-muted/40 p-3"
      onSubmit={event => { event.preventDefault(); if (!saving && !nothing && (!repeats || mask !== 0)) onSave(change); }}
    >
      <label className="block text-sm font-bold">
        Wake-up time
        <input
          type="time"
          value={time}
          onChange={event => setTime(event.target.value)}
          required
          className="mt-1 block w-full max-w-40 rounded-xl border-2 border-border bg-background px-3 py-2 text-base font-normal tabular-nums focus:border-primary focus:outline-none"
        />
      </label>
      {repeats ? (
        <fieldset>
          <legend className="text-sm font-bold">Days</legend>
          <div className="mt-1 grid max-w-80 grid-cols-7 gap-1">
            {DAY_BITS.map(day => {
              const on = (mask & day.bit) !== 0;
              return (
                <button
                  key={day.bit}
                  type="button"
                  aria-pressed={on}
                  aria-label={day.name}
                  title={day.name}
                  onClick={() => setMask(mask ^ day.bit)}
                  className={`flex h-11 w-full items-center justify-center rounded-xl text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground hover:bg-muted"}`}
                >
                  {day.short}
                </button>
              );
            })}
          </div>
          {mask === 0 && <p className="mt-1 text-xs font-semibold text-destructive">Pick at least one day.</p>}
        </fieldset>
      ) : (
        <p className="text-xs text-muted-foreground">This one goes off once. Change its days in the Hatch app.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving || nothing || (repeats && mask === 0)}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} className="min-h-11 rounded-full border border-border px-4 text-sm font-bold hover:bg-muted disabled:opacity-50">Cancel</button>
      </div>
    </form>
  );
}

function AlarmRow({ deviceId, alarm, canEdit }: { deviceId: string; alarm: HatchAlarm; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const mutation = useMutation({
    mutationFn: (change: { enabled?: boolean; wakeTime?: string; daysMask?: number }) => changeAlarm(deviceId, alarm, change),
    onSuccess: async () => {
      setEditing(false);
      await queryClient.invalidateQueries({ queryKey: ["hatch-alarms"] });
    },
    // Whatever happened, show the alarm as Hatch holds it now.
    onError: () => void queryClient.invalidateQueries({ queryKey: ["hatch-alarms"] }),
  });
  const editable = canEdit && alarm.editable === true;
  const label = alarm.kind === "wake" ? "wake-up" : "bedtime";
  return (
    <li className="@container py-3">
      <div className={`flex items-center justify-between gap-3 ${alarm.enabled ? "" : "[&_.alarm-text]:opacity-50"}`}>
        <div className="alarm-text min-w-0">
          <p className="whitespace-nowrap font-serif text-3xl font-bold tabular-nums">{formatWakeTime(alarm.wakeTime)}</p>
          <p className="text-sm text-muted-foreground">{alarm.name} · {alarm.days}</p>
        </div>
        {editable ? (
          <div className="flex shrink-0 items-center gap-2">
            {!editing && (
              <button
                type="button"
                onClick={() => { mutation.reset(); setEditing(true); }}
                disabled={mutation.isPending}
                aria-label={`Change the ${formatWakeTime(alarm.wakeTime)} ${label}`}
                className="inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full border border-border text-xs font-bold hover:bg-muted disabled:opacity-50 @md:px-3"
              >
                <Pencil className="h-4 w-4 @md:h-3.5 @md:w-3.5" aria-hidden /><span className="hidden @md:inline">Change</span>
              </button>
            )}
            {mutation.isPending && !editing ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Saving" /> : null}
            <AlarmSwitch
              on={alarm.enabled}
              label={`${alarm.enabled ? "Turn off" : "Turn on"} the ${formatWakeTime(alarm.wakeTime)} ${label}`}
              disabled={mutation.isPending}
              onToggle={() => mutation.mutate({ enabled: !alarm.enabled })}
            />
          </div>
        ) : (
          <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${alarm.enabled ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200" : "bg-muted text-muted-foreground"}`}>
            {alarm.enabled ? "On" : "Off"}
          </span>
        )}
      </div>
      {editing && (
        <AlarmEditor alarm={alarm} saving={mutation.isPending} onSave={change => mutation.mutate(change)} onCancel={() => { setEditing(false); mutation.reset(); }} />
      )}
      {mutation.isError && (
        <p role="alert" className="mt-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive">{mutation.error.message}</p>
      )}
    </li>
  );
}

function AlarmGroup({ title, alarms, deviceId, canEdit }: { title: string; alarms: HatchAlarm[]; deviceId: string; canEdit: boolean }) {
  if (alarms.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">{title}</p>
      <ul className="divide-y divide-border">
        {alarms.map(alarm => <AlarmRow key={alarm.id} deviceId={deviceId} alarm={alarm} canEdit={canEdit} />)}
      </ul>
    </div>
  );
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

function OwnerPicker({ device, people }: { device: HatchDevice; people: Person[] }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: async (memberId: number | null) => {
      const response = await fetch(`/api/hatch/lights/${encodeURIComponent(device.id)}/owner`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId }),
      });
      if (!response.ok) throw new Error(await errorMessage(response, "Couldn't save that. Please try again."));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["hatch-alarms"] }),
  });
  const id = `owner-${device.id}`;
  const kids = people.filter(person => person.role === "child");
  const grownUps = people.filter(person => person.role !== "child");
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm font-bold text-foreground">Whose light?</label>
        <select
          id={id}
          value={device.owner ? String(device.owner.id) : ""}
          disabled={save.isPending}
          onChange={event => save.mutate(event.target.value ? Number(event.target.value) : null)}
          className="min-h-11 min-w-0 max-w-full flex-1 rounded-xl border-2 border-border bg-background px-3 text-sm font-semibold focus:border-primary focus:outline-none disabled:opacity-50 sm:flex-none"
        >
          <option value="">Nobody picked</option>
          {kids.length > 0 && <optgroup label="Kids">{kids.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</optgroup>}
          {grownUps.length > 0 && <optgroup label="Grown-ups">{grownUps.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</optgroup>}
        </select>
        {save.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Saving" />}
      </div>
      {save.isError && <p role="alert" className="mt-1 text-sm font-semibold text-destructive">{save.error.message}</p>}
    </div>
  );
}

function DeviceCard({ device, canEdit, people }: { device: HatchDevice; canEdit: boolean; people: Person[] }) {
  const owner = device.owner ?? null;
  const anyEditable = device.alarms.some(alarm => alarm.editable === true);
  return (
    <section className="rounded-3xl border-2 border-border bg-card p-5 shadow-sm">
      <div className="mb-4 flex items-center gap-3">
        {owner ? (
          <PersonAvatar memberId={owner.id} name={owner.name} color={owner.color} className="h-10 w-10 text-sm font-bold" decorative />
        ) : (
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Moon className="h-5 w-5" aria-hidden /></div>
        )}
        <div className="min-w-0">
          <h3 className="truncate font-bold text-foreground">{owner ? `${firstName(owner.name)}'s light` : device.name}</h3>
          <p className="truncate text-xs font-semibold text-muted-foreground">{owner ? `${device.name} · ${modelName(device)}` : modelName(device)}</p>
        </div>
      </div>
      {canEdit && people.length > 0 && <OwnerPicker device={device} people={people} />}
      {!device.alarmsSupported ? (
        <p className="text-sm text-muted-foreground">HomeHub couldn't read this device's schedules just now.</p>
      ) : device.alarms.length === 0 ? (
        <p className="text-sm text-muted-foreground">No wake-up or bedtime schedule found. Some Hatch models only keep their schedules inside the device.</p>
      ) : (
        <div className="space-y-4">
          <AlarmGroup title="Wake-up" alarms={device.alarms.filter(alarm => alarm.kind === "wake")} deviceId={device.id} canEdit={canEdit} />
          <AlarmGroup title="Bedtime" alarms={device.alarms.filter(alarm => alarm.kind === "bedtime")} deviceId={device.id} canEdit={canEdit} />
          {canEdit && !anyEditable && (
            <p className="text-xs text-muted-foreground">Can't change this one from HomeHub yet. Use the Hatch app.</p>
          )}
        </div>
      )}
    </section>
  );
}

/** "06:45" -> "6:45 AM" */
function formatWakeTime(time: string | null): string {
  const match = time ? /^(\d{2}):(\d{2})$/.exec(time) : null;
  if (!match) return "No time set";
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

/** Where Hatch is connected and signed in to again: Settings → Home & devices → Hatch. */
const HATCH_SETTINGS = settingsLink("connections", "hatch");

async function fetchAlarms(): Promise<HatchAlarmsResponse> {
  const response = await fetch("/api/hatch/alarms", { credentials: "include" });
  if (!response.ok) throw new Error("Couldn't load the alarms");
  return response.json() as Promise<HatchAlarmsResponse>;
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

function ConnectForm({ intro, submitLabel }: { intro: string; submitLabel: string }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const connect = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/hatch/connection", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) throw new Error(await errorMessage(response, "Couldn't connect to Hatch. Please try again."));
    },
    onSuccess: async () => {
      setPassword("");
      await queryClient.invalidateQueries({ queryKey: ["hatch-alarms"] });
      connectionsChanged();
    },
  });

  return (
    <form
      className="w-full max-w-md space-y-3"
      onSubmit={event => { event.preventDefault(); if (!connect.isPending) connect.mutate(); }}
    >
      <p className="text-sm text-muted-foreground">{intro}</p>
      <label className="block text-sm font-bold">
        Hatch email
        <input
          type="email"
          name="hatch-email"
          value={email}
          onChange={event => setEmail(event.target.value)}
          autoComplete="off"
          required
          className="mt-1 w-full rounded-xl border-2 border-border bg-background px-3 py-2.5 text-base font-normal focus:border-primary focus:outline-none"
        />
      </label>
      <label className="block text-sm font-bold">
        Hatch password
        <input
          type="password"
          name="hatch-password"
          value={password}
          onChange={event => setPassword(event.target.value)}
          autoComplete="off"
          required
          className="mt-1 w-full rounded-xl border-2 border-border bg-background px-3 py-2.5 text-base font-normal focus:border-primary focus:outline-none"
        />
      </label>
      {connect.isError && <p role="alert" className="text-sm font-semibold text-destructive">{connect.error.message}</p>}
      <button
        type="submit"
        disabled={connect.isPending || !email.trim() || !password}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50"
      >
        {connect.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        {connect.isPending ? "Connecting…" : submitLabel}
      </button>
      <p className="text-xs text-muted-foreground">
        This is the same login you use in the Hatch app. HomeHub stores the password encrypted and only uses it to read your kids' alarms.
      </p>
    </form>
  );
}

function ConnectionFooter({ email }: { email: string }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const disconnect = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/hatch/connection", { method: "DELETE", credentials: "include" });
      if (!response.ok) throw new Error(await errorMessage(response, "Couldn't disconnect Hatch. Please try again."));
    },
    onSuccess: async () => {
      setConfirming(false);
      await queryClient.invalidateQueries({ queryKey: ["hatch-alarms"] });
      connectionsChanged();
    },
  });

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-sm text-muted-foreground">
      <span>Connected as <strong className="text-foreground">{email}</strong></span>
      {confirming ? (
        <span className="flex items-center gap-2">
          <span className="font-semibold text-foreground">Disconnect Hatch?</span>
          <button onClick={() => disconnect.mutate()} disabled={disconnect.isPending} className="min-h-11 rounded-lg bg-destructive px-3 text-xs font-bold text-destructive-foreground disabled:opacity-50">
            {disconnect.isPending ? "Disconnecting…" : "Yes, disconnect"}
          </button>
          <button onClick={() => setConfirming(false)} disabled={disconnect.isPending} className="min-h-11 rounded-lg border border-border px-3 text-xs font-bold hover:bg-muted">Cancel</button>
        </span>
      ) : (
        <button onClick={() => setConfirming(true)} className="min-h-11 rounded-lg border border-border px-3 text-xs font-bold hover:bg-muted">Disconnect</button>
      )}
      {disconnect.isError && <p role="alert" className="w-full text-sm font-semibold text-destructive">{disconnect.error.message}</p>}
    </div>
  );
}

export function KidsAlarms() {
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["hatch-alarms"],
    queryFn: fetchAlarms,
    staleTime: 60_000,
    retry: false,
  });

  if (isLoading) {
    return <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Loading alarms…</div>;
  }

  if (isError || !data) {
    return (
      <div className="flex items-center gap-3 rounded-3xl border-2 border-destructive/20 bg-destructive/5 p-4">
        <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" />
        <p className="flex-1 text-sm font-medium text-destructive">Couldn't load the alarms.</p>
        <button onClick={() => void refetch()} className="min-h-11 rounded-lg border border-destructive/30 px-3 text-xs font-bold hover:bg-destructive/10">Retry</button>
      </div>
    );
  }

  if (!data.configured) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-dashed border-border bg-card px-4 py-3">
        <AlarmClock className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        {data.canManage ? (
          <Link href={HATCH_SETTINGS} className="flex min-h-11 flex-1 items-center gap-1 text-sm font-semibold text-primary hover:underline">
            Connect Hatch in Settings to see the kids' wake-up alarms <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        ) : (
          <p className="flex-1 text-sm text-muted-foreground">Ask a parent to connect Hatch, and the kids' wake-up alarms will show up here.</p>
        )}
      </div>
    );
  }

  if (data.unavailable) {
    // Ask for the password again only when Hatch actually refused it (or an older server didn't say).
    const askToSignIn = data.problem === "sign_in" || data.problem == null;
    const message =
      data.problem === "sign_in" ? "Hatch didn't accept the saved email and password."
      : data.problem === "read" ? "Signed in to Hatch, but HomeHub couldn't read your lights. Try again in a few minutes."
      : data.problem === "busy" ? "Hatch asked HomeHub to slow down. Try again in a few minutes."
      : data.problem === "unreachable" ? "HomeHub couldn't reach Hatch just now. Try again in a few minutes."
      : "HomeHub couldn't reach Hatch just now. If you changed your Hatch password, sign in again in Settings.";
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-3xl border-2 border-destructive/20 bg-destructive/5 p-4">
          <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" />
          <p className="flex-1 text-sm font-medium text-destructive">{message}</p>
          <button onClick={() => void refetch()} disabled={isFetching} className="min-h-11 rounded-lg border border-destructive/30 px-3 text-xs font-bold hover:bg-destructive/10 disabled:opacity-50">Retry</button>
        </div>
        {askToSignIn && data.canManage && data.source === "app" && (
          <Link href={HATCH_SETTINGS} className="inline-flex min-h-11 items-center gap-1 rounded-xl text-sm font-semibold text-primary hover:underline">
            Sign in to Hatch again in Settings <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        )}
      </div>
    );
  }

  if (data.devices.length === 0) {
    return <p className="py-12 text-center text-muted-foreground">No Hatch devices were found on the connected account.</p>;
  }

  return (
    <div className="space-y-4">
      {data.stale && (
        <p role="status" className="rounded-2xl bg-amber-100 px-4 py-2 text-sm font-semibold text-amber-900">
          Hatch didn't answer just now, so these may be a little out of date.
        </p>
      )}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {orderedDevices(data.devices, data.people ?? []).map(device => (
          <DeviceCard key={device.id} device={device} canEdit={data.canEdit === true} people={data.people ?? []} />
        ))}
      </div>
    </div>
  );
}

/**
 * Settings → Home & devices → Hatch: connecting, signing in again and disconnecting live here
 * only. Kids → Alarms shows the lights and links here when there's nothing to show.
 */
export function HatchConnectionSettings() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["hatch-alarms"],
    queryFn: fetchAlarms,
    staleTime: 60_000,
    retry: false,
  });
  if (isLoading) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Checking Hatch…</p>;
  if (isError || !data) {
    return (
      <p className="text-sm text-destructive">
        Couldn't check Hatch. <button type="button" onClick={() => void refetch()} className="min-h-11 font-bold underline">Try again</button>
      </p>
    );
  }
  if (!data.canManage) return <p className="text-sm text-muted-foreground">A household admin connects Hatch.</p>;
  const lights = data.devices.length;
  const alarmsLink = <Link href="/kids?view=alarms" className="font-semibold text-primary hover:underline">Kids → Alarms</Link>;
  if (!data.configured) {
    return <ConnectForm intro="Sign in with the Hatch app's email and password to see the kids' wake-up alarms in Kids → Alarms." submitLabel="Connect Hatch" />;
  }
  if (data.source === "env") {
    return <p className="text-sm text-muted-foreground">Hatch is set up on the server. Its alarms are in {alarmsLink}.</p>;
  }
  const refused = data.unavailable && (data.problem === "sign_in" || data.problem == null);
  return (
    <div className="space-y-4">
      {refused ? (
        <ConnectForm intro="Hatch didn't accept the saved email and password. Sign in again." submitLabel="Sign in again" />
      ) : (
        <p className="text-sm text-muted-foreground">
          {data.unavailable ? "Connected, but HomeHub couldn't read the lights just now." : `Connected: ${lights} light${lights === 1 ? "" : "s"}.`} Their alarms are in {alarmsLink}.
        </p>
      )}
      {data.connectedAs && <ConnectionFooter email={data.connectedAs} />}
    </div>
  );
}
