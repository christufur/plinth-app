<script module lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  // the selected row of each list, kept across view changes; the path finds it again after a re-sort or rescan
  const picked = new SvelteMap<string, { i: number; path: string }>();
</script>

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { player, play, fmt } from "$lib/player.svelte";
  import { artistOf, sortBy, type Track } from "$lib/library.svelte";
  import { buildTrackEntries } from "$lib/albums";
  import { formatRelativeTime } from "$lib/history";
  import { history, lastPlayedOf, playCountOf } from "$lib/history.svelte";
  import { reorder } from "$lib/reorder";
  import { stepSel, type StepKey } from "$lib/selection";
  import AudioLines from "@lucide/svelte/icons/audio-lines";
  import GripVertical from "@lucide/svelte/icons/grip-vertical";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import ArrowDown from "@lucide/svelte/icons/arrow-down";

  let {
    tracks,
    empty = "No tracks.",
    onmenu,
    onmove,
    albumView = false,
    showPlayed = false,
    listKey,
  }: {
    tracks: Track[];
    // which list this is, so each keeps its own selected row
    listKey: string;
    empty?: string;
    onmenu?: (t: Track, index: number) => void;
    // set = playlist: ≡ handles, row numbers
    onmove?: (from: number, to: number) => void;
    // set = single album: tag track numbers, no artist/album columns (both are in the title)
    albumView?: boolean;
    // Recents: when the song was last played
    showPlayed?: boolean;
  } = $props();

  // each column carries its own label, sort key and cell text, so dropping one leaves the header and
  // the rows in step: they both walk this same array
  type Column = {
    label: string;
    sort: (t: Track) => string | number | null;
    text: (t: Track) => string | number;
    num?: boolean;
    // the title column keeps the full ink
    id?: boolean;
    // kept in the single-album view, where artist and album would only repeat the title
    inAlbum?: boolean;
    hide?: "plays" | "album" | "played";
  };
  // history.stats is read so a newly counted play redraws the visible rows
  const playTick = $derived(history.stats);
  const allColumns: Column[] = $derived.by(() => {
    void playTick;
    const cols: Column[] = [
      { label: "Title", sort: (t) => t.title, text: (t) => t.title, id: true, inAlbum: true },
      { label: "Artist", sort: (t) => t.artist ?? artistOf(t), text: (t) => t.artist ?? artistOf(t) },
      { label: "Album", sort: (t) => t.album, text: (t) => t.album ?? "—", hide: "album" },
      { label: "Plays", sort: (t) => playCountOf(t.path), text: (t) => playCountOf(t.path), num: true, inAlbum: true, hide: "plays" },
    ];
    if (showPlayed) {
      cols.push({
        label: "Played",
        sort: (t) => lastPlayedOf(t.path) ?? null,
        text: (t) => formatRelativeTime(lastPlayedOf(t.path) ?? 0, Math.floor(Date.now() / 1000)),
        num: true,
        hide: "played",
      });
    }
    cols.push(
      { label: "Year", sort: (t) => t.year, text: (t) => t.year ?? "—", num: true, inAlbum: true },
      { label: "Time", sort: (t) => t.secs || null, text: (t) => (t.secs ? fmt(t.secs) : "—"), num: true, inAlbum: true },
    );
    return cols;
  });
  // inline --cols beats the stylesheet, so hiding a column must also drop it from the grid
  let hidePlays = $state(false);
  let hideAlbum = $state(false);
  const columns = $derived.by(() => {
    let cols = albumView ? allColumns.filter((c) => c.inAlbum) : allColumns;
    if (hidePlays) cols = cols.filter((c) => c.hide !== "plays");
    if (hideAlbum && !albumView) cols = cols.filter((c) => c.hide !== "album");
    return cols;
  });
  const tableCols = $derived.by(() => {
    if (albumView) return hidePlays ? "2.5rem 1fr 4.5rem 4.5rem" : "2.5rem 1fr 3.75rem 4.5rem 4.5rem";
    const album = hideAlbum ? "" : " 1.4fr";
    const plays = hidePlays ? "" : " 3.75rem";
    const played = showPlayed ? " 6.5rem" : "";
    return `2.5rem 3fr 2fr${album}${plays}${played} 4.5rem 4.5rem`;
  });
  let sort = $state<{ col: string; dir: "asc" | "desc" } | null>(null);
  // first click ascending, second descending, third back to the list's own order.
  // keyed by label, not index: the album view drops columns, so an index would point at a different
  // column after a drill-in changes the list
  function sortOn(col: string) {
    if (sort?.col !== col) sort = { col, dir: "asc" };
    else sort = sort.dir === "asc" ? { col, dir: "desc" } : null;
  }
  // a playlist's order is its drag order, so it never sorts
  let sortCol = $derived(columns.find((c) => c.label === sort?.col));
  let shown = $derived(sortCol && !onmove ? sortBy(tracks, sortCol.sort, sort!.dir) : tracks);
  let paths = $derived(shown.map((t) => t.path));
  let entries = $derived(buildTrackEntries(shown, albumView && !sort && !onmove, !!onmove));
  let trackToEntry = $derived.by(() => {
    const map = new Map<number, number>();
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      if (e.kind === "track") map.set(e.index, idx);
    }
    return map;
  });
  // a right-click (or ctrl-click) can also fire a click, which played the song;
  // skip clicks until the next real pointer press or key press
  let menued = false;

  // the row the keyboard and the pointer last picked; -1 until one is picked or once its track is gone.
  // index first: a playlist can hold the same path twice
  let saved = $derived(picked.get(listKey));
  let selIdx = $derived(!saved ? -1 : shown[saved.i]?.path === saved.path ? saved.i : shown.findIndex((t) => t.path === saved.path));
  const pick = (i: number) => picked.set(listKey, { i, path: shown[i].path });
  let rows = $state<HTMLElement>();
  let probe = $state<HTMLElement>();

  // only the rows near the screen are in the page: 50k rows of buttons would freeze every keystroke.
  // Rows are one fixed height (--row-h), so the scroll offset of the page's scroller says which ones those are.
  // shorter lists render whole, so drag and focus stay plain
  const WINDOW = 200;
  // rows kept above and below the screen, so a fast scroll never shows a gap
  const EXTRA = 30;
  let scroller: HTMLElement | null = null;
  let view = $state({ top: 0, height: 1000, offset: 0, row: 36 });
  function measure() {
    if (!rows || !scroller) return;
    const box = scroller.getBoundingClientRect();
    const probeH = probe?.getBoundingClientRect().height ?? 0;
    const rowH = probeH > 0 ? probeH : rows.querySelector<HTMLElement>("[data-item]")?.offsetHeight || 36;
    view = {
      top: scroller.scrollTop,
      height: scroller.clientHeight,
      // the title above the table
      offset: rows.getBoundingClientRect().top - box.top + scroller.scrollTop,
      row: rowH,
    };
  }
  const big = $derived(entries.length > WINDOW);
  const first = $derived(big ? Math.min(entries.length, Math.max(0, Math.floor((view.top - view.offset) / view.row) - EXTRA)) : 0);
  const last = $derived(big ? Math.min(entries.length, Math.ceil((view.top - view.offset + view.height) / view.row) + EXTRA) : entries.length);
  const rowAt = (i: number) => rows?.querySelector<HTMLElement>(`[data-item="${i}"]`);
  // bring row i into the page and into view; it may be far off screen, so not yet rendered
  async function reveal(i: number, focus = false) {
    if (i < 0) return;
    await tick();
    if (!rowAt(i) && scroller) {
      const entryIdx = trackToEntry.get(i) ?? i;
      scroller.scrollTop = view.offset + entryIdx * view.row - view.height / 2;
      measure();
      await tick();
    }
    const row = rowAt(i);
    row?.scrollIntoView({ block: "nearest" });
    if (focus) row?.querySelector<HTMLElement>("button.row")?.focus({ preventScroll: true });
  }
  onMount(() => {
    const mqPlays = window.matchMedia("(max-width: 900px)");
    const mqAlbum = window.matchMedia("(max-width: 720px)");
    const syncWidth = () => {
      hidePlays = mqPlays.matches;
      hideAlbum = mqAlbum.matches;
    };
    syncWidth();
    mqPlays.addEventListener("change", syncWidth);
    mqAlbum.addEventListener("change", syncWidth);
    scroller = rows?.closest("main") ?? null;
    measure();
    scroller?.addEventListener("scroll", measure, { passive: true });
    // observe the --row-h probe alongside the scroller so live density changes re-measure immediately
    const resized = new ResizeObserver(measure);
    if (scroller) resized.observe(scroller);
    if (probe) resized.observe(probe);
    // coming back to a list: bring its selected row into view
    reveal(selIdx);
    return () => {
      scroller?.removeEventListener("scroll", measure);
      resized.disconnect();
      mqPlays.removeEventListener("change", syncWidth);
      mqAlbum.removeEventListener("change", syncWidth);
    };
  });

  $effect(() => {
    void entries.length;
    tick().then(measure);
  });

  const steps: Record<string, StepKey> = { ArrowUp: "up", ArrowDown: "down", Home: "home", End: "end" };
  function step(key: StepKey) {
    const at = stepSel(selIdx, shown.length, key);
    if (at === selIdx) return;
    pick(at);
    // when the keyboard is already in the table, focus follows the selection so Enter and the ring stay on it
    reveal(at, !!rows?.contains(document.activeElement));
  }
  // window-level like the player's own keys: ←/→ seek and Shift+↑/↓ set volume, so plain ↑/↓ walk the list
  function onkey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    // ⌘F, Shift+↑/↓ volume, Alt+↑/↓ reorder
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    // typing a search or a playlist name
    if (el.tagName === "INPUT" || el.isContentEditable) return;
    // an open dialog owns the keyboard
    if (el.closest("dialog")) return;
    const key = steps[e.key];
    if (key) {
      e.preventDefault();
      step(key);
    } else if (e.key === "Enter" && shown[selIdx] && (el === document.body || (!!rows?.contains(el) && el.tagName !== "BUTTON"))) {
      // Enter plays the selected row when no control holds the focus (the usual case) or only the list
      // itself does; a focused row or sort header keeps its own Enter, as does any button elsewhere
      e.preventDefault();
      play(shown[selIdx].path, paths, selIdx);
    }
  }
</script>

<svelte:window onkeydown={onkey} />

<div class="table-wrap">
  <!-- invisible probe sized to --row-h so theme/density changes fire ResizeObserver -->
  <div class="row-probe" aria-hidden="true" bind:this={probe}></div>
  <div class="row head" class:handles={onmove} class:played={showPlayed} class:album={albumView} style:--cols={tableCols}>
    <span class="num">#</span>
    {#each columns as col}
      {#if onmove}
        <span class:num={col.num} class:plays={col.hide === "plays"} class:album={col.hide === "album"} class:when={col.hide === "played"}>{col.label}</span>
      {:else}
        <span class:num={col.num} class:plays={col.hide === "plays"} class:album={col.hide === "album"} class:when={col.hide === "played"} role="columnheader" aria-sort={sort?.col === col.label ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
          <button type="button" class="sort" class:num={col.num} onclick={() => sortOn(col.label)}>
            {col.label}
            {#if sort?.col === col.label}{#if sort.dir === "asc"}<ArrowUp size={12} />{:else}<ArrowDown size={12} />{/if}{/if}
          </button>
        </span>
      {/if}
    {/each}
  </div>
  <!-- keyed by index on playlists: a playlist can hold the same path twice -->
  <div
    class="items"
    role="listbox"
    aria-label="Tracks"
    bind:this={rows}
    style:padding-top="{first * view.row}px"
    style:padding-bottom="{(entries.length - last) * view.row}px"
  >
    {#each entries.slice(first, last) as entry (entry.key)}
      {#if entry.kind === "disc"}
        <div class="disc-head" role="presentation">
          <span>Disc {entry.disc}</span>
        </div>
      {:else}
        {@const t = entry.track}
        {@const i = entry.index}
        <div class="item" role="presentation" data-item={i}>
          {#if onmove}
            <button type="button" class="handle" aria-label="Move {t.title} (Alt+Up/Down)" use:reorder={{ index: i, count: tracks.length, onmove }}
              ><GripVertical size={16} /></button
            >
          {/if}
          <button
            type="button"
            class="row"
            class:active={t.path === player.track}
            class:sel={i === selIdx}
            class:played={showPlayed}
            class:album={albumView}
            role="option"
            aria-selected={i === selIdx}
            style:--cols={tableCols}
            onpointerdown={(e) => (menued = e.button !== 0 || e.ctrlKey)}
            onkeydown={() => (menued = false)}
            onclick={() => {
              if (menued) return;
              pick(i);
              play(t.path, paths, i);
            }}
            oncontextmenu={(e) => {
              menued = true;
              pick(i);
              if (!onmenu) return;
              e.preventDefault();
              onmenu(t, i);
            }}
          >
            <span class="num">
              {#if player.state === "playing" && t.path === player.track}<AudioLines size={14} aria-label="Playing" />{:else}{albumView
                  ? (t.track_no ?? i + 1)
                  : i + 1}{/if}
            </span>
            {#each columns as col}
              <span class:cell={!col.num} class:num={col.num} class:id={col.id} class:plays={col.hide === "plays"} class:album={col.hide === "album"} class:when={col.hide === "played"}>{col.text(t)}</span>
            {/each}
          </button>
        </div>
      {/if}
    {/each}
    {#if !shown.length}
      <p class="empty">{empty}</p>
    {/if}
  </div>
</div>

<style>
  .table-wrap {
    position: relative;
  }
  .row-probe {
    position: absolute;
    width: 0;
    height: var(--row-h);
    pointer-events: none;
    visibility: hidden;
  }
  .sort {
    all: unset;
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  /* the arrow hangs right of every label, so no label moves when a column is sorted */
  .sort :global(svg) {
    position: absolute;
    left: calc(100% + 2px);
  }
  .sort:hover {
    color: var(--text);
  }
  .sort:focus-visible {
    outline: 2px solid var(--accent);
  }
  .disc-head {
    display: flex;
    align-items: flex-end;
    box-sizing: border-box;
    height: var(--row-h);
    padding: 0 20px 6px 12px;
    border-bottom: 1px solid var(--rule);
    font-family: var(--font-num);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--faint);
  }
  /* the keyboard's row: a lifted plate, so it reads apart from the hover tint */
  .items .row.sel,
  .items .row.sel:hover {
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--control);
  }
  /* selected and playing at once: accent tint with an accent ring */
  .items .row.sel.active {
    background: var(--accent-tint);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .item {
    display: flex;
  }
  .handle {
    all: unset;
    flex: none;
    display: grid;
    place-items: center;
    width: 1.5rem;
    color: var(--faint);
    cursor: grab;
    /* keep pointer drags from scrolling the list */
    touch-action: none;
    user-select: none;
  }
  .handles {
    padding-left: calc(1.5rem + 6px);
  }
</style>
