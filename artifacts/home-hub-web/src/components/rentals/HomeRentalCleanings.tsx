import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Sparkles } from "lucide-react";
import { clockLabel, dayLabel, rentalApi, timezoneQuery, type UpcomingCleaning } from "@/lib/rentals";
import { getLocalDateOnly } from "@/lib/dateOnly";

/** "Today" / "Tomorrow" read mid-sentence in lower case; "Tue, Dec 15" stays as it is. */
const inSentence = (label: string) => label === "Today" || label === "Tomorrow" ? label.toLowerCase() : label;

// Home's one line per rental: "Cabin cleaning Sat, Dec 21 · guests arrive 4 pm".
// Only when a cleaning is due within a week (or overdue). The signed-in app
// only: rental stays never reach the wall screen.

export function HomeRentalCleanings({ className = "" }: { className?: string }) {
  const [cleanings, setCleanings] = useState<UpcomingCleaning[]>([]);
  useEffect(() => {
    let live = true;
    rentalApi<{ cleanings: UpcomingCleaning[] }>(`/upcoming?${timezoneQuery()}`)
      .then(result => { if (live) setCleanings(result.cleanings); })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  if (cleanings.length === 0) return null;
  const today = getLocalDateOnly();
  return (
    <div className={`space-y-2 ${className}`} data-testid="home-rental-cleanings">
      {cleanings.map(cleaning => {
        const when = cleaning.status === "overdue" ? `was due ${inSentence(dayLabel(cleaning.date, today))}` : inSentence(dayLabel(cleaning.date, today));
        const arrival = cleaning.nextCheckIn
          ? cleaning.sameDay ? `guests arrive ${clockLabel(cleaning.checkInTime)} the same day` : `guests arrive ${inSentence(dayLabel(cleaning.nextCheckIn, today))}, ${clockLabel(cleaning.checkInTime)}`
          : "no guests booked after";
        return (
          <Link key={cleaning.propertyId} href={`/tasks?view=maintenance&property=${encodeURIComponent(cleaning.propertyId)}`}
            className={`flex min-h-11 items-center gap-3 rounded-2xl border px-4 py-3 text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${cleaning.status === "overdue" ? "border-destructive/40 bg-destructive/5" : cleaning.sameDay || cleaning.status === "today" ? "border-amber-500/40 bg-amber-500/5" : "border-border bg-card"}`}>
            <Sparkles className="h-5 w-5 shrink-0 text-primary" />
            <span className="min-w-0">
              <span className="font-bold">{cleaning.propertyName} cleaning {when}</span>
              <span className="text-muted-foreground"> · {arrival}</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
