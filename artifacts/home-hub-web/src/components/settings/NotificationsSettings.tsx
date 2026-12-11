import React, { useState, useEffect } from "react";
import { useGetNotificationPreferences, useUpdateNotificationPreferences, getGetNotificationPreferencesQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Home, Bell, BellOff, Smartphone, Loader2 } from "lucide-react";
import { disableWebPush, enableWebPush, getCurrentWebPushSubscription, isStandaloneWebApp, supportsWebPush } from "@/lib/webPush";
import { getResolvedTimeZone } from "@/lib/dateOnly";

// Settings → Account → Notifications: the household schedule and this phone.

export function WebNotificationsSection() {
  const supported = supportsWebPush();
  const standalone = isStandaloneWebApp();
  const [enabled, setEnabled] = useState(false);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!supported) {
      setChecking(false);
      return;
    }
    getCurrentWebPushSubscription()
      .then(subscription => setEnabled(Notification.permission === "granted" && subscription !== null))
      .catch(() => setEnabled(false))
      .finally(() => setChecking(false));
  }, [supported]);

  const handleToggle = async () => {
    setSaving(true);
    setMessage(null);
    try {
      if (enabled) {
        await disableWebPush();
        setEnabled(false);
        setMessage("Notifications are off on this phone.");
      } else {
        await enableWebPush();
        setEnabled(true);
        setMessage("Notifications are on for this phone.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update notifications.");
    } finally {
      setSaving(false);
    }
  };

  if (!supported) {
    return (
      <div className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground" data-testid="status-web-push-unsupported">
        This browser does not support Home Screen push notifications. On iPhone, use iOS 16.4 or newer and open HomeHub from its Home Screen icon.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-xl bg-primary/10 p-2 text-primary">
          <Smartphone className="h-4 w-4" />
        </div>
        <div>
          <p className="text-sm font-semibold text-foreground">
            {standalone ? "Home Screen app detected" : "Save HomeHub to your Home Screen"}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {standalone
              ? "HomeHub can alert this phone about dated Tasks, chores, recurring maintenance, and workout check-ins even when the app is closed."
              : "For the best phone experience—especially on iPhone—use Share → Add to Home Screen, open that HomeHub icon, then turn notifications on here."}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={handleToggle}
        disabled={checking || saving}
        data-testid="button-toggle-web-notifications"
        className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-colors disabled:opacity-50 ${
          enabled
            ? "border border-border bg-muted text-foreground hover:bg-muted/80"
            : "bg-primary text-primary-foreground hover:bg-primary/90"
        }`}
      >
        {enabled ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
        {saving ? "Saving…" : enabled ? "Turn off notifications" : "Turn on notifications"}
      </button>
      <p
        className={`text-xs ${enabled ? "text-green-700" : "text-muted-foreground"}`}
        data-testid="status-web-notifications"
      >
        {message ?? (checking ? "Checking this phone…" : enabled ? "Notifications are on for this phone." : "Notifications are off for this phone.")}
      </p>
    </div>
  );
}

export const COMMON_US_TIME_ZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
];

export function getTimeZoneLabel(timeZone: string) {
  try {
    const name = new Intl.DateTimeFormat(undefined, { timeZone, timeZoneName: "long" })
      .formatToParts(new Date())
      .find(part => part.type === "timeZoneName")?.value;
    return name ? `${timeZone.replace(/_/g, " ")} (${name})` : timeZone.replace(/_/g, " ");
  } catch {
    return timeZone.replace(/_/g, " ");
  }
}

export function getFriendlyTime(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return time;
  const date = new Date(2000, 0, 1, hours, minutes);
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}

export function NotificationScheduleSection({ canManageSchedule }: { canManageSchedule: boolean }) {
  const queryClient = useQueryClient();
  const deviceTimeZone = getResolvedTimeZone();
  const {
    data: preferences,
    isLoading,
    isError,
    error: loadError,
  } = useGetNotificationPreferences({ query: { queryKey: getGetNotificationPreferencesQueryKey() } });
  const updatePreferences = useUpdateNotificationPreferences();
  const [timezone, setTimezone] = useState(deviceTimeZone);
  const [dueReminderTime, setDueReminderTime] = useState("08:00");
  const [workoutFollowUpTime, setWorkoutFollowUpTime] = useState("08:00");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  useEffect(() => {
    if (!preferences) return;
    setTimezone(preferences.timezone || deviceTimeZone);
    setDueReminderTime(preferences.dueReminderTime || "08:00");
    setWorkoutFollowUpTime(preferences.workoutFollowUpTime || "08:00");
  }, [preferences, deviceTimeZone]);

  const timeZones = React.useMemo(() => {
    let supported: string[] = [];
    try {
      const supportedValuesOf = (Intl as typeof Intl & {
        supportedValuesOf?: (key: "timeZone") => string[];
      }).supportedValuesOf;
      supported = supportedValuesOf ? supportedValuesOf("timeZone") : [];
    } catch {
      supported = [];
    }
    return Array.from(new Set([deviceTimeZone, timezone, ...COMMON_US_TIME_ZONES, ...supported]));
  }, [deviceTimeZone, timezone]);

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaveMessage(null);
    try {
      await updatePreferences.mutateAsync({
        data: { timezone, dueReminderTime, workoutFollowUpTime },
      });
      await queryClient.invalidateQueries({ queryKey: getGetNotificationPreferencesQueryKey() });
      setSaveMessage("Household notification schedule saved.");
    } catch (error) {
      setSaveMessage(error instanceof Error ? error.message : "Could not save the household notification schedule.");
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading household notification schedule">
        <div className="h-16 animate-pulse rounded-xl bg-muted" />
        <div className="h-12 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  if (isError) {
    return (
      <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
        Could not load the household notification schedule. {loadError instanceof Error ? loadError.message : "Please try again."}
      </div>
    );
  }

  const current = preferences ?? { timezone: deviceTimeZone, dueReminderTime: "08:00", workoutFollowUpTime: "08:00" };
  if (!canManageSchedule) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground" data-testid="text-notification-schedule-read-only">
          You can view this household schedule, but only an approved linked family adult can change it. These times apply to every family device.
        </div>
        <dl className="grid gap-2 rounded-xl border border-border bg-background/60 p-3 text-sm sm:grid-cols-3">
          <div><dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Household time zone</dt><dd className="mt-1 font-semibold text-foreground" data-testid="text-notification-timezone">{getTimeZoneLabel(current.timezone)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Due-date reminders</dt><dd className="mt-1 font-semibold text-foreground" data-testid="text-due-reminder-time">{getFriendlyTime(current.dueReminderTime)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Workout follow-up</dt><dd className="mt-1 font-semibold text-foreground" data-testid="text-workout-follow-up-time">{getFriendlyTime(current.workoutFollowUpTime)}</dd></div>
        </dl>
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="space-y-4">
      <div>
        <label htmlFor="notification-timezone" className="text-sm font-bold text-foreground">Household time zone</label>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">This is the clock used for reminders on every family device.</p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <select id="notification-timezone" value={timezone} onChange={event => setTimezone(event.target.value)} data-testid="select-notification-timezone" className="min-h-11 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary">
            {timeZones.map(zone => <option key={zone} value={zone}>{getTimeZoneLabel(zone)}</option>)}
          </select>
          <button type="button" onClick={() => setTimezone(deviceTimeZone)} data-testid="button-use-device-timezone" className="min-h-11 rounded-lg border border-border bg-background px-3 py-2 text-xs font-bold text-foreground hover:bg-muted">
            Use this device time zone
          </button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-background/60 p-3">
          <label htmlFor="due-reminder-time" className="text-sm font-bold text-foreground">Due-date reminder time</label>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">Dated Tasks, chores, and recurring maintenance reminders use this time. Default: 8:00 AM.</p>
          <input id="due-reminder-time" type="time" value={dueReminderTime} onChange={event => setDueReminderTime(event.target.value)} required data-testid="input-due-reminder-time" className="mt-2 min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary" />
        </div>
        <div className="rounded-xl border border-border bg-background/60 p-3">
          <label htmlFor="workout-follow-up-time" className="text-sm font-bold text-foreground">Workout follow-up time</label>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">Workout check-ins arrive the following morning because workouts currently have scheduled dates, not start times.</p>
          <input id="workout-follow-up-time" type="time" value={workoutFollowUpTime} onChange={event => setWorkoutFollowUpTime(event.target.value)} required data-testid="input-workout-follow-up-time" className="mt-2 min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary" />
        </div>
      </div>
      <button type="submit" disabled={updatePreferences.isPending} data-testid="button-save-notification-schedule" className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 sm:w-auto">
        {updatePreferences.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        {updatePreferences.isPending ? "Saving schedule…" : "Save schedule"}
      </button>
      {saveMessage && <p role={saveMessage.startsWith("Household") ? "status" : "alert"} data-testid="status-notification-schedule-save" className={`text-xs font-medium ${saveMessage.startsWith("Household") ? "text-green-700" : "text-destructive"}`}>{saveMessage}</p>}
    </form>
  );
}
