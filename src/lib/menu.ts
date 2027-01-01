import { Menu } from "@tauri-apps/api/menu";
import { playlists, allPlaylists, FAVORITES, add, addAndSay, removeTracks, favorites, setFavorites } from "$lib/playlists.svelte";
import { exportPlaylist } from "$lib/exportPlaylist";
import { play, playNext, addToQueue } from "$lib/player.svelte";
import { editTags } from "$lib/tagEdit.svelte";
import { isPinned, togglePin, type Pin } from "$lib/pins.svelte";
import { isApplePath, isApplePlaylistId } from "$lib/apple.svelte";
import { removePhoto, useOwnPhoto } from "$lib/artistPhoto.svelte";

type Opts = {
  // set when the row is inside a plain playlist
  from?: { id: string; indexes: number[] };
  // open the playlist "+ New playlist…" just made
  onnew?: (id: string) => void;
};

export type CollectionMenuExtra = {
  onrename?: () => void;
  oneditrules?: () => void;
  ondelete?: () => void;
};

// smart playlists fill themselves from their rules, Favorites is filled with the heart, and Apple's own are read-only
const addsTracks = (p: { id: string; rules?: unknown }) => !p.rules && p.id !== FAVORITES && !isApplePlaylistId(p.id);

// native menu: keyboard and screen-reader support come with it
export async function trackMenu(path: string | string[], { from, onnew }: Opts = {}) {
  const paths = [path].flat();
  const targets = playlists.playlists.filter(addsTracks);
  const hearts = favorites();
  const fav = paths.every((p) => hearts.has(p));
  const menu = await Menu.new({
    items: [
      ...(paths.length > 1 ? [{ text: `${paths.length} songs`, enabled: false }, { item: "Separator" as const }] : []),
      { text: "Play next", action: () => playNext(paths) },
      { text: "Add to queue", action: () => addToQueue(paths) },
      { item: "Separator" },
      {
        text: fav ? "Remove from Favorites" : "Add to Favorites",
        action: () => setFavorites(paths, !fav),
      },
      {
        text: "Add to playlist",
        items: [
          ...targets.map((p) => ({ text: p.name, action: () => addAndSay(p.id, paths) })),
          ...(targets.length ? [{ item: "Separator" as const }] : []),
          {
            text: "+ New playlist…",
            action: () => {
              const id = add();
              if (!id) return;
              addAndSay(id, paths, true);
              onnew?.(id);
            },
          },
        ],
      },
      ...(from && from.id !== FAVORITES && !isApplePlaylistId(from.id)
        ? [{ text: "Remove from playlist", action: () => removeTracks(from.id, from.indexes) }]
        : []),
      ...(paths.length === 1 && !isApplePath(paths[0])
        ? [{ item: "Separator" as const }, { text: "Edit tags…", action: () => editTags(paths[0]) }]
        : []),
    ],
  });
  await menu.popup();
}

// an album, artist, genre or playlist: `paths` are its songs in play order. `move` is the sidebar's reorder
export async function collectionMenu(
  pin: Pin,
  paths: string[],
  move?: { up?: () => void; down?: () => void },
  extra?: CollectionMenuExtra,
) {
  const none = !paths.length;
  const hasEdit = !!(extra?.oneditrules || extra?.onrename);
  const menu = await Menu.new({
    items: [
      { text: "Play", enabled: !none, action: () => void play(paths[0], paths, 0) },
      { text: "Play next", enabled: !none, action: () => playNext(paths) },
      { text: "Add to queue", enabled: !none, action: () => addToQueue(paths) },
      { item: "Separator" },
      { text: isPinned(pin) ? "Unpin" : "Pin to sidebar", action: () => togglePin(pin) },
      ...(pin.kind === "playlist"
        ? [
            {
              text: "Export as M3U…",
              enabled: !none,
              action: () => {
                const p = allPlaylists().find((x) => x.id === pin.id);
                // the whole playlist, whatever the source switch hides; a smart one has only what shows
                if (p) void exportPlaylist(p.name, p.rules ? paths : p.tracks);
              },
            },
          ]
        : []),
      ...(move
        ? [
            { text: "Move up", enabled: !!move.up, action: () => move.up?.() },
            { text: "Move down", enabled: !!move.down, action: () => move.down?.() },
          ]
        : []),
      ...(pin.kind === "artist"
        ? [
            { item: "Separator" as const },
            { text: "Use own picture…", action: () => void useOwnPhoto(pin.id) },
            { text: "Remove picture", action: () => void removePhoto(pin.id) },
          ]
        : []),
      ...(hasEdit
        ? [
            { item: "Separator" as const },
            ...(extra?.oneditrules ? [{ text: "Edit rules…", action: () => extra.oneditrules?.() }] : []),
            ...(extra?.onrename ? [{ text: "Rename", action: () => extra.onrename?.() }] : []),
          ]
        : []),
      ...(extra?.ondelete
        ? [{ item: "Separator" as const }, { text: "Delete", action: () => extra.ondelete?.() }]
        : []),
    ],
  });
  await menu.popup();
}
