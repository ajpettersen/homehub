import { useCallback, useEffect, useRef, useState } from "react";

// Spotify search for the wall screen (/api/kiosk/music/search) and the
// desktop player (/api/spotify/player/search). The server leaves out explicit
// songs unless a household admin allows them, and limits how often a
// household can search (30 a minute), so this waits for a short pause in
// typing and remembers answers for two minutes, so backspacing or searching
// the same thing again costs nothing.

export type MusicItemType = "track" | "artist" | "album" | "playlist";

export interface MusicSearchResult {
  type: MusicItemType;
  id: string;
  name: string;
  subtitle: string;
  imageUrl: string | null;
  explicit: boolean;
  /** The Top result only: the clean version of the explicit song that was searched for. */
  clean?: boolean;
}

export interface MusicSearchResults {
  tracks: MusicSearchResult[];
  artists: MusicSearchResult[];
  albums: MusicSearchResult[];
  playlists: MusicSearchResult[];
  hiddenExplicit: number;
}

interface SearchAnswer {
  problem: string | null;
  message: string | null;
  allowExplicit?: boolean;
  results: MusicSearchResults | null;
  /** The best match, picked the way voice picks it (lib/musicSearch.ts pickBestResult). */
  top?: MusicSearchResult | null;
}

const PAUSE_MS = 400;
const REMEMBER_MS = 2 * 60_000;
const MIN_CHARS = 2;
const MAX_CHARS = 100;

export function useMusicSearch(url: string) {
  const [query, setQueryState] = useState("");
  const [results, setResults] = useState<MusicSearchResults | null>(null);
  const [top, setTop] = useState<MusicSearchResult | null>(null);
  const remembered = useRef(new Map<string, { at: number; answer: SearchAnswer }>());
  const [allowExplicit, setAllowExplicit] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const latest = useRef(0);
  const lastSearched = useRef("");

  const run = useCallback(async (text: string) => {
    const clean = text.trim().slice(0, MAX_CHARS);
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (clean.length < MIN_CHARS || clean.toLowerCase() === lastSearched.current) return;
    const key = clean.toLowerCase();
    lastSearched.current = key;
    const mine = ++latest.current;
    const show = (answer: SearchAnswer) => {
      setAllowExplicit(answer.allowExplicit === true);
      setResults(answer.results);
      setTop(answer.results ? answer.top ?? null : null);
    };
    const known = remembered.current.get(key);
    if (known && Date.now() - known.at < REMEMBER_MS) {
      show(known.answer);
      setMessage(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const response = await fetch(`${url}?q=${encodeURIComponent(clean)}`, { cache: "no-store" });
      const answer = await response.json().catch(() => null) as SearchAnswer | null;
      if (mine !== latest.current) return;
      if (!response.ok || !answer) throw new Error(String(response.status));
      // A parent changed the explicit setting: what was remembered was filtered the other way.
      if (remembered.current.size && [...remembered.current.values()][0].answer.allowExplicit !== answer.allowExplicit) remembered.current.clear();
      show(answer);
      if (answer.results) {
        remembered.current.set(key, { at: Date.now(), answer });
        if (remembered.current.size > 50) remembered.current.delete(remembered.current.keys().next().value!);
      } else {
        setMessage(answer.message ?? "Spotify isn't available right now.");
        lastSearched.current = ""; // let the same search be tried again
      }
    } catch {
      if (mine !== latest.current) return;
      setResults(null);
      setTop(null);
      setMessage("Couldn't search right now. Try again in a moment.");
      lastSearched.current = "";
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [url]);

  const setQuery = useCallback((text: string) => {
    setQueryState(text);
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (text.trim().length < MIN_CHARS) {
      latest.current++;
      lastSearched.current = "";
      setResults(null);
      setTop(null);
      setMessage(null);
      setLoading(false);
      return;
    }
    timer.current = window.setTimeout(() => void run(text), PAUSE_MS);
  }, [run]);

  const clear = useCallback(() => setQuery(""), [setQuery]);

  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const empty = !!results && results.tracks.length + results.artists.length + results.albums.length + results.playlists.length === 0;
  return { query, setQuery, search: () => void run(query), clear, results, top, empty, allowExplicit, loading, message, maxLength: MAX_CHARS };
}

export function resultKindLabel(type: MusicItemType): string {
  switch (type) {
    case "track": return "Song";
    case "artist": return "Artist";
    case "album": return "Album";
    case "playlist": return "Playlist";
  }
}

/** One line for under the results when explicit songs were left out. */
export function hiddenExplicitNote(results: MusicSearchResults | null, allowExplicit: boolean): string | null {
  if (!results || allowExplicit || results.hiddenExplicit === 0) return null;
  const count = results.hiddenExplicit;
  return `${count} explicit ${count === 1 ? "song is" : "songs are"} hidden. Albums, artists and playlists play without their explicit songs.`;
}
