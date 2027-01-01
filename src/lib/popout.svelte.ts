import { emit, listen } from "@tauri-apps/api/event";
import { player, next, prev, canPrev, canNext, toggleShuffle, cycleRepeat, setVolume, toggle } from "$lib/player.svelte";
import { library, coverOf, fetchedArt } from "$lib/library.svelte";
import { ensureCover } from "$lib/online.svelte";
import { isFavorite, toggleFavorite } from "$lib/playlists.svelte";
import { nowVisualizer } from "$lib/nowVisualizer.svelte";

// The one cover of the playing song: the player bar, Now Playing and the mini player all read it.
let local = $state<string | null>(null);
export const nowCover = () => local ?? (player.track ? (fetchedArt.byPath[player.track] ?? null) : null);

function send() {
  const current = library.tracks.find((t) => t.path === player.track);
  return emit("popout_state", {
    path: player.track,
    title: current?.title ?? (player.track ? "—" : "Not playing"),
    artist: current?.artist ?? "",
    canPrev: canPrev(),
    canNext: canNext(),
    favorite: isFavorite(player.track),
    shuffle: player.shuffle,
    repeat: player.repeat,
    volume: player.volume,
    visualizer: nowVisualizer.on,
  });
}

// everything here lives in main; the popout only asks
const commands: Record<string, () => unknown> = {
  // main knows when the list ran out and a bare resume would play nothing
  toggle,
  next: () => next(),
  prev,
  shuffle: toggleShuffle,
  repeat: cycleRepeat,
  favorite: () => player.track && toggleFavorite(player.track),
};

// main-window side of the popout remote control; call once from a component
export function syncPopout() {
  $effect(() => {
    const path = player.track;
    // the old cover stays until the new one is known, so no placeholder flashes between songs
    if (!path) return void (local = null);
    coverOf(path).then((c) => {
      if (player.track !== path) return;
      local = c;
      // only a song with no local art asks online, and only once that read has answered
      const t = library.tracks.find((x) => x.path === path);
      if (!c && t) ensureCover(t);
    });
  });
  $effect(() => {
    send();
  });
  // apart from popout_state, so a volume drag does not resend the whole picture
  $effect(() => {
    emit("popout_cover", nowCover());
  });
  $effect(() => {
    const unlisten = [
      listen("popout_ready", () => {
        send();
        emit("popout_cover", nowCover());
        // a new window missed the last one, so its play button would be wrong
        emit("state_changed", player.state);
      }),
      listen<string>("popout_cmd", (e) => commands[e.payload]?.()),
      listen<number>("popout_volume", (e) => setVolume(e.payload)),
    ];
    // listen is async: the cleanup can run before it resolves
    return () => unlisten.forEach((u) => u.then((off) => off()));
  });
}
