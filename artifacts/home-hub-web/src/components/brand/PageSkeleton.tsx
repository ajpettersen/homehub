import type { ReactNode } from "react";

/**
 * Loading placeholders in a page's real layout, in the theme's colours with a
 * slow shine (still for reduced motion). Use these instead of a spinner, so a
 * page appears in its own shape and fills in.
 */
export function Bone({ className = "" }: { className?: string }) {
  return <div className={`hh-bone rounded-xl ${className}`} aria-hidden="true" />;
}

/** A card-shaped placeholder with a few text lines. */
export function CardBones({ lines = 2, className = "" }: { lines?: number; className?: string }) {
  return (
    <div className={`rounded-2xl border border-border bg-card p-4 shadow-sm ${className}`} aria-hidden="true">
      <Bone className="mb-3 h-4 w-1/3" />
      {Array.from({ length: lines }, (_, index) => <Bone key={index} className={`mb-2 h-3 ${index % 2 ? "w-2/3" : "w-5/6"}`} />)}
    </div>
  );
}

/** Rows like a list (avatar or icon, a line, a button). */
export function RowBones({ rows = 4, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`divide-y divide-border rounded-2xl border border-border bg-card shadow-sm ${className}`} aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 p-4">
          <Bone className="h-9 w-9 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Bone className={`h-3.5 ${index % 3 === 1 ? "w-1/2" : "w-3/4"}`} />
            <Bone className="h-3 w-1/3" />
          </div>
          <Bone className="h-9 w-16 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** A page heading placeholder (the title and its line under it). */
export function HeadingBones() {
  return (
    <div className="space-y-2" aria-hidden="true">
      <Bone className="h-8 w-48 sm:h-10 sm:w-64" />
      <Bone className="h-3.5 w-64 max-w-full" />
    </div>
  );
}

/** Wraps a page's placeholders: says "Loading" to screen readers once. */
export function PageSkeleton({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`space-y-6 ${className}`} role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}
