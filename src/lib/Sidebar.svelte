<script module lang="ts">
  export type PinItem = { key: string; kind: "album" | "artist" | "genre" | "playlist"; label: string; cover?: string };
</script>

<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { edgesY } from "$lib/shelf";
  import House from "@lucide/svelte/icons/house";
  import Sparkles from "@lucide/svelte/icons/sparkles";
  import Clock from "@lucide/svelte/icons/clock";
  import Disc3 from "@lucide/svelte/icons/disc-3";
  import MicVocal from "@lucide/svelte/icons/mic-vocal";
  import Music from "@lucide/svelte/icons/music";
  import ListMusic from "@lucide/svelte/icons/list-music";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Plus from "@lucide/svelte/icons/plus";
  import Guitar from "@lucide/svelte/icons/guitar";
  import Heart from "@lucide/svelte/icons/heart";
  import { Menu } from "@tauri-apps/api/menu";
  import PanelLeft from "@lucide/svelte/icons/panel-left";
  import Settings from "@lucide/svelte/icons/settings";
  import Cover from "$lib/Cover.svelte";
  import { reorder } from "$lib/reorder";
  import { LIBRARY_ROWS, SIDEBAR_W, mergeRows, moveRow, shownRows, sidebarWidth, type RowId, type Rows } from "$lib/sidebarRows";
  import { artistPhoto } from "$lib/artistPhoto.svelte";
  import { apple } from "$lib/apple.svelte";
  import { sourceLine } from "$lib/sourceLine";
  import { sourceNow, type NavView } from "$lib/nav.svelte";
  import type { Playlist } from "$lib/playlists.svelte";
  import { dropFor } from "$lib/drag";

  let {
    pins,
    onopenpin,
    onpinmenu,
    onmovepin,
    onplaylistmenu,
    view,
    activePlaylistId,
    nowPlaying,
    playlists,
    playlistsError,
    coverPathOf,
    folders,
    onnavigate,
    onopenplaylist,
    onadd,
    onsettings,
  }: {
    pins: PinItem[];
    onopenpin: (i: number) => void;
    onpinmenu: (i: number) => void;
    onmovepin: (from: number, to: number) => void;
    onplaylistmenu: (p: Playlist) => void;
    view: NavView;
    activePlaylistId?: string;
    nowPlaying: boolean;
    playlists: Playlist[];
    playlistsError: string | null;
    // the song whose cover stands for a playlist
    coverPathOf: (p: Playlist) => string | undefined;
    folders: string[];
    onnavigate: (v: NavView) => void;
    onopenplaylist: (id: string) => void;
    onadd: () => void;
    onsettings: () => void;
  } = $props();

  // a drag ends in a click too: moved more than a few pixels, it was a drag
  let downY = 0;
  const dragged = (e: MouseEvent) => e.detail > 0 && Math.abs(e.clientY - downY) > 6;

  const narrow = new MediaQuery("max-width: 999px");
  let chosen = $state(localStorage.getItem("sidebarFolded") === "1");
  let folded = $derived(narrow.current || chosen);
  function fold() {
    chosen = !chosen;
    localStorage.setItem("sidebarFolded", chosen ? "1" : "0");
  }

  let width = $state(sidebarWidth(localStorage.getItem("sidebarW")));
  function setWidth(v: number, keep = true) {
    width = sidebarWidth(v);
    if (keep) localStorage.setItem("sidebarW", String(width));
  }
  function resizeKey(e: KeyboardEvent) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    // the arrows are seek keys at window level
    e.stopPropagation();
    setWidth(width + (e.key === "ArrowLeft" ? -10 : 10));
  }

  // macOS draws its window buttons over the top left corner, which the narrow rail would sit under
  const mac = navigator.userAgent.includes("Macintosh");
  let fullscreen = $state(false);
  $effect(() => {
    if (!mac) return;
    const read = async () => (fullscreen = await getCurrentWindow().isFullscreen().catch(() => false));
    void read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  });

  let listOpen = $state(localStorage.getItem("playlistsOpen") === "1");
  function toggleList() {
    listOpen = !listOpen;
    localStorage.setItem("playlistsOpen", listOpen ? "1" : "0");
  }
  let unfolded = $derived(listOpen && !folded);

  let stateLine = $derived(
    sourceLine({ enabled: apple.enabled, loading: apple.loading, error: apple.error, state: apple.status.state }, folders),
  );
  // the long form for the tooltip: the whole error, and the folders' paths
  let detail = $derived([apple.enabled ? apple.error : null, stateLine, ...folders].filter(Boolean).join(" · "));
  // one row is current: an unfolded list marks the playlist itself, a folded one its parent row
  const on = (v: NavView) => !nowPlaying && view === v && !activePlaylistId;
  let playlistsOn = $derived(!nowPlaying && view === "playlists" && (!activePlaylistId || !unfolded));

  const top = [
    { id: "home" as const, label: "Home", Icon: House, key: "⌘⇧H" },
    { id: "discover" as const, label: "Discover", Icon: Sparkles, key: "" },
  ];
  const LIB = {
    added: { id: "added", label: "Recently added", Icon: Clock, key: "" },
    favorites: { id: "favorites", label: "Favorites", Icon: Heart, key: "" },
    albums: { id: "albums", label: "Albums", Icon: Disc3, key: "⌘2" },
    artists: { id: "artists", label: "Artists", Icon: MicVocal, key: "⌘3" },
    genres: { id: "genres", label: "Genres", Icon: Guitar, key: "" },
    tracks: { id: "tracks", label: "Songs", Icon: Music, key: "⌘1" },
    playlists: { id: "playlists", label: "Playlists", Icon: ListMusic, key: "⌘4" },
  } as const;

  // the user's order and hidden rows
  const ROWS_KEY = "sidebarRows";
  function savedRows() {
    try {
      return mergeRows(JSON.parse(localStorage.getItem(ROWS_KEY) ?? "null"));
    } catch {
      return mergeRows(null);
    }
  }
  let rows = $state.raw<Rows>(savedRows());
  let shown = $derived(shownRows(rows));
  function setRows(next: Rows) {
    rows = next;
    localStorage.setItem(ROWS_KEY, JSON.stringify(next));
  }
  const move = (from: number, to: number) => setRows(moveRow(rows, from, to));

  // also the keyboard way: the menu key or Shift+F10 on a row opens it
  async function rowMenu(e: MouseEvent, id: RowId, i: number) {
    e.preventDefault();
    const menu = await Menu.new({
      items: [
        { text: "Move up", enabled: i > 0, action: () => move(i, i - 1) },
        { text: "Move down", enabled: i < shown.length - 1, action: () => move(i, i + 1) },
        { text: "Hide", enabled: shown.length > 1, action: () => setRows({ ...rows, hidden: [...rows.hidden, id] }) },
        { item: "Separator" },
        {
          text: "Show hidden",
          enabled: rows.hidden.length > 0,
          items: rows.hidden.map((h) => ({
            text: LIB[h].label,
            action: () => setRows({ ...rows, hidden: rows.hidden.filter((x) => x !== h) }),
          })),
        },
        { text: "Reset order", action: () => setRows({ ...rows, order: [...LIBRARY_ROWS] }) },
      ],
    });
    await menu.popup();
  }
</script>

{#snippet item(it: (typeof top)[number])}
  {@const Icon = it.Icon}
  <button
    type="button"
    class="nav"
    class:active={on(it.id)}
    aria-current={on(it.id) ? "page" : undefined}
    aria-label={it.label}
    title={it.key ? `${it.label} (${it.key})` : it.label}
    onclick={() => onnavigate(it.id)}
  >
    <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
    <span class="cell label">{it.label}</span>
  </button>
{/snippet}

<nav class="sidebar" class:folded class:buttons={mac && !fullscreen} style:--sidebar-w="{width}px" aria-label="Library">
  <div class="top" data-tauri-drag-region>
    {#if !narrow.current}
      <button
        type="button"
        class="icon small"
        aria-pressed={chosen}
        aria-label={chosen ? "Unfold sidebar" : "Fold sidebar"}
        title={chosen ? "Unfold sidebar" : "Fold sidebar"}
        onclick={fold}
      >
        <PanelLeft size={16} aria-hidden="true" />
      </button>
    {/if}
  </div>

  <div class="middle" {@attach edgesY}>
    {#each top.filter((it) => it.id !== "discover" || sourceNow() !== "files") as it (it.id)}{@render item(it)}{/each}

    {#if pins.length}
      <div class="section"><span class="label">Pinned</span></div>
      <div class="list">
      {#each pins as p, i (p.key)}
        {@const dropList = p.kind === "playlist" ? p.key.slice("playlist:".length) : null}
        <div class="pin" data-item={i} data-drop={dropList === null ? undefined : dropFor(playlists.find((x) => x.id === dropList) ?? { id: dropList })}>
          <!-- the handle is the whole row: drag it, or Alt+↑/↓ -->
          <button
            type="button"
            class="nav handle"
            aria-label={p.label}
            title={p.label}
            use:reorder={{ index: i, count: pins.length, onmove: onmovepin }}
            onclick={(e) => (dragged(e) ? e.preventDefault() : onopenpin(i))}
            onpointerdown={(e) => (downY = e.clientY)}
            oncontextmenu={(e) => {
              e.preventDefault();
              onpinmenu(i);
            }}
          >
            {#if p.kind === "artist"}
              {@const photo = artistPhoto(p.label)}
              <span class="thumb round">
                <Cover path={p.cover} iconSize={12} />
                {#if photo}<img src={photo} alt="" />{/if}
              </span>
            {:else if p.kind === "genre"}
              <span class="thumb plain"><Guitar size={15} aria-hidden="true" /></span>
            {:else if p.cover}
              <span class="thumb"><Cover path={p.cover} iconSize={12} /></span>
            {:else}
              <span class="thumb plain"><ListMusic size={15} aria-hidden="true" /></span>
            {/if}
            <span class="cell label">{p.label}</span>
          </button>
        </div>
      {/each}
      </div>
    {/if}

    <div class="section">
      <span class="label">Library</span>
      <button type="button" class="icon small" aria-label="Add music or a playlist" title="Add" onclick={onadd}>
        <Plus size={17} aria-hidden="true" />
      </button>
    </div>
    <!-- shortcut: drag counts rows of one height, so past an unfolded playlist list it goes further; measure rows if that annoys -->
    <div class="list">
      {#each shown as id, i (id)}
        {@const it = LIB[id]}
        {@const Icon = it.Icon}
        {@const active = id === "playlists" ? playlistsOn : on(id)}
        <div class="parent" data-item={i} data-drop={id === "playlists" ? "open:playlists" : undefined}>
          <button
            type="button"
            class="nav handle"
            class:active
            aria-current={active ? "page" : undefined}
            aria-label={it.label}
            title={it.key ? `${it.label} (${it.key})` : it.label}
            use:reorder={{ index: i, count: shown.length, onmove: move }}
            onclick={(e) => (dragged(e) ? e.preventDefault() : onnavigate(id))}
            onpointerdown={(e) => (downY = e.clientY)}
            oncontextmenu={(e) => rowMenu(e, id, i)}
          >
            <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
            <span class="cell label">{it.label}</span>
          </button>
          {#if id === "playlists" && !folded}
            <button
              type="button"
              class="icon small chevron"
              class:open={listOpen}
              aria-expanded={listOpen}
              aria-controls="side-playlists"
              aria-label={listOpen ? "Hide playlists" : "Show playlists"}
              onclick={toggleList}
            >
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          {/if}
        </div>
        {#if id === "playlists" && unfolded}
          <div class="children" id="side-playlists">
            {#each playlists as p (p.id)}
              {@const here = activePlaylistId === p.id && !nowPlaying}
              <button
                type="button"
                class="nav child"
                data-drop={dropFor(p)}
                class:active={here}
                aria-current={here ? "page" : undefined}
                title={p.name}
                onclick={() => onopenplaylist(p.id)}
                oncontextmenu={(e) => {
                  e.preventDefault();
                  onplaylistmenu(p);
                }}
              >
                <span class="thumb"><Cover path={coverPathOf(p)} iconSize={12} /></span>
                <span class="cell">{p.name}</span>
                {#if p.rules}<ListFilter class="mark" size={13} aria-label="Smart playlist" />{/if}
              </button>
            {:else}
              <p class="hint">No playlists yet.</p>
            {/each}
          </div>
        {/if}
      {/each}
    </div>
    {#if playlistsError}
      <p class="error" role="alert">{playlistsError}</p>
    {/if}
  </div>

  <div class="foot">
    <button
      type="button"
      class="nav sources"
      class:active={on("settings")}
      aria-current={on("settings") ? "page" : undefined}
      aria-label="Sources and settings"
      title="Sources and settings (⌘,) · {detail}"
      onclick={onsettings}
    >
      <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
      <span class="two label">
        <span class="cell">Sources and settings</span>
        <small class="cell">{stateLine}</small>
      </span>
    </button>
  </div>

  {#if !folded}
    <!-- a separator that takes focus is the ARIA window splitter -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={SIDEBAR_W.min}
      aria-valuemax={SIDEBAR_W.max}
      aria-valuenow={width}
      tabindex="0"
      onpointerdown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onpointermove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && setWidth(e.clientX, false)}
      onlostpointercapture={() => setWidth(width)}
      ondblclick={() => setWidth(SIDEBAR_W.start)}
      onkeydown={resizeKey}
    ></div>
  {/if}
</nav>

<style>
  .sidebar {
    position: relative;
    display: flex;
    flex-direction: column;
    width: var(--sidebar-w);
    min-height: 0;
    box-sizing: border-box;
    padding: 0 12px 10px;
    background: var(--surface);
    border-right: 1px solid var(--rule);
    user-select: none;
  }
  /* over the border, a little into the strip: easy to catch, not part of the window drag region */
  .resize {
    position: absolute;
    top: 0;
    bottom: 0;
    right: -4px;
    z-index: 16;
    width: 8px;
    cursor: col-resize;
    touch-action: none;
  }
  .resize::after {
    content: "";
    position: absolute;
    inset: 0 3px;
    background: var(--accent);
    opacity: 0;
    transition: opacity 140ms ease-out;
  }
  .resize:hover::after {
    opacity: 0.5;
    transition-delay: 200ms;
  }
  .resize:focus-visible {
    outline: none;
  }
  .resize:focus-visible::after,
  .resize:active::after {
    opacity: 1;
  }
  .sidebar.folded {
    width: var(--rail-w);
    padding: 0 10px 10px;
  }
  .top {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: flex-end;
    height: var(--top-h);
  }
  .folded .top {
    justify-content: center;
  }
  /* the window buttons span x 12 to 72, y 17 to 31: the rail holds them, the fold button goes under */
  .sidebar.folded.buttons {
    --rail-w: 84px;
  }
  .folded.buttons .top {
    align-items: flex-end;
    height: 60px;
  }
  .middle {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 1px;
    min-height: 0;
    /* room for the focus ring, which the scroll box would clip */
    margin: 0 -3px;
    padding: 0 3px 8px;
    overflow: hidden auto;
    scrollbar-width: thin;
    /* says that there is more to scroll to */
    mask-image: linear-gradient(transparent, black var(--fade-t, 0px), black calc(100% - var(--fade-b, 0px)), transparent);
  }
  .section {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    min-height: 26px;
    padding: 14px 4px 4px 10px;
    font-size: var(--fs-small);
    font-weight: 600;
    color: var(--faint);
  }
  .folded .section {
    justify-content: center;
    min-height: 0;
    padding: 8px 0 2px;
    border-top: 1px solid var(--rule);
    margin-top: 8px;
  }
  .nav {
    all: unset;
    box-sizing: border-box;
    display: flex;
    flex: none;
    align-items: center;
    gap: 11px;
    width: 100%;
    min-height: 34px;
    padding: 0 10px;
    border-radius: var(--radius-row);
    color: var(--muted);
    font-size: 13.5px;
    cursor: pointer;
  }
  .nav :global(svg) {
    flex: none;
    color: var(--faint);
  }
  .nav:hover :global(svg) {
    color: var(--muted);
  }
  .nav.active > :global(svg) {
    color: var(--accent);
  }
  .nav:active {
    background: var(--raised);
  }
  .nav:hover:not(.active) {
    color: var(--text);
  }
  .nav.active {
    background: var(--raised);
    color: var(--text);
    font-weight: 600;
  }
  .nav:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .folded .nav,
  .folded .parent .nav {
    justify-content: center;
    padding: 0;
  }
  .folded .label {
    display: none;
  }
  .icon.small {
    width: 24px;
    height: 24px;
  }
  .list {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 1px;
  }
  .pin {
    position: relative;
  }
  .nav.handle {
    touch-action: none;
  }
  .pin .nav {
    gap: 10px;
  }
  .thumb {
    display: grid;
    place-items: center;
    flex: none;
    width: 24px;
  }
  .thumb.plain {
    height: 24px;
    border-radius: var(--radius-control);
    background: var(--raised);
  }
  .thumb :global(.cover) {
    width: 24px;
  }
  .thumb.round {
    position: relative;
    height: 24px;
    --cover-radius: 50%;
  }
  .thumb img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
  }
  .icon.small:focus-visible {
    outline-offset: -2px;
  }
  .parent {
    position: relative;
    flex: none;
  }
  .parent .nav:not(:only-child) {
    padding-right: 36px;
  }
  .chevron {
    position: absolute;
    top: 5px;
    right: 5px;
  }
  .chevron :global(svg) {
    transition: transform 140ms ease;
  }
  .chevron.open :global(svg) {
    transform: rotate(90deg);
  }
  .children {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 1px;
  }
  .nav.child {
    gap: 10px;
    padding-left: 22px;
  }
  .nav.child :global(.mark) {
    margin-left: auto;
    color: var(--faint);
  }
  .hint {
    margin: 4px 10px 4px 22px;
    font-size: var(--fs-small);
    color: var(--faint);
  }
  .error {
    margin: 8px 10px;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .folded .error {
    display: none;
  }
  .foot {
    flex: none;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
  .sources {
    min-height: 46px;
  }
  .two {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.35;
  }
  small {
    font-size: 11.5px;
    font-weight: 400;
    color: var(--faint);
  }
  /* a short window: every row of the icon rail still fits */
  @media (max-height: 560px) {
    .section {
      padding: 4px 4px 2px 10px;
    }
    .folded .section {
      margin-top: 4px;
      padding: 2px 0 0;
    }
    .foot {
      padding-top: 4px;
    }
    .sidebar {
      padding-bottom: 4px;
    }
    .middle {
      padding-bottom: 2px;
    }
    .nav {
      min-height: 28px;
    }
    .chevron {
      top: 2px;
    }
    .sources {
      min-height: 32px;
    }
  }
  @media (max-width: 999px) and (max-height: 560px) {
    .folded .top {
      height: 8px;
    }
    .folded.buttons .top {
      height: 32px;
    }
    .folded.buttons {
      padding-bottom: 2px;
    }
    .folded.buttons .middle {
      padding-bottom: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .resize::after,
    .chevron :global(svg) {
      transition: none;
    }
  }
</style>
