// Linking a sign-in to the family member who is already there, instead of
// making a second copy of them. Production ended up with "AJ" and "AJ
// Pettersen", "Emily" and "Emily Pettersen": the parents a parent typed in
// Settings, and the copies HomeHub made from the account names when those
// accounts were linked. The configured first owner's sign-in asks
// `findParentToLink` before creating a member. Invite links and join
// requests don't: their account name is self-chosen, so matching on it would
// let someone become an existing parent. Duplicates from those are cleaned up
// with Settings → Merge duplicates (lib/memberMerge.ts).

import { and, eq, isNotNull, sql } from "drizzle-orm";
import { familyMembersTable, userProfilesTable } from "@workspace/db";

export interface ParentCandidate { id: number; name: string }

function words(name: string): string[] {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
}

/**
 * The unlinked parent `displayName` most likely is: the same full name, else
 * the only one with the same first name ("AJ Pettersen" → "AJ"). Null when
 * nobody matches, or when two people do (a parent then picks in Settings).
 */
export function matchParent(candidates: ParentCandidate[], displayName: string): ParentCandidate | null {
  const wanted = words(displayName);
  if (wanted.length === 0) return null;
  const full = wanted.join(" ");
  const exact = candidates.filter(candidate => words(candidate.name).join(" ") === full);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const sameFirst = candidates.filter(candidate => words(candidate.name)[0] === wanted[0]);
  return sameFirst.length === 1 ? sameFirst[0] : null;
}

/** Parents in the household that no sign-in is linked to yet. */
export async function unlinkedParents(tx: any, householdId: number): Promise<ParentCandidate[]> {
  const parents: ParentCandidate[] = await tx.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent")));
  if (parents.length === 0) return [];
  const linked: Array<{ id: number | null }> = await tx.select({ id: userProfilesTable.linkedFamilyMemberId })
    .from(userProfilesTable).where(isNotNull(userProfilesTable.linkedFamilyMemberId));
  const taken = new Set(linked.map(row => row.id));
  return parents.filter(parent => !taken.has(parent.id));
}

/** The existing parent to link `displayName`'s sign-in to, if there is one. */
export async function findParentToLink(tx: any, householdId: number, displayName: string): Promise<number | null> {
  return matchParent(await unlinkedParents(tx, householdId), displayName)?.id ?? null;
}

/**
 * Whether the household already has a parent this name could be ("AJ" for
 * "AJ Pettersen", "Emily" for "Emily"), linked to a sign-in or not. The
 * owner's sign-in never creates a parent then: that is how the duplicates
 * appeared (and came back after a sign-in was unlinked by a merge).
 */
export async function hasParentNamedLike(tx: any, householdId: number, displayName: string): Promise<boolean> {
  const wanted = words(displayName);
  if (wanted.length === 0) return false;
  const parents: ParentCandidate[] = await tx.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent")));
  return parents.some(parent => words(parent.name)[0] === wanted[0]);
}

/**
 * The owner's own parent, held by a dead sign-in: the one parent this name is
 * (as `matchParent` decides), linked to an account that can't or doesn't sign
 * in (no password, or signed out everywhere and no sign-in for 90 days), e.g.
 * a Clerk-era account. The
 * owner's sign-in takes it over instead of making a copy. Null when there's
 * no such parent, or it's held by an account someone uses.
 */
export async function parentHeldByDeadSignIn(tx: any, householdId: number, displayName: string): Promise<{ memberId: number; clerkId: string } | null> {
  const parents: ParentCandidate[] = await tx.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent")));
  const match = matchParent(parents, displayName);
  if (!match) return null;
  const result = await tx.execute(sql`
    SELECT p.clerk_id, c.password_hash IS NOT NULL AS has_password,
      (SELECT max(s.created_at) FROM user_sessions s WHERE s.clerk_id = p.clerk_id) AS last_sign_in,
      EXISTS (SELECT 1 FROM user_sessions s WHERE s.clerk_id = p.clerk_id AND s.expires_at > now()) AS has_live_session
    FROM user_profiles p LEFT JOIN user_credentials c ON c.clerk_id = p.clerk_id
    WHERE p.linked_family_member_id = ${match.id} AND p.household_id = ${householdId}
    FOR UPDATE OF p`);
  const holder = result.rows[0] as { clerk_id: string; has_password: boolean; last_sign_in: Date | string | null; has_live_session: boolean } | undefined;
  if (!holder) return null;
  // In use: a password and signed in somewhere (sessions last 180 days), or signed in lately.
  const recent = holder.last_sign_in && Date.now() - new Date(holder.last_sign_in).getTime() < 90 * 24 * 60 * 60_000;
  if (holder.has_password && (holder.has_live_session || recent)) return null;
  return { memberId: match.id, clerkId: holder.clerk_id };
}
