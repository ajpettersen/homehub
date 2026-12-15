import { Bell } from "lucide-react";
import { Link } from "wouter";
import { NotificationScheduleSection, WebNotificationsSection } from "@/components/settings/NotificationsSettings";
import { AccordionSection } from "@/components/settings/SettingsShared";
import { useQuery } from "@tanstack/react-query";
import { WORKOUT_REMINDER_KEY, WorkoutReminderSetting, readWorkoutReminder } from "@/components/workouts/WorkoutReminderSetting";

/** Settings → Account & household → Notifications (moved out of pages/Settings.tsx unchanged). */
export function NotificationsPanel({ canManageNotificationSchedule }: { canManageNotificationSchedule: boolean }) {
  // Only parents have workouts; the section stays away for everyone else.
  const workoutReminder = useQuery({ queryKey: WORKOUT_REMINDER_KEY, queryFn: readWorkoutReminder, retry: false });
  return (
    <AccordionSection
      icon={<Bell className="w-4 h-4" />}
      title="Phone notifications"
      summary={<span className="text-xs text-muted-foreground">Reminder times, your workout reminder and this phone’s alerts</span>}
      defaultOpen={false}
    >
      <div className="space-y-6">
        <div>
          <h2 className="text-sm font-bold text-foreground">Household reminder schedule</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Set when household reminders are sent, then choose whether this individual phone receives them.</p>
          <div className="mt-3">
            <NotificationScheduleSection canManageSchedule={canManageNotificationSchedule} />
          </div>
        </div>
        {workoutReminder.isSuccess && <div className="border-t border-border pt-5" data-testid="settings-workout-reminder">
          <h2 className="text-sm font-bold text-foreground">Your workouts</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Just for you, off until you turn it on. Workouts shows in the menu once you have one: <Link href="/workouts" className="font-bold text-primary hover:underline" data-testid="link-open-workouts">open Workouts</Link>.</p>
          <div className="mt-3">
            <WorkoutReminderSetting />
          </div>
        </div>}
        <div className="border-t border-border pt-5">
          <h2 className="text-sm font-bold text-foreground">This phone</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Push alerts are enabled separately on each device.</p>
          <div className="mt-3">
            <WebNotificationsSection />
          </div>
        </div>
      </div>
    </AccordionSection>
  );
}
