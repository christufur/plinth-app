<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import Pin from "@lucide/svelte/icons/pin";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import { coverOf, fetchedArt, type Track } from "$lib/library.svelte";
  import type { Playlist } from "$lib/playlists.svelte";
  import { isPinned, togglePin } from "$lib/pins.svelte";
  import { theme } from "$lib/theme.svelte";
  import { computeCoverWash } from "$lib/coverWash";
  import { heroTitleSize } from "$lib/wash";
  import Cover from "$lib/Cover.svelte";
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
    empty,
    mixedSources,
  }: {
    playlist: Playlist;
    tracks: Track[];
    durationText: string;
    renaming?: boolean;
    onback?: () => void;
    onplay: () => void;
    onshuffle: () => void;
    onrename?: (name: string) => void;
    oneditrules?: () => void;
    ondelete?: () => void;
    onmenu?: (t: Track, index: number) => void;
    onmove?: (from: number, to: number) => void;
    empty?: string;
    mixedSources?: boolean;
  } = $props();

  let pageEl = $state<HTMLElement | null>(null);
  let wash = $state<string | null>(null);
  let washOf: string | null = null;

  let smart = $derived(!!playlist.rules);
  let coverPath = $derived(tracks[0]?.path ?? null);
  let fetched = $derived(coverPath ? (fetchedArt.byPath[coverPath] ?? null) : null);
  let titleScale = $derived(heroTitleSize(playlist.name));
  let pin = $derived({ kind: "playlist" as const, id: playlist.id });
  let pinned = $derived(isPinned(pin));
  let emptyText = $derived(
    empty ??
      (smart
        ? "No songs match these rules yet."
        : "This playlist is empty. Right-click a song and choose Add to playlist."),
  );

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
    {#if onback}
      <button type="button" class="back" onclick={onback}>
        <ArrowLeft size={14} aria-hidden="true" /> Playlists
      </button>
    {/if}

    <section
      class="hero"
      aria-label={playlist.name}
      oncontextmenu={(e) => {
        // the rename field keeps its own cut and paste menu
        if (e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        collectionMenu(pin, tracks.map((t) => t.path));
      }}
    >
      <div class="hero-art">
        <Cover path={coverPath} eager iconSize={48} />
      </div>
      <div class="hero-info">
        <p class="eyebrow">{smart ? "Smart playlist" : "Playlist"}</p>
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
          <span><span class="num">{tracks.length}</span> {tracks.length === 1 ? "song" : "songs"}</span>
          {#if tracks.length}
            <span aria-hidden="true">·</span>
            <span class="num">{durationText}</span>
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
            class="icon"
            class:on={pinned}
            aria-pressed={pinned}
            aria-label={pinned ? "Unpin playlist" : "Pin playlist to sidebar"}
            data-tip={pinned ? "Unpin" : "Pin to sidebar"}
            onclick={() => togglePin(pin)}
          >
            <Pin size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="icon"
            aria-label="More playlist actions"
            data-tip="More"
            onclick={() => collectionMenu(pin, tracks.map((t) => t.path))}
          >
            <Ellipsis size={18} aria-hidden="true" />
          </button>
          {#if smart && oneditrules}
            <button type="button" class="btn ghost" onclick={oneditrules}>Edit rules</button>
          {:else if !smart && onrename}
            <button type="button" class="btn ghost" onclick={() => (renaming = true)}>Rename</button>
          {/if}
          {#if ondelete}
            <button type="button" class="btn ghost danger" onclick={ondelete}>Delete</button>
          {/if}
        </div>
      </div>
    </section>

    <TrackTable
      {tracks}
      empty={emptyText}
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
    padding: 14px var(--pad) 0;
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
  .hero {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    gap: 28px;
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
  .rename {
    width: 100%;
    max-width: 24rem;
    box-sizing: border-box;
    margin: 6px 0 8px;
    padding: 4px 10px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 24px;
    font-weight: 600;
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
  .ghost.danger {
    color: var(--negative);
  }
  @container (max-width: 680px) {
    .hero {
      grid-template-columns: 168px minmax(0, 1fr);
      gap: 20px;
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
      gap: 14px;
    }
    .hero-art {
      width: 168px;
      height: 168px;
    }
  }
</style>
