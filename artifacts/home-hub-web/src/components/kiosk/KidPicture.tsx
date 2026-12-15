import { routineIcon } from "./routineIcons";

// A chore's or reward's picture on the wall screen (the server picks it:
// a parent's choice, else a guess from the title, api-server lib/kidPictures.ts),
// so a kid who can't read yet can still find theirs. Same set as routine steps.

const SIZES = {
  sm: { box: "h-10 w-10 rounded-xl", icon: "h-6 w-6" },
  md: { box: "h-12 w-12 rounded-2xl", icon: "h-7 w-7" },
  lg: { box: "h-14 w-14 rounded-2xl", icon: "h-8 w-8" },
  /** The Rewards sheet's tiles: big enough to pick by picture alone. */
  xl: { box: "h-20 w-20 rounded-3xl", icon: "h-12 w-12" },
} as const;

export function KidPicture({ icon, size = "md", done = false, tone = "primary" }: {
  icon: string | null | undefined; size?: keyof typeof SIZES; done?: boolean; tone?: "primary" | "amber";
}) {
  const Icon = routineIcon(icon ?? "star");
  const { box, icon: glyph } = SIZES[size];
  const colors = done ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
    : tone === "amber" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
    : "bg-primary/12 text-primary";
  return (
    <span className={`flex shrink-0 items-center justify-center ${box} ${colors}`} aria-hidden="true">
      <Icon className={glyph} />
    </span>
  );
}
