import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, ListMusic, Loader2, Plus, Search, Trash2, TriangleAlert, X } from "lucide-react";
import { personStyle } from "@/lib/personColors";

interface HouseholdPlaylist {
  id: string;
  name: string;
  imageUrl: string | null;
  trackCount: number | null;
  memberIds: number[];
  /** Added by link (from any account), rather than one of the connected account's own. */
  added: boolean;
  ownerName: string | null;
  /** Spotify shows HomeHub its songs (needed while explicit music is off). */
  songsVisible: boolean;
  forFamily: boolean;
  spokenNames: string[];
}
interface Person { id: number; name: string; color: string }
interface Found { id: string; name: string; ownerName: string | null; imageUrl: string | null; trackCount: number | null }

const MAX_NAMES = 5;
const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;

async function send(url: string, method: string, body?: unknown): Promise<unknown> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(answer?.error ?? "Couldn't save that. Please try again.");
  return answer;
}

/**
 * Settings → Music → Playlists: the household's playlists for the wall screen
 * and voice. The connected account's own, plus any added by link (Emily's,
 * a friend's), each with whose it is and what the family calls it out loud
 * ("Emily's workout"). Saved in HomeHub only; Spotify never changes.
 */
export function WallScreenPlaylistTags() {
  const [playlists, setPlaylists] = useState<HouseholdPlaylist[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [connected, setConnected] = useState(true);
  const [allowExplicit, setAllowExplicit] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [searching, setSearching] = useState(false);

  const load = async () => {
    const response = await fetch("/api/household/playlist-tags", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const body = await response.json() as { connected: boolean; allowExplicit?: boolean; playlists: HouseholdPlaylist[]; people: Person[] };
    setPlaylists(body.playlists);
    setPeople(body.people);
    setConnected(body.connected);
    setAllowExplicit(body.allowExplicit === true);
  };

  useEffect(() => {
    let cancelled = false;
    load().catch(() => { if (!cancelled) setError("Couldn't load your playlists."); });
    return () => { cancelled = true; };
  }, []);

  const patchLocal = (id: string, change: Partial<HouseholdPlaylist>) =>
    setPlaylists(current => current && current.map(item => (item.id === id ? { ...item, ...change } : item)));

  /** Saves one change, showing it at once and putting it back if the server says no. */
  const save = async (playlist: HouseholdPlaylist, change: Partial<HouseholdPlaylist>, request: () => Promise<unknown>) => {
    const before: Partial<HouseholdPlaylist> = Object.fromEntries(Object.keys(change).map(key => [key, playlist[key as keyof HouseholdPlaylist]]));
    patchLocal(playlist.id, change);
    setSaving(playlist.id);
    setError(null);
    try {
      await request();
    } catch (err) {
      patchLocal(playlist.id, before);
      setError(err instanceof Error && err.message ? err.message : "Couldn't save that. Please try again.");
    } finally {
      setSaving(null);
    }
  };

  const togglePerson = (playlist: HouseholdPlaylist, personId: number) => {
    const memberIds = playlist.memberIds.includes(personId) ? playlist.memberIds.filter(id => id !== personId) : [...playlist.memberIds, personId];
    void save(playlist, { memberIds }, () => send(`/api/household/playlist-tags/${encodeURIComponent(playlist.id)}`, "PUT", { memberIds }));
  };

  const toggleFamily = (playlist: HouseholdPlaylist) => {
    const forFamily = !playlist.forFamily;
    void save(playlist, { forFamily }, () => send(`/api/household/playlists/${encodeURIComponent(playlist.id)}`, "PATCH", { forFamily }));
  };

  const saveNames = (playlist: HouseholdPlaylist, spokenNames: string[]) =>
    save(playlist, { spokenNames }, () => send(`/api/household/playlists/${encodeURIComponent(playlist.id)}`, "PATCH", { spokenNames }));

  const move = (index: number, by: -1 | 1) => {
    if (!playlists) return;
    const next = [...playlists];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    const before = playlists;
    setPlaylists(next);
    setError(null);
    send("/api/household/playlists/order", "PUT", { ids: next.map(entry => entry.id) }).catch((err: unknown) => {
      setPlaylists(before);
      setError(err instanceof Error ? err.message : "Couldn't save the order.");
    });
  };

  const remove = async (playlist: HouseholdPlaylist) => {
    setSaving(playlist.id);
    setError(null);
    try {
      await send(`/api/household/playlists/${encodeURIComponent(playlist.id)}`, "DELETE");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove that.");
    } finally {
      setSaving(null);
    }
  };

  const addLink = async (value: string) => {
    setAdding(true);
    setAddError(null);
    setAdded(null);
    try {
      const answer = await send("/api/household/playlists", "POST", { link: value }) as { playlist: { name: string } };
      setLink("");
      setFound(null);
      setAdded(answer.playlist.name);
      await load();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Couldn't add that playlist.");
    } finally {
      setAdding(false);
    }
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    setAddError(null);
    try {
      const response = await fetch(`/api/household/playlists/search?q=${encodeURIComponent(query.trim())}`, { cache: "no-store" });
      const body = await response.json().catch(() => null) as { results?: Found[]; error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "Couldn't search Spotify just now.");
      setFound(body?.results ?? []);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Couldn't search Spotify just now.");
    } finally {
      setSearching(false);
    }
  };

  if (playlists === null && !error) {
    return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }

  const listed = new Set((playlists ?? []).map(item => item.id));

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        The playlists the wall screen and voice can play: the connected Spotify account's own, plus any you add from
        another account (Emily's, a kid's). Say whose each one is and what you call it out loud, like "Emily's workout"
        or "dinner music", so "play Emily's workout playlist in the Sport Court" just works. Only HomeHub keeps this;
        nothing changes in Spotify.
      </p>

      {connected && (
        <div className="space-y-3 rounded-xl border border-border p-3">
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={event => { event.preventDefault(); if (link.trim()) void addLink(link); }}
          >
            <label className="sr-only" htmlFor="playlist-link">Spotify playlist link</label>
            <input
              id="playlist-link"
              value={link}
              onChange={event => setLink(event.target.value)}
              placeholder="Paste a Spotify playlist link"
              className="min-h-10 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
            />
            <button type="submit" disabled={adding || !link.trim()} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60">
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
            </button>
          </form>
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={search}>
            <label className="sr-only" htmlFor="playlist-search">Search Spotify for a playlist</label>
            <input
              id="playlist-search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="…or search Spotify by name"
              className="min-h-10 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
            />
            <button type="submit" disabled={searching || query.trim().length < 2} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-60">
              {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Search
            </button>
          </form>
          <p className="text-xs text-muted-foreground">
            In Spotify: open the playlist, tap ⋯ → Share → Copy link. It has to be public or collaborative; a private
            playlist from another account can't be read.
          </p>
          {addError && <p role="alert" className="text-sm font-semibold text-destructive">{addError}</p>}
          {added && <p role="status" className="text-sm font-semibold text-foreground">Added {added}. Set whose it is and its spoken names below.</p>}
          {found && (
            found.length === 0
              ? <p className="text-sm text-muted-foreground">Spotify found no playlists by that name.</p>
              : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {found.map(item => (
                    <li key={item.id} className="flex items-center gap-3 p-2">
                      <Cover url={item.imageUrl} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{item.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {[item.ownerName && `by ${item.ownerName}`, item.trackCount !== null && `${item.trackCount} songs`].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      {listed.has(item.id)
                        ? <span className="text-xs font-semibold text-muted-foreground">On the list</span>
                        : (
                          <button type="button" disabled={adding} onClick={() => void addLink(item.id)} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-60">
                            <Plus className="h-4 w-4" /> Add
                          </button>
                        )}
                    </li>
                  ))}
                </ul>
              )
          )}
        </div>
      )}

      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      {playlists && playlists.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {connected ? "No playlists yet. Add one by its link above." : "Connect Spotify above to see your playlists."}
        </p>
      )}
      {playlists && playlists.length > 0 && people.length === 0 && (
        <p className="text-sm text-muted-foreground">Add your family in Family first to say whose each playlist is.</p>
      )}
      {playlists && playlists.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {playlists.map((playlist, index) => (
            <li key={playlist.id} className="space-y-2 p-3">
              <div className="flex items-center gap-3">
                <Cover url={playlist.imageUrl} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{playlist.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[
                      playlist.added ? (playlist.ownerName ? `Added · by ${playlist.ownerName}` : "Added") : "In the connected account",
                      playlist.trackCount !== null && `${playlist.trackCount} songs`,
                    ].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {saving === playlist.id && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />}
                <div className="flex shrink-0 items-center">
                  <IconButton label={`Move ${playlist.name} up`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp className="h-4 w-4" /></IconButton>
                  <IconButton label={`Move ${playlist.name} down`} disabled={index === playlists.length - 1} onClick={() => move(index, 1)}><ArrowDown className="h-4 w-4" /></IconButton>
                  {playlist.added && (
                    <IconButton label={`Remove ${playlist.name}`} disabled={saving === playlist.id} onClick={() => void remove(playlist)}><Trash2 className="h-4 w-4" /></IconButton>
                  )}
                </div>
              </div>
              {playlist.added && !playlist.songsVisible && !allowExplicit && (
                <p className="flex gap-2 rounded-lg bg-muted p-2 text-xs text-foreground">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Explicit music is off, so HomeHub checks every song first, and Spotify doesn't show HomeHub the songs in
                    another account's playlist. Until then it won't play. To fix it, whoever made it can add the connected
                    Spotify account as a collaborator (playlist → ⋯ → Invite collaborators), then press{" "}
                    <button type="button" className="font-semibold underline" onClick={() => void addLink(playlist.id)}>check again</button>.
                    Or turn on explicit music in "Music search &amp; explicit songs".
                  </span>
                </p>
              )}
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Whose ${playlist.name} is`}>
                {people.map(person => {
                  const on = playlist.memberIds.includes(person.id);
                  return (
                    <button
                      key={person.id}
                      type="button"
                      aria-pressed={on}
                      disabled={saving === playlist.id}
                      onClick={() => togglePerson(playlist, person.id)}
                      style={on ? { ...personStyle(person.color), borderColor: person.color } : undefined}
                      className={`min-h-9 rounded-full border px-3 text-sm font-semibold transition-colors disabled:opacity-60 ${on ? "" : "border-border text-foreground hover:bg-muted"}`}
                    >
                      {first(person.name)}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={playlist.forFamily}
                  disabled={saving === playlist.id}
                  onClick={() => toggleFamily(playlist)}
                  className={`min-h-9 rounded-full border px-3 text-sm font-semibold transition-colors disabled:opacity-60 ${playlist.forFamily ? "border-primary bg-primary text-primary-foreground" : "border-border text-foreground hover:bg-muted"}`}
                >
                  Family
                </button>
              </div>
              <SpokenNames playlist={playlist} disabled={saving === playlist.id} onSave={names => saveNames(playlist, names)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Cover({ url }: { url: string | null }) {
  return url
    ? <img src={url} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
    : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted"><ListMusic className="h-5 w-5 text-muted-foreground" /></span>;
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30">
      {children}
    </button>
  );
}

/** What the family calls a playlist out loud: chips plus a box to add one. */
function SpokenNames({ playlist, disabled, onSave }: { playlist: HouseholdPlaylist; disabled: boolean; onSave: (names: string[]) => Promise<void> }) {
  const [draft, setDraft] = useState("");
  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = draft.trim();
    if (!name || playlist.spokenNames.some(existing => existing.toLowerCase() === name.toLowerCase())) { setDraft(""); return; }
    setDraft("");
    void onSave([...playlist.spokenNames, name]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-semibold text-muted-foreground">Say it as</span>
      {playlist.spokenNames.map(name => (
        <span key={name} className="inline-flex min-h-8 items-center gap-1 rounded-full bg-muted pl-3 pr-1 text-sm">
          “{name}”
          <button type="button" aria-label={`Remove the spoken name ${name}`} disabled={disabled} onClick={() => void onSave(playlist.spokenNames.filter(item => item !== name))} className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-background disabled:opacity-50">
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      ))}
      {playlist.spokenNames.length < MAX_NAMES && (
        <form onSubmit={add} className="flex items-center gap-1">
          <label className="sr-only" htmlFor={`spoken-${playlist.id}`}>Add a spoken name for {playlist.name}</label>
          <input
            id={`spoken-${playlist.id}`}
            value={draft}
            maxLength={40}
            onChange={event => setDraft(event.target.value)}
            placeholder={playlist.spokenNames.length ? "Another name" : "e.g. dinner music"}
            className="min-h-8 w-36 rounded-full border border-input bg-background px-3 text-sm"
          />
          <button type="submit" disabled={disabled || !draft.trim()} aria-label={`Add spoken name to ${playlist.name}`} className="flex h-8 w-8 items-center justify-center rounded-full border border-border hover:bg-muted disabled:opacity-40">
            <Plus className="h-4 w-4" />
          </button>
        </form>
      )}
    </div>
  );
}
