import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Sandwich, Timer, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getResolvedTimeZone } from "@/lib/dateOnly";

interface School {
  recess: { label: string; time: string } | null;
  lunchMenus: Array<{ label: string; url: string; school: string | null }>;
  maxLunchMenus: number;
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
 * Settings → Calendar & weather: school things for the wall screen. A recess
 * time (shown with the weather at that hour, with what to wear) and the kids'
 * Nutrislice lunch menus (shown on Home on school-day mornings).
 */
export function WallScreenSchoolSection({ part }: { part: "recess" | "lunch" }) {
  const [school, setSchool] = useState<School | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [recessLabel, setRecessLabel] = useState("");
  const [recessTime, setRecessTime] = useState("");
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
      setRecessLabel(body.recess?.label ?? "");
      setRecessTime(body.recess?.time ?? "");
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

  const saveRecess = (clear = false) => run("recess", () => fetch("/api/household/kiosk-school/recess", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(clear ? { time: null } : { label: recessLabel, time: recessTime }),
  }), "Couldn't save the recess time.", () => { setSaved(clear ? "Recess weather is off." : "Saved."); });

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
      const body = await response.json().catch(() => null) as { sample?: LunchSample | null; found?: "mains" | "no_mains" | "empty" } | null;
      setMenuLabel("");
      setMenuUrl("");
      setSaved(body?.sample?.entrees.length
        ? `Added. This week has ${body.sample.entrees.join(" or ")}, for one.`
        : body?.found === "no_mains"
          ? "Added, but HomeHub found food on this menu and no main dishes, so the wall screen will have nothing to show. Check it's the school's lunch menu."
          : "Added. Nutrislice has no lunches this week yet; they'll show once it does.");
    });
  };

  const removeMenu = (index: number, name: string) => {
    if (!window.confirm(`Take ${name}'s lunch menu off the wall screen?`)) return;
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
    const changed = recessTime !== (school.recess?.time ?? "") || recessLabel.trim() !== (school.recess?.label ?? "");
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          On school days the wall screen shows the weather at this time, with what to wear, like
          "Recess (1 PM): 34°, Snow — wear snow pants". It needs a weather place above.
        </p>
        <form className="grid gap-2 sm:grid-cols-[1fr_10rem_auto]" onSubmit={event => { event.preventDefault(); void saveRecess(); }}>
          <Input value={recessLabel} onChange={event => setRecessLabel(event.target.value)} placeholder="Name, like Brody's recess" aria-label="Recess name" maxLength={40} className="h-11" />
          <Input type="time" value={recessTime} onChange={event => setRecessTime(event.target.value)} aria-label="Recess time" className="h-11" required />
          <Button type="submit" className="h-11" disabled={busy !== null || !recessTime || !changed}>
            {busy === "recess" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Timer className="mr-2 h-4 w-4" />} Save
          </Button>
        </form>
        {school.recess && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 px-4 py-3">
            <span className="flex-1 text-sm">Showing <strong>{school.recess.label}</strong> at <strong>{timeLabel(school.recess.time)}</strong></span>
            <Button type="button" variant="ghost" size="sm" onClick={() => void saveRecess(true)} disabled={busy !== null}>Turn off</Button>
          </div>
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
        On school-day mornings the wall screen shows today's lunch. Open the school's lunch menu on Nutrislice
        (for Minnetonka: <strong>minnetonka.nutrislice.com</strong> → the school → Lunch) and copy the link from the
        address bar, like https://minnetonka.nutrislice.com/menu/clear-springs/lunch.
      </p>
      {school.lunchMenus.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {school.lunchMenus.map((menu, index) => (
            <li key={`${menu.label}-${index}`} className="flex items-center gap-3 px-4 py-3">
              <Sandwich className="h-5 w-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{menu.label}</p>
                <a href={menu.url} target="_blank" rel="noreferrer noopener" className="block truncate text-xs text-muted-foreground underline-offset-2 hover:underline">{menu.url.replace(/^https:\/\//, "")}</a>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${menu.label}`} onClick={() => removeMenu(index, menu.label)} disabled={busy !== null}>
                {busy === `remove-${index}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No lunch menus on the wall screen yet.</p>
      )}
      {school.lunchMenus.length < school.maxLunchMenus ? (
        <form className="grid gap-2 rounded-xl border border-dashed border-border p-4" onSubmit={event => { event.preventDefault(); void addMenu(); }}>
          <Input value={menuLabel} onChange={event => setMenuLabel(event.target.value)} placeholder="Whose lunch, like Brody" aria-label="Whose lunch" maxLength={40} className="h-11" />
          <Input value={menuUrl} onChange={event => setMenuUrl(event.target.value)} placeholder="https://….nutrislice.com/menu/…" aria-label="Nutrislice menu link" className="h-11" autoComplete="off" spellCheck={false} />
          <Button type="submit" className="h-11 justify-self-start" disabled={busy !== null || !menuLabel.trim() || !menuUrl.trim()}>
            {busy === "add" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {busy === "add" ? "Checking the menu…" : "Add lunch menu"}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">That's the most the wall screen shows ({school.maxLunchMenus}).</p>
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
