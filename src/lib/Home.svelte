<script lang="ts">
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import FileMusic from "@lucide/svelte/icons/file-music";
  import Play from "@lucide/svelte/icons/play";
  import CalendarDays from "@lucide/svelte/icons/calendar-days";
  import History from "@lucide/svelte/icons/history";
  import Clock from "@lucide/svelte/icons/clock";
  import { artistOf, library, type Track } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import { buildHomeShelves } from "$lib/history";
  import { history } from "$lib/history.svelte";
  import { buildHomeCards, greetingForTime, type HomeCard } from "$lib/homeCards";
  import { favorites } from "$lib/playlists.svelte";
  import { collectionMenu } from "$lib/menu";
  import { isApple } from "$lib/source";
  import { hasBothSources, hasLocalTrack } from "$lib/sourceMark";
  import Cover from "$lib/Cover.svelte";
  import State from "$lib/State.svelte";
  import { edges } from "$lib/shelf";
  import { go } from "$lib/nav.svelte";

  let {
    tracks,
    albums,
    byPath,
    onopenalbum,
    onplayalbum,
    onplaytrack,
    onopenrecents,
    onopenadded,
    onopenalbums,
    mixedSources,
  }: {
    tracks: Track[];
    albums: AlbumItem<Track>[];
    byPath: Map<string, Track>;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onplaytrack: (track: Track, context: Track[]) => void;
    onopenrecents?: () => void;
    onopenadded?: () => void;
    onopenalbums?: () => void;
    mixedSources?: boolean;
  } = $props();

  let now = $derived(Math.floor(Date.now() / 1000));
  let greeting = $derived(greetingForTime(now));
  let favs = $derived(favorites());
  let showFileMark = $derived(mixedSources ?? hasBothSources(library.tracks));

  let cards = $derived(
    buildHomeCards({
      tracks,
      albums,
      byPath,
      plays: history.plays,
      stats: history.stats,
      favorites: favs,
      now,
    }),
  );

  let shelves = $derived(
    buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays: history.plays,
      stats: history.stats,
      favorites: favs,
      now,
    }),
  );

  let quickPicks = $derived(shelves.quickPicks.slice(0, 9));
  // a library with no plays and no dates has no shelf of its own: show what is in it
  let bare = $derived(!cards.length && !shelves.jumpBackIn.length && !quickPicks.length && !shelves.recentlyAdded.length);
  let fallbackAlbums = $derived(bare ? albums.slice(0, 16) : []);
  let picks = $derived(bare && !albums.length ? tracks.slice(0, 9) : quickPicks);

  // stands in the cover's place when the songs have no art
  const CARD_ICONS = { continue: History, week: CalendarDays, notHeard: Clock };

  function activateCard(card: HomeCard<Track>) {
    switch (card.kind) {
      case "continue":
        onplaytrack(card.album.tracks[card.nextIndex], card.album.tracks);
        return;
      case "week":
        onplaytrack(card.tracks[0], card.tracks);
        return;
      case "notHeard":
        onplaytrack(card.tracks[0], card.tracks);
        return;
      default: {
        const _exhaustive: never = card;
        return _exhaustive;
      }
    }
  }

  function cardAriaLabel(card: HomeCard<Track>): string {
    switch (card.kind) {
      case "continue":
        return `Resume ${card.album.title}. ${card.subtitle}`;
      case "week":
        return `Play ${card.title}. ${card.subtitle}`;
      case "notHeard":
        return `Play ${card.title}. ${card.subtitle}`;
      default: {
        const _exhaustive: never = card;
        return _exhaustive;
      }
    }
  }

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
</script>

{#snippet listeningLink()}
  <button type="button" class="shelf-link listening-link" onclick={() => go("listening")}>
    Your listening
    <ChevronRight size={14} aria-hidden="true" />
  </button>
{/snippet}

{#snippet albumShelf(title: string, items: AlbumItem<Track>[], openAll?: () => void, listening = false)}
  <section class="shelf">
    <div class="shelf-head">
      {#if openAll}
        <button type="button" class="shelf-link" onclick={openAll}>
          <h2>{title}</h2>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      {:else}
        <h2>{title}</h2>
      {/if}
      {#if listening}{@render listeningLink()}{/if}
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
    <div class="rail albums" role="list" aria-label={title} {@attach edges}>
      {#each items as album (album.key)}
        {@const localFile = showFileMark && hasLocalTrack(album.tracks)}
        <div
          class="tile"
          role="listitem"
          oncontextmenu={(e) => {
            e.preventDefault();
            collectionMenu({ kind: "album", id: album.key }, album.tracks.map((t) => t.path));
          }}
        >
          <div class="cover-frame">
            <Cover path={album.coverPath} />
            <button
              type="button"
              class="tile-play"
              aria-label={`Play ${album.title}`}
              onclick={() => onplayalbum(album)}
            >
              <Play size={15} fill="currentColor" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            class="tile-open"
            aria-label={`${album.title}, ${album.artist}`}
            onclick={() => onopenalbum(album)}
            onkeydown={onShelfKey}
          >
            <span class="album-title">{album.title}</span>
            <span class="album-meta">
              {#if localFile}
                <span class="file-mark" title="From your files">
                  <FileMusic size={12} aria-hidden="true" />
                </span>
              {/if}
              <span class="album-artist">{album.artist}</span>
            </span>
          </button>
        </div>
      {/each}
    </div>
  </section>
{/snippet}

<div class="home">
  <div class="page-head">
    <h1 class="page-title">{greeting}</h1>
  </div>

{#if cards.length}
  <section class="hero" data-count={cards.length} aria-label="Highlights">
    {#each cards as card (card.kind)}
      {@const Icon = CARD_ICONS[card.kind]}
      <button
        type="button"
        class="hero-card"
        aria-label={cardAriaLabel(card)}
        onclick={() => activateCard(card)}
        oncontextmenu={(e) => {
          if (card.kind !== "continue") return;
          e.preventDefault();
          collectionMenu({ kind: "album", id: card.album.key }, card.album.tracks.map((t) => t.path));
        }}
      >
        <span class="hero-art" aria-hidden="true">
          <Icon size={28} strokeWidth={1.5} />
          <Cover path={card.coverPath} eager fill />
          <span class="hero-play"><Play size={15} fill="currentColor" /></span>
        </span>
        <span class="hero-text">
          <span class="hero-title">{card.title}</span>
          <span class="hero-sub">{card.subtitle}</span>
        </span>
      </button>
    {/each}
  </section>
{/if}

{#if shelves.jumpBackIn.length}
  {@render albumShelf("Recently played", shelves.jumpBackIn, onopenrecents, true)}
{:else if history.plays.length}
  <!-- too few albums for the shelf, and the page still needs a way in -->
  <div class="shelf">{@render listeningLink()}</div>
{/if}

{#if picks.length}
  <section class="shelf">
    <div class="shelf-head">
      <h2>{bare ? "Songs" : "Quick picks"}</h2>
    </div>
    <div class="picks" role="list" aria-label={bare ? "Songs" : "Quick picks"}>
      {#each picks as track (track.path)}
        {@const localFile = showFileMark && !isApple(track.path)}
        <div class="pick" role="listitem">
          <div class="pick-cover">
            <Cover path={track.path} iconSize={18} />
            <button
              type="button"
              class="tile-play"
              aria-label={`Play ${track.title}`}
              onclick={() => onplaytrack(track, picks)}
            >
              <Play size={13} fill="currentColor" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            class="pick-open"
            onclick={() => onplaytrack(track, picks)}
          >
            <span class="pick-title">{track.title}</span>
            <span class="pick-meta">
              {#if localFile}
                <span class="file-mark" title="From your files">
                  <FileMusic size={12} aria-hidden="true" />
                </span>
              {/if}
              <span class="pick-artist">{track.artist ?? artistOf(track)}</span>
            </span>
          </button>
        </div>
      {/each}
    </div>
  </section>
{/if}

{#if shelves.recentlyAdded.length}
  {@render albumShelf("Recently added", shelves.recentlyAdded, onopenadded)}
{/if}

{#if fallbackAlbums.length}
  {@render albumShelf("Albums", fallbackAlbums, onopenalbums)}
{/if}

{#if bare && !tracks.length}
  <State text="Add albums to your library and they will show here." />
{/if}
</div>

<style>
  .home {
    container-type: inline-size;
    min-width: 0;
  }
  .page-head {
    margin-bottom: 20px;
  }
  /* the covers lead; the greeting only says hello */
  .page-title {
    font-size: 22px;
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.025em);
    line-height: 1.15;
    color: var(--text);
  }
  .hero {
    display: grid;
    grid-template-columns: 1.25fr 1fr 1fr;
    gap: 16px;
    margin-bottom: 30px;
    min-width: 0;
  }
  .hero[data-count="2"] {
    grid-template-columns: 1.25fr 1fr;
  }
  .hero[data-count="1"] {
    grid-template-columns: minmax(0, 440px);
  }
  /* cover beside words: nothing is cropped, no words lie on art, and both themes keep their own ground */
  .hero-card {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 16px;
    width: 100%;
    min-width: 0;
    padding: 12px;
    border-radius: min(16px, calc(var(--radius-row) * 1.75));
    background: var(--surface);
    cursor: pointer;
    text-align: left;
    transition: transform 140ms ease-out;
  }
  .hero-card:hover {
    background: var(--raised);
  }
  .hero-card:active {
    transform: scale(0.985);
  }
  .hero-card:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .hero-art {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 104px;
    height: 104px;
    border-radius: var(--radius-row);
    overflow: hidden;
    background: color-mix(in srgb, var(--text) 7%, var(--ground));
    color: var(--muted);
  }
  .hero-art :global(.cover) {
    position: absolute;
    inset: 0;
    background: none;
  }
  .hero-art :global(.placeholder) {
    display: none;
  }
  .hero-play {
    position: absolute;
    right: 6px;
    bottom: 6px;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--primary);
    color: var(--on-primary);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity 160ms ease-out,
      transform 160ms ease-out;
  }
  .hero-play :global(svg) {
    transform: translateX(1px);
  }
  .hero-card:hover .hero-play,
  .hero-card:focus-visible .hero-play {
    opacity: 1;
    transform: none;
  }
  @media (hover: none) {
    .hero-play {
      opacity: 1;
      transform: none;
    }
  }
  .hero-text {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .hero-title {
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 16px;
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.015em);
    line-height: 1.25;
    color: var(--text);
    overflow: hidden;
  }
  .hero-sub {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-size: 12.5px;
    line-height: 1.35;
    color: var(--muted);
    overflow: hidden;
  }
  .shelf {
    margin-bottom: 30px;
    min-width: 0;
  }
  .shelf:last-child {
    margin-bottom: 0;
  }
  .shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 13px;
  }
  .shelf-head h2 {
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 18px;
    font-weight: var(--display-weight);
    letter-spacing: var(--display-tracking);
    color: var(--text);
  }
  .shelf-link {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text);
    cursor: pointer;
    border-radius: var(--radius-small);
  }
  .shelf-link :global(svg) {
    color: var(--faint);
    transition: transform 140ms ease;
  }
  .shelf-link:hover :global(svg) {
    color: var(--text);
    transform: translateX(2px);
  }
  .shelf-link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .listening-link {
    margin: 0 auto 0 8px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .listening-link:hover {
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
  .albums .tile {
    position: relative;
    flex: none;
    width: 168px;
    min-width: 0;
    scroll-snap-align: start;
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .cover-frame {
    position: relative;
    width: 100%;
  }
  .tile-open {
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
  .pick-open:focus-visible {
    outline: none;
  }
  .tile:has(.tile-open:focus-visible),
  .pick:has(.pick-open:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .album-title,
  .pick-title {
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
  .pick-title {
    margin-top: 0;
  }
  .album-meta,
  .pick-meta {
    margin-top: 2px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 100%;
    font-size: 12.5px;
    line-height: 1.35;
    color: var(--muted);
  }
  .album-artist,
  .pick-artist {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .file-mark {
    display: inline-flex;
    align-items: center;
    flex: none;
    color: var(--faint);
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
  .picks {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px 26px;
    min-width: 0;
  }
  .pick {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 5px 6px;
    margin: 0 -6px;
    border-radius: var(--radius-row);
  }
  .pick:hover {
    background: var(--surface);
  }
  .pick-cover {
    position: relative;
    width: 44px;
    height: 44px;
    flex: none;
    --cover-radius: min(7px, var(--radius-row));
  }
  .pick-open {
    all: unset;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    cursor: pointer;
    border-radius: var(--radius-row);
  }
  .pick-open::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: var(--radius-row);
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
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    cursor: pointer;
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
  .pick .tile-play {
    right: 8px;
    bottom: 8px;
    width: 28px;
    height: 28px;
  }
  .tile-play :global(svg) {
    transform: translateX(1px);
  }
  .tile:hover .tile-play,
  .tile:focus-within .tile-play,
  .pick:hover .tile-play,
  .pick:focus-within .tile-play {
    opacity: 1;
    transform: translateY(0);
  }
  .tile-play:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .tile-play,
    .hero-play,
    .hero-card,
    .shelf-link :global(svg) {
      transition: none;
      transform: none;
    }
    .hero-card:active,
    .shelf-link:hover :global(svg) {
      transform: none;
    }
  }
  @container (max-width: 780px) {
    .picks {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px 18px;
    }
    .hero,
    .hero[data-count="2"] {
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 10px;
    }
    .hero-card {
      gap: 10px;
      padding: 10px;
    }
    .hero-art {
      width: 72px;
      height: 72px;
    }
    .hero-title {
      font-size: 14px;
    }
  }
  @container (max-width: 640px) {
    .albums .tile {
      width: 158px;
    }
  }
  @container (max-width: 480px) {
    .hero,
    .hero[data-count="2"],
    .hero[data-count="1"] {
      grid-template-columns: minmax(0, 1fr);
    }
    .picks {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
