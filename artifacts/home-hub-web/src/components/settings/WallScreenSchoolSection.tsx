import { useCallback, useEffect, useState } from "react";
import { Coffee, Loader2, Plus, Sandwich, Timer, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getResolvedTimeZone } from "@/lib/dateOnly";

/** One kid's recess times; `inherited`: the household's older single time, until someone saves. */
interface KidRecess { memberId: number; name: string; color: string | null; times: string[]; inherited: boolean }
interface School {
  kidRecesses?: KidRecess[];
  maxRecesses?: number;
  /** `index`: the menu's place in the stored list (both kinds), for removing it; missing from older servers. */
  lunchMenus: Array<{ index?: number; label: string; url: string; school: string | null }>;
  maxLunchMenus: number;
  breakfastMenus?: Array<{ index: number; label: string; url: string; school: string | null }>;
  maxBreakfastMenus?: number;
}
interface LunchSample { date: string; entrees: string[] }

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

function timeLabel(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

/**
 * Settings → Calendar & weather: school things for the wall screen. Each kid's
 * recess times and the kids' Nutrislice lunch menus, shown together on Home's
 * school morning card (school days, from an hour before the bus until it leaves).
 */
export function WallScreenSchoolSection({ part }: { part: "recess" | "lunch" }) {
  const [school, setSchool] = useState<School | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // Each kid's recess times being edited (up to maxRecesses each).
  const [kidRows, setKidRows] = useState<KidRecess[]>([]);
  const [menuLabel, setMenuLabel] = useState("");
  const [menuUrl, setMenuUrl] = useState("");
  /** The same school's lunch menu, offered when a breakfast link was pasted. */
  const [suggestedUrl, setSuggestedUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/household/kiosk-school", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the wall screen's school settings."));
      const body = await response.json() as School;
      setSchool(body);
      setKidRows((body.kidRecesses ?? []).map(kid => ({ ...kid, times: [...kid.times] })));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the wall screen's school settings.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, action: () => Promise<Response>, fallback: string, after?: (response: Response) => Promise<void> | void) => {
    setBusy(key);
    setError(null);
    setSaved(null);
    try {
      const response = await action();
      if (!response.ok) throw new Error(await errorFrom(response, fallback));
      await after?.(response);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const saveRecesses = () => run("recess", () => fetch("/api/household/kiosk-school/kid-recesses", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kids: kidRows.map(kid => ({ memberId: kid.memberId, times: kid.times.filter(Boolean) })) }),
  }), "Couldn't save the recess times.", () => { setSaved("Saved."); });
  const setTimes = (memberId: number, change: (times: string[]) => string[]) =>
    setKidRows(rows => rows.map(row => row.memberId === memberId ? { ...row, times: change(row.times) } : row));

  const addMenu = (url = menuUrl) => {
    setSuggestedUrl(null);
    return run("add", async () => {
      const response = await fetch("/api/household/kiosk-school/lunch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: menuLabel, url, timezone: getResolvedTimeZone() }),
      });
      if (!response.ok) {
        // A breakfast link: offer the same school's lunch menu with one tap.
        const body = await response.clone().json().catch(() => null) as { code?: string; suggestedUrl?: string | null } | null;
        if (body?.code === "not_lunch" && body.suggestedUrl) setSuggestedUrl(body.suggestedUrl);
      }
      return response;
    }, "Couldn't add that menu.", async response => {
      const body = await response.json().catch(() => null) as { kind?: "lunch" | "breakfast"; sample?: LunchSample | null; found?: "mains" | "no_mains" | "empty" } | null;
      setMenuLabel("");
      setMenuUrl("");
      if (body?.kind === "breakfast") {
        setSaved(body.sample?.entrees.length
          ? `Added as a breakfast menu. This week has ${body.sample.entrees.slice(0, 2).join(" and ")}, for one.`
          : "Added as a breakfast menu. Nutrislice has nothing on it this week yet; it'll show once it does.");
        return;
      }
      setSaved(body?.sample?.entrees.length
        ? `Added. This week has ${body.sample.entrees.join(" or ")}, for one.`
        : body?.found === "no_mains"
          ? "Added, but HomeHub found food on this menu and no main dishes, so the wall screen will have nothing to show. Check it's the school's lunch menu."
          : "Added. Nutrislice has no lunches this week yet; they'll show once it does.");
    });
  };

  const removeMenu = (index: number, name: string) => {
    if (!window.confirm(`Take ${name}'s menu off the wall screen?`)) return;
    void run(`remove-${index}`, () => fetch(`/api/household/kiosk-school/lunch/${index}`, { method: "DELETE" }), "Couldn't remove that menu.");
  };

  if (!school) {
    return error
      ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
      : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  }

  const messages = (
    <>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">{saved}</p>}
    </>
  );

  if (part === "recess") {
    const max = school.maxRecesses ?? 2;
    const original = school.kidRecesses ?? [];
    const changed = kidRows.some((row, index) => row.inherited || row.times.join() !== (original[index]?.times ?? []).join());
    const inherited = original.find(kid => kid.inherited);
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          On school days, from an hour before the bus until it leaves, Home shows each kid&apos;s recess weather with
          their lunch, like &ldquo;Brody · Recess 11:30 · 34°, feels like 28°&rdquo;. Kids with no time get no line. It needs a weather place above.
        </p>
        {kidRows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Add kids in People → Your family first.</p>
        ) : (
          <form className="space-y-2" onSubmit={event => { event.preventDefault(); void saveRecesses(); }}>
            {kidRows.map(kid => (
              <div key={kid.memberId} className="flex flex-wrap items-center gap-2">
                <span className="flex h-11 w-28 shrink-0 items-center truncate font-medium">{kid.name}</span>
                {kid.times.map((time, index) => (
                  <span key={index} className="flex items-center gap-1">
                    <Input type="time" value={time} onChange={event => setTimes(kid.memberId, times => times.map((value, at) => at === index ? event.target.value : value))}
                      aria-label={`${kid.name}'s recess ${index + 1}`} className="h-11 w-36" required />
                    <Button type="button" variant="ghost" className="h-11 px-2" onClick={() => setTimes(kid.memberId, times => times.filter((_, at) => at !== index))} aria-label={`Remove ${kid.name}'s recess ${index + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </span>
                ))}
                {kid.times.length < max && (
                  <Button type="button" variant="outline" className="h-11" onClick={() => setTimes(kid.memberId, times => [...times, times.length ? "13:30" : "11:30"])}>
                    <Plus className="mr-2 h-4 w-4" /> {kid.times.length ? "Second recess" : "Recess time"}
                  </Button>
                )}
              </div>
            ))}
            {inherited && (
              <p className="text-sm text-muted-foreground">
                Filled in from the household&apos;s recess time ({timeLabel(inherited.times[0])}). Save to keep it per kid.
              </p>
            )}
            <Button type="submit" className="h-11" disabled={busy !== null || kidRows.some(kid => kid.times.some(time => !time)) || !changed}>
              {busy === "recess" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Timer className="mr-2 h-4 w-4" />} Save
            </Button>
          </form>
        )}
        {messages}
      </div>
    );
  }

  const useSuggested = () => {
    if (!suggestedUrl) return;
    setMenuUrl(suggestedUrl);
    void addMenu(suggestedUrl);
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        On school days the wall screen shows the school's lunch (and breakfast, if you add it) on the Meals tab and on
        school mornings. Open the school's menu on Nutrislice (for Minnetonka: <strong>minnetonka.nutrislice.com</strong> →
        the school → Lunch or Breakfast) and copy the link from the address bar, like
        https://minnetonka.nutrislice.com/menu/clear-springs/lunch. Without a breakfast link, HomeHub tries the same
        school's breakfast menu by itself.
      </p>
      {school.lunchMenus.length + (school.breakfastMenus?.length ?? 0) > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {[
            ...school.lunchMenus.map((menu, index) => ({ ...menu, index: menu.index ?? index, breakfast: false })),
            ...(school.breakfastMenus ?? []).map(menu => ({ ...menu, breakfast: true })),
          ].map(menu => (
            <li key={`${menu.label}-${menu.index}`} className="flex items-center gap-3 px-4 py-3">
              {menu.breakfast ? <Coffee className="h-5 w-5 shrink-0 text-primary" /> : <Sandwich className="h-5 w-5 shrink-0 text-primary" />}
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{menu.label} <span className="font-normal text-muted-foreground">· {menu.breakfast ? "Breakfast" : "Lunch"}</span></p>
                <a href={menu.url} target="_blank" rel="noreferrer noopener" className="block truncate text-xs text-muted-foreground underline-offset-2 hover:underline">{menu.url.replace(/^https:\/\//, "")}</a>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${menu.label}'s ${menu.breakfast ? "breakfast" : "lunch"} menu`} onClick={() => removeMenu(menu.index, menu.label)} disabled={busy !== null}>
                {busy === `remove-${menu.index}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No school menus on the wall screen yet.</p>
      )}
      {school.lunchMenus.length < school.maxLunchMenus || (school.breakfastMenus?.length ?? 0) < (school.maxBreakfastMenus ?? 0) ? (
        <form className="grid gap-2 rounded-xl border border-dashed border-border p-4" onSubmit={event => { event.preventDefault(); void addMenu(); }}>
          <Input value={menuLabel} onChange={event => setMenuLabel(event.target.value)} placeholder="Whose menu, like Brody" aria-label="Whose menu" maxLength={40} className="h-11" />
          <Input value={menuUrl} onChange={event => setMenuUrl(event.target.value)} placeholder="https://….nutrislice.com/menu/…" aria-label="Nutrislice menu link" className="h-11" autoComplete="off" spellCheck={false} />
          <Button type="submit" className="h-11 justify-self-start" disabled={busy !== null || !menuLabel.trim() || !menuUrl.trim()}>
            {busy === "add" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {busy === "add" ? "Checking the menu…" : "Add menu"}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">That's the most the wall screen shows ({school.maxLunchMenus} lunch{school.maxBreakfastMenus ? `, ${school.maxBreakfastMenus} breakfast` : ""}).</p>
      )}
      {messages}
      {suggestedUrl && (
        <Button type="button" variant="secondary" className="h-11" onClick={useSuggested} disabled={busy !== null || !menuLabel.trim()}>
          <Sandwich className="mr-2 h-4 w-4" /> Use the lunch menu instead
        </Button>
      )}
    </div>
  );
}
