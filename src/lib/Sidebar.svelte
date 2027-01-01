<script module lang="ts">
  export type PinItem = { key: string; kind: "album" | "artist" | "playlist"; label: string; cover?: string };
</script>

<script lang="ts">
  import House from "@lucide/svelte/icons/house";
  import MicVocal from "@lucide/svelte/icons/mic-vocal";
  import Disc3 from "@lucide/svelte/icons/disc-3";
  import Music from "@lucide/svelte/icons/music";
  import History from "@lucide/svelte/icons/history";
  import ListMusic from "@lucide/svelte/icons/list-music";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import Plus from "@lucide/svelte/icons/plus";
  import Folder from "@lucide/svelte/icons/folder";
  import Settings from "@lucide/svelte/icons/settings";
  import X from "@lucide/svelte/icons/x";
  import Cover from "$lib/Cover.svelte";
  import { reorder } from "$lib/reorder";
  import { cancelSleep, sleep } from "$lib/sleep.svelte";
  import { fmt } from "$lib/player.svelte";
  import type { NavView } from "$lib/nav.svelte";
  import type { Playlist } from "$lib/playlists.svelte";

  let {
    pins,
    onopenpin,
    onpinmenu,
    onmovepin,
    onplaylistmenu,
    view,
    activePlaylistId,
    nowPlaying,
    counts,
    playlists,
    playlistsError,
    folder,
    onnavigate,
    onopenplaylist,
    onnewplaylist,
    onpickfolder,
  }: {
    pins: PinItem[];
    onopenpin: (i: number) => void;
    onpinmenu: (i: number) => void;
    onmovepin: (from: number, to: number) => void;
    onplaylistmenu: (p: Playlist) => void;
    view: NavView;
    activePlaylistId?: string;
    nowPlaying: boolean;
    counts: { albums: number; artists: number; tracks: number; playlists: number };
    playlists: Playlist[];
    playlistsError: string | null;
    folder: string | null;
    onnavigate: (v: NavView) => void;
    onopenplaylist: (id: string) => void;
    onnewplaylist: () => void;
    onpickfolder: () => void;
  } = $props();

  // a drag ends in a click too: moved more than a few pixels, it was a drag
  let downY = 0;
  const dragged = (e: MouseEvent) => e.detail > 0 && Math.abs(e.clientY - downY) > 6;

  let folderName = $derived(folder?.split(/[\\/]/).filter(Boolean).pop());

  let browse = $derived([
    { id: "home" as const, label: "Home", Icon: House, count: null as number | null, key: "⌘⇧H" },
    { id: "albums" as const, label: "Albums", Icon: Disc3, count: counts.albums, key: "⌘2" },
    { id: "artists" as const, label: "Artists", Icon: MicVocal, count: counts.artists, key: "⌘3" },
    { id: "tracks" as const, label: "Tracks", Icon: Music, count: counts.tracks, key: "⌘1" },
    { id: "recents" as const, label: "Recents", Icon: History, count: null as number | null, key: "" },
    { id: "playlists" as const, label: "Playlists", Icon: ListMusic, count: counts.playlists, key: "⌘4" },
  ]);
</script>

<nav class="sidebar" aria-label="Library">
  <div class="brand">
    <svg class="brand-mark" viewBox="0 0 100 100" aria-hidden="true">
      <rect x="4" y="4" width="92" height="92" rx="20" fill="currentColor" opacity="0.12" />
      <circle cx="50" cy="43" r="24" fill="currentColor" />
      <circle cx="50" cy="43" r="5" fill="var(--ground)" />
      <rect x="18" y="61" width="64" height="19" rx="3" fill="var(--ground)" />
      <rect x="22" y="65" width="56" height="12" rx="2" fill="currentColor" />
    </svg>
    <span class="brand-name">Plinth</span>
  </div>

  <div class="group first"><span>Browse</span></div>
  {#each browse as item (item.id)}
    {@const active = view === item.id && !activePlaylistId && !nowPlaying}
    {@const Icon = item.Icon}
    <button
      type="button"
      class="nav lib"
      class:active
      aria-current={active ? "page" : undefined}
      data-tip={item.key ? `${item.label} (${item.key})` : item.label}
      data-tip-below
      onclick={() => onnavigate(item.id)}
    >
      <Icon size={16} aria-hidden="true" />
      <span class="cell">{item.label}</span>
      {#if item.count !== null}<span class="num count">{item.count}</span>{/if}
    </button>
  {/each}

  {#if pins.length}
    <div class="group"><span>Pinned</span></div>
    <div class="pins">
      {#each pins as p, i (p.key)}
        <div class="pin" data-item={i}>
          <!-- the handle is the whole row: drag it, or Alt+↑/↓ -->
          <button
            type="button"
            class="nav handle"
            use:reorder={{ index: i, count: pins.length, onmove: onmovepin }}
            onclick={(e) => (dragged(e) ? e.preventDefault() : onopenpin(i))}
            onpointerdown={(e) => (downY = e.clientY)}
            oncontextmenu={(e) => {
              e.preventDefault();
              onpinmenu(i);
            }}
          >
            {#if p.kind === "album"}
              <span class="thumb"><Cover path={p.cover} iconSize={12} /></span>
            {:else if p.kind === "artist"}
              <MicVocal size={16} aria-hidden="true" />
            {:else}
              <ListMusic size={16} aria-hidden="true" />
            {/if}
            <span class="cell">{p.label}</span>
          </button>
        </div>
      {/each}
    </div>
  {/if}

  <div class="group">
    <span>Playlists</span>
    <button
      type="button"
      class="icon small"
      onclick={onnewplaylist}
      aria-label="New playlist"
      data-tip="New playlist"
    >
      <Plus size={15} aria-hidden="true" />
    </button>
  </div>

  <div class="playlist-list">
    {#each playlists as p (p.id)}
      {@const active = activePlaylistId === p.id && !nowPlaying}
      <button
        type="button"
        class="nav"
        class:active
        aria-current={active ? "page" : undefined}
        onclick={() => onopenplaylist(p.id)}
        oncontextmenu={(e) => {
          e.preventDefault();
          onplaylistmenu(p);
        }}
      >
        {#if p.rules}
          <ListFilter class="smart" size={14} aria-label="Smart playlist" />
        {/if}
        <span class="cell">{p.name}</span>
      </button>
    {:else}
      <p class="hint">No playlists yet. Click + to make one.</p>
    {/each}
    {#if playlistsError}
      <p class="error" role="alert">{playlistsError}</p>
    {/if}
  </div>

  <div class="foot">
    {#if sleep.on}
      <div class="sleep" role="group" aria-label="Sleep timer">
        <span class="cell">{sleep.endOfSong ? "Stops after this song" : "Stops in"}</span>
        <span class="num">{fmt(sleep.left)}</span>
        <button type="button" class="icon small" onclick={cancelSleep} aria-label="Cancel sleep timer" data-tip="Cancel">
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    {/if}
    <button
      type="button"
      class="nav switcher"
      class:choose={!folder}
      onclick={onpickfolder}
      data-tip={folder ? `Change music folder (${folder})` : "Choose your music folder"}
    >
      <Folder size={16} aria-hidden="true" />
      <span class="cell">{folderName ?? "Choose folder"}</span>
    </button>
    <button
      type="button"
      class="nav lib"
      class:active={view === "settings" && !nowPlaying}
      aria-current={view === "settings" && !nowPlaying ? "page" : undefined}
      data-tip="Settings (⌘,)"
      onclick={() => onnavigate("settings")}
    >
      <Settings size={16} aria-hidden="true" />
      <span class="cell">Settings</span>
    </button>
  </div>
</nav>

<style>
  .sidebar {
    grid-row: 1 / -1;
    grid-column: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 14px 12px 12px;
    overflow-y: auto;
    background: var(--ground);
    border-right: 1px solid var(--rule);
    box-sizing: border-box;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px 10px 14px;
    flex: none;
  }
  .brand-mark {
    width: 24px;
    height: 24px;
    flex: none;
    color: var(--text);
  }
  .brand-name {
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--text);
  }
  .group {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex: none;
    padding: 14px 2px 6px 10px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .group.first {
    padding-top: 2px;
  }
  .playlist-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
    /* pins must not squeeze the playlists away; the whole bar scrolls instead */
    min-height: 72px;
    overflow-y: auto;
    padding-bottom: 8px;
  }
  .nav {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 34px;
    padding: 0 10px;
    border-radius: var(--radius-row);
    color: var(--muted);
    font-size: 13.5px;
    cursor: pointer;
    flex: none;
  }
  .nav :global(svg) {
    flex: none;
  }
  .nav:hover:not(.active) {
    background: var(--surface);
    color: var(--text);
  }
  .nav.active {
    background: var(--raised);
    color: var(--text);
    font-weight: 600;
  }
  .lib.active :global(svg) {
    color: var(--accent);
  }
  .nav:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .count {
    margin-left: auto;
    font-size: 11.5px;
    color: var(--faint);
  }
  .icon.small {
    width: 24px;
    height: 24px;
  }
  .hint {
    margin: 4px 10px;
    font-size: var(--fs-small);
    color: var(--faint);
  }
  .error {
    margin: 8px 10px;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .pins {
    display: flex;
    flex-direction: column;
    flex: none;
    gap: 2px;
  }
  .pin {
    position: relative;
  }
  .nav.handle {
    touch-action: none;
  }
  .thumb {
    flex: none;
    width: 20px;
  }
  .sleep {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 2px 4px 10px;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .sleep .num {
    margin-left: auto;
  }
  .foot {
    flex: none;
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid var(--rule);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  /* a short window: tighter rows keep Settings on screen, and the whole bar scrolls if even that is not enough */
  @media (max-height: 560px) {
    .nav {
      min-height: 28px;
    }
    .playlist-list {
      min-height: 30px;
    }
  }
  /* before a folder is chosen this is the one thing to do, so it carries the accent */
  .switcher.choose {
    background: var(--accent-tint);
    box-shadow: inset 0 0 0 1px var(--accent);
    color: var(--accent);
    font-weight: 600;
  }
  .switcher.choose:hover {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 20%, var(--ground));
  }
</style>
