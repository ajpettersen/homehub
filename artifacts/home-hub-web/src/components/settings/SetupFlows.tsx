import { Link } from "wouter";
import { ChevronRight, ListChecks, Sparkle } from "lucide-react";

/**
 * Settings → Advanced → Setup: the two whole-household setup flows. The quick setups for
 * chores, maintenance, and meals & shopping are on their own tabs (Kids, Maintenance, Kitchen).
 */
export function SetupFlows({ isAdmin }: { isAdmin: boolean }) {
  const flows = [
    { href: "/start", icon: Sparkle, title: "Start here", body: "Your home, the kids' ages, calendars and the wall screen, one step at a time." },
    ...(isAdmin ? [{ href: "/setup", icon: ListChecks, title: "Add starter lists", body: "Add missing starter lists, chores and tasks." }] : []),
  ];
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-border rounded-xl border border-border">
        {flows.map(({ href, icon: Icon, title, body }) => (
          <li key={href}>
            <Link href={href} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-muted/50">
              <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-foreground">{title}</span>
                <span className="block text-sm text-muted-foreground">{body}</span>
              </span>
              <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        Quick setups for chores, maintenance, and meals &amp; shopping are on the Kids, Maintenance and Kitchen tabs.
      </p>
    </div>
  );
}
