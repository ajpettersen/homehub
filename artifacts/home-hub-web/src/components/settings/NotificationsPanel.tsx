import { Bell } from "lucide-react";
import { NotificationScheduleSection, WebNotificationsSection } from "@/components/settings/NotificationsSettings";
import { AccordionSection } from "@/components/settings/SettingsShared";

/** Settings → Account & household → Notifications (moved out of pages/Settings.tsx unchanged). */
export function NotificationsPanel({ canManageNotificationSchedule }: { canManageNotificationSchedule: boolean }) {
  return (
    <AccordionSection
      icon={<Bell className="w-4 h-4" />}
      title="Phone Notifications"
      summary={<span className="text-xs text-muted-foreground">Household reminder schedule and this phone’s alerts</span>}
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
