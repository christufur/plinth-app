<script lang="ts">
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import FileMusic from "@lucide/svelte/icons/file-music";
  import Pin from "@lucide/svelte/icons/pin";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import { coverOf, fetchedArt, library, type Track } from "$lib/library.svelte";
  import { isPinned, togglePin } from "$lib/pins.svelte";
  import { theme } from "$lib/theme.svelte";
  import { computeCoverWash } from "$lib/coverWash";
  import { heroTitleSize } from "$lib/wash";
  import { hasBothSources, hasLocalTrack } from "$lib/sourceMark";
  import Cover from "$lib/Cover.svelte";
  import { collectionMenu } from "$lib/menu";
  import TrackTable from "$lib/TrackTable.svelte";

  let {
    albumKey,
    artist,
    title,
    tracks,
    durationText,
    onartist,
    onplay,
    onshuffle,
    onmenu,
    mixedSources,
  }: {
    albumKey: string;
    artist: string;
    title: string;
    tracks: Track[];
    durationText: string;
    onartist: (artist: string) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
    mixedSources?: boolean;
  } = $props();

  let pageEl = $state<HTMLElement | null>(null);
  let wash = $state<string | null>(null);
  let washOf: string | null = null;

  let year = $derived(tracks.find((t) => t.year)?.year ?? null);
  let coverPath = $derived(tracks[0]?.path ?? null);
  let fetched = $derived(coverPath ? (fetchedArt.byPath[coverPath] ?? null) : null);
  let titleScale = $derived(heroTitleSize(title));
  let pin = $derived({ kind: "album" as const, id: albumKey });
  let pinned = $derived(isPinned(pin));
  let showFileMark = $derived(mixedSources ?? hasBothSources(library.tracks));
  let localAlbum = $derived(showFileMark && hasLocalTrack(tracks));

  $effect(() => {
    const path = coverPath;
    const onlineSrc = fetched;
    const el = pageEl;
    const light = theme.resolved === "light";
    // re-sample when the active theme swaps palette tokens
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
      aria-label={title}
      oncontextmenu={(e) => {
        e.preventDefault();
        collectionMenu(pin, tracks.map((t) => t.path));
      }}
    >
      <div class="hero-art">
        <Cover path={coverPath} eager iconSize={48} />
      </div>
      <div class="hero-info">
        <p class="eyebrow">Album</p>
        <h1 class="hero-title" data-scale={titleScale}>{title}</h1>
        <p class="hero-meta">
          <span class="artist-wrap">
            {#if localAlbum}
              <span class="file-mark" title="From your files">
                <FileMusic size={13} aria-hidden="true" />
              </span>
            {/if}
            <button type="button" class="artist-link" onclick={() => onartist(artist)}>{artist}</button>
          </span>
          {#if year}
            <span aria-hidden="true">·</span>
            <span class="stat">{year}</span>
          {/if}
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
            aria-label={pinned ? "Unpin album" : "Pin album to sidebar"}
            data-tip={pinned ? "Unpin" : "Pin to sidebar"}
            onclick={() => togglePin(pin)}
          >
            <Pin size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="icon action-icon"
            aria-label="More album actions"
            data-tip="More"
            onclick={() => collectionMenu(pin, tracks.map((t) => t.path))}
          >
            <Ellipsis size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>

    <TrackTable {tracks} {onmenu} {mixedSources} albumView listKey="albums:{albumKey}" />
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
  .artist-wrap {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .file-mark {
    display: inline-flex;
    align-items: center;
    flex: none;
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
