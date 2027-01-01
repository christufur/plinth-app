<script lang="ts">
  import { onMount, tick } from "svelte";
  import FileMusic from "@lucide/svelte/icons/file-music";
  import Play from "@lucide/svelte/icons/play";
  import { library, type Track } from "$lib/library.svelte";
  import { stepGrid, visibleRowRange, type AlbumItem, type GridKey } from "$lib/albums";
  import { COVER_COL_GAP, coverGridColumns, hasBothSources, hasLocalTrack } from "$lib/sourceMark";
  import Cover from "$lib/Cover.svelte";
  import { collectionMenu } from "$lib/menu";

  let {
    albums,
    onopen,
    onplay,
    empty = "No albums found. Songs without an album tag only show under Songs.",
    showArtist = true,
    mixedSources,
  }: {
    albums: AlbumItem<Track>[];
    onopen: (album: AlbumItem<Track>) => void;
    onplay: (album: AlbumItem<Track>) => void;
    empty?: string;
    showArtist?: boolean;
    mixedSources?: boolean;
  } = $props();

  const ROW_GAP = 24;
  const COL_GAP = COVER_COL_GAP;
  // Virtualize once there are more than 6 rows so huge libraries (4,000+ albums) stay fast.
  const ROW_WINDOW = 6;
  const OVERSCAN = 2;

  let container = $state<HTMLElement | null>(null);
  let scroller: HTMLElement | null = null;
  let gridWidth = $state(1000);
  let scrollTop = $state(0);
  let viewHeight = $state(800);
  let offsetTop = $state(0);
  let measuredRow = $state(0);

  let showFileMark = $derived(mixedSources ?? hasBothSources(library.tracks));
  let cols = $derived(coverGridColumns(gridWidth));
  let totalRows = $derived(Math.ceil(albums.length / cols));
  // Estimate before first row measurement so initial scroll height is already close.
  let estTile = $derived(Math.max(158, (gridWidth - (cols - 1) * COL_GAP) / cols));
  let rowHeight = $derived(measuredRow > 0 ? measuredRow : Math.round(estTile + 48 + ROW_GAP));

  let virtual = $derived(totalRows > ROW_WINDOW);
  let range = $derived(
    virtual
      ? visibleRowRange(scrollTop, viewHeight, offsetTop, rowHeight, totalRows, OVERSCAN)
      : { firstRow: 0, lastRow: totalRows },
  );
  let visibleRows = $derived.by(() => {
    const out: { rowIndex: number; items: { album: AlbumItem<Track>; index: number }[] }[] = [];
    for (let r = range.firstRow; r < range.lastRow; r++) {
      const start = r * cols;
      const items: { album: AlbumItem<Track>; index: number }[] = [];
      for (let c = 0; c < cols && start + c < albums.length; c++) {
        items.push({ album: albums[start + c], index: start + c });
      }
      if (items.length) out.push({ rowIndex: r, items });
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
      if (h > 0) measuredRow = h + ROW_GAP;
    }
  }

  onMount(() => {
    scroller = container?.closest("main") ?? null;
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

  // Re-measure when the column count or list size changes so row height matches the resized sleeves.
  $effect(() => {
    void cols;
    void albums.length;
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
    if (index < 0 || index >= albums.length || !container) return;
    const targetRow = Math.floor(index / cols);
    if (virtual && scroller && (targetRow < range.firstRow || targetRow >= range.lastRow)) {
      scroller.scrollTop = Math.max(0, offsetTop + targetRow * rowHeight - viewHeight / 3);
      measure();
      await tick();
    }
    const btn = container.querySelector<HTMLElement>(`[data-album-idx="${index}"] .tile-open`);
    btn?.scrollIntoView({ block: "nearest" });
    btn?.focus({ preventScroll: true });
  }

  function onTileKey(e: KeyboardEvent, index: number) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const key = GRID_KEYS[e.key];
    if (!key) return;
    e.preventDefault();
    e.stopPropagation();
    const next = stepGrid(index, albums.length, cols, key);
    if (next !== index) focusIndex(next);
  }
</script>

<div
  class="album-grid"
  role="grid"
  aria-label="Albums"
  bind:this={container}
  style:--grid-cols={cols}
  style:padding-top="{range.firstRow * rowHeight}px"
  style:padding-bottom="{Math.max(0, totalRows - range.lastRow) * rowHeight}px"
>
  {#each visibleRows as row (row.rowIndex)}
    <div class="album-row" role="row">
      {#each row.items as { album, index } (album.key)}
        {@const localFile = showFileMark && hasLocalTrack(album.tracks)}
        <div
          class="tile"
          role="gridcell"
          tabindex="-1"
          data-album-idx={index}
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
              onclick={() => onplay(album)}
              onkeydown={(e) => onTileKey(e, index)}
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
            onclick={() => onopen(album)}
            onkeydown={(e) => onTileKey(e, index)}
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
                    <span class="num">{album.trackCount}</span>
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
      {/each}
    </div>
  {:else}
    <p class="empty">{empty}</p>
  {/each}
</div>

<style>
  .album-grid {
    display: flex;
    flex-direction: column;
    gap: 24px;
    min-width: 0;
  }
  .album-row {
    display: grid;
    grid-template-columns: repeat(var(--grid-cols, 5), minmax(0, 1fr));
    column-gap: 18px;
    min-width: 0;
  }
  .tile {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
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
  .tile:has(.tile-open:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .album-title {
    margin-top: 9px;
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
    gap: 5px;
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
  .album-year {
    flex: none;
    font-family: var(--font-num);
    font-variant-numeric: tabular-nums;
    font-size: 11.5px;
    color: var(--faint);
  }
  .tile-play {
    position: absolute;
    right: 10px;
    bottom: 10px;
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
    transition: opacity 160ms ease, transform 160ms ease;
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
    transform: scale(0.96);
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
    .tile-play:active {
      transform: none;
    }
  }
</style>
