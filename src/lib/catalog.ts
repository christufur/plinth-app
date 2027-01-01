// Pure catalogue helpers: library match, Apple Music links, locale country. No runes, no Tauri.
import { norm } from "./import";
import type { Track } from "./library.svelte";

export type CatalogKind = "song" | "album" | "artist" | "playlist";

export type CatalogItem = {
  kind: CatalogKind | string;
  id: string;
  title: string;
  artist: string;
  album: string;
  cover: string | null;
  released: string | null;
  secs: number | null;
  explicit: boolean;
  url: string;
};

export const COUNTRIES: { code: string; name: string }[] = [
  { code: "us", name: "United States" },
  { code: "gb", name: "United Kingdom" },
  { code: "ca", name: "Canada" },
  { code: "au", name: "Australia" },
  { code: "de", name: "Germany" },
  { code: "fr", name: "France" },
  { code: "jp", name: "Japan" },
  { code: "br", name: "Brazil" },
  { code: "mx", name: "Mexico" },
  { code: "kr", name: "South Korea" },
  { code: "in", name: "India" },
  { code: "es", name: "Spain" },
  { code: "it", name: "Italy" },
  { code: "nl", name: "Netherlands" },
  { code: "se", name: "Sweden" },
];

const APPLE_HOSTS = new Set(["music.apple.com", "itunes.apple.com"]);

/** Two-letter storefront from a locale like `en-GB`, else `us`. */
export function countryFromLocale(locale: string | undefined | null): string {
  const raw = (locale ?? "").trim();
  const region = raw.includes("-") ? (raw.split("-").pop() ?? "") : "";
  const code = region.toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : "us";
}

/** Public Apple Music / iTunes URL, or null when the host or scheme is wrong. */
export function appleMusicUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    if (!APPLE_HOSTS.has(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function artistOf(t: Track): string {
  return t.album_artist ?? t.artist ?? "";
}

function lengthClose(itemSecs: number | null, trackSecs: number): boolean {
  if (itemSecs == null || !(itemSecs > 0) || !(trackSecs > 0)) return true;
  return Math.abs(itemSecs - trackSecs) <= 3;
}

export type LibraryIndex = Record<"song" | "album" | "artist", Map<string, Track[]>>;

const pair = (title: string, artist: string) => `${title}\0${artist}`;

/** Every library track under its normalised names. Build it once per library: `norm` is too slow to run per chart item. */
export function indexLibrary(tracks: Track[]): LibraryIndex {
  const index: LibraryIndex = { song: new Map(), album: new Map(), artist: new Map() };
  // artist and album names repeat on every track
  const seen = new Map<string, string>();
  const name = (raw: string | null) => {
    if (!raw) return "";
    let n = seen.get(raw);
    if (n === undefined) seen.set(raw, (n = norm(raw)));
    return n;
  };
  const put = (map: Map<string, Track[]>, key: string, t: Track) => {
    const list = map.get(key);
    if (list) list.push(t);
    else map.set(key, [t]);
  };
  for (const t of tracks) {
    const title = norm(t.title);
    const owner = name(artistOf(t));
    // on a compilation the album artist is not who sings the song
    for (const who of new Set([owner, name(t.artist)])) if (title && who) put(index.song, pair(title, who), t);
    if (t.album && owner) put(index.album, pair(name(t.album), owner), t);
    if (owner) put(index.artist, owner, t);
  }
  return index;
}

/** Library track for a catalogue item, or null. */
export function matchLibrary(item: CatalogItem, index: LibraryIndex): Track | null {
  const title = norm(item.title);
  if (item.kind === "artist") return index.artist.get(title)?.[0] ?? null;
  const key = pair(title, norm(item.artist));
  if (item.kind === "album") return index.album.get(key)?.[0] ?? null;
  if (item.kind === "song") return index.song.get(key)?.find((t) => lengthClose(item.secs, t.secs)) ?? null;
  return null;
}

/**
 * An artist's catalogue albums the library does not have: newest first, without singles that only
 * repeat a song the library has, at most `max`.
 */
export function moreAlbums(items: CatalogItem[], index: LibraryIndex, artist: string, max = 20): CatalogItem[] {
  const who = norm(artist);
  const songs = new Set((index.artist.get(who) ?? []).map((t) => norm(t.title)));
  const seen = new Set<string>();
  return items
    .filter((i) => i.kind === "album" && !matchLibrary(i, index) && !index.album.has(pair(norm(i.title), who)))
    .sort((a, b) => (b.released ?? "").localeCompare(a.released ?? ""))
    .filter((i) => {
      const title = norm(i.title);
      const single = /\s-\ssingle$/i.test(i.title);
      // clean and explicit copies of one album
      if (seen.has(title) || (single && songs.has(norm(i.title.replace(/\s-\ssingle$/i, ""))))) return false;
      seen.add(title);
      return true;
    })
    .slice(0, max);
}

export function groupResults(items: CatalogItem[]): {
  songs: CatalogItem[];
  albums: CatalogItem[];
  artists: CatalogItem[];
} {
  return {
    songs: items.filter((i) => i.kind === "song"),
    albums: items.filter((i) => i.kind === "album"),
    artists: items.filter((i) => i.kind === "artist"),
  };
}

export function errorKind(message: string): "wait" | "offline" | "other" {
  const m = message.toLowerCase();
  if (m.includes("429") || m.includes("403") || m.includes("refused")) return "wait";
  if (
    m.includes("could not reach") ||
    m.includes("offline") ||
    m.includes("timed out") ||
    m.includes("error sending request") ||
    m.includes("dns") ||
    m.includes("network")
  ) {
    return "offline";
  }
  return "other";
}
