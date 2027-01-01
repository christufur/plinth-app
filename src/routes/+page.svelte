<script lang="ts">
  import { tick } from "svelte";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { ask } from "@tauri-apps/plugin-dialog";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import Plus from "@lucide/svelte/icons/plus";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import Search from "@lucide/svelte/icons/search";
  import Folder from "@lucide/svelte/icons/folder";
  import Sun from "@lucide/svelte/icons/sun";
  import Moon from "@lucide/svelte/icons/moon";
  import Globe from "@lucide/svelte/icons/globe";
  import GlobeLock from "@lucide/svelte/icons/globe-lock";
  import { player, play, toggle, seek, setVolume, next, prev, toggleMute, toggleShuffle, cycleRepeat, fmt } from "$lib/player.svelte";
  import { library, pick, artistOf, albumKey, group, matches, type Track } from "$lib/library.svelte";
  import { playlists, add, addSmart, setRules, rename, remove, moveTrack, favorites, type Playlist } from "$lib/playlists.svelte";
  import { smartTracks, type SmartRules } from "$lib/smart";
  import { history } from "$lib/history.svelte";
  import { ALBUM_SORTS, buildAlbums, parseAlbumSort, sortAlbums, type AlbumSort } from "$lib/albums";
  import { syncPopout } from "$lib/popout.svelte";
  import { online, toggleOnline } from "$lib/online.svelte";
  import { theme, toggleTheme, resetTheme } from "$lib/theme.svelte";
  import { collectionMenu, trackMenu } from "$lib/menu";
  import {
    nav,
    go,
    drill,
    openPlaylist,
    search,
    showNowPlaying,
    back,
    forward,
    canBack,
    canForward,
    scroll,
    type NavView,
  } from "$lib/nav.svelte";
  import { pins, togglePin, movePin, type Pin } from "$lib/pins.svelte";
  import QuickSearch, { quick } from "$lib/QuickSearch.svelte";
  import type { SettingsSection } from "$lib/settings";
  import { tagEditor } from "$lib/tagEdit.svelte";
  import Sidebar, { type PinItem } from "$lib/Sidebar.svelte";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import AlbumPage from "$lib/AlbumPage.svelte";
  import ArtistPage from "$lib/ArtistPage.svelte";
  import PlaylistPage from "$lib/PlaylistPage.svelte";
  import VirtualRows from "$lib/VirtualRows.svelte";
  import Download from "$lib/Download.svelte";
  import DownloadStatus from "$lib/DownloadStatus.svelte";
  import PlayerBar from "$lib/PlayerBar.svelte";
  import NowPlaying from "$lib/NowPlaying.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import Home from "$lib/Home.svelte";
  import Recents from "$lib/Recents.svelte";
  import TagEditor from "$lib/TagEditor.svelte";
  import SmartEditor from "$lib/SmartEditor.svelte";
  import ImportDialog from "$lib/ImportDialog.svelte";
  import Settings from "$lib/Settings.svelte";

  syncPopout();

  let searchEl = $state<HTMLInputElement>();

  let view = $derived(nav.view);
  let sel = $derived(nav.sel);
  let query = $derived(nav.query);
  let nowPlaying = $derived(nav.nowPlaying);
  let renaming = $state(false);

  const ALBUM_SORT_KEY = "albumSort";
  let albumSort = $state<AlbumSort>(parseAlbumSort(localStorage.getItem(ALBUM_SORT_KEY)));
  function setAlbumSort(nextSort: AlbumSort) {
    albumSort = nextSort;
    try {
      localStorage.setItem(ALBUM_SORT_KEY, nextSort);
    } catch {
      // ignore storage errors in private mode
    }
  }

  let artists = $derived(group(library.tracks, artistOf));
  let albumGroups = $derived(group(library.tracks, albumKey));
  let libraryAlbums = $derived(buildAlbums(albumGroups));
  let allAlbums = $derived(sortAlbums(libraryAlbums, albumSort));
  let visible = $derived(
    query
      ? matches(library.tracks, query)
      : sel && sel.kind !== "playlist"
        ? library.tracks.filter((t) => (sel!.kind === "artists" ? artistOf(t) : albumKey(t)) === sel!.v)
        : library.tracks,
  );
  let artistAlbums = $derived(
    sel?.kind === "artists" && !query ? sortAlbums(buildAlbums(group(visible, albumKey)), "year") : [],
  );

  const VIEW_LABELS: Record<NavView, string> = {
    home: "Home",
    albums: "Albums",
    artists: "Artists",
    tracks: "Tracks",
    recents: "Recents",
    playlists: "Playlists",
    settings: "Settings",
  };
  let viewLabel = $derived(VIEW_LABELS[view]);

  // playlists store paths; a file that left the library still shows, so row indexes stay right
  let byPath = $derived(new Map(library.tracks.map((t) => [t.path, t])));
  const missing = (path: string): Track => ({
    path,
    title: `${path.split(/[\\/]/).pop()} (missing)`,
    artist: null,
    album_artist: null,
    album: null,
    track_no: null,
    disc: null,
    year: null,
    isrc: null,
    genre: null,
    secs: 0,
    added: 0,
  });
  // a smart playlist has no stored tracks: its rules run over the library each time it is shown
  const tracksOf = (p: Playlist) =>
    p.rules ? smartTracks(p.rules, library.tracks, favorites(), undefined, history.stats) : p.tracks.map((path) => byPath.get(path) ?? missing(path));
  const totalSecs = (ts: Track[]) => ts.reduce((s, t) => s + t.secs, 0);
  // totals read as durations once they pass an hour: "30:55" for a short one, "2 h 10 min" for a library
  const long = (secs: number) => {
    if (secs < 3600) return fmt(secs);
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  };
  const albumCount = (ts: Track[]) => new Set(ts.map(albumKey).filter(Boolean)).size;
  let pl = $derived(sel?.kind === "playlist" ? playlists.playlists.find((p) => p.id === sel!.v) : undefined);
  let plTracks = $derived(pl ? tracksOf(pl) : []);

  // a track list is on screen: TrackTable takes ↑/↓ there, so the player's plain-key volume steps stand down
  let listShown = $derived(
    !nowPlaying && view !== "settings" && !!library.folder && (!!pl || (!!sel && !query) || view === "tracks" || view === "recents"),
  );

  function openList(id: string, renameNow = false) {
    openPlaylist(id);
    renaming = renameNow;
  }
  function newPlaylist() {
    const id = add();
    if (id) openList(id, true);
  }
  // Settings opened on one section; the count remounts it when that section is asked for again
  let settings = $state<{ section: SettingsSection; n: number }>({ section: "appearance", n: 0 });
  function openSettings(section?: SettingsSection) {
    if (section) settings = { section, n: settings.n + 1 };
    go("settings");
  }
  // the next plain visit starts on the first section again
  $effect(() => {
    if (view !== "settings") settings.section = "appearance";
  });

  // pins whose target is in the library now; the others stay saved
  let pinned = $derived.by(() => {
    const albums = new Map(libraryAlbums.map((a) => [a.key, a]));
    const byArtist = new Map(artists);
    const items: (PinItem & { pin: Pin; paths: () => string[] })[] = [];
    for (const pin of pins.list) {
      const paths = (ts: Track[]) => () => ts.map((t) => t.path);
      const key = `${pin.kind}:${pin.id}`;
      if (pin.kind === "album") {
        const a = albums.get(pin.id);
        if (a) items.push({ key, pin, kind: pin.kind, label: a.title, cover: a.coverPath, paths: paths(a.tracks) });
      } else if (pin.kind === "artist") {
        const ts = byArtist.get(pin.id);
        if (ts) items.push({ key, pin, kind: pin.kind, label: pin.id, paths: paths(ts) });
      } else {
        const p = playlists.playlists.find((x) => x.id === pin.id);
        if (p) items.push({ key, pin, kind: pin.kind, label: p.name, paths: () => tracksOf(p).map((t) => t.path) });
      }
    }
    return items;
  });
  function openPin(i: number) {
    const { pin } = pinned[i];
    if (pin.kind === "playlist") openList(pin.id);
    else drill(pin.kind === "album" ? "albums" : "artists", pin.id);
  }
  const movePinned = (from: number, to: number) => movePin(pinned[from].pin, pinned[to].pin);
  function pinMenu(i: number) {
    const { pin, paths } = pinned[i];
    collectionMenu(pin, paths(), {
      up: i > 0 ? () => movePinned(i, i - 1) : undefined,
      down: i < pinned.length - 1 ? () => movePinned(i, i + 1) : undefined,
    });
  }

  // null = closed; { id, name, rules } edits that playlist, {} is a new one
  let smartOpen = $state<{ id?: string; name?: string; rules?: SmartRules } | null>(null);
  let importing = $state(false);
  function saveSmart(name: string, rules: SmartRules) {
    const editing = smartOpen?.id;
    smartOpen = null;
    if (editing) return setRules(editing, name, rules);
    const id = addSmart(name, rules);
    if (id) openList(id);
  }
  const playAll = (ts: Track[]) => ts.length && play(ts[0].path, ts.map((t) => t.path), 0);
  function shuffleAll(ts: Track[]) {
    if (!ts.length) return;
    if (!player.shuffle) toggleShuffle();
    const start = Math.floor(Math.random() * ts.length);
    play(ts[start].path, ts.map((t) => t.path), start);
  }
  const menuFor = (t: Track) => trackMenu(t.path, { onnew: (id) => openList(id, true) });

  async function deletePlaylist() {
    if (!pl) return;
    const { id, name } = pl;
    const ok = await ask(`Delete "${name}"? The songs stay in your library.`, { title: "Delete playlist", kind: "warning" });
    if (!ok) return;
    remove(id);
    // a pin to a deleted playlist can never come back, unlike an album on an unplugged disk
    if (pins.list.some((p) => p.kind === "playlist" && p.id === id)) togglePin({ kind: "playlist", id });
    go("playlists");
  }

  const keys: Record<string, () => void> = {
    " ": toggle,
    ArrowLeft: () => seek(player.pos - 5),
    ArrowRight: () => seek(player.pos + 5),
    n: () => next(),
    p: prev,
    m: toggleMute,
    s: toggleShuffle,
    r: cycleRepeat,
  };
  // volume steps: they keep plain ↑/↓ only where no track list is on screen, since the list takes those
  // keys there; Shift+↑/↓ is volume everywhere
  const volume: Record<string, () => void> = {
    ArrowUp: () => setVolume(Math.min(1, player.volume + 0.05)),
    ArrowDown: () => setVolume(Math.max(0, player.volume - 0.05)),
  };
  const playerKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") return listShown && !e.shiftKey ? undefined : volume[e.key];
    return keys[e.key];
  };
  // ⌘/Ctrl+1..5 open the library views and Now Playing; ⌘/Ctrl+, opens Settings
  const views: Record<string, NavView | "now"> = { "1": "tracks", "2": "albums", "3": "artists", "4": "playlists", "5": "now" };
  const openFromPlayer = (t: Track, kind: "albums" | "artists") => {
    const key = kind === "albums" ? albumKey(t) : artistOf(t);
    if (!key) return;
    drill(kind, key);
  };

  function onkey(e: KeyboardEvent) {
    // Ctrl/Cmd+Shift+0 always resets the theme, even when a dialog is open
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === "0" || e.key === ")" || e.code === "Digit0")) {
      e.preventDefault();
      resetTheme();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    // quick search opens from anywhere, also from a text field, but not over another dialog
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (quick.open) quick.open = false;
      else if (!document.querySelector("dialog[open]")) quick.open = true;
      return;
    }
    // an open dialog owns the keyboard
    if ((e.target as HTMLElement).closest("dialog")) return;
    // Alt+←/→ stays with a text field, where it moves by word
    const typing = (e.target as HTMLElement).matches("input, textarea");
    const arrow = e.altKey && !mod && !typing ? e.key : "";
    const bracket = mod && !e.altKey ? e.key : "";
    if (arrow === "ArrowLeft" || bracket === "[" || arrow === "ArrowRight" || bracket === "]") {
      e.preventDefault();
      if (arrow === "ArrowLeft" || bracket === "[") back();
      else forward();
      return;
    }
    if (e.key === "Escape") showNowPlaying(false);
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ",") {
      e.preventDefault();
      go("settings");
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === "h" || e.key === "H")) {
      e.preventDefault();
      go("home");
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "f") {
      e.preventDefault();
      showNowPlaying(false);
      // Now Playing has no search box until it closes
      tick().then(() => searchEl?.focus());
      return;
    }
    // ⌘/Ctrl+1..5 open a view; still typing into a field means the number is text, not a shortcut
    const to = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey ? views[e.key] : undefined;
    if (to && (e.target as HTMLElement).tagName !== "INPUT") {
      e.preventDefault();
      if (to === "now") showNowPlaying(true);
      else go(to);
      return;
    }
    // leave ⌘M, ⌘R and the like to the system
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).tagName === "INPUT") return;
    const fn = playerKey(e);
    if (fn) {
      e.preventDefault();
      fn();
    }
  }
</script>

<!-- mouse buttons 4 and 5; the mousedown guard keeps the webview from navigating on its own -->
<svelte:window
  onkeydown={onkey}
  onmousedown={(e) => (e.button === 3 || e.button === 4) && e.preventDefault()}
  onmouseup={(e) => {
    if ((e.button !== 3 && e.button !== 4) || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    if (e.button === 3) back();
    else forward();
  }}
/>

<div class="app" class:full={nowPlaying}>
  {#if !nowPlaying}
    <header class="top">
      <div class="history">
        <button
          type="button"
          class="icon"
          onclick={back}
          disabled={!canBack()}
          aria-label="Back"
          data-tip="Back (⌘[)"
          data-tip-below
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          class="icon"
          onclick={forward}
          disabled={!canForward()}
          aria-label="Forward"
          data-tip="Forward (⌘])"
          data-tip-below
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <label class="search">
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          placeholder="Search library"
          aria-label="Search the library (⌘F)"
          bind:this={searchEl}
          value={query}
          oninput={(e) => search(e.currentTarget.value)}
          onkeydown={(e) => e.key === "Escape" && (query && search(""), searchEl?.blur())}
        />
        <kbd>⌘F</kbd>
      </label>
      <Download />
      <div class="top-actions">
        <button
          type="button"
          class="icon"
          onclick={toggleOnline}
          aria-pressed={online.enabled}
          aria-label="Online lookups"
          data-tip={online.enabled ? "Online lookups on" : "Online lookups off"}
          data-tip-below
          data-tip-end
        >
          {#if online.enabled}<Globe size={16} />{:else}<GlobeLock size={16} />{/if}
        </button>
        <button
          type="button"
          class="icon"
          onclick={toggleTheme}
          aria-label={theme.resolved === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          data-tip="Switch theme"
          data-tip-below
          data-tip-end
        >
          {#if theme.resolved === "dark"}<Sun size={16} />{:else}<Moon size={16} />{/if}
        </button>
      </div>
    </header>
  {/if}

  <Sidebar
    {view}
    activePlaylistId={pl?.id}
    {nowPlaying}
    counts={{
      albums: albumGroups.length,
      artists: artists.length,
      tracks: library.tracks.length,
      playlists: playlists.playlists.length,
    }}
    playlists={playlists.playlists}
    playlistsError={playlists.error}
    folder={library.folder}
    onnavigate={go}
    pins={pinned}
    onopenpin={openPin}
    onpinmenu={pinMenu}
    onmovepin={movePinned}
    onplaylistmenu={(p) => collectionMenu({ kind: "playlist", id: p.id }, tracksOf(p).map((t) => t.path))}
    onopenplaylist={(id) => openList(id)}
    onnewplaylist={newPlaylist}
    onpickfolder={pick}
  />

  <main {@attach scroll}>
    {#if nowPlaying}
      <NowPlaying onback={() => showNowPlaying(false)} onopen={openFromPlayer} />
    {:else}
      <DownloadStatus />

      {#if view === "settings"}
        {#key settings.n}
          <Settings section={settings.section} onimport={() => (importing = true)} />
        {/key}
      {:else if !library.folder}
        <div class="page-head">
          <div>
            <h1 class="page-title">{viewLabel}</h1>
            <p class="page-sub">No library yet</p>
          </div>
        </div>
        <div class="row head">
          <span class="num">#</span><span>Title</span><span>Artist</span><span>Album</span><span class="num">Year</span><span
            class="num">Time</span
          >
        </div>
        <section class="first-run">
          <ol class="steps">
            <li>
              <span class="step-num num" aria-hidden="true">1</span>
              <span class="step-text">Choose your music folder</span>
              <button type="button" class="btn primary" onclick={pick}><Folder size={16} /> Open folder</button>
            </li>
            <li>
              <span class="step-num num" aria-hidden="true">2</span>
              <span class="step-text">Browse by Albums, Artists, or Tracks in the sidebar</span>
            </li>
            <li>
              <span class="step-num num" aria-hidden="true">3</span>
              <span class="step-text">Click Add from URL at the top to add more songs</span>
            </li>
          </ol>
          <p class="reassure">Plinth reads that folder and never moves your files.</p>
        </section>
      {:else if sel?.kind === "albums" && !query}
        {@const sep = sel.v.indexOf("\0")}
        <AlbumPage
          albumKey={sel.v}
          artist={sep >= 0 ? sel.v.slice(0, sep) : ""}
          title={sep >= 0 ? sel.v.slice(sep + 1) : sel.v}
          tracks={visible}
          durationText={long(totalSecs(visible))}
          onback={() => go("albums")}
          onartist={(artist) => drill("artists", artist)}
          onplay={() => playAll(visible)}
          onshuffle={() => shuffleAll(visible)}
          onmenu={menuFor}
        />
      {:else if sel?.kind === "artists" && !query}
        <ArtistPage
          artist={sel.v}
          albums={artistAlbums}
          tracks={visible}
          durationText={long(totalSecs(visible))}
          onback={() => go("artists")}
          onopenalbum={(a) => drill("albums", a.key)}
          onplayalbum={(a) => playAll(a.tracks)}
          onplay={() => playAll(visible)}
          onshuffle={() => shuffleAll(visible)}
          onmenu={menuFor}
        />
      {:else if pl}
        {@const id = pl.id}
        {@const smart = !!pl.rules}
        <PlaylistPage
          playlist={pl}
          tracks={plTracks}
          durationText={long(totalSecs(plTracks))}
          bind:renaming
          onback={() => go("playlists")}
          onplay={() => playAll(plTracks)}
          onshuffle={() => shuffleAll(plTracks)}
          onrename={(name) => rename(id, name)}
          oneditrules={() => (smartOpen = { id: pl.id, name: pl.name, rules: pl.rules })}
          ondelete={deletePlaylist}
          onmenu={(t, i) => (smart ? trackMenu(t.path) : trackMenu(t.path, { from: { id, index: i }, onnew: (nid) => openList(nid, true) }))}
          onmove={smart ? undefined : (from, to) => moveTrack(id, from, to)}
        />
      {:else if view === "home"}
        <Home
          tracks={library.tracks}
          albums={libraryAlbums}
          {byPath}
          onopenalbum={(a) => drill("albums", a.key)}
          onplayalbum={(a) => playAll(a.tracks)}
          onplaytrack={(t, ctx) => play(t.path, ctx.map((x) => x.path), ctx.findIndex((x) => x.path === t.path))}
        />
      {:else if view === "recents"}
        <Recents {byPath} onmenu={menuFor} />
      {:else if view === "tracks"}
        <div class="page-head">
          <div>
            <h1 class="page-title">{query ? "Search" : "Tracks"}</h1>
            <p class="page-sub">
              {#if query}
                <span class="num">{visible.length}</span> of <span class="num">{library.tracks.length}</span>
                {library.tracks.length === 1 ? "track" : "tracks"} match “{query}”
              {:else}
                <span class="num">{albumGroups.length}</span> {albumGroups.length === 1 ? "album" : "albums"} ·
                <span class="num">{library.tracks.length}</span> {library.tracks.length === 1 ? "track" : "tracks"} ·
                <span class="num">{long(totalSecs(library.tracks))}</span>
              {/if}
            </p>
          </div>
          <div class="actions">
            <button type="button" class="btn primary" onclick={() => playAll(visible)} disabled={!visible.length}>
              <Play size={14} fill="currentColor" aria-hidden="true" /> Play
            </button>
            <button type="button" class="btn" onclick={() => shuffleAll(visible)} disabled={!visible.length}>
              <Shuffle size={14} aria-hidden="true" /> Shuffle
            </button>
          </div>
        </div>
        <TrackTable
          tracks={visible}
          empty={query ? "No tracks match. Esc clears the search." : "No audio files found in this folder."}
          onmenu={menuFor}
          listKey="tracks"
        />
      {:else if view === "albums"}
        <div class="page-head">
          <div>
            <h1 class="page-title">Albums</h1>
            <p class="page-sub">
              <span class="num">{allAlbums.length}</span> {allAlbums.length === 1 ? "album" : "albums"} ·
              <span class="num">{library.tracks.length}</span> {library.tracks.length === 1 ? "track" : "tracks"} ·
              <span class="num">{long(totalSecs(library.tracks))}</span>
            </p>
          </div>
          <div class="seg-group" role="group" aria-label="Sort albums">
            {#each ALBUM_SORTS as opt (opt.id)}
              <button
                type="button"
                class="seg-btn"
                class:active={albumSort === opt.id}
                aria-pressed={albumSort === opt.id}
                onclick={() => setAlbumSort(opt.id)}
              >
                {opt.label}
              </button>
            {/each}
          </div>
        </div>
        <AlbumGrid
          albums={allAlbums}
          onopen={(a) => drill("albums", a.key)}
          onplay={(a) => playAll(a.tracks)}
        />
      {:else if view === "artists"}
        <div class="page-head">
          <div>
            <h1 class="page-title">Artists</h1>
            <p class="page-sub">
              <span class="num">{artists.length}</span> {artists.length === 1 ? "artist" : "artists"}
            </p>
          </div>
        </div>
        <div class="row head" style:--cols="1fr 5rem 5rem">
          <span>Artist</span><span class="num">Albums</span><span class="num">Tracks</span>
        </div>
        <VirtualRows
          items={artists}
          key={([name]) => name}
          empty="No artists found. Songs need an artist tag to show here; the rest are under Tracks."
        >
          {#snippet row([name, ts])}
            <button type="button" class="row" style:--cols="1fr 5rem 5rem" onclick={() => drill("artists", name)}
              oncontextmenu={(e) => {
                e.preventDefault();
                collectionMenu({ kind: "artist", id: name }, ts.map((t) => t.path));
              }}
            >
              <span class="cell id">{name}</span>
              <span class="num">{albumCount(ts)}</span>
              <span class="num">{ts.length}</span>
            </button>
          {/snippet}
        </VirtualRows>
      {:else}
        <div class="page-head">
          <div>
            <h1 class="page-title">Playlists</h1>
            <p class="page-sub">
              <span class="num">{playlists.playlists.length}</span> {playlists.playlists.length === 1 ? "playlist" : "playlists"}
            </p>
          </div>
          <div class="actions">
            <button type="button" class="btn" onclick={() => (importing = true)}>Import playlists…</button>
            <button type="button" class="btn" onclick={() => (smartOpen = {})}><ListFilter size={16} /> New smart playlist…</button>
            <button type="button" class="btn primary" onclick={newPlaylist}><Plus size={16} /> New playlist</button>
          </div>
        </div>
        <div class="row head" style:--cols="1fr 5rem 7.5rem">
          <span>Name</span><span class="num">Tracks</span><span class="num">Time</span>
        </div>
        <VirtualRows
          items={playlists.playlists}
          key={(p) => p.id}
          empty="No playlists yet. Make one with New playlist, or right-click a track."
        >
          {#snippet row(p)}
            {@const ts = tracksOf(p)}
            <button type="button" class="row" style:--cols="1fr 5rem 7.5rem" onclick={() => openList(p.id)}
              oncontextmenu={(e) => {
                e.preventDefault();
                collectionMenu({ kind: "playlist", id: p.id }, ts.map((t) => t.path));
              }}
            >
              <span class="cell id">
                {#if p.rules}<ListFilter class="smart" size={14} aria-hidden="true" />{/if}{p.name}
              </span>
              <span class="num">{ts.length}</span>
              <span class="num">{long(totalSecs(ts))}</span>
            </button>
          {/snippet}
        </VirtualRows>
      {/if}
    {/if}
  </main>
</div>

{#if !nowPlaying}
  <PlayerBar onopen={openFromPlayer} onnowplaying={() => showNowPlaying(true)} />
{/if}

<!-- right-click a track → Edit tags: the menu sets the track, this renders until Save or Cancel -->
{#if tagEditor.track}
  <TagEditor track={tagEditor.track} onclose={() => (tagEditor.track = null)} />
{/if}

<!-- a smart playlist's rules: new, or the open one's -->
{#if quick.open}
  <QuickSearch
    onnewplaylist={newPlaylist}
    onsmartplaylist={() => (smartOpen = {})}
    onimport={() => (importing = true)}
    onsettings={openSettings}
  />
{/if}

{#if smartOpen}
  <SmartEditor name={smartOpen.name} rules={smartOpen.rules} onsave={saveSmart} onclose={() => (smartOpen = null)} />
{/if}

{#if importing}
  <ImportDialog
    onclose={() => (importing = false)}
    ondone={(id) => {
      importing = false;
      openList(id);
    }}
  />
{/if}

<style>
  /* sidebar runs the full height; the toolbar and list share the column beside it */
  .app {
    display: grid;
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
    grid-template-rows: var(--top-h) minmax(0, 1fr);
    height: calc(100vh - var(--bar-h));
  }
  /* Now Playing has its own controls, so it takes the top bar's and player bar's room */
  .app.full {
    grid-template-rows: minmax(0, 1fr);
    height: 100vh;
  }
  /* it draws edge to edge and scrolls inside itself */
  .app.full main {
    grid-row: 1;
    padding: 0;
    overflow: hidden;
  }
  .top {
    grid-column: 2;
    grid-row: 1;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 var(--pad);
    background: var(--ground);
    border-bottom: 1px solid var(--rule);
    min-width: 0;
  }
  .history {
    display: flex;
    flex: none;
    margin-right: -4px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 1 20rem;
    min-width: 7rem;
    height: 36px;
    padding: 0 10px 0 12px;
    box-sizing: border-box;
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--muted);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--text);
  }
  .search input::placeholder {
    color: var(--faint);
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  kbd {
    flex: none;
    padding: 2px 6px;
    border-radius: var(--radius-small);
    background: var(--raised);
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--muted);
  }
  .top-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
    flex: none;
  }
  /* the smart marker is a marker, not a button: it keeps the faint tone of a hint */
  :global(svg.smart) {
    flex: none;
    margin-right: 6px;
    vertical-align: -2px;
    color: var(--faint);
  }

  main {
    grid-column: 2;
    grid-row: 2;
    padding: 20px var(--pad) 40px;
    overflow-y: auto;
    overflow-x: hidden;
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
  .page-head > div:first-child {
    min-width: 0;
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
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .seg-group {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius-pill);
    background: var(--surface);
  }
  .seg-btn {
    height: 28px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-size: var(--fs-small);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }
  .seg-btn:hover:not(.active) {
    color: var(--text);
  }
  .seg-btn.active {
    background: var(--ground);
    color: var(--text);
    font-weight: 600;
  }

  /* first run: the table keeps its frame, and the steps sit where the tracks will appear */
  .first-run {
    margin-top: 8px;
    padding: 24px;
    border: 1px dashed var(--control);
    border-radius: var(--radius-row);
  }
  .steps {
    display: flex;
    flex-direction: column;
    gap: 16px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .steps .btn {
    margin-left: auto;
  }
  .step-num {
    display: grid;
    place-items: center;
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--raised);
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .step-text {
    color: var(--muted);
  }
  .reassure {
    /* lines up with the step text */
    margin: 16px 0 0 34px;
    font-size: var(--fs-small);
    color: var(--faint);
  }

  /* narrow windows (e.g. 720x480): keep sidebar and top bar comfortable without horizontal scroll */
  @media (max-width: 820px) {
    .app {
      --sidebar-w: 192px;
      --pad: 18px;
    }
    kbd {
      display: none;
    }
  }
</style>
