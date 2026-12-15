import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useGetFamilyMembers, getGetFamilyMembersQueryKey, useGetMe } from "@workspace/api-client-react";
import { ShoppingBasket } from "lucide-react";
import { KITCHEN_SETUP_KEY, kitchenSetupApi, useKitchenSetup } from "@/lib/kitchenSetupApi";
import { promptBox, promptInTheWay, type Box } from "@/lib/promptOverForms";

const FIELD = "input, textarea, select, [contenteditable='true']";

/**
 * True while the card would cover a form someone has open (promptInTheWay), checked once a
 * second while `watching`. `card` is the card itself once it's showing.
 */
function useFormInTheWay(watching: boolean, card: RefObject<HTMLElement | null>): boolean {
  const [inTheWay, setInTheWay] = useState(true);
  const lastFormUse = useRef(0);

  useEffect(() => {
    if (!watching) return;
    const noteUse = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("form") && !card.current?.contains(target)) {
        lastFormUse.current = Date.now();
      }
    };
    const check = () => {
      const active = document.activeElement;
      const own = (el: Element) => !!card.current?.contains(el);
      const fieldFocused = active instanceof HTMLElement && !own(active) && (active.matches(FIELD) || !!active.closest("form"));
      const dialogOpen = !!document.querySelector("[role='dialog'], [role='alertdialog'], [aria-modal='true']");
      const shown = card.current?.getBoundingClientRect();
      const cardBox: Box = shown && shown.width > 0
        ? { left: shown.left, top: shown.top, right: shown.right, bottom: shown.bottom }
        : promptBox(window.innerWidth, window.innerHeight);
      const forms: Box[] = [];
      document.querySelectorAll("form").forEach(form => {
        if (own(form)) return;
        const r = form.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) forms.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      });
      setInTheWay(promptInTheWay({
        fieldFocused, dialogOpen, msSinceFormUse: Date.now() - lastFormUse.current, card: cardBox, forms,
      }));
    };
    document.addEventListener("input", noteUse, true);
    document.addEventListener("pointerdown", noteUse, true);
    document.addEventListener("focusin", check, true);
    document.addEventListener("focusout", check, true);
    check();
    const timer = window.setInterval(check, 1000);
    return () => {
      document.removeEventListener("input", noteUse, true);
      document.removeEventListener("pointerdown", noteUse, true);
      document.removeEventListener("focusin", check, true);
      document.removeEventListener("focusout", check, true);
      window.clearInterval(timer);
    };
  }, [watching, card]);

  return inTheWay;
}

/**
 * The "Set up meals & shopping" card. Each parent sees it at most three
 * times (the server counts and decides when: a new sign-in, or three days
 * after the last one). Showing it is what counts, so "Not now" and closing
 * the app are the same. "Never" stops it for good on every device. It sits
 * over the page without blocking it, and never shows on the setup page itself.
 * On a computer it sits above the corner "Ask HomeHub" button (AssistantDock,
 * 3.5 rem tall, 0.75–1 rem from the corner), never under it, and below the
 * assistant's panel when that's open. It never covers a form someone has open
 * (`useFormInTheWay`): it waits to appear, and steps aside while one is in use.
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
  const cardRef = useRef<HTMLElement>(null);
  const onSetupPage = location.startsWith("/kitchen-setup");
  const due = !!status?.ready && !!status.prompt && !counted.current;
  const inTheWay = useFormInTheWay((due || open) && !onSetupPage, cardRef);

  useEffect(() => {
    // Counted only once it can really be seen, never while it would cover a form.
    if (!due || inTheWay || onSetupPage) return;
    counted.current = true;
    setOpen(true);
    void kitchenSetupApi.prompted().catch(() => undefined);
  }, [due, inTheWay, onSetupPage]);

  if (!open || onSetupPage) return null;

  const close = () => {
    setOpen(false);
    void queryClient.invalidateQueries({ queryKey: KITCHEN_SETUP_KEY });
  };

  return (
    <aside
      ref={cardRef}
      hidden={inTheWay}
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
