import { useCallback, useEffect, useState } from "react";
import { Coffee, Loader2, Plus, Timer, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getResolvedTimeZone } from "@/lib/dateOnly";

/** One kid's recess times; `inherited`: the household's older single time, until someone saves. */
interface KidRecess { memberId: number; name: string; color: string | null; times: string[]; inherited: boolean }
interface School {
  kidRecesses?: KidRecess[];
  maxRecesses?: number;
  /** Each school's breakfast menu; `index` is its place in the stored list, for removing it. */
  menus: Array<{ index: number; label: string; url: string; school: string | null }>;
  maxMenus: number;
}
interface MenuSample { date: string; items: string[] }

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
 * recess times (Home's School today card, from an hour before the bus until it
 * leaves) and the schools' Nutrislice breakfast menus (the Meals tab and the
 * School morning view).
 */
export function WallScreenSchoolSection({ part }: { part: "recess" | "breakfast" }) {
  const [school, setSchool] = useState<School | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // Each kid's recess times being edited (up to maxRecesses each).
  const [kidRows, setKidRows] = useState<KidRecess[]>([]);
  const [menuLabel, setMenuLabel] = useState("");
  const [menuUrl, setMenuUrl] = useState("");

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

  const addMenu = () => run("add", () => fetch("/api/household/kiosk-school/breakfast", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label: menuLabel, url: menuUrl, timezone: getResolvedTimeZone() }),
  }), "Couldn't add that menu.", async response => {
    const body = await response.json().catch(() => null) as { sample?: MenuSample | null } | null;
    setMenuLabel("");
    setMenuUrl("");
    setSaved(body?.sample?.items.length
      ? `Added. This week has ${body.sample.items.slice(0, 2).join(" and ")}, for one.`
      : "Added. Nutrislice has nothing on this school's breakfast menu this week yet; it'll show once it does.");
  });

  const removeMenu = (index: number, name: string) => {
    if (!window.confirm(`Take ${name}'s breakfast menu off the wall screen?`)) return;
    void run(`remove-${index}`, () => fetch(`/api/household/kiosk-school/breakfast/${index}`, { method: "DELETE" }), "Couldn't remove that menu.");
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
          On school days, from an hour before the bus until it leaves, Home shows each kid&apos;s recess weather,
          like &ldquo;Brody · Recess 11:30 · 34°, feels like 28°&rdquo;. Kids with no time get no line. It needs a weather place above.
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

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        On school days the wall screen shows the school&apos;s breakfast on the Meals tab and on the School morning view.
        Open the school&apos;s menu on Nutrislice (for Minnetonka: <strong>minnetonka.nutrislice.com</strong> → the school →
        Breakfast) and copy the link from the address bar, like
        https://minnetonka.nutrislice.com/menu/clear-springs/breakfast. A link to another of the school&apos;s menus works
        too: HomeHub reads that school&apos;s breakfast.
      </p>
      {school.menus.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {school.menus.map(menu => (
            <li key={`${menu.label}-${menu.index}`} className="flex items-center gap-3 px-4 py-3">
              <Coffee className="h-5 w-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{menu.label} <span className="font-normal text-muted-foreground">· Breakfast</span></p>
                <a href={menu.url} target="_blank" rel="noreferrer noopener" className="block truncate text-xs text-muted-foreground underline-offset-2 hover:underline">{menu.url.replace(/^https:\/\//, "")}</a>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${menu.label}'s breakfast menu`} onClick={() => removeMenu(menu.index, menu.label)} disabled={busy !== null}>
                {busy === `remove-${menu.index}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No school breakfast on the wall screen yet.</p>
      )}
      {school.menus.length < school.maxMenus ? (
        <form className="grid gap-2 rounded-xl border border-dashed border-border p-4" onSubmit={event => { event.preventDefault(); void addMenu(); }}>
          <Input value={menuLabel} onChange={event => setMenuLabel(event.target.value)} placeholder="Whose school, like Brody" aria-label="Whose school" maxLength={40} className="h-11" />
          <Input value={menuUrl} onChange={event => setMenuUrl(event.target.value)} placeholder="https://….nutrislice.com/menu/…" aria-label="Nutrislice menu link" className="h-11" autoComplete="off" spellCheck={false} />
          <Button type="submit" className="h-11 justify-self-start" disabled={busy !== null || !menuLabel.trim() || !menuUrl.trim()}>
            {busy === "add" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {busy === "add" ? "Checking the menu…" : "Add breakfast menu"}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">That&apos;s the most the wall screen shows ({school.maxMenus} schools).</p>
      )}
      {messages}
    </div>
  );
}
