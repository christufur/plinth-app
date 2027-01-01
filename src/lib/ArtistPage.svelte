<script lang="ts">
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import Pin from "@lucide/svelte/icons/pin";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import { coverOf, fetchedArt, type Track } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import { isPinned, togglePin } from "$lib/pins.svelte";
  import { theme } from "$lib/theme.svelte";
  import { computeCoverWash } from "$lib/coverWash";
  import { heroTitleSize } from "$lib/wash";
  import { artistCoverPath, mosaicPaths } from "$lib/mosaic";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import Cover from "$lib/Cover.svelte";
  import MosaicCover from "$lib/MosaicCover.svelte";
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
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
    mixedSources?: boolean;
  } = $props();

  let pageEl = $state<HTMLElement | null>(null);
  let wash = $state<string | null>(null);
  let washOf: string | null = null;

  let artistCover = $derived(kind === "artist" ? artistCoverPath(tracks) : null);
  let genreMosaic = $derived(kind === "genre" ? mosaicPaths(tracks) : []);
  let coverPath = $derived(kind === "artist" ? artistCover : (genreMosaic[0] ?? null));
  let fetched = $derived(coverPath ? (fetchedArt.byPath[coverPath] ?? null) : null);
  let titleScale = $derived(heroTitleSize(artist));
  let pin = $derived({ kind, id });
  let pinned = $derived(isPinned(pin));

  $effect(() => {
    const path = coverPath;
    const onlineSrc = fetched;
    const el = pageEl;
    const light = theme.resolved === "light";
    void theme.id;
    void theme.preview;

    if (!path || !el) {
      wash = null;
      return;
    }
    // no colour of the page before while this one is read
    if (path !== washOf) wash = null;
    washOf = path;

    let active = true;
    (async () => {
      const src = onlineSrc ?? (await coverOf(path));
      if (!active || !src) {
        if (active) wash = null;
        return;
      }
      const next = await computeCoverWash(src, el, light);
      if (active) wash = next;
    })();

    return () => {
      active = false;
    };
  });
</script>

<div class="page" bind:this={pageEl}>
  {#if wash}
    <div class="wash" aria-hidden="true" style:--wash={wash}></div>
  {/if}

  <div class="body">
    <section
      class="hero"
      aria-label={artist}
      oncontextmenu={(e) => {
        e.preventDefault();
        collectionMenu(pin, tracks.map((t) => t.path));
      }}
    >
      <div class="hero-art" class:round={kind === "artist"}>
        {#if kind === "artist"}
          <Cover path={artistCover} eager iconSize={48} />
        {:else}
          <MosaicCover paths={genreMosaic} eager iconSize={48} />
        {/if}
      </div>
      <div class="hero-info">
        <p class="eyebrow">{kind === "genre" ? "Genre" : "Artist"}</p>
        <h1 class="hero-title" data-scale={titleScale}>{artist}</h1>
        <p class="hero-meta">
          <span><span class="stat">{albums.length}</span> {albums.length === 1 ? "album" : "albums"}</span>
          <span aria-hidden="true">·</span>
          <span><span class="stat">{tracks.length}</span> {tracks.length === 1 ? "song" : "songs"}</span>
          <span aria-hidden="true">·</span>
          <span class="stat">{durationText}</span>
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
            class="icon action-icon"
            class:on={pinned}
            aria-pressed={pinned}
            aria-label={pinned ? `Unpin ${kind}` : `Pin ${kind} to sidebar`}
            data-tip={pinned ? "Unpin" : "Pin to sidebar"}
            onclick={() => togglePin(pin)}
          >
            <Pin size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="icon action-icon"
            aria-label="More {kind} actions"
            data-tip="More"
            onclick={() => collectionMenu(pin, tracks.map((t) => t.path))}
          >
            <Ellipsis size={17} aria-hidden="true" />
          </button>
        </div>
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
  </div>
</div>

<style>
  .page {
    position: relative;
    container-type: inline-size;
    margin: -14px calc(-1 * var(--pad)) 0;
    padding: 24px var(--pad) 0;
    min-width: 0;
    overflow-x: clip;
  }
  .wash {
    position: absolute;
    inset: 0 0 auto;
    height: 360px;
    background: linear-gradient(
      to bottom,
      var(--wash) 0%,
      color-mix(in srgb, var(--wash) 48%, transparent) 55%,
      transparent 100%
    );
    pointer-events: none;
    z-index: 0;
  }
  .body {
    position: relative;
    z-index: 1;
    min-width: 0;
  }
  .hero {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    gap: 24px;
    align-items: end;
    margin-bottom: 24px;
    min-width: 0;
  }
  .hero-art {
    width: 232px;
    height: 232px;
    --cover-radius: min(12px, calc(var(--radius-row) * 1.5));
  }
  .hero-art.round {
    --cover-radius: 50%;
  }
  .hero-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .eyebrow {
    margin: 0;
    font-size: 13px;
    font-weight: 500;
    color: var(--muted);
  }
  .hero-title {
    margin: 8px 0;
    font-size: clamp(26px, 3.8vw, 40px);
    font-weight: 700;
    letter-spacing: -0.025em;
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
    font-size: 13px;
    color: var(--muted);
  }
  .stat {
    font-family: var(--font);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
  .play-btn,
  .ghost {
    height: 36px;
    padding: 0 16px;
    transition: opacity 150ms ease-out, transform 150ms ease-out;
  }
  .play-btn:active:not(:disabled),
  .ghost:active:not(:disabled),
  .action-icon:active:not(:disabled) {
    transform: scale(0.97);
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
  .action-icon {
    width: 32px;
    height: 32px;
    transition: opacity 150ms ease-out, transform 150ms ease-out;
  }
  .section {
    margin-bottom: 24px;
    min-width: 0;
  }
  .section:last-child {
    margin-bottom: 0;
  }
  .section-title {
    margin: 0 0 16px;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--text);
  }
  @media (prefers-reduced-motion: reduce) {
    .play-btn,
    .ghost,
    .action-icon {
      transition: none;
    }
    .play-btn:active:not(:disabled),
    .ghost:active:not(:disabled),
    .action-icon:active:not(:disabled) {
      transform: none;
    }
  }
  @container (max-width: 680px) {
    .hero {
      grid-template-columns: 168px minmax(0, 1fr);
      gap: 16px;
      align-items: start;
    }
    .hero-art {
      width: 168px;
      height: 168px;
    }
  }
  @container (max-width: 480px) {
    .hero {
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
    }
    .hero-art {
      width: 168px;
      height: 168px;
    }
  }
</style>
