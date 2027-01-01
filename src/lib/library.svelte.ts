import { coverCache, coverKey, coverWarmer, type CoverSize } from "$lib/covers";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { message, open } from "@tauri-apps/plugin-dialog";
import { inFolder, readFolders } from "$lib/folders";
import { cleanTitle } from "$lib/tags";
import { mergeTracks } from "$lib/apple";

export type Track = {
  path: string;
  title: string;
  artist: string | null;
  album_artist: string | null;
  album: string | null;
  track_no: number | null;
  disc: number | null;
  year: number | null;
  isrc: string | null;
  genre: string | null;
  secs: number;
  // unix seconds the file was added to disk; 0 = unknown
  added: number;
  // true for Apple Music songs that appear only in playlists and not in the user's library
  extra?: boolean;
};

export const library = $state({
  tracks: [] as Track[],
  folders: readFolders(localStorage),
  // folders the last scan did not find
  missing: [] as string[],
});

let localTracks: Track[] = [];
let appleTracks: Track[] = [];
let appleExtraTracks: Track[] = [];

function syncTracks() {
  library.tracks = mergeTracks(localTracks, appleTracks, appleExtraTracks);
}

export function setAppleTracks(tracks: Track[]) {
  appleTracks = tracks;
  syncTracks();
}

export function setAppleExtraTracks(tracks: Track[]) {
  appleExtraTracks = tracks;
  syncTracks();
}

export function updateLocalTrack(updated: Track) {
  localTracks = localTracks.map((t) => (t.path === updated.path ? updated : t));
  syncTracks();
}

export function addLocalTrack(track: Track) {
  localTracks = [track, ...localTracks.filter((t) => t.path !== track.path)];
  syncTracks();
}

type Scanned = { roots: string[]; missing: string[]; tracks: Track[] };

// A scan of an older set of folders can land after a change, so only the present set's counts.
function take(s: Scanned) {
  if (JSON.stringify(s.roots) !== JSON.stringify(library.folders)) return;
  library.missing = s.missing;
  localTracks = s.tracks;
  syncTracks();
}

export async function load() {
  const folders = library.folders;
  // the tag cache lists the folders at once; the scan then adds or corrects whatever changed
  if (!localTracks.length) {
    const known = await invoke<Track[]>("cached_tracks", { paths: folders });
    if (library.folders === folders) {
      localTracks = known;
      syncTracks();
    }
  }
  take(await invoke<Scanned>("scan_folders", { paths: folders }));
}
// Rust rescans when a folder changes on disk; the player works off paths, so swapping is enough.
listen<Scanned>("library_changed", (e) => take(e.payload));

// a disk plugged back in has no watcher: look again when the user comes back to the window
let retrying = false;
window.addEventListener("focus", () => {
  if (!library.missing.length || retrying) return;
  retrying = true;
  void load().finally(() => (retrying = false));
});

function setFolders(folders: string[]) {
  library.folders = folders;
  localStorage.setItem("folders", JSON.stringify(folders));
  // a removed folder's songs leave at once, not when the scan of the rest is done
  localTracks = localTracks.filter((t) => folders.some((f) => inFolder(t.path, f)));
  syncTracks();
  void load();
}

// "Add folder…"
export async function pick() {
  const dir = await open({ directory: true });
  if (!dir) return;
  try {
    await invoke("check_folder", { path: dir, folders: library.folders });
  } catch (e) {
    await message(String(e), { title: "Folder not added" });
    return;
  }
  setFolders([...library.folders, dir]);
}

export const removeFolder = (folder: string) => setFolders(library.folders.filter((f) => f !== folder));

// a download's tags are the video's own words; the cleaned pair is what a search matches, and what
// the Rust side files an album-less track's fetched art under
export const lookupNames = (t: Track | undefined) => {
  const c = cleanTitle(t?.title ?? "", t?.artist ?? null);
  return { artist: c.artist || null, title: c.title || null };
};
// cover art for a track, from the bounded cache when it is there, so skipping back or reopening an
// album doesn't re-read the file. `size` asks for a small copy; 0 is the whole picture
const askCover = (path: string, size: CoverSize) =>
  invoke<string | null>("cover_art", {
    path,
    ...lookupNames(library.tracks.find((t) => t.path === path)),
    px: size || null,
  });
export const coverOf = (path: string, size: CoverSize = 0) =>
  coverCache.load(coverKey(path, size), () => askCover(path, size));
// the Rust side makes the row size from this one, so one request does for both
export const warmCovers = coverWarmer(
  (paths) => invoke<string[]>("covers_missing", { paths, px: 512 }),
  (path) => askCover(path, 512),
);

// art that only the online look-up has, by path: reactive, so a view already showing the placeholder
// repaints the moment it lands
export const fetchedArt = $state({ byPath: {} as Record<string, string> });
export function setFetchedArt(path: string, url: string) {
  coverCache.set(path, url);
  fetchedArt.byPath[path] = url;
}

if (library.folders.length) load();

// album artist groups compilations; untagged fields get an explicit "Unknown"

export const artistOf = (t: Track) => t.album_artist ?? t.artist ?? "Unknown Artist";
// "Rock" from Apple Music and "rock" from a file are one genre; no tag = in no genre
export const genreOf = (t: Track) => t.genre?.trim().toLowerCase() || null;
// same album name by different artists must stay separate; no album tag = not in any album (yt downloads)
export const albumKey = (t: Track) => (t.album ? `${artistOf(t)}\0${t.album}` : null);

// [key, track count], sorted by key, returns [key, Track[]]
export const group = (tracks: Track[], key: (t: Track) => string | null) => {
  const m = new Map<string, Track[]>();
  for (const t of tracks) {
    const k = key(t);
    if (k !== null) (m.get(k) ?? m.set(k, []).get(k)!).push(t);
  }
  return [...m].sort((a, b) => a[0].localeCompare(b[0]));
};

export const matches = (tracks: Track[], query: string) => {
  return tracks.filter(t => t.title.toLowerCase().includes(query.toLowerCase()) || t.artist?.toLowerCase().includes(query.toLowerCase()) || t.album?.toLowerCase().includes(query.toLowerCase()));
};

//localecompare for text, numbers for year and time
export const sortBy = (tracks: Track[], key: (t: Track) => string | number | null, dir: "asc" | "desc" = "asc") => {
  const s = dir === "asc" ? 1 : -1;
  return [...tracks].sort((a, b) => {
    const x = key(a), y = key(b);
    if (x === y) return 0;
    // empty values last in both directions
    if (x === null) return 1;
    if (y === null) return -1;
    return s * (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number));
  });
};
