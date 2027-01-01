<script lang="ts">
  import FileMusic from "@lucide/svelte/icons/file-music";
  import { library, type Track } from "$lib/library.svelte";
  import type { AlbumItem } from "$lib/albums";
  import { hasBothSources, hasLocalTrack } from "$lib/sourceMark";
  import AlbumGrid from "$lib/AlbumGrid.svelte";
  import Cover from "$lib/Cover.svelte";
  import PageHeader from "$lib/PageHeader.svelte";
  import { collectionMenu } from "$lib/menu";
  import TrackTable from "$lib/TrackTable.svelte";

  let {
    albumKey,
    artist,
    title,
    tracks,
    durationText,
    more = [],
    onartist,
    onopenalbum,
    onplayalbum,
    onplay,
    onshuffle,
    onmenu,
    mixedSources,
  }: {
    albumKey: string;
    artist: string;
    title: string;
    tracks: Track[];
    durationText: string;
    // the artist's other albums
    more?: AlbumItem<Track>[];
    onartist: (artist: string) => void;
    onopenalbum: (album: AlbumItem<Track>) => void;
    onplayalbum: (album: AlbumItem<Track>) => void;
    onplay: () => void;
    onshuffle: () => void;
    onmenu: (t: Track, index: number) => void;
    mixedSources?: boolean;
  } = $props();

  let year = $derived(tracks.find((t) => t.year)?.year ?? null);
  let genre = $derived(tracks.find((t) => t.genre?.trim())?.genre?.trim() ?? null);
  let coverPath = $derived(tracks[0]?.path ?? null);
  let pin = $derived({ kind: "album" as const, id: albumKey });
  let showFileMark = $derived(mixedSources ?? hasBothSources(library.tracks));
  let localAlbum = $derived(showFileMark && hasLocalTrack(tracks));
</script>

<div class="page">
  <PageHeader
    {title}
    {year}
    {coverPath}
    {pin}
    empty={!tracks.length}
    {onplay}
    {onshuffle}
    onmore={() => collectionMenu(pin, tracks.map((t) => t.path))}
  >
    {#snippet art()}
      <Cover path={coverPath} eager iconSize={48} />
    {/snippet}
    <p class="artist">
      {#if localAlbum}
        <span class="file-mark" title="From your files"><FileMusic size={14} aria-hidden="true" /></span>
      {/if}
      <button type="button" class="artist-link" onclick={() => onartist(artist)}>{artist}</button>
    </p>
    <p class="meta">
      {genre ? `${genre} · ` : ""}{tracks.length}
      {tracks.length === 1 ? "song" : "songs"} · {durationText}
    </p>
  </PageHeader>

  <TrackTable {tracks} {onmenu} {mixedSources} albumView listKey="albums:{albumKey}" />

  {#if more.length}
    <section class="more">
      <h2>More by {artist}</h2>
      <AlbumGrid albums={more} label="More by {artist}" showArtist={false} {mixedSources} onopen={onopenalbum} onplay={onplayalbum} />
    </section>
  {/if}
</div>

<style>
  .page {
    container-type: inline-size;
    margin-top: -14px;
    min-width: 0;
  }
  .artist {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 2px;
    min-width: 0;
    font-size: 17px;
  }
  .file-mark {
    display: inline-flex;
    flex: none;
    color: var(--muted);
  }
  .artist-link {
    all: unset;
    cursor: pointer;
    overflow-wrap: anywhere;
    border-radius: var(--radius-small);
  }
  .artist-link:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .artist-link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .meta {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  .more {
    margin-top: 32px;
  }
  .more h2 {
    margin-bottom: 16px;
    font-size: 18px;
    overflow-wrap: anywhere;
  }
</style>
