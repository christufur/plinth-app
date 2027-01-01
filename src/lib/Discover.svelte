<script lang="ts">
  import { onMount } from "svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Disc3 from "@lucide/svelte/icons/disc-3";
  import Search from "@lucide/svelte/icons/search";
  import type { Track } from "$lib/library.svelte";
  import { online, toggleOnline } from "$lib/online.svelte";
  import {
    COUNTRIES,
    appleMusicUrl,
    groupResults,
    indexLibrary,
    matchLibrary,
    type CatalogItem,
  } from "$lib/catalog";
  import { discover, loadCharts, searchCatalog, setCountry } from "$lib/catalog.svelte";

  let {
    tracks,
    onplay,
    onopen,
  }: {
    tracks: Track[];
    onplay: (track: Track) => void;
    // the library page of an album or artist, named by one of its tracks
    onopen: (kind: "album" | "artist", track: Track) => void;
  } = $props();

  let showWait = $state(false);
  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  let searchEl = $state<HTMLInputElement | null>(null);

  let index = $derived(indexLibrary(tracks));
  let grouped = $derived(groupResults(discover.results));
  let searching = $derived(discover.query.trim().length > 0);
  let busy = $derived(discover.loading || discover.searching);

  $effect(() => {
    const pending = busy && online.enabled;
    if (waitTimer) clearTimeout(waitTimer);
    if (!pending) {
      showWait = false;
      return;
    }
    waitTimer = setTimeout(() => {
      showWait = true;
    }, 150);
    return () => {
      if (waitTimer) clearTimeout(waitTimer);
    };
  });

  onMount(() => {
    void loadCharts();
    searchEl?.focus();
  });

  function scrollShelf(el: HTMLElement, dir: number) {
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * Math.max(240, el.clientWidth * 0.8), behavior: calm ? "auto" : "smooth" });
  }

  function onShelfKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    const btn = e.currentTarget as HTMLElement;
    const rail = btn.closest(".rail") as HTMLElement | null;
    if (!rail) return;
    const items = [...rail.querySelectorAll<HTMLElement>(".tile-open")];
    const i = items.indexOf(btn);
    if (i < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowRight" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    items[next]?.focus();
    items[next]?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }

  function onSongKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const btn = e.currentTarget as HTMLElement;
    const list = btn.closest("[data-song-list]") as HTMLElement | null;
    if (!list) return;
    const items = [...list.querySelectorAll<HTMLElement>(".song-open")];
    const i = items.indexOf(btn);
    if (i < 0) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    items[next]?.focus();
  }

  async function openApple(item: CatalogItem) {
    const url = appleMusicUrl(item.url);
    if (!url) return;
    await openUrl(url);
  }

  function activate(item: CatalogItem) {
    const hit = matchLibrary(item, index);
    if (hit && (item.kind === "album" || item.kind === "artist")) onopen(item.kind, hit);
    else if (hit) onplay(hit);
    else void openApple(item);
  }

  function actionLabel(item: CatalogItem): string {
    return matchLibrary(item, index) ? "In your library" : "Open in Apple Music";
  }
</script>

{#snippet cover(item: CatalogItem, size: "shelf" | "row")}
  <div class="art" class:row={size === "row"}>
    {#if item.cover}
      <img src={item.cover} alt="" loading="lazy" decoding="async" />
    {:else}
      <div class="placeholder" aria-hidden="true">
        <Disc3 size={size === "row" ? 18 : 28} strokeWidth={1.25} />
      </div>
    {/if}
  </div>
{/snippet}

{#snippet shelf(title: string, items: CatalogItem[])}
  <section class="shelf">
    <div class="shelf-head">
      <h2>{title}</h2>
      <div class="shelf-nav">
        <button
          type="button"
          class="icon"
          aria-label={`Scroll ${title} left`}
          onclick={(e) => scrollShelf((e.currentTarget.closest(".shelf") as HTMLElement).querySelector(".rail")!, -1)}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon"
          aria-label={`Scroll ${title} right`}
          onclick={(e) => scrollShelf((e.currentTarget.closest(".shelf") as HTMLElement).querySelector(".rail")!, 1)}
        >
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div class="rail" role="list" aria-label={title}>
      {#each items as item (item.kind + item.id)}
        <div class="tile" role="listitem">
          {@render cover(item, "shelf")}
          <button
            type="button"
            class="tile-open"
            aria-label={`${item.title}${item.artist ? `, ${item.artist}` : ""}. ${actionLabel(item)}`}
            onclick={() => activate(item)}
            onkeydown={onShelfKey}
          >
            <span class="album-title">{item.title}</span>
            <span class="album-meta">{item.artist || (item.kind === "playlist" ? "Playlist" : "")}</span>
            <span class="hint">{actionLabel(item)}</span>
          </button>
        </div>
      {/each}
    </div>
  </section>
{/snippet}

{#snippet songList(title: string, items: CatalogItem[], numbered = false)}
  <section class="block">
    <h2>{title}</h2>
    <ol class="songs" class:plain={!numbered} data-song-list>
      {#each items as item, i (item.kind + item.id)}
        <li>
          {#if numbered}<span class="rank">{i + 1}</span>{/if}
          {@render cover(item, "row")}
          <button type="button" class="song-open" onclick={() => activate(item)} onkeydown={onSongKey}>
            <span class="song-title">{item.title}</span>
            <span class="song-artist">{item.artist}{item.album ? ` · ${item.album}` : ""}</span>
          </button>
          <span class="hint">{actionLabel(item)}</span>
        </li>
      {/each}
    </ol>
  </section>
{/snippet}

<div class="page-head">
  <div>
    <h1 class="page-title">Discover</h1>
    <p class="page-sub">Songs you add in Apple Music appear in Plinth.</p>
  </div>
  <label class="country">
    <span>Country</span>
    <select
      value={discover.country}
      aria-label="Country"
      onchange={(e) => setCountry((e.currentTarget as HTMLSelectElement).value)}
    >
      {#each COUNTRIES as c (c.code)}
        <option value={c.code}>{c.name}</option>
      {/each}
      {#if !COUNTRIES.some((c) => c.code === discover.country)}
        <option value={discover.country}>{discover.country.toUpperCase()}</option>
      {/if}
    </select>
  </label>
</div>

<label class="search">
  <Search size={16} aria-hidden="true" />
  <input
    bind:this={searchEl}
    type="search"
    placeholder="Search the catalogue"
    aria-label="Search the catalogue"
    value={discover.query}
    oninput={(e) => searchCatalog((e.currentTarget as HTMLInputElement).value)}
  />
</label>

{#if !online.enabled}
  <div class="banner" role="status">
    <p>Online lookups are off, so Discover cannot load Apple Music charts or search.</p>
    <button
      type="button"
      class="btn"
      onclick={() => {
        toggleOnline();
        void loadCharts();
      }}>Turn on lookups</button
    >
  </div>
{:else if discover.errorKind === "wait"}
  <div class="banner" role="alert">
    <p>Apple asked to wait. Try again in a minute.</p>
    <button type="button" class="btn" onclick={() => (searching ? searchCatalog(discover.query) : loadCharts())}>Try again</button>
  </div>
{:else if discover.errorKind === "offline" || discover.errorKind === "other"}
  <div class="banner" role="alert">
    <p>{discover.errorKind === "offline" ? "You are offline." : discover.error}</p>
    <button type="button" class="btn" onclick={() => (searching ? searchCatalog(discover.query) : loadCharts())}>Try again</button>
  </div>
{:else if showWait}
  <div class="skeletons" aria-hidden="true">
    <div class="sk-rail">
      {#each [1, 2, 3, 4, 5] as n (n)}
        <div class="sk-tile"></div>
      {/each}
    </div>
    <div class="sk-row"></div>
    <div class="sk-row"></div>
    <div class="sk-row"></div>
  </div>
{:else if searching}
  {#if !grouped.songs.length && !grouped.albums.length && !grouped.artists.length}
    <p class="empty">No results.</p>
  {:else}
    {#if grouped.songs.length}{@render songList("Songs", grouped.songs)}{/if}
    {#if grouped.albums.length}{@render shelf("Albums", grouped.albums)}{/if}
    {#if grouped.artists.length}{@render songList("Artists", grouped.artists)}{/if}
  {/if}
{:else}
  {#if discover.albums.length}{@render shelf("Top albums", discover.albums)}{/if}
  {#if discover.playlists.length}{@render shelf("Top playlists", discover.playlists)}{/if}
  {#if discover.songs.length}{@render songList("Top songs", discover.songs, true)}{/if}
  {#if !discover.albums.length && !discover.songs.length && !discover.playlists.length && !discover.loading}
    <p class="empty">No charts for this country.</p>
  {/if}
{/if}

<style>
  .page-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px 16px;
    margin-bottom: 16px;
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
  .country {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .country select {
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--surface);
    color: var(--text);
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    margin-bottom: 22px;
    padding: 0 12px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--surface);
    color: var(--muted);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--text);
    outline: none;
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
    padding: 12px 14px;
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .banner p {
    margin: 0;
    flex: 1;
    min-width: 12rem;
  }
  .btn {
    height: 32px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-control);
    background: var(--primary);
    color: var(--on-primary);
    cursor: pointer;
  }
  .shelf,
  .block {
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
  h2 {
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
  .tile {
    position: relative;
    flex: none;
    width: 168px;
    min-width: 0;
    overflow: hidden;
    scroll-snap-align: start;
  }
  .art {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    overflow: hidden;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .art.row {
    width: 48px;
    flex: none;
  }
  .art img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .placeholder {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    color: var(--faint);
    opacity: 0.55;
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
  li:has(.song-open:focus-visible) {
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
  }
  .album-meta,
  .song-artist,
  .hint {
    margin-top: 2px;
    font-size: var(--fs-small);
    line-height: 1.35;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint {
    color: var(--faint);
  }
  .songs {
    margin: 10px 0 0;
    padding: 0;
    list-style: none;
  }
  .songs li {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 6px 4px;
    border-radius: var(--radius-row);
  }
  .rank {
    flex: none;
    width: 1.6em;
    font-family: var(--font-num);
    font-size: 13px;
    color: var(--muted);
    text-align: right;
  }
  .song-open {
    flex: 1;
  }
  .songs .hint {
    flex: none;
    margin-top: 0;
    max-width: 11rem;
  }
  .empty {
    color: var(--muted);
  }
  .skeletons {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sk-rail {
    display: flex;
    gap: 16px;
    overflow: hidden;
  }
  .sk-tile,
  .sk-row {
    background: var(--surface);
    border-radius: var(--radius-row);
  }
  .sk-tile {
    flex: none;
    width: 168px;
    height: 168px;
  }
  .sk-row {
    height: 48px;
  }
  @media (max-width: 720px) {
    .tile,
    .sk-tile {
      width: 120px;
    }
    .sk-tile {
      height: 120px;
    }
    .songs .hint {
      display: none;
    }
  }
</style>
