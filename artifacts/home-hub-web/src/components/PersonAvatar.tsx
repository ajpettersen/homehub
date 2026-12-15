import { useContext, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { personColor, personStyle } from "@/lib/personColors";
import { AvatarNamesContext, avatarUrl, idsByName, useAvatarVersions } from "@/lib/memberAvatars";

// A person's round chip, everywhere a person shows (the app and the wall
// screen): their photo inside a ring of their colour when a parent has set one
// (People → Your family → photos), otherwise their letter(s) on their colour,
// exactly as before. Size and type come from `className` (e.g. "h-10 w-10 text-sm"),
// so it drops in where the letter circle was.

export interface PersonAvatarProps {
  /** The family member's id, when the caller knows it. */
  memberId?: string | number | null;
  /** Their name: the label, and how to find their photo when there's no id. */
  name: string;
  color: string | null | undefined;
  /** What the letter circle shows (defaults to the name's first letter). */
  label?: ReactNode;
  className?: string;
  style?: CSSProperties;
  title?: string;
  /** Hidden from screen readers when the name is already next to it. */
  decorative?: boolean;
  /** No photo, even if there is one (e.g. a tiny dot where a face wouldn't read). */
  lettersOnly?: boolean;
}

/** The app's own family list, only when a chip knows just a name. */
function useAppNames(enabled: boolean): Map<string, string> {
  const query = useQuery({
    queryKey: ["member-avatar-names"],
    queryFn: async () => {
      const response = await fetch("/api/family-members", { credentials: "include" });
      if (!response.ok) return new Map<string, string>();
      return idsByName(await response.json() as Array<{ id: string; name: string }>);
    },
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return query.data ?? NO_NAMES;
}
const NO_NAMES = new Map<string, string>();
/** The colour ring's width: a share of the chip (percentages of an absolute child are the chip's own size). */
const RING = "max(2px, 7%)";

export function PersonAvatar({ memberId, name, color, label, className = "h-10 w-10 text-sm font-bold", style, title, decorative, lettersOnly }: PersonAvatarProps) {
  const { source, versions } = useAvatarVersions();
  const pageNames = useContext(AvatarNamesContext);
  const known = memberId !== null && memberId !== undefined && String(memberId) !== "";
  const trimmed = name.trim();
  const needsAppNames = !known && !lettersOnly && source === "app" && versions.size > 0 && !pageNames.has(trimmed);
  const appNames = useAppNames(needsAppNames);
  const id = known ? String(memberId) : pageNames.get(trimmed) ?? (needsAppNames ? appNames.get(trimmed) : undefined);
  const url = !lettersOnly && id ? avatarUrl(source, id, versions.get(id)) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img" as const, "aria-label": name };

  if (url && failed !== url) {
    return (
      <span
        {...a11y}
        title={title}
        data-avatar="photo"
        className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ${className}`}
        // The person's colour as a ring: the photo sits inside it (inset by a share of the
        // chip's own size, so the ring scales with it), so it reads at any size.
        style={{ backgroundColor: personColor(color), ...style }}
      >
        <img
          src={url}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setFailed(url)}
          className="absolute rounded-full bg-muted object-cover"
          style={{ top: RING, left: RING, width: `calc(100% - 2 * ${RING})`, height: `calc(100% - 2 * ${RING})` }}
        />
        {/* A hairline at the outer edge, so a pastel ring (Honeydew, Butter…) still reads on a white card. */}
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-black/10 dark:ring-white/15" />
      </span>
    );
  }
  return (
    <span
      {...a11y}
      title={title}
      data-avatar="letter"
      className={`inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
      style={{ ...personStyle(color), ...style }}
    >
      {label ?? (trimmed.charAt(0).toUpperCase() || "?")}
    </span>
  );
}
