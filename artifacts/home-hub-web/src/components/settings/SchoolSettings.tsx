import { SchoolCalendarSection } from "@/components/settings/SchoolCalendarSection";
import { SchoolRotationSection } from "@/components/settings/SchoolRotationSection";
import { WallScreenSchoolSection } from "@/components/settings/WallScreenSchoolSection";

/** Settings → Calendars & weather → School: the school calendar, the rotation day, each kid's recess, and the school breakfast menu, in one card. */
export function SchoolSettings() {
  return (
    <div className="space-y-6">
      <section aria-labelledby="school-calendar-title" className="space-y-3">
        <h3 id="school-calendar-title" className="text-sm font-bold text-foreground">School calendar</h3>
        <SchoolCalendarSection />
      </section>
      <section aria-labelledby="school-rotation-title" className="space-y-3 border-t border-border pt-5">
        <h3 id="school-rotation-title" className="text-sm font-bold text-foreground">Rotation day</h3>
        <SchoolRotationSection />
      </section>
      <section aria-labelledby="school-recess-title" className="space-y-3 border-t border-border pt-5">
        <h3 id="school-recess-title" className="text-sm font-bold text-foreground">Recess times</h3>
        <WallScreenSchoolSection part="recess" />
      </section>
      <section aria-labelledby="school-breakfast-title" className="space-y-3 border-t border-border pt-5">
        <h3 id="school-breakfast-title" className="text-sm font-bold text-foreground">School breakfast</h3>
        <WallScreenSchoolSection part="breakfast" />
      </section>
    </div>
  );
}
