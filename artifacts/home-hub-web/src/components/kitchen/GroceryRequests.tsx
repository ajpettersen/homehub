import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetGroceryRequests, getGetGroceryRequestsQueryKey,
  useApproveGroceryRequest,
  useDeclineGroceryRequest,
} from "@workspace/api-client-react";
import { Check, Hand, X } from "lucide-react";
import { useActiveMember } from "@/context/ActiveMemberContext";

type Ask = { id: string; memberName: string; askerSource?: "said" | "voice" | "answer"; text: string; itemKey: string; createdAt: string };

/** Asks for the same item (same `itemKey`) become one row: "Takis · Ben and Leo". */
function groupAsks(asks: Ask[]): Ask[][] {
  const groups = new Map<string, Ask[]>();
  for (const ask of asks) {
    const key = ask.itemKey || `id:${ask.id}`;
    groups.set(key, [...(groups.get(key) ?? []), ask]);
  }
  return [...groups.values()];
}

/** "Holden", or "Holden (by voice)" when Homie guessed whose voice asked, so a parent can tell a guess from a name. */
function askerLabel(ask: Pick<Ask, "memberName" | "askerSource">): string {
  const name = ask.memberName || "A kid";
  return ask.askerSource === "voice" ? `${name} (by voice)` : name;
}

function names(asks: Ask[]): string {
  const all = [...new Set(asks.map(askerLabel))];
  return all.length <= 1 ? all[0] ?? "A kid" : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

function errorText(err: unknown, fallback: string) {
  const message = (err as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof message === "string" && message ? message : fallback;
}

/**
 * Things kids asked for at the wall screen. Nothing joins the list until a
 * parent taps Add; shown above the shopping list only while some are waiting.
 */
export function GroceryRequests({ listId, listName }: { listId: string; listName: string }) {
  const queryClient = useQueryClient();
  const { activeMember } = useActiveMember();
  const isParent = activeMember?.role === "parent";
  const { data: requests } = useGetGroceryRequests({ query: { queryKey: getGetGroceryRequestsQueryKey() } });
  const approve = useApproveGroceryRequest();
  const decline = useDeclineGroceryRequest();
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!requests?.length) return null;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: getGetGroceryRequestsQueryKey() });
    void queryClient.invalidateQueries({ predicate: q => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/grocery-lists") });
  };
  const busyId = (approve.isPending && approve.variables?.id) || (decline.isPending && decline.variables?.id) || null;
  const groups = groupAsks(requests);
  // Saying no to a row says no to each ask in it, one after another.
  const declineAll = async (asks: Ask[]) => {
    const first = asks[0];
    setErrors(prev => ({ ...prev, [first.id]: "" }));
    try {
      for (const ask of asks) await decline.mutateAsync({ id: ask.id });
    } catch (err) {
      setErrors(prev => ({ ...prev, [first.id]: errorText(err, "Couldn't save. Please try again.") }));
    } finally {
      refresh();
    }
  };

  return (
    <section className="mb-4 rounded-2xl border-2 border-primary/40 bg-primary/5 p-4" aria-labelledby="grocery-requests-heading">
      <h3 id="grocery-requests-heading" className="flex items-center gap-2 font-bold text-foreground">
        <Hand className="h-4 w-4 text-primary" aria-hidden="true" />
        {groups.length} {groups.length === 1 ? "ask" : "asks"} from the kids waiting
      </h3>
      <p className="mt-0.5 text-sm text-muted-foreground">
        {isParent
          ? `Asked for at the wall screen. They aren't on a list yet: Add puts one on ${listName}, or say no.`
          : "Asked for at the wall screen. Waiting for a parent to look."}
      </p>
      <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-card">
        {groups.map(asks => { const request = asks[0]; const busy = asks.some(ask => ask.id === busyId); return (
          <li key={request.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-foreground break-words">{request.text}</p>
              <p className="text-xs text-muted-foreground">
                {names(asks)}{asks.length > 1 ? " asked" : ""} · {new Date(request.createdAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
              </p>
              {errors[request.id] && <p role="alert" className="mt-1 text-xs font-semibold text-destructive">{errors[request.id]}</p>}
            </div>
            {isParent && (
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setErrors(prev => ({ ...prev, [request.id]: "" }));
                    // The server approves the matching asks with this one (one line on the list).
                    approve.mutate({ id: request.id, data: { listId } }, {
                      onSuccess: refresh,
                      onError: err => setErrors(prev => ({ ...prev, [request.id]: errorText(err, "Couldn't add it. Please try again.") })),
                    });
                  }}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  aria-label={`Add ${request.text} to ${listName}${asks.length > 1 ? ` for ${names(asks)}` : ""}`}
                >
                  <Check className="h-4 w-4" /> Add
                </button>
                <button
                  type="button"
                  disabled={busy || decline.isPending}
                  onClick={() => { void declineAll(asks); }}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-muted px-3 text-sm font-bold text-foreground hover:bg-foreground hover:text-background disabled:opacity-50"
                  aria-label={`Say no to ${request.text}`}
                >
                  <X className="h-4 w-4" /> No
                </button>
              </div>
            )}
          </li>
        ); })}
      </ul>
    </section>
  );
}
