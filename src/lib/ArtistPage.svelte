<script lang="ts">
  import { albumKey, group, library, type Track, artistOf } from "$lib/library.svelte";
  import { buildAlbums, sortAlbums, type AlbumItem } from "$lib/albums";
  import { releaseKind, type ReleaseKind } from "$lib/artists";
  import { artistCredit, artistPhoto } from "$lib/artistPhoto.svelte";
  import type { CatalogItem } from "$lib/catalog";
  import { history, playCountOf } from "$lib/history.svelte";
  import { allPlaylists, FAVORITES } from "$lib/playlists.svelte";
  import { listInSource, pathInSource } from "$lib/source";
  import { sourceNow } from "$lib/nav.svelte";
  import { play } from "$lib/player.svelte";
  import { artistCoverPath, mosaicPaths } from "$lib/mosaic";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import Cover from "$lib/Cover.svelte";
  import MosaicCover from "$lib/MosaicCover.svelte";
  import PageHeader from "$lib/PageHeader.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import { collectionMenu, trackMenu } from "$lib/menu";

  // also the page of a genre: `id` is then its key, and `artist` the name to show
  let {
    kind = "artist",
    artist,
    id = artist,
    tracks,
    durationText,
    onopenalbum,
    onplayalbum,
    onopenplaylist,
    onplay,
    onshuffle,
    onmenu,
    more = [],
    onmore,
    mixedSources,
  }: {
    kind?: "artist" | "genre";
    artist: string;
    id?: string;
    tracks: Track[];
    durationText: string;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onopenplaylist?: (id: string) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
    // what Apple's catalogue has by this artist
    more?: CatalogItem[];
    onmore?: (item: CatalogItem) => void;
    mixedSources?: boolean;
  } = $props();

  let isArtist = $derived(kind === "artist");
  let albums = $derived(sortAlbums(buildAlbums(group(tracks, albumKey)), "year"));
  let artistCover = $derived(isArtist ? artistCoverPath(tracks) : null);
  let genreMosaic = $derived(isArtist ? [] : mosaicPaths(tracks));
  let coverPath = $derived(isArtist ? artistCover : (genreMosaic[0] ?? null));
  let pin = $derived({ kind, id });
  let paths = () => tracks.map((t) => t.path);

  const GROUPS: { kind: ReleaseKind; title: string }[] = [
    { kind: "album", title: "Albums" },
    { kind: "single", title: "Singles and EPs" },
    { kind: "live", title: "Live" },
    { kind: "compilation", title: "Compilations" },
  ];
  let releases = $derived.by(() => {
    if (!isArtist) return albums.length ? [{ title: "Albums", albums }] : [];
    const kinds = albums.map((a) => releaseKind(a.title, a.tracks));
    return GROUPS.map((g) => ({ title: g.title, albums: albums.filter((_, i) => kinds[i] === g.kind) })).filter((g) => g.albums.length);
  });

  let latest = $derived(isArtist ? (albums[0] ?? null) : null);
  let mostPlayed = $derived.by(() => {
    if (!isArtist) return [];
    void history.stats;
    return tracks
      .filter((t) => playCountOf(t.path) > 0)
      .sort((a, b) => playCountOf(b.path) - playCountOf(a.path))
      .slice(0, 6);
  });
  let inLists = $derived.by(() => {
    if (!isArtist || !onopenplaylist) return [];
    const mine = new Set(paths());
    const source = sourceNow();
    return allPlaylists().flatMap((p) => {
      if (p.id === FAVORITES || p.rules || !listInSource(p, source) || !p.tracks.some((path) => mine.has(path))) return [];
      return [{ id: p.id, name: p.name, paths: p.tracks.filter((path) => pathInSource(path, source)) }];
    });
  });
  let byPath = $derived(inLists.length ? new Map(library.tracks.map((t) => [t.path, t])) : null);
  const listCovers = (list: string[]) => mosaicPaths(list.flatMap((path) => byPath?.get(path) ?? []));
  let shelf = $derived(isArtist && sourceNow() !== "files" ? more : []);
</script>

<div class="page">
  <PageHeader
    title={artist}
    eyebrow={isArtist ? undefined : "Genre"}
    {coverPath}
    photo={isArtist ? artistPhoto(artist, true) : null}
    credit={isArtist ? artistCredit(artist) : null}
    round={isArtist}
    {pin}
    empty={!tracks.length}
    {onplay}
    {onshuffle}
    onmore={() => collectionMenu(pin, paths())}
  >
    {#snippet art()}
      {#if isArtist}
        <Cover path={artistCover} eager iconSize={48} />
      {:else}
        <MosaicCover paths={genreMosaic} eager iconSize={48} />
      {/if}
    {/snippet}
    <p class="meta">
      {albums.length}
      {albums.length === 1 ? "album" : "albums"} · {tracks.length}
      {tracks.length === 1 ? "song" : "songs"} · {durationText}
    </p>
  </PageHeader>

  {#if mostPlayed.length || latest}
    <div class="top" class:both={mostPlayed.length && latest}>
      {#if mostPlayed.length}
        <section aria-labelledby="most-played">
          <h2 id="most-played">Most played</h2>
          <ol class="played">
            {#each mostPlayed as t (t.path)}
              <li>
                <button
                  type="button"
                  onclick={() => play(t.path, mostPlayed.map((x) => x.path), mostPlayed.indexOf(t))}
                  oncontextmenu={(e) => {
                    e.preventDefault();
                    trackMenu(t.path);
                  }}
                >
                  <span class="thumb"><Cover path={t.path} iconSize={16} /></span>
                  <span class="names">
                    <span class="name">{t.title}</span>
                    <span class="sub">{t.album ?? ""}</span>
                  </span>
                </button>
              </li>
            {/each}
          </ol>
        </section>
      {/if}
      {#if latest}
        {@const a = latest}
        <section aria-labelledby="latest">
          <h2 id="latest">Latest in your library</h2>
          <button
            type="button"
            class="latest lift"
            onclick={() => onopenalbum(a)}
            oncontextmenu={(e) => {
              e.preventDefault();
              collectionMenu({ kind: "album", id: a.key }, a.tracks.map((t) => t.path));
            }}
          >
            <span class="latest-cover"><Cover path={a.coverPath} iconSize={28} /></span>
            <span class="names">
              <span class="name">{a.title}</span>
              <span class="sub">{a.year ? `${a.year} · ` : ""}{a.trackCount} {a.trackCount === 1 ? "song" : "songs"}</span>
            </span>
          </button>
        </section>
      {/if}
    </div>
  {/if}

  {#each releases as g (g.title)}
    <section class="section">
      <h2>{g.title}</h2>
      <AlbumGrid albums={g.albums} label={g.title} showArtist={!isArtist} {mixedSources} onopen={onopenalbum} onplay={onplayalbum} />
    </section>
  {/each}

  <section class="section">
    {#if albums.length}<h2>Songs</h2>{/if}
    <TrackTable {tracks} {onmenu} {mixedSources} hideArtist={tracks.every((t) => (t.artist ?? artistOf(t)) === artist)} listKey="{kind}s:{id}" />
  </section>

  {#if inLists.length}
    <section class="section">
      <h2>In your playlists</h2>
      <div class="cards">
        {#each inLists as p (p.id)}
          <button type="button" class="card lift" onclick={() => onopenplaylist?.(p.id)}>
            <MosaicCover paths={listCovers(p.paths)} />
            <span class="name">{p.name}</span>
            <span class="sub">{p.paths.length} {p.paths.length === 1 ? "song" : "songs"}</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  {#if shelf.length}
    <section class="section">
      <h2>More on Apple Music</h2>
      <div class="shelf">
        {#each shelf as item (item.id)}
          <button type="button" class="card lift" onclick={() => onmore?.(item)}>
            <span class="remote">
              {#if item.cover}<img src={item.cover} alt="" loading="lazy" decoding="async" />{/if}
            </span>
            <span class="name">{item.title}</span>
            <span class="sub">{item.released?.slice(0, 4) ?? item.artist}</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}
</div>

<style>
  .page {
    container-type: inline-size;
    margin-top: -14px;
    min-width: 0;
  }
  .meta {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  h2 {
    margin-bottom: 12px;
    font-size: 18px;
    letter-spacing: -0.01em;
  }
  .section,
  .top {
    margin-bottom: 32px;
    min-width: 0;
  }
  .top {
    display: grid;
    gap: 32px 24px;
    grid-template-columns: minmax(0, 1fr);
  }
  /* the song columns need room: the latest card moves beside them only on a wide pane */
  @container (min-width: 680px) {
    .top.both {
      grid-template-columns: minmax(0, 1fr) 224px;
    }
    .top.both .latest {
      flex-direction: column;
      align-items: stretch;
    }
    .top.both .latest-cover {
      width: 100%;
      height: auto;
      aspect-ratio: 1;
    }
  }
  .played {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr));
    column-gap: 16px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .played button,
  .latest,
  .card {
    all: unset;
    box-sizing: border-box;
    cursor: pointer;
    min-width: 0;
    border-radius: var(--radius-row);
  }
  .played button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    height: 56px;
    padding: 0 8px;
  }
  .played button:hover,
  .latest:hover {
    background: var(--surface);
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .thumb {
    flex: none;
    width: 40px;
    height: 40px;
    --cover-radius: var(--radius-small);
  }
  .names {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name,
  .sub {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    font-weight: 600;
    color: var(--text);
  }
  .sub {
    font-size: 12px;
    color: var(--muted);
  }
  .latest {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 12px;
    border: 1px solid var(--rule);
  }
  .latest-cover {
    flex: none;
    width: 112px;
    height: 112px;
    --cover-radius: var(--radius-small);
  }
  .cards,
  .shelf {
    display: grid;
    gap: 16px;
  }
  .cards {
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  }
  .shelf {
    grid-auto-flow: column;
    grid-auto-columns: 148px;
    overflow-x: auto;
    /* room for the lift and the focus ring inside the scroll box */
    padding: 4px 2px 8px;
  }
  .card {
    display: flex;
    flex-direction: column;
  }
  .card .name {
    margin-top: 8px;
  }
  .remote {
    display: block;
    aspect-ratio: 1;
    overflow: hidden;
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .remote img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .lift {
    transition: transform 160ms ease-out;
  }
  .lift:hover {
    transform: translateY(-3px);
  }
  @media (prefers-reduced-motion: reduce) {
    .lift {
      transition: none;
    }
    .lift:hover {
      transform: none;
    }
  }
</style>
