import { invoke } from "@tauri-apps/api/core";
import { library, setFetchedArt, albumKey, artistOf, lookupNames, type Track } from "$lib/library.svelte";

export type FetchedLyrics = {
  synced: string | null;
  plain: string | null;
  instrumental?: boolean;
  source?: "own" | "lrclib";
  hasOwnFile?: boolean;
};

export type LyricsCandidate = {
  id: number;
  title: string;
  artist: string;
  album: string;
  duration: number | null;
  synced: string | null;
  plain: string | null;
  hasTimes: boolean;
};

// Online look-ups, cached in app data by Rust. Nothing here writes a file: that is the tag editor's
// explicit "Save into file". Every call degrades to null offline rather than raising.
//
// A cover is fetched once per album: one track brings it home and every track of the album then
// reads it from the same cache, so the whole album costs one request.

// The switch for those look-ups. Off means no request is made at all; what the cache already holds
// still shows, since that is local (the Rust `cover_art` fallback reads it without asking anyone).
export const online = $state({ enabled: localStorage.getItem("online") !== "off" });

export function toggleOnline() {
  online.enabled = !online.enabled;
  localStorage.setItem("online", online.enabled ? "on" : "off");
}

// A download's tags are the video's own words ("Song (Official Video)"), which no lyric sheet or
// MusicBrainz search matches; the cleaned pair goes along so Rust looks up what the song is called.
const asked = new Set<string>();
/** What a cover is filed under: the album's name, or the song when it has no album tag. */
const coverKey = (t: Track) => albumKey(t) ?? `recording\0${artistOf(t)}\0${lookupNames(t).title ?? t.title}`;

export function ensureCover(t: Track): Promise<string | null> {
  const key = coverKey(t);
  if (!online.enabled || asked.has(key)) return Promise.resolve(null);
  asked.add(key);
  return invoke<string | null>("fetch_cover", {
    path: t.path,
    ...lookupNames(t),
    album: t.album ?? null,
    secs: t.secs || null,
  })
    .then((url) => {
      if (!url) return null;
      // the album's other tracks read the cache themselves; marking them here saves those calls
      for (const x of library.tracks) {
        if (coverKey(x) === key) setFetchedArt(x.path, url);
      }
      return url;
    })
    .catch(() => {
      // offline, most likely: the next play can ask again
      asked.delete(key);
      return null;
    });
}

const pending = new Map<string, Promise<FetchedLyrics | null>>();

function lyricsMeta(path: string) {
  const t = library.tracks.find((x) => x.path === path);
  return {
    path,
    ...lookupNames(t),
    album: t?.album ?? null,
    secs: t?.secs || null,
  };
}

/** Default LRCLIB search text built strictly from artist and title (never file paths). */
export function lyricsSearchQuery(path: string): string {
  const t = library.tracks.find((x) => x.path === path);
  if (!t) return "";
  const { artist, title } = lookupNames(t);
  return [artist ?? t.album_artist ?? t.artist, title ?? t.title]
    .map((s) => s?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
}

/**
 * Lyrics for a track; the same track asked twice (the panel reopened) shares the one request. With
 * look-ups off only the cache answers, so a closed switch never leaves a request in flight.
 */
export const lyricsOf = (path: string) => {
  const meta = lyricsMeta(path);
  // off answers from the cache alone, and only the tags key that
  if (!online.enabled) return invoke<FetchedLyrics | null>("cached_lyrics", meta).catch(() => null);
  // a failed look-up is forgotten, so Retry asks again
  const p =
    pending.get(path) ??
    invoke<FetchedLyrics | null>("fetch_lyrics", meta).catch((e) => {
      pending.delete(path);
      throw e;
    });
  pending.set(path, p);
  return p;
};

/** Search LRCLIB candidates using only the query text. Returns [] without sending when offline. */
export async function searchLyrics(query: string): Promise<LyricsCandidate[]> {
  if (!online.enabled) return [];
  const q = query.trim();
  if (!q) return [];
  const res = await invoke<LyricsCandidate[] | null>("search_lyrics", { query: q });
  return Array.isArray(res) ? res : [];
}

/** Persist a chosen LRCLIB lyric sheet into the song's cache and update the in-memory lookup immediately. */
export async function saveLyricsChoice(
  path: string,
  choice: Pick<LyricsCandidate, "synced" | "plain">,
): Promise<FetchedLyrics | null> {
  const meta = lyricsMeta(path);
  const fallback: FetchedLyrics = {
    synced: choice.synced,
    plain: choice.plain,
    source: "lrclib",
  };
  try {
    const saved = await invoke<FetchedLyrics | null>("save_lyrics_choice", {
      ...meta,
      synced: choice.synced,
      plain: choice.plain,
    });
    const next = saved ?? fallback;
    pending.set(path, Promise.resolve(next));
    return next;
  } catch {
    pending.set(path, Promise.resolve(fallback));
    return fallback;
  }
}
