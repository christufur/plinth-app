<script lang="ts">
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Play from "@lucide/svelte/icons/play";
  import type { Track } from "$lib/library.svelte";
  import { artistOf } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import { buildHomeShelves, type DustyTrack } from "$lib/history";
  import { history } from "$lib/history.svelte";
  import { favorites } from "$lib/playlists.svelte";
  import Cover from "$lib/Cover.svelte";

  let {
    tracks,
    albums,
    byPath,
    onopenalbum,
    onplayalbum,
    onplaytrack,
  }: {
    tracks: Track[];
    albums: AlbumItem<Track>[];
    byPath: Map<string, Track>;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onplaytrack: (track: Track, context: Track[]) => void;
  } = $props();

  let now = $derived(Math.floor(Date.now() / 1000));
  let shelves = $derived(
    buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays: history.plays,
      stats: history.stats,
      favorites: favorites(),
      now,
    }),
  );
  let noPlays = $derived(history.plays.length === 0);

  function scrollShelf(el: HTMLElement, dir: number) {
    el.scrollBy({ left: dir * Math.max(240, el.clientWidth * 0.8), behavior: "smooth" });
  }
  function onShelfWheel(e: WheelEvent) {
    const el = e.currentTarget as HTMLElement;
    if (el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    el.scrollLeft += e.deltaY;
    e.preventDefault();
  }
  function onShelfKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    const btn = e.currentTarget as HTMLElement;
    const rail = btn.closest(".rail") as HTMLElement | null;
    if (!rail) return;
    const items = [...rail.querySelectorAll<HTMLElement>(".tile-open, .song-open")];
    const i = items.indexOf(btn);
    if (i < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowRight" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    items[next]?.focus();
    items[next]?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }
</script>

{#snippet albumShelf(title: string, items: AlbumItem<Track>[])}
  <section class="shelf">
    <div class="shelf-head">
      <h2>{title}</h2>
      <div class="shelf-nav">
        <button type="button" class="icon" aria-label={`Scroll ${title} left`} onclick={(e) => scrollShelf((e.currentTarget.closest(".shelf") as HTMLElement).querySelector(".rail")!, -1)}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <button type="button" class="icon" aria-label={`Scroll ${title} right`} onclick={(e) => scrollShelf((e.currentTarget.closest(".shelf") as HTMLElement).querySelector(".rail")!, 1)}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div class="rail albums" role="list" aria-label={title} onwheel={onShelfWheel}>
      {#each items as album (album.key)}
        <div class="tile" role="listitem">
          <div class="cover-frame">
            <Cover path={album.coverPath} />
            <button type="button" class="tile-play" aria-label={`Play ${album.title}`} onclick={() => onplayalbum(album)} onkeydown={onShelfKey}>
              <Play size={15} fill="currentColor" aria-hidden="true" />
            </button>
          </div>
          <button type="button" class="tile-open" aria-label={`${album.title}, ${album.artist}`} onclick={() => onopenalbum(album)} onkeydown={onShelfKey}>
            <span class="album-title">{album.title}</span>
            <span class="album-meta"><span class="album-artist">{album.artist}</span></span>
          </button>
        </div>
      {/each}
    </div>
  </section>
{/snippet}

{#snippet songShelf(title: string, items: Track[], grid3 = false)}
  <section class="shelf">
    <div class="shelf-head">
      <h2>{title}</h2>
      <div class="shelf-nav">
        <button type="button" class="icon" aria-label={`Scroll ${title} left`} onclick={(e) => scrollShelf((e.currentTarget.closest(".shelf") as HTMLElement).querySelector(".rail")!, -1)}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <button type="button" class="icon" aria-label={`Scroll ${title} right`} onclick={(e) => scrollShelf((e.currentTarget.closest(".shelf") as HTMLElement).querySelector(".rail")!, 1)}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div class="rail songs" class:picks={grid3} role="list" aria-label={title} onwheel={onShelfWheel}>
      {#each items as track (track.path)}
        <div class="song" role="listitem">
          <div class="song-cover">
            <Cover path={track.path} iconSize={20} />
            <button type="button" class="tile-play" aria-label={`Play ${track.title}`} onclick={() => onplaytrack(track, items)} onkeydown={onShelfKey}>
              <Play size={14} fill="currentColor" aria-hidden="true" />
            </button>
          </div>
          <button type="button" class="song-open" onclick={() => onplaytrack(track, items)} onkeydown={onShelfKey}>
            <span class="song-title">{track.title}</span>
            <span class="song-artist">{track.artist ?? artistOf(track)}</span>
          </button>
        </div>
      {/each}
    </div>
  </section>
{/snippet}

<div class="page-head">
  <div>
    <h1 class="page-title">Home</h1>
    <p class="page-sub">
      {#if noPlays}
        Play a song through, and Jump back in, Quick picks, and older favorites will show here.
      {:else}
        Albums and songs from your library.
      {/if}
    </p>
  </div>
</div>

{#if shelves.jumpBackIn.length}
  {@render albumShelf("Jump back in", shelves.jumpBackIn)}
{/if}
{#if shelves.quickPicks.length}
  {@render songShelf("Quick picks", shelves.quickPicks, true)}
{/if}
{#if shelves.recentlyAdded.length}
  {@render albumShelf("Recently added", shelves.recentlyAdded)}
{/if}
{#if shelves.notHeard.length}
  {@render songShelf(
    "Not heard for a while",
    shelves.notHeard.map((d: DustyTrack<Track>) => d.track),
  )}
{/if}
{#if !shelves.jumpBackIn.length && !shelves.quickPicks.length && !shelves.recentlyAdded.length && !shelves.notHeard.length}
  <p class="empty">Add albums to your library and they will show here.</p>
{/if}

<style>
  .page-head {
    margin-bottom: 18px;
  }
  .page-title {
    font-size: var(--fs-title);
    font-weight: 650;
    letter-spacing: -0.025em;
    line-height: 1.15;
    color: var(--text);
  }
  .page-sub {
    margin: 4px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .shelf {
    margin-bottom: 28px;
    min-width: 0;
  }
  .shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  .shelf-head h2 {
    font-size: 16px;
    font-weight: 650;
    color: var(--text);
  }
  .shelf-nav {
    display: flex;
    gap: 2px;
  }
  .rail {
    display: flex;
    gap: 16px;
    overflow-x: auto;
    overflow-y: hidden;
    min-width: 0;
    padding-bottom: 6px;
    scroll-snap-type: x proximity;
  }
  .albums .tile {
    flex: none;
    width: 148px;
    scroll-snap-align: start;
  }
  .songs {
    gap: 10px;
  }
  .songs.picks {
    display: grid;
    grid-template-rows: repeat(3, auto);
    grid-auto-flow: column;
    grid-auto-columns: minmax(220px, 240px);
    gap: 8px 16px;
  }
  .tile,
  .song {
    position: relative;
    min-width: 0;
    overflow: hidden;
  }
  .song {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: none;
    width: 240px;
    scroll-snap-align: start;
  }
  .picks .song {
    width: auto;
  }
  .cover-frame,
  .song-cover {
    position: relative;
  }
  .song-cover {
    width: 48px;
    flex: none;
  }
  .tile-open,
  .song-open {
    all: unset;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    width: 100%;
    min-width: 0;
    overflow: hidden;
    cursor: pointer;
    border-radius: var(--radius-row);
  }
  .tile-open::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: var(--radius-row);
  }
  .tile-open:focus-visible,
  .song-open:focus-visible {
    outline: none;
  }
  .tile:has(.tile-open:focus-visible),
  .song:has(.song-open:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .album-title,
  .song-title {
    margin-top: 9px;
    font-size: 13.5px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-title {
    margin-top: 0;
    max-width: 100%;
  }
  .album-meta,
  .song-artist {
    margin-top: 2px;
    font-size: var(--fs-small);
    line-height: 1.35;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tile-play {
    position: absolute;
    right: 8px;
    bottom: 8px;
    z-index: 2;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: none;
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--on-primary);
    box-shadow: 0 2px 8px color-mix(in srgb, var(--text) 35%, transparent);
    cursor: pointer;
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
  .song .tile-play {
    right: 4px;
    bottom: 4px;
    width: 28px;
    height: 28px;
  }
  .tile-play :global(svg) {
    transform: translateX(1px);
  }
  .tile:hover .tile-play,
  .tile:focus-within .tile-play,
  .song:hover .tile-play,
  .song:focus-within .tile-play {
    opacity: 1;
    transform: translateY(0);
  }
  .tile-play:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .tile-play {
      transition: none;
      transform: none;
    }
  }
  @media (max-width: 720px) {
    .albums .tile {
      width: 112px;
    }
    .album-title,
    .album-artist {
      max-width: 100%;
    }
    .songs.picks {
      grid-auto-columns: minmax(180px, 200px);
    }
  }
</style>
