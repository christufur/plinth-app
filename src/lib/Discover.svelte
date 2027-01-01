<script lang="ts">
  import { onMount } from "svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Disc3 from "@lucide/svelte/icons/disc-3";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { Menu } from "@tauri-apps/api/menu";
  import { edges } from "$lib/shelf";
  import ExternalLink from "@lucide/svelte/icons/external-link";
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

  let countryName = $derived(COUNTRIES.find((c) => c.code === discover.country)?.name ?? discover.country.toUpperCase());
  // a native menu, as everywhere else in the app
  async function countryMenu() {
    const menu = await Menu.new({
      items: COUNTRIES.map((c) => ({ text: c.name, checked: discover.country === c.code, action: () => setCountry(c.code) })),
    });
    await menu.popup();
  }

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

  function itemAriaLabel(item: CatalogItem, inLibrary: boolean): string {
    const base = `${item.title}${item.artist ? `, ${item.artist}` : ""}`;
    if (inLibrary) {
      return `${base}. ${item.kind === "song" ? "Play from your library" : "Open in your library"}`;
    }
    return `${base}. Open in Apple Music`;
  }
</script>

{#snippet cover(item: CatalogItem, size: "shelf" | "row", external = false)}
  <div class="art" class:row={size === "row"}>
    {#if item.cover}
      <img src={item.cover} alt="" loading="lazy" decoding="async" />
    {:else}
      <div class="placeholder" aria-hidden="true">
        <Disc3 size={size === "row" ? 18 : 28} strokeWidth={1.25} />
      </div>
    {/if}
    {#if external && size === "shelf"}
      <span class="tile-ext" aria-hidden="true">
        <ExternalLink size={14} />
      </span>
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
    <div class="rail" role="list" aria-label={title} {@attach edges}>
      {#each items as item (item.kind + item.id)}
        {@const inLibrary = !!matchLibrary(item, index)}
        <div class="tile" role="listitem">
          {@render cover(item, "shelf", !inLibrary)}
          <button
            type="button"
            class="tile-open"
            aria-label={itemAriaLabel(item, inLibrary)}
            onclick={() => activate(item)}
            onkeydown={onShelfKey}
          >
            <span class="album-title">{item.title}</span>
            <span class="album-meta">{item.artist || (item.kind === "playlist" ? "Playlist" : "")}</span>
            {#if inLibrary}
              <span class="in-lib"><Check size={12} aria-hidden="true" /> In your library</span>
            {/if}
          </button>
        </div>
      {/each}
    </div>
  </section>
{/snippet}

{#snippet songList(title: string, items: CatalogItem[], numbered = false)}
  <section class="block">
    <h2>{title}</h2>
    <ol class="songs" class:two-col={numbered} data-song-list>
      {#each items as item, i (item.kind + item.id)}
        {@const inLibrary = !!matchLibrary(item, index)}
        <li>
          {#if numbered}<span class="rank">{i + 1}</span>{/if}
          {@render cover(item, "row")}
          <button
            type="button"
            class="song-open"
            aria-label={itemAriaLabel(item, inLibrary)}
            onclick={() => activate(item)}
            onkeydown={onSongKey}
          >
            <span class="song-title">{item.title}</span>
            <span class="song-artist">{item.artist}{item.album ? ` · ${item.album}` : ""}</span>
          </button>
          {#if inLibrary}
            <span class="in-lib row-badge"><Check size={12} aria-hidden="true" /> In your library</span>
          {:else}
            <span class="row-ext" aria-hidden="true">
              <ExternalLink size={14} />
            </span>
          {/if}
        </li>
      {/each}
    </ol>
  </section>
{/snippet}

<div class="discover">
<div class="page-head">
  <div>
    <h1 class="page-title">Discover</h1>
    <p class="page-sub">Songs you add in Apple Music appear in Plinth.</p>
  </div>
  <button type="button" class="btn country" aria-haspopup="menu" aria-label="Country: {countryName}" onclick={countryMenu}>
    {countryName}
    <ChevronDown size={15} aria-hidden="true" />
  </button>
</div>

<label class="search">
  <Search size={16} aria-hidden="true" />
  <input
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
      class="btn primary"
      onclick={() => {
        toggleOnline();
        void loadCharts();
      }}>Turn on lookups</button
    >
  </div>
{:else if discover.errorKind === "wait"}
  <div class="banner" role="alert">
    <p>Apple asked to wait. Try again in a minute.</p>
    <button type="button" class="btn primary" onclick={() => (searching ? searchCatalog(discover.query) : loadCharts())}>Try again</button>
  </div>
{:else if discover.errorKind === "offline" || discover.errorKind === "other"}
  <div class="banner" role="alert">
    <p>{discover.errorKind === "offline" ? "You are offline." : discover.error}</p>
    <button type="button" class="btn primary" onclick={() => (searching ? searchCatalog(discover.query) : loadCharts())}>Try again</button>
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
</div>

<style>
  .discover {
    container-type: inline-size;
    min-width: 0;
  }
  .page-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px 16px;
    margin-bottom: 18px;
  }
  .page-title {
    font-size: clamp(24px, 3vw, 30px);
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.025em);
    line-height: 1.15;
    color: var(--text);
  }
  .page-sub {
    margin: 4px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .country:active {
    transform: scale(0.97);
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    margin-bottom: 24px;
    padding: 0 12px;
    border: 1px solid var(--control);
    border-radius: var(--radius-row);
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
    margin-bottom: 18px;
    padding: 12px 14px;
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .banner p {
    margin: 0;
    flex: 1;
    min-width: 12rem;
  }
  .shelf,
  .block {
    margin-bottom: 30px;
    min-width: 0;
  }
  .shelf:last-child,
  .block:last-child {
    margin-bottom: 0;
  }
  .shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 13px;
  }
  h2 {
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 18px;
    font-weight: var(--display-weight);
    letter-spacing: var(--display-tracking);
    color: var(--text);
  }
  .shelf-nav {
    display: flex;
    gap: 2px;
    flex: none;
  }
  .rail {
    display: flex;
    gap: 18px;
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
    scroll-snap-align: start;
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .art {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    overflow: hidden;
    border: 1px solid var(--rule);
    border-radius: calc(var(--radius-row) * 1.125);
    background: var(--surface);
    box-sizing: border-box;
  }
  .art.row {
    width: 44px;
    height: 44px;
    flex: none;
    border-radius: min(7px, var(--radius-row));
  }
  .art img,
  .placeholder {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .art img {
    display: block;
    object-fit: cover;
  }
  .placeholder {
    display: grid;
    place-items: center;
    color: var(--faint);
    opacity: 0.55;
  }
  .tile-ext {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 2;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: var(--radius-control);
    background: rgb(0 0 0 / 0.72);
    color: #ffffff;
    opacity: 0;
    pointer-events: none;
    transition: opacity 150ms ease;
  }
  .tile:hover .tile-ext,
  .tile:focus-within .tile-ext {
    opacity: 1;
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
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .tile-open::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: calc(var(--radius-row) * 1.125);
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
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 13.5px;
    font-weight: var(--display-weight);
    letter-spacing: var(--display-tracking);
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
  .song-artist {
    margin-top: 2px;
    font-size: 12.5px;
    line-height: 1.35;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .in-lib {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: 3px;
    font-size: 11.5px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rail {
    mask-image: linear-gradient(to right, transparent, black var(--fade-l, 0px), black calc(100% - var(--fade-r, 0px)), transparent);
  }
  .shelf-nav {
    opacity: 0;
    transition: opacity 140ms ease-out;
  }
  .shelf:hover .shelf-nav,
  .shelf:focus-within .shelf-nav {
    opacity: 1;
  }
  .shelf-nav .icon {
    width: 32px;
    height: 32px;
  }
  .shelf-nav .icon:active {
    transform: scale(0.97);
  }
  @media (hover: none) {
    .shelf-nav {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .shelf-nav {
      transition: none;
    }
  }
  .songs {
    margin: 13px 0 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .songs.two-col {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 2px 26px;
  }
  .songs li {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 6px 8px;
    border-radius: var(--radius-row);
  }
  .songs li:hover {
    background: var(--surface);
  }
  .rank {
    flex: none;
    width: 1.8em;
    font-variant-numeric: tabular-nums;
    font-size: 12.5px;
    color: var(--muted);
    text-align: right;
  }
  .song-open {
    flex: 1;
  }
  .song-open::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: var(--radius-row);
  }
  .row-badge {
    flex: none;
    margin-top: 0;
  }
  .row-ext {
    flex: none;
    display: grid;
    place-items: center;
    color: var(--muted);
    opacity: 0;
    pointer-events: none;
    transition: opacity 150ms ease;
  }
  .songs li:hover .row-ext,
  .songs li:focus-within .row-ext {
    opacity: 1;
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
    gap: 18px;
    overflow: hidden;
  }
  .sk-tile,
  .sk-row {
    background: var(--surface);
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .sk-tile {
    flex: none;
    width: 168px;
    height: 168px;
  }
  .sk-row {
    height: 48px;
  }
  @media (prefers-reduced-motion: reduce) {
    .tile-ext,
    .row-ext {
      transition: none;
    }
  }
  @container (max-width: 680px) {
    .songs.two-col {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @container (max-width: 640px) {
    .tile,
    .sk-tile {
      width: 158px;
    }
    .sk-tile {
      height: 158px;
    }
  }
</style>
