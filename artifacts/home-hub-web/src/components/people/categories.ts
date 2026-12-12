export type PersonCategory = "family" | "neighbor" | "babysitter" | "other";

export const CATEGORY_LABELS: Record<PersonCategory, string> = {
  family: "Family",
  neighbor: "Neighbors",
  babysitter: "Babysitters",
  other: "Other",
};

/** One person, for the form's picker ("Add a neighbor"). */
export const CATEGORY_SINGULAR: Record<PersonCategory, string> = {
  family: "family member",
  neighbor: "neighbor",
  babysitter: "babysitter",
  other: "person",
};

export const CATEGORY_ORDER: PersonCategory[] = ["family", "neighbor", "babysitter", "other"];

export function categoryOf(person: { category?: string | null }): PersonCategory {
  return CATEGORY_ORDER.includes(person.category as PersonCategory) ? person.category as PersonCategory : "other";
}
