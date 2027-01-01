<script lang="ts" generics="T = AlbumItem<Track>">
  import { onMount, tick, type Snippet } from "svelte";
  import FileMusic from "@lucide/svelte/icons/file-music";
  import Play from "@lucide/svelte/icons/play";
  import { library, type Track } from "$lib/library.svelte";
  import { stepGrid, visibleRowRange, type AlbumItem, type GridKey } from "$lib/albums";
  import { COVER_COL_GAP, MIN_COVER_TILE, coverGridColumns, hasBothSources, hasLocalTrack } from "$lib/sourceMark";
  import Cover from "$lib/Cover.svelte";
  import { collectionMenu } from "$lib/menu";

  let {
    albums = [],
    items,
    key,
    tile,
    label = "Albums",
    minTile = MIN_COVER_TILE,
    colGap = COVER_COL_GAP,
    rowGap = 24,
    estRowHeight,
    onopen,
    onplay,
    onmenu,
    empty = "No albums found. Songs without an album tag only show under Songs.",
    emptyTitle,
    emptyHint,
    emptyAction,
    showArtist = true,
    mixedSources,
  }: {
    albums?: AlbumItem<Track>[];
    items?: T[];
    key?: (item: T, index: number) => string;
    tile?: Snippet<[T, number, (e: KeyboardEvent) => void]>;
    label?: string;
    minTile?: number;
    colGap?: number;
    rowGap?: number;
    estRowHeight?: number;
    onopen?: (album: AlbumItem<Track>) => void;
    onplay?: (album: AlbumItem<Track>) => void;
    onmenu?: (item: T, index: number) => void;
    empty?: string;
    emptyTitle?: string;
    emptyHint?: string;
    emptyAction?: { label: string; onclick: () => void };
    showArtist?: boolean;
    mixedSources?: boolean;
  } = $props();

  // Virtualize once there are more than 6 rows so huge libraries (4,000+ albums/artists) stay fast.
  const ROW_WINDOW = 6;
  const OVERSCAN = 2;

  let container = $state<HTMLElement | null>(null);
  let scroller: HTMLElement | null = null;
  let gridWidth = $state(1000);
  let scrollTop = $state(0);
  let viewHeight = $state(800);
  let offsetTop = $state(0);
  let measuredRow = $state(0);

  let custom = $derived(items !== undefined && tile !== undefined);
  let list = $derived((items ?? albums) as T[]);
  let showFileMark = $derived(mixedSources ?? hasBothSources(library.tracks));
  let cols = $derived(coverGridColumns(gridWidth, minTile, colGap));
  let totalRows = $derived(Math.ceil(list.length / cols));
  // Estimate before first row measurement so initial scroll height is already close.
  let estTile = $derived(Math.max(minTile, (gridWidth - (cols - 1) * colGap) / cols));
  let rowHeight = $derived(measuredRow > 0 ? measuredRow : Math.round((estRowHeight ?? estTile + 48) + rowGap));

  let virtual = $derived(totalRows > ROW_WINDOW);
  let range = $derived(
    virtual
      ? visibleRowRange(scrollTop, viewHeight, offsetTop, rowHeight, totalRows, OVERSCAN)
      : { firstRow: 0, lastRow: totalRows },
  );
  let visibleRows = $derived.by(() => {
    const out: { rowIndex: number; items: { item: T; index: number; key: string }[] }[] = [];
    for (let r = range.firstRow; r < range.lastRow; r++) {
      const start = r * cols;
      const rowItems: { item: T; index: number; key: string }[] = [];
      for (let c = 0; c < cols && start + c < list.length; c++) {
        const index = start + c;
        const item = list[index];
        const k = key ? key(item, index) : ((item as unknown as AlbumItem<Track>).key ?? String(index));
        rowItems.push({ item, index, key: k });
      }
      if (rowItems.length) out.push({ rowIndex: r, items: rowItems });
    }
    return out;
  });

  function measure() {
    if (!container) return;
    const w = container.clientWidth;
    if (w > 0) gridWidth = w;
    if (scroller) {
      const sBox = scroller.getBoundingClientRect();
      const cBox = container.getBoundingClientRect();
      scrollTop = scroller.scrollTop;
      viewHeight = scroller.clientHeight;
      offsetTop = cBox.top - sBox.top + scroller.scrollTop;
    }
    const sample = container.querySelector<HTMLElement>(".album-row");
    if (sample) {
      const h = sample.offsetHeight;
      if (h > 0) measuredRow = h + rowGap;
    }
  }

  onMount(() => {
    scroller = container?.closest<HTMLElement>("[data-scroller], main") ?? null;
    measure();
    scroller?.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    if (container) ro.observe(container);
    if (scroller) ro.observe(scroller);
    return () => {
      scroller?.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  });

  // Re-measure when the column count, sizing, or list size changes so row height matches the resized tiles.
  $effect(() => {
    void cols;
    void list.length;
    void minTile;
    void rowGap;
    measuredRow = 0;
    tick().then(measure);
  });

  const GRID_KEYS: Record<string, GridKey> = {
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    Home: "Home",
    End: "End",
  };

  async function focusIndex(index: number) {
    if (index < 0 || index >= list.length || !container) return;
    const targetRow = Math.floor(index / cols);
    if (virtual && scroller && (targetRow < range.firstRow || targetRow >= range.lastRow)) {
      scroller.scrollTop = Math.max(0, offsetTop + targetRow * rowHeight - viewHeight / 3);
      measure();
      await tick();
    }
    const btn = container.querySelector<HTMLElement>(`[data-grid-idx="${index}"] .tile-open`);
    btn?.scrollIntoView({ block: "nearest" });
    btn?.focus({ preventScroll: true });
  }

  function onTileKey(e: KeyboardEvent, index: number) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const k = GRID_KEYS[e.key];
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    const next = stepGrid(index, list.length, cols, k);
    if (next !== index) focusIndex(next);
  }
</script>

<div
  class="album-grid"
  role="grid"
  aria-label={label}
  bind:this={container}
  style:--grid-cols={cols}
  style:--grid-col-gap="{colGap}px"
  style:--grid-row-gap="{rowGap}px"
  style:padding-top="{range.firstRow * rowHeight}px"
  style:padding-bottom="{Math.max(0, totalRows - range.lastRow) * rowHeight}px"
>
  {#each visibleRows as row (row.rowIndex)}
    <div class="album-row" role="row">
      {#each row.items as entry (entry.key)}
        {#if custom && tile}
          <div
            class="tile"
            role="gridcell"
            tabindex="-1"
            data-grid-idx={entry.index}
            oncontextmenu={(e) => {
              if (!onmenu) return;
              e.preventDefault();
              onmenu(entry.item, entry.index);
            }}
          >
            {@render tile(entry.item, entry.index, (e) => onTileKey(e, entry.index))}
          </div>
        {:else}
          {@const album = entry.item as unknown as AlbumItem<Track>}
          {@const localFile = showFileMark && hasLocalTrack(album.tracks)}
          <div
            class="tile"
            role="gridcell"
            tabindex="-1"
            data-grid-idx={entry.index}
            data-album-idx={entry.index}
            oncontextmenu={(e) => {
              e.preventDefault();
              if (onmenu) onmenu(entry.item, entry.index);
              else collectionMenu({ kind: "album", id: album.key }, album.tracks.map((t) => t.path));
            }}
          >
            <div class="cover-frame">
              <Cover path={album.coverPath} />
              <button
                type="button"
                class="tile-play"
                aria-label={`Play ${album.title}`}
                onclick={() => onplay?.(album)}
                onkeydown={(e) => onTileKey(e, entry.index)}
              >
                <Play size={15} fill="currentColor" aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              class="tile-open"
              aria-label={showArtist
                ? `${album.title}, ${album.artist}${album.year ? `, ${album.year}` : ""}`
                : `${album.title}${album.year ? `, ${album.year}` : ""}`}
              onclick={() => onopen?.(album)}
              onkeydown={(e) => onTileKey(e, entry.index)}
            >
              <span class="album-title">{album.title}</span>
              <span class="album-meta">
                <span class="album-artist">
                  {#if localFile}
                    <span class="file-mark" title="From your files">
                      <FileMusic size={12} aria-hidden="true" />
                    </span>
                  {/if}
                  <span class="artist-text">
                    {#if showArtist}
                      {album.artist}
                    {:else}
                      <span class="stat">{album.trackCount}</span>
                      {album.trackCount === 1 ? "song" : "songs"}
                    {/if}
                  </span>
                </span>
                {#if album.year}
                  <span class="album-year">{album.year}</span>
                {/if}
              </span>
            </button>
          </div>
        {/if}
      {/each}
    </div>
  {:else}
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
  {/each}
</div>

<style>
  .album-grid {
    display: flex;
    flex-direction: column;
    gap: var(--grid-row-gap, 24px);
    min-width: 0;
  }
  .album-row {
    display: grid;
    grid-template-columns: repeat(var(--grid-cols, 5), minmax(0, 1fr));
    column-gap: var(--grid-col-gap, 18px);
    min-width: 0;
  }
  .tile {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    border-radius: calc(var(--radius-row) * 1.125);
    transition: transform 160ms ease-out;
  }
  /* genre tiles have their own hover; cover tiles lift */
  .tile:has(.cover-frame):hover {
    transform: translateY(-3px);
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
    cursor: pointer;
    border-radius: calc(var(--radius-row) * 1.125);
  }
  /* stretches click target over the cover without nesting the play button inside another button */
  .tile-open::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .tile-open:focus-visible {
    outline: none;
  }
  .tile:has(:global(.tile-open:focus-visible)) {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .album-title {
    margin-top: 8px;
    font-size: 13.5px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .album-meta {
    margin-top: 2px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12.5px;
    line-height: 1.35;
    color: var(--muted);
    min-width: 0;
  }
  .album-artist {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
  }
  .artist-text {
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
  .album-year,
  .stat {
    font-family: var(--font);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }
  .album-year {
    flex: none;
    font-size: 12px;
    color: var(--faint);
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
    /* subtle scrim behind the play button on top of bright cover art */
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    cursor: pointer;
    opacity: 0;
    transform: translateY(4px);
    transition: opacity 150ms ease-out, transform 150ms ease-out;
  }
  .tile-play :global(svg) {
    /* optical centering for play triangle */
    transform: translateX(1px);
  }
  .tile:hover .tile-play,
  .tile:focus-within .tile-play {
    opacity: 1;
    transform: translateY(0);
  }
  .tile-play:hover {
    opacity: 0.92;
  }
  .tile-play:active {
    transform: scale(0.97);
  }
  .tile-play:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 24px 0;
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
    .tile-play {
      opacity: 1;
      transform: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .tile,
    .tile:has(.cover-frame):hover,
    .tile-play,
    .empty-cta {
      transition: none;
      transform: none;
    }
    .tile-play:active,
    .empty-cta:active:not(:disabled) {
      transform: none;
    }
  }
</style>
