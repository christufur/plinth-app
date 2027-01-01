<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import type { Track } from "$lib/library.svelte";
  import type { Playlist } from "$lib/playlists.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import { collectionMenu } from "$lib/menu";

  let {
    playlist,
    tracks,
    durationText,
    renaming = $bindable(false),
    onback,
    onplay,
    onshuffle,
    onrename,
    oneditrules,
    ondelete,
    onmenu,
    onmove,
  }: {
    playlist: Playlist;
    tracks: Track[];
    durationText: string;
    renaming?: boolean;
    onback: () => void;
    onplay: () => void;
    onshuffle: () => void;
    onrename: (name: string) => void;
    oneditrules: () => void;
    ondelete: () => void;
    onmenu: (t: Track, index: number) => void;
    onmove?: (from: number, to: number) => void;
  } = $props();

  let smart = $derived(!!playlist.rules);

  function commitRename(input: HTMLInputElement) {
    // Esc already cancelled; this is the blur from removing the input
    if (!renaming) return;
    renaming = false;
    const name = input.value.trim();
    if (name && name !== playlist.name) onrename(name);
  }
</script>

<button type="button" class="back" onclick={onback}>
  <ArrowLeft size={14} aria-hidden="true" /> Playlists
</button>

<section
  class="head"
  aria-label={playlist.name}
  oncontextmenu={(e) => {
    // the rename field keeps its own cut and paste menu
    if (e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    collectionMenu({ kind: "playlist", id: playlist.id }, tracks.map((t) => t.path));
  }}
>
  <div class="eyebrow">{smart ? "Smart playlist" : "Playlist"}</div>
  {#if renaming}
    <input
      class="rename"
      aria-label="Playlist name"
      value={playlist.name}
      {@attach (el: HTMLInputElement) => {
        el.focus();
        el.select();
      }}
      onkeydown={(e) => {
        if (e.key === "Enter") commitRename(e.currentTarget);
        if (e.key === "Escape") renaming = false;
      }}
      onblur={(e) => commitRename(e.currentTarget)}
    />
  {:else}
    <h1 class="hero-title">{playlist.name}</h1>
  {/if}
  <p class="hero-meta">
    <span><span class="num">{tracks.length}</span> {tracks.length === 1 ? "track" : "tracks"}</span>
    <span aria-hidden="true">·</span>
    <span class="num">{durationText}</span>
  </p>
  <div class="actions">
    <button type="button" class="btn primary" onclick={onplay} disabled={!tracks.length}>
      <Play size={14} fill="currentColor" aria-hidden="true" /> Play
    </button>
    <button type="button" class="btn" onclick={onshuffle} disabled={!tracks.length}>
      <Shuffle size={14} aria-hidden="true" /> Shuffle
    </button>
    {#if smart}
      <button type="button" class="btn" onclick={oneditrules}>Edit rules</button>
    {:else}
      <button type="button" class="btn" onclick={() => (renaming = true)}>Rename</button>
    {/if}
    <button type="button" class="btn danger" onclick={ondelete}>Delete</button>
  </div>
</section>

<TrackTable
  {tracks}
  empty={smart ? "No tracks match these rules yet." : "This playlist is empty. Right-click a track and choose Add to playlist."}
  {onmenu}
  {onmove}
  listKey="playlist:{playlist.id}"
/>

<style>
  .back {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 14px;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
    cursor: pointer;
  }
  .back:hover {
    color: var(--text);
  }
  .back:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .head {
    display: flex;
    flex-direction: column;
    padding-bottom: 18px;
    border-bottom: 1px solid var(--rule);
    margin-bottom: 16px;
    min-width: 0;
  }
  .eyebrow {
    font-family: var(--font-num);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
    margin-bottom: 6px;
  }
  .hero-title {
    font-size: clamp(22px, 3vw, 30px);
    font-weight: 700;
    letter-spacing: -0.025em;
    line-height: 1.15;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .rename {
    width: 100%;
    max-width: 24rem;
    box-sizing: border-box;
    padding: 4px 10px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    font-size: 24px;
    font-weight: 600;
  }
  .hero-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    margin: 8px 0 0;
    font-size: 14px;
    color: var(--muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
</style>
