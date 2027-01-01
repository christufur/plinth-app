<script module lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  // the selected rows of each list, kept across view changes. `path` is the lead row's; `of` is the list
  // they were picked in, set only where row keys are row numbers and so go stale when the list changes
  const picked = new SvelteMap<string, Sel & { path: string; of: string[] | null }>();
</script>

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { player, play, toggle, fmt } from "$lib/player.svelte";
  import { artistOf, library, sortBy, type Track } from "$lib/library.svelte";
  import { buildTrackEntries } from "$lib/albums";
  import { formatRelativeTime } from "$lib/history";
  import { history, lastPlayedOf, playCountOf } from "$lib/history.svelte";
  import { favorites, toggleFavorite } from "$lib/playlists.svelte";
  import { isApple } from "$lib/source";
  import { hasBothSources } from "$lib/sourceMark";
  import { reorder } from "$lib/reorder";
  import { allSel, clickSel, noSel, oneSel, selectedRows, stepSel, type Sel, type StepKey } from "$lib/selection";
  import { dragSongs } from "$lib/drag";
  import Cover from "$lib/Cover.svelte";
  import AudioLines from "@lucide/svelte/icons/audio-lines";
  import GripVertical from "@lucide/svelte/icons/grip-vertical";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import FileMusic from "@lucide/svelte/icons/file-music";
  import Heart from "@lucide/svelte/icons/heart";
  import Pause from "@lucide/svelte/icons/pause";
  import Play from "@lucide/svelte/icons/play";

  let {
    tracks,
    empty = "No songs.",
    emptyTitle,
    emptyHint,
    emptyAction,
    onmenu,
    onmove,
    albumView = false,
    showPlayed = false,
    listKey,
    mixedSources,
  }: {
    tracks: Track[];
    // which list this is, so each keeps its own selected row
    listKey: string;
    empty?: string;
    emptyTitle?: string;
    emptyHint?: string;
    emptyAction?: { label: string; onclick: () => void };
    // `selected` and `rows` are the songs the menu acts on: the whole selection when `t` is part of it
    onmenu?: (t: Track, index: number, selected: Track[], rows: number[]) => void;
    // set = playlist: ≡ handles, row numbers
    onmove?: (from: number, to: number) => void;
    // set = single album: tag track numbers, no covers, no artist/album columns (both are in the title)
    albumView?: boolean;
    // Recents: when the song was last played
    showPlayed?: boolean;
    mixedSources?: boolean;
  } = $props();

  let showFileMark = $derived(mixedSources ?? hasBothSources(library.tracks));
  let favs = $derived(favorites());

  // each column carries its own label, sort key and cell text, so dropping one leaves the header and
  // the rows in step: they both walk this same array
  type Column = {
    label: string;
    sort: (t: Track) => string | number | null;
    text: (t: Track) => string | number;
    num?: boolean;
    // the title column keeps the full ink and leads with the 36px cover outside album pages
    id?: boolean;
    // artist column carries the local-file mark when both sources exist
    isArtist?: boolean;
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
      { label: "Artist", sort: (t) => t.artist ?? artistOf(t), text: (t) => t.artist ?? artistOf(t), isArtist: true },
      { label: "Album", sort: (t) => t.album, text: (t) => t.album ?? "", hide: "album" },
      {
        label: "Plays",
        sort: (t) => playCountOf(t.path),
        text: (t) => playCountOf(t.path) || "",
        num: true,
        inAlbum: true,
        hide: "plays",
      },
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
      { label: "Year", sort: (t) => t.year, text: (t) => t.year ?? "", num: true, inAlbum: true },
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
  const trailingWidths = $derived.by(() => {
    const out: string[] = [];
    if (!hidePlays) out.push("3.5rem");
    if (showPlayed) out.push("6.25rem");
    out.push("4rem", "4rem");
    if (onmenu) out.push("2rem");
    return out;
  });
  const tableCols = $derived.by(() => {
    const trail = trailingWidths.join(" ");
    if (albumView) return `2.25rem 1fr 2rem ${trail}`;
    const album = hideAlbum ? "" : " 1.4fr";
    return `2.25rem 3fr 2fr${album} 2rem ${trail}`;
  });
  // aligns the sibling heart button directly over the fav-col grid track without nesting interactive controls
  const favRight = $derived(`calc(12px + ${trailingWidths.join(" + ")} + ${trailingWidths.length * 8}px)`);

  let sort = $state<{ col: string; dir: "asc" | "desc" } | null>(null);
  // one table is reused from album to album and playlist to playlist; neither sort nor selection follows
  let shownKey = untrack(() => listKey);
  $effect.pre(() => {
    const key = listKey;
    untrack(() => {
      if (key === shownKey) return;
      sort = null;
      picked.delete(shownKey);
      picked.delete(key);
      shownKey = key;
    });
  });
  // first click ascending, second descending, third back to the list's own order.
  // keyed by label, not index: the album view drops columns, so an index would point at a different
  // column after a drill-in changes the list
  function sortOn(col: string) {
    if (sort?.col !== col) sort = { col, dir: "asc" };
    else sort = sort.dir === "asc" ? { col, dir: "desc" } : null;
  }
  // a playlist's order is its drag order and an album's is the record's, so neither sorts
  let fixed = $derived(albumView || !!onmove);
  let sortCol = $derived(columns.find((c) => c.label === sort?.col));
  let shown = $derived(sortCol && !fixed ? sortBy(tracks, sortCol.sort, sort!.dir) : tracks);
  let paths = $derived(shown.map((t) => t.path));
  let entries = $derived(buildTrackEntries(shown, albumView && !onmove, !!onmove));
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

  let order = $derived(entries.flatMap((e) => (e.kind === "track" ? [e.key] : [])));
  let saved = $derived(picked.get(listKey));
  // a playlist changed under a selection made by row number: only the lead song is still known
  let sel = $derived.by((): Sel => {
    if (!saved) return noSel();
    if (!saved.of || (saved.of.length === paths.length && saved.of.every((p, i) => p === paths[i]))) return saved;
    const at = paths.indexOf(saved.path);
    return at < 0 ? noSel() : oneSel(order[at]);
  });
  // the row the keys move; -1 until one is picked or once its track is gone
  let selIdx = $derived(sel.lead === null ? -1 : order.indexOf(sel.lead));
  function choose(next: Sel) {
    const at = next.lead === null ? -1 : order.indexOf(next.lead);
    picked.set(listKey, { ...next, path: shown[at]?.path ?? "", of: onmove ? paths : null });
  }
  const pick = (i: number) => choose(oneSel(order[i]));
  function playRow(i: number) {
    const path = shown[i].path;
    if (path === player.track && (player.state === "playing" || player.state === "paused")) toggle();
    else play(path, paths, i);
  }
  // a right-click or the ⋯ button on a selected row acts on the whole selection, else on that row only
  function openMenu(t: Track, i: number) {
    if (!sel.keys.has(order[i])) pick(i);
    const rows = selectedRows(sel.keys, order);
    onmenu?.(t, i, rows.map((k) => shown[k]), rows);
  }
  // an unselected row is dragged by itself
  const dragged = (i: number) => (sel.keys.has(order[i]) ? selectedRows(sel.keys, order) : [i]).map((k) => shown[k].path);
  // the table had the last press: WebKit does not focus a clicked button, and a long list drops rows
  let active = false;
  let wrap = $state<HTMLElement>();
  let rows = $state<HTMLElement>();
  let probe = $state<HTMLElement>();

  // only the rows near the screen are in the page: 50k rows of buttons would freeze every keystroke.
  // Rows are one fixed height (--table-row-h, derived from --row-h), so the scroll offset says which ones those are.
  // shorter lists render whole, so drag and focus stay plain
  const WINDOW = 200;
  // rows kept above and below the screen, so a fast scroll never shows a gap
  const EXTRA = 30;
  let scroller: HTMLElement | null = null;
  let view = $state({ top: 0, height: 1000, offset: 0, row: 48 });
  function measure() {
    if (!rows || !scroller) return;
    const wrapW = wrap?.clientWidth ?? scroller.clientWidth;
    if (wrapW > 0) {
      hidePlays = wrapW < 660;
      hideAlbum = wrapW < 540;
    }
    const box = scroller.getBoundingClientRect();
    const probeH = probe?.getBoundingClientRect().height ?? 0;
    const fallbackH = albumView ? 36 : 48;
    const rowH = probeH > 0 ? probeH : rows.querySelector<HTMLElement>("[data-item]")?.offsetHeight || fallbackH;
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
    scroller = rows?.closest<HTMLElement>("[data-scroller], main") ?? null;
    measure();
    scroller?.addEventListener("scroll", measure, { passive: true });
    // observe the row-height probe alongside the scroller so live theme/density/panel changes re-measure immediately
    const resized = new ResizeObserver(measure);
    if (wrap) resized.observe(wrap);
    if (scroller) resized.observe(scroller);
    if (probe) resized.observe(probe);
    // coming back to a list: bring its selected row into view
    reveal(selIdx);
    return () => {
      scroller?.removeEventListener("scroll", measure);
      resized.disconnect();
    };
  });

  $effect(() => {
    void entries.length;
    void albumView;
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
  // ⌘/Ctrl+A, Shift+↑/↓ and Esc act on the selection. Capture phase, so they win over volume and Back
  function onselkey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    // during a drag Esc only cancels the drag (drag.ts)
    if (document.documentElement.classList.contains("dragging")) return;
    if (e.altKey || el.tagName === "INPUT" || el.isContentEditable || el.closest("dialog")) return;
    const here = !!wrap?.contains(el) || (el === document.body && active);
    const mod = e.metaKey || e.ctrlKey;
    if (here && mod && !e.shiftKey && e.key.toLowerCase() === "a") choose(allSel(order, sel.lead));
    else if (here && !mod && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && selIdx >= 0) {
      const at = stepSel(selIdx, order.length, steps[e.key]);
      choose(clickSel(sel, order, order[at], true, false));
      reveal(at, true);
    } else if (e.key === "Escape" && sel.keys.size && (here || el === document.body)) choose(noSel());
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  // window-level like the player's own keys: ←/→ seek and Shift+↑/↓ set volume, so plain ↑/↓ walk the list
  function onkey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    // ⌘F, Shift+↑/↓ volume, Alt+↑/↓ reorder
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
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

  let textCols = $derived(columns.filter((c) => !c.num));
  let numCols = $derived(columns.filter((c) => c.num));
</script>

<svelte:window
  onkeydown={onkey}
  onkeydowncapture={onselkey}
  onpointerdowncapture={(e) => (active = !!wrap?.contains(e.target as Node))}
/>

<div class="table-wrap" class:album={albumView} bind:this={wrap}>
  <!-- invisible probe sized to --table-row-h so theme/density/albumView changes fire ResizeObserver -->
  <div class="row-probe" aria-hidden="true" bind:this={probe}></div>
  {#if tracks.length}
    <div class="row head" class:handles={onmove} class:played={showPlayed} class:album={albumView} style:--cols={tableCols}>
      <span class="num index-col">#</span>
      {#each textCols as col (col.label)}
        {#if fixed}
          <span class:album={col.hide === "album"}>{col.label}</span>
        {:else}
          <span class:album={col.hide === "album"} role="columnheader" aria-sort={sort?.col === col.label ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
            <button type="button" class="sort" onclick={() => sortOn(col.label)}>
              {col.label}
              {#if sort?.col === col.label}{#if sort.dir === "asc"}<ArrowUp size={12} />{:else}<ArrowDown size={12} />{/if}{/if}
            </button>
          </span>
        {/if}
      {/each}
      <span class="fav-slot" aria-hidden="true"></span>
      {#each numCols as col (col.label)}
        {#if fixed}
          <span class="num" class:plays={col.hide === "plays"} class:when={col.hide === "played"}>{col.label}</span>
        {:else}
          <span class="num" class:plays={col.hide === "plays"} class:when={col.hide === "played"} role="columnheader" aria-sort={sort?.col === col.label ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
            <button type="button" class="sort num" onclick={() => sortOn(col.label)}>
              {col.label}
              {#if sort?.col === col.label}{#if sort.dir === "asc"}<ArrowUp size={12} />{:else}<ArrowDown size={12} />{/if}{/if}
            </button>
          </span>
        {/if}
      {/each}
      {#if onmenu}
        <span class="menu-slot" aria-hidden="true"></span>
      {/if}
    </div>
  {/if}
  <!-- keyed by index on playlists: a playlist can hold the same path twice -->
  <div
    class="items"
    role="listbox"
    tabindex="-1"
    aria-label="Songs"
    aria-multiselectable="true"
    ondragstart={(e) => e.preventDefault()}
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
        {@const isCurrent = t.path === player.track}
        {@const isPlaying = isCurrent && player.state === "playing"}
        {@const isFav = favs.has(t.path)}
        {@const isSel = sel.keys.has(entry.key)}
        <div
          class="item"
          role="presentation"
          data-item={i}
          oncontextmenu={(e) => {
            menued = true;
            if (!onmenu) return;
            e.preventDefault();
            openMenu(t, i);
          }}
        >
          {#if onmove}
            <button type="button" class="handle" aria-label="Move {t.title} (Alt+Up/Down)" use:reorder={{ index: i, count: tracks.length, onmove }}
              ><GripVertical size={16} /></button
            >
          {/if}
          <button
            type="button"
            class="row"
            class:active={isCurrent}
            class:sel={isSel}
            class:played={showPlayed}
            class:album={albumView}
            role="option"
            aria-selected={isSel}
            style:--cols={tableCols}
            onpointerdown={(e) => {
              menued = e.button !== 0;
              if (e.button === 0 && e.pointerType !== "touch") dragSongs(e, () => dragged(i));
            }}
            onkeydown={() => (menued = false)}
            onclick={(e) => {
              if (menued) return;
              // WebKit does not focus a clicked button, and ⌘A and Shift+↑/↓ need the table to have it
              e.currentTarget.focus({ preventScroll: true });
              const mod = e.metaKey || e.ctrlKey;
              const plain = !mod && !e.shiftKey;
              choose(clickSel(sel, order, entry.key, e.shiftKey, mod));
              // Enter (detail 0) and the ▶ in the number column play at once
              if (plain && (e.detail === 0 || (e.target as Element).closest(".index-col"))) playRow(i);
            }}
            ondblclick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !(e.target as Element).closest(".index-col")) playRow(i);
            }}
          >
            <span class="num index-col">
              <span class="idx-rest">
                {#if isPlaying}
                  <AudioLines size={14} aria-label="Playing" />
                {:else}
                  {albumView ? (t.track_no ?? i + 1) : i + 1}
                {/if}
              </span>
              <span class="idx-hover" aria-hidden="true">
                {#if isPlaying}
                  <Pause size={14} fill="currentColor" />
                {:else}
                  <Play size={13} fill="currentColor" />
                {/if}
              </span>
            </span>
            {#each textCols as col (col.label)}
              {#if col.id && !albumView}
                <span class="cell title-cell">
                  <span class="row-cover">
                    <Cover path={t.path} iconSize={16} />
                  </span>
                  <span class="cell-text id">{col.text(t)}</span>
                </span>
              {:else if col.isArtist && showFileMark && !isApple(t.path)}
                <span class="cell artist-cell">
                  <span class="file-mark" title="From your files">
                    <FileMusic size={12} aria-hidden="true" />
                  </span>
                  <span class="cell-text">{col.text(t)}</span>
                </span>
              {:else}
                <span class="cell" class:id={col.id} class:album={col.hide === "album"}>{col.text(t)}</span>
              {/if}
            {/each}
            <span class="fav-slot" aria-hidden="true"></span>
            {#each numCols as col (col.label)}
              <span class="num" class:plays={col.hide === "plays"} class:when={col.hide === "played"}>{col.text(t)}</span>
            {/each}
            {#if onmenu}
              <span class="menu-slot" aria-hidden="true"></span>
            {/if}
          </button>
          <button
            type="button"
            class="row-action fav-btn"
            class:is-fav={isFav}
            tabindex="-1"
            style:right={favRight}
            aria-label={isFav ? `Remove ${t.title} from Favorites` : `Add ${t.title} to Favorites`}
            aria-pressed={isFav}
            data-fav
            onclick={() => toggleFavorite(t.path)}
          >
            <Heart size={14} fill={isFav ? "currentColor" : "none"} aria-hidden="true" />
          </button>
          {#if onmenu}
            <button
              type="button"
              class="row-action menu-btn"
              tabindex="-1"
              aria-label="More actions for {t.title}"
              onclick={() => openMenu(t, i)}
            >
              <Ellipsis size={15} aria-hidden="true" />
            </button>
          {/if}
        </div>
      {/if}
    {/each}
    {#if !shown.length}
      {#if emptyTitle}
        <div class="empty-state">
          <p class="empty-title">{emptyTitle}</p>
          {#if emptyHint}<p class="empty-hint">{emptyHint}</p>{/if}
          {#if emptyAction}
            <button type="button" class="btn empty-cta" onclick={emptyAction.onclick}>{emptyAction.label}</button>
          {/if}
        </div>
      {:else}
        <p class="empty">{empty}</p>
      {/if}
    {/if}
  </div>
</div>

<style>
  .table-wrap {
    position: relative;
    /* 48 px with cover in default density (--row-h: 36px); compact themes scale down proportionally */
    --table-row-h: calc(var(--row-h) + 12px);
    --row-cover: min(36px, calc(var(--table-row-h) - 8px));
  }
  .table-wrap.album {
    /* without a cover, but with air between the hairlines; compact themes scale with --row-h */
    --table-row-h: calc(var(--row-h) + 4px);
  }
  .row-probe {
    position: absolute;
    width: 0;
    height: var(--table-row-h);
    pointer-events: none;
    visibility: hidden;
  }
  .head {
    padding: 0 12px 4px 12px;
    font-family: var(--font);
    border-bottom: none;
  }
  .items .row {
    flex: 1;
    min-width: 0;
    height: var(--table-row-h);
    min-height: var(--table-row-h);
    padding: 0 12px;
    user-select: none;
    -webkit-user-select: none;
  }
  .items .row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* table numbers use the body font with tabular digits, weight 400 */
  .table-wrap .num {
    font-family: var(--font);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }
  .index-col {
    display: grid;
    align-items: center;
    justify-items: center;
    text-align: center;
  }
  .idx-rest,
  .idx-hover {
    grid-area: 1 / 1;
    display: grid;
    place-items: center;
    transition: opacity 150ms ease-out;
  }
  .idx-hover {
    opacity: 0;
    color: var(--text);
  }
  .items .row.active .idx-hover {
    color: var(--accent);
  }
  .item:hover .idx-rest,
  .item:focus-within .idx-rest {
    opacity: 0;
  }
  .item:hover .idx-hover,
  .item:focus-within .idx-hover {
    opacity: 1;
  }
  .item:hover > .row {
    background: var(--surface);
  }
  .items .row.active,
  .item:hover > .row.active {
    background: var(--accent-tint);
  }
  /* album pages read like a sleeve: hairlines between songs, quiet numbers and times */
  .album .items .row {
    border-radius: 0;
  }
  .album .item + .item {
    border-top: 1px solid var(--rule);
  }
  .album .items .row .num {
    color: var(--muted);
  }
  .album .items .row .id {
    font-weight: 500;
  }
  .album .items .row.active .num:first-child,
  .album .items .row.active .id {
    color: var(--accent);
    font-weight: 600;
  }
  .title-cell {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .row-cover {
    width: var(--row-cover);
    height: var(--row-cover);
    flex: none;
    --cover-radius: var(--radius-small);
  }
  .artist-cell {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .cell-text {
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
  .fav-slot,
  .menu-slot {
    width: 2rem;
    flex: none;
  }
  .sort {
    all: unset;
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font);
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
    outline-offset: 2px;
  }
  .disc-head {
    display: flex;
    align-items: flex-end;
    box-sizing: border-box;
    height: var(--table-row-h);
    padding: 0 12px 6px 12px;
    font-family: var(--font);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--faint);
  }
  /* the keyboard's row: a lifted plate with a border, so it reads apart from hover without colour alone */
  .items .row.sel,
  .item:hover > .row.sel {
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--control);
  }
  /* selected and playing at once: accent tint with an accent ring */
  .items .row.sel.active,
  .item:hover > .row.sel.active {
    background: var(--accent-tint);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .item {
    position: relative;
    display: flex;
    align-items: center;
  }
  .handle {
    all: unset;
    flex: none;
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: var(--table-row-h);
    color: var(--faint);
    cursor: grab;
    opacity: 0;
    transition: opacity 150ms ease-out;
    /* keep pointer drags from scrolling the list */
    touch-action: none;
    user-select: none;
  }
  .item:hover .handle,
  .item:focus-within .handle,
  .handle:active,
  .handle:focus-visible {
    opacity: 1;
  }
  .handle:hover {
    color: var(--text);
  }
  .handle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: var(--radius-small);
  }
  .handles {
    padding-left: calc(1.5rem + 12px);
  }
  .row-action {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: none;
    color: var(--muted);
    cursor: pointer;
    opacity: 0;
    transition: opacity 150ms ease-out, transform 150ms ease-out;
  }
  .menu-btn {
    right: 12px;
  }
  .fav-btn.is-fav {
    opacity: 1;
    color: var(--accent);
  }
  .item:hover .row-action,
  .item:focus-within .row-action {
    opacity: 1;
  }
  .row-action:hover {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }
  .fav-btn.is-fav:hover {
    color: var(--accent);
  }
  .row-action:active {
    transform: translateY(-50%) scale(0.97);
  }
  .row-action:focus-visible {
    opacity: 1;
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 24px 12px;
  }
  .empty-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
  }
  .empty-hint {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  .empty-cta {
    margin-top: 4px;
    height: 36px;
    transition: transform 150ms ease-out, opacity 150ms ease-out;
  }
  .empty-cta:active:not(:disabled) {
    transform: scale(0.97);
  }
  @media (hover: none) {
    .handle,
    .row-action {
      opacity: 1;
    }
    .item:hover .idx-rest {
      opacity: 1;
    }
    .item:hover .idx-hover {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .idx-rest,
    .idx-hover,
    .handle,
    .row-action,
    .empty-cta {
      transition: none;
    }
    .row-action:active {
      transform: translateY(-50%);
    }
    .empty-cta:active:not(:disabled) {
      transform: none;
    }
  }
</style>
