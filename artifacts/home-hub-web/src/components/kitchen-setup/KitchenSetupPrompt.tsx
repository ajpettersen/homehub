import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useGetFamilyMembers, getGetFamilyMembersQueryKey, useGetMe } from "@workspace/api-client-react";
import { ShoppingBasket } from "lucide-react";
import { KITCHEN_SETUP_KEY, kitchenSetupApi, useKitchenSetup } from "@/lib/kitchenSetupApi";

/**
 * The "Set up meals & shopping" card. Each parent sees it at most three
 * times (the server counts and decides when: a new sign-in, or three days
 * after the last one). Showing it is what counts, so "Not now" and closing
 * the app are the same. "Never" stops it for good on every device. It sits
 * over the page without blocking it, and never shows on the setup page itself.
 * On a computer it sits above the corner "Ask HomeHub" button (AssistantDock,
 * 3.5 rem tall, 0.75–1 rem from the corner), never under it, and below the
 * assistant's panel when that's open.
 */
export function KitchenSetupPrompt() {
  const [location, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const isParent = me?.role === "family" && !!me.linkedFamilyMemberId
    && !!members?.some(member => String(member.id) === String(me.linkedFamilyMemberId) && member.role === "parent");
  const { data: status } = useKitchenSetup(isParent);
  // Decided once per page load, so the card doesn't vanish the moment it's counted.
  const [open, setOpen] = useState(false);
  const counted = useRef(false);

  useEffect(() => {
    if (!status?.ready || !status.prompt || counted.current) return;
    counted.current = true;
    setOpen(true);
    void kitchenSetupApi.prompted().catch(() => undefined);
  }, [status]);

  if (!open || location.startsWith("/kitchen-setup")) return null;

  const close = () => {
    setOpen(false);
    void queryClient.invalidateQueries({ queryKey: KITCHEN_SETUP_KEY });
  };

  return (
    <aside
      aria-labelledby="kitchen-setup-prompt-title"
      data-testid="kitchen-setup-prompt"
      className="fixed inset-x-3 z-20 mx-auto max-w-md rounded-2xl border border-border bg-card p-4 shadow-xl bottom-[calc(6.5rem+env(safe-area-inset-bottom))] md:inset-x-auto md:right-4 md:bottom-[5.5rem] md:w-[24rem] lg:right-5 lg:bottom-24"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary" aria-hidden="true">
          <ShoppingBasket className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h2 id="kitchen-setup-prompt-title" className="font-bold text-foreground">Set up meals &amp; shopping</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {status?.household.done
              ? `${status.household.completedByName ?? "Your partner"} set up the stores. Add your part: about a minute.`
              : "About 3 minutes: your stores, what you buy where, and how you plan."}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => { close(); navigate("/kitchen-setup"); }}
        className="mt-3 flex min-h-12 w-full items-center justify-center rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90"
      >
        Let&rsquo;s do it
      </button>
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={close}
          className="min-h-11 rounded-xl border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted"
        >
          Not now
        </button>
        <button
          type="button"
          onClick={() => { void kitchenSetupApi.never().catch(() => undefined).finally(close); }}
          className="min-h-11 rounded-xl px-3 text-sm font-semibold text-muted-foreground underline-offset-2 hover:underline"
        >
          Never ask again
        </button>
      </div>
    </aside>
  );
}
