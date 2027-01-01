<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import type { Track } from "$lib/library.svelte";
  import Cover from "$lib/Cover.svelte";
  import { collectionMenu } from "$lib/menu";
  import TrackTable from "$lib/TrackTable.svelte";

  let {
    albumKey,
    artist,
    title,
    tracks,
    durationText,
    onback,
    onartist,
    onplay,
    onshuffle,
    onmenu,
  }: {
    albumKey: string;
    artist: string;
    title: string;
    tracks: Track[];
    durationText: string;
    onback: () => void;
    onartist: (artist: string) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
  } = $props();

  let year = $derived(tracks.find((t) => t.year)?.year ?? null);
</script>

<button type="button" class="back" onclick={onback}>
  <ArrowLeft size={14} aria-hidden="true" /> Albums
</button>

<section
  class="hero"
  aria-label={title}
  oncontextmenu={(e) => {
    e.preventDefault();
    collectionMenu({ kind: "album", id: albumKey }, tracks.map((t) => t.path));
  }}
>
  <div class="hero-art">
    <Cover path={tracks[0]?.path} eager iconSize={44} />
  </div>
  <div class="hero-info">
    <div class="eyebrow">Album</div>
    <h1 class="hero-title">{title}</h1>
    <p class="hero-meta">
      <button type="button" class="artist-link" onclick={() => onartist(artist)}>{artist}</button>
      {#if year}
        <span aria-hidden="true">·</span>
        <span class="num">{year}</span>
      {/if}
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
  </div>
</section>

<TrackTable {tracks} {onmenu} albumView listKey="albums:{albumKey}" />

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
  .hero {
    display: flex;
    align-items: flex-end;
    gap: 24px;
    padding-bottom: 22px;
    border-bottom: 1px solid var(--rule);
    margin-bottom: 14px;
  }
  .hero-art {
    width: 184px;
    flex: none;
  }
  .hero-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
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
  .artist-link {
    all: unset;
    color: var(--text);
    font-weight: 600;
    cursor: pointer;
    border-radius: var(--radius-small);
  }
  .artist-link:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .artist-link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
  @media (max-width: 820px) {
    .hero {
      align-items: flex-start;
      gap: 16px;
    }
    .hero-art {
      width: 124px;
    }
  }
</style>
