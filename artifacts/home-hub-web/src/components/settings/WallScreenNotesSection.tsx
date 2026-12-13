import { useEffect, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";

interface Note { id: string; text: string; authorName: string | null; createdAt: string }
interface Board { enabled: boolean; notes: Note[]; needsMigration?: boolean }

/**
 * Settings → Wall screen → Message board. Anyone at the wall screen can leave
 * a short note everyone sees; here a household admin deletes notes, clears
 * the board, or switches it off (the Notes tile then leaves the screen).
 */
export function WallScreenNotesSection() {
  const [board, setBoard] = useState<Board | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-notes", { cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<Board> : Promise.reject())
      .then(body => { if (!cancelled) setBoard(body); })
      .catch(() => { if (!cancelled) setError("Couldn't load the message board."); });
    return () => { cancelled = true; };
  }, []);

  const send = async (key: string, url: string, init: RequestInit) => {
    setBusy(key);
    setError(null);
    try {
      const response = await fetch(url, init);
      const body = await response.json().catch(() => null) as (Board & { error?: string }) | null;
      if (!response.ok || !body || !Array.isArray(body.notes)) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setBoard(body);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
      setConfirmClear(false);
    }
  };

  if (!board) {
    return error
      ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Anyone at the wall screen can leave a short note for everyone (up to 80 letters, from a family member or "Someone"). Every note is
        checked before it goes up. The screen shows the newest 12; notes disappear after 7 days, and at most 20 can be left in a day.
      </p>
      {board.needsMigration && <p className="text-sm font-semibold text-amber-700 dark:text-amber-400">The message board needs a database update (migration 0091) before it works.</p>}
      <label className="flex items-start gap-4 rounded-xl border border-border p-4">
        <span className="flex-1 space-y-1">
          <span className="block text-sm font-semibold">Show the message board</span>
          <span className="block text-xs text-muted-foreground">Off: the Notes tile leaves the wall screen and nobody can leave a note. Existing notes are kept.</span>
        </span>
        <Switch
          checked={board.enabled}
          disabled={busy !== null || board.needsMigration}
          aria-label="Show the message board"
          onCheckedChange={value => void send("switch", "/api/household/kiosk-notes", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: value }) })}
        />
      </label>
      {board.notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No notes on the board.</p>
      ) : (
        <>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {board.notes.map(note => (
              <li key={note.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-medium">{note.text}</span>
                  <span className="block text-xs text-muted-foreground">
                    {note.authorName ?? "Someone"} · {new Date(note.createdAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void send(`delete-${note.id}`, `/api/household/kiosk-notes/${encodeURIComponent(note.id)}`, { method: "DELETE" })}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-50"
                  aria-label={`Delete the note "${note.text}"`}
                >
                  {busy === `delete-${note.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </button>
              </li>
            ))}
          </ul>
          {confirmClear ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-semibold">Delete all {board.notes.length} notes? This can't be undone.</span>
              <button type="button" disabled={busy !== null} onClick={() => void send("clear", "/api/household/kiosk-notes", { method: "DELETE" })} className="min-h-10 rounded-full bg-destructive px-4 text-sm font-semibold text-destructive-foreground disabled:opacity-50">
                {busy === "clear" ? "Clearing…" : "Clear the board"}
              </button>
              <button type="button" onClick={() => setConfirmClear(false)} className="min-h-10 rounded-full px-4 text-sm font-semibold hover:bg-muted">Cancel</button>
            </div>
          ) : (
            <button type="button" disabled={busy !== null} onClick={() => setConfirmClear(true)} className="min-h-10 rounded-full border border-border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50">
              Clear the board
            </button>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
