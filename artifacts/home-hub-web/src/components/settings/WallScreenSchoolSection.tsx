import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Sandwich, Timer, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getResolvedTimeZone } from "@/lib/dateOnly";

interface Recess { label: string; time: string }
interface School {
  recess: Recess | null;
  /** Up to maxRecesses (older servers: missing, use `recess`). */
  recesses?: Recess[];
  /** Nothing saved: the 11:30 default is showing. */
  recessDefault?: boolean;
  maxRecesses?: number;
  lunchMenus: Array<{ label: string; url: string; school: string | null }>;
  maxLunchMenus: number;
}
interface LunchSample { date: string; entrees: string[] }

/** Every recess the server has, from older servers too (one `recess`). */
function recessesOf(school: School): Recess[] {
  return school.recesses ?? (school.recess ? [school.recess] : []);
}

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
  // One or two recess rows being edited; the second is optional.
  const [recessRows, setRecessRows] = useState<Recess[]>([{ label: "", time: "11:30" }]);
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
      setRecessRows(recessesOf(body).length ? recessesOf(body).map(recess => ({ ...recess })) : [{ label: "", time: "11:30" }]);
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
    body: JSON.stringify({ recesses: clear ? [] : recessRows.filter(row => row.time).map(row => ({ label: row.label.trim(), time: row.time })) }),
  }), "Couldn't save the recess time.", () => { setSaved(clear ? "Recess weather is off." : "Saved."); });
  const setRow = (index: number, change: Partial<Recess>) => setRecessRows(rows => rows.map((row, at) => at === index ? { ...row, ...change } : row));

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
    const current = recessesOf(school);
    const max = school.maxRecesses ?? 1;
    const changed = school.recessDefault
      || recessRows.length !== current.length
      || recessRows.some((row, index) => row.time !== current[index]?.time || row.label.trim() !== (current[index]?.label ?? ""));
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          On school days the wall screen's forecast shows the weather at recess, like
          "Recess · 11:30 · 34°, feels like 28°", until recess is over. It needs a weather place above.
        </p>
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); void saveRecess(); }}>
          {recessRows.map((row, index) => (
            <div key={index} className="grid gap-2 sm:grid-cols-[1fr_10rem_auto]">
              <Input value={row.label} onChange={event => setRow(index, { label: event.target.value })} placeholder={index === 0 ? "Name, like Recess" : "Name, like Afternoon recess"} aria-label={`Recess ${index + 1} name`} maxLength={40} className="h-11" />
              <Input type="time" value={row.time} onChange={event => setRow(index, { time: event.target.value })} aria-label={`Recess ${index + 1} time`} className="h-11" required />
              {index > 0 ? (
                <Button type="button" variant="ghost" className="h-11" onClick={() => setRecessRows(rows => rows.filter((_, at) => at !== index))} aria-label="Remove the second recess">
                  <Trash2 className="h-4 w-4" />
                </Button>
              ) : <span className="hidden sm:block sm:w-11" />}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="h-11" disabled={busy !== null || recessRows.some(row => !row.time) || !changed}>
              {busy === "recess" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Timer className="mr-2 h-4 w-4" />} Save
            </Button>
            {recessRows.length < max && (
              <Button type="button" variant="outline" className="h-11" onClick={() => setRecessRows(rows => [...rows, { label: "", time: "13:30" }])}>
                <Plus className="mr-2 h-4 w-4" /> Add a second recess
              </Button>
            )}
          </div>
        </form>
        {current.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 px-4 py-3">
            <span className="flex-1 text-sm">
              Showing {current.map((recess, index) => <span key={recess.time}>{index > 0 && " and "}<strong>{recess.label}</strong> at <strong>{timeLabel(recess.time)}</strong></span>)}
              {school.recessDefault && " (the default, since school lunch menus are set)"}
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={() => void saveRecess(true)} disabled={busy !== null}>Turn off</Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Recess weather is off.</p>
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
