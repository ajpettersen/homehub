import { useEffect, useState } from "react";
import { ListMusic, Loader2 } from "lucide-react";

interface TaggedPlaylist { id: string; name: string; imageUrl: string | null; trackCount: number | null; memberIds: number[] }
interface Person { id: number; name: string; color: string }

/**
 * Settings → Wall Screen → Whose playlists: tag each household Spotify
 * playlist with the people it belongs to, so the wall screen's Music tab can
 * show "Holden's", "Daphne's"… Saved in HomeHub only; Spotify never changes.
 */
export function WallScreenPlaylistTags() {
  const [playlists, setPlaylists] = useState<TaggedPlaylist[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [connected, setConnected] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/household/playlist-tags", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as { connected: boolean; playlists: TaggedPlaylist[]; people: Person[] };
        if (cancelled) return;
        setPlaylists(body.playlists);
        setPeople(body.people);
        setConnected(body.connected);
      } catch {
        if (!cancelled) setError("Couldn't load your playlists.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const toggle = async (playlist: TaggedPlaylist, personId: number) => {
    const before = playlist.memberIds;
    const memberIds = before.includes(personId) ? before.filter(id => id !== personId) : [...before, personId];
    setPlaylists(current => current && current.map(item => (item.id === playlist.id ? { ...item, memberIds } : item)));
    setSaving(playlist.id);
    setError(null);
    try {
      const response = await fetch(`/api/household/playlist-tags/${encodeURIComponent(playlist.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberIds }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      }
    } catch (err) {
      setPlaylists(current => current && current.map(item => (item.id === playlist.id ? { ...item, memberIds: before } : item)));
      setError(err instanceof Error && err.message ? err.message : "Couldn't save that. Please try again.");
    } finally {
      setSaving(null);
    }
  };

  if (playlists === null && !error) {
    return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Tap whose each playlist is. The wall screen's Music tab then has a button for each person ("Holden's"), so the
        kids can find their own music. Only HomeHub keeps this; your playlists in Spotify don't change.
      </p>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      {playlists && playlists.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {connected ? "No playlists in the connected Spotify account yet." : "Connect Spotify above to see your playlists."}
        </p>
      )}
      {playlists && playlists.length > 0 && people.length === 0 && (
        <p className="text-sm text-muted-foreground">Add your family in Family first, then tag playlists here.</p>
      )}
      {playlists && playlists.length > 0 && people.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {playlists.map(playlist => (
            <li key={playlist.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {playlist.imageUrl
                  ? <img src={playlist.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
                  : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted"><ListMusic className="h-5 w-5 text-muted-foreground" /></span>}
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{playlist.name}</span>
                  {playlist.trackCount !== null && <span className="block text-xs text-muted-foreground">{playlist.trackCount} songs</span>}
                </span>
                {saving === playlist.id && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />}
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Whose ${playlist.name} is`}>
                {people.map(person => {
                  const on = playlist.memberIds.includes(person.id);
                  return (
                    <button
                      key={person.id}
                      type="button"
                      aria-pressed={on}
                      disabled={saving === playlist.id}
                      onClick={() => void toggle(playlist, person.id)}
                      style={on ? { backgroundColor: person.color, borderColor: person.color } : undefined}
                      className={`min-h-9 rounded-full border px-3 text-sm font-semibold transition-colors disabled:opacity-60 ${on ? "text-white" : "border-border text-foreground hover:bg-muted"}`}
                    >
                      {person.name.split(/\s+/)[0]}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
