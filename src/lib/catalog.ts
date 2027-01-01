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

/** Library track for a catalogue item, or null. Title and artist use `norm` from import.ts. */
export function matchLibrary(item: CatalogItem, tracks: Track[]): Track | null {
  if (item.kind === "playlist") return null;
  if (item.kind === "artist") {
    const want = norm(item.title || item.artist);
    if (!want) return null;
    return tracks.find((t) => norm(artistOf(t)) === want) ?? null;
  }
  if (item.kind === "album") {
    const title = norm(item.title || item.album);
    const artist = norm(item.artist);
    if (!title) return null;
    return (
      tracks.find((t) => norm(t.album ?? "") === title && (!artist || norm(artistOf(t)) === artist)) ?? null
    );
  }
  const title = norm(item.title);
  const artist = norm(item.artist);
  if (!title) return null;
  return (
    tracks.find(
      (t) => norm(t.title) === title && (!artist || norm(artistOf(t)) === artist) && lengthClose(item.secs, t.secs),
    ) ?? null
  );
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
