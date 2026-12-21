import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** The page's dropdowns: Speaking voice and Music by voice (dark lists and arrows in dark mode). */
export const voiceSelectClass = "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm dark:[color-scheme:dark]";

/**
 * One setting on Settings → Voice: its name and one line on the left, the
 * control on the right. Rows stack when the card is narrow (phones), except
 * `inline` ones (a switch), which keep the control beside the words and are
 * one big label, so a tap anywhere on the row flips it (give the switch its
 * own `aria-label`). Needs an `@container` ancestor (WallScreenVoiceSection's root).
 */
export function VoiceSettingRow({ label, htmlFor, labelId, description, descriptionId, inline = false, children, below }: {
  label: string;
  /** The control's id, so the name is its `<label>`. */
  htmlFor?: string;
  /** For controls named with `aria-labelledby` (a slider, a switch). */
  labelId?: string;
  description?: ReactNode;
  descriptionId?: string;
  inline?: boolean;
  children?: ReactNode;
  /** Full-width extras under the row (times, advice, an error). */
  below?: ReactNode;
}) {
  const name = htmlFor && !inline
    ? <label htmlFor={htmlFor} id={labelId} className="block text-sm font-semibold">{label}</label>
    : <span id={labelId} className="block text-sm font-semibold">{label}</span>;
  const words = (
    <span className="block min-w-0 flex-1 space-y-0.5">
      {name}
      {description && <span id={descriptionId} className="block text-xs text-muted-foreground">{description}</span>}
    </span>
  );
  return (
    <div className="space-y-2 py-3">
      {inline ? (
        <label className="flex min-h-11 cursor-pointer items-center gap-4">
          {words}
          <span className="shrink-0">{children}</span>
        </label>
      ) : (
        <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center @lg:gap-6">
          {words}
          {children && <div className="flex w-full shrink-0 items-center gap-2 @lg:w-72 @lg:justify-end">{children}</div>}
        </div>
      )}
      {below}
    </div>
  );
}

/** A small "How it works" fold for the details a parent only needs when something isn't working. */
export function VoiceHowItWorks({ summary = "How it works", children }: { summary?: string; children: ReactNode }) {
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 font-semibold hover:text-foreground sm:min-h-8 [&::-webkit-details-marker]:hidden">
        {summary}
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-1.5 pb-1 pt-1 leading-relaxed">{children}</div>
    </details>
  );
}
