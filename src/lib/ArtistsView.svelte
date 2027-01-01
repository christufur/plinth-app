<script module lang="ts">
  // kept while the user is elsewhere in the app
  const kept = { filter: "", top: 0, artist: "", paneTop: 0, paneArtist: "" };
</script>

<script lang="ts">
  import { tick, untrack } from "svelte";
  import Search from "@lucide/svelte/icons/search";
  import { albumKey, type Track } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import { ARTIST_H, LETTER_H, jumpTo, listRows, rowAtOffset, sortArtists, stuckLetter } from "$lib/artists";
  import { artistPhoto } from "$lib/artistPhoto.svelte";
  import type { CatalogItem } from "$lib/catalog";
  import { drill, reselect } from "$lib/nav.svelte";
  import { artistCoverPath } from "$lib/mosaic";
  import { collectionMenu } from "$lib/menu";
  import ArtistPage from "$lib/ArtistPage.svelte";
  import Cover from "$lib/Cover.svelte";
  import State from "$lib/State.svelte";

  let {
    artists,
    selected,
    durationOf,
    onopenalbum,
    onplayalbum,
    onopenplaylist,
    onplay,
    onshuffle,
    onmenu,
    more,
    onmore,
    onshown,
    mixedSources,
  }: {
    // name and songs, one entry per artist
    artists: [string, Track[]][];
    // the artist the app's history points at; null on a plain visit
    selected: string | null;
    durationOf: (tracks: Track[]) => string;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onopenplaylist: (id: string) => void;
    onplay: (tracks: Track[]) => void;
    onshuffle: (tracks: Track[]) => void;
    onmenu: (t: Track, index: number) => void;
    more?: CatalogItem[];
    onmore?: (item: CatalogItem) => void;
    // which artist has its page on screen, null for none
    onshown?: (name: string | null) => void;
    mixedSources?: boolean;
  } = $props();

  let winWidth = $state(1280);
  let width = $state(1000);
  let narrow = $derived(winWidth < 1000 || width < 760);

  let byName = $derived(new Map(artists));
  let sorted = $derived(sortArtists(artists));
  let filter = $state(kept.filter);
  let shown = $derived.by(() => {
    const q = filter.trim().toLocaleLowerCase();
    return q ? sorted.filter(([name]) => name.toLocaleLowerCase().includes(q)) : sorted;
  });
  let layout = $derived(listRows(shown));
  let indexOf = $derived(new Map(shown.map(([name], i) => [name, i])));
  let names = $derived(shown.map(([name]) => name));
  // the row of each artist, past the letter heads
  let rowOf = $derived(layout.rows.flatMap((r, i) => (r.kind === "artist" ? [i] : [])));

  // the highlighted row: the history's artist, else the one seen last, else the first
  let current = $derived(
    selected && byName.has(selected) ? selected : byName.has(kept.artist) ? kept.artist : (sorted[0]?.[0] ?? ""),
  );
  let open = $derived(narrow ? !!selected && byName.has(selected) : !!current);

  let list = $state<HTMLElement>();
  let pane = $state<HTMLElement>();
  let top = $state(kept.top);
  let height = $state(600);
  const OVERSCAN = 8;
  let first = $derived(Math.max(0, rowAtOffset(layout.rows, top) - OVERSCAN));
  let last = $derived(Math.min(layout.rows.length, rowAtOffset(layout.rows, top + height) + 1 + OVERSCAN));
  // the letter of the rows at the top edge: the head itself scrolls away, this one stays until the next pushes it
  let stuck = $derived(stuckLetter(layout.rows, top));
  // one tab stop: the current row, or the first one on screen when that is scrolled away
  let tabName = $derived.by(() => {
    const at = indexOf.get(current);
    if (at !== undefined && rowOf[at] >= first && rowOf[at] < last) return current;
    const r = layout.rows.slice(first, last).find((x) => x.kind === "artist");
    return r?.kind === "artist" ? r.name : "";
  });

  // scrolls the list just far enough to show the row below the stuck letter
  function reveal(name: string) {
    const at = indexOf.get(name);
    if (!list || at === undefined) return;
    const y = layout.rows[rowOf[at]].top;
    if (y < list.scrollTop + LETTER_H) list.scrollTop = y - LETTER_H;
    else if (y + ARTIST_H > list.scrollTop + list.clientHeight) list.scrollTop = y + ARTIST_H - list.clientHeight;
    top = list.scrollTop;
  }

  async function select(name: string, focus = false) {
    kept.artist = name;
    if (!narrow) reselect({ kind: "artists", v: name });
    else cursor = name;
    reveal(name);
    if (!focus) return;
    await tick();
    list?.querySelector<HTMLElement>(`[data-index="${indexOf.get(name)}"]`)?.focus({ preventScroll: true });
  }
  // in the narrow form the arrows move a cursor; only Enter or a click opens the page
  let cursor = $state(kept.artist);
  let marked = $derived(narrow && indexOf.has(cursor) ? cursor : current);

  let typed = "";
  let typedAt = 0;
  function onkey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || !names.length) return;
    const at = indexOf.get(marked) ?? -1;
    const page = Math.max(1, Math.floor((list?.clientHeight ?? 400) / ARTIST_H) - 1);
    const to: Record<string, number> = {
      ArrowUp: at - 1,
      ArrowDown: at + 1,
      PageUp: at - page,
      PageDown: at + page,
      Home: 0,
      End: names.length - 1,
    };
    let next = to[e.key];
    // a space belongs to the name only in the middle of typing one; alone it is still play and pause
    const typingName = !!typed && e.timeStamp - typedAt <= 700;
    if (next === undefined && e.key.length === 1 && (e.key !== " " || typingName)) {
      typed = typingName ? typed + e.key : e.key;
      typedAt = e.timeStamp;
      next = jumpTo(names, typed);
    } else if (e.key === "Enter" && !narrow) {
      e.preventDefault();
      pane?.querySelector<HTMLElement>(".play-btn")?.focus();
      return;
    }
    // the player's own letter and arrow keys stand down while the list has the focus
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (next >= 0) select(names[Math.min(names.length - 1, next)], true);
  }

  function onfilterkey(e: KeyboardEvent) {
    if (e.key === "Escape" && filter) {
      e.stopPropagation();
      filter = "";
    } else if ((e.key === "ArrowDown" || e.key === "Enter") && names.length) {
      e.preventDefault();
      e.stopPropagation();
      select(indexOf.has(marked) ? marked : names[0], true);
    }
  }

  $effect(() => {
    kept.filter = filter;
  });

  // a link from elsewhere (player, album page, pin, quick search) brings its artist into view
  $effect(() => {
    const name = selected;
    void narrow;
    untrack(async () => {
      if (name && byName.has(name)) {
        // a filter must not hide the artist that was asked for
        if (filter && name !== kept.artist) filter = "";
        kept.artist = name;
        cursor = name;
      }
      await tick();
      if (name) reveal(name);
    });
  });

  $effect(() => {
    const name = open ? current : null;
    untrack(() => onshown?.(name));
  });

  // each artist starts at the top of the right pane; back from an album, the pane is where it was left
  $effect(() => {
    if (!pane) return;
    if (current !== kept.paneArtist) kept.paneTop = 0;
    pane.scrollTop = kept.paneTop;
    kept.paneArtist = current;
  });
</script>

<svelte:window bind:innerWidth={winWidth} />

<div class="artists" class:narrow class:page={narrow && open} bind:clientWidth={width}>
  {#if !narrow || !open}
    <div class="left">
      <h1>Artists <span class="count">{artists.length}</span></h1>
      <label class="filter">
        <Search size={14} aria-hidden="true" />
        <input type="text" placeholder="Find an artist" aria-label="Find an artist" bind:value={filter} onkeydown={onfilterkey} />
      </label>
      <div class="list-wrap">
        {#if stuck.letter}
          <div class="letter stuck" style:transform="translateY({stuck.shift}px)" aria-hidden="true">{stuck.letter}</div>
        {/if}
        <div
          class="list"
          role="listbox"
          aria-label="Artists"
          tabindex="-1"
          bind:this={list}
          {@attach (el: HTMLElement) => void (el.scrollTop = kept.top)}
          bind:clientHeight={height}
          onscroll={() => (kept.top = top = list!.scrollTop)}
          onkeydown={onkey}
        >
          <div class="sizer" style:height="{layout.height}px">
            {#each layout.rows.slice(first, last) as r (r.kind === "letter" ? `\0${r.letter}` : r.name)}
              {#if r.kind === "letter"}
                <div class="letter" role="presentation" style:top="{r.top}px">{r.letter}</div>
              {:else}
                {@const photo = artistPhoto(r.name)}
                {@const count = new Set(r.value.map(albumKey).filter(Boolean)).size}
                <button
                  type="button"
                  class="artist"
                  role="option"
                  aria-selected={r.name === marked}
                  tabindex={r.name === tabName ? 0 : -1}
                  data-index={r.index}
                  style:top="{r.top}px"
                  onclick={() => (narrow ? ((kept.artist = r.name), drill("artists", r.name)) : select(r.name))}
                  oncontextmenu={(e) => {
                    e.preventDefault();
                    collectionMenu({ kind: "artist", id: r.name }, r.value.map((t) => t.path));
                  }}
                >
                  <span class="face">
                    <Cover path={artistCoverPath(r.value)} iconSize={18} />
                    {#if photo}
                      {#key photo}
                        <img src={photo} alt="" onload={(e) => e.currentTarget.classList.add("in")} />
                      {/key}
                    {/if}
                  </span>
                  <span class="names">
                    <span class="name">{r.name}</span>
                    <span class="sub">
                      {count
                        ? `${count} ${count === 1 ? "album" : "albums"}`
                        : `${r.value.length} ${r.value.length === 1 ? "song" : "songs"}`}
                    </span>
                  </span>
                </button>
              {/if}
            {/each}
          </div>
          {#if !shown.length}
            {#if artists.length}
              <State text="No artist has that name." action={{ label: "Clear filter", onclick: () => (filter = "") }} />
            {:else}
              <State text="Songs need an artist tag to show here." />
            {/if}
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#if open}
    <!-- the song list finds its scroller once, and that changes with the width -->
    {#key narrow}
      <div
        class="pane"
        data-scroller={narrow ? undefined : ""}
        bind:this={pane}
        onscroll={() => {
          kept.paneArtist = current;
          kept.paneTop = pane!.scrollTop;
        }}
      >
        {#key current}
          {@const tracks = byName.get(current) ?? []}
          <ArtistPage
            artist={current}
            {tracks}
            durationText={durationOf(tracks)}
            {onopenalbum}
            {onplayalbum}
            {onopenplaylist}
            onplay={() => onplay(tracks)}
            onshuffle={() => onshuffle(tracks)}
            {onmenu}
            {more}
            {onmore}
            {mixedSources}
          />
        {/key}
      </div>
    {/key}
  {/if}
</div>

<style>
  .artists {
    display: grid;
    grid-template-columns: 260px minmax(0, 1fr);
    height: 100%;
    min-height: 0;
    min-width: 0;
  }
  .narrow {
    grid-template-columns: minmax(0, 1fr);
  }
  /* the artist as a full page: the app's own scroller moves it */
  .page {
    display: block;
    height: auto;
  }
  .left {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    border-right: 1px solid var(--rule);
  }
  .narrow .left {
    border-right: none;
  }
  h1 {
    margin: 0;
    padding: 14px 16px 8px;
    font-size: 20px;
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.02em);
  }
  .count {
    margin-left: 4px;
    font-size: 13px;
    font-weight: 400;
    color: var(--muted);
  }
  .filter {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    margin: 0 12px 8px;
    padding: 0 10px;
    border-radius: var(--radius-control);
    background: var(--surface);
    color: var(--muted);
  }
  .filter:focus-within {
    outline: 2px solid var(--accent);
  }
  .filter input {
    flex: 1;
    min-width: 0;
    border: none;
    background: none;
    color: var(--text);
    outline: none;
  }
  .list-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    /* the pushed head leaves under the filter */
    overflow: hidden;
  }
  .list {
    height: 100%;
    overflow-y: auto;
  }
  .sizer {
    position: relative;
  }
  .letter,
  .artist {
    position: absolute;
    left: 0;
    right: 0;
  }
  .letter {
    box-sizing: border-box;
    height: 28px;
    padding: 8px 16px 0;
    font-size: 11px;
    font-weight: 700;
    color: var(--faint);
    background: var(--ground);
  }
  .stuck {
    top: 0;
    right: 10px;
    z-index: 2;
    border-bottom: 1px solid var(--rule);
  }
  .artist {
    all: unset;
    position: absolute;
    left: 8px;
    right: 8px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    height: 52px;
    padding: 0 8px;
    border-radius: var(--radius-row);
    cursor: pointer;
  }
  .artist:hover {
    background: var(--surface);
  }
  /* a plate and a border, so selected reads apart from hover without colour */
  .artist[aria-selected="true"] {
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--control);
  }
  .artist:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .face {
    position: relative;
    flex: none;
    width: 40px;
    height: 40px;
    --cover-radius: 50%;
  }
  .face img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
    opacity: 0;
    transition: opacity 180ms ease-out;
  }
  .face img:global(.in) {
    opacity: 1;
  }
  .names {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name,
  .sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    color: var(--text);
    font-weight: 500;
  }
  .artist[aria-selected="true"] .name {
    font-weight: 600;
  }
  .sub {
    font-size: 12px;
    color: var(--muted);
  }
  .pane {
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 14px var(--pad) 40px;
  }
  .narrow .pane {
    overflow: visible;
    padding: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    .face img {
      transition: none;
    }
  }
</style>
