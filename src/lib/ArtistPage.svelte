<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import Pin from "@lucide/svelte/icons/pin";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import type { Track } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import { isPinned, togglePin } from "$lib/pins.svelte";
  import { heroTitleSize } from "$lib/wash";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import { collectionMenu } from "$lib/menu";

  // also the page of a genre: `id` is then its key, and `artist` the name to show
  let {
    kind = "artist",
    artist,
    id = artist,
    albums,
    tracks,
    durationText,
    onback,
    onopenalbum,
    onplayalbum,
    onplay,
    onshuffle,
    onmenu,
    mixedSources,
  }: {
    kind?: "artist" | "genre";
    artist: string;
    id?: string;
    albums: AlbumItem<Track>[];
    tracks: Track[];
    durationText: string;
    onback: () => void;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
    mixedSources?: boolean;
  } = $props();

  let titleScale = $derived(heroTitleSize(artist));
  let pin = $derived({ kind, id });
  let pinned = $derived(isPinned(pin));
</script>

<button type="button" class="back" onclick={onback}>
  <ArrowLeft size={14} aria-hidden="true" /> {kind === "genre" ? "Genres" : "Artists"}
</button>

<section
  class="head"
  aria-label={artist}
  oncontextmenu={(e) => {
    e.preventDefault();
    collectionMenu(pin, tracks.map((t) => t.path));
  }}
>
  <p class="eyebrow">{kind === "genre" ? "Genre" : "Artist"}</p>
  <h1 class="hero-title" data-scale={titleScale}>{artist}</h1>
  <p class="hero-meta">
    <span><span class="num">{albums.length}</span> {albums.length === 1 ? "album" : "albums"}</span>
    <span aria-hidden="true">·</span>
    <span><span class="num">{tracks.length}</span> {tracks.length === 1 ? "song" : "songs"}</span>
    <span aria-hidden="true">·</span>
    <span class="num">{durationText}</span>
  </p>
  <div class="actions">
    <button type="button" class="btn primary play-btn" onclick={onplay} disabled={!tracks.length}>
      <Play size={15} fill="currentColor" aria-hidden="true" /> Play
    </button>
    <button type="button" class="btn ghost" onclick={onshuffle} disabled={!tracks.length}>
      <Shuffle size={15} aria-hidden="true" /> Shuffle
    </button>
    <button
      type="button"
      class="icon"
      class:on={pinned}
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin ${kind}` : `Pin ${kind} to sidebar`}
      data-tip={pinned ? "Unpin" : "Pin to sidebar"}
      onclick={() => togglePin(pin)}
    >
      <Pin size={17} aria-hidden="true" />
    </button>
    <button
      type="button"
      class="icon"
      aria-label="More {kind} actions"
      data-tip="More"
      onclick={() => collectionMenu(pin, tracks.map((t) => t.path))}
    >
      <Ellipsis size={18} aria-hidden="true" />
    </button>
  </div>
</section>

{#if albums.length}
  <section class="section">
    <h2 class="section-title">Albums</h2>
    <AlbumGrid {albums} showArtist={kind === "genre"} {mixedSources} onopen={onopenalbum} onplay={onplayalbum} />
  </section>
{/if}

<section class="section">
  {#if albums.length}
    <h2 class="section-title">Songs</h2>
  {/if}
  <TrackTable {tracks} {onmenu} {mixedSources} listKey="{kind}s:{id}" />
</section>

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
    border-radius: var(--radius-small);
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
    padding-bottom: 22px;
    border-bottom: 1px solid var(--rule);
    margin-bottom: 24px;
    min-width: 0;
  }
  .eyebrow {
    margin: 0;
    font-size: 13px;
    font-weight: 500;
    color: var(--muted);
  }
  .hero-title {
    margin: 6px 0 8px;
    font-size: clamp(26px, 3.8vw, 40px);
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.025em);
    line-height: 1.1;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .hero-title[data-scale="long"] {
    font-size: clamp(22px, 3vw, 32px);
    line-height: 1.14;
  }
  .hero-title[data-scale="very-long"] {
    font-size: clamp(19px, 2.2vw, 24px);
    line-height: 1.2;
  }
  .hero-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    margin: 0;
    font-size: 13.5px;
    color: var(--muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin-top: 18px;
  }
  .play-btn,
  .ghost {
    height: 38px;
    padding: 0 20px;
  }
  .ghost {
    border-color: transparent;
    background: color-mix(in srgb, var(--text) 12%, transparent);
    color: var(--text);
    font-weight: 500;
  }
  .ghost:hover:not(:disabled) {
    background: color-mix(in srgb, var(--text) 18%, transparent);
  }
  .section {
    margin-bottom: 28px;
    min-width: 0;
  }
  .section:last-child {
    margin-bottom: 0;
  }
  .section-title {
    margin: 0 0 14px;
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 18px;
    font-weight: 650;
    letter-spacing: -0.01em;
    color: var(--text);
  }
</style>
