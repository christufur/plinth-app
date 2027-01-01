import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { play } from "$lib/player.svelte";
import { addLocalTrack, library, load, type Track } from "$lib/library.svelte";
import { inSource } from "$lib/source";

// one download at a time, shared by the URL form in the header and the status rows in main
export const dl = $state({
  url: "",
  running: false,
  error: null as string | null,
  // 0..1; null = not started, 1 = converting
  pct: null as number | null,
  // where the last download landed
  saved: null as { name: string; path: string } | null,
});

// Parent folder of a path, for both / and \ separators.
function parentName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : (parts[0] ?? path);
}

void listen<number>("download_progress", (e) => (dl.pct = Math.max(dl.pct ?? 0, e.payload)));

export async function download() {
  const link = dl.url.trim();
  if (!link || dl.running) return;
  dl.running = true;
  dl.error = null;
  dl.pct = null;
  dl.saved = null;
  try {
    // the first folder that is there; none chosen: the app's own downloads folder
    const dir = library.folders.find((f) => !library.missing.includes(f)) ?? null;
    // creating a folder of a removed disk would put the file somewhere unseen
    if (!dir && library.folders.length) throw "No music folder was found. Connect its disk or add another folder.";
    const t = await invoke<Track>("download_audio", { url: link, dir });
    // sorted position + fresh tags; cache keeps it cheap
    if (dir) await load();
    // no folder: keep in localTracks so Apple refreshes never overwrite it
    else addLocalTrack(t);
    dl.saved = { name: parentName(t.path), path: t.path };
    dl.url = "";
    await play(t.path, inSource(library.tracks, "all").map((x) => x.path));
  } catch (e) {
    // the Rust command returns Err(String)
    dl.error = String(e);
  } finally {
    dl.running = false;
  }
}
