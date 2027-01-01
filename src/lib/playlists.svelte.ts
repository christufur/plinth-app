import { invoke } from "@tauri-apps/api/core";
import type { SmartRules } from "./smart";
import { mergeImportedPlaylists, type PlaylistImportItem } from "./import";
import {
  apple,
  isApplePath,
  isApplePlaylistId,
  setAppleFavoriteLocal,
} from "$lib/apple.svelte";
import {
  buildAllPlaylists,
  isMergedFavorite,
  mergeFavoriteTracks,
  stripReadOnlyPlaylists,
  updateFavoriteList,
} from "$lib/apple";
import { hide, say } from "$lib/notices.svelte";
import { songs, takeBack } from "$lib/queue";

export type Playlist = {
  id: string;
  name: string;
  tracks: string[];
  // set = smart: its tracks come from the rules, not from `tracks`
  rules?: SmartRules;
  // set = read-only Apple Music playlist (never saved to playlists.json)
  readonly?: boolean;
};

// error lives inside the object: a module can't export a $state it reassigns
export const playlists = $state({
  playlists: [] as Playlist[],
  error: null as string | null,
});

// never save before a successful load, or it'd overwrite the file
let loaded = false;

async function load() {
  try {
    playlists.playlists = stripReadOnlyPlaylists(await invoke<Playlist[]>("load_playlists"));
    loaded = true;
  } catch (e) {
    // damaged file: show it, keep saving disabled
    playlists.error = String(e);
  }
}
load();

function save() {
  const own = stripReadOnlyPlaylists(playlists.playlists);
  invoke("save_playlists", { playlists: own }).catch((e) => (playlists.error = String(e)));
}

// replace one playlist with a changed copy, then save
function edit(id: string, change: (p: Playlist) => Playlist) {
  if (!loaded || isApplePlaylistId(id)) return;
  playlists.playlists = playlists.playlists.map((p) => (p.id === id ? change(p) : p));
  save();
}

// returns the new id so "New playlist…" can add tracks and open it
export function add(name = `New playlist ${playlists.playlists.length + 1}`): string | null {
  if (!loaded) return null;
  const id = crypto.randomUUID();
  playlists.playlists.push({ id, name, tracks: [] });
  save();
  return id;
}

// fixed id, so the heart always finds the same playlist
export const FAVORITES = "favorites";

const plinthFavoriteTracks = () =>
  playlists.playlists.find((p) => p.id === FAVORITES)?.tracks ?? [];

export const isFavorite = (path: string | null) =>
  isMergedFavorite(path, plinthFavoriteTracks(), apple.favorites);

function setPlinthFavorite(path: string, on: boolean, removeIfEmpty = false) {
  const existing = playlists.playlists.find((p) => p.id === FAVORITES);
  if (!existing) {
    if (!on) return;
    playlists.playlists.push({ id: FAVORITES, name: "Favorites", tracks: [path] });
    save();
    return;
  }
  const nextTracks = updateFavoriteList(existing.tracks, path, on);
  if (removeIfEmpty && nextTracks.length === 0) {
    playlists.playlists = playlists.playlists.filter((p) => p.id !== FAVORITES);
    save();
    return;
  }
  edit(FAVORITES, (p) => ({ ...p, tracks: nextTracks }));
}

// the heart in the player bar; makes the Favorites playlist the first time (or again if deleted).
// For an Apple Music song, updates both Plinth and Music optimistically and rolls back on refusal.
export function toggleFavorite(path: string) {
  if (!loaded) return;
  const nextOn = !isFavorite(path);
  if (!isApplePath(path)) {
    setPlinthFavorite(path, nextOn);
    return;
  }

  const favPlaylist = playlists.playlists.find((p) => p.id === FAVORITES);
  const hadFavPlaylist = !!favPlaylist;
  const wasInPlinth = !!favPlaylist?.tracks.includes(path);
  const wasInApple = apple.favorites.includes(path);

  playlists.error = null;
  setPlinthFavorite(path, nextOn);
  setAppleFavoriteLocal(path, nextOn);

  void invoke("apple_set_favorite", { path, on: nextOn }).catch((e) => {
    setAppleFavoriteLocal(path, wasInApple);
    setPlinthFavorite(path, wasInPlinth, !hadFavPlaylist);
    playlists.error = `Couldn’t ${nextOn ? "add" : "remove"} Apple Music favorite: ${String(e)}`;
  });
}

// many hearts at once. Files are one save; Music takes Apple songs one at a time
export function setFavorites(paths: string[], on: boolean) {
  if (!loaded) return;
  const had = favorites();
  const change = new Set(paths.filter((p) => had.has(p) !== on));
  const files = [...change].filter((p) => !isApplePath(p));
  if (files.length) {
    const own = plinthFavoriteTracks();
    const tracks = on ? [...own, ...files] : own.filter((p) => !change.has(p));
    if (playlists.playlists.some((p) => p.id === FAVORITES)) edit(FAVORITES, (p) => ({ ...p, tracks }));
    else {
      playlists.playlists.push({ id: FAVORITES, name: "Favorites", tracks });
      save();
    }
  }
  for (const p of change) if (isApplePath(p)) toggleFavorite(p);
  return [...change];
}

// a drop on Favorites: undo takes the hearts off only those that did not have one
export function dropFavorites(paths: string[]) {
  const on = setFavorites(paths, true);
  if (on?.length) say(`${songs(on.length)} added to Favorites`, () => setFavorites(on, false), "list");
}

// the tracks the heart has on (Plinth's hearts first, then Apple favourites not in it yet);
// a smart "favorite" rule reads this without copying Apple favourites into playlists.json
export const favorites = () => new Set(mergeFavoriteTracks(plinthFavoriteTracks(), apple.favorites));

// Plinth's own playlists (with Apple favourites merged into the Favorites list view) followed by
// read-only Apple Music playlists (`id: "apple-pl:<persistent id>"`, `readonly: true`)
export function allPlaylists(): Playlist[] {
  return buildAllPlaylists(playlists.playlists, apple.playlists, apple.favorites, FAVORITES);
}

// a smart playlist keeps its rules, not its tracks: its `tracks` stays empty and the view computes them
export function addSmart(name: string, rules: SmartRules): string | null {
  if (!loaded) return null;
  const id = crypto.randomUUID();
  playlists.playlists.push({ id, name, tracks: [], rules });
  save();
  return id;
}

export function setRules(id: string, name: string, rules: SmartRules) {
  if (isApplePlaylistId(id)) return;
  edit(id, (p) => ({ ...p, name, rules }));
}

export function remove(id: string) {
  if (!loaded || isApplePlaylistId(id)) return;
  hide("list");
  playlists.playlists = playlists.playlists.filter((p) => p.id !== id);
  save();
}

export function rename(id: string, name: string) {
  if (isApplePlaylistId(id)) return;
  // undo would delete a new playlist that now has its own name
  hide("list");
  edit(id, (p) => ({ ...p, name }));
}

// moves a whole playlist in the sidebar list
export function move(id: string, to: number) {
  if (!loaded || isApplePlaylistId(id)) return;
  const playlist = playlists.playlists.find((p) => p.id === id);
  if (!playlist) return;
  playlists.playlists = playlists.playlists.filter((p) => p.id !== id);
  playlists.playlists.splice(to, 0, playlist);
  save();
}

export function addTracks(id: string, paths: string[]) {
  if (isApplePlaylistId(id)) return;
  edit(id, (p) => ({ ...p, tracks: [...p.tracks, ...paths] }));
}

// "Add to playlist" and drops: says so, with undo. `created`: the playlist was made for these songs
export function addAndSay(id: string, paths: string[], created = false) {
  addTracks(id, paths);
  const p = playlists.playlists.find((x) => x.id === id);
  // read-only, or the playlists never loaded: nothing went in
  if (!p || !paths.length || p.tracks.at(-1) !== paths.at(-1)) return;
  const after = p.tracks;
  say(
    `Added to ${p.name}`,
    () => {
      if (created) return remove(id);
      edit(id, (x) => ({ ...x, tracks: takeBack(x.tracks, after, after.length - paths.length, paths.length) ?? x.tracks }));
    },
    "list",
  );
}

// by row index, not path: the same song can be in a playlist twice
export function removeTracks(id: string, indexes: number[]) {
  if (isApplePlaylistId(id)) return;
  hide("list");
  const gone = new Set(indexes);
  edit(id, (p) => ({ ...p, tracks: p.tracks.filter((_, i) => !gone.has(i)) }));
}

export function moveTrack(id: string, from: number, to: number) {
  if (isApplePlaylistId(id)) return;
  hide("list");
  edit(id, (p) => {
    // Favorites shows Apple Music's hearts below the stored songs; those keep Music's order
    if (from >= p.tracks.length) return p;
    const tracks = [...p.tracks];
    tracks.splice(to, 0, ...tracks.splice(from, 1));
    return { ...p, tracks };
  });
}

// creates or updates all imported playlists in one save; liked songs join Favorites without duplicates
export function importPlaylists(list: PlaylistImportItem[]): string | null {
  if (!loaded || list.length === 0) return null;
  const own = stripReadOnlyPlaylists(playlists.playlists);
  const merged = mergeImportedPlaylists(own, list, FAVORITES, () => crypto.randomUUID());
  if (merged.changed) {
    playlists.playlists = stripReadOnlyPlaylists(merged.playlists);
    save();
  }
  return merged.firstId && !isApplePlaylistId(merged.firstId) ? merged.firstId : null;
}
