<script module lang="ts">
  import { albumKey, artistOf, group, library, type Track } from "$lib/library.svelte";
  import { buildAlbums, type AlbumItem } from "$lib/albums";
  import { entry, marks, rank, type Entry } from "$lib/find";
  import { pathInSource, type Source } from "$lib/source";

  export const quick = $state({ open: false });

  type Index = {
    tracks: Track[];
    allTracks: Track[];
    songs: Entry<Track>[];
    albums: Entry<AlbumItem<Track>>[];
    artists: Entry<[string, Track[]]>[];
    byPath: Map<string, Track>;
    albumByKey: Map<string, AlbumItem<Track>>;
  };
  let cache: Index | undefined;

  // normalising 50k songs is too slow for a key press, so it happens once per library change,
  // which always brings a new array. Playlist-only (`extra`) songs are searchable as songs (after
  // library songs of the same rank) unless only local files show, and never build library
  // albums or artists.
  function indexOf(tracks: Track[], allTracks: Track[], source: Source): Index {
    if (cache?.tracks === tracks && cache.allTracks === allTracks) return cache;
    const albums = buildAlbums(group(tracks, albumKey));
    const extras = source === "files" ? [] : allTracks.filter((t) => t.extra);
    const searchableSongs = extras.length ? [...tracks, ...extras] : tracks;
    return (cache = {
      tracks,
      allTracks,
      songs: searchableSongs.map((t) => entry(t, t.title, t.artist ?? t.album_artist, t.album)),
      albums: albums.map((a) => entry(a, a.title, a.artist)),
      artists: group(tracks, artistOf).map((a) => entry(a, a[0])),
      byPath: new Map(allTracks.map((t) => [t.path, t])),
      albumByKey: new Map(albums.map((a) => [a.key, a])),
    });
  }
</script>

<script lang="ts">
  import { tick } from "svelte";
  import Search from "@lucide/svelte/icons/search";
  import MicVocal from "@lucide/svelte/icons/mic-vocal";
  import ListMusic from "@lucide/svelte/icons/list-music";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Dialog from "$lib/Dialog.svelte";
  import Cover from "$lib/Cover.svelte";
  import { addToQueue, clearQueue, cycleRepeat, next, play, player, prev, toggle, toggleMute, toggleShuffle } from "$lib/player.svelte";
  import { favorites, type Playlist } from "$lib/playlists.svelte";
  import { smartTracks } from "$lib/smart";
  import { history } from "$lib/history.svelte";
  import { online, toggleOnline } from "$lib/online.svelte";
  import { setMode, theme } from "$lib/theme.svelte";
  import { SETTINGS_SECTIONS, type SettingsSection } from "$lib/settings";
  import { drill, go, openPlaylist, showNowPlaying, sourceNow } from "$lib/nav.svelte";
  import { cancelSleep, sleep, sleepAtSongEnd, sleepIn } from "$lib/sleep.svelte";
  import { SLEEP_MINUTES } from "$lib/sleep";

  let {
    tracks,
    playlists,
    onaddlink,
    onpickfolder,
    onnewplaylist,
    onsmartplaylist,
    onimport,
    onsettings,
  }: {
    // the songs of the chosen source
    tracks: Track[];
    playlists: Playlist[];
    onaddlink: () => void;
    onpickfolder: () => void;
    onnewplaylist: () => void;
    onsmartplaylist: () => void;
    onimport: () => void;
    onsettings: (section?: SettingsSection) => void;
  } = $props();

  type Command = { id: string; label: string; key?: string; words?: string; run: () => void };
  type Row =
    | { kind: "song"; id: string; track: Track }
    | { kind: "album"; id: string; album: AlbumItem<Track> }
    | { kind: "artist"; id: string; name: string; tracks: Track[] }
    | { kind: "playlist"; id: string; list: Playlist }
    | { kind: "command"; id: string; command: Command };

  const index = $derived(indexOf(tracks, library.tracks, sourceNow()));
  const byPath = $derived(index.byPath);

  const commands = $derived.by(() => {
    const c = (id: string, label: string, run: () => void, key?: string, words?: string): Command => ({ id, label, run, key, words });
    return [
      c("toggle", player.state === "playing" ? "Pause" : "Play", toggle, "Space", "play or pause resume"),
      c("next", "Next song", () => next(), "N", "skip"),
      c("prev", "Previous song", prev, "P", "back"),
      c("shuffle", player.shuffle ? "Turn shuffle off" : "Turn shuffle on", toggleShuffle, "S"),
      c("repeat", `Change repeat mode (now ${player.repeat})`, cycleRepeat, "R", "repeat all one off"),
      c("mute", player.volume > 0 ? "Mute" : "Unmute", toggleMute, "M", "volume sound"),
      ...(player.queue.length ? [c("clear", "Clear queue", clearQueue)] : []),
      c("home", "Go to Home", () => go("home"), "⌘⇧H"),
      c("tracks", "Go to Songs", () => go("tracks"), "⌘1", "tracks"),
      ...(sourceNow() === "files" ? [] : [c("discover", "Go to Discover", () => go("discover"), undefined, "charts new apple")]),
      c("added", "Go to Recently added", () => go("added"), undefined, "new albums"),
      c("albums", "Go to Albums", () => go("albums"), "⌘2"),
      c("artists", "Go to Artists", () => go("artists"), "⌘3"),
      c("genres", "Go to Genres", () => go("genres")),
      c("favorites", "Go to Favorites", () => go("favorites"), undefined, "heart liked"),
      c("playlists", "Go to Playlists", () => go("playlists"), "⌘4"),
      c("now", "Go to Now Playing", () => showNowPlaying(true), "⌘5", "lyrics queue"),
      c("recents", "Go to Recents", () => go("recents"), undefined, "history"),
      c("settings", "Open Settings", () => onsettings(), "⌘,", "preferences"),
      ...SETTINGS_SECTIONS.map((s) => c(`settings-${s.id}`, `Settings: ${s.label}`, () => onsettings(s.id))),
      c("new", "New playlist", onnewplaylist, undefined, "create"),
      c("smart", "New smart playlist…", onsmartplaylist, undefined, "create rules"),
      c("import", "Import playlists…", onimport, undefined, "apple music spotify m3u"),
      c("link", "Add from a link…", onaddlink, undefined, "url youtube download video"),
      c("folder", "Choose music folder…", onpickfolder, undefined, "open library source"),
      ...(["system", "light", "dark"] as const)
        .filter((m) => m !== theme.mode)
        .map((m) => c(`theme-${m}`, `Use ${m} theme mode`, () => setMode(m), undefined, "appearance colour switch theme")),
      c("online", online.enabled ? "Turn online lookups off" : "Turn online lookups on", toggleOnline, undefined, "offline covers lyrics"),
      ...(sleep.on ? [c("sleep-off", "Cancel sleep timer", cancelSleep, undefined, "stop")] : []),
      ...SLEEP_MINUTES.map((m) => c(`sleep-${m}`, `Sleep timer: ${m} minutes`, () => sleepIn(m))),
      c("sleep-song", "Sleep timer: end of this song", sleepAtSongEnd, undefined, "stop after"),
    ];
  });

  const songRow = (track: Track): Row => ({ kind: "song", id: `song:${track.path}`, track });
  const albumRow = (album: AlbumItem<Track>): Row => ({ kind: "album", id: `album:${album.key}`, album });
  const commandRow = (command: Command): Row => ({ kind: "command", id: `command:${command.id}`, command });

  const playsOf = (t: Track) => history.stats.counts.get(t.path) ?? 0;
  // playlist-only songs rank after library songs of the same search score
  const songTieBreak = (t: Track) => (t.extra ? -1_000_000 + playsOf(t) : playsOf(t));
  const totalPlays = (ts: Track[]) => ts.reduce((n, t) => n + playsOf(t), 0);

  let query = $state("");
  let active = $state(0);
  let note = $state("");

  // before typing: what played last, and a few commands
  function start(): [string, Row[]][] {
    const seen = new Set<string>();
    const recent: Row[] = [];
    for (let i = history.plays.length - 1; i >= 0 && recent.length < 5; i--) {
      const path = history.plays[i].path;
      const t = byPath.get(path);
      if (t && !seen.has(path) && pathInSource(path, sourceNow())) {
        seen.add(path);
        recent.push(songRow(t));
      }
    }
    const few = ["toggle", "shuffle", sleep.on ? "sleep-off" : "sleep-30", "new", "settings"];
    return [
      ["Recently played", recent],
      ["Commands", few.map((id) => commandRow(commands.find((c) => c.id === id)!))],
    ];
  }

  function results(): [string, Row[]][] {
    // one over the limit, so the group stays full after the best match leaves it
    const songs = rank(index.songs, query, 7, songTieBreak);
    const albums = rank(index.albums, query, 5, (a) => totalPlays(a.tracks));
    const artists = rank(index.artists, query, 4, (a) => totalPlays(a[1]));
    const lists = rank(playlists.map((p) => entry(p, p.name)), query, 4);
    const cmds = rank(commands.map((c) => entry(c, c.label, c.words)), query, 6);
    const groups: [string, { score: number; row: Row }[], number][] = [
      ["Songs", songs.map((h) => ({ score: h.score, row: songRow(h.item) })), 6],
      ["Albums", albums.map((h) => ({ score: h.score, row: albumRow(h.item) })), 4],
      [
        "Artists",
        artists.map((h) => ({ score: h.score, row: { kind: "artist", id: `artist:${h.item[0]}`, name: h.item[0], tracks: h.item[1] } as Row })),
        3,
      ],
      ["Playlists", lists.map((h) => ({ score: h.score, row: { kind: "playlist", id: `playlist:${h.item.id}`, list: h.item } as Row })), 3],
      ["Commands", cmds.map((h) => ({ score: h.score, row: commandRow(h.item) })), 5],
    ];
    // on an equal score an artist wins over an album, then a song, a playlist, a command
    let best: (typeof groups)[number] | undefined;
    for (const i of [2, 1, 0, 3, 4]) {
      const g = groups[i];
      if (g[1].length && (!best || g[1][0].score > best[1][0].score)) best = g;
    }
    const top = best?.[1].shift();
    return [
      ["Best match", top ? [top.row] : []],
      ...groups.map(([name, hits, max]): [string, Row[]] => [name, hits.slice(0, max).map((h) => h.row)]),
    ];
  }

  let groups = $derived((query.trim() ? results() : start()).filter(([, rows]) => rows.length));
  let rows = $derived(groups.flatMap(([, r]) => r));
  let current = $derived(Math.min(active, Math.max(0, rows.length - 1)));

  $effect(() => {
    void rows;
    document.getElementById(`qs-${current}`)?.scrollIntoView({ block: "nearest" });
  });

  function tracksOf(row: Row): Track[] {
    if (row.kind === "song") return [row.track];
    if (row.kind === "album") return row.album.tracks;
    if (row.kind === "artist") return row.tracks;
    if (row.kind === "command") return [];
    const p = row.list;
    return p.rules
      ? smartTracks(p.rules, tracks, favorites(), undefined, history.stats)
      : p.tracks.flatMap((path) => (pathInSource(path, sourceNow()) ? (byPath.get(path) ?? []) : []));
  }

  // close first: focus goes back to where it was, and the action may then move it
  async function close(then?: () => void) {
    quick.open = false;
    await tick();
    then?.();
  }

  function open(row: Row) {
    if (row.kind === "command") close(row.command.run);
    else if (row.kind === "album") close(() => drill("albums", row.album.key));
    else if (row.kind === "artist") close(() => drill("artists", row.name));
    else if (row.kind === "playlist") close(() => openPlaylist(row.list.id));
    else {
      // the song plays in its album, so the music goes on after it
      const key = albumKey(row.track);
      const paths = (row.track.extra ? [row.track] : index.albumByKey.get(key ?? "")?.tracks ?? [row.track]).map(
        (t) => t.path,
      );
      close(() => void play(row.track.path, paths));
    }
  }

  function enqueue(row: Row) {
    const paths = tracksOf(row).map((t) => t.path);
    if (!paths.length) return;
    addToQueue(paths);
    // stays open, so the next one can be added
    note = paths.length === 1 ? "Added 1 song to the queue" : `Added ${paths.length} songs to the queue`;
  }

  function onkey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length) active = (current + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = rows[current];
      if (!row) return;
      if (e.shiftKey) return row.kind === "command" ? open(row) : enqueue(row);
      if ((e.metaKey || e.ctrlKey) && row.kind === "song") {
        const key = albumKey(row.track);
        if (key) close(() => drill("albums", key));
      } else open(row);
    }
  }

  const detail = (row: Row, best: boolean) => {
    if (row.kind === "song") return [best ? "Song" : "", artistOf(row.track), row.track.album].filter(Boolean).join(" · ");
    if (row.kind === "command") return best ? "Command" : "";
    if (row.kind === "album") return `Album · ${row.album.artist}`;
    if (row.kind === "artist") return `Artist · ${row.tracks.length} ${row.tracks.length === 1 ? "song" : "songs"}`;
    if (row.kind === "playlist") return row.list.rules ? "Smart playlist" : "Playlist";
    return "";
  };
  const label = (row: Row) =>
    row.kind === "song"
      ? row.track.title
      : row.kind === "album"
        ? row.album.title
        : row.kind === "artist"
          ? row.name
          : row.kind === "playlist"
            ? row.list.name
            : row.command.label;
</script>

{#snippet matched(text: string)}
  {#each marks(text, query) as part, k (k)}{#if part.hit}<b>{part.text}</b>{:else}{part.text}{/if}{/each}
{/snippet}

<Dialog label="qs-title" width="40rem" onclose={() => (quick.open = false)}>
  <div class="qs">
    <h2 id="qs-title" class="sr">Quick search</h2>
    <div class="field">
      <Search size={16} aria-hidden="true" />
      <input
        type="text"
        role="combobox"
        aria-label="Search songs, albums, artists, playlists and commands"
        aria-expanded={rows.length > 0}
        aria-controls="qs-list"
        aria-activedescendant={rows.length ? `qs-${current}` : undefined}
        aria-autocomplete="list"
        autocomplete="off"
        spellcheck="false"
        placeholder="Search or type a command"
        bind:value={query}
        oninput={() => {
          active = 0;
          note = "";
        }}
        onkeydown={onkey}
      />
      <kbd>Esc</kbd>
    </div>
    <div class="results" id="qs-list" role="listbox" aria-label="Results">
      {#each groups as [name, list], g (name)}
        {@const before = groups.slice(0, g).reduce((n, [, r]) => n + r.length, 0)}
        <div role="group" aria-labelledby="qs-group-{g}">
          <div class="group" id="qs-group-{g}" role="presentation">{name}</div>
          {#each list as row, j (row.id)}
            {@const i = before + j}
            {@const best = name === "Best match"}
            {@const size = best ? 22 : 16}
            <!-- the keys are handled by the field, which keeps the focus -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              class="row-q"
              class:on={i === current}
              class:best
              id="qs-{i}"
              role="option"
              tabindex="-1"
              aria-selected={i === current}
              onpointerdown={(e) => e.preventDefault()}
              onpointermove={() => (active = i)}
              onclick={(e) => (e.shiftKey ? enqueue(row) : open(row))}
            >
              <span class="art" class:round={row.kind === "artist"}>
                {#if row.kind === "song"}<Cover path={row.track.path} iconSize={size} />
                {:else if row.kind === "album"}<Cover path={row.album.coverPath} iconSize={size} />
                {:else if row.kind === "artist"}<MicVocal {size} aria-hidden="true" />
                {:else if row.kind === "playlist"}<ListMusic {size} aria-hidden="true" />
                {:else}<ChevronRight {size} aria-hidden="true" />{/if}
              </span>
              <span class="text">
                <span class="cell title">{@render matched(label(row))}</span>
                {#if detail(row, best)}<span class="cell sub">{@render matched(detail(row, best))}</span>{/if}
              </span>
              {#if row.kind === "command" && row.command.key}<kbd>{row.command.key}</kbd>{/if}
            </div>
          {/each}
        </div>
      {:else}
        <p class="empty">Nothing matches “{query}”. Try fewer words.</p>
      {/each}
    </div>
    <div class="hints">
      <span><kbd>↵</kbd> open or play</span>
      <span><kbd>⇧↵</kbd> add to queue</span>
      <span><kbd>⌘↵</kbd> song's album</span>
      <span class="note" role="status">{note}</span>
    </div>
  </div>
</Dialog>

<style>
  /* near the top, so the field stays put while the list grows and shrinks */
  :global(dialog:has(.qs)) {
    margin-top: min(10vh, 80px);
    max-height: calc(100vh - min(10vh, 80px) - 16px);
    overflow: hidden;
  }
  .qs {
    display: flex;
    flex-direction: column;
    max-height: min(36rem, calc(100vh - min(10vh, 80px) - 16px));
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .field {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    height: 52px;
    border-bottom: 1px solid var(--rule);
    color: var(--muted);
  }
  .field:focus-within {
    box-shadow: inset 0 -2px 0 var(--accent);
  }
  input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--text);
    font-size: 15px;
  }
  input::placeholder {
    color: var(--faint);
  }
  .results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 8px 8px;
  }
  .group {
    padding: 12px 8px 4px;
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 13px;
    font-weight: var(--display-weight);
    letter-spacing: var(--display-tracking);
    color: var(--muted);
  }
  .row-q {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 8px;
    min-height: 48px;
    box-sizing: border-box;
    border-radius: var(--radius-row);
    cursor: pointer;
    scroll-margin-block: 4px;
  }
  .row-q.best {
    gap: 12px;
    min-height: 68px;
  }
  /* filled, so it reads in every theme; the ground colour on the accent keeps the text contrast */
  .row-q.on {
    background: var(--accent);
  }
  .row-q.on :is(.title, .sub, .art, kbd) {
    color: var(--ground);
  }
  .row-q.on kbd {
    background: none;
  }
  .art {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    color: var(--muted);
  }
  .art :global(.cover) {
    width: 40px;
  }
  .best .art,
  .best .art :global(.cover) {
    width: 56px;
  }
  .best .art {
    height: 56px;
  }
  .art.round {
    border-radius: 50%;
    background: var(--raised);
    color: var(--muted);
  }
  .row-q.on .art.round {
    background: none;
  }
  b {
    font-weight: 600;
  }
  .text {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    line-height: 1.35;
  }
  .title {
    color: var(--text);
  }
  .best .title {
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 16px;
    letter-spacing: var(--display-tracking);
  }
  .sub {
    font-size: var(--fs-small);
    color: var(--muted);
  }
  kbd {
    flex: none;
    padding: 2px 6px;
    border-radius: var(--radius-small);
    background: var(--surface);
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--muted);
  }
  .hints {
    display: flex;
    flex-wrap: wrap;
    flex: none;
    gap: 4px 16px;
    padding: 8px 16px;
    border-top: 1px solid var(--rule);
    font-size: var(--fs-small);
    color: var(--faint);
  }
  .note {
    margin-left: auto;
    color: var(--muted);
  }
  .empty {
    padding: 24px 8px;
  }
</style>
