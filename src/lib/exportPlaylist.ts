// a playlist as an .m3u8 file; the writing is in src-tauri/src/m3u.rs
import { invoke } from "@tauri-apps/api/core";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { library } from "$lib/library.svelte";
import { playlists } from "$lib/playlists.svelte";
import { isApplePath } from "$lib/apple";

export async function exportPlaylist(name: string, paths: string[]) {
  const byPath = new Map(library.tracks.map((t) => [t.path, t]));
  const songs = paths
    .filter((p) => !isApplePath(p) && !/[\r\n]/.test(p))
    .map((path) => {
      const t = byPath.get(path);
      const who = t?.artist ?? t?.album_artist;
      const title = t?.title ?? path.split(/[\\/]/).pop()!;
      return { path, secs: t?.secs ?? 0, label: who ? `${who} - ${title}` : title };
    });
  const left = paths.length - songs.length;
  const out = `${left} of ${paths.length} songs ${left === 1 ? "has" : "have"} no file (Apple Music)`;
  if (!songs.length) return void (await message(`${out}. There is nothing to export.`, { title: "Export playlist" }));
  if (left && !(await ask(`${out} and will be left out. Export the other ${songs.length}?`, { title: "Export playlist" }))) return;
  try {
    // characters no file system takes in a name
    await invoke("save_m3u", { name: `${name.replace(/[\\/:*?"<>|]/g, "_")}.m3u8`, songs });
  } catch (e) {
    playlists.error = `Couldn’t export “${name}”: ${String(e)}`;
  }
}
