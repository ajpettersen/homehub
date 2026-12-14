import { useEffect } from "react";
import { SectionPageContext } from "@/components/settings/SettingsShared";
import { SETTINGS_SECTIONS, livesOnTab } from "@/components/settings/settingsRegistry";
import { useSettingsContext } from "@/components/settings/useSettingsContext";

/**
 * A setup section that lives on a tab rather than in Settings (the household's things live on
 * the tabs: People, Kids, Maintenance, Kitchen, Calendar). It's the same entry as in
 * settingsRegistry.tsx, so search and old Settings links land here, at `#<id>`.
 */
export function TabSection({ id }: { id: string }) {
  const ctx = useSettingsContext();
  const section = SETTINGS_SECTIONS.find(entry => entry.id === id);
  const shown = !!section?.render && !!ctx.me && (!section.show || section.show(ctx)) && livesOnTab(section, ctx);

  // Arriving from Settings or search (…#<id>): bring it into view and light it up. What's above it
  // on the page loads its own data and changes height, so keep it in view for a couple of seconds
  // (not smoothly: a smooth scroll aims at where it was) unless the person scrolls themselves.
  useEffect(() => {
    if (!shown || window.location.hash !== `#${id}`) return;
    let glowed = false;
    let byHand = false;
    const stop = () => { byHand = true; };
    const attempt = () => {
      const element = document.getElementById(id);
      if (byHand || !element) return;
      element.scrollIntoView({ block: "start" });
      if (!glowed) { glowed = true; glow((element.firstElementChild as HTMLElement | null) ?? element); }
    };
    const timers = [150, 500, 1000, 1600, 2400].map(ms => window.setTimeout(attempt, ms));
    window.addEventListener("wheel", stop, { passive: true, once: true });
    window.addEventListener("touchmove", stop, { passive: true, once: true });
    return () => {
      timers.forEach(window.clearTimeout);
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
    };
  }, [shown, id]);

  if (!shown) return null;
  return (
    <div id={id} className="scroll-mt-4">
      <SectionPageContext.Provider value={true}>{section!.render!(ctx)}</SectionPageContext.Provider>
    </div>
  );
}

/** Scroll to a TabSection on the page this link is already on. */
export function scrollToTabSection(id: string) {
  const element = document.getElementById(id);
  if (!element) return;
  element.scrollIntoView({ block: "start", behavior: "smooth" });
  glow((element.firstElementChild as HTMLElement | null) ?? element);
}

function glow(element: HTMLElement) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const on = { boxShadow: "0 0 0 3px hsl(var(--primary))" };
  const off = { boxShadow: "0 0 0 3px hsl(var(--primary) / 0)" };
  element.animate(reduce ? [on, on, off] : [off, on, on, off], { duration: 2600, easing: "ease-out" });
}
