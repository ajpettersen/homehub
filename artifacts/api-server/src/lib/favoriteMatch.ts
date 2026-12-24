// Matching a spoken or tapped name against the household's Sonos Favorites
// and Sonos playlists, and the plain words for when nothing matches. These are
// how a Sonos room plays music when Spotify can't see it (lib/kioskSonos.ts's
// playSonosFavorite).

import type { SonosFavorite } from "./sonosClient";
import { pickSoundAlike, type SoundAlikeMatch } from "./soundAlike";
import { cleanPlaceName, spokenPlace } from "./musicPlaces";

function words(text: string): string {
  return text.toLowerCase().replace(/[’`']/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:the|my|our) /, "").replace(/ (?:playlist|play list|mix|favou?rite|station|album)$/, "");
}

/**
 * Whether a play Spotify can't get to a room may fall back to a Sonos Favorite
 * matched by its name. Never a song while explicit music is off (it always is,
 * FIXED_ALLOW_EXPLICIT): a Favorite can't be checked, and one with a song's name
 * may be its explicit original, even when what was tapped is its clean version.
 * Albums, artists, playlists and a plain Play keep the fallback.
 */
export function favoriteMayStandIn(play: { kind: string; item?: { type: string } }, allowExplicit: boolean): boolean {
  return allowExplicit || !(play.kind === "play_item" && play.item?.type === "track");
}

/**
 * The favorite a name means: spelled the same, then a name that contains
 * what was said as whole words ("dinner" → "Dinner Mix"), then one that
 * sounds like it ("holey's" → "Hailey's Mix").
 */
export function matchFavorite(said: string, favorites: SonosFavorite[]): SoundAlikeMatch<SonosFavorite> {
  const key = words(said);
  if (!key || favorites.length === 0) return { kind: "none" };
  const same = favorites.filter(item => words(item.name) === key);
  if (same.length) return { kind: "match", item: same[0] };
  const containing = favorites.filter(item => ` ${words(item.name)} `.includes(` ${key} `));
  if (containing.length === 1) return { kind: "match", item: containing[0] };
  if (containing.length > 1) return { kind: "ambiguous", options: containing };
  // A slightly lower bar than places: this only picks among the household's own saved favorites ("Holdy's" → "Hailey's Mix").
  return pickSoundAlike(said, favorites, item => item.name, { partOfName: true, minScore: 0.64 });
}

const LIST_MAX = 3;

function list(names: string[]): string {
  const shown = names.slice(0, LIST_MAX).map(cleanPlaceName);
  return shown.length <= 1 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** What can play there instead: up to three Sonos Favorites. */
export function favoritesOffer(favorites: SonosFavorite[]): string {
  return favorites.length ? ` I can play these there: ${list(favorites.map(item => item.name))}.` : "";
}

/** Spotify can't reach the room and it isn't a Sonos Favorite: how to fix that, and what can play now. */
export function favoriteMissingReply(name: string, roomNames: string[], favorites: SonosFavorite[]): string {
  return `Add ${cleanPlaceName(name)} to your Sonos Favorites in the Sonos app (… → Add to My Sonos), and I can play it in ${spokenPlace(roomNames)} any time.${favoritesOffer(favorites)}`;
}

/** They asked for a playlist that isn't one of the household's: say so, rather than blaming the speaker. */
export function noSuchPlaylistReply(name: string, playlists: string[], favorites: SonosFavorite[]): string {
  const yours = playlists.length ? ` Your playlists include ${list(playlists)}.` : "";
  return `I couldn't find a playlist called ${cleanPlaceName(name)}.${yours}${favoritesOffer(favorites)}`;
}

/** Waking the room with a Spotify favorite didn't make Spotify list it: the likely reason, where to look, and what can play. */
export function spotifyAccountReply(roomNames: string[], favoriteName: string, favorites: SonosFavorite[]): string {
  return `Spotify can't reach ${spokenPlace(roomNames)}, even after I started ${cleanPlaceName(favoriteName)} there. That usually means the Sonos app uses a different Spotify account than HomeHub: check Sonos app → Settings → Services → Spotify.${favoritesOffer(favorites)}`;
}

/**
 * Spotify music that can't reach a Sonos room: one reason, and what fixes it.
 * Never "add it to Sonos Favorites": ordinary Spotify music shouldn't need that.
 */
export function roomUnreachableReply(roomNames: string[], woke: { outcome: string; spotifyWaker: boolean; favoriteName: string; stillPlaying?: boolean } | null): string {
  const place = spokenPlace(roomNames);
  // Sonos wouldn't pause what was started to wake the room: say so, so nobody wonders why it's playing.
  const still = woke?.outcome === "not_listed" && woke.stillPlaying ? ` ${cleanPlaceName(woke.favoriteName)} is still playing there; stop it in the Sonos app.` : "";
  if (woke?.outcome === "not_listed" && woke.spotifyWaker) return spotifyAccountReply(roomNames, woke.favoriteName, []) + still;
  // Calm, and the fix is one tap away: the wall screen's "Fix" button, or Settings → Music → Sonos speakers.
  const Place = place.charAt(0).toUpperCase() + place.slice(1);
  return `${Place} ${roomNames.length > 1 ? "aren't" : "isn't"} set up for Spotify yet. A parent can fix it once in Settings → Music → Sonos speakers.${still}`;
}

export function didYouMeanFavorite(options: SonosFavorite[]): string {
  const names = options.slice(0, LIST_MAX).map(item => cleanPlaceName(item.name));
  return `Did you mean ${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}?`;
}
