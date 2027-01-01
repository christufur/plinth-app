<script lang="ts">
  import { tick, untrack } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { appleMusicUrl, indexLibrary, moreAlbums, type CatalogItem } from "$lib/catalog";
  import { discover } from "$lib/catalog.svelte";
  import { online } from "$lib/online.svelte";
  import { topAlbum } from "$lib/artistPhoto.svelte";
  import { Menu } from "@tauri-apps/api/menu";
  import { ask } from "@tauri-apps/plugin-dialog";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import Plus from "@lucide/svelte/icons/plus";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import Folder from "@lucide/svelte/icons/folder";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import { player, play, toggle, seek, setVolume, next, prev, toggleMute, toggleShuffle, cycleRepeat, fmt } from "$lib/player.svelte";
  import { library, pick, genreOf, artistOf, albumKey, group, matches, warmCovers, type Track } from "$lib/library.svelte";
  import { playlists, allPlaylists, add, addSmart, setRules, rename, remove, moveTrack, favorites, FAVORITES, type Playlist } from "$lib/playlists.svelte";
  import { smartTracks, type SmartRules } from "$lib/smart";
  import { history } from "$lib/history.svelte";
  import { ALBUM_SORTS, albumOrder, buildAlbums, parseAlbumSort, sortAlbums, type AlbumSort } from "$lib/albums";
  import { syncPopout } from "$lib/popout.svelte";
  import { resetTheme } from "$lib/theme.svelte";
  import { collectionMenu, trackMenu } from "$lib/menu";
  import { dropFor } from "$lib/drag";
  import {
    nav,
    go,
    drill,
    openPlaylist,
    showNowPlaying,
    back,
    forward,
    scroll,
    shell,
    setSource,
    sourceNow,
    type Panel,
    bothSources,
    type NavView,
  } from "$lib/nav.svelte";
  import { pins, togglePin, movePin, type Pin } from "$lib/pins.svelte";
  import QuickSearch, { quick } from "$lib/QuickSearch.svelte";
  import type { SettingsSection } from "$lib/settings";
  import { tagEditor } from "$lib/tagEdit.svelte";
  import { inSource, listInSource, pathInSource } from "$lib/source";
  import { apple, toggleApple } from "$lib/apple.svelte";
  import { isApplePlaylistId } from "$lib/apple";
  import TopStrip from "$lib/TopStrip.svelte";
  import SidePanel from "$lib/SidePanel.svelte";
  import Discover from "$lib/Discover.svelte";
  import Sidebar, { type PinItem } from "$lib/Sidebar.svelte";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import AlbumPage from "$lib/AlbumPage.svelte";
  import ArtistPage from "$lib/ArtistPage.svelte";
  import PlaylistPage from "$lib/PlaylistPage.svelte";
  import ArtistsView from "$lib/ArtistsView.svelte";
  import GenreTile from "$lib/GenreTile.svelte";
  import MosaicCover from "$lib/MosaicCover.svelte";
  import { genreCoverPaths, mosaicPaths, artistCoverPath } from "$lib/mosaic";
  import Download from "$lib/Download.svelte";
  import DownloadStatus from "$lib/DownloadStatus.svelte";
  import PlayerBar from "$lib/PlayerBar.svelte";
  import Notice from "$lib/Notice.svelte";
  import NowPlaying from "$lib/NowPlaying.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import Home from "$lib/Home.svelte";
  import State from "$lib/State.svelte";
  import { calm, cut, slide } from "$lib/motion";
  import Recents from "$lib/Recents.svelte";
  import Listening from "$lib/Listening.svelte";
  import TagEditor from "$lib/TagEditor.svelte";
  import SmartEditor from "$lib/SmartEditor.svelte";
  import ImportDialog from "$lib/ImportDialog.svelte";
  import Settings from "$lib/Settings.svelte";

  syncPopout();

  let strip = $state<TopStrip>();
  let addingLink = $state(false);
  // Windows and Linux report "unsupported": no Apple words there
  let appleOffered = $derived(apple.status.state !== "unsupported" && apple.status.state !== "not_installed");
  let hasLibrary = $derived(library.folders.length > 0 || library.tracks.length > 0);

  let view = $derived(nav.view);
  let sel = $derived(nav.sel);
  let query = $derived(nav.query);
  let nowPlaying = $derived(nav.nowPlaying);
  let renaming = $state(false);

  // the page leaves only once Now Playing covers it all
  let risen = $state(false);
  let covered = $derived(nowPlaying && risen);
  // the panel keeps its tab while it slides away
  let lastTab = $state<Panel>("queue");
  $effect(() => {
    if (shell.panel) lastTab = shell.panel;
  });
  let panelTab = $derived(shell.panel ?? lastTab);

  // a new page fades in; typing a search and moving through the artist list are the same page
  let pageKey = $derived(`${view}|${sel && sel.kind !== "artists" ? sel.v : ""}|${query ? "search" : ""}`);
  let firstPage = true;
  function fadeIn(el: HTMLElement) {
    $effect(() => {
      void pageKey;
      untrack(() => {
        if (!firstPage && !calm()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
        firstPage = false;
      });
    });
  }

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

  // library songs only (playlist-only extras are kept in library.tracks for by-path lookup)
  let libTracks = $derived(inSource(library.tracks, "all"));
  let source = $derived(sourceNow());
  // a mark on each of your files helps only while both kinds show
  let mixed = $derived(bothSources() && source === "all");
  let tracks = $derived(inSource(libTracks, source));

  let artists = $derived(group(tracks, artistOf));
  let genres = $derived(group(tracks, genreOf));
  // grouped by key; the first song's spelling is the name
  const genreName = (ts: Track[]) => ts[0]?.genre?.trim() ?? "";
  let albumGroups = $derived(group(tracks, albumKey));
  let libraryAlbums = $derived(buildAlbums(albumGroups));
  let allAlbums = $derived(sortAlbums(libraryAlbums, albumSort));
  // covers get ready in the background: first the albums, then what only playlists hold
  $effect(() => {
    const extras = group(library.tracks.filter((t) => t.extra), albumKey).map(([, ts]) => ts[0].path);
    void warmCovers([...allAlbums.map((a) => a.coverPath), ...extras]);
  });
  const inSel = (ts: Track[]) => ts.filter((t) => (sel!.kind === "artists" ? artistOf(t) : sel!.kind === "genres" ? genreOf(t) : albumKey(t)) === sel!.v);
  // an album page's order is also what Play, shuffle off and the queue go by
  const inPage = (ts: Track[]) => (sel!.kind === "albums" ? albumOrder(inSel(ts)) : inSel(ts));
  let visible = $derived(query ? matches(tracks, query) : sel && sel.kind !== "playlist" ? inPage(tracks) : tracks);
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
  let shownByPath = $derived(source === "all" ? byPath : new Map([...byPath].filter(([path]) => pathInSource(path, source))));
  // where the songs on screen stand in the stored list, which also holds those of the other source
  const placesOf = (p: Playlist | undefined) => p?.tracks.flatMap((path, i) => (pathInSource(path, source) ? [i] : [])) ?? [];
  // a smart playlist has no stored tracks: its rules run over the library each time it is shown
  const tracksOf = (p: Playlist) =>
    p.rules
      ? smartTracks(p.rules, tracks, favorites(), undefined, history.stats)
      : p.tracks.filter((path) => pathInSource(path, source)).map((path) => byPath.get(path) ?? missing(path));
  // songs there, but all from the source that is hidden now
  const hidden = (p: Playlist | undefined) => source !== "all" && !!p?.tracks.length;
  const hiddenText = () => `No song in this list is from ${source === "apple" ? "Apple Music" : "your files"}.`;
  const showAll = { label: "Show all music", onclick: () => setSource("all") };
  const totalSecs = (ts: Track[]) => ts.reduce((s, t) => s + t.secs, 0);
  // totals read as durations once they pass an hour: "30:55" for a short one, "2 h 10 min" for a library
  const long = (secs: number) => {
    if (secs < 3600) return fmt(secs);
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  };
  // Favorites has its own row and page, so it is not among the playlists
  // Plinth's own, then the read-only ones from Apple Music
  let everyList = $derived(allPlaylists());
  let lists = $derived(everyList.filter((p) => p.id !== FAVORITES && listInSource(p, source)));
  let fav = $derived(everyList.find((p) => p.id === FAVORITES));
  let favTracks = $derived(view === "favorites" && fav ? tracksOf(fav) : []);
  let pl = $derived(sel?.kind === "playlist" ? lists.find((p) => p.id === sel!.v) : undefined);
  let plTracks = $derived(pl ? tracksOf(pl) : []);
  let favPlaces = $derived(view === "favorites" ? placesOf(fav) : []);
  let plPlaces = $derived(placesOf(pl));
  // the page on screen has nothing from the source just chosen: go up to its list
  $effect(() => {
    if (source === "all") return;
    // after this flush: a step cuts a running cover move, and that flushes the page itself
    queueMicrotask(() => {
      if (view === "discover" && source === "files") go("home");
      else if (sel && (sel.kind === "playlist" ? !pl : !inSel(tracks).length)) go(view);
    });
  });
  // the open playlist was made a moment ago and then taken back by undo
  $effect(() => {
    if (sel?.kind === "playlist" && !isApplePlaylistId(sel.v) && !everyList.some((p) => p.id === sel!.v)) queueMicrotask(() => go("playlists"));
  });

  // the artists view has its own panes, so the page itself does not pad or scroll it
  let artistsShown = $derived(view === "artists" && !query && hasLibrary);

  // "More on Apple Music": only for an artist who stays open a moment
  let openArtist = $state<string | null>(null);
  let moreShelf = $state.raw<{ name: string; items: CatalogItem[] } | null>(null);
  $effect(() => {
    const artist = artistsShown && sourceNow() !== "files" ? openArtist : null;
    const country = discover.country;
    if (!artist || !online.enabled || moreShelf?.name === artist) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const items = await invoke<CatalogItem[]>("catalog_artist_albums", { country, artist, album: topAlbum(artist) });
        if (!stale) moreShelf = { name: artist, items: moreAlbums(items, indexLibrary(library.tracks), artist) };
      } catch {
        // offline, or Apple's request cap: no shelf this time
      }
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });
  $effect(() => {
    if (!online.enabled) moreShelf = null;
  });
  function openAppleAlbum(item: CatalogItem) {
    const url = appleMusicUrl(item.url);
    if (url) void openUrl(url);
  }

  // a track list is on screen: TrackTable takes ↑/↓ there, so the player's plain-key volume steps stand down
  let listShown = $derived(
    !nowPlaying && view !== "settings" && hasLibrary && (!!pl || (!!sel && !query) || view === "tracks" || view === "recents" || view === "favorites" || view === "artists"),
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

  const coverPathOf = (p: Playlist) => (p.rules ? tracksOf(p)[0]?.path : p.tracks.find((path) => pathInSource(path, source)));

  // pins whose target is in the library and the chosen source now; the others stay saved
  let pinned = $derived.by(() => {
    const albums = new Map(libraryAlbums.map((a) => [a.key, a]));
    const byArtist = new Map(artists);
    const byGenre = new Map(genres);
    const items: (PinItem & { pin: Pin; paths: () => string[] })[] = [];
    for (const pin of pins.list) {
      const paths = (ts: Track[]) => () => ts.map((t) => t.path);
      const key = `${pin.kind}:${pin.id}`;
      if (pin.kind === "album") {
        const a = albums.get(pin.id);
        if (a) items.push({ key, pin, kind: pin.kind, label: a.title, cover: a.coverPath, paths: paths(a.tracks) });
      } else if (pin.kind === "artist") {
        const ts = byArtist.get(pin.id);
        if (ts) items.push({ key, pin, kind: pin.kind, label: pin.id, cover: artistCoverPath(ts) ?? undefined, paths: paths(ts) });
      } else if (pin.kind === "genre") {
        const ts = byGenre.get(pin.id);
        if (ts) items.push({ key, pin, kind: pin.kind, label: genreName(ts), paths: paths(ts) });
      } else {
        const p = lists.find((x) => x.id === pin.id) ?? (pin.id === FAVORITES ? fav : undefined);
        if (p) items.push({ key, pin, kind: pin.kind, label: p.name, cover: coverPathOf(p), paths: () => tracksOf(p).map((t) => t.path) });
      }
    }
    return items;
  });
  function openPin(i: number) {
    const { pin } = pinned[i];
    if (pin.kind === "playlist") openList(pin.id);
    else drill(`${pin.kind}s`, pin.id);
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
  const pathsOf = (t: Track, selected?: Track[]) => selected?.map((s) => s.path) ?? [t.path];
  const menuFor = (t: Track, _index?: number, selected?: Track[]) =>
    trackMenu(pathsOf(t, selected), { onnew: (id) => openList(id, true) });

  async function addMenu() {
    const menu = await Menu.new({
      items: [
        { text: "New playlist", action: newPlaylist },
        { text: "New smart playlist…", action: () => (smartOpen = {}) },
        { item: "Separator" },
        { text: "Import playlists…", action: () => (importing = true) },
        { text: "Add from a link…", action: () => (addingLink = true) },
        { text: "Add folder…", action: () => void pick() },
      ],
    });
    await menu.popup();
  }

  async function playlistsMenu() {
    const menu = await Menu.new({
      items: [
        { text: "New smart playlist…", action: () => (smartOpen = {}) },
        { text: "Import playlists…", action: () => (importing = true) },
      ],
    });
    await menu.popup();
  }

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
    // the playing song can be from the source that is hidden now
    if (!pathInSource(t.path, source)) setSource("all");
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
      cut();
      // Now Playing has no search box until it closes
      tick().then(() => strip?.focusSearch());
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
    // Space on a lyric line goes to that line
    if (e.key === " " && (e.target as HTMLElement).matches(".sheet .line")) return;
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

<div class="app">
  {#if !covered}
    <Sidebar
      {view}
      activePlaylistId={pl?.id}
      {nowPlaying}
      playlists={lists}
      playlistsError={playlists.error}
      {coverPathOf}
      folders={library.folders}
      onnavigate={go}
      pins={pinned}
      onopenpin={openPin}
      onpinmenu={pinMenu}
      onmovepin={movePinned}
      onplaylistmenu={(p) => collectionMenu({ kind: "playlist", id: p.id }, tracksOf(p).map((t) => t.path))}
      onopenplaylist={(id) => openList(id)}
      onadd={addMenu}
      onsettings={() => openSettings("library")}
    />
    <TopStrip bind:this={strip} {source} sources={bothSources()} />
  {/if}

  <main {@attach scroll} {@attach fadeIn} class:split={artistsShown && !covered}>
    {#if !covered}
      <DownloadStatus />

      {#if view === "settings"}
        {#key settings.n}
          <Settings section={settings.section} onimport={() => (importing = true)} />
        {/key}
      {:else if view === "discover" && !query}
        <Discover
          tracks={tracks}
          onplay={(t) => playAll([t])}
          onopen={(kind, t) => openFromPlayer(t, kind === "album" ? "albums" : "artists")}
        />
      {:else if apple.loading && !library.tracks.length}
        <State busy text="Loading your Apple Music library…" />
      {:else if !hasLibrary}
        <section class="first-run">
          <h1 class="page-title">{apple.enabled ? "No songs yet" : "Add your music"}</h1>
          <p>Choose the folder that holds your songs. Plinth reads it and never moves your files.</p>
          <div class="actions">
            <button type="button" class="btn primary" onclick={pick}><Folder size={16} aria-hidden="true" /> Choose music folder</button>
            {#if appleOffered && !apple.enabled}
              <button type="button" class="btn" onclick={toggleApple}>Connect Apple Music</button>
            {/if}
          </div>
          {#if apple.enabled && appleOffered && (apple.error || apple.status.message)}
            <p role="status">{apple.error ?? apple.status.message}</p>
          {/if}
        </section>
      {:else if sel?.kind === "albums" && !query}
        {@const sep = sel.v.indexOf("\0")}
        <AlbumPage
          albumKey={sel.v}
          artist={sep >= 0 ? sel.v.slice(0, sep) : ""}
          title={sep >= 0 ? sel.v.slice(sep + 1) : sel.v}
          tracks={visible}
          durationText={long(totalSecs(visible))}
          more={allAlbums.filter((a) => a.artist === sel.v.slice(0, sep) && a.key !== sel.v)}
          onartist={(artist) => drill("artists", artist)}
          onopenalbum={(a) => drill("albums", a.key)}
          onplayalbum={(a) => playAll(a.tracks)}
          onplay={() => playAll(visible)}
          onshuffle={() => shuffleAll(visible)}
          onmenu={menuFor}
          mixedSources={mixed}
        />
      {:else if artistsShown}
        <ArtistsView
          {artists}
          selected={sel?.kind === "artists" ? sel.v : null}
          durationOf={(ts) => long(totalSecs(ts))}
          onopenalbum={(a) => drill("albums", a.key)}
          onplayalbum={(a) => playAll(a.tracks)}
          onopenplaylist={(id) => openList(id)}
          onplay={playAll}
          onshuffle={shuffleAll}
          onmenu={menuFor}
          more={moreShelf?.name === openArtist && sourceNow() !== "files" ? moreShelf.items : undefined}
          onmore={openAppleAlbum}
          onshown={(name) => (openArtist = name)}
          mixedSources={mixed}
        />
      {:else if sel?.kind === "genres" && !query}
        <ArtistPage
          kind="genre"
          id={sel.v}
          artist={genreName(visible)}
          tracks={visible}
          durationText={long(totalSecs(visible))}
          onopenalbum={(a) => drill("albums", a.key)}
          onplayalbum={(a) => playAll(a.tracks)}
          onplay={() => playAll(visible)}
          onshuffle={() => shuffleAll(visible)}
          onmenu={menuFor}
          mixedSources={mixed}
        />
      {:else if pl}
        {@const id = pl.id}
        {@const smart = !!pl.rules}
        <PlaylistPage
          playlist={pl}
          tracks={plTracks}
          empty={hidden(pl) ? hiddenText() : undefined}
          emptyAction={hidden(pl) ? showAll : undefined}
          durationText={long(totalSecs(plTracks))}
          bind:renaming
          onplay={() => playAll(plTracks)}
          onshuffle={() => shuffleAll(plTracks)}
          onrename={pl.readonly ? undefined : (name) => rename(id, name)}
          oneditrules={pl.readonly ? undefined : () => (smartOpen = { id: pl.id, name: pl.name, rules: pl.rules })}
          ondelete={pl.readonly ? undefined : deletePlaylist}
          onmenu={(t, i, selected, rows) =>
            smart || pl.readonly
              ? menuFor(t, i, selected)
              : trackMenu(pathsOf(t, selected), { from: { id, indexes: (rows ?? [i]).map((k) => plPlaces[k]) }, onnew: (nid) => openList(nid, true) })}
          onmove={smart || pl.readonly ? undefined : (from, to) => moveTrack(id, plPlaces[from], plPlaces[to])}
          mixedSources={mixed}
        />
      {:else if view === "home"}
        <Home
          {tracks}
          albums={libraryAlbums}
          byPath={shownByPath}
          onopenalbum={(a) => drill("albums", a.key)}
          onplayalbum={(a) => playAll(a.tracks)}
          onplaytrack={(t, ctx) => play(t.path, ctx.map((x) => x.path), ctx.findIndex((x) => x.path === t.path))}
          onopenrecents={() => go("recents")}
          onopenadded={() => go("added")}
          onopenalbums={() => go("albums")}
          mixedSources={mixed}
        />
      {:else if view === "favorites"}
        <PlaylistPage
          playlist={fav ?? { id: FAVORITES, name: "Favorites", tracks: [] }}
          tracks={favTracks}
          durationText={long(totalSecs(favTracks))}
          empty={hidden(fav) ? hiddenText() : undefined}
          emptyAction={hidden(fav) ? showAll : undefined}
          onplay={() => playAll(favTracks)}
          onshuffle={() => shuffleAll(favTracks)}
          onmenu={(t, i, selected, rows) =>
            trackMenu(pathsOf(t, selected), { from: { id: FAVORITES, indexes: (rows ?? [i]).map((k) => favPlaces[k]) }, onnew: (id) => openList(id, true) })}
          onmove={(from, to) => moveTrack(FAVORITES, favPlaces[from], favPlaces[to])}
          mixedSources={mixed}
        />
      {:else if view === "recents"}
        <Recents byPath={shownByPath} onmenu={menuFor} mixedSources={mixed} />
      {:else if view === "listening"}
        <Listening byPath={shownByPath} onmenu={menuFor} />
      {:else if view === "tracks"}
        <div class="page-head">
          <div>
            <h1 class="page-title">{query ? "Search" : "Songs"}</h1>
            <p class="page-sub">
              {#if query}
                <span class="num">{visible.length}</span> of <span class="num">{tracks.length}</span>
                {tracks.length === 1 ? "song" : "songs"} match “{query}”
              {:else}
                <span class="num">{albumGroups.length}</span> {albumGroups.length === 1 ? "album" : "albums"} ·
                <span class="num">{tracks.length}</span> {tracks.length === 1 ? "song" : "songs"} ·
                <span class="num">{long(totalSecs(tracks))}</span>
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
          empty={query ? "No song matches your search." : "Your music folders hold no audio files."}
          emptyAction={query ? { label: "Clear search", onclick: () => go("tracks") } : { label: "Add folder", onclick: () => void pick() }}
          onmenu={menuFor}
          mixedSources={mixed}
          listKey="tracks"
        />
      {:else if view === "added"}
        <div class="page-head">
          <div>
            <h1 class="page-title">Recently added</h1>
            <p class="page-sub">
              <span class="num">{allAlbums.length}</span> {allAlbums.length === 1 ? "album" : "albums"}
            </p>
          </div>
        </div>
        <AlbumGrid
          albums={sortAlbums(libraryAlbums, "added")}
          onopen={(a) => drill("albums", a.key)}
          onplay={(a) => playAll(a.tracks)}
          mixedSources={mixed}
        />
      {:else if view === "albums"}
        <div class="page-head">
          <div>
            <h1 class="page-title">Albums</h1>
            <p class="page-sub">
              <span class="num">{allAlbums.length}</span> {allAlbums.length === 1 ? "album" : "albums"} ·
              <span class="num">{tracks.length}</span> {tracks.length === 1 ? "song" : "songs"} ·
              <span class="num">{long(totalSecs(tracks))}</span>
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
          mixedSources={mixed}
        />
      {:else if view === "genres"}
        <div class="page-head">
          <div>
            <h1 class="page-title">Genres</h1>
            <p class="page-sub"><span class="num">{genres.length}</span> {genres.length === 1 ? "genre" : "genres"}</p>
          </div>
        </div>
        <AlbumGrid
          items={genres}
          key={([name]) => name}
          label="Genres"
          minTile={260}
          rowGap={16}
          colGap={16}
          estRowHeight={120}
          empty="No song has a genre tag yet."
          emptyAction={{ label: "Show songs", onclick: () => go("tracks") }}
          onmenu={([name, ts]) => collectionMenu({ kind: "genre", id: name }, ts.map((t) => t.path))}
        >
          {#snippet tile([name, ts], _, onkey)}
            {@const count = new Set(ts.map(albumKey).filter(Boolean)).size}
            <GenreTile
              name={genreName(ts)}
              subtitle="{count} {count === 1 ? 'album' : 'albums'} · {ts.length} {ts.length === 1 ? 'song' : 'songs'}"
              covers={genreCoverPaths(ts)}
              onopen={() => drill("genres", name)}
              onplay={() => playAll(ts)}
              {onkey}
            />
          {/snippet}
        </AlbumGrid>
      {:else}
        <div class="page-head">
          <div>
            <h1 class="page-title">Playlists</h1>
            <p class="page-sub">
              <span class="num">{lists.length}</span> {lists.length === 1 ? "playlist" : "playlists"}
            </p>
          </div>
          <div class="actions">
            <button type="button" class="btn primary" onclick={newPlaylist}><Plus size={16} aria-hidden="true" /> New playlist</button>
            <button type="button" class="btn" aria-haspopup="menu" onclick={playlistsMenu}><Ellipsis size={16} aria-hidden="true" /> More</button>
          </div>
        </div>
        <AlbumGrid
          items={lists}
          key={(p) => p.id}
          label="Playlists"
          empty="You have no playlists yet."
          emptyAction={{ label: "New playlist", onclick: newPlaylist }}
          onmenu={(p) => collectionMenu({ kind: "playlist", id: p.id }, tracksOf(p).map((t) => t.path))}
        >
          {#snippet tile(p, _, onkey)}
            {@const ts = tracksOf(p)}
            <div class="card" data-drop={dropFor(p)} data-morph="playlist:{p.id}">
              <MosaicCover paths={mosaicPaths(ts)} />
              <button type="button" class="tile-open" onclick={() => openList(p.id)} onkeydown={onkey}>
                <span class="card-name">
                  {#if p.rules}<ListFilter class="smart" size={13} aria-label="Smart playlist" />{/if}{p.name}
                </span>
                <span class="card-sub">{ts.length} {ts.length === 1 ? "song" : "songs"}</span>
              </button>
            </div>
          {/snippet}
        </AlbumGrid>
      {/if}
    {/if}
  </main>

  {#if !covered}
    {#if shell.panel}
      <div class="panel-slot" transition:slide={{ x: 24 }}><SidePanel tab={panelTab} /></div>
    {/if}
    <Notice />
    <PlayerBar onopen={openFromPlayer} onnowplaying={() => showNowPlaying(true)} />
  {/if}
</div>

<!-- over the page: it rises from the player bar and sinks back, while the page is already there behind it -->
{#if nowPlaying}
  <div
    class="np-layer"
    transition:slide={{ y: 48, duration: 200 }}
    onintrostart={() => (risen = false)}
    onintroend={() => (risen = true)}
    onoutrostart={() => (risen = false)}
  >
    <NowPlaying onback={() => showNowPlaying(false)} onopen={openFromPlayer} />
  </div>
{/if}

<!-- right-click a track → Edit tags: the menu sets the track, this renders until Save or Cancel -->
{#if tagEditor.track}
  <TagEditor track={tagEditor.track} onclose={() => (tagEditor.track = null)} />
{/if}

{#if quick.open}
  <QuickSearch
    playlists={lists}
    {tracks}
    onaddlink={() => (addingLink = true)}
    onpickfolder={pick}
    onnewplaylist={newPlaylist}
    onsmartplaylist={() => (smartOpen = {})}
    onimport={() => (importing = true)}
    onsettings={openSettings}
  />
{/if}

{#if addingLink}
  <Download onclose={() => (addingLink = false)} />
{/if}

<!-- a smart playlist's rules: new, or the open one's -->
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
  /* sidebar | page | panel, the strip over the last two, the player over all */
  .app {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-rows: var(--top-h) minmax(0, 1fr) var(--bar-h);
    height: 100vh;
  }
  .app > :global(.sidebar) {
    grid-column: 1;
    grid-row: 1 / 3;
  }
  .app > :global(.strip) {
    grid-column: 2 / -1;
    grid-row: 1;
  }
  .panel-slot {
    display: grid;
    grid-template-rows: minmax(0, 1fr);
    grid-column: 3;
    grid-row: 2;
    min-height: 0;
  }
  .app > :global(.player-bar) {
    grid-column: 1 / -1;
    grid-row: 3;
  }
  /* Now Playing has its own controls, so it takes the whole window; it draws edge to edge and scrolls inside itself */
  .np-layer {
    position: fixed;
    inset: 0;
    z-index: 30;
    overflow: hidden;
    background: var(--ground);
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
    min-height: 0;
    padding: 14px var(--pad) 40px;
    overflow-y: auto;
    overflow-x: hidden;
    min-width: 0;
  }
  main.split {
    padding: 0;
    overflow: hidden;
  }
  /* the narrow form shows one page at a time and scrolls as every other page does */
  main.split:has(:global(.artists.narrow.page)) {
    padding: 14px var(--pad) 40px;
    overflow-y: auto;
  }
  .card {
    position: relative;
    transition: transform 160ms ease-out;
  }
  .card:hover {
    transform: translateY(-3px);
  }
  .card .tile-open {
    all: unset;
    display: flex;
    flex-direction: column;
    width: 100%;
    cursor: pointer;
  }
  /* the whole card is the target */
  .card .tile-open::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .card .tile-open:focus-visible::after {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .card-name {
    margin-top: 8px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-sub {
    font-size: 12.5px;
    color: var(--muted);
  }
  @media (prefers-reduced-motion: reduce) {
    .card {
      transition: none;
    }
    .card:hover {
      transform: none;
    }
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
  /* counts in running text use the body face; tabular digits come from :root */
  .page-sub .num {
    font-family: var(--font);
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

  .first-run {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
    max-width: 30rem;
    padding-top: 8px;
  }
  .first-run p {
    margin: 0;
    color: var(--muted);
  }

  /* a narrow window: the panel lies over the page instead of squeezing it */
  @media (max-width: 1099px) {
    .panel-slot {
      grid-column: 2 / -1;
      justify-self: end;
      max-width: 100%;
      z-index: 15;
      box-shadow: -8px 0 24px light-dark(#0001, #0006);
    }
  }
  @media (max-width: 820px) {
    .app {
      --pad: 18px;
    }
  }
</style>
