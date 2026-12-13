import { Link } from "wouter";
import { ArrowRight, Sparkle } from "lucide-react";
import { homeSetupHref } from "@/lib/homeSetupApi";

// Ways into quick setup from the Maintenance and Kids pages. Parents only;
// the setup page checks again.

/** A list this short gets the bigger card. */
export const SHORT_LIST = 5;

export function QuickSetupButton({ part, propertyId }: { part: "home" | "kids"; propertyId?: string }) {
  return (
    // Icon only on mid widths, where page headers are crowded (Maintenance has four buttons
    // beside the home tabs); the words stay for screen readers and as a tooltip.
    <Link href={homeSetupHref(part, propertyId)} data-testid={`quick-setup-${part}`} title="Quick setup"
      className="flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border-2 border-primary/30 bg-primary/5 px-5 py-2.5 font-bold text-primary hover:bg-primary/10 md:max-xl:px-3">
      <Sparkle className="h-5 w-5" aria-hidden="true" /> <span className="md:max-xl:sr-only">Quick setup</span>
    </Link>
  );
}

const COPY = {
  home: {
    title: "Set up this home's maintenance in a few taps",
    body: "Answer a few questions (furnace, water heater, gutters…) and get a full schedule to look over and add at once.",
  },
  kids: {
    title: "Set up chores for every kid at once",
    body: "Pick each kid's age and what they can do. Get chores, points and routines to look over and add at once.",
  },
};

export function QuickSetupCard({ part, propertyId }: { part: "home" | "kids"; propertyId?: string }) {
  const copy = COPY[part];
  return (
    <Link href={homeSetupHref(part, propertyId)} data-testid={`quick-setup-card-${part}`}
      className="flex items-center gap-4 rounded-2xl border-2 border-primary/30 bg-primary/5 p-4 hover:bg-primary/10">
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
        <Sparkle className="h-6 w-6" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-bold text-foreground">{copy.title}</span>
        <span className="block text-sm text-muted-foreground">{copy.body}</span>
      </span>
      <ArrowRight className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
    </Link>
  );
}
