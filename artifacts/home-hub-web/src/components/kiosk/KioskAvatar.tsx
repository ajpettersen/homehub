import { PersonAvatar } from "@/components/PersonAvatar";
import { useDotLabel } from "./personDots";

/**
 * A person's dot on the wall screen: their photo in a ring of their colour
 * (People → Your family → photos), else their letters, distinct across the
 * household (personDots.ts). Same size and place as the letter dot it replaces.
 */
export function KioskAvatar({ memberId, name, initials, color, className, decorative = true }: {
  memberId?: string | number | null; name: string; initials: string | null; color: string | null | undefined; className: string; decorative?: boolean;
}) {
  const label = useDotLabel(name, initials);
  return <PersonAvatar memberId={memberId} name={name} color={color} label={label} className={className} decorative={decorative} />;
}
