import * as React from "react"
import { cn } from "@/lib/utils"

// The app's dropdown: a plain <select>, so phones and computers still open their
// own picker, dressed like Input. The arrow and the dark picker are `.native-select`
// in index.css. Pass only layout (width, flex, margin) from outside, plus
// `border-2 border-border` where the form around it uses the heavier fields.
//
// 44 px tall, for a finger. size="sm" is for a dropdown inside a list row (that tall
// on phones only), and `md:h-10` lines one up with a plain Input beside it.

export interface NativeSelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  size?: "default" | "sm"
}

const NativeSelect = React.forwardRef<HTMLSelectElement, NativeSelectProps>(
  ({ className, size = "default", ...props }, ref) => {
    return (
      <select
        className={cn(
          // Says its own weight, case and spacing: many sit inside a bold, uppercase label.
          "native-select h-11 min-w-0 max-w-full truncate rounded-xl border border-input bg-background pl-3 pr-8 text-sm font-normal normal-case tracking-normal text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 transition-colors shadow-sm",
          size === "sm" && "md:h-9",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
NativeSelect.displayName = "NativeSelect"

export { NativeSelect }
