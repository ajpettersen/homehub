import { useGetFamilyMembers, getGetFamilyMembersQueryKey, useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import type { SettingsContext } from "@/components/settings/settingsRegistry";

/** What Settings sections see, wherever they're drawn (Settings itself, or the tab a section moved to). */
export function useSettingsContext(): SettingsContext {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const { data: familyMembers } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  return {
    me,
    familyMembers,
    canManage: me?.role === "family" && !!me.linkedFamilyMemberId,
    canManageNotificationSchedule: me?.role === "family"
      && !!me.linkedFamilyMemberId
      && !!familyMembers?.some(member => member.id === me.linkedFamilyMemberId && member.role === "parent" && member.hasLinkedAccount),
  };
}
