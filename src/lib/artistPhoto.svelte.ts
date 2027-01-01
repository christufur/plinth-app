import { invoke } from "@tauri-apps/api/core";
import { message, open } from "@tauri-apps/plugin-dialog";
import { SvelteMap } from "svelte/reactivity";
import { artistOf, library } from "$lib/library.svelte";
import { online } from "$lib/online.svelte";
import { photoQueue } from "$lib/photoQueue";

export type Credit = { author: string; license: string; licenseUrl: string; page: string };
type Photo = { url: string; credit: Credit | null };

// pictures are data URLs, so only so many stay in memory; the rest come back from the disk cache
const LIMIT = 150;
const RETRY_MS = 60_000;

const photos = new SvelteMap<string, Photo>();
// asked once per name: with look-ups on or off, and not before `after` once a request failed
const asked = new Map<string, { online: boolean; after: number }>();
// the owner's choice beats a look-up still on the way
const chosen = new Set<string>();

// the album with the most songs: it tells artists with one name apart
let albums = $derived.by(() => {
  const counts = new Map<string, Map<string, number>>();
  for (const t of library.tracks) {
    if (!t.album) continue;
    const name = artistOf(t);
    let mine = counts.get(name);
    if (!mine) counts.set(name, (mine = new Map()));
    mine.set(t.album, (mine.get(t.album) ?? 0) + 1);
  }
  return new Map([...counts].map(([name, mine]) => [name, [...mine].reduce((a, b) => (b[1] > a[1] ? b : a))[0]]));
});
export const topAlbum = (name: string) => albums.get(name) ?? "";

function keep(name: string, photo: Photo) {
  photos.set(name, photo);
  if (photos.size > LIMIT) {
    const old = photos.keys().next().value!;
    photos.delete(old);
    asked.delete(old);
  }
}

const ask = photoQueue(
  async (name) => {
    try {
      const found = await invoke<Photo | null>("artist_photo", { name, album: topAlbum(name), online: online.enabled });
      if (found && !chosen.has(name)) keep(name, found);
    } catch {
      // offline or the service is busy: ask again later
      asked.set(name, { online: false, after: Date.now() + RETRY_MS });
    }
  },
  (name) => asked.delete(name),
);

function want(name: string, opened: boolean) {
  const before = asked.get(name);
  if (before && (before.after ? Date.now() < before.after : before.online || !online.enabled)) {
    // still waiting in line: the opened artist moves to the front
    if (opened && !photos.has(name) && !before.after) ask(name, true);
    return;
  }
  asked.set(name, { online: online.enabled, after: 0 });
  ask(name, opened);
}

// A picture of the artist, as a URL; null until one is known. The value may arrive later, so read it reactively.
// `opened` is the artist whose page is on screen: it is looked up first
export function artistPhoto(name: string, opened = false): string | null {
  void online.enabled;
  if (name && name !== "Unknown Artist") queueMicrotask(() => want(name, opened));
  return photos.get(name)?.url ?? null;
}

export const artistCredit = (name: string) => photos.get(name)?.credit ?? null;

export async function useOwnPhoto(name: string) {
  const path = await open({ multiple: false, filters: [{ name: "Picture", extensions: ["jpg", "jpeg", "png", "webp"] }] });
  if (typeof path !== "string") return;
  try {
    const photo = await invoke<Photo>("set_artist_photo", { name, path });
    chosen.add(name);
    keep(name, photo);
  } catch (e) {
    await message(String(e), { title: "Picture not used", kind: "error" });
  }
}

export async function removePhoto(name: string) {
  chosen.add(name);
  await invoke("remove_artist_photo", { name });
  photos.delete(name);
  asked.set(name, { online: true, after: 0 });
}
