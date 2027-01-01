<script lang="ts">
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import Pin from "@lucide/svelte/icons/pin";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import { coverOf, fetchedArt, type Track } from "$lib/library.svelte";
  import { FAVORITES, type Playlist } from "$lib/playlists.svelte";
  import { isPinned, togglePin } from "$lib/pins.svelte";
  import { theme } from "$lib/theme.svelte";
  import { computeCoverWash } from "$lib/coverWash";
  import { heroTitleSize } from "$lib/wash";
  import { mosaicPaths } from "$lib/mosaic";
  import MosaicCover from "$lib/MosaicCover.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import { collectionMenu } from "$lib/menu";

  let {
    playlist,
    tracks,
    durationText,
    kicker,
    renaming = $bindable(false),
    onplay,
    onshuffle,
    onrename,
    oneditrules,
    ondelete,
    onmenu,
    onmove,
    emptyTitle,
    emptyHint,
    emptyAction,
    mixedSources,
  }: {
    playlist: Playlist;
    tracks: Track[];
    durationText: string;
    kicker?: string;
    renaming?: boolean;
    onplay: () => void;
    onshuffle: () => void;
    onrename?: (name: string) => void;
    oneditrules?: () => void;
    ondelete?: () => void;
    onmenu?: (t: Track, index: number) => void;
    onmove?: (from: number, to: number) => void;
    emptyTitle?: string;
    emptyHint?: string;
    emptyAction?: { label: string; onclick: () => void };
    mixedSources?: boolean;
  } = $props();

  let pageEl = $state<HTMLElement | null>(null);
  let wash = $state<string | null>(null);
  let washOf: string | null = null;

  let smart = $derived(!!playlist.rules);
  let isFav = $derived(playlist.id === FAVORITES);
  let eyebrow = $derived(kicker ?? (isFav ? "Library" : smart ? "Smart playlist" : "Playlist"));
  let mosaic = $derived(mosaicPaths(tracks));
  let coverPath = $derived(mosaic[0] ?? null);
  let fetched = $derived(coverPath ? (fetchedArt.byPath[coverPath] ?? null) : null);
  let titleScale = $derived(heroTitleSize(playlist.name));
  let pin = $derived({ kind: "playlist" as const, id: playlist.id });
  let pinned = $derived(isPinned(pin));

  let resolvedEmptyTitle = $derived(
    emptyTitle ?? (isFav ? "No favorites yet" : smart ? "No matching songs" : "This playlist is empty"),
  );
  let resolvedEmptyHint = $derived(
    emptyHint ??
      (isFav
        ? "Click the heart on any song to keep it here."
        : smart
          ? "Adjust the rules to include more of your library."
          : "Right-click any song and choose Add to playlist."),
  );
  let resolvedEmptyAction = $derived(
    emptyAction ?? (smart && oneditrules ? { label: "Edit rules", onclick: oneditrules } : undefined),
  );

  function openMoreMenu() {
    collectionMenu(
      pin,
      tracks.map((t) => t.path),
      undefined,
      {
        oneditrules: smart ? oneditrules : undefined,
        onrename: !smart && onrename ? () => (renaming = true) : undefined,
        ondelete,
      },
    );
  }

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

  function commitRename(input: HTMLInputElement) {
    // Esc already cancelled; this is the blur from removing the input
    if (!renaming) return;
    renaming = false;
    const name = input.value.trim();
    if (name && name !== playlist.name) onrename?.(name);
  }
</script>

<div class="page" bind:this={pageEl}>
  {#if wash}
    <div class="wash" aria-hidden="true" style:--wash={wash}></div>
  {/if}

  <div class="body">
    <section
      class="hero"
      aria-label={playlist.name}
      oncontextmenu={(e) => {
        // the rename field keeps its own cut and paste menu
        if (e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        openMoreMenu();
      }}
    >
      <div class="hero-art">
        <MosaicCover paths={mosaic} eager iconSize={48} />
      </div>
      <div class="hero-info">
        <p class="eyebrow">{eyebrow}</p>
        {#if renaming && onrename}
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
          <h1 class="hero-title" data-scale={titleScale}>{playlist.name}</h1>
        {/if}
        <p class="hero-meta">
          <span><span class="stat">{tracks.length}</span> {tracks.length === 1 ? "song" : "songs"}</span>
          {#if tracks.length}
            <span aria-hidden="true">·</span>
            <span class="stat">{durationText}</span>
          {/if}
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
            aria-label={pinned ? "Unpin playlist" : "Pin playlist to sidebar"}
            data-tip={pinned ? "Unpin" : "Pin to sidebar"}
            onclick={() => togglePin(pin)}
          >
            <Pin size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="icon action-icon"
            aria-label="More playlist actions"
            data-tip="More"
            onclick={openMoreMenu}
          >
            <Ellipsis size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>

    <TrackTable
      {tracks}
      emptyTitle={resolvedEmptyTitle}
      emptyHint={resolvedEmptyHint}
      emptyAction={resolvedEmptyAction}
      {onmenu}
      {onmove}
      {mixedSources}
      listKey="playlist:{playlist.id}"
    />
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
  .rename {
    width: 100%;
    max-width: 24rem;
    box-sizing: border-box;
    margin: 8px 0;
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
