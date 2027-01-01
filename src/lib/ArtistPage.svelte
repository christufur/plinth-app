<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import type { Track } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import { collectionMenu } from "$lib/menu";

  let {
    artist,
    albums,
    tracks,
    durationText,
    onback,
    onopenalbum,
    onplayalbum,
    onplay,
    onshuffle,
    onmenu,
  }: {
    artist: string;
    albums: AlbumItem<Track>[];
    tracks: Track[];
    durationText: string;
    onback: () => void;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
  } = $props();
</script>

<button type="button" class="back" onclick={onback}>
  <ArrowLeft size={14} aria-hidden="true" /> Artists
</button>

<section
  class="head"
  aria-label={artist}
  oncontextmenu={(e) => {
    e.preventDefault();
    collectionMenu({ kind: "artist", id: artist }, tracks.map((t) => t.path));
  }}
>
  <div class="eyebrow">Artist</div>
  <h1 class="hero-title">{artist}</h1>
  <p class="hero-meta">
    <span><span class="num">{albums.length}</span> {albums.length === 1 ? "album" : "albums"}</span>
    <span aria-hidden="true">·</span>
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
  </div>
</section>

{#if albums.length}
  <section class="section">
    <h2 class="section-title">Albums</h2>
    <AlbumGrid {albums} showArtist={false} onopen={onopenalbum} onplay={onplayalbum} />
  </section>
{/if}

<section class="section">
  {#if albums.length}
    <h2 class="section-title">Tracks</h2>
  {/if}
  <TrackTable {tracks} {onmenu} listKey="artists:{artist}" />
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
    margin-bottom: 18px;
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
  .section {
    margin-bottom: 24px;
  }
  .section:last-child {
    margin-bottom: 0;
  }
  .section-title {
    margin: 0 0 12px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--text);
  }
</style>
