import React, { useState } from "react";
import {
  getGetFamilyMembersQueryKey,
  useGetMe,
  getGetMeQueryKey,
  useListUsers,
  getListUsersQueryKey,
  useUpdateUserProfile,
  useListHouseholdJoinRequests,
  getListHouseholdJoinRequestsQueryKey,
  useDecideHouseholdJoinRequest,
  useListHouseholdInvites,
  getListHouseholdInvitesQueryKey,
  useCreateHouseholdInvite,
  useRevokeHouseholdInvite,
  useMergeDuplicateAdult,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Check, ChevronDown, UserCog, Merge, AlertTriangle, Link as LinkIcon, Copy, Loader2, KeyRound } from "lucide-react";
import { postAuth, useAuth } from "@/context/AuthContext";
import { AccordionSection, Role } from "@/components/settings/SettingsShared";

// Settings → Family & people → accounts: linking, passwords, invites and merging duplicates.

export function FamilyLinkingSection({ familyMembers }: { familyMembers: any[] }) {
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  
  const { data: joinRequests, isLoading: joinRequestsLoading } = useListHouseholdJoinRequests({
    query: {
      queryKey: getListHouseholdJoinRequestsQueryKey(),
      enabled: me?.role === "family",
      refetchOnWindowFocus: true,
    },
  });
  
  const { data: invites, isLoading: invitesLoading, refetch: refetchInvites } = useListHouseholdInvites({
    query: {
      queryKey: getListHouseholdInvitesQueryKey(),
      enabled: me?.role === "family",
      refetchOnWindowFocus: true,
      refetchOnMount: "always",
      refetchInterval: 15_000,
      staleTime: 0,
    },
  });

  const decideJoinRequest = useDecideHouseholdJoinRequest();
  const createInvite = useCreateHouseholdInvite();
  const revokeInvite = useRevokeHouseholdInvite();

  const [memberLinks, setMemberLinks] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (me?.role !== "family" || !me.linkedFamilyMemberId) return null;

  const pendingRequests = joinRequests ?? [];
  const activeInvites = (invites ?? []).filter(inv => {
    // Only show invites that are not expired
    const isExpired = new Date(inv.expiresAt).getTime() < Date.now();
    return !isExpired;
  });

  const handleCreateInvite = async () => {
    setError(null);
    setCreatedToken(null);
    setCopied(false);
    try {
      const result = await createInvite.mutateAsync();
      // The token is returned in the response (CreatedHouseholdInvite)
      setCreatedToken(result.token);
      await queryClient.invalidateQueries({ queryKey: getListHouseholdInvitesQueryKey() });
    } catch {
      setError("Could not create invite link. Please try again.");
    }
  };

  const handleRevokeInvite = async (id: string) => {
    setError(null);
    try {
      await revokeInvite.mutateAsync({ inviteId: id });
      setCreatedToken(null);
      await queryClient.invalidateQueries({ queryKey: getListHouseholdInvitesQueryKey() });
    } catch {
      const refreshed = await refetchInvites();
      if (!refreshed.data?.some(invite => invite.id === id)) {
        setCreatedToken(null);
        return;
      }
      setError("Could not revoke the invite. Please try again.");
    }
  };

  const inviteLink = createdToken ? `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/invite#${createdToken}` : "";

  return (
    <AccordionSection
      icon={<LinkIcon className="h-4 w-4" />}
      title="Family Linking"
      summary={<span className="text-xs text-muted-foreground">{pendingRequests.length} pending request{pendingRequests.length === 1 ? "" : "s"}</span>}
      defaultOpen={pendingRequests.length > 0}
    >
      <div className="space-y-6">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Invite Links</h3>
          <p className="mt-1 text-xs text-muted-foreground">Create secure links to let family adults join your household instantly.</p>
          
          <div className="mt-3 space-y-3">
            {createdToken && (
              <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 mb-4">
                <p className="text-sm font-bold text-foreground">Invite link created</p>
                <p className="text-xs text-muted-foreground mb-3">Copy this link and send it to the new family member. It expires in 24 hours and can only be used once.</p>
                <div className="flex gap-2">
                  <input 
                    readOnly 
                    value={inviteLink} 
                    className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-muted-foreground outline-none"
                    onClick={e => e.currentTarget.select()}
                  />
                  <button 
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(inviteLink).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      }).catch(() => {});
                    }}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm font-bold text-primary-foreground hover:bg-primary/90"
                  >
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    {copied ? "Copied!" : "Copy"}
                  </button>
                </div>
              </div>
            )}

            {!createdToken && (
              <button
                type="button"
                onClick={handleCreateInvite}
                disabled={createInvite.isPending}
                className="flex items-center gap-2 rounded-lg border border-border bg-background px-4 py-2.5 text-sm font-bold text-foreground hover:bg-muted disabled:opacity-60"
              >
                {createInvite.isPending ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : <Plus className="h-4 w-4 text-muted-foreground" />}
                Create new invite link
              </button>
            )}

            {invitesLoading && <div className="h-10 animate-pulse rounded-xl bg-muted" />}
            {!invitesLoading && activeInvites.length > 0 && (
              <div className="mt-4 border-t border-border pt-4">
                <p className="text-xs font-bold text-muted-foreground mb-3 uppercase tracking-wider">Active invites</p>
                {activeInvites.map(inv => (
                  <div key={inv.id} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
                    <div>
                      <p className="text-sm font-medium text-foreground">Invite generated</p>
                      <p className="text-xs text-muted-foreground">Expires {new Date(inv.expiresAt).toLocaleString()}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRevokeInvite(inv.id)}
                      disabled={revokeInvite.isPending}
                      className="text-xs font-bold text-destructive hover:text-destructive/80"
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-border pt-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Pending join requests</h3>
          <p className="mt-1 text-xs text-muted-foreground">Approve only accounts you recognize. Account emails are never shown here.</p>
          <div className="mt-3 space-y-3">
            {joinRequestsLoading && <div className="h-20 animate-pulse rounded-xl bg-muted" />}
            {!joinRequestsLoading && pendingRequests.length === 0 && (
              <p className="rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground">No one is waiting for approval.</p>
            )}
            {pendingRequests.map(request => {
              const selectedMember = memberLinks[request.id] ?? "";
              return (
                <div key={request.id} className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
                  <p className="text-sm font-bold text-foreground">{request.requesterDisplayName}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{request.requesterEmail} · Requested {new Date(request.createdAt).toLocaleDateString()}</p>
                  <label className="mt-3 block text-xs font-bold text-muted-foreground">
                    Link to a family member (optional)
                    <div className="relative mt-1.5">
                      <select
                        value={selectedMember}
                        onChange={event => setMemberLinks(current => ({ ...current, [request.id]: event.target.value }))}
                        className="w-full appearance-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary shadow-sm"
                      >
                        <option value="">Create a new adult member automatically</option>
                        {familyMembers
                          .filter(member => member.role === "parent" && !member.hasLinkedAccount)
                          .map(member => <option key={member.id} value={member.id}>Link legacy adult: {member.name}</option>)}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" />
                    </div>
                  </label>
                  <button
                    type="button"
                    disabled={decideJoinRequest.isPending}
                    onClick={() => void (async () => {
                      setError(null);
                      try {
                        await decideJoinRequest.mutateAsync({ requestId: request.id, data: { decision: "approved", linkedFamilyMemberId: selectedMember || null } });
                        await Promise.all([
                          queryClient.invalidateQueries({ queryKey: getListHouseholdJoinRequestsQueryKey() }),
                          queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() }),
                          queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }),
                        ]);
                      } catch { setError("Could not decide this join request. Please try again."); }
                    })()}
                    className="mt-3 w-full rounded-lg bg-primary px-3 py-2 text-sm font-bold text-primary-foreground disabled:opacity-60"
                  >
                    {decideJoinRequest.isPending ? "Saving…" : "Approve as family member"}
                  </button>
                  <button
                    type="button"
                    disabled={decideJoinRequest.isPending}
                    onClick={() => void (async () => {
                      setError(null);
                      try {
                        await decideJoinRequest.mutateAsync({ requestId: request.id, data: { decision: "denied" } });
                        await queryClient.invalidateQueries({ queryKey: getListHouseholdJoinRequestsQueryKey() });
                      } catch { setError("Could not decide this join request. Please try again."); }
                    })()}
                    className="mt-2 w-full rounded-lg border border-border px-3 py-2 text-sm font-bold text-muted-foreground hover:bg-muted disabled:opacity-60"
                  >
                    Deny request
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        
        {error && <p role="alert" className="mt-3 text-sm font-medium text-destructive">{error}</p>}
      </div>
    </AccordionSection>
  );
}

export function PasswordSection() {
  const { email, isSignedIn } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!isSignedIn) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(false);
    setBusy(true);
    try {
      await postAuth("change-password", { currentPassword: current, newPassword: next });
      setCurrent("");
      setNext("");
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change your password.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AccordionSection
      icon={<KeyRound className="h-4 w-4" />}
      title="Sign-in & Password"
      summary={email ? <span className="text-xs text-muted-foreground">Signed in as {email}</span> : undefined}
      defaultOpen={false}
    >
      <form onSubmit={submit} className="max-w-sm space-y-3">
        <input type="email" autoComplete="username" value={email ?? ""} readOnly hidden />
        <label className="block text-sm font-bold text-foreground">
          Current password
          <input type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)}
            className="mt-1 block w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-normal" />
        </label>
        <label className="block text-sm font-bold text-foreground">
          New password
          <input type="password" autoComplete="new-password" required minLength={8} value={next} onChange={e => setNext(e.target.value)}
            className="mt-1 block w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-normal" />
          <span className="mt-1 block text-xs font-normal text-muted-foreground">At least 8 characters. Other devices signed in to your account will be signed out.</span>
        </label>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        {saved && <p className="text-sm font-medium text-green-700">Password changed.</p>}
        <button type="submit" disabled={busy || !next}
          className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Change password
        </button>
      </form>
    </AccordionSection>
  );
}

/** A household admin makes a single-use link that lets someone set (or reset) their password. */
export function PasswordLinkControl({ clerkId, hasEmail, hasPassword, isSelf }: { clerkId: string; hasEmail: boolean; hasPassword: boolean; isSelf: boolean }) {
  const queryClient = useQueryClient();
  const [link, setLink] = useState<string | null>(null);
  const [askEmail, setAskEmail] = useState(false);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(clerkId)}/password-link`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(askEmail ? { email } : {}),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (data?.needsEmail) setAskEmail(true);
        setError(typeof data?.error === "string" ? data.error : "Could not make a link.");
        return;
      }
      setLink(`${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, "")}/set-password#${data.token}`);
      setAskEmail(false);
      await queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
    } catch {
      setError("Could not make a link.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy. Select the link and copy it by hand.");
    }
  };

  if (link) {
    return (
      <div className="w-full max-w-xs space-y-1.5 sm:text-right">
        <p className="text-xs font-semibold text-muted-foreground">Send this privately. It works once, for 7 days.</p>
        <div className="flex gap-1.5">
          <input readOnly value={link} onFocus={e => e.currentTarget.select()} className="min-w-0 flex-1 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-xs" />
          <button type="button" onClick={() => void copy()} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs font-bold hover:bg-muted">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full max-w-xs flex-col gap-1.5 sm:items-end">
      {(askEmail || !hasEmail) && (
        <input type="email" placeholder="Their email" value={email} onChange={e => { setEmail(e.target.value); setAskEmail(true); }}
          className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs" />
      )}
      <button type="button" onClick={() => void create()} disabled={busy || ((askEmail || !hasEmail) && !email)}
        className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
        {hasPassword ? (isSelf ? "Make a reset link for yourself" : "Make a password reset link") : "Make a set-password link"}
      </button>
      {error && <p role="alert" className="text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}

export function AccountsAndAccessSection({ familyMembers }: { familyMembers: any[] }) {
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const { data: accounts } = useListUsers({
    query: {
      queryKey: getListUsersQueryKey(),
      enabled: me?.role === "family" && me.isAdmin,
      refetchOnWindowFocus: true,
    },
  });
  
  const updateAccount = useUpdateUserProfile();
  const [memberLinks, setMemberLinks] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  if (me?.role !== "family" || !me.isAdmin) return null;

  const save = async (
    clerkId: string,
    data: { role?: "family" | "cleaner" | "pending"; linkedFamilyMemberId?: string | null },
  ) => {
    setError(null);
    try {
      await updateAccount.mutateAsync({ clerkId, data });
      await queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
    } catch {
      setError("Could not update this account. Please try again.");
    }
  };

  const active = accounts?.filter(account => account.role !== "pending") ?? [];
  const accountLabel = (account: { clerkId: string; email?: string | null }) =>
    account.clerkId === me.clerkId
      ? `Your account${account.email ? ` · ${account.email}` : ""}`
      : account.email ?? `Household account •••${account.clerkId.slice(-4)}`;

  return (
    <AccordionSection
      icon={<UserCog className="h-4 w-4" />}
      title="Household Roles & Access"
      summary={<span className="text-xs text-muted-foreground">{active.length} active account{active.length === 1 ? "" : "s"}</span>}
      defaultOpen={false}
    >
      <div className="space-y-6">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Existing accounts</h3>
          <div className="mt-3 divide-y divide-border rounded-xl border border-border">
            {active.map(account => {
              const isSelf = account.clerkId === me.clerkId;
              return (
                <div key={account.clerkId} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-sm font-bold text-foreground">{accountLabel(account)}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {account.isAdmin ? "Household administrator" : "Household member"}
                      {account.linkedFamilyMemberName ? ` · Linked to ${account.linkedFamilyMemberName}` : " · Not linked to a family member"}
                      {!account.hasPassword && " · No password yet"}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2 sm:items-end">
                  <PasswordLinkControl clerkId={account.clerkId} hasEmail={!!account.email} hasPassword={!!account.hasPassword} isSelf={isSelf} />
                  {account.role === "family" && account.linkedFamilyMemberId ? (
                    <p className="text-xs font-bold text-green-700">Family account · adult linked</p>
                  ) : account.role === "family" ? (
                    <label className="flex items-center gap-2 text-xs font-bold text-muted-foreground">
                      Role
                      <select
                        value="family"
                        disabled={isSelf || updateAccount.isPending}
                        title={isSelf ? "You cannot demote your own active administrator account" : undefined}
                        onChange={event => { if (event.target.value === "cleaner") void save(account.clerkId, { role: "cleaner" }); }}
                        className="rounded-lg border border-border bg-background py-1.5 pl-3 pr-8 text-sm font-bold text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <option value="family">Family</option>
                        <option value="cleaner">Cleaner</option>
                      </select>
                    </label>
                  ) : (
                    <p className="text-xs font-semibold text-muted-foreground">Cleaner account — promotion requires an adult link below.</p>
                  )}
                  {account.role === "family" && !account.linkedFamilyMemberId && (
                    <label className="text-xs font-bold text-amber-700">
                      Link required
                      <select
                        defaultValue=""
                        disabled={updateAccount.isPending}
                        onChange={event => {
                          if (!event.target.value) return;
                          void save(account.clerkId, { linkedFamilyMemberId: event.target.value }).then(() =>
                            queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }),
                          );
                        }}
                        className="mt-1 block w-full rounded-lg border border-amber-300 bg-background px-3 py-1.5 text-sm text-foreground"
                      >
                        <option value="">Choose an unlinked legacy adult…</option>
                        {familyMembers
                          .filter(member => member.role === "parent" && !member.hasLinkedAccount)
                          .map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
                      </select>
                    </label>
                  )}
                  {account.role !== "family" && (
                    <label className="text-xs font-bold text-muted-foreground">
                      Promote to family with legacy adult
                      <select
                        value={memberLinks[account.clerkId] ?? ""}
                        disabled={updateAccount.isPending}
                        onChange={event => setMemberLinks(current => ({ ...current, [account.clerkId]: event.target.value }))}
                        className="mt-1 block w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
                      >
                        <option value="">Choose an unlinked legacy adult…</option>
                        {familyMembers.filter(member => member.role === "parent" && !member.hasLinkedAccount)
                          .map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
                      </select>
                      <button
                        type="button"
                        disabled={!memberLinks[account.clerkId] || updateAccount.isPending}
                        onClick={() => void save(account.clerkId, {
                          role: "family",
                          linkedFamilyMemberId: memberLinks[account.clerkId],
                        }).then(() => queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }))}
                        className="mt-2 w-full rounded-lg bg-primary px-3 py-2 text-sm font-bold text-primary-foreground disabled:opacity-50"
                      >
                        Promote and link adult
                      </button>
                    </label>
                  )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      </div>
    </AccordionSection>
  );
}

export function MergeDuplicateAdultsSection({ familyMembers }: { familyMembers: any[] }) {
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const mergeDuplicate = useMergeDuplicateAdult();

  const [keepMemberId, setKeepMemberId] = useState("");
  const [legacyMemberId, setLegacyMemberId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (me?.role !== "family" || !me.linkedFamilyMemberId) return null;

  const linkedAdults = familyMembers.filter(m => m.role === "parent" && m.hasLinkedAccount);
  const unlinkedLegacyAdults = familyMembers.filter(m => m.role === "parent" && !m.hasLinkedAccount);

  if (linkedAdults.length === 0 || unlinkedLegacyAdults.length === 0) return null;

  const handleMergeRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!keepMemberId || !legacyMemberId) return;
    setIsConfirmOpen(true);
  };

  const executeMerge = async () => {
    if (!keepMemberId || !legacyMemberId || isSubmitting) return;

    setIsSubmitting(true);
    setError(null);
    setSuccess(null);
    
    try {
      const result = await mergeDuplicate.mutateAsync({
        data: {
          keepMemberId,
          legacyMemberId,
        }
      });
      setSuccess(`Successfully merged! Moved ${Object.values(result.transferredReferences).reduce((a: any,b: any)=>a+b,0)} records.`);
      setKeepMemberId("");
      setLegacyMemberId("");
      setIsConfirmOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() }),
        // and other potential caches that hold member data
        queryClient.invalidateQueries()
      ]);
    } catch (err) {
      setError("Failed to merge duplicate adults. Please try again.");
      setIsConfirmOpen(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  const keepMember = linkedAdults.find(m => m.id === keepMemberId);
  const legacyMember = unlinkedLegacyAdults.find(m => m.id === legacyMemberId);

  return (
    <>
      <AccordionSection
        icon={<Merge className="w-4 h-4" />}
        title="Merge Duplicate Adult"
        summary={<span className="text-xs text-muted-foreground">Combine a legacy unlinked profile into a linked account</span>}
        defaultOpen={false}
      >
        <div className="space-y-4">
          <div className="bg-destructive/10 border-l-2 border-destructive p-3 rounded-r-xl">
            <div className="flex gap-2">
              <AlertTriangle className="w-4 h-4 text-destructive shrink-0" />
              <div className="text-sm text-foreground">
                <p className="font-bold text-destructive">Destructive Action</p>
                <p className="mt-1">Merging moves all assignments, history, and records from an old unlinked profile to an active linked profile. The old profile is permanently deleted.</p>
              </div>
            </div>
          </div>
          
          <form onSubmit={handleMergeRequest} className="space-y-4 bg-card border border-border p-4 rounded-xl">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider block mb-1">Keep (Active Linked Adult)</label>
                <div className="relative">
                  <select 
                    required
                    value={keepMemberId} 
                    onChange={e => setKeepMemberId(e.target.value)}
                    className="w-full appearance-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary shadow-sm"
                  >
                    <option value="">Select active adult to keep...</option>
                    {linkedAdults.map(m => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider block mb-1">Merge & Delete (Legacy Adult)</label>
                <div className="relative">
                  <select 
                    required
                    value={legacyMemberId} 
                    onChange={e => setLegacyMemberId(e.target.value)}
                    className="w-full appearance-none rounded-lg border border-destructive/50 bg-background px-3 py-2 text-sm text-foreground focus:border-destructive focus:outline-none focus:ring-1 focus:ring-destructive shadow-sm"
                  >
                    <option value="">Select legacy adult to merge...</option>
                    {unlinkedLegacyAdults.map(m => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" />
                </div>
              </div>
            </div>

            {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
            {success && <p className="text-sm font-medium text-green-700">{success}</p>}

            <button
              type="submit"
              disabled={mergeDuplicate.isPending || isSubmitting || !keepMemberId || !legacyMemberId || keepMemberId === legacyMemberId}
              className="w-full mt-4 rounded-lg bg-destructive px-3 py-2 text-sm font-bold text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
            >
              Merge and Delete Legacy Profile
            </button>
          </form>
        </div>
      </AccordionSection>

      {isConfirmOpen && keepMember && legacyMember && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/60 p-2 pb-[max(env(safe-area-inset-bottom),0.5rem)] backdrop-blur-sm animate-in fade-in duration-200 sm:p-4">
          <div className="flex max-h-[calc(100dvh-1rem)] w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-destructive/30 bg-card shadow-xl animate-in zoom-in-95 duration-200">
            <div className="p-4 border-b border-border bg-destructive/5 flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-destructive" />
              </div>
              <div>
                <h3 className="font-bold text-lg text-foreground">Confirm Merge</h3>
                <p className="text-xs text-muted-foreground">This action cannot be undone.</p>
              </div>
            </div>
            
            <div className="p-5 space-y-4">
              <p className="text-sm text-foreground leading-relaxed">
                You are about to merge the legacy profile <span className="font-bold">{legacyMember.name}</span> into the linked profile <span className="font-bold">{keepMember.name}</span>.
              </p>
              <ul className="text-sm space-y-2 text-muted-foreground list-disc pl-5">
                <li>All history (workouts, meals, chores, etc.) will be transferred to <span className="font-bold text-foreground">{keepMember.name}</span>.</li>
                <li>The legacy profile <span className="font-bold text-destructive">{legacyMember.name}</span> will be permanently deleted.</li>
              </ul>
            </div>
            
            <div className="p-4 border-t border-border bg-muted/20 flex gap-3">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setIsConfirmOpen(false)}
                className="flex-1 px-4 py-2.5 rounded-xl border border-border bg-background text-sm font-bold hover:bg-muted transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={executeMerge}
                className="flex-1 px-4 py-2.5 rounded-xl bg-destructive text-destructive-foreground text-sm font-bold hover:bg-destructive/90 transition-colors disabled:opacity-50 shadow-sm"
              >
                {isSubmitting ? "Merging..." : "Confirm Merge"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
